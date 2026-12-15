//! Token-bucket rate pacing, Gilbert-Elliott burst loss, and policy compilation/evaluation.

use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use wirefilter::{ExecutionContext, Filter, Scheme, TypedArray};

use crate::packet::{ParsedPacket, TransportProto};
use crate::policy::{
    BlockDirection, BurstLossSnapshot, ChildBucketMode, DirectionalPipeSnapshot,
    EnginePolicySnapshot, FilterRuleSnapshot, GroupBandwidthMode, ImpairmentDirection, PipeAction,
    PipeBindingSnapshot, PipeChannelSnapshot, PipeGroupSnapshot, RuleConflictMode,
};
use crate::wirefilter_schema::get_scheme;

#[derive(Debug, Clone)]
pub struct ProcessMeta {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
    pub name_lower: String,
    pub exe_path: String,
    pub exe_path_lower: String,
    pub parent_name: Option<String>,
    /// Precomputed ancestor chain `[self_name, parent_name, ...]` for fast `proc.tree` matching.
    pub ancestors_lower: Vec<String>,
}

/// Fast non-crypto PRNG seeded from `getrandom` for loss/jitter/duplication/out-of-order.
#[derive(Debug)]
pub struct FastRng {
    state: u64,
}

impl Default for FastRng {
    fn default() -> Self {
        let mut seed_bytes = [0u8; 8];
        let _ = getrandom::fill(&mut seed_bytes);
        let s = u64::from_le_bytes(seed_bytes);
        Self {
            state: if s == 0 { 0x9E37_79B9_7F4A_7C15 } else { s },
        }
    }
}

impl FastRng {
    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    #[inline]
    pub fn next_unit_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    pub fn chance_pct(&mut self, pct: f64) -> bool {
        if pct <= 0.0 {
            return false;
        }
        if pct >= 100.0 {
            return true;
        }
        self.next_unit_f64() * 100.0 < pct
    }
}

/// Virtual-clock token bucket supporting tail-drop queue limits and burst pacing.
#[derive(Debug, Clone)]
pub struct TokenBucket {
    pub rate_bytes_per_sec: f64,
    pub buffer_bytes: u64,
    pub next_send_at: Instant,
}

impl TokenBucket {
    pub fn new(rate_bytes_per_sec: f64, buffer_bytes: u64, now: Instant) -> Self {
        Self {
            rate_bytes_per_sec: rate_bytes_per_sec.max(1.0),
            buffer_bytes: buffer_bytes.max(1500),
            next_send_at: now,
        }
    }

    pub fn update_spec(&mut self, rate_bytes_per_sec: f64, buffer_bytes: u64) {
        self.rate_bytes_per_sec = rate_bytes_per_sec.max(1.0);
        self.buffer_bytes = buffer_bytes.max(1500);
    }

    /// Checks whether a packet fits in `buffer_bytes` without committing tokens yet.
    pub fn queued_bytes_at(&self, now: Instant) -> u64 {
        if self.next_send_at <= now {
            0
        } else {
            let secs = self.next_send_at.duration_since(now).as_secs_f64();
            (secs * self.rate_bytes_per_sec) as u64
        }
    }

    pub fn can_accept(&self, pkt_bytes: u32, now: Instant) -> bool {
        self.queued_bytes_at(now) + (pkt_bytes as u64) <= self.buffer_bytes
    }

    /// Reserves pacing slot and returns the scheduled release time.
    pub fn reserve(&mut self, pkt_bytes: u32, now: Instant) -> Instant {
        // Allow at most 15ms micro-burst from idle so first packet sends cleanly.
        let min_cursor = now
            .checked_sub(Duration::from_millis(15))
            .unwrap_or(now);
        let base = if self.next_send_at < min_cursor {
            min_cursor
        } else {
            self.next_send_at
        };
        let tx_dur = Duration::from_secs_f64((pkt_bytes as f64) / self.rate_bytes_per_sec);
        let release = base + tx_dur;
        self.next_send_at = release;
        release.max(now)
    }
}

/// Stateful uniform + Gilbert-Elliott 2-state burst loss + periodic stall simulator.
#[derive(Debug, Clone)]
pub struct BurstLossState {
    pub in_burst: bool,
    pub epoch: Instant,
}

impl BurstLossState {
    pub fn new(now: Instant) -> Self {
        Self {
            in_burst: false,
            epoch: now,
        }
    }

    pub fn should_drop(
        &mut self,
        uniform_loss_pct: f64,
        burst: &BurstLossSnapshot,
        now: Instant,
        rng: &mut FastRng,
    ) -> bool {
        if rng.chance_pct(uniform_loss_pct) {
            return true;
        }
        if !burst.enabled {
            return false;
        }
        if burst.periodic_stall_every_ms > 0 && burst.periodic_stall_dur_ms > 0 {
            let elapsed_ms = now.duration_since(self.epoch).as_millis() as u64;
            let period = burst.periodic_stall_every_ms as u64;
            let phase = elapsed_ms % period;
            if phase < burst.periodic_stall_dur_ms as u64 {
                return true;
            }
        }
        self.in_burst = if self.in_burst {
            rng.chance_pct(burst.stay_burst_pct)
        } else {
            rng.chance_pct(burst.enter_burst_pct)
        };
        if self.in_burst {
            return rng.chance_pct(burst.burst_loss_pct);
        }
        false
    }
}

