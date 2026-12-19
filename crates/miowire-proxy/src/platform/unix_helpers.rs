//! Platform-independent parsing and formatting helpers used by the macOS / Linux backends.
//! Kept unconditional (`#[cfg(...)]`-free) so unit tests verify them on every build host.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// Parses `networksetup -listallnetworkservices` output into active service names
/// (stripping header lines and disabled `*` services).
pub fn parse_macos_network_services(stdout: &str) -> Vec<String> {
    stdout
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty()
                && !line.starts_with('*')
                && !line.starts_with("An asterisk")
        })
        .map(|s| s.to_owned())
        .collect()
}

/// Parses `networksetup -getwebproxy <svc>` / `-getsecurewebproxy <svc>` key/value output
/// into `(enabled, server, port)`.
pub fn parse_macos_proxy_block(stdout: &str) -> Option<(bool, String, u16)> {
    let mut enabled = false;
    let mut server = String::new();
    let mut port = 0u16;
    for line in stdout.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        match key.as_str() {
            "enabled" => enabled = val.eq_ignore_ascii_case("yes") || val == "1",
            "server" => server = val.to_owned(),
            "port" => port = val.parse::<u16>().unwrap_or(0),
            _ => {}
        }
    }
    if server.is_empty() && port == 0 && !enabled {
        return None;
    }
    Some((enabled, server, port))
}

/// Parses `lsof -nP -F pc` output for a loopback peer into `(pid, command_name)`.
pub fn parse_lsof_pid_cmd(stdout: &str) -> Option<(u32, String)> {
    let mut pid: Option<u32> = None;
    let mut cmd = String::new();
    for line in stdout.lines() {
        if let Some(rest) = line.strip_prefix('p') {
            if let Ok(p) = rest.trim().parse::<u32>() {
                pid = Some(p);
            }
        } else if let Some(rest) = line.strip_prefix('c') {
            if cmd.is_empty() {
                cmd = rest.trim().to_owned();
            }
        }
        if pid.is_some() && !cmd.is_empty() {
            break;
        }
    }
    pid.map(|p| (p, cmd))
}

/// Formats bypass hosts into a GNOME `gsettings` GVariant string array (e.g. `['localhost', '127.0.0.1']`).
pub fn format_gsettings_ignore_hosts(bypass_list: &[String]) -> String {
    let mut items: Vec<String> = if bypass_list.is_empty() {
        vec!["localhost".to_owned(), "127.0.0.0/8".to_owned(), "::1".to_owned()]
    } else {
        bypass_list
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| if s == "127.*" { "127.0.0.0/8".to_owned() } else { s.to_owned() })
            .collect()
    };
    if items.is_empty() {
        items.push("localhost".to_owned());
    }
    let quoted: Vec<String> = items
        .into_iter()
        .map(|s| format!("'{}'", s.replace('\'', "\\'")))
        .collect();
    format!("[{}]", quoted.join(", "))
}

/// Parses a `/proc/net/tcp` or `/proc/net/tcp6` hex `ADDR:PORT` column.
pub fn parse_proc_net_hex_endpoint(token: &str) -> Option<(IpAddr, u16)> {
    let (hex_ip, hex_port) = token.trim().split_once(':')?;
    let port = u16::from_str_radix(hex_port, 16).ok()?;
    if hex_ip.len() == 8 {
        // Linux `/proc/net/tcp` prints an in-memory IPv4 `in_addr` read as a native u32 (`%08X`)
        let raw = u32::from_str_radix(hex_ip, 16).ok()?;
        let ip = Ipv4Addr::from(raw.to_ne_bytes());
        return Some((IpAddr::V4(ip), port));
    }
    if hex_ip.len() == 32 {
        let mut bytes = [0u8; 16];
        for (idx, chunk) in hex_ip.as_bytes().chunks_exact(8).enumerate() {
            let s = std::str::from_utf8(chunk).ok()?;
            let word = u32::from_str_radix(s, 16).ok()?;
            bytes[idx * 4..idx * 4 + 4].copy_from_slice(&word.to_ne_bytes());
        }
        return Some((IpAddr::V6(Ipv6Addr::from(bytes)), port));
    }
    None
}

