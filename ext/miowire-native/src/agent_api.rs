//! Localhost HTTP API + Thin Discovery Skill + Request History for MioWire (no MCP).
//!
//! Modeled after `gt_dev_manger`:
//! - Loopback-only HTTP/1.1 binding across dynamic port range `47320..=47329`
//!   (or fixed `MIOWIRE_AI_API_PORT` env override), protected against DNS rebinding
//!   & browser CSRF via strict loopback `Host` and `Origin` checks + `instance_id`.
//! - Capability discovery (`/api/ai/health`, `/api/ai/scope`, `/api/ai/capabilities`,
//!   `/api/ai/capabilities/recommend?intent=...`, `/api/ai/capabilities/{name}`, `/api/ai/dsl`)
//!   plus two-phase `/api/ai/invoke?mode=dryRun` & `/api/ai/invoke`.
//! - Ultra-thin static `SKILL.md` + managed `.miowire-skill` marker in
//!   `%USERPROFILE%\.agents\skills\miowire\` (atomic write, 4 states: `current`,
//!   `outdated`, `not_installed`, `unmanaged`).
//! - 100-entry redacted HTTP call history ring buffer (`ApiHistoryEntry`).

use std::collections::{HashMap, VecDeque};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, mpsc};
use std::thread;
use std::time::Duration;

use nsh_core::prelude::*;
use serde_json::json;

const PORT_RANGE_START: u16 = 47320;
const PORT_RANGE_END: u16 = 47329;
const ENV_PORT_VAR: &str = "MIOWIRE_AI_API_PORT";
const SKILL_MARKER: &str = "miowire managed AI skill v1";
const SKILL_MARKER_FILE: &str = ".miowire-skill";
const HISTORY_CAPACITY: usize = 100;
const MAX_HISTORY_DETAIL_BYTES: usize = 16 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 1024 * 1024;
const DISPATCH_TIMEOUT: Duration = Duration::from_secs(15);
const SOCKET_IO_TIMEOUT: Duration = Duration::from_secs(5);

// ============================================================================
mod capabilities;
mod server;
mod skill;

#[allow(unused_imports)]
use capabilities::*;
#[allow(unused_imports)]
use server::{handle_client, local_http_call_sync, redact_value};
#[allow(unused_imports)]
pub use skill::render_skill_markdown;
#[allow(unused_imports)]
use skill::{
    PersistedConfig, SkillInspection, active_port_range_label, atomic_write_file,
    candidate_ports, candidate_ports_from_override, check_skill_target_safe, home_dir_path,
    inspect_all_skill_targets, inspect_skill_at, install_skill_at, load_persisted_config,
    random_hex, resolve_custom_skill_dir, resolve_target_dir_by_id, save_persisted_config,
    uninstall_skill_at,
};

// Exported NSH Structs & Module API
// ============================================================================

/// Installation status of MioPipe AI Skill for a single AI client directory.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SkillTargetStatus {
    /// Target identifier (`"agents" | "claude" | "codex" | "cursor" | "windsurf" | "gemini"`).
    pub id: String,
    /// Display name of the AI client.
    pub label: String,
    /// Whether this target is the primary recommended universal directory (`~/.agents`).
    pub recommended: bool,
    /// Whether the client's root config directory exists on disk.
    pub detected: bool,
    /// Whether `SKILL.md` exists inside this target directory.
    pub installed: bool,
    /// Whether installed `SKILL.md` matches the built-in template byte-for-byte.
    pub current: bool,
    /// Whether `.miopipe-skill` confirms MioPipe manages this target.
    pub managed: bool,
    /// One of `"current" | "outdated" | "not_installed" | "unmanaged"`.
    pub state: String,
    /// Human-readable status text.
    pub message: String,
    /// Compact tilde-prefixed display path (e.g. `~/.agents/skills/miopipe`).
    pub display_path: String,
    /// Full filesystem directory holding `SKILL.md`.
    pub dir: String,
    /// Full filesystem path to `SKILL.md`.
    pub file: String,
}

/// Current configuration, discovery state, Skill status, and history counters.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AgentApiStatus {
    /// Whether the user has enabled local AI HTTP access.
    pub enabled: bool,
    /// Whether the loopback HTTP listener is actively running right now.
    pub running: bool,
    /// Actual bound TCP port when `running` is true (0 when stopped).
    pub bound_port: u32,
    /// Dynamic candidate port range label (`"47320–47329"` or fixed env port).
    pub port_range: String,
    /// Effective HTTP base origin (`http://127.0.0.1:<port>`).
    pub base_url: String,
    /// Unique per-process 16-char hex instance identifier for service discovery.
    pub instance_id: String,
    /// Whether `SKILL.md` exists in the primary managed Skill directory (`~/.agents`).
    pub skill_installed: bool,
    /// Whether installed `SKILL.md` matches the built-in template byte-for-byte.
    pub skill_current: bool,
    /// Whether the `.miowire-skill` marker confirms MioWire owns the primary directory.
    pub skill_managed: bool,
    /// One of `"current" | "outdated" | "not_installed" | "unmanaged"`.
    pub skill_state: String,
    /// Human-readable Skill installation status description.
    pub skill_message: String,
    /// Directory holding primary `SKILL.md` (`%USERPROFILE%\.agents\skills\miowire`).
    pub skill_dir: String,
    /// Full filesystem path to primary `SKILL.md`.
    pub skill_path: String,
    /// Status across all supported AI client Skill directories (`agents` first as primary).
    pub skill_targets: Vec<SkillTargetStatus>,
    /// Current number of recorded HTTP API call history entries (max 100).
    pub history_count: u32,
    /// Monotonic counter incremented whenever history is added or cleared.
    pub history_seq: u32,
    /// Last startup/bind error message, if any.
    pub last_error: Option<String>,
}

