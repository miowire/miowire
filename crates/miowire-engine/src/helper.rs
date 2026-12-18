//! Windows privilege elevation, UAC-free Scheduled Task helper, and authenticated loopback Daemon IPC.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::policy::{EnginePolicySnapshot, EngineRuntimeStatus};
use crate::windivert_ffi::locate_windivert_dir;

pub const DAEMON_EXE_NAME: &str = "miowire-daemon.exe";
pub const DAEMON_REQUEST_ARG: &str = "--request-file";
pub const DAEMON_TOKEN_HEADER: &str = "X-MioWire-Token";
const TASK_NAME_PREFIX: &str = "MioWire-ElevatedDaemon";
const REQUEST_FILE_NAME: &str = "windows-elevated-daemon-request.json";
const TASK_DEF_FILE_NAME: &str = "windows-elevated-daemon-task.xml";

static HELPER_REGISTERED_CACHE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonLaunchRequest {
    pub port: u16,
    pub token: String,
    pub parent_pid: u32,
    pub expires_at_unix: u64,
}

#[derive(Debug, Clone)]
pub struct DaemonSession {
    pub port: u16,
    pub token: String,
    pub pid: Option<u32>,
}

fn session_lock() -> &'static Mutex<Option<DaemonSession>> {
    static SESSION: OnceLock<Mutex<Option<DaemonSession>>> = OnceLock::new();
    SESSION.get_or_init(|| Mutex::new(None))
}

pub fn active_daemon_session() -> Option<DaemonSession> {
    session_lock().lock().ok().and_then(|g| g.clone())
}

pub fn set_daemon_session(session: Option<DaemonSession>) {
    if let Ok(mut g) = session_lock().lock() {
        *g = session;
    }
}

pub fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::Security::{
            GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 || token.is_null() {
                return false;
            }
            let mut elev = TOKEN_ELEVATION { TokenIsElevated: 0 };
            let mut returned = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                (&mut elev as *mut TOKEN_ELEVATION).cast(),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut returned,
            );
            CloseHandle(token);
            ok != 0 && elev.TokenIsElevated != 0
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(windows)]
pub fn current_user_sid_string() -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{
        GetSidIdentifierAuthority, GetSidSubAuthority, GetSidSubAuthorityCount,
        GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 || token.is_null() {
            return None;
        }
        let mut needed = 0u32;
        let _ = GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut needed);
        if needed == 0 {
            CloseHandle(token);
            return None;
        }
        let mut buf = vec![0u8; needed as usize];
        let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), needed, &mut needed);
        CloseHandle(token);
        if ok == 0 {
            return None;
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let sid = user.User.Sid;
        if sid.is_null() {
            return None;
        }
        let auth = &*GetSidIdentifierAuthority(sid);
        let sub_count = *GetSidSubAuthorityCount(sid);
        let auth_val: u64 = ((auth.Value[0] as u64) << 40)
            | ((auth.Value[1] as u64) << 32)
            | ((auth.Value[2] as u64) << 24)
            | ((auth.Value[3] as u64) << 16)
            | ((auth.Value[4] as u64) << 8)
            | (auth.Value[5] as u64);
        let mut out = format!("S-1-{auth_val}");
        for idx in 0..sub_count {
            let sub = *GetSidSubAuthority(sid, idx as u32);
            out.push('-');
            out.push_str(&sub.to_string());
        }
        Some(out)
    }
}

#[cfg(not(windows))]
pub fn current_user_sid_string() -> Option<String> {
    None
}

pub fn miowire_data_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("MioWire");
        }
    }
    std::env::temp_dir().join("MioWire")
}

pub fn request_file_path() -> PathBuf {
    miowire_data_dir().join("cache").join(REQUEST_FILE_NAME)
}

fn task_def_file_path() -> PathBuf {
    miowire_data_dir().join("cache").join(TASK_DEF_FILE_NAME)
}

