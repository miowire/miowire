//! High-performance API Testing HTTP/1.1, H2, SSE, and interactive WebSocket client
//! with `{{variable}}` interpolation, `quickjs-jit` pre/post script hooks, redirect following,
//! self-signed TLS bypass, upstream proxy chaining, and optional Capture Store mirroring.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use http::header::{CONTENT_LENGTH, CONTENT_TYPE, LOCATION};
use http::{HeaderName, HeaderValue, Method, Request, Uri};
use http_body_util::BodyExt;
use hyper::body::Frame;
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot};
use tokio_rustls::TlsConnector;

use crate::proxy::{
    ProxyBoxBody, ProxyController, collect_headers, dial_upstream_tcp, empty_body, full_body,
    send_over_h1, send_over_h2, split_host_port,
};
use crate::script::{
    PostResponseScriptInput, PreRequestScriptInput, ScriptAssertionEntry, ScriptHttpFetcher,
    ScriptLogEntry, ScriptSubRequest, ScriptSubResponse, generate_uuid_v4,
    resolve_dynamic_template_expr, run_post_response_script, run_pre_request_script,
};
use crate::store::{
    BodyPayloadView, FlowSummary, FlowTiming, HeaderEntry, MAX_SPOOL_BYTES, build_body_view,
    current_unix_ms, header_value, parse_response_cookies,
};
use crate::ws_sse::{SseEventRecord, SseStreamParser, WsFrameParser, WsFrameRecord};

