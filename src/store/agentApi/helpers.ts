import { signal } from "nsh";
import {
  ApiRunner,
  type CaptureBodyView,
  type CaptureFlowDetail,
  type CaptureHeaderEntry,
} from "miowire-native";
import { updateLocals } from "../localsStore";
import { apps, getAppRuntime, pipes, rules } from "../miowireStore";
import { type CaptureClientConfig, type CaptureScriptRuleConfig } from "../captureStore";
import {
  cloneDirectionalPipe,
  defaultVisualDraft,
  formatPipeSummary,
  resolveBindingPipe,
} from "../ruleEngine";
import {
  apiActiveEnvId,
  apiEnvironments,
  apiGlobalVars,
  apiRuntimeVars,
} from "../apiStore";
import { nextApiId } from "../apiParsers";
import type {
  ApiAssertionRule,
  ApiEnvVarRow,
  ApiExtractionRule,
} from "../../types/api";
import type {
  AppRule,
  BlockDirection,
  BurstLossSpec,
  ChildBucketMode,
  DirectionalPipe,
  FilterRule,
  GroupBandwidthMode,
  ImpairmentDirection,
  PipeAction,
  PipeChannelSpec,
  PipeColorRole,
  PipeGroup,
  RuleConflictMode,
} from "../../types/miowire";

export class CapabilityError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface PreflightDraft {
  mutating: boolean;
  dangerous: boolean;
  wouldChange: string[];
  warnings: string[];
}

export const aiRedactCaptureSecrets = signal<boolean>(true);

export function setAiRedactCaptureSecrets(enabled: boolean): void {
  aiRedactCaptureSecrets.set(enabled);
  updateLocals({ aiRedactCaptureSecrets: enabled }, { immediate: true });
}

// ============================================================================
// Tool Argument Helpers
// ============================================================================

export type JsonObj = Record<string, unknown>;

export function asOptString(args: JsonObj, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "string") return v;
  }
  return undefined;
}

export function asOptBool(args: JsonObj, ...keys: string[]): boolean | undefined {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "boolean") return v;
  }
  return undefined;
}

export function asOptNum(args: JsonObj, ...keys: string[]): number | undefined {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return undefined;
}

export function hasAnyKey(args: JsonObj, keys: string[]): boolean {
  return keys.some((k) => Object.prototype.hasOwnProperty.call(args, k));
}

