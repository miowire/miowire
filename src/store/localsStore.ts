import { mkdir, readFile, writeFile } from "fs/promises";
import { Storage } from "nsh";
import process from "process";
import type {
  AppMode,
  NavTab,
  UpdateMirrorId,
  WindowBackdrop,
} from "../types/miowire";

export type ShapingTabId = Exclude<NavTab, "settings">;

export interface CaptureUiLocals {
  splitAxis: "horizontal" | "vertical";
  viewMode: "sequence" | "tree";
  inspectorMode: "split" | "tabs";
  searchBody: boolean;
  inspectorSize: number;
}

export interface ApiUiLocals {
  splitAxis: "horizontal" | "vertical";
  requestPaneSize: number;
  recordToCapture: boolean;
  autoCookies: boolean;
}

export interface LocalsSnapshot {
  version: 1;
  savedAt: number;
  lastAppMode: AppMode;
  lastShapingTab: ShapingTabId;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  apiSidebarWidth: number;
  windowBackdrop: WindowBackdrop;
  minimizeToTray: boolean;
  updateMirror: UpdateMirrorId;
  aiRedactCaptureSecrets: boolean;
  captureUi: CaptureUiLocals;
  apiUi: ApiUiLocals;
}

export function clampSidebarWidth(n: number): number {
  return Math.max(180, Math.min(360, Math.round(n)));
}

export function clampApiSidebarWidth(n: number): number {
  return Math.max(210, Math.min(480, Math.round(n)));
}

export const LOCALS_STORAGE_KEY = "miowire.locals.v1";
export const LOCAL_ONLY_PREF_KEYS = [
  "sidebarCollapsed",
  "windowBackdrop",
  "minimizeToTray",
  "updateMirror",
] as const;

export type LocalOnlyPrefKey = (typeof LOCAL_ONLY_PREF_KEYS)[number];

export const DEFAULT_CAPTURE_UI_LOCALS: CaptureUiLocals = {
  splitAxis: "horizontal",
  viewMode: "sequence",
  inspectorMode: "split",
  searchBody: false,
  inspectorSize: 440,
};

export const DEFAULT_API_UI_LOCALS: ApiUiLocals = {
  splitAxis: "horizontal",
  requestPaneSize: 0,
  recordToCapture: true,
  autoCookies: true,
};

export const DEFAULT_LOCALS: LocalsSnapshot = {
  version: 1,
  savedAt: 0,
  lastAppMode: "shaping",
  lastShapingTab: "overview",
  sidebarCollapsed: false,
  sidebarWidth: 210,
  apiSidebarWidth: 256,
  windowBackdrop: "mica",
  minimizeToTray: true,
  updateMirror: "ghproxy",
  aiRedactCaptureSecrets: true,
  captureUi: { ...DEFAULT_CAPTURE_UI_LOCALS },
  apiUi: { ...DEFAULT_API_UI_LOCALS },
};

function cloneLocals(src: LocalsSnapshot): LocalsSnapshot {
  return {
    ...src,
    captureUi: { ...src.captureUi },
    apiUi: { ...src.apiUi },
  };
}

function isShapingTab(val: unknown): val is ShapingTabId {
  return (
    val === "overview" ||
    val === "pipes" ||
    val === "apps" ||
    val === "rules" ||
    val === "connections"
  );
}

function isWindowBackdrop(val: unknown): val is WindowBackdrop {
  return val === "auto" || val === "mica" || val === "acrylic" || val === "none";
}

function isUpdateMirror(val: unknown): val is UpdateMirrorId {
  return val === "ghproxy" || val === "official";
}

