import { Clipboard, Storage, effect, signal } from "nsh";
import { hydrateLocals, updateLocals } from "./localsStore";
import {
  CaptureProxy,
  TrafficEngine,
  type CaptureFacetCount,
  type CaptureFlowDetail,
  type CaptureFlowSummary,
  type CaptureHeaderEntry,
  type CapturePendingBreakpoint,
  type CaptureStatus,
  type DetectedUpstreamProxy,
} from "miowire-native";
import type { DataTableSort } from "../ui";
import {
  activeTab,
  addCustomAppPath,
  appMode,
  apps,
  buildEnginePolicyJson,
  captureQuicBlockActive,
  createFilterRule,
  driverStatus,
  navBackStack,
  openAppDetail,
  openRuleDetail,
  pushToast,
  refreshDriverStatusAction,
  rules,
  uiActive,
} from "./miowireStore";

export type CaptureCategory =
  | "all"
  | "http"
  | "json"
  | "text"
  | "media"
  | "ws"
  | "sse"
  | "error";
export type CaptureSplitAxis = "horizontal" | "vertical";
export type CaptureViewMode = "sequence" | "tree";
export type CaptureInspectorMode = "split" | "tabs";

export interface CaptureReplayDraft {
  method: string;
  url: string;
  headersText: string;
  body: string;
}

export interface CaptureUiPrefs {
  splitAxis: CaptureSplitAxis;
  viewMode: CaptureViewMode;
  inspectorMode: CaptureInspectorMode;
  searchBody: boolean;
  inspectorSize: number;
}

export interface CaptureScriptRuleConfig {
  id: string;
  name: string;
  enabled: boolean;
  urlPattern: string;
  methods: string[];
  phase: "request" | "response" | "both";
  script: string;
}

export interface CaptureBreakpointRuleConfig {
  id: string;
  name: string;
  enabled: boolean;
  urlPattern: string;
  methods: string[];
  breakOnRequest: boolean;
  breakOnResponse: boolean;
}

export interface CaptureClientConfig {
  port: number;
  systemProxy: boolean;
  decryptHttps: boolean;
  stripAltSvc: boolean;
  blockQuicUdp443: boolean;
  upstreamMode: "direct" | "http" | "socks5";
  upstreamHost: string;
  upstreamPort: number;
  upstreamUsername: string;
  upstreamPassword: string;
  upstreamBypass: string[];
  bypassHosts: string[];
  maxFlows: number;
  scriptRules: CaptureScriptRuleConfig[];
  breakpointsEnabled: boolean;
  breakpointRules: CaptureBreakpointRuleConfig[];
}

export const CAPTURE_STORAGE_KEY = "miowire.capture.v1";

export const DEFAULT_CAPTURE_CONFIG: CaptureClientConfig = {
  port: 9080,
  systemProxy: true,
  decryptHttps: true,
  stripAltSvc: true,
  blockQuicUdp443: false,
  upstreamMode: "direct",
  upstreamHost: "127.0.0.1",
  upstreamPort: 7890,
  upstreamUsername: "",
  upstreamPassword: "",
  upstreamBypass: ["localhost", "127.*"],
  bypassHosts: ["*.apple.com", "*.icloud.com", "*.1password.com"],
  maxFlows: 5000,
  scriptRules: [],
  breakpointsEnabled: false,
  breakpointRules: [],
};

const DEFAULT_CAPTURE_STATUS: CaptureStatus = {
  running: false,
  recording: true,
  port: 9080,
  systemProxyActive: false,
  decryptHttps: true,
  stripAltSvc: true,
  caTrusted: false,
  caCertPath: "",
  caThumbprint: "",
  upstreamMode: "direct",
  upstreamHost: "127.0.0.1",
  upstreamPort: 7890,
  flowCount: 0,
  pendingBreakpointCount: 0,
  revision: 0,
  lastError: null,
};

export const captureConfig = signal<CaptureClientConfig>({ ...DEFAULT_CAPTURE_CONFIG });
export const captureStatus = signal<CaptureStatus>({ ...DEFAULT_CAPTURE_STATUS });
export const captureBusy = signal<boolean>(false);

export const captureFlows = signal<CaptureFlowSummary[]>([]);
export const captureDomains = signal<CaptureFacetCount[]>([]);
export const captureProcesses = signal<CaptureFacetCount[]>([]);
export const captureTotalCount = signal<number>(0);

