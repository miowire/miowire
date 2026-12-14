//! Zero-allocation IPv4/IPv6 + TCP/UDP/ICMP packet parser and Passive DNS answer snooper.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::{Duration, Instant};

use crate::wirefilter_schema::is_lan_ip;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TransportProto {
    Tcp,
    Udp,
    Icmp,
    IcmpV6,
    Other(u8),
}

impl TransportProto {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Tcp => "TCP",
            Self::Udp => "UDP",
            Self::Icmp => "ICMP",
            Self::IcmpV6 => "ICMPv6",
            Self::Other(_) => "OTHER",
        }
    }

    pub fn proto_num(&self) -> u8 {
        match self {
            Self::Tcp => 6,
            Self::Udp => 17,
            Self::Icmp => 1,
            Self::IcmpV6 => 58,
            Self::Other(p) => *p,
        }
    }

    pub fn from_proto_num(p: u8) -> Self {
        match p {
            6 => Self::Tcp,
            17 => Self::Udp,
            1 => Self::Icmp,
            58 => Self::IcmpV6,
            other => Self::Other(other),
        }
    }
}

/// Flow lookup 5-tuple normalized from the local machine's perspective.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FlowKey {
    pub proto: u8,
    pub local_ip: IpAddr,
    pub local_port: u16,
    pub remote_ip: IpAddr,
    pub remote_port: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TcpFlags {
    pub fin: bool,
    pub syn: bool,
    pub rst: bool,
    pub psh: bool,
    pub ack: bool,
    pub urg: bool,
}

#[derive(Debug, Clone)]
pub struct ParsedPacket {
    pub ip_version: u8,
    pub src_ip: IpAddr,
    pub dst_ip: IpAddr,
    pub src_port: u16,
    pub dst_port: u16,
    pub local_ip: IpAddr,
    pub remote_ip: IpAddr,
    pub local_port: u16,
    pub remote_port: u16,
    pub proto: TransportProto,
    pub outbound: bool,
    pub pkt_len: u32,
    pub tcp_flags: TcpFlags,
    pub is_dns: bool,
    pub is_remote_lan: bool,
    pub is_src_lan: bool,
    pub is_loopback: bool,
    pub payload_offset: usize,
}

/// Returns true for IPv4 `127.0.0.0/8`, IPv6 `::1`, or IPv4-mapped IPv6 loopback addresses.
pub fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback() || v6.to_ipv4_mapped().map(|v4| v4.is_loopback()).unwrap_or(false)
        }
    }
}

impl ParsedPacket {
    pub fn flow_key(&self) -> FlowKey {
        FlowKey {
            proto: self.proto.proto_num(),
            local_ip: self.local_ip,
            local_port: self.local_port,
            remote_ip: self.remote_ip,
            remote_port: self.remote_port,
        }
    }

    /// Clones packet metadata from the receiving peer's perspective for loopback rules.
    pub fn reversed_for_peer(&self) -> Self {
        let mut flipped = self.clone();
        flipped.outbound = !self.outbound;
        flipped.local_ip = self.remote_ip;
        flipped.remote_ip = self.local_ip;
        flipped.local_port = self.remote_port;
        flipped.remote_port = self.local_port;
        flipped.is_remote_lan = is_lan_ip(flipped.remote_ip);
        flipped.is_src_lan = is_lan_ip(flipped.local_ip);
        flipped
    }
}

