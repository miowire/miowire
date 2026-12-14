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

use crate::ws_sse::{SseEventRecord, WsFrameRecord};

pub const INLINE_BODY_LIMIT: usize = 64 * 1024;
pub const MAX_SPOOL_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_TEXT_PREVIEW_BYTES: usize = 512 * 1024;

pub fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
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
    pub text: String,
    pub pretty_json: Option<String>,
    pub hex_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDetail {
    pub summary: FlowSummary,
    pub request_headers: Vec<HeaderEntry>,
    pub response_headers: Vec<HeaderEntry>,
    pub request_body: BodyPayloadView,
    pub response_body: BodyPayloadView,
    pub ws_frames: Vec<WsFrameRecord>,
    pub sse_events: Vec<SseEventRecord>,
    pub timing: FlowTiming,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FlowQuery {
    pub search: String,
    pub category: String, // "all" | "json" | "ws" | "sse" | "error"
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

    pub fn begin_flow(&self, mut summary: FlowSummary, req_headers: Vec<HeaderEntry>, req_body: &[u8]) -> Option<u64> {
        if !self.is_recording() {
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
        domains.truncate(40);

        let mut processes: Vec<FacetCount> = proc_map
            .into_iter()
            .map(|(name, count)| FacetCount { name, count })
            .collect();
        processes.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
        processes.truncate(40);

        let search_lc = q.search.trim().to_ascii_lowercase();
        let host_lc = q.host.trim().to_ascii_lowercase();
        let proc_lc = q.process.trim().to_ascii_lowercase();
        let cat = q.category.trim().to_ascii_lowercase();
        let limit = q.limit.unwrap_or(500).clamp(1, 2000);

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
            if !search_lc.is_empty() && !matches_search(s, &search_lc) {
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

        let req_view = build_body_view(
            &req_raw,
            flow.request_spool.byte_len().max(flow.summary.req_bytes),
            req_trunc,
            &req_enc,
            header_value(&flow.request_headers, "content-type"),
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
            request_body: req_view,
            response_body: resp_view,
            ws_frames: flow.ws_frames.clone(),
            sse_events: flow.sse_events.clone(),
            timing: flow.timing.clone(),
        })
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
}

impl Drop for CaptureStore {
    fn drop(&mut self) {
        self.clear();
        let _ = fs::remove_dir_all(&self.spool_dir);
    }
}

fn matches_category(s: &FlowSummary, cat: &str) -> bool {
    match cat {
        "" | "all" => true,
        "json" => s.content_type.to_ascii_lowercase().contains("json"),
        "ws" => s.protocol.eq_ignore_ascii_case("WS"),
        "sse" => s.protocol.eq_ignore_ascii_case("SSE"),
        "error" => s.status >= 400 || s.state == "error",
        _ => true,
    }
}

fn matches_search(s: &FlowSummary, needle: &str) -> bool {
    s.url.to_ascii_lowercase().contains(needle)
        || s.host.to_ascii_lowercase().contains(needle)
        || s.path.to_ascii_lowercase().contains(needle)
        || s.method.to_ascii_lowercase().contains(needle)
        || s.process_name.to_ascii_lowercase().contains(needle)
        || s.protocol.to_ascii_lowercase().contains(needle)
        || s.status.to_string().contains(needle)
        || s.content_type.to_ascii_lowercase().contains(needle)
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

fn build_body_view(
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
            text: String::new(),
            pretty_json: None,
            hex_preview: String::new(),
        };
    }

    let decoded = decode_content_encoding(raw, encoding);
    let is_binary = is_likely_binary(&decoded, content_type);
    let truncated = truncated_spool || decoded.len() > MAX_TEXT_PREVIEW_BYTES;
    let slice = &decoded[..decoded.len().min(MAX_TEXT_PREVIEW_BYTES)];
    let hex_preview = format_hex_preview(&decoded, 1024);

    if is_binary {
        return BodyPayloadView {
            size_bytes,
            truncated,
            is_binary: true,
            content_encoding: encoding.to_owned(),
            text: format!("[Binary payload · {} bytes]", size_bytes),
            pretty_json: None,
            hex_preview,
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
        text,
        pretty_json,
        hex_preview,
    }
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
