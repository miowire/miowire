use std::collections::HashMap;
use std::fs;
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::unix_helpers::{
    build_macos_bypass_domains, find_proc_net_tcp_inode, format_gsettings_ignore_hosts,
    macos_security_output_has_thumbprint, parse_lsof_pid_cmd, parse_macos_network_services,
    parse_macos_proxy_block, trim_gsettings_value,
};
use super::{
    DetectedUpstream, PlatformCertStore, PlatformProcessLookup, PlatformProxyConfig, ProcessIdentity,
};

#[derive(Default, Clone, Copy)]
pub struct UnixPlatform;

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

fn backup_file_path(plat: &UnixPlatform) -> PathBuf {
    plat.app_data_dir().join("system_proxy_backup.json")
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct MacServiceBackup {
    service: String,
    http_enabled: bool,
    http_host: String,
    http_port: u16,
    https_enabled: bool,
    https_host: String,
    https_port: u16,
    bypass_domains: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct LinuxGnomeBackup {
    mode: String,
    http_host: String,
    http_port: i64,
    https_host: String,
    https_port: i64,
    ignore_hosts: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct UnixProxyBackup {
    #[serde(default)]
    mac_services: Vec<MacServiceBackup>,
    #[serde(default)]
    linux_gnome: Option<LinuxGnomeBackup>,
}

fn run_cmd_capture(bin: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(bin).args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn run_cmd_ok(bin: &str, args: &[&str]) -> Result<(), String> {
    let out = Command::new(bin)
        .args(args)
        .output()
        .map_err(|e| format!("执行 `{bin}` 失败: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(format!("`{bin}` 返回非零退出码: {detail}"));
    }
    Ok(())
}

impl PlatformProxyConfig for UnixPlatform {
    fn app_data_dir(&self) -> PathBuf {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
            return PathBuf::from(xdg).join("miowire");
        }
        #[cfg(target_os = "macos")]
        {
            return home_dir()
                .join("Library")
                .join("Application Support")
                .join("MioWire");
        }
        #[cfg(not(target_os = "macos"))]
        {
            home_dir().join(".config").join("miowire")
        }
    }

    fn local_cache_dir(&self) -> PathBuf {
        if let Some(xdg) = std::env::var_os("XDG_CACHE_HOME") {
            return PathBuf::from(xdg).join("miowire");
        }
        #[cfg(target_os = "macos")]
        {
            return home_dir().join("Library").join("Caches").join("MioWire");
        }
        #[cfg(not(target_os = "macos"))]
        {
            home_dir().join(".cache").join("miowire")
        }
    }

    fn detect_active_system_proxy(&self) -> Option<(String, String, u16)> {
        #[cfg(target_os = "macos")]
        {
            let services_out = run_cmd_capture("networksetup", &["-listallnetworkservices"])?;
            for svc in parse_macos_network_services(&services_out) {
                if let Some(web_out) = run_cmd_capture("networksetup", &["-getwebproxy", &svc]) {
                    if let Some((true, host, port)) = parse_macos_proxy_block(&web_out) {
                        if !host.is_empty() && port > 0 {
                            return Some(("http".to_owned(), host, port));
                        }
                    }
                }
            }
            None
        }
        #[cfg(target_os = "linux")]
        {
            let mode = trim_gsettings_value(&run_cmd_capture(
                "gsettings",
                &["get", "org.gnome.system.proxy", "mode"],
            )?);
            if mode == "manual" {
                let host = trim_gsettings_value(&run_cmd_capture(
                    "gsettings",
                    &["get", "org.gnome.system.proxy.http", "host"],
                )?);
                let port: u16 = run_cmd_capture(
                    "gsettings",
                    &["get", "org.gnome.system.proxy.http", "port"],
                )?
                .trim()
                .parse()
                .ok()?;
                if !host.is_empty() && port > 0 {
                    return Some(("http".to_owned(), host, port));
                }
            }
            if let Ok(env_proxy) = std::env::var("https_proxy").or_else(|_| std::env::var("http_proxy")) {
                let clean = env_proxy
                    .trim()
                    .trim_start_matches("http://")
                    .trim_start_matches("https://");
                if let Some((h, p)) = clean.rsplit_once(':') {
                    if let Ok(port) = p.trim_end_matches('/').parse::<u16>() {
                        return Some(("http".to_owned(), h.to_owned(), port));
                    }
                }
            }
            None
        }
    }

    fn enable_system_proxy(&self, listen_port: u16, bypass_list: &[String]) -> Result<(), String> {
        let backup_path = backup_file_path(self);
        let _ = self.app_data_dir();
        if let Some(parent) = backup_path.parent() {
            let _ = fs::create_dir_all(parent);
        }

        #[cfg(target_os = "macos")]
        {
            let services_raw = run_cmd_capture("networksetup", &["-listallnetworkservices"])
                .ok_or_else(|| "无法读取 macOS networksetup 网络服务列表".to_owned())?;
            let services = parse_macos_network_services(&services_raw);
            if services.is_empty() {
                return Err("未找到可用的 macOS 网络服务".to_owned());
            }

            if !backup_path.exists() {
                let mut mac_backups = Vec::new();
                for svc in &services {
                    let http = run_cmd_capture("networksetup", &["-getwebproxy", svc])
                        .and_then(|s| parse_macos_proxy_block(&s))
                        .unwrap_or((false, String::new(), 0));
                    let https = run_cmd_capture("networksetup", &["-getsecurewebproxy", svc])
                        .and_then(|s| parse_macos_proxy_block(&s))
                        .unwrap_or((false, String::new(), 0));
                    let bypass_raw = run_cmd_capture("networksetup", &["-getproxybypassdomains", svc])
                        .unwrap_or_default();
                    let bypass_domains: Vec<String> = bypass_raw
                        .lines()
                        .map(str::trim)
                        .filter(|l| !l.is_empty() && !l.starts_with("There aren't"))
                        .map(|s| s.to_owned())
                        .collect();
                    mac_backups.push(MacServiceBackup {
                        service: svc.clone(),
                        http_enabled: http.0,
                        http_host: http.1,
                        http_port: http.2,
                        https_enabled: https.0,
                        https_host: https.1,
                        https_port: https.2,
                        bypass_domains,
                    });
                }
                let snap = UnixProxyBackup {
                    mac_services: mac_backups,
                    linux_gnome: None,
                };
                if let Ok(json) = serde_json::to_string_pretty(&snap) {
                    let _ = fs::write(&backup_path, json);
                }
            }

            let port_str = listen_port.to_string();
            let domains = build_macos_bypass_domains(bypass_list);
            let mut arg_refs: Vec<&str> = Vec::with_capacity(domains.len() + 2);
            let mut first_err: Option<String> = None;
            for svc in &services {
                if let Err(e) = run_cmd_ok("networksetup", &["-setwebproxy", svc, "127.0.0.1", &port_str]) {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                    continue;
                }
                let _ = run_cmd_ok("networksetup", &["-setwebproxystate", svc, "on"]);
                let _ = run_cmd_ok("networksetup", &["-setsecurewebproxy", svc, "127.0.0.1", &port_str]);
                let _ = run_cmd_ok("networksetup", &["-setsecurewebproxystate", svc, "on"]);
                arg_refs.clear();
                arg_refs.push("-setproxybypassdomains");
                arg_refs.push(svc);
                for d in &domains {
                    arg_refs.push(d.as_str());
                }
                let _ = run_cmd_ok("networksetup", &arg_refs);
            }
            if let Some(err) = first_err {
                return Err(err);
            }
            return Ok(());
        }

        #[cfg(target_os = "linux")]
        {
            if let Some(cur_mode_raw) = run_cmd_capture("gsettings", &["get", "org.gnome.system.proxy", "mode"]) {
                if !backup_path.exists() {
                    let snap = UnixProxyBackup {
                        mac_services: Vec::new(),
                        linux_gnome: Some(LinuxGnomeBackup {
                            mode: trim_gsettings_value(&cur_mode_raw),
                            http_host: trim_gsettings_value(
                                &run_cmd_capture("gsettings", &["get", "org.gnome.system.proxy.http", "host"])
                                    .unwrap_or_default(),
                            ),
                            http_port: run_cmd_capture(
                                "gsettings",
                                &["get", "org.gnome.system.proxy.http", "port"],
                            )
                            .and_then(|s| s.trim().parse().ok())
                            .unwrap_or(0),
                            https_host: trim_gsettings_value(
                                &run_cmd_capture("gsettings", &["get", "org.gnome.system.proxy.https", "host"])
                                    .unwrap_or_default(),
                            ),
                            https_port: run_cmd_capture(
                                "gsettings",
                                &["get", "org.gnome.system.proxy.https", "port"],
                            )
                            .and_then(|s| s.trim().parse().ok())
                            .unwrap_or(0),
                            ignore_hosts: run_cmd_capture(
                                "gsettings",
                                &["get", "org.gnome.system.proxy", "ignore-hosts"],
                            )
                            .unwrap_or_else(|| "['localhost', '127.0.0.0/8', '::1']".to_owned())
                            .trim()
                            .to_owned(),
                        }),
                    };
                    if let Ok(json) = serde_json::to_string_pretty(&snap) {
                        let _ = fs::write(&backup_path, json);
                    }
                }
                let port_str = listen_port.to_string();
                let ignore_gv = format_gsettings_ignore_hosts(bypass_list);
                run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy", "mode", "'manual'"])?;
                let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.http", "host", "'127.0.0.1'"]);
                let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.http", "port", &port_str]);
                let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.https", "host", "'127.0.0.1'"]);
                let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.https", "port", &port_str]);
                let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy", "ignore-hosts", &ignore_gv]);
                return Ok(());
            }

            // KDE Plasma fallback (`kwriteconfig6` or `kwriteconfig5`)
            let kwrite = if Command::new("kwriteconfig6").arg("--version").output().is_ok() {
                Some("kwriteconfig6")
            } else if Command::new("kwriteconfig5").arg("--version").output().is_ok() {
                Some("kwriteconfig5")
            } else {
                None
            };
            if let Some(kw) = kwrite {
                let proxy_url = format!("http://127.0.0.1:{listen_port}");
                run_cmd_ok(kw, &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "ProxyType", "1"])?;
                let _ = run_cmd_ok(kw, &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "httpProxy", &proxy_url]);
                let _ = run_cmd_ok(kw, &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "httpsProxy", &proxy_url]);
                if !backup_path.exists() {
                    let _ = fs::write(&backup_path, "{}");
                }
                return Ok(());
            }

            Err("未检测到 GNOME gsettings 或 KDE kwriteconfig，请手动配置 HTTP_PROXY=http://127.0.0.1".to_owned())
        }
    }

    fn restore_system_proxy(&self) -> Result<(), String> {
        let backup_path = backup_file_path(self);
        let raw = fs::read_to_string(&backup_path).ok();
        let _ = fs::remove_file(&backup_path);

        #[cfg(target_os = "macos")]
        {
            if let Some(json) = raw {
                if let Ok(snap) = serde_json::from_str::<UnixProxyBackup>(&json) {
                    for s in snap.mac_services {
                        let p_http = s.http_port.to_string();
                        if !s.http_host.is_empty() && s.http_port > 0 {
                            let _ = run_cmd_ok("networksetup", &["-setwebproxy", &s.service, &s.http_host, &p_http]);
                        }
                        let _ = run_cmd_ok(
                            "networksetup",
                            &["-setwebproxystate", &s.service, if s.http_enabled { "on" } else { "off" }],
                        );
                        let p_https = s.https_port.to_string();
                        if !s.https_host.is_empty() && s.https_port > 0 {
                            let _ = run_cmd_ok("networksetup", &["-setsecurewebproxy", &s.service, &s.https_host, &p_https]);
                        }
                        let _ = run_cmd_ok(
                            "networksetup",
                            &["-setsecurewebproxystate", &s.service, if s.https_enabled { "on" } else { "off" }],
                        );
                        if s.bypass_domains.is_empty() {
                            let _ = run_cmd_ok("networksetup", &["-setproxybypassdomains", &s.service, "Empty"]);
                        } else {
                            let mut args: Vec<&str> = vec!["-setproxybypassdomains", &s.service];
                            for d in &s.bypass_domains {
                                args.push(d.as_str());
                            }
                            let _ = run_cmd_ok("networksetup", &args);
                        }
                    }
                    return Ok(());
                }
            }
            if let Some(services_raw) = run_cmd_capture("networksetup", &["-listallnetworkservices"]) {
                for svc in parse_macos_network_services(&services_raw) {
                    let _ = run_cmd_ok("networksetup", &["-setwebproxystate", &svc, "off"]);
                    let _ = run_cmd_ok("networksetup", &["-setsecurewebproxystate", &svc, "off"]);
                }
            }
            Ok(())
        }

        #[cfg(target_os = "linux")]
        {
            if let Some(json) = raw {
                if let Ok(snap) = serde_json::from_str::<UnixProxyBackup>(&json) {
                    if let Some(g) = snap.linux_gnome {
                        let mode_arg = format!("'{}'", if g.mode.is_empty() { "none" } else { &g.mode });
                        let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy", "mode", &mode_arg]);
                        if !g.http_host.is_empty() {
                            let hh = format!("'{}'", g.http_host);
                            let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.http", "host", &hh]);
                        }
                        if g.http_port > 0 {
                            let hp = g.http_port.to_string();
                            let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.http", "port", &hp]);
                        }
                        if !g.https_host.is_empty() {
                            let sh = format!("'{}'", g.https_host);
                            let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.https", "host", &sh]);
                        }
                        if g.https_port > 0 {
                            let sp = g.https_port.to_string();
                            let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy.https", "port", &sp]);
                        }
                        if !g.ignore_hosts.is_empty() {
                            let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy", "ignore-hosts", &g.ignore_hosts]);
                        }
                        return Ok(());
                    }
                }
            }
            let _ = run_cmd_ok("gsettings", &["set", "org.gnome.system.proxy", "mode", "'none'"]);
            for kw in ["kwriteconfig6", "kwriteconfig5"] {
                if Command::new(kw).arg("--version").output().is_ok() {
                    let _ = run_cmd_ok(kw, &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "ProxyType", "0"]);
                    break;
                }
            }
            Ok(())
        }
    }

    fn recover_dirty_system_proxy_if_needed(&self) -> Result<bool, String> {
        let backup_path = backup_file_path(self);
        if !backup_path.is_file() {
            return Ok(false);
        }
        self.restore_system_proxy()?;
        Ok(true)
    }

    fn detect_local_upstreams(&self, exclude_port: Option<u16>) -> Vec<DetectedUpstream> {
        const CANDIDATES: &[(u16, &str, &str)] = &[
            (7890, "Clash / Mihomo", "http"),
            (7897, "Clash Verge", "http"),
            (10808, "v2ray (SOCKS5)", "socks5"),
            (1080, "Local SOCKS5", "socks5"),
        ];
        let mut found = Vec::new();
        for &(port, label, protocol) in CANDIDATES {
            if Some(port) == exclude_port {
                continue;
            }
            if TcpStream::connect_timeout(
                &SocketAddr::from(([127, 0, 0, 1], port)),
                Duration::from_millis(65),
            )
            .is_ok()
            {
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

impl PlatformCertStore for UnixPlatform {
    fn is_root_ca_trusted(&self, sha1_thumbprint: &str) -> bool {
        #[cfg(target_os = "macos")]
        {
            if let Some(out) = run_cmd_capture("security", &["find-certificate", "-a", "-Z", "-c", "MioWire"]) {
                return macos_security_output_has_thumbprint(&out, sha1_thumbprint);
            }
            false
        }
        #[cfg(target_os = "linux")]
        {
            let _ = sha1_thumbprint;
            if Path::new("/usr/local/share/ca-certificates/miowire-root-ca.crt").is_file()
                || Path::new("/etc/pki/ca-trust/source/anchors/miowire-root-ca.crt").is_file()
            {
                return true;
            }
            let nss_dir = home_dir().join(".pki").join("nssdb");
            if nss_dir.is_dir() {
                let db_arg = format!("sql:{}", nss_dir.to_string_lossy());
                if let Some(out) = run_cmd_capture("certutil", &["-L", "-d", &db_arg, "-n", "MioWire Root CA"]) {
                    return !out.trim().is_empty();
                }
            }
            false
        }
    }

    fn install_root_ca(&self, cer_path: &Path) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            let cer_str = cer_path.to_string_lossy().into_owned();
            let login_kc = home_dir()
                .join("Library")
                .join("Keychains")
                .join("login.keychain-db");
            let kc_str = login_kc.to_string_lossy().into_owned();
            run_cmd_ok(
                "security",
                &["add-trusted-cert", "-r", "trustRoot", "-k", &kc_str, &cer_str],
            )
        }
        #[cfg(target_os = "linux")]
        {
            let cer_str = cer_path.to_string_lossy().into_owned();
            let pem_path = cer_path.with_file_name("miowire-ca-cert.pem");
            let install_src = if pem_path.is_file() {
                pem_path.to_string_lossy().into_owned()
            } else {
                cer_str
            };

            let mut installed_any = false;
            let nss_dir = home_dir().join(".pki").join("nssdb");
            if nss_dir.is_dir() {
                let db_arg = format!("sql:{}", nss_dir.to_string_lossy());
                if run_cmd_ok(
                    "certutil",
                    &["-A", "-d", &db_arg, "-n", "MioWire Root CA", "-t", "CT,C,C", "-i", &install_src],
                )
                .is_ok()
                {
                    installed_any = true;
                }
            }

            if Path::new("/usr/local/share/ca-certificates").is_dir() {
                let sh_cmd = format!(
                    "cp '{}' /usr/local/share/ca-certificates/miowire-root-ca.crt && update-ca-certificates",
                    install_src.replace('\'', "'\\''")
                );
                if run_cmd_ok("pkexec", &["sh", "-c", &sh_cmd]).is_ok() {
                    installed_any = true;
                }
            } else if Path::new("/etc/pki/ca-trust/source/anchors").is_dir() {
                let sh_cmd = format!(
                    "cp '{}' /etc/pki/ca-trust/source/anchors/miowire-root-ca.crt && update-ca-trust extract",
                    install_src.replace('\'', "'\\''")
                );
                if run_cmd_ok("pkexec", &["sh", "-c", &sh_cmd]).is_ok() {
                    installed_any = true;
                }
            }

            if installed_any {
                Ok(())
            } else {
                Err(format!(
                    "无法自动写入系统/浏览器信任库，请手动安装根证书: {install_src}"
                ))
            }
        }
    }

    fn uninstall_root_ca(&self, sha1_thumbprint: &str) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            let clean = sha1_thumbprint.trim();
            if !clean.is_empty() {
                let _ = run_cmd_ok("security", &["delete-certificate", "-Z", clean]);
            }
            Ok(())
        }
        #[cfg(target_os = "linux")]
        {
            let _ = sha1_thumbprint;
            let nss_dir = home_dir().join(".pki").join("nssdb");
            if nss_dir.is_dir() {
                let db_arg = format!("sql:{}", nss_dir.to_string_lossy());
                let _ = run_cmd_ok("certutil", &["-D", "-d", &db_arg, "-n", "MioWire Root CA"]);
            }
            if Path::new("/usr/local/share/ca-certificates/miowire-root-ca.crt").is_file() {
                let _ = run_cmd_ok(
                    "pkexec",
                    &["sh", "-c", "rm -f /usr/local/share/ca-certificates/miowire-root-ca.crt && update-ca-certificates"],
                );
            } else if Path::new("/etc/pki/ca-trust/source/anchors/miowire-root-ca.crt").is_file() {
                let _ = run_cmd_ok(
                    "pkexec",
                    &["sh", "-c", "rm -f /etc/pki/ca-trust/source/anchors/miowire-root-ca.crt && update-ca-trust extract"],
                );
            }
            Ok(())
        }
    }
}

