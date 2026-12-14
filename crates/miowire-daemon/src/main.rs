//! Standalone elevated WinDivert 2.2 daemon for MioWire (`miowire-daemon.exe`).
//!
//! Invoked via Windows Scheduled Task (UAC-free once installed) or temporary `runas`.
//! Monitors GUI parent PID every 500ms and tears down all WinDivert handles immediately on exit.

#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use miowire_engine::helper::{DAEMON_TOKEN_HEADER, DaemonLaunchRequest, is_elevated};
use miowire_engine::policy::EnginePolicySnapshot;
use miowire_engine::ShaperRuntime;

static GLOBAL_RUNTIME: OnceLock<Arc<ShaperRuntime>> = OnceLock::new();
static GLOBAL_SHUTDOWN: OnceLock<Arc<AtomicBool>> = OnceLock::new();

#[cfg(windows)]
unsafe extern "system" fn console_ctrl_handler(_ctrl_type: u32) -> i32 {
    if let Some(flag) = GLOBAL_SHUTDOWN.get() {
        flag.store(true, Ordering::SeqCst);
    }
    if let Some(rt) = GLOBAL_RUNTIME.get() {
        rt.stop();
    }
    1
}

#[cfg(windows)]
fn is_pid_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };
    if pid == 0 {
        return false;
    }
    unsafe {
        let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if h.is_null() {
            return false;
        }
        let wait_rc = WaitForSingleObject(h, 0);
        CloseHandle(h);
        wait_rc == WAIT_TIMEOUT
    }
}

#[cfg(not(windows))]
fn is_pid_alive(_pid: u32) -> bool {
    true
}

struct DaemonConfig {
    port: u16,
    token: String,
    parent_pid: Option<u32>,
    allow_driver: bool,
}

fn parse_cli_args() -> Result<DaemonConfig, String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut request_file: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut token: Option<String> = None;
    let mut parent_pid: Option<u32> = None;
    let mut allow_driver = true;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--request-file" if i + 1 < args.len() => {
                request_file = Some(args[i + 1].clone());
                i += 2;
            }
            "--port" if i + 1 < args.len() => {
                port = args[i + 1].parse().ok();
                i += 2;
            }
            "--token" if i + 1 < args.len() => {
                token = Some(args[i + 1].clone());
                i += 2;
            }
            "--parent-pid" if i + 1 < args.len() => {
                parent_pid = args[i + 1].parse().ok();
                i += 2;
            }
            "--no-driver" => {
                allow_driver = false;
                i += 1;
            }
            _ => i += 1,
        }
    }

    if let Some(ref req_path) = request_file {
        let raw = std::fs::read_to_string(req_path)
            .map_err(|e| format!("Failed reading request file {req_path}: {e}"))?;
        let _ = std::fs::remove_file(req_path);
        let parsed: DaemonLaunchRequest =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid launch request JSON: {e}"))?;
        let now_unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if parsed.expires_at_unix > 0 && now_unix > parsed.expires_at_unix + 60 {
            return Err("Launch request file expired".to_owned());
        }
        return Ok(DaemonConfig {
            port: parsed.port,
            token: parsed.token,
            parent_pid: Some(parsed.parent_pid),
            allow_driver,
        });
    }

    Ok(DaemonConfig {
        port: port.ok_or_else(|| "Missing --request-file or --port".to_owned())?,
        token: token.ok_or_else(|| "Missing --token".to_owned())?,
        parent_pid,
        allow_driver,
    })
}

fn write_http_json(stream: &mut TcpStream, status: u16, status_text: &str, body: &str) {
    let bytes = body.as_bytes();
    let header = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(bytes);
    let _ = stream.flush();
}

