use std::fs;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCP6TABLE_OWNER_PID, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_DWORD, REG_SZ, RegCloseKey, RegDeleteValueW,
    RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};

use super::{
    DetectedUpstream, PlatformCertStore, PlatformProcessLookup, PlatformProxyConfig, ProcessIdentity,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const INTERNET_SETTINGS_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
const INTERNET_OPTION_SETTINGS_CHANGED: u32 = 39;
const INTERNET_OPTION_REFRESH: u32 = 37;

#[link(name = "wininet")]
unsafe extern "system" {
    fn InternetSetOptionW(
        hinternet: *mut core::ffi::c_void,
        dwoption: u32,
        lpbuffer: *mut core::ffi::c_void,
        dwbufferlength: u32,
    ) -> i32;
}

#[derive(Default, Clone, Copy)]
pub struct WindowsPlatform;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyBackupSnapshot {
    dirty: bool,
    proxy_enable: Option<u32>,
    proxy_server: Option<String>,
    proxy_override: Option<String>,
}

fn wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn hidden_cmd(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn notify_wininet_changed() {
    unsafe {
        let _ = InternetSetOptionW(
            core::ptr::null_mut(),
            INTERNET_OPTION_SETTINGS_CHANGED,
            core::ptr::null_mut(),
            0,
        );
        let _ = InternetSetOptionW(
            core::ptr::null_mut(),
            INTERNET_OPTION_REFRESH,
            core::ptr::null_mut(),
            0,
        );
    }
}

fn open_internet_settings(access: u32) -> Result<HKEY, String> {
    let subkey = wide_null(INTERNET_SETTINGS_SUBKEY);
    let mut hkey: HKEY = core::ptr::null_mut();
    let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, access, &mut hkey) };
    if status != ERROR_SUCCESS {
        return Err(format!("RegOpenKeyExW failed with code {status}"));
    }
    Ok(hkey)
}

fn reg_read_dword(hkey: HKEY, name: &str) -> Option<u32> {
    let wname = wide_null(name);
    let mut val = 0u32;
    let mut len = std::mem::size_of::<u32>() as u32;
    let mut ty = 0u32;
    let status = unsafe {
        RegQueryValueExW(
            hkey,
            wname.as_ptr(),
            core::ptr::null_mut(),
            &mut ty,
            (&mut val as *mut u32).cast(),
            &mut len,
        )
    };
    if status == ERROR_SUCCESS && ty == REG_DWORD {
        Some(val)
    } else {
        None
    }
}

fn reg_read_sz(hkey: HKEY, name: &str) -> Option<String> {
    let wname = wide_null(name);
    let mut len = 0u32;
    let mut ty = 0u32;
    let status = unsafe {
        RegQueryValueExW(
            hkey,
            wname.as_ptr(),
            core::ptr::null_mut(),
            &mut ty,
            core::ptr::null_mut(),
            &mut len,
        )
    };
    if status != ERROR_SUCCESS || ty != REG_SZ || len < 2 {
        return None;
    }
    let mut buf = vec![0u16; (len as usize / 2) + 1];
    let status2 = unsafe {
        RegQueryValueExW(
            hkey,
            wname.as_ptr(),
            core::ptr::null_mut(),
            &mut ty,
            buf.as_mut_ptr().cast(),
            &mut len,
        )
    };
    if status2 != ERROR_SUCCESS {
        return None;
    }
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..end]))
}

fn reg_write_dword(hkey: HKEY, name: &str, val: u32) -> Result<(), String> {
    let wname = wide_null(name);
    let status = unsafe {
        RegSetValueExW(
            hkey,
            wname.as_ptr(),
            0,
            REG_DWORD,
            (&val as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(format!("RegSetValueExW({name}) failed: {status}"));
    }
    Ok(())
}

fn reg_write_sz(hkey: HKEY, name: &str, val: &str) -> Result<(), String> {
    let wname = wide_null(name);
    let wval = wide_null(val);
    let byte_len = (wval.len() * std::mem::size_of::<u16>()) as u32;
    let status = unsafe {
        RegSetValueExW(
            hkey,
            wname.as_ptr(),
            0,
            REG_SZ,
            wval.as_ptr().cast(),
            byte_len,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(format!("RegSetValueExW({name}) failed: {status}"));
    }
    Ok(())
}

fn reg_delete_value(hkey: HKEY, name: &str) -> Result<(), String> {
    let wname = wide_null(name);
    let status = unsafe { RegDeleteValueW(hkey, wname.as_ptr()) };
    if status != ERROR_SUCCESS && status != ERROR_FILE_NOT_FOUND {
        return Err(format!("RegDeleteValueW({name}) failed: {status}"));
    }
    Ok(())
}

fn backup_file_path(plat: &WindowsPlatform) -> PathBuf {
    plat.local_cache_dir().join("proxy_backup.json")
}

fn write_backup(path: &Path, snap: &ProxyBackupSnapshot) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create proxy backup dir failed: {e}"))?;
    }
    let json = serde_json::to_string_pretty(snap).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| format!("write proxy backup failed: {e}"))
}