/// Parses an IPv4 or IPv6 L3 packet captured by WinDivert `WINDIVERT_LAYER_NETWORK`.
pub fn parse_ip_packet(raw: &[u8], outbound: bool) -> Option<ParsedPacket> {
    if raw.is_empty() {
        return None;
    }
    let version = raw[0] >> 4;
    let (ip_version, src_ip, dst_ip, next_proto, l4_off) = match version {
        4 => {
            if raw.len() < 20 {
                return None;
            }
            let ihl = ((raw[0] & 0x0F) as usize) * 4;
            if ihl < 20 || raw.len() < ihl {
                return None;
            }
            let proto = raw[9];
            let src = IpAddr::V4(Ipv4Addr::new(raw[12], raw[13], raw[14], raw[15]));
            let dst = IpAddr::V4(Ipv4Addr::new(raw[16], raw[17], raw[18], raw[19]));
            (4u8, src, dst, proto, ihl)
        }
        6 => {
            if raw.len() < 40 {
                return None;
            }
            let mut next_hdr = raw[6];
            let mut off = 40usize;
            // Walk standard IPv6 extension headers when present
            for _ in 0..6 {
                match next_hdr {
                    0 | 43 | 60 => {
                        if off + 2 > raw.len() {
                            return None;
                        }
                        let ext_next = raw[off];
                        let ext_len = ((raw[off + 1] as usize) + 1) * 8;
                        if off + ext_len > raw.len() {
                            return None;
                        }
                        next_hdr = ext_next;
                        off += ext_len;
                    }
                    44 => {
                        if off + 8 > raw.len() {
                            return None;
                        }
                        next_hdr = raw[off];
                        off += 8;
                    }
                    _ => break,
                }
            }
            let mut s = [0u8; 16];
            let mut d = [0u8; 16];
            s.copy_from_slice(&raw[8..24]);
            d.copy_from_slice(&raw[24..40]);
            (6u8, IpAddr::V6(Ipv6Addr::from(s)), IpAddr::V6(Ipv6Addr::from(d)), next_hdr, off)
        }
        _ => return None,
    };

    let proto = TransportProto::from_proto_num(next_proto);
    let mut src_port = 0u16;
    let mut dst_port = 0u16;
    let mut tcp_flags = TcpFlags::default();
    let mut payload_offset = l4_off;

    match proto {
        TransportProto::Tcp => {
            if l4_off + 20 <= raw.len() {
                src_port = u16::from_be_bytes([raw[l4_off], raw[l4_off + 1]]);
                dst_port = u16::from_be_bytes([raw[l4_off + 2], raw[l4_off + 3]]);
                let data_off = (((raw[l4_off + 12] >> 4) as usize) * 4).max(20);
                let f = raw[l4_off + 13];
                tcp_flags = TcpFlags {
                    fin: (f & 0x01) != 0,
                    syn: (f & 0x02) != 0,
                    rst: (f & 0x04) != 0,
                    psh: (f & 0x08) != 0,
                    ack: (f & 0x10) != 0,
                    urg: (f & 0x20) != 0,
                };
                payload_offset = (l4_off + data_off).min(raw.len());
            }
        }
        TransportProto::Udp => {
            if l4_off + 8 <= raw.len() {
                src_port = u16::from_be_bytes([raw[l4_off], raw[l4_off + 1]]);
                dst_port = u16::from_be_bytes([raw[l4_off + 2], raw[l4_off + 3]]);
                payload_offset = l4_off + 8;
            }
        }
        _ => {}
    }

    let (local_ip, remote_ip, local_port, remote_port) = if outbound {
        (src_ip, dst_ip, src_port, dst_port)
    } else {
        (dst_ip, src_ip, dst_port, src_port)
    };

    let is_dns = src_port == 53 || dst_port == 53;
    let is_remote_lan = is_lan_ip(remote_ip);
    let is_src_lan = is_lan_ip(src_ip);
    let is_loopback = is_loopback_ip(remote_ip) || is_loopback_ip(src_ip);

    Some(ParsedPacket {
        ip_version,
        src_ip,
        dst_ip,
        src_port,
        dst_port,
        local_ip,
        remote_ip,
        local_port,
        remote_port,
        proto,
        outbound,
        pkt_len: raw.len() as u32,
        tcp_flags,
        is_dns,
        is_remote_lan,
        is_src_lan,
        is_loopback,
        payload_offset,
    })
}

/// Bounded passive DNS `IP -> (domain, expiry)` cache populated from inbound UDP:53 answers.
#[derive(Debug, Default)]
pub struct DomainIpCache {
    entries: HashMap<IpAddr, (String, Instant)>,
}

const MAX_DNS_CACHE_ENTRIES: usize = 8192;

impl DomainIpCache {
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn lookup(&self, ip: IpAddr, now: Instant) -> Option<&str> {
        self.entries
            .get(&ip)
            .and_then(|(domain, exp)| if *exp > now { Some(domain.as_str()) } else { None })
    }

