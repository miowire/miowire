//! Async MITM HTTP/1.1, HTTP/2, HTTPS, WebSocket, SSE & Upstream Proxy engine.

use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use base64::Engine;
use bytes::Bytes;
use http::header::{
    ALT_SVC, CONNECTION, CONTENT_ENCODING, CONTENT_TYPE, PROXY_AUTHENTICATE, PROXY_AUTHORIZATION,
    UPGRADE,
};
use http::{HeaderMap, HeaderName, HeaderValue, Method, Request, Response, StatusCode, Uri};
use http_body_util::{BodyExt, Empty, Full, combinators::BoxBody};
use hyper::body::{Body, Frame, Incoming};
use hyper::service::service_fn;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as AutoServerBuilder;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio_rustls::{TlsAcceptor, TlsConnector};

use crate::api_client::make_script_http_fetcher;
use crate::ca::CaAuthority;
use crate::platform::{PlatformProcessLookup, PlatformProxyConfig, ProcessIdentity, current_platform};
use crate::script::{
    CaptureRequestScriptInput, CaptureResponseScriptInput, ScriptLogEntry,
    run_capture_request_script, run_capture_response_script,
};
use crate::store::{
    BreakpointResolution, CaptureBreakpointRule, CaptureConfig, CaptureScriptRule, CaptureStore,
    FlowSummary, FlowTiming, HeaderEntry, MAX_SPOOL_BYTES, PendingBreakpointView, current_unix_ms,
    decode_content_encoding, header_value, host_matches_pattern,
};
use crate::ws_sse::{SseStreamParser, WsFrameParser};

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<HeaderEntry>,
    #[serde(default)]
    pub body: String,
}

pub(crate) type ProxyBoxBody = BoxBody<Bytes, hyper::Error>;

struct ChannelBody {
    rx: mpsc::Receiver<Result<Frame<Bytes>, hyper::Error>>,
}

impl Body for ChannelBody {
    type Data = Bytes;
    type Error = hyper::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        self.rx.poll_recv(cx)
    }
}

pub(crate) fn full_body(bytes: impl Into<Bytes>) -> ProxyBoxBody {
    Full::new(bytes.into())
        .map_err(|never: Infallible| match never {})
        .boxed()
}

pub(crate) fn empty_body() -> ProxyBoxBody {
    Empty::<Bytes>::new()
        .map_err(|never: Infallible| match never {})
        .boxed()
}

fn error_response(status: StatusCode, msg: &str) -> Response<ProxyBoxBody> {
    let mut resp = Response::new(full_body(msg.as_bytes().to_vec()));
    *resp.status_mut() = status;
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    resp
}

const MAX_BREAKPOINT_EDIT_BYTES: usize = 512 * 1024;
const BREAKPOINT_WAIT_TIMEOUT: Duration = Duration::from_secs(300);

struct BreakpointHub {
    next_id: AtomicU64,
    pending: Mutex<Vec<(PendingBreakpointView, oneshot::Sender<BreakpointResolution>)>>,
}

impl BreakpointHub {
    fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            pending: Mutex::new(Vec::new()),
        }
    }

    fn register(&self, mut view: PendingBreakpointView) -> (u64, oneshot::Receiver<BreakpointResolution>) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        view.id = id;
        let (tx, rx) = oneshot::channel();
        if let Ok(mut list) = self.pending.lock() {
            list.push((view, tx));
        }
        (id, rx)
    }

    fn remove(&self, id: u64) {
        if let Ok(mut list) = self.pending.lock() {
            list.retain(|(v, _)| v.id != id);
        }
    }

    fn list_pending(&self) -> Vec<PendingBreakpointView> {
        self.pending
            .lock()
            .map(|list| list.iter().map(|(v, _)| v.clone()).collect())
            .unwrap_or_default()
    }

    fn pending_count(&self) -> usize {
        self.pending.lock().map(|list| list.len()).unwrap_or(0)
    }

    fn resolve(&self, id: u64, res: BreakpointResolution) -> bool {
        let waiter = self.pending.lock().ok().and_then(|mut list| {
            list.iter()
                .position(|(v, _)| v.id == id)
                .map(|idx| list.remove(idx).1)
        });
        match waiter {
            Some(tx) => {
                let _ = tx.send(res);
                true
            }
            None => false,
        }
    }

    fn release_all(&self) -> usize {
        let waiters = self
            .pending
            .lock()
            .map(|mut list| std::mem::take(&mut *list))
            .unwrap_or_default();
        let n = waiters.len();
        for (_, tx) in waiters {
            let _ = tx.send(BreakpointResolution {
                action: "continue".to_owned(),
                ..Default::default()
            });
        }
        n
    }
}

#[derive(Clone)]
struct ProxyShared {
    config: Arc<RwLock<CaptureConfig>>,
    ca: Arc<CaAuthority>,
    store: Arc<CaptureStore>,
    breakpoints: Arc<BreakpointHub>,
    listen_port: u16,
}

pub struct ProxyController {
    pub(crate) runtime: tokio::runtime::Runtime,
    pub(crate) ca: Arc<CaAuthority>,
    pub(crate) store: Arc<CaptureStore>,
    pub(crate) config: Arc<RwLock<CaptureConfig>>,
    breakpoints: Arc<BreakpointHub>,
    running: Arc<AtomicBool>,
    system_proxy_active: Arc<AtomicBool>,
    pub(crate) listen_port: Mutex<Option<u16>>,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    pub(crate) api_cancels: Mutex<std::collections::HashMap<String, oneshot::Sender<()>>>,
    pub(crate) ws_sessions: Mutex<std::collections::HashMap<String, Arc<crate::api_client::WsLiveSession>>>,
}

impl ProxyController {
    pub fn new(ca_dir: &std::path::Path, spool_dir: std::path::PathBuf) -> Result<Self, String> {
        let ca = Arc::new(CaAuthority::load_or_create(ca_dir)?);
        let cfg = CaptureConfig::default();
        let store = Arc::new(CaptureStore::new(spool_dir, cfg.max_flows));
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .thread_name("miowire-proxy")
            .enable_all()
            .build()
            .map_err(|e| format!("failed to create tokio runtime: {e}"))?;

        Ok(Self {
            runtime,
            ca,
            store,
            config: Arc::new(RwLock::new(cfg)),
            breakpoints: Arc::new(BreakpointHub::new()),
            running: Arc::new(AtomicBool::new(false)),
            system_proxy_active: Arc::new(AtomicBool::new(false)),
            listen_port: Mutex::new(None),
            shutdown_tx: Mutex::new(None),
            api_cancels: Mutex::new(std::collections::HashMap::new()),
            ws_sessions: Mutex::new(std::collections::HashMap::new()),
        })
    }

    pub fn ca(&self) -> &Arc<CaAuthority> {
        &self.ca
    }

    pub fn list_pending_breakpoints(&self) -> Vec<PendingBreakpointView> {
        self.breakpoints.list_pending()
    }

    pub fn pending_breakpoint_count(&self) -> usize {
        self.breakpoints.pending_count()
    }

    pub fn resolve_breakpoint(&self, id: u64, res: BreakpointResolution) -> bool {
        self.breakpoints.resolve(id, res)
    }

    pub fn release_all_breakpoints(&self) -> usize {
        self.breakpoints.release_all()
    }

    pub fn store(&self) -> &Arc<CaptureStore> {
        &self.store
    }

