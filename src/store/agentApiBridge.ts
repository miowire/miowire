import { Clipboard, signal } from "nsh";
import {
  AgentApi,
  CaptureProxy,
  type AgentApiActionResult,
  type AgentApiStatus,
  type ApiHistoryEntry,
  type CaptureBodyView,
  type CaptureFlowDetail,
  type CaptureHeaderEntry,
} from "miowire-native";
import { hydrateLocals, updateLocals } from "./localsStore";
import {
  activeTab,
  addAppFromProcess,
  addCustomAppPath,
  appMode,
  apps,
  captureQuicBlockActive,
  connections,
  createFilterRule,
  createPipeGroup,
  deleteAppRule,
  deleteFilterRule,
  deletePipeGroup,
  engineRunning,
  getAppRuntime,
  globalBypass,
  globalExpiresAt,
  helperInstalled,
  moveRulePriority,
  nowTickMs,
  pickDirectoryPath,
  pipes,
  preferences,
  pushToast,
  refreshRunningProcesses,
  rules,
  runningProcesses,
  selectedPipeId,
  selectedRuleId,
  setGlobalCountdown,
  setItemCountdown,
  switchAppMode,
  systemLiveDownBps,
  systemLiveUpBps,
  updateAppRule,
  updateFilterRule,
  updatePipeGroup,
  updatePreferences,
} from "./miowireStore";
import {
  captureConfig,
  captureStatus,
  clearCaptureFlowsAction,
  deleteCaptureFlowAction,
  refreshCaptureFlowsNow,
  refreshCaptureStatusSync,
  selectCaptureFlowAction,
  selectedFlowId,
  startCaptureProxyAction,
  stopCaptureProxyAction,
  updateCaptureConfigAction,
  type CaptureClientConfig,
} from "./captureStore";
import {
  buildExpressionFromVisual,
  cloneDirectionalPipe,
  defaultDirectionalPipe,
  defaultVisualDraft,
  evaluateConnectionTrace,
  evaluateRuleAgainstConnections,
  formatPipeSummary,
  resolveBindingPipe,
  validateExpression,
} from "./ruleEngine";
import {
  apiSavedRequests,
  executeDraftHeadless,
  getApiWorkspaceAiSummary,
  saveApiRequestFromAi,
} from "./apiStore";
import {
  cloneRequestDraft,
  createDefaultBody,
  createDefaultRequestDraft,
  createEmptyKvRow,
  normalizeHttpMethodInput,
  parseQueryRowsFromUrl,
} from "./apiParsers";
import type {
  AppPreferences,
  AppRule,
  BlockDirection,
  BurstLossSpec,
  ChildBucketMode,
  DirectionalPipe,
  FilterRule,
  GroupBandwidthMode,
  ImpairmentDirection,
  LiveConnection,
  PipeAction,
  PipeChannelSpec,
  PipeColorRole,
  PipeGroup,
  RuleConflictMode,
} from "../types/miowire";

class CapabilityError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const agentApiStatus = signal<AgentApiStatus>(AgentApi.getStatus());
export const agentApiHistory = signal<ApiHistoryEntry[]>(AgentApi.getHistory());
export const aiRedactCaptureSecrets = signal<boolean>(true);
let lastHistorySeq = agentApiStatus().historySeq;

export function setAiRedactCaptureSecrets(enabled: boolean): void {
  aiRedactCaptureSecrets.set(enabled);
  updateLocals({ aiRedactCaptureSecrets: enabled }, { immediate: true });
}

function syncStatus(st: AgentApiStatus): void {
  agentApiStatus.set(st);
  if (st.historySeq !== lastHistorySeq) {
    lastHistorySeq = st.historySeq;
    agentApiHistory.set(AgentApi.getHistory());
  }
}

export function setAgentApiEnabled(enabled: boolean): AgentApiActionResult {
  const res = AgentApi.setEnabled(enabled, true);
  syncStatus(res.status);
  pushToast({
    title: res.ok ? (enabled ? "已开启本地 AI API" : "已关闭本地 AI API") : "AI API 切换失败",
    description: res.message,
    tone: res.ok ? (enabled ? "success" : "info") : "destructive",
  });
  return res;
}

export function refreshAgentApiStatus(): AgentApiStatus {
  const st = AgentApi.getStatus();
  syncStatus(st);
  return st;
}

export function refreshAgentApiHistory(): ApiHistoryEntry[] {
  const st = AgentApi.getStatus();
  lastHistorySeq = st.historySeq;
  agentApiStatus.set(st);
  const items = AgentApi.getHistory();
  agentApiHistory.set(items);
  return items;
}

export function pollAgentApiHistoryIfChanged(): void {
  const cur = agentApiStatus();
  if (!cur.running && !cur.enabled) return;
  const st = AgentApi.getStatus();
  if (
    st.historySeq !== lastHistorySeq ||
    st.running !== cur.running ||
    st.boundPort !== cur.boundPort
  ) {
    syncStatus(st);
  }
}

export function clearAgentApiHistory(): void {
  const st = AgentApi.clearHistory();
  lastHistorySeq = st.historySeq;
  agentApiStatus.set(st);
  agentApiHistory.set([]);
  pushToast({ title: "已清空 API 请求历史", tone: "info" });
}

export function installAgentSkill(): AgentApiActionResult {
  return installAgentSkillTarget("agents", "~/.agents");
}

export function uninstallAgentSkill(): AgentApiActionResult {
  return uninstallAgentSkillTarget("agents", "~/.agents");
}

export function installAgentSkillTarget(targetId: string, label?: string): AgentApiActionResult {
  const res = AgentApi.installSkillTarget(targetId);
  syncStatus(res.status);
  pushToast({
    title: res.ok
      ? `已安装 / 更新 ${label ?? targetId} Skill`
      : `安装 ${label ?? targetId} Skill 失败`,
    description: res.message,
    tone: res.ok ? "success" : "destructive",
  });
  return res;
}

export function uninstallAgentSkillTarget(targetId: string, label?: string): AgentApiActionResult {
  const res = AgentApi.uninstallSkillTarget(targetId);
  syncStatus(res.status);
  pushToast({
    title: res.ok
      ? `已移除 ${label ?? targetId} Skill`
      : `移除 ${label ?? targetId} Skill 失败`,
    description: res.message,
    tone: res.ok ? "info" : "destructive",
  });
  return res;
}

export async function installAgentSkillToCustomDir(): Promise<AgentApiActionResult | null> {
  const picked = await pickDirectoryPath();
  if (!picked) return null;
  const res = AgentApi.installSkillToCustomDir(picked);
  syncStatus(res.status);
  pushToast({
    title: res.ok ? "已安装 MioWire Skill 到自定义目录" : "安装到自定义目录失败",
    description: res.message,
    tone: res.ok ? "success" : "destructive",
  });
  return res;
}

export function openAgentSkillDir(dirPath: string): void {
  const res = AgentApi.openSkillDir(dirPath);
  if (!res.ok) {
    pushToast({
      title: "无法打开 Skill 目录",
      description: res.message,
      tone: "warning",
    });
  }
}

export async function copyAgentSkillMarkdown(): Promise<void> {
  await Clipboard.write({ text: AgentApi.renderSkill() });
  pushToast({
    title: "已复制 SKILL.md 内容",
    description: "可直接粘贴到任意支持 Skill 的 AI 工具中使用",
    tone: "success",
  });
}

export async function copyAgentBaseUrl(): Promise<void> {
  const st = agentApiStatus();
  await Clipboard.write({ text: st.baseUrl });
  pushToast({
    title: st.running ? `已复制 ${st.baseUrl}` : "已复制默认地址（服务尚未开启）",
    tone: "success",
  });
}

// ============================================================================
// Tool Argument Helpers
// ============================================================================

type JsonObj = Record<string, unknown>;

function asOptString(args: JsonObj, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "string") return v;
  }
  return undefined;
}

function asOptBool(args: JsonObj, ...keys: string[]): boolean | undefined {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "boolean") return v;
  }
  return undefined;
}

function asOptNum(args: JsonObj, ...keys: string[]): number | undefined {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return undefined;
}

function hasAnyKey(args: JsonObj, keys: string[]): boolean {
  return keys.some((k) => Object.prototype.hasOwnProperty.call(args, k));
}

function asOptStringArray(args: JsonObj, ...keys: string[]): string[] | undefined {
  for (const k of keys) {
    const v = args[k];
    if (Array.isArray(v)) {
      return v.filter((x): x is string => typeof x === "string").map((s) => s.trim()).filter(Boolean);
    }
  }
  return undefined;
}

const EXACT_SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-csrf-token",
  "x-xsrf-token",
]);

function isSensitiveHeaderName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (EXACT_SENSITIVE_HEADERS.has(lower)) return true;
  return (
    lower.includes("api-key") ||
    lower.includes("apikey") ||
    lower.includes("token") ||
    lower.includes("secret") ||
    lower.includes("password") ||
    lower.includes("passwd")
  );
}

function maskHeaderValue(name: string, value: string): string {
  const lower = name.trim().toLowerCase();
  if (lower.includes("authorization")) {
    const trimmed = value.trim();
    const spaceIdx = trimmed.indexOf(" ");
    if (spaceIdx > 0 && spaceIdx < 16) {
      const scheme = trimmed.slice(0, spaceIdx);
      return `${scheme} [REDACTED]`;
    }
  }
  return "[REDACTED]";
}

function isSensitiveQueryParam(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower === "auth" ||
    lower === "sig" ||
    lower === "signature" ||
    lower.includes("token") ||
    lower.includes("api_key") ||
    lower.includes("apikey") ||
    lower.includes("secret") ||
    lower.includes("password") ||
    lower.includes("passwd")
  );
}

function redactHeadersList(headers: CaptureHeaderEntry[], redact: boolean): CaptureHeaderEntry[] {
  if (!redact) return headers;
  return headers.map((h) =>
    isSensitiveHeaderName(h.name) ? { name: h.name, value: maskHeaderValue(h.name, h.value) } : h,
  );
}

function redactCookiesList(cookies: CaptureHeaderEntry[], redact: boolean): CaptureHeaderEntry[] {
  if (!redact) return cookies;
  return cookies.map((c) => ({ name: c.name, value: "[REDACTED]" }));
}