function sanitizeCaptureUi(raw: unknown): Partial<CaptureUiLocals> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<CaptureUiLocals> = {};
  if (obj.splitAxis === "horizontal" || obj.splitAxis === "vertical") {
    out.splitAxis = obj.splitAxis;
  }
  if (obj.viewMode === "sequence" || obj.viewMode === "tree") {
    out.viewMode = obj.viewMode;
  }
  if (obj.inspectorMode === "split" || obj.inspectorMode === "tabs") {
    out.inspectorMode = obj.inspectorMode;
  }
  if (typeof obj.searchBody === "boolean") {
    out.searchBody = obj.searchBody;
  }
  if (typeof obj.inspectorSize === "number" && Number.isFinite(obj.inspectorSize)) {
    out.inspectorSize = Math.max(280, Math.min(1200, Math.round(obj.inspectorSize)));
  }
  return out;
}

function sanitizeApiUi(raw: unknown): Partial<ApiUiLocals> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<ApiUiLocals> = {};
  if (obj.splitAxis === "horizontal" || obj.splitAxis === "vertical") {
    out.splitAxis = obj.splitAxis;
  }
  if (typeof obj.requestPaneSize === "number" && Number.isFinite(obj.requestPaneSize)) {
    out.requestPaneSize =
      obj.requestPaneSize <= 0 ? 0 : Math.max(220, Math.min(1200, Math.round(obj.requestPaneSize)));
  }
  if (typeof obj.recordToCapture === "boolean") {
    out.recordToCapture = obj.recordToCapture;
  }
  if (typeof obj.autoCookies === "boolean") {
    out.autoCookies = obj.autoCookies;
  }
  return out;
}

export function sanitizeLocals(
  raw: unknown,
): Partial<Omit<LocalsSnapshot, "version" | "savedAt" | "captureUi" | "apiUi">> & {
  savedAt?: number;
  captureUi?: Partial<CaptureUiLocals>;
  apiUi?: Partial<ApiUiLocals>;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<Omit<LocalsSnapshot, "version" | "savedAt" | "captureUi" | "apiUi">> & {
    savedAt?: number;
    captureUi?: Partial<CaptureUiLocals>;
    apiUi?: Partial<ApiUiLocals>;
  } = {};

  if (typeof obj.savedAt === "number" && Number.isFinite(obj.savedAt)) {
    out.savedAt = obj.savedAt;
  }
  if (obj.lastAppMode === "shaping" || obj.lastAppMode === "capture" || obj.lastAppMode === "api") {
    out.lastAppMode = obj.lastAppMode;
  }
  if (isShapingTab(obj.lastShapingTab)) {
    out.lastShapingTab = obj.lastShapingTab;
  }
  if (typeof obj.sidebarCollapsed === "boolean") {
    out.sidebarCollapsed = obj.sidebarCollapsed;
  }
  if (typeof obj.sidebarWidth === "number" && Number.isFinite(obj.sidebarWidth)) {
    out.sidebarWidth = clampSidebarWidth(obj.sidebarWidth);
  }
  if (typeof obj.apiSidebarWidth === "number" && Number.isFinite(obj.apiSidebarWidth)) {
    out.apiSidebarWidth = clampApiSidebarWidth(obj.apiSidebarWidth);
  }
  if (isWindowBackdrop(obj.windowBackdrop)) {
    out.windowBackdrop = obj.windowBackdrop;
  }
  if (typeof obj.minimizeToTray === "boolean") {
    out.minimizeToTray = obj.minimizeToTray;
  }
  if (isUpdateMirror(obj.updateMirror)) {
    out.updateMirror = obj.updateMirror;
  }
  if (typeof obj.aiRedactCaptureSecrets === "boolean") {
    out.aiRedactCaptureSecrets = obj.aiRedactCaptureSecrets;
  }
  if (obj.captureUi && typeof obj.captureUi === "object" && !Array.isArray(obj.captureUi)) {
    const cap = sanitizeCaptureUi(obj.captureUi);
    if (Object.keys(cap).length > 0) {
      out.captureUi = cap;
    }
  }
  if (obj.apiUi && typeof obj.apiUi === "object" && !Array.isArray(obj.apiUi)) {
    const api = sanitizeApiUi(obj.apiUi);
    if (Object.keys(api).length > 0) {
      out.apiUi = api;
    }
  }
  return out;
}