#[cfg(target_os = "linux")]
fn find_pid_by_socket_inode(target_inode: u64) -> Option<ProcessIdentity> {
    let needle = format!("socket:[{target_inode}]");
    let entries = fs::read_dir("/proc").ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Ok(pid) = name.to_string_lossy().parse::<u32>() else {
            continue;
        };
        let fd_dir = entry.path().join("fd");
        let Ok(fds) = fs::read_dir(&fd_dir) else {
            continue;
        };
        let matched = fds.flatten().any(|fd| {
            fs::read_link(fd.path())
                .map(|p| p.to_string_lossy() == needle)
                .unwrap_or(false)
        });
        if matched {
            let exe_path = fs::read_link(entry.path().join("exe"))
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let proc_name = fs::read_to_string(entry.path().join("comm"))
                .map(|s| s.trim().to_owned())
                .unwrap_or_else(|_| {
                    Path::new(&exe_path)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("unknown")
                        .to_owned()
                });
            return Some(ProcessIdentity {
                pid,
                name: proc_name,
                path: exe_path,
            });
        }
    }
    None
}

impl PlatformProcessLookup for UnixPlatform {
    fn lookup_loopback_peer(
        &self,
        _peer_ip: IpAddr,
        peer_port: u16,
        proxy_port: u16,
    ) -> Option<ProcessIdentity> {
        if peer_port == 0 || proxy_port == 0 {
            return None;
        }
        #[cfg(target_os = "macos")]
        {
            let filter = format!("-iTCP@{peer_port}");
            let out = run_cmd_capture("lsof", &["-nP", &filter, "-sTCP:ESTABLISHED", "-F", "pc"])?;
            let (pid, cmd) = parse_lsof_pid_cmd(&out)?;
            let pid_str = pid.to_string();
            let full_cmd = run_cmd_capture("ps", &["-p", &pid_str, "-o", "comm="])
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| cmd.clone());
            let name = Path::new(&full_cmd)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&cmd)
                .to_owned();
            Some(ProcessIdentity {
                pid,
                name,
                path: full_cmd,
            })
        }
        #[cfg(target_os = "linux")]
        {
            for path in ["/proc/net/tcp", "/proc/net/tcp6"] {
                if let Ok(content) = fs::read_to_string(path) {
                    if let Some(inode) = find_proc_net_tcp_inode(&content, peer_port, proxy_port) {
                        if let Some(ident) = find_pid_by_socket_inode(inode) {
                            return Some(ident);
                        }
                    }
                }
            }
            None
        }
    }
}
