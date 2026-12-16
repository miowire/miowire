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
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, mpsc};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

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
// Identifiers, Config & Candidate Ports
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedConfig {
    enabled: bool,
}

fn random_hex(bytes_len: usize) -> String {
    let mut raw = vec![0u8; bytes_len];
    if getrandom::fill(&mut raw).is_err() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(1);
        let mut x = now as u64 ^ 0x9e37_79b9_7f4a_7c15;
        for b in &mut raw {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            *b = (x & 0xff) as u8;
        }
    }
    let mut out = String::with_capacity(bytes_len * 2);
    for b in raw {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn candidate_ports_from_override(env_val: Option<&str>) -> Vec<u16> {
    if let Some(raw) = env_val {
        if let Ok(port) = raw.trim().parse::<u16>() {
            if port >= 1024 {
                return vec![port];
            }
        }
    }
    (PORT_RANGE_START..=PORT_RANGE_END).collect()
}

fn candidate_ports() -> Vec<u16> {
    let env_val = std::env::var(ENV_PORT_VAR).ok();
    candidate_ports_from_override(env_val.as_deref())
}

fn active_port_range_label() -> String {
    let ports = candidate_ports();
    if ports.len() == 1 {
        format!("固定端口 {}（{}）", ports[0], ENV_PORT_VAR)
    } else {
        format!("{PORT_RANGE_START}–{PORT_RANGE_END}")
    }
}

fn config_file_path() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata).join("MioWire").join("agent_api.json");
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(".miowire").join("agent_api.json");
        }
    }
    PathBuf::from("agent_api.json")
}

fn home_dir_path() -> Option<PathBuf> {
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        if !home.trim().is_empty() {
            return Some(PathBuf::from(home));
        }
    }
    None
}

struct SkillTargetSpec {
    id: &'static str,
    label: &'static str,
    recommended: bool,
    detect_rel: &'static [&'static str],
    skill_rel: &'static [&'static str],
    display_path: &'static str,
}

fn skill_target_specs() -> &'static [SkillTargetSpec] {
    &[
        SkillTargetSpec {
            id: "agents",
            label: "Universal Agents (~/.agents)",
            recommended: true,
            detect_rel: &[".agents"],
            skill_rel: &[".agents", "skills", "miowire"],
            display_path: "~/.agents/skills/miowire",
        },
        SkillTargetSpec {
            id: "claude",
            label: "Claude Code",
            recommended: false,
            detect_rel: &[".claude"],
            skill_rel: &[".claude", "skills", "miowire"],
            display_path: "~/.claude/skills/miowire",
        },
        SkillTargetSpec {
            id: "codex",
            label: "OpenAI Codex",
            recommended: false,
            detect_rel: &[".codex"],
            skill_rel: &[".codex", "skills", "miowire"],
            display_path: "~/.codex/skills/miowire",
        },
        SkillTargetSpec {
            id: "cursor",
            label: "Cursor",
            recommended: false,
            detect_rel: &[".cursor"],
            skill_rel: &[".cursor", "skills", "miowire"],
            display_path: "~/.cursor/skills/miowire",
        },
        SkillTargetSpec {
            id: "windsurf",
            label: "Windsurf",
            recommended: false,
            detect_rel: &[".codeium", "windsurf"],
            skill_rel: &[".codeium", "windsurf", "skills", "miowire"],
            display_path: "~/.codeium/windsurf/skills/miowire",
        },
        SkillTargetSpec {
            id: "gemini",
            label: "Gemini CLI / Antigravity",
            recommended: false,
            detect_rel: &[".gemini"],
            skill_rel: &[".gemini", "skills", "miowire"],
            display_path: "~/.gemini/skills/miowire",
        },
    ]
}

fn join_rel(base: &Path, parts: &[&str]) -> PathBuf {
    let mut p = base.to_path_buf();
    for seg in parts {
        p.push(seg);
    }
    p
}

fn inspect_all_skill_targets(home_override: Option<&Path>) -> Vec<SkillTargetStatus> {
    let base = home_override
        .map(Path::to_path_buf)
        .or_else(home_dir_path);

    skill_target_specs()
        .iter()
        .map(|spec| {
            let (detect_dir, dir) = match &base {
                Some(h) => (join_rel(h, spec.detect_rel), join_rel(h, spec.skill_rel)),
                None => (join_rel(Path::new("."), spec.detect_rel), join_rel(Path::new("."), spec.skill_rel)),
            };
            let detected = detect_dir.exists();
            let insp = inspect_skill_at(&dir);
            SkillTargetStatus {
                id: spec.id.to_owned(),
                label: spec.label.to_owned(),
                recommended: spec.recommended,
                detected,
                installed: insp.installed,
                current: insp.current,
                managed: insp.managed,
                state: insp.state.to_owned(),
                message: insp.message,
                display_path: spec.display_path.to_owned(),
                dir: insp.dir.to_string_lossy().into_owned(),
                file: insp.file.to_string_lossy().into_owned(),
            }
        })
        .collect()
}

fn resolve_target_dir_by_id(target_id: &str, home_override: Option<&Path>) -> Result<(&'static SkillTargetSpec, PathBuf), String> {
    let spec = skill_target_specs()
        .iter()
        .find(|s| s.id == target_id)
        .ok_or_else(|| format!("未知 Skill 目标: {target_id}"))?;
    let base = home_override
        .map(Path::to_path_buf)
        .or_else(home_dir_path)
        .unwrap_or_else(|| PathBuf::from("."));
    Ok((spec, join_rel(&base, spec.skill_rel)))
}

fn resolve_custom_skill_dir(base_dir: &str) -> Result<PathBuf, String> {
    let trimmed = base_dir.trim();
    if trimmed.is_empty() {
        return Err("自定义安装目录不能为空".to_owned());
    }
    let raw = PathBuf::from(trimmed);
    let already_miowire = raw
        .file_name()
        .and_then(|s| s.to_str())
        .map(|name| name.eq_ignore_ascii_case("miowire"))
        .unwrap_or(false);
    Ok(if already_miowire { raw } else { raw.join("miowire") })
}

fn load_persisted_config() -> PersistedConfig {
    let path = config_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<PersistedConfig>(&raw) {
            return cfg;
        }
    }
    PersistedConfig { enabled: false }
}

fn save_persisted_config(cfg: &PersistedConfig) -> Result<(), String> {
    let path = config_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| format!("保存配置失败: {e}"))
}

// ============================================================================
// Managed Skill Inspection & Atomic Install/Uninstall (4 States)
// ============================================================================

#[derive(Debug, Clone, PartialEq)]
struct SkillInspection {
    installed: bool,
    current: bool,
    managed: bool,
    state: &'static str,
    message: String,
    dir: PathBuf,
    file: PathBuf,
}

fn is_reparse_point(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return true;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
                return (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
            }
            #[cfg(not(windows))]
            false
        }
        Err(_) => false,
    }
}

fn check_skill_target_safe(dir: &Path) -> Result<(), String> {
    if dir.exists() && is_reparse_point(dir) {
        return Err("Skill 目录是符号链接或重解析点，出于安全未修改。".to_owned());
    }
    for name in ["SKILL.md", SKILL_MARKER_FILE] {
        let p = dir.join(name);
        if p.exists() && is_reparse_point(&p) {
            return Err("Skill 文件是符号链接或重解析点，出于安全未修改。".to_owned());
        }
    }
    Ok(())
}

fn inspect_skill_at(dir: &Path) -> SkillInspection {
    let file = dir.join("SKILL.md");
    let marker = dir.join(SKILL_MARKER_FILE);
    let expected_content = render_skill_markdown();

    let installed = file.exists();
    let current = installed
        && fs::read_to_string(&file)
            .map(|c| c == expected_content)
            .unwrap_or(false);
    let managed = marker.exists()
        && fs::read_to_string(&marker)
            .map(|m| m.trim() == SKILL_MARKER)
            .unwrap_or(false);

    let (state, message) = if !installed {
        ("not_installed", "Skill 尚未安装".to_owned())
    } else if current {
        ("current", "Skill 已安装，版本与当前程序一致".to_owned())
    } else if managed {
        ("outdated", "Skill 已安装，可更新至当前版本".to_owned())
    } else {
        (
            "unmanaged",
            "检测到同名 Skill 但并非由 MioWire 管理（未覆盖）".to_owned(),
        )
    };

    SkillInspection {
        installed,
        current,
        managed,
        state,
        message,
        dir: dir.to_path_buf(),
        file,
    }
}

fn atomic_write_file(dest: &Path, content: &str) -> Result<(), String> {
    let suffix = random_hex(6);
    let file_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("skill");
    let tmp = dest.with_file_name(format!(".{file_name}.{suffix}.tmp"));
    fs::write(&tmp, content).map_err(|e| format!("写入临时文件失败: {e}"))?;
    if let Err(e) = fs::rename(&tmp, dest) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入 {} 失败: {e}", dest.display()));
    }
    Ok(())
}

fn install_skill_at(dir: &Path) -> Result<SkillInspection, String> {
    check_skill_target_safe(dir)?;
    let state = inspect_skill_at(dir);
    if state.installed && !state.managed && !state.current {
        return Err(
            "同名 Skill 已存在且内容不同、未由 MioWire 管理；请先备份或移走该目录。".to_owned(),
        );
    }
    fs::create_dir_all(dir).map_err(|e| format!("创建 Skill 目录失败: {e}"))?;
    let content = render_skill_markdown();
    atomic_write_file(&dir.join("SKILL.md"), &content)?;
    atomic_write_file(&dir.join(SKILL_MARKER_FILE), SKILL_MARKER)?;
    Ok(inspect_skill_at(dir))
}

