import { Storage, batch, computed, effect, setColorScheme, signal } from "nsh";
import { CaptureProxy, SystemProbe, TrafficEngine, type DriverStatus, type RawProcessNode } from "miowire-native";
import type {
  AppMode,
  AppPreferences,
  AppRule,
  AppTrafficSnapshot,
  CaptureSubTab,
  ChildProcessNode,
  DirectionalPipe,
  FilterRule,
  GroupBandwidthMode,
  LanguageCode,
  LiveConnection,
  NavTab,
  PerAppSpeedSource,
  PipeBinding,
  PipeColorRole,
  PipeGroup,
  RunningProcessOption,
  ToastNotice,
  TrafficSample,
  VisualFilterDraft,
} from "../types/miowire";
import {
  buildExpressionFromVisual,
  cloneDirectionalPipe,
  defaultDirectionalPipe,
  defaultVisualDraft,
} from "./ruleEngine";
import { applyAccentTheme } from "../ui/theme";
import { pollAgentApiHistoryIfChanged, startAgentApiBridge } from "./agentApiBridge";
import {
  DEFAULT_LOCALS,
  clampApiSidebarWidth,
  clampSidebarWidth,
  flushLocalsNow,
  hydrateLocals,
  updateLocals,
  type LocalsPatch,
} from "./localsStore";

function makePipe(opts: {
  downKbps?: number | null;
  upKbps?: number | null;
  latencyMs?: number;
  jitterMs?: number;
  lossPct?: number;
  action?: "allow" | "block";
  burst?: boolean;
}): DirectionalPipe {
  const pipe = defaultDirectionalPipe();
  pipe.action = opts.action ?? "allow";
  pipe.inbound.bandwidthBps = opts.downKbps !== undefined && opts.downKbps !== null ? opts.downKbps * 1024 : null;
  pipe.outbound.bandwidthBps = opts.upKbps !== undefined && opts.upKbps !== null ? opts.upKbps * 1024 : null;
  pipe.inbound.latencyMs = opts.latencyMs ?? 0;
  pipe.outbound.latencyMs = opts.latencyMs ?? 0;
  pipe.inbound.jitterMs = opts.jitterMs ?? 0;
  pipe.outbound.jitterMs = opts.jitterMs ?? 0;
  pipe.inbound.lossPct = opts.lossPct ?? 0;
  pipe.outbound.lossPct = opts.lossPct ?? 0;
  if (opts.burst) {
    pipe.inbound.burstLoss.enabled = true;
    pipe.outbound.burstLoss.enabled = true;
  }
  return pipe;
}

const INITIAL_PIPES: PipeGroup[] = [
  {
    id: "pipe-download-cap",
    name: "下载限速",
    description: "全管道共享 ↓5 MB/s · ↑1 MB/s，避免下载软件抢占日常网页和会议带宽",
    colorRole: "primary",
    builtin: true,
    enabled: true,
    bandwidthMode: "shared",
    pipe: makePipe({ downKbps: 5120, upKbps: 1024 }),
    expiresAt: null,
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  },
  {
    id: "pipe-3g",
    name: "3G 移动弱网",
    description: "模拟典型移动弱网（↓350 KB/s · ↑120 KB/s · 180±35ms · 丢包 2.5%）",
    colorRole: "warning",
    builtin: true,
    enabled: true,
    bandwidthMode: "perMember",
    pipe: makePipe({ downKbps: 350, upKbps: 120, latencyMs: 180, jitterMs: 35, lossPct: 2.5 }),
    expiresAt: null,
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  },
  {
    id: "pipe-congested-wifi",
    name: "拥堵 Wi-Fi（含突发丢包）",
    description: "模拟高抖动与突发连续丢包场景，适合客户端重连与视频卡顿测试",
    colorRole: "chart-5",
    builtin: true,
    enabled: true,
    bandwidthMode: "perMember",
    pipe: makePipe({ latencyMs: 90, jitterMs: 45, lossPct: 4, burst: true }),
    expiresAt: null,
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  },
  {
    id: "pipe-jp-relay",
    name: "跨区高延迟 160ms",
    description: "仅增加固定跨区 RTT 延迟，不限制上下行带宽",
    colorRole: "success",
    builtin: true,
    enabled: true,
    bandwidthMode: "perMember",
    pipe: makePipe({ latencyMs: 160, jitterMs: 12 }),
    expiresAt: null,
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  },
  {
    id: "pipe-block-all",
    name: "完全断网隔离",
    description: "双向拦截全部出站与入站连接，用于阻止静默升级或遥测联网",
    colorRole: "destructive",
    builtin: true,
    enabled: true,
    bandwidthMode: "perMember",
    pipe: makePipe({ action: "block" }),
    expiresAt: null,
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  },
];

function buildInitialHistory(): TrafficSample[] {
  const out: TrafficSample[] = [];
  for (let i = 0; i < 40; i += 1) {
    out.push({
      idx: i,
      label: `-${40 - i}s`,
      downMbps: 0,
      upMbps: 0,
    });
  }
  return out;
}

export const appMode = signal<AppMode>("shaping");
export const captureSubTab = signal<CaptureSubTab>("flows");
export const lastShapingTab = signal<Exclude<NavTab, "settings">>("overview");
export const activeTab = signal<NavTab>("overview");
export const sidebarWidth = signal<number>(DEFAULT_LOCALS.sidebarWidth);
export const apiSidebarWidth = signal<number>(DEFAULT_LOCALS.apiSidebarWidth);

export function setSidebarWidth(mode: AppMode, width: number): void {
  if (!Number.isFinite(width)) return;
  if (mode === "api") {
    const clamped = clampApiSidebarWidth(width);
    apiSidebarWidth.set(clamped);
    updateLocals({ apiSidebarWidth: clamped });
  } else {
    const clamped = clampSidebarWidth(width);
    sidebarWidth.set(clamped);
    updateLocals({ sidebarWidth: clamped });
  }
}
export const engineRunning = signal<boolean>(true);
export const globalBypass = signal<boolean>(false);
export const globalExpiresAt = signal<number | null>(null);
export const uptimeSeconds = signal<number>(0);
export const nowTickMs = signal<number>(Date.now());
export const searchQuery = signal<string>("");
export const connectionsPaused = signal<boolean>(false);
export const helperInstalled = signal<boolean>(false);
export const settingsActiveSection = signal<"general" | "engine" | "capture" | "ai" | "data">("general");
export const driverBusy = signal<boolean>(false);
export const captureQuicBlockActive = signal<boolean>(false);

const DEFAULT_DRIVER_STATUS: DriverStatus = {
  active: false,
  mode: "monitor_only",
  isElevated: false,
  helperRegistered: false,
  daemonAvailable: false,
  daemonPid: null,
  driverFilesPresent: false,
  driverSignatureValid: false,
  driverDir: "",
  driverVersion: "2.2.2",
  packetsPassed: 0,
  packetsShaped: 0,
  packetsDelayed: 0,
  packetsDropped: 0,
  packetsBlocked: 0,
  queuedBytes: 0,
  flowEntries: 0,
  dnsCacheEntries: 0,
  activeRules: 0,
  activeApps: 0,
  lastError: null,
};

export const driverStatus = signal<DriverStatus>({ ...DEFAULT_DRIVER_STATUS });

function applyDriverStatus(st: DriverStatus): void {
  driverStatus.set(st);
  helperInstalled.set(st.helperRegistered || st.active || st.isElevated);
}

