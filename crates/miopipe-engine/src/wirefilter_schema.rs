//! Shared Cloudflare `wirefilter-engine` `Scheme` and IP list helpers for MioPipe.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::OnceLock;

use serde::Serialize;
use wirefilter::{
    FunctionArgs, LhsValue, ListDefinition, ListMatcher, Scheme, SchemeBuilder,
    SimpleFunctionArgKind, SimpleFunctionDefinition, SimpleFunctionImpl, SimpleFunctionParam,
    Type, Bytes,
};

pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

pub fn is_link_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

pub fn is_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => v6.is_loopback() || is_private_ip(ip) || is_link_local_ip(ip),
    }
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    !is_lan_ip(ip) && !ip.is_multicast() && !ip.is_unspecified()
}

#[derive(Debug, Default)]
pub struct MioPipeIpListDef;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct MioPipeIpListMatcher;

impl ListDefinition for MioPipeIpListDef {
    fn deserialize_matcher<'de>(
        &self,
        _: Type,
        deserializer: &mut dyn erased_serde::Deserializer<'de>,
    ) -> Result<Box<dyn ListMatcher>, erased_serde::Error> {
        let _ = erased_serde::deserialize::<serde::de::IgnoredAny>(deserializer)?;
        Ok(Box::new(MioPipeIpListMatcher))
    }

    fn new_matcher(&self) -> Box<dyn ListMatcher> {
        Box::new(MioPipeIpListMatcher)
    }
}

impl ListMatcher for MioPipeIpListMatcher {
    fn match_value(&self, list_name: &str, val: &LhsValue<'_>) -> bool {
        let LhsValue::Ip(ip) = val else {
            return false;
        };
        match list_name {
            "lan" => is_lan_ip(*ip),
            "private" => is_private_ip(*ip),
            "loopback" => ip.is_loopback(),
            "linklocal" | "link_local" => is_link_local_ip(*ip),
            "multicast" => ip.is_multicast(),
            "public" | "wan" => is_public_ip(*ip),
            _ => false,
        }
    }

    fn clear(&mut self) {}
}

fn fn_lower<'i, 'a>(args: FunctionArgs<'i, 'a>) -> Option<LhsValue<'a>> {
    let arg = args.next()?.ok()?;
    let LhsValue::Bytes(bytes) = arg else {
        return None;
    };
    let s = String::from_utf8_lossy(bytes.as_ref()).to_ascii_lowercase();
    Some(LhsValue::Bytes(Bytes::Owned(s.into_bytes().into_boxed_slice())))
}

fn fn_upper<'i, 'a>(args: FunctionArgs<'i, 'a>) -> Option<LhsValue<'a>> {
    let arg = args.next()?.ok()?;
    let LhsValue::Bytes(bytes) = arg else {
        return None;
    };
    let s = String::from_utf8_lossy(bytes.as_ref()).to_ascii_uppercase();
    Some(LhsValue::Bytes(Bytes::Owned(s.into_bytes().into_boxed_slice())))
}

fn fn_len<'i, 'a>(args: FunctionArgs<'i, 'a>) -> Option<LhsValue<'a>> {
    let arg = args.next()?.ok()?;
    let LhsValue::Bytes(bytes) = arg else {
        return None;
    };
    Some(LhsValue::Int(bytes.len() as i64))
}

fn normalize_slash_lower(raw: &[u8]) -> String {
    String::from_utf8_lossy(raw)
        .replace('\\', "/")
        .to_ascii_lowercase()
}

fn fn_starts_with<'i, 'a>(args: FunctionArgs<'i, 'a>) -> Option<LhsValue<'a>> {
    let hay = match args.next()?.ok()? {
        LhsValue::Bytes(b) => b,
        _ => return Some(LhsValue::Bool(false)),
    };
    let prefix = match args.next()?.ok()? {
        LhsValue::Bytes(b) => b,
        _ => return Some(LhsValue::Bool(false)),
    };
    let h = normalize_slash_lower(hay.as_ref());
    let p = normalize_slash_lower(prefix.as_ref());
    Some(LhsValue::Bool(h.starts_with(&p)))
}