    pub fn config_snapshot(&self) -> CaptureConfig {
        self.config.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Relaxed)
    }

    pub fn is_system_proxy_active(&self) -> bool {
        self.system_proxy_active.load(Ordering::Relaxed)
    }

    pub fn active_port(&self) -> u16 {
        self.listen_port
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or_else(|| self.config_snapshot().port)
    }

    pub fn start(&self, new_cfg: CaptureConfig) -> Result<u16, String> {
        if self.is_running() {
            self.stop()?;
        }

        validate_upstream_loop(&new_cfg, new_cfg.port)?;
        self.store.set_max_flows(new_cfg.max_flows);

        let bind_addr: SocketAddr = SocketAddr::from(([127, 0, 0, 1], new_cfg.port));
        let listener = self
            .runtime
            .block_on(TcpListener::bind(bind_addr))
            .map_err(|e| format!("无法监听 127.0.0.1:{} ({e})", new_cfg.port))?;
        let actual_port = listener
            .local_addr()
            .map_err(|e| format!("读取监听端口失败: {e}"))?
            .port();

        if let Err(e) = validate_upstream_loop(&new_cfg, actual_port) {
            drop(listener);
            return Err(e);
        }

        let mut cfg_store = new_cfg.clone();
        if cfg_store.port != 0 {
            cfg_store.port = actual_port;
        }

        let plat = current_platform();
        if cfg_store.system_proxy && cfg_store.upstream_mode.eq_ignore_ascii_case("direct") {
            if let Some((proto, host, port)) = plat.detect_active_system_proxy() {
                let is_self_loop = (host == "127.0.0.1"
                    || host.eq_ignore_ascii_case("localhost")
                    || host == "::1")
                    && port == actual_port;
                if !is_self_loop {
                    cfg_store.upstream_mode = proto;
                    cfg_store.upstream_host = host;
                    cfg_store.upstream_port = port;
                }
            }
        }
        if let Ok(mut g) = self.config.write() {
            *g = cfg_store.clone();
        }

        if cfg_store.system_proxy {
            plat.enable_system_proxy(actual_port, &cfg_store.upstream_bypass)?;
            self.system_proxy_active.store(true, Ordering::SeqCst);
        } else {
            self.system_proxy_active.store(false, Ordering::SeqCst);
        }

        let (tx, mut rx) = oneshot::channel::<()>();
        if let Ok(mut g) = self.shutdown_tx.lock() {
            *g = Some(tx);
        }
        if let Ok(mut g) = self.listen_port.lock() {
            *g = Some(actual_port);
        }
        self.running.store(true, Ordering::SeqCst);

        let shared = Arc::new(ProxyShared {
            config: self.config.clone(),
            ca: self.ca.clone(),
            store: self.store.clone(),
            breakpoints: self.breakpoints.clone(),
            listen_port: actual_port,
        });
        let running_flag = self.running.clone();

        self.runtime.spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => {
                        break;
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, peer_addr)) => {
                                let _ = stream.set_nodelay(true);
                                let sh = shared.clone();
                                tokio::spawn(async move {
                                    handle_client_connection(stream, peer_addr, sh).await;
                                });
                            }
                            Err(_) => {
                                tokio::time::sleep(Duration::from_millis(20)).await;
                            }
                        }
                    }
                }
            }
            running_flag.store(false, Ordering::SeqCst);
        });

        Ok(actual_port)
    }

    pub fn update_config(&self, new_cfg: CaptureConfig) -> Result<(), String> {
        let running = self.is_running();
        let active_port = self.listen_port.lock().ok().and_then(|g| *g);
        if running {
            if let Some(p) = active_port {
                validate_upstream_loop(&new_cfg, p)?;
                let plat = current_platform();
                if new_cfg.system_proxy {
                    plat.enable_system_proxy(p, &new_cfg.upstream_bypass)?;
                    self.system_proxy_active.store(true, Ordering::SeqCst);
                } else if self.system_proxy_active.swap(false, Ordering::SeqCst) {
                    plat.restore_system_proxy()?;
                }
            }
        }
        let release_bps = !new_cfg.breakpoints_enabled;
        self.store.set_max_flows(new_cfg.max_flows);
        if let Ok(mut g) = self.config.write() {
            *g = new_cfg;
        }
        if release_bps {
            self.breakpoints.release_all();
        }
        Ok(())
    }

    pub fn stop(&self) -> Result<(), String> {
        self.breakpoints.release_all();
        if let Ok(mut g) = self.shutdown_tx.lock() {
            if let Some(tx) = g.take() {
                let _ = tx.send(());
            }
        }
        self.running.store(false, Ordering::SeqCst);
        if let Ok(mut g) = self.listen_port.lock() {
            *g = None;
        }
        if self.system_proxy_active.swap(false, Ordering::SeqCst) {
            current_platform().restore_system_proxy()?;
        }
        Ok(())
    }

    pub fn repeat_flow(&self, flow_id: u64) -> Result<u64, String> {
        let (method, url, headers, body_bytes) = self
            .store
            .get_replay_source(flow_id)
            .ok_or_else(|| format!("未找到抓包记录 #{flow_id}"))?;
        let filtered_headers: Vec<HeaderEntry> = headers
            .into_iter()
            .filter(|h| !h.name.eq_ignore_ascii_case("content-encoding"))
            .collect();
        let body = String::from_utf8_lossy(&body_bytes).into_owned();
        self.replay_request(ReplayRequest {
            method,
            url,
            headers: filtered_headers,
            body,
        })
    }

    pub fn replay_request(&self, req: ReplayRequest) -> Result<u64, String> {
        let raw_url = req.url.trim();
        if !raw_url.starts_with("http://") && !raw_url.starts_with("https://") {
            return Err("重发 URL 必须以 http:// 或 https:// 开头".to_owned());
        }
        let uri: Uri = raw_url
            .parse()
            .map_err(|e| format!("重发 URL 无效: {e}"))?;
        let scheme = uri.scheme_str().unwrap_or("http").to_ascii_lowercase();
        let is_https = scheme == "https";
        let authority = uri
            .authority()
            .map(|a| a.as_str().to_owned())
            .ok_or_else(|| "重发 URL 缺少主机名".to_owned())?;
        let path_and_query = uri
            .path_and_query()
            .map(|pq| pq.as_str().to_owned())
            .unwrap_or_else(|| "/".to_owned());
        let (target_host, target_port) = split_host_port(&authority, if is_https { 443 } else { 80 });

        let method_text = req.method.trim();
        let method = if method_text.is_empty() {
            Method::GET
        } else {
            Method::from_bytes(method_text.to_ascii_uppercase().as_bytes())
                .map_err(|e| format!("无效 HTTP Method `{method_text}`: {e}"))?
        };

        let body_bytes = req.body.into_bytes();
        let mut builder = Request::builder()
            .method(method.clone())
            .uri(Uri::try_from(path_and_query.as_str()).unwrap_or_else(|_| Uri::from_static("/")));
        let mut stored_headers = Vec::new();
        for h in req.headers {
            let name_trim = h.name.trim();
            if name_trim.is_empty() || name_trim.starts_with(':') {
                continue;
            }
            let lc = name_trim.to_ascii_lowercase();
            if matches!(
                lc.as_str(),
                "host" | "content-length" | "proxy-connection" | "connection" | "keep-alive" | "te" | "trailer"
            ) {
                continue;
            }
            if let (Ok(hn), Ok(hv)) = (
                HeaderName::from_bytes(name_trim.as_bytes()),
                HeaderValue::from_str(h.value.trim()),
            ) {
                stored_headers.push(HeaderEntry {
                    name: hn.as_str().to_owned(),
                    value: h.value.trim().to_owned(),
                });
                builder = builder.header(hn, hv);
            }
        }
        if !body_bytes.is_empty() {
            let len_str = body_bytes.len().to_string();
            builder = builder.header(http::header::CONTENT_LENGTH, len_str.as_str());
            stored_headers.push(HeaderEntry {
                name: "content-length".to_owned(),
                value: len_str,
            });
        }
        stored_headers.insert(
            0,
            HeaderEntry {
                name: "host".to_owned(),
                value: authority.clone(),
            },
        );

        let req_parts = builder
            .body(())
            .map_err(|e| format!("构造重发请求失败: {e}"))?;

        let started = Instant::now();
        let started_ms = current_unix_ms();
        let flow_id = self
            .store
            .begin_flow_with_force(
                FlowSummary {
                    id: 0,
                    started_at_ms: started_ms,
                    method: method.as_str().to_owned(),
                    scheme,
                    host: target_host.clone(),
                    path: path_and_query.clone(),
                    url: raw_url.to_owned(),
                    status: 0,
                    protocol: if is_https { "H2" } else { "HTTP/1.1" }.to_owned(),
                    content_type: String::new(),
                    req_bytes: body_bytes.len() as u64,
                    resp_bytes: 0,
                    duration_ms: 0,
                    state: "active".to_owned(),
                    process_pid: None,
                    process_name: "MioWire Replay".to_owned(),
                    process_path: String::new(),
                    message_count: 0,
                    error: None,
                },
                stored_headers,
                &body_bytes,
                true,
            )
            .ok_or_else(|| "无法创建重发记录".to_owned())?;

        let cfg = self.config_snapshot();
        let listen_port = self.listen_port.lock().ok().and_then(|g| *g).unwrap_or(0);
        let shared = Arc::new(ProxyShared {
            config: self.config.clone(),
            ca: self.ca.clone(),
            store: self.store.clone(),
            breakpoints: self.breakpoints.clone(),
            listen_port,
        });

        self.runtime.block_on(async move {
            let resp = forward_standard_http(
                req_parts,
                body_bytes,
                is_https,
                &target_host,
                target_port,
                &authority,
                &cfg,
                &shared,
                Some(flow_id),
                started,
            )
            .await;
            let mut resp_body = resp.into_body();
            while resp_body.frame().await.is_some() {}
        });

        Ok(flow_id)
    }
}