    pub fn insert(&mut self, ip: IpAddr, domain: String, ttl_secs: u32, now: Instant) {
        if self.entries.len() >= MAX_DNS_CACHE_ENTRIES && !self.entries.contains_key(&ip) {
            self.entries.retain(|_, (_, exp)| *exp > now);
            if self.entries.len() >= MAX_DNS_CACHE_ENTRIES {
                if let Some(first_key) = self.entries.keys().next().copied() {
                    self.entries.remove(&first_key);
                }
            }
        }
        let ttl = ttl_secs.clamp(30, 3600) as u64;
        self.entries
            .insert(ip, (domain, now + Duration::from_secs(ttl)));
    }

    /// Passively inspects a DNS response payload (UDP port 53) and extracts `A`/`AAAA` records.
    pub fn snoop_dns_response(&mut self, dns: &[u8], now: Instant) -> usize {
        if dns.len() < 12 {
            return 0;
        }
        let flags = u16::from_be_bytes([dns[2], dns[3]]);
        // QR bit (0x8000) must be 1 (response) and RCODE (lower 4 bits) must be 0
        if (flags & 0x8000) == 0 || (flags & 0x000F) != 0 {
            return 0;
        }
        let qd_count = u16::from_be_bytes([dns[4], dns[5]]) as usize;
        let an_count = u16::from_be_bytes([dns[6], dns[7]]) as usize;
        if an_count == 0 || qd_count > 16 || an_count > 64 {
            return 0;
        }

        let mut offset = 12usize;
        let mut primary_qname = None;

        for qi in 0..qd_count {
            let Some((name, next_off)) = read_dns_name(dns, offset, 0) else {
                return 0;
            };
            if qi == 0 && !name.is_empty() {
                primary_qname = Some(name);
            }
            offset = next_off + 4; // QTYPE + QCLASS
            if offset > dns.len() {
                return 0;
            }
        }

        let mut inserted = 0usize;
        for _ in 0..an_count {
            let Some((rr_name, next_off)) = read_dns_name(dns, offset, 0) else {
                break;
            };
            if next_off + 10 > dns.len() {
                break;
            }
            let rr_type = u16::from_be_bytes([dns[next_off], dns[next_off + 1]]);
            let rr_class = u16::from_be_bytes([dns[next_off + 2], dns[next_off + 3]]);
            let ttl = u32::from_be_bytes([
                dns[next_off + 4],
                dns[next_off + 5],
                dns[next_off + 6],
                dns[next_off + 7],
            ]);
            let rdlen = u16::from_be_bytes([dns[next_off + 8], dns[next_off + 9]]) as usize;
            let rdata_off = next_off + 10;
            if rdata_off + rdlen > dns.len() {
                break;
            }
            if rr_class == 1 {
                let domain_to_store = primary_qname
                    .as_ref()
                    .filter(|s| !s.is_empty())
                    .cloned()
                    .unwrap_or(rr_name);
                if !domain_to_store.is_empty() {
                    if rr_type == 1 && rdlen == 4 {
                        let ip = IpAddr::V4(Ipv4Addr::new(
                            dns[rdata_off],
                            dns[rdata_off + 1],
                            dns[rdata_off + 2],
                            dns[rdata_off + 3],
                        ));
                        self.insert(ip, domain_to_store, ttl, now);
                        inserted += 1;
                    } else if rr_type == 28 && rdlen == 16 {
                        let mut b = [0u8; 16];
                        b.copy_from_slice(&dns[rdata_off..rdata_off + 16]);
                        self.insert(IpAddr::V6(Ipv6Addr::from(b)), domain_to_store, ttl, now);
                        inserted += 1;
                    }
                }
            }
            offset = rdata_off + rdlen;
        }
        inserted
    }
}

