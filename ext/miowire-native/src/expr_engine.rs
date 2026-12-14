//! Official Cloudflare `wirefilter-engine` integration for MioWire.
//!
//! Provides a typed network & process filter `Scheme` with Wireshark field aliases,
//! `$lan`/`$public`/`$private`/`$loopback`/`$linklocal`/`$multicast` IP lists,
//! built-in helper functions (`lower`, `upper`, `len`, `starts_with`, `ends_with`, `cidr`, `in_tree`),
//! compiled filter caching, Chinese error localization + typo hints, canonical formatting,
//! and lossless bidirectional `FilterAst -> VisualRuleTreeJson` conversion.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex, OnceLock};

use nsh_core::prelude::*;
use serde::Serialize;
use serde_json::Value;
use wirefilter::{
    Bytes, ComparisonExpr, ComparisonOpExpr, ComparisonRhs, ExecutionContext, Filter, FilterAst,
    FunctionArgs, IdentifierExpr, LhsValue, ListDefinition, ListMatcher, LiteralSet, LiteralValue,
    LogicalExpr, LogicalOp, OrderingOp, QuantifierArgExpr, QuantifierOp, Scheme, SchemeBuilder,
    SimpleFunctionArgKind, SimpleFunctionDefinition, SimpleFunctionImpl, SimpleFunctionParam, Type,
    TypedArray, UnaryOp,
};

const MAX_CACHE_ENTRIES: usize = 256;

/// Result of validating, normalizing, and optionally converting a Wirefilter expression.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ExprValidationResult {
    /// Whether the expression parsed and type-checked with zero errors.
    pub valid: bool,
    /// Human-readable error message when `valid` is false.
    pub error: Option<String>,
    /// 1-based start column of the offending token/span (0 when N/A).
    pub error_col: u32,
    /// 1-based inclusive end column of the offending token/span (0 when N/A).
    pub error_end_col: u32,
    /// Total number of leaf predicates in the parsed AST.
    pub field_count: u32,
    /// Canonical formatted Wirefilter DSL when valid, or trimmed source otherwise.
    pub normalized: String,
    /// Whether the AST can be losslessly edited in the Visual multi-condition builder.
    pub can_represent_in_visual: bool,
    /// Reason why the expression cannot be converted to Visual mode, if applicable.
    pub visual_reason: Option<String>,
    /// JSON-serialized visual condition tree (`VisualRuleTreeJson`) when representable.
    pub visual_json: Option<String>,
}

/// Connection or packet attributes evaluated against a compiled Wirefilter expression.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct EvalConnectionInput {
    /// Process executable file name (e.g. "chrome.exe").
    pub app_name: String,
    /// Full executable path or fallback executable name.
    pub exe_path: String,
    /// Owning OS process ID.
    pub pid: u32,
    /// Parent process executable name if distinct and resolved.
    pub parent_app_name: Option<String>,
    /// Transport protocol ("TCP" | "UDP" | "ICMP" | "ICMPv6").
    pub protocol: String,
    /// Local IP address string.
    pub local_addr: String,
    /// Local transport port.
    pub local_port: u32,
    /// Remote IP address string.
    pub remote_addr: String,
    /// Remote transport port.
    pub remote_port: u32,
    /// Resolved remote domain name when available.
    pub remote_domain: Option<String>,
    /// Whether remote IP belongs to a LAN/private range.
    pub is_lan: bool,
    /// Whether this flow is DNS (port 53).
    pub is_dns: bool,
    /// Flow direction ("outbound" | "inbound").
    pub direction: String,
    /// Optional packet payload/frame length (bytes) when evaluating packets; 0 for connection summary.
    pub pkt_len: u32,
}

/// Native expression engine backed by Cloudflare `wirefilter-engine`.
#[module]
pub struct ExprEngine;

#[module]
impl ExprEngine {
    /// Validates syntax & types via Cloudflare Wirefilter, formats canonical DSL, and builds a visual tree if representable.
    pub fn validate(source: String) -> ExprValidationResult {
        validate_internal(&source)
    }

    /// Evaluates a single connection/packet against a cached compiled Wirefilter expression.
    pub fn eval_connection(expression: String, conn: EvalConnectionInput) -> bool {
        let Ok(compiled) = compile_cached(&expression) else {
            return false;
        };
        let ctx = build_execution_context(get_scheme(), &conn);
        compiled.execute(&ctx).unwrap_or(false)
    }

    /// Evaluates a list of connections/packets against one expression with a single cached Filter lookup.
    pub fn eval_batch(expression: String, conns: Vec<EvalConnectionInput>) -> Vec<bool> {
        let Ok(compiled) = compile_cached(&expression) else {
            return vec![false; conns.len()];
        };
        let scheme = get_scheme();
        conns
            .iter()
            .map(|c| {
                let ctx = build_execution_context(scheme, c);
                compiled.execute(&ctx).unwrap_or(false)
            })
            .collect()
    }

    /// Formats a valid Wirefilter expression into canonical readable DSL; returns None if invalid.
    pub fn format(source: String) -> Option<String> {
        let ast = get_scheme().parse(source.trim()).ok()?;
        Some(format_logical_expr(ast.expression(), 0))
    }
}

// ============================================================================
// IP Preset Helpers & Wirefilter Dynamic IP ListMatcher ($lan, $public, ...)
// ============================================================================

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

fn is_link_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

fn is_lan_ip(ip: IpAddr) -> bool {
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

fn is_public_ip(ip: IpAddr) -> bool {
    !is_lan_ip(ip) && !ip.is_multicast() && !ip.is_unspecified()
}

#[derive(Debug, Default)]
struct MioWireIpListDef;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
struct MioWireIpListMatcher;

impl ListDefinition for MioWireIpListDef {
    fn deserialize_matcher<'de>(
        &self,
        _: Type,
        deserializer: &mut dyn erased_serde::Deserializer<'de>,
    ) -> Result<Box<dyn ListMatcher>, erased_serde::Error> {
        let _ = erased_serde::deserialize::<serde::de::IgnoredAny>(deserializer)?;
        Ok(Box::new(MioWireIpListMatcher))
    }

    fn new_matcher(&self) -> Box<dyn ListMatcher> {
        Box::new(MioWireIpListMatcher)
    }
}