/// Incoming HTTP capability or scope request queued for live TypeScript dispatch.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AgentApiRequest {
    /// Monotonic request ID passed back to `AgentApi.respond`.
    pub id: u32,
    /// Capability name, or `"__scope"` for `GET /api/ai/scope`.
    pub tool: String,
    /// `"execute"` or `"dryRun"`.
    pub mode: String,
    /// Validated JSON object string of arguments (`"{}"` for `__scope`).
    pub args_json: String,
}

/// Result of an enable/disable or Skill install/uninstall action.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AgentApiActionResult {
    /// Whether the operation succeeded.
    pub ok: bool,
    /// Human-readable status or error message.
    pub message: String,
    /// Updated `AgentApiStatus` after the operation.
    pub status: AgentApiStatus,
}

/// Single HTTP call history entry recorded on MioPipe's local AI API.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ApiHistoryEntry {
    /// Unique request ID (`req_...`).
    pub request_id: String,
    /// Epoch milliseconds when the request completed.
    pub timestamp_ms: f64,
    /// HTTP method (`GET`, `POST`, etc.).
    pub method: String,
    /// Normalized route template (e.g. `/api/ai/invoke`, `/api/ai/capabilities/{name}`).
    pub route: String,
    /// Capability name when invoking or inspecting a capability.
    pub capability: Option<String>,
    /// Concise target hint (e.g. `dryRun`, `intent=限速`, pipe/rule/app target).
    pub target: Option<String>,
    /// HTTP response status code (200, 400, 403, 404, 409, ...).
    pub status: u32,
    /// Total elapsed duration in milliseconds.
    pub duration_ms: u32,
    /// Pretty-printed, redacted, truncated (<= 16 KB) request payload summary.
    pub request_detail: String,
    /// Pretty-printed, redacted, truncated (<= 16 KB) response envelope summary.
    pub response_detail: String,
}

/// Native bridge for MioPipe's dynamic-port AI HTTP API, thin Skill manager, and call history.
#[module]
pub struct AgentApi;

#[module]
impl AgentApi {
    /// Returns persisted config + current listener state + Skill state + history counters.
    pub fn get_status() -> AgentApiStatus {
        current_status()
    }

    /// Enables or disables the local AI HTTP server across candidate ports `47320..=47329` (or `MIOWIRE_AI_API_PORT`).
    pub fn set_enabled(enabled: bool, persist: bool) -> AgentApiActionResult {
        set_enabled_internal(enabled, persist)
    }

    /// Starts an ephemeral loopback HTTP server (`127.0.0.1:0`, non-persistent) for isolated tests.
    pub fn start_ephemeral() -> AgentApiActionResult {
        start_ephemeral_internal()
    }

    /// Stops the active HTTP server without modifying persisted config (used by tests).
    pub fn stop_ephemeral() -> AgentApiActionResult {
        set_enabled_internal(false, false)
    }

    /// Renders the static, ultra-thin `SKILL.md` template.
    pub fn render_skill() -> String {
        render_skill_markdown()
    }

    /// Atomically writes `SKILL.md` and `.miowire-skill` into `%USERPROFILE%\.agents\skills\miowire`.
    pub fn install_skill() -> AgentApiActionResult {
        install_skill_internal()
    }

    /// Removes managed `SKILL.md` and `.miowire-skill` from `%USERPROFILE%\.agents\skills\miowire`.
    pub fn uninstall_skill() -> AgentApiActionResult {
        uninstall_skill_internal()
    }

    /// Atomically installs/updates `SKILL.md` into the specified client target (`agents`, `claude`, `codex`, `cursor`, `windsurf`, `gemini`).
    pub fn install_skill_target(target_id: String) -> AgentApiActionResult {
        install_skill_target_internal(&target_id)
    }

    /// Uninstalls managed `SKILL.md` from the specified client target.
    pub fn uninstall_skill_target(target_id: String) -> AgentApiActionResult {
        uninstall_skill_target_internal(&target_id)
    }

    /// Atomically installs/updates `SKILL.md` into a custom directory (creates `<dir>/miowire` unless already named `miowire`).
    pub fn install_skill_to_custom_dir(base_dir: String) -> AgentApiActionResult {
        install_skill_to_custom_dir_internal(&base_dir)
    }

    /// Opens an existing Skill directory in the OS file manager.
    pub fn open_skill_dir(dir_path: String) -> AgentApiActionResult {
        open_skill_dir_internal(&dir_path)
    }