export function getLocalsFilePath(): string | null {
  try {
    const dir = process.dataDir;
    if (typeof dir !== "string" || !dir.trim()) return null;
    const trimmed = dir.replace(/[/\\]+$/, "");
    const sep = trimmed.includes("\\") ? "\\" : "/";
    return `${trimmed}${sep}locals.json`;
  } catch {
    return null;
  }
}

let currentLocals: LocalsSnapshot = cloneLocals(DEFAULT_LOCALS);
let localsHydrated = false;
let hydratePromise: Promise<{ locals: LocalsSnapshot; mutatedKeys: ReadonlySet<string> }> | null =
  null;
const mutatedKeys = new Set<string>();
let writeTimer: ReturnType<typeof setTimeout> | null = null;

export function getLocalsSnapshot(): LocalsSnapshot {
  return cloneLocals(currentLocals);
}

export async function persistLocalsNow(): Promise<void> {
  if (!localsHydrated && mutatedKeys.size === 0) return;
  let payload = "";
  try {
    currentLocals = {
      ...currentLocals,
      version: 1,
      savedAt: Date.now(),
    };
    payload = JSON.stringify(currentLocals, null, 2);
  } catch {
    return;
  }

  try {
    await Storage.setItem(LOCALS_STORAGE_KEY, payload);
  } catch {
    // Ignore Storage failures in restricted sandboxes
  }

  const filePath = getLocalsFilePath();
  if (filePath) {
    try {
      const dataDir = process.dataDir;
      if (typeof dataDir === "string" && dataDir.trim()) {
        await mkdir(dataDir, { recursive: true });
      }
      await writeFile(filePath, payload);
    } catch {
      // Ignore file I/O errors in sandboxed / headless tests
    }
  }
}

function schedulePersistLocals(): void {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void persistLocalsNow();
  }, 80);
}

export async function flushLocalsNow(): Promise<void> {
  if (writeTimer !== null) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  await persistLocalsNow();
}

export type LocalsPatch = Partial<
  Omit<LocalsSnapshot, "version" | "savedAt" | "captureUi" | "apiUi">
> & {
  captureUi?: Partial<CaptureUiLocals>;
  apiUi?: Partial<ApiUiLocals>;
};

export function updateLocals(
  patch: LocalsPatch,
  opts?: { immediate?: boolean },
): void {
  const keys = Object.keys(patch) as (keyof LocalsPatch)[];
  if (!localsHydrated) {
    for (const k of keys) {
      if (patch[k] !== undefined) {
        mutatedKeys.add(String(k));
      }
    }
  }

  currentLocals = {
    ...currentLocals,
    ...(patch.lastAppMode !== undefined ? { lastAppMode: patch.lastAppMode } : {}),
    ...(patch.lastShapingTab !== undefined ? { lastShapingTab: patch.lastShapingTab } : {}),
    ...(patch.sidebarCollapsed !== undefined ? { sidebarCollapsed: patch.sidebarCollapsed } : {}),
    ...(patch.sidebarWidth !== undefined ? { sidebarWidth: clampSidebarWidth(patch.sidebarWidth) } : {}),
    ...(patch.apiSidebarWidth !== undefined
      ? { apiSidebarWidth: clampApiSidebarWidth(patch.apiSidebarWidth) }
      : {}),
    ...(patch.windowBackdrop !== undefined ? { windowBackdrop: patch.windowBackdrop } : {}),
    ...(patch.minimizeToTray !== undefined ? { minimizeToTray: patch.minimizeToTray } : {}),
    ...(patch.updateMirror !== undefined ? { updateMirror: patch.updateMirror } : {}),
    ...(patch.aiRedactCaptureSecrets !== undefined
      ? { aiRedactCaptureSecrets: patch.aiRedactCaptureSecrets }
      : {}),
    captureUi: patch.captureUi
      ? { ...currentLocals.captureUi, ...sanitizeCaptureUi(patch.captureUi) }
      : currentLocals.captureUi,
    apiUi: patch.apiUi
      ? { ...currentLocals.apiUi, ...sanitizeApiUi(patch.apiUi) }
      : currentLocals.apiUi,
  };

  if (opts?.immediate) {
    if (writeTimer !== null) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    void persistLocalsNow();
  } else {
    schedulePersistLocals();
  }
}

