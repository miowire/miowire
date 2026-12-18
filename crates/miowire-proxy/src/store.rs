//! Ring-buffered capture storage, >64KB disk body spooling, decompression, filtering, cURL & HAR 1.2 export.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::script::ScriptLogEntry;
use crate::ws_sse::{SseEventRecord, WsFrameRecord};

pub const INLINE_BODY_LIMIT: usize = 64 * 1024;
pub const MAX_SPOOL_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_TEXT_PREVIEW_BYTES: usize = 512 * 1024;
const MAX_BODY_SEARCH_BYTES: usize = 128 * 1024;
const MAX_IMAGE_PREVIEW_BYTES: usize = 2 * 1024 * 1024;

pub fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CaptureScriptRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub url_pattern: String,
    pub methods: Vec<String>,
    pub phase: String, // "request" | "response" | "both"
    pub script: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CaptureBreakpointRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub url_pattern: String,
    pub methods: Vec<String>,
    pub break_on_request: bool,
    pub break_on_response: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingBreakpointView {
    pub id: u64,
    pub rule_id: String,
    pub rule_name: String,
    pub phase: String, // "request" | "response"
    pub created_at_ms: u64,
    pub method: String,
    pub url: String,
    pub host: String,
    pub status: u16,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub body_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BreakpointResolution {
    pub action: String, // "continue" | "abort" | "mock"
    pub method: Option<String>,
    pub url: Option<String>,
    pub status: Option<u16>,
    pub headers: Option<Vec<HeaderEntry>>,
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CaptureConfig {
    pub port: u16,
    pub system_proxy: bool,
    pub decrypt_https: bool,
    pub strip_alt_svc: bool,
    pub upstream_mode: String, // "direct" | "http" | "socks5"
    pub upstream_host: String,
    pub upstream_port: u16,
    pub upstream_username: String,
    pub upstream_password: String,
    pub upstream_bypass: Vec<String>,
    pub bypass_hosts: Vec<String>,
    pub max_flows: usize,
    pub script_rules: Vec<CaptureScriptRule>,
    pub breakpoints_enabled: bool,
    pub breakpoint_rules: Vec<CaptureBreakpointRule>,
}

impl Default for CaptureConfig {
    fn default() -> Self {
        Self {
            port: 9080,
            system_proxy: true,
            decrypt_https: true,
            strip_alt_svc: true,
            upstream_mode: "direct".to_owned(),
            upstream_host: "127.0.0.1".to_owned(),
            upstream_port: 7890,
            upstream_username: String::new(),
            upstream_password: String::new(),
            upstream_bypass: vec!["localhost".to_owned(), "127.*".to_owned()],
            bypass_hosts: vec![
                "*.apple.com".to_owned(),
                "*.icloud.com".to_owned(),
                "*.1password.com".to_owned(),
            ],
            max_flows: 5000,
            script_rules: Vec::new(),
            breakpoints_enabled: false,
            breakpoint_rules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderEntry {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowTiming {
    pub dns_tcp_ms: u32,
    pub tls_ms: u32,
    pub ttfb_ms: u32,
    pub download_ms: u32,
    pub total_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowSummary {
    pub id: u64,
    pub started_at_ms: u64,
    pub method: String,
    pub scheme: String,
    pub host: String,
    pub path: String,
    pub url: String,
    pub status: u16,
    pub protocol: String, // "HTTP/1.1" | "H2" | "H3->H2" | "WS" | "SSE" | "TUNNEL"
    pub content_type: String,
    pub req_bytes: u64,
    pub resp_bytes: u64,
    pub duration_ms: u32,
    pub state: String, // "active" | "completed" | "error"
    pub process_pid: Option<u32>,
    pub process_name: String,
    pub process_path: String,
    pub message_count: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyPayloadView {
    pub size_bytes: u64,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDetail {
    pub summary: FlowSummary,
    pub request_headers: Vec<HeaderEntry>,
    pub response_headers: Vec<HeaderEntry>,
    pub query_params: Vec<HeaderEntry>,
    pub request_cookies: Vec<HeaderEntry>,
    pub response_cookies: Vec<HeaderEntry>,
    pub request_body: BodyPayloadView,
    pub response_body: BodyPayloadView,
    pub ws_frames: Vec<WsFrameRecord>,
    pub sse_events: Vec<SseEventRecord>,
    #[serde(default)]
    pub script_logs: Vec<ScriptLogEntry>,
    pub timing: FlowTiming,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FlowQuery {
    pub search: String,
    pub search_body: bool,
    pub category: String, // "all" | "http" | "json" | "text" | "media" | "ws" | "sse" | "error"
    pub host: String,
    pub process: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FacetCount {
    pub name: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowListResult {
    pub revision: u64,
    pub total_count: usize,
    pub flows: Vec<FlowSummary>,
    pub domains: Vec<FacetCount>,
    pub processes: Vec<FacetCount>,
}

enum BodyStorage {
    Empty,
    Inline(Vec<u8>),
    Spool {
        path: PathBuf,
        len: u64,
        truncated: bool,
    },
}

impl BodyStorage {
    fn byte_len(&self) -> u64 {
        match self {
            BodyStorage::Empty => 0,
            BodyStorage::Inline(v) => v.len() as u64,
            BodyStorage::Spool { len, .. } => *len,
        }
    }

    fn read_bytes(&self) -> (Vec<u8>, bool) {
        match self {
            BodyStorage::Empty => (Vec::new(), false),
            BodyStorage::Inline(v) => (v.clone(), false),
            BodyStorage::Spool { path, truncated, .. } => {
                let bytes = fs::read(path).unwrap_or_default();
                (bytes, *truncated)
            }
        }
    }

    fn cleanup(&self) {
        if let BodyStorage::Spool { path, .. } = self {
            let _ = fs::remove_file(path);
        }
    }
}

pub struct StoredFlow {
    pub summary: FlowSummary,
    pub request_headers: Vec<HeaderEntry>,
    pub response_headers: Vec<HeaderEntry>,
    pub request_body_raw: Vec<u8>,
    request_spool: BodyStorage,
    response_spool: BodyStorage,
    pub ws_frames: Vec<WsFrameRecord>,
    pub sse_events: Vec<SseEventRecord>,
    pub script_logs: Vec<ScriptLogEntry>,
    pub timing: FlowTiming,
}

struct StoreInner {
    max_flows: usize,
    order: VecDeque<u64>,
    flows: HashMap<u64, StoredFlow>,
    ws_seq: u64,
    sse_seq: u64,
}

pub struct CaptureStore {
    spool_dir: PathBuf,
    next_id: AtomicU64,
    revision: AtomicU64,
    recording: AtomicBool,
    inner: Mutex<StoreInner>,
}

impl CaptureStore {
    pub fn new(spool_dir: PathBuf, max_flows: usize) -> Self {
        let _ = fs::create_dir_all(&spool_dir);
        Self {
            spool_dir,
            next_id: AtomicU64::new(1),
            revision: AtomicU64::new(1),
            recording: AtomicBool::new(true),
            inner: Mutex::new(StoreInner {
                max_flows: max_flows.clamp(100, 20_000),
                order: VecDeque::with_capacity(512),
                flows: HashMap::with_capacity(512),
                ws_seq: 0,
                sse_seq: 0,
            }),
        }
    }

    pub fn set_max_flows(&self, max_flows: usize) {
        if let Ok(mut g) = self.inner.lock() {
            g.max_flows = max_flows.clamp(100, 20_000);
            Self::evict_overflow_locked(&mut g);
        }
        self.bump_revision();
    }

    pub fn is_recording(&self) -> bool {
        self.recording.load(Ordering::Relaxed)
    }

    pub fn set_recording(&self, recording: bool) {
        self.recording.store(recording, Ordering::Relaxed);
        self.bump_revision();
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::Relaxed)
    }

    fn bump_revision(&self) {
        self.revision.fetch_add(1, Ordering::Relaxed);
    }

    fn evict_overflow_locked(g: &mut StoreInner) {
        while g.order.len() > g.max_flows {
            if let Some(old_id) = g.order.pop_front() {
                if let Some(old) = g.flows.remove(&old_id) {
                    old.request_spool.cleanup();
                    old.response_spool.cleanup();
                }
            }
        }
    }

    fn store_body(&self, id: u64, kind: &str, bytes: &[u8], total_len: u64) -> BodyStorage {
        if bytes.is_empty() && total_len == 0 {
            return BodyStorage::Empty;
        }
        if bytes.len() <= INLINE_BODY_LIMIT && total_len <= INLINE_BODY_LIMIT as u64 {
            return BodyStorage::Inline(bytes.to_vec());
        }
        let capped = &bytes[..bytes.len().min(MAX_SPOOL_BYTES)];
        let path = self.spool_dir.join(format!("flow_{id}_{kind}.bin"));
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&path, capped).is_ok() {
            BodyStorage::Spool {
                path,
                len: total_len.max(bytes.len() as u64),
                truncated: total_len > MAX_SPOOL_BYTES as u64 || bytes.len() > MAX_SPOOL_BYTES,
            }
        } else {
            BodyStorage::Inline(capped[..capped.len().min(INLINE_BODY_LIMIT)].to_vec())
        }
    }

    pub fn begin_flow(&self, summary: FlowSummary, req_headers: Vec<HeaderEntry>, req_body: &[u8]) -> Option<u64> {
        self.begin_flow_with_force(summary, req_headers, req_body, false)
    }

    pub fn begin_flow_with_force(
        &self,
        mut summary: FlowSummary,
        req_headers: Vec<HeaderEntry>,
        req_body: &[u8],
        force: bool,
    ) -> Option<u64> {
        if !force && !self.is_recording() {
            return None;
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        summary.id = id;
        summary.req_bytes = req_body.len() as u64;
        let req_spool = self.store_body(id, "req", req_body, req_body.len() as u64);
        let inline_copy = if req_body.len() <= INLINE_BODY_LIMIT {
            req_body.to_vec()
        } else {
            Vec::new()
        };

        let flow = StoredFlow {
            summary,
            request_headers: req_headers,
            response_headers: Vec::new(),
            request_body_raw: inline_copy,
            request_spool: req_spool,
            response_spool: BodyStorage::Empty,
            ws_frames: Vec::new(),
            sse_events: Vec::new(),
            script_logs: Vec::new(),
            timing: FlowTiming::default(),
        };

        if let Ok(mut g) = self.inner.lock() {
            g.order.push_back(id);
            g.flows.insert(id, flow);
            Self::evict_overflow_locked(&mut g);
        }
        self.bump_revision();
        Some(id)
    }

    pub fn set_response_head(
        &self,
        id: u64,
        status: u16,
        protocol: Option<&str>,
        headers: Vec<HeaderEntry>,
        content_type: String,
    ) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(flow) = g.flows.get_mut(&id) {
                flow.summary.status = status;
                if let Some(proto) = protocol {
                    flow.summary.protocol = proto.to_owned();
                }
                if !content_type.is_empty() {
                    flow.summary.content_type = content_type;
                }
                flow.response_headers = headers;
            }
        }
        self.bump_revision();
    }

    pub fn append_ws_frame(&self, id: u64, mut frame: WsFrameRecord) {
        if let Ok(mut g) = self.inner.lock() {
            g.ws_seq += 1;
            frame.seq = g.ws_seq;
            if let Some(flow) = g.flows.get_mut(&id) {
                flow.summary.protocol = "WS".to_owned();
                if flow.ws_frames.len() < 1000 {
                    flow.ws_frames.push(frame);
                }
                flow.summary.message_count = flow.ws_frames.len();
            }
        }
        self.bump_revision();
    }

    pub fn append_sse_event(&self, id: u64, mut ev: SseEventRecord) {
        if let Ok(mut g) = self.inner.lock() {
            g.sse_seq += 1;
            ev.seq = g.sse_seq;
            if let Some(flow) = g.flows.get_mut(&id) {
                flow.summary.protocol = "SSE".to_owned();
                if flow.sse_events.len() < 2000 {
                    flow.sse_events.push(ev);
                }
                flow.summary.message_count = flow.sse_events.len();
            }
        }
        self.bump_revision();
    }

    pub fn append_script_logs(&self, id: u64, mut logs: Vec<ScriptLogEntry>) {
        if logs.is_empty() {
            return;
        }
        if let Ok(mut g) = self.inner.lock() {
            if let Some(flow) = g.flows.get_mut(&id) {
                flow.script_logs.append(&mut logs);
                if flow.script_logs.len() > 300 {
                    flow.script_logs.truncate(300);
                }
            }
        }
        self.bump_revision();
    }

    pub fn complete_flow(
        &self,
        id: u64,
        resp_body: &[u8],
        resp_total_bytes: u64,
        timing: FlowTiming,
        error: Option<String>,
    ) {
        let resp_spool = self.store_body(id, "resp", resp_body, resp_total_bytes);
        if let Ok(mut g) = self.inner.lock() {
            if let Some(flow) = g.flows.get_mut(&id) {
                flow.summary.resp_bytes = resp_total_bytes.max(resp_body.len() as u64);
                flow.summary.duration_ms = timing.total_ms;
                flow.summary.state = if error.is_some() {
                    "error".to_owned()
                } else {
                    "completed".to_owned()
                };
                flow.summary.error = error;
                flow.timing = timing;
                flow.response_spool.cleanup();
                flow.response_spool = resp_spool;
            }
        }
        self.bump_revision();
    }

    pub fn update_tunnel_bytes(&self, id: u64, req_bytes: u64, resp_bytes: u64, total_ms: u32, error: Option<String>) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(flow) = g.flows.get_mut(&id) {
                flow.summary.req_bytes = req_bytes;
                flow.summary.resp_bytes = resp_bytes;
                flow.summary.duration_ms = total_ms;
                flow.timing.total_ms = total_ms;
                flow.summary.state = if error.is_some() {
                    "error".to_owned()
                } else {
                    "completed".to_owned()
                };
                flow.summary.error = error;
            }
        }
        self.bump_revision();
    }

    pub fn delete_flow(&self, id: u64) -> bool {
        let removed = if let Ok(mut g) = self.inner.lock() {
            if let Some(flow) = g.flows.remove(&id) {
                flow.request_spool.cleanup();
                flow.response_spool.cleanup();
                g.order.retain(|&x| x != id);
                true
            } else {
                false
            }
        } else {
            false
        };
        if removed {
            self.bump_revision();
        }
        removed
    }

    pub fn clear(&self) {
        if let Ok(mut g) = self.inner.lock() {
            for (_, flow) in g.flows.drain() {
                flow.request_spool.cleanup();
                flow.response_spool.cleanup();
            }
            g.order.clear();
        }
        self.bump_revision();
    }

    pub fn list(&self, q: &FlowQuery) -> FlowListResult {
        let Ok(g) = self.inner.lock() else {
            return FlowListResult {
                revision: self.revision(),
                total_count: 0,
                flows: Vec::new(),
                domains: Vec::new(),
                processes: Vec::new(),
            };
        };

        let mut domain_map: BTreeMap<String, usize> = BTreeMap::new();
        let mut proc_map: BTreeMap<String, usize> = BTreeMap::new();
        for id in &g.order {
            if let Some(flow) = g.flows.get(id) {
                if !flow.summary.host.is_empty() {
                    *domain_map.entry(flow.summary.host.clone()).or_insert(0) += 1;
                }
                if !flow.summary.process_name.is_empty() {
                    *proc_map.entry(flow.summary.process_name.clone()).or_insert(0) += 1;
                }
            }
        }

        let mut domains: Vec<FacetCount> = domain_map
            .into_iter()
            .map(|(name, count)| FacetCount { name, count })
            .collect();
        domains.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
        domains.truncate(100);

        let mut processes: Vec<FacetCount> = proc_map
            .into_iter()
            .map(|(name, count)| FacetCount { name, count })
            .collect();
        processes.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
        processes.truncate(100);

        let search_trimmed = q.search.trim();
        let host_lc = q.host.trim().to_ascii_lowercase();
        let proc_lc = q.process.trim().to_ascii_lowercase();
        let cat = q.category.trim().to_ascii_lowercase();
        let limit = q.limit.unwrap_or(1000).clamp(1, 5000);

        let mut matched = Vec::with_capacity(limit.min(g.order.len()));
        for &id in g.order.iter().rev() {
            let Some(flow) = g.flows.get(&id) else {
                continue;
            };
            let s = &flow.summary;
            if !host_lc.is_empty() && !s.host.eq_ignore_ascii_case(&host_lc) {
                continue;
            }
            if !proc_lc.is_empty() && !s.process_name.eq_ignore_ascii_case(&proc_lc) {
                continue;
            }
            if !matches_category(s, &cat) {
                continue;
            }
            if !search_trimmed.is_empty() && !matches_search(flow, search_trimmed, q.search_body) {
                continue;
            }
            matched.push(s.clone());
            if matched.len() >= limit {
                break;
            }
        }

        FlowListResult {
            revision: self.revision(),
            total_count: g.order.len(),
            flows: matched,
            domains,
            processes,
        }
    }

    pub fn detail(&self, id: u64) -> Option<FlowDetail> {
        let g = self.inner.lock().ok()?;
        let flow = g.flows.get(&id)?;

        let req_enc = header_value(&flow.request_headers, "content-encoding");
        let resp_enc = header_value(&flow.response_headers, "content-encoding");

        let (req_raw, req_trunc) = flow.request_spool.read_bytes();
        let (resp_raw, resp_trunc) = flow.response_spool.read_bytes();

        let req_ct = header_value(&flow.request_headers, "content-type");
        let req_view = build_body_view(
            &req_raw,
            flow.request_spool.byte_len().max(flow.summary.req_bytes),
            req_trunc,
            &req_enc,
            req_ct,
        );
        let resp_view = build_body_view(
            &resp_raw,
            flow.response_spool.byte_len().max(flow.summary.resp_bytes),
            resp_trunc,
            &resp_enc,
            &flow.summary.content_type,
        );

        Some(FlowDetail {
            summary: flow.summary.clone(),
            request_headers: flow.request_headers.clone(),
            response_headers: flow.response_headers.clone(),
            query_params: parse_query_params(&flow.summary.url),
            request_cookies: parse_request_cookies(&flow.request_headers),
            response_cookies: parse_response_cookies(&flow.response_headers),
            request_body: req_view,
            response_body: resp_view,
            ws_frames: flow.ws_frames.clone(),
            sse_events: flow.sse_events.clone(),
            script_logs: flow.script_logs.clone(),
            timing: flow.timing.clone(),
        })
    }

    pub fn get_replay_source(&self, id: u64) -> Option<(String, String, Vec<HeaderEntry>, Vec<u8>)> {
        let g = self.inner.lock().ok()?;
        let flow = g.flows.get(&id)?;
        let (req_raw, _) = flow.request_spool.read_bytes();
        let raw_bytes = if !req_raw.is_empty() {
            req_raw
        } else {
            flow.request_body_raw.clone()
        };
        let enc = header_value(&flow.request_headers, "content-encoding");
        let decoded = if enc.is_empty() {
            raw_bytes
        } else {
            decode_content_encoding(&raw_bytes, enc)
        };
        Some((
            flow.summary.method.clone(),
            flow.summary.url.clone(),
            flow.request_headers.clone(),
            decoded,
        ))
    }

    pub fn build_curl(&self, id: u64) -> Option<String> {
        let g = self.inner.lock().ok()?;
        let flow = g.flows.get(&id)?;
        let (req_raw, _) = flow.request_spool.read_bytes();
        let body_bytes = if !req_raw.is_empty() {
            req_raw
        } else {
            flow.request_body_raw.clone()
        };
        Some(build_curl_command(flow, &body_bytes))
    }

    pub fn export_har(&self, ids: Option<&[u64]>) -> String {
        let Ok(g) = self.inner.lock() else {
            return r#"{"log":{"version":"1.2","creator":{"name":"MioWire","version":"0.1.0"},"entries":[]}}"#.to_owned();
        };
        let mut entries = Vec::new();
        for &id in &g.order {
            if let Some(filter) = ids {
                if !filter.contains(&id) {
                    continue;
                }
            }
            let Some(flow) = g.flows.get(&id) else {
                continue;
            };
            let (req_raw, _) = flow.request_spool.read_bytes();
            let (resp_raw, _) = flow.response_spool.read_bytes();
            let req_text = String::from_utf8_lossy(&req_raw).into_owned();
            let resp_enc = header_value(&flow.response_headers, "content-encoding");
            let resp_decoded = decode_content_encoding(&resp_raw, &resp_enc);
            let is_bin = is_likely_binary(&resp_decoded, &flow.summary.content_type);
            let resp_text = if is_bin {
                base64::engine::general_purpose::STANDARD.encode(&resp_decoded)
            } else {
                String::from_utf8_lossy(&resp_decoded).into_owned()
            };

            let req_headers: Vec<Value> = flow
                .request_headers
                .iter()
                .map(|h| json!({ "name": h.name, "value": h.value }))
                .collect();
            let resp_headers: Vec<Value> = flow
                .response_headers
                .iter()
                .map(|h| json!({ "name": h.name, "value": h.value }))
                .collect();

            entries.push(json!({
                "startedDateTime": format_iso_ms(flow.summary.started_at_ms),
                "time": flow.timing.total_ms,
                "request": {
                    "method": flow.summary.method,
                    "url": flow.summary.url,
                    "httpVersion": flow.summary.protocol,
                    "headers": req_headers,
                    "queryString": [],
                    "cookies": [],
                    "headersSize": -1,
                    "bodySize": flow.summary.req_bytes,
                    "postData": if req_raw.is_empty() {
                        Value::Null
                    } else {
                        json!({
                            "mimeType": header_value(&flow.request_headers, "content-type"),
                            "text": req_text
                        })
                    }
                },
                "response": {
                    "status": flow.summary.status,
                    "statusText": "",
                    "httpVersion": flow.summary.protocol,
                    "headers": resp_headers,
                    "cookies": [],
                    "content": {
                        "size": flow.summary.resp_bytes,
                        "mimeType": flow.summary.content_type,
                        "text": resp_text,
                        "encoding": if is_bin { Value::String("base64".to_owned()) } else { Value::Null }
                    },
                    "redirectURL": "",
                    "headersSize": -1,
                    "bodySize": flow.summary.resp_bytes
                },
                "cache": {},
                "timings": {
                    "blocked": 0,
                    "dns": -1,
                    "connect": flow.timing.dns_tcp_ms,
                    "ssl": flow.timing.tls_ms,
                    "send": 0,
                    "wait": flow.timing.ttfb_ms,
                    "receive": flow.timing.download_ms
                }
            }));
        }

        serde_json::to_string_pretty(&json!({
            "log": {
                "version": "1.2",
                "creator": { "name": "MioWire", "version": "0.1.0" },
                "entries": entries
            }
        }))
        .unwrap_or_default()
    }

    pub fn import_har(&self, har_json: &str) -> Result<usize, String> {
        let root: Value = serde_json::from_str(har_json)
            .map_err(|e| format!("HAR JSON 解析失败: {e}"))?;
        let entries = root
            .get("log")
            .and_then(|l| l.get("entries"))
            .and_then(|e| e.as_array())
            .ok_or_else(|| "无效的 HAR 1.2 格式：缺少 log.entries 数组".to_owned())?;

        let mut imported = 0usize;
        for entry in entries {
            let Some(req) = entry.get("request") else {
                continue;
            };
            let method = req
                .get("method")
                .and_then(|v| v.as_str())
                .unwrap_or("GET")
                .to_ascii_uppercase();
            let raw_url = req.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
            if raw_url.is_empty() {
                continue;
            }
            let (scheme, host, path) = split_url_components(raw_url);
            let proto = normalize_har_protocol(
                req.get("httpVersion")
                    .and_then(|v| v.as_str())
                    .or_else(|| entry.get("response").and_then(|r| r.get("httpVersion")).and_then(|v| v.as_str()))
                    .unwrap_or("HTTP/1.1"),
            );
            let req_headers = parse_har_headers(req.get("headers"));
            let req_body_str = req
                .get("postData")
                .and_then(|p| p.get("text"))
                .and_then(|t| t.as_str())
                .unwrap_or("");
            let req_bytes = req_body_str.as_bytes();

            let resp = entry.get("response");
            let status = resp
                .and_then(|r| r.get("status"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u16;
            let resp_headers = parse_har_headers(resp.and_then(|r| r.get("headers")));
            let resp_content = resp.and_then(|r| r.get("content"));
            let mut content_type = resp_content
                .and_then(|c| c.get("mimeType"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            if content_type.is_empty() {
                content_type = header_value(&resp_headers, "content-type").to_owned();
            }

            let resp_bytes: Vec<u8> = if let Some(text) = resp_content.and_then(|c| c.get("text")).and_then(|v| v.as_str()) {
                let enc = resp_content.and_then(|c| c.get("encoding")).and_then(|v| v.as_str()).unwrap_or("");
                if enc.eq_ignore_ascii_case("base64") {
                    base64::engine::general_purpose::STANDARD
                        .decode(text.trim())
                        .unwrap_or_else(|_| text.as_bytes().to_vec())
                } else {
                    text.as_bytes().to_vec()
                }
            } else {
                Vec::new()
            };

            let total_ms = entry.get("time").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32;
            let timings = entry.get("timings");
            let timing = FlowTiming {
                dns_tcp_ms: timings.and_then(|t| t.get("connect")).and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32,
                tls_ms: timings.and_then(|t| t.get("ssl")).and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32,
                ttfb_ms: timings.and_then(|t| t.get("wait")).and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32,
                download_ms: timings.and_then(|t| t.get("receive")).and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0).round() as u32,
                total_ms,
            };

            let started_at_ms = current_unix_ms();
            let id = self.begin_flow_with_force(
                FlowSummary {
                    id: 0,
                    started_at_ms,
                    method,
                    scheme,
                    host,
                    path,
                    url: raw_url.to_owned(),
                    status,
                    protocol: proto.clone(),
                    content_type: content_type.clone(),
                    req_bytes: req_bytes.len() as u64,
                    resp_bytes: resp_bytes.len() as u64,
                    duration_ms: total_ms,
                    state: "active".to_owned(),
                    process_pid: None,
                    process_name: "HAR Import".to_owned(),
                    process_path: String::new(),
                    message_count: 0,
                    error: None,
                },
                req_headers,
                req_bytes,
                true,
            );
            if let Some(fid) = id {
                // Note: response body inside HAR content is already decoded, strip content-encoding
                // header if present so detail view does not attempt double-decompression.
                let clean_resp_headers: Vec<HeaderEntry> = resp_headers
                    .into_iter()
                    .filter(|h| !h.name.eq_ignore_ascii_case("content-encoding"))
                    .collect();
                self.set_response_head(fid, status, Some(&proto), clean_resp_headers, content_type);
                let total_len = resp_bytes.len() as u64;
                self.complete_flow(fid, &resp_bytes, total_len, timing, None);
                imported += 1;
            }
        }
        Ok(imported)
    }
}

fn parse_har_headers(val: Option<&Value>) -> Vec<HeaderEntry> {
    let Some(arr) = val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let name = item.get("name").and_then(|v| v.as_str())?.trim();
            if name.is_empty() {
                return None;
            }
            let value = item.get("value").and_then(|v| v.as_str()).unwrap_or("");
            Some(HeaderEntry {
                name: name.to_owned(),
                value: value.to_owned(),
            })
        })
        .collect()
}

fn normalize_har_protocol(raw: &str) -> String {
    let lc = raw.trim().to_ascii_lowercase();
    if lc.contains("h3") || lc.contains("http/3") {
        "H3->H2".to_owned()
    } else if lc == "h2" || lc.contains("http/2") {
        "H2".to_owned()
    } else if lc.contains("ws") {
        "WS".to_owned()
    } else if lc.contains("sse") {
        "SSE".to_owned()
    } else if lc.contains("tunnel") {
        "TUNNEL".to_owned()
    } else {
        "HTTP/1.1".to_owned()
    }
}

fn split_url_components(raw_url: &str) -> (String, String, String) {
    let (scheme, rest) = match raw_url.split_once("://") {
        Some((s, r)) => (s.to_ascii_lowercase(), r),
        None => ("http".to_owned(), raw_url),
    };
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => match rest.find('?') {
            Some(qidx) => (&rest[..qidx], &rest[qidx..]),
            None => (rest, "/"),
        },
    };
    let host = if let Some(b) = authority.strip_prefix('[') {
        b.split_once(']').map(|(h, _)| h).unwrap_or(authority)
    } else {
        authority.split_once(':').map(|(h, _)| h).unwrap_or(authority)
    };
    (scheme, host.to_owned(), path.to_owned())
}

impl Drop for CaptureStore {
    fn drop(&mut self) {
        self.clear();
        let _ = fs::remove_dir_all(&self.spool_dir);
    }
}

fn matches_category(s: &FlowSummary, cat: &str) -> bool {
    let ct = s.content_type.to_ascii_lowercase();
    match cat {
        "" | "all" => true,
        "http" => {
            !s.protocol.eq_ignore_ascii_case("TUNNEL") && !s.protocol.eq_ignore_ascii_case("WS")
        }
        "json" => ct.contains("json"),
        "text" => {
            !ct.contains("text/event-stream")
                && (ct.contains("html")
                    || ct.contains("javascript")
                    || ct.contains("ecmascript")
                    || ct.contains("css")
                    || ct.contains("xml")
                    || ct.starts_with("text/"))
        }
        "media" => {
            ct.starts_with("image/")
                || ct.starts_with("video/")
                || ct.starts_with("audio/")
                || ct.contains("font/")
        }
        "ws" => s.protocol.eq_ignore_ascii_case("WS"),
        "sse" => s.protocol.eq_ignore_ascii_case("SSE"),
        "error" => s.status >= 400 || s.state == "error",
        _ => true,
    }
}

fn matches_status_filter(status: u16, pat: &str) -> bool {
    if pat.len() == 3 && pat.ends_with("xx") {
        if let Some(d) = pat.as_bytes().first().and_then(|&b| (b as char).to_digit(10)) {
            return (status / 100) as u32 == d;
        }
    }
    if let Ok(exact) = pat.parse::<u16>() {
        return status == exact;
    }
    status.to_string().contains(pat)
}

fn body_contains_needle(storage: &BodyStorage, headers: &[HeaderEntry], needle: &str) -> bool {
    let raw: std::borrow::Cow<'_, [u8]> = match storage {
        BodyStorage::Empty => return false,
        BodyStorage::Inline(v) => std::borrow::Cow::Borrowed(v.as_slice()),
        BodyStorage::Spool { path, .. } => {
            let Ok(mut f) = fs::File::open(path) else {
                return false;
            };
            let mut buf = vec![0u8; MAX_BODY_SEARCH_BYTES];
            let Ok(n) = f.read(&mut buf) else {
                return false;
            };
            buf.truncate(n);
            std::borrow::Cow::Owned(buf)
        }
    };
    if raw.is_empty() {
        return false;
    }
    let enc = header_value(headers, "content-encoding");
    let decoded = if enc.is_empty() {
        raw.into_owned()
    } else {
        decode_content_encoding(&raw, enc)
    };
    let slice = &decoded[..decoded.len().min(MAX_BODY_SEARCH_BYTES)];
    String::from_utf8_lossy(slice)
        .to_ascii_lowercase()
        .contains(needle)
}

fn matches_search(flow: &StoredFlow, query: &str, search_body: bool) -> bool {
    let s = &flow.summary;
    for raw_tok in query.split_whitespace() {
        let tok = raw_tok.to_ascii_lowercase();
        let matched = if let Some(val) = tok.strip_prefix("method:").or_else(|| tok.strip_prefix("m:")) {
            s.method.to_ascii_lowercase().contains(val)
        } else if let Some(val) = tok.strip_prefix("status:").or_else(|| tok.strip_prefix("s:")) {
            matches_status_filter(s.status, val)
        } else if let Some(val) = tok.strip_prefix("host:").or_else(|| tok.strip_prefix("domain:")) {
            s.host.to_ascii_lowercase().contains(val)
        } else if let Some(val) = tok.strip_prefix("proc:").or_else(|| tok.strip_prefix("app:")) {
            s.process_name.to_ascii_lowercase().contains(val)
        } else if let Some(val) = tok.strip_prefix("proto:") {
            s.protocol.to_ascii_lowercase().contains(val)
        } else if let Some(val) = tok.strip_prefix("type:").or_else(|| tok.strip_prefix("ct:")) {
            s.content_type.to_ascii_lowercase().contains(val)
        } else {
            let summary_hit = s.url.to_ascii_lowercase().contains(&tok)
                || s.host.to_ascii_lowercase().contains(&tok)
                || s.path.to_ascii_lowercase().contains(&tok)
                || s.method.to_ascii_lowercase().contains(&tok)
                || s.process_name.to_ascii_lowercase().contains(&tok)
                || s.protocol.to_ascii_lowercase().contains(&tok)
                || s.status.to_string().contains(&tok)
                || s.content_type.to_ascii_lowercase().contains(&tok);

            if summary_hit {
                true
            } else if search_body {
                let header_hit = flow.request_headers.iter().chain(flow.response_headers.iter()).any(|h| {
                    h.name.to_ascii_lowercase().contains(&tok)
                        || h.value.to_ascii_lowercase().contains(&tok)
                });
                header_hit
                    || body_contains_needle(&flow.request_spool, &flow.request_headers, &tok)
                    || body_contains_needle(&flow.response_spool, &flow.response_headers, &tok)
            } else {
                false
            }
        };
        if !matched {
            return false;
        }
    }
    true
}

pub fn header_value<'a>(headers: &'a [HeaderEntry], key: &str) -> &'a str {
    headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case(key))
        .map(|h| h.value.as_str())
        .unwrap_or("")
}

pub fn decode_content_encoding(raw: &[u8], encoding: &str) -> Vec<u8> {
    if raw.is_empty() {
        return Vec::new();
    }
    let enc = encoding.trim().to_ascii_lowercase();
    if enc.contains("gzip") {
        let mut dec = flate2::read::GzDecoder::new(raw);
        let mut out = Vec::new();
        if dec.read_to_end(&mut out).is_ok() {
            return out;
        }
    } else if enc.contains("deflate") {
        let mut dec = flate2::read::ZlibDecoder::new(raw);
        let mut out = Vec::new();
        if dec.read_to_end(&mut out).is_ok() {
            return out;
        }
    } else if enc.contains("br") {
        let mut dec = brotli_decompressor::Decompressor::new(raw, 4096);
        let mut out = Vec::new();
        if dec.read_to_end(&mut out).is_ok() {
            return out;
        }
    } else if enc.contains("zstd") {
        if let Ok(mut dec) = ruzstd::StreamingDecoder::new(raw) {
            let mut out = Vec::new();
            if dec.read_to_end(&mut out).is_ok() {
                return out;
            }
        }
    }
    raw.to_vec()
}

fn is_likely_binary(bytes: &[u8], content_type: &str) -> bool {
    let ct = content_type.to_ascii_lowercase();
    if ct.starts_with("image/")
        || ct.starts_with("video/")
        || ct.starts_with("audio/")
        || ct.contains("octet-stream")
        || ct.contains("protobuf")
    {
        return true;
    }
    let sample = &bytes[..bytes.len().min(512)];
    sample.iter().any(|&b| b == 0)
}

fn format_hex_preview(bytes: &[u8], limit: usize) -> String {
    let slice = &bytes[..bytes.len().min(limit)];
    let mut out = String::new();
    for (idx, chunk) in slice.chunks(16).enumerate() {
        use std::fmt::Write;
        if idx > 0 {
            out.push('\n');
        }
        let _ = write!(&mut out, "{:04X}: ", idx * 16);
        for (i, b) in chunk.iter().enumerate() {
            if i == 8 {
                out.push(' ');
            }
            let _ = write!(&mut out, "{b:02X} ");
        }
    }
    if bytes.len() > limit {
        out.push_str("\n…");
    }
    out
}

pub(crate) fn build_body_view(
    raw: &[u8],
    size_bytes: u64,
    truncated_spool: bool,
    encoding: &str,
    content_type: &str,
) -> BodyPayloadView {
    if raw.is_empty() {
        return BodyPayloadView {
            size_bytes,
            truncated: truncated_spool,
            is_binary: false,
            content_encoding: encoding.to_owned(),
            content_type: content_type.to_owned(),
            text: String::new(),
            pretty_json: None,
            hex_preview: String::new(),
            image_data_uri: None,
            image_width: None,
            image_height: None,
        };
    }

    let decoded = decode_content_encoding(raw, encoding);
    let is_binary = is_likely_binary(&decoded, content_type);
    let truncated = truncated_spool || decoded.len() > MAX_TEXT_PREVIEW_BYTES;
    let slice = &decoded[..decoded.len().min(MAX_TEXT_PREVIEW_BYTES)];
    let hex_preview = format_hex_preview(&decoded, 1024);

    let mime_base = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let (image_data_uri, image_width, image_height) =
        if mime_base.starts_with("image/") && decoded.len() <= MAX_IMAGE_PREVIEW_BYTES {
            let dims = sniff_image_dimensions(&decoded);
            let b64 = base64::engine::general_purpose::STANDARD.encode(&decoded);
            (
                Some(format!("data:{mime_base};base64,{b64}")),
                dims.map(|d| d.0),
                dims.map(|d| d.1),
            )
        } else {
            (None, None, None)
        };

    if is_binary {
        return BodyPayloadView {
            size_bytes,
            truncated,
            is_binary: true,
            content_encoding: encoding.to_owned(),
            content_type: content_type.to_owned(),
            text: format!("[Binary payload · {} bytes]", size_bytes),
            pretty_json: None,
            hex_preview,
            image_data_uri,
            image_width,
            image_height,
        };
    }

    let text = String::from_utf8_lossy(slice).into_owned();
    let trimmed = text.trim();
    let pretty_json = if !truncated
        && (content_type.to_ascii_lowercase().contains("json")
            || trimmed.starts_with('{')
            || trimmed.starts_with('['))
    {
        serde_json::from_str::<Value>(trimmed)
            .ok()
            .and_then(|v| serde_json::to_string_pretty(&v).ok())
    } else {
        None
    };

    BodyPayloadView {
        size_bytes,
        truncated,
        is_binary: false,
        content_encoding: encoding.to_owned(),
        content_type: content_type.to_owned(),
        text,
        pretty_json,
        hex_preview,
        image_data_uri,
        image_width,
        image_height,
    }
}

fn sniff_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG: 8-byte signature + IHDR width (bytes 16..20) + height (bytes 20..24)
    if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return Some((w, h));
    }
    // GIF87a / GIF89a
    if bytes.len() >= 10 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return Some((w, h));
    }
    // WebP (RIFF....WEBP)
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" if bytes.len() >= 30 => {
                let w = 1 + (u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]));
                let h = 1 + (u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]));
                return Some((w, h));
            }
            b"VP8 " if bytes.len() >= 30 => {
                let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
                let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
                return Some((w, h));
            }
            b"VP8L" if bytes.len() >= 25 => {
                let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                return Some((w, h));
            }
            _ => {}
        }
    }
    // JPEG SOF0/SOF1/SOF2 marker scan
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 4 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if marker == 0x00 || (0xD0..=0xD8).contains(&marker) || marker == 0x01 {
                continue;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if matches!(marker, 0xC0 | 0xC1 | 0xC2 | 0xC3) && i + 7 <= bytes.len() {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                return Some((w, h));
            }
            if seg_len < 2 {
                break;
            }
            i += seg_len;
        }
    }
    None
}