impl Drop for ProxyController {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn validate_upstream_loop(cfg: &CaptureConfig, listen_port: u16) -> Result<(), String> {
    if cfg.upstream_mode == "direct" {
        return Ok(());
    }
    let host = cfg.upstream_host.trim();
    if host.is_empty() || cfg.upstream_port == 0 {
        return Err("二级上游代理地址或端口不能为空".to_owned());
    }
    let is_local = host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1";
    if is_local && listen_port != 0 && cfg.upstream_port == listen_port {
        return Err(format!(
            "二级上游代理端口 ({}) 不能指向 MioWire 自身监听端口 ({listen_port})，否则会造成死循环",
            cfg.upstream_port
        ));
    }
    Ok(())
}

async fn handle_client_connection(
    stream: TcpStream,
    peer_addr: SocketAddr,
    shared: Arc<ProxyShared>,
) {
    let proc_info = tokio::task::spawn_blocking({
        let listen_port = shared.listen_port;
        move || current_platform().lookup_loopback_peer(peer_addr.ip(), peer_addr.port(), listen_port)
    })
    .await
    .ok()
    .flatten();

    let io = TokioIo::new(stream);
    let svc = service_fn(move |req: Request<Incoming>| {
        let sh = shared.clone();
        let proc_meta = proc_info.clone();
        async move { Ok::<_, Infallible>(handle_proxy_request(req, sh, proc_meta).await) }
    });

    let _ = AutoServerBuilder::new(TokioExecutor::new())
        .serve_connection_with_upgrades(io, svc)
        .await;
}

async fn handle_proxy_request(
    req: Request<Incoming>,
    shared: Arc<ProxyShared>,
    proc_meta: Option<ProcessIdentity>,
) -> Response<ProxyBoxBody> {
    if req.method() == Method::CONNECT {
        return handle_connect_tunnel_or_mitm(req, shared, proc_meta).await;
    }
    handle_http_or_ws_request(req, shared, proc_meta, None).await
}

async fn handle_http_or_ws_request(
    req: Request<Incoming>,
    shared: Arc<ProxyShared>,
    proc_meta: Option<ProcessIdentity>,
    tls_authority_override: Option<String>,
) -> Response<ProxyBoxBody> {
    if req.method() == Method::CONNECT {
        return error_response(StatusCode::BAD_REQUEST, "nested CONNECT is unsupported");
    }

    let cfg = shared.config.read().map(|g| g.clone()).unwrap_or_default();
    let started = Instant::now();
    let started_ms = current_unix_ms();

    let mut is_https = tls_authority_override.is_some();
    let (mut scheme, mut authority, mut path_and_query) = if let Some(ref auth) = tls_authority_override {
        let pq = req
            .uri()
            .path_and_query()
            .map(|v| v.as_str())
            .unwrap_or("/");
        ("https".to_owned(), auth.clone(), pq.to_owned())
    } else {
        extract_plain_uri_parts(&req)
    };

    let (mut target_host, mut target_port) = split_host_port(&authority, if is_https { 443 } else { 80 });
    let clean_authority = clean_authority_for_scheme(&authority, is_https);
    let mut url = format!("{scheme}://{clean_authority}{path_and_query}");
    let mut method_str = req.method().as_str().to_owned();
    let is_ws_upgrade = is_websocket_upgrade(req.headers());
    let mut req_headers = collect_headers(req.headers(), None);
    let (pid, proc_name, proc_path) = proc_tuple(proc_meta.as_ref());

    if is_ws_upgrade {
        let flow_id = shared.store.begin_flow(
            FlowSummary {
                id: 0,
                started_at_ms: started_ms,
                method: method_str,
                scheme,
                host: target_host.clone(),
                path: path_and_query.clone(),
                url,
                status: 0,
                protocol: "WS".to_owned(),
                content_type: String::new(),
                req_bytes: 0,
                resp_bytes: 0,
                duration_ms: 0,
                state: "active".to_owned(),
                process_pid: pid,
                process_name: proc_name,
                process_path: proc_path,
                message_count: 0,
                error: None,
            },
            req_headers,
            &[],
        );

        return forward_websocket_upgrade(
            req,
            is_https,
            &target_host,
            target_port,
            &authority,
            &path_and_query,
            &cfg,
            &shared,
            flow_id,
            started,
        )
        .await;
    }

    let (mut parts, body) = req.into_parts();
    let mut collected = match body.collect().await {
        Ok(c) => c.to_bytes().to_vec(),
        Err(e) => {
            return error_response(StatusCode::BAD_REQUEST, &format!("read request body failed: {e}"));
        }
    };

    let mut req_script_logs: Vec<ScriptLogEntry> = Vec::new();
    let matching_req_rules: Vec<CaptureScriptRule> = cfg
        .script_rules
        .iter()
        .filter(|r| capture_rule_matches(r, &method_str, &url, &target_host, "request"))
        .cloned()
        .collect();

    if !matching_req_rules.is_empty() {
        let req_enc = header_value(&req_headers, "content-encoding").to_owned();
        let req_body_text = if req_enc.is_empty() {
            String::from_utf8_lossy(&collected).into_owned()
        } else {
            String::from_utf8_lossy(&decode_content_encoding(&collected, &req_enc)).into_owned()
        };

        let rt_handle = tokio::runtime::Handle::current();
        let fetcher = make_script_http_fetcher(
            rt_handle,
            cfg.clone(),
            shared.listen_port,
            shared.ca.clone(),
            true,
        );
        let init_method = method_str.clone();
        let init_url = url.clone();
        let init_headers = req_headers.clone();

        let script_outcome = tokio::task::spawn_blocking(move || {
            let mut cur_m = init_method;
            let mut cur_u = init_url;
            let mut cur_h = init_headers;
            let mut cur_b = req_body_text;
            let mut logs = Vec::new();
            let mut mock_resp = None;

            for rule in matching_req_rules {
                let out = run_capture_request_script(CaptureRequestScriptInput {
                    script: rule.script,
                    rule_name: rule.name.clone(),
                    method: cur_m,
                    url: cur_u,
                    headers: cur_h,
                    body: cur_b,
                    timeout_ms: 3000,
                    fetcher: Some(fetcher.clone()),
                });
                for mut l in out.logs {
                    l.message = format!("[{}] {}", rule.name, l.message);
                    logs.push(l);
                }
                if let Some(err) = out.script_error {
                    logs.push(ScriptLogEntry {
                        level: "error".to_owned(),
                        message: err,
                        elapsed_ms: 0,
                    });
                }
                cur_m = out.method;
                cur_u = out.url;
                cur_h = out.headers;
                cur_b = out.body;
                if out.mock_response.is_some() {
                    mock_resp = out.mock_response;
                    break;
                }
            }
            (cur_m, cur_u, cur_h, cur_b, mock_resp, logs)
        })
        .await;

        if let Ok((new_m, new_u, new_h, new_b, mock_opt, logs)) = script_outcome {
            req_script_logs.extend(logs);
            let new_m_up = new_m.trim().to_ascii_uppercase();
            if let Ok(parsed_m) = Method::from_bytes(new_m_up.as_bytes()) {
                method_str = parsed_m.as_str().to_owned();
                parts.method = parsed_m;
            }
            if let Ok(parsed_uri) = new_u.trim().parse::<Uri>() {
                if let Some(auth) = parsed_uri.authority() {
                    let s_lc = parsed_uri
                        .scheme_str()
                        .unwrap_or(&scheme)
                        .to_ascii_lowercase();
                    is_https = s_lc == "https";
                    scheme = s_lc;
                    authority = auth.as_str().to_owned();
                    let (th, tp) = split_host_port(&authority, if is_https { 443 } else { 80 });
                    target_host = th;
                    target_port = tp;
                    path_and_query = parsed_uri
                        .path_and_query()
                        .map(|p| p.as_str().to_owned())
                        .unwrap_or_else(|| "/".to_owned());
                    let ca_str = clean_authority_for_scheme(&authority, is_https);
                    url = format!("{scheme}://{ca_str}{path_and_query}");
                }
            }
            req_headers = new_h;
            rebuild_header_map(&mut parts.headers, &req_headers);
            if new_b.as_bytes() != collected.as_slice() {
                collected = new_b.into_bytes();
                sync_mutated_request_body_headers(&mut parts, &mut req_headers, collected.len());
            }

            if let Some(mock) = mock_opt {
                return record_local_mock_response(
                    &shared,
                    started,
                    started_ms,
                    method_str,
                    scheme,
                    target_host,
                    path_and_query,
                    url,
                    req_headers,
                    &collected,
                    pid,
                    proc_name,
                    proc_path,
                    req_script_logs,
                    mock.status,
                    mock.headers,
                    mock.body,
                );
            }
        }
    }

    let matching_req_bp = if cfg.breakpoints_enabled {
        cfg.breakpoint_rules
            .iter()
            .find(|r| breakpoint_rule_matches(r, &method_str, &url, &target_host, "request"))
            .cloned()
    } else {
        None
    };

    if let Some(bp_rule) = matching_req_bp {
        let req_enc = header_value(&req_headers, "content-encoding").to_owned();
        let decoded_req = if req_enc.is_empty() {
            collected.clone()
        } else {
            decode_content_encoding(&collected, &req_enc)
        };
        let body_truncated = decoded_req.len() > MAX_BREAKPOINT_EDIT_BYTES;
        let preview_slice = if body_truncated {
            &decoded_req[..MAX_BREAKPOINT_EDIT_BYTES]
        } else {
            &decoded_req[..]
        };
        let preview_body = String::from_utf8_lossy(preview_slice).into_owned();
        let (bp_id, rx) = shared.breakpoints.register(PendingBreakpointView {
            id: 0,
            rule_id: bp_rule.id.clone(),
            rule_name: bp_rule.name.clone(),
            phase: "request".to_owned(),
            created_at_ms: current_unix_ms(),
            method: method_str.clone(),
            url: url.clone(),
            host: target_host.clone(),
            status: 0,
            headers: req_headers.clone(),
            body: preview_body.clone(),
            body_truncated,
        });

        let outcome = match tokio::time::timeout(BREAKPOINT_WAIT_TIMEOUT, rx).await {
            Ok(Ok(res)) => res,
            _ => {
                shared.breakpoints.remove(bp_id);
                BreakpointResolution {
                    action: "continue".to_owned(),
                    ..Default::default()
                }
            }
        };

        let action = outcome.action.trim().to_ascii_lowercase();
        if action == "abort" {
            let err_msg = format!("请求命中断点「{}」并被手动中止", bp_rule.name);
            let fid = shared.store.begin_flow(
                FlowSummary {
                    id: 0,
                    started_at_ms: started_ms,
                    method: method_str,
                    scheme,
                    host: target_host,
                    path: path_and_query,
                    url,
                    status: 502,
                    protocol: "BREAKPOINT".to_owned(),
                    content_type: String::new(),
                    req_bytes: collected.len() as u64,
                    resp_bytes: 0,
                    duration_ms: started.elapsed().as_millis() as u32,
                    state: "error".to_owned(),
                    process_pid: pid,
                    process_name: proc_name,
                    process_path: proc_path,
                    message_count: 0,
                    error: Some(err_msg.clone()),
                },
                req_headers,
                &collected,
            );
            if let Some(id) = fid {
                shared.store.append_script_logs(id, req_script_logs);
                shared.store.complete_flow(
                    id,
                    &[],
                    0,
                    FlowTiming {
                        total_ms: started.elapsed().as_millis() as u32,
                        ..Default::default()
                    },
                    Some(err_msg),
                );
            }
            return error_response(StatusCode::BAD_GATEWAY, "Request aborted by MioWire breakpoint");
        }

        if action == "mock" {
            let mock_status = outcome.status.unwrap_or(200);
            let mock_hdrs = outcome.headers.unwrap_or_else(|| {
                vec![HeaderEntry {
                    name: "Content-Type".to_owned(),
                    value: "application/json; charset=utf-8".to_owned(),
                }]
            });
            let mock_body = outcome.body.unwrap_or_default();
            return record_local_mock_response(
                &shared,
                started,
                started_ms,
                method_str,
                scheme,
                target_host,
                path_and_query,
                url,
                req_headers,
                &collected,
                pid,
                proc_name,
                proc_path,
                req_script_logs,
                mock_status,
                mock_hdrs,
                mock_body,
            );
        }

        if let Some(new_m) = outcome.method {
            let m_up = new_m.trim().to_ascii_uppercase();
            if let Ok(parsed_m) = Method::from_bytes(m_up.as_bytes()) {
                method_str = parsed_m.as_str().to_owned();
                parts.method = parsed_m;
            }
        }
        if let Some(new_u) = outcome.url {
            if let Ok(parsed_uri) = new_u.trim().parse::<Uri>() {
                if let Some(auth) = parsed_uri.authority() {
                    let s_lc = parsed_uri
                        .scheme_str()
                        .unwrap_or(&scheme)
                        .to_ascii_lowercase();
                    is_https = s_lc == "https";
                    scheme = s_lc;
                    authority = auth.as_str().to_owned();
                    let (th, tp) = split_host_port(&authority, if is_https { 443 } else { 80 });
                    target_host = th;
                    target_port = tp;
                    path_and_query = parsed_uri
                        .path_and_query()
                        .map(|p| p.as_str().to_owned())
                        .unwrap_or_else(|| "/".to_owned());
                    let ca_str = clean_authority_for_scheme(&authority, is_https);
                    url = format!("{scheme}://{ca_str}{path_and_query}");
                }
            }
        }
        if let Some(new_h) = outcome.headers {
            req_headers = new_h;
            rebuild_header_map(&mut parts.headers, &req_headers);
        }
        if let Some(new_b) = outcome.body {
            if !(body_truncated && new_b == preview_body) && new_b.as_bytes() != decoded_req.as_slice() {
                collected = new_b.into_bytes();
                sync_mutated_request_body_headers(&mut parts, &mut req_headers, collected.len());
            }
        }
        req_script_logs.push(ScriptLogEntry {
            level: "info".to_owned(),
            message: format!("[断点:{}] 请求阶段放行", bp_rule.name),
            elapsed_ms: 0,
        });
    }

    let mut rebuilt = Request::from_parts(parts, ());
    *rebuilt.uri_mut() = Uri::try_from(path_and_query.as_str()).unwrap_or_else(|_| Uri::from_static("/"));
    let flow_id = shared.store.begin_flow(
        FlowSummary {
            id: 0,
            started_at_ms: started_ms,
            method: method_str,
            scheme,
            host: target_host.clone(),
            path: path_and_query.clone(),
            url,
            status: 0,
            protocol: if rebuilt.version() == hyper::Version::HTTP_2 {
                "H2".to_owned()
            } else {
                "HTTP/1.1".to_owned()
            },
            content_type: String::new(),
            req_bytes: collected.len() as u64,
            resp_bytes: 0,
            duration_ms: 0,
            state: "active".to_owned(),
            process_pid: pid,
            process_name: proc_name,
            process_path: proc_path,
            message_count: 0,
            error: None,
        },
        req_headers,
        &collected,
    );
    if let Some(id) = flow_id {
        shared.store.append_script_logs(id, req_script_logs);
    }
    forward_standard_http(
        rebuilt,
        collected,
        is_https,
        &target_host,
        target_port,
        &authority,
        &cfg,
        &shared,
        flow_id,
        started,
    )
    .await
}

async fn handle_connect_tunnel_or_mitm(
    mut req: Request<Incoming>,
    shared: Arc<ProxyShared>,
    proc_meta: Option<ProcessIdentity>,
) -> Response<ProxyBoxBody> {
    let authority = req
        .uri()
        .authority()
        .map(|a| a.as_str().to_owned())
        .or_else(|| {
            req.headers()
                .get(http::header::HOST)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        })
        .unwrap_or_default();

    if authority.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "CONNECT missing host authority");
    }

    let (host, port) = split_host_port(&authority, 443);
    let cfg = shared.config.read().map(|g| g.clone()).unwrap_or_default();
    let should_mitm = cfg.decrypt_https
        && !cfg
            .bypass_hosts
            .iter()
            .any(|pat| host_matches_pattern(&host, pat));

    let started = Instant::now();
    let started_ms = current_unix_ms();

    if !should_mitm {
        let (pid, proc_name, proc_path) = proc_tuple(proc_meta.as_ref());
        let flow_id = shared.store.begin_flow(
            FlowSummary {
                id: 0,
                started_at_ms: started_ms,
                method: "CONNECT".to_owned(),
                scheme: "https".to_owned(),
                host: host.clone(),
                path: format!(":{port}"),
                url: format!("https://{authority}"),
                status: 200,
                protocol: "TUNNEL".to_owned(),
                content_type: String::new(),
                req_bytes: 0,
                resp_bytes: 0,
                duration_ms: 0,
                state: "active".to_owned(),
                process_pid: pid,
                process_name: proc_name,
                process_path: proc_path,
                message_count: 0,
                error: None,
            },
            collect_headers(req.headers(), None),
            &[],
        );

        let mut upstream = match dial_upstream_tcp(&host, port, &cfg, shared.listen_port).await {
            Ok(s) => s,
            Err(e) => {
                if let Some(id) = flow_id {
                    shared.store.update_tunnel_bytes(
                        id,
                        0,
                        0,
                        started.elapsed().as_millis() as u32,
                        Some(e.clone()),
                    );
                }
                return error_response(StatusCode::BAD_GATEWAY, &e);
            }
        };

        tokio::spawn(async move {
            match hyper::upgrade::on(&mut req).await {
                Ok(upgraded) => {
                    let mut cli = TokioIo::new(upgraded);
                    match tokio::io::copy_bidirectional(&mut cli, &mut upstream).await {
                        Ok((up_bytes, down_bytes)) => {
                            if let Some(id) = flow_id {
                                shared.store.update_tunnel_bytes(
                                    id,
                                    up_bytes,
                                    down_bytes,
                                    started.elapsed().as_millis() as u32,
                                    None,
                                );
                            }
                        }
                        Err(e) => {
                            if let Some(id) = flow_id {
                                shared.store.update_tunnel_bytes(
                                    id,
                                    0,
                                    0,
                                    started.elapsed().as_millis() as u32,
                                    Some(e.to_string()),
                                );
                            }
                        }
                    }
                }
                Err(e) => {
                    if let Some(id) = flow_id {
                        shared.store.update_tunnel_bytes(
                            id,
                            0,
                            0,
                            started.elapsed().as_millis() as u32,
                            Some(e.to_string()),
                        );
                    }
                }
            }
        });

        return Response::new(empty_body());
    }

    let server_cfg = match shared.ca.server_config_for_host(&host) {
        Ok(c) => c,
        Err(e) => return error_response(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };

    tokio::spawn(async move {
        let Ok(upgraded) = hyper::upgrade::on(&mut req).await else {
            return;
        };
        let acceptor = TlsAcceptor::from(server_cfg);
        let tls_stream = match acceptor.accept(TokioIo::new(upgraded)).await {
            Ok(s) => s,
            Err(e) => {
                let (pid, proc_name, proc_path) = proc_tuple(proc_meta.as_ref());
                if let Some(id) = shared.store.begin_flow_with_force(
                    FlowSummary {
                        id: 0,
                        started_at_ms: started_ms,
                        method: "CONNECT".to_owned(),
                        scheme: "https".to_owned(),
                        host: host.clone(),
                        path: format!(":{port}"),
                        url: format!("https://{authority}"),
                        status: 0,
                        protocol: "TLS-ERR".to_owned(),
                        content_type: String::new(),
                        req_bytes: 0,
                        resp_bytes: 0,
                        duration_ms: started.elapsed().as_millis() as u32,
                        state: "error".to_owned(),
                        process_pid: pid,
                        process_name: proc_name,
                        process_path: proc_path,
                        message_count: 0,
                        error: None,
                    },
                    Vec::new(),
                    &[],
                    false,
                ) {
                    shared.store.complete_flow(
                        id,
                        &[],
                        0,
                        FlowTiming {
                            total_ms: started.elapsed().as_millis() as u32,
                            ..Default::default()
                        },
                        Some(format!(
                            "客户端拒绝了 HTTPS 证书（未信任 MioWire Root CA 或应用启用了 SSL Pinning）: {e}"
                        )),
                    );
                }
                return;
            }
        };
        let tls_io = TokioIo::new(tls_stream);
        let auth_clone = authority.clone();
        let sh = shared.clone();
        let pm = proc_meta.clone();

        let svc = service_fn(move |inner_req: Request<Incoming>| {
            let sh2 = sh.clone();
            let pm2 = pm.clone();
            let auth2 = auth_clone.clone();
            async move {
                Ok::<_, Infallible>(
                    handle_http_or_ws_request(inner_req, sh2, pm2, Some(auth2)).await,
                )
            }
        });

        let _ = AutoServerBuilder::new(TokioExecutor::new())
            .serve_connection_with_upgrades(tls_io, svc)
            .await;
    });

    Response::new(empty_body())
}