#[derive(Debug)]
pub struct ShaperMutableState {
    pub buckets: HashMap<String, TokenBucket>,
    pub loss_states: HashMap<String, BurstLossState>,
    pub rng: FastRng,
    /// Per-flow monotonic release floor to prevent unintended out-of-order jitter.
    pub flow_last_release: HashMap<u64, Instant>,
}

impl Default for ShaperMutableState {
    fn default() -> Self {
        Self {
            buckets: HashMap::new(),
            loss_states: HashMap::new(),
            rng: FastRng::default(),
            flow_last_release: HashMap::new(),
        }
    }
}

pub struct CompiledFilterRule {
    pub id: String,
    pub filter: Filter,
    pub conflict_mode: RuleConflictMode,
    pub expires_at: Option<u64>,
    pub pipe: DirectionalPipeSnapshot,
}

#[derive(Clone)]
pub struct WildcardMatcher {
    parts: Vec<String>,
    anchored_start: bool,
    anchored_end: bool,
}

impl WildcardMatcher {
    pub fn new(pattern: &str) -> Self {
        let low = pattern.replace('\\', "/").to_ascii_lowercase();
        let anchored_start = !low.starts_with('*');
        let anchored_end = !low.ends_with('*');
        let parts = low
            .split('*')
            .filter(|p| !p.is_empty())
            .map(ToOwned::to_owned)
            .collect();
        Self {
            parts,
            anchored_start,
            anchored_end,
        }
    }

    pub fn matches(&self, candidate: &str) -> bool {
        if self.parts.is_empty() {
            return true;
        }
        let low = candidate.replace('\\', "/").to_ascii_lowercase();
        let mut slice = low.as_str();
        for (idx, part) in self.parts.iter().enumerate() {
            if idx == 0 && self.anchored_start {
                if !slice.starts_with(part.as_str()) {
                    return false;
                }
                slice = &slice[part.len()..];
            } else if let Some(pos) = slice.find(part.as_str()) {
                slice = &slice[pos + part.len()..];
            } else {
                return false;
            }
        }
        if self.anchored_end && !self.parts.is_empty() {
            let last = self.parts.last().unwrap();
            low.ends_with(last.as_str())
        } else {
            true
        }
    }
}

pub struct CompiledAppRule {
    pub id: String,
    pub name_lower: String,
    pub exe_path_lower: String,
    pub is_wildcard: bool,
    pub wildcard: Option<WildcardMatcher>,
    pub expires_at: Option<u64>,
    pub include_children: bool,
    pub child_bucket_mode: ChildBucketMode,
    pub pipe_group_id: Option<String>,
    pub follow_group: bool,
    pub own_pipe: Option<DirectionalPipeSnapshot>,
}

pub struct CompiledPolicy {
    pub engine_running: bool,
    pub global_bypass: bool,
    pub global_expires_at: Option<u64>,
    pub bypass_lan: bool,
    pub bypass_loopback: bool,
    pub bypass_dns: bool,
    pub block_quic_udp443: bool,
    pub max_queue_bytes: u64,
    pub pipes: HashMap<String, PipeGroupSnapshot>,
    pub rules: Vec<CompiledFilterRule>,
    pub apps: Vec<CompiledAppRule>,
}

fn resolve_binding(
    binding: &PipeBindingSnapshot,
    pipes: &HashMap<String, PipeGroupSnapshot>,
) -> Option<DirectionalPipeSnapshot> {
    match binding {
        PipeBindingSnapshot::FollowPipeGroup => None,
        PipeBindingSnapshot::PipeRef { pipe_id } => pipes
            .get(pipe_id)
            .filter(|g| g.enabled)
            .map(|g| g.pipe.clone()),
        PipeBindingSnapshot::Custom { pipe } => Some(pipe.clone()),
    }
}

