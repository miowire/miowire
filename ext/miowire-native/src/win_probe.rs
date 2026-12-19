use nsh_core::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

static TELEMETRY_ACTIVE: AtomicBool = AtomicBool::new(true);

/// Deduplicated running application process entry for the Add App picker.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ProcessEntry {
    /// Executable file name (e.g. "chrome.exe").
    pub name: String,
    /// Full path when accessible, or executable name fallback.
    pub exe_path: String,
    /// Primary representative PID.
    pub pid: u32,
    /// Parent PID of the primary representative instance.
    pub parent_pid: u32,
    /// Number of additional child/sibling instances beyond the primary PID.
    pub child_count: u32,
    /// Whether the full filesystem path was resolved.
    pub has_full_path: bool,
}

/// Raw OS process node used to track parent/child process trees for configured apps.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct RawProcessNode {
    /// Process identifier.
    pub pid: u32,
    /// Parent process identifier.
    pub parent_pid: u32,
    /// Executable file name.
    pub name: String,
    /// Full executable path or name fallback.
    pub exe_path: String,
}

/// Active TCP or active UDP/QUIC network flow mapped to an owning OS process.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LiveConnEntry {
    /// Stable socket identity key (`proto-pid-localPort-remoteAddr-remotePort`).
    pub id: String,
    /// Owning process PID.
    pub pid: u32,
    /// Owning process name.
    pub app_name: String,
    /// Full path of owning process or name fallback.
    pub exe_path: String,
    /// Parent process name when resolved and distinct.
    pub parent_app_name: Option<String>,
    /// Transport protocol ("TCP" | "UDP" | "ICMP").
    pub protocol: String,
    /// Local IPv4/IPv6 address string.
    pub local_addr: String,
    /// Local port.
    pub local_port: u32,
    /// Remote IPv4/IPv6 address string.
    pub remote_addr: String,
    /// Remote port.
    pub remote_port: u32,
    /// Whether remote IP belongs to RFC1918/loopback/link-local LAN range.
    pub is_lan: bool,
    /// Measured live download rate on this socket/flow (bytes/sec).
    pub live_down_bps: f64,
    /// Measured live upload rate on this socket/flow (bytes/sec).
    pub live_up_bps: f64,
    /// Passively snooped remote domain name if resolved.
    pub remote_domain: Option<String>,
}

/// Per-application aggregated network telemetry and live speed snapshot.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AppTrafficEntry {
    /// Stable normalized grouping key (lowercased full path or process name).
    pub app_key: String,
    /// Executable file name (e.g. "chrome.exe").
    pub name: String,
    /// Full path when resolved, or process name fallback.
    pub exe_path: String,
    /// Primary representative PID.
    pub pid: u32,
    /// Number of running instances merged into this application entry.
    pub process_count: u32,
    /// Total active remote TCP sockets owned by this application.
    pub connection_count: u32,
    /// Active LAN/loopback sockets owned by this application.
    pub lan_connection_count: u32,
    /// Active WAN/Internet sockets owned by this application.
    pub wan_connection_count: u32,
    /// Measured live download rate in bytes per second (ETW).
    pub live_down_bps: f64,
    /// Measured live upload rate in bytes per second (ETW).
    pub live_up_bps: f64,
    /// Cumulative download bytes observed in this session (ETW).
    pub total_down_bytes: f64,
    /// Cumulative upload bytes observed in this session (ETW).
    pub total_up_bytes: f64,
    /// Whether the full filesystem path was resolved.
    pub has_full_path: bool,
}

/// Combined real Windows network throughput, per-app rates, socket table, and process snapshot.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct NetworkSample {
    /// Measured physical/active NIC download throughput in bytes per second.
    pub total_down_bps: f64,
    /// Measured physical/active NIC upload throughput in bytes per second.
    pub total_up_bps: f64,
    /// Active remote TCP connections mapped to owning processes.
    pub connections: Vec<LiveConnEntry>,
    /// Aggregated per-application traffic summary sorted by bandwidth/connections.
    pub app_traffic: Vec<AppTrafficEntry>,
    /// Data source for per-app live speeds (`"etw"` | `"needs_elevation"` | `"unsupported"`).
    pub per_app_speed_source: String,
    /// Deduplicated running processes.
    pub processes: Vec<ProcessEntry>,
    /// Full raw process list for parent-child matching.
    pub raw_processes: Vec<RawProcessNode>,
}

/// Real Windows system telemetry and native file/directory picker bridge.
#[module]
pub struct SystemProbe;

#[module]
impl SystemProbe {
    /// Enumerates all running OS processes with resolved executable paths.
    pub async fn list_processes() -> Vec<ProcessEntry> {
        blocking(platform::list_processes_sync)
            .await
            .unwrap_or_default()
    }

    /// Samples real NIC throughput delta (bytes/sec), per-app ETW rates, TCP sockets, and processes.
    pub async fn sample_network() -> NetworkSample {
        Self::sample_network_tiered("full_picker".to_owned()).await
    }

    /// Samples Windows network telemetry at the requested detail tier:
    /// `"minimal"` (NIC throughput only), `"apps"` (+ cached processes & ETW app traffic),
    /// `"full"` (+ active TCP connections), or `"full_picker"` (+ deduped process picker list).
    pub async fn sample_network_tiered(mode: String) -> NetworkSample {
        blocking(move || platform::sample_network_tiered_sync(&mode))
            .await
            .unwrap_or_else(|_| NetworkSample {
                total_down_bps: 0.0,
                total_up_bps: 0.0,
                connections: Vec::new(),
                app_traffic: Vec::new(),
                per_app_speed_source: "unsupported".to_owned(),
                processes: Vec::new(),
                raw_processes: Vec::new(),
            })
    }

    /// Enables or suspends native background ETW accumulation and clears stale delta baselines on pause.
    pub fn set_telemetry_active(active: bool) {
        TELEMETRY_ACTIVE.store(active, Ordering::Relaxed);
        if !active {
            platform::reset_telemetry_baselines();
        }
    }

    /// Opens the native executable file picker and returns the selected path, if any.
    pub async fn pick_executable() -> Option<String> {
        blocking(platform::pick_executable_sync)
            .await
            .unwrap_or(None)
    }

    /// Opens the native directory browser and returns the selected folder path, if any.
    pub async fn pick_directory() -> Option<String> {
        blocking(platform::pick_directory_sync)
            .await
            .unwrap_or(None)
    }
}

/// Monotonic generation-based cache mapping `(pid, lowercase_name)` to resolved executable path.
#[derive(Debug, Default)]
pub(crate) struct PidPathCache {
    generation: u64,
    entries: HashMap<(u32, String), (u64, String)>,
}

impl PidPathCache {
    pub(crate) fn begin_frame(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.generation
    }

    pub(crate) fn resolve<F>(&mut self, pid: u32, name: &str, frame_gen: u64, lookup: F) -> String
    where
        F: FnOnce(u32) -> Option<String>,
    {
        let key = (pid, name.to_lowercase());
        if let Some((entry_gen, cached_path)) = self.entries.get_mut(&key) {
            *entry_gen = frame_gen;
            return cached_path.clone();
        }
        let resolved = lookup(pid).unwrap_or_else(|| name.to_owned());
        self.entries.insert(key, (frame_gen, resolved.clone()));
        resolved
    }

    pub(crate) fn prune_stale(&mut self, frame_gen: u64) {
        self.entries.retain(|_, (entry_gen, _)| *entry_gen == frame_gen);
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }
}

/// Drops ETW byte counters for PIDs that are no longer running to keep memory bounded.
pub(crate) fn prune_totals_to_live_pids(
    totals: &mut HashMap<u32, (u64, u64)>,
    live_pids: &HashSet<u32>,
) {
    totals.retain(|pid, _| live_pids.contains(pid));
}

/// 5-tuple flow identity parsed from ETW or engine telemetry snapshots.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct EtwFlowKey {
    pub pid: u32,
    pub proto: &'static str,
    pub local_addr: String,
    pub local_port: u16,
    pub remote_addr: String,
    pub remote_port: u16,
}

#[derive(Debug, Clone)]
pub(crate) struct FlowMetricEntry {
    pub pid: u32,
    pub proto: String,
    pub local_addr: String,
    pub local_port: u16,
    pub remote_addr: String,
    pub remote_port: u16,
    pub remote_domain: Option<String>,
    pub down_bps: f64,
    pub up_bps: f64,
}