export function buildEnginePolicyJson(): string {
  const prefs = preferences();
  return JSON.stringify({
    engineRunning: engineRunning(),
    globalBypass: globalBypass(),
    globalExpiresAt: globalExpiresAt(),
    blockQuicUdp443: captureQuicBlockActive(),
    preferences: {
      bypassLan: prefs.bypassLan,
      bypassLoopback: prefs.bypassLoopback,
      bypassDns: prefs.bypassDns,
      maxQueueMb: prefs.maxQueueMb,
    },
    pipes: pipes().map((p) => ({
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      bandwidthMode: p.bandwidthMode,
      pipe: p.pipe,
      expiresAt: p.expiresAt,
    })),
    apps: apps().map((a) => ({
      id: a.id,
      name: a.name,
      exePath: a.exePath,
      isWildcard: a.isWildcard,
      enabled: a.enabled,
      expiresAt: a.expiresAt,
      includeChildren: a.includeChildren,
      childBucketMode: a.childBucketMode,
      pipeGroupId: a.pipeGroupId,
      binding: a.binding,
    })),
    rules: rules().map((r) => ({
      id: r.id,
      name: r.name,
      enabled: r.enabled,
      priority: r.priority,
      expiresAt: r.expiresAt,
      expression: r.mode === "visual" ? buildExpressionFromVisual(r.visualDraft) : r.expression,
      conflictMode: r.conflictMode,
      binding: r.binding,
    })),
  });
}

export function refreshDriverStatusAction(): void {
  try {
    applyDriverStatus(TrafficEngine.refreshStatus());
  } catch {
    // Ignore when native module is unavailable
  }
}