impl ListMatcher for MioWireIpListMatcher {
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

// ============================================================================
// Wirefilter Custom Functions (lower, upper, len, starts_with, ends_with, cidr, in_tree)
// ============================================================================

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

// ============================================================================
// Scheme Registration & Aliases
// ============================================================================

const CANONICAL_FIELDS: &[&str] = &[
    "app",
    "proc.path",
    "proc.tree",
    "proc.parent",
    "pid",
    "dst.ip",
    "src.ip",
    "dst.domain",
    "ip.version",
    "dst.port",
    "src.port",
    "tcp.dstport",
    "tcp.srcport",
    "udp.dstport",
    "udp.srcport",
    "proto",
    "dir",
    "outbound",
    "inbound",
    "tcp",
    "udp",
    "icmp",
    "ipv4",
    "ipv6",
    "is_lan",
    "src.is_lan",
    "is_dns",
    "tcp.flags.syn",
    "tcp.flags.ack",
    "tcp.flags.rst",
    "tcp.flags.fin",
    "tcp.flags.psh",
    "tcp.flags.urg",
    "pkt.len",
];

fn canonical_field_name(name: &str) -> &str {
    match name {
        "proc.name" | "process.name" => "app",
        "app.path" | "process.path" => "proc.path",
        "app.tree" | "process.tree" => "proc.tree",
        "parent.app" | "app.parent" => "proc.parent",
        "proc.pid" => "pid",
        "ip.dst" | "ipv6.dst" | "remote.ip" => "dst.ip",
        "ip.src" | "ipv6.src" | "local.ip" => "src.ip",
        "domain"
        | "host"
        | "http.host"
        | "sni"
        | "ssl.sni"
        | "tls.handshake.extensions_server_name"
        | "dns.name"
        | "dns.qry.name" => "dst.domain",
        "ip.ver" => "ip.version",
        "remote.port" => "dst.port",
        "local.port" => "src.port",
        "protocol" | "ip.proto" => "proto",
        "direction" => "dir",
        "ip4" => "ipv4",
        "ip6" => "ipv6",
        "dst.is_lan" | "lan" => "is_lan",
        "dns" => "is_dns",
        "tcp.syn" => "tcp.flags.syn",
        "tcp.ack" => "tcp.flags.ack",
        "tcp.flags.reset" | "tcp.rst" => "tcp.flags.rst",
        "tcp.fin" => "tcp.flags.fin",
        "tcp.flags.push" | "tcp.psh" => "tcp.flags.psh",
        "tcp.urg" => "tcp.flags.urg",
        "frame.len" | "ip.len" | "packet.len" => "pkt.len",
        other => other,
    }
}

static SCHEME: OnceLock<Scheme> = OnceLock::new();

pub fn get_scheme() -> &'static Scheme {
    SCHEME.get_or_init(|| {
        let mut b = SchemeBuilder::new();
        b.set_nil_not_equal_behavior(false);

        // Process fields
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

        // Network address & domain fields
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

        // Port fields
        for n in ["dst.port", "remote.port"] {
            b.add_field(n, Type::Int).unwrap();
        }
        for n in ["src.port", "local.port"] {
            b.add_field(n, Type::Int).unwrap();
        }
        for n in ["tcp.dstport", "tcp.srcport", "udp.dstport", "udp.srcport"] {
            b.add_optional_field(n, Type::Int).unwrap();
        }

        // Protocol, direction & packet size
        for n in ["proto", "protocol", "ip.proto"] {
            b.add_field(n, Type::Bytes).unwrap();
        }
        for n in ["dir", "direction"] {
            b.add_field(n, Type::Bytes).unwrap();
        }
        for n in ["pkt.len", "frame.len", "ip.len", "packet.len"] {
            b.add_field(n, Type::Int).unwrap();
        }

        // Boolean flags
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

        // Official Cloudflare IP List definition ($lan, $public, $private, ...)
        b.add_list(Type::Ip, MioWireIpListDef).unwrap();

        // Standard helper functions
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
                        arg_kind: SimpleFunctionArgKind::Field,
                        val_type: Type::array(Type::Bytes),
                    },
                    SimpleFunctionParam {
                        arg_kind: SimpleFunctionArgKind::Literal,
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

fn set_str_aliases(ctx: &mut ExecutionContext<'_>, scheme: &Scheme, names: &[&str], val: &str) {
    for n in names {
        if let Ok(f) = scheme.get_field(n) {
            let _ = ctx.set_field_value(f, val.to_owned());
        }
    }
}

fn set_int_aliases(ctx: &mut ExecutionContext<'_>, scheme: &Scheme, names: &[&str], val: i64) {
    for n in names {
        if let Ok(f) = scheme.get_field(n) {
            let _ = ctx.set_field_value(f, val);
        }
    }
}

fn set_ip_aliases(ctx: &mut ExecutionContext<'_>, scheme: &Scheme, names: &[&str], val: IpAddr) {
    for n in names {
        if let Ok(f) = scheme.get_field(n) {
            let _ = ctx.set_field_value(f, val);
        }
    }
}

fn set_bool_aliases(ctx: &mut ExecutionContext<'_>, scheme: &Scheme, names: &[&str], val: bool) {
    for n in names {
        if let Ok(f) = scheme.get_field(n) {
            let _ = ctx.set_field_value(f, val);
        }
    }
}

fn build_execution_context<'a>(
    scheme: &'static Scheme,
    input: &'a EvalConnectionInput,
) -> ExecutionContext<'a> {
    let mut ctx = ExecutionContext::new(scheme);

    let app_lower = input.app_name.trim().to_ascii_lowercase();
    let exe_norm = input.exe_path.trim().to_owned();
    let parent_lower = input
        .parent_app_name
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    set_str_aliases(&mut ctx, scheme, &["app", "proc.name", "process.name"], &app_lower);
    set_str_aliases(&mut ctx, scheme, &["proc.path", "app.path", "process.path"], &exe_norm);

    if let Some(ref p) = parent_lower {
        set_str_aliases(&mut ctx, scheme, &["proc.parent", "parent.app", "app.parent"], p);
    }

    for n in ["proc.tree", "app.tree", "process.tree"] {
        if let Ok(f) = scheme.get_field(n) {
            let mut tree_arr: TypedArray<'_, String> = TypedArray::new();
            tree_arr.push(app_lower.clone());
            if let Some(ref p) = parent_lower {
                tree_arr.push(p.clone());
            }
            let _ = ctx.set_field_value(f, tree_arr);
        }
    }

    set_int_aliases(&mut ctx, scheme, &["pid", "proc.pid"], input.pid as i64);

    let local_ip = input.local_addr.trim().parse::<IpAddr>().ok();
    let remote_ip = input.remote_addr.trim().parse::<IpAddr>().ok();
    if let Some(ip) = remote_ip {
        set_ip_aliases(&mut ctx, scheme, &["dst.ip", "ip.dst", "ipv6.dst", "remote.ip"], ip);
    }
    if let Some(ip) = local_ip {
        set_ip_aliases(&mut ctx, scheme, &["src.ip", "ip.src", "ipv6.src", "local.ip"], ip);
    }

    let domain_lower = input
        .remote_domain
        .as_deref()
        .map(|d| d.trim().to_ascii_lowercase())
        .filter(|d| !d.is_empty());
    if let Some(ref dom) = domain_lower {
        set_str_aliases(
            &mut ctx,
            scheme,
            &[
                "dst.domain",
                "domain",
                "host",
                "http.host",
                "sni",
                "ssl.sni",
                "tls.handshake.extensions_server_name",
                "dns.name",
                "dns.qry.name",
            ],
            dom,
        );
    }

    if let Some(ip) = remote_ip.or(local_ip) {
        let ver = if ip.is_ipv4() { 4 } else { 6 };
        set_int_aliases(&mut ctx, scheme, &["ip.version", "ip.ver"], ver);
        set_bool_aliases(&mut ctx, scheme, &["ipv4", "ip4"], ip.is_ipv4());
        set_bool_aliases(&mut ctx, scheme, &["ipv6", "ip6"], ip.is_ipv6());
    } else {
        set_bool_aliases(&mut ctx, scheme, &["ipv4", "ip4", "ipv6", "ip6"], false);
    }

    let proto_lower = input.protocol.trim().to_ascii_lowercase();
    let dir_lower = match input.direction.trim().to_ascii_lowercase().as_str() {
        "inbound" | "in" | "ingress" => "inbound",
        _ => "outbound",
    };

    set_int_aliases(&mut ctx, scheme, &["dst.port", "remote.port"], input.remote_port as i64);
    set_int_aliases(&mut ctx, scheme, &["src.port", "local.port"], input.local_port as i64);

    if proto_lower == "tcp" {
        if let Ok(f) = scheme.get_field("tcp.dstport") {
            let _ = ctx.set_field_value(f, input.remote_port as i64);
        }
        if let Ok(f) = scheme.get_field("tcp.srcport") {
            let _ = ctx.set_field_value(f, input.local_port as i64);
        }
    } else if proto_lower == "udp" {
        if let Ok(f) = scheme.get_field("udp.dstport") {
            let _ = ctx.set_field_value(f, input.remote_port as i64);
        }
        if let Ok(f) = scheme.get_field("udp.srcport") {
            let _ = ctx.set_field_value(f, input.local_port as i64);
        }
    }

    set_str_aliases(&mut ctx, scheme, &["proto", "protocol", "ip.proto"], &proto_lower);
    set_str_aliases(&mut ctx, scheme, &["dir", "direction"], dir_lower);
    set_int_aliases(
        &mut ctx,
        scheme,
        &["pkt.len", "frame.len", "ip.len", "packet.len"],
        input.pkt_len as i64,
    );

    let is_lan = input.is_lan || remote_ip.map(is_lan_ip).unwrap_or(false);
    let src_is_lan = local_ip.map(is_lan_ip).unwrap_or(false);
    let is_dns = input.is_dns || input.remote_port == 53 || input.local_port == 53;

    set_bool_aliases(&mut ctx, scheme, &["outbound"], dir_lower == "outbound");
    set_bool_aliases(&mut ctx, scheme, &["inbound"], dir_lower == "inbound");
    set_bool_aliases(&mut ctx, scheme, &["tcp"], proto_lower == "tcp");
    set_bool_aliases(&mut ctx, scheme, &["udp"], proto_lower == "udp");
    set_bool_aliases(&mut ctx, scheme, &["icmp"], proto_lower == "icmp" || proto_lower == "icmpv6");
    set_bool_aliases(&mut ctx, scheme, &["is_lan", "dst.is_lan", "lan"], is_lan);
    set_bool_aliases(&mut ctx, scheme, &["src.is_lan"], src_is_lan);
    set_bool_aliases(&mut ctx, scheme, &["is_dns", "dns"], is_dns);

    // For active TCP connection snapshots (when pkt_len == 0), treat established connection as ACK=true
    let is_tcp = proto_lower == "tcp";
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.syn", "tcp.syn"], false);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.ack", "tcp.ack"], is_tcp);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.rst", "tcp.flags.reset", "tcp.rst"], false);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.fin", "tcp.fin"], false);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.psh", "tcp.flags.push", "tcp.psh"], false);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.urg", "tcp.urg"], false);

    ctx
}