fn uninstall_skill_at(dir: &Path) -> Result<SkillInspection, String> {
    check_skill_target_safe(dir)?;
    let state = inspect_skill_at(dir);
    if state.installed && !state.managed && !state.current {
        return Err("同名 Skill 未由 MioWire 管理，已拒绝删除。".to_owned());
    }
    let file = dir.join("SKILL.md");
    if file.exists() {
        fs::remove_file(&file).map_err(|e| format!("移除 SKILL.md 失败: {e}"))?;
    }
    let marker = dir.join(SKILL_MARKER_FILE);
    if marker.exists() {
        fs::remove_file(&marker).map_err(|e| format!("移除 Skill 标记文件失败: {e}"))?;
    }
    if dir.exists() {
        let is_empty = fs::read_dir(dir)
            .map(|mut entries| entries.next().is_none())
            .unwrap_or(false);
        if is_empty {
            let _ = fs::remove_dir(dir);
        }
    }
    Ok(inspect_skill_at(dir))
}

// ============================================================================
// Runtime State, Request Queue, History Ring Buffer & Listener
// ============================================================================

struct ServerHandle {
    bound_port: u16,
    stop_flag: Arc<AtomicBool>,
    join: Option<thread::JoinHandle<()>>,
}

struct AgentState {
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

struct DispatchReply {
    ok: bool,
    status_code: u16,
    error_code: String,
    payload_json: String,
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

fn current_instance_id() -> String {
    let mut guard = state_lock().lock().unwrap();
    ensure_initialized(&mut guard);
    guard.instance_id.clone()
}

fn record_history(entry: ApiHistoryEntry) {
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

fn current_status() -> AgentApiStatus {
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

fn enqueue_and_wait(tool: String, mode: String, args_json: String) -> DispatchReply {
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
// Security, Percent Decoding, History Redaction & Envelope Formatting
// ============================================================================

fn extract_host_name(authority: &str) -> &str {
    let trimmed = authority.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some((v6, _)) = rest.split_once(']') {
            return v6;
        }
        return trimmed;
    }
    trimmed.split_once(':').map(|(h, _)| h).unwrap_or(trimmed)
}

fn is_loopback_authority(authority: &str) -> bool {
    let host = extract_host_name(authority).to_ascii_lowercase();
    matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1")
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
        return false;
    }
    let Some((_, rest)) = trimmed.split_once("://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or("");
    is_loopback_authority(authority)
}

fn percent_decode(input: &str, query_plus: bool) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if query_plus && b == b'+' {
            out.push(b' ');
            i += 1;
        } else if b == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
            out.push(b);
            i += 1;
        } else {
            out.push(b);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        map.insert(percent_decode(k, true), percent_decode(v, true));
    }
    map
}

fn is_sensitive_key(key: &str) -> bool {
    const PARTS: &[&str] = &[
        "password",
        "passwd",
        "secret",
        "private_key",
        "privatekey",
        "passphrase",
        "token",
        "credential",
        "authorization",
        "api_key",
        "apikey",
        "api-key",
        "cookie",
        "set-cookie",
        "x-csrf-token",
        "x-xsrf-token",
        "admin_key",
        "adminkey",
    ];
    let lower = key.to_ascii_lowercase();
    if lower == "key" {
        return true;
    }
    PARTS.iter().any(|p| lower.contains(p))
}

fn redact_value(val: &Value) -> Value {
    match val {
        Value::Object(map) => {
            let entry_name_sensitive = map
                .get("name")
                .and_then(|v| v.as_str())
                .is_some_and(is_sensitive_key);
            let mut out = serde_json::Map::with_capacity(map.len());
            for (k, v) in map {
                if (k == "requestCookies" || k == "responseCookies") && v.is_array() {
                    let masked_arr = v
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|item| match item {
                            Value::Object(cm) => {
                                let mut c_out = cm.clone();
                                if c_out.contains_key("value") {
                                    c_out.insert("value".into(), Value::String("***".to_owned()));
                                }
                                Value::Object(c_out)
                            }
                            _ => redact_value(item),
                        })
                        .collect();
                    out.insert(k.clone(), Value::Array(masked_arr));
                } else if is_sensitive_key(k)
                    || (entry_name_sensitive && k.eq_ignore_ascii_case("value"))
                {
                    out.insert(k.clone(), Value::String("***".to_owned()));
                } else {
                    out.insert(k.clone(), redact_value(v));
                }
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(redact_value).collect()),
        _ => val.clone(),
    }
}

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n…[已截断，完整内容超过 16 KB]", &s[..end])
}

fn format_json_for_history(val: &Value) -> String {
    let redacted = redact_value(val);
    let pretty = serde_json::to_string_pretty(&redacted).unwrap_or_else(|_| redacted.to_string());
    truncate_utf8(&pretty, MAX_HISTORY_DETAIL_BYTES)
}

fn http_status_phrase(code: u16) -> &'static str {
    match code {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "OK",
    }
}

fn epoch_ms_now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn normalize_route_label(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    match trimmed {
        "/api/ai"
        | "/api/ai/health"
        | "/api/ai/scope"
        | "/api/ai/capabilities"
        | "/api/ai/capabilities/recommend"
        | "/api/ai/dsl"
        | "/api/ai/invoke" => trimmed.to_owned(),
        p if p.starts_with("/api/ai/capabilities/") => "/api/ai/capabilities/{name}".to_owned(),
        _ => "(未知路径)".to_owned(),
    }
}

// ============================================================================
// HTTP/1.1 Server & /api/ai/... Router
// ============================================================================