#[allow(clippy::too_many_arguments)]
async fn forward_standard_http(
    req_parts: Request<()>,
    req_body_bytes: Vec<u8>,
    is_https: bool,
    target_host: &str,
    target_port: u16,
    authority: &str,
    cfg: &CaptureConfig,
    shared: &Arc<ProxyShared>,
    flow_id: Option<u64>,
    started: Instant,
) -> Response<ProxyBoxBody> {
    let tcp_started = Instant::now();
    let tcp_stream = match dial_upstream_tcp(target_host, target_port, cfg, shared.listen_port).await {
        Ok(s) => s,
        Err(e) => {
            if let Some(id) = flow_id {
                shared.store.complete_flow(
                    id,
                    &[],
                    0,
                    FlowTiming {
                        total_ms: started.elapsed().as_millis() as u32,
                        ..Default::default()
                    },
                    Some(e.clone()),
                );
            }
            return error_response(StatusCode::BAD_GATEWAY, &e);
        }
    };
    let dns_tcp_ms = tcp_started.elapsed().as_millis() as u32;

    let req_method_str = req_parts.method().as_str().to_owned();
    let req_full_url = format!(
        "{}://{}{}",
        if is_https { "https" } else { "http" },
        clean_authority_for_scheme(authority, is_https),
        req_parts.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/")
    );
    let req_headers_snap = collect_headers(req_parts.headers(), Some(authority));
    let req_body_snap = String::from_utf8_lossy(&req_body_bytes).into_owned();

    let mut out_req = build_upstream_request(&req_parts, req_body_bytes, authority);

    let (tls_ms, negotiated_h2, resp) = if is_https {
        let tls_started = Instant::now();
        let server_name = match rustls::pki_types::ServerName::try_from(target_host.to_owned()) {
            Ok(sn) => sn,
            Err(e) => {
                let msg = format!("invalid TLS server name `{target_host}`: {e}");
                if let Some(id) = flow_id {
                    shared.store.complete_flow(id, &[], 0, FlowTiming::default(), Some(msg.clone()));
                }
                return error_response(StatusCode::BAD_GATEWAY, &msg);
            }
        };
        let allow_h2 = req_parts.version() == hyper::Version::HTTP_2;
        let connector = TlsConnector::from(shared.ca.upstream_client_config(allow_h2));
        let tls_stream = match connector.connect(server_name, tcp_stream).await {
            Ok(s) => s,
            Err(e) => {
                let msg = format!("upstream TLS handshake failed: {e}");
                if let Some(id) = flow_id {
                    shared.store.complete_flow(
                        id,
                        &[],
                        0,
                        FlowTiming {
                            dns_tcp_ms,
                            total_ms: started.elapsed().as_millis() as u32,
                            ..Default::default()
                        },
                        Some(msg.clone()),
                    );
                }
                return error_response(StatusCode::BAD_GATEWAY, &msg);
            }
        };
        let tls_ms = tls_started.elapsed().as_millis() as u32;
        let h2 = tls_stream.get_ref().1.alpn_protocol() == Some(b"h2".as_slice());

        let resp_res = if h2 {
            let clean_auth = authority.strip_suffix(":443").unwrap_or(authority);
            let pq = out_req.uri().path_and_query().map(|v| v.as_str()).unwrap_or("/");
            if let Ok(abs_uri) = Uri::try_from(format!("https://{clean_auth}{pq}")) {
                *out_req.uri_mut() = abs_uri;
            }
            out_req.headers_mut().remove(http::header::HOST);
            send_over_h2(TokioIo::new(tls_stream), out_req).await
        } else {
            *out_req.version_mut() = hyper::Version::HTTP_11;
            send_over_h1(TokioIo::new(tls_stream), out_req).await
        };
        (tls_ms, h2, resp_res)
    } else {
        *out_req.version_mut() = hyper::Version::HTTP_11;
        let resp_res = send_over_h1(TokioIo::new(tcp_stream), out_req).await;
        (0u32, false, resp_res)
    };

    let resp = match resp {
        Ok(r) => r,
        Err(e) => {
            if let Some(id) = flow_id {
                shared.store.complete_flow(
                    id,
                    &[],
                    0,
                    FlowTiming {
                        dns_tcp_ms,
                        tls_ms,
                        total_ms: started.elapsed().as_millis() as u32,
                        ..Default::default()
                    },
                    Some(e.clone()),
                );
            }
            return error_response(StatusCode::BAD_GATEWAY, &e);
        }
    };

    let ttfb_ms = started.elapsed().as_millis() as u32;
    let (mut resp_parts, mut resp_body) = resp.into_parts();

    let had_h3_alt_svc = resp_parts
        .headers
        .get_all(ALT_SVC)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|s| s.to_ascii_lowercase().contains("h3"));

    if cfg.strip_alt_svc {
        resp_parts.headers.remove(ALT_SVC);
    }

    let mut status_u16 = resp_parts.status.as_u16();
    let mut resp_headers = collect_headers(&resp_parts.headers, None);
    let mut content_type = header_value(&resp_headers, CONTENT_TYPE.as_str()).to_owned();
    let is_sse = content_type.to_ascii_lowercase().contains("text/event-stream");

    let proto_tag = if is_sse {
        "SSE"
    } else if had_h3_alt_svc && cfg.strip_alt_svc {
        "H3->H2"
    } else if negotiated_h2 {
        "H2"
    } else {
        "HTTP/1.1"
    };

    let matching_resp_rules: Vec<CaptureScriptRule> = if is_sse {
        Vec::new()
    } else {
        cfg.script_rules
            .iter()
            .filter(|r| capture_rule_matches(r, &req_method_str, &req_full_url, target_host, "response"))
            .cloned()
            .collect()
    };

    let matching_resp_bp = if is_sse || !cfg.breakpoints_enabled {
        None
    } else {
        cfg.breakpoint_rules
            .iter()
            .find(|r| breakpoint_rule_matches(r, &req_method_str, &req_full_url, target_host, "response"))
            .cloned()
    };

    if !matching_resp_rules.is_empty() || matching_resp_bp.is_some() {
        const MAX_SCRIPT_RESP_BYTES: usize = 4 * 1024 * 1024;
        let dl_started = Instant::now();
        let mut raw_buf = Vec::new();
        let mut total_bytes: u64 = 0;
        let mut stream_err: Option<String> = None;

        while let Some(frame_res) = resp_body.frame().await {
            match frame_res {
                Ok(frame) => {
                    if let Some(data) = frame.data_ref() {
                        total_bytes += data.len() as u64;
                        if raw_buf.len() < MAX_SCRIPT_RESP_BYTES {
                            let remain = MAX_SCRIPT_RESP_BYTES - raw_buf.len();
                            raw_buf.extend_from_slice(&data[..data.len().min(remain)]);
                        }
                    }
                }
                Err(e) => {
                    stream_err = Some(e.to_string());
                    break;
                }
            }
        }
        let download_ms = dl_started.elapsed().as_millis() as u32;

        if raw_buf.len() < MAX_SCRIPT_RESP_BYTES && stream_err.is_none() && !matching_resp_rules.is_empty() {
            let enc = header_value(&resp_headers, "content-encoding").to_owned();
            let decoded = if enc.is_empty() {
                raw_buf.clone()
            } else {
                decode_content_encoding(&raw_buf, &enc)
            };
            let init_body_text = String::from_utf8_lossy(&decoded).into_owned();
            let rt_handle = tokio::runtime::Handle::current();
            let fetcher = make_script_http_fetcher(
                rt_handle,
                cfg.clone(),
                shared.listen_port,
                shared.ca.clone(),
                true,
            );
            let st_txt = http::StatusCode::from_u16(status_u16)
                .ok()
                .and_then(|s| s.canonical_reason())
                .unwrap_or("OK")
                .to_owned();
            let hdrs_init = resp_headers.clone();
            let script_req_method = req_method_str.clone();
            let script_req_url = req_full_url.clone();

            let script_res = tokio::task::spawn_blocking(move || {
                let mut cur_status = status_u16;
                let mut cur_hdrs = hdrs_init;
                let mut cur_body = init_body_text;
                let mut any_body_modified = false;
                let mut logs = Vec::new();

                for rule in matching_resp_rules {
                    let out = run_capture_response_script(CaptureResponseScriptInput {
                        script: rule.script,
                        rule_name: rule.name.clone(),
                        request_method: script_req_method.clone(),
                        request_url: script_req_url.clone(),
                        request_headers: req_headers_snap.clone(),
                        request_body: req_body_snap.clone(),
                        status: cur_status,
                        status_text: st_txt.clone(),
                        response_headers: cur_hdrs,
                        response_body: cur_body,
                        timeout_ms: 3000,
                        fetcher: Some(fetcher.clone()),
                    });
                    for mut l in out.logs {
                        l.message = format!("[{}] {}", rule.name, l.message);
                        logs.push(l);
                    }
                    if let Some(err) = out.script_error {
                        logs.push(ScriptLogEntry {
                            level: "error".to_owned(),
                            message: err,
                            elapsed_ms: 0,
                        });
                    }
                    cur_status = out.status;
                    cur_hdrs = out.headers;
                    cur_body = out.body;
                    if out.body_modified {
                        any_body_modified = true;
                    }
                }
                (cur_status, cur_hdrs, cur_body, any_body_modified, logs)
            })
            .await;

            if let Ok((new_status, mut new_headers, new_body, body_modified, logs)) = script_res {
                if let Some(id) = flow_id {
                    shared.store.append_script_logs(id, logs);
                }
                status_u16 = new_status;
                if let Ok(sc) = StatusCode::from_u16(new_status) {
                    resp_parts.status = sc;
                }
                if body_modified {
                    new_headers.retain(|h| !h.name.eq_ignore_ascii_case("content-encoding"));
                    raw_buf = new_body.into_bytes();
                }
                total_bytes = raw_buf.len() as u64;
                resp_headers = new_headers;
                content_type = header_value(&resp_headers, CONTENT_TYPE.as_str()).to_owned();
                rebuild_header_map(&mut resp_parts.headers, &resp_headers);
                resp_parts.headers.insert(
                    http::header::CONTENT_LENGTH,
                    HeaderValue::from_str(&raw_buf.len().to_string())
                        .unwrap_or_else(|_| HeaderValue::from_static("0")),
                );
            }
        }

        if let Some(bp_rule) = matching_resp_bp {
            if stream_err.is_none() {
                let enc = header_value(&resp_headers, "content-encoding").to_owned();
                let decoded_resp = if enc.is_empty() {
                    raw_buf.clone()
                } else {
                    decode_content_encoding(&raw_buf, &enc)
                };
                let body_truncated = decoded_resp.len() > MAX_BREAKPOINT_EDIT_BYTES;
                let preview_slice = if body_truncated {
                    &decoded_resp[..MAX_BREAKPOINT_EDIT_BYTES]
                } else {
                    &decoded_resp[..]
                };
                let preview_body = String::from_utf8_lossy(preview_slice).into_owned();
                let (bp_id, rx) = shared.breakpoints.register(PendingBreakpointView {
                    id: 0,
                    rule_id: bp_rule.id.clone(),
                    rule_name: bp_rule.name.clone(),
                    phase: "response".to_owned(),
                    created_at_ms: current_unix_ms(),
                    method: req_method_str.clone(),
                    url: req_full_url.clone(),
                    host: target_host.to_owned(),
                    status: status_u16,
                    headers: resp_headers.clone(),
                    body: preview_body.clone(),
                    body_truncated,
                });

                let outcome = match tokio::time::timeout(BREAKPOINT_WAIT_TIMEOUT, rx).await {
                    Ok(Ok(res)) => res,
                    _ => {
                        shared.breakpoints.remove(bp_id);
                        BreakpointResolution {
                            action: "continue".to_owned(),
                            ..Default::default()
                        }
                    }
                };

                if outcome.action.trim().eq_ignore_ascii_case("abort") {
                    let err_msg = format!("响应命中断点「{}」并被手动中止", bp_rule.name);
                    if let Some(id) = flow_id {
                        shared.store.set_response_head(
                            id,
                            502,
                            Some(proto_tag),
                            resp_headers,
                            content_type,
                        );
                        shared.store.complete_flow(
                            id,
                            &[],
                            0,
                            FlowTiming {
                                dns_tcp_ms,
                                tls_ms,
                                ttfb_ms,
                                download_ms,
                                total_ms: started.elapsed().as_millis() as u32,
                            },
                            Some(err_msg),
                        );
                    }
                    return error_response(StatusCode::BAD_GATEWAY, "Response aborted by MioWire breakpoint");
                }

                if let Some(new_st) = outcome.status {
                    if let Ok(sc) = StatusCode::from_u16(new_st) {
                        status_u16 = new_st;
                        resp_parts.status = sc;
                    }
                }
                if let Some(new_h) = outcome.headers {
                    resp_headers = new_h;
                }
                if let Some(new_b) = outcome.body {
                    if !(body_truncated && new_b == preview_body) && new_b.as_bytes() != decoded_resp.as_slice() {
                        raw_buf = new_b.into_bytes();
                        resp_headers.retain(|h| !h.name.eq_ignore_ascii_case("content-encoding"));
                    }
                }
                total_bytes = raw_buf.len() as u64;
                content_type = header_value(&resp_headers, CONTENT_TYPE.as_str()).to_owned();
                rebuild_header_map(&mut resp_parts.headers, &resp_headers);
                resp_parts.headers.insert(
                    http::header::CONTENT_LENGTH,
                    HeaderValue::from_str(&raw_buf.len().to_string())
                        .unwrap_or_else(|_| HeaderValue::from_static("0")),
                );
                if let Some(id) = flow_id {
                    shared.store.append_script_logs(
                        id,
                        vec![ScriptLogEntry {
                            level: "info".to_owned(),
                            message: format!("[断点:{}] 响应阶段放行", bp_rule.name),
                            elapsed_ms: 0,
                        }],
                    );
                }
            }
        }

        if let Some(id) = flow_id {
            shared.store.set_response_head(
                id,
                status_u16,
                Some(proto_tag),
                resp_headers,
                content_type,
            );
            shared.store.complete_flow(
                id,
                &raw_buf,
                total_bytes,
                FlowTiming {
                    dns_tcp_ms,
                    tls_ms,
                    ttfb_ms,
                    download_ms,
                    total_ms: started.elapsed().as_millis() as u32,
                },
                stream_err,
            );
        }
        resp_parts.headers.remove(HeaderName::from_static("transfer-encoding"));
        resp_parts.headers.remove(HeaderName::from_static("keep-alive"));
        resp_parts.headers.remove(HeaderName::from_static("proxy-connection"));
        resp_parts.headers.remove(HeaderName::from_static("upgrade"));
        resp_parts.headers.remove(CONNECTION);
        return Response::from_parts(resp_parts, full_body(raw_buf));
    }

    if let Some(id) = flow_id {
        shared
            .store
            .set_response_head(id, status_u16, Some(proto_tag), resp_headers, content_type);
    }

    let (tx, rx) = mpsc::channel::<Result<Frame<Bytes>, hyper::Error>>(32);
    let store_bg = shared.store.clone();

    tokio::spawn(async move {
        let dl_started = Instant::now();
        let mut captured = Vec::new();
        let mut total_bytes: u64 = 0;
        let mut sse_parser = if is_sse { Some(SseStreamParser::new()) } else { None };
        let mut stream_err: Option<String> = None;

        while let Some(frame_res) = resp_body.frame().await {
            match frame_res {
                Ok(frame) => {
                    if let Some(data) = frame.data_ref() {
                        total_bytes += data.len() as u64;
                        if captured.len() < MAX_SPOOL_BYTES {
                            let remain = MAX_SPOOL_BYTES - captured.len();
                            captured.extend_from_slice(&data[..data.len().min(remain)]);
                        }
                        if let (Some(parser), Some(id)) = (sse_parser.as_mut(), flow_id) {
                            parser.feed(data, |ev| store_bg.append_sse_event(id, ev));
                        }
                    }
                    if tx.send(Ok(frame)).await.is_err() {
                        break;
                    }
                }
                Err(e) => {
                    stream_err = Some(e.to_string());
                    let _ = tx.send(Err(e)).await;
                    break;
                }
            }
        }

        if let (Some(parser), Some(id)) = (sse_parser.as_mut(), flow_id) {
            parser.finish(|ev| store_bg.append_sse_event(id, ev));
        }

        if let Some(id) = flow_id {
            let download_ms = dl_started.elapsed().as_millis() as u32;
            store_bg.complete_flow(
                id,
                &captured,
                total_bytes,
                FlowTiming {
                    dns_tcp_ms,
                    tls_ms,
                    ttfb_ms,
                    download_ms,
                    total_ms: started.elapsed().as_millis() as u32,
                },
                stream_err,
            );
        }
    });

    // Clean hop-by-hop headers when translating across H2/H1 boundaries
    resp_parts.headers.remove(HeaderName::from_static("transfer-encoding"));
    resp_parts.headers.remove(HeaderName::from_static("keep-alive"));
    resp_parts.headers.remove(HeaderName::from_static("proxy-connection"));
    resp_parts.headers.remove(HeaderName::from_static("upgrade"));
    resp_parts.headers.remove(CONNECTION);

    Response::from_parts(resp_parts, BoxBody::new(ChannelBody { rx }))
}