fn percent_decode(raw: &str) -> String {
    let plus_fixed = raw.replace('+', " ");
    let bytes = plus_fixed.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_query_params(url: &str) -> Vec<HeaderEntry> {
    let Some((_, q_part)) = url.split_once('?') else {
        return Vec::new();
    };
    let q_clean = q_part.split('#').next().unwrap_or(q_part);
    q_clean
        .split('&')
        .filter(|part| !part.is_empty())
        .map(|part| match part.split_once('=') {
            Some((k, v)) => HeaderEntry {
                name: percent_decode(k),
                value: percent_decode(v),
            },
            None => HeaderEntry {
                name: percent_decode(part),
                value: String::new(),
            },
        })
        .collect()
}

pub fn parse_request_cookies(headers: &[HeaderEntry]) -> Vec<HeaderEntry> {
    let mut out = Vec::new();
    for h in headers {
        if !h.name.eq_ignore_ascii_case("cookie") {
            continue;
        }
        for pair in h.value.split(';') {
            let trimmed = pair.trim();
            if trimmed.is_empty() {
                continue;
            }
            match trimmed.split_once('=') {
                Some((k, v)) => out.push(HeaderEntry {
                    name: k.trim().to_owned(),
                    value: v.trim().to_owned(),
                }),
                None => out.push(HeaderEntry {
                    name: trimmed.to_owned(),
                    value: String::new(),
                }),
            }
        }
    }
    out
}

pub fn parse_response_cookies(headers: &[HeaderEntry]) -> Vec<HeaderEntry> {
    headers
        .iter()
        .filter(|h| h.name.eq_ignore_ascii_case("set-cookie"))
        .map(|h| match h.value.split_once('=') {
            Some((k, rest)) => HeaderEntry {
                name: k.trim().to_owned(),
                value: rest.trim().to_owned(),
            },
            None => HeaderEntry {
                name: "cookie".to_owned(),
                value: h.value.trim().to_owned(),
            },
        })
        .collect()
}

fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn build_curl_command(flow: &StoredFlow, req_body: &[u8]) -> String {
    let mut parts = vec![format!("curl -X {}", flow.summary.method), shell_quote(&flow.summary.url)];
    for h in &flow.request_headers {
        let lower = h.name.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host" | "content-length" | "proxy-connection" | "connection"
        ) || lower.starts_with(':')
        {
            continue;
        }
        parts.push(format!("-H {}", shell_quote(&format!("{}: {}", h.name, h.value))));
    }
    if !req_body.is_empty() {
        let enc = header_value(&flow.request_headers, "content-encoding");
        let decoded = decode_content_encoding(req_body, enc);
        if let Ok(text) = std::str::from_utf8(&decoded) {
            parts.push(format!("--data-raw {}", shell_quote(text)));
        }
    }
    parts.join(" \\\n  ")
}

