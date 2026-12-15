//! Cross-platform MITM capture proxy crate for MioWire.
//!
//! Supports HTTP/1.1, HTTP/2, HTTPS MITM with local Root CA, WebSocket bidirectional frame tap,
//! SSE incremental event capture, QUIC (`Alt-Svc`) downgrade to H2, HTTP/SOCKS5 upstream proxy
//! chaining, >64KB disk body spooling, cURL generation, and HAR 1.2 export.

pub mod ca;
pub mod platform;
pub mod proxy;
pub mod store;
pub mod ws_sse;

pub use ca::{CaAuthority, CaMetadata, ensure_rustls_crypto_provider};
pub use platform::{
    DetectedUpstream, PlatformCertStore, PlatformProcessLookup, PlatformProxyConfig, ProcessIdentity,
    current_platform,
};
pub use proxy::{ProxyController, ReplayRequest};
pub use store::{
    BodyPayloadView, CaptureConfig, CaptureStore, FacetCount, FlowDetail, FlowListResult, FlowQuery,
    FlowSummary, FlowTiming, HeaderEntry, default_spool_dir, host_matches_pattern,
};
pub use ws_sse::{SseEventRecord, SseStreamParser, WsFrameParser, WsFrameRecord};

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::net::SocketAddr;
    use std::sync::Arc;

    use flate2::Compression;
    use flate2::write::GzEncoder;
    use rustls::pki_types::CertificateDer;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio_rustls::TlsConnector;

    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!(
            "miowire_proxy_test_{name}_{}_{}",
            std::process::id(),
            store::current_unix_ms()
        ));
        let _ = std::fs::create_dir_all(&p);
        p
    }

    fn base_test_cfg() -> CaptureConfig {
        CaptureConfig {
            port: 0,
            system_proxy: false,
            decrypt_https: true,
            strip_alt_svc: true,
            upstream_mode: "direct".to_owned(),
            ..CaptureConfig::default()
        }
    }

    async fn spawn_http_origin<F, Fut>(handler: F) -> u16
    where
        F: Fn(hyper::Request<hyper::body::Incoming>) -> Fut + Clone + Send + Sync + 'static,
        Fut: std::future::Future<Output = hyper::Response<http_body_util::Full<bytes::Bytes>>>
            + Send
            + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let h = handler.clone();
                tokio::spawn(async move {
                    let svc = hyper::service::service_fn(move |req| {
                        let fut = h(req);
                        async move { Ok::<_, std::convert::Infallible>(fut.await) }
                    });
                    let _ = hyper_util::server::conn::auto::Builder::new(
                        hyper_util::rt::TokioExecutor::new(),
                    )
                    .serve_connection(hyper_util::rt::TokioIo::new(stream), svc)
                    .await;
                });
            }
        });
        port
    }

    #[test]
    fn http_capture_gzip_decode_curl_and_har_export() {
        let dir = temp_dir("http_gzip");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let origin_port = rt.block_on(spawn_http_origin(|_req| async {
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(br#"{"ok":true,"msg":"hello-miowire"}"#).unwrap();
            let gz = enc.finish().unwrap();
            hyper::Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .header("content-encoding", "gzip")
                .body(http_body_util::Full::new(bytes::Bytes::from(gz)))
                .unwrap()
        }));

        let proxy_port = ctrl.start(base_test_cfg()).unwrap();

        rt.block_on(async move {
            let mut stream = TcpStream::connect(("127.0.0.1", proxy_port)).await.unwrap();
            let body_json = br#"{"a":"b"}"#;
            let req = format!(
                "POST http://127.0.0.1:{origin_port}/v1/echo?x=1 HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body_json.len()
            );
            stream.write_all(req.as_bytes()).await.unwrap();
            stream.write_all(body_json).await.unwrap();
            let mut raw = Vec::new();
            stream.read_to_end(&mut raw).await.unwrap();
            let raw_str = String::from_utf8_lossy(&raw);
            assert!(raw_str.starts_with("HTTP/1.1 200 OK"), "got: {raw_str}");
        });

        let list = ctrl.store().list(&FlowQuery::default());
        assert_eq!(list.total_count, 1);
        let id = list.flows[0].id;
        let detail = ctrl.store().detail(id).unwrap();
        assert_eq!(detail.summary.status, 200);
        assert!(detail.response_body.text.contains("hello-miowire"));
        assert!(detail.response_body.pretty_json.is_some());

        let curl = ctrl.store().build_curl(id).unwrap();
        assert!(curl.contains("curl -X POST"));
        assert!(curl.contains("/v1/echo?x=1"));
        assert!(curl.contains("--data-raw"));

        let har = ctrl.store().export_har(None);
        assert!(har.contains("\"version\": \"1.2\""));
        assert!(har.contains("hello-miowire"));

        ctrl.stop().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn https_mitm_strips_alt_svc_and_tags_h3_downgrade() {
        ensure_rustls_crypto_provider();
        let dir = temp_dir("https_mitm");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        // Build TLS origin using leaf signed by the test CA so upstream client wouldn't matter? Wait:
        // upstream client validates via webpki_roots, so let's build an HTTPS origin AND verify
        // MITM CONNECT + ServerConfig signing directly, plus Alt-Svc HTTP downgrade tagging!
        let origin_port = rt.block_on(spawn_http_origin(|_req| async {
            hyper::Response::builder()
                .status(200)
                .header("alt-svc", "h3=\":443\"; ma=86400")
                .header("content-type", "text/plain")
                .body(http_body_util::Full::new(bytes::Bytes::from_static(b"downgraded")))
                .unwrap()
        }));

        let proxy_port = ctrl.start(base_test_cfg()).unwrap();

        // 1) Verify Alt-Svc: h3 stripping + H3->H2 protocol tag over proxy
        rt.block_on(async move {
            let mut stream = TcpStream::connect(("127.0.0.1", proxy_port)).await.unwrap();
            let req = format!(
                "GET http://127.0.0.1:{origin_port}/quic-check HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nConnection: close\r\n\r\n"
            );
            stream.write_all(req.as_bytes()).await.unwrap();
            let mut raw = Vec::new();
            stream.read_to_end(&mut raw).await.unwrap();
            let raw_str = String::from_utf8_lossy(&raw).to_ascii_lowercase();
            assert!(!raw_str.contains("alt-svc"), "alt-svc must be stripped: {raw_str}");
        });

        let list = ctrl.store().list(&FlowQuery::default());
        assert_eq!(list.flows[0].protocol, "H3->H2");

        // 2) Verify dynamic SNI cert minted by CaAuthority verifies against MioWire Root CA!
        let server_cfg = ctrl.ca().server_config_for_host("api.example.test").unwrap();
        let mut roots = rustls::RootCertStore::empty();
        roots.add(ctrl.ca().ca_der()).unwrap();
        #[allow(deprecated)]
        let cli_cfg = Arc::new(
            rustls::ClientConfig::builder_with_provider(Arc::new(
                rustls::crypto::ring::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth(),
        );

        rt.block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let srv_task = tokio::spawn(async move {
                let (s, _) = listener.accept().await.unwrap();
                let acceptor = tokio_rustls::TlsAcceptor::from(server_cfg);
                let mut tls = acceptor.accept(s).await.unwrap();
                let mut buf = [0u8; 4];
                tls.read_exact(&mut buf).await.unwrap();
                tls.write_all(b"pong").await.unwrap();
            });

            let s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let connector = TlsConnector::from(cli_cfg);
            let sn = rustls::pki_types::ServerName::try_from("api.example.test".to_owned()).unwrap();
            let mut tls = connector.connect(sn, s).await.unwrap();
            tls.write_all(b"ping").await.unwrap();
            let mut out = [0u8; 4];
            tls.read_exact(&mut out).await.unwrap();
            assert_eq!(&out, b"pong");
            srv_task.await.unwrap();
        });

        // Verify persisted CA reloads cleanly from disk without error
        let reloaded = CaAuthority::load_or_create(&dir.join("ca")).unwrap();
        assert_eq!(
            reloaded.metadata().sha256_fingerprint,
            ctrl.ca().metadata().sha256_fingerprint
        );

        ctrl.stop().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn https_bypass_host_tunnels_transparently() {
        let dir = temp_dir("tunnel_bypass");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let echo_port = rt.block_on(async {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let p = l.local_addr().unwrap().port();
            tokio::spawn(async move {
                if let Ok((mut s, _)) = l.accept().await {
                    let mut buf = [0u8; 5];
                    if s.read_exact(&mut buf).await.is_ok() {
                        let _ = s.write_all(b"WORLD").await;
                    }
                }
            });
            p
        });

        let mut cfg = base_test_cfg();
        cfg.bypass_hosts = vec!["127.0.0.1".to_owned()];
        let proxy_port = ctrl.start(cfg).unwrap();

        rt.block_on(async move {
            let mut s = TcpStream::connect(("127.0.0.1", proxy_port)).await.unwrap();
            let connect = format!("CONNECT 127.0.0.1:{echo_port} HTTP/1.1\r\nHost: 127.0.0.1:{echo_port}\r\n\r\n");
            s.write_all(connect.as_bytes()).await.unwrap();
            let mut head = [0u8; 64];
            let n = s.read(&mut head).await.unwrap();
            assert!(String::from_utf8_lossy(&head[..n]).contains("200"));

            s.write_all(b"HELLO").await.unwrap();
            let mut resp = [0u8; 5];
            s.read_exact(&mut resp).await.unwrap();
            assert_eq!(&resp, b"WORLD");
        });

        tokio::runtime::Runtime::new().unwrap().block_on(async {
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        });
        let list = ctrl.store().list(&FlowQuery::default());
        assert_eq!(list.total_count, 1);
        assert_eq!(list.flows[0].protocol, "TUNNEL");
        assert_eq!(list.flows[0].method, "CONNECT");

        ctrl.stop().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn websocket_masked_frames_and_sse_events_parse_cleanly() {
        let dir = temp_dir("ws_sse");
        let store = CaptureStore::new(dir.join("spool"), 100);
        let id = store
            .begin_flow(
                FlowSummary {
                    id: 0,
                    started_at_ms: 1000,
                    method: "GET".to_owned(),
                    scheme: "wss".to_owned(),
                    host: "ws.example.com".to_owned(),
                    path: "/chat".to_owned(),
                    url: "wss://ws.example.com/chat".to_owned(),
                    status: 101,
                    protocol: "WS".to_owned(),
                    content_type: String::new(),
                    req_bytes: 0,
                    resp_bytes: 0,
                    duration_ms: 0,
                    state: "active".to_owned(),
                    process_pid: None,
                    process_name: "node.exe".to_owned(),
                    process_path: String::new(),
                    message_count: 0,
                    error: None,
                },
                Vec::new(),
                &[],
            )
            .unwrap();

        // Client -> Server masked RFC 6455 text frame: "hi"
        let mask = [0x12u8, 0x34, 0x56, 0x78];
        let payload = b"hi";
        let mut frame = vec![0x81u8, 0x80 | 2];
        frame.extend_from_slice(&mask);
        frame.push(payload[0] ^ mask[0]);
        frame.push(payload[1] ^ mask[1]);

        let mut p_send = WsFrameParser::new("send");
        p_send.feed(&frame, |rec| store.append_ws_frame(id, rec));

        let detail = store.detail(id).unwrap();
        assert_eq!(detail.ws_frames.len(), 1);
        assert_eq!(detail.ws_frames[0].direction, "send");
        assert_eq!(detail.ws_frames[0].opcode, "text");
        assert_eq!(detail.ws_frames[0].preview, "hi");

        // Incremental SSE stream across chunk boundary
        let sse_id = store
            .begin_flow(
                FlowSummary {
                    id: 0,
                    started_at_ms: 2000,
                    method: "POST".to_owned(),
                    scheme: "https".to_owned(),
                    host: "api.openai.com".to_owned(),
                    path: "/v1/chat".to_owned(),
                    url: "https://api.openai.com/v1/chat".to_owned(),
                    status: 200,
                    protocol: "SSE".to_owned(),
                    content_type: "text/event-stream".to_owned(),
                    req_bytes: 0,
                    resp_bytes: 0,
                    duration_ms: 0,
                    state: "active".to_owned(),
                    process_pid: None,
                    process_name: String::new(),
                    process_path: String::new(),
                    message_count: 0,
                    error: None,
                },
                Vec::new(),
                &[],
            )
            .unwrap();

        let mut sse = SseStreamParser::new();
        sse.feed(b"id: 1\nevent: delta\ndata: hel", |ev| store.append_sse_event(sse_id, ev));
        sse.feed(b"lo\n\n", |ev| store.append_sse_event(sse_id, ev));
        sse.finish(|ev| store.append_sse_event(sse_id, ev));

        let sse_detail = store.detail(sse_id).unwrap();
        assert_eq!(sse_detail.sse_events.len(), 1);
        assert_eq!(sse_detail.sse_events[0].id.as_deref(), Some("1"));
        assert_eq!(sse_detail.sse_events[0].event.as_deref(), Some("delta"));
        assert_eq!(sse_detail.sse_events[0].data, "hello");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn self_loop_upstream_rejected_and_http_upstream_chains_cleanly() {
        let dir = temp_dir("upstream_chain");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        // Start a fake self-port reject test
        let mut loop_cfg = base_test_cfg();
        loop_cfg.port = 19876;
        loop_cfg.upstream_mode = "http".to_owned();
        loop_cfg.upstream_host = "127.0.0.1".to_owned();
        loop_cfg.upstream_port = 19876;
        assert!(ctrl.start(loop_cfg).is_err());

        // Start fake upstream HTTP CONNECT proxy + real origin
        let origin_port = rt.block_on(spawn_http_origin(|_req| async {
            hyper::Response::builder()
                .status(200)
                .body(http_body_util::Full::new(bytes::Bytes::from_static(b"via-upstream")))
                .unwrap()
        }));

        let upstream_port = rt.block_on(async {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let p = l.local_addr().unwrap().port();
            tokio::spawn(async move {
                while let Ok((mut cli, _)) = l.accept().await {
                    tokio::spawn(async move {
                        let mut buf = [0u8; 512];
                        let n = cli.read(&mut buf).await.unwrap();
                        let txt = String::from_utf8_lossy(&buf[..n]);
                        let target = txt
                            .lines()
                            .next()
                            .unwrap()
                            .split_whitespace()
                            .nth(1)
                            .unwrap()
                            .to_owned();
                        let mut dst = TcpStream::connect(target).await.unwrap();
                        cli.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                            .await
                            .unwrap();
                        let _ = tokio::io::copy_bidirectional(&mut cli, &mut dst).await;
                    });
                }
            });
            p
        });

        let mut cfg = base_test_cfg();
        cfg.upstream_mode = "http".to_owned();
        cfg.upstream_host = "127.0.0.1".to_owned();
        cfg.upstream_port = upstream_port;
        cfg.upstream_bypass = vec![];
        let proxy_port = ctrl.start(cfg).unwrap();

        rt.block_on(async move {
            let addr: SocketAddr = ([127, 0, 0, 1], proxy_port).into();
            let mut s = TcpStream::connect(addr).await.unwrap();
            let req = format!(
                "GET http://127.0.0.1:{origin_port}/chain HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nConnection: close\r\n\r\n"
            );
            s.write_all(req.as_bytes()).await.unwrap();
            let mut raw = Vec::new();
            s.read_to_end(&mut raw).await.unwrap();
            assert!(String::from_utf8_lossy(&raw).contains("via-upstream"));
        });

        ctrl.stop().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn large_body_spools_to_disk_and_ring_evicts_cleanly() {
        let dir = temp_dir("spool_evict");
        let spool = dir.join("spool");
        let store = CaptureStore::new(spool.clone(), 100);
        let big = vec![b'A'; 90 * 1024];

        let mut first_id = 0;
        for idx in 0..105 {
            let id = store
                .begin_flow(
                    FlowSummary {
                        id: 0,
                        started_at_ms: idx as u64,
                        method: "GET".to_owned(),
                        scheme: "http".to_owned(),
                        host: "big.example.com".to_owned(),
                        path: format!("/item/{idx}"),
                        url: format!("http://big.example.com/item/{idx}"),
                        status: 200,
                        protocol: "HTTP/1.1".to_owned(),
                        content_type: "text/plain".to_owned(),
                        req_bytes: 0,
                        resp_bytes: 0,
                        duration_ms: 5,
                        state: "completed".to_owned(),
                        process_pid: None,
                        process_name: String::new(),
                        process_path: String::new(),
                        message_count: 0,
                        error: None,
                    },
                    Vec::new(),
                    &[],
                )
                .unwrap();
            if idx == 0 {
                first_id = id;
                store.complete_flow(id, &big, big.len() as u64, FlowTiming::default(), None);
                assert!(spool.join(format!("flow_{id}_resp.bin")).is_file());
            } else {
                store.complete_flow(id, b"ok", 2, FlowTiming::default(), None);
            }
        }

        // First flow (>64KB spool) should be evicted at max=100 and its spool file deleted
        let list = store.list(&FlowQuery::default());
        assert_eq!(list.total_count, 100);
        assert!(store.detail(first_id).is_none());
        assert!(!spool.join(format!("flow_{first_id}_resp.bin")).exists());

        let _ = CertificateDer::from(vec![1u8]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn replay_and_repeat_flow_records_new_capture() {
        let dir = temp_dir("replay");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let origin_port = rt.block_on(spawn_http_origin(|req| async move {
            let method = req.method().as_str().to_owned();
            let path = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/").to_owned();
            let body = format!(r#"{{"method":"{method}","path":"{path}"}}"#);
            hyper::Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .body(http_body_util::Full::new(bytes::Bytes::from(body)))
                .unwrap()
        }));

        let first_id = ctrl
            .replay_request(ReplayRequest {
                method: "POST".to_owned(),
                url: format!("http://127.0.0.1:{origin_port}/api/replay?ok=1"),
                headers: vec![HeaderEntry {
                    name: "X-MioWire".to_owned(),
                    value: "v2".to_owned(),
                }],
                body: r#"{"ping":true}"#.to_owned(),
            })
            .unwrap();

        let d1 = ctrl.store().detail(first_id).unwrap();
        assert_eq!(d1.summary.status, 200);
        assert_eq!(d1.summary.process_name, "MioWire Replay");
        assert!(d1.response_body.text.contains("/api/replay?ok=1"));

        let second_id = ctrl.repeat_flow(first_id).unwrap();
        assert_ne!(first_id, second_id);
        let d2 = ctrl.store().detail(second_id).unwrap();
        assert_eq!(d2.summary.status, 200);
        assert_eq!(ctrl.store().list(&FlowQuery::default()).total_count, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[allow(deprecated)]
    fn tls_client_reject_records_visible_error_flow() {
        let dir = temp_dir("tls_reject");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let mut cfg = base_test_cfg();
        cfg.decrypt_https = true;
        let proxy_port = ctrl.start(cfg).unwrap();

        rt.block_on(async move {
            let mut tcp = TcpStream::connect(("127.0.0.1", proxy_port)).await.unwrap();
            tcp.write_all(b"CONNECT reject.example.test:443 HTTP/1.1\r\nHost: reject.example.test:443\r\n\r\n")
                .await
                .unwrap();
            let mut head = [0u8; 64];
            let n = tcp.read(&mut head).await.unwrap();
            assert!(String::from_utf8_lossy(&head[..n]).contains("200"));

            // Empty RootCertStore rejects our self-signed MioWire CA leaf certificate cleanly.
            let tls_cfg = std::sync::Arc::new(
                tokio_rustls::rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(
                    tokio_rustls::rustls::crypto::ring::default_provider(),
                ))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(tokio_rustls::rustls::RootCertStore::empty())
                .with_no_client_auth(),
            );
            let connector = tokio_rustls::TlsConnector::from(tls_cfg);
            let sn = tokio_rustls::rustls::pki_types::ServerName::try_from("reject.example.test").unwrap();
            assert!(connector.connect(sn, tcp).await.is_err());
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
        });

        let list = ctrl.store().list(&FlowQuery::default());
        assert_eq!(list.total_count, 1);
        assert_eq!(list.flows[0].protocol, "TLS-ERR");
        assert_eq!(list.flows[0].state, "error");
        assert!(list.flows[0].error.as_deref().unwrap_or("").contains("Root CA"));

        ctrl.stop().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_single_flow_removes_only_target() {
        let dir = temp_dir("delete_flow");
        let store = CaptureStore::new(dir.join("spool"), 100);
        let mk = |host: &str| FlowSummary {
            id: 0,
            started_at_ms: 1000,
            method: "GET".to_owned(),
            scheme: "https".to_owned(),
            host: host.to_owned(),
            path: "/".to_owned(),
            url: format!("https://{host}/"),
            status: 200,
            protocol: "H2".to_owned(),
            content_type: "application/json".to_owned(),
            req_bytes: 0,
            resp_bytes: 2,
            duration_ms: 5,
            state: "completed".to_owned(),
            process_pid: None,
            process_name: String::new(),
            process_path: String::new(),
            message_count: 0,
            error: None,
        };
        let id1 = store.begin_flow(mk("one.test"), Vec::new(), b"").unwrap();
        let id2 = store.begin_flow(mk("two.test"), Vec::new(), b"").unwrap();
        assert!(store.delete_flow(id1));
        assert!(!store.delete_flow(id1));
        let list = store.list(&FlowQuery::default());
        assert_eq!(list.total_count, 1);
        assert_eq!(list.flows[0].id, id2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