impl CompiledPolicy {
    pub fn compile(snapshot: &EnginePolicySnapshot) -> Self {
        let pipes: HashMap<String, PipeGroupSnapshot> = snapshot
            .pipes
            .iter()
            .cloned()
            .map(|p| (p.id.clone(), p))
            .collect();

        let scheme = get_scheme();
        let mut sorted_rules: Vec<&FilterRuleSnapshot> =
            snapshot.rules.iter().filter(|r| r.enabled).collect();
        sorted_rules.sort_by_key(|r| r.priority);

        let mut compiled_rules = Vec::new();
        for rule in sorted_rules {
            let trimmed = rule.expression.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Some(pipe) = resolve_binding(&rule.binding, &pipes) else {
                continue;
            };
            if let Ok(ast) = scheme.parse(trimmed) {
                let filter = ast.compile();
                compiled_rules.push(CompiledFilterRule {
                    id: rule.id.clone(),
                    filter,
                    conflict_mode: rule.conflict_mode,
                    expires_at: rule.expires_at,
                    pipe,
                });
            }
        }

        let mut compiled_apps = Vec::new();
        for app in snapshot.apps.iter().filter(|a| a.enabled) {
            let follow_group = matches!(app.binding, PipeBindingSnapshot::FollowPipeGroup);
            let own_pipe = if follow_group {
                None
            } else {
                resolve_binding(&app.binding, &pipes)
            };
            let wildcard = if app.is_wildcard {
                Some(WildcardMatcher::new(&app.exe_path))
            } else {
                None
            };
            compiled_apps.push(CompiledAppRule {
                id: app.id.clone(),
                name_lower: app.name.to_ascii_lowercase(),
                exe_path_lower: app.exe_path.replace('\\', "/").to_ascii_lowercase(),
                is_wildcard: app.is_wildcard,
                wildcard,
                expires_at: app.expires_at,
                include_children: app.include_children,
                child_bucket_mode: app.child_bucket_mode,
                pipe_group_id: app.pipe_group_id.clone(),
                follow_group,
                own_pipe,
            });
        }

        Self {
            engine_running: snapshot.engine_running,
            global_bypass: snapshot.global_bypass,
            global_expires_at: snapshot.global_expires_at,
            bypass_lan: snapshot.preferences.bypass_lan,
            bypass_loopback: snapshot.preferences.bypass_loopback,
            bypass_dns: snapshot.preferences.bypass_dns,
            block_quic_udp443: snapshot.block_quic_udp443,
            max_queue_bytes: (snapshot.preferences.max_queue_mb.clamp(16, 512) as u64) * 1024 * 1024,
            pipes,
            rules: compiled_rules,
            apps: compiled_apps,
        }
    }

    pub fn has_shaping_rules(&self, now_ms: u64) -> bool {
        if !self.engine_running || self.global_bypass {
            return false;
        }
        if let Some(exp) = self.global_expires_at {
            if now_ms >= exp {
                return false;
            }
        }
        !self.rules.is_empty() || !self.apps.is_empty()
    }

    pub fn has_active_enforcement(&self, now_ms: u64) -> bool {
        self.block_quic_udp443 || self.has_shaping_rules(now_ms)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum PacketVerdict {
    Bypass,
    Block,
    Drop,
    Deliver {
        release_at: Instant,
        delayed: bool,
        duplicate: bool,
    },
}

struct ActivePipeItem<'a> {
    bucket_key: String,
    loss_key: String,
    pipe: &'a DirectionalPipeSnapshot,
    cap_only: bool,
}

fn channel_for_dir<'a>(pipe: &'a DirectionalPipeSnapshot, outbound: bool) -> &'a PipeChannelSnapshot {
    if outbound { &pipe.outbound } else { &pipe.inbound }
}

fn direction_impairment_active(imp: ImpairmentDirection, outbound: bool) -> bool {
    match imp {
        ImpairmentDirection::Both => true,
        ImpairmentDirection::Outbound => outbound,
        ImpairmentDirection::Inbound => !outbound,
    }
}

fn direction_block_active(blk: BlockDirection, outbound: bool) -> bool {
    match blk {
        BlockDirection::Both => true,
        BlockDirection::Outbound => outbound,
        BlockDirection::Inbound => !outbound,
    }
}

pub fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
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