export const selectedFlowId = signal<number | null>(null);
export const selectedFlowDetail = signal<CaptureFlowDetail | null>(null);

export const captureSearch = signal<string>("");
export const captureSearchBody = signal<boolean>(false);
export const captureCategory = signal<CaptureCategory>("all");
export const captureHostFilter = signal<string>("");
export const captureProcessFilter = signal<string>("");

export const captureSplitAxis = signal<CaptureSplitAxis>("horizontal");
export const captureViewMode = signal<CaptureViewMode>("sequence");
export const captureInspectorMode = signal<CaptureInspectorMode>("split");
export const captureInspectorSize = signal<number>(440);
export const captureSort = signal<DataTableSort>({ key: "id", direction: "descending" });

export const detectedUpstreams = signal<DetectedUpstreamProxy[]>([]);
export const caDialogOpen = signal<boolean>(false);
export const upstreamDialogOpen = signal<boolean>(false);
export const captureScriptDialogOpen = signal<boolean>(false);
export const selectedCaptureScriptId = signal<string | null>(null);
export const captureBreakpointDialogOpen = signal<boolean>(false);
export const selectedCaptureBreakpointId = signal<string | null>(null);
export const pendingBreakpoints = signal<CapturePendingBreakpoint[]>([]);
export const breakpointInterceptOpen = signal<boolean>(false);
export const activePendingBreakpointId = signal<number | null>(null);
export const harImportDialogOpen = signal<boolean>(false);
export const replayDialogOpen = signal<boolean>(false);
export const replayBusy = signal<boolean>(false);
export const replayDraft = signal<CaptureReplayDraft>({
  method: "GET",
  url: "",
  headersText: "",
  body: "",
});

let lastFlowRevision = -1;
let lastQuerySig = "";
let lastAutoOpenedBpId = 0;
let pollStarted = false;
let captureConfigHydrated = false;
let captureConfigDirtyBeforeHydration = false;
let captureUiDirtyBeforeHydration = false;

function persistCaptureConfigNow(): void {
  try {
    void Storage.setItem(CAPTURE_STORAGE_KEY, JSON.stringify(captureConfig())).catch(() => undefined);
  } catch {
    // Ignore in restricted hosts
  }
}

function sanitizeConfig(raw: Partial<CaptureClientConfig> | null | undefined): CaptureClientConfig {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_CAPTURE_CONFIG };
  const mode =
    raw.upstreamMode === "http" || raw.upstreamMode === "socks5" || raw.upstreamMode === "direct"
      ? raw.upstreamMode
      : "direct";
  return {
    port: typeof raw.port === "number" && raw.port >= 0 && raw.port <= 65535 ? Math.round(raw.port) : 9080,
    systemProxy: typeof raw.systemProxy === "boolean" ? raw.systemProxy : true,
    decryptHttps: typeof raw.decryptHttps === "boolean" ? raw.decryptHttps : true,
    stripAltSvc: typeof raw.stripAltSvc === "boolean" ? raw.stripAltSvc : true,
    blockQuicUdp443: typeof raw.blockQuicUdp443 === "boolean" ? raw.blockQuicUdp443 : false,
    upstreamMode: mode,
    upstreamHost: typeof raw.upstreamHost === "string" && raw.upstreamHost.trim() ? raw.upstreamHost.trim() : "127.0.0.1",
    upstreamPort:
      typeof raw.upstreamPort === "number" && raw.upstreamPort >= 1 && raw.upstreamPort <= 65535
        ? Math.round(raw.upstreamPort)
        : 7890,
    upstreamUsername: typeof raw.upstreamUsername === "string" ? raw.upstreamUsername : "",
    upstreamPassword: typeof raw.upstreamPassword === "string" ? raw.upstreamPassword : "",
    upstreamBypass: Array.isArray(raw.upstreamBypass)
      ? raw.upstreamBypass.map((x) => String(x).trim()).filter(Boolean)
      : [...DEFAULT_CAPTURE_CONFIG.upstreamBypass],
    bypassHosts: Array.isArray(raw.bypassHosts)
      ? raw.bypassHosts.map((x) => String(x).trim()).filter(Boolean)
      : [...DEFAULT_CAPTURE_CONFIG.bypassHosts],
    maxFlows:
      typeof raw.maxFlows === "number" && raw.maxFlows >= 100 && raw.maxFlows <= 20000
        ? Math.round(raw.maxFlows)
        : 5000,
    scriptRules: Array.isArray(raw.scriptRules)
      ? raw.scriptRules.map((r, i) => ({
          id: typeof r?.id === "string" && r.id ? r.id : `cap_rule_${Date.now()}_${i}`,
          name: typeof r?.name === "string" && r.name.trim() ? r.name : "抓包重写规则",
          enabled: typeof r?.enabled === "boolean" ? r.enabled : true,
          urlPattern: typeof r?.urlPattern === "string" ? r.urlPattern : "*",
          methods: Array.isArray(r?.methods) ? r.methods.map((m) => String(m).toUpperCase()).filter(Boolean) : [],
          phase:
            r?.phase === "response" || r?.phase === "both" || r?.phase === "request"
              ? r.phase
              : "both",
          script: typeof r?.script === "string" ? r.script : "",
        }))
      : [],
    breakpointsEnabled: typeof raw.breakpointsEnabled === "boolean" ? raw.breakpointsEnabled : false,
    breakpointRules: Array.isArray(raw.breakpointRules)
      ? raw.breakpointRules.map((r, i) => ({
          id: typeof r?.id === "string" && r.id ? r.id : `cap_bp_${Date.now()}_${i}`,
          name: typeof r?.name === "string" && r.name.trim() ? r.name : "断点规则",
          enabled: typeof r?.enabled === "boolean" ? r.enabled : true,
          urlPattern: typeof r?.urlPattern === "string" ? r.urlPattern : "*",
          methods: Array.isArray(r?.methods) ? r.methods.map((m) => String(m).toUpperCase()).filter(Boolean) : [],
          breakOnRequest: typeof r?.breakOnRequest === "boolean" ? r.breakOnRequest : true,
          breakOnResponse: typeof r?.breakOnResponse === "boolean" ? r.breakOnResponse : true,
        }))
      : [],
  };
}