export function asOptStringArray(args: JsonObj, ...keys: string[]): string[] | undefined {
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

export function redactHeadersList(headers: CaptureHeaderEntry[], redact: boolean): CaptureHeaderEntry[] {
  if (!redact) return headers;
  return headers.map((h) =>
    isSensitiveHeaderName(h.name) ? { name: h.name, value: maskHeaderValue(h.name, h.value) } : h,
  );
}

export function redactCookiesList(cookies: CaptureHeaderEntry[], redact: boolean): CaptureHeaderEntry[] {
  if (!redact) return cookies;
  return cookies.map((c) => ({ name: c.name, value: "[REDACTED]" }));
}

export function redactQueryList(params: CaptureHeaderEntry[], redact: boolean): CaptureHeaderEntry[] {
  if (!redact) return params;
  return params.map((p) =>
    isSensitiveQueryParam(p.name) ? { name: p.name, value: "[REDACTED]" } : p,
  );
}

export function redactUrlQueryParams(raw: string): string {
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

export function formatBodyForAi(b: CaptureBodyView, maxChars: number) {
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

export function redactCurlCommand(curl: string, detail: CaptureFlowDetail | null): string {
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

export function parseHeadersInput(raw: unknown): CaptureHeaderEntry[] | undefined {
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

export function sanitizeCaptureConfigForAi(cfg: CaptureClientConfig) {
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
    scriptRulesCount: cfg.scriptRules.length,
    enabledScriptRulesCount: cfg.scriptRules.filter((r) => r.enabled).length,
    scriptRules: cfg.scriptRules,
    breakpointsEnabled: cfg.breakpointsEnabled,
    breakpointRulesCount: cfg.breakpointRules.length,
    enabledBreakpointRulesCount: cfg.breakpointRules.filter((r) => r.enabled).length,
    breakpointRules: cfg.breakpointRules,
  };
}

export function buildCaptureConfigPatch(args: JsonObj): Partial<CaptureClientConfig> {
  const patch: Partial<CaptureClientConfig> = {};
  const port = asOptNum(args, "port");
  if (port !== undefined) patch.port = Math.max(1024, Math.min(65535, Math.round(port)));
  const sysProxy = asOptBool(args, "system_proxy", "systemProxy");
  if (sysProxy !== undefined) patch.systemProxy = sysProxy;
  const decrypt = asOptBool(args, "decrypt_https", "decryptHttps");
  if (decrypt !== undefined) patch.decryptHttps = decrypt;
  const stripAltSvc = asOptBool(args, "strip_alt_svc", "stripAltSvc");
  if (stripAltSvc !== undefined) patch.stripAltSvc = stripAltSvc;
  const breakpointsEnabled = asOptBool(args, "breakpoints_enabled", "breakpointsEnabled");
  if (breakpointsEnabled !== undefined) patch.breakpointsEnabled = breakpointsEnabled;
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
  const upBypass = asOptStringArray(args, "upstream_bypass", "upstreamBypass");
  if (upBypass !== undefined) patch.upstreamBypass = upBypass;
  const bypassHosts = asOptStringArray(args, "bypass_hosts", "bypassHosts");
  if (bypassHosts !== undefined) patch.bypassHosts = bypassHosts;
  return patch;
}

export function assertValidJsScript(code: string | undefined, label: string): void {
  if (!code || !code.trim()) return;
  const diag = ApiRunner.validateScript(code);
  if (diag) {
    throw new CapabilityError(
      400,
      "script_syntax_error",
      `${label}语法错误 (第 ${diag.line + 1} 行): ${diag.message}`,
    );
  }
}

export function normalizeCapturePhase(raw: string): CaptureScriptRuleConfig["phase"] {
  if (raw === "onRequest" || raw === "request") return "request";
  if (raw === "onResponse" || raw === "response") return "response";
  if (raw === "both") return "both";
  throw new CapabilityError(400, "validation_error", "`phase` 仅支持 onRequest | onResponse | both");
}

export function normalizeCaptureMethods(args: JsonObj): string[] {
  const rawArr = args.methods;
  if (Array.isArray(rawArr)) {
    return rawArr.map((m) => String(m).trim().toUpperCase()).filter((m) => m && m !== "ALL");
  }
  const filter = asOptString(args, "method_filter", "methodFilter")?.trim();
  if (!filter || filter.toUpperCase() === "ALL") return [];
  return filter
    .split(",")
    .map((m) => m.trim().toUpperCase())
    .filter((m) => m && m !== "ALL");
}

export function parseKvRowsInput(raw: unknown): Array<{ name: string; value: string }> | undefined {
  return parseHeadersInput(raw);
}

export function parseAssertionsInput(
  raw: unknown,
): Array<Partial<ApiAssertionRule>> | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new CapabilityError(400, "validation_error", "`assertions` 必须是数组");
  }
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new CapabilityError(400, "validation_error", "`assertions` 每一项必须是对象");
    }
    return item as Partial<ApiAssertionRule>;
  });
}

export function parseExtractionsInput(
  raw: unknown,
): Array<Partial<ApiExtractionRule>> | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new CapabilityError(400, "validation_error", "`extractions` 必须是数组");
  }
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new CapabilityError(400, "validation_error", "`extractions` 每一项必须是对象");
    }
    return item as Partial<ApiExtractionRule>;
  });
}

