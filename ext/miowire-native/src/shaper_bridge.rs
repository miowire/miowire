//! NSH native bridge exposing real WinDivert 2.2 `TrafficEngine` control & UAC-free helper IPC.

use std::sync::{Mutex, OnceLock};

use miowire_engine::ShaperRuntime;
use miowire_engine::helper::{
    active_daemon_session, cached_helper_registered, install_helper_task, is_daemon_available,
    is_elevated, is_helper_task_registered, launch_daemon, query_daemon_status,
    query_daemon_telemetry, set_daemon_session, stop_daemon, sync_daemon_policy,
    uninstall_helper_task,
};
use miowire_engine::policy::{EnginePolicySnapshot, EngineRuntimeStatus, EngineTrafficSnapshot};
use nsh_core::prelude::*;

/// Live WinDivert 2.2 driver, privilege helper, and packet shaping counters exposed to TSX.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DriverStatus {
    /// Whether WinDivert packet interception is actively running.
    pub active: bool,
    /// Execution mode (`"in_process"` | `"daemon"` | `"monitor_only"`).
    pub mode: String,
    /// Whether the GUI process itself holds Administrator privileges.
    pub is_elevated: bool,
    /// Whether the Windows UAC-free Scheduled Task helper is registered for this user.
    pub helper_registered: bool,
    /// Whether `miowire-daemon.exe` binary was located.
    pub daemon_available: bool,
    /// Running elevated daemon PID when active in `"daemon"` mode.
    pub daemon_pid: Option<u32>,
    /// Whether `WinDivert.dll` and `WinDivert64.sys` were found in driver dir.
    pub driver_files_present: bool,
    /// Whether `WinDivert64.sys` passed native Authenticode signature verification.
    pub driver_signature_valid: bool,
    /// Resolved directory containing `WinDivert.dll` and `WinDivert64.sys`.
    pub driver_dir: String,
    /// Driver version label.
    pub driver_version: String,
    /// Total packets fast-bypassed without impairment.
    pub packets_passed: f64,
    /// Total packets processed through active shaping rules/apps.
    pub packets_shaped: f64,
    /// Total packets delayed via high-resolution timer queue.
    pub packets_delayed: f64,
    /// Total packets dropped (uniform/burst/tail-drop).
    pub packets_dropped: f64,
    /// Total packets blocked by firewall rules/pipes.
    pub packets_blocked: f64,
    /// Currently buffered bytes waiting in the TX delay queue.
    pub queued_bytes: f64,
    /// Number of tracked 5-tuple -> PID flows.
    pub flow_entries: u32,
    /// Number of passively snooped DNS IP -> domain mappings.
    pub dns_cache_entries: u32,
    /// Compiled active Wirefilter rules count.
    pub active_rules: u32,
    /// Compiled active application rules count.
    pub active_apps: u32,
    /// Most recent driver/elevation error message, if any.
    pub last_error: Option<String>,
}

/// Result of an explicit driver start, stop, or Scheduled Task helper operation.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DriverActionResult {
    /// Whether the requested operation succeeded.
    pub ok: bool,
    /// Human-readable status summary.
    pub message: String,
    /// Updated driver status snapshot.
    pub status: DriverStatus,
}

fn in_process_runtime() -> &'static ShaperRuntime {
    static RT: OnceLock<ShaperRuntime> = OnceLock::new();
    RT.get_or_init(ShaperRuntime::new)
}

fn last_error_slot() -> &'static Mutex<Option<String>> {
    static ERR: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    ERR.get_or_init(|| Mutex::new(None))
}

fn set_last_error(msg: Option<String>) {
    if let Ok(mut g) = last_error_slot().lock() {
        *g = msg;
    }
}

fn ensure_helper_probed_once() -> bool {
    static INIT: OnceLock<()> = OnceLock::new();
    INIT.get_or_init(|| {
        let _ = is_helper_task_registered();
    });
    cached_helper_registered()
}