// ============================================================================
// Filter Cache
// ============================================================================

static FILTER_CACHE: OnceLock<Mutex<HashMap<String, Arc<Filter>>>> = OnceLock::new();

pub fn compile_cached(source: &str) -> Result<Arc<Filter>, String> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err("表达式不能为空".to_owned());
    }
    let cache = FILTER_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(trimmed) {
            return Ok(Arc::clone(hit));
        }
    }
    let ast = get_scheme().parse(trimmed).map_err(|e| e.to_string())?;
    let compiled = Arc::new(ast.compile());
    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= MAX_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(trimmed.to_owned(), Arc::clone(&compiled));
    }
    Ok(compiled)
}

// ============================================================================
// Error Localization & Typo Hinting
// ============================================================================

fn levenshtein(a: &str, b: &str) -> usize {
    let b_chars: Vec<char> = b.chars().collect();
    let mut costs: Vec<usize> = (0..=b_chars.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut last_val = i;
        costs[0] = i + 1;
        for (j, &cb) in b_chars.iter().enumerate() {
            let new_val = if ca == cb {
                last_val
            } else {
                1 + last_val.min(costs[j]).min(costs[j + 1])
            };
            last_val = costs[j + 1];
            costs[j + 1] = new_val;
        }
    }
    costs[b_chars.len()]
}

fn suggest_field(input: &str) -> Option<&'static str> {
    let lower = input.to_ascii_lowercase();
    let mut best: Option<(usize, &'static str)> = None;
    for &cand in CANONICAL_FIELDS {
        let d = levenshtein(&lower, cand);
        if d <= 3 && best.map(|(bd, _)| d < bd).unwrap_or(true) {
            best = Some((d, cand));
        }
    }
    best.map(|(_, s)| s)
}

fn parse_error_details(source: &str, raw_display: &str) -> (String, u32, u32) {
    let mut col = 1u32;
    let mut end_col = 1u32;
    let mut kind_msg = String::new();

    let lines: Vec<&str> = raw_display.lines().collect();
    if let Some(header) = lines.first() {
        if let Some(open) = header.rfind('(') {
            if let Some(close) = header.rfind(')') {
                if let Some((_l, c)) = header[open + 1..close].split_once(':') {
                    col = c.parse::<u32>().unwrap_or(1).max(1);
                }
            }
        }
    }
    if let Some(caret_line) = lines.last() {
        if let Some(caret_idx) = caret_line.find('^') {
            let after_caret = &caret_line[caret_idx..];
            let carets = after_caret.chars().take_while(|&c| c == '^').count().max(1) as u32;
            end_col = col + carets - 1;
            kind_msg = after_caret[carets as usize..].trim().to_owned();
        }
    }

    let kind_lower = kind_msg.to_ascii_lowercase();
    let localized = if kind_lower.contains("unknown identifier")
        || kind_lower.contains("unknown field")
    {
        let slice_start = (col.saturating_sub(1)) as usize;
        let chars: Vec<char> = source.chars().collect();
        let token: String = chars
            .get(slice_start..)
            .unwrap_or(&[])
            .iter()
            .take_while(|c| c.is_ascii_alphanumeric() || **c == '_' || **c == '.')
            .collect();
        if let Some(hint) = (!token.is_empty()).then(|| suggest_field(&token)).flatten() {
            format!("未知字段 \"{token}\"，你是否想输入 \"{hint}\"？")
        } else if !token.is_empty() {
            format!("未知字段或函数 \"{token}\"")
        } else {
            "未知字段或函数名称".to_owned()
        }
    } else if kind_lower.contains("unknown list") || kind_lower.contains("list") && kind_lower.contains("name") {
        "未知的 IP 预设列表（可用: $lan, $public, $private, $loopback, $linklocal, $multicast）".to_owned()
    } else if kind_lower.contains("expected") && kind_msg.contains(')') {
        "缺少闭合右括号 ')'".to_owned()
    } else if kind_lower.contains("expected") && kind_msg.contains('}') {
        "集合 '{...}' 缺少闭合右大括号 '}'".to_owned()
    } else if kind_lower.contains("ending quote") || kind_lower.contains("unterminated") {
        "存在未闭合的字符串引号".to_owned()
    } else if kind_lower.contains("type mismatch") || kind_lower.contains("cannot perform this operation") {
        format!("字段与运算符/值类型不匹配（{kind_msg}）")
    } else if kind_lower.contains("regex") {
        format!("正则表达式语法错误（{kind_msg}）")
    } else if kind_lower.contains("parsenetwork") || kind_lower.contains("network") || kind_lower.contains("ip address") {
        format!("IP 或 CIDR 网段格式无效（{kind_msg}）")
    } else if kind_lower.contains("expected") {
        format!("语法错误（{kind_msg}）")
    } else if kind_msg.is_empty() {
        "Wirefilter 表达式语法无效".to_owned()
    } else {
        kind_msg
    };

    (localized, col, end_col.max(col))
}

// ============================================================================
// AST Traversal: Predicate Count, Canonical Formatter, & Bidirectional Visual
// ============================================================================

fn count_predicates(expr: &LogicalExpr) -> u32 {
    match expr {
        LogicalExpr::Combining { items, .. } => items.iter().map(count_predicates).sum(),
        LogicalExpr::Parenthesized(p) => count_predicates(&p.expr),
        LogicalExpr::Unary { arg, .. } => count_predicates(arg),
        LogicalExpr::Comparison(_) | LogicalExpr::Quantifier { .. } => 1,
    }
}

fn format_wirefilter_string(raw: &str) -> String {
    if raw.contains('\\') && !raw.contains('"') && !raw.contains('#') {
        format!("r#\"{raw}\"#")
    } else {
        let escaped = raw
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
            .replace('\r', "\\r")
            .replace('\t', "\\t");
        format!("\"{escaped}\"")
    }
}

fn format_index_expr(json: &Value) -> String {
    if let Some(s) = json.as_str() {
        return canonical_field_name(s).to_owned();
    }
    if let Some(arr) = json.as_array() {
        if let Some((first, rest)) = arr.split_first() {
            let mut out = format_index_expr(first);
            for idx in rest {
                if idx.get("kind").and_then(|v| v.as_str()) == Some("MapEach") {
                    out.push_str("[*]");
                } else if let Some(v) = idx.get("value").and_then(|v| v.as_str()) {
                    out.push_str(&format!("[{}]", format_wirefilter_string(v)));
                } else if let Some(n) = idx.get("value").and_then(|v| v.as_i64()) {
                    out.push_str(&format!("[{n}]"));
                }
            }
            return out;
        }
    }
    if let Some(obj) = json.as_object() {
        if let Some(name) = obj.get("name").and_then(|v| v.as_str()) {
            let args = obj
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(format_fn_arg)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            return format!("{name}({args})");
        }
    }
    json.to_string()
}

fn format_fn_arg(json: &Value) -> String {
    if let Some(obj) = json.as_object() {
        if let Some(kind) = obj.get("kind").and_then(|v| v.as_str()) {
            if let Some(val) = obj.get("value") {
                return match kind {
                    "IndexExpr" => format_index_expr(val),
                    "Literal" => format_literal_value(val),
                    _ => val.to_string(),
                };
            }
        }
    }
    format_literal_value(json)
}