fn parse_host_port_entry(entry: &str, default_proto: &str) -> Option<(String, String, u16)> {
    let mut s = entry.trim();
    if s.is_empty() {
        return None;
    }
    let mut proto = default_proto.to_owned();
    if let Some(rest) = s.strip_prefix("http://") {
        proto = "http".to_owned();
        s = rest;
    } else if let Some(rest) = s.strip_prefix("https://") {
        proto = "http".to_owned();
        s = rest;
    } else if let Some(rest) = s.strip_prefix("socks5://") {
        proto = "socks5".to_owned();
        s = rest;
    } else if let Some(rest) = s.strip_prefix("socks://") {
        proto = "socks5".to_owned();
        s = rest;
    }
    let s = s.trim_end_matches('/');
    let (host, port_str) = s.rsplit_once(':')?;
    let host = host.trim().trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() {
        return None;
    }
    let port: u16 = port_str.trim().parse().ok()?;
    if port == 0 {
        return None;
    }
    Some((proto, host.to_owned(), port))
}

fn parse_windows_proxy_server(raw: &str) -> Option<(String, String, u16)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        return parse_host_port_entry(trimmed, "http");
    }
    let mut https_candidate = None;
    let mut http_candidate = None;
    let mut socks_candidate = None;
    for part in trimmed.split(';') {
        let Some((scheme, target)) = part.split_once('=') else {
            continue;
        };
        let key = scheme.trim().to_ascii_lowercase();
        if key == "http" && http_candidate.is_none() {
            http_candidate = parse_host_port_entry(target, "http");
        } else if key == "https" && https_candidate.is_none() {
            https_candidate = parse_host_port_entry(target, "http");
        } else if (key == "socks" || key == "socks5") && socks_candidate.is_none() {
            socks_candidate = parse_host_port_entry(target, "socks5");
        }
    }
    http_candidate.or(https_candidate).or(socks_candidate)
}

fn apply_snapshot(snap: &ProxyBackupSnapshot) -> Result<(), String> {
    let hkey = open_internet_settings(KEY_READ | KEY_WRITE)?;
    let res = (|| {
        match snap.proxy_enable {
            Some(v) => reg_write_dword(hkey, "ProxyEnable", v)?,
            None => reg_write_dword(hkey, "ProxyEnable", 0)?,
        }
        match &snap.proxy_server {
            Some(s) => reg_write_sz(hkey, "ProxyServer", s)?,
            None => reg_delete_value(hkey, "ProxyServer")?,
        }
        match &snap.proxy_override {
            Some(o) => reg_write_sz(hkey, "ProxyOverride", o)?,
            None => reg_delete_value(hkey, "ProxyOverride")?,
        }
        Ok(())
    })();
    unsafe { RegCloseKey(hkey) };
    if res.is_ok() {
        notify_wininet_changed();
    }
    res
}