static WS_SESSION_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NamedScriptStage {
    pub label: String,
    pub script: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ApiExecuteInput {
    pub request_token: String,
    pub method: String,
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub env: BTreeMap<String, String>,
    pub globals: BTreeMap<String, String>,
    pub pre_scripts: Vec<NamedScriptStage>,
    pub post_scripts: Vec<NamedScriptStage>,
    pub pre_script: String,
    pub post_script: String,
    pub timeout_ms: u64,
    pub script_timeout_ms: u64,
    pub follow_redirects: bool,
    pub verify_tls: bool,
    pub record_to_capture: bool,
    pub http_version: String, // "auto" | "http1" | "http2" | "http3"
}

impl Default for ApiExecuteInput {
    fn default() -> Self {
        Self {
            request_token: String::new(),
            method: "GET".to_owned(),
            url: String::new(),
            headers: Vec::new(),
            body: String::new(),
            env: BTreeMap::new(),
            globals: BTreeMap::new(),
            pre_scripts: Vec::new(),
            post_scripts: Vec::new(),
            pre_script: String::new(),
            post_script: String::new(),
            timeout_ms: 30_000,
            script_timeout_ms: 3_000,
            follow_redirects: true,
            verify_tls: true,
            record_to_capture: true,
            http_version: "auto".to_owned(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiExecuteOutput {
    pub ok: bool,
    pub phase: String, // "completed" | "pre_script_error" | "network_error" | "cancelled" | "validation_error"
    pub status: u16,
    pub status_text: String,
    pub protocol: String,
    pub final_url: String,
    pub redirect_count: u8,
    pub request_method_sent: String,
    pub request_headers_sent: Vec<HeaderEntry>,
    pub request_body_sent: String,
    pub remote_addr: String,
    pub tls_cipher: String,
    pub response_headers: Vec<HeaderEntry>,
    pub response_cookies: Vec<HeaderEntry>,
    pub response_body: BodyPayloadView,
    pub sse_events: Vec<SseEventRecord>,
    pub timing: FlowTiming,
    pub assertions: Vec<ScriptAssertionEntry>,
    pub console_logs: Vec<ScriptLogEntry>,
    pub env_updates: BTreeMap<String, Option<String>>,
    pub global_updates: BTreeMap<String, Option<String>>,
    pub unresolved_vars: Vec<String>,
    pub capture_flow_id: Option<u64>,
    pub error: Option<String>,
}

fn empty_body_view() -> BodyPayloadView {
    BodyPayloadView {
        size_bytes: 0,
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

pub fn interpolate_template(
    input: &str,
    env: &BTreeMap<String, String>,
    globals: &BTreeMap<String, String>,
    unresolved: &mut BTreeSet<String>,
) -> String {
    if !input.contains("{{") {
        return input.to_owned();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        if let Some(end) = after_open.find("}}") {
            let key = after_open[..end].trim();
            if key.is_empty() {
                out.push_str("{{}}");
            } else if let Some(val) = env.get(key) {
                out.push_str(val);
            } else if let Some(val) = globals.get(key) {
                out.push_str(val);
            } else if let Some(val) = resolve_dynamic_template_expr(key) {
                out.push_str(&val);
            } else {
                unresolved.insert(key.to_owned());
                out.push_str("{{");
                out.push_str(&after_open[..end]);
                out.push_str("}}");
            }
            rest = &after_open[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn apply_var_updates(map: &mut BTreeMap<String, String>, updates: &BTreeMap<String, Option<String>>) {
    for (k, v) in updates {
        match v {
            Some(val) => {
                map.insert(k.clone(), val.clone());
            }
            None => {
                map.remove(k);
            }
        }
    }
}

fn resolve_redirect_url(base_url: &str, location: &str) -> Result<String, String> {
    let loc = location.trim();
    if loc.starts_with("http://") || loc.starts_with("https://") {
        return Ok(loc.to_owned());
    }
    let base_uri: Uri = base_url
        .parse()
        .map_err(|e| format!("重定向基础 URL 无效: {e}"))?;
    let scheme = base_uri.scheme_str().unwrap_or("http");
    let auth = base_uri
        .authority()
        .map(|a| a.as_str())
        .ok_or_else(|| "重定向缺少 Authority".to_owned())?;
    if loc.starts_with("//") {
        return Ok(format!("{scheme}:{loc}"));
    }
    if loc.starts_with('/') {
        return Ok(format!("{scheme}://{auth}{loc}"));
    }
    let base_path = base_uri.path();
    let dir = match base_path.rfind('/') {
        Some(idx) => &base_path[..=idx],
        None => "/",
    };
    Ok(format!("{scheme}://{auth}{dir}{loc}"))
}

fn status_reason_phrase(code: u16) -> String {
    http::StatusCode::from_u16(code)
        .ok()
        .and_then(|s| s.canonical_reason())
        .unwrap_or("Unknown")
        .to_owned()
}

fn truncate_utf8_preview(bytes: &[u8], max_bytes: usize) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let slice = if bytes.len() > max_bytes {
        &bytes[..max_bytes]
    } else {
        bytes
    };
    let s = String::from_utf8_lossy(slice);
    if bytes.len() > max_bytes {
        format!("{s}\n... (truncated, {} bytes total)", bytes.len())
    } else {
        s.into_owned()
    }
}

struct HopResponse {
    status: u16,
    protocol: String,
    remote_addr: String,
    tls_cipher: String,
    req_headers_sent: Vec<HeaderEntry>,
    req_body_sent: String,
    resp_headers: Vec<HeaderEntry>,
    raw_body: Vec<u8>,
    total_bytes: u64,
    sse_events: Vec<SseEventRecord>,
    timing: FlowTiming,
}

impl ProxyController {
    pub fn cancel_api_request(&self, token: &str) -> bool {
        if token.trim().is_empty() {
            return false;
        }
        let sender = self
            .api_cancels
            .lock()
            .ok()
            .and_then(|mut map| map.remove(token));
        if let Some(tx) = sender {
            let _ = tx.send(());
            true
        } else {
            false
        }
    }

    pub fn execute_api_request(&self, input: ApiExecuteInput) -> ApiExecuteOutput {
        let mut env_map = input.env.clone();
        let mut globals_map = input.globals.clone();

        let mut env_updates_all: BTreeMap<String, Option<String>> = BTreeMap::new();
        let mut global_updates_all: BTreeMap<String, Option<String>> = BTreeMap::new();
        let mut logs: Vec<ScriptLogEntry> = Vec::new();

        let cfg = self.config_snapshot();
        let listen_port = self.listen_port.lock().ok().and_then(|g| *g).unwrap_or(0);
        let ca = self.ca.clone();
        let fetcher = make_script_http_fetcher(
            self.runtime.handle().clone(),
            cfg.clone(),
            listen_port,
            ca.clone(),
            input.verify_tls,
        );

        let mut pre_stages: Vec<NamedScriptStage> = input
            .pre_scripts
            .iter()
            .filter(|s| !s.script.trim().is_empty())
            .cloned()
            .collect();
        if !input.pre_script.trim().is_empty() {
            pre_stages.push(NamedScriptStage {
                label: String::new(),
                script: input.pre_script.clone(),
            });
        }

        // 1. Run pre-request scripts sequentially (Folder ancestors -> Request script)
        let mut cur_method = input.method.clone();
        let mut cur_url = input.url.clone();
        let mut cur_headers = input.headers.clone();
        let mut cur_body = input.body.clone();

        for stage in pre_stages {
            match run_pre_request_script(PreRequestScriptInput {
                script: stage.script,
                method: cur_method.clone(),
                url: cur_url.clone(),
                headers: cur_headers.clone(),
                body: cur_body.clone(),
                env: env_map.clone(),
                globals: globals_map.clone(),
                timeout_ms: input.script_timeout_ms,
                fetcher: Some(fetcher.clone()),
            }) {
                Ok(out) => {
                    apply_var_updates(&mut env_map, &out.env_updates);
                    apply_var_updates(&mut globals_map, &out.global_updates);
                    env_updates_all.extend(out.env_updates.clone());
                    global_updates_all.extend(out.global_updates.clone());
                    for mut log in out.logs {
                        if !stage.label.is_empty() {
                            log.message = format!("[{}] {}", stage.label, log.message);
                        }
                        logs.push(log);
                    }
                    cur_method = out.method;
                    cur_url = out.url;
                    cur_headers = out.headers;
                    cur_body = out.body;
                }
                Err(err) => {
                    for mut log in err.logs {
                        if !stage.label.is_empty() {
                            log.message = format!("[{}] {}", stage.label, log.message);
                        }
                        logs.push(log);
                    }
                    let err_msg = if stage.label.is_empty() {
                        err.message
                    } else {
                        format!("[{}] {}", stage.label, err.message)
                    };
                    return ApiExecuteOutput {
                        ok: false,
                        phase: "pre_script_error".to_owned(),
                        status: 0,
                        status_text: "Script Error".to_owned(),
                        protocol: String::new(),
                        final_url: cur_url,
                        redirect_count: 0,
                        request_method_sent: cur_method,
                        request_headers_sent: cur_headers,
                        request_body_sent: cur_body,
                        remote_addr: String::new(),
                        tls_cipher: String::new(),
                        response_headers: Vec::new(),
                        response_cookies: Vec::new(),
                        response_body: empty_body_view(),
                        sse_events: Vec::new(),
                        timing: FlowTiming::default(),
                        assertions: Vec::new(),
                        console_logs: logs,
                        env_updates: env_updates_all,
                        global_updates: global_updates_all,
                        unresolved_vars: Vec::new(),
                        capture_flow_id: None,
                        error: Some(err_msg),
                    };
                }
            }
        }

        // 2. Interpolate {{...}} across URL, headers, and body
        let mut unresolved = BTreeSet::new();
        let resolved_url = interpolate_template(&cur_url, &env_map, &globals_map, &mut unresolved)
            .trim()
            .to_owned();
        let resolved_method = cur_method.trim().to_ascii_uppercase();
        let resolved_headers: Vec<HeaderEntry> = cur_headers
            .into_iter()
            .filter_map(|h| {
                let k = interpolate_template(&h.name, &env_map, &globals_map, &mut unresolved)
                    .trim()
                    .to_owned();
                if k.is_empty() {
                    return None;
                }
                let v = interpolate_template(&h.value, &env_map, &globals_map, &mut unresolved);
                Some(HeaderEntry { name: k, value: v })
            })
            .collect();
        let resolved_body = interpolate_template(&cur_body, &env_map, &globals_map, &mut unresolved);
        let unresolved_vars: Vec<String> = unresolved.into_iter().collect();

        if !resolved_url.starts_with("http://") && !resolved_url.starts_with("https://") {
            return ApiExecuteOutput {
                ok: false,
                phase: "validation_error".to_owned(),
                status: 0,
                status_text: "Invalid URL".to_owned(),
                protocol: String::new(),
                final_url: resolved_url,
                redirect_count: 0,
                request_method_sent: resolved_method,
                request_headers_sent: resolved_headers,
                request_body_sent: resolved_body,
                remote_addr: String::new(),
                tls_cipher: String::new(),
                response_headers: Vec::new(),
                response_cookies: Vec::new(),
                response_body: empty_body_view(),
                sse_events: Vec::new(),
                timing: FlowTiming::default(),
                assertions: Vec::new(),
                console_logs: logs,
                env_updates: env_updates_all,
                global_updates: global_updates_all,
                unresolved_vars,
                capture_flow_id: None,
                error: Some("请求 URL 必须以 http:// 或 https:// 开头".to_owned()),
            };
        }

        // Register optional cancellation handle
        let token = input.request_token.trim().to_owned();
        let cancel_rx = if !token.is_empty() {
            let (tx, rx) = oneshot::channel::<()>();
            if let Ok(mut map) = self.api_cancels.lock() {
                map.insert(token.clone(), tx);
            }
            Some(rx)
        } else {
            None
        };

        let timeout_dur = Duration::from_millis(if input.timeout_ms == 0 {
            30_000
        } else {
            input.timeout_ms.clamp(200, 300_000)
        });
        let cfg_net = cfg.clone();
        let ca_net = ca.clone();

        let method_for_net = resolved_method.clone();
        let url_for_net = resolved_url.clone();
        let headers_for_net = resolved_headers.clone();
        let body_for_net = resolved_body.clone().into_bytes();
        let http_version_for_net = input.http_version.clone();

        let net_future = async move {
            let mut cur_url = url_for_net;
            let mut cur_method = method_for_net;
            let mut cur_headers = headers_for_net;
            let mut cur_body = body_for_net;
            let mut redirects = 0u8;

            loop {
                let hop = send_single_http_hop(
                    &cur_method,
                    &cur_url,
                    &cur_headers,
                    &cur_body,
                    input.verify_tls,
                    &http_version_for_net,
                    &cfg_net,
                    listen_port,
                    &ca_net,
                )
                .await?;

                let is_redirect = matches!(hop.status, 301 | 302 | 303 | 307 | 308);
                if input.follow_redirects && is_redirect && redirects < 5 {
                    let loc = header_value(&hop.resp_headers, LOCATION.as_str()).trim();
                    if !loc.is_empty() {
                        cur_url = resolve_redirect_url(&cur_url, loc)?;
                        if hop.status == 303 || ((hop.status == 301 || hop.status == 302) && cur_method == "POST") {
                            cur_method = "GET".to_owned();
                            cur_body.clear();
                            cur_headers.retain(|h| !h.name.eq_ignore_ascii_case("content-length") && !h.name.eq_ignore_ascii_case("content-type"));
                        }
                        redirects += 1;
                        continue;
                    }
                }
                return Ok::<(String, String, u8, HopResponse), String>((cur_url, cur_method, redirects, hop));
            }
        };

        let run_result = self.runtime.block_on(async move {
            tokio::select! {
                _ = async {
                    if let Some(rx) = cancel_rx {
                        let _ = rx.await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => Err(("cancelled", "请求已取消".to_owned())),
                res = tokio::time::timeout(timeout_dur, net_future) => {
                    match res {
                        Ok(Ok(v)) => Ok(v),
                        Ok(Err(e)) => Err(("network_error", e)),
                        Err(_) => Err(("network_error", format!("请求超时（>{} ms）", timeout_dur.as_millis()))),
                    }
                }
            }
        });

        if !token.is_empty() {
            if let Ok(mut map) = self.api_cancels.lock() {
                map.remove(&token);
            }
        }

        let (final_url, final_method, redirect_count, hop) = match run_result {
            Ok(v) => v,
            Err((phase, msg)) => {
                return ApiExecuteOutput {
                    ok: false,
                    phase: phase.to_owned(),
                    status: 0,
                    status_text: if phase == "cancelled" { "Cancelled" } else { "Network Error" }.to_owned(),
                    protocol: String::new(),
                    final_url: resolved_url,
                    redirect_count: 0,
                    request_method_sent: resolved_method,
                    request_headers_sent: resolved_headers,
                    request_body_sent: resolved_body,
                    remote_addr: String::new(),
                    tls_cipher: String::new(),
                    response_headers: Vec::new(),
                    response_cookies: Vec::new(),
                    response_body: empty_body_view(),
                    sse_events: Vec::new(),
                    timing: FlowTiming::default(),
                    assertions: Vec::new(),
                    console_logs: logs,
                    env_updates: env_updates_all,
                    global_updates: global_updates_all,
                    unresolved_vars,
                    capture_flow_id: None,
                    error: Some(msg),
                };
            }
        };

        let content_encoding = header_value(&hop.resp_headers, "content-encoding").to_owned();
        let content_type = header_value(&hop.resp_headers, CONTENT_TYPE.as_str()).to_owned();
        let response_body = build_body_view(
            &hop.raw_body,
            hop.total_bytes,
            false,
            &content_encoding,
            &content_type,
        );
        let response_cookies = parse_response_cookies(&hop.resp_headers);
        let status_text = status_reason_phrase(hop.status);

        // 3. Optionally mirror into CaptureStore
        let capture_flow_id = if input.record_to_capture {
            record_api_flow_to_store(
                &self.store,
                &final_method,
                &final_url,
                &hop.protocol,
                hop.status,
                &content_type,
                &hop.req_headers_sent,
                resolved_body.as_bytes(),
                &hop.resp_headers,
                &hop.raw_body,
                hop.total_bytes,
                &hop.sse_events,
                hop.timing.clone(),
            )
        } else {
            None
        };

        // 4. Run post-response scripts sequentially (Folder ancestors -> Request script)
        let mut post_stages: Vec<NamedScriptStage> = input
            .post_scripts
            .iter()
            .filter(|s| !s.script.trim().is_empty())
            .cloned()
            .collect();
        if !input.post_script.trim().is_empty() {
            post_stages.push(NamedScriptStage {
                label: String::new(),
                script: input.post_script,
            });
        }

        let mut assertions = Vec::new();
        let mut first_post_error: Option<String> = None;
        for stage in post_stages {
            let post_out = run_post_response_script(PostResponseScriptInput {
                script: stage.script,
                request_method: final_method.clone(),
                request_url: final_url.clone(),
                request_headers: hop.req_headers_sent.clone(),
                request_body: resolved_body.clone(),
                status: hop.status,
                status_text: status_text.clone(),
                duration_ms: hop.timing.total_ms,
                size_bytes: hop.total_bytes,
                response_headers: hop.resp_headers.clone(),
                response_cookies: response_cookies.clone(),
                response_body: response_body.text.clone(),
                env: env_map.clone(),
                globals: globals_map.clone(),
                timeout_ms: input.script_timeout_ms,
                fetcher: Some(fetcher.clone()),
            });

            apply_var_updates(&mut env_map, &post_out.env_updates);
            apply_var_updates(&mut globals_map, &post_out.global_updates);
            env_updates_all.extend(post_out.env_updates);
            global_updates_all.extend(post_out.global_updates);
            assertions.extend(post_out.assertions);
            for mut log in post_out.logs {
                if !stage.label.is_empty() {
                    log.message = format!("[{}] {}", stage.label, log.message);
                }
                logs.push(log);
            }
            if first_post_error.is_none() {
                if let Some(err_msg) = post_out.script_error {
                    first_post_error = Some(if stage.label.is_empty() {
                        err_msg
                    } else {
                        format!("[{}] {}", stage.label, err_msg)
                    });
                }
            }
        }

        ApiExecuteOutput {
            ok: first_post_error.is_none(),
            phase: "completed".to_owned(),
            status: hop.status,
            status_text,
            protocol: hop.protocol,
            final_url,
            redirect_count,
            request_method_sent: final_method,
            request_headers_sent: hop.req_headers_sent,
            request_body_sent: hop.req_body_sent,
            remote_addr: hop.remote_addr,
            tls_cipher: hop.tls_cipher,
            response_headers: hop.resp_headers,
            response_cookies,
            response_body,
            sse_events: hop.sse_events,
            timing: hop.timing,
            assertions,
            console_logs: logs,
            env_updates: env_updates_all,
            global_updates: global_updates_all,
            unresolved_vars,
            capture_flow_id,
            error: first_post_error,
        }
    }
}

pub(crate) fn make_script_http_fetcher(
    handle: tokio::runtime::Handle,
    cfg: crate::store::CaptureConfig,
    listen_port: u16,
    ca: Arc<crate::ca::CaAuthority>,
    verify_tls: bool,
) -> ScriptHttpFetcher {
    Arc::new(move |sub_req: ScriptSubRequest| {
        let raw_url = sub_req.url.trim().to_owned();
        if !raw_url.starts_with("http://") && !raw_url.starts_with("https://") {
            return Err("ctx.fetch URL 必须以 http:// 或 https:// 开头".to_owned());
        }
        let method = if sub_req.method.trim().is_empty() {
            "GET".to_owned()
        } else {
            sub_req.method.trim().to_ascii_uppercase()
        };
        let timeout_dur = Duration::from_millis(sub_req.timeout_ms.clamp(100, 15_000));
        let headers = sub_req.headers;
        let body_bytes = sub_req.body.into_bytes();
        let cfg_c = cfg.clone();
        let ca_c = ca.clone();

        let hop = handle.block_on(async move {
            tokio::time::timeout(
                timeout_dur,
                send_single_http_hop(
                    &method,
                    &raw_url,
                    &headers,
                    &body_bytes,
                    verify_tls,
                    "auto",
                    &cfg_c,
                    listen_port,
                    &ca_c,
                ),
            )
            .await
            .map_err(|_| format!("ctx.fetch 请求超时（>{} ms）", timeout_dur.as_millis()))?
        })?;

        let enc = header_value(&hop.resp_headers, "content-encoding");
        let decoded = if enc.is_empty() {
            hop.raw_body
        } else {
            crate::store::decode_content_encoding(&hop.raw_body, enc)
        };
        let body_text = String::from_utf8_lossy(&decoded).into_owned();
        Ok(ScriptSubResponse {
            status: hop.status,
            status_text: status_reason_phrase(hop.status),
            headers: hop.resp_headers,
            body: body_text,
        })
    })
}

#[allow(clippy::too_many_arguments)]
async fn send_single_http_hop(
    method_str: &str,
    raw_url: &str,
    headers: &[HeaderEntry],
    body_bytes: &[u8],
    verify_tls: bool,
    http_version: &str,
    cfg: &crate::store::CaptureConfig,
    listen_port: u16,
    ca: &Arc<crate::ca::CaAuthority>,
) -> Result<HopResponse, String> {
    let ver_norm = http_version.trim().to_ascii_lowercase();
    if ver_norm == "http3" || ver_norm == "h3" {
        return send_single_http3_hop(method_str, raw_url, headers, body_bytes, verify_tls, cfg, ca).await;
    }

    let uri: Uri = raw_url.parse().map_err(|e| format!("URL 解析失败: {e}"))?;
    let scheme = uri.scheme_str().unwrap_or("http").to_ascii_lowercase();
    let is_https = scheme == "https";
    if ver_norm == "http2" && !is_https {
        return Err("HTTP/2 模式当前仅支持 https:// (ALPN h2) 请求".to_owned());
    }
    let allow_h2 = ver_norm != "http1" && ver_norm != "http/1.1" && ver_norm != "h1";
    let force_h2 = ver_norm == "http2" || ver_norm == "h2";
    let authority = uri
        .authority()
        .map(|a| a.as_str().to_owned())
        .ok_or_else(|| "URL 缺少主机名".to_owned())?;
    let pq = uri
        .path_and_query()
        .map(|v| v.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());
    let (target_host, target_port) = split_host_port(&authority, if is_https { 443 } else { 80 });

    let method = if method_str.is_empty() {
        Method::GET
    } else {
        Method::from_bytes(method_str.as_bytes())
            .map_err(|e| format!("无效 HTTP 方法 `{method_str}`: {e}"))?
    };

    let mut builder = Request::builder()
        .method(method)
        .uri(Uri::try_from(pq.as_str()).unwrap_or_else(|_| Uri::from_static("/")));
    let mut stored_headers = Vec::new();
    let mut has_host = false;
    let mut has_user_agent = false;

    for h in headers {
        let name_trim = h.name.trim();
        if name_trim.is_empty() || name_trim.starts_with(':') {
            continue;
        }
        let lc = name_trim.to_ascii_lowercase();
        if matches!(
            lc.as_str(),
            "content-length" | "proxy-connection" | "connection" | "keep-alive" | "te" | "trailer" | "transfer-encoding"
        ) {
            continue;
        }
        if lc == "host" {
            has_host = true;
        }
        if lc == "user-agent" {
            has_user_agent = true;
        }
        let hn = HeaderName::from_bytes(name_trim.as_bytes())
            .map_err(|e| format!("请求头名无效 `{name_trim}`: {e}"))?;
        let hv = HeaderValue::from_str(h.value.trim())
            .map_err(|e| format!("请求头 `{name_trim}` 值无效: {e}"))?;
        stored_headers.push(HeaderEntry {
            name: name_trim.to_owned(),
            value: h.value.trim().to_owned(),
        });
        builder = builder.header(hn, hv);
    }

    if !has_user_agent {
        builder = builder.header("user-agent", "MioWire-API/0.1");
        stored_headers.push(HeaderEntry {
            name: "User-Agent".to_owned(),
            value: "MioWire-API/0.1".to_owned(),
        });
    }
    if !has_host {
        let clean_auth = authority
            .strip_suffix(":443")
            .or_else(|| authority.strip_suffix(":80"))
            .unwrap_or(&authority);
        builder = builder.header(http::header::HOST, clean_auth);
        stored_headers.insert(
            0,
            HeaderEntry {
                name: "Host".to_owned(),
                value: clean_auth.to_owned(),
            },
        );
    }
    if !body_bytes.is_empty() {
        let len_str = body_bytes.len().to_string();
        builder = builder.header(CONTENT_LENGTH, len_str.as_str());
    }

    let req_body: ProxyBoxBody = if body_bytes.is_empty() {
        empty_body()
    } else {
        full_body(body_bytes.to_vec())
    };
    let mut out_req = builder
        .body(req_body)
        .map_err(|e| format!("构造请求失败: {e}"))?;

    let total_started = Instant::now();
    let tcp_stream = dial_upstream_tcp(&target_host, target_port, cfg, listen_port).await?;
    let dns_tcp_ms = total_started.elapsed().as_millis() as u32;
    let remote_addr = tcp_stream
        .peer_addr()
        .map(|a| a.to_string())
        .unwrap_or_default();

    let (tls_ms, negotiated_h2, tls_cipher, resp) = if is_https {
        let tls_started = Instant::now();
        let server_name = rustls::pki_types::ServerName::try_from(target_host.clone())
            .map_err(|e| format!("无效 TLS 主机名 `{target_host}`: {e}"))?;
        let tls_cfg = if verify_tls {
            ca.upstream_client_config(allow_h2)
        } else {
            ca.insecure_upstream_client_config(allow_h2)
        };
        let tls_stream = TlsConnector::from(tls_cfg)
            .connect(server_name, tcp_stream)
            .await
            .map_err(|e| format!("TLS 握手失败: {e}"))?;
        let tls_ms = tls_started.elapsed().as_millis() as u32;
        let h2 = tls_stream.get_ref().1.alpn_protocol() == Some(b"h2".as_slice());
        if force_h2 && !h2 {
            return Err(format!("目标服务器 `{target_host}` 未通过 ALPN 协商 HTTP/2"));
        }
        let cipher = tls_stream
            .get_ref()
            .1
            .negotiated_cipher_suite()
            .map(|c| format!("{:?}", c.suite()))
            .unwrap_or_default();

        let resp = if h2 {
            let clean_auth = authority.strip_suffix(":443").unwrap_or(&authority);
            if let Ok(abs_uri) = Uri::try_from(format!("https://{clean_auth}{pq}")) {
                *out_req.uri_mut() = abs_uri;
            }
            out_req.headers_mut().remove(http::header::HOST);
            send_over_h2(TokioIo::new(tls_stream), out_req).await?
        } else {
            *out_req.version_mut() = hyper::Version::HTTP_11;
            send_over_h1(TokioIo::new(tls_stream), out_req).await?
        };
        (tls_ms, h2, cipher, resp)
    } else {
        *out_req.version_mut() = hyper::Version::HTTP_11;
        let resp = send_over_h1(TokioIo::new(tcp_stream), out_req).await?;
        (0u32, false, String::new(), resp)
    };

    let ttfb_ms = total_started.elapsed().as_millis() as u32;
    let (resp_parts, mut resp_body) = resp.into_parts();
    let status = resp_parts.status.as_u16();
    let resp_headers = collect_headers(&resp_parts.headers, None);
    let ct = header_value(&resp_headers, CONTENT_TYPE.as_str()).to_ascii_lowercase();
    let is_sse = ct.contains("text/event-stream");

    let dl_started = Instant::now();
    let mut raw_body = Vec::new();
    let mut total_bytes = 0u64;
    let mut sse_parser = if is_sse { Some(SseStreamParser::new()) } else { None };
    let mut sse_events = Vec::new();

    while let Some(frame_res) = resp_body.frame().await {
        let frame: Frame<bytes::Bytes> = frame_res.map_err(|e| format!("读取响应体失败: {e}"))?;
        if let Some(data) = frame.data_ref() {
            total_bytes += data.len() as u64;
            if raw_body.len() < MAX_SPOOL_BYTES {
                let remain = MAX_SPOOL_BYTES - raw_body.len();
                raw_body.extend_from_slice(&data[..data.len().min(remain)]);
            }
            if let Some(parser) = sse_parser.as_mut() {
                parser.feed(data, |ev| sse_events.push(ev));
            }
        }
    }
    if let Some(parser) = sse_parser.as_mut() {
        parser.finish(|ev| sse_events.push(ev));
    }

    let download_ms = dl_started.elapsed().as_millis() as u32;
    let total_ms = total_started.elapsed().as_millis() as u32;
    let protocol = if is_sse {
        "SSE"
    } else if negotiated_h2 {
        "H2"
    } else {
        "HTTP/1.1"
    }
    .to_owned();

    Ok(HopResponse {
        status,
        protocol,
        remote_addr,
        tls_cipher,
        req_headers_sent: stored_headers,
        req_body_sent: truncate_utf8_preview(body_bytes, 65_536),
        resp_headers,
        raw_body,
        total_bytes,
        sse_events,
        timing: FlowTiming {
            dns_tcp_ms,
            tls_ms,
            ttfb_ms,
            download_ms,
            total_ms,
        },
    })
}

async fn send_single_http3_hop(
    method_str: &str,
    raw_url: &str,
    headers: &[HeaderEntry],
    body_bytes: &[u8],
    verify_tls: bool,
    cfg: &crate::store::CaptureConfig,
    ca: &Arc<crate::ca::CaAuthority>,
) -> Result<HopResponse, String> {
    use bytes::Buf;

    let uri: Uri = raw_url.parse().map_err(|e| format!("URL 解析失败: {e}"))?;
    let scheme = uri.scheme_str().unwrap_or("http").to_ascii_lowercase();
    if scheme != "https" {
        return Err("HTTP/3 (QUIC) 仅支持 https:// 请求".to_owned());
    }
    let authority = uri
        .authority()
        .map(|a| a.as_str().to_owned())
        .ok_or_else(|| "URL 缺少主机名".to_owned())?;
    let pq = uri
        .path_and_query()
        .map(|v| v.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());
    let (target_host, target_port) = split_host_port(&authority, 443);

    if cfg.upstream_mode != "direct"
        && !cfg.upstream_host.trim().is_empty()
        && cfg.upstream_port > 0
        && !cfg
            .upstream_bypass
            .iter()
            .any(|p| crate::store::host_matches_pattern(&target_host, p))
    {
        return Err(
            "HTTP/3 (QUIC) 需直连 UDP 通道，暂不支持经由 TCP 上游代理转发（请将目标加入上游绕过列表或切换直连）"
                .to_owned(),
        );
    }

    let method = if method_str.is_empty() {
        Method::GET
    } else {
        Method::from_bytes(method_str.as_bytes())
            .map_err(|e| format!("无效 HTTP 方法 `{method_str}`: {e}"))?
    };

    let clean_auth = authority.strip_suffix(":443").unwrap_or(&authority);
    let abs_uri = Uri::try_from(format!("https://{clean_auth}{pq}"))
        .map_err(|e| format!("构造 HTTP/3 URI 失败: {e}"))?;

    let mut builder = Request::builder().method(method).uri(abs_uri);
    let mut stored_headers = Vec::new();
    let mut has_user_agent = false;

    for h in headers {
        let name_trim = h.name.trim();
        if name_trim.is_empty() || name_trim.starts_with(':') {
            continue;
        }
        let lc = name_trim.to_ascii_lowercase();
        if matches!(
            lc.as_str(),
            "host" | "content-length" | "proxy-connection" | "connection" | "keep-alive" | "te" | "trailer" | "transfer-encoding" | "upgrade"
        ) {
            continue;
        }
        if lc == "user-agent" {
            has_user_agent = true;
        }
        let hn = HeaderName::from_bytes(name_trim.as_bytes())
            .map_err(|e| format!("请求头名无效 `{name_trim}`: {e}"))?;
        let hv = HeaderValue::from_str(h.value.trim())
            .map_err(|e| format!("请求头 `{name_trim}` 值无效: {e}"))?;
        stored_headers.push(HeaderEntry {
            name: name_trim.to_owned(),
            value: h.value.trim().to_owned(),
        });
        builder = builder.header(hn, hv);
    }
    if !has_user_agent {
        builder = builder.header("user-agent", "MioWire-API/0.1");
        stored_headers.push(HeaderEntry {
            name: "User-Agent".to_owned(),
            value: "MioWire-API/0.1".to_owned(),
        });
    }
    let out_req = builder
        .body(())
        .map_err(|e| format!("构造 HTTP/3 请求失败: {e}"))?;

    let total_started = Instant::now();
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((target_host.as_str(), target_port))
        .await
        .map_err(|e| format!("DNS 解析失败 `{target_host}`: {e}"))?
        .collect();
    let remote_sock = addrs
        .iter()
        .find(|a| a.is_ipv4())
        .or_else(|| addrs.first())
        .copied()
        .ok_or_else(|| format!("未解析到可用 IP 地址 `{target_host}`"))?;
    let dns_tcp_ms = total_started.elapsed().as_millis() as u32;

    let bind_addr: std::net::SocketAddr = if remote_sock.is_ipv6() {
        ([0u16; 8], 0).into()
    } else {
        ([0u8; 4], 0).into()
    };

    let tls_cfg = if verify_tls {
        ca.upstream_client_config_h3()
    } else {
        ca.insecure_upstream_client_config_h3()
    };
    let quic_crypto = quinn::crypto::rustls::QuicClientConfig::try_from(tls_cfg)
        .map_err(|e| format!("初始化 QUIC TLS 配置失败: {e}"))?;
    let mut client_cfg = quinn::ClientConfig::new(Arc::new(quic_crypto));
    client_cfg.transport_config(Arc::new(quinn::TransportConfig::default()));

    let mut endpoint = quinn::Endpoint::client(bind_addr)
        .map_err(|e| format!("创建 QUIC UDP 端点失败: {e}"))?;
    endpoint.set_default_client_config(client_cfg);

    let tls_started = Instant::now();
    let conn = endpoint
        .connect(remote_sock, &target_host)
        .map_err(|e| format!("发起 QUIC 连接失败: {e}"))?
        .await
        .map_err(|e| format!("QUIC 握手失败: {e}"))?;
    let tls_ms = tls_started.elapsed().as_millis() as u32;
    let remote_addr = conn.remote_address().to_string();

    let (mut driver, mut send_request) = h3::client::new(h3_quinn::Connection::new(conn.clone()))
        .await
        .map_err(|e| format!("HTTP/3 会话初始化失败: {e}"))?;

    let driver_task = tokio::spawn(async move {
        let _ = std::future::poll_fn(|cx| driver.poll_close(cx)).await;
    });

    let mut stream = send_request
        .send_request(out_req)
        .await
        .map_err(|e| format!("发送 HTTP/3 请求头失败: {e}"))?;
    if !body_bytes.is_empty() {
        stream
            .send_data(bytes::Bytes::copy_from_slice(body_bytes))
            .await
            .map_err(|e| format!("发送 HTTP/3 请求体失败: {e}"))?;
    }
    stream
        .finish()
        .await
        .map_err(|e| format!("结束 HTTP/3 请求流失败: {e}"))?;

    let resp_head = stream
        .recv_response()
        .await
        .map_err(|e| format!("接收 HTTP/3 响应头失败: {e}"))?;
    let ttfb_ms = total_started.elapsed().as_millis() as u32;

    let status = resp_head.status().as_u16();
    let resp_headers = collect_headers(resp_head.headers(), None);
    let ct = header_value(&resp_headers, CONTENT_TYPE.as_str()).to_ascii_lowercase();
    let is_sse = ct.contains("text/event-stream");

    let dl_started = Instant::now();
    let mut raw_body = Vec::new();
    let mut total_bytes = 0u64;
    let mut sse_parser = if is_sse { Some(SseStreamParser::new()) } else { None };
    let mut sse_events = Vec::new();

    while let Some(mut chunk) = stream
        .recv_data()
        .await
        .map_err(|e| format!("接收 HTTP/3 响应体失败: {e}"))?
    {
        let remaining_bytes = chunk.copy_to_bytes(chunk.remaining());
        let data = &remaining_bytes[..];
        total_bytes += data.len() as u64;
        if raw_body.len() < MAX_SPOOL_BYTES {
            let remain = MAX_SPOOL_BYTES - raw_body.len();
            raw_body.extend_from_slice(&data[..data.len().min(remain)]);
        }
        if let Some(parser) = sse_parser.as_mut() {
            parser.feed(data, |ev| sse_events.push(ev));
        }
    }
    if let Some(parser) = sse_parser.as_mut() {
        parser.finish(|ev| sse_events.push(ev));
    }

    let download_ms = dl_started.elapsed().as_millis() as u32;
    let total_ms = total_started.elapsed().as_millis() as u32;

    conn.close(0u32.into(), b"done");
    drop(send_request);
    driver_task.abort();
    endpoint.wait_idle().await;

    Ok(HopResponse {
        status,
        protocol: if is_sse { "SSE" } else { "H3" }.to_owned(),
        remote_addr,
        tls_cipher: "QUIC/TLS1.3".to_owned(),
        req_headers_sent: stored_headers,
        req_body_sent: truncate_utf8_preview(body_bytes, 65_536),
        resp_headers,
        raw_body,
        total_bytes,
        sse_events,
        timing: FlowTiming {
            dns_tcp_ms,
            tls_ms,
            ttfb_ms,
            download_ms,
            total_ms,
        },
    })
}

#[allow(clippy::too_many_arguments)]
fn record_api_flow_to_store(
    store: &Arc<crate::store::CaptureStore>,
    method: &str,
    url: &str,
    protocol: &str,
    status: u16,
    content_type: &str,
    req_headers: &[HeaderEntry],
    req_body: &[u8],
    resp_headers: &[HeaderEntry],
    resp_body: &[u8],
    resp_total_bytes: u64,
    sse_events: &[SseEventRecord],
    timing: FlowTiming,
) -> Option<u64> {
    let uri: Uri = url.parse().ok()?;
    let scheme = uri.scheme_str().unwrap_or("http").to_owned();
    let authority = uri.authority().map(|a| a.as_str()).unwrap_or("");
    let (host, _) = split_host_port(authority, if scheme == "https" { 443 } else { 80 });
    let path = uri.path_and_query().map(|v| v.as_str()).unwrap_or("/").to_owned();

    let id = store.begin_flow_with_force(
        FlowSummary {
            id: 0,
            started_at_ms: current_unix_ms(),
            method: method.to_owned(),
            scheme,
            host,
            path,
            url: url.to_owned(),
            status,
            protocol: protocol.to_owned(),
            content_type: content_type.to_owned(),
            req_bytes: req_body.len() as u64,
            resp_bytes: resp_total_bytes,
            duration_ms: timing.total_ms,
            state: "active".to_owned(),
            process_pid: None,
            process_name: "MioWire API".to_owned(),
            process_path: String::new(),
            message_count: 0,
            error: None,
        },
        req_headers.to_vec(),
        req_body,
        true,
    )?;

    store.set_response_head(
        id,
        status,
        Some(protocol),
        resp_headers.to_vec(),
        content_type.to_owned(),
    );
    for ev in sse_events {
        store.append_sse_event(id, ev.clone());
    }
    store.complete_flow(id, resp_body, resp_total_bytes, timing, None);
    Some(id)
}

// ============================================================================
// Interactive WebSocket Client
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WsConnectInput {
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub env: BTreeMap<String, String>,
    pub globals: BTreeMap<String, String>,
    pub verify_tls: bool,
}

impl Default for WsConnectInput {
    fn default() -> Self {
        Self {
            url: String::new(),
            headers: Vec::new(),
            env: BTreeMap::new(),
            globals: BTreeMap::new(),
            verify_tls: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WsSessionSnapshot {
    pub ok: bool,
    pub session_id: String,
    pub connected: bool,
    pub url: String,
    pub message: String,
    pub frames: Vec<WsFrameRecord>,
    pub revision: u64,
}

pub(crate) struct WsOutMsg {
    pub opcode: u8,
    pub payload: Vec<u8>,
}

pub struct WsLiveSession {
    pub id: String,
    pub url: String,
    tx: Mutex<Option<mpsc::Sender<WsOutMsg>>>,
    state: Arc<Mutex<WsLiveState>>,
}

struct WsLiveState {
    connected: bool,
    message: String,
    frames: Vec<WsFrameRecord>,
    revision: u64,
    seq: u64,
}

fn encode_ws_client_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 14);
    out.push(0x80 | (opcode & 0x0F));
    let len = payload.len();
    if len <= 125 {
        out.push(0x80 | (len as u8));
    } else if len <= 65_535 {
        out.push(0x80 | 126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    let nanos = current_unix_ms() as u32;
    let mask = nanos.to_be_bytes();
    out.extend_from_slice(&mask);
    for (i, b) in payload.iter().enumerate() {
        out.push(b ^ mask[i & 3]);
    }
    out
}

fn decode_hex_string(s: &str) -> Result<Vec<u8>, String> {
    let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.len() % 2 != 0 {
        return Err("十六进制长度必须为偶数".to_owned());
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    let bytes = clean.as_bytes();
    for i in (0..bytes.len()).step_by(2) {
        let pair = std::str::from_utf8(&bytes[i..i + 2]).map_err(|_| "无效十六进制".to_owned())?;
        let val = u8::from_str_radix(pair, 16).map_err(|_| format!("无效十六进制字节 `{pair}`"))?;
        out.push(val);
    }
    Ok(out)
}

impl ProxyController {
    pub fn ws_connect(&self, input: WsConnectInput) -> WsSessionSnapshot {
        let mut unresolved = BTreeSet::new();
        let resolved_url =
            interpolate_template(&input.url, &input.env, &input.globals, &mut unresolved)
                .trim()
                .to_owned();
        let session_id = format!("ws_{}", WS_SESSION_SEQ.fetch_add(1, Ordering::Relaxed));

        if !resolved_url.starts_with("ws://") && !resolved_url.starts_with("wss://") {
            return WsSessionSnapshot {
                ok: false,
                session_id,
                connected: false,
                url: resolved_url,
                message: "WebSocket URL 必须以 ws:// 或 wss:// 开头".to_owned(),
                frames: Vec::new(),
                revision: 1,
            };
        }

        let is_wss = resolved_url.starts_with("wss://");
        let http_equiv = if is_wss {
            format!("https://{}", &resolved_url[6..])
        } else {
            format!("http://{}", &resolved_url[5..])
        };
        let Ok(uri) = http_equiv.parse::<Uri>() else {
            return WsSessionSnapshot {
                ok: false,
                session_id,
                connected: false,
                url: resolved_url,
                message: "WebSocket URL 格式无效".to_owned(),
                frames: Vec::new(),
                revision: 1,
            };
        };
        let Some(authority) = uri.authority().map(|a| a.as_str().to_owned()) else {
            return WsSessionSnapshot {
                ok: false,
                session_id,
                connected: false,
                url: resolved_url,
                message: "WebSocket URL 缺少主机名".to_owned(),
                frames: Vec::new(),
                revision: 1,
            };
        };
        let pq = uri
            .path_and_query()
            .map(|v| v.as_str().to_owned())
            .unwrap_or_else(|| "/".to_owned());
        let (target_host, target_port) = split_host_port(&authority, if is_wss { 443 } else { 80 });

        let resolved_headers: Vec<HeaderEntry> = input
            .headers
            .into_iter()
            .filter_map(|h| {
                let k = interpolate_template(&h.name, &input.env, &input.globals, &mut unresolved)
                    .trim()
                    .to_owned();
                if k.is_empty() {
                    return None;
                }
                let v = interpolate_template(&h.value, &input.env, &input.globals, &mut unresolved);
                Some(HeaderEntry { name: k, value: v })
            })
            .collect();

        let cfg = self.config_snapshot();
        let listen_port = self.listen_port.lock().ok().and_then(|g| *g).unwrap_or(0);
        let ca = self.ca.clone();
        let sid_clone = session_id.clone();
        let url_clone = resolved_url.clone();

        let connect_res = self.runtime.block_on(async move {
            let tcp = dial_upstream_tcp(&target_host, target_port, &cfg, listen_port).await?;
            let io: Box<dyn AsyncReadWrite + Unpin + Send> = if is_wss {
                let sn = rustls::pki_types::ServerName::try_from(target_host.clone())
                    .map_err(|e| format!("无效 TLS 主机名: {e}"))?;
                let tls_cfg = if input.verify_tls {
                    ca.upstream_client_config(false)
                } else {
                    ca.insecure_upstream_client_config(false)
                };
                let tls = TlsConnector::from(tls_cfg)
                    .connect(sn, tcp)
                    .await
                    .map_err(|e| format!("WSS TLS 握手失败: {e}"))?;
                Box::new(tls)
            } else {
                Box::new(tcp)
            };

            let (mut reader, mut writer) = tokio::io::split(io);
            let ws_key = base64::engine::general_purpose::STANDARD.encode(generate_uuid_v4().as_bytes()[..16].to_vec());
            let mut req = format!(
                "GET {pq} HTTP/1.1\r\nHost: {authority}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {ws_key}\r\n"
            );
            for h in &resolved_headers {
                let lc = h.name.to_ascii_lowercase();
                if matches!(
                    lc.as_str(),
                    "host" | "upgrade" | "connection" | "sec-websocket-version" | "sec-websocket-key"
                ) {
                    continue;
                }
                req.push_str(&format!("{}: {}\r\n", h.name, h.value));
            }
            req.push_str("\r\n");
            writer
                .write_all(req.as_bytes())
                .await
                .map_err(|e| format!("WebSocket 握手发送失败: {e}"))?;

            let mut head_buf = Vec::with_capacity(2048);
            let mut byte = [0u8; 1];
            loop {
                let n = tokio::time::timeout(Duration::from_secs(10), reader.read(&mut byte))
                    .await
                    .map_err(|_| "WebSocket 握手超时".to_owned())?
                    .map_err(|e| format!("WebSocket 握手读取失败: {e}"))?;
                if n == 0 {
                    return Err("WebSocket 握手阶段对端关闭连接".to_owned());
                }
                head_buf.push(byte[0]);
                if head_buf.ends_with(b"\r\n\r\n") {
                    break;
                }
                if head_buf.len() > 16_384 {
                    return Err("WebSocket 握手响应头过大".to_owned());
                }
            }
            let head_str = String::from_utf8_lossy(&head_buf);
            let first_line = head_str.lines().next().unwrap_or_default();
            if !first_line.contains(" 101") {
                return Err(format!("WebSocket 握手被拒绝: {first_line}"));
            }

            let state = Arc::new(Mutex::new(WsLiveState {
                connected: true,
                message: format!("已连接 {url_clone}"),
                frames: Vec::new(),
                revision: 1,
                seq: 0,
            }));
            let (tx, mut rx) = mpsc::channel::<WsOutMsg>(64);

            let state_w = state.clone();
            tokio::spawn(async move {
                while let Some(msg) = rx.recv().await {
                    let frame = encode_ws_client_frame(msg.opcode, &msg.payload);
                    if let Err(e) = writer.write_all(&frame).await {
                        if let Ok(mut g) = state_w.lock() {
                            g.connected = false;
                            g.message = format!("发送失败: {e}");
                            g.revision += 1;
                        }
                        break;
                    }
                    if msg.opcode == 0x8 {
                        let _ = writer.shutdown().await;
                        if let Ok(mut g) = state_w.lock() {
                            g.connected = false;
                            g.message = "已主动断开连接".to_owned();
                            g.revision += 1;
                        }
                        break;
                    }
                }
            });

            let state_r = state.clone();
            tokio::spawn(async move {
                let mut parser = WsFrameParser::new("recv");
                let mut buf = [0u8; 8192];
                loop {
                    match reader.read(&mut buf).await {
                        Ok(0) => {
                            if let Ok(mut g) = state_r.lock() {
                                if g.connected {
                                    g.connected = false;
                                    g.message = "连接已关闭".to_owned();
                                    g.revision += 1;
                                }
                            }
                            break;
                        }
                        Ok(n) => {
                            parser.feed(&buf[..n], |mut rec| {
                                if let Ok(mut g) = state_r.lock() {
                                    g.seq += 1;
                                    rec.seq = g.seq;
                                    if rec.opcode == "close" {
                                        g.connected = false;
                                        g.message = "服务端关闭连接".to_owned();
                                    }
                                    g.frames.push(rec);
                                    if g.frames.len() > 1000 {
                                        let drop_n = g.frames.len() - 1000;
                                        g.frames.drain(..drop_n);
                                    }
                                    g.revision += 1;
                                }
                            });
                        }
                        Err(e) => {
                            if let Ok(mut g) = state_r.lock() {
                                if g.connected {
                                    g.connected = false;
                                    g.message = format!("接收异常: {e}");
                                    g.revision += 1;
                                }
                            }
                            break;
                        }
                    }
                }
            });

            Ok::<Arc<WsLiveSession>, String>(Arc::new(WsLiveSession {
                id: sid_clone,
                url: url_clone,
                tx: Mutex::new(Some(tx)),
                state,
            }))
        });

        match connect_res {
            Ok(sess) => {
                let snap = snapshot_ws(&sess, true);
                if let Ok(mut map) = self.ws_sessions.lock() {
                    map.insert(sess.id.clone(), sess);
                }
                snap
            }
            Err(err) => WsSessionSnapshot {
                ok: false,
                session_id,
                connected: false,
                url: resolved_url,
                message: err,
                frames: Vec::new(),
                revision: 1,
            },
        }
    }

    pub fn ws_send(&self, session_id: &str, payload: &str, opcode: &str) -> Result<WsSessionSnapshot, String> {
        let sess = self
            .ws_sessions
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())
            .ok_or_else(|| "WebSocket 会话不存在或已清理".to_owned())?;

        let (op_num, bytes, is_bin, preview) = match opcode.trim().to_ascii_lowercase().as_str() {
            "binary" => {
                let raw = decode_hex_string(payload).unwrap_or_else(|_| payload.as_bytes().to_vec());
                let prev = format!("[Binary · {} bytes]", raw.len());
                (0x2u8, raw, true, prev)
            }
            "ping" => (0x9u8, payload.as_bytes().to_vec(), false, payload.to_owned()),
            _ => (0x1u8, payload.as_bytes().to_vec(), false, payload.to_owned()),
        };

        let tx = sess
            .tx
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| "WebSocket 连接已关闭".to_owned())?;

        let send_res = self.runtime.block_on(async move {
            tx.send(WsOutMsg {
                opcode: op_num,
                payload: bytes.clone(),
            })
            .await
            .map_err(|_| "WebSocket 写入通道已关闭".to_owned())
        });
        send_res?;

        if let Ok(mut g) = sess.state.lock() {
            g.seq += 1;
            let seq = g.seq;
            g.frames.push(WsFrameRecord {
                seq,
                direction: "send".to_owned(),
                opcode: match op_num {
                    0x2 => "binary",
                    0x9 => "ping",
                    _ => "text",
                }
                .to_owned(),
                fin: true,
                length: if is_bin { payload.len() / 2 } else { payload.len() },
                timestamp_ms: current_unix_ms(),
                preview,
                is_binary: is_bin,
            });
            g.revision += 1;
        }
        Ok(snapshot_ws(&sess, true))
    }

    pub fn ws_poll(&self, session_id: &str) -> Option<WsSessionSnapshot> {
        let sess = self
            .ws_sessions
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())?;
        Some(snapshot_ws(&sess, true))
    }

    pub fn ws_disconnect(&self, session_id: &str) -> bool {
        let sess = self
            .ws_sessions
            .lock()
            .ok()
            .and_then(|mut map| map.remove(session_id));
        let Some(sess) = sess else {
            return false;
        };
        if let Ok(mut guard) = sess.tx.lock() {
            if let Some(tx) = guard.take() {
                let _ = self.runtime.block_on(async move {
                    let _ = tx
                        .send(WsOutMsg {
                            opcode: 0x8,
                            payload: Vec::new(),
                        })
                        .await;
                });
            }
        }
        if let Ok(mut st) = sess.state.lock() {
            st.connected = false;
            st.revision += 1;
        }
        true
    }
}

trait AsyncReadWrite: tokio::io::AsyncRead + tokio::io::AsyncWrite {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite> AsyncReadWrite for T {}

fn snapshot_ws(sess: &WsLiveSession, ok: bool) -> WsSessionSnapshot {
    if let Ok(g) = sess.state.lock() {
        WsSessionSnapshot {
            ok,
            session_id: sess.id.clone(),
            connected: g.connected,
            url: sess.url.clone(),
            message: g.message.clone(),
            frames: g.frames.clone(),
            revision: g.revision,
        }
    } else {
        WsSessionSnapshot {
            ok: false,
            session_id: sess.id.clone(),
            connected: false,
            url: sess.url.clone(),
            message: "状态读取失败".to_owned(),
            frames: Vec::new(),
            revision: 0,
        }
    }
}