fn format_literal_value(val: &Value) -> String {
    if let Some(s) = val.as_str() {
        return format_wirefilter_string(s);
    }
    if let Some(n) = val.as_i64() {
        return n.to_string();
    }
    if let Some(b) = val.as_bool() {
        return b.to_string();
    }
    if let Some(arr) = val.as_array() {
        if arr.len() == 2 {
            // Explicit range serialized as [start, end]
            return format!("{}..{}", format_raw_scalar(&arr[0]), format_raw_scalar(&arr[1]));
        }
    }
    val.to_string()
}

fn format_raw_scalar(val: &Value) -> String {
    if let Some(s) = val.as_str() {
        s.to_owned()
    } else if let Some(n) = val.as_i64() {
        n.to_string()
    } else {
        val.to_string()
    }
}

fn format_literal_set_item(val: &Value) -> String {
    if let Some(s) = val.as_str() {
        return format_wirefilter_string(s);
    }
    if let Some(n) = val.as_i64() {
        return n.to_string();
    }
    if let Some(obj) = val.as_object() {
        if let (Some(start), Some(end)) = (obj.get("start"), obj.get("end")) {
            let s = format_raw_scalar(start);
            let e = format_raw_scalar(end);
            return if s == e { s } else { format!("{s}..{e}") };
        }
    }
    if let Some(arr) = val.as_array() {
        if arr.len() == 2 {
            let s = format_raw_scalar(&arr[0]);
            let e = format_raw_scalar(&arr[1]);
            return if s == e { s } else { format!("{s}..{e}") };
        }
    }
    val.to_string()
}

