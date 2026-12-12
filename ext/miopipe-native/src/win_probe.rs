use nsh_core::prelude::*;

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

/// Real active TCP connection mapped to an owning OS process.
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
    /// Transport protocol ("TCP").
    pub protocol: String,
    /// Local IPv4 address string.
    pub local_addr: String,
    /// Local TCP port.
    pub local_port: u32,
    /// Remote IPv4 address string.
    pub remote_addr: String,
    /// Remote TCP port.
    pub remote_port: u32,
    /// Whether remote IP belongs to RFC1918/loopback/link-local LAN range.
    pub is_lan: bool,
}

/// Combined real Windows network throughput, socket table, and process snapshot.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct NetworkSample {
    /// Measured physical/active NIC download throughput in bytes per second.
    pub total_down_bps: f64,
    /// Measured physical/active NIC upload throughput in bytes per second.
    pub total_up_bps: f64,
    /// Active remote TCP connections mapped to owning processes.
    pub connections: Vec<LiveConnEntry>,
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

    /// Samples real NIC throughput delta (bytes/sec), active TCP sockets, and running processes.
    pub async fn sample_network() -> NetworkSample {
        blocking(platform::sample_network_sync)
            .await
            .unwrap_or_else(|_| NetworkSample {
                total_down_bps: 0.0,
                total_up_bps: 0.0,
                connections: Vec::new(),
                processes: Vec::new(),
                raw_processes: Vec::new(),
            })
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

#[cfg(windows)]
mod platform {
    use super::{LiveConnEntry, NetworkSample, ProcessEntry, RawProcessNode};
    use std::collections::HashMap;
    use std::mem::{size_of, zeroed};
    use std::ptr::{null, null_mut};
    use std::sync::Mutex;
    use std::time::Instant;
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        FreeMibTable, GetExtendedTcpTable, GetIfTable2, MIB_IF_TABLE2, MIB_TCPTABLE_OWNER_PID,
        TCP_TABLE_OWNER_PID_ALL,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::AF_INET;
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };
    use windows_sys::Win32::UI::Controls::Dialogs::{
        GetOpenFileNameW, OFN_FILEMUSTEXIST, OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };
    use windows_sys::Win32::UI::Shell::{
        BIF_NEWDIALOGSTYLE, BIF_NONEWFOLDERBUTTON, BIF_RETURNONLYFSDIRS, BROWSEINFOW,
        SHBrowseForFolderW, SHGetPathFromIDListW,
    };

    static PREV_NET: Mutex<Option<(Instant, u64, u64)>> = Mutex::new(None);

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

    fn snapshot_processes() -> (Vec<RawProcessNode>, Vec<ProcessEntry>) {
        let mut raw = Vec::new();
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
                        let exe_path = query_full_process_path(pid).unwrap_or_else(|| name.clone());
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
        let (_, deduped) = snapshot_processes();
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

    fn sample_tcp_connections(raw: &[RawProcessNode]) -> Vec<LiveConnEntry> {
        let proc_map: HashMap<u32, &RawProcessNode> =
            raw.iter().map(|n| (n.pid, n)).collect();
        let mut conns = Vec::new();

        unsafe {
            let mut size: u32 = 0;
            let res = GetExtendedTcpTable(
                null_mut(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if res != ERROR_INSUFFICIENT_BUFFER && res != NO_ERROR {
                return conns;
            }
            if size == 0 {
                return conns;
            }
            let mut buf = vec![0u8; size as usize];
            let res2 = GetExtendedTcpTable(
                buf.as_mut_ptr() as *mut core::ffi::c_void,
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if res2 != NO_ERROR {
                return conns;
            }
            let table = &*(buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
            let rows = std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);

            for row in rows {
                if row.dwRemoteAddr == 0 {
                    continue;
                }
                // Keep active connected/connecting states (SYN_SENT=3 .. CLOSE_WAIT=8)
                if !(3..=8).contains(&row.dwState) {
                    continue;
                }
                let remote_port = u16::from_be(row.dwRemotePort as u16) as u32;
                let local_port = u16::from_be(row.dwLocalPort as u16) as u32;
                let local_addr = format_ipv4_le(row.dwLocalAddr);
                let remote_addr = format_ipv4_le(row.dwRemoteAddr);
                let is_lan = is_lan_ipv4(row.dwRemoteAddr);

                let (app_name, exe_path, parent_app_name) = match proc_map.get(&row.dwOwningPid) {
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
                    None => (
                        format!("PID {}", row.dwOwningPid),
                        format!("PID {}", row.dwOwningPid),
                        None,
                    ),
                };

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
                });
            }
        }

        conns.sort_by(|a, b| {
            a.app_name
                .to_lowercase()
                .cmp(&b.app_name.to_lowercase())
                .then_with(|| a.remote_addr.cmp(&b.remote_addr))
                .then_with(|| a.remote_port.cmp(&b.remote_port))
        });
        conns.truncate(200);
        conns
    }

    pub fn sample_network_sync() -> NetworkSample {
        let (total_down_bps, total_up_bps) = sample_throughput_bps();
        let (raw_processes, processes) = snapshot_processes();
        let connections = sample_tcp_connections(&raw_processes);
        NetworkSample {
            total_down_bps,
            total_up_bps,
            connections,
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
    use super::{NetworkSample, ProcessEntry};

    pub fn list_processes_sync() -> Vec<ProcessEntry> {
        Vec::new()
    }

    pub fn sample_network_sync() -> NetworkSample {
        NetworkSample {
            total_down_bps: 0.0,
            total_up_bps: 0.0,
            connections: Vec::new(),
            processes: Vec::new(),
            raw_processes: Vec::new(),
        }
    }

    pub fn pick_executable_sync() -> Option<String> {
        None
    }

    pub fn pick_directory_sync() -> Option<String> {
        None
    }
}