#[allow(clippy::too_many_arguments)]
async fn forward_websocket_upgrade(
    mut client_req: Request<Incoming>,
    is_https: bool,
    target_host: &str,
    target_port: u16,
    authority: &str,
    path_and_query: &str,
    cfg: &CaptureConfig,
    shared: &Arc<ProxyShared>,
    flow_id: Option<u64>,
    started: Instant,
) -> Response<ProxyBoxBody> {
    let tcp_started = Instant::now();
    let tcp_stream = match dial_upstream_tcp(target_host, target_port, cfg, shared.listen_port).await {
        Ok(s) => s,
        Err(e) => {
            if let Some(id) = flow_id {
                shared.store.complete_flow(id, &[], 0, FlowTiming::default(), Some(e.clone()));
            }
            return error_response(StatusCode::BAD_GATEWAY, &e);
        }
    };
    let dns_tcp_ms = tcp_started.elapsed().as_millis() as u32;

    let mut upstream_req = Request::builder()
        .method(client_req.method().clone())
        .uri(path_and_query)
        .version(hyper::Version::HTTP_11)
        .body(empty_body())
        .unwrap();

    for (name, val) in client_req.headers() {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "proxy-connection" {
            continue;
        }
        upstream_req.headers_mut().append(name.clone(), val.clone());
    }
    if !upstream_req.headers().contains_key(http::header::HOST) {
        if let Ok(v) = HeaderValue::from_str(authority) {
            upstream_req.headers_mut().insert(http::header::HOST, v);
        }
    }

    let (tls_ms, resp_res) = if is_https {
        let tls_started = Instant::now();
        let Ok(sn) = rustls::pki_types::ServerName::try_from(target_host.to_owned()) else {
            return error_response(StatusCode::BAD_GATEWAY, "invalid WebSocket TLS host");
        };
        let connector = TlsConnector::from(shared.ca.upstream_client_config(false));
        let tls_stream = match connector.connect(sn, tcp_stream).await {
            Ok(s) => s,
            Err(e) => {
                let msg = format!("wss handshake failed: {e}");
                if let Some(id) = flow_id {
                    shared.store.complete_flow(id, &[], 0, FlowTiming::default(), Some(msg.clone()));
                }
                return error_response(StatusCode::BAD_GATEWAY, &msg);
            }
        };
        (
            tls_started.elapsed().as_millis() as u32,
            send_over_h1(TokioIo::new(tls_stream), upstream_req).await,
        )
    } else {
        (0u32, send_over_h1(TokioIo::new(tcp_stream), upstream_req).await)
    };

    let mut upstream_resp = match resp_res {
        Ok(r) => r,
        Err(e) => {
            if let Some(id) = flow_id {
                shared.store.complete_flow(id, &[], 0, FlowTiming::default(), Some(e.clone()));
            }
            return error_response(StatusCode::BAD_GATEWAY, &e);
        }
    };

    let status_u16 = upstream_resp.status().as_u16();
    let resp_headers = collect_headers(upstream_resp.headers(), None);
    if let Some(id) = flow_id {
        shared
            .store
            .set_response_head(id, status_u16, Some("WS"), resp_headers, String::new());
    }

    if upstream_resp.status() == StatusCode::SWITCHING_PROTOCOLS {
        let mut client_resp = Response::builder()
            .status(StatusCode::SWITCHING_PROTOCOLS)
            .version(hyper::Version::HTTP_11)
            .body(empty_body())
            .unwrap();
        *client_resp.headers_mut() = upstream_resp.headers().clone();

        let store_bg = shared.store.clone();
        tokio::spawn(async move {
            let cli_res = hyper::upgrade::on(&mut client_req).await;
            let srv_res = hyper::upgrade::on(&mut upstream_resp).await;
            match (cli_res, srv_res) {
                (Ok(cli_up), Ok(srv_up)) => {
                    let (sent, recv, err) =
                        relay_websocket_with_tap(TokioIo::new(cli_up), TokioIo::new(srv_up), &store_bg, flow_id)
                            .await;
                    if let Some(id) = flow_id {
                        store_bg.update_tunnel_bytes(
                            id,
                            sent,
                            recv,
                            started.elapsed().as_millis() as u32,
                            err,
                        );
                    }
                }
                (Err(e), _) | (_, Err(e)) => {
                    if let Some(id) = flow_id {
                        store_bg.complete_flow(
                            id,
                            &[],
                            0,
                            FlowTiming {
                                dns_tcp_ms,
                                tls_ms,
                                total_ms: started.elapsed().as_millis() as u32,
                                ..Default::default()
                            },
                            Some(format!("ws upgrade failed: {e}")),
                        );
                    }
                }
            }
        });
        return client_resp;
    }

    let (parts, body) = upstream_resp.into_parts();
    let bytes = body
        .collect()
        .await
        .map(|b| b.to_bytes().to_vec())
        .unwrap_or_default();
    if let Some(id) = flow_id {
        shared.store.complete_flow(
            id,
            &bytes,
            bytes.len() as u64,
            FlowTiming {
                dns_tcp_ms,
                tls_ms,
                total_ms: started.elapsed().as_millis() as u32,
                ..Default::default()
            },
            None,
        );
    }
    Response::from_parts(parts, full_body(bytes))
}