fn write_http_envelope(
    stream: &mut TcpStream,
    request_id: &str,
    status_code: u16,
    envelope: &Value,
) {
    let body = envelope.to_string();
    let bytes = body.as_bytes();
    let phrase = http_status_phrase(status_code);
    let header = format!(
        "HTTP/1.1 {status_code} {phrase}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         X-Request-Id: {request_id}\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\r\n",
        bytes.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(bytes);
    let _ = stream.flush();
}

struct RequestMeta {
    route: String,
    capability: Option<String>,
    target: Option<String>,
    request_detail: String,
}

fn handle_client(mut stream: TcpStream, bound_port: u16) {
    let _ = stream.set_read_timeout(Some(SOCKET_IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(SOCKET_IO_TIMEOUT));

    let Ok(cloned) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(cloned);

    let mut req_line = String::new();
    if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
        return;
    }
    let mut parts = req_line.trim_end_matches(&['\r', '\n'][..]).split_whitespace();
    let raw_method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");

    let (raw_path, raw_query) = raw_target.split_once('?').unwrap_or((raw_target, ""));
    let method = raw_method.to_ascii_uppercase();
    let query_params = parse_query_params(raw_query);

    let mut content_length: usize = 0;
    let mut host_header: Option<String> = None;
    let mut origin_header: Option<String> = None;

    for _ in 0..128 {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("content-length") {
                content_length = val.parse::<usize>().unwrap_or(0);
            } else if key.eq_ignore_ascii_case("host") {
                host_header = Some(val.to_owned());
            } else if key.eq_ignore_ascii_case("origin") {
                origin_header = Some(val.to_owned());
            }
        }
    }

    let started = Instant::now();
    let request_id = format!("req_{}", random_hex(8));
    let route = normalize_route_label(raw_path);
    let mut meta = RequestMeta {
        route,
        capability: None,
        target: None,
        request_detail: String::new(),
    };

    let (status_code, envelope) = 'dispatch: {
        // 1. Body size check
        if content_length > MAX_HTTP_BODY_BYTES {
            break 'dispatch (
                413,
                json!({
                    "ok": false,
                    "request_id": request_id,
                    "data": null,
                    "error": { "code": "payload_too_large", "message": "请求体超过 1 MiB 上限", "details": {} }
                }),
            );
        }

        let mut body_bytes = vec![0u8; content_length];
        if content_length > 0 && reader.read_exact(&mut body_bytes).is_err() {
            break 'dispatch (
                400,
                json!({
                    "ok": false,
                    "request_id": request_id,
                    "data": null,
                    "error": { "code": "invalid_request", "message": "请求体未完整接收", "details": {} }
                }),
            );
        }

        // 2. Host DNS-rebinding & Origin CSRF guard
        let host_ok = host_header
            .as_deref()
            .map(is_loopback_authority)
            .unwrap_or(false);
        if !host_ok {
            break 'dispatch (
                403,
                json!({
                    "ok": false,
                    "request_id": request_id,
                    "data": null,
                    "error": { "code": "forbidden_host", "message": "仅允许从本机回环 Host（127.0.0.1 / localhost）访问", "details": {} }
                }),
            );
        }
        if let Some(origin) = origin_header.as_deref() {
            if !is_allowed_origin(origin) {
                break 'dispatch (
                    403,
                    json!({
                        "ok": false,
                        "request_id": request_id,
                        "data": null,
                        "error": { "code": "forbidden_origin", "message": "已拒绝非本机来源（Origin）请求", "details": {} }
                    }),
                );
            }
        }

        let norm_path = raw_path.trim_end_matches('/');

        // 3. GET routes
        if method == "GET" {
            match norm_path {
                "/api/ai" => {
                    break 'dispatch (
                        200,
                        json!({
                            "ok": true,
                            "request_id": request_id,
                            "data": {
                                "service": "miowire",
                                "api_version": "1",
                                "port_range": format!("{PORT_RANGE_START}-{PORT_RANGE_END}"),
                                "health": "/api/ai/health",
                                "scope": "/api/ai/scope",
                                "capabilities": "/api/ai/capabilities",
                                "recommend": "/api/ai/capabilities/recommend?intent=...",
                                "dsl": "/api/ai/dsl",
                                "invoke": "/api/ai/invoke"
                            },
                            "error": null
                        }),
                    );
                }
                "/api/ai/health" => {
                    let instance_id = current_instance_id();
                    break 'dispatch (
                        200,
                        json!({
                            "ok": true,
                            "request_id": request_id,
                            "data": {
                                "service": "miowire",
                                "api_version": "1",
                                "app_version": env!("CARGO_PKG_VERSION"),
                                "status": "ready",
                                "instance_id": instance_id,
                                "port": bound_port,
                                "port_range": format!("{PORT_RANGE_START}-{PORT_RANGE_END}")
                            },
                            "error": null
                        }),
                    );
                }
                "/api/ai/scope" => {
                    let reply = enqueue_and_wait("__scope".to_owned(), "execute".to_owned(), "{}".to_owned());
                    break 'dispatch finish_dispatched_reply(&request_id, reply);
                }
                "/api/ai/capabilities" => {
                    break 'dispatch (
                        200,
                        json!({
                            "ok": true,
                            "request_id": request_id,
                            "data": {
                                "api_version": "1",
                                "capabilities": compact_capabilities_json()
                            },
                            "error": null
                        }),
                    );
                }
                "/api/ai/capabilities/recommend" => {
                    let intent = query_params.get("intent").cloned().unwrap_or_default();
                    let trimmed_intent = intent.trim().to_owned();
                    if !trimmed_intent.is_empty() {
                        meta.target = Some(format!("intent={trimmed_intent}"));
                    }
                    let matched = recommend_capabilities_json(&trimmed_intent);
                    break 'dispatch (
                        200,
                        json!({
                            "ok": true,
                            "request_id": request_id,
                            "data": {
                                "intent": trimmed_intent,
                                "capabilities": matched
                            },
                            "error": null
                        }),
                    );
                }
                "/api/ai/dsl" => {
                    break 'dispatch (
                        200,
                        json!({
                            "ok": true,
                            "request_id": request_id,
                            "data": build_dsl_reference_json(),
                            "error": null
                        }),
                    );
                }
                p if p.starts_with("/api/ai/capabilities/") => {
                    let raw_name = &p["/api/ai/capabilities/".len()..];
                    let cap_name = percent_decode(raw_name, false);
                    meta.target = Some(cap_name.clone());
                    if let Some(detail) = capability_detail_json(&cap_name) {
                        meta.capability = Some(cap_name);
                        break 'dispatch (
                            200,
                            json!({
                                "ok": true,
                                "request_id": request_id,
                                "data": detail,
                                "error": null
                            }),
                        );
                    }
                    break 'dispatch (
                        404,
                        json!({
                            "ok": false,
                            "request_id": request_id,
                            "data": null,
                            "error": {
                                "code": "capability_not_found",
                                "message": format!("能力不存在：{cap_name}"),
                                "details": { "capability": cap_name }
                            }
                        }),
                    );
                }
                _ => {}
            }
        }

        // 4. POST /api/ai/invoke
        if method == "POST" && norm_path == "/api/ai/invoke" {
            let body_str = String::from_utf8_lossy(&body_bytes).trim().to_owned();
            let parsed_body: Value = if body_str.is_empty() {
                meta.request_detail = "(空请求体)".to_owned();
                break 'dispatch (
                    400,
                    json!({
                        "ok": false,
                        "request_id": request_id,
                        "data": null,
                        "error": { "code": "validation_error", "message": "请求体不能为空，需要 JSON 对象 { capability, arguments }", "details": {} }
                    }),
                );
            } else {
                match serde_json::from_str::<Value>(&body_str) {
                    Ok(v) => {
                        meta.request_detail = format_json_for_history(&v);
                        v
                    }
                    Err(e) => {
                        meta.request_detail = "(无效 JSON 请求体)".to_owned();
                        break 'dispatch (
                            400,
                            json!({
                                "ok": false,
                                "request_id": request_id,
                                "data": null,
                                "error": { "code": "invalid_json", "message": format!("请求 JSON 无效: {e}"), "details": {} }
                            }),
                        );
                    }
                }
            };

            let Some(obj) = parsed_body.as_object() else {
                break 'dispatch (
                    400,
                    json!({
                        "ok": false,
                        "request_id": request_id,
                        "data": null,
                        "error": { "code": "validation_error", "message": "请求 JSON 必须是对象", "details": {} }
                    }),
                );
            };

            // Optional instance_id verification (matching gt_dev_manger scope check)
            if let Some(req_inst) = obj.get("instance_id").and_then(|v| v.as_str()) {
                let actual_inst = current_instance_id();
                if !req_inst.trim().is_empty() && req_inst.trim() != actual_inst {
                    break 'dispatch (
                        409,
                        json!({
                            "ok": false,
                            "request_id": request_id,
                            "data": null,
                            "error": {
                                "code": "instance_mismatch",
                                "message": format!("目标实例不匹配（请求 {req_inst}，当前 {actual_inst}）；请重新发现服务地址"),
                                "details": { "expected_instance_id": actual_inst, "requested_instance_id": req_inst }
                            }
                        }),
                    );
                }
            }

            let cap_name = match obj.get("capability").and_then(|v| v.as_str()) {
                Some(c) if !c.trim().is_empty() => c.trim().to_owned(),
                _ => {
                    break 'dispatch (
                        400,
                        json!({
                            "ok": false,
                            "request_id": request_id,
                            "data": null,
                            "error": { "code": "validation_error", "message": "需要非空字符串 capability", "details": {} }
                        }),
                    );
                }
            };

            if find_capability(&cap_name).is_none() {
                meta.target = Some(cap_name.clone());
                break 'dispatch (
                    404,
                    json!({
                        "ok": false,
                        "request_id": request_id,
                        "data": null,
                        "error": {
                            "code": "capability_not_found",
                            "message": format!("能力不存在：{cap_name}；请先调用 GET /api/ai/capabilities 查看全部能力"),
                            "details": { "capability": cap_name }
                        }
                    }),
                );
            }
            meta.capability = Some(cap_name.clone());

            let arguments = match obj.get("arguments") {
                Some(Value::Object(map)) => Value::Object(map.clone()),
                None => Value::Object(serde_json::Map::new()),
                _ => {
                    break 'dispatch (
                        400,
                        json!({
                            "ok": false,
                            "request_id": request_id,
                            "data": null,
                            "error": { "code": "validation_error", "message": "arguments 必须是 JSON 对象", "details": {} }
                        }),
                    );
                }
            };

            let dry_run = query_params
                .get("mode")
                .map(|m| m.eq_ignore_ascii_case("dryRun"))
                .unwrap_or(false)
                || obj
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .map(|m| m.eq_ignore_ascii_case("dryRun"))
                    .unwrap_or(false);

            meta.target = if dry_run {
                Some("dryRun".to_owned())
            } else {
                extract_target_hint(&arguments)
            };

            let mode = if dry_run { "dryRun" } else { "execute" }.to_owned();
            let reply = enqueue_and_wait(cap_name, mode, arguments.to_string());
            break 'dispatch finish_dispatched_reply(&request_id, reply);
        }

        (
            404,
            json!({
                "ok": false,
                "request_id": request_id,
                "data": null,
                "error": {
                    "code": "not_found",
                    "message": "API 路径不存在；请先访问 GET /api/ai/health 与 GET /api/ai/capabilities",
                    "details": { "path": norm_path, "method": method }
                }
            }),
        )
    };

    write_http_envelope(&mut stream, &request_id, status_code, &envelope);

    let duration_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
    let resp_detail = format_json_for_history(&envelope);
    let req_detail = if meta.request_detail.is_empty() && !raw_query.is_empty() {
        truncate_utf8(&format!("query: {raw_query}"), MAX_HISTORY_DETAIL_BYTES)
    } else {
        meta.request_detail
    };

    record_history(ApiHistoryEntry {
        request_id,
        timestamp_ms: epoch_ms_now(),
        method,
        route: meta.route,
        capability: meta.capability,
        target: meta.target,
        status: status_code as u32,
        duration_ms,
        request_detail: req_detail,
        response_detail: resp_detail,
    });
}

fn finish_dispatched_reply(request_id: &str, reply: DispatchReply) -> (u16, Value) {
    if reply.ok {
        let data = serde_json::from_str::<Value>(&reply.payload_json)
            .unwrap_or(Value::String(reply.payload_json));
        (
            200,
            json!({
                "ok": true,
                "request_id": request_id,
                "data": data,
                "error": null
            }),
        )
    } else {
        let status = if reply.status_code >= 400 {
            reply.status_code
        } else {
            400
        };
        let code = if reply.error_code.trim().is_empty() {
            "operation_failed".to_owned()
        } else {
            reply.error_code
        };
        (
            status,
            json!({
                "ok": false,
                "request_id": request_id,
                "data": null,
                "error": {
                    "code": code,
                    "message": reply.payload_json,
                    "details": {}
                }
            }),
        )
    }
}

fn extract_target_hint(args: &Value) -> Option<String> {
    let obj = args.as_object()?;
    for key in [
        "pipe_name",
        "name",
        "request_id",
        "rule_id",
        "app_id",
        "pipe_id",
        "connection_id",
        "app_name",
        "url",
        "host",
        "process",
        "search",
        "expression",
    ] {
        if let Some(s) = obj.get(key).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.chars().take(48).collect());
            }
        }
    }
    if let Some(id) = obj.get("flow_id").and_then(|v| v.as_u64()) {
        return Some(format!("#{id}"));
    }
    None
}

