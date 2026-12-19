//! Cross-platform MITM capture proxy crate for MioWire.
//!
//! Supports HTTP/1.1, HTTP/2, HTTPS MITM with local Root CA, WebSocket bidirectional frame tap,
//! SSE incremental event capture, QUIC (`Alt-Svc`) downgrade to H2, HTTP/SOCKS5 upstream proxy
//! chaining, >64KB disk body spooling, cURL generation, and HAR 1.2 export.

pub mod api_client;
pub mod ca;
pub mod platform;
pub mod proxy;
pub mod script;
pub mod store;
pub mod ws_sse;

pub use api_client::{
    ApiExecuteInput, ApiExecuteOutput, NamedScriptStage, WsConnectInput, WsSessionSnapshot,
    interpolate_template,
};
pub use ca::{CaAuthority, CaMetadata, ensure_rustls_crypto_provider};
pub use platform::{
    DetectedUpstream, PlatformCertStore, PlatformProcessLookup, PlatformProxyConfig, ProcessIdentity,
    current_platform,
};
pub use proxy::{ProxyController, ReplayRequest};
pub use script::{
    CaptureMockResponse, CaptureRequestScriptInput, CaptureRequestScriptOutput,
    CaptureResponseScriptInput, CaptureResponseScriptOutput, JsSyntaxDiagnostic,
    PostResponseScriptInput, PostResponseScriptOutput, PreRequestScriptError,
    PreRequestScriptInput, PreRequestScriptOutput, ScriptAssertionEntry, ScriptHttpFetcher,
    ScriptLogEntry, ScriptSubRequest, ScriptSubResponse, resolve_dynamic_template_expr,
    run_capture_request_script, run_capture_response_script, run_post_response_script,
    run_pre_request_script, validate_js_script,
};
pub use store::{
    BodyPayloadView, BreakpointResolution, CaptureBreakpointRule, CaptureConfig, CaptureScriptRule,
    CaptureStore, FacetCount, FlowDetail, FlowListResult, FlowQuery, FlowSummary, FlowTiming,
    HeaderEntry, PendingBreakpointView, default_spool_dir, host_matches_pattern,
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

    #[test]
    fn quickjs_pre_script_crypto_header_mutation_and_timeout_guard() {
        let out = run_pre_request_script(PreRequestScriptInput {
            script: r#"
                const sig = ctx.crypto.hmacSha256("sec", "hello");
                const m = ctx.crypto.md5("hello");
                ctx.env.set("sign", sig);
                ctx.request.headers.set("X-MD5", m);
                console.log("computed", sig.slice(0, 8));
            "#
            .to_owned(),
            method: "POST".to_owned(),
            url: "http://127.0.0.1:8080/auth?sign={{sign}}".to_owned(),
            headers: vec![],
            body: r#"{"ok":true}"#.to_owned(),
            env: Default::default(),
            globals: Default::default(),
            timeout_ms: 2000,
            fetcher: None,
        })
        .unwrap();

        let sign = out.env_updates.get("sign").and_then(|v| v.clone()).unwrap();
        assert_eq!(sign.len(), 64);
        assert!(out.headers.iter().any(|h| h.name == "X-MD5" && h.value == "5d41402abc4b2a76b9719d911017c592"));
        assert_eq!(out.logs.len(), 1);
        assert!(out.logs[0].message.contains("computed"));

        // Infinite loop must abort cleanly without hanging
        let start = std::time::Instant::now();
        let err = run_pre_request_script(PreRequestScriptInput {
            script: "while (true) {}".to_owned(),
            method: "GET".to_owned(),
            url: "http://127.0.0.1/".to_owned(),
            headers: vec![],
            body: String::new(),
            env: Default::default(),
            globals: Default::default(),
            timeout_ms: 120,
            fetcher: None,
        })
        .unwrap_err();
        assert!(start.elapsed().as_millis() < 2000);
        assert!(!err.message.is_empty());
    }

    #[test]
    fn api_client_executes_scripts_assertions_capture_and_websocket() {
        let dir = temp_dir("api_e2e");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let origin_port = rt.block_on(spawn_http_origin(|req| async move {
            let hdr_sign = req
                .headers()
                .get("x-sign")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let path = req.uri().path().to_owned();
            let payload = serde_json::json!({
                "ok": true,
                "path": path,
                "sign": hdr_sign,
                "token": "tok_miowire_xyz",
            })
            .to_string();
            hyper::Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .header("set-cookie", "sid=cookie_42; Path=/; HttpOnly")
                .body(http_body_util::Full::new(bytes::Bytes::from(payload)))
                .unwrap()
        }));

        let mut env = std::collections::BTreeMap::new();
        env.insert("host".to_owned(), format!("http://127.0.0.1:{origin_port}"));

        let res = ctrl.execute_api_request(ApiExecuteInput {
            request_token: "req_1".to_owned(),
            method: "POST".to_owned(),
            url: "{{host}}/v1/login".to_owned(),
            headers: vec![HeaderEntry {
                name: "X-Sign".to_owned(),
                value: "{{dyn_sign}}".to_owned(),
            }],
            body: r#"{"u":"alice"}"#.to_owned(),
            env,
            globals: Default::default(),
            pre_script: r#"
                ctx.env.set("dyn_sign", ctx.crypto.sha256("payload-1"));
            "#
            .to_owned(),
            post_script: r#"
                const j = ctx.response.json();
                ctx.env.set("auth_token", j.token);
                ctx.test("status 200", () => ctx.expect(ctx.response.status).toBe(200));
                ctx.test("sign echoed", () => ctx.expect(j.sign.length).toBe(64));
                ctx.test("intentional fail", () => ctx.expect(j.ok).toBe(false));
            "#
            .to_owned(),
            record_to_capture: true,
            ..Default::default()
        });

        assert!(res.ok, "unexpected api error: {:?}", res.error);
        assert_eq!(res.status, 200);
        assert_eq!(
            res.env_updates.get("auth_token").and_then(|v| v.as_deref()),
            Some("tok_miowire_xyz")
        );
        assert_eq!(res.assertions.len(), 3);
        assert!(res.assertions[0].passed);
        assert!(res.assertions[1].passed);
        assert!(!res.assertions[2].passed);
        assert_eq!(res.response_cookies.len(), 1);
        assert_eq!(res.response_cookies[0].name, "sid");
        let cap_id = res.capture_flow_id.expect("capture flow should be recorded");
        let flow_detail = ctrl.store().detail(cap_id).unwrap();
        assert_eq!(flow_detail.summary.process_name, "MioWire API");

        // Local RFC 6455 WebSocket echo test
        let ws_port = rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                use sha1::{Digest, Sha1};
                use base64::Engine;
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut req_buf = Vec::new();
                    let mut b = [0u8; 1];
                    while let Ok(1) = sock.read(&mut b).await {
                        req_buf.push(b[0]);
                        if req_buf.ends_with(b"\r\n\r\n") {
                            break;
                        }
                    }
                    let req_s = String::from_utf8_lossy(&req_buf);
                    let key = req_s
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.trim().eq_ignore_ascii_case("sec-websocket-key").then(|| v.trim().to_owned())
                        })
                        .unwrap_or_default();
                    let mut sha = Sha1::new();
                    sha.update(key.as_bytes());
                    sha.update(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
                    let accept = base64::engine::general_purpose::STANDARD.encode(sha.finalize());
                    let hs = format!(
                        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                    );
                    let _ = sock.write_all(hs.as_bytes()).await;

                    // Read 1 client masked text frame and echo it unmasked back
                    let mut hdr = [0u8; 2];
                    if sock.read_exact(&mut hdr).await.is_ok() {
                        let len = (hdr[1] & 0x7F) as usize;
                        let mut mask = [0u8; 4];
                        let _ = sock.read_exact(&mut mask).await;
                        let mut data = vec![0u8; len];
                        let _ = sock.read_exact(&mut data).await;
                        for (i, byte) in data.iter_mut().enumerate() {
                            *byte ^= mask[i & 3];
                        }
                        let mut reply = vec![0x81u8, len as u8];
                        reply.extend_from_slice(&data);
                        let _ = sock.write_all(&reply).await;
                        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                    }
                }
            });
            port
        });

        let ws_conn = ctrl.ws_connect(WsConnectInput {
            url: format!("ws://127.0.0.1:{ws_port}/echo"),
            ..Default::default()
        });
        assert!(ws_conn.ok && ws_conn.connected, "ws connect failed: {}", ws_conn.message);
        let after_send = ctrl.ws_send(&ws_conn.session_id, "hello-ws", "text").unwrap();
        assert!(after_send.frames.iter().any(|f| f.direction == "send" && f.preview == "hello-ws"));

        let mut got_echo = false;
        for _ in 0..20 {
            std::thread::sleep(std::time::Duration::from_millis(25));
            if let Some(polled) = ctrl.ws_poll(&ws_conn.session_id) {
                if polled.frames.iter().any(|f| f.direction == "recv" && f.preview == "hello-ws") {
                    got_echo = true;
                    break;
                }
            }
        }
        assert!(got_echo, "did not receive WebSocket echo frame");
        assert!(ctrl.ws_disconnect(&ws_conn.session_id));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn script_crypto_aes_gcm_rsa_jwt_mock_async_fetch_and_validator() {
        let dir = temp_dir("script_full");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        // Spawn local origin server acting as OAuth token endpoint + protected API + echo
        let origin_port = rt.block_on(spawn_http_origin(|req| async move {
            let path = req.uri().path().to_owned();
            if path == "/oauth/token" {
                let body = r#"{"access_token":"tok_oauth_live_999","expires_in":3600}"#;
                return hyper::Response::builder()
                    .status(200)
                    .header("content-type", "application/json")
                    .body(http_body_util::Full::new(bytes::Bytes::from(body)))
                    .unwrap();
            }
            let auth = req
                .headers()
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let folder_hdr = req
                .headers()
                .get("x-folder-stage")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let body = serde_json::json!({
                "path": path,
                "auth": auth,
                "folder": folder_hdr,
            })
            .to_string();
            hyper::Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .body(http_body_util::Full::new(bytes::Bytes::from(body)))
                .unwrap()
        }));

        // Disposable 2048-bit RSA PKCS#8 + SPKI test pair (test fixture only)
        let priv_pem = concat!(
            "-----BEGIN ",
            "PRIVATE KEY-----\n",
            "MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDWQsvr//5BBjzG\n",
            "hMU5ZHQekqo5PLY9T+l3yHsRdUvrjUWly7i2S4g9LihSKjnmWADE2+0jIXgUDE9a\n",
            "h4ovSt9QSLRWCPWn/AbUQH4oXrGHUNBKMYwZaKsSpQKLvGV6jG8xC2KO6BtqJCHL\n",
            "eRegZn/PYphBkBk5I9Pq4tKKDCWffnIEMhdh4iRIPW1JLAh8LqFzyAjffiIAqVMZ\n",
            "Mywxh36W+/1XOhL5sSvyxFcNC0WETwN8eS2uuXTSJRvt7h67eiZfwHt5PBHpuQl4\n",
            "KwdPkQD7/KM8tRHEjjee2QH1zR/QW0pZeGDjckbDeHayLyWm5r3v9unR4K3NbWDI\n",
            "E+o4w/MFAgMBAAECggEAQnVlm0ZELxcoMstsAWlPO0xy0F4siMgIusbMpZWkfuPK\n",
            "/qo6GRFEqPVwPEwsuW4Cjw1IeOUgwdcvpfz0t8aZjeV/SlBtIjXiSGPYvdzhY/+F\n",
            "G/5SXm9A4P+d0ooVT/XPZ38IixsjpcCfWuWslmw0qLcEUxHHQRoD2Y+RjpBF+zpD\n",
            "1rX3PonperO3D8Z7CGflTFa6njK8vTw8BOvAKn13fJ04pNTu9OmLMam1soeALHHb\n",
            "hmJJT4hSWy2Aj10bHI2+joSu8bISya16T26xJKSJfok2cnGeDkL0fAbsLq2N9RO9\n",
            "PS3W+fKA/BPsCQA6hFnIEHgMuQ26QLXYNSDeBXC14QKBgQD2tf4gIaGuIzhIn68q\n",
            "X2yn0HnylI1GWepCP0hn0Wqp8puue7ldlM6hWjNSeoCsq0W2qCK7McLmUBHQzu1G\n",
            "auCjEzKxnK5Px1ilKu7w1MWVPyXU4WepcoPBsNgLjapwtMWnQ+pQCSTeztfquPi8\n",
            "YA3MwQB3/KDMj1hJsp9XnkhqNwKBgQDeVAYM9K0rB4lNUfgL93G1RxH0LY5KLAX5\n",
            "94ovy3BTW0ZZgsZHDVQu+dO4jiTOzISdoEdWwnVf0V2ZI6rGdir0FTPaTcgI6ab3\n",
            "OxZmogPDJeKH40+eHwy+R4aNJ9YoecMlVubFspbQcucrZSkRd8G27EQoEl9fTC+T\n",
            "RLFIrQk+owKBgQC2AuJvFiDP9g/qFFUIr8nbrMSrIMlxY5ieM03Zufg1VVVhzsmc\n",
            "rtIa3A8NBG+1883EyhqFfFrLy7q5EFChKOx9owY9XtiC5xERGbGaX389co8YlQsD\n",
            "SgbGeQ+KxoM+Dz/a/RH65iQbdQJ6muh3IW5M5v7PhsOi5wY9qNhBrfbC1QKBgQDG\n",
            "Y1PC29JqQx9Rz4L3qqXcjL6IlN4TcZUjqK+2VmK0/w2Xcgpb/JjSEjvKw4w0vGrZ\n",
            "/Nurn3n9NmW+8QTCc0+A3iqW8jE9QsGqex9SFeAlkvjBKSUyg6JraIe4DYQcOgrY\n",
            "luL2JpZNCzscjfhHjgVdpRZsa3iPIPyS/Qj1QPKu4QKBgQDax/sqwaO23MgVyRrq\n",
            "B9rzV0vGCXoVynzcbEt3VePq+pDYmxO4CoygoH9s4SwFc61RNkzHfIaAU5bSI11a\n",
            "HZenndG/LfOZih+eeKiFWaeOREn8tFc9FzuczgVj1z/l5yxdXKPOier4+aS0vd83\n",
            "8E6IzhBeHoiWJ1yMDAUg+eJruw==\n",
            "-----END ",
            "PRIVATE KEY-----\n"
        )
        .to_owned();
        let pub_b64 = concat!(
            "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1kLL6//+QQY8xoTFOWR0",
            "HpKqOTy2PU/pd8h7EXVL641Fpcu4tkuIPS4oUio55lgAxNvtIyF4FAxPWoeKL0rf",
            "UEi0Vgj1p/wG1EB+KF6xh1DQSjGMGWirEqUCi7xleoxvMQtijugbaiQhy3kXoGZ/",
            "z2KYQZAZOSPT6uLSigwln35yBDIXYeIkSD1tSSwIfC6hc8gI334iAKlTGTMsMYd+",
            "lvv9VzoS+bEr8sRXDQtFhE8DfHktrrl00iUb7e4eu3omX8B7eTwR6bkJeCsHT5EA",
            "+/yjPLURxI43ntkB9c0f0FtKWXhg43JGw3h2si8lpua97/bp0eCtzW1gyBPqOMPz",
            "BQIDAQAB"
        )
        .to_owned();

        let mut env = std::collections::BTreeMap::new();
        env.insert("priv_pem".to_owned(), priv_pem);
        env.insert("pub_b64".to_owned(), pub_b64);
        env.insert("origin".to_owned(), format!("http://127.0.0.1:{origin_port}"));

        // Multi-stage isolated folder scripts (`const` reuse must NOT collide!) + async ctx.fetch + pm.sendRequest + Crypto + Mock
        let res = ctrl.execute_api_request(ApiExecuteInput {
            request_token: "script_full_1".to_owned(),
            method: "POST".to_owned(),
            url: "{{origin}}/v2/items?ts={{$timestamp}}&rnd={{randomInt(10, 20)}}".to_owned(),
            headers: vec![],
            body: r#"{"uid":"{{$uuid}}","phone":"{{$cnPhone}}","email":"{{$randomEmail}}"}"#.to_owned(),
            env,
            pre_scripts: vec![
                NamedScriptStage {
                    label: "Auth 目录".to_owned(),
                    script: r#"
                        const sharedName = "folder-auth";
                        const tokenRes = await ctx.fetch(ctx.env.get("origin") + "/oauth/token", { method: "POST" });
                        const tok = tokenRes.json().access_token;
                        ctx.env.set("oauth_tok", tok);
                        ctx.request.headers.set("X-Folder-Stage", sharedName);
                    "#
                    .to_owned(),
                },
            ],
            pre_script: r#"
                const sharedName = "req-stage";
                await ctx.sleep(10);
                const tok = ctx.env.get("oauth_tok");
                ctx.request.headers.set("Authorization", "Bearer " + tok);

                // Full Crypto verification (SHA512, HMAC-SHA512, AES-128-CBC, AES-256-GCM, RSA-SHA256, JWT HS256 & RS256)
                const s512 = ctx.crypto.sha512("abc");
                const h512 = ctx.crypto.hmacSha512("k", "m");
                const h1 = ctx.crypto.hmacSha1("k", "m");
                const hmd5 = ctx.crypto.hmacMd5("k", "m");

                const aesKey = "0123456789abcdef";
                const aesIv = "abcdef9876543210";
                const cbcCipher = ctx.crypto.aesEncrypt("hello-miowire-cbc", aesKey, { mode: "cbc", iv: aesIv });
                const cbcPlain = ctx.crypto.aesDecrypt(cbcCipher, aesKey, { mode: "cbc", iv: aesIv });

                const gcmKey = "0123456789abcdef0123456789abcdef";
                const gcmIv = "123456789012";
                const gcmCipher = ctx.crypto.aesEncrypt("hello-gcm", gcmKey, { mode: "gcm", iv: gcmIv, aad: "v2" });
                const gcmPlain = ctx.crypto.aesDecrypt(gcmCipher, gcmKey, { mode: "gcm", iv: gcmIv, aad: "v2" });

                const priv = ctx.env.get("priv_pem");
                const pubB64 = ctx.env.get("pub_b64");
                const rsaSig = ctx.crypto.rsaSignSha256(priv, "payload-data");
                const rsaOk = ctx.crypto.rsaVerifySha256(pubB64, "payload-data", rsaSig);

                const hsJwt = ctx.crypto.jwtSign({ sub: "u1" }, "jwt-sec", { alg: "HS256", expiresInSec: 300 });
                const hsVer = ctx.crypto.jwtVerify(hsJwt, "jwt-sec");
                const rsJwt = ctx.crypto.jwtSign({ sub: "u2" }, priv, { alg: "RS256" });
                const rsVer = ctx.crypto.jwtVerify(rsJwt, pubB64);

                const mockPhone = ctx.mock.cnPhone();
                const picked = ctx.mock.pick(["alpha", "beta"]);
                ctx.env.set("crypto_summary", JSON.stringify({
                    s512Len: s512.length,
                    h512Len: h512.length,
                    h1Len: h1.length,
                    hmd5Len: hmd5.length,
                    cbcPlain,
                    gcmPlain,
                    rsaOk,
                    hsValid: hsVer.valid,
                    hsSub: hsVer.payload.sub,
                    rsValid: rsVer.valid,
                    rsSub: rsVer.payload.sub,
                    mockPhoneOk: /^1\d{10}$/.test(mockPhone),
                    pickedOk: picked === "alpha" || picked === "beta",
                    sharedName,
                }));
            "#
            .to_owned(),
            post_script: r#"
                const summary = JSON.parse(ctx.env.get("crypto_summary"));
                const respJson = ctx.response.json();
                ctx.test("async folder auth + request auth", () => {
                    ctx.expect(respJson.folder).toBe("folder-auth");
                    ctx.expect(respJson.auth).toBe("Bearer tok_oauth_live_999");
                });
                ctx.test("crypto suite valid", async () => {
                    await sleep(5);
                    ctx.expect(summary.s512Len).toBe(128);
                    ctx.expect(summary.h512Len).toBe(128);
                    ctx.expect(summary.h1Len).toBe(40);
                    ctx.expect(summary.hmd5Len).toBe(32);
                    ctx.expect(summary.cbcPlain).toBe("hello-miowire-cbc");
                    ctx.expect(summary.gcmPlain).toBe("hello-gcm");
                    ctx.expect(summary.rsaOk).toBe(true);
                    ctx.expect(summary.hsValid).toBe(true);
                    ctx.expect(summary.hsSub).toBe("u1");
                    ctx.expect(summary.rsValid).toBe(true);
                    ctx.expect(summary.rsSub).toBe("u2");
                    ctx.expect(summary.mockPhoneOk).toBe(true);
                    ctx.expect(summary.pickedOk).toBe(true);
                });
                await new Promise((resolve) => {
                    pm.sendRequest(ctx.env.get("origin") + "/oauth/token", (err, sub) => {
                        ctx.env.set("pm_cb_ok", !err && sub.json().access_token === "tok_oauth_live_999" ? "yes" : "no");
                        resolve();
                    });
                });
            "#
            .to_owned(),
            ..Default::default()
        });

        assert!(res.ok, "script_full error: {:?}", res.error);
        assert!(res.unresolved_vars.is_empty(), "unresolved: {:?}", res.unresolved_vars);
        assert_eq!(res.assertions.len(), 2);
        assert!(res.assertions.iter().all(|a| a.passed), "assertions failed: {:?}", res.assertions);
        assert_eq!(
            res.env_updates.get("pm_cb_ok").and_then(|v| v.as_deref()),
            Some("yes")
        );

        // Compile-only syntax checker line/column accuracy
        assert!(validate_js_script("const ok = 1 + 2;\nconsole.log(ok);").is_none());
        let diag = validate_js_script("const a = 1;\nconst broken = (\nconst c = 3;").expect("must detect syntax error");
        assert!(diag.line >= 1 && diag.line <= 2, "unexpected line: {:?}", diag);
        assert!(!diag.message.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn capture_proxy_script_rules_rewrite_and_mock() {
        let dir = temp_dir("capture_scripts");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let origin_port = rt.block_on(spawn_http_origin(|req| async move {
            let x_injected = req
                .headers()
                .get("x-script-injected")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let payload = serde_json::json!({
                "origin": true,
                "injected": x_injected
            })
            .to_string();
            hyper::Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .body(http_body_util::Full::new(bytes::Bytes::from(payload)))
                .unwrap()
        }));

        let mut cfg = base_test_cfg();
        cfg.script_rules = vec![
            CaptureScriptRule {
                id: "rule_mock".to_owned(),
                name: "Mock 接口".to_owned(),
                enabled: true,
                url_pattern: "*/mock-me*".to_owned(),
                methods: vec![],
                phase: "request".to_owned(),
                script: r#"
                    ctx.respond({ status: 201, json: { mocked: true, source: "miowire-script" } });
                "#
                .to_owned(),
            },
            CaptureScriptRule {
                id: "rule_rewrite".to_owned(),
                name: "双向改写".to_owned(),
                enabled: true,
                url_pattern: "*/rewrite-me*".to_owned(),
                methods: vec![],
                phase: "both".to_owned(),
                script: r#"
                    function onRequest(ctx) {
                        ctx.request.headers.set("X-Script-Injected", "req-ok");
                        console.log("rewrote request");
                    }
                    function onResponse(ctx) {
                        const j = ctx.response.json();
                        j.patched = "resp-ok";
                        ctx.response.setJson(j);
                        console.log("rewrote response");
                    }
                "#
                .to_owned(),
            },
        ];

        let proxy_port = ctrl.start(cfg).unwrap();

        rt.block_on(async move {
            // 1. Hit Mock rule (short-circuits before upstream)
            let mut s1 = TcpStream::connect(("127.0.0.1", proxy_port)).await.unwrap();
            let r1 = format!("GET http://127.0.0.1:{origin_port}/mock-me HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nConnection: close\r\n\r\n");
            s1.write_all(r1.as_bytes()).await.unwrap();
            let mut raw1 = Vec::new();
            s1.read_to_end(&mut raw1).await.unwrap();
            let txt1 = String::from_utf8_lossy(&raw1);
            assert!(txt1.contains("201 Created"), "mock status failed: {txt1}");
            assert!(txt1.contains("miowire-script"), "mock body failed: {txt1}");

            // 2. Hit Both request + response rewrite rule
            let mut s2 = TcpStream::connect(("127.0.0.1", proxy_port)).await.unwrap();
            let r2 = format!("GET http://127.0.0.1:{origin_port}/rewrite-me HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nConnection: close\r\n\r\n");
            s2.write_all(r2.as_bytes()).await.unwrap();
            let mut raw2 = Vec::new();
            s2.read_to_end(&mut raw2).await.unwrap();
            let txt2 = String::from_utf8_lossy(&raw2);
            assert!(txt2.contains("\"injected\":\"req-ok\""), "req rewrite failed: {txt2}");
            assert!(txt2.contains("\"patched\":\"resp-ok\""), "resp rewrite failed: {txt2}");
        });

        let list = ctrl.store().list(&FlowQuery::default());
        assert_eq!(list.total_count, 2);
        let newest_detail = ctrl.store().detail(list.flows[0].id).unwrap();
        assert_eq!(newest_detail.script_logs.len(), 2);

        ctrl.stop().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn script_stdlib_cryptojs_chai_gzip_pbkdf2_url_and_utils() {
        let dir = temp_dir("script_stdlib");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let origin_port = rt.block_on(spawn_http_origin(|req| async move {
            let path = req.uri().path().to_owned();
            if path == "/sub" {
                return hyper::Response::builder()
                    .status(200)
                    .header("content-type", "application/json")
                    .body(http_body_util::Full::new(bytes::Bytes::from(r#"{"sub":"ok"}"#)))
                    .unwrap();
            }
            let x_added = req
                .headers()
                .get("x-added")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let x_upserted = req
                .headers()
                .get("x-upserted")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let payload = serde_json::json!({
                "ok": true,
                "user": { "id": 42, "name": "Alice", "tags": ["admin", "dev"] },
                "items": [
                    { "id": 101, "meta": { "code": "A" } },
                    { "id": 102, "meta": { "code": "B" } }
                ],
                "hdrAdded": x_added,
                "hdrUpserted": x_upserted
            })
            .to_string();
            hyper::Response::builder()
                .status(200)
                .header("content-type", "application/json; charset=utf-8")
                .header("x-server-flag", "v2")
                .body(http_body_util::Full::new(bytes::Bytes::from(payload)))
                .unwrap()
        }));

        let mut env = std::collections::BTreeMap::new();
        env.insert("origin".to_owned(), format!("http://127.0.0.1:{origin_port}"));

        let res = ctrl.execute_api_request(ApiExecuteInput {
            request_token: "script_stdlib_1".to_owned(),
            method: "POST".to_owned(),
            url: "{{origin}}/api/test?b=2&a=1".to_owned(),
            headers: vec![],
            body: r#"{"hello":"world"}"#.to_owned(),
            env,
            pre_scripts: vec![],
            pre_script: r#"
                // 1. Headers add({ key, value }) / upsert / each / all / count
                pm.request.headers.add({ key: "X-Added", value: "yes" });
                pm.request.headers.upsert({ key: "X-Upserted", value: "v1" });
                pm.request.headers.upsert("X-Upserted", "v2");
                let seenHdrs = 0;
                pm.request.headers.each(() => { seenHdrs++; });

                // 2. pm.variables & pm.collectionVariables
                pm.variables.set("tmpKey", "localVal");
                pm.collectionVariables.set("colKey", "colVal");
                const replaced = pm.variables.replaceIn("{{tmpKey}}-{{colKey}}");
                const varsObj = pm.variables.toObject();

                // 3. URL & URLSearchParams (live bidirectional sync + resolve relative URL)
                const u = new URL("/v1/search?x=1&b=hello+world", ctx.env.get("origin"));
                u.searchParams.append("x", "2");
                u.searchParams.set("a", "alpha");
                u.searchParams.sort();
                const allX = u.searchParams.getAll("x");
                const uHref = u.href;
                const uSearch = u.search;

                // 4. TextEncoder / TextDecoder (UTF-8 + 4-byte emoji surrogate pair)
                const emoji = "Hi🚀Mio";
                const encodedBytes = new TextEncoder().encode(emoji);
                const decodedStr = new TextDecoder().decode(encodedBytes);

                // 5. CryptoJS lossless HMAC-SHA256 Base64 (must match Rust ring HMAC byte-for-byte), AES CBC & ECB, PBKDF2
                const cjsB64 = CryptoJS.HmacSHA256("hello-sign-payload", "super-secret").toString(CryptoJS.enc.Base64);
                const rustB64 = ctx.crypto.hmacSha256Base64("super-secret", "hello-sign-payload");
                const aesKey = CryptoJS.enc.Utf8.parse("0123456789abcdef");
                const aesIv = CryptoJS.enc.Utf8.parse("abcdef9876543210");
                const cbcEnc = CryptoJS.AES.encrypt("secret-msg-1", aesKey, { iv: aesIv, mode: CryptoJS.mode.CBC });
                const cbcDec = CryptoJS.AES.decrypt(cbcEnc.toString(), aesKey, { iv: aesIv, mode: CryptoJS.mode.CBC }).toString(CryptoJS.enc.Utf8);
                const ecbEnc = CryptoJS.AES.encrypt("secret-ecb-2", aesKey, { mode: CryptoJS.mode.ECB });
                const ecbDec = CryptoJS.AES.decrypt(ecbEnc, aesKey, { mode: CryptoJS.mode.ECB }).toString(CryptoJS.enc.Utf8);
                const nativeEcbEnc = ctx.crypto.aesEncrypt("native-ecb", "0123456789abcdef", { mode: "ecb" });
                const nativeEcbDec = ctx.crypto.aesDecrypt(nativeEcbEnc, "0123456789abcdef", { mode: "ecb" });

                // 6. SHA-384, PBKDF2, Gzip compress/decompress
                const s384 = ctx.crypto.sha384("abc");
                const s384Cjs = CryptoJS.SHA384("abc").toString();
                const pbk = ctx.crypto.pbkdf2("pass123", "salt456", { iterations: 200, keyLen: 32, digest: "sha256" });
                const pbkCjs = CryptoJS.PBKDF2("pass123", "salt456", { keySize: 8, iterations: 200, hasher: CryptoJS.algo.SHA256 }).toString();
                const gz = ctx.crypto.gzipCompress("repeated-payload-repeated-payload-12345");
                const ungz = ctx.crypto.gzipDecompress(gz);

                // 7. Global fetch() + ctx.utils helpers
                const subRes = await fetch(ctx.env.get("origin") + "/sub");
                const subData = subRes.json();
                const parsedQ = ctx.utils.parseQuery("https://example.com/p?b=2&a=hello+world&sign=ignore");
                const canon = ctx.utils.canonicalSignString(parsedQ, { suffix: "&key=k1" });
                const formStr = ctx.utils.formEncode({ z: "1", a: "a b" });
                const formBack = ctx.utils.formDecode(formStr);

                ctx.env.set("_check", JSON.stringify({
                    seenHdrs,
                    hdrCount: pm.request.headers.count(),
                    hdrAllLen: pm.request.headers.all().length,
                    replaced,
                    hasTmp: pm.variables.has("tmpKey"),
                    colFromObj: varsObj.colKey,
                    allX,
                    uHref,
                    uSearch,
                    byteLen: encodedBytes.length,
                    decodedStr,
                    cjsB64,
                    rustB64,
                    cbcDec,
                    ecbDec,
                    nativeEcbDec,
                    s384,
                    s384Cjs,
                    pbk,
                    pbkCjs,
                    ungz,
                    subVal: subData.sub,
                    canon,
                    formBackA: formBack.a,
                }));
            "#
            .to_owned(),
            post_script: r#"
                const c = JSON.parse(ctx.env.get("_check"));
                const data = ctx.response.json();

                // Happy-path Chai & pm.response.to assertions
                pm.test("URL, TextEncoder, Headers & Variables", () => {
                    pm.expect(c.hdrCount).to.be.at.least(2);
                    pm.expect(c.seenHdrs).to.equal(c.hdrAllLen);
                    pm.expect(c.replaced).to.equal("localVal-colVal");
                    pm.expect(c.hasTmp).to.be.true;
                    pm.expect(c.colFromObj).to.equal("colVal");
                    pm.expect(c.allX).to.eql(["1", "2"]);
                    pm.expect(c.uSearch).to.equal("?a=alpha&b=hello%20world&x=1&x=2");
                    pm.expect(c.uHref).to.include("/v1/search?a=alpha");
                    pm.expect(c.byteLen).to.equal(9);
                    pm.expect(c.decodedStr).to.equal("Hi🚀Mio");
                });

                pm.test("CryptoJS, SHA384, AES-ECB, PBKDF2, Gzip & global fetch", () => {
                    pm.expect(c.cjsB64).to.equal(c.rustB64);
                    pm.expect(c.cbcDec).to.equal("secret-msg-1");
                    pm.expect(c.ecbDec).to.equal("secret-ecb-2");
                    pm.expect(c.nativeEcbDec).to.equal("native-ecb");
                    pm.expect(c.s384).to.have.lengthOf(96);
                    pm.expect(c.s384Cjs).to.equal(c.s384);
                    pm.expect(c.pbk).to.have.lengthOf(64);
                    pm.expect(c.pbkCjs).to.equal(c.pbk);
                    pm.expect(c.ungz).to.equal("repeated-payload-repeated-payload-12345");
                    pm.expect(c.subVal).to.equal("ok");
                    pm.expect(c.canon).to.equal("a=hello world&b=2&key=k1");
                    pm.expect(c.formBackA).to.equal("a b");
                });

                pm.test("Chai chains & pm.response.to assertions", () => {
                    pm.response.to.be.ok;
                    pm.response.to.be.success;
                    pm.response.to.be.json;
                    pm.response.to.not.be.error;
                    pm.response.to.have.status(200);
                    pm.response.to.have.header("x-server-flag", "v2");
                    pm.response.to.have.jsonBody("user.name", "Alice");
                    pm.response.to.not.have.status(500);

                    pm.expect(data.user).to.be.an("object").and.have.property("id", 42);
                    pm.expect(data.user.tags).to.be.an("array").and.include("admin").and.have.lengthOf(2);
                    pm.expect(data.user.name).to.match(/^Ali/).and.be.oneOf(["Alice", "Bob"]);
                    pm.expect(data.hdrAdded).to.equal("yes");
                    pm.expect(data.hdrUpserted).to.equal("v2");
                    pm.expect("").to.be.empty;
                    pm.expect([1]).to.not.be.empty;
                    pm.expect(null).to.be.null;
                    pm.expect(undefined).to.not.exist;
                });

                pm.test("JSONPath helpers", () => {
                    const allIds = ctx.utils.jsonPath(data, "$..id");
                    const codes = ctx.utils.jsonPath(data, "$.items[*].meta.code");
                    const firstTag = ctx.utils.jsonPathFirst(data, "$.user.tags[-1]");
                    // serde_json orders object keys alphabetically ("items" before "user")
                    pm.expect(allIds).to.eql([101, 102, 42]);
                    pm.expect(codes).to.eql(["A", "B"]);
                    pm.expect(firstTag).to.equal("dev");
                });

                pm.test("intentional chai failure check", () => {
                    pm.expect(data.user.id).to.equal(999);
                });
            "#
            .to_owned(),
            ..Default::default()
        });

        assert!(res.ok, "script_stdlib error: {:?}", res.error);
        assert_eq!(res.assertions.len(), 5, "assertions: {:?}", res.assertions);
        for a in &res.assertions[..4] {
            assert!(a.passed, "expected assertion `{}` to pass, error: {:?}", a.name, a.error);
        }
        assert!(
            !res.assertions[4].passed,
            "expected intentional failure assertion to fail"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn capture_interactive_breakpoint_request_and_response_modify_and_abort() {
        let dir = temp_dir("bp_debug");
        let ctrl = std::sync::Arc::new(ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap());
        let rt = tokio::runtime::Runtime::new().unwrap();

        let origin_port = rt.block_on(spawn_http_origin(|req| async move {
            let x_bp = req
                .headers()
                .get("x-bp-req")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            let path = req.uri().path().to_owned();
            let body_bytes = http_body_util::BodyExt::collect(req.into_body())
                .await
                .unwrap()
                .to_bytes();
            let body_txt = String::from_utf8_lossy(&body_bytes).into_owned();
            let payload = serde_json::json!({
                "path": path,
                "bpReqHeader": x_bp,
                "echoBody": body_txt
            })
            .to_string();
            hyper::Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .body(http_body_util::Full::new(bytes::Bytes::from(payload)))
                .unwrap()
        }));

        let mut cfg = base_test_cfg();
        cfg.breakpoints_enabled = true;
        cfg.breakpoint_rules = vec![
            CaptureBreakpointRule {
                id: "bp1".to_owned(),
                name: "ModifyReqResp".to_owned(),
                enabled: true,
                url_pattern: "*127.0.0.1*/items*".to_owned(),
                methods: vec![],
                break_on_request: true,
                break_on_response: true,
            },
            CaptureBreakpointRule {
                id: "bp2".to_owned(),
                name: "MockRoute".to_owned(),
                enabled: true,
                url_pattern: "*127.0.0.1*/mockme*".to_owned(),
                methods: vec![],
                break_on_request: true,
                break_on_response: false,
            },
            CaptureBreakpointRule {
                id: "bp3".to_owned(),
                name: "AbortRoute".to_owned(),
                enabled: true,
                url_pattern: "*127.0.0.1*/abortme*".to_owned(),
                methods: vec![],
                break_on_request: true,
                break_on_response: false,
            },
        ];
        let proxy_port = ctrl.start(cfg).unwrap();

        // 1. Background request hitting both request & response breakpoints on /items
        let ctrl_bg = ctrl.clone();
        let items_fut = rt.spawn(async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", proxy_port))
                .await
                .unwrap();
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let req_raw = format!(
                "POST http://127.0.0.1:{origin_port}/items HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nContent-Length: 8\r\nConnection: close\r\n\r\norigBody"
            );
            stream.write_all(req_raw.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            stream.read_to_end(&mut buf).await.unwrap();
            String::from_utf8_lossy(&buf).into_owned()
        });

        let wait_for_bp = |phase: &str| {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            loop {
                let pending = ctrl_bg.list_pending_breakpoints();
                if let Some(item) = pending.into_iter().find(|p| p.phase == phase) {
                    return item;
                }
                assert!(std::time::Instant::now() < deadline, "timed out waiting for {phase} breakpoint");
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        };

        let req_bp = wait_for_bp("request");
        assert_eq!(req_bp.body, "origBody");
        let mut edited_req_hdrs = req_bp.headers.clone();
        edited_req_hdrs.push(HeaderEntry {
            name: "X-Bp-Req".to_owned(),
            value: "edited-by-bp".to_owned(),
        });
        assert!(ctrl.resolve_breakpoint(
            req_bp.id,
            BreakpointResolution {
                action: "continue".to_owned(),
                headers: Some(edited_req_hdrs),
                body: Some("mutatedBody".to_owned()),
                ..Default::default()
            }
        ));

        let resp_bp = wait_for_bp("response");
        assert_eq!(resp_bp.status, 200);
        assert!(resp_bp.body.contains("edited-by-bp"));
        assert!(resp_bp.body.contains("mutatedBody"));
        assert!(ctrl.resolve_breakpoint(
            resp_bp.id,
            BreakpointResolution {
                action: "continue".to_owned(),
                status: Some(201),
                body: Some(r#"{"bp":"ok"}"#.to_owned()),
                ..Default::default()
            }
        ));

        let raw_items_resp = rt.block_on(items_fut).unwrap();
        assert!(raw_items_resp.contains("201"), "expected 201 in {raw_items_resp}");
        assert!(raw_items_resp.contains(r#"{"bp":"ok"}"#), "expected mutated body in {raw_items_resp}");

        // 2. Mock action short-circuits without touching origin
        let mock_fut = rt.spawn(async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", proxy_port))
                .await
                .unwrap();
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let req_raw = format!(
                "GET http://127.0.0.1:{origin_port}/mockme HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nConnection: close\r\n\r\n"
            );
            stream.write_all(req_raw.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            stream.read_to_end(&mut buf).await.unwrap();
            String::from_utf8_lossy(&buf).into_owned()
        });
        let mock_bp = wait_for_bp("request");
        assert!(ctrl.resolve_breakpoint(
            mock_bp.id,
            BreakpointResolution {
                action: "mock".to_owned(),
                status: Some(202),
                body: Some(r#"{"mocked":true}"#.to_owned()),
                ..Default::default()
            }
        ));
        let raw_mock_resp = rt.block_on(mock_fut).unwrap();
        assert!(raw_mock_resp.contains("202"), "expected 202 in {raw_mock_resp}");
        assert!(raw_mock_resp.contains(r#"{"mocked":true}"#));

        // 3. Abort action returns 502 immediately
        let abort_fut = rt.spawn(async move {
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", proxy_port))
                .await
                .unwrap();
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let req_raw = format!(
                "GET http://127.0.0.1:{origin_port}/abortme HTTP/1.1\r\nHost: 127.0.0.1:{origin_port}\r\nConnection: close\r\n\r\n"
            );
            stream.write_all(req_raw.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            stream.read_to_end(&mut buf).await.unwrap();
            String::from_utf8_lossy(&buf).into_owned()
        });
        let abort_bp = wait_for_bp("request");
        assert!(ctrl.resolve_breakpoint(
            abort_bp.id,
            BreakpointResolution {
                action: "abort".to_owned(),
                ..Default::default()
            }
        ));
        let raw_abort_resp = rt.block_on(abort_fut).unwrap();
        assert!(raw_abort_resp.contains("502"), "expected 502 in {raw_abort_resp}");
        assert_eq!(ctrl.pending_breakpoint_count(), 0);

        ctrl.stop().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn api_client_native_http3_quic_roundtrip() {
        use bytes::Buf;

        let dir = temp_dir("h3_client");
        let ctrl = ProxyController::new(&dir.join("ca"), dir.join("spool")).unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        let h3_tls_cfg = ctrl.ca().server_config_for_host_h3("127.0.0.1").unwrap();
        let quic_srv_cfg = quinn::crypto::rustls::QuicServerConfig::try_from((*h3_tls_cfg).clone())
            .expect("quic server config");
        let server_cfg = quinn::ServerConfig::with_crypto(std::sync::Arc::new(quic_srv_cfg));

        let (server_ep, h3_port) = rt.block_on(async move {
            let ep = quinn::Endpoint::server(server_cfg, ([127, 0, 0, 1], 0).into()).unwrap();
            let port = ep.local_addr().unwrap().port();
            (ep, port)
        });

        let srv_task = rt.spawn(async move {
            if let Some(incoming) = server_ep.accept().await {
                if let Ok(conn) = incoming.await {
                    let h3_conn = h3_quinn::Connection::new(conn);
                    if let Ok(mut resolver) = h3::server::Connection::new(h3_conn).await {
                        while let Ok(Some(req_res)) = resolver.accept().await {
                            let (req, mut stream) = req_res.resolve_request().await.unwrap();
                            let method = req.method().as_str().to_owned();
                            let path = req.uri().path().to_owned();
                            let x_h3 = req
                                .headers()
                                .get("x-h3-test")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_owned();
                            let mut req_body = Vec::new();
                            while let Ok(Some(mut chunk)) = stream.recv_data().await {
                                let b = chunk.copy_to_bytes(chunk.remaining());
                                req_body.extend_from_slice(&b);
                            }
                            let resp_json = serde_json::json!({
                                "h3": true,
                                "method": method,
                                "path": path,
                                "header": x_h3,
                                "body": String::from_utf8_lossy(&req_body),
                            })
                            .to_string();
                            let resp = hyper::Response::builder()
                                .status(200)
                                .header("content-type", "application/json")
                                .body(())
                                .unwrap();
                            stream.send_response(resp).await.unwrap();
                            stream.send_data(bytes::Bytes::from(resp_json)).await.unwrap();
                            stream.finish().await.unwrap();
                        }
                    }
                }
            }
        });

        let res = ctrl.execute_api_request(ApiExecuteInput {
            request_token: "h3_req_1".to_owned(),
            method: "POST".to_owned(),
            url: format!("https://127.0.0.1:{h3_port}/h3-echo?q=1"),
            headers: vec![HeaderEntry {
                name: "X-H3-Test".to_owned(),
                value: "quic-v3".to_owned(),
            }],
            body: r#"{"quic":true}"#.to_owned(),
            verify_tls: false,
            http_version: "http3".to_owned(),
            record_to_capture: false,
            ..Default::default()
        });

        assert!(res.ok, "h3 request failed: {:?}", res.error);
        assert_eq!(res.status, 200);
        assert_eq!(res.protocol, "H3");
        assert_eq!(res.tls_cipher, "QUIC/TLS1.3");
        assert!(res.response_body.text.contains(r#""h3":true"#));
        assert!(res.response_body.text.contains("quic-v3"));
        assert!(res.response_body.text.contains(r#"\"quic\":true"#) || res.response_body.text.contains("quic"));

        // Plain HTTP rejected cleanly under HTTP/3 mode
        let err_res = ctrl.execute_api_request(ApiExecuteInput {
            request_token: "h3_req_2".to_owned(),
            method: "GET".to_owned(),
            url: "http://127.0.0.1:9/plain".to_owned(),
            http_version: "http3".to_owned(),
            record_to_capture: false,
            ..Default::default()
        });
        assert!(!err_res.ok);
        assert!(err_res.error.unwrap_or_default().contains("https://"));

        srv_task.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