function persistCaptureUiPrefsNow(): void {
  try {
    const payload: CaptureUiPrefs = {
      splitAxis: captureSplitAxis(),
      viewMode: captureViewMode(),
      inspectorMode: captureInspectorMode(),
      searchBody: captureSearchBody(),
      inspectorSize: captureInspectorSize(),
    };
    updateLocals({ captureUi: payload });
  } catch {
    // Ignore in restricted hosts
  }
}

export function updateCaptureUiPrefs(patch: Partial<CaptureUiPrefs>): void {
  captureUiDirtyBeforeHydration = true;
  if (patch.splitAxis !== undefined) captureSplitAxis.set(patch.splitAxis);
  if (patch.viewMode !== undefined) captureViewMode.set(patch.viewMode);
  if (patch.inspectorMode !== undefined) captureInspectorMode.set(patch.inspectorMode);
  if (patch.searchBody !== undefined) captureSearchBody.set(patch.searchBody);
  if (patch.inspectorSize !== undefined) {
    captureInspectorSize.set(Math.max(280, Math.min(1200, Math.round(patch.inspectorSize))));
  }
  persistCaptureUiPrefsNow();
}

export async function hydrateCaptureConfig(): Promise<void> {
  try {
    const raw = await Storage.getItem(CAPTURE_STORAGE_KEY);
    if (raw && !captureConfigDirtyBeforeHydration) {
      captureConfig.set(sanitizeConfig(JSON.parse(raw) as Partial<CaptureClientConfig>));
    }
    const { locals, mutatedKeys } = await hydrateLocals();
    if (!captureUiDirtyBeforeHydration && !mutatedKeys.has("captureUi")) {
      const ui = locals.captureUi;
      captureSplitAxis.set(ui.splitAxis);
      captureViewMode.set(ui.viewMode);
      captureInspectorMode.set(ui.inspectorMode);
      captureSearchBody.set(ui.searchBody);
      captureInspectorSize.set(ui.inspectorSize);
    }
  } catch {
    // Keep defaults
  } finally {
    captureConfigHydrated = true;
    if (captureConfigDirtyBeforeHydration) {
      persistCaptureConfigNow();
    }
    syncCaptureQuicBlockState();
  }
}