fn local_http_call_sync(
    port: u16,
    custom_host_header: Option<&str>,
    method: &str,
    path: &str,
    body: &str,
) -> String {
    let mut stream = match TcpStream::connect(("127.0.0.1", port)) {
        Ok(s) => s,
        Err(e) => {
            return json!({
                "status": 0,
                "request_id": "",
                "body": { "ok": false, "error": { "code": "connect_error", "message": e.to_string() } }
            })
            .to_string();
        }
    };
    let _ = stream.set_read_timeout(Some(DISPATCH_TIMEOUT));
    let _ = stream.set_write_timeout(Some(SOCKET_IO_TIMEOUT));

    let host_val = custom_host_header
        .map(|h| h.to_owned())
        .unwrap_or_else(|| format!("127.0.0.1:{port}"));
    let body_bytes = body.as_bytes();
    let req = format!(
        "{method} {path} HTTP/1.1\r\n\
         Host: {host_val}\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n",
        body_bytes.len()
    );
    if stream.write_all(req.as_bytes()).is_err() || stream.write_all(body_bytes).is_err() {
        return json!({ "status": 0, "request_id": "", "body": { "error": "write failed" } })
            .to_string();
    }
    let _ = stream.flush();

    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    if let Some((head, raw_body)) = resp.split_once("\r\n\r\n") {
        let mut lines = head.lines();
        let status = lines
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        let mut req_id = String::new();
        for l in lines {
            if let Some((k, v)) = l.split_once(':') {
                if k.trim().eq_ignore_ascii_case("x-request-id") {
                    req_id = v.trim().to_owned();
                }
            }
        }
        let parsed_body = serde_json::from_str::<Value>(raw_body)
            .unwrap_or_else(|_| Value::String(raw_body.to_owned()));
        json!({ "status": status, "request_id": req_id, "body": parsed_body }).to_string()
    } else {
        json!({ "status": 0, "request_id": "", "body": { "error": "empty HTTP response" } })
            .to_string()
    }
}

// ============================================================================
// Capability Registry, Recommendation & Wirefilter DSL Reference
// ============================================================================

struct CapDef {
    name: &'static str,
    category: &'static str,
    summary: &'static str,
    mutating: bool,
    dangerous: bool,
    tags: &'static [&'static str],
    keywords: &'static str,
    include_dsl: bool,
    parameters: fn() -> Value,
    examples: fn() -> Value,
}

fn pipe_params(is_create: bool) -> Value {
    let mut m = serde_json::Map::new();
    if !is_create {
        m.insert("pipe_id".into(), json!("string (与 pipe_name 二选一)"));
        m.insert("pipe_name".into(), json!("string (与 pipe_id 二选一)"));
        m.insert("name".into(), json!("string (新名称，可选)"));
    } else {
        m.insert("name".into(), json!("string (必填，管道名称)"));
    }
    m.insert("description".into(), json!("string (可选，用途说明)"));
    m.insert("bandwidth_mode".into(), json!("perMember | shared"));
    m.insert("color_role".into(), json!("primary | success | warning | destructive | chart-5"));
    m.insert("enabled".into(), json!("boolean"));
    m.insert("action".into(), json!("allow | block"));
    m.insert("block_direction".into(), json!("both | outbound | inbound"));
    m.insert("impairment_direction".into(), json!("both | inbound | outbound"));
    m.insert("down_kbps".into(), json!("number | null (null = 不限速)"));
    m.insert("down_mbps".into(), json!("number | null"));
    m.insert("up_kbps".into(), json!("number | null"));
    m.insert("up_mbps".into(), json!("number | null"));
    m.insert("latency_ms".into(), json!("number (0..10000)"));
    m.insert("jitter_ms".into(), json!("number (0..5000)"));
    m.insert("loss_pct".into(), json!("number (0..100)"));
    m.insert("out_of_order_pct".into(), json!("number (0..100)"));
    m.insert("duplicate_pct".into(), json!("number (0..100)"));
    m.insert("countdown_minutes".into(), json!("integer | null (临时控流倒计时，null 清除)"));
    Value::Object(m)
}