impl PlatformProxyConfig for WindowsPlatform {
    fn app_data_dir(&self) -> PathBuf {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                return PathBuf::from(appdata).join("MioWire");
            }
        }
        std::env::temp_dir().join("MioWire")
    }

    fn local_cache_dir(&self) -> PathBuf {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            if !local.trim().is_empty() {
                return PathBuf::from(local).join("MioWire");
            }
        }
        std::env::temp_dir().join("MioWire")
    }

    fn enable_system_proxy(&self, listen_port: u16, bypass_list: &[String]) -> Result<(), String> {
        let backup_path = backup_file_path(self);
        let existing_dirty = fs::read_to_string(&backup_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<ProxyBackupSnapshot>(&raw).ok())
            .filter(|s| s.dirty);

        let hkey = open_internet_settings(KEY_READ | KEY_WRITE)?;
        let res = (|| {
            if existing_dirty.is_none() {
                let snap = ProxyBackupSnapshot {
                    dirty: true,
                    proxy_enable: reg_read_dword(hkey, "ProxyEnable"),
                    proxy_server: reg_read_sz(hkey, "ProxyServer"),
                    proxy_override: reg_read_sz(hkey, "ProxyOverride"),
                };
                write_backup(&backup_path, &snap)?;
            }

            let mut overrides: Vec<String> = Vec::with_capacity(bypass_list.len() + 2);
            overrides.push("localhost".to_owned());
            overrides.push("127.*".to_owned());
            for item in bypass_list {
                let t = item.trim();
                if !t.is_empty() && !overrides.iter().any(|x| x.eq_ignore_ascii_case(t)) {
                    overrides.push(t.to_owned());
                }
            }
            overrides.push("<local>".to_owned());

            reg_write_dword(hkey, "ProxyEnable", 1)?;
            reg_write_sz(hkey, "ProxyServer", &format!("127.0.0.1:{listen_port}"))?;
            reg_write_sz(hkey, "ProxyOverride", &overrides.join(";"))?;
            Ok(())
        })();
        unsafe { RegCloseKey(hkey) };
        if res.is_ok() {
            notify_wininet_changed();
        }
        res
    }

    fn restore_system_proxy(&self) -> Result<(), String> {
        let backup_path = backup_file_path(self);
        let Ok(raw) = fs::read_to_string(&backup_path) else {
            return Ok(());
        };
        let Ok(mut snap) = serde_json::from_str::<ProxyBackupSnapshot>(&raw) else {
            let _ = fs::remove_file(&backup_path);
            return Ok(());
        };
        if !snap.dirty {
            return Ok(());
        }
        apply_snapshot(&snap)?;
        snap.dirty = false;
        let _ = write_backup(&backup_path, &snap);
        Ok(())
    }

    fn recover_dirty_system_proxy_if_needed(&self) -> Result<bool, String> {
        let backup_path = backup_file_path(self);
        let Ok(raw) = fs::read_to_string(&backup_path) else {
            return Ok(false);
        };
        let Ok(snap) = serde_json::from_str::<ProxyBackupSnapshot>(&raw) else {
            let _ = fs::remove_file(&backup_path);
            return Ok(false);
        };
        if !snap.dirty {
            return Ok(false);
        }
        self.restore_system_proxy()?;
        Ok(true)
    }

    fn detect_active_system_proxy(&self) -> Option<(String, String, u16)> {
        let hkey = open_internet_settings(KEY_READ).ok()?;
        let enabled = reg_read_dword(hkey, "ProxyEnable").unwrap_or(0);
        let server = reg_read_sz(hkey, "ProxyServer");
        unsafe { RegCloseKey(hkey) };
        if enabled != 1 {
            return None;
        }
        let raw = server?;
        parse_windows_proxy_server(&raw)
    }

    fn detect_local_upstreams(&self, exclude_port: Option<u16>) -> Vec<DetectedUpstream> {
        const CANDIDATES: &[(u16, &str, &str)] = &[
            (7890, "Clash / Mihomo", "http"),
            (7897, "Clash Verge Rev", "http"),
            (10808, "v2rayN (SOCKS5)", "socks5"),
            (10809, "v2rayN (HTTP)", "http"),
            (1080, "Local SOCKS5", "socks5"),
            (8080, "Local HTTP Proxy", "http"),
        ];

        let mut found = Vec::new();
        for &(port, label, protocol) in CANDIDATES {
            if Some(port) == exclude_port {
                continue;
            }
            let addr = SocketAddr::from(([127, 0, 0, 1], port));
            if TcpStream::connect_timeout(&addr, Duration::from_millis(65)).is_ok() {
                found.push(DetectedUpstream {
                    label: label.to_owned(),
                    protocol: protocol.to_owned(),
                    host: "127.0.0.1".to_owned(),
                    port,
                });
            }
        }
        found
    }
}