fn eval_wirefilter_rule(
    rule: &CompiledFilterRule,
    pkt: &ParsedPacket,
    proc_meta: Option<&ProcessMeta>,
    remote_domain: Option<&str>,
) -> bool {
    let scheme = get_scheme();
    let mut ctx = ExecutionContext::new(scheme);

    let app_lower = proc_meta.map(|m| m.name_lower.as_str()).unwrap_or("");
    let exe_path = proc_meta.map(|m| m.exe_path.as_str()).unwrap_or("");
    let pid_i64 = proc_meta.map(|m| m.pid as i64).unwrap_or(0);

    set_str_aliases(&mut ctx, scheme, &["app", "proc.name", "process.name"], app_lower);
    set_str_aliases(&mut ctx, scheme, &["proc.path", "app.path", "process.path"], exe_path);

    for n in ["proc.tree", "app.tree", "process.tree"] {
        if let Ok(f) = scheme.get_field(n) {
            let mut tree: TypedArray<'_, String> = TypedArray::new();
            if let Some(meta) = proc_meta {
                for anc in &meta.ancestors_lower {
                    tree.push(anc.clone());
                }
            }
            let _ = ctx.set_field_value(f, tree);
        }
    }

    if let Some(parent) = proc_meta.and_then(|m| m.parent_name.as_deref()) {
        set_str_aliases(
            &mut ctx,
            scheme,
            &["proc.parent", "parent.app", "app.parent"],
            &parent.to_ascii_lowercase(),
        );
    }
    set_int_aliases(&mut ctx, scheme, &["pid", "proc.pid"], pid_i64);

    set_ip_aliases(&mut ctx, scheme, &["dst.ip", "ip.dst", "ipv6.dst", "remote.ip"], pkt.remote_ip);
    set_ip_aliases(&mut ctx, scheme, &["src.ip", "ip.src", "ipv6.src", "local.ip"], pkt.local_ip);
    if let Some(dom) = remote_domain {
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
            &dom.to_ascii_lowercase(),
        );
    }

    let ip_ver = pkt.ip_version as i64;
    set_int_aliases(&mut ctx, scheme, &["ip.version", "ip.ver"], ip_ver);

    set_int_aliases(&mut ctx, scheme, &["dst.port", "remote.port"], pkt.remote_port as i64);
    set_int_aliases(&mut ctx, scheme, &["src.port", "local.port"], pkt.local_port as i64);
    match pkt.proto {
        crate::packet::TransportProto::Tcp => {
            set_int_aliases(&mut ctx, scheme, &["tcp.dstport"], pkt.remote_port as i64);
            set_int_aliases(&mut ctx, scheme, &["tcp.srcport"], pkt.local_port as i64);
        }
        crate::packet::TransportProto::Udp => {
            set_int_aliases(&mut ctx, scheme, &["udp.dstport"], pkt.remote_port as i64);
            set_int_aliases(&mut ctx, scheme, &["udp.srcport"], pkt.local_port as i64);
        }
        _ => {}
    }

    let proto_lower = pkt.proto.as_str().to_ascii_lowercase();
    set_str_aliases(&mut ctx, scheme, &["proto", "protocol", "ip.proto"], &proto_lower);
    let dir_s = if pkt.outbound { "outbound" } else { "inbound" };
    set_str_aliases(&mut ctx, scheme, &["dir", "direction"], dir_s);

    set_int_aliases(&mut ctx, scheme, &["pkt.len", "frame.len", "ip.len", "packet.len"], pkt.pkt_len as i64);

    set_bool_aliases(&mut ctx, scheme, &["outbound"], pkt.outbound);
    set_bool_aliases(&mut ctx, scheme, &["inbound"], !pkt.outbound);
    set_bool_aliases(&mut ctx, scheme, &["tcp"], matches!(pkt.proto, crate::packet::TransportProto::Tcp));
    set_bool_aliases(&mut ctx, scheme, &["udp"], matches!(pkt.proto, crate::packet::TransportProto::Udp));
    set_bool_aliases(
        &mut ctx,
        scheme,
        &["icmp"],
        matches!(
            pkt.proto,
            crate::packet::TransportProto::Icmp | crate::packet::TransportProto::IcmpV6
        ),
    );
    set_bool_aliases(&mut ctx, scheme, &["ipv4", "ip4"], pkt.ip_version == 4);
    set_bool_aliases(&mut ctx, scheme, &["ipv6", "ip6"], pkt.ip_version == 6);
    set_bool_aliases(&mut ctx, scheme, &["is_lan", "dst.is_lan", "lan"], pkt.is_remote_lan);
    set_bool_aliases(&mut ctx, scheme, &["src.is_lan"], pkt.is_src_lan);
    set_bool_aliases(&mut ctx, scheme, &["is_dns", "dns"], pkt.is_dns);

    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.syn", "tcp.syn"], pkt.tcp_flags.syn);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.ack", "tcp.ack"], pkt.tcp_flags.ack);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.rst", "tcp.flags.reset", "tcp.rst"], pkt.tcp_flags.rst);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.fin", "tcp.fin"], pkt.tcp_flags.fin);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.psh", "tcp.flags.push", "tcp.psh"], pkt.tcp_flags.psh);
    set_bool_aliases(&mut ctx, scheme, &["tcp.flags.urg", "tcp.urg"], pkt.tcp_flags.urg);

    rule.filter.execute(&ctx).unwrap_or(false)
}

fn match_app_rule<'a>(app: &'a CompiledAppRule, proc_meta: &ProcessMeta) -> bool {
    if let Some(ref wc) = app.wildcard {
        return wc.matches(&proc_meta.exe_path) || wc.matches(&proc_meta.name);
    }
    let has_slash = app.exe_path_lower.contains('/');
    if has_slash && proc_meta.exe_path_lower.contains('/') {
        if proc_meta.exe_path_lower == app.exe_path_lower {
            return true;
        }
    } else if proc_meta.name_lower == app.name_lower {
        return true;
    }
    if app.include_children {
        return proc_meta
            .ancestors_lower
            .iter()
            .skip(1)
            .any(|anc| anc == &app.name_lower);
    }
    false
}