fn capabilities() -> &'static [CapDef] {
    static CAPS: &[CapDef] = &[
        CapDef {
            name: "get_status",
            category: "system",
            summary: "读取全局控流引擎状态、实时系统上下行速率、管道/应用/规则统计及倒计时。",
            mutating: false,
            dangerous: false,
            tags: &["status", "engine", "telemetry"],
            keywords: "状态 概览 引擎 速率 统计 status overview engine traffic",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "set_engine_state",
            category: "system",
            summary: "启停流量引擎、切换全局紧急直通（Bypass）或设置全局临时控流倒计时。",
            mutating: true,
            dangerous: true,
            tags: &["engine", "bypass", "countdown"],
            keywords: "启动 停止 引擎 全局直通 绕过 倒计时 engine bypass start stop countdown",
            include_dsl: false,
            parameters: || json!({
                "engine_running": "boolean (可选)",
                "global_bypass": "boolean (可选)",
                "countdown_minutes": "integer | null (可选；null 清除倒计时)"
            }),
            examples: || json!([{ "global_bypass": false, "countdown_minutes": 30 }]),
        },
        CapDef {
            name: "get_preferences",
            category: "settings",
            summary: "读取外观主题、桌面材质、LAN/DNS 旁路、延迟队列上限与默认冲突策略。",
            mutating: false,
            dangerous: false,
            tags: &["settings", "preferences"],
            keywords: "偏好 设置 主题 材质 旁路 队列 preferences settings theme",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "update_preferences",
            category: "settings",
            summary: "更新 MioWire 外观、材质、托盘、悬浮球、自启动、LAN/DNS 绕过、安全阀以及三大模式 UI 布局偏好（立即同步界面与本地配置）。",
            mutating: true,
            dangerous: false,
            tags: &["settings", "preferences", "ui", "tray", "bypass"],
            keywords: "修改 设置 主题 强调色 材质 托盘 悬浮球 侧边栏 自启动 绕过 队列 分栏 偏好 preferences theme backdrop tray bypass ui",
            include_dsl: false,
            parameters: || json!({
                "language": "zh-CN | en-US",
                "appearance": "system | light | dark",
                "accentColor": "blue | graphite | purple | orange | green",
                "windowBackdrop": "auto | mica | acrylic | none",
                "updateMirror": "ghproxy | official",
                "minimizeToTray": "boolean",
                "sidebarCollapsed": "boolean",
                "windowVisible": "boolean",
                "connectionsPaused": "boolean (暂停/恢复流控连接表实时刷新)",
                "bypassLan": "boolean",
                "bypassLoopback": "boolean",
                "bypassDns": "boolean",
                "maxQueueMb": "integer (16..512)",
                "confirmDangerousRules": "boolean",
                "defaultConflictMode": "override | stack",
                "capture_ui_prefs": "object ({ splitAxis?, viewMode?, inspectorMode?, searchBody?, inspectorSize?, search?, category?, hostFilter?, processFilter? })",
                "api_ui_prefs": "object ({ sidebarSection?, splitAxis?, recordToCapture?, autoCookies?, activeRequestTab?, activeResponseTab?, sidebarSearch? })"
            }),
            examples: || json!([{ "sidebarCollapsed": true, "bypassLan": true, "api_ui_prefs": { "recordToCapture": true } }]),
        },
        CapDef {
            name: "navigate_ui",
            category: "system",
            summary: "在 MioWire 三大模式（流量控制 / 网络抓包 / 接口调试）、设置页、侧边标签、详情页、搜索框及窗口显隐间即时切换并同步 UI 状态。",
            mutating: true,
            dangerous: false,
            tags: &["ui", "navigate", "mode", "settings", "tab"],
            keywords: "切换 页面 模式 导航 设置 搜索 返回 窗口 详情 navigate ui mode tab settings capture api shaping",
            include_dsl: false,
            parameters: || json!({
                "mode": "shaping | capture | api (可选，切换顶部模式选择器)",
                "in_settings": "boolean (可选，true 进入设置视图，false 退出设置返回主模式)",
                "settings_section": "general | engine | capture | ai | data (可选，进入设置页后定位到的分区)",
                "shaping_tab": "overview | pipes | apps | rules | connections (可选，切换流控导航页签)",
                "detail_kind": "pipe | app | rule (可选，打开对应详情页，需配 detail_id)",
                "detail_id": "string (可选)",
                "capture_flow_id": "integer (可选，在抓包界面选中并打开指定流详情)",
                "api_tab_id": "string (可选，激活指定打开的接口标签页)",
                "api_request_id": "string (可选，在接口调试中打开已保存接口)",
                "api_request_tab": "params | body | headers | auth | assert | scripts | docs | settings (可选)",
                "api_response_tab": "body | headers | cookies | wire | tests | timing (可选)",
                "api_sidebar_section": "collections | history (可选)",
                "search_query": "string (可选，更新流控全局搜索关键字)",
                "window_visible": "boolean (可选，显示/隐藏主窗口)",
                "back": "boolean (可选，执行界面返回上一页)"
            }),
            examples: || json!([{ "mode": "capture" }, { "in_settings": true, "settings_section": "capture" }]),
        },
        CapDef {
            name: "list_pipes",
            category: "pipe",
            summary: "列出全部可复用限速/弱网管道预设及其实时带宽、延迟、抖动和丢包参数。",
            mutating: false,
            dangerous: false,
            tags: &["pipe", "list", "bandwidth"],
            keywords: "管道 列表 弱网 预设 限速 延迟 丢包 list pipe group",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "create_pipe",
            category: "pipe",
            summary: "创建新的限速/延迟/丢包或阻断复用管道（Preset Pipe）。",
            mutating: true,
            dangerous: false,
            tags: &["pipe", "create", "throttle", "weak-network"],
            keywords: "新建 创建 管道 限速 延迟 丢包 弱网 抖动 上传 下载 create pipe throttle latency loss",
            include_dsl: false,
            parameters: || pipe_params(true),
            examples: || json!([{ "name": "3G 弱网限速", "down_mbps": 2.5, "up_kbps": 512, "latency_ms": 120, "loss_pct": 2 }]),
        },
        CapDef {
            name: "update_pipe",
            category: "pipe",
            summary: "按 pipe_id 或 pipe_name 修改现有管道的限速、弱网或启用状态。",
            mutating: true,
            dangerous: false,
            tags: &["pipe", "update", "throttle"],
            keywords: "修改 编辑 更新 管道 限速 延迟 丢包 update pipe bandwidth latency loss",
            include_dsl: false,
            parameters: || pipe_params(false),
            examples: || json!([{ "pipe_name": "3G 弱网限速", "latency_ms": 200 }]),
        },
        CapDef {
            name: "delete_pipe",
            category: "pipe",
            summary: "删除指定管道（绑定该管道的应用/规则会无损转为独立自定义参数）。",
            mutating: true,
            dangerous: true,
            tags: &["pipe", "delete"],
            keywords: "删除 移除 管道 delete pipe",
            include_dsl: false,
            parameters: || json!({ "pipe_id": "string (与 pipe_name 二选一)", "pipe_name": "string" }),
            examples: || json!([{ "pipe_name": "3G 弱网限速" }]),
        },
        CapDef {
            name: "list_apps",
            category: "app",
            summary: "列出全部已配置的应用级控流规则、绑定管道、子进程继承与在线状态。",
            mutating: false,
            dangerous: false,
            tags: &["app", "process", "list"],
            keywords: "应用 进程 列表 规则 程序 app list process",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "list_running_processes",
            category: "app",
            summary: "扫描当前 Windows 正在运行的进程列表（含 PID、完整 exe 路径和子进程数）。",
            mutating: false,
            dangerous: false,
            tags: &["process", "scan", "app"],
            keywords: "运行 进程 扫描 路径 exe pid running process scan",
            include_dsl: false,
            parameters: || json!({
                "query": "string (可选，按进程名或路径过滤)",
                "refresh": "boolean (可选，是否强制刷新系统快照)",
                "limit": "integer (可选，默认 50)"
            }),
            examples: || json!([{ "query": "chrome", "refresh": true }]),
        },
        CapDef {
            name: "add_app",
            category: "app",
            summary: "新增（或按 upsert 更新）应用/进程树/目录通配规则，绑定管道或内联限速参数。",
            mutating: true,
            dangerous: false,
            tags: &["app", "create", "throttle", "block"],
            keywords: "添加 应用 程序 限速 子进程 阻断 通配符 目录 add app throttle block",
            include_dsl: false,
            parameters: || json!({
                "name": "string (例如 chrome.exe)",
                "exe_path": "string (可选完整路径或目录通配路径)",
                "is_wildcard": "boolean (可选)",
                "pipe_id": "string (可选)",
                "pipe_name": "string (可选，绑定已有管道名称)",
                "include_children": "boolean (默认 true，包含子进程)",
                "child_bucket_mode": "sharedWithParent | perProcess",
                "enabled": "boolean",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null",
                "upsert": "boolean (默认 true)"
            }),
            examples: || json!([{ "name": "chrome.exe", "down_mbps": 5, "latency_ms": 80, "include_children": true }]),
        },
        CapDef {
            name: "update_app",
            category: "app",
            summary: "修改已有应用的绑定管道、独立限速/延迟/丢包、子进程策略或阻断状态。",
            mutating: true,
            dangerous: false,
            tags: &["app", "update", "throttle"],
            keywords: "更新 修改 应用 限速 延迟 丢包 绑定管道 update app",
            include_dsl: false,
            parameters: || json!({
                "app_id": "string (与 name 二选一)",
                "name": "string",
                "enabled": "boolean",
                "include_children": "boolean",
                "child_bucket_mode": "sharedWithParent | perProcess",
                "pipe_id": "string | null (传 null 脱离管道改为自定义)",
                "pipe_name": "string",
                "follow_pipe": "boolean",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null"
            }),
            examples: || json!([{ "name": "chrome.exe", "down_mbps": 2 }]),
        },
        CapDef {
            name: "delete_app",
            category: "app",
            summary: "删除指定应用控流规则。",
            mutating: true,
            dangerous: true,
            tags: &["app", "delete"],
            keywords: "删除 移除 应用 规则 delete app",
            include_dsl: false,
            parameters: || json!({ "app_id": "string (与 name 二选一)", "name": "string" }),
            examples: || json!([{ "name": "chrome.exe" }]),
        },
        CapDef {
            name: "list_rules",
            category: "rule",
            summary: "按优先级顺序列出全部 Cloudflare Wirefilter 表达式匹配规则。",
            mutating: false,
            dangerous: false,
            tags: &["rule", "wirefilter", "list"],
            keywords: "规则 列表 表达式 优先级 wirefilter list rules",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "validate_expression",
            category: "rule",
            summary: "校验 Cloudflare Wirefilter 表达式语法、返回规范化格式与当前实时连接命中数。",
            mutating: false,
            dangerous: false,
            tags: &["rule", "wirefilter", "validate"],
            keywords: "校验 表达式 语法 wirefilter wireshark validate expression check",
            include_dsl: true,
            parameters: || json!({ "expression": "string (必填，Wirefilter 过滤表达式)" }),
            examples: || json!([{ "expression": "app == \"chrome.exe\" and dst.port in {80 443}" }]),
        },
        CapDef {
            name: "create_rule",
            category: "rule",
            summary: "创建 Cloudflare Wirefilter 流量规则（按端口/IP/域名/协议/进程树匹配并绑定管道或限速）。",
            mutating: true,
            dangerous: false,
            tags: &["rule", "create", "wirefilter", "port", "ip"],
            keywords: "新建 创建 规则 表达式 端口 ip 域名 协议 wirefilter create rule port",
            include_dsl: true,
            parameters: || json!({
                "name": "string (必填)",
                "expression": "string (必填，有效 Wirefilter 表达式)",
                "conflict_mode": "override | stack",
                "enabled": "boolean",
                "pipe_id": "string (可选)",
                "pipe_name": "string (可选)",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null"
            }),
            examples: || json!([{ "name": "HTTPS 外网弱网", "expression": "dst.port in {80 443} and not dst.ip in $lan", "pipe_name": "3G 移动弱网" }]),
        },
        CapDef {
            name: "update_rule",
            category: "rule",
            summary: "修改已有 Wirefilter 规则的名称、表达式、冲突策略、绑定管道或自定义限速。",
            mutating: true,
            dangerous: false,
            tags: &["rule", "update", "wirefilter"],
            keywords: "修改 更新 规则 表达式 管道 限速 update rule wirefilter",
            include_dsl: true,
            parameters: || json!({
                "rule_id": "string (与 name 二选一)",
                "name": "string",
                "new_name": "string",
                "enabled": "boolean",
                "expression": "string",
                "conflict_mode": "override | stack",
                "pipe_id": "string | null",
                "pipe_name": "string",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null"
            }),
            examples: || json!([{ "name": "HTTPS 外网弱网", "enabled": false }]),
        },
        CapDef {
            name: "reorder_rule",
            category: "rule",
            summary: "调整 Wirefilter 规则的 1-based 匹配优先级顺序。",
            mutating: true,
            dangerous: false,
            tags: &["rule", "priority"],
            keywords: "优先级 排序 调整 顺序 rule priority reorder",
            include_dsl: false,
            parameters: || json!({
                "rule_id": "string (与 name 二选一)",
                "name": "string",
                "priority": "integer (必填，从 1 开始)"
            }),
            examples: || json!([{ "name": "HTTPS 外网弱网", "priority": 1 }]),
        },
        CapDef {
            name: "delete_rule",
            category: "rule",
            summary: "删除指定 Wirefilter 过滤规则。",
            mutating: true,
            dangerous: true,
            tags: &["rule", "delete"],
            keywords: "删除 移除 规则 delete rule",
            include_dsl: false,
            parameters: || json!({ "rule_id": "string (与 name 二选一)", "name": "string" }),
            examples: || json!([{ "name": "HTTPS 外网弱网" }]),
        },
        CapDef {
            name: "list_connections",
            category: "diagnostics",
            summary: "查看当前系统活跃 TCP 连接并按应用、目标 IP/端口或 Wirefilter 表达式过滤。",
            mutating: false,
            dangerous: false,
            tags: &["connections", "socket", "diagnostics"],
            keywords: "连接 监控 端口 排查 socket connections monitor filter",
            include_dsl: true,
            parameters: || json!({
                "app": "string (可选)",
                "remote_addr": "string (可选)",
                "remote_port": "integer (可选)",
                "expression": "string (可选，Wirefilter 过滤表达式)",
                "limit": "integer (默认 50)"
            }),
            examples: || json!([{ "app": "chrome.exe", "limit": 20 }]),
        },
        CapDef {
            name: "trace_connection",
            category: "diagnostics",
            summary: "对指定连接或模拟五元组执行分层命中链路诊断（绕过 -> 规则 -> 应用 -> 有效管道）。",
            mutating: false,
            dangerous: false,
            tags: &["trace", "diagnostics", "debug"],
            keywords: "诊断 追踪 命中 链路 为什么 没生效 trace debug connection rule",
            include_dsl: true,
            parameters: || json!({
                "connection_id": "string (可选，实时连接 ID)",
                "app_name": "string (可选，模拟连接时使用)",
                "remote_addr": "string",
                "remote_port": "integer",
                "local_addr": "string",
                "local_port": "integer",
                "protocol": "TCP | UDP | ICMP",
                "direction": "outbound | inbound",
                "remote_domain": "string"
            }),
            examples: || json!([{ "app_name": "chrome.exe", "remote_addr": "1.1.1.1", "remote_port": 443, "protocol": "TCP" }]),
        },
        CapDef {
            name: "export_config",
            category: "settings",
            summary: "导出 MioWire 流控 JSON 快照（管道、应用、规则、偏好）或 API 工作区 JSON 快照（集合、目录、环境、全局变量）。",
            mutating: false,
            dangerous: false,
            tags: &["export", "backup", "api", "shaping"],
            keywords: "导出 备份 配置 json 接口集合 export config workspace",
            include_dsl: false,
            parameters: || json!({
                "scope": "all | shaping | api (可选，默认 all；all 同时返回流控与 API 工作区导出 JSON)"
            }),
            examples: || json!([{ "scope": "all" }]),
        },
        CapDef {
            name: "import_config",
            category: "settings",
            summary: "导入 MioWire 流控 JSON 配置快照或重置全部偏好设置（会覆盖当前配置，请先 dryRun 确认）。",
            mutating: true,
            dangerous: true,
            tags: &["import", "restore", "reset", "settings"],
            keywords: "导入 恢复 重置 配置 备份 import config reset preferences",
            include_dsl: false,
            parameters: || json!({
                "action": "import_shaping | reset_preferences (默认 import_shaping)",
                "config_json": "string (当 action=import_shaping 时必填，完整的配置快照 JSON)"
            }),
            examples: || json!([{ "action": "reset_preferences" }]),
        },
        CapDef {
            name: "get_capture_status",
            category: "capture",
            summary: "读取网络抓包代理运行状态、监听端口、系统代理开关、Root CA 信任状态、二级上游代理（Clash/v2rayN）、QUIC 降级开关及已抓包总数。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "proxy", "status", "ca", "upstream"],
            keywords: "抓包 代理 状态 端口 证书 ca 上游 clash quic capture proxy status",
            include_dsl: false,
            parameters: || json!({
                "detect_upstreams": "boolean (可选，是否顺带扫描本机常见代理端口如 7890/10808)"
            }),
            examples: || json!([{ "detect_upstreams": true }]),
        },
        CapDef {
            name: "set_capture_state",
            category: "capture",
            summary: "启停网络抓包代理、暂停/继续录制，或修改监听端口、系统代理接管、HTTPS 解密、QUIC 自动降级、二级上游代理与透传白名单（不会静默安装根证书）。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "proxy", "start", "stop", "upstream", "quic"],
            keywords: "开启 启动 停止 抓包 暂停 录制 代理 端口 上游 clash socks5 quic 降级 白名单 start stop capture proxy",
            include_dsl: false,
            parameters: || json!({
                "running": "boolean (可选，true 启动抓包代理，false 停止抓包并恢复系统代理)",
                "recording": "boolean (可选，true 继续录制，false 暂停录制)",
                "port": "integer (可选，1024..65535，默认 9080)",
                "system_proxy": "boolean (可选，是否自动接管系统代理)",
                "decrypt_https": "boolean (可选，是否开启 HTTPS MITM 解密；需用户已在界面安装信任 Root CA)",
                "upstream_bypass": "string[] (可选，不走二级上游代理的域名/IP 通配符列表)",
                "strip_alt_svc": "boolean (可选，剥离 Alt-Svc 响应头引导从 H3 降级为 H2)",
                "block_quic_udp443": "boolean (可选，抓包运行期间通过驱动阻断 UDP 443 强制 QUIC 降级)",
                "upstream_mode": "direct | http | socks5 (可选，二级上游代理模式)",
                "upstream_host": "string (可选，如 127.0.0.1)",
                "upstream_port": "integer (可选，如 7890 或 10808)",
                "bypass_hosts": "string[] (可选，HTTPS 透传不解密域名通配符列表)",
                "open_script_dialog": "boolean (可选，是否在抓包界面打开/关闭重写脚本编辑弹窗)",
                "switch_ui": "boolean (可选，是否将 MioWire 主界面切换到网络抓包模式)"
            }),
            examples: || json!([{ "running": true, "system_proxy": true, "upstream_mode": "http", "upstream_host": "127.0.0.1", "upstream_port": 7890 }]),
        },
        CapDef {
            name: "manage_capture_scripts",
            category: "capture",
            summary: "查看、添加、修改、启停或删除网络抓包 QuickJS 请求/响应重写脚本规则（修改后实时下发代理数据面并刷新界面）。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "script", "rewrite", "intercept", "quickjs"],
            keywords: "抓包 脚本 重写 拦截 mock 修改 请求 响应 quickjs capture script rewrite intercept",
            include_dsl: false,
            parameters: || json!({
                "action": "list | add | update | delete | toggle | clear (默认 list)",
                "rule_id": "string (update/delete/toggle 必填)",
                "name": "string (add 建议提供，规则名称)",
                "enabled": "boolean (可选，默认 true)",
                "url_pattern": "string (匹配 URL 通配符/子串，如 *api.example.com*)",
                "method_filter": "string (可选，留空/ALL 匹配全部，或 GET/POST 等)",
                "phase": "onRequest | onResponse | both (可选，默认 onRequest)",
                "code": "string (QuickJS 脚本代码，支持 async function onRequest(ctx)/onResponse(ctx))",
                "open_dialog_in_ui": "boolean (可选，是否在抓包界面打开脚本弹窗并选中该规则)",
                "switch_ui": "boolean (可选，是否切换到抓包模式)"
            }),
            examples: || json!([{
                "action": "add",
                "name": "注入调试头",
                "url_pattern": "*httpbin.org*",
                "phase": "onRequest",
                "code": "function onRequest(ctx) { ctx.headers['X-MioWire-Rewrite'] = '1'; }"
            }]),
        },
        CapDef {
            name: "import_export_capture_har",
            category: "capture",
            summary: "导出已抓包请求为标准 HAR 1.2 JSON，或导入外部 HAR 1.2 文件到抓包列表并实时刷新界面。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "har", "import", "export"],
            keywords: "抓包 har 导出 导入 归档 export import capture har json",
            include_dsl: false,
            parameters: || json!({
                "action": "export | import (必填)",
                "har_json": "string (action=import 时必填，HAR 1.2 JSON 字符串)",
                "limit": "integer (可选，导出条数上限，默认 200)",
                "switch_ui": "boolean (可选，import 后是否切换到抓包界面)"
            }),
            examples: || json!([{ "action": "export", "limit": 50 }]),
        },
        CapDef {
            name: "list_capture_flows",
            category: "capture",
            summary: "按关键词、域名、进程名、分类（http/json/ws/sse/error）、HTTP 方法或状态码范围检索最近抓包摘要及域名/进程统计。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "flows", "list", "search", "http", "ws", "sse"],
            keywords: "抓包 列表 搜索 请求 接口 报错 状态码 域名 进程 list capture flows http https ws sse",
            include_dsl: false,
            parameters: || json!({
                "search": "string (可选，匹配 URL、Host、Path、状态码或 Content-Type)",
                "search_body": "boolean (可选，是否同时搜索请求/响应 Body 文本，默认 false)",
                "category": "all | http | json | text | media | ws | sse | error (可选，默认 all)",
                "host": "string (可选，按域名过滤，如 api.example.com)",
                "process": "string (可选，按来源进程名过滤，如 chrome.exe)",
                "method": "string (可选，按 HTTP 方法过滤，如 GET / POST)",
                "status_min": "integer (可选，最小状态码，如 400 或 500)",
                "status_max": "integer (可选，最大状态码，如 599)",
                "only_errors": "boolean (可选，仅返回状态码 >=400 或传输报错的记录)",
                "limit": "integer (可选，1..100，默认 50)"
            }),
            examples: || json!([{ "host": "api.example.com", "only_errors": true, "limit": 20 }]),
        },
        CapDef {
            name: "get_capture_flow_detail",
            category: "capture",
            summary: "读取单条抓包记录的完整请求/响应头、Query、Cookie、解码后 Body 文本、WebSocket 帧、SSE 事件流与分段耗时（默认自动脱敏敏感凭证）。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "detail", "headers", "body", "timing", "ws", "sse"],
            keywords: "抓包 详情 请求头 响应头 请求体 响应体 body header cookie 耗时 ws sse flow detail",
            include_dsl: false,
            parameters: || json!({
                "flow_id": "integer (必填，抓包记录 ID)",
                "max_body_chars": "integer (可选，单侧 Body 最大返回字符数，默认 16384，上限 65536)",
                "include_frames": "boolean (可选，是否包含 WS 帧与 SSE 事件，默认 true)",
                "select_in_ui": "boolean (可选，是否在界面中定位并打开该条详情抽屉，默认 false)"
            }),
            examples: || json!([{ "flow_id": 12, "max_body_chars": 16384 }]),
        },
        CapDef {
            name: "clear_capture_flows",
            category: "capture",
            summary: "清空全部抓包记录（传 all=true）或删除指定单条抓包记录（传 flow_id）并回收本地缓存。",
            mutating: true,
            dangerous: true,
            tags: &["capture", "clear", "delete"],
            keywords: "清空 删除 抓包 记录 clear delete capture flows",
            include_dsl: false,
            parameters: || json!({
                "flow_id": "integer (可选，仅删除指定记录)",
                "all": "boolean (可选，清空全部记录时须传 true)"
            }),
            examples: || json!([{ "all": true }]),
        },
        CapDef {
            name: "replay_capture_flow",
            category: "capture",
            summary: "原样重发已有抓包请求，或覆盖 Method / URL / Headers / Body 后发送调试请求，新事务自动记入抓包列表并返回新记录摘要。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "replay", "repeat", "request", "debug"],
            keywords: "重发 重放 发送 调试 修改请求 replay repeat request capture",
            include_dsl: false,
            parameters: || json!({
                "flow_id": "integer (可选，基于该抓包记录重发；未覆盖的原始请求头会自动保留)",
                "method": "string (可选，HTTP 方法，如 GET / POST)",
                "url": "string (无 flow_id 时必填，完整 http:// 或 https:// URL)",
                "headers": "object | Array<{name, value}> (可选，附加或覆盖的请求头)",
                "body": "string (可选，覆盖请求体文本)"
            }),
            examples: || json!([{ "flow_id": 12, "body": "{\"retry\":true}" }]),
        },
        CapDef {
            name: "export_capture_curl",
            category: "capture",
            summary: "将指定抓包请求导出为 cURL 命令行字符串（遵循抓包凭证自动脱敏开关）。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "curl", "export"],
            keywords: "导出 复制 curl 命令 export capture curl",
            include_dsl: false,
            parameters: || json!({ "flow_id": "integer (必填，抓包记录 ID)" }),
            examples: || json!([{ "flow_id": 12 }]),
        },
        CapDef {
            name: "list_api_collections",
            category: "api",
            summary: "列出接口调试工作台的目录树、已保存请求、当前激活环境及环境变量列表（secret 类型变量自动掩码）。",
            mutating: false,
            dangerous: false,
            tags: &["api", "collection", "environment", "list"],
            keywords: "接口 调试 集合 文件夹 环境变量 列表 api lab collection env list",
            include_dsl: false,
            parameters: || json!({
                "folder_id": "string (可选，按目录 ID 过滤)"
            }),
            examples: || json!([{}]),
        },
        CapDef {
            name: "save_api_request",
            category: "api",
            summary: "向接口集合新增或更新请求（完整支持鉴权、声明式断言、变量提取、文档与目录树），也可从 cURL / OpenAPI JSON / 抓包流 ID 导入并同步已打开标签页。",
            mutating: true,
            dangerous: false,
            tags: &["api", "collection", "save", "import", "curl", "openapi", "capture"],
            keywords: "保存 导入 接口 集合 curl openapi swagger 抓包 鉴权 断言 提取 save api request collection",
            include_dsl: false,
            parameters: || json!({
                "request_id": "string (可选，传入则更新已有请求并实时同步已打开标签页)",
                "from_capture_flow_id": "integer (可选，从指定抓包记录直接转为集合接口)",
                "name": "string (新增请求时建议提供)",
                "folder_id": "string | null (可选，指定目标目录 ID，null 放到根目录)",
                "folder_name": "string (可选，按目录名查找或新建文件夹)",
                "method": "GET | POST | PUT | PATCH | DELETE | HEAD | OPTIONS | WS",
                "url": "string (支持 {{变量}} 占位符与 :pathParam)",
                "headers": "object | Array<{name, value}> (可选)",
                "body": "string (可选)",
                "body_mode": "none | json | urlencoded | multipart | raw (可选)",
                "auth": "object ({ type: 'none'|'bearer'|'basic'|'apikey', bearerToken?, basicUsername?, basicPassword?, apiKeyName?, apiKeyValue?, apiKeyIn? })",
                "assertions": "Array<{ name?, target: 'status'|'jsonpath'|'header'|'body'|'durationMs', expression?, op: 'eq'|'neq'|'contains'|'lt'|'gt'|'exists'|'notEmpty', expected?, enabled? }>",
                "extractions": "Array<{ variableKey, source: 'jsonpath'|'header'|'cookie', expression, enabled? }>",
                "options": "object ({ timeoutMs?, followRedirects?, verifyTls? })",
                "docs": "string (可选，接口 Markdown 说明文档)",
                "pre_script": "string (可选，QuickJS 前置签名脚本)",
                "post_script": "string (可选，QuickJS 响应断言/提变量脚本)",
                "curl": "string (可选，直接传 cURL 命令自动解析导入)",
                "openapi_json": "string (可选，OpenAPI 3.x / Postman JSON 导入)",
                "open_in_ui": "boolean (可选，是否在接口调试界面打开)"
            }),
            examples: || json!([{ "name": "健康检查", "method": "GET", "url": "{{base_url}}/api/ai/health", "open_in_ui": true }]),
        },
        CapDef {
            name: "run_api_request",
            category: "api",
            summary: "使用当前环境变量、鉴权、quickjs-jit 前/后置脚本及声明式断言执行已保存接口或临时请求，并实时同步打开的标签页结果与历史记录。",
            mutating: true,
            dangerous: false,
            tags: &["api", "run", "test", "script", "assertion"],
            keywords: "运行 执行 接口 测试 请求 断言 脚本 quickjs run api test request script",
            include_dsl: false,
            parameters: || json!({
                "request_id": "string (可选，按 ID 执行已保存接口；若界面已打开该接口将同步刷新其响应区)",
                "name": "string (可选，按名称匹配已保存接口)",
                "method": "string (临时请求或覆盖方法，如 GET/POST)",
                "url": "string (无 request_id/name 时必填，支持 {{变量}})",
                "params": "object | Array<{name, value}> (可选，附加/覆盖 Query 参数)",
                "headers": "object | Array<{name, value}> (可选)",
                "body": "string (可选)",
                "body_mode": "none | json | urlencoded | multipart | raw (可选)",
                "auth": "object (可选，临时覆盖鉴权配置)",
                "assertions": "Array<object> (可选，覆盖或追加声明式断言)",
                "extractions": "Array<object> (可选，覆盖声明式变量提取)",
                "pre_script": "string (可选，覆盖前置脚本)",
                "post_script": "string (可选，覆盖后置断言/提变量脚本)",
                "timeout_ms": "integer (可选，默认 30000)",
                "follow_redirects": "boolean (可选，默认 true)",
                "verify_tls": "boolean (可选，默认 true；自签名本地 HTTPS 可传 false)",
                "open_in_ui": "boolean (可选，执行后切换界面并展示该请求与实时响应结果)"
            }),
            examples: || json!([{ "method": "GET", "url": "https://httpbin.org/get", "post_script": "ctx.test('status 200', () => ctx.expect(ctx.response.status).toBe(200));" }]),
        },
        CapDef {
            name: "manage_api_folder",
            category: "api",
            summary: "创建、重命名、移动、展开/折叠、删除接口集合目录，或配置目录级公共 QuickJS 前置/后置脚本。",
            mutating: true,
            dangerous: false,
            tags: &["api", "folder", "collection", "script", "tree"],
            keywords: "目录 文件夹 集合 分组 公共脚本 移动 排序 重命名 api folder collection tree script",
            include_dsl: false,
            parameters: || json!({
                "action": "list | create | rename | update_scripts | move | delete | toggle_expand | open_script_dialog (默认 list)",
                "folder_id": "string (除 list/create 外通常必填)",
                "name": "string (create/rename 必填)",
                "parent_id": "string | null (create/move 可选，父目录 ID)",
                "position": "inside | before | after (move 可选，默认 inside)",
                "pre_script": "string (update_scripts 可选，QuickJS 目录前置脚本)",
                "post_script": "string (update_scripts 可选，QuickJS 目录后置脚本)",
                "expanded": "boolean (toggle_expand 可选)",
                "open_in_ui": "boolean (可选，切换到接口调试模式并展开目标目录)"
            }),
            examples: || json!([{ "action": "create", "name": "用户中心" }]),
        },
        CapDef {
            name: "delete_api_request",
            category: "api",
            summary: "删除已保存的接口，关闭接口调试标签页，或清空请求历史记录（危险操作建议先 dryRun）。",
            mutating: true,
            dangerous: true,
            tags: &["api", "delete", "history", "tab"],
            keywords: "删除 移除 清空 接口 历史 标签页 delete api request history tab",
            include_dsl: false,
            parameters: || json!({
                "action": "delete_request | close_tab | clear_history (必填)",
                "request_id": "string (action=delete_request 必填)",
                "tab_id": "string (action=close_tab 必填)"
            }),
            examples: || json!([{ "action": "clear_history" }]),
        },
        CapDef {
            name: "manage_api_environment",
            category: "api",
            summary: "查看/切换激活环境、增删改环境变量（含 Postman 环境 JSON 导入）、全局变量、运行时提取变量及 Cookie 罐，顶部环境切换器与面板实时同步。",
            mutating: true,
            dangerous: false,
            tags: &["api", "environment", "variable", "cookie", "postman"],
            keywords: "环境 切换 变量 全局变量 运行时变量 cookie postman environment vars",
            include_dsl: false,
            parameters: || json!({
                "action": "list | set_active | upsert_env | delete_env | import_postman_env | set_global_vars | clear_runtime_vars | clear_cookies (默认 list)",
                "env_id": "string | null (set_active/upsert_env/delete_env 可选或必填)",
                "name": "string (upsert_env 新建环境名称)",
                "is_production": "boolean (可选，标记生产环境，修改请求触发安全确认)",
                "color": "green | blue | orange | red | purple | cyan (可选)",
                "variables": "Array<{key, value, enabled?, secret?}> | object (upsert_env 或 set_global_vars 使用)",
                "postman_env_json": "string (action=import_postman_env 必填)"
            }),
            examples: || json!([{ "action": "upsert_env", "name": "Staging", "variables": { "base_url": "https://staging.example.com" } }]),
        },
        CapDef {
            name: "validate_js_script",
            category: "api",
            summary: "使用 MioWire 内置 QuickJS 引擎即时预编译校验抓包重写脚本、接口前置/后置脚本或目录公共脚本的语法错误与入口函数。",
            mutating: false,
            dangerous: false,
            tags: &["script", "quickjs", "validate", "lint"],
            keywords: "校验 脚本 语法 编译 quickjs validate syntax lint",
            include_dsl: false,
            parameters: || json!({
                "kind": "capture | api_pre | api_post | api_folder_pre | api_folder_post (必填)",
                "code": "string (必填，要检查的 JavaScript 代码)"
            }),
            examples: || json!([{ "kind": "api_post", "code": "ctx.test('ok', () => ctx.expect(ctx.response.status).toBe(200));" }]),
        },
        CapDef {
            name: "generate_api_code",
            category: "api",
            summary: "将已保存接口、指定抓包请求或临时请求描述导出为 cURL / JavaScript fetch / Python requests / Rust reqwest 代码片段。",
            mutating: false,
            dangerous: false,
            tags: &["api", "code", "curl", "fetch", "python", "rust"],
            keywords: "生成 代码 片段 curl fetch python rust reqwest generate code",
            include_dsl: false,
            parameters: || json!({
                "target": "curl | fetch | python | rust (可选，默认 curl)",
                "request_id": "string (可选，基于已保存接口生成)",
                "from_capture_flow_id": "integer (可选，基于指定抓包流生成)",
                "method": "string (临时请求可传，默认 GET)",
                "url": "string (临时请求可传)",
                "headers": "object | Array<{name, value}> (可选)",
                "body": "string (可选)",
                "body_mode": "none | json | urlencoded | multipart | raw (可选)"
            }),
            examples: || json!([{ "target": "curl", "method": "GET", "url": "https://httpbin.org/get" }]),
        },
    ];
    CAPS
}