pub fn resolve_daemon_exe_path() -> Option<PathBuf> {
    if let Ok(env_p) = std::env::var("MIOWIRE_DAEMON_PATH").or_else(|_| std::env::var("MIOPIPE_DAEMON_PATH")) {
        let p = PathBuf::from(env_p.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(Path::to_path_buf);
        for _ in 0..6 {
            if let Some(ref d) = cur {
                let direct = d.join(DAEMON_EXE_NAME);
                if direct.is_file() {
                    return Some(direct);
                }
                let in_bin = d.join("bin").join(DAEMON_EXE_NAME);
                if in_bin.is_file() {
                    return Some(in_bin);
                }
                cur = d.parent().map(Path::to_path_buf);
            }
        }
    }
    let bin_dir = locate_windivert_dir();
    let beside_driver = bin_dir.join(DAEMON_EXE_NAME);
    if beside_driver.is_file() {
        return Some(beside_driver);
    }
    let manifest_daemon = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../bin")
        .join(DAEMON_EXE_NAME);
    if manifest_daemon.is_file() {
        return Some(manifest_daemon.canonicalize().unwrap_or(manifest_daemon));
    }
    None
}

pub fn is_daemon_available() -> bool {
    cfg!(windows) && resolve_daemon_exe_path().is_some()
}

pub fn task_name_for_current_user() -> String {
    if let Some(sid) = current_user_sid_string() {
        format!("{TASK_NAME_PREFIX}-{}", sid.replace('-', "_"))
    } else {
        TASK_NAME_PREFIX.to_owned()
    }
}

fn escape_xml(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn unescape_xml(input: &str) -> String {
    input
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(unescape_xml(xml[start..end].trim()))
}

fn normalize_path_cmp(path: &Path) -> String {
    let abs = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let s = abs.to_string_lossy();
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    stripped.to_ascii_lowercase()
}

pub fn build_task_definition_xml(daemon_exe: &Path, request_file: &Path) -> String {
    let command = escape_xml(&daemon_exe.to_string_lossy());
    let arguments = escape_xml(&format!(
        "{DAEMON_REQUEST_ARG} \"{}\"",
        request_file.to_string_lossy()
    ));
    let working_dir = escape_xml(
        &daemon_exe
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .to_string_lossy(),
    );
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers />
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>3</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{command}</Command>
      <Arguments>{arguments}</Arguments>
      <WorkingDirectory>{working_dir}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>"#
    )
}

pub fn xml_matches_registration(xml: &str, daemon_exe: &Path, request_file: &Path) -> bool {
    let Some(cmd) = extract_xml_tag(xml, "Command") else {
        return false;
    };
    let Some(args) = extract_xml_tag(xml, "Arguments") else {
        return false;
    };
    if normalize_path_cmp(Path::new(&cmd)) != normalize_path_cmp(daemon_exe) {
        return false;
    }
    let expected_req = std::path::absolute(request_file).unwrap_or_else(|_| request_file.to_path_buf());
    let s = expected_req.to_string_lossy();
    let clean = s.strip_prefix(r"\\?\").unwrap_or(&s);
    let expected_args = format!("{DAEMON_REQUEST_ARG} \"{clean}\"");
    args.eq_ignore_ascii_case(&expected_args)
}

fn encode_utf16_le_with_bom(text: &str) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(2 + text.len() * 2);
    bytes.push(0xFF);
    bytes.push(0xFE);
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

fn decode_schtasks_output(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() >= 2 {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() >= 4 && bytes[1] == 0 && bytes[3] == 0 {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn cmd_no_window(bin: &str) -> std::process::Command {
    let mut c = std::process::Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

pub fn cached_helper_registered() -> bool {
    HELPER_REGISTERED_CACHE.load(Ordering::Relaxed)
}

pub fn is_helper_task_registered() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let Some(daemon_exe) = resolve_daemon_exe_path() else {
        HELPER_REGISTERED_CACHE.store(false, Ordering::Relaxed);
        return false;
    };
    let task_name = task_name_for_current_user();
    let Ok(out) = cmd_no_window("schtasks.exe")
        .args(["/Query", "/TN", &task_name, "/XML"])
        .output()
    else {
        HELPER_REGISTERED_CACHE.store(false, Ordering::Relaxed);
        return false;
    };
    if !out.status.success() {
        HELPER_REGISTERED_CACHE.store(false, Ordering::Relaxed);
        return false;
    }
    let xml = decode_schtasks_output(&out.stdout);
    let ok = xml_matches_registration(&xml, &daemon_exe, &request_file_path());
    HELPER_REGISTERED_CACHE.store(ok, Ordering::Relaxed);
    ok
}

fn encode_powershell_base64(script: &str) -> String {
    use base64::Engine;
    let mut utf16 = Vec::with_capacity(script.len() * 2);
    for u in script.encode_utf16() {
        utf16.extend_from_slice(&u.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(&utf16)
}

fn run_uac_powershell(script: &str) -> Result<(), String> {
    let encoded = encode_powershell_base64(script);
    let out = cmd_no_window("powershell.exe")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded])
        .output()
        .map_err(|e| format!("Failed launching PowerShell: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        if detail.to_ascii_lowercase().contains("cancel") {
            Err("用户已取消 UAC 管理员授权".to_owned())
        } else if detail.is_empty() {
            Err("UAC 管理员授权失败".to_owned())
        } else {
            Err(detail)
        }
    }
}

pub fn install_helper_task() -> Result<(), String> {
    if !cfg!(windows) {
        return Err("计划任务免 UAC 助手仅支持 Windows".to_owned());
    }
    let daemon_exe = resolve_daemon_exe_path()
        .ok_or_else(|| format!("未找到提权后台进程 {DAEMON_EXE_NAME}"))?;
    let req_file = request_file_path();
    let xml_file = task_def_file_path();
    if let Some(p) = xml_file.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    let xml = build_task_definition_xml(&daemon_exe, &req_file);
    std::fs::write(&xml_file, encode_utf16_le_with_bom(&xml))
        .map_err(|e| format!("写入计划任务定义失败: {e}"))?;

    let task_name = task_name_for_current_user();
    let res = if is_elevated() {
        let out = cmd_no_window("schtasks.exe")
            .args(["/Create", "/TN", &task_name, "/XML", &xml_file.to_string_lossy(), "/F"])
            .output()
            .map_err(|e| format!("调用 schtasks 失败: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
        }
    } else {
        let args = format!(
            "/Create /TN \"{}\" /XML \"{}\" /F",
            task_name.replace('\'', "''"),
            xml_file.to_string_lossy().replace('\'', "''")
        );
        let script = format!(
            "$p = Start-Process -FilePath 'schtasks.exe' -ArgumentList '{args}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; if ($p) {{ exit $p.ExitCode }}"
        );
        run_uac_powershell(&script)
    };
    let _ = std::fs::remove_file(&xml_file);
    if res.is_ok() {
        HELPER_REGISTERED_CACHE.store(true, Ordering::Relaxed);
    }
    res
}

pub fn helper_task_exists_for_current_user() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let task_name = task_name_for_current_user();
    cmd_no_window("schtasks.exe")
        .args(["/Query", "/TN", &task_name])
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

pub fn uninstall_helper_task() -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    let task_name = task_name_for_current_user();
    let res = if is_elevated() {
        let out = cmd_no_window("schtasks.exe")
            .args(["/Delete", "/TN", &task_name, "/F"])
            .output()
            .map_err(|e| format!("调用 schtasks 失败: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
        }
    } else {
        let args = format!("/Delete /TN \"{}\" /F", task_name.replace('\'', "''"));
        let script = format!(
            "$p = Start-Process -FilePath 'schtasks.exe' -ArgumentList '{args}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; if ($p) {{ exit $p.ExitCode }}"
        );
        run_uac_powershell(&script)
    };
    if res.is_ok() {
        HELPER_REGISTERED_CACHE.store(false, Ordering::Relaxed);
    }
    res
}

fn parse_tasklist_pids(csv_stdout: &str, exclude_pid: u32) -> Vec<u32> {
    csv_stdout
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("INFO:") {
                return None;
            }
            let mut cols = trimmed.split("\",\"");
            let img = cols.next()?.trim_matches('"');
            if !img.eq_ignore_ascii_case(DAEMON_EXE_NAME) {
                return None;
            }
            let pid_str = cols.next()?.trim_matches('"').replace(',', "");
            let pid = pid_str.trim().parse::<u32>().ok()?;
            (pid != exclude_pid).then_some(pid)
        })
        .collect()
}

fn has_other_daemon_process(exclude_pid: u32) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let filter = format!("IMAGENAME eq {DAEMON_EXE_NAME}");
    let Ok(out) = cmd_no_window("tasklist.exe")
        .args(["/FI", &filter, "/FO", "CSV", "/NH"])
        .output()
    else {
        return false;
    };
    !parse_tasklist_pids(&String::from_utf8_lossy(&out.stdout), exclude_pid).is_empty()
}

pub fn uninstall_helper_and_stop_daemons(exclude_pid: u32) -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    // Give any running daemon whose parent UI just exited ~800ms to exit cleanly via its watchdog.
    for _ in 0..8 {
        if !has_other_daemon_process(exclude_pid) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    let has_task = helper_task_exists_for_current_user();
    let has_daemon = has_other_daemon_process(exclude_pid);
    if !has_task && !has_daemon {
        return Ok(());
    }

    if is_elevated() {
        if has_daemon {
            let img_filter = format!("IMAGENAME eq {DAEMON_EXE_NAME}");
            let pid_filter = format!("PID ne {exclude_pid}");
            let _ = cmd_no_window("taskkill.exe")
                .args(["/F", "/FI", &img_filter, "/FI", &pid_filter])
                .output();
            for _ in 0..10 {
                if !has_other_daemon_process(exclude_pid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        if has_task {
            uninstall_helper_task()?;
        }
        return Ok(());
    }

    let task_name = task_name_for_current_user().replace('\'', "''");
    let task_block = if has_task {
        format!(
            "& schtasks.exe /Delete /TN '{task_name}' /F 2>$null | Out-Null; $rc = $LASTEXITCODE; "
        )
    } else {
        "$rc = 0; ".to_owned()
    };
    let inner = format!(
        "Get-Process -Name 'miowire-daemon' -ErrorAction SilentlyContinue | Where-Object {{ $_.Id -ne {exclude_pid} }} | Stop-Process -Force -ErrorAction SilentlyContinue; \
         {task_block}\
         $deadline = [DateTime]::UtcNow.AddSeconds(1); \
         while ([DateTime]::UtcNow -lt $deadline) {{ \
           if (-not (Get-Process -Name 'miowire-daemon' -ErrorAction SilentlyContinue | Where-Object {{ $_.Id -ne {exclude_pid} }})) {{ break }}; \
           Start-Sleep -Milliseconds 100 \
         }}; \
         if ($rc -ne 0) {{ & schtasks.exe /Query /TN '{task_name}' 2>$null | Out-Null; if ($LASTEXITCODE -eq 0) {{ exit $rc }} }}; \
         exit 0"
    );
    let inner_b64 = encode_powershell_base64(&inner);
    let outer = format!(
        "$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','{inner_b64}') -Verb RunAs -WindowStyle Hidden -Wait -PassThru; if ($p) {{ exit $p.ExitCode }}"
    );
    let res = run_uac_powershell(&outer);
    if res.is_ok() && has_task {
        HELPER_REGISTERED_CACHE.store(false, Ordering::Relaxed);
    }
    res
}

fn find_free_loopback_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed binding ephemeral loopback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed reading local_addr: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn generate_hex_token() -> String {
    let mut raw = [0u8; 24];
    let _ = getrandom::fill(&mut raw);
    let mut s = String::with_capacity(raw.len() * 2);
    for b in raw {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn write_launch_request_file(port: u16, token: &str) -> Result<PathBuf, String> {
    let req_path = request_file_path();
    if let Some(p) = req_path.parent() {
        std::fs::create_dir_all(p).map_err(|e| format!("创建缓存目录失败: {e}"))?;
    }
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let payload = DaemonLaunchRequest {
        port,
        token: token.to_owned(),
        parent_pid: std::process::id(),
        expires_at_unix: now_unix + 30,
    };
    let json = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::write(&req_path, json).map_err(|e| format!("写入启动凭据失败: {e}"))?;
    Ok(req_path)
}

pub fn http_daemon_request(
    session: &DaemonSession,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<String, String> {
    let addr = format!("127.0.0.1:{}", session.port);
    let mut stream = TcpStream::connect_timeout(
        &addr.parse().map_err(|e| format!("Bad addr: {e}"))?,
        Duration::from_millis(800),
    )
    .map_err(|e| format!("Daemon IPC connect failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(2500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));

    let body_bytes = body.unwrap_or("").as_bytes();
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{DAEMON_TOKEN_HEADER}: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        session.port,
        session.token,
        body_bytes.len()
    );
    stream
        .write_all(req.as_bytes())
        .and_then(|_| stream.write_all(body_bytes))
        .and_then(|_| stream.flush())
        .map_err(|e| format!("Daemon IPC write failed: {e}"))?;

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    reader
        .read_line(&mut status_line)
        .map_err(|e| format!("Daemon IPC read status failed: {e}"))?;
    let status_code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);

    let mut content_len: usize = 0;
    loop {
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .map_err(|e| format!("Daemon IPC read header failed: {e}"))?;
        if line == "\r\n" || line == "\n" || line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("Content-Length") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
    }

    let mut body_buf = if content_len > 0 {
        let mut b = vec![0u8; content_len];
        reader
            .read_exact(&mut b)
            .map_err(|e| format!("Daemon IPC read body failed: {e}"))?;
        b
    } else {
        let mut b = Vec::new();
        let _ = reader.read_to_end(&mut b);
        b
    };
    let text = String::from_utf8_lossy(&mut body_buf).into_owned();
    if status_code >= 200 && status_code < 300 {
        Ok(text)
    } else {
        Err(format!("Daemon HTTP {status_code}: {text}"))
    }
}

pub fn launch_daemon(allow_uac: bool) -> Result<DaemonSession, String> {
    if let Some(existing) = active_daemon_session() {
        if http_daemon_request(&existing, "GET", "/health", None).is_ok() {
            return Ok(existing);
        }
        set_daemon_session(None);
    }

    let daemon_exe = resolve_daemon_exe_path()
        .ok_or_else(|| format!("未找到提权后台进程 {DAEMON_EXE_NAME}"))?;
    let port = find_free_loopback_port()?;
    let token = generate_hex_token();
    let req_file = write_launch_request_file(port, &token)?;

    let use_task = is_helper_task_registered();
    if use_task {
        let task_name = task_name_for_current_user();
        let out = cmd_no_window("schtasks.exe")
            .args(["/Run", "/TN", &task_name])
            .output()
            .map_err(|e| format!("唤醒计划任务失败: {e}"))?;
        if !out.status.success() {
            let _ = std::fs::remove_file(&req_file);
            return Err(format!(
                "计划任务唤醒失败: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
    } else if allow_uac {
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Foundation::{ERROR_CANCELLED, GetLastError};
            use windows_sys::Win32::UI::Shell::ShellExecuteW;
            use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

            let verb: Vec<u16> = "runas\0".encode_utf16().collect();
            let file: Vec<u16> = daemon_exe
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let params_str = format!("{DAEMON_REQUEST_ARG} \"{}\"", req_file.to_string_lossy());
            let params: Vec<u16> = params_str.encode_utf16().chain(std::iter::once(0)).collect();
            let cwd: Vec<u16> = daemon_exe
                .parent()
                .map(|p| p.as_os_str().encode_wide().chain(std::iter::once(0)).collect())
                .unwrap_or_else(|| vec![0]);

            let ret = unsafe {
                ShellExecuteW(
                    std::ptr::null_mut(),
                    verb.as_ptr(),
                    file.as_ptr(),
                    params.as_ptr(),
                    cwd.as_ptr(),
                    SW_HIDE,
                )
            };
            if (ret as isize) <= 32 {
                let _ = std::fs::remove_file(&req_file);
                let err = unsafe { GetLastError() };
                if err == ERROR_CANCELLED {
                    return Err("用户已取消 UAC 管理员提权".to_owned());
                }
                return Err(format!("UAC 提权启动 Daemon 失败 (Win32 error {err})"));
            }
        }
        #[cfg(not(windows))]
        {
            let _ = daemon_exe;
            return Err("Daemon UAC elevation only supported on Windows".to_owned());
        }
    } else {
        let _ = std::fs::remove_file(&req_file);
        return Err("需要管理员权限或先安装“免 UAC 计划任务后台助手”".to_owned());
    }

    let mut session = DaemonSession {
        port,
        token,
        pid: None,
    };

    // Wait up to 4.5s for daemon loopback HTTP server to come up
    let deadline = std::time::Instant::now() + Duration::from_millis(4500);
    while std::time::Instant::now() < deadline {
        if let Ok(raw) = http_daemon_request(&session, "GET", "/health", None) {
            if let Ok(st) = serde_json::from_str::<EngineRuntimeStatus>(&raw) {
                session.pid = st.daemon_pid;
                set_daemon_session(Some(session.clone()));
                return Ok(session);
            }
        }
        std::thread::sleep(Duration::from_millis(80));
    }

    let _ = std::fs::remove_file(&req_file);
    Err("等待提权后台引擎响应超时".to_owned())
}

pub fn sync_daemon_policy(
    session: &DaemonSession,
    policy: &EnginePolicySnapshot,
) -> Result<EngineRuntimeStatus, String> {
    let json = serde_json::to_string(policy).map_err(|e| e.to_string())?;
    let resp = http_daemon_request(session, "PUT", "/policy", Some(&json))?;
    serde_json::from_str::<EngineRuntimeStatus>(&resp)
        .map_err(|e| format!("Invalid daemon /policy JSON: {e}"))
}

pub fn query_daemon_status(session: &DaemonSession) -> Result<EngineRuntimeStatus, String> {
    let resp = http_daemon_request(session, "GET", "/stats", None)?;
    serde_json::from_str::<EngineRuntimeStatus>(&resp)
        .map_err(|e| format!("Invalid daemon /stats JSON: {e}"))
}

pub fn query_daemon_telemetry(
    session: &DaemonSession,
) -> Result<crate::policy::EngineTrafficSnapshot, String> {
    let resp = http_daemon_request(session, "GET", "/telemetry", None)?;
    serde_json::from_str::<crate::policy::EngineTrafficSnapshot>(&resp)
        .map_err(|e| format!("Invalid daemon /telemetry JSON: {e}"))
}

pub fn stop_daemon() -> bool {
    let Some(session) = active_daemon_session() else {
        return false;
    };
    let ok = http_daemon_request(&session, "POST", "/shutdown", None).is_ok();
    set_daemon_session(None);
    ok
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scheduled_task_xml_round_trip_matches_paths_and_escapes_xml() {
        let exe = PathBuf::from(r"D:\Program Files\MioWire & Net\bin\miowire-daemon.exe");
        let req = PathBuf::from(r"C:\Users\Alice\AppData\Local\MioWire\cache\windows-elevated-daemon-request.json");
        let xml = build_task_definition_xml(&exe, &req);
        assert!(xml.contains("<RunLevel>HighestAvailable</RunLevel>"));
        assert!(xml.contains("MioWire &amp; Net"));
        assert!(xml_matches_registration(&xml, &exe, &req));
        assert!(!xml_matches_registration(
            &xml,
            Path::new(r"C:\Other\miowire-daemon.exe"),
            &req
        ));
    }

    #[test]
    fn parse_tasklist_pids_filters_current_pid_and_info_lines() {
        let csv = "\"INFO: No tasks are running which match the specified criteria.\"\r\n\
                   \"miowire-daemon.exe\",\"1024\",\"Console\",\"1\",\"12,340 K\"\r\n\
                   \"miowire-daemon.exe\",\"2048\",\"Console\",\"1\",\"8,000 K\"\r\n\
                   \"other.exe\",\"3072\",\"Console\",\"1\",\"1,000 K\"\r\n";
        assert_eq!(parse_tasklist_pids(csv, 1024), vec![2048]);
        assert!(parse_tasklist_pids("\"INFO: None\"\r\n", 1024).is_empty());
    }
}