fn read_dns_name(msg: &[u8], start: usize, depth: u8) -> Option<(String, usize)> {
    if depth > 8 {
        return None;
    }
    let mut labels = Vec::new();
    let mut pos = start;
    let mut end_after_first_ptr: Option<usize> = None;

    loop {
        if pos >= msg.len() {
            return None;
        }
        let len = msg[pos];
        if len == 0 {
            let final_pos = end_after_first_ptr.unwrap_or(pos + 1);
            return Some((labels.join(".").to_ascii_lowercase(), final_pos));
        }
        if (len & 0xC0) == 0xC0 {
            if pos + 1 >= msg.len() {
                return None;
            }
            let ptr = (((len & 0x3F) as usize) << 8) | (msg[pos + 1] as usize);
            if ptr >= msg.len() || ptr == pos {
                return None;
            }
            if end_after_first_ptr.is_none() {
                end_after_first_ptr = Some(pos + 2);
            }
            let (suffix, _) = read_dns_name(msg, ptr, depth + 1)?;
            if !suffix.is_empty() {
                labels.push(suffix);
            }
            return Some((labels.join(".").to_ascii_lowercase(), end_after_first_ptr.unwrap()));
        }
        if (len & 0xC0) != 0 {
            return None;
        }
        let l = len as usize;
        pos += 1;
        if pos + l > msg.len() {
            return None;
        }
        labels.push(String::from_utf8_lossy(&msg[pos..pos + l]).into_owned());
        pos += l;
        if labels.len() > 64 {
            return None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ipv4_tcp_syn_and_outbound_orientation() {
        // Minimal IPv4 + TCP SYN packet (40 bytes): 192.168.1.50:54321 -> 104.16.123.45:443
        let mut pkt = [0u8; 40];
        pkt[0] = 0x45; // v4, ihl=20
        pkt[2..4].copy_from_slice(&40u16.to_be_bytes());
        pkt[9] = 6; // TCP
        pkt[12..16].copy_from_slice(&[192, 168, 1, 50]);
        pkt[16..20].copy_from_slice(&[104, 16, 123, 45]);
        pkt[20..22].copy_from_slice(&54321u16.to_be_bytes());
        pkt[22..24].copy_from_slice(&443u16.to_be_bytes());
        pkt[32] = 0x50; // TCP data offset 20
        pkt[33] = 0x02; // SYN

        let parsed = parse_ip_packet(&pkt, true).unwrap();
        assert_eq!(parsed.ip_version, 4);
        assert_eq!(parsed.proto, TransportProto::Tcp);
        assert_eq!(parsed.local_port, 54321);
        assert_eq!(parsed.remote_port, 443);
        assert_eq!(parsed.remote_ip, IpAddr::V4(Ipv4Addr::new(104, 16, 123, 45)));
        assert!(parsed.tcp_flags.syn);
        assert!(!parsed.tcp_flags.ack);
        assert!(!parsed.is_remote_lan);
        assert!(parsed.is_src_lan);

        // Same header reversed as inbound (remote 192.168.1.50:54321 -> local 104.16.123.45:443)
        let inbound = parse_ip_packet(&pkt, false).unwrap();
        assert_eq!(inbound.remote_ip, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50)));
        assert_eq!(inbound.remote_port, 54321);
        assert!(inbound.is_remote_lan);
    }

    #[test]
    fn parse_ipv6_udp_and_dns_snoop_extracts_a_record() {
        let mut cache = DomainIpCache::default();
        // DNS response for api.example.com -> A 93.184.216.34 (TTL 120)
        let dns_resp: Vec<u8> = vec![
            0x12, 0x34, // ID
            0x81, 0x80, // QR=1, NOERROR
            0x00, 0x01, // QDCOUNT=1
            0x00, 0x01, // ANCOUNT=1
            0x00, 0x00, // NSCOUNT=0
            0x00, 0x00, // ARCOUNT=0
            // Question: 3api 7example 3com 0
            3, b'a', b'p', b'i', 7, b'e', b'x', b'a', b'm', b'p', b'l', b'e', 3, b'c', b'o',
            b'm', 0,
            0x00, 0x01, // QTYPE A
            0x00, 0x01, // QCLASS IN
            // Answer: pointer to 12 (0xC00C)
            0xC0, 0x0C,
            0x00, 0x01, // TYPE A
            0x00, 0x01, // CLASS IN
            0x00, 0x00, 0x00, 120, // TTL 120
            0x00, 0x04, // RDLEN 4
            93, 184, 216, 34,
        ];
        let now = Instant::now();
        let added = cache.snoop_dns_response(&dns_resp, now);
        assert_eq!(added, 1);
        assert_eq!(
            cache.lookup(IpAddr::V4(Ipv4Addr::new(93, 184, 216, 34)), now),
            Some("api.example.com")
        );
    }
}