fn find_capability(name: &str) -> Option<&'static CapDef> {
    capabilities().iter().find(|c| c.name == name)
}

fn compact_capabilities_json() -> Value {
    Value::Array(
        capabilities()
            .iter()
            .map(|c| {
                json!({
                    "name": c.name,
                    "category": c.category,
                    "summary": c.summary,
                    "mutating": c.mutating,
                    "dangerous": c.dangerous,
                    "tags": c.tags
                })
            })
            .collect(),
    )
}

fn recommend_capabilities_json(intent: &str) -> Value {
    let trimmed = intent.trim().to_ascii_lowercase();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();

    let mut scored: Vec<(i32, &'static CapDef)> = capabilities()
        .iter()
        .filter_map(|c| {
            if trimmed.is_empty() {
                return Some((1, c));
            }
            let haystack = format!(
                "{} {} {} {} {}",
                c.name,
                c.category,
                c.summary,
                c.tags.join(" "),
                c.keywords
            )
            .to_ascii_lowercase();

            let mut score = 0i32;
            if haystack.contains(&trimmed) {
                score += 10;
            }
            for tok in &tokens {
                if haystack.contains(tok) {
                    score += 4;
                }
            }
            // Match individual CJK characters / 2-grams so phrases like "给应用限速" hit
            if score == 0 {
                let chars: Vec<char> = trimmed.chars().filter(|ch| !ch.is_whitespace()).collect();
                for w in chars.windows(2) {
                    let gram: String = w.iter().collect();
                    if haystack.contains(&gram) {
                        score += 2;
                    }
                }
            }
            if score > 0 { Some((score, c)) } else { None }
        })
        .collect();

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(b.1.name)));
    let top: Vec<Value> = scored
        .into_iter()
        .take(10)
        .map(|(_, c)| {
            json!({
                "name": c.name,
                "category": c.category,
                "summary": c.summary,
                "mutating": c.mutating,
                "dangerous": c.dangerous,
                "tags": c.tags
            })
        })
        .collect();
    Value::Array(top)
}