async fn relay_websocket_with_tap<C, S>(
    cli: C,
    srv: S,
    store: &CaptureStore,
    flow_id: Option<u64>,
) -> (u64, u64, Option<String>)
where
    C: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send,
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send,
{
    let (mut cli_r, mut cli_w) = tokio::io::split(cli);
    let (mut srv_r, mut srv_w) = tokio::io::split(srv);

    let c2s = async {
        let mut parser = WsFrameParser::new("send");
        let mut buf = [0u8; 8192];
        let mut total = 0u64;
        loop {
            let n = cli_r.read(&mut buf).await?;
            if n == 0 {
                let _ = srv_w.shutdown().await;
                break;
            }
            total += n as u64;
            if let Some(id) = flow_id {
                parser.feed(&buf[..n], |frame| store.append_ws_frame(id, frame));
            }
            srv_w.write_all(&buf[..n]).await?;
        }
        Ok::<u64, std::io::Error>(total)
    };

    let s2c = async {
        let mut parser = WsFrameParser::new("recv");
        let mut buf = [0u8; 8192];
        let mut total = 0u64;
        loop {
            let n = srv_r.read(&mut buf).await?;
            if n == 0 {
                let _ = cli_w.shutdown().await;
                break;
            }
            total += n as u64;
            if let Some(id) = flow_id {
                parser.feed(&buf[..n], |frame| store.append_ws_frame(id, frame));
            }
            cli_w.write_all(&buf[..n]).await?;
        }
        Ok::<u64, std::io::Error>(total)
    };

    match tokio::join!(c2s, s2c) {
        (Ok(sent), Ok(recv)) => (sent, recv, None),
        (Err(e), Ok(recv)) => (0, recv, Some(e.to_string())),
        (Ok(sent), Err(e)) => (sent, 0, Some(e.to_string())),
        (Err(e1), Err(_)) => (0, 0, Some(e1.to_string())),
    }
}