export function syncCaptureQuicBlockState(opts?: { notifyIfNoDriver?: boolean }): void {
  const shouldBlock = Boolean(captureStatus().running && captureConfig().blockQuicUdp443);
  if (captureQuicBlockActive() !== shouldBlock) {
    captureQuicBlockActive.set(shouldBlock);
  }
  if (!shouldBlock) return;
  const drv = driverStatus();
  if (drv.active) return;
  if (drv.helperRegistered || drv.isElevated) {
    try {
      void TrafficEngine.startEngine(buildEnginePolicyJson(), false)
        .then(() => {
          refreshDriverStatusAction();
        })
        .catch(() => undefined);
    } catch {
      // Ignore in non-native environments
    }
    return;
  }
  if (opts?.notifyIfNoDriver) {
    pushToast({
      title: "强制 QUIC 降级需要 WinDivert 驱动",
      description: "请先在概览或设置中启动驱动（或配置免 UAC 授权），否则仅生效 Alt-Svc 剥离",
      tone: "warning",
    });
  }
}

export function refreshCaptureStatusSync(): void {
  try {
    captureStatus.set(CaptureProxy.getStatus());
    syncCaptureQuicBlockState();
  } catch {
    // Ignore in non-native environments
  }
}

export async function refreshCaptureCaStatusAction(): Promise<void> {
  try {
    const st = await CaptureProxy.refreshStatus();
    captureStatus.set(st);
    syncCaptureQuicBlockState();
  } catch {
    refreshCaptureStatusSync();
  }
}

export function refreshCaptureFlowsNow(force = false): void {
  try {
    const st = CaptureProxy.getStatus();
    captureStatus.set(st);
    syncCaptureQuicBlockState();

    if (st.pendingBreakpointCount > 0 || pendingBreakpoints().length > 0) {
      refreshPendingBreakpointsNow(appMode() === "capture");
    }

    const queryObj = {
      search: captureSearch(),
      searchBody: captureSearchBody(),
      category: captureCategory(),
      host: captureHostFilter(),
      process: captureProcessFilter(),
      limit: 1000,
    };
    const querySig = JSON.stringify(queryObj);
    if (!force && st.revision === lastFlowRevision && querySig === lastQuerySig) {
      return;
    }

    const res = CaptureProxy.listFlows(querySig);
    lastFlowRevision = res.revision;
    lastQuerySig = querySig;
    captureFlows.set(res.flows);
    captureDomains.set(res.domains);
    captureProcesses.set(res.processes);
    captureTotalCount.set(res.totalCount);

    const sel = selectedFlowId();
    if (sel !== null) {
      const detail = CaptureProxy.getFlowDetail(sel);
      selectedFlowDetail.set(detail ?? null);
    }
  } catch {
    // Ignore in non-native test mocks
  }
}

export function selectCaptureFlowAction(id: number | null): void {
  selectedFlowId.set(id);
  if (id === null) {
    selectedFlowDetail.set(null);
    return;
  }
  try {
    selectedFlowDetail.set(CaptureProxy.getFlowDetail(id) ?? null);
  } catch {
    selectedFlowDetail.set(null);
  }
}