fn capability_detail_json(name: &str) -> Option<Value> {
    let c = find_capability(name)?;
    let mut obj = json!({
        "name": c.name,
        "category": c.category,
        "summary": c.summary,
        "mutating": c.mutating,
        "dangerous": c.dangerous,
        "tags": c.tags,
        "parameters": (c.parameters)(),
        "examples": (c.examples)()
    });
    if c.include_dsl {
        obj["dsl_reference"] = build_dsl_reference_json();
    }
    Some(obj)
}

fn build_dsl_reference_json() -> Value {
    json!({
        "syntax": "Cloudflare Wirefilter DSL (with Wireshark field aliases)",
        "fields": [
            "app", "proc.path", "proc.parent", "proc.tree", "pid",
            "dst.ip", "src.ip", "dst.domain", "dst.port", "src.port",
            "tcp.dstport", "tcp.srcport", "udp.dstport", "udp.srcport",
            "proto", "dir", "outbound", "inbound", "tcp", "udp", "icmp",
            "ipv4", "ipv6", "is_lan", "is_dns", "pkt.len",
            "tcp.flags.syn", "tcp.flags.ack", "tcp.flags.rst", "tcp.flags.fin"
        ],
        "wireshark_aliases": [
            "ip.dst -> dst.ip",
            "ip.src -> src.ip",
            "http.host / tls.handshake.extensions_server_name -> dst.domain",
            "frame.len -> pkt.len",
            "tcp.flags.reset -> tcp.flags.rst"
        ],
        "named_lists": ["$lan", "$public", "$private", "$loopback", "$linklocal", "$multicast"],
        "operators_and_functions": [
            "== != > >= < <= and or not",
            "contains, wildcard, matches, in {80 443 8000..9000}",
            "starts_with(x, \"p\"), ends_with(x, \"s\"), lower(x), len(x)",
            "cidr(dst.ip, 24, 64), any(proc.tree[*] == \"pwsh.exe\")",
            "raw Windows paths: r#\"C:\\Program Files\"#"
        ]
    })
}