/// Searches Linux `/proc/net/tcp` or `/proc/net/tcp6` contents for a loopback socket
/// matching `(peer_port, proxy_port)` and returns its socket `inode` number.
pub fn find_proc_net_tcp_inode(proc_table: &str, peer_port: u16, proxy_port: u16) -> Option<u64> {
    for line in proc_table.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 10 {
            continue;
        }
        let Some((local_ip, local_p)) = parse_proc_net_hex_endpoint(cols[1]) else {
            continue;
        };
        let Some((rem_ip, rem_p)) = parse_proc_net_hex_endpoint(cols[2]) else {
            continue;
        };
        let matches_direct = local_p == peer_port && rem_p == proxy_port;
        let matches_reverse = local_p == proxy_port && rem_p == peer_port;
        if (matches_direct || matches_reverse)
            && (local_ip.is_loopback() || rem_ip.is_loopback())
        {
            if let Ok(inode) = cols[9].parse::<u64>() {
                if inode > 0 {
                    return Some(inode);
                }
            }
        }
    }
    None
}

/// Normalizes bypass rules into a macOS `networksetup -setproxybypassdomains` argument list.
pub fn build_macos_bypass_domains(bypass_list: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in bypass_list {
        let t = item.trim();
        if !t.is_empty() && !out.iter().any(|x| x == t) {
            out.push(t.to_owned());
        }
    }
    for def in ["127.0.0.1", "localhost", "::1"] {
        if !out.iter().any(|x| x == def) {
            out.push(def.to_owned());
        }
    }
    out
}

/// Extracts SHA-1 fingerprint hex strings returned by `security find-certificate -a -Z`.
pub fn macos_security_output_has_thumbprint(stdout: &str, target_sha1: &str) -> bool {
    let needle = target_sha1
        .trim()
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_uppercase();
    if needle.is_empty() {
        return false;
    }
    for line in stdout.lines() {
        let low = line.trim().to_ascii_lowercase();
        if low.starts_with("sha-1 hash:") {
            if let Some((_, val)) = line.split_once(':') {
                let found: String = val
                    .chars()
                    .filter(|c| c.is_ascii_hexdigit())
                    .collect::<String>()
                    .to_ascii_uppercase();
                if found == needle {
                    return true;
                }
            }
        }
    }
    false
}

/// Parses Linux `gsettings get org.gnome.system.proxy mode` string output (`'manual'` -> `manual`).
pub fn trim_gsettings_value(stdout: &str) -> String {
    stdout.trim().trim_matches('\'').to_owned()
}

#[allow(dead_code)]
pub fn _build_proc_inode_map_stub() -> HashMap<u64, u32> {
    HashMap::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unix_platform_parsers_work_accurately() {
        let services = "An asterisk (*) denotes that a network service is disabled.\nWi-Fi\n*USB 10/100 LAN\nThunderbolt Bridge\n";
        assert_eq!(
            parse_macos_network_services(services),
            vec!["Wi-Fi", "Thunderbolt Bridge"]
        );

        let block = "Enabled: Yes\nServer: 127.0.0.1\nPort: 9080\nAuthenticated Proxy Enabled: 0\n";
        assert_eq!(
            parse_macos_proxy_block(block),
            Some((true, "127.0.0.1".to_owned(), 9080))
        );

        assert!(macos_security_output_has_thumbprint(
            "SHA-1 hash: A1B2C3D4E5\nSHA-256 hash: ...",
            "a1b2 c3d4e5"
        ));
        assert!(!macos_security_output_has_thumbprint("SHA-1 hash: FFFF", "AABB"));

        assert_eq!(
            parse_lsof_pid_cmd("p4321\ncGoogle Chrome\nn127.0.0.1:51234->127.0.0.1:9080\n"),
            Some((4321, "Google Chrome".to_owned()))
        );

        assert_eq!(
            format_gsettings_ignore_hosts(&["localhost".to_owned(), "127.*".to_owned(), "*.local".to_owned()]),
            "['localhost', '127.0.0.0/8', '*.local']"
        );

        // 0100007F == 127.0.0.1 on little-endian x86/arm64; port D431 == 54321, port 2378 == 9080
        let sample_proc = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:D431 0100007F:2378 01 00000000:00000000 00:00000000 00000000  1000        0 987654 1 00000000 0\n";
        assert_eq!(find_proc_net_tcp_inode(sample_proc, 54321, 9080), Some(987654));
        assert_eq!(trim_gsettings_value("'manual'\n"), "manual");
    }
}
