import { ExprEngine, type EvalConnectionInput } from "miopipe-native";
import type {
  AppPreferences,
  AppRule,
  BurstLossSpec,
  DirectionalPipe,
  FilterRule,
  LiveConnection,
  PipeBinding,
  PipeChannelSpec,
  PipeGroup,
  RuleEvaluationResult,
  RuleTraceStep,
  VisualCombinator,
  VisualConditionRow,
  VisualConditionSubGroup,
  VisualFieldId,
  VisualFilterDraft,
  VisualOperator,
} from "../types/miopipe";

export function isLoopbackAddr(addr: string): boolean {
  const low = addr.trim().toLowerCase();
  return low.startsWith("127.") || low === "::1" || low.startsWith("::ffff:127.");
}

export function defaultBurstLoss(): BurstLossSpec {
  return {
    enabled: false,
    enterBurstPct: 5,
    stayBurstPct: 60,
    burstLossPct: 80,
    periodicStallEveryMs: 0,
    periodicStallDurMs: 400,
  };
}

export function defaultChannelSpec(): PipeChannelSpec {
  return {
    bandwidthBps: null,
    bufferBytes: 150_000,
    latencyMs: 0,
    jitterMs: 0,
    lossPct: 0,
    burstLoss: defaultBurstLoss(),
    outOfOrderPct: 0,
    duplicatePct: 0,
  };
}

export function defaultDirectionalPipe(): DirectionalPipe {
  return {
    action: "allow",
    blockDirection: "both",
    syncSpeedLimits: false,
    impairmentDirection: "both",
    inbound: defaultChannelSpec(),
    outbound: defaultChannelSpec(),
  };
}

export function cloneDirectionalPipe(pipe: DirectionalPipe): DirectionalPipe {
  return {
    action: pipe.action,
    blockDirection: pipe.blockDirection,
    syncSpeedLimits: pipe.syncSpeedLimits,
    impairmentDirection: pipe.impairmentDirection,
    inbound: {
      ...pipe.inbound,
      burstLoss: { ...pipe.inbound.burstLoss },
    },
    outbound: {
      ...pipe.outbound,
      burstLoss: { ...pipe.outbound.burstLoss },
    },
  };
}