export async function installHelperTaskAction(): Promise<void> {
  if (driverBusy()) return;
  driverBusy.set(true);
  try {
    const res = await TrafficEngine.installHelperTask();
    applyDriverStatus(res.status);
    if (res.ok) {
      engineRunning.set(true);
      globalBypass.set(false);
      const started = await TrafficEngine.startEngine(buildEnginePolicyJson(), false);
      applyDriverStatus(started.status);
      pushToast({
        title: started.ok ? "永久授权已就绪，驱动已自动启动" : "免 UAC 计划任务助手已就绪",
        description: started.ok ? started.message : res.message,
        tone: started.ok ? "success" : "warning",
      });
    } else {
      pushToast({
        title: "安装后台助手未完成",
        description: res.message,
        tone: "warning",
      });
    }
  } catch (err) {
    pushToast({
      title: "安装后台助手失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    driverBusy.set(false);
  }
}

export async function uninstallHelperTaskAction(): Promise<void> {
  if (driverBusy()) return;
  driverBusy.set(true);
  try {
    const res = await TrafficEngine.uninstallHelperTask();
    applyDriverStatus(res.status);
    pushToast({
      title: res.ok ? "已卸载计划任务后台助手" : "卸载后台助手失败",
      description: res.message,
      tone: res.ok ? "info" : "warning",
    });
  } catch (err) {
    pushToast({
      title: "卸载后台助手失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    driverBusy.set(false);
  }
}

export async function elevateAndStartDriverAction(): Promise<void> {
  if (driverBusy()) return;
  driverBusy.set(true);
  try {
    engineRunning.set(true);
    globalBypass.set(false);
    const res = await TrafficEngine.startEngine(buildEnginePolicyJson(), true);
    applyDriverStatus(res.status);
    pushToast({
      title: res.ok ? "WinDivert 2.2 驱动引擎已启动" : "未能挂载 WinDivert 驱动",
      description: res.message,
      tone: res.ok ? "success" : "warning",
    });
  } catch (err) {
    pushToast({
      title: "启动驱动失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  } finally {
    driverBusy.set(false);
  }
}

export function openEngineSettings(): void {
  settingsActiveSection.set("engine");
  navigateTab("settings");
}

export const windowVisible = signal<boolean>(true);
export const windowMinimized = signal<boolean>(false);
export const uiActive = computed<boolean>(() => windowVisible() && !windowMinimized());

export interface AppRuntimeSnapshot {
  running: boolean;
  mainPid: number | null;
  childTree: ChildProcessNode[];
  liveDownBps: number;
  liveUpBps: number;
}

const EMPTY_APP_RUNTIME: AppRuntimeSnapshot = {
  running: false,
  mainPid: null,
  childTree: [],
  liveDownBps: 0,
  liveUpBps: 0,
};

export const pipes = signal<PipeGroup[]>(INITIAL_PIPES);
export const apps = signal<AppRule[]>([]);
export const appRuntimeMap = signal<Record<string, AppRuntimeSnapshot>>({});
export const rules = signal<FilterRule[]>([]);
export const connections = signal<LiveConnection[]>([]);
export const appTrafficList = signal<AppTrafficSnapshot[]>([]);
export const perAppSpeedSource = signal<PerAppSpeedSource>("needs_elevation");
export const runningProcesses = signal<RunningProcessOption[]>([]);
export const processesLoading = signal<boolean>(false);
export const systemLiveDownBps = signal<number>(0);
export const systemLiveUpBps = signal<number>(0);
export const trafficHistory = signal<TrafficSample[]>(buildInitialHistory());
export const toasts = signal<ToastNotice[]>([]);

export function getAppRuntime(app: AppRule): AppRuntimeSnapshot {
  return appRuntimeMap()[app.id] ?? EMPTY_APP_RUNTIME;
}

export const selectedPipeId = signal<string | null>(null);
export const selectedAppId = signal<string | null>(null);
export const selectedRuleId = signal<string | null>(null);
export const inspectedConnectionId = signal<string | null>(null);

export interface NavBackEntry {
  mode?: AppMode;
  tab: NavTab;
  pipeId: string | null;
  appId: string | null;
  ruleId: string | null;
  label: string;
}

export const navBackStack = signal<NavBackEntry[]>([]);

export const pipeLiveStats = signal<Record<string, { down: number; up: number }>>({});

export function getPipeLiveSpeed(pipe: PipeGroup): { down: number; up: number } {
  return pipeLiveStats()[pipe.id] ?? { down: pipe.liveDownBps, up: pipe.liveUpBps };
}

/** Download speed history in bytes/sec for MioBox-style TrafficChart. */
export const downloadHistory = computed<number[]>(() =>
  trafficHistory().map((s) => Math.round((s.downMbps * 1_000_000) / 8)),
);

/** Upload speed history in bytes/sec for MioBox-style TrafficChart. */
export const uploadHistory = computed<number[]>(() =>
  trafficHistory().map((s) => Math.round((s.upMbps * 1_000_000) / 8)),
);

export const STORAGE_KEY = "miowire.state.v1";

export const DEFAULT_PREFERENCES: AppPreferences = {
  language: "zh-CN",
  appearance: "system",
  accentColor: "blue",
  windowBackdrop: "mica",
  updateMirror: "ghproxy",
  minimizeToTray: true,
  sidebarCollapsed: false,
  bypassLan: false,
  bypassLoopback: true,
  bypassDns: true,
  maxQueueMb: 64,
  confirmDangerousRules: true,
  defaultConflictMode: "override",
};

export const preferences = signal<AppPreferences>({ ...DEFAULT_PREFERENCES });

export type SyncablePreferences = Omit<
  AppPreferences,
  "sidebarCollapsed" | "windowBackdrop" | "minimizeToTray" | "updateMirror"
>;

function pickSyncablePreferences(prefs: AppPreferences): SyncablePreferences {
  return {
    language: prefs.language,
    appearance: prefs.appearance,
    accentColor: prefs.accentColor,
    bypassLan: prefs.bypassLan,
    bypassLoopback: prefs.bypassLoopback,
    bypassDns: prefs.bypassDns,
    maxQueueMb: prefs.maxQueueMb,
    confirmDangerousRules: prefs.confirmDangerousRules,
    defaultConflictMode: prefs.defaultConflictMode,
  };
}

interface PersistedStateSnapshot {
  version: 1;
  savedAt: number;
  preferences: SyncablePreferences;
  engineRunning: boolean;
  globalBypass: boolean;
  pipes: PipeGroup[];
  apps: AppRule[];
  rules: FilterRule[];
}

function sanitizePipeForStorage(p: PipeGroup): PipeGroup {
  return {
    ...p,
    pipe: cloneDirectionalPipe(p.pipe),
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  };
}

function sanitizeAppForStorage(a: AppRule): AppRule {
  return {
    ...a,
    binding:
      a.binding.kind === "custom"
        ? { kind: "custom", pipe: cloneDirectionalPipe(a.binding.pipe) }
        : { ...a.binding },
    running: false,
    mainPid: null,
    childTree: [],
    liveDownBps: 0,
    liveUpBps: 0,
  };
}

function sanitizeRuleForStorage(r: FilterRule): FilterRule {
  return {
    ...r,
    binding:
      r.binding.kind === "custom"
        ? { kind: "custom", pipe: cloneDirectionalPipe(r.binding.pipe) }
        : { ...r.binding },
    hitCount: 0,
    liveDownBps: 0,
    liveUpBps: 0,
  };
}

function buildPersistedSnapshot(): PersistedStateSnapshot {
  return {
    version: 1,
    savedAt: Date.now(),
    preferences: pickSyncablePreferences(preferences()),
    engineRunning: engineRunning(),
    globalBypass: globalBypass(),
    pipes: pipes().map(sanitizePipeForStorage),
    apps: apps().map(sanitizeAppForStorage),
    rules: rules().map(sanitizeRuleForStorage),
  };
}

let persistenceHydrated = false;
let mutatedBeforeHydration = false;
let modeSwitchedBeforeHydration = false;
let navigatedBeforeHydration = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persistStateNow(): void {
  if (!persistenceHydrated && !mutatedBeforeHydration) return;
  try {
    const payload = JSON.stringify(buildPersistedSnapshot());
    void Storage.setItem(STORAGE_KEY, payload).catch(() => undefined);
  } catch {
    // Ignore storage serialization errors in restricted test sandboxes
  }
}

function schedulePersistState(): void {
  if (!persistenceHydrated) {
    mutatedBeforeHydration = true;
  }
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistStateNow();
  }, 150);
}

function applyImportedSnapshot(rawObj: unknown): { ok: boolean; message: string } {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
    return { ok: false, message: "配置 JSON 必须是对象" };
  }
  const obj = rawObj as Record<string, unknown>;

  if (obj.preferences && typeof obj.preferences === "object" && !Array.isArray(obj.preferences)) {
    const rawPrefs = obj.preferences as Partial<AppPreferences>;
    const currentLocal = preferences();
    const lang: LanguageCode =
      rawPrefs.language === "en-US" || rawPrefs.language === "zh-CN"
        ? rawPrefs.language
        : DEFAULT_PREFERENCES.language;
    const nextPrefs: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      ...rawPrefs,
      // Machine-local settings stay governed by locals.json and are never overwritten by sync snapshots
      sidebarCollapsed: currentLocal.sidebarCollapsed,
      windowBackdrop: currentLocal.windowBackdrop,
      minimizeToTray: currentLocal.minimizeToTray,
      updateMirror: currentLocal.updateMirror,
      bypassLan: Boolean(rawPrefs.bypassLan ?? DEFAULT_PREFERENCES.bypassLan),
      bypassLoopback: Boolean(rawPrefs.bypassLoopback ?? DEFAULT_PREFERENCES.bypassLoopback),
      language: lang,
      maxQueueMb:
        typeof rawPrefs.maxQueueMb === "number" && Number.isFinite(rawPrefs.maxQueueMb)
          ? Math.max(16, Math.min(512, Math.round(rawPrefs.maxQueueMb)))
          : DEFAULT_PREFERENCES.maxQueueMb,
    };
    preferences.set(nextPrefs);
    setColorScheme(nextPrefs.appearance);
    applyAccentTheme(nextPrefs.accentColor);
  }

  if (typeof obj.engineRunning === "boolean") {
    engineRunning.set(obj.engineRunning);
  }
  if (typeof obj.globalBypass === "boolean") {
    globalBypass.set(obj.globalBypass);
  }
  if (Array.isArray(obj.pipes) && obj.pipes.length > 0) {
    pipes.set((obj.pipes as PipeGroup[]).map(sanitizePipeForStorage));
  }
  if (Array.isArray(obj.apps)) {
    apps.set((obj.apps as AppRule[]).map(sanitizeAppForStorage));
  }
  if (Array.isArray(obj.rules)) {
    rules.set(
      (obj.rules as FilterRule[])
        .map(sanitizeRuleForStorage)
        .map((r, i) => ({ ...r, priority: typeof r.priority === "number" ? r.priority : i + 1 })),
    );
  }

  return {
    ok: true,
    message: `已加载 ${pipes().length} 个管道 · ${apps().length} 个应用 · ${rules().length} 条规则`,
  };
}

async function hydratePersistedState(): Promise<void> {
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw && !mutatedBeforeHydration) {
      const parsed = JSON.parse(raw) as unknown;
      applyImportedSnapshot(parsed);
    }

    const { locals, mutatedKeys } = await hydrateLocals();
    if (!mutatedKeys.has("sidebarWidth")) {
      sidebarWidth.set(locals.sidebarWidth);
    }
    if (!mutatedKeys.has("apiSidebarWidth")) {
      apiSidebarWidth.set(locals.apiSidebarWidth);
    }
    preferences.update((prev) => ({
      ...prev,
      ...(!mutatedKeys.has("sidebarCollapsed") ? { sidebarCollapsed: locals.sidebarCollapsed } : {}),
      ...(!mutatedKeys.has("windowBackdrop") ? { windowBackdrop: locals.windowBackdrop } : {}),
      ...(!mutatedKeys.has("minimizeToTray") ? { minimizeToTray: locals.minimizeToTray } : {}),
      ...(!mutatedKeys.has("updateMirror") ? { updateMirror: locals.updateMirror } : {}),
    }));

    if (!navigatedBeforeHydration && !mutatedKeys.has("lastShapingTab")) {
      lastShapingTab.set(locals.lastShapingTab);
      if (!modeSwitchedBeforeHydration && activeTab() !== "settings") {
        activeTab.set(locals.lastShapingTab);
      }
    }
    if (!modeSwitchedBeforeHydration && !mutatedKeys.has("lastAppMode")) {
      appMode.set(locals.lastAppMode);
      if (locals.lastAppMode === "shaping" && uiActive()) {
        const tab = activeTab();
        if (tab === "connections" || tab === "apps" || tab === "overview") {
          void telemetryPollFn?.();
        }
      }
    }
  } catch {
    // Fall back to default built-in state on corrupt or unavailable Storage
  } finally {
    persistenceHydrated = true;
    if (mutatedBeforeHydration) {
      persistStateNow();
    }
  }
}

export function exportConfigSnapshotJson(): string {
  return JSON.stringify(buildPersistedSnapshot(), null, 2);
}

