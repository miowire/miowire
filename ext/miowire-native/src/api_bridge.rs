//! NSH native bridge exposing high-performance HTTP/H2/SSE/WebSocket API testing,
//! template variable resolution, `quickjs-jit` script sandbox execution, and live request cancellation.

use nsh_core::prelude::*;

use miowire_proxy::{ApiExecuteInput, WsConnectInput};

use crate::capture_bridge::{
    CaptureBodyView, CaptureFlowTiming, CaptureHeaderEntry, CaptureSseEvent, CaptureWsFrame,
    map_body_view, map_headers, shared_controller,
};

/// Single key/value environment or global variable patch emitted by pre/post scripts (`value: null` means unset).
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ApiVarPatch {
    /// Variable key name.
    pub key: String,
    /// New string value, or `null` if the script unset this variable.
    pub value: Option<String>,
}

/// Assertion outcome emitted by `ctx.test(name, fn)` / `pm.test(name, fn)` inside a post-response script.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ApiScriptAssertion {
    /// Test case name.
    pub name: String,
    /// Whether the assertion passed without throwing.
    pub passed: bool,
    /// Assertion failure message, if `passed` is `false`.
    pub error: Option<String>,
}

/// Console log line emitted by `console.log/info/warn/error/debug` inside pre/post scripts.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ApiScriptLog {
    /// Log severity level (`log` | `info` | `warn` | `error` | `debug`).
    pub level: String,
    /// Formatted log line text.
    pub message: String,
    /// Elapsed milliseconds since script sandbox started.
    pub elapsed_ms: u32,
}

/// Real-time JavaScript syntax diagnostic emitted by QuickJS compile-only checker.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ApiScriptDiagnostic {
    /// Zero-based line index of the syntax error.
    pub line: u32,
    /// Zero-based column offset in UTF-16 code units.
    pub column: u32,
    /// Human-readable QuickJS compiler error message.
    pub message: String,
}

/// Full execution result of an API request including response body, timing, assertions, logs, and variable patches.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ApiRunResult {
    /// Whether execution succeeded cleanly without script or transport errors.
    pub ok: bool,
    /// Execution phase (`completed` | `pre_script_error` | `network_error` | `cancelled` | `validation_error`).
    pub phase: String,
    /// HTTP status code (`0` on transport/script error).
    pub status: u16,
    /// HTTP status reason phrase (e.g. `OK`, `Not Found`).
    pub status_text: String,
    /// Negotiated protocol tag (`HTTP/1.1` | `H2` | `SSE`).
    pub protocol: String,
    /// Final resolved URL after template interpolation and redirects.
    pub final_url: String,
    /// Number of HTTP redirects followed (`0..=5`).
    pub redirect_count: u32,
    /// Final HTTP method sent on the wire.
    pub request_method_sent: String,
    /// Final HTTP headers sent on the wire.
    pub request_headers_sent: Vec<CaptureHeaderEntry>,
    /// Final HTTP request body sent on the wire (UTF-8 preview up to 64 KB).
    pub request_body_sent: String,
    /// Connected upstream socket address (`ip:port`).
    pub remote_addr: String,
    /// Negotiated TLS cipher suite name (empty for plain HTTP).
    pub tls_cipher: String,
    /// HTTP response headers received.
    pub response_headers: Vec<CaptureHeaderEntry>,
    /// Parsed `Set-Cookie` entries returned by the server.
    pub response_cookies: Vec<CaptureHeaderEntry>,
    /// Decoded response body view (pretty JSON, raw text, hex, or inline image metadata).
    pub response_body: CaptureBodyView,
    /// Parsed SSE events when response `Content-Type` is `text/event-stream`.
    pub sse_events: Vec<CaptureSseEvent>,
    /// Detailed timing waterfall (`dns_tcp_ms`, `tls_ms`, `ttfb_ms`, `download_ms`, `total_ms`).
    pub timing: CaptureFlowTiming,
    /// Results of all `ctx.test` / `pm.test` assertions executed in the post-response script.
    pub assertions: Vec<ApiScriptAssertion>,
    /// Console output lines collected from pre-request and post-response scripts.
    pub console_logs: Vec<ApiScriptLog>,
    /// Active environment variable updates produced by scripts.
    pub env_updates: Vec<ApiVarPatch>,
    /// Global variable updates produced by scripts.
    pub global_updates: Vec<ApiVarPatch>,
    /// Unresolved `{{variable}}` names found in URL, headers, or body.
    pub unresolved_vars: Vec<String>,
    /// Recorded flow ID inside Capture Store when `recordToCapture` is enabled.
    pub capture_flow_id: Option<f64>,
    /// Human-readable error message, if any.
    pub error: Option<String>,
}