/// Parses `Microsoft-Windows-Kernel-Network` ETW Send/Recv events into `(pid, down_bytes, up_bytes, optional_5tuple)`.
pub(crate) fn parse_kernel_network_flow_event(
    event_id: u16,
    header_pid: u32,
    user_data: &[u8],
) -> Option<(u32, u64, u64, Option<EtwFlowKey>)> {
    // 10/11: TCPv4 Send/Recv, 26/27: TCPv6 Send/Recv, 42/43: UDPv4 Send/Recv, 58/59: UDPv6 Send/Recv
    let is_up = matches!(event_id, 10 | 26 | 42 | 58);
    let is_down = matches!(event_id, 11 | 27 | 43 | 59);
    if !is_up && !is_down {
        return None;
    }
    if user_data.len() < 8 {
        return None;
    }
    let payload_pid = u32::from_le_bytes([user_data[0], user_data[1], user_data[2], user_data[3]]);
    let size = u32::from_le_bytes([user_data[4], user_data[5], user_data[6], user_data[7]]) as u64;
    if size == 0 {
        return None;
    }
    let pid = if payload_pid != 0 {
        payload_pid
    } else if header_pid != 0 && header_pid != u32::MAX {
        header_pid
    } else {
        return None;
    };

    let proto = match event_id {
        10 | 11 | 26 | 27 => "TCP",
        _ => "UDP",
    };
    let is_v4 = matches!(event_id, 10 | 11 | 42 | 43);
    let is_v6 = matches!(event_id, 26 | 27 | 58 | 59);

    let flow = if is_v4 && user_data.len() >= 20 {
        let daddr = std::net::Ipv4Addr::new(user_data[8], user_data[9], user_data[10], user_data[11]);
        let saddr =
            std::net::Ipv4Addr::new(user_data[12], user_data[13], user_data[14], user_data[15]);
        let dport = u16::from_be_bytes([user_data[16], user_data[17]]);
        let sport = u16::from_be_bytes([user_data[18], user_data[19]]);
        let (local_addr, local_port, remote_addr, remote_port) = if is_up {
            (saddr.to_string(), sport, daddr.to_string(), dport)
        } else {
            (daddr.to_string(), dport, saddr.to_string(), sport)
        };
        if remote_port > 0 && !remote_addr.is_empty() {
            Some(EtwFlowKey {
                pid,
                proto,
                local_addr,
                local_port,
                remote_addr,
                remote_port,
            })
        } else {
            None
        }
    } else if is_v6 && user_data.len() >= 44 {
        let mut da = [0u8; 16];
        let mut sa = [0u8; 16];
        da.copy_from_slice(&user_data[8..24]);
        sa.copy_from_slice(&user_data[24..40]);
        let daddr = std::net::Ipv6Addr::from(da);
        let saddr = std::net::Ipv6Addr::from(sa);
        let dport = u16::from_be_bytes([user_data[40], user_data[41]]);
        let sport = u16::from_be_bytes([user_data[42], user_data[43]]);
        let (local_addr, local_port, remote_addr, remote_port) = if is_up {
            (saddr.to_string(), sport, daddr.to_string(), dport)
        } else {
            (daddr.to_string(), dport, saddr.to_string(), sport)
        };
        if remote_port > 0 {
            Some(EtwFlowKey {
                pid,
                proto,
                local_addr,
                local_port,
                remote_addr,
                remote_port,
            })
        } else {
            None
        }
    } else {
        None
    };

    if is_down {
        Some((pid, size, 0, flow))
    } else {
        Some((pid, 0, size, flow))
    }
}

/// Parses `Microsoft-Windows-Kernel-Network` ETW Send/Recv events into `(pid, down_bytes, up_bytes)`.
#[cfg(test)]
pub(crate) fn parse_kernel_network_event(
    event_id: u16,
    header_pid: u32,
    user_data: &[u8],
) -> Option<(u32, u64, u64)> {
    parse_kernel_network_flow_event(event_id, header_pid, user_data)
        .map(|(pid, down, up, _)| (pid, down, up))
}