async function readLocalsRaw(): Promise<string | null> {
  const filePath = getLocalsFilePath();
  if (filePath) {
    try {
      const text = await readFile(filePath, "utf8");
      if (text && text.trim()) {
        return text;
      }
    } catch {
      // File may not exist on first launch or be unsupported in sandbox
    }
  }

  try {
    const raw = await Storage.getItem(LOCALS_STORAGE_KEY);
    if (raw && raw.trim()) {
      return raw;
    }
  } catch {
    // Ignore Storage read failures
  }

  return null;
}

export async function hydrateLocals(): Promise<{
  locals: LocalsSnapshot;
  mutatedKeys: ReadonlySet<string>;
}> {
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    try {
      const raw = await readLocalsRaw();
      const parsedPartial = raw ? sanitizeLocals(JSON.parse(raw)) : null;

      if (parsedPartial) {
        currentLocals = {
          ...currentLocals,
          ...(!mutatedKeys.has("lastAppMode") && parsedPartial.lastAppMode !== undefined
            ? { lastAppMode: parsedPartial.lastAppMode }
            : {}),
          ...(!mutatedKeys.has("lastShapingTab") && parsedPartial.lastShapingTab !== undefined
            ? { lastShapingTab: parsedPartial.lastShapingTab }
            : {}),
          ...(!mutatedKeys.has("sidebarCollapsed") && parsedPartial.sidebarCollapsed !== undefined
            ? { sidebarCollapsed: parsedPartial.sidebarCollapsed }
            : {}),
          ...(!mutatedKeys.has("sidebarWidth") && parsedPartial.sidebarWidth !== undefined
            ? { sidebarWidth: parsedPartial.sidebarWidth }
            : {}),
          ...(!mutatedKeys.has("apiSidebarWidth") && parsedPartial.apiSidebarWidth !== undefined
            ? { apiSidebarWidth: parsedPartial.apiSidebarWidth }
            : {}),
          ...(!mutatedKeys.has("windowBackdrop") && parsedPartial.windowBackdrop !== undefined
            ? { windowBackdrop: parsedPartial.windowBackdrop }
            : {}),
          ...(!mutatedKeys.has("minimizeToTray") && parsedPartial.minimizeToTray !== undefined
            ? { minimizeToTray: parsedPartial.minimizeToTray }
            : {}),
          ...(!mutatedKeys.has("updateMirror") && parsedPartial.updateMirror !== undefined
            ? { updateMirror: parsedPartial.updateMirror }
            : {}),
          ...(!mutatedKeys.has("aiRedactCaptureSecrets") &&
          parsedPartial.aiRedactCaptureSecrets !== undefined
            ? { aiRedactCaptureSecrets: parsedPartial.aiRedactCaptureSecrets }
            : {}),
          captureUi:
            !mutatedKeys.has("captureUi") && parsedPartial.captureUi
              ? { ...currentLocals.captureUi, ...parsedPartial.captureUi }
              : currentLocals.captureUi,
          apiUi:
            !mutatedKeys.has("apiUi") && parsedPartial.apiUi
              ? { ...currentLocals.apiUi, ...parsedPartial.apiUi }
              : currentLocals.apiUi,
        };
      }
    } catch {
      // Fall back cleanly to defaults
    } finally {
      localsHydrated = true;
    }

    if (mutatedKeys.size > 0) {
      await persistLocalsNow();
    }

    return {
      locals: cloneLocals(currentLocals),
      mutatedKeys: new Set(mutatedKeys),
    };
  })();

  return hydratePromise;
}