/// Live WebSocket interactive client session snapshot and frame log.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ApiWsSessionView {
    /// Whether the latest WebSocket connect/send operation succeeded.
    pub ok: bool,
    /// Unique live WebSocket session ID.
    pub session_id: String,
    /// Whether the WebSocket TCP/TLS connection is currently open.
    pub connected: bool,
    /// Resolved `ws://` or `wss://` endpoint URL.
    pub url: String,
    /// Human-readable connection state message or error detail.
    pub message: String,
    /// Bidirectional WebSocket frames captured during this session.
    pub frames: Vec<CaptureWsFrame>,
    /// Monotonic revision incremented on new frames or state transitions.
    pub revision: f64,
}

fn empty_body_view() -> CaptureBodyView {
    CaptureBodyView {
        size_bytes: 0.0,
        truncated: false,
        is_binary: false,
        content_encoding: String::new(),
        content_type: String::new(),
        text: String::new(),
        pretty_json: None,
        hex_preview: String::new(),
        image_data_uri: None,
        image_width: None,
        image_height: None,
    }
}

fn map_var_patches(
    map: std::collections::BTreeMap<String, Option<String>>,
) -> Vec<ApiVarPatch> {
    map.into_iter()
        .map(|(key, value)| ApiVarPatch { key, value })
        .collect()
}

fn map_ws_snapshot(s: miowire_proxy::WsSessionSnapshot) -> ApiWsSessionView {
    ApiWsSessionView {
        ok: s.ok,
        session_id: s.session_id,
        connected: s.connected,
        url: s.url,
        message: s.message,
        frames: s
            .frames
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
        revision: s.revision as f64,
    }
}

fn error_run_result(phase: &str, msg: String) -> ApiRunResult {
    ApiRunResult {
        ok: false,
        phase: phase.to_owned(),
        status: 0,
        status_text: "Error".to_owned(),
        protocol: String::new(),
        final_url: String::new(),
        redirect_count: 0,
        request_method_sent: String::new(),
        request_headers_sent: Vec::new(),
        request_body_sent: String::new(),
        remote_addr: String::new(),
        tls_cipher: String::new(),
        response_headers: Vec::new(),
        response_cookies: Vec::new(),
        response_body: empty_body_view(),
        sse_events: Vec::new(),
        timing: CaptureFlowTiming {
            dns_tcp_ms: 0,
            tls_ms: 0,
            ttfb_ms: 0,
            download_ms: 0,
            total_ms: 0,
        },
        assertions: Vec::new(),
        console_logs: Vec::new(),
        env_updates: Vec::new(),
        global_updates: Vec::new(),
        unresolved_vars: Vec::new(),
        capture_flow_id: None,
        error: Some(msg),
    }
}

/// High-performance API Testing runner (`executeRequest`, cancellation, and live WebSocket sessions).
#[module]
pub struct ApiRunner;

#[module]
impl ApiRunner {
    /// Executes an HTTP/HTTPS/SSE API request with `quickjs-jit` pre/post scripts and variable interpolation.
    pub async fn execute_request(input_json: String) -> ApiRunResult {
        blocking(move || {
            let input: ApiExecuteInput = match serde_json::from_str(&input_json) {
                Ok(v) => v,
                Err(e) => return error_run_result("validation_error", format!("请求参数解析失败: {e}")),
            };
            let ctrl = match shared_controller() {
                Ok(c) => c,
                Err(e) => return error_run_result("network_error", e),
            };
            let out = ctrl.execute_api_request(input);
            ApiRunResult {
                ok: out.ok,
                phase: out.phase,
                status: out.status,
                status_text: out.status_text,
                protocol: out.protocol,
                final_url: out.final_url,
                redirect_count: out.redirect_count as u32,
                request_method_sent: out.request_method_sent,
                request_headers_sent: map_headers(out.request_headers_sent),
                request_body_sent: out.request_body_sent,
                remote_addr: out.remote_addr,
                tls_cipher: out.tls_cipher,
                response_headers: map_headers(out.response_headers),
                response_cookies: map_headers(out.response_cookies),
                response_body: map_body_view(out.response_body),
                sse_events: out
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
                timing: CaptureFlowTiming {
                    dns_tcp_ms: out.timing.dns_tcp_ms,
                    tls_ms: out.timing.tls_ms,
                    ttfb_ms: out.timing.ttfb_ms,
                    download_ms: out.timing.download_ms,
                    total_ms: out.timing.total_ms,
                },
                assertions: out
                    .assertions
                    .into_iter()
                    .map(|a| ApiScriptAssertion {
                        name: a.name,
                        passed: a.passed,
                        error: a.error,
                    })
                    .collect(),
                console_logs: out
                    .console_logs
                    .into_iter()
                    .map(|l| ApiScriptLog {
                        level: l.level,
                        message: l.message,
                        elapsed_ms: l.elapsed_ms,
                    })
                    .collect(),
                env_updates: map_var_patches(out.env_updates),
                global_updates: map_var_patches(out.global_updates),
                unresolved_vars: out.unresolved_vars,
                capture_flow_id: out.capture_flow_id.map(|id| id as f64),
                error: out.error,
            }
        })
        .await
        .unwrap_or_else(|e| error_run_result("network_error", format!("请求任务失败: {e}")))
    }