function redactQueryList(params: CaptureHeaderEntry[], redact: boolean): CaptureHeaderEntry[] {
  if (!redact) return params;
  return params.map((p) =>
    isSensitiveQueryParam(p.name) ? { name: p.name, value: "[REDACTED]" } : p,
  );
}

function redactUrlQueryParams(raw: string): string {
  const qIdx = raw.indexOf("?");
  if (qIdx < 0) return raw;
  const hashIdx = raw.indexOf("#", qIdx);
  const base = raw.slice(0, qIdx + 1);
  const query = hashIdx >= 0 ? raw.slice(qIdx + 1, hashIdx) : raw.slice(qIdx + 1);
  const fragment = hashIdx >= 0 ? raw.slice(hashIdx) : "";
  const redactedQuery = query
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq <= 0) return part;
      const rawKey = part.slice(0, eq);
      let decodedKey = rawKey;
      try {
        decodedKey = decodeURIComponent(rawKey);
      } catch {
        // Keep raw key if malformed percent encoding
      }
      if (isSensitiveQueryParam(decodedKey)) {
        return `${rawKey}=[REDACTED]`;
      }
      return part;
    })
    .join("&");
  return `${base}${redactedQuery}${fragment}`;
}

function formatBodyForAi(b: CaptureBodyView, maxChars: number) {
  let aiTruncated = false;
  const clampText = (s: string) => {
    if (s.length <= maxChars) return s;
    aiTruncated = true;
    return `${s.slice(0, maxChars)}\n…[truncated at ${maxChars} chars]`;
  };
  const text = clampText(b.text ?? "");
  const prettyJson =
    typeof b.prettyJson === "string" && b.prettyJson.length > 0 ? clampText(b.prettyJson) : null;
  const hexPreview =
    b.isBinary && b.hexPreview
      ? b.hexPreview.length > 2048
        ? `${b.hexPreview.slice(0, 2048)}…`
        : b.hexPreview
      : "";
  return {
    sizeBytes: b.sizeBytes,
    truncated: b.truncated || aiTruncated,
    aiTruncated,
    isBinary: b.isBinary,
    contentEncoding: b.contentEncoding,
    contentType: b.contentType,
    text,
    prettyJson,
    hexPreview,
    hasImagePreview: Boolean(b.imageDataUri),
    imageWidth: b.imageWidth ?? null,
    imageHeight: b.imageHeight ?? null,
  };
}

function redactCurlCommand(curl: string, detail: CaptureFlowDetail | null): string {
  let out = curl;
  if (detail) {
    const redactedUrl = redactUrlQueryParams(detail.summary.url);
    if (redactedUrl !== detail.summary.url) {
      out = out.split(detail.summary.url).join(redactedUrl);
    }
    for (const h of detail.requestHeaders) {
      if (!isSensitiveHeaderName(h.name)) continue;
      const val = h.value.trim();
      if (val.length < 4) continue;
      const masked = maskHeaderValue(h.name, val);
      out = out.split(val).join(masked);
      const sqEscaped = val.replace(/'/g, "'\\''");
      if (sqEscaped !== val) {
        out = out.split(sqEscaped).join(masked);
      }
    }
  }
  const redactHeaderMatch = (full: string, prefix: string, name: string, value: string, suffix: string) => {
    if (!isSensitiveHeaderName(name)) return full;
    return `${prefix}${name}: ${maskHeaderValue(name, value)}${suffix}`;
  };
  out = out.replace(
    /((?:^|\s)(?:-H|--header)\s+')([^':\r\n]+)\s*:\s*([^']*)(')/gi,
    redactHeaderMatch,
  );
  out = out.replace(
    /((?:^|\s)(?:-H|--header)\s+")([^":\r\n]+)\s*:\s*([^"]*)(")/gi,
    redactHeaderMatch,
  );
  return out;
}

function parseHeadersInput(raw: unknown): CaptureHeaderEntry[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const out: CaptureHeaderEntry[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const obj = item as JsonObj;
        const name = typeof obj.name === "string" ? obj.name.trim() : "";
        const value = typeof obj.value === "string" ? obj.value : String(obj.value ?? "");
        if (name) out.push({ name, value });
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as JsonObj)) {
      const name = k.trim();
      if (!name || v === undefined || v === null) continue;
      out.push({ name, value: typeof v === "string" ? v : String(v) });
    }
    return out;
  }
  throw new CapabilityError(400, "validation_error", "`headers` 必须是对象或 `{ name, value }[]` 数组");
}

function sanitizeCaptureConfigForAi(cfg: CaptureClientConfig) {
  return {
    port: cfg.port,
    systemProxy: cfg.systemProxy,
    decryptHttps: cfg.decryptHttps,
    stripAltSvc: cfg.stripAltSvc,
    blockQuicUdp443: cfg.blockQuicUdp443,
    upstreamMode: cfg.upstreamMode,
    upstreamHost: cfg.upstreamHost,
    upstreamPort: cfg.upstreamPort,
    upstreamUsername: cfg.upstreamUsername,
    hasUpstreamPassword: Boolean(cfg.upstreamPassword),
    upstreamBypass: cfg.upstreamBypass,
    bypassHosts: cfg.bypassHosts,
    maxFlows: cfg.maxFlows,
  };
}

function buildCaptureConfigPatch(args: JsonObj): Partial<CaptureClientConfig> {
  const patch: Partial<CaptureClientConfig> = {};
  const port = asOptNum(args, "port");
  if (port !== undefined) patch.port = Math.max(1024, Math.min(65535, Math.round(port)));
  const sysProxy = asOptBool(args, "system_proxy", "systemProxy");
  if (sysProxy !== undefined) patch.systemProxy = sysProxy;
  const decrypt = asOptBool(args, "decrypt_https", "decryptHttps");
  if (decrypt !== undefined) patch.decryptHttps = decrypt;
  const stripAltSvc = asOptBool(args, "strip_alt_svc", "stripAltSvc");
  if (stripAltSvc !== undefined) patch.stripAltSvc = stripAltSvc;
  const blockQuic = asOptBool(args, "block_quic_udp443", "blockQuicUdp443");
  if (blockQuic !== undefined) patch.blockQuicUdp443 = blockQuic;
  const upMode = asOptString(args, "upstream_mode", "upstreamMode");
  if (upMode !== undefined) {
    if (upMode !== "direct" && upMode !== "http" && upMode !== "socks5") {
      throw new CapabilityError(400, "validation_error", "`upstream_mode` 仅支持 direct | http | socks5");
    }
    patch.upstreamMode = upMode;
  }
  const upHost = asOptString(args, "upstream_host", "upstreamHost");
  if (upHost !== undefined) patch.upstreamHost = upHost.trim() || "127.0.0.1";
  const upPort = asOptNum(args, "upstream_port", "upstreamPort");
  if (upPort !== undefined) patch.upstreamPort = Math.max(1, Math.min(65535, Math.round(upPort)));
  const bypassHosts = asOptStringArray(args, "bypass_hosts", "bypassHosts");
  if (bypassHosts !== undefined) patch.bypassHosts = bypassHosts;
  return patch;
}

const INLINE_PIPE_KEYS = [
  "action",
  "block_direction",
  "impairment_direction",
  "sync_speed_limits",
  "down_kbps",
  "down_mbps",
  "down_bps",
  "up_kbps",
  "up_mbps",
  "up_bps",
  "latency_ms",
  "jitter_ms",
  "loss_pct",
  "out_of_order_pct",
  "duplicate_pct",
  "buffer_bytes",
  "burst_loss",
  "inbound",
  "outbound",
];

function patchChannelSpec(
  base: PipeChannelSpec,
  src: JsonObj,
  dir: "inbound" | "outbound",
): PipeChannelSpec {
  const next: PipeChannelSpec = {
    ...base,
    burstLoss: { ...base.burstLoss },
  };

  if (dir === "inbound") {
    if (Object.prototype.hasOwnProperty.call(src, "down_bps")) {
      const v = src.down_bps;
      next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v)));
    } else if (Object.prototype.hasOwnProperty.call(src, "down_mbps")) {
      const v = src.down_mbps;
      next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v) * 1024 * 1024));
    } else if (Object.prototype.hasOwnProperty.call(src, "down_kbps")) {
      const v = src.down_kbps;
      next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v) * 1024));
    }
  } else {
    if (Object.prototype.hasOwnProperty.call(src, "up_bps")) {
      const v = src.up_bps;
      next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v)));
    } else if (Object.prototype.hasOwnProperty.call(src, "up_mbps")) {
      const v = src.up_mbps;
      next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v) * 1024 * 1024));
    } else if (Object.prototype.hasOwnProperty.call(src, "up_kbps")) {
      const v = src.up_kbps;
      next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v) * 1024));
    }
  }

  if (Object.prototype.hasOwnProperty.call(src, "bandwidth_bps")) {
    const v = src.bandwidth_bps;
    next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v)));
  } else if (Object.prototype.hasOwnProperty.call(src, "bandwidth_mbps")) {
    const v = src.bandwidth_mbps;
    next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v) * 1024 * 1024));
  } else if (Object.prototype.hasOwnProperty.call(src, "bandwidth_kbps")) {
    const v = src.bandwidth_kbps;
    next.bandwidthBps = v === null ? null : Math.max(1, Math.round(Number(v) * 1024));
  }

  const lat = asOptNum(src, "latency_ms", "latencyMs");
  if (lat !== undefined) next.latencyMs = Math.max(0, Math.min(10_000, Math.round(lat)));

  const jit = asOptNum(src, "jitter_ms", "jitterMs");
  if (jit !== undefined) next.jitterMs = Math.max(0, Math.min(5_000, Math.round(jit)));

  const loss = asOptNum(src, "loss_pct", "lossPct");
  if (loss !== undefined) next.lossPct = Math.max(0, Math.min(100, Math.round(loss * 10) / 10));

  const ooo = asOptNum(src, "out_of_order_pct", "outOfOrderPct");
  if (ooo !== undefined) next.outOfOrderPct = Math.max(0, Math.min(100, Math.round(ooo * 10) / 10));

  const dup = asOptNum(src, "duplicate_pct", "duplicatePct");
  if (dup !== undefined) next.duplicatePct = Math.max(0, Math.min(100, Math.round(dup * 10) / 10));

  const buf = asOptNum(src, "buffer_bytes", "bufferBytes");
  if (buf !== undefined) next.bufferBytes = Math.max(4096, Math.round(buf));

  const burst = src.burst_loss ?? src.burstLoss;
  if (burst && typeof burst === "object" && !Array.isArray(burst)) {
    const b = burst as JsonObj;
    const enabled = asOptBool(b, "enabled");
    const enter = asOptNum(b, "enter_burst_pct", "enterBurstPct");
    const stay = asOptNum(b, "stay_burst_pct", "stayBurstPct");
    const bLoss = asOptNum(b, "burst_loss_pct", "burstLossPct");
    const stallEvery = asOptNum(b, "periodic_stall_every_ms", "periodicStallEveryMs");
    const stallDur = asOptNum(b, "periodic_stall_dur_ms", "periodicStallDurMs");
    const nextBurst: BurstLossSpec = { ...next.burstLoss };
    if (enabled !== undefined) nextBurst.enabled = enabled;
    if (enter !== undefined) nextBurst.enterBurstPct = Math.max(0, Math.min(100, enter));
    if (stay !== undefined) nextBurst.stayBurstPct = Math.max(0, Math.min(100, stay));
    if (bLoss !== undefined) nextBurst.burstLossPct = Math.max(0, Math.min(100, bLoss));
    if (stallEvery !== undefined) nextBurst.periodicStallEveryMs = Math.max(0, Math.round(stallEvery));
    if (stallDur !== undefined) nextBurst.periodicStallDurMs = Math.max(0, Math.round(stallDur));
    next.burstLoss = nextBurst;
  }

  return next;
}