pub(crate) async fn send_over_h1<IO>(io: IO, req: Request<ProxyBoxBody>) -> Result<Response<Incoming>, String>
where
    IO: hyper::rt::Read + hyper::rt::Write + Unpin + Send + 'static,
{
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|e| format!("http1 handshake failed: {e}"))?;
    tokio::spawn(async move {
        let _ = conn.with_upgrades().await;
    });
    sender
        .send_request(req)
        .await
        .map_err(|e| format!("http1 send_request failed: {e}"))
}

pub(crate) async fn send_over_h2<IO>(io: IO, mut req: Request<ProxyBoxBody>) -> Result<Response<Incoming>, String>
where
    IO: hyper::rt::Read + hyper::rt::Write + Unpin + Send + 'static,
{
    *req.version_mut() = hyper::Version::HTTP_2;
    let (mut sender, conn) = hyper::client::conn::http2::handshake(TokioExecutor::new(), io)
        .await
        .map_err(|e| format!("http2 handshake failed: {e}"))?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    sender
        .send_request(req)
        .await
        .map_err(|e| format!("http2 send_request failed: {e}"))
}

fn sync_mutated_request_body_headers(
    parts: &mut http::request::Parts,
    req_headers: &mut Vec<HeaderEntry>,
    body_len: usize,
) {
    parts.headers.remove(CONTENT_ENCODING);
    parts.headers.remove(http::header::CONTENT_LENGTH);
    if body_len > 0 {
        if let Ok(hv) = HeaderValue::from_str(&body_len.to_string()) {
            parts.headers.insert(http::header::CONTENT_LENGTH, hv);
        }
    }
    req_headers.retain(|h| {
        !h.name.eq_ignore_ascii_case("content-encoding")
            && !h.name.eq_ignore_ascii_case("content-length")
    });
    if body_len > 0 {
        req_headers.push(HeaderEntry {
            name: "Content-Length".to_owned(),
            value: body_len.to_string(),
        });
    }
}

fn build_upstream_request(req_parts: &Request<()>, req_body_bytes: Vec<u8>, authority: &str) -> Request<ProxyBoxBody> {
    let body_len = req_body_bytes.len();
    let body = if body_len == 0 {
        empty_body()
    } else {
        full_body(req_body_bytes)
    };
    let mut out = Request::builder()
        .method(req_parts.method().clone())
        .uri(req_parts.uri().clone())
        .body(body)
        .unwrap();

    for (name, val) in req_parts.headers() {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "proxy-connection"
                | "proxy-authorization"
                | "connection"
                | "keep-alive"
                | "te"
                | "trailer"
                | "transfer-encoding"
                | "upgrade"
                | "content-length"
        ) || lower.starts_with(':')
        {
            continue;
        }
        if lower == CONTENT_ENCODING.as_str() {
            out.headers_mut().append(name.clone(), val.clone());
            continue;
        }
        out.headers_mut().append(name.clone(), val.clone());
    }

    if body_len > 0 || req_parts.headers().contains_key(http::header::CONTENT_LENGTH) {
        if let Ok(hv) = HeaderValue::from_str(&body_len.to_string()) {
            out.headers_mut().insert(http::header::CONTENT_LENGTH, hv);
        }
    }

    if !out.headers().contains_key(http::header::HOST) {
        let clean_auth = authority
            .strip_suffix(":443")
            .or_else(|| authority.strip_suffix(":80"))
            .unwrap_or(authority);
        if let Ok(v) = HeaderValue::from_str(clean_auth) {
            out.headers_mut().insert(http::header::HOST, v);
        }
    }
    out
}

pub(crate) async fn dial_upstream_tcp(
    target_host: &str,
    target_port: u16,
    cfg: &CaptureConfig,
    self_port: u16,
) -> Result<TcpStream, String> {
    let bypass_upstream = cfg.upstream_mode == "direct"
        || cfg
            .upstream_bypass
            .iter()
            .any(|p| host_matches_pattern(target_host, p));

    if bypass_upstream {
        let stream = tokio::time::timeout(
            Duration::from_secs(10),
            TcpStream::connect((target_host, target_port)),
        )
        .await
        .map_err(|_| format!("连接 {target_host}:{target_port} 超时"))?
        .map_err(|e| format!("连接 {target_host}:{target_port} 失败: {e}"))?;
        let _ = stream.set_nodelay(true);
        return Ok(stream);
    }

    validate_upstream_loop(cfg, self_port)?;
    let up_host = cfg.upstream_host.trim();
    let up_port = cfg.upstream_port;

    let mut stream = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect((up_host, up_port)))
        .await
        .map_err(|_| format!("连接二级上游代理 {up_host}:{up_port} 超时"))?
        .map_err(|e| format!("连接二级上游代理 {up_host}:{up_port} 失败: {e}"))?;
    let _ = stream.set_nodelay(true);

    if cfg.upstream_mode.eq_ignore_ascii_case("socks5") {
        socks5_handshake(
            &mut stream,
            target_host,
            target_port,
            &cfg.upstream_username,
            &cfg.upstream_password,
        )
        .await?;
    } else {
        http_connect_handshake(
            &mut stream,
            target_host,
            target_port,
            &cfg.upstream_username,
            &cfg.upstream_password,
        )
        .await?;
    }

    Ok(stream)
}

async fn http_connect_handshake(
    stream: &mut TcpStream,
    target_host: &str,
    target_port: u16,
    username: &str,
    password: &str,
) -> Result<(), String> {
    let host_port = if target_host.contains(':') && !target_host.starts_with('[') {
        format!("[{target_host}]:{target_port}")
    } else {
        format!("{target_host}:{target_port}")
    };
    let mut req = format!("CONNECT {host_port} HTTP/1.1\r\nHost: {host_port}\r\n");
    if !username.is_empty() {
        let token = base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"));
        req.push_str(&format!("{}: Basic {token}\r\n", PROXY_AUTHORIZATION.as_str()));
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| format!("upstream CONNECT write failed: {e}"))?;

    let mut resp_buf = Vec::with_capacity(1024);
    let mut byte = [0u8; 1];
    loop {
        let n = stream
            .read(&mut byte)
            .await
            .map_err(|e| format!("upstream CONNECT read failed: {e}"))?;
        if n == 0 {
            return Err("upstream closed during CONNECT handshake".to_owned());
        }
        resp_buf.push(byte[0]);
        if resp_buf.ends_with(b"\r\n\r\n") {
            break;
        }
        if resp_buf.len() > 8192 {
            return Err("upstream CONNECT response header too large".to_owned());
        }
    }
    let head = String::from_utf8_lossy(&resp_buf);
    let status_line = head.lines().next().unwrap_or_default();
    if !status_line.contains(" 200") {
        let _ = PROXY_AUTHENTICATE;
        return Err(format!("upstream CONNECT rejected: {status_line}"));
    }
    Ok(())
}

async fn socks5_handshake(
    stream: &mut TcpStream,
    target_host: &str,
    target_port: u16,
    username: &str,
    password: &str,
) -> Result<(), String> {
    let has_auth = !username.is_empty();
    let methods: &[u8] = if has_auth { &[0x05, 0x02, 0x00, 0x02] } else { &[0x05, 0x01, 0x00] };
    stream
        .write_all(methods)
        .await
        .map_err(|e| format!("SOCKS5 greeting write failed: {e}"))?;

    let mut choice = [0u8; 2];
    stream
        .read_exact(&mut choice)
        .await
        .map_err(|e| format!("SOCKS5 greeting read failed: {e}"))?;
    if choice[0] != 0x05 {
        return Err("invalid SOCKS5 server version".to_owned());
    }
    match choice[1] {
        0x00 => {}
        0x02 => {
            if !has_auth {
                return Err("SOCKS5 upstream requires username/password".to_owned());
            }
            let u = username.as_bytes();
            let p = password.as_bytes();
            if u.len() > 255 || p.len() > 255 {
                return Err("SOCKS5 credentials exceed 255 bytes".to_owned());
            }
            let mut auth = Vec::with_capacity(3 + u.len() + p.len());
            auth.push(0x01);
            auth.push(u.len() as u8);
            auth.extend_from_slice(u);
            auth.push(p.len() as u8);
            auth.extend_from_slice(p);
            stream
                .write_all(&auth)
                .await
                .map_err(|e| format!("SOCKS5 auth write failed: {e}"))?;
            let mut auth_resp = [0u8; 2];
            stream
                .read_exact(&mut auth_resp)
                .await
                .map_err(|e| format!("SOCKS5 auth read failed: {e}"))?;
            if auth_resp[1] != 0x00 {
                return Err("SOCKS5 authentication rejected".to_owned());
            }
        }
        other => return Err(format!("SOCKS5 auth method unsupported: 0x{other:02x}")),
    }

    let mut req = Vec::with_capacity(64);
    req.extend_from_slice(&[0x05, 0x01, 0x00]);
    if let Ok(ip) = target_host.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                req.push(0x01);
                req.extend_from_slice(&v4.octets());
            }
            IpAddr::V6(v6) => {
                req.push(0x04);
                req.extend_from_slice(&v6.octets());
            }
        }
    } else {
        let host_bytes = target_host.as_bytes();
        if host_bytes.len() > 255 {
            return Err("SOCKS5 target hostname too long".to_owned());
        }
        req.push(0x03);
        req.push(host_bytes.len() as u8);
        req.extend_from_slice(host_bytes);
    }
    req.extend_from_slice(&target_port.to_be_bytes());
    stream
        .write_all(&req)
        .await
        .map_err(|e| format!("SOCKS5 CONNECT write failed: {e}"))?;

    let mut hdr = [0u8; 4];
    stream
        .read_exact(&mut hdr)
        .await
        .map_err(|e| format!("SOCKS5 CONNECT read failed: {e}"))?;
    if hdr[1] != 0x00 {
        return Err(format!("SOCKS5 CONNECT failed with reply code 0x{:02x}", hdr[1]));
    }
    let addr_len = match hdr[3] {
        0x01 => 4,
        0x04 => 16,
        0x03 => {
            let mut l = [0u8; 1];
            stream
                .read_exact(&mut l)
                .await
                .map_err(|e| format!("SOCKS5 bind addr read failed: {e}"))?;
            l[0] as usize
        }
        other => return Err(format!("SOCKS5 invalid bind atyp 0x{other:02x}")),
    };
    let mut discard = vec![0u8; addr_len + 2];
    stream
        .read_exact(&mut discard)
        .await
        .map_err(|e| format!("SOCKS5 bind tail read failed: {e}"))?;
    Ok(())
}