export function parseEnvVarsInput(raw: unknown, existingVars: ApiEnvVarRow[] = []): ApiEnvVarRow[] {
  const secretKeys = new Set(existingVars.filter((v) => v.secret).map((v) => v.key));
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is JsonObj => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .map((item) => {
        const key = String(item.key ?? "").trim();
        return {
          id: typeof item.id === "string" && item.id ? item.id : nextApiId("var"),
          key,
          value: String(item.value ?? ""),
          enabled: typeof item.enabled === "boolean" ? item.enabled : true,
          secret: typeof item.secret === "boolean" ? item.secret : secretKeys.has(key),
        };
      })
      .filter((r) => r.key.length > 0);
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const map = new Map<string, ApiEnvVarRow>();
    for (const v of existingVars) {
      if (v.key.trim()) map.set(v.key.trim(), { ...v });
    }
    for (const [k, val] of Object.entries(raw as JsonObj)) {
      const trimmed = k.trim();
      if (!trimmed) continue;
      if (val === null) {
        map.delete(trimmed);
      } else {
        const prev = map.get(trimmed);
        map.set(trimmed, {
          id: prev?.id ?? nextApiId("var"),
          key: trimmed,
          value: String(val ?? ""),
          enabled: prev?.enabled ?? true,
          secret: prev?.secret ?? false,
        });
      }
    }
    return [...map.values()];
  }
  throw new CapabilityError(400, "validation_error", "`variables` 必须是对象或 `{ key, value }[]` 数组");
}

export function buildApiEnvAndGlobalsMaps(redactSecrets: boolean): {
  envMap: Record<string, string>;
  globalsMap: Record<string, string>;
} {
  const envMap: Record<string, string> = {};
  const active = apiEnvironments().find((e) => e.id === apiActiveEnvId());
  if (active) {
    for (const v of active.variables) {
      if (!v.enabled || !v.key.trim()) continue;
      envMap[v.key.trim()] = redactSecrets && v.secret ? "[REDACTED]" : v.value;
    }
  }
  for (const rv of apiRuntimeVars()) {
    if (!rv.key.trim()) continue;
    envMap[rv.key.trim()] = redactSecrets && rv.secret ? "[REDACTED]" : rv.value;
  }
  const globalsMap: Record<string, string> = {};
  for (const g of apiGlobalVars()) {
    if (!g.enabled || !g.key.trim()) continue;
    globalsMap[g.key.trim()] = redactSecrets && g.secret ? "[REDACTED]" : g.value;
  }
  return { envMap, globalsMap };
}

export function redactHarJson(harRaw: string): string {
  try {
    const parsed = JSON.parse(harRaw) as {
      log?: {
        entries?: Array<{
          request?: { url?: string; headers?: CaptureHeaderEntry[]; queryString?: CaptureHeaderEntry[]; cookies?: CaptureHeaderEntry[] };
          response?: { headers?: CaptureHeaderEntry[]; cookies?: CaptureHeaderEntry[] };
        }>;
      };
    };
    const entries = parsed.log?.entries;
    if (!Array.isArray(entries)) return harRaw;
    for (const entry of entries) {
      if (entry.request) {
        if (typeof entry.request.url === "string") entry.request.url = redactUrlQueryParams(entry.request.url);
        if (Array.isArray(entry.request.headers)) entry.request.headers = redactHeadersList(entry.request.headers, true);
        if (Array.isArray(entry.request.queryString)) entry.request.queryString = redactQueryList(entry.request.queryString, true);
        if (Array.isArray(entry.request.cookies)) entry.request.cookies = redactCookiesList(entry.request.cookies, true);
      }
      if (entry.response) {
        if (Array.isArray(entry.response.headers)) entry.response.headers = redactHeadersList(entry.response.headers, true);
        if (Array.isArray(entry.response.cookies)) entry.response.cookies = redactCookiesList(entry.response.cookies, true);
      }
    }
    return JSON.stringify(parsed);
  } catch {
    return harRaw;
  }
}

export const INLINE_PIPE_KEYS = [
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

export function patchDirectionalPipe(base: DirectionalPipe, args: JsonObj): DirectionalPipe {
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

export function findPipeByArgs(args: JsonObj): PipeGroup | null {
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

export function findAppByArgs(args: JsonObj): AppRule | null {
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

export function findRuleByArgs(args: JsonObj): FilterRule | null {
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

export function serializePipe(p: PipeGroup) {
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

export function serializeApp(a: AppRule) {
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

export function serializeRule(r: FilterRule) {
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

