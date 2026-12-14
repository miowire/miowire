import { Clipboard, Storage, effect, signal } from "nsh";
import {
  CaptureProxy,
  type CaptureFacetCount,
  type CaptureFlowDetail,
  type CaptureFlowSummary,
  type CaptureStatus,
  type DetectedUpstreamProxy,
} from "miowire-native";
import {
  activeTab,
  addCustomAppPath,
  appMode,
  apps,
  createFilterRule,
  navBackStack,
  openAppDetail,
  openRuleDetail,
  pushToast,
  rules,
  uiActive,
} from "./miowireStore";

export type CaptureCategory = "all" | "json" | "ws" | "sse" | "error";

export interface CaptureClientConfig {
  port: number;
  systemProxy: boolean;
  decryptHttps: boolean;
  stripAltSvc: boolean;
  upstreamMode: "direct" | "http" | "socks5";
  upstreamHost: string;
  upstreamPort: number;
  upstreamUsername: string;
  upstreamPassword: string;
  upstreamBypass: string[];
  bypassHosts: string[];
  maxFlows: number;
}

export const CAPTURE_STORAGE_KEY = "miowire.capture.v1";

export const DEFAULT_CAPTURE_CONFIG: CaptureClientConfig = {
  port: 9080,
  systemProxy: true,
  decryptHttps: true,
  stripAltSvc: true,
  upstreamMode: "direct",
  upstreamHost: "127.0.0.1",
  upstreamPort: 7890,
  upstreamUsername: "",
  upstreamPassword: "",
  upstreamBypass: ["localhost", "127.*"],
  bypassHosts: ["*.apple.com", "*.icloud.com", "*.1password.com"],
  maxFlows: 5000,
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
export const captureCategory = signal<CaptureCategory>("all");
export const captureHostFilter = signal<string>("");
export const captureProcessFilter = signal<string>("");

export const detectedUpstreams = signal<DetectedUpstreamProxy[]>([]);
export const caDialogOpen = signal<boolean>(false);
export const upstreamDialogOpen = signal<boolean>(false);

let lastFlowRevision = -1;
let lastQuerySig = "";
let pollStarted = false;
let captureConfigHydrated = false;
let captureConfigDirtyBeforeHydration = false;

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
  };
}

export async function hydrateCaptureConfig(): Promise<void> {
  try {
    const raw = await Storage.getItem(CAPTURE_STORAGE_KEY);
    if (raw && !captureConfigDirtyBeforeHydration) {
      captureConfig.set(sanitizeConfig(JSON.parse(raw) as Partial<CaptureClientConfig>));
    }
  } catch {
    // Keep defaults
  } finally {
    captureConfigHydrated = true;
    if (captureConfigDirtyBeforeHydration) {
      persistCaptureConfigNow();
    }
  }
}

export function refreshCaptureStatusSync(): void {
  try {
    captureStatus.set(CaptureProxy.getStatus());
  } catch {
    // Ignore in non-native environments
  }
}

export async function refreshCaptureCaStatusAction(): Promise<void> {
  try {
    const st = await CaptureProxy.refreshStatus();
    captureStatus.set(st);
  } catch {
    refreshCaptureStatusSync();
  }
}

export function refreshCaptureFlowsNow(force = false): void {
  try {
    const st = CaptureProxy.getStatus();
    captureStatus.set(st);

    const queryObj = {
      search: captureSearch(),
      category: captureCategory(),
      host: captureHostFilter(),
      process: captureProcessFilter(),
      limit: 500,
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

export function updateCaptureConfigAction(patch: Partial<CaptureClientConfig>): void {
  captureConfigDirtyBeforeHydration = true;
  const next = sanitizeConfig({ ...captureConfig(), ...patch });
  captureConfig.set(next);
  if (captureConfigHydrated) {
    persistCaptureConfigNow();
  }
  try {
    const res = CaptureProxy.updateConfig(JSON.stringify(next));
    captureStatus.set(res.status);
    if (!res.ok) {
      pushToast({ title: "抓包配置未生效", description: res.message, tone: "warning" });
    }
  } catch {
    // Ignore in non-native environments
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
    void captureCategory();
    void captureHostFilter();
    void captureProcessFilter();
    if (appMode() === "capture" && activeTab() !== "settings") {
      refreshCaptureFlowsNow(true);
    }
  });

  setInterval(() => {
    if (!uiActive() || appMode() !== "capture" || activeTab() === "settings") {
      return;
    }
    refreshCaptureFlowsNow(false);
  }, 350);
}
