use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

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
        home_dir().join(".cache").join("miowire")
    }

    fn enable_system_proxy(&self, _listen_port: u16, _bypass_list: &[String]) -> Result<(), String> {
        Err("System proxy toggling on macOS/Linux will be wired in cross-platform release".to_owned())
    }

    fn restore_system_proxy(&self) -> Result<(), String> {
        Ok(())
    }

    fn recover_dirty_system_proxy_if_needed(&self) -> Result<bool, String> {
        Ok(false)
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
    fn is_root_ca_trusted(&self, _sha1_thumbprint: &str) -> bool {
        false
    }

    fn install_root_ca(&self, _cer_path: &Path) -> Result<(), String> {
        Err("Root CA installation on macOS/Linux is pending platform backend wiring".to_owned())
    }

    fn uninstall_root_ca(&self, _sha1_thumbprint: &str) -> Result<(), String> {
        Ok(())
    }
}

impl PlatformProcessLookup for UnixPlatform {
    fn lookup_loopback_peer(
        &self,
        _peer_ip: IpAddr,
        _peer_port: u16,
        _proxy_port: u16,
    ) -> Option<ProcessIdentity> {
        None
    }
}