fn extract_plain_uri_parts<T>(req: &Request<T>) -> (String, String, String) {
    let uri = req.uri();
    let scheme = uri.scheme_str().unwrap_or("http").to_owned();
    let authority = uri
        .authority()
        .map(|a| a.as_str().to_owned())
        .or_else(|| {
            req.headers()
                .get(http::header::HOST)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        })
        .unwrap_or_default();
    let pq = uri
        .path_and_query()
        .map(|p| p.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());
    (scheme, authority, pq)
}

pub(crate) fn split_host_port(authority: &str, default_port: u16) -> (String, u16) {
    let trimmed = authority.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some((ip, tail)) = rest.split_once(']') {
            let port = tail
                .strip_prefix(':')
                .and_then(|p| p.parse::<u16>().ok())
                .unwrap_or(default_port);
            return (ip.to_owned(), port);
        }
    }
    if let Some((h, p_str)) = trimmed.rsplit_once(':') {
        if let Ok(port) = p_str.parse::<u16>() {
            return (h.to_owned(), port);
        }
    }
    (trimmed.to_owned(), default_port)
}

fn is_websocket_upgrade(headers: &HeaderMap) -> bool {
    let has_upgrade_conn = headers
        .get_all(CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|s| s.to_ascii_lowercase().contains("upgrade"));
    let is_ws = headers
        .get(UPGRADE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false);
    has_upgrade_conn || is_ws
}

pub(crate) fn collect_headers(headers: &HeaderMap, extra_host: Option<&str>) -> Vec<HeaderEntry> {
    let mut out: Vec<HeaderEntry> = headers
        .iter()
        .map(|(k, v)| HeaderEntry {
            name: k.as_str().to_owned(),
            value: String::from_utf8_lossy(v.as_bytes()).into_owned(),
        })
        .collect();
    if let Some(h) = extra_host {
        if !out.iter().any(|e| e.name.eq_ignore_ascii_case("host")) {
            out.insert(
                0,
                HeaderEntry {
                    name: "host".to_owned(),
                    value: h.to_owned(),
                },
            );
        }
    }
    out
}

fn proc_tuple(meta: Option<&ProcessIdentity>) -> (Option<u32>, String, String) {
    match meta {
        Some(m) => (Some(m.pid), m.name.clone(), m.path.clone()),
        None => (None, String::new(), String::new()),
    }
}

fn clean_authority_for_scheme(authority: &str, is_https: bool) -> &str {
    if is_https && authority.ends_with(":443") {
        &authority[..authority.len() - 4]
    } else if !is_https && authority.ends_with(":80") {
        &authority[..authority.len() - 3]
    } else {
        authority
    }
}

fn rebuild_header_map(map: &mut HeaderMap, list: &[HeaderEntry]) {
    map.clear();
    for h in list {
        let name = h.name.trim();
        if name.is_empty() || name.starts_with(':') {
            continue;
        }
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(h.value.trim()),
        ) {
            map.append(hn, hv);
        }
    }
}

fn wildcard_glob_match(text: &str, pattern: &str) -> bool {
    let t = text.as_bytes();
    let p = pattern.as_bytes();
    let (mut ti, mut pi) = (0usize, 0usize);
    let (mut star_p, mut match_t) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi].eq_ignore_ascii_case(&t[ti])) {
            ti += 1;
            pi += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_p = Some(pi);
            match_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            match_t += 1;
            ti = match_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

#[allow(clippy::too_many_arguments)]
fn record_local_mock_response(
    shared: &Arc<ProxyShared>,
    started: Instant,
    started_ms: u64,
    method_str: String,
    scheme: String,
    target_host: String,
    path_and_query: String,
    url: String,
    req_headers: Vec<HeaderEntry>,
    collected: &[u8],
    pid: Option<u32>,
    proc_name: String,
    proc_path: String,
    req_script_logs: Vec<ScriptLogEntry>,
    status: u16,
    headers: Vec<HeaderEntry>,
    body: String,
) -> Response<ProxyBoxBody> {
    let ct = header_value(&headers, CONTENT_TYPE.as_str()).to_owned();
    let resp_bytes = body.into_bytes();
    let flow_id = shared.store.begin_flow(
        FlowSummary {
            id: 0,
            started_at_ms: started_ms,
            method: method_str,
            scheme,
            host: target_host,
            path: path_and_query,
            url,
            status,
            protocol: "MOCK".to_owned(),
            content_type: ct.clone(),
            req_bytes: collected.len() as u64,
            resp_bytes: resp_bytes.len() as u64,
            duration_ms: started.elapsed().as_millis() as u32,
            state: "completed".to_owned(),
            process_pid: pid,
            process_name: proc_name,
            process_path: proc_path,
            message_count: 0,
            error: None,
        },
        req_headers,
        collected,
    );
    if let Some(id) = flow_id {
        shared
            .store
            .set_response_head(id, status, Some("MOCK"), headers.clone(), ct);
        shared.store.append_script_logs(id, req_script_logs);
        shared.store.complete_flow(
            id,
            &resp_bytes,
            resp_bytes.len() as u64,
            FlowTiming {
                total_ms: started.elapsed().as_millis() as u32,
                ..Default::default()
            },
            None,
        );
    }

    let mut resp_builder = Response::builder().status(
        StatusCode::from_u16(status).unwrap_or(StatusCode::OK),
    );
    for h in &headers {
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(h.name.trim().as_bytes()),
            HeaderValue::from_str(h.value.trim()),
        ) {
            let lc = hn.as_str().to_ascii_lowercase();
            if lc != "content-length" && lc != "transfer-encoding" {
                resp_builder = resp_builder.header(hn, hv);
            }
        }
    }
    resp_builder = resp_builder.header(http::header::CONTENT_LENGTH, resp_bytes.len().to_string());
    resp_builder
        .body(full_body(resp_bytes))
        .unwrap_or_else(|_| error_response(StatusCode::INTERNAL_SERVER_ERROR, "mock build failed"))
}

fn match_url_and_method(url_pattern: &str, methods: &[String], method: &str, url: &str, host: &str) -> bool {
    if !methods.is_empty() && !methods.iter().any(|m| m.eq_ignore_ascii_case(method)) {
        return false;
    }
    let pat = url_pattern.trim();
    if pat.is_empty() || pat == "*" {
        return true;
    }
    if pat.contains('*') || pat.contains('?') {
        wildcard_glob_match(url, pat) || wildcard_glob_match(host, pat)
    } else {
        url.to_ascii_lowercase().contains(&pat.to_ascii_lowercase())
            || host_matches_pattern(host, pat)
    }
}

fn capture_rule_matches(
    rule: &CaptureScriptRule,
    method: &str,
    url: &str,
    host: &str,
    needed_phase: &str,
) -> bool {
    if !rule.enabled || rule.script.trim().is_empty() {
        return false;
    }
    let rp = rule.phase.trim().to_ascii_lowercase();
    let phase_ok = match needed_phase {
        "request" => rp.is_empty() || rp == "request" || rp == "both",
        "response" => rp == "response" || rp == "both",
        _ => false,
    };
    phase_ok && match_url_and_method(&rule.url_pattern, &rule.methods, method, url, host)
}

fn breakpoint_rule_matches(
    rule: &CaptureBreakpointRule,
    method: &str,
    url: &str,
    host: &str,
    needed_phase: &str,
) -> bool {
    if !rule.enabled {
        return false;
    }
    let phase_ok = match needed_phase {
        "request" => rule.break_on_request,
        "response" => rule.break_on_response,
        _ => false,
    };
    phase_ok && match_url_and_method(&rule.url_pattern, &rule.methods, method, url, host)
}

#[cfg(test)]
mod h2_tests {
    use super::*;

    #[test]
    fn send_over_h2_requires_and_forwards_absolute_https_uri() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let srv = tokio::spawn(async move {
                let (tcp, _) = listener.accept().await.unwrap();
                let svc = service_fn(|req: Request<Incoming>| async move {
                    assert_eq!(req.version(), hyper::Version::HTTP_2);
                    assert_eq!(req.uri().scheme_str(), Some("https"));
                    assert_eq!(req.uri().authority().map(|a| a.as_str()), Some("example.test"));
                    assert_eq!(req.uri().path_and_query().map(|p| p.as_str()), Some("/v1/ping?h2=1"));
                    Ok::<_, Infallible>(
                        Response::builder()
                            .status(200)
                            .header("alt-svc", "h3=\":443\"; ma=86400")
                            .body(full_body(b"h2-ok".to_vec()))
                            .unwrap(),
                    )
                });
                let _ = hyper::server::conn::http2::Builder::new(TokioExecutor::new())
                    .serve_connection(TokioIo::new(tcp), svc)
                    .await;
            });

            let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let req = Request::builder()
                .method(Method::GET)
                .uri("https://example.test/v1/ping?h2=1")
                .body(empty_body())
                .unwrap();
            let resp = send_over_h2(TokioIo::new(tcp), req).await.unwrap();
            assert_eq!(resp.status(), 200);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            assert_eq!(&bytes[..], b"h2-ok");
            let _ = srv.await;
        });
    }
}