function patchDirectionalPipe(base: DirectionalPipe, args: JsonObj): DirectionalPipe {
  const next = cloneDirectionalPipe(base);

  const action = asOptString(args, "action");
  if (action === "allow" || action === "block") next.action = action as PipeAction;

  const blockDir = asOptString(args, "block_direction", "blockDirection");
  if (blockDir === "both" || blockDir === "outbound" || blockDir === "inbound") {
    next.blockDirection = blockDir as BlockDirection;
  }

  const impDir = asOptString(args, "impairment_direction", "impairmentDirection");
  if (impDir === "both" || impDir === "inbound" || impDir === "outbound") {
    next.impairmentDirection = impDir as ImpairmentDirection;
  }

  const syncLimits = asOptBool(args, "sync_speed_limits", "syncSpeedLimits");
  if (syncLimits !== undefined) next.syncSpeedLimits = syncLimits;

  next.inbound = patchChannelSpec(next.inbound, args, "inbound");
  next.outbound = patchChannelSpec(next.outbound, args, "outbound");

  if (args.inbound && typeof args.inbound === "object" && !Array.isArray(args.inbound)) {
    next.inbound = patchChannelSpec(next.inbound, args.inbound as JsonObj, "inbound");
  }
  if (args.outbound && typeof args.outbound === "object" && !Array.isArray(args.outbound)) {
    next.outbound = patchChannelSpec(next.outbound, args.outbound as JsonObj, "outbound");
  }
  return next;
}

function findPipeByArgs(args: JsonObj): PipeGroup | null {
  const id = asOptString(args, "pipe_id", "pipeId", "id");
  const name = asOptString(args, "pipe_name", "pipeName");
  if (id) {
    return pipes().find((p) => p.id === id) ?? null;
  }
  if (name) {
    const low = name.trim().toLowerCase();
    return pipes().find((p) => p.name.trim().toLowerCase() === low) ?? null;
  }
  return null;
}

function findAppByArgs(args: JsonObj): AppRule | null {
  const id = asOptString(args, "app_id", "appId", "id");
  const name = asOptString(args, "name", "app_name", "appName");
  if (id) {
    return apps().find((a) => a.id === id) ?? null;
  }
  if (name) {
    const low = name.trim().toLowerCase();
    return (
      apps().find((a) => a.name.trim().toLowerCase() === low) ??
      apps().find((a) => a.exePath.trim().toLowerCase() === low) ??
      null
    );
  }
  return null;
}

function findRuleByArgs(args: JsonObj): FilterRule | null {
  const id = asOptString(args, "rule_id", "ruleId", "id");
  const name = asOptString(args, "name", "rule_name", "ruleName");
  if (id) {
    return rules().find((r) => r.id === id) ?? null;
  }
  if (name) {
    const low = name.trim().toLowerCase();
    return rules().find((r) => r.name.trim().toLowerCase() === low) ?? null;
  }
  return null;
}

function serializePipe(p: PipeGroup) {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    colorRole: p.colorRole,
    builtin: p.builtin,
    enabled: p.enabled,
    bandwidthMode: p.bandwidthMode,
    expiresAt: p.expiresAt,
    summary: formatPipeSummary(p.pipe),
    pipe: p.pipe,
  };
}

function serializeApp(a: AppRule) {
  const group = a.pipeGroupId ? pipes().find((p) => p.id === a.pipeGroupId) ?? null : null;
  const resolved = resolveBindingPipe(a.binding, pipes(), group);
  const rt = getAppRuntime(a);
  return {
    id: a.id,
    name: a.name,
    exePath: a.exePath,
    isWildcard: a.isWildcard,
    enabled: a.enabled,
    expiresAt: a.expiresAt,
    includeChildren: a.includeChildren,
    childBucketMode: a.childBucketMode,
    pipeGroupId: a.pipeGroupId,
    pipeGroupName: group?.name ?? null,
    binding: a.binding,
    effectiveSummary: resolved.pipe ? formatPipeSummary(resolved.pipe) : "直通",
    running: rt.running,
    mainPid: rt.mainPid,
    childCount: rt.childTree.length,
  };
}

function serializeRule(r: FilterRule) {
  const resolved = resolveBindingPipe(r.binding, pipes(), null);
  return {
    id: r.id,
    name: r.name,
    enabled: r.enabled,
    priority: r.priority,
    expiresAt: r.expiresAt,
    mode: r.mode,
    expression: r.expression,
    conflictMode: r.conflictMode,
    binding: r.binding,
    boundPipeName: resolved.sourceName,
    effectiveSummary: resolved.pipe ? formatPipeSummary(resolved.pipe) : "未配置",
    hitCount: r.hitCount,
  };
}

// ============================================================================
// 22-Tool Synchronous/Async Dispatcher
// ============================================================================