pub fn render_skill_markdown() -> String {
    r##"---
name: miowire
description: 通过 MioWire 本地 HTTP API 发现并操作当前电脑上的网络控流（管道、应用限速、Wirefilter 规则、连接诊断）、网络抓包（MITM 代理、重放、cURL 导出）与接口调试（集合、环境变量、QuickJS 脚本测试）。能力目录与参数规范由 API 动态发现，不在本 skill 中硬编码端口或全量参数清单。
---

# MioWire AI API

先确认 MioWire 的本地 AI HTTP API 已在“设置 → AI 代理访问 (Local API + Skill)”开启。默认在本机回环地址 `127.0.0.1` 的 `47320–47329` 端口范围内自动挑选可用端口（设置页显示实际端口），也可用环境变量 `MIOWIRE_AI_API_PORT` 指定固定端口。**不要硬编码端口，必须先探测 `/api/ai/health`。**

## 能力范围概览

- **全局控流、界面导航与偏好**：查看/启停流量引擎、切换全局直通与临时倒计时，即时切换三大模式/设置页/标签与 UI 布局（如侧边栏折叠、分栏方向），修改 LAN/DNS 绕过、安全阀、导入导出与重置配置。
- **管道与应用限速**：查询、增删改可复用弱网管道与进程/进程树规则（含子进程继承、阻断与目录通配）。
- **Wirefilter 规则与诊断**：通过 Wirefilter 表达式（与 Wireshark 常用别名）增删改排优先级，校验语法、查询活跃连接并追踪分层命中链路。
- **网络抓包、重写脚本与 HAR**：查询/启停抓包代理与录制、串联 Clash/v2rayN 二级代理、配置 QUIC 自动降级与透传白名单、管理 QuickJS 请求/响应重写脚本、导入导出 HAR 1.2、检索与分析流详情、重发请求与导出 cURL。
- **接口调试、环境与脚本**：管理目录树与目录公共脚本、全字段保存与从抓包/cURL/OpenAPI 导入接口、管理环境/全局/运行时变量与 Cookie、预校验 QuickJS 脚本语法、生成多语言请求代码并用内置 `quickjs-jit` 前/后置脚本执行与同步 UI 结果。

以上是能力范围概览，完整能力清单、参数 schema 与 DSL 参考均以 API 实时返回为准；调用前必须通过发现接口确认参数，不得猜测未提供的字段或接口。

## 服务发现（先确定地址与实例，再调用）

1. 若用户或设置页已给出当前地址，先校验该地址；若设置了 `MIOWIRE_AI_API_PORT`，优先请求该端口。否则探测 `http://127.0.0.1:47320/api/ai/health` 到 `http://127.0.0.1:47329/api/ai/health`。每次请求超时不超过 1 秒。
2. 仅接受 HTTP 200 且响应满足 `ok == true`、`data.service == "miowire"`、`data.api_version == "1"` 并包含非空 `data.instance_id` 的端口；连接被拒绝、非 JSON 或其他程序占用直接跳过。
3. 整个范围扫描后仍无可用实例时，请提示用户在 MioWire「设置 → AI 代理访问」中开启本地 AI HTTP API。后续执行均须锁定同一个 `instance_id` 并复用该地址；若连接中断需重新发现，不盲目重放写操作。

## 固定调用流程

1. `GET /api/ai/health`：确认服务健康与 `instance_id`。
2. `GET /api/ai/scope`：读取当前 MioWire 模式/页面、流控引擎与抓包代理状态及摘要计数。
3. `GET /api/ai/capabilities/recommend?intent=<关键词>`（或 `GET /api/ai/capabilities`）：按意图发现候选能力名称，不凭印象猜测能力名。
4. `GET /api/ai/capabilities/{name}`：读取参数 schema、默认值与示例；涉及表达式时同时查阅返回的 `dsl_reference` 或 `GET /api/ai/dsl`。
5. `POST /api/ai/invoke?mode=dryRun`：对写操作先做参数与前置条件预检（校验目标是否存在、表达式语法、Root CA 提示及 `dangerous` / `would_change` 影响）。
6. `POST /api/ai/invoke`：预检通过后再正式执行（传入同一个 `instance_id`）。界面会随操作实时刷新，最后可通过只读查询确认最新状态。

## 请求与响应格式

```json
POST /api/ai/invoke
Content-Type: application/json

{
  "instance_id": "从 /api/ai/health 获取的实例 ID",
  "capability": "从 API 发现的能力名",
  "arguments": {}
}
```

所有响应统一包裹在 `{ "ok": true|false, "request_id": "req_...", "data": ..., "error": { "code", "message", "details" } | null }` 中。

## 安全边界

- 修改或覆盖用户已有规则前，先调用 `scope` / 列表能力核对现网配置。
- 当 dryRun 或能力目录标明 `dangerous: true`（例如删除管道/应用/规则、清空全部抓包记录、`action: "block"` 阻断或全局关闭引擎）时，执行前先向用户确认意图与目标。
- 抓包 Root CA 证书安装必须由用户在抓包界面手动完成，API 不会静默安装；且抓包详情与导出 cURL 默认开启敏感凭证脱敏，仅可在“设置 → AI 代理访问”由用户手动开关。
- 除非用户明确要求对局域网或 DNS 限速，否则保持 `bypassLan` 与 `bypassDns` 开启。
"##
    .to_owned()
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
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
        assert_eq!(caps_arr.len(), 41);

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