/// Evaluates a packet against compiled rules/apps/pipes + token buckets & loss state.
pub fn evaluate_packet(
    policy: &CompiledPolicy,
    state: &mut ShaperMutableState,
    pkt: &ParsedPacket,
    proc_meta: Option<&ProcessMeta>,
    remote_domain: Option<&str>,
    now: Instant,
    now_ms: u64,
) -> PacketVerdict {
    // Capture-mode QUIC downgrade helper: drop outbound UDP:443 even if Shaping rules are empty/paused
    if policy.block_quic_udp443
        && pkt.proto == TransportProto::Udp
        && pkt.outbound
        && pkt.dst_port == 443
        && !pkt.is_loopback
    {
        return PacketVerdict::Block;
    }

    if !policy.engine_running || policy.global_bypass {
        return PacketVerdict::Bypass;
    }
    if let Some(exp) = policy.global_expires_at {
        if now_ms >= exp {
            return PacketVerdict::Bypass;
        }
    }
    if policy.bypass_loopback && pkt.is_loopback {
        return PacketVerdict::Bypass;
    }
    if policy.bypass_lan && pkt.is_remote_lan && !pkt.is_loopback {
        return PacketVerdict::Bypass;
    }
    if policy.bypass_dns && pkt.is_dns {
        return PacketVerdict::Bypass;
    }

    let dir_tag = if pkt.outbound { "out" } else { "in" };
    let mut active: Vec<ActivePipeItem<'_>> = Vec::with_capacity(3);
    let mut stop_lower = false;

    for rule in &policy.rules {
        if let Some(exp) = rule.expires_at {
            if now_ms >= exp {
                continue;
            }
        }
        if eval_wirefilter_rule(rule, pkt, proc_meta, remote_domain) {
            active.push(ActivePipeItem {
                bucket_key: format!("rule:{}:{dir_tag}", rule.id),
                loss_key: format!("rule:{}:{dir_tag}", rule.id),
                pipe: &rule.pipe,
                cap_only: false,
            });
            if rule.conflict_mode == RuleConflictMode::Override {
                stop_lower = true;
                break;
            }
        }
    }

    if !stop_lower {
        if let Some(meta) = proc_meta {
            for app in &policy.apps {
                if let Some(exp) = app.expires_at {
                    if now_ms >= exp {
                        continue;
                    }
                }
                if !match_app_rule(app, meta) {
                    continue;
                }
                let assigned_group = app
                    .pipe_group_id
                    .as_deref()
                    .and_then(|gid| policy.pipes.get(gid))
                    .filter(|g| g.enabled && g.expires_at.map(|e| now_ms < e).unwrap_or(true));

                let member_suffix = if app.child_bucket_mode == ChildBucketMode::PerProcess {
                    format!("pid:{}", meta.pid)
                } else {
                    "shared".to_owned()
                };

                if app.follow_group {
                    if let Some(grp) = assigned_group {
                        let g_key = if grp.bandwidth_mode == GroupBandwidthMode::Shared {
                            format!("grp:{}:{dir_tag}", grp.id)
                        } else {
                            format!("grp:{}:app:{}:{}:{dir_tag}", grp.id, app.id, member_suffix)
                        };
                        active.push(ActivePipeItem {
                            bucket_key: g_key,
                            loss_key: format!("grp:{}:app:{}:{dir_tag}", grp.id, app.id),
                            pipe: &grp.pipe,
                            cap_only: false,
                        });
                    }
                } else if let Some(ref own_pipe) = app.own_pipe {
                    active.push(ActivePipeItem {
                        bucket_key: format!("app:{}:{}:{dir_tag}", app.id, member_suffix),
                        loss_key: format!("app:{}:{dir_tag}", app.id),
                        pipe: own_pipe,
                        cap_only: false,
                    });
                    if let Some(grp) = assigned_group {
                        if grp.bandwidth_mode == GroupBandwidthMode::Shared {
                            active.push(ActivePipeItem {
                                bucket_key: format!("grp:{}:{dir_tag}", grp.id),
                                loss_key: format!("grp:{}:{dir_tag}", grp.id),
                                pipe: &grp.pipe,
                                cap_only: true,
                            });
                        }
                    }
                }
                break;
            }
        }
    }

    if active.is_empty() {
        return PacketVerdict::Bypass;
    }

    // 1. Block check
    for item in &active {
        if !item.cap_only
            && item.pipe.action == PipeAction::Block
            && direction_block_active(item.pipe.block_direction, pkt.outbound)
        {
            return PacketVerdict::Block;
        }
    }

    // 2. Packet loss check (uniform + Gilbert-Elliott burst + periodic stall)
    let ShaperMutableState {
        buckets,
        loss_states,
        rng,
        flow_last_release,
    } = state;

    for item in &active {
        if item.cap_only || !direction_impairment_active(item.pipe.impairment_direction, pkt.outbound)
        {
            continue;
        }
        let ch = channel_for_dir(item.pipe, pkt.outbound);
        let has_loss = ch.loss_pct > 0.0 || ch.burst_loss.enabled;
        if has_loss {
            let ls = loss_states
                .entry(item.loss_key.clone())
                .or_insert_with(|| BurstLossState::new(now));
            if ls.should_drop(ch.loss_pct, &ch.burst_loss, now, rng) {
                return PacketVerdict::Drop;
            }
        }
    }

    // 3. Token-bucket tail-drop pre-check across all active bandwidth buckets
    let mut bucket_targets: Vec<(String, f64, u64)> = Vec::new();
    for item in &active {
        let ch = channel_for_dir(item.pipe, pkt.outbound);
        if let Some(bps) = ch.bandwidth_bps {
            if bps > 0.0 {
                let buf = ch.buffer_bytes.max(1500) as u64;
                let b = buckets
                    .entry(item.bucket_key.clone())
                    .or_insert_with(|| TokenBucket::new(bps, buf, now));
                b.update_spec(bps, buf);
                if !b.can_accept(pkt.pkt_len, now) {
                    return PacketVerdict::Drop;
                }
                bucket_targets.push((item.bucket_key.clone(), bps, buf));
            }
        }
    }

    // 4. Consume tokens & compute rate-paced release timestamp
    let mut release_at = now;
    for (bkey, bps, buf) in bucket_targets {
        let b = buckets
            .entry(bkey)
            .or_insert_with(|| TokenBucket::new(bps, buf, now));
        let rel = b.reserve(pkt.pkt_len, now);
        if rel > release_at {
            release_at = rel;
        }
    }

    // 5. Latency, jitter, duplicate, out-of-order
    let mut total_latency_ms = 0u64;
    let mut total_jitter_ms = 0i64;
    let mut duplicate = false;
    let mut ooo_bypass_order = false;

    for item in &active {
        if item.cap_only || !direction_impairment_active(item.pipe.impairment_direction, pkt.outbound)
        {
            continue;
        }
        let ch = channel_for_dir(item.pipe, pkt.outbound);
        total_latency_ms = total_latency_ms.saturating_add(ch.latency_ms as u64);
        total_jitter_ms = total_jitter_ms.saturating_add(ch.jitter_ms as i64);
        if !duplicate && rng.chance_pct(ch.duplicate_pct) {
            duplicate = true;
        }
        if !ooo_bypass_order && rng.chance_pct(ch.out_of_order_pct) {
            ooo_bypass_order = true;
        }
    }

    let capped_lat_ms = total_latency_ms.min(10_000) as i64;
    let jitter_delta_ms = if total_jitter_ms > 0 {
        let span = total_jitter_ms.min(5_000);
        let r = (rng.next_unit_f64() * 2.0 - 1.0) * (span as f64);
        r.round() as i64
    } else {
        0
    };
    let effective_delay_ms = (capped_lat_ms + jitter_delta_ms).max(0) as u64;
    if effective_delay_ms > 0 {
        release_at += Duration::from_millis(effective_delay_ms);
    }

    // Preserve monotonic per-flow ordering unless out-of-order injection is active
    let flow_hash = flow_hash_key(pkt);
    if !ooo_bypass_order && effective_delay_ms > 0 {
        if let Some(prev_rel) = flow_last_release.get(&flow_hash) {
            if *prev_rel > release_at {
                release_at = *prev_rel;
            }
        }
        if flow_last_release.len() > 8192 {
            flow_last_release.clear();
        }
        flow_last_release.insert(flow_hash, release_at);
    }

    let delayed = release_at > now + Duration::from_micros(500);
    PacketVerdict::Deliver {
        release_at,
        delayed,
        duplicate,
    }
}