export function formatSpeed(bps: number): string {
  if (bps <= 0) return "0 B/s";
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(bps < 10 * 1024 ? 1 : 0)} KB/s`;
  if (bps < 1024 * 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
  return `${(bps / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
}

export function formatCapShort(bps: number | null): string {
  if (bps === null) return "不限";
  if (bps < 1024 * 1024) return `${Math.round(bps / 1024)}K`;
  return `${(bps / (1024 * 1024)).toFixed(bps % (1024 * 1024) === 0 ? 0 : 1)}M`;
}

export function formatPipeSummary(pipe: DirectionalPipe): string {
  if (pipe.action === "block") {
    if (pipe.blockDirection === "outbound") return "拦截出站";
    if (pipe.blockDirection === "inbound") return "拦截入站";
    return "完全拦截";
  }
  const parts: string[] = [];
  if (pipe.inbound.bandwidthBps !== null || pipe.outbound.bandwidthBps !== null) {
    parts.push(`↓${formatCapShort(pipe.inbound.bandwidthBps)} · ↑${formatCapShort(pipe.outbound.bandwidthBps)}`);
  }
  const lat = Math.max(pipe.inbound.latencyMs, pipe.outbound.latencyMs);
  const jit = Math.max(pipe.inbound.jitterMs, pipe.outbound.jitterMs);
  if (lat > 0) {
    parts.push(jit > 0 ? `${lat}±${jit}ms` : `${lat}ms`);
  }
  const loss = Math.max(pipe.inbound.lossPct, pipe.outbound.lossPct);
  if (loss > 0) {
    parts.push(`丢包 ${loss.toFixed(loss % 1 === 0 ? 0 : 1)}%`);
  }
  if (pipe.inbound.burstLoss.enabled || pipe.outbound.burstLoss.enabled) {
    parts.push("突发弱网");
  }
  return parts.length > 0 ? parts.join(" · ") : "直通无限制";
}

export function formatUptime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

export function formatCountdown(expiresAt: number | null, nowMs: number): string | null {
  if (!expiresAt) return null;
  const remSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  if (remSec <= 0) return null;
  const mins = Math.floor(remSec / 60);
  const secs = remSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

let visualUidSeq = 1;

export function nextVisualUid(prefix = "vc"): string {
  visualUidSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${visualUidSeq}`;
}

export type VisualValueKind =
  | "process"
  | "path"
  | "domain"
  | "port"
  | "uint"
  | "ip"
  | "proto"
  | "dir"
  | "ipver"
  | "bool";

export interface VisualFieldDef {
  id: VisualFieldId;
  label: string;
  category: "进程" | "端口" | "地址" | "协议" | "数据包";
  valueKind: VisualValueKind;
  operators: VisualOperator[];
  placeholder: string;
  defaultValue: string;
}

const STRING_OPS: VisualOperator[] = [
  "eq",
  "ne",
  "wildcard",
  "not_wildcard",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "in",
  "not_in",
  "regex",
  "not_regex",
];

const NUM_PORT_OPS: VisualOperator[] = ["eq", "ne", "in", "not_in", "gt", "ge", "lt", "le"];
const IP_OPS: VisualOperator[] = ["in", "not_in", "eq", "ne"];
const BOOL_OPS: VisualOperator[] = ["is_true", "is_false"];

export const VISUAL_OPERATOR_LABELS: Record<VisualOperator, string> = {
  eq: "等于 (==)",
  ne: "不等于 (!=)",
  gt: "大于 (>)",
  ge: "大于等于 (>=)",
  lt: "小于 (<)",
  le: "小于等于 (<=)",
  wildcard: "通配 (wildcard)",
  not_wildcard: "不通配 (not)",
  regex: "正则 (matches)",
  not_regex: "不正则 (not)",
  contains: "包含 (contains)",
  not_contains: "不包含 (not)",
  starts_with: "前缀 (starts_with)",
  ends_with: "后缀 (ends_with)",
  in: "属于集合/网段 (in)",
  not_in: "不属于 (not in)",
  is_true: "为真",
  is_false: "为假",
};

export const VISUAL_FIELD_DEFS: VisualFieldDef[] = [
  {
    id: "dst.port",
    label: "目标端口 (dst.port)",
    category: "端口",
    valueKind: "port",
    operators: NUM_PORT_OPS,
    placeholder: "443 或 80 443 8000..9000",
    defaultValue: "443",
  },
  {
    id: "src.port",
    label: "源端口 (src.port)",
    category: "端口",
    valueKind: "port",
    operators: NUM_PORT_OPS,
    placeholder: "如 54321 或 50000..65535",
    defaultValue: "",
  },
  {
    id: "tcp.dstport",
    label: "TCP 目标端口 (tcp.dstport)",
    category: "端口",
    valueKind: "port",
    operators: NUM_PORT_OPS,
    placeholder: "如 443 或 80 8080",
    defaultValue: "443",
  },
  {
    id: "tcp.srcport",
    label: "TCP 源端口 (tcp.srcport)",
    category: "端口",
    valueKind: "port",
    operators: NUM_PORT_OPS,
    placeholder: "如 50000..60000",
    defaultValue: "",
  },
  {
    id: "udp.dstport",
    label: "UDP 目标端口 (udp.dstport)",
    category: "端口",
    valueKind: "port",
    operators: NUM_PORT_OPS,
    placeholder: "如 3478 27000..27100",
    defaultValue: "",
  },
  {
    id: "udp.srcport",
    label: "UDP 源端口 (udp.srcport)",
    category: "端口",
    valueKind: "port",
    operators: NUM_PORT_OPS,
    placeholder: "如 51820",
    defaultValue: "",
  },
  {
    id: "app",
    label: "进程名称 (app)",
    category: "进程",
    valueKind: "process",
    operators: STRING_OPS,
    placeholder: "如 chrome.exe",
    defaultValue: "",
  },
  {
    id: "proc.tree",
    label: "进程树含子进程 (proc.tree)",
    category: "进程",
    valueKind: "process",
    operators: ["eq", "ne"],
    placeholder: "匹配自身或父进程树，如 pwsh.exe",
    defaultValue: "",
  },
  {
    id: "proc.path",
    label: "进程路径 (proc.path)",
    category: "进程",
    valueKind: "path",
    operators: STRING_OPS,
    placeholder: "如 C:\\Program Files\\Steam",
    defaultValue: "",
  },
  {
    id: "proc.parent",
    label: "父进程名 (proc.parent)",
    category: "进程",
    valueKind: "process",
    operators: STRING_OPS,
    placeholder: "如 pwsh.exe",
    defaultValue: "",
  },
  {
    id: "pid",
    label: "进程 PID (pid)",
    category: "进程",
    valueKind: "uint",
    operators: NUM_PORT_OPS,
    placeholder: "如 12340",
    defaultValue: "",
  },
  {
    id: "dst.ip",
    label: "目标 IP / 网段 (dst.ip)",
    category: "地址",
    valueKind: "ip",
    operators: IP_OPS,
    placeholder: "104.16.0.0/12 或 $lan / $public",
    defaultValue: "",
  },
  {
    id: "src.ip",
    label: "源 IP / 网段 (src.ip)",
    category: "地址",
    valueKind: "ip",
    operators: IP_OPS,
    placeholder: "如 192.168.1.0/24 或 $private",
    defaultValue: "",
  },
  {
    id: "dst.domain",
    label: "目标域名 (dst.domain)",
    category: "地址",
    valueKind: "domain",
    operators: STRING_OPS,
    placeholder: "如 *.cloudflare.com 或 github.com",
    defaultValue: "",
  },
  {
    id: "proto",
    label: "传输协议 (proto)",
    category: "协议",
    valueKind: "proto",
    operators: ["eq", "ne"],
    placeholder: "tcp",
    defaultValue: "tcp",
  },
  {
    id: "dir",
    label: "流量方向 (dir)",
    category: "协议",
    valueKind: "dir",
    operators: ["eq", "ne"],
    placeholder: "outbound",
    defaultValue: "outbound",
  },
  {
    id: "ip.version",
    label: "IP 协议族 (ip.version)",
    category: "协议",
    valueKind: "ipver",
    operators: ["eq", "ne"],
    placeholder: "4",
    defaultValue: "4",
  },
  {
    id: "is_lan",
    label: "目标属局域网 (is_lan)",
    category: "地址",
    valueKind: "bool",
    operators: BOOL_OPS,
    placeholder: "",
    defaultValue: "",
  },
  {
    id: "is_dns",
    label: "DNS 流量 (is_dns)",
    category: "协议",
    valueKind: "bool",
    operators: BOOL_OPS,
    placeholder: "",
    defaultValue: "",
  },
  {
    id: "pkt.len",
    label: "数据包大小字节 (pkt.len)",
    category: "数据包",
    valueKind: "uint",
    operators: NUM_PORT_OPS,
    placeholder: "如 1000（字节）",
    defaultValue: "1000",
  },
  {
    id: "tcp.flags.syn",
    label: "TCP SYN 握手包",
    category: "数据包",
    valueKind: "bool",
    operators: BOOL_OPS,
    placeholder: "",
    defaultValue: "",
  },
  {
    id: "tcp.flags.ack",
    label: "TCP ACK 包",
    category: "数据包",
    valueKind: "bool",
    operators: BOOL_OPS,
    placeholder: "",
    defaultValue: "",
  },
  {
    id: "tcp.flags.rst",
    label: "TCP RST 重置包",
    category: "数据包",
    valueKind: "bool",
    operators: BOOL_OPS,
    placeholder: "",
    defaultValue: "",
  },
  {
    id: "tcp.flags.fin",
    label: "TCP FIN 断开包",
    category: "数据包",
    valueKind: "bool",
    operators: BOOL_OPS,
    placeholder: "",
    defaultValue: "",
  },
];

export function getVisualFieldDef(field: VisualFieldId): VisualFieldDef {
  return VISUAL_FIELD_DEFS.find((d) => d.id === field) ?? VISUAL_FIELD_DEFS[0]!;
}

export function createVisualCondition(
  field: VisualFieldId = "dst.port",
  override?: Partial<Omit<VisualConditionRow, "id">>,
): VisualConditionRow {
  const def = getVisualFieldDef(field);
  return {
    id: nextVisualUid("row"),
    field,
    op: override?.op ?? def.operators[0]!,
    value: override?.value ?? def.defaultValue,
  };
}

export function createVisualSubGroup(
  combinator: VisualCombinator = "or",
  conditions?: VisualConditionRow[],
): VisualConditionSubGroup {
  return {
    id: nextVisualUid("grp"),
    combinator,
    conditions: conditions && conditions.length > 0 ? conditions : [createVisualCondition("dst.port")],
  };
}

export function buildVisualDraftForConnection(opts: {
  appName?: string;
  remoteAddr?: string;
  remotePort?: number;
  protocol?: string;
  remoteDomain?: string;
}): VisualFilterDraft {
  const conditions: VisualConditionRow[] = [];
  if (opts.appName) {
    conditions.push(createVisualCondition("app", { op: "eq", value: opts.appName }));
  }
  if (opts.remoteAddr) {
    conditions.push(createVisualCondition("dst.ip", { op: "eq", value: opts.remoteAddr }));
  }
  if (opts.remotePort !== undefined && opts.remotePort > 0) {
    conditions.push(
      createVisualCondition("dst.port", { op: "eq", value: String(opts.remotePort) }),
    );
  }
  if (opts.protocol) {
    conditions.push(
      createVisualCondition("proto", { op: "eq", value: opts.protocol.toLowerCase() }),
    );
  }
  if (opts.remoteDomain) {
    conditions.push(
      createVisualCondition("dst.domain", { op: "eq", value: opts.remoteDomain }),
    );
  }
  return {
    combinator: "and",
    conditions: conditions.length > 0 ? conditions : [createVisualCondition("dst.port")],
    groups: [],
  };
}

export function defaultVisualDraft(): VisualFilterDraft {
  return {
    combinator: "and",
    conditions: [createVisualCondition("dst.port", { value: "443" })],
    groups: [],
  };
}

function quoteDslString(raw: string): string {
  if (raw.includes("\\") && !raw.includes('"') && !raw.includes("#")) {
    return `r#"${raw}"#`;
  }
  const escaped = raw
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

function splitStringListTokens(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitTokenSet(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeIpPresetToken(tok: string): string {
  return tok.startsWith("@") ? `$${tok.slice(1).toLowerCase()}` : tok;
}

function normalizePortRangeToken(tok: string): string {
  if (/^\d+\s*-\s*\d+$/.test(tok)) {
    return tok.replace(/\s*-\s*/, "..");
  }
  return tok;
}

function formatConditionRowToDsl(row: VisualConditionRow): string | null {
  const def = getVisualFieldDef(row.field);
  if (def.valueKind === "bool") {
    return row.op === "is_false" ? `not ${row.field}` : row.field;
  }

  const trimmed = row.value.trim();
  if (!trimmed) return null;

  if (row.field === "dir") {
    const val = trimmed === "inbound" ? "inbound" : "outbound";
    return row.op === "ne" ? `not ${val}` : val;
  }

  if (row.field === "proto") {
    const val = trimmed.toLowerCase();
    return `${row.field} ${row.op === "ne" ? "!=" : "=="} ${quoteDslString(val)}`;
  }

  if (row.field === "ip.version") {
    return `${row.field} ${row.op === "ne" ? "!=" : "=="} ${trimmed}`;
  }

  if (row.field === "proc.tree") {
    const lit = quoteDslString(trimmed.toLowerCase());
    return row.op === "ne"
      ? `not any(proc.tree[*] == ${lit})`
      : `any(proc.tree[*] == ${lit})`;
  }

  if (def.valueKind === "ip") {
    const tokens = splitTokenSet(trimmed).map(normalizeIpPresetToken);
    if (tokens.length === 0) return null;
    const isNeg = row.op === "ne" || row.op === "not_in";
    const isSingleList = tokens.length === 1 && tokens[0]!.startsWith("$");
    const needsSet =
      tokens.length > 1 ||
      row.op === "in" ||
      row.op === "not_in" ||
      tokens.some((t) => t.includes("/") || t.includes(".."));

    if (isSingleList) {
      return isNeg ? `not ${row.field} in ${tokens[0]}` : `${row.field} in ${tokens[0]}`;
    }
    if (needsSet) {
      const inner = `${row.field} in {${tokens.join(" ")}}`;
      return isNeg ? `not ${inner}` : inner;
    }
    return `${row.field} ${isNeg ? "!=" : "=="} ${tokens[0]}`;
  }

  if (def.valueKind === "port" || def.valueKind === "uint") {
    const tokens = splitTokenSet(trimmed).map(normalizePortRangeToken);
    if (tokens.length === 0) return null;
    const isNeg = row.op === "ne" || row.op === "not_in";
    if (
      row.op === "in" ||
      row.op === "not_in" ||
      ((row.op === "eq" || row.op === "ne") && (tokens.length > 1 || tokens[0]!.includes("..")))
    ) {
      const inner = `${row.field} in {${tokens.join(" ")}}`;
      return isNeg ? `not ${inner}` : inner;
    }
    const opMap: Partial<Record<VisualOperator, string>> = {
      eq: "==",
      ne: "!=",
      gt: ">",
      ge: ">=",
      lt: "<",
      le: "<=",
    };
    return `${row.field} ${opMap[row.op] ?? "=="} ${tokens[0]}`;
  }

  // String / process / path / domain
  const shouldLower = row.field === "app" || row.field === "proc.parent" || row.field === "dst.domain";
  const normalizeLit = (s: string) => (shouldLower ? s.toLowerCase() : s);

  if (row.op === "in" || row.op === "not_in") {
    const tokens = splitStringListTokens(trimmed).map(normalizeLit);
    if (tokens.length === 0) return null;
    const inner = `${row.field} in {${tokens.map(quoteDslString).join(" ")}}`;
    return row.op === "not_in" ? `not ${inner}` : inner;
  }

  switch (row.op) {
    case "eq":
      return `${row.field} == ${quoteDslString(normalizeLit(trimmed))}`;
    case "ne":
      return `${row.field} != ${quoteDslString(normalizeLit(trimmed))}`;
    case "wildcard":
      return `${row.field} wildcard ${quoteDslString(trimmed)}`;
    case "not_wildcard":
      return `not ${row.field} wildcard ${quoteDslString(trimmed)}`;
    case "regex":
      return `${row.field} matches ${
        !trimmed.includes('"') && !trimmed.includes("#")
          ? `r#"${trimmed}"#`
          : quoteDslString(trimmed)
      }`;
    case "not_regex":
      return `not ${row.field} matches ${
        !trimmed.includes('"') && !trimmed.includes("#")
          ? `r#"${trimmed}"#`
          : quoteDslString(trimmed)
      }`;
    case "contains":
      return `${row.field} contains ${quoteDslString(normalizeLit(trimmed))}`;
    case "not_contains":
      return `not ${row.field} contains ${quoteDslString(normalizeLit(trimmed))}`;
    case "starts_with":
      return `starts_with(${row.field}, ${quoteDslString(trimmed)})`;
    case "ends_with":
      return `ends_with(${row.field}, ${quoteDslString(trimmed)})`;
    default:
      return `${row.field} == ${quoteDslString(normalizeLit(trimmed))}`;
  }
}

export function buildExpressionFromVisual(draft: VisualFilterDraft): string {
  const rootJoin = draft.combinator === "or" ? " or " : " and ";
  const parts: string[] = [];

  for (const row of draft.conditions) {
    const formatted = formatConditionRowToDsl(row);
    if (formatted) parts.push(formatted);
  }

  for (const grp of draft.groups) {
    const subParts: string[] = [];
    for (const row of grp.conditions) {
      const formatted = formatConditionRowToDsl(row);
      if (formatted) subParts.push(formatted);
    }
    if (subParts.length === 1) {
      parts.push(subParts[0]!);
    } else if (subParts.length > 1) {
      const subJoin = grp.combinator === "or" ? " or " : " and ";
      parts.push(`(${subParts.join(subJoin)})`);
    }
  }

  return parts.length > 0 ? parts.join(rootJoin) : "outbound";
}

export interface ExpressionValidation {
  valid: boolean;
  error?: string;
  errorCol: number;
  errorEndCol: number;
  fieldCount: number;
  normalized: string;
  canRepresentInVisual: boolean;
  visualReason?: string;
  visualDraft?: VisualFilterDraft;
}

interface RawVisualJson {
  combinator: VisualCombinator;
  conditions: Array<{ field: VisualFieldId; op: VisualOperator; value: string }>;
  groups: Array<{
    combinator: VisualCombinator;
    conditions: Array<{ field: VisualFieldId; op: VisualOperator; value: string }>;
  }>;
}

function hydrateVisualJson(rawJson: string): VisualFilterDraft | undefined {
  try {
    const parsed = JSON.parse(rawJson) as RawVisualJson;
    return {
      combinator: parsed.combinator === "or" ? "or" : "and",
      conditions: (parsed.conditions ?? []).map((c) => ({
        id: nextVisualUid("row"),
        field: c.field,
        op: c.op,
        value: c.value ?? "",
      })),
      groups: (parsed.groups ?? []).map((g) => ({
        id: nextVisualUid("grp"),
        combinator: g.combinator === "or" ? "or" : "and",
        conditions: (g.conditions ?? []).map((c) => ({
          id: nextVisualUid("row"),
          field: c.field,
          op: c.op,
          value: c.value ?? "",
        })),
      })),
    };
  } catch {
    return undefined;
  }
}

export function validateExpression(raw: string): ExpressionValidation {
  const res = ExprEngine.validate(raw);
  return {
    valid: res.valid,
    error: res.error ?? undefined,
    errorCol: res.errorCol,
    errorEndCol: res.errorEndCol,
    fieldCount: res.fieldCount,
    normalized: res.normalized,
    canRepresentInVisual: res.canRepresentInVisual,
    visualReason: res.visualReason ?? undefined,
    visualDraft: res.visualJson ? hydrateVisualJson(res.visualJson) : undefined,
  };
}

export function formatExpression(raw: string): string | null {
  return ExprEngine.format(raw);
}

export function toEvalConnectionInput(conn: LiveConnection): EvalConnectionInput {
  return {
    appName: conn.appName,
    exePath: conn.exePath,
    pid: conn.pid,
    parentAppName: conn.parentAppName,
    protocol: conn.protocol,
    localAddr: conn.localAddr,
    localPort: conn.localPort,
    remoteAddr: conn.remoteAddr,
    remotePort: conn.remotePort,
    remoteDomain: conn.remoteDomain,
    isLan: conn.isLan,
    isDns: conn.isDns,
    direction: conn.direction,
    pktLen: 0,
  };
}

export function evaluateRuleAgainstConnections(
  expression: string,
  conns: LiveConnection[],
): boolean[] {
  const expr = expression.trim();
  if (!expr || conns.length === 0) return conns.map(() => false);
  return ExprEngine.evalBatch(
    expr,
    conns.map((c) => toEvalConnectionInput(c)),
  );
}

/** Evaluates whether a connection matches a FilterRule using the native Rust AST engine. */
export function connectionMatchesRule(conn: LiveConnection, rule: FilterRule): boolean {
  if (!rule.enabled) return false;
  const expr = (rule.mode === "visual" ? buildExpressionFromVisual(rule.visualDraft) : rule.expression).trim();
  if (!expr) return false;
  return ExprEngine.evalConnection(expr, toEvalConnectionInput(conn));
}

export function resolveBindingPipe(
  binding: PipeBinding,
  pipes: PipeGroup[],
  assignedGroup: PipeGroup | null,
): { pipe: DirectionalPipe | null; sourceName: string; isPipeEnabled: boolean } {
  if (binding.kind === "followPipeGroup") {
    if (!assignedGroup) return { pipe: null, sourceName: "直通", isPipeEnabled: false };
    return {
      pipe: assignedGroup.enabled ? assignedGroup.pipe : null,
      sourceName: assignedGroup.name,
      isPipeEnabled: assignedGroup.enabled,
    };
  }
  if (binding.kind === "pipeRef") {
    const p = pipes.find((g) => g.id === binding.pipeId) ?? null;
    if (!p) return { pipe: null, sourceName: "未找到管道", isPipeEnabled: false };
    return {
      pipe: p.enabled ? p.pipe : null,
      sourceName: p.name,
      isPipeEnabled: p.enabled,
    };
  }
  return { pipe: binding.pipe, sourceName: "行内自定义", isPipeEnabled: true };
}

function resolveBindingPipeFast(
  binding: PipeBinding,
  pipeById: Map<string, PipeGroup>,
  assignedGroup: PipeGroup | null,
): { pipe: DirectionalPipe | null; sourceName: string; isPipeEnabled: boolean } {
  if (binding.kind === "followPipeGroup") {
    if (!assignedGroup) return { pipe: null, sourceName: "直通", isPipeEnabled: false };
    return {
      pipe: assignedGroup.enabled ? assignedGroup.pipe : null,
      sourceName: assignedGroup.name,
      isPipeEnabled: assignedGroup.enabled,
    };
  }
  if (binding.kind === "pipeRef") {
    const p = pipeById.get(binding.pipeId) ?? null;
    if (!p) return { pipe: null, sourceName: "未找到管道", isPipeEnabled: false };
    return {
      pipe: p.enabled ? p.pipe : null,
      sourceName: p.name,
      isPipeEnabled: p.enabled,
    };
  }
  return { pipe: binding.pipe, sourceName: "行内自定义", isPipeEnabled: true };
}

function finalizeConnectionTrace(
  conn: LiveConnection,
  activePipes: Array<{ label: string; pipe: DirectionalPipe }>,
  steps: RuleTraceStep[],
): RuleEvaluationResult {
  if (activePipes.length === 0) {
    steps.push({
      layer: "failsafe",
      title: "未命中任何生效管道",
      detail: "连接直通放行，无人工限速或弱网注入。",
      status: "skipped",
    });
    return {
      blocked: false,
      effectiveLabel: "直通",
      effectiveDownCapBps: null,
      effectiveUpCapBps: null,
      effectiveLatencyMs: 0,
      effectiveLossPct: 0,
      steps,
    };
  }

  const blocked = activePipes.some(({ pipe }) => {
    if (pipe.action !== "block") return false;
    return pipe.blockDirection === "both" || pipe.blockDirection === conn.direction;
  });

  if (blocked) {
    return {
      blocked: true,
      effectiveLabel: `已拦截 · ${activePipes[0]!.label}`,
      effectiveDownCapBps: 0,
      effectiveUpCapBps: 0,
      effectiveLatencyMs: 0,
      effectiveLossPct: 100,
      steps,
    };
  }

  let downCap: number | null = null;
  let upCap: number | null = null;
  let totalLatency = 0;
  let surviveProb = 1;

  for (const { pipe } of activePipes) {
    if (pipe.inbound.bandwidthBps !== null) {
      downCap = downCap === null ? pipe.inbound.bandwidthBps : Math.min(downCap, pipe.inbound.bandwidthBps);
    }
    if (pipe.outbound.bandwidthBps !== null) {
      upCap = upCap === null ? pipe.outbound.bandwidthBps : Math.min(upCap, pipe.outbound.bandwidthBps);
    }
    const applyIn = pipe.impairmentDirection === "both" || pipe.impairmentDirection === "inbound";
    const applyOut = pipe.impairmentDirection === "both" || pipe.impairmentDirection === "outbound";
    if (applyIn || applyOut) {
      totalLatency += Math.max(applyIn ? pipe.inbound.latencyMs : 0, applyOut ? pipe.outbound.latencyMs : 0);
      const maxLoss = Math.max(applyIn ? pipe.inbound.lossPct : 0, applyOut ? pipe.outbound.lossPct : 0);
      surviveProb *= 1 - Math.min(100, Math.max(0, maxLoss)) / 100;
    }
  }

  return {
    blocked: false,
    effectiveLabel: activePipes[0]!.label,
    effectiveDownCapBps: downCap,
    effectiveUpCapBps: upCap,
    effectiveLatencyMs: Math.min(10_000, totalLatency),
    effectiveLossPct: Math.round((1 - surviveProb) * 1000) / 10,
    steps,
  };
}

function makeExemptResult(
  layer: RuleTraceStep["layer"],
  title: string,
  detail: string,
  effectiveLabel: string,
): RuleEvaluationResult {
  return {
    blocked: false,
    effectiveLabel,
    effectiveDownCapBps: null,
    effectiveUpCapBps: null,
    effectiveLatencyMs: 0,
    effectiveLossPct: 0,
    steps: [{ layer, title, detail, status: "bypassed" }],
  };
}

function appendAppAndGroupSteps(
  conn: LiveConnection,
  matchedApp: AppRule | null,
  assignedGroup: PipeGroup | null,
  stopLowerLayers: boolean,
  pipeById: Map<string, PipeGroup>,
  activePipes: Array<{ label: string; pipe: DirectionalPipe }>,
  steps: RuleTraceStep[],
): void {
  if (stopLowerLayers) {
    if (matchedApp) {
      steps.push({
        layer: "app",
        title: `应用: ${matchedApp.name}`,
        detail: "已被上方表达式规则「覆盖 (Override)」屏蔽。",
        status: "overridden",
      });
    }
    if (assignedGroup) {
      steps.push({
        layer: "pipeGroup",
        title: `绑定管道: ${assignedGroup.name}`,
        detail: "已被上方表达式规则「覆盖 (Override)」屏蔽。",
        status: "overridden",
      });
    }
    return;
  }

  if (!matchedApp) return;

  if (matchedApp.binding.kind === "followPipeGroup") {
    if (assignedGroup && assignedGroup.enabled) {
      activePipes.push({ label: assignedGroup.name, pipe: assignedGroup.pipe });
      steps.push({
        layer: "app",
        title: `应用: ${matchedApp.name}`,
        detail:
          conn.parentAppName && matchedApp.name.toLowerCase() !== conn.appName.toLowerCase()
            ? `子进程继承自 ${matchedApp.name}，配置为跟随绑定管道。`
            : "配置为跟随绑定管道。",
        status: "skipped",
      });
      steps.push({
        layer: "pipeGroup",
        title: `管道: ${assignedGroup.name}`,
        detail: `${assignedGroup.bandwidthMode === "shared" ? "共享总带宽" : "成员独立"} · ${formatPipeSummary(assignedGroup.pipe)}`,
        status: "applied",
      });
    }
    return;
  }

  const appResolved = resolveBindingPipeFast(matchedApp.binding, pipeById, assignedGroup);
  if (appResolved.pipe) {
    activePipes.push({
      label: `${matchedApp.name} → ${appResolved.sourceName}`,
      pipe: appResolved.pipe,
    });
    steps.push({
      layer: "app",
      title: `应用: ${matchedApp.name}（自身优先）`,
      detail: `绑定「${appResolved.sourceName}」→ ${formatPipeSummary(appResolved.pipe)}`,
      status: "applied",
    });
  }
  if (assignedGroup && assignedGroup.enabled) {
    if (assignedGroup.bandwidthMode === "shared") {
      const groupDown = assignedGroup.pipe.inbound.bandwidthBps;
      const groupUp = assignedGroup.pipe.outbound.bandwidthBps;
      steps.push({
        layer: "pipeGroup",
        title: `管道: ${assignedGroup.name}（弱网已被单应用覆盖）`,
        detail: `延迟/丢包已被单应用覆盖；共享总带宽上限 (↓${formatCapShort(groupDown)} · ↑${formatCapShort(groupUp)}) 仍作外层约束。`,
        status: "stacked",
      });
      if (groupDown !== null || groupUp !== null) {
        const capOnlyPipe = defaultDirectionalPipe();
        capOnlyPipe.inbound.bandwidthBps = groupDown;
        capOnlyPipe.outbound.bandwidthBps = groupUp;
        activePipes.push({ label: `${assignedGroup.name} 总上限`, pipe: capOnlyPipe });
      }
    } else {
      steps.push({
        layer: "pipeGroup",
        title: `管道: ${assignedGroup.name}`,
        detail: "单应用优先级更高，已覆盖绑定管道。",
        status: "overridden",
      });
    }
  }
}

export function evaluateConnectionsTraceBatch(
  conns: LiveConnection[],
  apps: AppRule[],
  pipes: PipeGroup[],
  rules: FilterRule[],
  prefs: AppPreferences,
  engineRunning: boolean,
  globalBypass: boolean,
): Map<string, RuleEvaluationResult> {
  const resultMap = new Map<string, RuleEvaluationResult>();
  if (conns.length === 0) return resultMap;

  if (!engineRunning || globalBypass) {
    const shared = makeExemptResult(
      "failsafe",
      globalBypass ? "全局紧急直通已开启" : "引擎已暂停",
      "当前全部流量直通放行，仅维持实时连接与速率观测。",
      globalBypass ? "全局直通" : "未启动",
    );
    for (const conn of conns) {
      resultMap.set(conn.id, shared);
    }
    return resultMap;
  }

  const nonExempt: LiveConnection[] = [];
  for (const conn of conns) {
    const loopback = isLoopbackAddr(conn.remoteAddr);
    if (prefs.bypassLoopback && loopback) {
      resultMap.set(
        conn.id,
        makeExemptResult(
          "failsafe",
          "全局安全豁免: 本机回环 (127.0.0.1)",
          `${conn.remoteAddr} 属于本机回环地址，已自动豁免直通。`,
          "豁免 · 回环",
        ),
      );
    } else if (prefs.bypassLan && conn.isLan && !loopback) {
      resultMap.set(
        conn.id,
        makeExemptResult(
          "failsafe",
          "全局安全豁免: 局域网 (LAN)",
          `${conn.remoteAddr} 属于私有内网段，已自动豁免直通。`,
          "豁免 · LAN",
        ),
      );
    } else if (prefs.bypassDns && conn.isDns) {
      resultMap.set(
        conn.id,
        makeExemptResult(
          "failsafe",
          "全局安全豁免: DNS (53)",
          "DNS 解析流量已启用全局豁免，避免域名超时卡顿。",
          "豁免 · DNS",
        ),
      );
    } else {
      nonExempt.push(conn);
    }
  }

  if (nonExempt.length === 0) return resultMap;

  const pipeById = new Map<string, PipeGroup>(pipes.map((p) => [p.id, p]));
  const appByName = new Map<string, AppRule>();
  const appWithChildrenByName = new Map<string, AppRule>();
  for (const a of apps) {
    if (!a.enabled) continue;
    const low = a.name.toLowerCase();
    if (!appByName.has(low)) appByName.set(low, a);
    if (a.includeChildren && !appWithChildrenByName.has(low)) {
      appWithChildrenByName.set(low, a);
    }
  }

  const inputs = nonExempt.map((c) => toEvalConnectionInput(c));
  const perConnSteps: RuleTraceStep[][] = nonExempt.map(() => []);
  const perConnPipes: Array<Array<{ label: string; pipe: DirectionalPipe }>> = nonExempt.map(
    () => [],
  );
  const perConnStopped = new Uint8Array(nonExempt.length);
  let pendingIndices = nonExempt.map((_, idx) => idx);

  const sortedEnabledRules = rules
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority);

  for (const rule of sortedEnabledRules) {
    if (pendingIndices.length === 0) break;
    const resolvedPipe = resolveBindingPipeFast(rule.binding, pipeById, null);
    if (!resolvedPipe.pipe) continue;
    const expr = (
      rule.mode === "visual" ? buildExpressionFromVisual(rule.visualDraft) : rule.expression
    ).trim();
    if (!expr) continue;

    const pendingInputs =
      pendingIndices.length === inputs.length
        ? inputs
        : pendingIndices.map((idx) => inputs[idx]!);
    const matches = ExprEngine.evalBatch(expr, pendingInputs);
    const nextPending: number[] = [];
    const pipe = resolvedPipe.pipe;
    const isOverride = rule.conflictMode === "override";

    for (let k = 0; k < pendingIndices.length; k += 1) {
      const idx = pendingIndices[k]!;
      if (!matches[k]) {
        nextPending.push(idx);
        continue;
      }
      perConnPipes[idx]!.push({
        label: `${rule.name} (${resolvedPipe.sourceName})`,
        pipe,
      });
      if (isOverride) {
        perConnSteps[idx]!.push({
          layer: "rule",
          title: `规则 #${rule.priority}: ${rule.name}`,
          detail: `绑定「${resolvedPipe.sourceName}」· 模式: 覆盖下方层 → ${formatPipeSummary(pipe)}`,
          status: "applied",
        });
        perConnStopped[idx] = 1;
      } else {
        perConnSteps[idx]!.push({
          layer: "rule",
          title: `规则 #${rule.priority}: ${rule.name}`,
          detail: `绑定「${resolvedPipe.sourceName}」· 模式: 叠加 → ${formatPipeSummary(pipe)}`,
          status: "stacked",
        });
        nextPending.push(idx);
      }
    }
    pendingIndices = nextPending;
  }

  for (let i = 0; i < nonExempt.length; i += 1) {
    const conn = nonExempt[i]!;
    const steps = perConnSteps[i]!;
    const activePipes = perConnPipes[i]!;
    const stopLowerLayers = perConnStopped[i] === 1;

    const matchedApp =
      appByName.get(conn.appName.toLowerCase()) ??
      (conn.parentAppName ? appWithChildrenByName.get(conn.parentAppName.toLowerCase()) : undefined) ??
      null;
    const assignedGroup =
      matchedApp?.pipeGroupId ? pipeById.get(matchedApp.pipeGroupId) ?? null : null;

    appendAppAndGroupSteps(
      conn,
      matchedApp,
      assignedGroup,
      stopLowerLayers,
      pipeById,
      activePipes,
      steps,
    );

    resultMap.set(conn.id, finalizeConnectionTrace(conn, activePipes, steps));
  }

  return resultMap;
}