fn from_engine_status(s: EngineRuntimeStatus) -> DriverStatus {
    DriverStatus {
        active: s.active,
        mode: s.mode,
        is_elevated: s.is_elevated,
        helper_registered: s.helper_registered,
        daemon_available: s.daemon_available,
        daemon_pid: s.daemon_pid,
        driver_files_present: s.driver_files_present,
        driver_signature_valid: s.driver_signature_valid,
        driver_dir: s.driver_dir,
        driver_version: s.driver_version,
        packets_passed: s.packets_passed as f64,
        packets_shaped: s.packets_shaped as f64,
        packets_delayed: s.packets_delayed as f64,
        packets_dropped: s.packets_dropped as f64,
        packets_blocked: s.packets_blocked as f64,
        queued_bytes: s.queued_bytes as f64,
        flow_entries: s.flow_entries,
        dns_cache_entries: s.dns_cache_entries,
        active_rules: s.active_rules,
        active_apps: s.active_apps,
        last_error: s.last_error,
    }
}

fn collect_status(refresh_task: bool) -> DriverStatus {
    let helper_reg = if refresh_task {
        is_helper_task_registered()
    } else {
        ensure_helper_probed_once()
    };
    let elevated = is_elevated();
    let daemon_avail = is_daemon_available();

    let rt = in_process_runtime();
    if rt.is_active() {
        return from_engine_status(rt.status("in_process", elevated, helper_reg, daemon_avail, None));
    }

    if let Some(session) = active_daemon_session() {
        if let Ok(mut st) = query_daemon_status(&session) {
            st.helper_registered = helper_reg;
            st.daemon_available = daemon_avail;
            return from_engine_status(st);
        }
        set_daemon_session(None);
    }

    let mut st = rt.status("monitor_only", elevated, helper_reg, daemon_avail, None);
    if st.last_error.is_none() {
        st.last_error = last_error_slot().lock().ok().and_then(|g| g.clone());
    }
    from_engine_status(st)
}

fn apply_policy_sync(policy_json: &str, allow_auto_start: bool, allow_uac: bool) -> Result<DriverStatus, String> {
    let snap: EnginePolicySnapshot = serde_json::from_str(policy_json)
        .map_err(|e| format!("策略 JSON 解析失败: {e}"))?;

    let helper_reg = ensure_helper_probed_once();
    let elevated = is_elevated();
    let rt = in_process_runtime();

    if rt.is_active() {
        rt.update_policy(&snap);
        if !snap.engine_running {
            rt.stop();
        }
        return Ok(collect_status(false));
    }

    if let Some(session) = active_daemon_session() {
        match sync_daemon_policy(&session, &snap) {
            Ok(mut st) => {
                st.helper_registered = helper_reg;
                st.daemon_available = is_daemon_available();
                set_last_error(st.last_error.clone());
                return Ok(from_engine_status(st));
            }
            Err(_) => {
                set_daemon_session(None);
            }
        }
    }

    if snap.engine_running && allow_auto_start && !snap.global_bypass {
        if elevated {
            rt.update_policy(&snap);
            if let Err(err) = rt.start() {
                set_last_error(Some(err.clone()));
                return Err(err);
            }
            set_last_error(None);
            return Ok(collect_status(false));
        }
        if helper_reg || allow_uac {
            let session = match launch_daemon(allow_uac) {
                Ok(s) => s,
                Err(err) => {
                    set_last_error(Some(err.clone()));
                    return Err(err);
                }
            };
            match sync_daemon_policy(&session, &snap) {
                Ok(mut st) => {
                    st.helper_registered = is_helper_task_registered();
                    st.daemon_available = is_daemon_available();
                    set_last_error(st.last_error.clone());
                    return Ok(from_engine_status(st));
                }
                Err(err) => {
                    set_last_error(Some(err.clone()));
                    return Err(err);
                }
            }
        }
    }

    rt.update_policy(&snap);
    Ok(collect_status(false))
}

pub(crate) fn snapshot_engine_telemetry() -> Option<EngineTrafficSnapshot> {
    let rt = in_process_runtime();
    if rt.is_active() {
        return Some(rt.snapshot_traffic_rates());
    }
    if let Some(session) = active_daemon_session() {
        if let Ok(snap) = query_daemon_telemetry(&session) {
            return Some(snap);
        }
    }
    None
}

