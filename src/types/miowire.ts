export type AppMode = "shaping" | "capture" | "api";
export type CaptureSubTab = "flows";
export type NavTab = "overview" | "pipes" | "apps" | "rules" | "connections" | "settings";

export type PipeAction = "allow" | "block";
export type BlockDirection = "both" | "outbound" | "inbound";
export type ImpairmentDirection = "both" | "inbound" | "outbound";
export type BandwidthUnit = "kbps" | "mbps";

export type LanguageCode = "zh-CN" | "en-US";
export type AccentPresetId = "blue" | "graphite" | "purple" | "orange" | "green";
export type ThemeAppearance = "system" | "light" | "dark";
export type WindowBackdrop = "auto" | "mica" | "acrylic" | "none";
export type UpdateMirrorId = "ghproxy" | "official";

export interface BurstLossSpec {
  enabled: boolean;
  /** Probability (0..100%) to enter burst loss state */
  enterBurstPct: number;
  /** Probability (0..100%) to stay in burst loss state */
  stayBurstPct: number;
  /** Drop probability (0..100%) while in burst state */
  burstLossPct: number;
  /** Periodic stall interval in ms (0 = disabled) */
  periodicStallEveryMs: number;
  /** Periodic stall duration in ms */
  periodicStallDurMs: number;
}

export interface PipeChannelSpec {
  /** Bandwidth cap in bytes/sec, null = unlimited */
  bandwidthBps: number | null;
  /** Queue buffer cap in bytes (default 150_000) */
  bufferBytes: number;
  /** Added fixed latency in ms */
  latencyMs: number;
  /** Uniform jitter +-ms */
  jitterMs: number;
  /** Uniform packet loss rate 0..100 (%) */
  lossPct: number;
  /** Burst loss / periodic stall */
  burstLoss: BurstLossSpec;
  /** Out-of-order probability 0..100 (%) */
  outOfOrderPct: number;
  /** Duplicate packet probability 0..100 (%) */
  duplicatePct: number;
}

export interface DirectionalPipe {
  action: PipeAction;
  blockDirection: BlockDirection;
  /** Independent upload & download caps by default (false = unlocked) */
  syncSpeedLimits: boolean;
  /** Whether latency/jitter/loss applies to both directions or one direction */
  impairmentDirection: ImpairmentDirection;
  /** Download (Inbound) channel parameters */
  inbound: PipeChannelSpec;
  /** Upload (Outbound) channel parameters */
  outbound: PipeChannelSpec;
}

export type GroupBandwidthMode = "perMember" | "shared";

export type PipeColorRole = "primary" | "success" | "warning" | "destructive" | "chart-5";

export interface PipeGroup {
  id: string;
  name: string;
  description: string;
  colorRole: PipeColorRole;
  builtin: boolean;
  enabled: boolean;
  bandwidthMode: GroupBandwidthMode;
  pipe: DirectionalPipe;
  expiresAt: number | null;
  /** Live runtime metrics (mock in M1, daemon snapshot in M3+) */
  liveDownBps: number;
  liveUpBps: number;
  droppedCount: number;
  delayedCount: number;
}

export type PipeBinding =
  | { kind: "followPipeGroup" }
  | { kind: "pipeRef"; pipeId: string }
  | { kind: "custom"; pipe: DirectionalPipe };

export type ChildBucketMode = "sharedWithParent" | "perProcess";

export interface ChildProcessNode {
  pid: number;
  name: string;
  exePath: string;
  liveDownBps: number;
  liveUpBps: number;
  children?: ChildProcessNode[];
}

export interface AppRule {
  id: string;
  name: string;
  exePath: string;
  isWildcard: boolean;
  enabled: boolean;
  expiresAt: number | null;
  includeChildren: boolean;
  childBucketMode: ChildBucketMode;
  /** Assigned Pipe / Preset Group ID, if any */
  pipeGroupId: string | null;
  /** Option A: follow group pipe, bind any pipe group, or inline custom override (App > Group) */
  binding: PipeBinding;
  /** Live process info */
  running: boolean;
  mainPid: number | null;
  childTree: ChildProcessNode[];
  liveDownBps: number;
  liveUpBps: number;
}