fn format_comparison(cmp: &ComparisonExpr) -> String {
    let val = serde_json::to_value(cmp).unwrap_or(Value::Null);
    let lhs_str = val
        .get("lhs")
        .map(format_index_expr)
        .unwrap_or_else(|| "field".to_owned());
    let rhs = val.get("rhs").unwrap_or(&Value::Null);

    match &cmp.op {
        ComparisonOpExpr::IsTrue => lhs_str,
        ComparisonOpExpr::Ordering { op: ord_op, rhs: _ } => {
            let op_s = match ord_op {
                OrderingOp::Equal => "==",
                OrderingOp::NotEqual => "!=",
                OrderingOp::GreaterThan => ">",
                OrderingOp::GreaterThanEqual => ">=",
                OrderingOp::LessThan => "<",
                OrderingOp::LessThanEqual => "<=",
            };
            let rhs_str = match rhs {
                Value::String(s) => {
                    // IP addresses serialize as JSON strings too — keep bare if valid IP
                    if s.parse::<IpAddr>().is_ok() {
                        s.clone()
                    } else {
                        format_wirefilter_string(s)
                    }
                }
                Value::Object(obj) if obj.get("kind").and_then(|v| v.as_str()) == Some("IndexExpr") => {
                    obj.get("value").map(format_index_expr).unwrap_or_default()
                }
                other => format_literal_value(other),
            };
            format!("{lhs_str} {op_s} {rhs_str}")
        }
        ComparisonOpExpr::Int { .. } => {
            format!("{lhs_str} & {}", format_raw_scalar(rhs))
        }
        ComparisonOpExpr::Contains(_) => {
            format!("{lhs_str} contains {}", format_literal_value(rhs))
        }
        ComparisonOpExpr::Matches(_) => {
            format!("{lhs_str} matches {}", format_literal_value(rhs))
        }
        ComparisonOpExpr::Wildcard(_) => {
            format!("{lhs_str} wildcard {}", format_literal_value(rhs))
        }
        ComparisonOpExpr::StrictWildcard(_) => {
            format!("{lhs_str} strict wildcard {}", format_literal_value(rhs))
        }
        ComparisonOpExpr::OneOf(set) => {
            let formatted_items = match set {
                LiteralSet::Ip(_) => rhs
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .map(|item| {
                                if let Some(s) = item.as_str() {
                                    s.to_owned()
                                } else if let Some(obj) = item.as_object() {
                                    if let (Some(start), Some(end)) =
                                        (obj.get("start"), obj.get("end"))
                                    {
                                        let s = format_raw_scalar(start);
                                        let e = format_raw_scalar(end);
                                        if s == e { s } else { format!("{s}..{e}") }
                                    } else {
                                        item.to_string()
                                    }
                                } else {
                                    item.to_string()
                                }
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default(),
                _ => rhs
                    .as_array()
                    .map(|arr| arr.iter().map(format_literal_set_item).collect::<Vec<_>>())
                    .unwrap_or_default(),
            };
            format!("{lhs_str} in {{{}}}", formatted_items.join(" "))
        }
        ComparisonOpExpr::ContainsOneOf(_) => {
            let items = rhs
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .map(format_literal_value)
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();
            format!("{lhs_str} contains {{{items}}}")
        }
        ComparisonOpExpr::InList { name, .. } => {
            format!("{lhs_str} in ${}", name.as_str())
        }
    }
}

fn format_logical_expr(expr: &LogicalExpr, parent_prec: u8) -> String {
    match expr {
        LogicalExpr::Comparison(cmp) => format_comparison(cmp),
        LogicalExpr::Parenthesized(p) => format_logical_expr(&p.expr, parent_prec),
        LogicalExpr::Unary { op: UnaryOp::Not, arg } => {
            let inner_prec = match &**arg {
                LogicalExpr::Comparison(_) => 4,
                _ => 4,
            };
            let inner = format_logical_expr(arg, inner_prec);
            let s = match &**arg {
                LogicalExpr::Comparison(_) | LogicalExpr::Quantifier { .. } => format!("not {inner}"),
                _ => format!("not ({inner})"),
            };
            if parent_prec > 4 { format!("({s})") } else { s }
        }
        LogicalExpr::Combining { op, items } => {
            let (prec, joiner) = match op {
                LogicalOp::Or => (1u8, " or "),
                LogicalOp::Xor => (2u8, " xor "),
                LogicalOp::And => (3u8, " and "),
            };
            let s = items
                .iter()
                .map(|it| format_logical_expr(it, prec))
                .collect::<Vec<_>>()
                .join(joiner);
            if parent_prec > prec { format!("({s})") } else { s }
        }
        LogicalExpr::Quantifier { op, arg } => {
            let q = match op {
                QuantifierOp::Any => "any",
                QuantifierOp::All => "all",
            };
            let inner = match &**arg {
                QuantifierArgExpr::IndexExpr(idx) => {
                    let v = serde_json::to_value(idx).unwrap_or(Value::Null);
                    format_index_expr(&v)
                }
                QuantifierArgExpr::Logical(l) => format_logical_expr(l, 0),
            };
            format!("{q}({inner})")
        }
    }
}

// ============================================================================
// Bidirectional FilterAst -> Visual Multi-Condition Tree Converter
// ============================================================================

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VisualConditionJson {
    field: String,
    op: String,
    value: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VisualSubGroupJson {
    combinator: &'static str,
    conditions: Vec<VisualConditionJson>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VisualRuleTreeJson {
    combinator: &'static str,
    conditions: Vec<VisualConditionJson>,
    groups: Vec<VisualSubGroupJson>,
}

fn is_gui_field(canonical: &str) -> bool {
    matches!(
        canonical,
        "app"
            | "proc.tree"
            | "proc.path"
            | "proc.parent"
            | "pid"
            | "dst.port"
            | "src.port"
            | "tcp.dstport"
            | "tcp.srcport"
            | "udp.dstport"
            | "udp.srcport"
            | "dst.ip"
            | "src.ip"
            | "dst.domain"
            | "proto"
            | "dir"
            | "ip.version"
            | "is_lan"
            | "is_dns"
            | "pkt.len"
            | "tcp.flags.syn"
            | "tcp.flags.ack"
            | "tcp.flags.rst"
            | "tcp.flags.fin"
    )
}

fn invert_ord_op(op: OrderingOp) -> OrderingOp {
    match op {
        OrderingOp::Equal => OrderingOp::NotEqual,
        OrderingOp::NotEqual => OrderingOp::Equal,
        OrderingOp::GreaterThan => OrderingOp::LessThanEqual,
        OrderingOp::GreaterThanEqual => OrderingOp::LessThan,
        OrderingOp::LessThan => OrderingOp::GreaterThanEqual,
        OrderingOp::LessThanEqual => OrderingOp::GreaterThan,
    }
}

fn ord_op_key(op: OrderingOp) -> &'static str {
    match op {
        OrderingOp::Equal => "eq",
        OrderingOp::NotEqual => "ne",
        OrderingOp::GreaterThan => "gt",
        OrderingOp::GreaterThanEqual => "ge",
        OrderingOp::LessThan => "lt",
        OrderingOp::LessThanEqual => "le",
    }
}

fn unwrap_parens(mut expr: &LogicalExpr) -> &LogicalExpr {
    while let LogicalExpr::Parenthesized(p) = expr {
        expr = &p.expr;
    }
    expr
}

fn comparison_to_visual_row(
    cmp: &ComparisonExpr,
    negate_outer: bool,
) -> Result<VisualConditionJson, String> {
    let val = serde_json::to_value(cmp).unwrap_or(Value::Null);
    let lhs = val.get("lhs").unwrap_or(&Value::Null);
    let rhs = val.get("rhs").unwrap_or(&Value::Null);

    // Handle function-call predicates supported in GUI:
    // - `starts_with(field, "...")`
    // - `ends_with(field, "...")`
    // - `in_tree(proc.tree, "...")`
    if let IdentifierExpr::FunctionCallExpr(_) = &cmp.lhs.identifier {
        if !matches!(cmp.op, ComparisonOpExpr::IsTrue) {
            return Err("可视化模式暂不支持将函数返回值再做比较运算".to_owned());
        }
        let fn_name = lhs.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let args = lhs.get("args").and_then(|v| v.as_array());
        if let Some(args) = args {
            if args.len() == 2 {
                let arg0 = args[0].get("value").and_then(|v| v.as_str()).map(canonical_field_name);
                let arg1 = args[1].get("value").and_then(|v| v.as_str());
                if let (Some(f), Some(lit)) = (arg0, arg1) {
                    if fn_name == "in_tree" && f == "proc.tree" {
                        return Ok(VisualConditionJson {
                            field: "proc.tree".to_owned(),
                            op: if negate_outer { "ne" } else { "eq" }.to_owned(),
                            value: lit.to_owned(),
                        });
                    }
                    if fn_name == "starts_with" && !negate_outer && is_gui_field(f) {
                        return Ok(VisualConditionJson {
                            field: f.to_owned(),
                            op: "starts_with".to_owned(),
                            value: lit.to_owned(),
                        });
                    }
                    if fn_name == "ends_with" && !negate_outer && is_gui_field(f) {
                        return Ok(VisualConditionJson {
                            field: f.to_owned(),
                            op: "ends_with".to_owned(),
                            value: lit.to_owned(),
                        });
                    }
                }
            }
        }
        return Err(format!("可视化模式暂不支持函数 \"{fn_name}(...)\"，将保留代码模式"));
    }

    let IdentifierExpr::Field(field_ref) = &cmp.lhs.identifier else {
        return Err("可视化模式不支持变量表达式".to_owned());
    };
    if !cmp.lhs.indexes.is_empty() {
        return Err("可视化模式不支持数组下标表达式".to_owned());
    }

    let field_name = canonical_field_name(field_ref.name());
    if matches!(cmp.op, ComparisonOpExpr::IsTrue) {
        let expected = !negate_outer;
        return match field_name {
            "outbound" => Ok(VisualConditionJson {
                field: "dir".to_owned(),
                op: if expected { "eq" } else { "ne" }.to_owned(),
                value: "outbound".to_owned(),
            }),
            "inbound" => Ok(VisualConditionJson {
                field: "dir".to_owned(),
                op: if expected { "eq" } else { "ne" }.to_owned(),
                value: "inbound".to_owned(),
            }),
            "tcp" | "udp" | "icmp" => Ok(VisualConditionJson {
                field: "proto".to_owned(),
                op: if expected { "eq" } else { "ne" }.to_owned(),
                value: field_name.to_owned(),
            }),
            "ipv4" => Ok(VisualConditionJson {
                field: "ip.version".to_owned(),
                op: if expected { "eq" } else { "ne" }.to_owned(),
                value: "4".to_owned(),
            }),
            "ipv6" => Ok(VisualConditionJson {
                field: "ip.version".to_owned(),
                op: if expected { "eq" } else { "ne" }.to_owned(),
                value: "6".to_owned(),
            }),
            "is_lan" | "is_dns" | "tcp.flags.syn" | "tcp.flags.ack" | "tcp.flags.rst"
            | "tcp.flags.fin" => Ok(VisualConditionJson {
                field: field_name.to_owned(),
                op: if expected { "is_true" } else { "is_false" }.to_owned(),
                value: String::new(),
            }),
            _ => Err(format!("可视化模式暂不支持字段 \"{field_name}\"")),
        };
    }

    if !is_gui_field(field_name) {
        return Err(format!("可视化模式暂不支持字段 \"{field_name}\""));
    }

    match &cmp.op {
        ComparisonOpExpr::IsTrue => unreachable!(),
        ComparisonOpExpr::Ordering { op, rhs: cmp_rhs } => {
            let ComparisonRhs::Literal(lit) = cmp_rhs else {
                return Err("可视化模式不支持字段与动态表达式的直接比较".to_owned());
            };
            let eff_op = if negate_outer { invert_ord_op(*op) } else { *op };
            let value_str = match lit {
                LiteralValue::Bytes(b) => String::from_utf8_lossy(b.as_ref()).into_owned(),
                LiteralValue::Int(i) => i.to_string(),
                LiteralValue::Ip(ip) => ip.to_string(),
                LiteralValue::Bool(b) => match *b {},
                _ => return Err("可视化模式不支持该字面量类型".to_owned()),
            };
            Ok(VisualConditionJson {
                field: field_name.to_owned(),
                op: ord_op_key(eff_op).to_owned(),
                value: value_str,
            })
        }
        ComparisonOpExpr::Contains(_) => {
            let text = rhs.as_str().ok_or_else(|| "不支持的 contains 右值".to_owned())?;
            Ok(VisualConditionJson {
                field: field_name.to_owned(),
                op: if negate_outer { "not_contains" } else { "contains" }.to_owned(),
                value: text.to_owned(),
            })
        }
        ComparisonOpExpr::Wildcard(_) => {
            let text = rhs.as_str().ok_or_else(|| "不支持的 wildcard 右值".to_owned())?;
            Ok(VisualConditionJson {
                field: field_name.to_owned(),
                op: if negate_outer { "not_wildcard" } else { "wildcard" }.to_owned(),
                value: text.to_owned(),
            })
        }
        ComparisonOpExpr::Matches(_) => {
            let text = rhs.as_str().ok_or_else(|| "不支持的 matches 右值".to_owned())?;
            Ok(VisualConditionJson {
                field: field_name.to_owned(),
                op: if negate_outer { "not_regex" } else { "regex" }.to_owned(),
                value: text.to_owned(),
            })
        }
        ComparisonOpExpr::OneOf(set) => {
            let tokens: Vec<String> = match set {
                LiteralSet::Ip(_) => rhs
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .map(|item| {
                                if let Some(s) = item.as_str() {
                                    s.to_owned()
                                } else if let Some(obj) = item.as_object() {
                                    if let (Some(start), Some(end)) =
                                        (obj.get("start"), obj.get("end"))
                                    {
                                        let s = format_raw_scalar(start);
                                        let e = format_raw_scalar(end);
                                        if s == e { s } else { format!("{s}..{e}") }
                                    } else {
                                        item.to_string()
                                    }
                                } else {
                                    item.to_string()
                                }
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                _ => rhs
                    .as_array()
                    .map(|arr| arr.iter().map(format_raw_set_elem).collect())
                    .unwrap_or_default(),
            };
            Ok(VisualConditionJson {
                field: field_name.to_owned(),
                op: if negate_outer { "not_in" } else { "in" }.to_owned(),
                value: tokens.join(" "),
            })
        }
        ComparisonOpExpr::InList { name, .. } => Ok(VisualConditionJson {
            field: field_name.to_owned(),
            op: if negate_outer { "not_in" } else { "in" }.to_owned(),
            value: format!("${}", name.as_str()),
        }),
        _ => Err("表达式包含可视化模式暂不支持的进阶运算符，将保留代码模式".to_owned()),
    }
}

fn format_raw_set_elem(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        s.to_owned()
    } else if let Some(n) = v.as_i64() {
        n.to_string()
    } else if let Some(obj) = v.as_object() {
        if let (Some(start), Some(end)) = (obj.get("start"), obj.get("end")) {
            let s = format_raw_scalar(start);
            let e = format_raw_scalar(end);
            if s == e { s } else { format!("{s}..{e}") }
        } else {
            v.to_string()
        }
    } else if let Some(arr) = v.as_array() {
        if arr.len() == 2 {
            let s = format_raw_scalar(&arr[0]);
            let e = format_raw_scalar(&arr[1]);
            if s == e { s } else { format!("{s}..{e}") }
        } else {
            v.to_string()
        }
    } else {
        v.to_string()
    }
}

fn quantifier_to_visual_row(
    op: QuantifierOp,
    arg: &QuantifierArgExpr,
    negate_outer: bool,
) -> Result<VisualConditionJson, String> {
    if op != QuantifierOp::Any {
        return Err("可视化模式仅支持 any(proc.tree[*] == ...) 进程树条件".to_owned());
    }
    let QuantifierArgExpr::Logical(inner) = arg else {
        return Err("可视化模式不支持该嵌套量化器".to_owned());
    };
    let LogicalExpr::Comparison(cmp) = unwrap_parens(inner) else {
        return Err("可视化模式仅支持单条件量化器".to_owned());
    };
    let IdentifierExpr::Field(field_ref) = &cmp.lhs.identifier else {
        return Err("可视化模式仅支持 proc.tree[*] 进程树量化器".to_owned());
    };
    if canonical_field_name(field_ref.name()) != "proc.tree" {
        return Err("可视化模式仅支持 proc.tree[*] 进程树量化器".to_owned());
    }
    match &cmp.op {
        ComparisonOpExpr::Ordering { op: ord_op, rhs: ComparisonRhs::Literal(LiteralValue::Bytes(b)) } => {
            let eff_op = if negate_outer { invert_ord_op(*ord_op) } else { *ord_op };
            Ok(VisualConditionJson {
                field: "proc.tree".to_owned(),
                op: ord_op_key(eff_op).to_owned(),
                value: String::from_utf8_lossy(b.as_ref()).into_owned(),
            })
        }
        _ => Err("可视化模式暂不支持该进程树匹配方式".to_owned()),
    }
}

fn node_as_leaf_row(expr: &LogicalExpr) -> Result<VisualConditionJson, String> {
    match unwrap_parens(expr) {
        LogicalExpr::Comparison(cmp) => comparison_to_visual_row(cmp, false),
        LogicalExpr::Quantifier { op, arg } => quantifier_to_visual_row(*op, arg, false),
        LogicalExpr::Unary { op: UnaryOp::Not, arg } => match unwrap_parens(arg) {
            LogicalExpr::Comparison(cmp) => comparison_to_visual_row(cmp, true),
            LogicalExpr::Quantifier { op, arg } => quantifier_to_visual_row(*op, arg, true),
            _ => Err("可视化模式不支持对复合括弧条件整体取反 (not (...))".to_owned()),
        },
        _ => Err("表达式包含超过两层的嵌套逻辑，仅支持在代码模式编辑".to_owned()),
    }
}

fn ast_to_visual(ast: &FilterAst) -> Result<VisualRuleTreeJson, String> {
    let root = unwrap_parens(ast.expression());
    match root {
        LogicalExpr::Comparison(_) | LogicalExpr::Unary { .. } | LogicalExpr::Quantifier { .. } => {
            let row = node_as_leaf_row(root)?;
            Ok(VisualRuleTreeJson {
                combinator: "and",
                conditions: vec![row],
                groups: Vec::new(),
            })
        }
        LogicalExpr::Combining { op: LogicalOp::Xor, .. } => {
            Err("可视化模式不支持异或 (xor / ^^) 运算符".to_owned())
        }
        LogicalExpr::Combining { op, items } => {
            let root_comb = match op {
                LogicalOp::Or => "or",
                _ => "and",
            };
            let mut conditions = Vec::new();
            let mut groups = Vec::new();
            for item in items {
                let child = unwrap_parens(item);
                match child {
                    LogicalExpr::Comparison(_)
                    | LogicalExpr::Unary { .. }
                    | LogicalExpr::Quantifier { .. } => {
                        conditions.push(node_as_leaf_row(child)?);
                    }
                    LogicalExpr::Combining { op: sub_op, items: sub_items } => {
                        if *sub_op == LogicalOp::Xor {
                            return Err("可视化模式不支持异或 (xor / ^^) 运算符".to_owned());
                        }
                        let sub_comb = if *sub_op == LogicalOp::Or { "or" } else { "and" };
                        let mut sub_rows = Vec::with_capacity(sub_items.len());
                        for sc in sub_items {
                            sub_rows.push(node_as_leaf_row(sc)?);
                        }
                        groups.push(VisualSubGroupJson {
                            combinator: sub_comb,
                            conditions: sub_rows,
                        });
                    }
                    LogicalExpr::Parenthesized(_) => unreachable!(),
                }
            }
            Ok(VisualRuleTreeJson {
                combinator: root_comb,
                conditions,
                groups,
            })
        }
        LogicalExpr::Parenthesized(_) => unreachable!(),
    }
}

fn find_unknown_list_name(expr: &LogicalExpr) -> Option<String> {
    match expr {
        LogicalExpr::Combining { items, .. } => items.iter().find_map(find_unknown_list_name),
        LogicalExpr::Parenthesized(p) => find_unknown_list_name(&p.expr),
        LogicalExpr::Unary { arg, .. } => find_unknown_list_name(arg),
        LogicalExpr::Quantifier { arg, .. } => match &**arg {
            QuantifierArgExpr::Logical(l) => find_unknown_list_name(l),
            QuantifierArgExpr::IndexExpr(_) => None,
        },
        LogicalExpr::Comparison(cmp) => match &cmp.op {
            ComparisonOpExpr::InList { name, .. } => {
                let s = name.as_str();
                if matches!(
                    s,
                    "lan" | "public" | "wan" | "private" | "loopback" | "linklocal" | "link_local" | "multicast"
                ) {
                    None
                } else {
                    Some(s.to_owned())
                }
            }
            _ => None,
        },
    }
}

fn is_port_field(name: &str) -> bool {
    matches!(
        canonical_field_name(name),
        "dst.port" | "src.port" | "tcp.dstport" | "tcp.srcport" | "udp.dstport" | "udp.srcport"
    )
}

fn find_out_of_range_port(expr: &LogicalExpr) -> Option<i64> {
    match expr {
        LogicalExpr::Combining { items, .. } => items.iter().find_map(find_out_of_range_port),
        LogicalExpr::Parenthesized(p) => find_out_of_range_port(&p.expr),
        LogicalExpr::Unary { arg, .. } => find_out_of_range_port(arg),
        LogicalExpr::Quantifier { arg, .. } => match &**arg {
            QuantifierArgExpr::Logical(l) => find_out_of_range_port(l),
            QuantifierArgExpr::IndexExpr(_) => None,
        },
        LogicalExpr::Comparison(cmp) => {
            let IdentifierExpr::Field(f) = &cmp.lhs.identifier else {
                return None;
            };
            if !is_port_field(f.name()) {
                return None;
            }
            match &cmp.op {
                ComparisonOpExpr::Ordering {
                    rhs: ComparisonRhs::Literal(LiteralValue::Int(v)),
                    ..
                } => {
                    if *v < 0 || *v > 65535 {
                        Some(*v)
                    } else {
                        None
                    }
                }
                ComparisonOpExpr::OneOf(LiteralSet::Int(_)) => {
                    let val = serde_json::to_value(cmp).unwrap_or(Value::Null);
                    if let Some(arr) = val.get("rhs").and_then(|r| r.as_array()) {
                        for item in arr {
                            if let Some(obj) = item.as_object() {
                                for key in ["start", "end"] {
                                    if let Some(n) = obj.get(key).and_then(|v| v.as_i64()) {
                                        if n < 0 || n > 65535 {
                                            return Some(n);
                                        }
                                    }
                                }
                            } else if let Some(n) = item.as_i64() {
                                if n < 0 || n > 65535 {
                                    return Some(n);
                                }
                            }
                        }
                    }
                    None
                }
                _ => None,
            }
        }
    }
}

fn validate_internal(source: &str) -> ExprValidationResult {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return ExprValidationResult {
            valid: false,
            error: Some("表达式不能为空".to_owned()),
            error_col: 1,
            error_end_col: 1,
            field_count: 0,
            normalized: String::new(),
            can_represent_in_visual: false,
            visual_reason: None,
            visual_json: None,
        };
    }

    match get_scheme().parse(trimmed) {
        Ok(ast) => {
            if let Some(bad_list) = find_unknown_list_name(ast.expression()) {
                return ExprValidationResult {
                    valid: false,
                    error: Some(format!(
                        "未知 IP 预设列表 \"${bad_list}\"（可用: $lan, $public, $private, $loopback, $linklocal, $multicast）"
                    )),
                    error_col: 1,
                    error_end_col: trimmed.len().max(1) as u32,
                    field_count: 0,
                    normalized: trimmed.to_owned(),
                    can_represent_in_visual: false,
                    visual_reason: None,
                    visual_json: None,
                };
            }
            if let Some(bad_port) = find_out_of_range_port(ast.expression()) {
                return ExprValidationResult {
                    valid: false,
                    error: Some(format!("端口号 {bad_port} 超出有效范围 (0..65535)")),
                    error_col: 1,
                    error_end_col: trimmed.len().max(1) as u32,
                    field_count: 0,
                    normalized: trimmed.to_owned(),
                    can_represent_in_visual: false,
                    visual_reason: None,
                    visual_json: None,
                };
            }
            let field_count = count_predicates(ast.expression());
            let normalized = format_logical_expr(ast.expression(), 0);
            let (can_vis, vis_reason, vis_json) = match ast_to_visual(&ast) {
                Ok(tree) => match serde_json::to_string(&tree) {
                    Ok(json) => (true, None, Some(json)),
                    Err(_) => (false, Some("序列化可视化结构失败".to_owned()), None),
                },
                Err(reason) => (false, Some(reason), None),
            };
            ExprValidationResult {
                valid: true,
                error: None,
                error_col: 0,
                error_end_col: 0,
                field_count,
                normalized,
                can_represent_in_visual: can_vis,
                visual_reason: vis_reason,
                visual_json: vis_json,
            }
        }
        Err(err) => {
            let raw = err.to_string();
            let (msg, col, end_col) = parse_error_details(trimmed, &raw);
            ExprValidationResult {
                valid: false,
                error: Some(msg),
                error_col: col,
                error_end_col: end_col,
                field_count: 0,
                normalized: trimmed.to_owned(),
                can_represent_in_visual: false,
                visual_reason: None,
                visual_json: None,
            }
        }
    }
}

// ============================================================================
// Comprehensive Unit Tests for Official Wirefilter Integration
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_conn() -> EvalConnectionInput {
        EvalConnectionInput {
            app_name: "chrome.exe".to_owned(),
            exe_path: r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_owned(),
            pid: 4242,
            parent_app_name: Some("explorer.exe".to_owned()),
            protocol: "TCP".to_owned(),
            local_addr: "192.168.1.50".to_owned(),
            local_port: 54321,
            remote_addr: "104.16.123.45".to_owned(),
            remote_port: 443,
            remote_domain: Some("cdn.cloudflare.com".to_owned()),
            is_lan: false,
            is_dns: false,
            direction: "outbound".to_owned(),
            pkt_len: 1380,
        }
    }

    fn eval(expr: &str, conn: &EvalConnectionInput) -> bool {
        ExprEngine::eval_connection(expr.to_owned(), conn.clone())
    }

    #[test]
    fn official_wirefilter_operators_and_precedence() {
        let conn = sample_conn();
        assert!(eval(r#"app == "chrome.exe" and (dst.port == 80 or dst.port == 443)"#, &conn));
        assert!(eval(r#"app == "other.exe" && dst.port == 80 || dst.port == 443"#, &conn));
        assert!(eval(r#"not (app == "other.exe") and dst.port == 443"#, &conn));
        assert!(eval(r#"dst.port == 443 xor dst.port == 80"#, &conn));
        assert!(!eval(r#"dst.port == 443 xor outbound"#, &conn));
        assert!(eval(r#"dst.port in {80 443 8000..9000}"#, &conn));
        assert!(eval(r#"not (dst.port in {21 22 25})"#, &conn));
        assert!(!eval(r#"not (dst.port in {80 443})"#, &conn));
    }

    #[test]
    fn src_dst_and_protocol_scoped_ports_with_nil_semantics() {
        let mut conn = sample_conn();
        assert!(eval("src.port == 54321", &conn));
        assert!(eval("src.port > 50000 and src.port <= 65535", &conn));
        assert!(eval("tcp.srcport == 54321 and tcp.dstport == 443", &conn));
        // On TCP connection, udp.dstport is nil so both == and != return false
        assert!(!eval("udp.dstport == 443", &conn));
        assert!(!eval("udp.dstport != 443", &conn));

        conn.protocol = "UDP".to_owned();
        conn.remote_port = 3478;
        assert!(eval("udp.dstport == 3478 and udp", &conn));
        assert!(!eval("tcp.dstport == 3478", &conn));
        assert!(!eval("tcp.dstport != 3478", &conn));
    }

    #[test]
    fn ip_cidr_ipv6_and_named_lists() {
        let mut conn = sample_conn();
        assert!(eval("dst.ip in {104.16.0.0/12 1.1.1.1}", &conn));
        assert!(eval("dst.ip in $public and src.ip in $lan", &conn));
        assert!(eval("not (dst.ip in $lan)", &conn));
        assert!(eval("src.ip in $private", &conn));
        assert!(eval("ip.version == 4 and ipv4 and not ipv6", &conn));

        conn.remote_addr = "2606:4700:4700::1111".to_owned();
        assert!(eval("dst.ip in {2606:4700::/32}", &conn));
        assert!(eval("dst.ip in $public and ipv6 and ip.version == 6", &conn));
    }

    #[test]
    fn wildcard_regex_functions_raw_paths_and_process_tree() {
        let conn = sample_conn();
        assert!(eval(r##"proc.path == r#"C:\Program Files\Google\Chrome\Application\chrome.exe"#"##, &conn));
        assert!(eval(r##"starts_with(proc.path, r#"C:\Program Files"#)"##, &conn));
        assert!(eval(r#"starts_with(proc.path, "c:/program files/google")"#, &conn));
        assert!(eval(r#"ends_with(proc.path, "Chrome.exe")"#, &conn));
        assert!(eval(r#"dst.domain wildcard "*.cloudflare.com""#, &conn));
        assert!(eval(r#"dst.domain matches "^cdn\.(cloudflare|fastly)\.com$""#, &conn));
        assert!(eval(r#"dst.domain contains "cloudflare""#, &conn));
        assert!(eval(r#"lower(app) == "chrome.exe" and len(app) == 10"#, &conn));
        assert!(eval(r#"cidr(dst.ip, 16, 64) == 104.16.0.0"#, &conn));
        assert!(eval(r#"any(proc.tree[*] == "explorer.exe")"#, &conn));
        assert!(eval(r#"any(proc.tree[*] == "chrome.exe")"#, &conn));
        assert!(eval(r#"in_tree(proc.tree, "EXPLORER.EXE")"#, &conn));
        assert!(!eval(r#"in_tree(proc.tree, "firefox.exe")"#, &conn));
    }

    #[test]
    fn wireshark_aliases_and_packet_attributes() {
        let conn = sample_conn();
        assert!(eval(r#"ip.dst in {104.16.0.0/12} and ip.src == 192.168.1.50"#, &conn));
        assert!(eval(r#"http.host wildcard "*.cloudflare.com""#, &conn));
        assert!(eval(r#"tls.handshake.extensions_server_name == "cdn.cloudflare.com""#, &conn));
        assert!(eval("frame.len > 1000 and pkt.len <= 1500 and tcp.flags.ack and not tcp.flags.reset", &conn));
    }

    #[test]
    fn strict_validation_typo_hints_and_no_panic_fuzz() {
        let empty = validate_internal("");
        assert!(!empty.valid);

        let typo = validate_internal("dst.prot == 443");
        assert!(!typo.valid);
        assert!(typo.error.as_deref().unwrap_or("").contains("dst.port"));

        let unknown_list = validate_internal("dst.ip in $unknown_list");
        assert!(!unknown_list.valid);
        assert!(unknown_list.error.as_deref().unwrap_or("").contains("$lan"));

        for bad in [
            "app == \"unclosed",
            "(dst.port == 443",
            "dst.port == 443)",
            "dst.port in {80 443",
            "dst.port in 5000..1000",
            "dst.ip in {999.999.1.1/99}",
            "dst.domain matches \"[bad\"",
            "dst.port == 99999",
            "dst.port in {80 70000}",
            "dst.port == \"abc\"",
            "app == 443",
            "&&& ||| ((( ))) $$$ r###",
        ] {
            let r = validate_internal(bad);
            assert!(!r.valid, "expected invalid for: {bad}");
        }
    }

    #[test]
    fn format_and_visual_round_trip_equivalence() {
        let conn = sample_conn();
        let cases = [
            r#"app == "chrome.exe" && (dst.port == 80 || dst.port == 443)"#,
            r#"dst.port in {80 443 8000..9000} and not dst.ip in $lan"#,
            r##"not (dst.ip in $lan) and starts_with(proc.path, r#"C:\Program Files"#)"##,
            r#"any(proc.tree[*] == "explorer.exe") and dst.domain wildcard "*.cloudflare.com""#,
            r#"dst.ip in {104.16.0.0/12 1.1.1.1} and dst.port != 22"#,
            r#"outbound and tcp and pkt.len > 1000"#,
        ];
        for expr in cases {
            let v = validate_internal(expr);
            assert!(v.valid, "failed '{expr}': {:?}", v.error);
            assert!(v.can_represent_in_visual, "expected visual for '{expr}': {:?}", v.visual_reason);

            let orig = eval(expr, &conn);
            let reformatted = eval(&v.normalized, &conn);
            assert_eq!(orig, reformatted, "format mismatch for '{expr}' -> '{}'", v.normalized);
        }

        // Complex 3-level nesting & xor: valid Wirefilter, safely preserved in code mode
        let deep = validate_internal(r#"outbound and (tcp or (dst.port == 443 and (src.port > 1000 or is_lan)))"#);
        assert!(deep.valid);
        assert!(!deep.can_represent_in_visual);
        assert!(deep.visual_reason.is_some());

        let xor_res = validate_internal("outbound xor tcp");
        assert!(xor_res.valid);
        assert!(!xor_res.can_represent_in_visual);
    }

    #[test]
    fn eval_batch_matches_single_and_cache_eviction() {
        let c1 = sample_conn();
        let mut c2 = sample_conn();
        c2.app_name = "firefox.exe".to_owned();
        c2.remote_port = 8080;

        let batch = ExprEngine::eval_batch(
            r#"app == "chrome.exe" and dst.port in {80 443}"#.to_owned(),
            vec![c1.clone(), c2.clone()],
        );
        assert_eq!(batch, vec![true, false]);

        // Exceed MAX_CACHE_ENTRIES (256) safely
        for port in 1000..1300 {
            assert_eq!(
                ExprEngine::eval_connection(format!("dst.port == {port}"), c1.clone()),
                false
            );
        }
    }

    #[test]
    #[ignore = "Manual Wirefilter rule engine throughput benchmark"]
    fn perf_benchmark_wirefilter_throughput() {
        use std::time::Instant;

        let rules = [
            r#"dst.port == 443 and not dst.ip in $lan"#,
            r#"app == "chrome.exe" and tcp and dst.port in {80 443 8000..9000}"#,
            r#"any(proc.tree[*] == "explorer.exe") and dst.domain wildcard "*.cloudflare.com""#,
            r#"not dst.ip in $lan and dst.ip in {104.16.0.0/12 1.1.1.0/24 8.8.8.0/24}"#,
            r##"starts_with(proc.path, r#"C:\Program Files"#) and outbound"##,
            r#"dst.port >= 10000 and dst.port <= 65000 and pkt.len > 64"#,
            r#"app matches "^(chrome|msedge|firefox)\\.exe$" and not is_lan"#,
            r#"udp and (dst.port == 3478 or dst.port in {27000..27100})"#,
            r#"proc.parent == "explorer.exe" and src.port > 1024"#,
            r#"dst.domain contains "google" or dst.domain ends_with ".googleapis.com""#,
            r#"app != "system" and dst.ip in $public and dst.port != 22"#,
            r#"tcp.dstport in {80 443 8080 8443} and len(app) > 3"#,
            r#"cidr(dst.ip, 24) == 104.16.123.0/24 or dst.port == 53"#,
            r#"outbound and tcp and pkt.len >= 512 and pkt.len <= 1500"#,
            r#"app wildcard "steam*" or app wildcard "*aria2*""#,
            r#"not (dst.ip in $private) and not is_dns"#,
            r#"src.port in {50000..65535} and dst.port == 443"#,
            r#"lower(app) == "chrome.exe" and pid > 100"#,
            r#"proc.path contains "Application" and not dst.ip in $loopback"#,
            r#"dst.domain == "dash.cloudflare.com" and tcp"#,
        ];

        let mut conns = Vec::with_capacity(200);
        for i in 0..200u32 {
            let mut c = sample_conn();
            c.pid = 1000 + i;
            c.app_name = match i % 4 {
                0 => "chrome.exe".to_owned(),
                1 => "firefox.exe".to_owned(),
                2 => "steam.exe".to_owned(),
                _ => "curl.exe".to_owned(),
            };
            c.remote_port = if i % 2 == 0 { 443 } else { 8080 };
            c.local_port = 50000 + i;
            conns.push(c);
        }

        // Warm compile cache
        for expr in rules {
            let _ = ExprEngine::eval_connection(expr.to_owned(), conns[0].clone());
        }

        // Single-eval throughput: 20 rules * 5000 conns = 100,000 evals
        let mut hits_single = 0usize;
        let t_single = Instant::now();
        for iter in 0..5_000usize {
            let c = &conns[iter % conns.len()];
            for expr in rules {
                if eval(expr, c) {
                    hits_single += 1;
                }
            }
        }
        let dt_single_ms = t_single.elapsed().as_secs_f64() * 1000.0;
        let evals_single = 5_000.0 * 20.0;
        let us_single = (dt_single_ms * 1000.0) / evals_single;
        let pps_single = evals_single / (dt_single_ms / 1000.0);

        // Batch-eval throughput (native eval_batch): 25 batches * 20 rules * 200 conns = 100,000 evals
        let mut hits_batch = 0usize;
        let t_batch = Instant::now();
        for _ in 0..25 {
            for expr in rules {
                let res = ExprEngine::eval_batch(expr.to_owned(), conns.clone());
                hits_batch += res.into_iter().filter(|&b| b).count();
            }
        }
        let dt_batch_ms = t_batch.elapsed().as_secs_f64() * 1000.0;
        let evals_batch = 25.0 * 20.0 * 200.0;
        let us_batch = (dt_batch_ms * 1000.0) / evals_batch;
        let pps_batch = evals_batch / (dt_batch_ms / 1000.0);

        assert_eq!(hits_single, hits_batch);
        println!(
            "[RUST_BENCH] wirefilter_single evals=100000 total={:.2}ms per_eval={:.3}us throughput={:.0} evals/s hits={hits_single}",
            dt_single_ms, us_single, pps_single
        );
        println!(
            "[RUST_BENCH] wirefilter_batch evals=100000 total={:.2}ms per_eval={:.3}us throughput={:.0} evals/s hits={hits_batch}",
            dt_batch_ms, us_batch, pps_batch
        );
    }
}