export function importConfigSnapshotJson(raw: string): { ok: boolean; message: string } {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const res = applyImportedSnapshot(parsed);
    if (res.ok) {
      mutatedBeforeHydration = true;
      persistenceHydrated = true;
      persistStateNow();
      pushToast({
        title: "已导入配置快照",
        description: res.message,
        tone: "success",
      });
    }
    return res;
  } catch (err) {
    return {
      ok: false,
      message: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function resetAllPreferences(): void {
  updatePreferences({ ...DEFAULT_PREFERENCES });
  pushToast({
    title: DEFAULT_PREFERENCES.language === "zh-CN" ? "已恢复默认偏好设置" : "Preferences reset to defaults",
    tone: "success",
  });
}

export function pushToast(notice: Omit<ToastNotice, "id">): void {
  const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  toasts.update((prev) => [...prev.slice(-3), { ...notice, id }]);
  setTimeout(() => {
    dismissToast(id);
  }, 3600);
}

export function dismissToast(id: string): void {
  toasts.update((prev) => prev.filter((t) => t.id !== id));
}

export function toggleEngine(): void {
  if (!engineRunning()) {
    engineRunning.set(true);
    globalBypass.set(false);
    try {
      const st = TrafficEngine.syncPolicy(buildEnginePolicyJson());
      applyDriverStatus(st);
      pushToast({
        title: "流量引擎已启动",
        description: st.active
          ? `WinDivert 2.2 数据面运行中 (${st.mode})`
          : "当前处于监控模式；可在「设置 → 引擎与安全阀」一键安装助手或提权挂载驱动",
        tone: "success",
      });
    } catch {
      pushToast({ title: "流量引擎已启动", tone: "success" });
    }
  } else {
    engineRunning.set(false);
    globalExpiresAt.set(null);
    try {
      const res = TrafficEngine.stopEngine();
      applyDriverStatus(res.status);
    } catch {
      // Ignore in non-native sandbox
    }
    pushToast({ title: "流量引擎已暂停", description: "所有连接已恢复系统直连", tone: "info" });
  }
}

export function toggleGlobalBypass(): void {
  if (!engineRunning()) {
    engineRunning.set(true);
    globalBypass.set(false);
    pushToast({ title: "已恢复引擎管道控流", tone: "success" });
    return;
  }
  const next = !globalBypass();
  globalBypass.set(next);
  if (next) {
    globalExpiresAt.set(null);
    pushToast({ title: "已暂停全部控流 (Ctrl+Shift+P)", description: "仅保持实时监测，不施加任何限速或弱网", tone: "warning" });
  } else {
    pushToast({ title: "已恢复管道控流", tone: "success" });
  }
}

export function setGlobalCountdown(minutes: number | null): void {
  if (minutes === null) {
    globalExpiresAt.set(null);
    pushToast({ title: "已清除全局定时恢复", tone: "info" });
    syncBackgroundExpiryTimer();
    return;
  }
  engineRunning.set(true);
  globalBypass.set(false);
  globalExpiresAt.set(Date.now() + minutes * 60_000);
  syncBackgroundExpiryTimer();
  pushToast({
    title: `已开启 ${minutes} 分钟临时控流`,
    description: "倒计时结束后将自动暂停全部管道并恢复直连",
    tone: "info",
  });
}

export function setEngineStateDirect(opts: {
  running?: boolean;
  globalBypass?: boolean;
  countdownMinutes?: number | null;
}): void {
  if (opts.countdownMinutes !== undefined) {
    if (opts.countdownMinutes === null) {
      globalExpiresAt.set(null);
    } else {
      engineRunning.set(true);
      globalBypass.set(false);
      globalExpiresAt.set(Date.now() + opts.countdownMinutes * 60_000);
    }
  }
  if (opts.running !== undefined) {
    engineRunning.set(opts.running);
    if (!opts.running) {
      globalExpiresAt.set(null);
    }
  }
  if (opts.globalBypass !== undefined) {
    globalBypass.set(opts.globalBypass);
    if (opts.globalBypass) {
      globalExpiresAt.set(null);
    }
  }
  syncBackgroundExpiryTimer();
  try {
    if (engineRunning()) {
      applyDriverStatus(TrafficEngine.syncPolicy(buildEnginePolicyJson()));
    } else {
      const res = TrafficEngine.stopEngine();
      applyDriverStatus(res.status);
    }
  } catch {
    // Ignore in non-native sandbox
  }
}

export function setItemCountdown(
  kind: "pipe" | "app" | "rule",
  id: string,
  minutes: number | null,
): void {
  const expiresAt = minutes === null ? null : Date.now() + minutes * 60_000;
  if (kind === "pipe") {
    pipes.update((list) => list.map((p) => (p.id === id ? { ...p, enabled: true, expiresAt } : p)));
  } else if (kind === "app") {
    apps.update((list) => list.map((a) => (a.id === id ? { ...a, enabled: true, expiresAt } : a)));
  } else {
    rules.update((list) => list.map((r) => (r.id === id ? { ...r, enabled: true, expiresAt } : r)));
  }
  syncBackgroundExpiryTimer();
  pushToast({
    title: minutes === null ? "已取消规则定时" : `规则将在 ${minutes} 分钟后自动关闭`,
    tone: "info",
  });
}

export function updatePreferences(patch: Partial<AppPreferences>): void {
  preferences.update((prev) => ({ ...prev, ...patch }));
  if (patch.appearance) {
    setColorScheme(patch.appearance);
  }
  if (patch.accentColor) {
    applyAccentTheme(patch.accentColor);
  }

  const localPatch: LocalsPatch = {};
  if (patch.sidebarCollapsed !== undefined) localPatch.sidebarCollapsed = patch.sidebarCollapsed;
  if (patch.windowBackdrop !== undefined) localPatch.windowBackdrop = patch.windowBackdrop;
  if (patch.minimizeToTray !== undefined) localPatch.minimizeToTray = patch.minimizeToTray;
  if (patch.updateMirror !== undefined) localPatch.updateMirror = patch.updateMirror;
  if (Object.keys(localPatch).length > 0) {
    updateLocals(localPatch);
  }

  const hasSyncablePatch = Object.keys(patch).some(
    (k) =>
      k !== "sidebarCollapsed" &&
      k !== "windowBackdrop" &&
      k !== "minimizeToTray" &&
      k !== "updateMirror",
  );
  if (hasSyncablePatch) {
    mutatedBeforeHydration = true;
    persistStateNow();
  }
}

function currentNavReturnEntry(): NavBackEntry {
  const mode = appMode();
  const tab = activeTab();
  const pipeId = selectedPipeId();
  const appId = selectedAppId();
  const ruleId = selectedRuleId();
  let label = "返回";
  if (mode === "api" && tab !== "settings") {
    label = "返回接口调试";
  } else if (mode === "capture" && tab !== "settings") {
    label = "返回抓包";
  } else if (tab === "pipes" && pipeId) {
    const p = pipes().find((x) => x.id === pipeId);
    label = p ? `返回 ${p.name}` : "返回管道";
  } else if (tab === "pipes") {
    label = "返回管道";
  } else if (tab === "apps" && appId) {
    const a = apps().find((x) => x.id === appId);
    label = a ? `返回 ${a.name}` : "返回应用";
  } else if (tab === "apps") {
    label = "返回应用";
  } else if (tab === "rules" && ruleId) {
    const r = rules().find((x) => x.id === ruleId);
    label = r ? `返回规则 #${r.priority}` : "返回规则";
  } else if (tab === "rules") {
    label = "返回规则";
  } else if (tab === "connections") {
    label = "返回连接";
  } else if (tab === "settings") {
    label = "返回设置";
  } else {
    label = "返回概览";
  }
  return { mode, tab, pipeId, appId, ruleId, label };
}

export function navigateTab(tab: NavTab): void {
  navigatedBeforeHydration = true;
  if (tab === "settings") {
    if (activeTab() !== "settings") {
      navBackStack.set([currentNavReturnEntry()]);
    }
    activeTab.set("settings");
    inspectedConnectionId.set(null);
    return;
  }

  navBackStack.set([]);
  modeSwitchedBeforeHydration = true;
  lastShapingTab.set(tab);
  appMode.set("shaping");
  updateLocals({ lastAppMode: "shaping", lastShapingTab: tab }, { immediate: true });
  activeTab.set(tab);
  selectedPipeId.set(null);
  selectedAppId.set(null);
  selectedRuleId.set(null);
  inspectedConnectionId.set(null);
  if (uiActive() && (tab === "connections" || tab === "apps" || tab === "overview")) {
    void telemetryPollFn?.();
  }
}

export function exitSettingsView(): void {
  if (activeTab() !== "settings") return;
  if (navBackStack().length > 0) {
    popNavBack();
    return;
  }
  activeTab.set(lastShapingTab());
}

export function switchAppMode(mode: AppMode): void {
  navBackStack.set([]);
  modeSwitchedBeforeHydration = true;
  appMode.set(mode);
  updateLocals({ lastAppMode: mode }, { immediate: true });
  if (mode === "shaping") {
    activeTab.set(lastShapingTab());
  } else if (activeTab() === "settings") {
    activeTab.set(lastShapingTab());
  }
  inspectedConnectionId.set(null);
  if (mode === "shaping" && uiActive()) {
    const tab = activeTab();
    if (tab === "connections" || tab === "apps" || tab === "overview") {
      void telemetryPollFn?.();
    }
  }
}

export function openPipeDetail(id: string, opts?: { pushBack?: boolean }): void {
  if (opts?.pushBack) {
    const entry = currentNavReturnEntry();
    navBackStack.update((list) => [...list.slice(-11), entry]);
  }
  inspectedConnectionId.set(null);
  activeTab.set("pipes");
  selectedPipeId.set(id);
}

export function openAppDetail(id: string, opts?: { pushBack?: boolean }): void {
  if (opts?.pushBack) {
    const entry = currentNavReturnEntry();
    navBackStack.update((list) => [...list.slice(-11), entry]);
  }
  inspectedConnectionId.set(null);
  activeTab.set("apps");
  selectedAppId.set(id);
}

export function openRuleDetail(id: string, opts?: { pushBack?: boolean }): void {
  if (opts?.pushBack) {
    const entry = currentNavReturnEntry();
    navBackStack.update((list) => [...list.slice(-11), entry]);
  }
  inspectedConnectionId.set(null);
  if (appMode() !== "shaping") {
    modeSwitchedBeforeHydration = true;
    appMode.set("shaping");
  }
  activeTab.set("rules");
  selectedRuleId.set(id);
}

export function popNavBack(): void {
  const stack = navBackStack();
  if (stack.length > 0) {
    const prev = stack[stack.length - 1];
    navBackStack.set(stack.slice(0, -1));
    inspectedConnectionId.set(null);
    if (prev.mode) {
      appMode.set(prev.mode);
    }
    activeTab.set(prev.tab);
    selectedPipeId.set(prev.pipeId);
    selectedAppId.set(prev.appId);
    selectedRuleId.set(prev.ruleId);
    return;
  }
  const tab = activeTab();
  if (tab === "pipes") selectedPipeId.set(null);
  else if (tab === "apps") selectedAppId.set(null);
  else if (tab === "rules") selectedRuleId.set(null);
}

export function updatePipeGroup(id: string, updater: (prev: PipeGroup) => PipeGroup): void {
  pipes.update((list) => list.map((item) => (item.id === id ? updater(item) : item)));
}

export type PipeTemplateKind = "blank" | "cap5m" | "weak3g" | "block";

export function createPipeGroupFromModal(opts: {
  name?: string;
  description?: string;
  colorRole?: PipeColorRole;
  bandwidthMode?: GroupBandwidthMode;
  template?: PipeTemplateKind;
}): PipeGroup {
  const idx = pipes().length + 1;
  let initial: DirectionalPipe;
  let defaultDesc = "新建可复用限速与弱网管道";
  switch (opts.template) {
    case "cap5m":
      initial = makePipe({ downKbps: 5120, upKbps: 1024 });
      defaultDesc = "↓5 MB/s · ↑1 MB/s 限速预设";
      break;
    case "weak3g":
      initial = makePipe({ downKbps: 350, upKbps: 120, latencyMs: 180, jitterMs: 35, lossPct: 2.5 });
      defaultDesc = "典型 3G 移动弱网与丢包模拟";
      break;
    case "block":
      initial = makePipe({ action: "block" });
      defaultDesc = "双向阻断匹配进程或流量的联网权限";
      break;
    default:
      initial = defaultDirectionalPipe();
      break;
  }

  const created: PipeGroup = {
    id: `pipe-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: opts.name?.trim() || `自定义管道 ${idx}`,
    description: opts.description?.trim() || defaultDesc,
    colorRole: opts.colorRole ?? "primary",
    builtin: false,
    enabled: true,
    bandwidthMode: opts.bandwidthMode ?? "perMember",
    pipe: initial,
    expiresAt: null,
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  };
  pipes.update((list) => [...list, created]);
  if (activeTab() === "pipes") {
    selectedPipeId.set(created.id);
  }
  pushToast({ title: `已创建管道「${created.name}」`, tone: "success" });
  return created;
}

export function createPipeGroup(initialPipe?: DirectionalPipe, customName?: string): PipeGroup {
  const idx = pipes().length + 1;
  const created: PipeGroup = {
    id: `pipe-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: customName?.trim() || `自定义管道 ${idx}`,
    description: "新建可复用限速与弱网管道",
    colorRole: "primary",
    builtin: false,
    enabled: true,
    bandwidthMode: "perMember",
    pipe: initialPipe ? cloneDirectionalPipe(initialPipe) : defaultDirectionalPipe(),
    expiresAt: null,
    liveDownBps: 0,
    liveUpBps: 0,
    droppedCount: 0,
    delayedCount: 0,
  };
  pipes.update((list) => [...list, created]);
  if (activeTab() === "pipes") {
    selectedPipeId.set(created.id);
  }
  pushToast({ title: `已创建管道「${created.name}」`, tone: "success" });
  return created;
}

export function deletePipeGroup(id: string): void {
  const target = pipes().find((p) => p.id === id);
  if (!target) return;
  pipes.update((list) => list.filter((p) => p.id !== id));
  // Detach apps or rules referencing this pipe cleanly
  apps.update((list) =>
    list.map((a) => {
      const nextGroupId = a.pipeGroupId === id ? null : a.pipeGroupId;
      let nextBinding: PipeBinding = a.binding;
      if (a.binding.kind === "pipeRef" && a.binding.pipeId === id) {
        nextBinding = { kind: "custom", pipe: cloneDirectionalPipe(target.pipe) };
      } else if (a.pipeGroupId === id && a.binding.kind === "followPipeGroup") {
        nextBinding = { kind: "custom", pipe: cloneDirectionalPipe(target.pipe) };
      }
      return { ...a, pipeGroupId: nextGroupId, binding: nextBinding };
    }),
  );
  rules.update((list) =>
    list.map((r) =>
      r.binding.kind === "pipeRef" && r.binding.pipeId === id
        ? { ...r, binding: { kind: "custom", pipe: cloneDirectionalPipe(target.pipe) } }
        : r,
    ),
  );
  if (selectedPipeId() === id) {
    selectedPipeId.set(null);
  }
  pushToast({ title: `已删除管道「${target.name}」`, description: "原成员已保留等价自定义参数", tone: "info" });
}

export function updateAppRule(id: string, updater: (prev: AppRule) => AppRule): void {
  apps.update((list) => list.map((item) => (item.id === id ? updater(item) : item)));
}

export async function refreshRunningProcesses(): Promise<void> {
  processesLoading.set(true);
  try {
    const list = await SystemProbe.listProcesses();
    runningProcesses.set(
      list.map((p) => ({
        name: p.name,
        exePath: p.exePath,
        pid: p.pid,
        parentPid: p.parentPid,
        childCount: p.childCount,
        hasFullPath: p.hasFullPath,
      })),
    );
  } catch {
    // Keep previous process list if query fails on restricted environment
  } finally {
    processesLoading.set(false);
  }
}

export async function pickExecutablePath(): Promise<string | null> {
  try {
    return await SystemProbe.pickExecutable();
  } catch {
    return null;
  }
}

export async function pickDirectoryPath(): Promise<string | null> {
  try {
    return await SystemProbe.pickDirectory();
  } catch {
    return null;
  }
}

export function addAppFromProcess(
  proc: RunningProcessOption,
  pipeGroupId?: string | null,
  options?: { openDetail?: boolean },
): AppRule {
  const existing = apps().find(
    (a) =>
      a.name.toLowerCase() === proc.name.toLowerCase() &&
      a.exePath.toLowerCase() === proc.exePath.toLowerCase(),
  ) ?? apps().find((a) => a.name.toLowerCase() === proc.name.toLowerCase());
  if (existing) {
    if (pipeGroupId !== undefined) {
      updateAppRule(existing.id, (prev) => ({
        ...prev,
        enabled: true,
        pipeGroupId,
        binding: pipeGroupId ? { kind: "followPipeGroup" } : prev.binding,
      }));
    }
    if (options?.openDetail !== false) {
      selectedAppId.set(existing.id);
    }
    return existing;
  }
  const resolvedPipeId = pipeGroupId === undefined ? null : pipeGroupId;
  const created: AppRule = {
    id: `app-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: proc.name,
    exePath: proc.exePath,
    isWildcard: false,
    enabled: true,
    expiresAt: null,
    includeChildren: true,
    childBucketMode: "sharedWithParent",
    pipeGroupId: resolvedPipeId,
    binding: resolvedPipeId ? { kind: "followPipeGroup" } : { kind: "custom", pipe: defaultDirectionalPipe() },
    running: true,
    mainPid: proc.pid,
    childTree: [],
    liveDownBps: 0,
    liveUpBps: 0,
  };
  apps.update((list) => [created, ...list]);
  if (options?.openDetail !== false) {
    selectedAppId.set(created.id);
  }
  pushToast({ title: `已添加应用 ${proc.name}`, tone: "success" });
  return created;
}

export function addCustomAppPath(
  pathOrPattern: string,
  isWildcard: boolean,
  pipeGroupId?: string | null,
  options?: { openDetail?: boolean },
): AppRule {
  const clean = pathOrPattern.trim();
  const segments = clean.split(/[/\\]/).filter(Boolean);
  const lastSeg = segments[segments.length - 1] || clean;
  const baseName =
    lastSeg === "*.exe" && segments.length >= 2
      ? `${segments[segments.length - 2]}\\*.exe`
      : lastSeg;
  const resolvedPipeId = pipeGroupId ?? null;
  const created: AppRule = {
    id: `app-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: baseName,
    exePath: clean,
    isWildcard,
    enabled: true,
    expiresAt: null,
    includeChildren: true,
    childBucketMode: "sharedWithParent",
    pipeGroupId: resolvedPipeId,
    binding: resolvedPipeId ? { kind: "followPipeGroup" } : { kind: "custom", pipe: defaultDirectionalPipe() },
    running: false,
    mainPid: null,
    childTree: [],
    liveDownBps: 0,
    liveUpBps: 0,
  };
  apps.update((list) => [created, ...list]);
  if (options?.openDetail !== false) {
    selectedAppId.set(created.id);
  }
  pushToast({ title: `已添加应用 ${baseName}`, tone: "success" });
  return created;
}

export function deleteAppRule(id: string): void {
  const target = apps().find((a) => a.id === id);
  apps.update((list) => list.filter((a) => a.id !== id));
  appRuntimeMap.update((prev) => {
    if (!(id in prev)) return prev;
    const next = { ...prev };
    delete next[id];
    return next;
  });
  if (selectedAppId() === id) {
    selectedAppId.set(null);
  }
  if (target) pushToast({ title: `已移除应用 ${target.name}`, tone: "info" });
}

export function updateFilterRule(id: string, updater: (prev: FilterRule) => FilterRule): void {
  rules.update((list) => list.map((item) => (item.id === id ? updater(item) : item)));
}

export function createFilterRule(partial?: {
  name?: string;
  mode?: "visual" | "expression";
  conflictMode?: "override" | "stack";
  draft?: VisualFilterDraft;
  expression?: string;
  pipeId?: string;
}): FilterRule {
  const nextPriority = rules().reduce((m, r) => Math.max(m, r.priority), 0) + 1;
  const visualDraft: VisualFilterDraft = partial?.draft ?? defaultVisualDraft();
  const expr = partial?.expression?.trim() || buildExpressionFromVisual(visualDraft);
  const defaultPipeId = partial?.pipeId ?? pipes()[0]?.id;
  const created: FilterRule = {
    id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: partial?.name?.trim() || `新建规则 #${nextPriority}`,
    enabled: true,
    priority: nextPriority,
    expiresAt: null,
    mode: partial?.mode ?? "visual",
    visualDraft,
    expression: expr,
    conflictMode: partial?.conflictMode ?? preferences().defaultConflictMode,
    binding: defaultPipeId
      ? { kind: "pipeRef", pipeId: defaultPipeId }
      : { kind: "custom", pipe: defaultDirectionalPipe() },
    hitCount: 0,
    liveDownBps: 0,
    liveUpBps: 0,
  };
  rules.update((list) => [...list, created]);
  selectedRuleId.set(created.id);
  return created;
}

export function moveRulePriority(id: string, delta: -1 | 1): void {
  rules.update((list) => {
    const sorted = [...list].sort((a, b) => a.priority - b.priority);
    const idx = sorted.findIndex((r) => r.id === id);
    const swapIdx = idx + delta;
    if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return list;
    const temp = sorted[idx]!;
    sorted[idx] = sorted[swapIdx]!;
    sorted[swapIdx] = temp;
    return sorted.map((item, i) => ({ ...item, priority: i + 1 }));
  });
}

export function deleteFilterRule(id: string): void {
  const target = rules().find((r) => r.id === id);
  rules.update((list) =>
    list
      .filter((r) => r.id !== id)
      .sort((a, b) => a.priority - b.priority)
      .map((item, i) => ({ ...item, priority: i + 1 })),
  );
  if (selectedRuleId() === id) {
    selectedRuleId.set(null);
  }
  if (target) pushToast({ title: `已删除规则「${target.name}」`, tone: "info" });
}

const wildcardRegexCache = new Map<string, RegExp>();

function matchWildcardPath(pattern: string, target: string): boolean {
  let re = wildcardRegexCache.get(pattern);
  if (!re) {
    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/\\\\]*");
    re = new RegExp(`^${escaped}$`, "i");
    if (wildcardRegexCache.size >= 128) {
      const oldest = wildcardRegexCache.keys().next().value;
      if (oldest !== undefined) wildcardRegexCache.delete(oldest);
    }
    wildcardRegexCache.set(pattern, re);
  }
  return re.test(target);
}

function computeAppRuntimeState(
  currentApps: AppRule[],
  rawNodes: RawProcessNode[],
  appTraffic: {
    name: string;
    exePath: string;
    liveDownBps: number;
    liveUpBps: number;
    hasFullPath: boolean;
  }[],
  prevRuntimeMap: Record<string, AppRuntimeSnapshot>,
  prevPipeStats: Record<string, { down: number; up: number }>,
): {
  nextRuntimeMap: Record<string, AppRuntimeSnapshot> | null;
  nextPipeStats: Record<string, { down: number; up: number }> | null;
} {
  const rateByPath = new Map<string, { down: number; up: number }>();
  const rateByName = new Map<string, { down: number; up: number }>();
  for (const entry of appTraffic) {
    const pair = {
      down: Math.max(0, Math.round(entry.liveDownBps)),
      up: Math.max(0, Math.round(entry.liveUpBps)),
    };
    if (entry.hasFullPath) {
      rateByPath.set(entry.exePath.toLowerCase(), pair);
    }
    const lowName = entry.name.toLowerCase();
    const prevName = rateByName.get(lowName);
    rateByName.set(lowName, {
      down: (prevName?.down ?? 0) + pair.down,
      up: (prevName?.up ?? 0) + pair.up,
    });
  }

  const childrenByParent = new Map<number, RawProcessNode[]>();
  for (const node of rawNodes) {
    const list = childrenByParent.get(node.parentPid);
    if (list) list.push(node);
    else childrenByParent.set(node.parentPid, [node]);
  }

  const nextMap: Record<string, AppRuntimeSnapshot> = {};
  const nextPipes: Record<string, { down: number; up: number }> = {};
  let runtimeChanged = Object.keys(prevRuntimeMap).length !== currentApps.length;

  for (const app of currentApps) {
    const matched = rawNodes.filter((n) => {
      if (app.isWildcard) {
        return matchWildcardPath(app.exePath, n.exePath) || matchWildcardPath(app.exePath, n.name);
      }
      const hasSlash = app.exePath.includes("\\") || app.exePath.includes("/");
      if (hasSlash && (n.exePath.includes("\\") || n.exePath.includes("/"))) {
        return n.exePath.toLowerCase() === app.exePath.toLowerCase();
      }
      return n.name.toLowerCase() === app.name.toLowerCase();
    });

    const isRunning = matched.length > 0;
    const primary = matched[0] ?? null;
    const nextMainPid = primary ? primary.pid : null;
    const matchedPids = new Set(matched.map((m) => m.pid));

    const children: ChildProcessNode[] = [];
    for (const parent of matched) {
      const candidates = childrenByParent.get(parent.pid);
      if (!candidates) continue;
      for (const child of candidates) {
        if (matchedPids.has(child.pid)) continue;
        children.push({
          pid: child.pid,
          name: child.name,
          exePath: child.exePath,
          liveDownBps: 0,
          liveUpBps: 0,
        });
        if (children.length >= 24) break;
      }
      if (children.length >= 24) break;
    }

    const hit =
      (!app.isWildcard ? rateByPath.get(app.exePath.toLowerCase()) : undefined) ??
      rateByName.get(app.name.toLowerCase());
    const liveDownBps = hit?.down ?? 0;
    const liveUpBps = hit?.up ?? 0;

    const prev = prevRuntimeMap[app.id];
    const prevChildKey = prev ? prev.childTree.map((c) => c.pid).join(",") : "";
    const nextChildKey = children.map((c) => c.pid).join(",");
    if (
      !prev ||
      prev.running !== isRunning ||
      prev.mainPid !== nextMainPid ||
      prevChildKey !== nextChildKey ||
      prev.liveDownBps !== liveDownBps ||
      prev.liveUpBps !== liveUpBps
    ) {
      runtimeChanged = true;
      nextMap[app.id] = {
        running: isRunning,
        mainPid: nextMainPid,
        childTree: children,
        liveDownBps,
        liveUpBps,
      };
    } else {
      nextMap[app.id] = prev;
    }

    if (app.enabled && (liveDownBps > 0 || liveUpBps > 0)) {
      const targetPipeId =
        app.binding.kind === "followPipeGroup"
          ? app.pipeGroupId
          : app.binding.kind === "pipeRef"
            ? app.binding.pipeId
            : null;
      if (targetPipeId) {
        const cur = nextPipes[targetPipeId];
        nextPipes[targetPipeId] = {
          down: (cur?.down ?? 0) + liveDownBps,
          up: (cur?.up ?? 0) + liveUpBps,
        };
      }
    }
  }

  let pipeChanged = Object.keys(prevPipeStats).length !== Object.keys(nextPipes).length;
  if (!pipeChanged) {
    for (const [k, v] of Object.entries(nextPipes)) {
      const prevV = prevPipeStats[k];
      if (!prevV || prevV.down !== v.down || prevV.up !== v.up) {
        pipeChanged = true;
        break;
      }
    }
  }

  return {
    nextRuntimeMap: runtimeChanged ? nextMap : null,
    nextPipeStats: pipeChanged ? nextPipes : null,
  };
}

let simStarted = false;
let foregroundTimer: ReturnType<typeof setInterval> | null = null;
let backgroundExpiryTimer: ReturnType<typeof setInterval> | null = null;
let telemetryPollFn: (() => Promise<void>) | null = null;

function hasAnyActiveCountdown(): boolean {
  return (
    globalExpiresAt() !== null ||
    pipes().some((p) => p.expiresAt !== null) ||
    apps().some((a) => a.expiresAt !== null) ||
    rules().some((r) => r.expiresAt !== null)
  );
}

function processExpiriesAndUptime(tickUiClock: boolean): void {
  const now = Date.now();
  const hasAnyExpiry = hasAnyActiveCountdown();
  if (tickUiClock && hasAnyExpiry) {
    nowTickMs.set(now);
  }
  if (tickUiClock && engineRunning()) {
    uptimeSeconds.update((s) => s + 1);
  }

  batch(() => {
    const gExp = globalExpiresAt();
    if (gExp && now >= gExp) {
      globalExpiresAt.set(null);
      globalBypass.set(true);
      pushToast({ title: "定时控流已结束", description: "已自动暂停全部限速与弱网", tone: "info" });
    }

    if (pipes().some((p) => p.expiresAt !== null && now >= p.expiresAt)) {
      pipes.update((list) =>
        list.map((p) => (p.expiresAt && now >= p.expiresAt ? { ...p, enabled: false, expiresAt: null } : p)),
      );
    }
    if (apps().some((a) => a.expiresAt !== null && now >= a.expiresAt)) {
      apps.update((list) =>
        list.map((a) => (a.expiresAt && now >= a.expiresAt ? { ...a, enabled: false, expiresAt: null } : a)),
      );
    }
    if (rules().some((r) => r.expiresAt !== null && now >= r.expiresAt)) {
      rules.update((list) =>
        list.map((r) => (r.expiresAt && now >= r.expiresAt ? { ...r, enabled: false, expiresAt: null } : r)),
      );
    }
  });
}

function stopForegroundTimer(): void {
  if (foregroundTimer !== null) {
    clearInterval(foregroundTimer);
    foregroundTimer = null;
  }
}

function stopBackgroundExpiryTimer(): void {
  if (backgroundExpiryTimer !== null) {
    clearInterval(backgroundExpiryTimer);
    backgroundExpiryTimer = null;
  }
}

function syncBackgroundExpiryTimer(): void {
  if (!simStarted) return;
  if (uiActive()) {
    stopBackgroundExpiryTimer();
    return;
  }
  if (hasAnyActiveCountdown()) {
    if (backgroundExpiryTimer === null) {
      backgroundExpiryTimer = setInterval(() => {
        processExpiriesAndUptime(false);
        if (!hasAnyActiveCountdown()) {
          stopBackgroundExpiryTimer();
        }
      }, 1000);
    }
  } else {
    stopBackgroundExpiryTimer();
  }
}

function startForegroundTimer(): void {
  stopBackgroundExpiryTimer();
  if (foregroundTimer !== null) return;
  foregroundTimer = setInterval(() => {
    pollAgentApiHistoryIfChanged();
    processExpiriesAndUptime(true);
    void telemetryPollFn?.();
  }, 1000);
}

/** Suspends or resumes foreground GUI telemetry & native ETW accumulation on tray/minimize transitions. */
export function onWindowVisibilityChanged(active: boolean): void {
  try {
    SystemProbe.setTelemetryActive(active);
  } catch {
    // Ignore in environments where native probe is unavailable
  }
  if (!simStarted) return;
  if (active) {
    startForegroundTimer();
    pollAgentApiHistoryIfChanged();
    void telemetryPollFn?.();
  } else {
    stopForegroundTimer();
    syncBackgroundExpiryTimer();
  }
}

let policySyncTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePolicySync(): void {
  if (policySyncTimer !== null) clearTimeout(policySyncTimer);
  policySyncTimer = setTimeout(() => {
    policySyncTimer = null;
    try {
      const st = TrafficEngine.syncPolicy(buildEnginePolicyJson());
      applyDriverStatus(st);
    } catch {
      // Ignore in non-native environments
    }
  }, 80);
}

/** Flushes pending persisted configuration, releases WinDivert handles, and stops timers prior to exit. */
export async function shutdownCleanup(): Promise<void> {
  stopForegroundTimer();
  stopBackgroundExpiryTimer();
  if (policySyncTimer !== null) {
    clearTimeout(policySyncTimer);
    policySyncTimer = null;
  }
  try {
    SystemProbe.setTelemetryActive(false);
  } catch {
    // Ignore
  }
  captureQuicBlockActive.set(false);
  try {
    TrafficEngine.stopEngine();
  } catch {
    // Ignore
  }
  try {
    CaptureProxy.stopProxy();
  } catch {
    // Ignore
  }
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
    persistStateNow();
  }
  await flushLocalsNow();
}

