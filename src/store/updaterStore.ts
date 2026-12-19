import { openUrl, signal } from "nsh";
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  shellInfo,
  type AppUpdate,
} from "nsh/updater";
import { TrafficEngine } from "miowire-native";
import { preferences, pushToast } from "./miowireStore";
import type { UpdateMirrorId } from "../types/miowire";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

export interface UpdateDownloadProgress {
  received: number;
  total: number | null;
  pct: number;
}

const OFFICIAL_MANIFEST_URL =
  "https://github.com/miowire/miowire/releases/latest/download/latest.json";
const GHPROXY_COM_PREFIX = "https://gh-proxy.com/";
const GHPROXY_ORG_PREFIX = "https://gh-proxy.org/";
const RELEASES_PAGE_URL = "https://github.com/miowire/miowire/releases";

interface ManifestCandidate {
  label: string;
  url: string;
  prefix: string;
}

function buildManifestCandidates(mirror: UpdateMirrorId): ManifestCandidate[] {
  const ghCom: ManifestCandidate = {
    label: "gh-proxy.com",
    url: `${GHPROXY_COM_PREFIX}${OFFICIAL_MANIFEST_URL}`,
    prefix: GHPROXY_COM_PREFIX,
  };
  const ghOrg: ManifestCandidate = {
    label: "gh-proxy.org",
    url: `${GHPROXY_ORG_PREFIX}${OFFICIAL_MANIFEST_URL}`,
    prefix: GHPROXY_ORG_PREFIX,
  };
  const direct: ManifestCandidate = {
    label: "GitHub 直连",
    url: OFFICIAL_MANIFEST_URL,
    prefix: "",
  };
  return mirror === "official" ? [direct, ghCom, ghOrg] : [ghCom, ghOrg, direct];
}

export const updatePhase = signal<UpdatePhase>("idle");
export const availableUpdate = signal<AppUpdate | null>(null);
export const updateProgress = signal<UpdateDownloadProgress | null>(null);
export const updateError = signal<string | null>(null);
export const activeUpdateSource = signal<string | null>(null);
export const activeUpdatePrefix = signal<string>("");
export const updateLastCheckedAt = signal<number | null>(null);
export const updateBannerDismissed = signal<boolean>(false);

let downloadAbort: AbortController | null = null;
let startupScheduled = false;

export function getCurrentAppVersion(): string {
  try {
    return shellInfo().version || "0.1.0";
  } catch {
    return "0.1.0";
  }
}

export function isUpdaterPackagedRuntime(): boolean {
  try {
    return Boolean(shellInfo().version);
  } catch {
    return false;
  }
}