/// Merges per-PID ETW rates and active TCP sockets into per-application summaries sorted by activity.
pub(crate) fn aggregate_app_traffic(
    raw: &[RawProcessNode],
    conns: &[LiveConnEntry],
    pid_metrics: &std::collections::HashMap<u32, (f64, f64, u64, u64)>,
) -> Vec<AppTrafficEntry> {
    use std::collections::{HashMap, HashSet};

    let proc_by_pid: HashMap<u32, &RawProcessNode> = raw.iter().map(|n| (n.pid, n)).collect();

    struct Acc {
        app_key: String,
        name: String,
        exe_path: String,
        pid: u32,
        has_full_path: bool,
        pids: HashSet<u32>,
        connection_count: u32,
        lan_connection_count: u32,
        wan_connection_count: u32,
        live_down_bps: f64,
        live_up_bps: f64,
        total_down_bytes: u64,
        total_up_bytes: u64,
    }

    let mut groups: HashMap<String, Acc> = HashMap::new();

    fn ensure_group<'a>(
        groups: &'a mut HashMap<String, Acc>,
        proc_by_pid: &HashMap<u32, &RawProcessNode>,
        pid: u32,
    ) -> Option<&'a mut Acc> {
        let node = proc_by_pid.get(&pid)?;
        let has_full = node.exe_path.contains('\\') || node.exe_path.contains('/');
        let key = if has_full {
            node.exe_path.to_lowercase()
        } else {
            node.name.to_lowercase()
        };
        let entry = groups
            .entry(key.clone())
            .and_modify(|g| {
                g.pids.insert(pid);
                if !g.has_full_path && has_full {
                    g.has_full_path = true;
                    g.exe_path = node.exe_path.clone();
                    g.pid = pid;
                }
            })
            .or_insert_with(|| {
                let mut pids = HashSet::new();
                pids.insert(pid);
                Acc {
                    app_key: key,
                    name: node.name.clone(),
                    exe_path: node.exe_path.clone(),
                    pid,
                    has_full_path: has_full,
                    pids,
                    connection_count: 0,
                    lan_connection_count: 0,
                    wan_connection_count: 0,
                    live_down_bps: 0.0,
                    live_up_bps: 0.0,
                    total_down_bytes: 0,
                    total_up_bytes: 0,
                }
            });
        Some(entry)
    }

    for conn in conns {
        let g = if let Some(found) = ensure_group(&mut groups, &proc_by_pid, conn.pid) {
            found
        } else {
            let fallback_key = conn.app_name.to_lowercase();
            groups
                .entry(fallback_key.clone())
                .and_modify(|g| {
                    g.pids.insert(conn.pid);
                })
                .or_insert_with(|| {
                    let mut pids = HashSet::new();
                    pids.insert(conn.pid);
                    Acc {
                        app_key: fallback_key,
                        name: conn.app_name.clone(),
                        exe_path: conn.exe_path.clone(),
                        pid: conn.pid,
                        has_full_path: conn.exe_path.contains('\\') || conn.exe_path.contains('/'),
                        pids,
                        connection_count: 0,
                        lan_connection_count: 0,
                        wan_connection_count: 0,
                        live_down_bps: 0.0,
                        live_up_bps: 0.0,
                        total_down_bytes: 0,
                        total_up_bytes: 0,
                    }
                })
        };
        g.connection_count = g.connection_count.saturating_add(1);
        if conn.is_lan {
            g.lan_connection_count = g.lan_connection_count.saturating_add(1);
        } else {
            g.wan_connection_count = g.wan_connection_count.saturating_add(1);
        }
    }

    for (&pid, &(down_bps, up_bps, tot_down, tot_up)) in pid_metrics {
        if down_bps <= 0.0 && up_bps <= 0.0 && tot_down == 0 && tot_up == 0 {
            continue;
        }
        let Some(g) = ensure_group(&mut groups, &proc_by_pid, pid) else {
            continue;
        };
        g.live_down_bps += down_bps;
        g.live_up_bps += up_bps;
        g.total_down_bytes = g.total_down_bytes.saturating_add(tot_down);
        g.total_up_bytes = g.total_up_bytes.saturating_add(tot_up);
    }

    // Count all sibling PIDs sharing an active app_key for accurate process_count
    let mut all_key_pids: HashMap<String, usize> = HashMap::new();
    for node in raw {
        let full = node.exe_path.contains('\\') || node.exe_path.contains('/');
        let key = if full {
            node.exe_path.to_lowercase()
        } else {
            node.name.to_lowercase()
        };
        if groups.contains_key(&key) {
            *all_key_pids.entry(key).or_insert(0) += 1;
        }
    }

    let mut out: Vec<AppTrafficEntry> = groups
        .into_values()
        .filter(|g| {
            g.connection_count > 0
                || g.live_down_bps > 0.0
                || g.live_up_bps > 0.0
                || g.total_down_bytes > 0
                || g.total_up_bytes > 0
        })
        .map(|g| {
            let proc_count = all_key_pids
                .get(&g.app_key)
                .copied()
                .unwrap_or_else(|| g.pids.len())
                .max(1) as u32;
            AppTrafficEntry {
                app_key: g.app_key,
                name: g.name,
                exe_path: g.exe_path,
                pid: g.pid,
                process_count: proc_count,
                connection_count: g.connection_count,
                lan_connection_count: g.lan_connection_count,
                wan_connection_count: g.wan_connection_count,
                live_down_bps: g.live_down_bps,
                live_up_bps: g.live_up_bps,
                total_down_bytes: g.total_down_bytes as f64,
                total_up_bytes: g.total_up_bytes as f64,
                has_full_path: g.has_full_path,
            }
        })
        .collect();

    out.sort_by(|a, b| {
        let ta = a.live_down_bps + a.live_up_bps;
        let tb = b.live_down_bps + b.live_up_bps;
        tb.partial_cmp(&ta)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.connection_count.cmp(&a.connection_count))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

#[cfg(windows)]
mod platform {
    use super::{
        EtwFlowKey, FlowMetricEntry, LiveConnEntry, NetworkSample, PidPathCache, ProcessEntry,
        RawProcessNode, TELEMETRY_ACTIVE, aggregate_app_traffic, parse_kernel_network_flow_event,
        prune_totals_to_live_pids,
    };
    use std::collections::{HashMap, HashSet};
    use std::mem::{size_of, zeroed};
    use std::net::{IpAddr, Ipv6Addr};
    use std::ptr::{null, null_mut};
    use std::sync::atomic::Ordering;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_ALREADY_EXISTS, ERROR_INSUFFICIENT_BUFFER, NO_ERROR,
    };
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        FreeMibTable, GetExtendedTcpTable, GetIfTable2, MIB_IF_TABLE2, MIB_TCP6TABLE_OWNER_PID,
        MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize,
    };
    use windows_sys::Win32::System::Diagnostics::Etw::{
        CloseTrace, CONTROLTRACE_HANDLE, ControlTraceW, ENABLE_TRACE_PARAMETERS, EnableTraceEx2,
        EVENT_CONTROL_CODE_ENABLE_PROVIDER, EVENT_RECORD, EVENT_TRACE_CONTROL_STOP,
        EVENT_TRACE_LOGFILEW, EVENT_TRACE_PROPERTIES, EVENT_TRACE_REAL_TIME_MODE, OpenTraceW,
        PROCESS_TRACE_MODE_EVENT_RECORD, PROCESS_TRACE_MODE_REAL_TIME, ProcessTrace, StartTraceW,
        WNODE_FLAG_TRACED_GUID,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    use windows_sys::Win32::UI::Controls::Dialogs::{
        GetOpenFileNameW, OFN_FILEMUSTEXIST, OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };
    use windows_sys::Win32::UI::Shell::{
        BIF_NEWDIALOGSTYLE, BIF_NONEWFOLDERBUTTON, BIF_RETURNONLYFSDIRS, BROWSEINFOW,
        SHBrowseForFolderW, SHGetPathFromIDListW,
    };
    use windows_sys::core::GUID;

    // Microsoft-Windows-Kernel-Network {7dd42a49-5329-4832-8dfd-43d979153a88}
    const KERNEL_NETWORK_GUID: GUID = GUID {
        data1: 0x7dd42a49,
        data2: 0x5329,
        data3: 0x4832,
        data4: [0x8d, 0xfd, 0x43, 0xd9, 0x79, 0x15, 0x3a, 0x88],
    };

    const ETW_FLOW_IDLE_TTL: Duration = Duration::from_secs(15);
    const MAX_ETW_FLOWS: usize = 2048;

    struct EtwCollectorState {
        totals: HashMap<u32, (u64, u64)>,
        flow_totals: HashMap<EtwFlowKey, (u64, u64, Instant)>,
        prev_sample: Option<(Instant, HashMap<u32, (u64, u64)>)>,
        prev_flow_sample: Option<(Instant, HashMap<EtwFlowKey, (u64, u64)>)>,
        source_mode: &'static str,
    }

    static PREV_NET: Mutex<Option<(Instant, u64, u64)>> = Mutex::new(None);
    static ETW_STATE: OnceLock<Mutex<EtwCollectorState>> = OnceLock::new();
    static ETW_INIT: OnceLock<()> = OnceLock::new();
    static PID_PATH_CACHE: OnceLock<Mutex<PidPathCache>> = OnceLock::new();

    fn pid_path_cache() -> &'static Mutex<PidPathCache> {
        PID_PATH_CACHE.get_or_init(|| Mutex::new(PidPathCache::default()))
    }

    #[cfg(test)]
    pub(super) fn pid_path_cache_for_bench() -> &'static Mutex<PidPathCache> {
        pid_path_cache()
    }

    pub fn reset_telemetry_baselines() {
        if let Ok(mut guard) = PREV_NET.lock() {
            *guard = None;
        }
        if let Some(etw_mutex) = ETW_STATE.get() {
            if let Ok(mut guard) = etw_mutex.lock() {
                guard.prev_sample = None;
                guard.prev_flow_sample = None;
            }
        }
    }

    fn etw_state() -> &'static Mutex<EtwCollectorState> {
        ETW_STATE.get_or_init(|| {
            Mutex::new(EtwCollectorState {
                totals: HashMap::new(),
                flow_totals: HashMap::new(),
                prev_sample: None,
                prev_flow_sample: None,
                source_mode: "needs_elevation",
            })
        })
    }

    pub(super) unsafe extern "system" fn etw_event_record_callback(record: *mut EVENT_RECORD) {
        if !TELEMETRY_ACTIVE.load(Ordering::Relaxed) || record.is_null() {
            return;
        }
        let rec = unsafe { &*record };
        let pid_guid = rec.EventHeader.ProviderId;
        if pid_guid.data1 != KERNEL_NETWORK_GUID.data1
            || pid_guid.data2 != KERNEL_NETWORK_GUID.data2
            || pid_guid.data3 != KERNEL_NETWORK_GUID.data3
            || pid_guid.data4 != KERNEL_NETWORK_GUID.data4
        {
            return;
        }
        let user_data: &[u8] = if !rec.UserData.is_null() && rec.UserDataLength > 0 {
            unsafe {
                std::slice::from_raw_parts(rec.UserData as *const u8, rec.UserDataLength as usize)
            }
        } else {
            &[]
        };
        if let Some((pid, down, up, flow_opt)) = parse_kernel_network_flow_event(
            rec.EventHeader.EventDescriptor.Id,
            rec.EventHeader.ProcessId,
            user_data,
        ) {
            if let Ok(mut guard) = etw_state().lock() {
                let entry = guard.totals.entry(pid).or_insert((0, 0));
                entry.0 = entry.0.saturating_add(down);
                entry.1 = entry.1.saturating_add(up);
                if let Some(fk) = flow_opt {
                    let now = Instant::now();
                    if !guard.flow_totals.contains_key(&fk)
                        && guard.flow_totals.len() >= MAX_ETW_FLOWS
                    {
                        guard.flow_totals.retain(|_, (_, _, seen)| {
                            now.saturating_duration_since(*seen) <= ETW_FLOW_IDLE_TTL
                        });
                    }
                    if guard.flow_totals.contains_key(&fk)
                        || guard.flow_totals.len() < MAX_ETW_FLOWS
                    {
                        let fe = guard.flow_totals.entry(fk).or_insert((0, 0, now));
                        fe.0 = fe.0.saturating_add(down);
                        fe.1 = fe.1.saturating_add(up);
                        fe.2 = now;
                    }
                }
            }
        }
    }

    fn run_etw_network_loop() {
        let pid = unsafe { GetCurrentProcessId() };
        let session_name: Vec<u16> = format!("MioWireNetTrace_{pid}\0").encode_utf16().collect();
        let props_size = size_of::<EVENT_TRACE_PROPERTIES>() + (session_name.len() * 2) + 64;
        let mut props_buf = vec![0u8; props_size];

        let init_props = |buf: &mut [u8]| {
            buf.fill(0);
            let props = unsafe { &mut *(buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES) };
            props.Wnode.BufferSize = buf.len() as u32;
            props.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
            props.Wnode.ClientContext = 1;
            props.LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
            props.BufferSize = 64;
            props.MinimumBuffers = 4;
            props.MaximumBuffers = 16;
            props.FlushTimer = 1;
            props.LoggerNameOffset = size_of::<EVENT_TRACE_PROPERTIES>() as u32;
            let name_dst = unsafe {
                buf.as_mut_ptr()
                    .add(size_of::<EVENT_TRACE_PROPERTIES>()) as *mut u16
            };
            unsafe {
                std::ptr::copy_nonoverlapping(
                    session_name.as_ptr(),
                    name_dst,
                    session_name.len(),
                );
            }
        };

        // Clean any leftover session with same name first
        init_props(&mut props_buf);
        unsafe {
            ControlTraceW(
                CONTROLTRACE_HANDLE { Value: 0 },
                session_name.as_ptr(),
                props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                EVENT_TRACE_CONTROL_STOP,
            );
        }

        init_props(&mut props_buf);
        let mut session_handle = CONTROLTRACE_HANDLE { Value: 0 };
        let start_rc = unsafe {
            StartTraceW(
                &mut session_handle,
                session_name.as_ptr(),
                props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
            )
        };
        if start_rc != NO_ERROR && start_rc != ERROR_ALREADY_EXISTS {
            if let Ok(mut guard) = etw_state().lock() {
                guard.source_mode = "needs_elevation";
            }
            return;
        }

        let enable_params = ENABLE_TRACE_PARAMETERS {
            Version: 2,
            EnableProperty: 0,
            ControlFlags: 0,
            SourceId: GUID {
                data1: 0,
                data2: 0,
                data3: 0,
                data4: [0; 8],
            },
            EnableFilterDesc: null_mut(),
            FilterDescCount: 0,
        };
        // Keywords 0x10 (IPV4) | 0x20 (IPV6) on Microsoft-Windows-Kernel-Network
        let enable_rc = unsafe {
            EnableTraceEx2(
                session_handle,
                &KERNEL_NETWORK_GUID,
                EVENT_CONTROL_CODE_ENABLE_PROVIDER,
                4,
                0x10 | 0x20,
                0,
                0,
                &enable_params,
            )
        };
        if enable_rc != NO_ERROR {
            unsafe {
                ControlTraceW(
                    session_handle,
                    session_name.as_ptr(),
                    props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                    EVENT_TRACE_CONTROL_STOP,
                );
            }
            return;
        }

        let mut logfile: EVENT_TRACE_LOGFILEW = unsafe { zeroed() };
        logfile.LoggerName = session_name.as_ptr() as *mut u16;
        logfile.Anonymous1.ProcessTraceMode =
            PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
        logfile.Anonymous2.EventRecordCallback = Some(etw_event_record_callback);

        let trace_handle = unsafe { OpenTraceW(&mut logfile) };
        if trace_handle.Value == u64::MAX {
            unsafe {
                ControlTraceW(
                    session_handle,
                    session_name.as_ptr(),
                    props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                    EVENT_TRACE_CONTROL_STOP,
                );
            }
            return;
        }

        if let Ok(mut guard) = etw_state().lock() {
            guard.source_mode = "etw";
        }

        let handles = [trace_handle];
        let _ = unsafe { ProcessTrace(handles.as_ptr(), 1, null(), null()) };

        unsafe {
            CloseTrace(trace_handle);
            ControlTraceW(
                session_handle,
                session_name.as_ptr(),
                props_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
                EVENT_TRACE_CONTROL_STOP,
            );
        }
    }

    fn ensure_etw_collector_started() {
        ETW_INIT.get_or_init(|| {
            let _ = std::thread::Builder::new()
                .name("miowire-etw-net".to_owned())
                .spawn(run_etw_network_loop);
        });
    }

    fn current_etw_source_mode() -> &'static str {
        match etw_state().lock() {
            Ok(g) => g.source_mode,
            Err(p) => p.into_inner().source_mode,
        }
    }

    fn snapshot_pid_metrics(
        live_pids: Option<&HashSet<u32>>,
    ) -> (
        &'static str,
        HashMap<u32, (f64, f64, u64, u64)>,
        Vec<FlowMetricEntry>,
    ) {
        ensure_etw_collector_started();
        let now = Instant::now();
        let mut guard = match etw_state().lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(live) = live_pids {
            prune_totals_to_live_pids(&mut guard.totals, live);
        }
        guard
            .flow_totals
            .retain(|_, (_, _, seen)| now.saturating_duration_since(*seen) <= ETW_FLOW_IDLE_TTL);

        let source = guard.source_mode;
        let current = guard.totals.clone();
        let mut metrics = HashMap::with_capacity(current.len());

        if let Some((prev_time, ref prev_map)) = guard.prev_sample {
            let dt = now.duration_since(prev_time).as_secs_f64();
            for (&pid, &(down_tot, up_tot)) in &current {
                let (prev_d, prev_u) = prev_map.get(&pid).copied().unwrap_or((down_tot, up_tot));
                let (down_bps, up_bps) = if dt >= 0.05 {
                    (
                        down_tot.saturating_sub(prev_d) as f64 / dt,
                        up_tot.saturating_sub(prev_u) as f64 / dt,
                    )
                } else {
                    (0.0, 0.0)
                };
                metrics.insert(pid, (down_bps, up_bps, down_tot, up_tot));
            }
        } else {
            for (&pid, &(down_tot, up_tot)) in &current {
                metrics.insert(pid, (0.0, 0.0, down_tot, up_tot));
            }
        }
        guard.prev_sample = Some((now, current));

        let cur_flows: HashMap<EtwFlowKey, (u64, u64)> = guard
            .flow_totals
            .iter()
            .map(|(k, (d, u, _))| (k.clone(), (*d, *u)))
            .collect();
        let mut flow_metrics = Vec::with_capacity(cur_flows.len());
        if let Some((prev_time, ref prev_flow_map)) = guard.prev_flow_sample {
            let dt = now.duration_since(prev_time).as_secs_f64();
            for (fk, &(down_tot, up_tot)) in &cur_flows {
                let (prev_d, prev_u) = prev_flow_map.get(fk).copied().unwrap_or((down_tot, up_tot));
                let (down_bps, up_bps) = if dt >= 0.05 {
                    (
                        down_tot.saturating_sub(prev_d) as f64 / dt,
                        up_tot.saturating_sub(prev_u) as f64 / dt,
                    )
                } else {
                    (0.0, 0.0)
                };
                flow_metrics.push(FlowMetricEntry {
                    pid: fk.pid,
                    proto: fk.proto.to_owned(),
                    local_addr: fk.local_addr.clone(),
                    local_port: fk.local_port,
                    remote_addr: fk.remote_addr.clone(),
                    remote_port: fk.remote_port,
                    remote_domain: None,
                    down_bps,
                    up_bps,
                });
            }
        }
        guard.prev_flow_sample = Some((now, cur_flows));
        (source, metrics, flow_metrics)
    }

    fn utf16_z_to_string(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    fn query_full_process_path(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok != 0 && size > 0 {
                let s = String::from_utf16_lossy(&buf[..size as usize]);
                if !s.is_empty() {
                    return Some(s);
                }
            }
            None
        }
    }

    pub(super) fn snapshot_processes(build_deduped: bool) -> (Vec<RawProcessNode>, Vec<ProcessEntry>) {
        let mut raw = Vec::new();
        let mut cache_guard = match pid_path_cache().lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let frame_gen = cache_guard.begin_frame();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == -1isize as *mut core::ffi::c_void || snap.is_null() {
                return (raw, Vec::new());
            }
            let mut entry: PROCESSENTRY32W = zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;

            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    let pid = entry.th32ProcessID;
                    let parent_pid = entry.th32ParentProcessID;
                    let name = utf16_z_to_string(&entry.szExeFile);
                    if pid > 4
                        && !name.is_empty()
                        && !name.eq_ignore_ascii_case("[System Process]")
                        && !name.eq_ignore_ascii_case("Registry")
                    {
                        let exe_path =
                            cache_guard.resolve(pid, &name, frame_gen, query_full_process_path);
                        raw.push(RawProcessNode {
                            pid,
                            parent_pid,
                            name,
                            exe_path,
                        });
                    }
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        cache_guard.prune_stale(frame_gen);
        drop(cache_guard);

        if !build_deduped {
            return (raw, Vec::new());
        }

        let mut grouped: HashMap<String, ProcessEntry> = HashMap::new();
        for node in &raw {
            let has_full = node.exe_path.contains('\\') || node.exe_path.contains('/');
            let key = if has_full {
                node.exe_path.to_lowercase()
            } else {
                node.name.to_lowercase()
            };
            grouped
                .entry(key)
                .and_modify(|existing| {
                    existing.child_count = existing.child_count.saturating_add(1);
                    if !existing.has_full_path && has_full {
                        existing.has_full_path = true;
                        existing.exe_path = node.exe_path.clone();
                        existing.pid = node.pid;
                        existing.parent_pid = node.parent_pid;
                    }
                })
                .or_insert_with(|| ProcessEntry {
                    name: node.name.clone(),
                    exe_path: node.exe_path.clone(),
                    pid: node.pid,
                    parent_pid: node.parent_pid,
                    child_count: 0,
                    has_full_path: has_full,
                });
        }

        let mut list: Vec<ProcessEntry> = grouped.into_values().collect();
        list.sort_by(|a, b| {
            b.has_full_path
                .cmp(&a.has_full_path)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        (raw, list)
    }

    pub fn list_processes_sync() -> Vec<ProcessEntry> {
        let (_, deduped) = snapshot_processes(true);
        deduped
    }

    fn read_nic_octets() -> Option<(u64, u64)> {
        unsafe {
            let mut table_ptr: *mut MIB_IF_TABLE2 = null_mut();
            if GetIfTable2(&mut table_ptr) != NO_ERROR || table_ptr.is_null() {
                return None;
            }
            let table = &*table_ptr;
            let count = table.NumEntries as usize;
            let rows = std::slice::from_raw_parts(table.Table.as_ptr(), count);

            let mut in_total: u64 = 0;
            let mut out_total: u64 = 0;
            for row in rows {
                let is_hw = (row.InterfaceAndOperStatusFlags._bitfield & 1) != 0;
                if !is_hw {
                    continue;
                }
                if row.OperStatus != IfOperStatusUp {
                    continue;
                }
                // Exclude software loopback (24) and tunnel adapters (131)
                if row.Type == 24 || row.Type == 131 {
                    continue;
                }
                in_total = in_total.saturating_add(row.InOctets);
                out_total = out_total.saturating_add(row.OutOctets);
            }
            FreeMibTable(table_ptr as *const core::ffi::c_void);
            Some((in_total, out_total))
        }
    }

    fn sample_throughput_bps() -> (f64, f64) {
        let Some((in_octets, out_octets)) = read_nic_octets() else {
            return (0.0, 0.0);
        };
        let now = Instant::now();
        let mut guard = match PREV_NET.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some((prev_time, prev_in, prev_out)) = *guard {
            let dt = now.duration_since(prev_time).as_secs_f64();
            *guard = Some((now, in_octets, out_octets));
            if dt >= 0.05 && in_octets >= prev_in && out_octets >= prev_out {
                let down = (in_octets - prev_in) as f64 / dt;
                let up = (out_octets - prev_out) as f64 / dt;
                return (down, up);
            }
            return (0.0, 0.0);
        }
        *guard = Some((now, in_octets, out_octets));
        (0.0, 0.0)
    }

    fn is_lan_ipv4(ip_le: u32) -> bool {
        let [a, b, _, _] = ip_le.to_le_bytes();
        a == 10
            || a == 127
            || (a == 172 && (16..=31).contains(&b))
            || (a == 192 && b == 168)
            || (a == 169 && b == 254)
    }

    fn format_ipv4_le(ip_le: u32) -> String {
        let [a, b, c, d] = ip_le.to_le_bytes();
        format!("{a}.{b}.{c}.{d}")
    }

    fn is_lan_ip_str(ip_str: &str) -> bool {
        let Ok(ip) = ip_str.parse::<IpAddr>() else {
            return false;
        };
        match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
            }
            IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    return mapped.is_loopback()
                        || mapped.is_private()
                        || mapped.is_link_local()
                        || mapped.is_unspecified();
                }
                v6.is_loopback()
                    || v6.is_unique_local()
                    || v6.is_unicast_link_local()
                    || v6.is_unspecified()
            }
        }
    }

    fn resolve_proc_meta<'a>(
        proc_map: &HashMap<u32, &'a RawProcessNode>,
        pid: u32,
    ) -> (String, String, Option<String>) {
        match proc_map.get(&pid) {
            Some(node) => {
                let parent = proc_map.get(&node.parent_pid).and_then(|p| {
                    if !p.name.eq_ignore_ascii_case(&node.name) {
                        Some(p.name.clone())
                    } else {
                        None
                    }
                });
                (node.name.clone(), node.exe_path.clone(), parent)
            }
            None => (format!("PID {pid}"), format!("PID {pid}"), None),
        }
    }

    fn sample_tcp_connections(raw: &[RawProcessNode]) -> Vec<LiveConnEntry> {
        let proc_map: HashMap<u32, &RawProcessNode> =
            raw.iter().map(|n| (n.pid, n)).collect();
        let mut conns = Vec::new();

        unsafe {
            // 1. IPv4 TCP sockets
            let mut size: u32 = 0;
            let res = GetExtendedTcpTable(
                null_mut(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if (res == ERROR_INSUFFICIENT_BUFFER || res == NO_ERROR) && size > 0 {
                let mut buf = vec![0u8; size as usize];
                if GetExtendedTcpTable(
                    buf.as_mut_ptr().cast(),
                    &mut size,
                    0,
                    AF_INET as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ) == NO_ERROR
                {
                    let table = &*(buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
                    let rows =
                        std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);

                    for row in rows {
                        if row.dwRemoteAddr == 0 || !(3..=8).contains(&row.dwState) {
                            continue;
                        }
                        let remote_port = u16::from_be(row.dwRemotePort as u16) as u32;
                        let local_port = u16::from_be(row.dwLocalPort as u16) as u32;
                        let local_addr = format_ipv4_le(row.dwLocalAddr);
                        let remote_addr = format_ipv4_le(row.dwRemoteAddr);
                        let is_lan = is_lan_ipv4(row.dwRemoteAddr);
                        let (app_name, exe_path, parent_app_name) =
                            resolve_proc_meta(&proc_map, row.dwOwningPid);

                        conns.push(LiveConnEntry {
                            id: format!(
                                "tcp-{}-{}-{}-{}",
                                row.dwOwningPid, local_port, remote_addr, remote_port
                            ),
                            pid: row.dwOwningPid,
                            app_name,
                            exe_path,
                            parent_app_name,
                            protocol: "TCP".to_owned(),
                            local_addr,
                            local_port,
                            remote_addr,
                            remote_port,
                            is_lan,
                            live_down_bps: 0.0,
                            live_up_bps: 0.0,
                            remote_domain: None,
                        });
                    }
                }
            }

            // 2. IPv6 TCP sockets
            let mut size6: u32 = 0;
            let res6 = GetExtendedTcpTable(
                null_mut(),
                &mut size6,
                0,
                AF_INET6 as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if (res6 == ERROR_INSUFFICIENT_BUFFER || res6 == NO_ERROR) && size6 > 0 {
                let mut buf = vec![0u8; size6 as usize];
                if GetExtendedTcpTable(
                    buf.as_mut_ptr().cast(),
                    &mut size6,
                    0,
                    AF_INET6 as u32,
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                ) == NO_ERROR
                {
                    let table = &*(buf.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID);
                    let rows =
                        std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
                    for row in rows {
                        if row.ucRemoteAddr == [0u8; 16] || !(3..=8).contains(&row.dwState) {
                            continue;
                        }
                        let remote_port = u16::from_be(row.dwRemotePort as u16) as u32;
                        let local_port = u16::from_be(row.dwLocalPort as u16) as u32;
                        let local_addr = Ipv6Addr::from(row.ucLocalAddr).to_string();
                        let remote_addr = Ipv6Addr::from(row.ucRemoteAddr).to_string();
                        let is_lan = is_lan_ip_str(&remote_addr);
                        let (app_name, exe_path, parent_app_name) =
                            resolve_proc_meta(&proc_map, row.dwOwningPid);

                        conns.push(LiveConnEntry {
                            id: format!(
                                "tcp6-{}-{}-{}-{}",
                                row.dwOwningPid, local_port, remote_addr, remote_port
                            ),
                            pid: row.dwOwningPid,
                            app_name,
                            exe_path,
                            parent_app_name,
                            protocol: "TCP".to_owned(),
                            local_addr,
                            local_port,
                            remote_addr,
                            remote_port,
                            is_lan,
                            live_down_bps: 0.0,
                            live_up_bps: 0.0,
                            remote_domain: None,
                        });
                    }
                }
            }
        }

        conns
    }

    fn merge_flow_metrics_into_connections(
        conns: &mut Vec<LiveConnEntry>,
        raw: &[RawProcessNode],
        flow_metrics: &[FlowMetricEntry],
    ) {
        let proc_map: HashMap<u32, &RawProcessNode> =
            raw.iter().map(|n| (n.pid, n)).collect();
        let mut idx_by_tuple: HashMap<(u32, String, u16, String, u16), usize> =
            HashMap::with_capacity(conns.len());
        for (i, c) in conns.iter().enumerate() {
            idx_by_tuple.insert(
                (
                    c.pid,
                    c.protocol.to_ascii_uppercase(),
                    c.local_port as u16,
                    c.remote_addr.clone(),
                    c.remote_port as u16,
                ),
                i,
            );
        }

        for fm in flow_metrics {
            let key = (
                fm.pid,
                fm.proto.to_ascii_uppercase(),
                fm.local_port,
                fm.remote_addr.clone(),
                fm.remote_port,
            );
            if let Some(&idx) = idx_by_tuple.get(&key) {
                let c = &mut conns[idx];
                c.live_down_bps += fm.down_bps;
                c.live_up_bps += fm.up_bps;
                if c.remote_domain.is_none() {
                    c.remote_domain = fm.remote_domain.clone();
                }
            } else if fm.down_bps > 0.0
                || fm.up_bps > 0.0
                || fm.proto.eq_ignore_ascii_case("UDP")
            {
                // Include active UDP/QUIC or recently active flows not in the TCP table
                let (app_name, exe_path, parent_app_name) = resolve_proc_meta(&proc_map, fm.pid);
                let proto_up = fm.proto.to_ascii_uppercase();
                let new_idx = conns.len();
                conns.push(LiveConnEntry {
                    id: format!(
                        "{}-{}-{}-{}-{}",
                        proto_up.to_ascii_lowercase(),
                        fm.pid,
                        fm.local_port,
                        fm.remote_addr,
                        fm.remote_port
                    ),
                    pid: fm.pid,
                    app_name,
                    exe_path,
                    parent_app_name,
                    protocol: proto_up.clone(),
                    local_addr: fm.local_addr.clone(),
                    local_port: fm.local_port as u32,
                    remote_addr: fm.remote_addr.clone(),
                    remote_port: fm.remote_port as u32,
                    is_lan: is_lan_ip_str(&fm.remote_addr),
                    live_down_bps: fm.down_bps,
                    live_up_bps: fm.up_bps,
                    remote_domain: fm.remote_domain.clone(),
                });
                idx_by_tuple.insert(key, new_idx);
            }
        }

        conns.sort_by(|a, b| {
            let ta = a.live_down_bps + a.live_up_bps;
            let tb = b.live_down_bps + b.live_up_bps;
            tb.partial_cmp(&ta)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.app_name.to_lowercase().cmp(&b.app_name.to_lowercase()))
                .then_with(|| a.remote_addr.cmp(&b.remote_addr))
                .then_with(|| a.remote_port.cmp(&b.remote_port))
        });
        conns.truncate(200);
    }

    pub fn sample_network_tiered_sync(mode: &str) -> NetworkSample {
        let (total_down_bps, total_up_bps) = sample_throughput_bps();
        let engine_snap = crate::shaper_bridge::snapshot_engine_telemetry();

        if mode == "minimal" {
            let src = if engine_snap.is_some() {
                "windivert"
            } else {
                current_etw_source_mode()
            };
            return NetworkSample {
                total_down_bps,
                total_up_bps,
                connections: Vec::new(),
                app_traffic: Vec::new(),
                per_app_speed_source: src.to_owned(),
                processes: Vec::new(),
                raw_processes: Vec::new(),
            };
        }

        let include_picker_processes = mode == "full_picker";
        let include_connections = mode == "full" || mode == "full_picker";
        let (raw_processes, processes) = snapshot_processes(include_picker_processes);
        let live_pids: HashSet<u32> = raw_processes.iter().map(|n| n.pid).collect();
        let mut connections = if include_connections {
            sample_tcp_connections(&raw_processes)
        } else {
            Vec::new()
        };

        let (per_app_speed_source, pid_metrics, flow_metrics) = if let Some(snap) = engine_snap {
            let mut pm = HashMap::with_capacity(snap.pids.len());
            for p in snap.pids {
                pm.insert(
                    p.pid,
                    (
                        p.down_bps,
                        p.up_bps,
                        p.total_down_bytes,
                        p.total_up_bytes,
                    ),
                );
            }
            let fms: Vec<FlowMetricEntry> = snap
                .flows
                .into_iter()
                .map(|f| FlowMetricEntry {
                    pid: f.pid,
                    proto: f.proto,
                    local_addr: f.local_addr,
                    local_port: f.local_port,
                    remote_addr: f.remote_addr,
                    remote_port: f.remote_port,
                    remote_domain: f.remote_domain,
                    down_bps: f.down_bps,
                    up_bps: f.up_bps,
                })
                .collect();
            ("windivert", pm, fms)
        } else {
            snapshot_pid_metrics(Some(&live_pids))
        };

        if include_connections {
            merge_flow_metrics_into_connections(&mut connections, &raw_processes, &flow_metrics);
        }
        let app_traffic = aggregate_app_traffic(&raw_processes, &connections, &pid_metrics);
        NetworkSample {
            total_down_bps,
            total_up_bps,
            connections,
            app_traffic,
            per_app_speed_source: per_app_speed_source.to_owned(),
            processes,
            raw_processes,
        }
    }

    pub fn pick_executable_sync() -> Option<String> {
        let filter: Vec<u16> = "可执行程序 (*.exe)\0*.exe\0所有文件 (*.*)\0*.*\0\0"
            .encode_utf16()
            .collect();
        let title: Vec<u16> = "选择要控流的应用程序 (.exe)\0".encode_utf16().collect();
        let mut file_buf = vec![0u16; 4096];

        unsafe {
            let mut ofn: OPENFILENAMEW = zeroed();
            ofn.lStructSize = size_of::<OPENFILENAMEW>() as u32;
            ofn.lpstrFilter = filter.as_ptr();
            ofn.lpstrFile = file_buf.as_mut_ptr();
            ofn.nMaxFile = file_buf.len() as u32;
            ofn.lpstrTitle = title.as_ptr();
            ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;

            if GetOpenFileNameW(&mut ofn) != 0 {
                let s = utf16_z_to_string(&file_buf);
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
        None
    }

    pub fn pick_directory_sync() -> Option<String> {
        let title: Vec<u16> = "选择应用程序所在目录（将匹配目录下程序）\0"
            .encode_utf16()
            .collect();

        unsafe {
            let hr = CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
            let mut bi: BROWSEINFOW = zeroed();
            bi.lpszTitle = title.as_ptr();
            bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE | BIF_NONEWFOLDERBUTTON;

            let pidl = SHBrowseForFolderW(&mut bi);
            let result = if !pidl.is_null() {
                let mut path_buf = vec![0u16; 1024];
                let ok = SHGetPathFromIDListW(pidl, path_buf.as_mut_ptr());
                CoTaskMemFree(pidl as *const core::ffi::c_void);
                if ok != 0 {
                    let s = utf16_z_to_string(&path_buf);
                    if !s.is_empty() { Some(s) } else { None }
                } else {
                    None
                }
            } else {
                None
            };

            if hr >= 0 {
                CoUninitialize();
            }
            result
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::{
        aggregate_app_traffic, parse_proc_net_dev_totals, parse_ps_output_lines, LiveConnEntry,
        NetworkSample, ProcessEntry, RawProcessNode,
    };
    use std::collections::{HashMap, HashSet};
    use std::path::Path;
    use std::process::Command;
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;

    #[derive(Default)]
    struct NicBaseline {
        last_at: Option<Instant>,
        last_rx: u64,
        last_tx: u64,
    }

    static NIC_BASELINE: OnceLock<Mutex<NicBaseline>> = OnceLock::new();

    fn nic_slot() -> &'static Mutex<NicBaseline> {
        NIC_BASELINE.get_or_init(|| Mutex::new(NicBaseline::default()))
    }

    pub fn reset_telemetry_baselines() {
        if let Ok(mut g) = nic_slot().lock() {
            *g = NicBaseline::default();
        }
    }

    fn run_out(bin: &str, args: &[&str]) -> Option<String> {
        let out = Command::new(bin).args(args).output().ok()?;
        if !out.status.success() {
            return None;
        }
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    fn is_lan_host(ip_str: &str) -> bool {
        if let Ok(ip) = ip_str.parse::<std::net::IpAddr>() {
            match ip {
                std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
                std::net::IpAddr::V6(v6) => {
                    v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80
                }
            }
        } else {
            false
        }
    }

    fn snapshot_raw_processes() -> Vec<RawProcessNode> {
        if let Some(out) = run_out("ps", &["-eo", "pid=,ppid=,comm="]) {
            let parsed = parse_ps_output_lines(&out);
            if !parsed.is_empty() {
                return parsed;
            }
        }
        Vec::new()
    }

    pub fn list_processes_sync() -> Vec<ProcessEntry> {
        build_picker_list(&snapshot_raw_processes())
    }

    fn build_picker_list(raw: &[RawProcessNode]) -> Vec<ProcessEntry> {
        let mut grouped: HashMap<String, Vec<&RawProcessNode>> = HashMap::new();
        for node in raw {
            grouped.entry(node.name.to_ascii_lowercase()).or_default().push(node);
        }
        let mut out: Vec<ProcessEntry> = grouped
            .into_values()
            .filter_map(|items| {
                let first = items.first()?;
                Some(ProcessEntry {
                    name: first.name.clone(),
                    exe_path: first.exe_path.clone(),
                    pid: first.pid,
                    parent_pid: first.parent_pid,
                    child_count: items.len().saturating_sub(1) as u32,
                    has_full_path: first.exe_path.contains('/'),
                })
            })
            .collect();
        out.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
        out
    }

    fn sample_nic_totals_bytes() -> Option<(u64, u64)> {
        #[cfg(target_os = "linux")]
        {
            let content = std::fs::read_to_string("/proc/net/dev").ok()?;
            return Some(parse_proc_net_dev_totals(&content));
        }
        #[cfg(target_os = "macos")]
        {
            let out = run_out("netstat", &["-ibn"])?;
            let mut rx = 0u64;
            let mut tx = 0u64;
            let mut seen = HashSet::new();
            for line in out.lines().skip(1) {
                let cols: Vec<&str> = line.split_whitespace().collect();
                if cols.len() >= 10 {
                    let iface = cols[0];
                    if iface.starts_with("lo") || seen.contains(iface) {
                        continue;
                    }
                    if let (Ok(ib), Ok(ob)) = (cols[6].parse::<u64>(), cols[9].parse::<u64>()) {
                        seen.insert(iface.to_owned());
                        rx = rx.saturating_add(ib);
                        tx = tx.saturating_add(ob);
                    }
                }
            }
            return Some((rx, tx));
        }
        #[allow(unreachable_code)]
        None
    }

    fn sample_nic_bps() -> (f64, f64) {
        let Some((rx, tx)) = sample_nic_totals_bytes() else {
            return (0.0, 0.0);
        };
        let Ok(mut g) = nic_slot().lock() else {
            return (0.0, 0.0);
        };
        let now = Instant::now();
        let res = if let Some(prev_at) = g.last_at {
            let dt = now.duration_since(prev_at).as_secs_f64();
            if dt >= 0.05 {
                (
                    rx.saturating_sub(g.last_rx) as f64 / dt,
                    tx.saturating_sub(g.last_tx) as f64 / dt,
                )
            } else {
                (0.0, 0.0)
            }
        } else {
            (0.0, 0.0)
        };
        g.last_at = Some(now);
        g.last_rx = rx;
        g.last_tx = tx;
        res
    }

    fn sample_connections(raw_procs: &[RawProcessNode]) -> Vec<LiveConnEntry> {
        let proc_map: HashMap<u32, &RawProcessNode> = raw_procs.iter().map(|p| (p.pid, p)).collect();
        let mut out = Vec::new();
        if let Some(lsof_out) = run_out("lsof", &["-nP", "-i", "-F", "pcPn"]) {
            let mut cur_pid = 0u32;
            let mut cur_cmd = String::new();
            let mut cur_proto = "TCP".to_owned();
            for line in lsof_out.lines() {
                if let Some(r) = line.strip_prefix('p') {
                    cur_pid = r.trim().parse().unwrap_or(0);
                    cur_cmd.clear();
                } else if let Some(r) = line.strip_prefix('c') {
                    cur_cmd = r.trim().to_owned();
                } else if let Some(r) = line.strip_prefix('P') {
                    cur_proto = r.trim().to_ascii_uppercase();
                } else if let Some(r) = line.strip_prefix('n') {
                    let Some((local_s, remote_s)) = r.trim().split_once("->") else {
                        continue;
                    };
                    let remote_clean = remote_s.split(" (").next().unwrap_or(remote_s).trim();
                    let Some((l_host, l_port_s)) = local_s.rsplit_once(':') else { continue };
                    let Some((r_host, r_port_s)) = remote_clean.rsplit_once(':') else { continue };
                    let Ok(l_port) = l_port_s.parse::<u32>() else { continue };
                    let Ok(r_port) = r_port_s.parse::<u32>() else { continue };
                    let l_ip = l_host.trim_matches(&['[', ']'][..]).to_owned();
                    let r_ip = r_host.trim_matches(&['[', ']'][..]).to_owned();
                    let node = proc_map.get(&cur_pid).copied();
                    let app_name = node
                        .map(|n| n.name.clone())
                        .unwrap_or_else(|| if cur_cmd.is_empty() { format!("pid-{cur_pid}") } else { cur_cmd.clone() });
                    let exe_path = node.map(|n| n.exe_path.clone()).unwrap_or_else(|| app_name.clone());
                    let is_lan = is_lan_host(&r_ip);
                    out.push(LiveConnEntry {
                        id: format!("{cur_proto}-{cur_pid}-{l_port}-{r_ip}-{r_port}"),
                        pid: cur_pid,
                        app_name,
                        exe_path,
                        parent_app_name: None,
                        protocol: cur_proto.clone(),
                        local_addr: l_ip,
                        local_port: l_port,
                        remote_addr: r_ip,
                        remote_port: r_port,
                        is_lan,
                        live_down_bps: 0.0,
                        live_up_bps: 0.0,
                        remote_domain: None,
                    });
                    if out.len() >= 256 {
                        break;
                    }
                }
            }
        }
        out
    }

    pub fn sample_network_tiered_sync(mode: &str) -> NetworkSample {
        let (total_down_bps, total_up_bps) = sample_nic_bps();
        if mode == "minimal" {
            return NetworkSample {
                total_down_bps,
                total_up_bps,
                connections: Vec::new(),
                app_traffic: Vec::new(),
                per_app_speed_source: "os_counters".to_owned(),
                processes: Vec::new(),
                raw_processes: Vec::new(),
            };
        }
        let raw_processes = snapshot_raw_processes();
        let connections = sample_connections(&raw_processes);
        let app_traffic = aggregate_app_traffic(&connections, &HashMap::new(), &raw_processes);
        let processes = if mode == "full_picker" {
            build_picker_list(&raw_processes)
        } else {
            Vec::new()
        };
        NetworkSample {
            total_down_bps,
            total_up_bps,
            connections: if mode == "apps" { Vec::new() } else { connections },
            app_traffic,
            per_app_speed_source: "os_counters".to_owned(),
            processes,
            raw_processes,
        }
    }

    pub fn pick_executable_sync() -> Option<String> {
        #[cfg(target_os = "macos")]
        {
            return run_out(
                "osascript",
                &["-e", "POSIX path of (choose file with prompt \"选择应用程序可执行文件\")"],
            )
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        }
        #[cfg(target_os = "linux")]
        {
            if let Some(p) = run_out("zenity", &["--file-selection", "--title=选择可执行程序"]) {
                let t = p.trim();
                if !t.is_empty() && Path::new(t).exists() {
                    return Some(t.to_owned());
                }
            }
            if let Some(p) = run_out("kdialog", &["--getopenfilename", "/usr/bin"]) {
                let t = p.trim();
                if !t.is_empty() && Path::new(t).exists() {
                    return Some(t.to_owned());
                }
            }
        }
        None
    }

    pub fn pick_directory_sync() -> Option<String> {
        #[cfg(target_os = "macos")]
        {
            return run_out(
                "osascript",
                &["-e", "POSIX path of (choose folder with prompt \"选择应用所在目录\")"],
            )
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        }
        #[cfg(target_os = "linux")]
        {
            if let Some(p) = run_out("zenity", &["--file-selection", "--directory", "--title=选择应用目录"]) {
                let t = p.trim();
                if !t.is_empty() && Path::new(t).exists() {
                    return Some(t.to_owned());
                }
            }
            if let Some(p) = run_out("kdialog", &["--getexistingdirectory", "/opt"]) {
                let t = p.trim();
                if !t.is_empty() && Path::new(t).exists() {
                    return Some(t.to_owned());
                }
            }
        }
        None
    }
}

#[allow(dead_code)]
pub(crate) fn parse_proc_net_dev_totals(content: &str) -> (u64, u64) {
    let mut rx_total = 0u64;
    let mut tx_total = 0u64;
    for line in content.lines().skip(2) {
        let Some((iface, rest)) = line.split_once(':') else {
            continue;
        };
        if iface.trim() == "lo" {
            continue;
        }
        let nums: Vec<&str> = rest.split_whitespace().collect();
        if nums.len() >= 9 {
            let rx = nums[0].parse::<u64>().unwrap_or(0);
            let tx = nums[8].parse::<u64>().unwrap_or(0);
            rx_total = rx_total.saturating_add(rx);
            tx_total = tx_total.saturating_add(tx);
        }
    }
    (rx_total, tx_total)
}

#[allow(dead_code)]
pub(crate) fn parse_ps_output_lines(stdout: &str) -> Vec<RawProcessNode> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let mut parts = line.trim_start().splitn(3, char::is_whitespace);
        let Some(pid_s) = parts.next() else { continue };
        let Some(rest) = parts.next() else { continue };
        let rest_combined = match parts.next() {
            Some(c) => format!("{rest} {c}"),
            None => rest.to_owned(),
        };
        let rest_trim = rest_combined.trim_start();
        let mut parts2 = rest_trim.splitn(2, char::is_whitespace);
        let Some(ppid_s) = parts2.next() else { continue };
        let Some(cmd) = parts2.next().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Ok(pid) = pid_s.parse::<u32>() else { continue };
        let ppid = ppid_s.parse::<u32>().unwrap_or(0);
        let name = std::path::Path::new(cmd)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(cmd)
            .to_owned();
        out.push(RawProcessNode {
            pid,
            parent_pid: ppid,
            name,
            exe_path: cmd.to_owned(),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn parse_kernel_network_event_handles_tcp_udp_send_recv() {
        let mut data = [0u8; 8];
        data[0..4].copy_from_slice(&4321u32.to_le_bytes());
        data[4..8].copy_from_slice(&1460u32.to_le_bytes());

        // TCPv4 Send (10) & Recv (11)
        assert_eq!(parse_kernel_network_event(10, 9999, &data), Some((4321, 0, 1460)));
        assert_eq!(parse_kernel_network_event(11, 9999, &data), Some((4321, 1460, 0)));
        // UDPv6 Send (58) & Recv (59)
        assert_eq!(parse_kernel_network_event(58, 9999, &data), Some((4321, 0, 1460)));
        assert_eq!(parse_kernel_network_event(59, 9999, &data), Some((4321, 1460, 0)));

        // Falls back to header_pid if payload PID is 0
        data[0..4].copy_from_slice(&0u32.to_le_bytes());
        assert_eq!(parse_kernel_network_event(27, 8888, &data), Some((8888, 1460, 0)));

        // Ignores unrelated event IDs & truncated buffers
        assert_eq!(parse_kernel_network_event(99, 8888, &data), None);
        assert_eq!(parse_kernel_network_event(10, 8888, &[1, 2, 3]), None);
    }

    #[test]
    fn parse_kernel_network_flow_event_extracts_ipv4_and_ipv6_5tuples() {
        // TCPv4 Send (event 10): saddr 192.168.1.50:54321 -> daddr 104.16.10.1:443
        let mut v4 = [0u8; 20];
        v4[0..4].copy_from_slice(&1234u32.to_le_bytes());
        v4[4..8].copy_from_slice(&512u32.to_le_bytes());
        v4[8..12].copy_from_slice(&[104, 16, 10, 1]);
        v4[12..16].copy_from_slice(&[192, 168, 1, 50]);
        v4[16..18].copy_from_slice(&443u16.to_be_bytes());
        v4[18..20].copy_from_slice(&54321u16.to_be_bytes());
        let (pid, down, up, fk) = parse_kernel_network_flow_event(10, 0, &v4).unwrap();
        assert_eq!((pid, down, up), (1234, 0, 512));
        let fk = fk.unwrap();
        assert_eq!(fk.proto, "TCP");
        assert_eq!(fk.local_addr, "192.168.1.50");
        assert_eq!(fk.local_port, 54321);
        assert_eq!(fk.remote_addr, "104.16.10.1");
        assert_eq!(fk.remote_port, 443);

        // UDPv6 Recv (event 59, QUIC/HTTP3 video download): remote saddr -> local daddr
        let mut v6 = [0u8; 44];
        v6[0..4].copy_from_slice(&5678u32.to_le_bytes());
        v6[4..8].copy_from_slice(&1200u32.to_le_bytes());
        let local_v6 = std::net::Ipv6Addr::new(0x2408, 0, 0, 0, 0, 0, 0, 1);
        let remote_v6 = std::net::Ipv6Addr::new(0x2606, 0x4700, 0, 0, 0, 0, 0, 1);
        v6[8..24].copy_from_slice(&local_v6.octets());
        v6[24..40].copy_from_slice(&remote_v6.octets());
        v6[40..42].copy_from_slice(&55123u16.to_be_bytes());
        v6[42..44].copy_from_slice(&443u16.to_be_bytes());
        let (pid6, down6, up6, fk6) = parse_kernel_network_flow_event(59, 0, &v6).unwrap();
        assert_eq!((pid6, down6, up6), (5678, 1200, 0));
        let fk6 = fk6.unwrap();
        assert_eq!(fk6.proto, "UDP");
        assert_eq!(fk6.local_port, 55123);
        assert_eq!(fk6.remote_port, 443);
        assert_eq!(fk6.remote_addr, "2606:4700::1");
    }

    #[test]
    fn aggregate_app_traffic_merges_multi_process_apps_and_sorts() {
        let raw = vec![
            RawProcessNode {
                pid: 100,
                parent_pid: 1,
                name: "chrome.exe".into(),
                exe_path: r"C:\Program Files\Google\Chrome\chrome.exe".into(),
            },
            RawProcessNode {
                pid: 101,
                parent_pid: 100,
                name: "chrome.exe".into(),
                exe_path: r"C:\Program Files\Google\Chrome\chrome.exe".into(),
            },
            RawProcessNode {
                pid: 200,
                parent_pid: 1,
                name: "steam.exe".into(),
                exe_path: r"C:\Program Files (x86)\Steam\steam.exe".into(),
            },
            RawProcessNode {
                pid: 300,
                parent_pid: 1,
                name: "notepad.exe".into(),
                exe_path: r"C:\Windows\notepad.exe".into(),
            },
        ];

        let conns = vec![
            LiveConnEntry {
                id: "c1".into(),
                pid: 100,
                app_name: "chrome.exe".into(),
                exe_path: r"C:\Program Files\Google\Chrome\chrome.exe".into(),
                parent_app_name: None,
                protocol: "TCP".into(),
                local_addr: "192.168.1.10".into(),
                local_port: 50001,
                remote_addr: "1.1.1.1".into(),
                remote_port: 443,
                is_lan: false,
                live_down_bps: 0.0,
                live_up_bps: 0.0,
                remote_domain: None,
            },
            LiveConnEntry {
                id: "c2".into(),
                pid: 101,
                app_name: "chrome.exe".into(),
                exe_path: r"C:\Program Files\Google\Chrome\chrome.exe".into(),
                parent_app_name: None,
                protocol: "TCP".into(),
                local_addr: "192.168.1.10".into(),
                local_port: 50002,
                remote_addr: "192.168.1.1".into(),
                remote_port: 80,
                is_lan: true,
                live_down_bps: 0.0,
                live_up_bps: 0.0,
                remote_domain: None,
            },
            LiveConnEntry {
                id: "c3".into(),
                pid: 200,
                app_name: "steam.exe".into(),
                exe_path: r"C:\Program Files (x86)\Steam\steam.exe".into(),
                parent_app_name: None,
                protocol: "TCP".into(),
                local_addr: "192.168.1.10".into(),
                local_port: 50003,
                remote_addr: "8.8.8.8".into(),
                remote_port: 443,
                is_lan: false,
                live_down_bps: 0.0,
                live_up_bps: 0.0,
                remote_domain: None,
            },
        ];

        let mut pid_metrics = HashMap::new();
        pid_metrics.insert(100, (1000.0, 200.0, 5000, 1000));
        pid_metrics.insert(101, (500.0, 100.0, 2500, 500));
        pid_metrics.insert(200, (9000.0, 300.0, 90000, 3000));

        let agg = aggregate_app_traffic(&raw, &conns, &pid_metrics);
        // Idle notepad.exe has neither sockets nor traffic so it is excluded
        assert_eq!(agg.len(), 2);
        // Steam is fastest -> sorted first
        assert_eq!(agg[0].name, "steam.exe");
        assert_eq!(agg[0].live_down_bps, 9000.0);
        assert_eq!(agg[0].wan_connection_count, 1);

        // Chrome multi-PID rows merged cleanly
        assert_eq!(agg[1].name, "chrome.exe");
        assert_eq!(agg[1].process_count, 2);
        assert_eq!(agg[1].connection_count, 2);
        assert_eq!(agg[1].wan_connection_count, 1);
        assert_eq!(agg[1].lan_connection_count, 1);
        assert_eq!(agg[1].live_down_bps, 1500.0);
        assert_eq!(agg[1].live_up_bps, 300.0);
        assert_eq!(agg[1].total_down_bytes, 7500.0);
    }

    #[test]
    fn pid_path_cache_reuses_entries_and_prunes_exited_pids() {
        let mut cache = PidPathCache::default();
        let mut lookups = 0usize;

        let g1 = cache.begin_frame();
        let p1 = cache.resolve(101, "chrome.exe", g1, |_| {
            lookups += 1;
            Some(r"C:\Chrome\chrome.exe".to_owned())
        });
        let p2 = cache.resolve(202, "svchost.exe", g1, |_| {
            lookups += 1;
            None
        });
        cache.prune_stale(g1);
        assert_eq!(p1, r"C:\Chrome\chrome.exe");
        assert_eq!(p2, "svchost.exe");
        assert_eq!(lookups, 2);
        assert_eq!(cache.len(), 2);

        // Frame 2: PID 101 stays (cache hit), PID 202 exited and is pruned
        let g2 = cache.begin_frame();
        let p1_again = cache.resolve(101, "Chrome.exe", g2, |_| {
            lookups += 1;
            Some(r"C:\ShouldNotBeCalled\chrome.exe".to_owned())
        });
        cache.prune_stale(g2);
        assert_eq!(p1_again, r"C:\Chrome\chrome.exe");
        assert_eq!(lookups, 2);
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn prune_totals_to_live_pids_removes_exited_pids_without_touching_active_ones() {
        let mut totals = HashMap::new();
        totals.insert(100, (1024, 512));
        totals.insert(200, (2048, 256));
        totals.insert(300, (4096, 128));

        let mut live = HashSet::new();
        live.insert(100);
        live.insert(300);

        prune_totals_to_live_pids(&mut totals, &live);
        assert_eq!(totals.len(), 2);
        assert_eq!(totals.get(&100), Some(&(1024, 512)));
        assert_eq!(totals.get(&200), None);
        assert_eq!(totals.get(&300), Some(&(4096, 128)));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Manual Windows host telemetry performance benchmark"]
    fn perf_benchmark_win_telemetry() {
        use std::time::Instant;

        fn stats(mut samples: Vec<f64>) -> (f64, f64, f64) {
            samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let sum: f64 = samples.iter().sum();
            let avg = sum / samples.len().max(1) as f64;
            let p50 = samples[samples.len() / 2];
            let p95_idx = ((samples.len() as f64) * 0.95).floor() as usize;
            let p95 = samples[p95_idx.min(samples.len().saturating_sub(1))];
            (avg, p50, p95)
        }

        // 1. Cold vs Warm snapshot_processes (PID_PATH_CACHE)
        if let Ok(mut g) = platform::pid_path_cache_for_bench().lock() {
            *g = PidPathCache::default();
        }
        let t_cold = Instant::now();
        let (cold_raw, _) = platform::snapshot_processes(false);
        let cold_ms = t_cold.elapsed().as_secs_f64() * 1000.0;

        let mut warm_proc_ms = Vec::with_capacity(30);
        for _ in 0..30 {
            let t = Instant::now();
            let _ = platform::snapshot_processes(false);
            warm_proc_ms.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        let (warm_avg, warm_p50, warm_p95) = stats(warm_proc_ms);
        println!(
            "[RUST_BENCH] process_snapshot raw_procs={} cold={:.3}ms warm_avg={:.3}ms warm_p50={:.3}ms warm_p95={:.3}ms speedup={:.2}x",
            cold_raw.len(),
            cold_ms,
            warm_avg,
            warm_p50,
            warm_p95,
            cold_ms / warm_avg.max(0.001)
        );

        // 2. Tiered sampling (minimal / apps / full / full_picker)
        for mode in ["minimal", "apps", "full", "full_picker"] {
            // Warmup once
            let warmup = platform::sample_network_tiered_sync(mode);
            let mut times = Vec::with_capacity(30);
            let mut last_conns = warmup.connections.len();
            let mut last_apps = warmup.app_traffic.len();
            let mut last_procs = warmup.processes.len();
            for _ in 0..30 {
                let t = Instant::now();
                let s = platform::sample_network_tiered_sync(mode);
                times.push(t.elapsed().as_secs_f64() * 1000.0);
                last_conns = s.connections.len();
                last_apps = s.app_traffic.len();
                last_procs = s.processes.len();
            }
            let (avg, p50, p95) = stats(times);
            println!(
                "[RUST_BENCH] tier={mode} avg={:.3}ms p50={:.3}ms p95={:.3}ms conns={last_conns} apps={last_apps} picker_procs={last_procs}",
                avg, p50, p95
            );
        }

        // 3. Suspended ETW callback overhead (TELEMETRY_ACTIVE = false)
        TELEMETRY_ACTIVE.store(false, Ordering::Relaxed);
        let t_etw = Instant::now();
        for _ in 0..1_000_000 {
            unsafe {
                platform::etw_event_record_callback(std::ptr::null_mut());
            }
        }
        let etw_ns = t_etw.elapsed().as_nanos() as f64 / 1_000_000.0;
        TELEMETRY_ACTIVE.store(true, Ordering::Relaxed);
        println!("[RUST_BENCH] suspended_etw_gate={:.2}ns/call (1M calls)", etw_ns);
    }

    #[test]
    fn unix_proc_net_dev_and_ps_parsers_work_cross_platform() {
        let dev_txt = "Inter-|   Receive                                                |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets\n    lo: 1234567 100 0 0 0 0 0 0 1234567 100\n  eth0: 5000 10 0 0 0 0 0 0 2500 5\n  wlan0: 1500 3 0 0 0 0 0 0 500 2\n";
        assert_eq!(parse_proc_net_dev_totals(dev_txt), (6500, 3000));

        let ps_txt = "  101     1 /usr/bin/curl\n  202   101 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n";
        let procs = parse_ps_output_lines(ps_txt);
        assert_eq!(procs.len(), 2);
        assert_eq!(procs[0].pid, 101);
        assert_eq!(procs[0].name, "curl");
        assert_eq!(procs[1].pid, 202);
        assert_eq!(procs[1].parent_pid, 101);
        assert_eq!(procs[1].name, "Google Chrome");
    }
}