    /// Returns recorded API request history entries ordered newest first (max 100).
    pub fn get_history() -> Vec<ApiHistoryEntry> {
        history_snapshot()
    }

    /// Clears all recorded API request history entries and returns updated status.
    pub fn clear_history() -> AgentApiStatus {
        clear_history_internal();
        current_status()
    }

    /// Waits briefly (up to 400ms) for the next queued request so shutdown never hangs.
    pub async fn next_request() -> Option<AgentApiRequest> {
        blocking(pop_next_request_blocking)
            .await
            .unwrap_or(None)
    }

    /// Delivers the JS execution result (`payload_json`) and HTTP error metadata back to the HTTP handler.
    pub fn respond(
        id: u32,
        ok: bool,
        status_code: u32,
        error_code: String,
        payload_json: String,
    ) {
        respond_internal(id, ok, status_code as u16, error_code, payload_json);
    }

    /// Executes a loopback TCP HTTP/1.1 call against `127.0.0.1:<port>` (used by tests).
    pub async fn local_http_call(
        port: u32,
        method: String,
        path: String,
        body: String,
    ) -> String {
        blocking(move || local_http_call_sync(port as u16, None, &method, &path, &body))
            .await
            .unwrap_or_else(|e| {
                json!({ "status": 500, "request_id": "", "body": { "error": { "code": "internal_error", "message": e.to_string() } } })
                    .to_string()
            })
    }
}


// ============================================================================
// Runtime State, Request Queue, History Ring Buffer & Listener
// ============================================================================

struct ServerHandle {
    bound_port: u16,
    stop_flag: Arc<AtomicBool>,
    join: Option<thread::JoinHandle<()>>,
}

pub(super) struct AgentState {
    initialized: bool,
    enabled: bool,
    instance_id: String,
    last_error: Option<String>,
    server: Option<ServerHandle>,
}

impl Default for AgentState {
    fn default() -> Self {
        Self {
            initialized: false,
            enabled: false,
            instance_id: String::new(),
            last_error: None,
            server: None,
        }
    }
}

pub(super) struct DispatchReply {
    pub(super) ok: bool,
    pub(super) status_code: u16,
    pub(super) error_code: String,
    pub(super) payload_json: String,
}

struct PendingEntry {
    req: AgentApiRequest,
}

struct DispatchHub {
    next_id: u32,
    pending: VecDeque<PendingEntry>,
    waiters: HashMap<u32, mpsc::SyncSender<DispatchReply>>,
}

struct QueueSync {
    hub: Mutex<DispatchHub>,
    cvar: Condvar,
}

struct HistoryRing {
    entries: VecDeque<ApiHistoryEntry>,
    seq: u32,
}

static STATE: OnceLock<Mutex<AgentState>> = OnceLock::new();
static QUEUE: OnceLock<QueueSync> = OnceLock::new();
static HISTORY: OnceLock<Mutex<HistoryRing>> = OnceLock::new();

fn state_lock() -> &'static Mutex<AgentState> {
    STATE.get_or_init(|| Mutex::new(AgentState::default()))
}

fn queue_sync() -> &'static QueueSync {
    QUEUE.get_or_init(|| QueueSync {
        hub: Mutex::new(DispatchHub {
            next_id: 1,
            pending: VecDeque::new(),
            waiters: HashMap::new(),
        }),
        cvar: Condvar::new(),
    })
}

fn history_lock() -> &'static Mutex<HistoryRing> {
    HISTORY.get_or_init(|| {
        Mutex::new(HistoryRing {
            entries: VecDeque::with_capacity(HISTORY_CAPACITY),
            seq: 0,
        })
    })
}

fn ensure_initialized(st: &mut AgentState) {
    if st.initialized {
        return;
    }
    let cfg = load_persisted_config();
    st.enabled = cfg.enabled;
    st.instance_id = random_hex(8);
    st.initialized = true;
}

pub(super) fn current_instance_id() -> String {
    let mut guard = state_lock().lock().unwrap();
    ensure_initialized(&mut guard);
    guard.instance_id.clone()
}

pub(super) fn record_history(entry: ApiHistoryEntry) {
    if let Ok(mut guard) = history_lock().lock() {
        if guard.entries.len() >= HISTORY_CAPACITY {
            guard.entries.pop_front();
        }
        guard.entries.push_back(entry);
        guard.seq = guard.seq.wrapping_add(1);
    }
}

fn history_snapshot() -> Vec<ApiHistoryEntry> {
    history_lock()
        .lock()
        .map(|g| g.entries.iter().rev().cloned().collect())
        .unwrap_or_default()
}

fn clear_history_internal() {
    if let Ok(mut guard) = history_lock().lock() {
        guard.entries.clear();
        guard.seq = guard.seq.wrapping_add(1);
    }
}

fn history_counts() -> (u32, u32) {
    history_lock()
        .lock()
        .map(|g| (g.entries.len() as u32, g.seq))
        .unwrap_or((0, 0))
}