/// Real WinDivert 2.2 packet shaping & privilege separation controller.
#[module]
pub struct TrafficEngine;

#[module]
impl TrafficEngine {
    /// Returns live WinDivert 2.2 driver verification, elevation state, and packet counters.
    pub fn get_status() -> DriverStatus {
        collect_status(false)
    }

    /// Re-queries Windows Scheduled Task helper registration & driver status.
    pub fn refresh_status() -> DriverStatus {
        collect_status(true)
    }

    /// Atomically compiles and applies updated policy JSON without triggering UAC dialogs.
    pub fn sync_policy(policy_json: String) -> DriverStatus {
        match apply_policy_sync(&policy_json, true, false) {
            Ok(st) => st,
            Err(err) => {
                set_last_error(Some(err));
                collect_status(false)
            }
        }
    }

    /// Explicitly starts WinDivert packet shaping (in-process if elevated, via Scheduled Task, or UAC if `allow_uac`).
    pub async fn start_engine(policy_json: String, allow_uac: bool) -> DriverActionResult {
        blocking(move || match apply_policy_sync(&policy_json, true, allow_uac) {
            Ok(st) => {
                let msg = if st.active {
                    format!("WinDivert 2.2 数据面已激活（{}）", st.mode)
                } else {
                    "当前处于监控模式（需要管理员权限或先安装免 UAC 计划任务助手）".to_owned()
                };
                DriverActionResult {
                    ok: st.active,
                    message: msg,
                    status: st,
                }
            }
            Err(err) => DriverActionResult {
                ok: false,
                message: err,
                status: collect_status(false),
            },
        })
        .await
        .unwrap_or_else(|e| DriverActionResult {
            ok: false,
            message: format!("启动驱动任务失败: {e}"),
            status: collect_status(false),
        })
    }

    /// Stops active WinDivert handles (in-process and daemon) and restores direct pass-through.
    pub fn stop_engine() -> DriverActionResult {
        in_process_runtime().stop();
        let _ = stop_daemon();
        set_last_error(None);
        let st = collect_status(false);
        DriverActionResult {
            ok: true,
            message: "已释放全部 WinDivert 句柄并恢复系统直连".to_owned(),
            status: st,
        }
    }

    /// Installs the per-user Windows Scheduled Task (`RunLevel: HighestAvailable`) for UAC-free startup.
    pub async fn install_helper_task() -> DriverActionResult {
        blocking(|| match install_helper_task() {
            Ok(()) => {
                set_last_error(None);
                let st = collect_status(true);
                DriverActionResult {
                    ok: true,
                    message: "免 UAC 计划任务后台助手安装成功".to_owned(),
                    status: st,
                }
            }
            Err(err) => {
                set_last_error(Some(err.clone()));
                DriverActionResult {
                    ok: false,
                    message: err,
                    status: collect_status(true),
                }
            }
        })
        .await
        .unwrap_or_else(|e| DriverActionResult {
            ok: false,
            message: format!("安装计划任务异常: {e}"),
            status: collect_status(false),
        })
    }

    /// Stops any active daemon and removes the per-user Windows Scheduled Task.
    pub async fn uninstall_helper_task() -> DriverActionResult {
        blocking(|| {
            let _ = stop_daemon();
            match uninstall_helper_task() {
                Ok(()) => {
                    set_last_error(None);
                    let st = collect_status(true);
                    DriverActionResult {
                        ok: true,
                        message: "已卸载免 UAC 计划任务后台助手".to_owned(),
                        status: st,
                    }
                }
                Err(err) => {
                    set_last_error(Some(err.clone()));
                    DriverActionResult {
                        ok: false,
                        message: err,
                        status: collect_status(true),
                    }
                }
            }
        })
        .await
        .unwrap_or_else(|e| DriverActionResult {
            ok: false,
            message: format!("卸载计划任务异常: {e}"),
            status: collect_status(false),
        })
    }
}