impl PlatformCertStore for WindowsPlatform {
    fn is_root_ca_trusted(&self, sha1_thumbprint: &str) -> bool {
        let clean = sha1_thumbprint.trim();
        if clean.is_empty() {
            return false;
        }
        hidden_cmd("certutil.exe")
            .args(["-user", "-verifystore", "Root", clean])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    fn install_root_ca(&self, cer_path: &Path) -> Result<(), String> {
        let out = hidden_cmd("certutil.exe")
            .args(["-user", "-addstore", "Root"])
            .arg(cer_path)
            .output()
            .map_err(|e| format!("failed to launch certutil.exe: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            let msg = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            let err = String::from_utf8_lossy(&out.stderr).trim().to_owned();
            Err(if !err.is_empty() {
                err
            } else if !msg.is_empty() {
                msg
            } else {
                "Root CA installation canceled or denied".to_owned()
            })
        }
    }

    fn uninstall_root_ca(&self, sha1_thumbprint: &str) -> Result<(), String> {
        let clean = sha1_thumbprint.trim();
        if clean.is_empty() {
            return Ok(());
        }
        let out = hidden_cmd("certutil.exe")
            .args(["-user", "-delstore", "Root", clean])
            .output()
            .map_err(|e| format!("failed to launch certutil.exe: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            let msg = String::from_utf8_lossy(&out.stderr).trim().to_owned();
            Err(if msg.is_empty() {
                "Failed removing Root CA from user store".to_owned()
            } else {
                msg
            })
        }
    }
}

fn query_process_identity(pid: u32) -> Option<ProcessIdentity> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 512];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
        CloseHandle(handle);
        if ok == 0 || size == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..size as usize]);
        let name = Path::new(&path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown")
            .to_owned();
        Some(ProcessIdentity { pid, name, path })
    }
}

fn lookup_ipv4_owner_pid(peer_ip: Ipv4Addr, peer_port: u16, proxy_port: u16) -> Option<u32> {
    let mut size = 0u32;
    let peer_be = u32::from_ne_bytes(peer_ip.octets());
    unsafe {
        let _ = GetExtendedTcpTable(
            core::ptr::null_mut(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize + 64];
        let rc = GetExtendedTcpTable(
            buf.as_mut_ptr().cast(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
        if rc != 0 {
            return None;
        }
        let table = &*(buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
        let rows = std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
        for row in rows {
            let local_port = u16::from_be((row.dwLocalPort & 0xFFFF) as u16);
            let remote_port = u16::from_be((row.dwRemotePort & 0xFFFF) as u16);
            if local_port == peer_port && remote_port == proxy_port && row.dwLocalAddr == peer_be {
                return Some(row.dwOwningPid);
            }
        }
    }
    None
}

fn lookup_ipv6_owner_pid(peer_ip: Ipv6Addr, peer_port: u16, proxy_port: u16) -> Option<u32> {
    let mut size = 0u32;
    let peer_bytes = peer_ip.octets();
    unsafe {
        let _ = GetExtendedTcpTable(
            core::ptr::null_mut(),
            &mut size,
            0,
            AF_INET6 as u32,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize + 64];
        let rc = GetExtendedTcpTable(
            buf.as_mut_ptr().cast(),
            &mut size,
            0,
            AF_INET6 as u32,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
        if rc != 0 {
            return None;
        }
        let table = &*(buf.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID);
        let rows = std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
        for row in rows {
            let local_port = u16::from_be((row.dwLocalPort & 0xFFFF) as u16);
            let remote_port = u16::from_be((row.dwRemotePort & 0xFFFF) as u16);
            if local_port == peer_port && remote_port == proxy_port && row.ucLocalAddr == peer_bytes
            {
                return Some(row.dwOwningPid);
            }
        }
    }
    None
}

impl PlatformProcessLookup for WindowsPlatform {
    fn lookup_loopback_peer(
        &self,
        peer_ip: IpAddr,
        peer_port: u16,
        proxy_port: u16,
    ) -> Option<ProcessIdentity> {
        let pid = match peer_ip {
            IpAddr::V4(v4) => lookup_ipv4_owner_pid(v4, peer_port, proxy_port),
            IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    lookup_ipv4_owner_pid(mapped, peer_port, proxy_port)
                        .or_else(|| lookup_ipv6_owner_pid(v6, peer_port, proxy_port))
                } else {
                    lookup_ipv6_owner_pid(v6, peer_port, proxy_port)
                }
            }
        }?;
        query_process_identity(pid)
    }
}