pub fn host_matches_pattern(host: &str, pattern: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    let p = pattern.trim().to_ascii_lowercase();
    if p.is_empty() {
        return false;
    }
    if let Some(rest) = p.strip_prefix("*.") {
        h == rest || h.ends_with(&format!(".{rest}"))
    } else if let Some(prefix) = p.strip_suffix(".*") {
        h.starts_with(&format!("{prefix}."))
    } else {
        h == p
    }
}

fn format_iso_ms(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let millis = (ms % 1000) as u32;
    let days = secs.div_euclid(86400);
    let sod = secs.rem_euclid(86400);
    let hh = sod / 3600;
    let mm = (sod % 3600) / 60;
    let ss = sod % 60;

    // Civil-from-days algorithm (Howard Hinnant)
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if m <= 2 { y + 1 } else { y };
    format!("{yr:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{millis:03}Z")
}

pub fn default_spool_dir(base_cache_dir: &Path) -> PathBuf {
    let pid = std::process::id();
    base_cache_dir.join("capture_spool").join(format!("pid_{pid}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_spool(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "miowire_store_test_{tag}_{}_{}",
            std::process::id(),
            current_unix_ms()
        ));
        let _ = fs::create_dir_all(&p);
        p
    }

    #[test]
    fn structured_search_and_body_search_work() {
        let dir = test_spool("search");
        let store = CaptureStore::new(dir.clone(), 50);
        let id1 = store
            .begin_flow(
                FlowSummary {
                    id: 0,
                    started_at_ms: 1000,
                    method: "POST".to_owned(),
                    scheme: "https".to_owned(),
                    host: "api.example.com".to_owned(),
                    path: "/v1/orders?filter=a%20b&page=2".to_owned(),
                    url: "https://api.example.com/v1/orders?filter=a%20b&page=2".to_owned(),
                    status: 201,
                    protocol: "H2".to_owned(),
                    content_type: "application/json".to_owned(),
                    req_bytes: 0,
                    resp_bytes: 0,
                    duration_ms: 15,
                    state: "active".to_owned(),
                    process_pid: None,
                    process_name: "curl.exe".to_owned(),
                    process_path: String::new(),
                    message_count: 0,
                    error: None,
                },
                vec![
                    HeaderEntry { name: "Cookie".to_owned(), value: "sid=abc123; theme=dark".to_owned() },
                ],
                br#"{"orderToken":"secret-xyz"}"#,
            )
            .unwrap();
        store.set_response_head(
            id1,
            201,
            Some("H2"),
            vec![
                HeaderEntry { name: "Set-Cookie".to_owned(), value: "csrf=tok99; Path=/; HttpOnly".to_owned() },
            ],
            "application/json".to_owned(),
        );
        store.complete_flow(id1, br#"{"result":"created-item"}"#, 25, FlowTiming::default(), None);

        // Structured token filter
        let res = store.list(&FlowQuery {
            search: "method:POST status:2xx proc:curl".to_owned(),
            ..Default::default()
        });
        assert_eq!(res.flows.len(), 1);

        // Body search off -> does not match payload token
        let no_body = store.list(&FlowQuery {
            search: "created-item".to_owned(),
            search_body: false,
            ..Default::default()
        });
        assert_eq!(no_body.flows.len(), 0);

        // Body search on -> matches response body token
        let with_body = store.list(&FlowQuery {
            search: "created-item".to_owned(),
            search_body: true,
            ..Default::default()
        });
        assert_eq!(with_body.flows.len(), 1);

        // Detail query params + cookies
        let detail = store.detail(id1).unwrap();
        assert_eq!(detail.query_params.len(), 2);
        assert_eq!(detail.query_params[0].name, "filter");
        assert_eq!(detail.query_params[0].value, "a b");
        assert_eq!(detail.request_cookies.len(), 2);
        assert_eq!(detail.request_cookies[0].name, "sid");
        assert_eq!(detail.response_cookies.len(), 1);
        assert_eq!(detail.response_cookies[0].name, "csrf");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn png_dimension_sniff_and_har_round_trip() {
        let dir = test_spool("har_rt");
        let store = CaptureStore::new(dir.clone(), 50);

        // Minimal 320x180 PNG IHDR signature bytes
        let mut png_bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png_bytes.extend_from_slice(&13u32.to_be_bytes());
        png_bytes.extend_from_slice(b"IHDR");
        png_bytes.extend_from_slice(&320u32.to_be_bytes());
        png_bytes.extend_from_slice(&180u32.to_be_bytes());

        let img_id = store
            .begin_flow(
                FlowSummary {
                    id: 0,
                    started_at_ms: 5000,
                    method: "GET".to_owned(),
                    scheme: "https".to_owned(),
                    host: "cdn.example.com".to_owned(),
                    path: "/banner.png".to_owned(),
                    url: "https://cdn.example.com/banner.png".to_owned(),
                    status: 200,
                    protocol: "H2".to_owned(),
                    content_type: "image/png".to_owned(),
                    req_bytes: 0,
                    resp_bytes: png_bytes.len() as u64,
                    duration_ms: 9,
                    state: "active".to_owned(),
                    process_pid: None,
                    process_name: "chrome.exe".to_owned(),
                    process_path: String::new(),
                    message_count: 0,
                    error: None,
                },
                Vec::new(),
                &[],
            )
            .unwrap();
        store.set_response_head(img_id, 200, Some("H2"), Vec::new(), "image/png".to_owned());
        store.complete_flow(img_id, &png_bytes, png_bytes.len() as u64, FlowTiming::default(), None);

        let detail = store.detail(img_id).unwrap();
        assert_eq!(detail.response_body.image_width, Some(320));
        assert_eq!(detail.response_body.image_height, Some(180));
        assert!(detail
            .response_body
            .image_data_uri
            .as_deref()
            .unwrap()
            .starts_with("data:image/png;base64,"));

        let exported = store.export_har(None);
        store.clear();
        assert_eq!(store.list(&FlowQuery::default()).total_count, 0);

        let count = store.import_har(&exported).unwrap();
        assert_eq!(count, 1);
        let restored = store.list(&FlowQuery::default());
        assert_eq!(restored.total_count, 1);
        assert_eq!(restored.flows[0].process_name, "HAR Import");
        assert_eq!(restored.flows[0].host, "cdn.example.com");

        let _ = fs::remove_dir_all(&dir);
    }
}