function formatErr(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export async function checkAppUpdateAction(opts?: { silent?: boolean }): Promise<void> {
  const silent = Boolean(opts?.silent);
  if (updatePhase() === "checking" || updatePhase() === "downloading" || updatePhase() === "installing") {
    return;
  }

  if (!isUpdaterPackagedRuntime()) {
    updatePhase.set("up_to_date");
    updateError.set(null);
    updateLastCheckedAt.set(Date.now());
    if (!silent) {
      pushToast({
        title: "开发运行模式下跳过原地更新",
        description: "正式打包安装版与便携版将通过静态清单 + GhProxy 镜像检查更新",
        tone: "info",
      });
    }
    return;
  }

  updatePhase.set("checking");
  updateError.set(null);
  updateProgress.set(null);

  const candidates = buildManifestCandidates(preferences().updateMirror ?? "ghproxy");
  let lastErr: string | null = null;

  for (const cand of candidates) {
    try {
      const found = await checkForUpdate({
        url: cand.url,
        locale: preferences().language,
      });
      activeUpdateSource.set(cand.label);
      activeUpdatePrefix.set(cand.prefix);
      updateLastCheckedAt.set(Date.now());

      if (found) {
        availableUpdate.set(found);
        updatePhase.set("available");
        updateBannerDismissed.set(false);
        if (!silent) {
          pushToast({
            title: `发现新版本 v${found.version}`,
            description: found.canInstall
              ? `来源：${cand.label} · 支持应用内一键更新`
              : `来源：${cand.label} · 当前为系统目录安装，请下载安装包升级`,
            tone: "success",
          });
        }
      } else {
        availableUpdate.set(null);
        updatePhase.set("up_to_date");
        if (!silent) {
          pushToast({
            title: "当前已是最新版本",
            description: `已通过 ${cand.label} 校验签名清单`,
            tone: "info",
          });
        }
      }
      return;
    } catch (err) {
      lastErr = `${cand.label}: ${formatErr(err)}`;
    }
  }

  updatePhase.set("error");
  updateError.set(lastErr ?? "检查更新失败");
  if (!silent) {
    pushToast({
      title: "检查更新失败",
      description: lastErr ?? "全部镜像源均暂时不可达",
      tone: "warning",
    });
  }
}

export async function downloadAppUpdateAction(): Promise<void> {
  const upd = availableUpdate();
  if (!upd || !upd.canInstall) return;
  if (updatePhase() === "downloading" || updatePhase() === "installing") return;

  downloadAbort?.abort();
  const controller = new AbortController();
  downloadAbort = controller;

  updateError.set(null);
  updateProgress.set({ received: 0, total: null, pct: 0 });
  updatePhase.set("downloading");

  try {
    let knownTotal: number | null = null;
    await downloadUpdate(
      ({ received, total }) => {
        const safeReceived = Number.isFinite(received) && received > 0 ? received : 0;
        if (typeof total === "number" && Number.isFinite(total) && total > 0) {
          knownTotal = total;
        }
        const pct =
          knownTotal && knownTotal > 0
            ? Math.max(0, Math.min(100, Math.round((safeReceived / knownTotal) * 100)))
            : 0;
        updateProgress.set({ received: safeReceived, total: knownTotal, pct });
      },
      { signal: controller.signal },
    );
    updatePhase.set("ready");
    updateProgress.set({ received: 1, total: 1, pct: 100 });
    pushToast({
      title: `v${upd.version} 已下载就绪`,
      description: "签名校验通过，可立即重启完成替换，或选择退出时自动更新",
      tone: "success",
    });
  } catch (err) {
    const msg = formatErr(err);
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error && (err.name === "AbortError" || msg.includes("ABORT_ERR")));
    if (isAbort) {
      updatePhase.set("available");
      updateProgress.set(null);
      pushToast({ title: "已取消更新下载", tone: "info" });
    } else {
      updatePhase.set("error");
      updateProgress.set(null);
      updateError.set(msg);
      pushToast({
        title: "下载更新失败",
        description: msg,
        tone: "destructive",
      });
    }
  } finally {
    if (downloadAbort === controller) {
      downloadAbort = null;
    }
  }
}

export function cancelUpdateDownloadAction(): void {
  downloadAbort?.abort();
}

export async function installAndRestartUpdateAction(): Promise<void> {
  if (updatePhase() !== "ready") return;
  updatePhase.set("installing");
  try {
    try {
      TrafficEngine.stopEngine();
    } catch {
      // Ignore if monitor-only or test environment
    }
    await new Promise((r) => setTimeout(r, 180));
    await installAndRestart();
  } catch (err) {
    const msg = formatErr(err);
    updatePhase.set("error");
    updateError.set(msg);
    pushToast({
      title: "安装并重启失败",
      description: msg,
      tone: "destructive",
    });
  }
}

export async function installOnQuitUpdateAction(): Promise<void> {
  if (updatePhase() !== "ready") return;
  try {
    await installOnQuit();
    pushToast({
      title: "已设为退出时自动更新",
      description: "下次退出 MioWire 时将自动完成替换，新版本启动即生效",
      tone: "success",
    });
  } catch (err) {
    const msg = formatErr(err);
    updatePhase.set("error");
    updateError.set(msg);
    pushToast({
      title: "预约退出更新失败",
      description: msg,
      tone: "destructive",
    });
  }
}

export async function openManualUpdateUrlAction(): Promise<void> {
  const upd = availableUpdate();
  const ver = upd?.version?.trim();
  const setupOfficial = ver
    ? `https://github.com/miowire/miowire/releases/download/v${ver}/MioWire-${ver}-windows-x64-setup.exe`
    : upd?.url ?? RELEASES_PAGE_URL;
  const prefix =
    (preferences().updateMirror ?? "ghproxy") === "ghproxy"
      ? activeUpdatePrefix() || GHPROXY_COM_PREFIX
      : "";
  const targetUrl =
    prefix && setupOfficial.startsWith("https://github.com/")
      ? `${prefix}${setupOfficial}`
      : setupOfficial;
  try {
    await openUrl(targetUrl);
  } catch (err) {
    pushToast({
      title: "无法打开下载链接",
      description: formatErr(err),
      tone: "warning",
    });
  }
}

export function scheduleStartupUpdateCheck(): void {
  if (startupScheduled || !isUpdaterPackagedRuntime()) return;
  startupScheduled = true;
  setTimeout(() => {
    void checkAppUpdateAction({ silent: true });
  }, 6000);
}
