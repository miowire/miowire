//! Cross-platform OS integration traits for MioWire Capture Proxy.
//!
//! Isolates Windows / macOS / Linux differences behind three thin traits:
//! - [`PlatformProxyConfig`]: system proxy snapshot, mutation, crash recovery, upstream probing
//! - [`PlatformCertStore`]: Root CA trust verification, installation, uninstallation
//! - [`PlatformProcessLookup`]: loopback client socket -> PID / process metadata

use std::net::IpAddr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessIdentity {
    pub pid: u32,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedUpstream {
    pub label: String,
    pub protocol: String,
    pub host: String,
    pub port: u16,
}

pub trait PlatformProxyConfig: Send + Sync {
    fn app_data_dir(&self) -> PathBuf;
    fn local_cache_dir(&self) -> PathBuf;
    fn enable_system_proxy(&self, listen_port: u16, bypass_list: &[String]) -> Result<(), String>;
    fn restore_system_proxy(&self) -> Result<(), String>;
    fn recover_dirty_system_proxy_if_needed(&self) -> Result<bool, String>;
    fn detect_local_upstreams(&self, exclude_port: Option<u16>) -> Vec<DetectedUpstream>;
    fn detect_active_system_proxy(&self) -> Option<(String, String, u16)> {
        None
    }
}

pub trait PlatformCertStore: Send + Sync {
    fn is_root_ca_trusted(&self, sha1_thumbprint: &str) -> bool;
    fn install_root_ca(&self, cer_path: &Path) -> Result<(), String>;
    fn uninstall_root_ca(&self, sha1_thumbprint: &str) -> Result<(), String>;
}

pub trait PlatformProcessLookup: Send + Sync {
    fn lookup_loopback_peer(&self, peer_ip: IpAddr, peer_port: u16, proxy_port: u16)
        -> Option<ProcessIdentity>;
}

#[cfg(windows)]
mod windows;
#[cfg(not(windows))]
mod unix;
pub mod unix_helpers;

#[cfg(windows)]
pub type HostPlatform = windows::WindowsPlatform;
#[cfg(not(windows))]
pub type HostPlatform = unix::UnixPlatform;

pub fn current_platform() -> HostPlatform {
    HostPlatform::default()
}