async function dispatchTool(tool: string, args: JsonObj): Promise<unknown> {
  switch (tool) {
    case "get_status": {
      return {
        engineRunning: engineRunning(),
        globalBypass: globalBypass(),
        globalExpiresAt: globalExpiresAt(),
        helperInstalled: helperInstalled(),
        activeTab: activeTab(),
        liveDownBps: systemLiveDownBps(),
        liveUpBps: systemLiveUpBps(),
        pipeCount: pipes().length,
        enabledPipeCount: pipes().filter((p) => p.enabled).length,
        appCount: apps().length,
        enabledAppCount: apps().filter((a) => a.enabled).length,
        ruleCount: rules().length,
        enabledRuleCount: rules().filter((r) => r.enabled).length,
        connectionCount: connections().length,
        api: agentApiStatus(),
      };
    }

    case "set_engine_state": {
      const running = asOptBool(args, "engine_running", "engineRunning");
      const bypass = asOptBool(args, "global_bypass", "globalBypass");
      if (running !== undefined) engineRunning.set(running);
      if (bypass !== undefined) globalBypass.set(bypass);
      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setGlobalCountdown(mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }
      pushToast({
        title: "AI 已更新全局引擎状态",
        description: `${engineRunning() ? "运行中" : "已停止"} · ${globalBypass() ? "控流已暂停" : "控流生效"}`,
        tone: "info",
      });
      return {
        engineRunning: engineRunning(),
        globalBypass: globalBypass(),
        globalExpiresAt: globalExpiresAt(),
      };
    }

    case "get_preferences": {
      return preferences();
    }

    case "update_preferences": {
      const patch: Partial<AppPreferences> = {};
      const lang = asOptString(args, "language");
      if (lang === "zh-CN" || lang === "en-US") patch.language = lang;
      const app = asOptString(args, "appearance");
      if (app === "system" || app === "light" || app === "dark") patch.appearance = app;
      const accent = asOptString(args, "accentColor", "accent_color");
      if (
        accent === "blue" ||
        accent === "graphite" ||
        accent === "purple" ||
        accent === "orange" ||
        accent === "green"
      ) {
        patch.accentColor = accent;
      }
      const backdrop = asOptString(args, "windowBackdrop", "window_backdrop");
      if (backdrop === "auto" || backdrop === "mica" || backdrop === "acrylic" || backdrop === "none") {
        patch.windowBackdrop = backdrop;
      }
      const minTray = asOptBool(args, "minimizeToTray", "minimize_to_tray");
      if (minTray !== undefined) patch.minimizeToTray = minTray;
      const bLan = asOptBool(args, "bypassLan", "bypass_lan");
      if (bLan !== undefined) patch.bypassLan = bLan;
      const bLoopback = asOptBool(args, "bypassLoopback", "bypass_loopback");
      if (bLoopback !== undefined) patch.bypassLoopback = bLoopback;
      const bDns = asOptBool(args, "bypassDns", "bypass_dns");
      if (bDns !== undefined) patch.bypassDns = bDns;
      const queueMb = asOptNum(args, "maxQueueMb", "max_queue_mb");
      if (queueMb !== undefined) patch.maxQueueMb = Math.max(16, Math.min(512, Math.round(queueMb)));
      const confirm = asOptBool(args, "confirmDangerousRules", "confirm_dangerous_rules");
      if (confirm !== undefined) patch.confirmDangerousRules = confirm;
      const defConflict = asOptString(args, "defaultConflictMode", "default_conflict_mode");
      if (defConflict === "override" || defConflict === "stack") patch.defaultConflictMode = defConflict;

      updatePreferences(patch);
      pushToast({ title: "AI 已更新偏好设置", tone: "info" });
      return preferences();
    }

    case "list_pipes": {
      return pipes().map(serializePipe);
    }

    case "create_pipe": {
      const name = asOptString(args, "name")?.trim();
      if (!name) throw new Error("缺少管道名称 `name`");
      const prevSelected = selectedPipeId();
      const blank = defaultDirectionalPipe();
      const configuredPipe = patchDirectionalPipe(blank, args);

      const created = createPipeGroup(configuredPipe, name);
      if (selectedPipeId() !== prevSelected) {
        selectedPipeId.set(prevSelected);
      }

      const desc = asOptString(args, "description");
      const enabled = asOptBool(args, "enabled");
      const bwMode = asOptString(args, "bandwidth_mode", "bandwidthMode");
      const color = asOptString(args, "color_role", "colorRole");

      updatePipeGroup(created.id, (prev) => ({
        ...prev,
        description: desc ?? `由 AI 创建 · ${formatPipeSummary(configuredPipe)}`,
        enabled: enabled ?? true,
        bandwidthMode: bwMode === "shared" ? "shared" : "perMember",
        colorRole:
          color === "primary" ||
          color === "success" ||
          color === "warning" ||
          color === "destructive" ||
          color === "chart-5"
            ? (color as PipeColorRole)
            : "primary",
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("pipe", created.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const finalPipe = pipes().find((p) => p.id === created.id)!;
      pushToast({
        title: `AI 已创建管道「${finalPipe.name}」`,
        description: formatPipeSummary(finalPipe.pipe),
        tone: "success",
      });
      return serializePipe(finalPipe);
    }

    case "update_pipe": {
      const target = findPipeByArgs(args);
      if (!target) throw new Error("未找到指定管道（请提供正确的 pipe_id 或 pipe_name）");

      const newName = asOptString(args, "name")?.trim();
      const desc = asOptString(args, "description");
      const enabled = asOptBool(args, "enabled");
      const bwMode = asOptString(args, "bandwidth_mode", "bandwidthMode");
      const color = asOptString(args, "color_role", "colorRole");
      const nextPipe = hasAnyKey(args, INLINE_PIPE_KEYS)
        ? patchDirectionalPipe(target.pipe, args)
        : target.pipe;

      updatePipeGroup(target.id, (prev) => ({
        ...prev,
        name: newName || prev.name,
        description: desc ?? prev.description,
        enabled: enabled ?? prev.enabled,
        bandwidthMode:
          bwMode === "shared" || bwMode === "perMember"
            ? (bwMode as GroupBandwidthMode)
            : prev.bandwidthMode,
        colorRole:
          color === "primary" ||
          color === "success" ||
          color === "warning" ||
          color === "destructive" ||
          color === "chart-5"
            ? (color as PipeColorRole)
            : prev.colorRole,
        pipe: nextPipe,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("pipe", target.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const updated = pipes().find((p) => p.id === target.id)!;
      pushToast({
        title: `AI 已更新管道「${updated.name}」`,
        description: formatPipeSummary(updated.pipe),
        tone: "info",
      });
      return serializePipe(updated);
    }

    case "delete_pipe": {
      const target = findPipeByArgs(args);
      if (!target) throw new Error("未找到要删除的管道");
      deletePipeGroup(target.id);
      return { deletedId: target.id, name: target.name };
    }

    case "list_apps": {
      return apps().map(serializeApp);
    }

    case "list_running_processes": {
      const refresh = asOptBool(args, "refresh") ?? runningProcesses().length === 0;
      if (refresh) {
        await refreshRunningProcesses();
      }
      const q = (asOptString(args, "query") ?? "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(200, Math.round(asOptNum(args, "limit") ?? 50)));
      return runningProcesses()
        .filter(
          (p) =>
            !q ||
            p.name.toLowerCase().includes(q) ||
            p.exePath.toLowerCase().includes(q) ||
            String(p.pid).includes(q),
        )
        .slice(0, limit);
    }

    case "add_app": {
      const name = asOptString(args, "name", "app_name")?.trim();
      const exePathArg = asOptString(args, "exe_path", "exePath")?.trim();
      if (!name && !exePathArg) {
        throw new Error("请提供应用名 `name`（如 chrome.exe）或 `exe_path`");
      }

      const upsert = asOptBool(args, "upsert") ?? true;
      const existing = upsert
        ? apps().find(
            (a) =>
              (name && a.name.toLowerCase() === name.toLowerCase()) ||
              (exePathArg && a.exePath.toLowerCase() === exePathArg.toLowerCase()),
          ) ?? null
        : null;

      let boundPipe: PipeGroup | null = null;
      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        boundPipe = findPipeByArgs(args);
        if (!boundPipe && args.pipe_id !== null && args.pipe_name !== null) {
          throw new Error("指定的绑定管道不存在");
        }
      }

      if (existing) {
        return await dispatchTool("update_app", { ...args, app_id: existing.id });
      }

      const isWildcard =
        asOptBool(args, "is_wildcard", "isWildcard") ??
        Boolean(exePathArg?.includes("*") || name?.includes("*"));

      let created: AppRule;
      if (!exePathArg || (!exePathArg.includes("\\") && !exePathArg.includes("/") && !isWildcard)) {
        const matchedProc = runningProcesses().find(
          (p) => p.name.toLowerCase() === (name ?? exePathArg ?? "").toLowerCase(),
        );
        created = addAppFromProcess(
          matchedProc ?? {
            name: name ?? exePathArg!,
            exePath: exePathArg ?? name!,
            pid: 0,
            childCount: 0,
          },
          boundPipe?.id ?? null,
          { openDetail: false },
        );
      } else {
        created = addCustomAppPath(exePathArg, isWildcard, boundPipe?.id ?? null, {
          openDetail: false,
        });
      }

      const includeChildren = asOptBool(args, "include_children", "includeChildren");
      const childMode = asOptString(args, "child_bucket_mode", "childBucketMode");
      const enabled = asOptBool(args, "enabled");
      const hasInline = hasAnyKey(args, INLINE_PIPE_KEYS);

      const inlineBase = hasInline
        ? cloneDirectionalPipe(
            created.binding.kind === "custom"
              ? created.binding.pipe
              : boundPipe
                ? boundPipe.pipe
                : defaultDirectionalPipe(),
          )
        : null;
      const customPipe = inlineBase ? patchDirectionalPipe(inlineBase, args) : null;

      updateAppRule(created.id, (prev) => ({
        ...prev,
        enabled: enabled ?? prev.enabled,
        includeChildren: includeChildren ?? prev.includeChildren,
        childBucketMode:
          childMode === "perProcess" || childMode === "sharedWithParent"
            ? (childMode as ChildBucketMode)
            : prev.childBucketMode,
        binding: customPipe
          ? { kind: "custom", pipe: customPipe }
          : boundPipe
            ? { kind: "followPipeGroup" }
            : prev.binding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("app", created.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const finalApp = apps().find((a) => a.id === created.id)!;
      pushToast({
        title: `AI 已配置应用 ${finalApp.name}`,
        description: serializeApp(finalApp).effectiveSummary,
        tone: "success",
      });
      return serializeApp(finalApp);
    }

    case "update_app": {
      const target = findAppByArgs(args);
      if (!target) throw new Error("未找到指定应用规则");

      const enabled = asOptBool(args, "enabled");
      const includeChildren = asOptBool(args, "include_children", "includeChildren");
      const childMode = asOptString(args, "child_bucket_mode", "childBucketMode");
      const followPipe = asOptBool(args, "follow_pipe", "followPipe");

      let nextGroupId = target.pipeGroupId;
      let nextBinding = target.binding;

      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        if (args.pipe_id === null || args.pipe_name === null) {
          nextGroupId = null;
          if (nextBinding.kind !== "custom") {
            const curEff =
              resolveBindingPipe(
                target.binding,
                pipes(),
                target.pipeGroupId ? pipes().find((p) => p.id === target.pipeGroupId) ?? null : null,
              ).pipe ?? defaultDirectionalPipe();
            nextBinding = { kind: "custom", pipe: cloneDirectionalPipe(curEff) };
          }
        } else {
          const boundPipe = findPipeByArgs(args);
          if (!boundPipe) throw new Error("指定的管道不存在");
          nextGroupId = boundPipe.id;
          nextBinding = { kind: "followPipeGroup" };
        }
      } else if (followPipe === true && nextGroupId) {
        nextBinding = { kind: "followPipeGroup" };
      }

      if (hasAnyKey(args, INLINE_PIPE_KEYS)) {
        const seed =
          nextBinding.kind === "custom"
            ? nextBinding.pipe
            : resolveBindingPipe(
                nextBinding,
                pipes(),
                nextGroupId ? pipes().find((p) => p.id === nextGroupId) ?? null : null,
              ).pipe ?? defaultDirectionalPipe();
        nextBinding = { kind: "custom", pipe: patchDirectionalPipe(seed, args) };
      }

      updateAppRule(target.id, (prev) => ({
        ...prev,
        enabled: enabled ?? prev.enabled,
        includeChildren: includeChildren ?? prev.includeChildren,
        childBucketMode:
          childMode === "perProcess" || childMode === "sharedWithParent"
            ? (childMode as ChildBucketMode)
            : prev.childBucketMode,
        pipeGroupId: nextGroupId,
        binding: nextBinding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("app", target.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const updated = apps().find((a) => a.id === target.id)!;
      pushToast({
        title: `AI 已更新应用 ${updated.name}`,
        description: serializeApp(updated).effectiveSummary,
        tone: "info",
      });
      return serializeApp(updated);
    }

    case "delete_app": {
      const target = findAppByArgs(args);
      if (!target) throw new Error("未找到要删除的应用");
      deleteAppRule(target.id);
      return { deletedId: target.id, name: target.name };
    }

    case "list_rules": {
      return [...rules()].sort((a, b) => a.priority - b.priority).map(serializeRule);
    }

    case "validate_expression": {
      const expr = asOptString(args, "expression")?.trim() ?? "";
      const v = validateExpression(expr);
      let matchedConnections = 0;
      if (v.valid && connections().length > 0) {
        matchedConnections = evaluateRuleAgainstConnections(v.normalized, connections()).filter(
          Boolean,
        ).length;
      }
      return {
        valid: v.valid,
        error: v.error ?? null,
        errorCol: v.errorCol,
        fieldCount: v.fieldCount,
        normalized: v.normalized,
        canRepresentInVisual: v.canRepresentInVisual,
        visualReason: v.visualReason ?? null,
        matchedConnections,
        totalConnections: connections().length,
      };
    }

    case "create_rule": {
      const name = asOptString(args, "name")?.trim();
      const exprRaw = asOptString(args, "expression")?.trim();
      if (!name) throw new Error("缺少规则名称 `name`");
      if (!exprRaw) throw new Error("缺少 Wirefilter 表达式 `expression`");

      const val = validateExpression(exprRaw);
      if (!val.valid) {
        throw new Error(`Wirefilter 表达式校验失败（第 ${val.errorCol} 列）: ${val.error}`);
      }

      let boundPipe: PipeGroup | null = null;
      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        boundPipe = findPipeByArgs(args);
        if (!boundPipe && args.pipe_id !== null && args.pipe_name !== null) {
          throw new Error("指定的绑定管道不存在");
        }
      }

      const conflictRaw = asOptString(args, "conflict_mode", "conflictMode");
      const conflictMode: RuleConflictMode =
        conflictRaw === "stack" || conflictRaw === "override"
          ? conflictRaw
          : preferences().defaultConflictMode;

      const prevSelected = selectedRuleId();
      const visualDraft = val.canRepresentInVisual && val.visualDraft ? val.visualDraft : defaultVisualDraft();
      const mode = val.canRepresentInVisual && val.visualDraft ? "visual" : "expression";

      const created = createFilterRule({
        name,
        mode,
        conflictMode,
        draft: visualDraft,
        expression: val.normalized,
        pipeId: boundPipe?.id,
      });
      if (selectedRuleId() !== prevSelected) {
        selectedRuleId.set(prevSelected);
      }

      const enabled = asOptBool(args, "enabled");
      const hasInline = hasAnyKey(args, INLINE_PIPE_KEYS);
      let customBinding: FilterRule["binding"] | undefined;
      if (hasInline || args.pipe_id === null || args.pipe_name === null) {
        const blank = defaultDirectionalPipe();
        customBinding = { kind: "custom", pipe: patchDirectionalPipe(blank, args) };
      }

      updateFilterRule(created.id, (prev) => ({
        ...prev,
        enabled: enabled ?? true,
        binding: customBinding ?? prev.binding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("rule", created.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const finalRule = rules().find((r) => r.id === created.id)!;
      pushToast({
        title: `AI 已创建规则 #${finalRule.priority}「${finalRule.name}」`,
        description: finalRule.expression,
        tone: "success",
      });
      return serializeRule(finalRule);
    }

    case "update_rule": {
      const target = findRuleByArgs(args);
      if (!target) throw new Error("未找到指定规则（请提供正确的 rule_id 或 name）");

      const newName = asOptString(args, "new_name", "newName")?.trim();
      const enabled = asOptBool(args, "enabled");
      const conflictRaw = asOptString(args, "conflict_mode", "conflictMode");
      const exprRaw = asOptString(args, "expression")?.trim();

      let nextExpr = target.expression;
      let nextMode = target.mode;
      let nextDraft = target.visualDraft;

      if (exprRaw !== undefined) {
        if (!exprRaw) throw new Error("`expression` 不能为空");
        const val = validateExpression(exprRaw);
        if (!val.valid) {
          throw new Error(`Wirefilter 表达式校验失败（第 ${val.errorCol} 列）: ${val.error}`);
        }
        nextExpr = val.normalized;
        if (val.canRepresentInVisual && val.visualDraft) {
          nextDraft = val.visualDraft;
          nextMode = "visual";
        } else {
          nextMode = "expression";
        }
      }

      let nextBinding = target.binding;
      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        if (args.pipe_id === null || args.pipe_name === null) {
          const curEff =
            resolveBindingPipe(target.binding, pipes(), null).pipe ??
            defaultDirectionalPipe();
          nextBinding = { kind: "custom", pipe: cloneDirectionalPipe(curEff) };
        } else {
          const boundPipe = findPipeByArgs(args);
          if (!boundPipe) throw new Error("指定的管道不存在");
          nextBinding = { kind: "pipeRef", pipeId: boundPipe.id };
        }
      }
      if (hasAnyKey(args, INLINE_PIPE_KEYS)) {
        const curEff =
          nextBinding.kind === "custom"
            ? nextBinding.pipe
            : resolveBindingPipe(nextBinding, pipes(), null).pipe ??
              defaultDirectionalPipe();
        nextBinding = { kind: "custom", pipe: patchDirectionalPipe(curEff, args) };
      }

      updateFilterRule(target.id, (prev) => ({
        ...prev,
        name: newName || prev.name,
        enabled: enabled ?? prev.enabled,
        expression: nextExpr,
        mode: nextMode,
        visualDraft: nextDraft,
        conflictMode:
          conflictRaw === "override" || conflictRaw === "stack" ? conflictRaw : prev.conflictMode,
        binding: nextBinding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("rule", target.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const updated = rules().find((r) => r.id === target.id)!;
      pushToast({
        title: `AI 已更新规则 #${updated.priority}「${updated.name}」`,
        tone: "info",
      });
      return serializeRule(updated);
    }

    case "reorder_rule": {
      const target = findRuleByArgs(args);
      if (!target) throw new Error("未找到指定规则");
      const desired = Math.max(1, Math.min(rules().length, Math.round(asOptNum(args, "priority") ?? 1)));
      const sorted = [...rules()].sort((a, b) => a.priority - b.priority);
      const curIdx = sorted.findIndex((r) => r.id === target.id);
      if (curIdx >= 0 && desired - 1 !== curIdx) {
        const step = desired - 1 > curIdx ? 1 : -1;
        const moves = Math.abs(desired - 1 - curIdx);
        for (let i = 0; i < moves; i += 1) {
          moveRulePriority(target.id, step);
        }
      }
      const updated = rules().find((r) => r.id === target.id)!;
      pushToast({ title: `AI 已调整规则「${updated.name}」优先级为 #${updated.priority}`, tone: "info" });
      return serializeRule(updated);
    }

    case "delete_rule": {
      const target = findRuleByArgs(args);
      if (!target) throw new Error("未找到要删除的规则");
      deleteFilterRule(target.id);
      return { deletedId: target.id, name: target.name };
    }

    case "list_connections": {
      const appFilter = (asOptString(args, "app") ?? "").trim().toLowerCase();
      const addrFilter = (asOptString(args, "remote_addr", "remoteAddr") ?? "").trim();
      const portFilter = asOptNum(args, "remote_port", "remotePort");
      const exprFilter = asOptString(args, "expression")?.trim();
      const limit = Math.max(1, Math.min(200, Math.round(asOptNum(args, "limit") ?? 50)));

      let list = connections();
      if (exprFilter) {
        const v = validateExpression(exprFilter);
        if (!v.valid) throw new Error(`过滤表达式无效: ${v.error}`);
        const mask = evaluateRuleAgainstConnections(v.normalized, list);
        list = list.filter((_, i) => Boolean(mask[i]));
      }
      const filtered = list
        .filter((c) => {
          if (appFilter && !c.appName.toLowerCase().includes(appFilter)) return false;
          if (addrFilter && !c.remoteAddr.includes(addrFilter)) return false;
          if (portFilter !== undefined && c.remotePort !== portFilter) return false;
          return true;
        })
        .slice(0, limit);

      return filtered.map((c) => {
        const evalRes = evaluateConnectionTrace(
          c,
          apps(),
          pipes(),
          rules(),
          preferences(),
          engineRunning(),
          globalBypass(),
        );
        return {
          ...c,
          evaluation: {
            blocked: evalRes.blocked,
            effectiveLabel: evalRes.effectiveLabel,
            effectiveDownCapBps: evalRes.effectiveDownCapBps,
            effectiveUpCapBps: evalRes.effectiveUpCapBps,
            effectiveLatencyMs: evalRes.effectiveLatencyMs,
            effectiveLossPct: evalRes.effectiveLossPct,
          },
        };
      });
    }

    case "trace_connection": {
      const connId = asOptString(args, "connection_id", "connectionId");
      let targetConn: LiveConnection | null = connId
        ? connections().find((c) => c.id === connId) ?? null
        : null;

      if (!targetConn) {
        const appName = asOptString(args, "app_name", "appName");
        const remoteAddr = asOptString(args, "remote_addr", "remoteAddr");
        const remotePort = asOptNum(args, "remote_port", "remotePort");
        if (!appName || !remoteAddr || remotePort === undefined) {
          throw new Error("请提供有效 `connection_id`，或提供 `{ app_name, remote_addr, remote_port }`");
        }
        const protoRaw = (asOptString(args, "protocol") ?? "TCP").toUpperCase();
        const protocol = protoRaw === "UDP" || protoRaw === "ICMP" ? protoRaw : "TCP";
        targetConn = {
          id: "synthetic",
          appName,
          exePath: appName,
          pid: 0,
          parentAppName: asOptString(args, "parent_app_name", "parentAppName") ?? null,
          protocol,
          localAddr: asOptString(args, "local_addr", "localAddr") ?? "127.0.0.1",
          localPort: Math.round(asOptNum(args, "local_port", "localPort") ?? 50000),
          remoteAddr,
          remotePort: Math.round(remotePort),
          remoteDomain: asOptString(args, "remote_domain", "remoteDomain") ?? null,
          isLan:
            asOptBool(args, "is_lan", "isLan") ??
            /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(remoteAddr),
          isDns: remotePort === 53,
          direction: asOptString(args, "direction") === "inbound" ? "inbound" : "outbound",
          demandDownBps: 0,
          demandUpBps: 0,
          liveDownBps: 0,
          liveUpBps: 0,
          injectedDelayedPkts: 0,
          injectedLostPkts: 0,
        };
      }

      return {
        connection: targetConn,
        trace: evaluateConnectionTrace(
          targetConn,
          apps(),
          pipes(),
          rules(),
          preferences(),
          engineRunning(),
          globalBypass(),
        ),
      };
    }

    case "export_config": {
      return {
        exportedAt: nowTickMs(),
        preferences: preferences(),
        pipes: pipes().map(serializePipe),
        apps: apps().map(serializeApp),
        rules: rules().map(serializeRule),
      };
    }

    case "get_capture_status": {
      refreshCaptureStatusSync();
      const status = captureStatus();
      const detectUpstreams = asOptBool(args, "detect_upstreams", "detectUpstreams") ?? false;
      const detectedUpstreams = detectUpstreams
        ? await CaptureProxy.detectUpstreamProxies()
        : undefined;
      return {
        status,
        config: sanitizeCaptureConfigForAi(captureConfig()),
        quic_block_active: captureQuicBlockActive(),
        credentials_redacted: aiRedactCaptureSecrets(),
        ...(detectedUpstreams !== undefined ? { detected_upstreams: detectedUpstreams } : {}),
      };
    }

    case "set_capture_state": {
      const running = asOptBool(args, "running");
      const recording = asOptBool(args, "recording");
      const switchUi = asOptBool(args, "switch_ui", "switchUi") ?? false;
      const prevCfg = captureConfig();
      const patch = buildCaptureConfigPatch(args);
      const hasPatch = Object.keys(patch).length > 0;

      if (running === true) {
        await startCaptureProxyAction(hasPatch ? patch : undefined);
      } else if (running === false) {
        if (hasPatch) updateCaptureConfigAction(patch);
        stopCaptureProxyAction();
      } else if (hasPatch) {
        const needsRestart =
          captureStatus().running &&
          ((patch.port !== undefined && patch.port !== prevCfg.port) ||
            (patch.systemProxy !== undefined && patch.systemProxy !== prevCfg.systemProxy) ||
            (patch.upstreamMode !== undefined && patch.upstreamMode !== prevCfg.upstreamMode) ||
            (patch.upstreamHost !== undefined && patch.upstreamHost !== prevCfg.upstreamHost) ||
            (patch.upstreamPort !== undefined && patch.upstreamPort !== prevCfg.upstreamPort));
        if (needsRestart) {
          await startCaptureProxyAction(patch);
        } else {
          updateCaptureConfigAction(patch);
        }
      }

      if (recording !== undefined) {
        const st = CaptureProxy.setRecording(recording);
        captureStatus.set(st);
      }
      if (switchUi) {
        switchAppMode("capture");
      }

      refreshCaptureStatusSync();
      const finalStatus = captureStatus();
      const finalCfg = captureConfig();
      const caWarning =
        finalStatus.running && finalStatus.decryptHttps && !finalStatus.caTrusted
          ? "当前尚未安装信任 MioWire Root CA，HTTPS 请求解密可能触发证书错误；请在 MioWire 抓包界面点击证书图标手动安装 Root CA。"
          : null;
      return {
        status: finalStatus,
        config: sanitizeCaptureConfigForAi(finalCfg),
        quic_block_active: captureQuicBlockActive(),
        credentials_redacted: aiRedactCaptureSecrets(),
        ...(caWarning ? { ca_warning: caWarning } : {}),
      };
    }

    case "list_capture_flows": {
      const search = asOptString(args, "search") ?? "";
      const searchBody = asOptBool(args, "search_body", "searchBody") ?? false;
      const category = asOptString(args, "category") ?? "all";
      const host = asOptString(args, "host") ?? "";
      const process = asOptString(args, "process") ?? "";
      const methodFilter = asOptString(args, "method")?.trim().toUpperCase();
      const statusMin = asOptNum(args, "status_min", "statusMin");
      const statusMax = asOptNum(args, "status_max", "statusMax");
      const onlyErrors = asOptBool(args, "only_errors", "onlyErrors") ?? false;
      const limit = Math.max(1, Math.min(100, Math.round(asOptNum(args, "limit") ?? 50)));

      const listRes = CaptureProxy.listFlows(
        JSON.stringify({
          search,
          searchBody,
          category,
          host,
          process,
          limit: 500,
        }),
      );

      let filtered = listRes.flows;
      if (methodFilter) {
        filtered = filtered.filter((f) => f.method.toUpperCase() === methodFilter);
      }
      if (statusMin !== undefined) {
        filtered = filtered.filter((f) => f.status >= statusMin);
      }
      if (statusMax !== undefined) {
        filtered = filtered.filter((f) => f.status <= statusMax);
      }
      if (onlyErrors) {
        filtered = filtered.filter((f) => f.status >= 400 || f.state === "error" || Boolean(f.error));
      }

      const redact = aiRedactCaptureSecrets();
      const returned = filtered.slice(0, limit).map((f) =>
        redact
          ? { ...f, url: redactUrlQueryParams(f.url), path: redactUrlQueryParams(f.path) }
          : f,
      );
      return {
        redacted: redact,
        revision: listRes.revision,
        total_count: listRes.totalCount,
        matched_count: filtered.length,
        returned_count: returned.length,
        flows: returned,
        domains: listRes.domains.slice(0, 20),
        processes: listRes.processes.slice(0, 20),
      };
    }

    case "get_capture_flow_detail": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      const detail = CaptureProxy.getFlowDetail(flowId);
      if (!detail) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }

      const selectInUi = asOptBool(args, "select_in_ui", "selectInUi") ?? false;
      if (selectInUi) {
        switchAppMode("capture");
        selectCaptureFlowAction(flowId);
      }

      const maxBodyChars = Math.max(
        1024,
        Math.min(65536, Math.round(asOptNum(args, "max_body_chars", "maxBodyChars") ?? 16384)),
      );
      const includeFrames = asOptBool(args, "include_frames", "includeFrames") ?? true;
      const redact = aiRedactCaptureSecrets();
      const summary = redact
        ? {
            ...detail.summary,
            url: redactUrlQueryParams(detail.summary.url),
            path: redactUrlQueryParams(detail.summary.path),
          }
        : detail.summary;

      return {
        redacted: redact,
        summary,
        requestHeaders: redactHeadersList(detail.requestHeaders, redact),
        responseHeaders: redactHeadersList(detail.responseHeaders, redact),
        queryParams: redactQueryList(detail.queryParams, redact),
        requestCookies: redactCookiesList(detail.requestCookies, redact),
        responseCookies: redactCookiesList(detail.responseCookies, redact),
        requestBody: formatBodyForAi(detail.requestBody, maxBodyChars),
        responseBody: formatBodyForAi(detail.responseBody, maxBodyChars),
        wsFrames: includeFrames ? detail.wsFrames.slice(0, 100) : [],
        sseEvents: includeFrames ? detail.sseEvents.slice(0, 100) : [],
        timing: detail.timing,
      };
    }

    case "clear_capture_flows": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      const clearAll = asOptBool(args, "all") ?? false;
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        if (flowId < 0 || !CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        deleteCaptureFlowAction(flowId);
        return {
          ok: true,
          deleted_flow_id: flowId,
          cleared_all: false,
          remaining_flows: captureStatus().flowCount,
        };
      }
      if (clearAll) {
        const before = captureStatus().flowCount;
        clearCaptureFlowsAction();
        return {
          ok: true,
          deleted_count: before,
          cleared_all: true,
          remaining_flows: captureStatus().flowCount,
        };
      }
      throw new CapabilityError(400, "validation_error", "请传入 `flow_id`（删除单条）或 `all: true`（清空全部）");
    }

    case "replay_capture_flow": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      const methodOverride = asOptString(args, "method")?.trim().toUpperCase();
      const urlOverride = asOptString(args, "url")?.trim();
      const headersOverride = parseHeadersInput(args.headers);
      const bodyOverride = asOptString(args, "body");

      let replayRes;
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        const orig = flowId >= 0 ? CaptureProxy.getFlowDetail(flowId) : null;
        if (!orig) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        const hasOverrides =
          methodOverride !== undefined ||
          urlOverride !== undefined ||
          headersOverride !== undefined ||
          bodyOverride !== undefined;
        if (!hasOverrides) {
          replayRes = await CaptureProxy.repeatFlow(flowId);
        } else {
          const skipNames = new Set([
            "host",
            "content-length",
            "content-encoding",
            "proxy-connection",
            "connection",
            "keep-alive",
          ]);
          const mergedHeaders: CaptureHeaderEntry[] = orig.requestHeaders.filter(
            (h) => !skipNames.has(h.name.toLowerCase()) && !h.name.startsWith(":"),
          );
          if (headersOverride) {
            for (const ov of headersOverride) {
              const lower = ov.name.toLowerCase();
              const idx = mergedHeaders.findIndex((x) => x.name.toLowerCase() === lower);
              if (idx >= 0) {
                mergedHeaders[idx] = { name: ov.name, value: ov.value };
              } else {
                mergedHeaders.push({ name: ov.name, value: ov.value });
              }
            }
          }
          replayRes = await CaptureProxy.replayRequest(
            JSON.stringify({
              method: methodOverride || orig.summary.method.toUpperCase() || "GET",
              url: urlOverride || orig.summary.url,
              headers: mergedHeaders,
              body: bodyOverride !== undefined ? bodyOverride : orig.requestBody.text ?? "",
            }),
          );
        }
      } else {
        if (!urlOverride || (!urlOverride.startsWith("http://") && !urlOverride.startsWith("https://"))) {
          throw new CapabilityError(400, "validation_error", "无 `flow_id` 时请提供完整的 `http://` 或 `https://` `url`");
        }
        replayRes = await CaptureProxy.replayRequest(
          JSON.stringify({
            method: methodOverride || "GET",
            url: urlOverride,
            headers: headersOverride ?? [],
            body: bodyOverride ?? "",
          }),
        );
      }

      refreshCaptureFlowsNow(true);
      const newSummary =
        replayRes.flowId !== null && replayRes.flowId !== undefined
          ? (CaptureProxy.getFlowDetail(replayRes.flowId)?.summary ?? null)
          : null;
      return {
        ok: replayRes.ok,
        message: replayRes.message,
        new_flow_id: replayRes.flowId ?? null,
        summary: newSummary,
      };
    }

    case "export_capture_curl": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      const rawCurl = CaptureProxy.exportCurl(flowId);
      if (!rawCurl) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }
      const redact = aiRedactCaptureSecrets();
      const curl = redact
        ? redactCurlCommand(rawCurl, CaptureProxy.getFlowDetail(flowId) ?? null)
        : rawCurl;
      return {
        flow_id: flowId,
        redacted: redact,
        curl,
      };
    }

    case "list_api_collections": {
      const folderId = asOptString(args, "folder_id", "folderId");
      const summary = getApiWorkspaceAiSummary();
      if (folderId) {
        return {
          ...summary,
          requests: summary.requests.filter((r) => r.folderId === folderId),
        };
      }
      return summary;
    }

    case "save_api_request": {
      const headers = parseHeadersInput(args.headers);
      return saveApiRequestFromAi({
        requestId: asOptString(args, "request_id", "requestId"),
        name: asOptString(args, "name"),
        folderName: asOptString(args, "folder_name", "folderName"),
        method: asOptString(args, "method"),
        url: asOptString(args, "url"),
        headers,
        body: asOptString(args, "body"),
        bodyMode: asOptString(args, "body_mode", "bodyMode"),
        preScript: asOptString(args, "pre_script", "preScript"),
        postScript: asOptString(args, "post_script", "postScript"),
        curl: asOptString(args, "curl"),
        openapiJson: asOptString(args, "openapi_json", "openapiJson"),
        openInUi: asOptBool(args, "open_in_ui", "openInUi"),
      });
    }

    case "run_api_request": {
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const reqName = asOptString(args, "name")?.trim();
      let saved = reqId ? apiSavedRequests().find((r) => r.id === reqId) : undefined;
      if (!saved && reqName) {
        const lc = reqName.toLowerCase();
        saved = apiSavedRequests().find((r) => r.draft.name.toLowerCase() === lc);
      }
      if ((reqId || reqName) && !saved && !asOptString(args, "url")?.trim()) {
        throw new CapabilityError(404, "resource_not_found", "未找到指定的已保存接口");
      }

      const draft = saved ? cloneRequestDraft(saved.draft) : createDefaultRequestDraft();
      const methodOv = asOptString(args, "method")?.trim();
      const urlOv = asOptString(args, "url")?.trim();
      const headersOv = parseHeadersInput(args.headers);
      const bodyOv = asOptString(args, "body");
      const preOv = asOptString(args, "pre_script", "preScript");
      const postOv = asOptString(args, "post_script", "postScript");
      const timeoutOv = asOptNum(args, "timeout_ms", "timeoutMs");
      const verifyTlsOv = asOptBool(args, "verify_tls", "verifyTls");

      if (methodOv) draft.method = normalizeHttpMethodInput(methodOv);
      if (urlOv !== undefined) {
        draft.url = urlOv;
        draft.params = parseQueryRowsFromUrl(urlOv);
      }
      if (headersOv) {
        draft.headers = headersOv.map((h) => createEmptyKvRow(h.name, h.value));
      }
      if (bodyOv !== undefined) {
        const mode = bodyOv.trim().startsWith("{") || bodyOv.trim().startsWith("[") ? "json" : "raw";
        draft.body = createDefaultBody(mode, bodyOv);
      }
      if (preOv !== undefined) draft.preScript = preOv;
      if (postOv !== undefined) draft.postScript = postOv;
      if (timeoutOv !== undefined) draft.options.timeoutMs = Math.max(500, Math.round(timeoutOv));
      if (verifyTlsOv !== undefined) draft.options.verifyTls = verifyTlsOv;

      if (!draft.url.trim()) {
        throw new CapabilityError(400, "validation_error", "请提供已保存接口 `request_id`/`name` 或请求 `url`");
      }

      const res = await executeDraftHeadless(draft);
      const redact = aiRedactCaptureSecrets();
      return {
        ok: res.ok,
        phase: res.phase,
        status: res.status,
        statusText: res.statusText,
        protocol: res.protocol,
        finalUrl: redact ? redactUrlQueryParams(res.finalUrl) : res.finalUrl,
        timing: res.timing,
        assertions: res.assertions,
        consoleLogs: res.consoleLogs,
        envUpdates: res.envUpdates,
        unresolvedVars: res.unresolvedVars,
        captureFlowId: res.captureFlowId ?? null,
        error: res.error ?? null,
        responseBody: formatBodyForAi(res.responseBody, 16384),
      };
    }

    default:
      throw new Error(`未知能力 "${tool}"；请先调用 GET /api/ai/capabilities 查看全部支持的能力`);
  }
}

// ============================================================================
// Live Scope Snapshot & Dry-Run Pre-Flight Validation
// ============================================================================

function buildScopeSnapshot() {
  const st = AgentApi.getStatus();
  const prefs = preferences();
  const pipeList = pipes();
  const appList = apps();
  const ruleList = [...rules()].sort((a, b) => a.priority - b.priority);
  refreshCaptureStatusSync();
  const capSt = captureStatus();
  const capCfg = captureConfig();
  return {
    instance_id: st.instanceId,
    base_url: st.baseUrl,
    port_range: st.portRange,
    app_mode: appMode(),
    active_tab: activeTab(),
    engine_running: engineRunning(),
    global_bypass: globalBypass(),
    global_expires_at: globalExpiresAt(),
    counts: {
      pipes: pipeList.length,
      apps: appList.length,
      rules: ruleList.length,
      connections: connections().length,
      capture_flows: capSt.flowCount,
      api_requests: apiSavedRequests().length,
    },
    api: {
      saved_requests: apiSavedRequests().length,
      active_env_name: getApiWorkspaceAiSummary().active_env_name,
    },
    capture: {
      running: capSt.running,
      recording: capSt.recording,
      port: capSt.port,
      system_proxy_active: capSt.systemProxyActive,
      decrypt_https: capSt.decryptHttps,
      strip_alt_svc: capSt.stripAltSvc,
      block_quic_udp443: capCfg.blockQuicUdp443,
      quic_block_active: captureQuicBlockActive(),
      ca_trusted: capSt.caTrusted,
      upstream_mode: capSt.upstreamMode,
      upstream_addr:
        capSt.upstreamMode !== "direct" ? `${capSt.upstreamHost}:${capSt.upstreamPort}` : null,
      flow_count: capSt.flowCount,
      selected_flow_id: selectedFlowId(),
      credentials_redacted: aiRedactCaptureSecrets(),
    },
    pipes: pipeList.map((p) => ({
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      bandwidthMode: p.bandwidthMode,
      summary: formatPipeSummary(p.pipe),
    })),
    apps: appList.map((a) => {
      const group = a.pipeGroupId ? pipeList.find((p) => p.id === a.pipeGroupId) ?? null : null;
      const resolved = resolveBindingPipe(a.binding, pipeList, group);
      return {
        id: a.id,
        name: a.name,
        exePath: a.exePath,
        enabled: a.enabled,
        pipeGroupName: group?.name ?? null,
        effectiveSummary: resolved.pipe ? formatPipeSummary(resolved.pipe) : "直通",
      };
    }),
    rules: ruleList.map((r) => {
      const resolved = resolveBindingPipe(r.binding, pipeList, null);
      return {
        id: r.id,
        priority: r.priority,
        name: r.name,
        enabled: r.enabled,
        expression: r.expression,
        conflictMode: r.conflictMode,
        boundPipeName: resolved.sourceName,
      };
    }),
    preferences: {
      language: prefs.language,
      appearance: prefs.appearance,
      bypassLan: prefs.bypassLan,
      bypassLoopback: prefs.bypassLoopback,
      bypassDns: prefs.bypassDns,
      maxQueueMb: prefs.maxQueueMb,
      confirmDangerousRules: prefs.confirmDangerousRules,
      defaultConflictMode: prefs.defaultConflictMode,
    },
  };
}

function preflightCapability(tool: string, args: JsonObj) {
  const wouldChange: string[] = [];
  const warnings: string[] = [];
  let mutating = false;
  let dangerous = false;

  const checkPipeBindingIfGiven = () => {
    if (
      hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"]) &&
      args.pipe_id !== null &&
      args.pipe_name !== null
    ) {
      const p = findPipeByArgs(args);
      if (!p) {
        throw new CapabilityError(404, "resource_not_found", "指定的绑定管道不存在");
      }
    }
  };

  switch (tool) {
    case "get_status":
    case "get_preferences":
    case "list_pipes":
    case "list_apps":
    case "list_running_processes":
    case "list_rules":
    case "export_config":
      break;

    case "set_engine_state": {
      mutating = true;
      const running = asOptBool(args, "engine_running", "engineRunning");
      const bypass = asOptBool(args, "global_bypass", "globalBypass");
      if (running === false || bypass === true) {
        dangerous = true;
        warnings.push("停止引擎或开启全局直通将暂时解除所有活跃控流与弱网限制");
      }
      wouldChange.push("更新全局控流引擎 / 直通状态");
      break;
    }

    case "update_preferences": {
      mutating = true;
      const queueMb = asOptNum(args, "maxQueueMb", "max_queue_mb");
      if (queueMb !== undefined && (queueMb < 16 || queueMb > 512)) {
        warnings.push(`maxQueueMb=${queueMb} 超出推荐范围 16..512，执行时将被钳制`);
      }
      if (args.bypassLoopback === false || args.bypass_loopback === false) {
        warnings.push("关闭本机回环豁免后，127.0.0.1 / ::1 流量将受规则管控（MioWire 自身通信始终受保护）");
      }
      wouldChange.push("更新 MioWire 全局偏好设置");
      break;
    }

    case "create_pipe": {
      mutating = true;
      const name = asOptString(args, "name")?.trim();
      if (!name) throw new CapabilityError(400, "validation_error", "缺少管道名称 `name`");
      if (asOptString(args, "action") === "block" || (asOptNum(args, "loss_pct", "lossPct") ?? 0) >= 90) {
        dangerous = true;
        warnings.push("包含高丢包或阻断策略");
      }
      wouldChange.push(`创建管道「${name}」`);
      break;
    }

    case "update_pipe": {
      mutating = true;
      const target = findPipeByArgs(args);
      if (!target) {
        throw new CapabilityError(404, "resource_not_found", "未找到指定管道（请提供 pipe_id 或 pipe_name）");
      }
      if (asOptString(args, "action") === "block" || (asOptNum(args, "loss_pct", "lossPct") ?? 0) >= 90) {
        dangerous = true;
        warnings.push("包含高丢包或阻断策略");
      }
      wouldChange.push(`更新管道「${target.name}」参数`);
      break;
    }

    case "delete_pipe": {
      mutating = true;
      dangerous = true;
      const target = findPipeByArgs(args);
      if (!target) {
        throw new CapabilityError(404, "resource_not_found", "未找到要删除的管道");
      }
      wouldChange.push(`删除管道「${target.name}」`);
      warnings.push("绑定该管道的应用/规则将无损转为独立自定义参数");
      break;
    }

    case "add_app": {
      mutating = true;
      const name = asOptString(args, "name", "app_name")?.trim();
      const exePath = asOptString(args, "exe_path", "exePath")?.trim();
      if (!name && !exePath) {
        throw new CapabilityError(400, "validation_error", "请提供应用名 `name`（如 chrome.exe）或 `exe_path`");
      }
      checkPipeBindingIfGiven();
      if (asOptString(args, "action") === "block") {
        dangerous = true;
        warnings.push("将对该应用配置阻断策略");
      }
      wouldChange.push(`新增或更新应用「${name ?? exePath}」控流配置`);
      break;
    }

    case "update_app": {
      mutating = true;
      const target = findAppByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到指定应用规则");
      checkPipeBindingIfGiven();
      if (asOptString(args, "action") === "block") {
        dangerous = true;
        warnings.push("将对该应用配置阻断策略");
      }
      wouldChange.push(`更新应用「${target.name}」配置`);
      break;
    }

    case "delete_app": {
      mutating = true;
      dangerous = true;
      const target = findAppByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到要删除的应用");
      wouldChange.push(`删除应用「${target.name}」`);
      break;
    }

    case "validate_expression": {
      const expr = asOptString(args, "expression")?.trim();
      if (!expr) throw new CapabilityError(400, "validation_error", "缺少过滤表达式 `expression`");
      const v = validateExpression(expr);
      if (!v.valid) {
        throw new CapabilityError(400, "validation_error", `Wirefilter 表达式校验失败（第 ${v.errorCol} 列）: ${v.error}`);
      }
      break;
    }

    case "create_rule": {
      mutating = true;
      const name = asOptString(args, "name")?.trim();
      const expr = asOptString(args, "expression")?.trim();
      if (!name) throw new CapabilityError(400, "validation_error", "缺少规则名称 `name`");
      if (!expr) throw new CapabilityError(400, "validation_error", "缺少 Wirefilter 表达式 `expression`");
      const v = validateExpression(expr);
      if (!v.valid) {
        throw new CapabilityError(400, "validation_error", `Wirefilter 表达式校验失败（第 ${v.errorCol} 列）: ${v.error}`);
      }
      checkPipeBindingIfGiven();
      if (asOptString(args, "action") === "block" || (asOptNum(args, "loss_pct", "lossPct") ?? 0) >= 90) {
        dangerous = true;
        warnings.push("包含高丢包或阻断策略");
      }
      wouldChange.push(`新建规则「${name}」（${v.normalized}）`);
      break;
    }

    case "update_rule": {
      mutating = true;
      const target = findRuleByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到指定规则");
      const expr = asOptString(args, "expression")?.trim();
      if (expr !== undefined) {
        if (!expr) throw new CapabilityError(400, "validation_error", "`expression` 不能为空");
        const v = validateExpression(expr);
        if (!v.valid) {
          throw new CapabilityError(400, "validation_error", `Wirefilter 表达式校验失败（第 ${v.errorCol} 列）: ${v.error}`);
        }
      }
      checkPipeBindingIfGiven();
      wouldChange.push(`更新规则「${target.name}」`);
      break;
    }

    case "reorder_rule": {
      mutating = true;
      const target = findRuleByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到指定规则");
      const prio = asOptNum(args, "priority");
      if (prio === undefined) throw new CapabilityError(400, "validation_error", "缺少目标优先级 `priority`");
      wouldChange.push(`调整规则「${target.name}」优先级为 #${Math.round(prio)}`);
      break;
    }

    case "delete_rule": {
      mutating = true;
      dangerous = true;
      const target = findRuleByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到要删除的规则");
      wouldChange.push(`删除规则「${target.name}」`);
      break;
    }

    case "list_connections": {
      const expr = asOptString(args, "expression")?.trim();
      if (expr) {
        const v = validateExpression(expr);
        if (!v.valid) {
          throw new CapabilityError(400, "validation_error", `过滤表达式无效: ${v.error}`);
        }
      }
      break;
    }

    case "trace_connection": {
      const connId = asOptString(args, "connection_id", "connectionId");
      if (!connId) {
        const appName = asOptString(args, "app_name", "appName");
        const remoteAddr = asOptString(args, "remote_addr", "remoteAddr");
        const remotePort = asOptNum(args, "remote_port", "remotePort");
        if (!appName || !remoteAddr || remotePort === undefined) {
          throw new CapabilityError(400, "validation_error", "请提供有效 `connection_id`，或 `{ app_name, remote_addr, remote_port }`");
        }
      }
      break;
    }

    case "get_capture_status":
    case "list_capture_flows":
      break;

    case "set_capture_state": {
      mutating = true;
      const patch = buildCaptureConfigPatch(args);
      const running = asOptBool(args, "running");
      const recording = asOptBool(args, "recording");
      const curStatus = captureStatus();
      const curCfg = captureConfig();
      const willRun = running !== undefined ? running : curStatus.running;
      const willDecrypt = patch.decryptHttps !== undefined ? patch.decryptHttps : curCfg.decryptHttps;
      if (willRun && willDecrypt && !curStatus.caTrusted) {
        warnings.push(
          "当前尚未安装信任 MioWire Root CA，HTTPS 请求可能触发客户端证书错误；请提示用户在抓包页点击证书按钮安装 Root CA（API 不会静默安装证书）",
        );
      }
      if (running === true) wouldChange.push("启动网络抓包代理");
      if (running === false) wouldChange.push("停止网络抓包代理并恢复系统代理");
      if (recording === false) wouldChange.push("暂停抓包录制");
      if (recording === true) wouldChange.push("恢复抓包录制");
      if (Object.keys(patch).length > 0) wouldChange.push("更新抓包代理配置");
      if (wouldChange.length === 0) wouldChange.push("更新抓包状态");
      break;
    }

    case "get_capture_flow_detail": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      if (!CaptureProxy.getFlowDetail(flowId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }
      break;
    }

    case "clear_capture_flows": {
      mutating = true;
      const rawId = asOptNum(args, "flow_id", "flowId");
      const clearAll = asOptBool(args, "all") ?? false;
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        if (flowId < 0 || !CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        wouldChange.push(`删除抓包记录 #${flowId}`);
      } else if (clearAll) {
        dangerous = true;
        wouldChange.push(`清空全部 ${captureStatus().flowCount} 条抓包记录`);
      } else {
        throw new CapabilityError(400, "validation_error", "请传入 `flow_id`（删除单条）或 `all: true`（清空全部）");
      }
      break;
    }

    case "replay_capture_flow": {
      mutating = true;
      const rawId = asOptNum(args, "flow_id", "flowId");
      const urlOverride = asOptString(args, "url")?.trim();
      parseHeadersInput(args.headers);
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        if (flowId < 0 || !CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        wouldChange.push(`基于抓包记录 #${flowId} 发送重放请求`);
      } else if (urlOverride && (urlOverride.startsWith("http://") || urlOverride.startsWith("https://"))) {
        wouldChange.push(`向 ${urlOverride} 发送调试请求`);
      } else {
        throw new CapabilityError(400, "validation_error", "请提供有效 `flow_id` 或完整 `http://`/`https://` `url`");
      }
      break;
    }

    case "export_capture_curl": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      if (!CaptureProxy.exportCurl(flowId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }
      break;
    }

    case "list_api_collections":
      break;

    case "save_api_request": {
      mutating = true;
      parseHeadersInput(args.headers);
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const url = asOptString(args, "url")?.trim();
      const curl = asOptString(args, "curl")?.trim();
      const oa = asOptString(args, "openapi_json", "openapiJson")?.trim();
      if (!reqId && !url && !curl && !oa) {
        throw new CapabilityError(400, "validation_error", "请提供 `request_id`、`url`、`curl` 或 `openapi_json`");
      }
      wouldChange.push(curl ? "导入 cURL 到接口集合" : oa ? "导入 OpenAPI/Postman 集合" : "保存接口请求");
      break;
    }

    case "run_api_request": {
      mutating = true;
      parseHeadersInput(args.headers);
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const name = asOptString(args, "name")?.trim();
      const url = asOptString(args, "url")?.trim();
      if (reqId || name) {
        const hit = apiSavedRequests().find(
          (r) => (reqId && r.id === reqId) || (name && r.draft.name.toLowerCase() === name.toLowerCase()),
        );
        if (!hit && !url) {
          throw new CapabilityError(404, "resource_not_found", "未找到指定接口，请提供有效 `request_id`/`name` 或 `url`");
        }
        wouldChange.push(`执行接口「${hit?.draft.name ?? name ?? reqId}」`);
      } else if (url) {
        wouldChange.push(`发送临时 API 请求 ${url}`);
      } else {
        throw new CapabilityError(400, "validation_error", "请提供 `request_id`/`name` 或 `url`");
      }
      break;
    }

    default:
      throw new CapabilityError(404, "capability_not_found", `未知能力 "${tool}"`);
  }

  return {
    valid: true,
    capability: tool,
    validation_level: "local_preconditions",
    execution_guaranteed: false,
    not_checked: ["runtime_driver_enforcement", "os_process_exit_before_execution"],
    mutating,
    dangerous,
    would_change: wouldChange,
    warnings,
  };
}

let bridgeStarted = false;

export function startAgentApiBridge(): void {
  if (bridgeStarted) return;
  bridgeStarted = true;

  void hydrateLocals().then(({ locals, mutatedKeys }) => {
    if (!mutatedKeys.has("aiRedactCaptureSecrets")) {
      aiRedactCaptureSecrets.set(locals.aiRedactCaptureSecrets);
    }
  });

  // Auto-start loopback HTTP listener on dynamic range 47320-47329 if persisted `enabled: true`
  const initial = AgentApi.getStatus();
  if (initial.enabled && !initial.running) {
    const res = AgentApi.setEnabled(true, false);
    syncStatus(res.status);
  } else {
    syncStatus(initial);
  }

  void (async () => {
    while (bridgeStarted) {
      try {
        const req = await AgentApi.nextRequest();
        if (!req) continue;

        let parsedArgs: JsonObj = {};
        try {
          const parsed = JSON.parse(req.argsJson || "{}") as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            parsedArgs = parsed as JsonObj;
          }
        } catch (err) {
          AgentApi.respond(req.id, false, 400, "invalid_json", `无效参数 JSON: ${String(err)}`);
          setTimeout(refreshAgentApiHistory, 25);
          continue;
        }

        try {
          const result =
            req.tool === "__scope"
              ? buildScopeSnapshot()
              : req.mode === "dryRun"
                ? preflightCapability(req.tool, parsedArgs)
                : await dispatchTool(req.tool, parsedArgs);
          AgentApi.respond(req.id, true, 200, "", JSON.stringify(result));
        } catch (err) {
          if (err instanceof CapabilityError) {
            AgentApi.respond(req.id, false, err.statusCode, err.code, err.message);
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            const isNotFound = msg.includes("未找到") || msg.includes("不存在");
            AgentApi.respond(
              req.id,
              false,
              isNotFound ? 404 : 400,
              isNotFound ? "resource_not_found" : "operation_failed",
              msg,
            );
          }
        }
        setTimeout(refreshAgentApiHistory, 25);
      } catch {
        // Keep bridge loop resilient across transient errors
      }
    }
  })();
}