export type VisualCombinator = "and" | "or";

export type VisualFieldId =
  | "app"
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
  | "tcp.flags.fin";

export type VisualOperator =
  | "eq"
  | "ne"
  | "gt"
  | "ge"
  | "lt"
  | "le"
  | "wildcard"
  | "not_wildcard"
  | "regex"
  | "not_regex"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "in"
  | "not_in"
  | "is_true"
  | "is_false";

export interface VisualConditionRow {
  id: string;
  field: VisualFieldId;
  op: VisualOperator;
  value: string;
}

export interface VisualConditionSubGroup {
  id: string;
  combinator: VisualCombinator;
  conditions: VisualConditionRow[];
}

export interface VisualFilterDraft {
  combinator: VisualCombinator;
  conditions: VisualConditionRow[];
  groups: VisualConditionSubGroup[];
}

export type RuleConflictMode = "override" | "stack";

export interface FilterRule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  expiresAt: number | null;
  mode: "visual" | "expression";
  expression: string;
  visualDraft: VisualFilterDraft;
  conflictMode: RuleConflictMode;
  /** Option A: rule points to a PipeGroup or uses inline custom pipe */
  binding: Exclude<PipeBinding, { kind: "followPipeGroup" }>;
  hitCount: number;
  liveDownBps: number;
  liveUpBps: number;
}

export interface LiveConnection {
  id: string;
  appName: string;
  exePath: string;
  pid: number;
  parentAppName: string | null;
  protocol: "TCP" | "UDP" | "ICMP";
  localAddr: string;
  localPort: number;
  remoteAddr: string;
  remotePort: number;
  remoteDomain: string | null;
  isLan: boolean;
  isDns: boolean;
  direction: "outbound" | "inbound";
  /** Baseline unconstrained demand for mock speed simulation */
  demandDownBps: number;
  demandUpBps: number;
  liveDownBps: number;
  liveUpBps: number;
  injectedDelayedPkts: number;
  injectedLostPkts: number;
}

export type TraceStepStatus = "applied" | "stacked" | "overridden" | "skipped" | "bypassed";

export interface RuleTraceStep {
  layer: "failsafe" | "rule" | "app" | "pipeGroup";
  title: string;
  detail: string;
  status: TraceStepStatus;
}

export interface RuleEvaluationResult {
  blocked: boolean;
  effectiveLabel: string;
  effectiveDownCapBps: number | null;
  effectiveUpCapBps: number | null;
  effectiveLatencyMs: number;
  effectiveLossPct: number;
  steps: RuleTraceStep[];
}

export interface TrafficSample {
  idx: number;
  label: string;
  upMbps: number;
  downMbps: number;
}

export interface RunningProcessOption {
  name: string;
  exePath: string;
  pid: number;
  parentPid?: number;
  childCount: number;
  hasFullPath?: boolean;
}

export interface AppPreferences {
  language: LanguageCode;
  appearance: ThemeAppearance;
  accentColor: AccentPresetId;
  windowBackdrop: WindowBackdrop;
  updateMirror: UpdateMirrorId;
  minimizeToTray: boolean;
  sidebarCollapsed: boolean;
  bypassLan: boolean;
  bypassLoopback: boolean;
  bypassDns: boolean;
  maxQueueMb: number;
  confirmDangerousRules: boolean;
  defaultConflictMode: RuleConflictMode;
}

export interface ToastNotice {
  id: string;
  title: string;
  description?: string;
  tone: "info" | "success" | "warning" | "destructive";
}

export type PerAppSpeedSource = "windivert" | "etw" | "needs_elevation" | "unsupported";

export interface AppTrafficSnapshot {
  appKey: string;
  name: string;
  exePath: string;
  pid: number;
  processCount: number;
  connectionCount: number;
  lanConnectionCount: number;
  wanConnectionCount: number;
  liveDownBps: number;
  liveUpBps: number;
  totalDownBytes: number;
  totalUpBytes: number;
  hasFullPath: boolean;
}