fn fn_ends_with<'i, 'a>(args: FunctionArgs<'i, 'a>) -> Option<LhsValue<'a>> {
    let hay = match args.next()?.ok()? {
        LhsValue::Bytes(b) => b,
        _ => return Some(LhsValue::Bool(false)),
    };
    let suffix = match args.next()?.ok()? {
        LhsValue::Bytes(b) => b,
        _ => return Some(LhsValue::Bool(false)),
    };
    let h = normalize_slash_lower(hay.as_ref());
    let s = normalize_slash_lower(suffix.as_ref());
    Some(LhsValue::Bool(h.ends_with(&s)))
}

fn fn_cidr<'i, 'a>(args: FunctionArgs<'i, 'a>) -> Option<LhsValue<'a>> {
    let ip = match args.next()?.ok()? {
        LhsValue::Ip(ip) => ip,
        _ => return None,
    };
    let v4_bits = match args.next()?.ok()? {
        LhsValue::Int(v) => v.clamp(0, 32) as u32,
        _ => return None,
    };
    let v6_bits = match args.next()?.ok()? {
        LhsValue::Int(v) => v.clamp(0, 128) as u32,
        _ => return None,
    };
    let masked = match ip {
        IpAddr::V4(v4) => {
            let mask = if v4_bits == 0 {
                0
            } else {
                u32::MAX.checked_shl(32 - v4_bits).unwrap_or(0)
            };
            IpAddr::V4(Ipv4Addr::from(u32::from(v4) & mask))
        }
        IpAddr::V6(v6) => {
            let mask = if v6_bits == 0 {
                0
            } else {
                u128::MAX.checked_shl(128 - v6_bits).unwrap_or(0)
            };
            IpAddr::V6(Ipv6Addr::from(u128::from(v6) & mask))
        }
    };
    Some(LhsValue::Ip(masked))
}

fn fn_in_tree<'i, 'a>(args: FunctionArgs<'i, 'a>) -> Option<LhsValue<'a>> {
    let arr = match args.next()?.ok()? {
        LhsValue::Array(a) => a,
        _ => return Some(LhsValue::Bool(false)),
    };
    let target = match args.next()?.ok()? {
        LhsValue::Bytes(b) => String::from_utf8_lossy(b.as_ref()).to_ascii_lowercase(),
        _ => return Some(LhsValue::Bool(false)),
    };
    let hit = arr.into_iter().any(|item| match item {
        LhsValue::Bytes(b) => String::from_utf8_lossy(b.as_ref()).eq_ignore_ascii_case(&target),
        _ => false,
    });
    Some(LhsValue::Bool(hit))
}

static SCHEME: OnceLock<Scheme> = OnceLock::new();

