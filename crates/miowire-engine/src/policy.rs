use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PipeAction {
    Allow,
    Block,
}

impl Default for PipeAction {
    fn default() -> Self {
        Self::Allow
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockDirection {
    Both,
    Outbound,
    Inbound,
}

impl Default for BlockDirection {
    fn default() -> Self {
        Self::Both
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImpairmentDirection {
    Both,
    Inbound,
    Outbound,
}

impl Default for ImpairmentDirection {
    fn default() -> Self {
        Self::Both
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BurstLossSnapshot {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub enter_burst_pct: f64,
    #[serde(default)]
    pub stay_burst_pct: f64,
    #[serde(default)]
    pub burst_loss_pct: f64,
    #[serde(default)]
    pub periodic_stall_every_ms: u32,
    #[serde(default)]
    pub periodic_stall_dur_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipeChannelSnapshot {
    #[serde(default)]
    pub bandwidth_bps: Option<f64>,
    #[serde(default = "default_buffer_bytes")]
    pub buffer_bytes: u32,
    #[serde(default)]
    pub latency_ms: u32,
    #[serde(default)]
    pub jitter_ms: u32,
    #[serde(default)]
    pub loss_pct: f64,
    #[serde(default)]
    pub burst_loss: BurstLossSnapshot,
    #[serde(default)]
    pub out_of_order_pct: f64,
    #[serde(default)]
    pub duplicate_pct: f64,
}

fn default_buffer_bytes() -> u32 {
    150_000
}

impl Default for PipeChannelSnapshot {
    fn default() -> Self {
        Self {
            bandwidth_bps: None,
            buffer_bytes: default_buffer_bytes(),
            latency_ms: 0,
            jitter_ms: 0,
            loss_pct: 0.0,
            burst_loss: BurstLossSnapshot::default(),
            out_of_order_pct: 0.0,
            duplicate_pct: 0.0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectionalPipeSnapshot {
    #[serde(default)]
    pub action: PipeAction,
    #[serde(default)]
    pub block_direction: BlockDirection,
    #[serde(default)]
    pub sync_speed_limits: bool,
    #[serde(default)]
    pub impairment_direction: ImpairmentDirection,
    #[serde(default)]
    pub inbound: PipeChannelSnapshot,
    #[serde(default)]
    pub outbound: PipeChannelSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GroupBandwidthMode {
    PerMember,
    Shared,
}

impl Default for GroupBandwidthMode {
    fn default() -> Self {
        Self::PerMember
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipeGroupSnapshot {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub bandwidth_mode: GroupBandwidthMode,
    #[serde(default)]
    pub pipe: DirectionalPipeSnapshot,
    #[serde(default)]
    pub expires_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PipeBindingSnapshot {
    FollowPipeGroup,
    PipeRef {
        #[serde(rename = "pipeId")]
        pipe_id: String,
    },
    Custom {
        pipe: DirectionalPipeSnapshot,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChildBucketMode {
    SharedWithParent,
    PerProcess,
}

impl Default for ChildBucketMode {
    fn default() -> Self {
        Self::SharedWithParent
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRuleSnapshot {
    pub id: String,
    pub name: String,
    pub exe_path: String,
    #[serde(default)]
    pub is_wildcard: bool,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub expires_at: Option<u64>,
    #[serde(default = "default_true")]
    pub include_children: bool,
    #[serde(default)]
    pub child_bucket_mode: ChildBucketMode,
    #[serde(default)]
    pub pipe_group_id: Option<String>,
    pub binding: PipeBindingSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleConflictMode {
    Override,
    Stack,
}

impl Default for RuleConflictMode {
    fn default() -> Self {
        Self::Override
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterRuleSnapshot {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub expires_at: Option<u64>,
    #[serde(default)]
    pub expression: String,
    #[serde(default)]
    pub conflict_mode: RuleConflictMode,
    pub binding: PipeBindingSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnginePrefsSnapshot {
    #[serde(default)]
    pub bypass_lan: bool,
    #[serde(default = "default_true")]
    pub bypass_loopback: bool,
    #[serde(default = "default_true")]
    pub bypass_dns: bool,
    #[serde(default = "default_max_queue_mb")]
    pub max_queue_mb: u32,
}

fn default_true() -> bool {
    true
}

fn default_max_queue_mb() -> u32 {
    64
}

impl Default for EnginePrefsSnapshot {
    fn default() -> Self {
        Self {
            bypass_lan: false,
            bypass_loopback: true,
            bypass_dns: true,
            max_queue_mb: 64,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnginePolicySnapshot {
    #[serde(default)]
    pub engine_running: bool,
    #[serde(default)]
    pub global_bypass: bool,
    #[serde(default)]
    pub global_expires_at: Option<u64>,
    /// Optional WinDivert enforcement: drop outbound UDP:443 packets while Capture is active
    /// so QUIC/HTTP3-eager browsers & apps fall back to HTTP/2 immediately.
    #[serde(default)]
    pub block_quic_udp443: bool,
    #[serde(default)]
    pub preferences: EnginePrefsSnapshot,
    #[serde(default)]
    pub pipes: Vec<PipeGroupSnapshot>,
    #[serde(default)]
    pub apps: Vec<AppRuleSnapshot>,
    #[serde(default)]
    pub rules: Vec<FilterRuleSnapshot>,
}

/// Live health, driver verification, privilege status, and packet counters reported by `ShaperRuntime`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineRuntimeStatus {
    pub active: bool,
    /// `"in_process"` | `"daemon"` | `"monitor_only"`
    pub mode: String,
    pub is_elevated: bool,
    pub helper_registered: bool,
    pub daemon_available: bool,
    pub daemon_pid: Option<u32>,
    pub driver_files_present: bool,
    pub driver_signature_valid: bool,
    pub driver_dir: String,
    pub driver_version: String,
    pub packets_passed: u64,
    pub packets_shaped: u64,
    pub packets_delayed: u64,
    pub packets_dropped: u64,
    pub packets_blocked: u64,
    pub queued_bytes: u64,
    pub flow_entries: u32,
    pub dns_cache_entries: u32,
    pub active_rules: u32,
    pub active_apps: u32,
    pub last_error: Option<String>,
}

/// Real-time per-PID throughput & cumulative byte totals measured by WinDivert data plane.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidTrafficRate {
    pub pid: u32,
    pub down_bps: f64,
    pub up_bps: f64,
    pub total_down_bytes: u64,
    pub total_up_bytes: u64,
}

/// Real-time per-5-tuple socket/flow throughput & optional passively-snooped domain.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowTrafficRate {
    pub pid: u32,
    pub proto: String,
    pub local_addr: String,
    pub local_port: u16,
    pub remote_addr: String,
    pub remote_port: u16,
    pub remote_domain: Option<String>,
    pub down_bps: f64,
    pub up_bps: f64,
    pub total_down_bytes: u64,
    pub total_up_bytes: u64,
}

/// Combined live per-PID & per-flow traffic snapshot returned by WinDivert runtime / daemon.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineTrafficSnapshot {
    pub pids: Vec<PidTrafficRate>,
    pub flows: Vec<FlowTrafficRate>,
}