export function startSimulationLoop(): () => void {
  if (simStarted) return () => {};
  simStarted = true;
  void hydratePersistedState();
  try {
    applyDriverStatus(TrafficEngine.getStatus());
  } catch {
    // Ignore in non-native environments
  }
  effect(() => {
    void preferences();
    void pipes();
    void apps();
    void rules();
    void engineRunning();
    void globalBypass();
    void globalExpiresAt();
    if (persistenceHydrated) {
      schedulePersistState();
    }
    schedulePolicySync();
  });
  effect(() => {
    void captureQuicBlockActive();
    schedulePolicySync();
  });
  startAgentApiBridge();
  let seq = 40;
  let inFlight = false;

  const pollRealTelemetry = async () => {
    if (!uiActive() || inFlight) return;
    inFlight = true;
    try {
      const tab = activeTab();
      const paused = connectionsPaused();
      const tier: "minimal" | "apps" | "full" =
        tab === "connections" && !paused
          ? "full"
          : tab === "overview" || tab === "apps" || apps().length > 0
            ? "apps"
            : "minimal";

      const sample = await SystemProbe.sampleNetworkTiered(tier);
      if (!uiActive()) return;

      const downBps = Math.max(0, Math.round(sample.totalDownBps));
      const upBps = Math.max(0, Math.round(sample.totalUpBps));

      const { nextRuntimeMap, nextPipeStats } = computeAppRuntimeState(
        apps(),
        sample.rawProcesses,
        sample.appTraffic,
        appRuntimeMap(),
        pipeLiveStats(),
      );

      let nextDriverSt: DriverStatus | null = null;
      try {
        nextDriverSt = TrafficEngine.getStatus();
      } catch {
        // Ignore in non-native environments
      }

      seq += 1;
      batch(() => {
        if (nextDriverSt) {
          applyDriverStatus(nextDriverSt);
        }
        systemLiveDownBps.set(downBps);
        systemLiveUpBps.set(upBps);

        const src = sample.perAppSpeedSource;
        if (
          src === "windivert" ||
          src === "etw" ||
          src === "needs_elevation" ||
          src === "unsupported"
        ) {
          perAppSpeedSource.set(src);
        }

        if (tier === "full" && !connectionsPaused()) {
          connections.set(
            sample.connections.map((c) => ({
              id: c.id,
              appName: c.appName,
              exePath: c.exePath,
              pid: c.pid,
              parentAppName: c.parentAppName ?? null,
              protocol: c.protocol === "UDP" ? "UDP" : c.protocol === "ICMP" ? "ICMP" : "TCP",
              localAddr: c.localAddr,
              localPort: c.localPort,
              remoteAddr: c.remoteAddr,
              remotePort: c.remotePort,
              remoteDomain: c.remoteDomain ?? null,
              isLan: c.isLan,
              isDns: false,
              direction: "outbound",
              demandDownBps: 0,
              demandUpBps: 0,
              liveDownBps: Math.max(0, Math.round(c.liveDownBps ?? 0)),
              liveUpBps: Math.max(0, Math.round(c.liveUpBps ?? 0)),
              injectedDelayedPkts: 0,
              injectedLostPkts: 0,
            })),
          );

          appTrafficList.set(
            sample.appTraffic.map((a) => ({
              appKey: a.appKey,
              name: a.name,
              exePath: a.exePath,
              pid: a.pid,
              processCount: a.processCount,
              connectionCount: a.connectionCount,
              lanConnectionCount: a.lanConnectionCount,
              wanConnectionCount: a.wanConnectionCount,
              liveDownBps: Math.max(0, Math.round(a.liveDownBps)),
              liveUpBps: Math.max(0, Math.round(a.liveUpBps)),
              totalDownBytes: Math.max(0, Math.round(a.totalDownBytes)),
              totalUpBytes: Math.max(0, Math.round(a.totalUpBytes)),
              hasFullPath: a.hasFullPath,
            })),
          );
        }

        if (nextRuntimeMap !== null) {
          appRuntimeMap.set(nextRuntimeMap);
        }
        if (nextPipeStats !== null) {
          pipeLiveStats.set(nextPipeStats);
        }

        trafficHistory.update((hist) => [
          ...hist.slice(-39),
          {
            idx: seq,
            label: "实时",
            downMbps: Number(((downBps * 8) / 1_000_000).toFixed(2)),
            upMbps: Number(((upBps * 8) / 1_000_000).toFixed(2)),
          },
        ]);
      });
    } catch {
      // Ignore transient telemetry errors
    } finally {
      inFlight = false;
    }
  };

  telemetryPollFn = pollRealTelemetry;

  if (uiActive()) {
    void pollRealTelemetry();
    startForegroundTimer();
  } else {
    syncBackgroundExpiryTimer();
  }

  return () => {
    stopForegroundTimer();
    stopBackgroundExpiryTimer();
    telemetryPollFn = null;
    simStarted = false;
  };
}