    /// Cancels an in-flight API HTTP request identified by `request_token`.
    pub fn cancel_request(request_token: String) -> bool {
        shared_controller()
            .map(|c| c.cancel_api_request(&request_token))
            .unwrap_or(false)
    }

    /// Validates JavaScript syntax via QuickJS compile-only check without executing code.
    pub fn validate_script(script: String) -> Option<ApiScriptDiagnostic> {
        miowire_proxy::validate_js_script(&script).map(|d| ApiScriptDiagnostic {
            line: d.line,
            column: d.column,
            message: d.message,
        })
    }

    /// Opens an interactive WebSocket (`ws://` or `wss://`) debugging session.
    pub async fn ws_connect(input_json: String) -> ApiWsSessionView {
        blocking(move || {
            let input: WsConnectInput = match serde_json::from_str(&input_json) {
                Ok(v) => v,
                Err(e) => {
                    return ApiWsSessionView {
                        ok: false,
                        session_id: String::new(),
                        connected: false,
                        url: String::new(),
                        message: format!("WebSocket 参数解析失败: {e}"),
                        frames: Vec::new(),
                        revision: 0.0,
                    };
                }
            };
            match shared_controller() {
                Ok(ctrl) => map_ws_snapshot(ctrl.ws_connect(input)),
                Err(e) => ApiWsSessionView {
                    ok: false,
                    session_id: String::new(),
                    connected: false,
                    url: input.url,
                    message: e,
                    frames: Vec::new(),
                    revision: 0.0,
                },
            }
        })
        .await
        .unwrap_or_else(|e| ApiWsSessionView {
            ok: false,
            session_id: String::new(),
            connected: false,
            url: String::new(),
            message: format!("WebSocket 连接任务失败: {e}"),
            frames: Vec::new(),
            revision: 0.0,
        })
    }

    /// Sends a WebSocket frame (`text` | `binary` | `ping`) on an active session.
    pub async fn ws_send(
        session_id: String,
        payload: String,
        opcode: String,
    ) -> ApiWsSessionView {
        blocking(move || {
            let ctrl = match shared_controller() {
                Ok(c) => c,
                Err(e) => {
                    return ApiWsSessionView {
                        ok: false,
                        session_id,
                        connected: false,
                        url: String::new(),
                        message: e,
                        frames: Vec::new(),
                        revision: 0.0,
                    };
                }
            };
            match ctrl.ws_send(&session_id, &payload, &opcode) {
                Ok(snap) => map_ws_snapshot(snap),
                Err(e) => {
                    let mut view = ctrl
                        .ws_poll(&session_id)
                        .map(map_ws_snapshot)
                        .unwrap_or(ApiWsSessionView {
                            ok: false,
                            session_id,
                            connected: false,
                            url: String::new(),
                            message: e.clone(),
                            frames: Vec::new(),
                            revision: 0.0,
                        });
                    view.ok = false;
                    view.message = e;
                    view
                }
            }
        })
        .await
        .unwrap_or_else(|e| ApiWsSessionView {
            ok: false,
            session_id: String::new(),
            connected: false,
            url: String::new(),
            message: format!("WebSocket 发送任务失败: {e}"),
            frames: Vec::new(),
            revision: 0.0,
        })
    }

    /// Polls updated frames and connection status for an active WebSocket session.
    pub fn ws_poll(session_id: String) -> Option<ApiWsSessionView> {
        shared_controller()
            .ok()?
            .ws_poll(&session_id)
            .map(map_ws_snapshot)
    }

    /// Gracefully closes an active WebSocket debugging session.
    pub async fn ws_disconnect(session_id: String) -> bool {
        blocking(move || {
            shared_controller()
                .map(|c| c.ws_disconnect(&session_id))
                .unwrap_or(false)
        })
        .await
        .unwrap_or(false)
    }
}