fn build_status(st: &AgentState) -> AgentApiStatus {
    let bound_port = st.server.as_ref().map(|s| s.bound_port).unwrap_or(0);
    let running = st.server.is_some();
    let base_url = if bound_port > 0 {
        format!("http://127.0.0.1:{bound_port}")
    } else {
        format!("http://127.0.0.1:{PORT_RANGE_START}")
    };
    let skill_targets = inspect_all_skill_targets(None);
    let primary = &skill_targets[0];
    let (history_count, history_seq) = history_counts();

    AgentApiStatus {
        enabled: st.enabled,
        running,
        bound_port: bound_port as u32,
        port_range: active_port_range_label(),
        base_url,
        instance_id: st.instance_id.clone(),
        skill_installed: primary.installed,
        skill_current: primary.current,
        skill_managed: primary.managed,
        skill_state: primary.state.clone(),
        skill_message: primary.message.clone(),
        skill_dir: primary.dir.clone(),
        skill_path: primary.file.clone(),
        skill_targets,
        history_count,
        history_seq,
        last_error: st.last_error.clone(),
    }
}

pub(super) fn current_status() -> AgentApiStatus {
    let mut guard = state_lock().lock().unwrap();
    ensure_initialized(&mut guard);
    build_status(&guard)
}

fn stop_server_handle(handle: Option<ServerHandle>) {
    if let Some(mut h) = handle {
        h.stop_flag.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", h.bound_port));
        if let Some(j) = h.join.take() {
            let _ = j.join();
        }
    }
    let qs = queue_sync();
    if let Ok(mut hub) = qs.hub.lock() {
        hub.pending.clear();
        for (_, tx) in hub.waiters.drain() {
            let _ = tx.send(DispatchReply {
                ok: false,
                status_code: 503,
                error_code: "server_stopped".to_owned(),
                payload_json: "本地 AI API 服务已停止".to_owned(),
            });
        }
    }
    qs.cvar.notify_all();
}

fn bind_first_available_port(ports: &[u16]) -> Result<(TcpListener, u16), String> {
    let mut errors = Vec::new();
    for &port in ports {
        match TcpListener::bind(("127.0.0.1", port)) {
            Ok(listener) => {
                let bound = listener.local_addr().map_err(|e| e.to_string())?.port();
                return Ok((listener, bound));
            }
            Err(e) => {
                errors.push(format!("{port}: {e}"));
            }
        }
    }
    Err(format!(
        "候选端口均不可用，无法监听本地回环地址（{}）",
        errors.join("; ")
    ))
}

fn start_server_on_candidates(ports: &[u16]) -> Result<ServerHandle, String> {
    let (listener, bound_port) = bind_first_available_port(ports)?;
    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_clone = Arc::clone(&stop_flag);

    let join = thread::Builder::new()
        .name("miowire-agent-api".to_owned())
        .spawn(move || {
            for stream in listener.incoming() {
                if stop_clone.load(Ordering::SeqCst) {
                    break;
                }
                if let Ok(stream) = stream {
                    if stop_clone.load(Ordering::SeqCst) {
                        let _ = stream.shutdown(Shutdown::Both);
                        break;
                    }
                    thread::spawn(move || handle_client(stream, bound_port));
                }
            }
        })
        .map_err(|e| format!("创建 HTTP 监听线程失败: {e}"))?;

    Ok(ServerHandle {
        bound_port,
        stop_flag,
        join: Some(join),
    })
}

fn start_with_ports(ports: &[u16], enabled: bool, persist: bool) -> AgentApiActionResult {
    let old_handle = {
        let mut guard = state_lock().lock().unwrap();
        ensure_initialized(&mut guard);
        guard.last_error = None;
        guard.enabled = enabled;
        guard.server.take()
    };
    stop_server_handle(old_handle);

    let mut bind_err: Option<String> = None;
    if enabled {
        match start_server_on_candidates(ports) {
            Ok(handle) => {
                let mut guard = state_lock().lock().unwrap();
                guard.server = Some(handle);
                guard.last_error = None;
            }
            Err(err) => {
                let mut guard = state_lock().lock().unwrap();
                guard.enabled = false;
                guard.last_error = Some(err.clone());
                bind_err = Some(err);
            }
        }
    }

    let final_status = current_status();
    if persist && bind_err.is_none() {
        if let Err(e) = save_persisted_config(&PersistedConfig {
            enabled: final_status.enabled,
        }) {
            return AgentApiActionResult {
                ok: false,
                message: e,
                status: final_status,
            };
        }
    }

    if let Some(err) = bind_err {
        AgentApiActionResult {
            ok: false,
            message: err,
            status: final_status,
        }
    } else {
        let msg = if final_status.enabled {
            format!("本地 AI API 已启动于 {}", final_status.base_url)
        } else {
            "本地 AI API 服务已停止".to_owned()
        };
        AgentApiActionResult {
            ok: true,
            message: msg,
            status: final_status,
        }
    }
}

fn set_enabled_internal(enabled: bool, persist: bool) -> AgentApiActionResult {
    let ports = candidate_ports();
    start_with_ports(&ports, enabled, persist)
}

