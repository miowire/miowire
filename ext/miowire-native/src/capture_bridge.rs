//! NSH native bridge exposing cross-platform `CaptureProxy` MITM engine, CA management,
//! upstream proxy detection, captured flow queries, cURL & HAR 1.2 export.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use miowire_proxy::{
    BreakpointResolution, CaptureConfig, DetectedUpstream, FlowDetail, FlowQuery, HeaderEntry,
    PendingBreakpointView, PlatformCertStore, PlatformProxyConfig, ProxyController, ReplayRequest,
    current_platform, default_spool_dir,
};
use nsh_core::prelude::*;

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureStatus {
    pub running: bool,
    pub recording: bool,
    pub port: u16,
    pub system_proxy_active: bool,
    pub decrypt_https: bool,
    pub strip_alt_svc: bool,
    pub ca_trusted: bool,
    pub ca_cert_path: String,
    pub ca_thumbprint: String,
    pub upstream_mode: String,
    pub upstream_host: String,
    pub upstream_port: u16,
    pub flow_count: u32,
    pub pending_breakpoint_count: u32,
    pub revision: f64,
    pub last_error: Option<String>,
}

/// Live paused HTTP request or response awaiting interactive breakpoint resolution.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CapturePendingBreakpoint {
    /// Monotonic pending breakpoint pause identifier.
    pub id: f64,
    /// Matched breakpoint rule ID.
    pub rule_id: String,
    /// Matched breakpoint rule display name.
    pub rule_name: String,
    /// Intercept phase (`request` | `response`).
    pub phase: String,
    /// Pause timestamp in Unix milliseconds.
    pub created_at_ms: f64,
    /// HTTP method (`GET`, `POST`, ...).
    pub method: String,
    /// Full request URL.
    pub url: String,
    /// Target host header.
    pub host: String,
    /// Upstream response status code (`0` in request phase).
    pub status: u16,
    /// Editable header list.
    pub headers: Vec<CaptureHeaderEntry>,
    /// Editable UTF-8 body preview.
    pub body: String,
    /// Whether the body exceeded the interactive edit limit and was truncated.
    pub body_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureActionResult {
    pub ok: bool,
    pub message: String,
    pub status: CaptureStatus,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DetectedUpstreamProxy {
    pub label: String,
    pub protocol: String,
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureFlowSummary {
    pub id: f64,
    pub started_at_ms: f64,
    pub method: String,
    pub scheme: String,
    pub host: String,
    pub path: String,
    pub url: String,
    pub status: u16,
    pub protocol: String,
    pub content_type: String,
    pub req_bytes: f64,
    pub resp_bytes: f64,
    pub duration_ms: u32,
    pub state: String,
    pub process_pid: Option<u32>,
    pub process_name: String,
    pub process_path: String,
    pub message_count: u32,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureFacetCount {
    pub name: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureFlowListResult {
    pub revision: f64,
    pub total_count: u32,
    pub flows: Vec<CaptureFlowSummary>,
    pub domains: Vec<CaptureFacetCount>,
    pub processes: Vec<CaptureFacetCount>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureHeaderEntry {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureBodyView {
    pub size_bytes: f64,
    pub truncated: bool,
    pub is_binary: bool,
    pub content_encoding: String,
    pub content_type: String,
    pub text: String,
    pub pretty_json: Option<String>,
    pub hex_preview: String,
    pub image_data_uri: Option<String>,
    pub image_width: Option<u32>,
    pub image_height: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureWsFrame {
    pub seq: f64,
    pub direction: String,
    pub opcode: String,
    pub fin: bool,
    pub length: u32,
    pub timestamp_ms: f64,
    pub preview: String,
    pub is_binary: bool,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureSseEvent {
    pub seq: f64,
    pub id: Option<String>,
    pub event: Option<String>,
    pub data: String,
    pub timestamp_ms: f64,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureFlowTiming {
    pub dns_tcp_ms: u32,
    pub tls_ms: u32,
    pub ttfb_ms: u32,
    pub download_ms: u32,
    pub total_ms: u32,
}

/// Console log entry emitted by live MITM capture request/response scripts.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureScriptLog {
    /// Log severity level (`log` | `info` | `warn` | `error` | `debug`).
    pub level: String,
    /// Formatted log line text.
    pub message: String,
    /// Elapsed milliseconds since script sandbox started.
    pub elapsed_ms: u32,
}

/// Complete inspected flow detail including headers, decoded bodies, frames, logs, and timing.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureFlowDetail {
    /// High-level request/response summary.
    pub summary: CaptureFlowSummary,
    /// Captured HTTP request headers.
    pub request_headers: Vec<CaptureHeaderEntry>,
    /// Captured HTTP response headers.
    pub response_headers: Vec<CaptureHeaderEntry>,
    /// Parsed URL query string key/value parameters.
    pub query_params: Vec<CaptureHeaderEntry>,
    /// Parsed `Cookie` entries from request headers.
    pub request_cookies: Vec<CaptureHeaderEntry>,
    /// Parsed `Set-Cookie` entries from response headers.
    pub response_cookies: Vec<CaptureHeaderEntry>,
    /// Decoded HTTP request body view.
    pub request_body: CaptureBodyView,
    /// Decoded HTTP response body view.
    pub response_body: CaptureBodyView,
    /// Captured WebSocket frames when upgraded.
    pub ws_frames: Vec<CaptureWsFrame>,
    /// Captured Server-Sent Events when `Content-Type` is `text/event-stream`.
    pub sse_events: Vec<CaptureSseEvent>,
    /// Console logs and errors emitted by capture rewrite/mock scripts for this flow.
    pub script_logs: Vec<CaptureScriptLog>,
    /// Connection, TLS, TTFB, download, and total durations in milliseconds.
    pub timing: CaptureFlowTiming,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CaptureReplayResult {
    pub ok: bool,
    pub message: String,
    pub flow_id: Option<f64>,
}

static CA_TRUSTED_CACHE: AtomicBool = AtomicBool::new(false);
static CA_PROBED_ONCE: AtomicBool = AtomicBool::new(false);

pub(crate) fn shared_controller() -> Result<&'static Arc<ProxyController>, String> {
    static CTRL: OnceLock<Result<Arc<ProxyController>, String>> = OnceLock::new();
    let res = CTRL.get_or_init(|| {
        let plat = current_platform();
        let _ = plat.recover_dirty_system_proxy_if_needed();
        let ca_dir = plat.app_data_dir().join("certs");
        let spool_dir = default_spool_dir(&plat.local_cache_dir());
        ProxyController::new(&ca_dir, spool_dir).map(Arc::new)
    });
    match res {
        Ok(c) => Ok(c),
        Err(e) => Err(e.clone()),
    }
}

fn controller() -> Result<&'static Arc<ProxyController>, String> {
    shared_controller()
}

fn last_error_slot() -> &'static Mutex<Option<String>> {
    static ERR: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    ERR.get_or_init(|| Mutex::new(None))
}

fn set_last_error(err: Option<String>) {
    if let Ok(mut g) = last_error_slot().lock() {
        *g = err;
    }
}

fn get_last_error() -> Option<String> {
    last_error_slot().lock().ok().and_then(|g| g.clone())
}

fn probe_ca_trust(force: bool, thumbprint: &str) -> bool {
    if force || !CA_PROBED_ONCE.swap(true, Ordering::SeqCst) {
        let trusted = current_platform().is_root_ca_trusted(thumbprint);
        CA_TRUSTED_CACHE.store(trusted, Ordering::Relaxed);
        return trusted;
    }
    CA_TRUSTED_CACHE.load(Ordering::Relaxed)
}

fn collect_status(force_ca_probe: bool) -> CaptureStatus {
    match controller() {
        Ok(ctrl) => {
            let cfg = ctrl.config_snapshot();
            let meta = ctrl.ca().metadata();
            let ca_trusted = probe_ca_trust(force_ca_probe, &meta.sha1_thumbprint);
            let list = ctrl.store().list(&FlowQuery {
                limit: Some(1),
                ..Default::default()
            });
            CaptureStatus {
                running: ctrl.is_running(),
                recording: ctrl.store().is_recording(),
                port: ctrl.active_port(),
                system_proxy_active: ctrl.is_system_proxy_active(),
                decrypt_https: cfg.decrypt_https,
                strip_alt_svc: cfg.strip_alt_svc,
                ca_trusted,
                ca_cert_path: meta.cert_cer_path.to_string_lossy().into_owned(),
                ca_thumbprint: meta.sha1_thumbprint.clone(),
                upstream_mode: cfg.upstream_mode,
                upstream_host: cfg.upstream_host,
                upstream_port: cfg.upstream_port,
                flow_count: list.total_count as u32,
                pending_breakpoint_count: ctrl.pending_breakpoint_count() as u32,
                revision: list.revision as f64,
                last_error: get_last_error(),
            }
        }
        Err(err) => CaptureStatus {
            running: false,
            recording: false,
            port: 9080,
            system_proxy_active: false,
            decrypt_https: false,
            strip_alt_svc: true,
            ca_trusted: false,
            ca_cert_path: String::new(),
            ca_thumbprint: String::new(),
            upstream_mode: "direct".to_owned(),
            upstream_host: String::new(),
            upstream_port: 0,
            flow_count: 0,
            pending_breakpoint_count: 0,
            revision: 0.0,
            last_error: Some(err),
        },
    }
}

fn map_summary(s: miowire_proxy::FlowSummary) -> CaptureFlowSummary {
    CaptureFlowSummary {
        id: s.id as f64,
        started_at_ms: s.started_at_ms as f64,
        method: s.method,
        scheme: s.scheme,
        host: s.host,
        path: s.path,
        url: s.url,
        status: s.status,
        protocol: s.protocol,
        content_type: s.content_type,
        req_bytes: s.req_bytes as f64,
        resp_bytes: s.resp_bytes as f64,
        duration_ms: s.duration_ms,
        state: s.state,
        process_pid: s.process_pid,
        process_name: s.process_name,
        process_path: s.process_path,
        message_count: s.message_count as u32,
        error: s.error,
    }
}

pub(crate) fn map_headers(list: Vec<miowire_proxy::HeaderEntry>) -> Vec<CaptureHeaderEntry> {
    list.into_iter()
        .map(|h| CaptureHeaderEntry {
            name: h.name,
            value: h.value,
        })
        .collect()
}

pub(crate) fn map_body_view(b: miowire_proxy::BodyPayloadView) -> CaptureBodyView {
    CaptureBodyView {
        size_bytes: b.size_bytes as f64,
        truncated: b.truncated,
        is_binary: b.is_binary,
        content_encoding: b.content_encoding,
        content_type: b.content_type,
        text: b.text,
        pretty_json: b.pretty_json,
        hex_preview: b.hex_preview,
        image_data_uri: b.image_data_uri,
        image_width: b.image_width,
        image_height: b.image_height,
    }
}

fn map_detail(d: FlowDetail) -> CaptureFlowDetail {
    CaptureFlowDetail {
        summary: map_summary(d.summary),
        request_headers: map_headers(d.request_headers),
        response_headers: map_headers(d.response_headers),
        query_params: map_headers(d.query_params),
        request_cookies: map_headers(d.request_cookies),
        response_cookies: map_headers(d.response_cookies),
        request_body: map_body_view(d.request_body),
        response_body: map_body_view(d.response_body),
        ws_frames: d
            .ws_frames
            .into_iter()
            .map(|f| CaptureWsFrame {
                seq: f.seq as f64,
                direction: f.direction,
                opcode: f.opcode,
                fin: f.fin,
                length: f.length as u32,
                timestamp_ms: f.timestamp_ms as f64,
                preview: f.preview,
                is_binary: f.is_binary,
            })
            .collect(),
        sse_events: d
            .sse_events
            .into_iter()
            .map(|e| CaptureSseEvent {
                seq: e.seq as f64,
                id: e.id,
                event: e.event,
                data: e.data,
                timestamp_ms: e.timestamp_ms as f64,
            })
            .collect(),
        script_logs: d
            .script_logs
            .into_iter()
            .map(|l| CaptureScriptLog {
                level: l.level,
                message: l.message,
                elapsed_ms: l.elapsed_ms,
            })
            .collect(),
        timing: CaptureFlowTiming {
            dns_tcp_ms: d.timing.dns_tcp_ms,
            tls_ms: d.timing.tls_ms,
            ttfb_ms: d.timing.ttfb_ms,
            download_ms: d.timing.download_ms,
            total_ms: d.timing.total_ms,
        },
    }
}

/// Cross-platform MITM capture proxy, CA store, upstream proxy chaining, and flow inspector bridge.
#[module]
pub struct CaptureProxy;

#[module]
impl CaptureProxy {
    /// Returns live MITM capture proxy status, CA trust state, and flow revision.
    pub fn get_status() -> CaptureStatus {
        collect_status(false)
    }

    /// Re-verifies OS Root CA trust state and returns updated status.
    pub async fn refresh_status() -> CaptureStatus {
        blocking(|| collect_status(true))
            .await
            .unwrap_or_else(|_| collect_status(false))
    }

    /// Starts the MITM capture proxy on `config.port` (or updates & restarts if already active).
    pub async fn start_proxy(config_json: String) -> CaptureActionResult {
        blocking(move || {
            let cfg: CaptureConfig = match serde_json::from_str(&config_json) {
                Ok(c) => c,
                Err(e) => {
                    let msg = format!("抓包配置解析失败: {e}");
                    set_last_error(Some(msg.clone()));
                    return CaptureActionResult {
                        ok: false,
                        message: msg,
                        status: collect_status(false),
                    };
                }
            };
            let ctrl = match controller() {
                Ok(c) => c,
                Err(e) => {
                    set_last_error(Some(e.clone()));
                    return CaptureActionResult {
                        ok: false,
                        message: e,
                        status: collect_status(false),
                    };
                }
            };
            match ctrl.start(cfg) {
                Ok(port) => {
                    set_last_error(None);
                    let st = collect_status(true);
                    let msg = if st.upstream_mode != "direct" {
                        format!(
                            "监听 127.0.0.1:{port} · 已串联上游 {} {}:{}",
                            st.upstream_mode.to_uppercase(),
                            st.upstream_host,
                            st.upstream_port
                        )
                    } else {
                        format!("抓包代理已启动（127.0.0.1:{port}）")
                    };
                    CaptureActionResult {
                        ok: true,
                        message: msg,
                        status: st,
                    }
                }
                Err(e) => {
                    set_last_error(Some(e.clone()));
                    CaptureActionResult {
                        ok: false,
                        message: e,
                        status: collect_status(false),
                    }
                }
            }
        })
        .await
        .unwrap_or_else(|e| CaptureActionResult {
            ok: false,
            message: format!("启动抓包代理任务失败: {e}"),
            status: collect_status(false),
        })
    }

    /// Stops the MITM capture proxy and restores original system proxy settings if enabled.
    pub fn stop_proxy() -> CaptureActionResult {
        match controller() {
            Ok(ctrl) => match ctrl.stop() {
                Ok(()) => {
                    set_last_error(None);
                    CaptureActionResult {
                        ok: true,
                        message: "抓包代理已停止，系统代理已恢复".to_owned(),
                        status: collect_status(false),
                    }
                }
                Err(e) => {
                    set_last_error(Some(e.clone()));
                    CaptureActionResult {
                        ok: false,
                        message: e,
                        status: collect_status(false),
                    }
                }
            },
            Err(e) => CaptureActionResult {
                ok: false,
                message: e,
                status: collect_status(false),
            },
        }
    }

    /// Updates live capture options (system proxy, HTTPS decrypt, Alt-Svc downgrade, upstream, bypass).
    pub fn update_config(config_json: String) -> CaptureActionResult {
        let cfg: CaptureConfig = match serde_json::from_str(&config_json) {
            Ok(c) => c,
            Err(e) => {
                let msg = format!("抓包配置解析失败: {e}");
                set_last_error(Some(msg.clone()));
                return CaptureActionResult {
                    ok: false,
                    message: msg,
                    status: collect_status(false),
                };
            }
        };
        match controller().and_then(|ctrl| ctrl.update_config(cfg)) {
            Ok(()) => {
                set_last_error(None);
                CaptureActionResult {
                    ok: true,
                    message: "抓包配置已更新".to_owned(),
                    status: collect_status(false),
                }
            }
            Err(e) => {
                set_last_error(Some(e.clone()));
                CaptureActionResult {
                    ok: false,
                    message: e,
                    status: collect_status(false),
                }
            }
        }
    }

    /// Pauses or resumes recording captured flows without tearing down the proxy port.
    pub fn set_recording(recording: bool) -> CaptureStatus {
        if let Ok(ctrl) = controller() {
            ctrl.store().set_recording(recording);
        }
        collect_status(false)
    }

    /// Lists all HTTP requests or responses currently paused at interactive breakpoints.
    pub fn list_breakpoints() -> Vec<CapturePendingBreakpoint> {
        match controller() {
            Ok(ctrl) => ctrl
                .list_pending_breakpoints()
                .into_iter()
                .map(|b: PendingBreakpointView| CapturePendingBreakpoint {
                    id: b.id as f64,
                    rule_id: b.rule_id,
                    rule_name: b.rule_name,
                    phase: b.phase,
                    created_at_ms: b.created_at_ms as f64,
                    method: b.method,
                    url: b.url,
                    host: b.host,
                    status: b.status,
                    headers: map_headers(b.headers),
                    body: b.body,
                    body_truncated: b.body_truncated,
                })
                .collect(),
            Err(_) => Vec::new(),
        }
    }

    /// Resolves a paused breakpoint with edited request/response fields, Mock response, or Abort.
    pub fn resolve_breakpoint(id: f64, resolution_json: String) -> CaptureActionResult {
        #[derive(serde::Deserialize, Default)]
        #[serde(rename_all = "camelCase", default)]
        struct JsBpResolution {
            action: String,
            method: Option<String>,
            url: Option<String>,
            status: Option<u16>,
            headers: Option<Vec<HeaderEntry>>,
            body: Option<String>,
        }
        let parsed: JsBpResolution = match serde_json::from_str(&resolution_json) {
            Ok(v) => v,
            Err(e) => {
                return CaptureActionResult {
                    ok: false,
                    message: format!("断点放行参数解析失败: {e}"),
                    status: collect_status(false),
                };
            }
        };
        let bp_id = if id.is_finite() && id >= 1.0 { id as u64 } else { 0 };
        let res = BreakpointResolution {
            action: if parsed.action.is_empty() {
                "continue".to_owned()
            } else {
                parsed.action
            },
            method: parsed.method,
            url: parsed.url,
            status: parsed.status,
            headers: parsed.headers,
            body: parsed.body,
        };
        match controller() {
            Ok(ctrl) => {
                let ok = ctrl.resolve_breakpoint(bp_id, res);
                CaptureActionResult {
                    ok,
                    message: if ok {
                        format!("断点 #{bp_id} 已处理")
                    } else {
                        format!("断点 #{bp_id} 已不存在或已超时放行")
                    },
                    status: collect_status(false),
                }
            }
            Err(e) => CaptureActionResult {
                ok: false,
                message: e,
                status: collect_status(false),
            },
        }
    }

    /// Releases all currently paused interactive breakpoints unmodified.
    pub fn release_all_breakpoints() -> CaptureActionResult {
        match controller() {
            Ok(ctrl) => {
                let count = ctrl.release_all_breakpoints();
                CaptureActionResult {
                    ok: true,
                    message: format!("已全部放行 {count} 个暂停中的断点"),
                    status: collect_status(false),
                }
            }
            Err(e) => CaptureActionResult {
                ok: false,
                message: e,
                status: collect_status(false),
            },
        }
    }

    /// Installs the per-machine MioWire Root CA into the current user's trusted store.
    pub async fn install_ca_cert() -> CaptureActionResult {
        blocking(|| {
            let ctrl = match controller() {
                Ok(c) => c,
                Err(e) => {
                    return CaptureActionResult {
                        ok: false,
                        message: e,
                        status: collect_status(false),
                    };
                }
            };
            let meta = ctrl.ca().metadata();
            match current_platform().install_root_ca(&meta.cert_cer_path) {
                Ok(()) => {
                    set_last_error(None);
                    let st = collect_status(true);
                    CaptureActionResult {
                        ok: true,
                        message: "MioWire Root CA 已安装到当前用户受信任根证书存储".to_owned(),
                        status: st,
                    }
                }
                Err(e) => {
                    set_last_error(Some(e.clone()));
                    CaptureActionResult {
                        ok: false,
                        message: e,
                        status: collect_status(true),
                    }
                }
            }
        })
        .await
        .unwrap_or_else(|e| CaptureActionResult {
            ok: false,
            message: format!("安装 Root CA 失败: {e}"),
            status: collect_status(false),
        })
    }

    /// Removes the MioWire Root CA from the current user's trusted store.
    pub async fn uninstall_ca_cert() -> CaptureActionResult {
        blocking(|| {
            let ctrl = match controller() {
                Ok(c) => c,
                Err(e) => {
                    return CaptureActionResult {
                        ok: false,
                        message: e,
                        status: collect_status(false),
                    };
                }
            };
            let meta = ctrl.ca().metadata();
            match current_platform().uninstall_root_ca(&meta.sha1_thumbprint) {
                Ok(()) => {
                    set_last_error(None);
                    let st = collect_status(true);
                    CaptureActionResult {
                        ok: true,
                        message: "MioWire Root CA 已从受信任根证书存储移除".to_owned(),
                        status: st,
                    }
                }
                Err(e) => {
                    set_last_error(Some(e.clone()));
                    CaptureActionResult {
                        ok: false,
                        message: e,
                        status: collect_status(true),
                    }
                }
            }
        })
        .await
        .unwrap_or_else(|e| CaptureActionResult {
            ok: false,
            message: format!("卸载 Root CA 失败: {e}"),
            status: collect_status(false),
        })
    }

    /// Probes common local HTTP / SOCKS5 proxy ports (e.g. Clash 7890, v2rayN 10808) for chaining.
    pub async fn detect_upstream_proxies() -> Vec<DetectedUpstreamProxy> {
        blocking(|| {
            let exclude = controller()
                .ok()
                .filter(|c| c.is_running())
                .map(|c| c.active_port());
            current_platform()
                .detect_local_upstreams(exclude)
                .into_iter()
                .map(|d: DetectedUpstream| DetectedUpstreamProxy {
                    label: d.label,
                    protocol: d.protocol,
                    host: d.host,
                    port: d.port,
                })
                .collect()
        })
        .await
        .unwrap_or_default()
    }

    /// Lists filtered captured flows (newest first) plus domain and process facet counts.
    pub fn list_flows(query_json: String) -> CaptureFlowListResult {
        let q: FlowQuery = serde_json::from_str(&query_json).unwrap_or_default();
        let Ok(ctrl) = controller() else {
            return CaptureFlowListResult {
                revision: 0.0,
                total_count: 0,
                flows: Vec::new(),
                domains: Vec::new(),
                processes: Vec::new(),
            };
        };
        let res = ctrl.store().list(&q);
        CaptureFlowListResult {
            revision: res.revision as f64,
            total_count: res.total_count as u32,
            flows: res.flows.into_iter().map(map_summary).collect(),
            domains: res
                .domains
                .into_iter()
                .map(|f| CaptureFacetCount {
                    name: f.name,
                    count: f.count as u32,
                })
                .collect(),
            processes: res
                .processes
                .into_iter()
                .map(|f| CaptureFacetCount {
                    name: f.name,
                    count: f.count as u32,
                })
                .collect(),
        }
    }

    /// Reads full headers, decoded bodies, WebSocket frames, SSE events, and timing for one flow.
    pub fn get_flow_detail(flow_id: f64) -> Option<CaptureFlowDetail> {
        let id = if flow_id >= 0.0 { flow_id as u64 } else { return None };
        controller().ok()?.store().detail(id).map(map_detail)
    }

    /// Deletes a single captured flow and frees any spooled body files.
    pub fn delete_flow(flow_id: f64) -> CaptureStatus {
        if flow_id >= 0.0 {
            if let Ok(ctrl) = controller() {
                ctrl.store().delete_flow(flow_id as u64);
            }
        }
        collect_status(false)
    }

    /// Clears all recorded flows and reclaims disk spool files.
    pub fn clear_flows() -> CaptureStatus {
        if let Ok(ctrl) = controller() {
            ctrl.store().clear();
        }
        collect_status(false)
    }

    /// Exports captured flows as HAR 1.2 JSON (pass `""` or `"[]"` to export all flows).
    pub fn export_har(flow_ids_json: String) -> String {
        let ids: Option<Vec<u64>> = serde_json::from_str::<Vec<f64>>(&flow_ids_json)
            .ok()
            .filter(|v| !v.is_empty())
            .map(|v| v.into_iter().filter(|&x| x >= 0.0).map(|x| x as u64).collect());
        match controller() {
            Ok(ctrl) => ctrl.store().export_har(ids.as_deref()),
            Err(_) => r#"{"log":{"version":"1.2","creator":{"name":"MioWire","version":"0.1.0"},"entries":[]}}"#.to_owned(),
        }
    }

    /// Generates a cURL command reproducing the captured HTTP/HTTPS request.
    pub fn export_curl(flow_id: f64) -> Option<String> {
        let id = if flow_id >= 0.0 { flow_id as u64 } else { return None };
        controller().ok()?.store().build_curl(id)
    }

    /// Re-sends a captured flow immediately and records the new exchange into the flow store.
    pub async fn repeat_flow(flow_id: f64) -> CaptureReplayResult {
        if flow_id < 0.0 {
            return CaptureReplayResult {
                ok: false,
                message: "无效的请求 ID".to_owned(),
                flow_id: None,
            };
        }
        let id = flow_id as u64;
        blocking(move || {
            let ctrl = match controller() {
                Ok(c) => c,
                Err(e) => {
                    return CaptureReplayResult {
                        ok: false,
                        message: e,
                        flow_id: None,
                    };
                }
            };
            match ctrl.repeat_flow(id) {
                Ok(new_id) => CaptureReplayResult {
                    ok: true,
                    message: format!("已重发请求（新记录 #{new_id}）"),
                    flow_id: Some(new_id as f64),
                },
                Err(e) => CaptureReplayResult {
                    ok: false,
                    message: e,
                    flow_id: None,
                },
            }
        })
        .await
        .unwrap_or_else(|e| CaptureReplayResult {
            ok: false,
            message: format!("重发任务失败: {e}"),
            flow_id: None,
        })
    }

    /// Sends a custom edited HTTP/HTTPS request through MioWire and records it into the flow store.
    pub async fn replay_request(req_json: String) -> CaptureReplayResult {
        blocking(move || {
            let parsed: ReplayRequest = match serde_json::from_str(&req_json) {
                Ok(r) => r,
                Err(e) => {
                    return CaptureReplayResult {
                        ok: false,
                        message: format!("重发请求参数解析失败: {e}"),
                        flow_id: None,
                    };
                }
            };
            let ctrl = match controller() {
                Ok(c) => c,
                Err(e) => {
                    return CaptureReplayResult {
                        ok: false,
                        message: e,
                        flow_id: None,
                    };
                }
            };
            match ctrl.replay_request(parsed) {
                Ok(new_id) => CaptureReplayResult {
                    ok: true,
                    message: format!("请求已发送（记录 #{new_id}）"),
                    flow_id: Some(new_id as f64),
                },
                Err(e) => CaptureReplayResult {
                    ok: false,
                    message: e,
                    flow_id: None,
                },
            }
        })
        .await
        .unwrap_or_else(|e| CaptureReplayResult {
            ok: false,
            message: format!("发送请求任务失败: {e}"),
            flow_id: None,
        })
    }

    /// Imports entries from a HAR 1.2 JSON string into the live capture store.
    pub fn import_har(har_json: String) -> CaptureActionResult {
        match controller() {
            Ok(ctrl) => match ctrl.store().import_har(&har_json) {
                Ok(count) => CaptureActionResult {
                    ok: true,
                    message: format!("已导入 {count} 条 HAR 请求记录"),
                    status: collect_status(false),
                },
                Err(e) => CaptureActionResult {
                    ok: false,
                    message: e,
                    status: collect_status(false),
                },
            },
            Err(e) => CaptureActionResult {
                ok: false,
                message: e,
                status: collect_status(false),
            },
        }
    }
}