#[inline]
fn flow_hash_key(pkt: &ParsedPacket) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    h ^= pkt.proto.proto_num() as u64;
    h = h.wrapping_mul(0x1000_0000_01b3);
    h ^= (pkt.local_port as u64) | ((pkt.remote_port as u64) << 16);
    h = h.wrapping_mul(0x1000_0000_01b3);
    match pkt.remote_ip {
        IpAddr::V4(v4) => {
            h ^= u32::from(v4) as u64;
        }
        IpAddr::V6(v6) => {
            let b = v6.octets();
            h ^= u64::from_le_bytes(b[8..16].try_into().unwrap_or([0; 8]));
        }
    }
    h
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::packet::{TcpFlags, TransportProto};
    use crate::policy::{AppRuleSnapshot, EnginePrefsSnapshot, PipeGroupSnapshot};
    use std::net::Ipv4Addr;

    fn make_test_pkt(port: u16, is_lan: bool, pkt_len: u32) -> ParsedPacket {
        let remote_ip = if is_lan {
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1))
        } else {
            IpAddr::V4(Ipv4Addr::new(104, 16, 123, 45))
        };
        ParsedPacket {
            ip_version: 4,
            src_ip: IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50)),
            dst_ip: remote_ip,
            src_port: 54321,
            dst_port: port,
            local_ip: IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50)),
            remote_ip,
            local_port: 54321,
            remote_port: port,
            proto: TransportProto::Tcp,
            outbound: true,
            pkt_len,
            tcp_flags: TcpFlags {
                ack: true,
                ..Default::default()
            },
            is_dns: port == 53,
            is_remote_lan: is_lan,
            is_src_lan: true,
            is_loopback: crate::packet::is_loopback_ip(remote_ip),
            payload_offset: 40,
        }
    }

    fn make_pipe_snapshot(id: &str, bw_bps: Option<f64>, latency_ms: u32, action: PipeAction) -> PipeGroupSnapshot {
        let mut pipe = DirectionalPipeSnapshot::default();
        pipe.action = action;
        pipe.outbound.bandwidth_bps = bw_bps;
        pipe.outbound.latency_ms = latency_ms;
        pipe.inbound.bandwidth_bps = bw_bps;
        pipe.inbound.latency_ms = latency_ms;
        PipeGroupSnapshot {
            id: id.to_owned(),
            name: id.to_owned(),
            enabled: true,
            bandwidth_mode: GroupBandwidthMode::Shared,
            pipe,
            expires_at: None,
        }
    }

    #[test]
    fn token_bucket_paces_rate_and_tail_drops_above_buffer() {
        let now = Instant::now();
        let mut bucket = TokenBucket::new(100_000.0, 10_000, now); // 100 KB/s, 10 KB buffer
        for _ in 0..7 {
            assert!(bucket.can_accept(1400, now));
            let _ = bucket.reserve(1400, now);
        }
        // Buffer saturated (9800 + 1400 = 11200 > 10000): next packet should be tail-dropped
        assert!(!bucket.can_accept(1400, now));
    }

    #[test]
    fn burst_loss_model_enters_and_drops_periodic_stall() {
        let start = Instant::now();
        let mut st = BurstLossState::new(start);
        let mut rng = FastRng::default();
        let burst = BurstLossSnapshot {
            enabled: true,
            enter_burst_pct: 100.0,
            stay_burst_pct: 100.0,
            burst_loss_pct: 100.0,
            periodic_stall_every_ms: 1000,
            periodic_stall_dur_ms: 200,
        };
        assert!(st.should_drop(0.0, &burst, start + Duration::from_millis(50), &mut rng));
        assert!(st.should_drop(0.0, &burst, start + Duration::from_millis(300), &mut rng));
    }

    #[test]
    fn policy_precedence_failsafe_override_and_app_over_group_with_shared_cap() {
        let mut group_pipe = make_pipe_snapshot("g1", Some(1_000_000.0), 120, PipeAction::Allow);
        group_pipe.bandwidth_mode = GroupBandwidthMode::Shared;

        let mut app_custom_pipe = DirectionalPipeSnapshot::default();
        app_custom_pipe.outbound.bandwidth_bps = Some(2_000_000.0);
        app_custom_pipe.outbound.latency_ms = 20;

        let snapshot = EnginePolicySnapshot {
            engine_running: true,
            global_bypass: false,
            global_expires_at: None,
            block_quic_udp443: false,
            preferences: EnginePrefsSnapshot {
                bypass_lan: true,
                bypass_loopback: true,
                bypass_dns: true,
                max_queue_mb: 64,
            },
            pipes: vec![
                group_pipe,
                make_pipe_snapshot("block", None, 0, PipeAction::Block),
            ],
            apps: vec![AppRuleSnapshot {
                id: "a1".to_owned(),
                name: "chrome.exe".to_owned(),
                exe_path: r"C:\Chrome\chrome.exe".to_owned(),
                is_wildcard: false,
                enabled: true,
                expires_at: None,
                include_children: true,
                child_bucket_mode: ChildBucketMode::SharedWithParent,
                pipe_group_id: Some("g1".to_owned()),
                binding: PipeBindingSnapshot::Custom { pipe: app_custom_pipe },
            }],
            rules: vec![FilterRuleSnapshot {
                id: "r1".to_owned(),
                name: "Block 8443".to_owned(),
                enabled: true,
                priority: 1,
                expires_at: None,
                expression: "dst.port == 8443".to_owned(),
                conflict_mode: RuleConflictMode::Override,
                binding: PipeBindingSnapshot::PipeRef {
                    pipe_id: "block".to_owned(),
                },
            }],
        };

        let policy = CompiledPolicy::compile(&snapshot);
        let mut st = ShaperMutableState::default();
        let now = Instant::now();
        let meta = ProcessMeta {
            pid: 500,
            parent_pid: 1,
            name: "chrome.exe".to_owned(),
            name_lower: "chrome.exe".to_owned(),
            exe_path: r"C:\Chrome\chrome.exe".to_owned(),
            exe_path_lower: "c:/chrome/chrome.exe".to_owned(),
            parent_name: None,
            ancestors_lower: vec!["chrome.exe".to_owned()],
        };

        // 1. Fail-safe LAN bypass
        assert_eq!(
            evaluate_packet(&policy, &mut st, &make_test_pkt(8443, true, 500), Some(&meta), None, now, 1000),
            PacketVerdict::Bypass
        );
        // 2. Fail-safe DNS bypass
        assert_eq!(
            evaluate_packet(&policy, &mut st, &make_test_pkt(53, false, 100), Some(&meta), None, now, 1000),
            PacketVerdict::Bypass
        );
        // 3. Rule override -> Block on 8443
        assert_eq!(
            evaluate_packet(&policy, &mut st, &make_test_pkt(8443, false, 1000), Some(&meta), None, now, 1000),
            PacketVerdict::Block
        );
        // 4. App overrides group's 120ms latency with its own 20ms, while shared group bucket stays created
        match evaluate_packet(&policy, &mut st, &make_test_pkt(443, false, 1000), Some(&meta), None, now, 1000) {
            PacketVerdict::Deliver { release_at, delayed, .. } => {
                assert!(delayed);
                let dt_ms = release_at.duration_since(now).as_millis();
                assert!((18..=26).contains(&dt_ms), "unexpected delay {dt_ms}ms");
                assert!(st.buckets.contains_key("app:a1:shared:out"));
                assert!(st.buckets.contains_key("grp:g1:out"));
            }
            other => panic!("expected Deliver, got {other:?}"),
        }
    }

    #[test]
    fn lan_and_loopback_exemption_controls_work_independently() {
        let now = Instant::now();
        let make_snapshot = |bypass_lan: bool, bypass_loopback: bool| EnginePolicySnapshot {
            engine_running: true,
            global_bypass: false,
            global_expires_at: None,
            block_quic_udp443: false,
            preferences: EnginePrefsSnapshot {
                bypass_lan,
                bypass_loopback,
                bypass_dns: true,
                max_queue_mb: 64,
            },
            pipes: vec![make_pipe_snapshot("g1", None, 40, PipeAction::Allow)],
            apps: Vec::new(),
            rules: vec![FilterRuleSnapshot {
                id: "r1".to_owned(),
                name: "Delay 7777".to_owned(),
                enabled: true,
                priority: 1,
                expires_at: None,
                expression: "dst.port == 7777".to_owned(),
                conflict_mode: RuleConflictMode::Override,
                binding: PipeBindingSnapshot::PipeRef {
                    pipe_id: "g1".to_owned(),
                },
            }],
        };

        let mut lan_pkt = make_test_pkt(7777, true, 500);
        lan_pkt.remote_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50));
        lan_pkt.is_remote_lan = true;
        lan_pkt.is_loopback = false;

        let mut lo_pkt = make_test_pkt(7777, true, 500);
        lo_pkt.remote_ip = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1));
        lo_pkt.is_remote_lan = true;
        lo_pkt.is_loopback = true;

        // Default: bypass_lan = false, bypass_loopback = true
        let p_default = CompiledPolicy::compile(&make_snapshot(false, true));
        let mut st = ShaperMutableState::default();
        assert!(matches!(
            evaluate_packet(&p_default, &mut st, &lan_pkt, None, None, now, 1000),
            PacketVerdict::Deliver { delayed: true, .. }
        ));
        assert_eq!(
            evaluate_packet(&p_default, &mut st, &lo_pkt, None, None, now, 1000),
            PacketVerdict::Bypass
        );

        // Both disabled: LAN and localhost are both shaped
        let p_both = CompiledPolicy::compile(&make_snapshot(false, false));
        assert!(matches!(
            evaluate_packet(&p_both, &mut st, &lan_pkt, None, None, now, 1000),
            PacketVerdict::Deliver { delayed: true, .. }
        ));
        assert!(matches!(
            evaluate_packet(&p_both, &mut st, &lo_pkt, None, None, now, 1000),
            PacketVerdict::Deliver { delayed: true, .. }
        ));

        // LAN bypassed, localhost enabled
        let p_lo_only = CompiledPolicy::compile(&make_snapshot(true, false));
        assert_eq!(
            evaluate_packet(&p_lo_only, &mut st, &lan_pkt, None, None, now, 1000),
            PacketVerdict::Bypass
        );
        assert!(matches!(
            evaluate_packet(&p_lo_only, &mut st, &lo_pkt, None, None, now, 1000),
            PacketVerdict::Deliver { delayed: true, .. }
        ));
    }

    #[test]
    fn block_quic_udp443_only_blocks_outbound_non_loopback_udp_443() {
        let now = Instant::now();
        let make_udp443_snapshot = |block_quic_udp443: bool| EnginePolicySnapshot {
            engine_running: false,
            global_bypass: true,
            global_expires_at: None,
            block_quic_udp443,
            preferences: EnginePrefsSnapshot::default(),
            pipes: Vec::new(),
            apps: Vec::new(),
            rules: Vec::new(),
        };

        let mut udp443_out = make_test_pkt(443, false, 1200);
        udp443_out.proto = TransportProto::Udp;

        let mut tcp443_out = make_test_pkt(443, false, 64);
        tcp443_out.proto = TransportProto::Tcp;

        let mut udp53_out = make_test_pkt(53, false, 80);
        udp53_out.proto = TransportProto::Udp;

        let mut udp443_in = udp443_out.clone();
        udp443_in.outbound = false;

        let mut udp443_loopback = udp443_out.clone();
        udp443_loopback.remote_ip = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1));
        udp443_loopback.is_remote_lan = true;
        udp443_loopback.is_loopback = true;

        let p_off = CompiledPolicy::compile(&make_udp443_snapshot(false));
        let mut st = ShaperMutableState::default();
        assert!(!p_off.has_active_enforcement(1000));
        assert_eq!(
            evaluate_packet(&p_off, &mut st, &udp443_out, None, None, now, 1000),
            PacketVerdict::Bypass
        );

        let p_on = CompiledPolicy::compile(&make_udp443_snapshot(true));
        assert!(!p_on.has_shaping_rules(1000));
        assert!(p_on.has_active_enforcement(1000));
        assert_eq!(
            evaluate_packet(&p_on, &mut st, &udp443_out, None, None, now, 1000),
            PacketVerdict::Block
        );
        assert_eq!(
            evaluate_packet(&p_on, &mut st, &tcp443_out, None, None, now, 1000),
            PacketVerdict::Bypass
        );
        assert_eq!(
            evaluate_packet(&p_on, &mut st, &udp53_out, None, None, now, 1000),
            PacketVerdict::Bypass
        );
        assert_eq!(
            evaluate_packet(&p_on, &mut st, &udp443_in, None, None, now, 1000),
            PacketVerdict::Bypass
        );
        assert_eq!(
            evaluate_packet(&p_on, &mut st, &udp443_loopback, None, None, now, 1000),
            PacketVerdict::Bypass
        );
    }
}