fn start_ephemeral_internal() -> AgentApiActionResult {
    start_with_ports(&[0], true, false)
}

fn install_skill_internal() -> AgentApiActionResult {
    install_skill_target_internal("agents")
}

fn uninstall_skill_internal() -> AgentApiActionResult {
    uninstall_skill_target_internal("agents")
}

fn install_skill_target_internal(target_id: &str) -> AgentApiActionResult {
    match resolve_target_dir_by_id(target_id, None).and_then(|(spec, dir)| {
        let skill = install_skill_at(&dir)?;
        Ok((spec.label, skill))
    }) {
        Ok((label, skill)) => AgentApiActionResult {
            ok: true,
            message: format!("{label}: {}（{}）", skill.message, skill.file.display()),
            status: current_status(),
        },
        Err(e) => AgentApiActionResult {
            ok: false,
            message: e,
            status: current_status(),
        },
    }
}

fn uninstall_skill_target_internal(target_id: &str) -> AgentApiActionResult {
    match resolve_target_dir_by_id(target_id, None).and_then(|(spec, dir)| {
        let _ = uninstall_skill_at(&dir)?;
        Ok(spec.label)
    }) {
        Ok(label) => AgentApiActionResult {
            ok: true,
            message: format!("已从 {label} 卸载 MioWire Skill"),
            status: current_status(),
        },
        Err(e) => AgentApiActionResult {
            ok: false,
            message: e,
            status: current_status(),
        },
    }
}

fn install_skill_to_custom_dir_at(base_dir: &str) -> Result<SkillInspection, String> {
    let target_dir = resolve_custom_skill_dir(base_dir)?;
    install_skill_at(&target_dir)
}

fn install_skill_to_custom_dir_internal(base_dir: &str) -> AgentApiActionResult {
    match install_skill_to_custom_dir_at(base_dir) {
        Ok(skill) => AgentApiActionResult {
            ok: true,
            message: format!("{}（{}）", skill.message, skill.file.display()),
            status: current_status(),
        },
        Err(e) => AgentApiActionResult {
            ok: false,
            message: e,
            status: current_status(),
        },
    }
}