pub fn get_scheme() -> &'static Scheme {
    SCHEME.get_or_init(|| {
        let mut b = SchemeBuilder::new();
        b.set_nil_not_equal_behavior(false);

        for n in ["app", "proc.name", "process.name"] {
            b.add_field(n, Type::Bytes).unwrap();
        }
        for n in ["proc.path", "app.path", "process.path"] {
            b.add_field(n, Type::Bytes).unwrap();
        }
        for n in ["proc.tree", "app.tree", "process.tree"] {
            b.add_field(n, Type::array(Type::Bytes)).unwrap();
        }
        for n in ["proc.parent", "parent.app", "app.parent"] {
            b.add_optional_field(n, Type::Bytes).unwrap();
        }
        for n in ["pid", "proc.pid"] {
            b.add_field(n, Type::Int).unwrap();
        }

        for n in ["dst.ip", "ip.dst", "ipv6.dst", "remote.ip"] {
            b.add_optional_field(n, Type::Ip).unwrap();
        }
        for n in ["src.ip", "ip.src", "ipv6.src", "local.ip"] {
            b.add_optional_field(n, Type::Ip).unwrap();
        }
        for n in [
            "dst.domain",
            "domain",
            "host",
            "http.host",
            "sni",
            "ssl.sni",
            "tls.handshake.extensions_server_name",
            "dns.name",
            "dns.qry.name",
        ] {
            b.add_optional_field(n, Type::Bytes).unwrap();
        }
        for n in ["ip.version", "ip.ver"] {
            b.add_optional_field(n, Type::Int).unwrap();
        }

        for n in ["dst.port", "remote.port"] {
            b.add_field(n, Type::Int).unwrap();
        }
        for n in ["src.port", "local.port"] {
            b.add_field(n, Type::Int).unwrap();
        }
        for n in ["tcp.dstport", "tcp.srcport", "udp.dstport", "udp.srcport"] {
            b.add_optional_field(n, Type::Int).unwrap();
        }

        for n in ["proto", "protocol", "ip.proto"] {
            b.add_field(n, Type::Bytes).unwrap();
        }
        for n in ["dir", "direction"] {
            b.add_field(n, Type::Bytes).unwrap();
        }
        for n in ["pkt.len", "frame.len", "ip.len", "packet.len"] {
            b.add_field(n, Type::Int).unwrap();
        }

        for n in [
            "outbound",
            "inbound",
            "tcp",
            "udp",
            "icmp",
            "ipv4",
            "ip4",
            "ipv6",
            "ip6",
            "is_lan",
            "dst.is_lan",
            "lan",
            "src.is_lan",
            "is_dns",
            "dns",
            "tcp.flags.syn",
            "tcp.syn",
            "tcp.flags.ack",
            "tcp.ack",
            "tcp.flags.rst",
            "tcp.flags.reset",
            "tcp.rst",
            "tcp.flags.fin",
            "tcp.fin",
            "tcp.flags.psh",
            "tcp.flags.push",
            "tcp.psh",
            "tcp.flags.urg",
            "tcp.urg",
        ] {
            b.add_field(n, Type::Bool).unwrap();
        }

        b.add_list(Type::Ip, MioPipeIpListDef).unwrap();

        b.add_function(
            "lower",
            SimpleFunctionDefinition {
                params: Box::new([SimpleFunctionParam {
                    arg_kind: SimpleFunctionArgKind::Both,
                    val_type: Type::Bytes,
                }]),
                opt_params: Box::new([]),
                return_type: Type::Bytes,
                implementation: SimpleFunctionImpl::new(fn_lower),
            },
        )
        .unwrap();

        b.add_function(
            "upper",
            SimpleFunctionDefinition {
                params: Box::new([SimpleFunctionParam {
                    arg_kind: SimpleFunctionArgKind::Both,
                    val_type: Type::Bytes,
                }]),
                opt_params: Box::new([]),
                return_type: Type::Bytes,
                implementation: SimpleFunctionImpl::new(fn_upper),
            },
        )
        .unwrap();

        b.add_function(
            "len",
            SimpleFunctionDefinition {
                params: Box::new([SimpleFunctionParam {
                    arg_kind: SimpleFunctionArgKind::Both,
                    val_type: Type::Bytes,
                }]),
                opt_params: Box::new([]),
                return_type: Type::Int,
                implementation: SimpleFunctionImpl::new(fn_len),
            },
        )
        .unwrap();

        b.add_function(
            "starts_with",
            SimpleFunctionDefinition {
                params: Box::new([
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Both,
                        val_type: Type::Bytes,
                    },
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Both,
                        val_type: Type::Bytes,
                    },
                ]),
                opt_params: Box::new([]),
                return_type: Type::Bool,
                implementation: SimpleFunctionImpl::new(fn_starts_with),
            },
        )
        .unwrap();

        b.add_function(
            "ends_with",
            SimpleFunctionDefinition {
                params: Box::new([
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Both,
                        val_type: Type::Bytes,
                    },
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Both,
                        val_type: Type::Bytes,
                    },
                ]),
                opt_params: Box::new([]),
                return_type: Type::Bool,
                implementation: SimpleFunctionImpl::new(fn_ends_with),
            },
        )
        .unwrap();

        b.add_function(
            "cidr",
            SimpleFunctionDefinition {
                params: Box::new([
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Both,
                        val_type: Type::Ip,
                    },
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Literal,
                        val_type: Type::Int,
                    },
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Literal,
                        val_type: Type::Int,
                    },
                ]),
                opt_params: Box::new([]),
                return_type: Type::Ip,
                implementation: SimpleFunctionImpl::new(fn_cidr),
            },
        )
        .unwrap();

        b.add_function(
            "in_tree",
            SimpleFunctionDefinition {
                params: Box::new([
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Both,
                        val_type: Type::array(Type::Bytes),
                    },
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Both,
                        val_type: Type::Bytes,
                    },
                ]),
                opt_params: Box::new([]),
                return_type: Type::Bool,
                implementation: SimpleFunctionImpl::new(fn_in_tree),
            },
        )
        .unwrap();

        b.build()
    })
}