export async function startCaptureProxyAction(override?: Partial<CaptureClientConfig>): Promise<void> {
  if (captureBusy()) return;
  if (override) {
    captureConfigDirtyBeforeHydration = true;
    captureConfig.set(sanitizeConfig({ ...captureConfig(), ...override }));
    if (captureConfigHydrated) persistCaptureConfigNow();
  }
  captureBusy.set(true);
  try {
    const res = await CaptureProxy.startProxy(JSON.stringify(captureConfig()));
    captureStatus.set(res.status);
    syncCaptureQuicBlockState({ notifyIfNoDriver: res.ok });
    refreshCaptureFlowsNow(true);
    pushToast({
      title: res.ok ? "抓包代理已启动" : "启动抓包代理失败",
      description: res.message,
      tone: res.ok ? "success" : "destructive",
    });
  } catch (err) {
    pushToast({
      title: "启动抓包代理失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    captureBusy.set(false);
  }
}

export function stopCaptureProxyAction(): void {
  try {
    const res = CaptureProxy.stopProxy();
    captureStatus.set(res.status);
    syncCaptureQuicBlockState();
    pushToast({
      title: res.ok ? "抓包代理已停止" : "停止抓包代理失败",
      description: res.message,
      tone: res.ok ? "info" : "warning",
    });
  } catch (err) {
    pushToast({
      title: "停止抓包代理失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  }
}

export async function toggleCaptureProxyAction(): Promise<void> {
  if (captureStatus().running) {
    stopCaptureProxyAction();
  } else {
    await startCaptureProxyAction();
  }
}

let captureConfigSyncTimer: ReturnType<typeof setTimeout> | null = null;

function applyCaptureConfigSync(next: CaptureClientConfig, notifyIfNoDriver = false): void {
  if (captureConfigHydrated) {
    persistCaptureConfigNow();
  }
  try {
    const res = CaptureProxy.updateConfig(JSON.stringify(next));
    captureStatus.set(res.status);
    syncCaptureQuicBlockState({ notifyIfNoDriver });
    if (!res.ok) {
      pushToast({ title: "抓包配置未生效", description: res.message, tone: "warning" });
    }
  } catch {
    // Ignore in non-native environments
  }
}

export function flushCaptureConfigSyncNow(): void {
  if (captureConfigSyncTimer !== null) {
    clearTimeout(captureConfigSyncTimer);
    captureConfigSyncTimer = null;
    applyCaptureConfigSync(captureConfig(), false);
  }
}

export function updateCaptureConfigAction(patch: Partial<CaptureClientConfig>): void {
  if (captureConfigSyncTimer !== null) {
    clearTimeout(captureConfigSyncTimer);
    captureConfigSyncTimer = null;
  }
  captureConfigDirtyBeforeHydration = true;
  const next = sanitizeConfig({ ...captureConfig(), ...patch });
  captureConfig.set(next);
  applyCaptureConfigSync(next, patch.blockQuicUdp443 === true);
}

export function addCaptureScriptRule(initial?: Partial<CaptureScriptRuleConfig>): CaptureScriptRuleConfig {
  flushCaptureConfigSyncNow();
  const rule: CaptureScriptRuleConfig = {
    id: `cap_rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: initial?.name?.trim() || `抓包脚本 #${captureConfig().scriptRules.length + 1}`,
    enabled: initial?.enabled ?? true,
    urlPattern: initial?.urlPattern ?? "*",
    methods: initial?.methods ?? [],
    phase: initial?.phase ?? "both",
    script:
      initial?.script ??
      [
        "async function onRequest(ctx) {",
        '  // 示例：注入请求头或调用 ctx.respond({ status: 200, json: { mocked: true } })',
        '  ctx.request.headers.set("X-MioWire-Proxy", "1");',
        "}",
      ].join("\n"),
  };
  updateCaptureConfigAction({ scriptRules: [rule, ...captureConfig().scriptRules] });
  selectedCaptureScriptId.set(rule.id);
  return rule;
}

export function updateCaptureScriptRule(
  ruleId: string,
  patch: Partial<CaptureScriptRuleConfig>,
): void {
  const onlyTextEdit =
    patch.enabled === undefined && patch.phase === undefined && patch.methods === undefined;
  if (!onlyTextEdit) {
    const next = captureConfig().scriptRules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
    updateCaptureConfigAction({ scriptRules: next });
    return;
  }
  captureConfigDirtyBeforeHydration = true;
  const nextRules = captureConfig().scriptRules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
  const next = sanitizeConfig({ ...captureConfig(), scriptRules: nextRules });
  captureConfig.set(next);
  if (captureConfigSyncTimer !== null) {
    clearTimeout(captureConfigSyncTimer);
  }
  captureConfigSyncTimer = setTimeout(() => {
    captureConfigSyncTimer = null;
    applyCaptureConfigSync(captureConfig(), false);
  }, 240);
}

export function deleteCaptureScriptRule(ruleId: string): void {
  flushCaptureConfigSyncNow();
  const next = captureConfig().scriptRules.filter((r) => r.id !== ruleId);
  updateCaptureConfigAction({ scriptRules: next });
  if (selectedCaptureScriptId() === ruleId) {
    selectedCaptureScriptId.set(next[0]?.id ?? null);
  }
}

export function toggleCaptureBreakpointsEnabled(enabled?: boolean): void {
  const nextVal = enabled ?? !captureConfig().breakpointsEnabled;
  updateCaptureConfigAction({ breakpointsEnabled: nextVal });
  refreshPendingBreakpointsNow(false);
}

export function addCaptureBreakpointRule(
  initial?: Partial<CaptureBreakpointRuleConfig>,
): CaptureBreakpointRuleConfig {
  flushCaptureConfigSyncNow();
  const rule: CaptureBreakpointRuleConfig = {
    id: `cap_bp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: initial?.name?.trim() || `断点规则 #${captureConfig().breakpointRules.length + 1}`,
    enabled: initial?.enabled ?? true,
    urlPattern: initial?.urlPattern ?? "*",
    methods: initial?.methods ?? [],
    breakOnRequest: initial?.breakOnRequest ?? true,
    breakOnResponse: initial?.breakOnResponse ?? true,
  };
  updateCaptureConfigAction({
    breakpointsEnabled: true,
    breakpointRules: [rule, ...captureConfig().breakpointRules],
  });
  selectedCaptureBreakpointId.set(rule.id);
  return rule;
}

export function updateCaptureBreakpointRule(
  ruleId: string,
  patch: Partial<CaptureBreakpointRuleConfig>,
): void {
  const onlyTextEdit =
    patch.enabled === undefined &&
    patch.breakOnRequest === undefined &&
    patch.breakOnResponse === undefined &&
    patch.methods === undefined;
  if (!onlyTextEdit) {
    const next = captureConfig().breakpointRules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
    updateCaptureConfigAction({ breakpointRules: next });
    return;
  }
  captureConfigDirtyBeforeHydration = true;
  const nextRules = captureConfig().breakpointRules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
  const next = sanitizeConfig({ ...captureConfig(), breakpointRules: nextRules });
  captureConfig.set(next);
  if (captureConfigSyncTimer !== null) clearTimeout(captureConfigSyncTimer);
  captureConfigSyncTimer = setTimeout(() => {
    captureConfigSyncTimer = null;
    applyCaptureConfigSync(captureConfig(), false);
  }, 240);
}

export function deleteCaptureBreakpointRule(ruleId: string): void {
  flushCaptureConfigSyncNow();
  const next = captureConfig().breakpointRules.filter((r) => r.id !== ruleId);
  updateCaptureConfigAction({ breakpointRules: next });
  if (selectedCaptureBreakpointId() === ruleId) {
    selectedCaptureBreakpointId.set(next[0]?.id ?? null);
  }
}

export function refreshPendingBreakpointsNow(autoOpen = false): CapturePendingBreakpoint[] {
  try {
    const list = CaptureProxy.listBreakpoints();
    pendingBreakpoints.set(list);
    if (list.length === 0) {
      activePendingBreakpointId.set(null);
      if (breakpointInterceptOpen()) breakpointInterceptOpen.set(false);
      return list;
    }
    const curId = activePendingBreakpointId();
    if (curId === null || !list.some((b) => b.id === curId)) {
      activePendingBreakpointId.set(list[0]!.id);
    }
    const newestId = list.reduce((m, b) => Math.max(m, b.id), 0);
    if (autoOpen && newestId > lastAutoOpenedBpId) {
      lastAutoOpenedBpId = newestId;
      breakpointInterceptOpen.set(true);
    }
    return list;
  } catch {
    return [];
  }
}

export function resolvePendingBreakpointAction(
  id: number,
  resolution: {
    action: "continue" | "abort" | "mock";
    method?: string;
    url?: string;
    status?: number;
    headers?: CaptureHeaderEntry[];
    body?: string;
  },
): boolean {
  try {
    const res = CaptureProxy.resolveBreakpoint(id, JSON.stringify(resolution));
    captureStatus.set(res.status);
    const remaining = refreshPendingBreakpointsNow(false);
    refreshCaptureFlowsNow(true);
    if (!res.ok) {
      pushToast({ title: "断点处理提示", description: res.message, tone: "warning" });
    } else if (remaining.length === 0) {
      breakpointInterceptOpen.set(false);
    }
    return res.ok;
  } catch {
    return false;
  }
}

export function releaseAllBreakpointsAction(): void {
  try {
    const res = CaptureProxy.releaseAllBreakpoints();
    captureStatus.set(res.status);
    pendingBreakpoints.set([]);
    activePendingBreakpointId.set(null);
    breakpointInterceptOpen.set(false);
    refreshCaptureFlowsNow(true);
    pushToast({ title: res.message, tone: res.ok ? "success" : "warning" });
  } catch {
    // Ignore in non-native tests
  }
}

export function toggleCaptureRecordingAction(): void {
  try {
    const next = !captureStatus().recording;
    const st = CaptureProxy.setRecording(next);
    captureStatus.set(st);
  } catch {
    // Ignore
  }
}

export function clearCaptureFlowsAction(): void {
  try {
    const st = CaptureProxy.clearFlows();
    captureStatus.set(st);
    selectedFlowId.set(null);
    selectedFlowDetail.set(null);
    lastFlowRevision = -1;
    refreshCaptureFlowsNow(true);
  } catch {
    // Ignore
  }
}

export function deleteCaptureFlowAction(id: number): void {
  try {
    const st = CaptureProxy.deleteFlow(id);
    captureStatus.set(st);
    if (selectedFlowId() === id) {
      selectedFlowId.set(null);
      selectedFlowDetail.set(null);
    }
    lastFlowRevision = -1;
    refreshCaptureFlowsNow(true);
  } catch {
    // Ignore
  }
}

export async function installCaptureCaAction(): Promise<void> {
  if (captureBusy()) return;
  captureBusy.set(true);
  try {
    const res = await CaptureProxy.installCaCert();
    captureStatus.set(res.status);
    pushToast({
      title: res.ok ? "Root CA 安装成功" : "安装 Root CA 未完成",
      description: res.message,
      tone: res.ok ? "success" : "warning",
    });
  } catch (err) {
    pushToast({
      title: "安装 Root CA 失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    captureBusy.set(false);
  }
}

export async function uninstallCaptureCaAction(): Promise<void> {
  if (captureBusy()) return;
  captureBusy.set(true);
  try {
    const res = await CaptureProxy.uninstallCaCert();
    captureStatus.set(res.status);
    pushToast({
      title: res.ok ? "Root CA 已卸载" : "卸载 Root CA 失败",
      description: res.message,
      tone: res.ok ? "info" : "warning",
    });
  } catch (err) {
    pushToast({
      title: "卸载 Root CA 失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    captureBusy.set(false);
  }
}

export async function detectLocalUpstreamsAction(): Promise<void> {
  try {
    const list = await CaptureProxy.detectUpstreamProxies();
    detectedUpstreams.set(list);
    if (list.length === 0) {
      pushToast({
        title: "未检测到常见本地代理端口",
        description: "已扫描 7890 / 7897 / 10808 / 10809 / 1080 / 8080，可手动填写地址",
        tone: "info",
      });
    }
  } catch {
    detectedUpstreams.set([]);
  }
}

export async function copyCaptureCurlAction(id: number): Promise<void> {
  try {
    const cmd = CaptureProxy.exportCurl(id);
    if (!cmd) {
      pushToast({ title: "未找到请求记录", tone: "warning" });
      return;
    }
    await Clipboard.writeText(cmd);
    pushToast({ title: "已复制为 cURL 命令", tone: "success" });
  } catch (err) {
    pushToast({
      title: "复制 cURL 失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  }
}

export async function exportCaptureHarAction(): Promise<void> {
  try {
    const har = CaptureProxy.exportHar("[]");
    await Clipboard.writeText(har);
    pushToast({
      title: "已复制 HAR 1.2 JSON 到剪贴板",
      description: `包含当前全部 ${captureTotalCount()} 条抓包记录`,
      tone: "success",
    });
  } catch (err) {
    pushToast({
      title: "导出 HAR 失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  }
}

export async function repeatFlowAction(flowId: number): Promise<void> {
  if (replayBusy()) return;
  replayBusy.set(true);
  try {
    const res = await CaptureProxy.repeatFlow(flowId);
    refreshCaptureFlowsNow(true);
    if (res.ok && res.flowId !== null && res.flowId !== undefined) {
      selectCaptureFlowAction(res.flowId);
    }
    pushToast({
      title: res.ok ? "请求已重发" : "重发请求失败",
      description: res.message,
      tone: res.ok ? "success" : "destructive",
    });
  } catch (err) {
    pushToast({
      title: "重发请求失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    replayBusy.set(false);
  }
}

export function openEditRepeatDialog(detail: CaptureFlowDetail): void {
  const skipNames = new Set([
    "host",
    "content-length",
    "content-encoding",
    "proxy-connection",
    "connection",
    "keep-alive",
  ]);
  const headerLines = detail.requestHeaders
    .filter((h) => !skipNames.has(h.name.toLowerCase()) && !h.name.startsWith(":"))
    .map((h) => `${h.name}: ${h.value}`)
    .join("\n");
  replayDraft.set({
    method: detail.summary.method.toUpperCase() || "GET",
    url: detail.summary.url,
    headersText: headerLines,
    body: detail.requestBody.prettyJson ?? detail.requestBody.text ?? "",
  });
  replayDialogOpen.set(true);
}

function parseHeadersText(text: string): CaptureHeaderEntry[] {
  const out: CaptureHeaderEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name) out.push({ name, value });
  }
  return out;
}

export async function sendEditedReplayAction(): Promise<void> {
  if (replayBusy()) return;
  const draft = replayDraft();
  const url = draft.url.trim();
  if (!url) {
    pushToast({ title: "请输入请求 URL", tone: "warning" });
    return;
  }
  replayBusy.set(true);
  try {
    const res = await CaptureProxy.replayRequest(
      JSON.stringify({
        method: draft.method.trim().toUpperCase() || "GET",
        url,
        headers: parseHeadersText(draft.headersText),
        body: draft.body,
      }),
    );
    refreshCaptureFlowsNow(true);
    if (res.ok && res.flowId !== null && res.flowId !== undefined) {
      selectCaptureFlowAction(res.flowId);
      replayDialogOpen.set(false);
    }
    pushToast({
      title: res.ok ? "请求已发送" : "发送请求失败",
      description: res.message,
      tone: res.ok ? "success" : "destructive",
    });
  } catch (err) {
    pushToast({
      title: "发送请求失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    replayBusy.set(false);
  }
}

export function importCaptureHarAction(harText: string): boolean {
  try {
    const res = CaptureProxy.importHar(harText);
    captureStatus.set(res.status);
    refreshCaptureFlowsNow(true);
    if (res.ok) {
      harImportDialogOpen.set(false);
    }
    pushToast({
      title: res.ok ? "HAR 导入成功" : "HAR 导入失败",
      description: res.message,
      tone: res.ok ? "success" : "destructive",
    });
    return res.ok;
  } catch (err) {
    pushToast({
      title: "HAR 导入失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
    return false;
  }
}

export function shapeProcessFromCapture(processName: string, processPath: string): void {
  const cleanName = processName.trim() || "unknown.exe";
  navBackStack.update((list) => [
    ...list.slice(-11),
    {
      mode: "capture",
      tab: activeTab(),
      pipeId: null,
      appId: null,
      ruleId: null,
      label: "返回抓包",
    },
  ]);
  appMode.set("shaping");

  const target = (processPath.trim() || cleanName).toLowerCase();
  const existing = apps().find(
    (a) =>
      a.exePath.toLowerCase() === target ||
      a.name.toLowerCase() === cleanName.toLowerCase(),
  );
  if (existing) {
    openAppDetail(existing.id, { pushBack: false });
    return;
  }
  const created = addCustomAppPath(processPath.trim() || cleanName, false, null, {
    openDetail: false,
  });
  openAppDetail(created.id, { pushBack: false });
}

export function shapeHostFromCapture(host: string): void {
  const cleanHost = host.trim().toLowerCase();
  if (!cleanHost) return;
  navBackStack.update((list) => [
    ...list.slice(-11),
    {
      mode: "capture",
      tab: activeTab(),
      pipeId: null,
      appId: null,
      ruleId: null,
      label: "返回抓包",
    },
  ]);
  appMode.set("shaping");

  const expr = `dst.domain == "${cleanHost}"`;
  const existing = rules().find((r) => r.expression.toLowerCase().includes(cleanHost));
  if (existing) {
    openRuleDetail(existing.id, { pushBack: false });
    return;
  }
  const created = createFilterRule({
    name: `弱网 · ${cleanHost}`,
    mode: "expression",
    expression: expr,
  });
  openRuleDetail(created.id, { pushBack: false });
}

export function addBypassHostFromCapture(host: string): void {
  const clean = host.trim().toLowerCase();
  if (!clean) return;
  const cur = captureConfig().bypassHosts;
  if (cur.some((x) => x.toLowerCase() === clean)) {
    pushToast({ title: `${clean} 已在透传白名单中`, tone: "info" });
    return;
  }
  updateCaptureConfigAction({ bypassHosts: [...cur, clean] });
  pushToast({
    title: "已加入 HTTPS 透传名单",
    description: `${clean} 将跳过 MITM 解密，直接透明隧道转发`,
    tone: "success",
  });
}

export function startCapturePolling(): void {
  if (pollStarted) return;
  pollStarted = true;
  void hydrateCaptureConfig();
  refreshCaptureStatusSync();

  effect(() => {
    void captureSearch();
    void captureSearchBody();
    void captureCategory();
    void captureHostFilter();
    void captureProcessFilter();
    void appMode();
    void activeTab();
    setTimeout(() => {
      if (appMode() === "capture" && activeTab() !== "settings") {
        refreshCaptureFlowsNow(true);
      }
    }, 0);
  });

  setInterval(() => {
    if (!uiActive() || appMode() !== "capture" || activeTab() === "settings") {
      return;
    }
    refreshCaptureFlowsNow(false);
  }, 350);
}