fn open_skill_dir_internal(dir_path: &str) -> AgentApiActionResult {
    let trimmed = dir_path.trim();
    let path = Path::new(trimmed);
    if trimmed.is_empty() || !path.is_dir() {
        return AgentApiActionResult {
            ok: false,
            message: format!("Skill 目录不存在: {trimmed}"),
            status: current_status(),
        };
    }

    #[cfg(windows)]
    let spawn_res = std::process::Command::new("explorer.exe").arg(path).spawn();
    #[cfg(target_os = "macos")]
    let spawn_res = std::process::Command::new("open").arg(path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let spawn_res = std::process::Command::new("xdg-open").arg(path).spawn();

    match spawn_res {
        Ok(_) => AgentApiActionResult {
            ok: true,
            message: format!("已打开目录: {}", path.display()),
            status: current_status(),
        },
        Err(e) => AgentApiActionResult {
            ok: false,
            message: format!("无法打开目录: {e}"),
            status: current_status(),
        },
    }
}

fn pop_next_request_blocking() -> Option<AgentApiRequest> {
    let qs = queue_sync();
    let mut guard = qs.hub.lock().ok()?;
    if let Some(entry) = guard.pending.pop_front() {
        return Some(entry.req);
    }
    let (mut guard_after, _) = qs
        .cvar
        .wait_timeout(guard, Duration::from_millis(400))
        .ok()?;
    guard_after.pending.pop_front().map(|e| e.req)
}

fn respond_internal(
    id: u32,
    ok: bool,
    status_code: u16,
    error_code: String,
    payload_json: String,
) {
    let qs = queue_sync();
    let tx_opt = qs.hub.lock().ok().and_then(|mut hub| hub.waiters.remove(&id));
    if let Some(tx) = tx_opt {
        let _ = tx.send(DispatchReply {
            ok,
            status_code,
            error_code,
            payload_json,
        });
    }
}

pub(super) fn enqueue_and_wait(tool: String, mode: String, args_json: String) -> DispatchReply {
    let qs = queue_sync();
    let (tx, rx) = mpsc::sync_channel::<DispatchReply>(1);
    let id = {
        let mut hub = match qs.hub.lock() {
            Ok(h) => h,
            Err(_) => {
                return DispatchReply {
                    ok: false,
                    status_code: 500,
                    error_code: "internal_error".to_owned(),
                    payload_json: "内部调度队列锁定失败".to_owned(),
                };
            }
        };
        let id = hub.next_id;
        hub.next_id = hub.next_id.wrapping_add(1).max(1);
        hub.waiters.insert(id, tx);
        hub.pending.push_back(PendingEntry {
            req: AgentApiRequest {
                id,
                tool,
                mode,
                args_json,
            },
        });
        id
    };
    qs.cvar.notify_all();

    match rx.recv_timeout(DISPATCH_TIMEOUT) {
        Ok(res) => res,
        Err(_) => {
            if let Ok(mut hub) = qs.hub.lock() {
                hub.waiters.remove(&id);
            }
            DispatchReply {
                ok: false,
                status_code: 503,
                error_code: "ui_unavailable".to_owned(),
                payload_json: "MioWire UI 调度器响应超时（15s）".to_owned(),
            }
        }
    }
}


// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use serde_json::Value;

    use super::*;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("miowire_{tag}_{}", random_hex(6)));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn dynamic_port_range_skips_occupied_port() {
        assert_eq!(
            candidate_ports_from_override(None),
            (47320..=47329).collect::<Vec<u16>>()
        );
        assert_eq!(candidate_ports_from_override(Some("48100")), vec![48100]);
        // Out-of-range env value falls back to default candidate range
        assert_eq!(
            candidate_ports_from_override(Some("80")),
            (47320..=47329).collect::<Vec<u16>>()
        );

        let occupied = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let occupied_port = occupied.local_addr().unwrap().port();
        let (fallback, fallback_port) = bind_first_available_port(&[occupied_port, 0]).unwrap();
        assert_ne!(fallback_port, occupied_port);
        assert!(fallback_port > 0);
        drop(fallback);
        drop(occupied);
    }

    #[test]
    fn api_discovery_recommend_dryrun_invoke_and_history_roundtrip() {
        clear_history_internal();
        let cfg = start_ephemeral_internal();
        assert!(cfg.ok, "expected ephemeral start ok: {}", cfg.message);
        let port = cfg.status.bound_port as u16;
        let inst = cfg.status.instance_id.clone();
        assert!(port > 0);
        assert_eq!(inst.len(), 16);

        // 1. Reject non-loopback Host (DNS rebinding protection)
        let bad_host =
            local_http_call_sync(port, Some("evil.example:8080"), "GET", "/api/ai/health", "");
        let bad_v: Value = serde_json::from_str(&bad_host).unwrap();
        assert_eq!(bad_v["status"], 403);
        assert_eq!(bad_v["body"]["ok"], false);
        assert_eq!(bad_v["body"]["error"]["code"], "forbidden_host");

        // 2. GET /api/ai/health -> ok envelope with service + api_version + instance_id
        let health_raw = local_http_call_sync(port, None, "GET", "/api/ai/health", "");
        let health_v: Value = serde_json::from_str(&health_raw).unwrap();
        assert_eq!(health_v["status"], 200);
        assert_eq!(health_v["body"]["ok"], true);
        assert_eq!(health_v["body"]["data"]["service"], "miowire");
        assert_eq!(health_v["body"]["data"]["api_version"], "1");
        assert_eq!(health_v["body"]["data"]["instance_id"], inst);

        // 3. GET /api/ai/capabilities & recommend?intent=%E9%99%90%E9%80%9F (Chinese UTF-8)
        let caps_raw = local_http_call_sync(port, None, "GET", "/api/ai/capabilities", "");
        let caps_v: Value = serde_json::from_str(&caps_raw).unwrap();
        assert_eq!(caps_v["status"], 200);
        let caps_arr = caps_v["body"]["data"]["capabilities"].as_array().unwrap();
        assert_eq!(caps_arr.len(), 44);

        for (intent, expected_a, expected_b) in [
            ("%E9%87%8D%E5%86%99", "manage_capture_scripts", "validate_js_script"),
            ("%E7%8E%AF%E5%A2%83", "manage_api_environment", "save_api_request"),
        ] {
            let rec_raw = local_http_call_sync(
                port,
                None,
                "GET",
                &format!("/api/ai/capabilities/recommend?intent={intent}"),
                "",
            );
            let rec_v: Value = serde_json::from_str(&rec_raw).unwrap();
            assert_eq!(rec_v["status"], 200);
            let rec_arr = rec_v["body"]["data"]["capabilities"].as_array().unwrap();
            assert!(
                rec_arr.iter().any(|c| c["name"] == expected_a || c["name"] == expected_b),
                "intent={intent} missing {expected_a}/{expected_b}"
            );
        }

        let api_rec_raw = local_http_call_sync(
            port,
            None,
            "GET",
            "/api/ai/capabilities/recommend?intent=%E6%8E%A5%E5%8F%A3",
            "",
        );
        let api_rec_v: Value = serde_json::from_str(&api_rec_raw).unwrap();
        assert_eq!(api_rec_v["status"], 200);
        let api_rec_arr = api_rec_v["body"]["data"]["capabilities"].as_array().unwrap();
        assert!(
            api_rec_arr
                .iter()
                .any(|c| c["name"] == "run_api_request" || c["name"] == "list_api_collections")
        );

        let cap_rec_raw = local_http_call_sync(
            port,
            None,
            "GET",
            "/api/ai/capabilities/recommend?intent=%E6%8A%93%E5%8C%85",
            "",
        );
        let cap_rec_v: Value = serde_json::from_str(&cap_rec_raw).unwrap();
        assert_eq!(cap_rec_v["status"], 200);
        let cap_rec_arr = cap_rec_v["body"]["data"]["capabilities"].as_array().unwrap();
        assert!(
            cap_rec_arr
                .iter()
                .any(|c| c["name"] == "list_capture_flows" || c["name"] == "get_capture_status")
        );

        let flow_detail_cap_raw = local_http_call_sync(
            port,
            None,
            "GET",
            "/api/ai/capabilities/get_capture_flow_detail",
            "",
        );
        let flow_detail_cap_v: Value = serde_json::from_str(&flow_detail_cap_raw).unwrap();
        assert_eq!(flow_detail_cap_v["status"], 200);

        let redacted_header = redact_value(&json!({
            "requestHeaders": [
                { "name": "Authorization", "value": "Bearer super_secret_123" },
                { "name": "Accept", "value": "application/json" }
            ],
            "requestCookies": [
                { "name": "sid", "value": "cookie_val_999" }
            ]
        }));
        assert_eq!(redacted_header["requestHeaders"][0]["value"], "***");
        assert_eq!(redacted_header["requestHeaders"][1]["value"], "application/json");
        assert_eq!(redacted_header["requestCookies"][0]["value"], "***");

        let rec_raw = local_http_call_sync(
            port,
            None,
            "GET",
            "/api/ai/capabilities/recommend?intent=%E9%99%90%E9%80%9F",
            "",
        );
        let rec_v: Value = serde_json::from_str(&rec_raw).unwrap();
        assert_eq!(rec_v["status"], 200);
        assert_eq!(rec_v["body"]["data"]["intent"], "限速");
        let rec_caps = rec_v["body"]["data"]["capabilities"].as_array().unwrap();
        assert!(!rec_caps.is_empty());
        assert!(
            rec_caps
                .iter()
                .any(|c| c["name"] == "create_pipe" || c["name"] == "add_app")
        );

        // 4. GET /api/ai/capabilities/create_rule includes Wirefilter dsl_reference + GET /api/ai/dsl
        let rule_cap_raw =
            local_http_call_sync(port, None, "GET", "/api/ai/capabilities/create_rule", "");
        let rule_cap_v: Value = serde_json::from_str(&rule_cap_raw).unwrap();
        assert_eq!(rule_cap_v["status"], 200);
        assert!(rule_cap_v["body"]["data"]["dsl_reference"]["fields"].is_array());

        let unknown_raw =
            local_http_call_sync(port, None, "GET", "/api/ai/capabilities/no_such_cap", "");
        let unknown_v: Value = serde_json::from_str(&unknown_raw).unwrap();
        assert_eq!(unknown_v["status"], 404);
        assert_eq!(unknown_v["body"]["error"]["code"], "capability_not_found");

        // 5. instance_id mismatch -> 409 conflict
        let mismatch_raw = local_http_call_sync(
            port,
            None,
            "POST",
            "/api/ai/invoke",
            r#"{"instance_id":"0000000000000000","capability":"list_pipes","arguments":{}}"#,
        );
        let mismatch_v: Value = serde_json::from_str(&mismatch_raw).unwrap();
        assert_eq!(mismatch_v["status"], 409);
        assert_eq!(mismatch_v["body"]["error"]["code"], "instance_mismatch");

        // 6. POST /api/ai/invoke?mode=dryRun + execute roundtrip via responder thread
        let dry_thread = thread::spawn(move || {
            for _ in 0..20 {
                if let Some(req) = pop_next_request_blocking() {
                    assert_eq!(req.tool, "create_pipe");
                    assert_eq!(req.mode, "dryRun");
                    respond_internal(
                        req.id,
                        true,
                        200,
                        String::new(),
                        json!({ "valid": true, "would_change": ["新建管道 Test"] }).to_string(),
                    );
                    return true;
                }
            }
            false
        });
        let dry_raw = local_http_call_sync(
            port,
            None,
            "POST",
            "/api/ai/invoke?mode=dryRun",
            &json!({
                "instance_id": inst,
                "capability": "create_pipe",
                "arguments": { "name": "Test", "down_mbps": 2 }
            })
            .to_string(),
        );
        assert!(dry_thread.join().unwrap());
        let dry_v: Value = serde_json::from_str(&dry_raw).unwrap();
        assert_eq!(dry_v["status"], 200);
        assert_eq!(dry_v["body"]["data"]["valid"], true);

        let exec_thread = thread::spawn(move || {
            for _ in 0..20 {
                if let Some(req) = pop_next_request_blocking() {
                    assert_eq!(req.tool, "create_pipe");
                    assert_eq!(req.mode, "execute");
                    respond_internal(
                        req.id,
                        true,
                        200,
                        String::new(),
                        json!({ "id": "pipe-1", "name": "Test" }).to_string(),
                    );
                    return true;
                }
            }
            false
        });
        let exec_raw = local_http_call_sync(
            port,
            None,
            "POST",
            "/api/ai/invoke",
            &json!({
                "instance_id": inst,
                "capability": "create_pipe",
                "arguments": { "name": "Test", "down_mbps": 2, "secret": "should_redact" }
            })
            .to_string(),
        );
        assert!(exec_thread.join().unwrap());
        let exec_v: Value = serde_json::from_str(&exec_raw).unwrap();
        assert_eq!(exec_v["status"], 200);
        assert_eq!(exec_v["body"]["data"]["name"], "Test");

        // 7. History ring buffer captures newest first and redacts secrets
        let hist = history_snapshot();
        assert!(hist.len() >= 7);
        assert_eq!(hist[0].route, "/api/ai/invoke");
        assert_eq!(hist[0].capability.as_deref(), Some("create_pipe"));
        assert!(hist[0].request_detail.contains("\"secret\": \"***\""));
        assert!(!hist[0].request_detail.contains("should_redact"));

        // 8. SKILL.md is thin, static, mentions port range + health discovery, and has no hardcoded port or Bearer
        let skill_md = render_skill_markdown();
        assert!(skill_md.lines().count() < 100);
        assert!(skill_md.contains("47320–47329"));
        assert!(skill_md.contains("/api/ai/health"));
        assert!(skill_md.contains("网络抓包"));
        assert!(skill_md.contains("接口调试"));
        assert!(!skill_md.contains("Authorization: Bearer"));

        let stopped = set_enabled_internal(false, false);
        assert!(stopped.ok);
        assert!(!stopped.status.running);
        clear_history_internal();
    }

    #[test]
    fn managed_skill_install_inspect_and_uninstall_in_temp_dir() {
        let dir = temp_test_dir("skill");

        let s0 = inspect_skill_at(&dir);
        assert_eq!(s0.state, "not_installed");
        assert!(!s0.installed);

        let s1 = install_skill_at(&dir).unwrap();
        assert_eq!(s1.state, "current");
        assert!(s1.installed && s1.current && s1.managed);

        // Simulate older managed version -> "outdated" and clean upgrade
        fs::write(dir.join("SKILL.md"), "# older managed skill").unwrap();
        let s2 = inspect_skill_at(&dir);
        assert_eq!(s2.state, "outdated");
        let s3 = install_skill_at(&dir).unwrap();
        assert_eq!(s3.state, "current");

        // Remove marker & customize SKILL.md -> "unmanaged", install/uninstall must refuse
        fs::remove_file(dir.join(SKILL_MARKER_FILE)).unwrap();
        fs::write(dir.join("SKILL.md"), "# user custom skill").unwrap();
        let s4 = inspect_skill_at(&dir);
        assert_eq!(s4.state, "unmanaged");
        assert!(install_skill_at(&dir).is_err());
        assert!(uninstall_skill_at(&dir).is_err());

        // Restore marker and verify clean uninstall removes dir when empty
        fs::write(dir.join(SKILL_MARKER_FILE), SKILL_MARKER).unwrap();
        let s5 = uninstall_skill_at(&dir).unwrap();
        assert_eq!(s5.state, "not_installed");
        assert!(!dir.exists());
    }

    #[test]
    fn multi_client_skill_targets_list_agents_first_and_install_custom_dir() {
        let home = temp_test_dir("multi-skill-home");
        fs::create_dir_all(home.join(".claude")).unwrap();

        let targets = inspect_all_skill_targets(Some(&home));
        assert_eq!(targets.len(), 6);
        assert_eq!(targets[0].id, "agents");
        assert!(targets[0].recommended);

        let claude = targets.iter().find(|t| t.id == "claude").unwrap();
        assert!(claude.detected);
        assert!(!claude.installed);

        let cursor = targets.iter().find(|t| t.id == "cursor").unwrap();
        assert!(!cursor.detected);

        let (_, agents_dir) = resolve_target_dir_by_id("agents", Some(&home)).unwrap();
        install_skill_at(&agents_dir).unwrap();
        let targets_after = inspect_all_skill_targets(Some(&home));
        assert_eq!(targets_after[0].state, "current");
        assert!(targets_after[0].installed && targets_after[0].managed);

        // Custom folder appends /miowire unless folder itself is named miowire
        let custom_root = temp_test_dir("custom-skill-root");
        let custom_sub = install_skill_to_custom_dir_at(&custom_root.to_string_lossy()).unwrap();
        assert_eq!(custom_sub.dir, custom_root.join("miowire"));
        assert!(custom_sub.dir.join("SKILL.md").exists());

        let direct_miowire = custom_root.join("direct").join("miowire");
        fs::create_dir_all(&direct_miowire).unwrap();
        let custom_direct =
            install_skill_to_custom_dir_at(&direct_miowire.to_string_lossy()).unwrap();
        assert_eq!(custom_direct.dir, direct_miowire);
        assert!(direct_miowire.join("SKILL.md").exists());

        // Unmanaged custom SKILL.md conflict must be preserved untouched
        let conflict_dir = temp_test_dir("custom-skill-conflict");
        let conflict_target = conflict_dir.join("miowire");
        fs::create_dir_all(&conflict_target).unwrap();
        fs::write(conflict_target.join("SKILL.md"), "# custom unmanaged").unwrap();
        assert!(install_skill_to_custom_dir_at(&conflict_dir.to_string_lossy()).is_err());

        let _ = fs::remove_dir_all(&home);
        let _ = fs::remove_dir_all(&custom_root);
        let _ = fs::remove_dir_all(&conflict_dir);
    }
}