fn handle_client(
    mut stream: TcpStream,
    token: &str,
    runtime: &Arc<ShaperRuntime>,
    shutdown_flag: &Arc<AtomicBool>,
    allow_driver: bool,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(2000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));
    let mut reader = BufReader::new(&mut stream);

    let mut req_line = String::new();
    if reader.read_line(&mut req_line).is_err() || req_line.is_empty() {
        return;
    }
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let mut header_token = String::new();
    let mut content_len: usize = 0;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() || line.is_empty() || line == "\r\n" || line == "\n"
        {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let kt = k.trim();
            if kt.eq_ignore_ascii_case(DAEMON_TOKEN_HEADER) {
                header_token = v.trim().to_owned();
            } else if kt.eq_ignore_ascii_case("Content-Length") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
    }

    let mut body = String::new();
    if content_len > 0 && content_len <= 8 * 1024 * 1024 {
        let mut buf = vec![0u8; content_len];
        if reader.read_exact(&mut buf).is_err() {
            write_http_json(
                &mut stream,
                400,
                "Bad Request",
                r#"{"error":"truncated body"}"#,
            );
            return;
        }
        body = String::from_utf8_lossy(&buf).into_owned();
    }
    drop(reader);

    if header_token != token {
        write_http_json(
            &mut stream,
            401,
            "Unauthorized",
            r#"{"error":"invalid token"}"#,
        );
        return;
    }

    let self_pid = Some(std::process::id());
    let elevated = is_elevated();

    match (method, path) {
        ("GET", "/health") | ("GET", "/stats") => {
            let st = runtime.status("daemon", elevated, true, true, self_pid);
            let json = serde_json::to_string(&st).unwrap_or_else(|_| "{}".to_owned());
            write_http_json(&mut stream, 200, "OK", &json);
        }
        ("GET", "/telemetry") => {
            let snap = runtime.snapshot_traffic_rates();
            let json = serde_json::to_string(&snap).unwrap_or_else(|_| r#"{"pids":[],"flows":[]}"#.to_owned());
            write_http_json(&mut stream, 200, "OK", &json);
        }
        ("PUT", "/policy") => {
            let snap: EnginePolicySnapshot = match serde_json::from_str(&body) {
                Ok(s) => s,
                Err(e) => {
                    let msg = serde_json::json!({ "error": format!("Invalid policy JSON: {e}") });
                    write_http_json(&mut stream, 400, "Bad Request", &msg.to_string());
                    return;
                }
            };
            let should_run = snap.engine_running;
            runtime.update_policy(&snap);
            if allow_driver {
                if should_run && !runtime.is_active() {
                    if let Err(err) = runtime.start() {
                        let mut st = runtime.status("daemon", elevated, true, true, self_pid);
                        st.last_error = Some(err);
                        let json = serde_json::to_string(&st).unwrap_or_else(|_| "{}".to_owned());
                        write_http_json(&mut stream, 500, "Internal Server Error", &json);
                        return;
                    }
                } else if !should_run && runtime.is_active() {
                    runtime.stop();
                }
            }
            let st = runtime.status("daemon", elevated, true, true, self_pid);
            let json = serde_json::to_string(&st).unwrap_or_else(|_| "{}".to_owned());
            write_http_json(&mut stream, 200, "OK", &json);
        }
        ("POST", "/shutdown") => {
            shutdown_flag.store(true, Ordering::SeqCst);
            runtime.stop();
            write_http_json(&mut stream, 200, "OK", r#"{"ok":true}"#);
        }
        _ => {
            write_http_json(&mut stream, 404, "Not Found", r#"{"error":"not found"}"#);
        }
    }
}

pub fn run_control_server(
    listener: TcpListener,
    token: String,
    runtime: Arc<ShaperRuntime>,
    shutdown_flag: Arc<AtomicBool>,
    allow_driver: bool,
) {
    let _ = listener.set_nonblocking(true);
    while !shutdown_flag.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                handle_client(stream, &token, &runtime, &shutdown_flag, allow_driver);
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
    runtime.stop();
}

fn main() {
    if std::env::args().skip(1).any(|arg| arg == "--uninstall-helper") {
        if miowire_engine::helper::helper_task_exists_for_current_user() {
            if let Err(err) = miowire_engine::helper::uninstall_helper_task() {
                eprintln!("miowire-daemon: uninstall helper failed: {err}");
                std::process::exit(1);
            }
        }
        return;
    }

    let cfg = match parse_cli_args() {
        Ok(c) => c,
        Err(err) => {
            eprintln!("miowire-daemon: {err}");
            std::process::exit(2);
        }
    };

    let runtime = Arc::new(ShaperRuntime::new());
    let shutdown_flag = Arc::new(AtomicBool::new(false));
    let _ = GLOBAL_RUNTIME.set(runtime.clone());
    let _ = GLOBAL_SHUTDOWN.set(shutdown_flag.clone());

    let rt_panic = runtime.clone();
    std::panic::set_hook(Box::new(move |_| {
        rt_panic.stop();
    }));

    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::System::Console::SetConsoleCtrlHandler(Some(console_ctrl_handler), 1);
    }

    let listener = match TcpListener::bind(("127.0.0.1", cfg.port)) {
        Ok(l) => l,
        Err(err) => {
            eprintln!("miowire-daemon: bind 127.0.0.1:{} failed: {err}", cfg.port);
            std::process::exit(3);
        }
    };
    runtime.add_exempt_loopback_port(cfg.port);

    if let Some(ppid) = cfg.parent_pid {
        let stop = shutdown_flag.clone();
        let rt_wd = runtime.clone();
        let _ = std::thread::Builder::new()
            .name("miowire-parent-watchdog".to_owned())
            .spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(500));
                    if !is_pid_alive(ppid) {
                        stop.store(true, Ordering::SeqCst);
                        rt_wd.stop();
                        break;
                    }
                }
            });
    }

    run_control_server(listener, cfg.token, runtime, shutdown_flag, cfg.allow_driver);
}

#[cfg(test)]
mod tests {
    use super::*;
    use miowire_engine::helper::{DaemonSession, http_daemon_request, sync_daemon_policy};
    use miowire_engine::policy::EngineRuntimeStatus;

    #[test]
    fn daemon_http_control_server_auth_policy_and_shutdown() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = "test-secret-token-256".to_owned();
        let rt = Arc::new(ShaperRuntime::new());
        let shutdown = Arc::new(AtomicBool::new(false));

        let rt_bg = rt.clone();
        let sd_bg = shutdown.clone();
        let tok_bg = token.clone();
        let handle = std::thread::spawn(move || {
            run_control_server(listener, tok_bg, rt_bg, sd_bg, false);
        });

        let bad_session = DaemonSession {
            port,
            token: "wrong-token".to_owned(),
            pid: None,
        };
        let bad_res = http_daemon_request(&bad_session, "GET", "/health", None);
        assert!(bad_res.is_err());
        assert!(bad_res.unwrap_err().contains("401"));

        let session = DaemonSession {
            port,
            token,
            pid: None,
        };
        let health_json = http_daemon_request(&session, "GET", "/health", None).unwrap();
        let health: EngineRuntimeStatus = serde_json::from_str(&health_json).unwrap();
        assert_eq!(health.mode, "daemon");

        let mut policy = EnginePolicySnapshot::default();
        policy.engine_running = true;
        policy.preferences.bypass_lan = false;
        let synced = sync_daemon_policy(&session, &policy).unwrap();
        assert_eq!(synced.mode, "daemon");

        let shutdown_resp = http_daemon_request(&session, "POST", "/shutdown", None).unwrap();
        assert!(shutdown_resp.contains("true"));
        handle.join().unwrap();
    }
}