export function evaluateConnectionTrace(
  conn: LiveConnection,
  apps: AppRule[],
  pipes: PipeGroup[],
  rules: FilterRule[],
  prefs: AppPreferences,
  engineRunning: boolean,
  globalBypass: boolean,
): RuleEvaluationResult {
  if (!engineRunning || globalBypass) {
    return makeExemptResult(
      "failsafe",
      globalBypass ? "全局紧急直通已开启" : "引擎已暂停",
      "当前全部流量直通放行，仅维持实时连接与速率观测。",
      globalBypass ? "全局直通" : "未启动",
    );
  }

  const loopback = isLoopbackAddr(conn.remoteAddr);
  if (prefs.bypassLoopback && loopback) {
    return makeExemptResult(
      "failsafe",
      "全局安全豁免: 本机回环 (127.0.0.1)",
      `${conn.remoteAddr} 属于本机回环地址，已自动豁免直通。`,
      "豁免 · 回环",
    );
  }

  if (prefs.bypassLan && conn.isLan && !loopback) {
    return makeExemptResult(
      "failsafe",
      "全局安全豁免: 局域网 (LAN)",
      `${conn.remoteAddr} 属于私有内网段，已自动豁免直通。`,
      "豁免 · LAN",
    );
  }

  if (prefs.bypassDns && conn.isDns) {
    return makeExemptResult(
      "failsafe",
      "全局安全豁免: DNS (53)",
      "DNS 解析流量已启用全局豁免，避免域名超时卡顿。",
      "豁免 · DNS",
    );
  }

  const pipeById = new Map<string, PipeGroup>(pipes.map((p) => [p.id, p]));
  const steps: RuleTraceStep[] = [];
  const activePipes: Array<{ label: string; pipe: DirectionalPipe }> = [];
  let stopLowerLayers = false;

  const sortedRules = [...rules].sort((a, b) => a.priority - b.priority);
  for (const rule of sortedRules) {
    if (!rule.enabled) continue;
    if (connectionMatchesRule(conn, rule)) {
      const resolved = resolveBindingPipeFast(rule.binding, pipeById, null);
      if (resolved.pipe) {
        activePipes.push({ label: `${rule.name} (${resolved.sourceName})`, pipe: resolved.pipe });
        if (rule.conflictMode === "override") {
          steps.push({
            layer: "rule",
            title: `规则 #${rule.priority}: ${rule.name}`,
            detail: `绑定「${resolved.sourceName}」· 模式: 覆盖下方层 → ${formatPipeSummary(resolved.pipe)}`,
            status: "applied",
          });
          stopLowerLayers = true;
          break;
        }
        steps.push({
          layer: "rule",
          title: `规则 #${rule.priority}: ${rule.name}`,
          detail: `绑定「${resolved.sourceName}」· 模式: 叠加 → ${formatPipeSummary(resolved.pipe)}`,
          status: "stacked",
        });
      }
    }
  }

  const matchedApp =
    apps.find((a) => a.enabled && a.name.toLowerCase() === conn.appName.toLowerCase()) ??
    apps.find(
      (a) =>
        a.enabled &&
        a.includeChildren &&
        conn.parentAppName &&
        a.name.toLowerCase() === conn.parentAppName.toLowerCase(),
    ) ??
    null;

  const assignedGroup =
    matchedApp?.pipeGroupId ? pipeById.get(matchedApp.pipeGroupId) ?? null : null;

  appendAppAndGroupSteps(
    conn,
    matchedApp,
    assignedGroup,
    stopLowerLayers,
    pipeById,
    activePipes,
    steps,
  );

  return finalizeConnectionTrace(conn, activePipes, steps);
}
