import { Buffer } from "buffer";
import { Clipboard, Storage, signal } from "nsh";
import {
  ApiRunner,
  CaptureProxy,
  type ApiRunResult,
  type CaptureFlowDetail,
} from "miowire-native";
import type {
  ApiAssertionRule,
  ApiAuthConfig,
  ApiCollectionFolder,
  ApiCookieEntry,
  ApiEnvColor,
  ApiEnvVarRow,
  ApiEnvironment,
  ApiExtractSource,
  ApiExtractionRule,
  ApiHistoryEntryItem,
  ApiHttpMethod,
  ApiKeyValueRow,
  ApiRequestDraft,
  ApiRequestOptions,
  ApiRequestTabId,
  ApiResponseSnapshot,
  ApiResponseTabId,
  ApiResponseViewMode,
  ApiRuntimeVarEntry,
  ApiSavedRequest,
  ApiSidebarSection,
  ApiSplitAxis,
  ApiTabItem,
} from "../types/api";
import {
  applyPathParamsToUrl,
  evaluateDeclarativeExtractions,
  stripJsonCommentsAndTrailingCommas,
} from "./apiJsonTools";
import {
  cloneRequestDraft,
  createDefaultAuth,
  createDefaultBody,
  createDefaultRequestDraft,
  createEmptyKvRow,
  generateCodeSnippet,
  importOpenApiOrPostmanJson,
  importPostmanEnvironmentJson,
  interpolateTemplatePreview,
  looksLikeCurlCommand,
  nextApiId,
  parseCurlCommand,
  parseQueryRowsFromUrl,
  syncPathParamRows,
  syncUrlWithQueryRows,
} from "./apiParsers";
import { hydrateLocals, updateLocals } from "./localsStore";
import { formatJsonWithTemplates } from "./editorIntelliSense";
import { refreshCaptureFlowsNow, selectCaptureFlowAction } from "./captureStore";
import {
  appMode,
  createFilterRule,
  navBackStack,
  openRuleDetail,
  pushToast,
  rules,
  switchAppMode,
  uiActive,
} from "./miowireStore";

export const API_STORAGE_KEY = "miowire.api.v1";

interface PersistedApiWorkspace {
  version: 1;
  savedAt: number;
  activeEnvId: string | null;
  folders: ApiCollectionFolder[];
  requests: ApiSavedRequest[];
  environments: ApiEnvironment[];
  globalVars: ApiEnvVarRow[];
  runtimeVars?: ApiRuntimeVarEntry[];
  cookies: ApiCookieEntry[];
  history: ApiHistoryEntryItem[];
}

function buildStarterWorkspace(): {
  folders: ApiCollectionFolder[];
  requests: ApiSavedRequest[];
  environments: ApiEnvironment[];
  activeEnvId: string;
  globalVars: ApiEnvVarRow[];
} {
  const folderId = "fld_starter";
  const req1: ApiSavedRequest = {
    id: "req_starter_get",
    folderId,
    updatedAt: Date.now(),
    draft: createDefaultRequestDraft({
      name: "查询与变量演示",
      method: "GET",
      url: "{{base_url}}/anything?source=miowire&ts={{$timestamp}}",
      params: [
        createEmptyKvRow("source", "miowire"),
        createEmptyKvRow("ts", "{{$timestamp}}"),
      ],
      headers: [createEmptyKvRow("X-Client", "MioWire/0.1")],
      postScript: [
        'ctx.test("状态码为 200", () => {',
        "  ctx.expect(ctx.response.status).toBe(200);",
        "});",
        'ctx.test("耗时小于 5000ms", () => {',
        "  ctx.expect(ctx.response.durationMs).toBeLessThan(5000);",
        "});",
      ].join("\n"),
    }),
  };

  const req2: ApiSavedRequest = {
    id: "req_starter_post_sign",
    folderId,
    updatedAt: Date.now(),
    draft: createDefaultRequestDraft({
      name: "签名 + 提取环境变量",
      method: "POST",
      url: "{{base_url}}/post",
      headers: [
        createEmptyKvRow("Content-Type", "application/json"),
        createEmptyKvRow("X-Signature", "{{hmac_sign}}"),
      ],
      body: createDefaultBody(
        "json",
        JSON.stringify({ app: "MioWire", timestamp: "{{$timestamp}}", nonce: "{{$randomInt}}" }, null, 2),
      ),
      preScript: [
        "// 使用内置 quickjs-jit 沙箱动态计算 HMAC-SHA256 签名",
        'const payload = ctx.request.body || "";',
        'const sig = ctx.crypto.hmacSha256("miowire-secret", payload);',
        'ctx.env.set("hmac_sign", sig);',
        'console.log("已生成签名:", sig.slice(0, 12));',
      ].join("\n"),
      postScript: [
        "const body = ctx.response.json();",
        'ctx.test("返回 JSON 含 headers", () => {',
        '  ctx.expect(body).toHaveProperty("headers");',
        "});",
        'if (body && body.headers && body.headers["X-Signature"]) {',
        '  ctx.env.set("last_echo_sign", body.headers["X-Signature"]);',
        "}",
      ].join("\n"),
    }),
  };

  const req3: ApiSavedRequest = {
    id: "req_starter_ws",
    folderId,
    updatedAt: Date.now(),
    draft: createDefaultRequestDraft({
      name: "实时消息回显",
      method: "WS",
      url: "wss://echo.websocket.events",
    }),
  };

  const envLocal: ApiEnvironment = {
    id: "env_local",
    name: "本地开发 · httpbin",
    color: "green",
    isProduction: false,
    variables: [
      { id: "v_base_local", enabled: true, key: "base_url", value: "https://httpbin.org", secret: false },
      { id: "v_token_local", enabled: true, key: "token", value: "demo_token_dev", secret: true },
    ],
  };

  const envProd: ApiEnvironment = {
    id: "env_prod",
    name: "生产环境 · Prod",
    color: "red",
    isProduction: true,
    variables: [
      { id: "v_base_prod", enabled: true, key: "base_url", value: "https://api.example.com", secret: false },
      { id: "v_token_prod", enabled: true, key: "token", value: "", secret: true },
    ],
  };

  return {
    folders: [{ id: folderId, name: "快速体验示例", parentId: null, expanded: true }],
    requests: [req1, req2, req3],
    environments: [envLocal, envProd],
    activeEnvId: envLocal.id,
    globalVars: [
      { id: "gv_1", enabled: true, key: "app_ver", value: "0.1.0", secret: false },
    ],
  };
}

const starter = buildStarterWorkspace();

function makeTabFromDraft(
  draft: ApiRequestDraft,
  savedId: string | null = null,
  initialResponse: ApiRunResult | null = null,
): ApiTabItem {
  return {
    tabId: nextApiId("tab"),
    savedId,
    dirty: false,
    sending: false,
    requestToken: null,
    wsSessionId: null,
    wsView: null,
    draft: cloneRequestDraft(draft),
    response: initialResponse,
    respBodyMode: "pretty",
    scriptPhase: "pre",
    responseCollapsed: false,
    recentResponses: initialResponse
      ? [{ id: nextApiId("snap"), timestampMs: Date.now(), result: initialResponse }]
      : [],
  };
}

export const apiFolders = signal<ApiCollectionFolder[]>(starter.folders);
export const apiSavedRequests = signal<ApiSavedRequest[]>(starter.requests);
export const apiEnvironments = signal<ApiEnvironment[]>(starter.environments);
export const apiActiveEnvId = signal<string | null>(starter.activeEnvId);
export const apiGlobalVars = signal<ApiEnvVarRow[]>(starter.globalVars);
export const apiRuntimeVars = signal<ApiRuntimeVarEntry[]>([]);
export const apiCookies = signal<ApiCookieEntry[]>([]);
export const apiHistory = signal<ApiHistoryEntryItem[]>([]);

export const apiTabs = signal<ApiTabItem[]>([
  makeTabFromDraft(starter.requests[0]!.draft, starter.requests[0]!.id),
]);
export const activeApiTabId = signal<string>(apiTabs()[0]!.tabId);

export const apiSidebarSection = signal<ApiSidebarSection>("collections");
export const apiSidebarSearch = signal<string>("");

export const apiSplitAxis = signal<ApiSplitAxis>("horizontal");
export const apiRequestPaneSize = signal<number | null>(null);
export const apiRecordToCapture = signal<boolean>(true);
export const apiAutoCookies = signal<boolean>(true);

export const activeApiRequestTab = signal<ApiRequestTabId>("params");
export const activeApiResponseTab = signal<ApiResponseTabId>("body");

// Hoisted modal states (safe across NSH Dialog re-evaluation)
export const apiImportDialogOpen = signal<boolean>(false);
export const apiImportDialogMode = signal<"curl" | "openapi" | "postman">("curl");
export const apiImportInputText = signal<string>("");

export const apiEnvDialogOpen = signal<boolean>(false);
export const apiEnvDialogSection = signal<"env" | "matrix" | "runtime" | "cookies">("env");
export const apiEnvSelectedId = signal<string>("__globals__");

export const apiCodeGenDialogOpen = signal<boolean>(false);
export const apiCodeGenLang = signal<"curl" | "fetch" | "python" | "rust">("curl");

export const apiSaveDialogOpen = signal<boolean>(false);
export const apiSaveAsNew = signal<boolean>(false);
export const apiSaveDraftName = signal<string>("");
export const apiSaveTargetFolderId = signal<string>("__root__");
export const apiSaveNewFolderName = signal<string>("");

export const apiUnsavedCloseConfirmOpen = signal<boolean>(false);
export const apiPendingCloseTabIds = signal<string[]>([]);

export const apiProdConfirmOpen = signal<boolean>(false);
export const apiProdBypassSession = signal<boolean>(false);
export const apiCommandPaletteOpen = signal<boolean>(false);
export const apiDiffDialogOpen = signal<boolean>(false);
export const apiDiffLeftId = signal<string>("");
export const apiDiffRightId = signal<string>("");

export const apiFolderScriptDialogOpen = signal<boolean>(false);
export const apiFolderScriptTargetId = signal<string | null>(null);
export const apiFolderScriptPhase = signal<"pre" | "post">("pre");

export interface ApiDeletedUndoSnapshot {
  label: string;
  folders: ApiCollectionFolder[];
  requests: ApiSavedRequest[];
}
export const apiDeletedUndoState = signal<ApiDeletedUndoSnapshot | null>(null);

export const apiWsComposeText = signal<string>('{"ping":"miowire"}');
export const apiWsComposeMode = signal<"text" | "binary">("text");

let hydrated = false;
let mutatedBeforeHydration = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let undoExpireTimer: ReturnType<typeof setTimeout> | null = null;
let wsPollStarted = false;

export function activeApiTab(): ApiTabItem {
  const curId = activeApiTabId();
  const list = apiTabs();
  return list.find((t) => t.tabId === curId) ?? list[0]!;
}

export function activeEnvironment(): ApiEnvironment | null {
  const id = apiActiveEnvId();
  if (!id) return null;
  return apiEnvironments().find((e) => e.id === id) ?? null;
}

export function getEnvMap(
  env: ApiEnvironment | null = activeEnvironment(),
  includeRuntime = true,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (env) {
    for (const row of env.variables) {
      if (row.enabled && row.key.trim()) {
        out[row.key.trim()] = row.value;
      }
    }
  }
  if (includeRuntime) {
    for (const rt of apiRuntimeVars()) {
      if (rt.key.trim()) {
        out[rt.key.trim()] = rt.value;
      }
    }
  }
  return out;
}

export function getGlobalsMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of apiGlobalVars()) {
    if (row.enabled && row.key.trim()) {
      out[row.key.trim()] = row.value;
    }
  }
  return out;
}

export function getSecretVarKeySet(): Set<string> {
  const set = new Set<string>();
  for (const row of apiGlobalVars()) {
    if (row.enabled && row.secret && row.key.trim()) set.add(row.key.trim());
  }
  const env = activeEnvironment();
  if (env) {
    for (const row of env.variables) {
      if (row.enabled && row.secret && row.key.trim()) set.add(row.key.trim());
    }
  }
  for (const rt of apiRuntimeVars()) {
    if (rt.secret && rt.key.trim()) set.add(rt.key.trim());
  }
  return set;
}

export function getSecretValuesList(): string[] {
  const vals: string[] = [];
  const pushVal = (v: string) => {
    if (v && v.length >= 2 && !vals.includes(v)) vals.push(v);
  };
  for (const row of apiGlobalVars()) {
    if (row.enabled && row.secret) pushVal(row.value);
  }
  const env = activeEnvironment();
  if (env) {
    for (const row of env.variables) {
      if (row.enabled && row.secret) pushVal(row.value);
    }
  }
  for (const rt of apiRuntimeVars()) {
    if (rt.secret) pushVal(rt.value);
  }
  return vals;
}

function persistApiWorkspaceNow(): void {
  if (!hydrated && !mutatedBeforeHydration) return;
  try {
    const snap: PersistedApiWorkspace = {
      version: 1,
      savedAt: Date.now(),
      activeEnvId: apiActiveEnvId(),
      folders: apiFolders(),
      requests: apiSavedRequests(),
      environments: apiEnvironments(),
      globalVars: apiGlobalVars(),
      runtimeVars: apiRuntimeVars().slice(0, 100),
      cookies: apiCookies(),
      history: apiHistory().slice(0, 60),
    };
    void Storage.setItem(API_STORAGE_KEY, JSON.stringify(snap)).catch(() => undefined);
  } catch {
    // Ignore storage failures in restricted sandboxes
  }
}

function schedulePersistApi(): void {
  if (!hydrated) mutatedBeforeHydration = true;
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistApiWorkspaceNow();
  }, 150);
}

export async function hydrateApiWorkspace(): Promise<void> {
  try {
    const raw = await Storage.getItem(API_STORAGE_KEY);
    if (raw && !mutatedBeforeHydration) {
      const parsed = JSON.parse(raw) as Partial<PersistedApiWorkspace>;
      if (Array.isArray(parsed.folders)) apiFolders.set(parsed.folders);
      if (Array.isArray(parsed.requests)) {
        const cleanReqs = parsed.requests.map((r) => ({
          ...r,
          draft: createDefaultRequestDraft(r.draft),
        }));
        apiSavedRequests.set(cleanReqs);
        if (cleanReqs.length > 0) {
          const firstTab = makeTabFromDraft(cleanReqs[0]!.draft, cleanReqs[0]!.id);
          apiTabs.set([firstTab]);
          activeApiTabId.set(firstTab.tabId);
        }
      }
      if (Array.isArray(parsed.environments)) {
        apiEnvironments.set(
          parsed.environments.map((e) => ({
            ...e,
            color: e.color ?? (e.id === "env_prod" ? "red" : "green"),
            isProduction: e.isProduction ?? e.id === "env_prod",
          })),
        );
      }
      if (parsed.activeEnvId !== undefined) apiActiveEnvId.set(parsed.activeEnvId);
      if (Array.isArray(parsed.globalVars)) apiGlobalVars.set(parsed.globalVars);
      if (Array.isArray(parsed.runtimeVars)) apiRuntimeVars.set(parsed.runtimeVars);
      if (Array.isArray(parsed.cookies)) apiCookies.set(parsed.cookies);
      if (Array.isArray(parsed.history)) {
        apiHistory.set(
          parsed.history.map((h) => ({
            ...h,
            draft: createDefaultRequestDraft(h.draft),
          })),
        );
      }
    }

    const { locals, mutatedKeys } = await hydrateLocals();
    if (!mutatedKeys.has("apiUi")) {
      apiSplitAxis.set(locals.apiUi.splitAxis);
      apiRequestPaneSize.set(
        locals.apiUi.requestPaneSize > 0 ? locals.apiUi.requestPaneSize : null,
      );
      apiRecordToCapture.set(locals.apiUi.recordToCapture);
      apiAutoCookies.set(locals.apiUi.autoCookies);
    }
  } catch {
    // Keep starter workspace cleanly on error
  } finally {
    hydrated = true;
    if (mutatedBeforeHydration) persistApiWorkspaceNow();
  }
}

export function updateApiUiPrefs(
  patch: Partial<{
    splitAxis: ApiSplitAxis;
    requestPaneSize: number | null;
    recordToCapture: boolean;
    autoCookies: boolean;
  }>,
): void {
  const localsPatch: Partial<{
    splitAxis: ApiSplitAxis;
    requestPaneSize: number;
    recordToCapture: boolean;
    autoCookies: boolean;
  }> = {};
  if (patch.splitAxis !== undefined) {
    const axisChanged = patch.splitAxis !== apiSplitAxis();
    apiSplitAxis.set(patch.splitAxis);
    localsPatch.splitAxis = patch.splitAxis;
    if (axisChanged && patch.requestPaneSize === undefined) {
      apiRequestPaneSize.set(null);
      localsPatch.requestPaneSize = 0;
    }
  }
  if (patch.requestPaneSize !== undefined) {
    const norm = patch.requestPaneSize && patch.requestPaneSize > 0 ? Math.round(patch.requestPaneSize) : 0;
    apiRequestPaneSize.set(norm > 0 ? norm : null);
    localsPatch.requestPaneSize = norm;
  }
  if (patch.recordToCapture !== undefined) {
    apiRecordToCapture.set(patch.recordToCapture);
    localsPatch.recordToCapture = patch.recordToCapture;
  }
  if (patch.autoCookies !== undefined) {
    apiAutoCookies.set(patch.autoCookies);
    localsPatch.autoCookies = patch.autoCookies;
  }
  updateLocals({ apiUi: localsPatch });
}

// ============================================================================
// Tab & Draft Operations
// ============================================================================

function mutateTab(tabId: string, updater: (t: ApiTabItem) => ApiTabItem): void {
  apiTabs.update((list) => list.map((t) => (t.tabId === tabId ? updater(t) : t)));
}

export function createNewApiTab(initial?: Partial<ApiRequestDraft>): ApiTabItem {
  const tab = makeTabFromDraft(createDefaultRequestDraft(initial), null);
  apiTabs.update((list) => [...list, tab]);
  activeApiTabId.set(tab.tabId);
  return tab;
}

export function openSavedRequestInTab(savedId: string): void {
  const existing = apiTabs().find((t) => t.savedId === savedId);
  if (existing) {
    activeApiTabId.set(existing.tabId);
    return;
  }
  const saved = apiSavedRequests().find((r) => r.id === savedId);
  if (!saved) return;
  const tab = makeTabFromDraft(saved.draft, saved.id);
  apiTabs.update((list) => [...list, tab]);
  activeApiTabId.set(tab.tabId);
}

export function clearApiHistory(): number {
  const prevCount = apiHistory().length;
  apiHistory.set([]);
  schedulePersistApi();
  return prevCount;
}

export function openHistoryEntryInTab(historyId: string): void {
  const entry = apiHistory().find((h) => h.id === historyId);
  if (!entry) return;
  const tab = makeTabFromDraft(entry.draft, null, entry.responseSnapshot?.result ?? null);
  apiTabs.update((list) => [...list, tab]);
  activeApiTabId.set(tab.tabId);
}

export function setActiveTabRespBodyMode(mode: ApiResponseViewMode): void {
  const tab = activeApiTab();
  mutateTab(tab.tabId, (prev) => ({ ...prev, respBodyMode: mode }));
}

export function setActiveTabScriptPhase(phase: "pre" | "post"): void {
  const tab = activeApiTab();
  mutateTab(tab.tabId, (prev) => ({ ...prev, scriptPhase: phase }));
}

export function toggleActiveResponseCollapsed(): void {
  const tab = activeApiTab();
  mutateTab(tab.tabId, (prev) => ({ ...prev, responseCollapsed: !prev.responseCollapsed }));
}

export function restoreTabResponseSnapshot(snapshotId: string): void {
  const tab = activeApiTab();
  const snap = tab.recentResponses.find((s) => s.id === snapshotId);
  if (!snap) return;
  mutateTab(tab.tabId, (prev) => ({
    ...prev,
    response: snap.result,
    responseCollapsed: false,
  }));
}

export function openResponseDiffModal(leftId?: string, rightId?: string): void {
  const snaps = activeApiTab().recentResponses;
  if (snaps.length < 2) {
    pushToast({ title: "需至少发送 2 次请求才能对比响应差异", tone: "info" });
    return;
  }
  apiDiffLeftId.set(leftId || snaps[1]!.id);
  apiDiffRightId.set(rightId || snaps[0]!.id);
  apiDiffDialogOpen.set(true);
}

export function isApiTabUnsavedDirty(t: ApiTabItem): boolean {
  return (
    Boolean(t.dirty) &&
    (Boolean(t.savedId) ||
      Boolean(t.draft.url.trim()) ||
      t.draft.params.some((r) => Boolean(r.key.trim() || r.value.trim())) ||
      t.draft.body.mode !== "none")
  );
}

export function closeApiTabsImmediate(tabIds: string[]): void {
  if (tabIds.length === 0) return;
  const idSet = new Set(tabIds);
  const list = apiTabs();
  for (const t of list) {
    if (idSet.has(t.tabId) && t.wsSessionId) {
      void ApiRunner.wsDisconnect(t.wsSessionId);
    }
  }
  const activeIdx = list.findIndex((t) => t.tabId === activeApiTabId());
  const remaining = list.filter((t) => !idSet.has(t.tabId));
  if (remaining.length === 0) {
    const fresh = makeTabFromDraft(createDefaultRequestDraft(), null);
    apiTabs.set([fresh]);
    activeApiTabId.set(fresh.tabId);
    return;
  }
  apiTabs.set(remaining);
  if (idSet.has(activeApiTabId())) {
    const fallback = remaining[Math.max(0, Math.min(remaining.length - 1, activeIdx))] ?? remaining[0]!;
    activeApiTabId.set(fallback.tabId);
  }
}

export function requestCloseApiTabs(tabIds: string[], force = false): void {
  const existing = new Set(apiTabs().map((t) => t.tabId));
  const targets = tabIds.filter((id) => existing.has(id));
  if (targets.length === 0) return;
  if (force) {
    closeApiTabsImmediate(targets);
    return;
  }
  const dirty = apiTabs().filter((t) => targets.includes(t.tabId) && isApiTabUnsavedDirty(t));
  if (dirty.length === 0) {
    closeApiTabsImmediate(targets);
    return;
  }
  apiPendingCloseTabIds.set(targets);
  apiUnsavedCloseConfirmOpen.set(true);
}

export function closeApiTab(tabId: string, force = false): void {
  requestCloseApiTabs([tabId], force);
}

export function closeOtherApiTabs(keepTabId: string, force = false): void {
  const targets = apiTabs()
    .filter((t) => t.tabId !== keepTabId)
    .map((t) => t.tabId);
  requestCloseApiTabs(targets, force);
}

export function closeRightApiTabs(fromTabId: string, force = false): void {
  const list = apiTabs();
  const idx = list.findIndex((t) => t.tabId === fromTabId);
  if (idx < 0) return;
  const targets = list.slice(idx + 1).map((t) => t.tabId);
  requestCloseApiTabs(targets, force);
}

export function closeAllApiTabs(force = false): void {
  requestCloseApiTabs(
    apiTabs().map((t) => t.tabId),
    force,
  );
}

export function duplicateApiTab(tabId: string): void {
  const src = apiTabs().find((t) => t.tabId === tabId);
  if (!src) return;
  const copy = makeTabFromDraft(
    { ...cloneRequestDraft(src.draft), name: `${src.draft.name} 副本` },
    null,
  );
  copy.dirty = true;
  apiTabs.update((list) => [...list, copy]);
  activeApiTabId.set(copy.tabId);
}

export function updateActiveDraft(updater: (prev: ApiRequestDraft) => ApiRequestDraft): void {
  const tab = activeApiTab();
  mutateTab(tab.tabId, (prev) => ({
    ...prev,
    dirty: true,
    draft: updater(prev.draft),
  }));
}

let urlParamSyncTimer: ReturnType<typeof setTimeout> | null = null;

export function updateActiveUrlWithParamSync(nextUrl: string): void {
  if (looksLikeCurlCommand(nextUrl)) {
    const parsed = parseCurlCommand(nextUrl);
    if (parsed) {
      updateActiveDraft(() => parsed);
      pushToast({
        title: "已从 cURL 自动解析请求",
        description: `${parsed.method} ${parsed.url}`,
        tone: "success",
      });
      return;
    }
  }

  if (urlParamSyncTimer !== null) {
    clearTimeout(urlParamSyncTimer);
    urlParamSyncTimer = null;
  }

  const targetTabId = activeApiTab().tabId;
  const deferParamSync = nextUrl.length > 512;

  updateActiveDraft((prev) => {
    const lower = nextUrl.trim().toLowerCase();
    const autoWs = lower.startsWith("ws://") || lower.startsWith("wss://");
    const method: ApiHttpMethod = autoWs
      ? "WS"
      : prev.method === "WS" && (lower.startsWith("http://") || lower.startsWith("https://"))
        ? "GET"
        : prev.method;
    if (deferParamSync) {
      return { ...prev, method, url: nextUrl };
    }
    return {
      ...prev,
      method,
      url: nextUrl,
      pathParams: syncPathParamRows(nextUrl, prev.pathParams),
      params: parseQueryRowsFromUrl(nextUrl, prev.params),
    };
  });

  if (deferParamSync) {
    urlParamSyncTimer = setTimeout(() => {
      urlParamSyncTimer = null;
      mutateTab(targetTabId, (prev) => {
        if (prev.draft.url !== nextUrl) return prev;
        return {
          ...prev,
          draft: {
            ...prev.draft,
            pathParams: syncPathParamRows(nextUrl, prev.draft.pathParams),
            params: parseQueryRowsFromUrl(nextUrl, prev.draft.params),
          },
        };
      });
    }, 120);
  }
}

export function updateActiveParamsWithUrlSync(nextParams: ApiKeyValueRow[]): void {
  updateActiveDraft((prev) => ({
    ...prev,
    params: nextParams,
    url: syncUrlWithQueryRows(prev.url, nextParams),
  }));
}

export function updateActivePathParams(nextPathParams: ApiKeyValueRow[]): void {
  updateActiveDraft((prev) => ({
    ...prev,
    pathParams: nextPathParams,
  }));
}

export function formatActiveJsonBody(): void {
  const tab = activeApiTab();
  const raw = tab.draft.body.rawText.trim();
  if (!raw) return;
  const res = formatJsonWithTemplates(raw);
  if (res.ok) {
    updateActiveDraft((prev) => ({
      ...prev,
      body: { ...prev.body, mode: "json", rawText: res.formatted },
    }));
  } else {
    pushToast({
      title: "JSON 格式化失败",
      description: res.error,
      tone: "warning",
    });
  }
}

export function addQuickAssertionFromTree(
  path: string,
  valuePreview: string,
  leafName?: string,
): void {
  const rule: ApiAssertionRule = {
    id: nextApiId("ast"),
    enabled: true,
    name: `${leafName || path} == ${valuePreview.slice(0, 20)}`,
    target: "jsonpath",
    expression: path,
    op: "eq",
    expected: valuePreview,
  };
  updateActiveDraft((prev) => ({
    ...prev,
    assertions: [...prev.assertions, rule],
  }));
  activeApiRequestTab.set("assert");
  pushToast({ title: `已添加 JSONPath 断言 (${path})`, tone: "success" });
}

export function addQuickExtractionFromTree(
  path: string,
  suggestedKey: string,
  extractedPreview?: string,
): void {
  const key = suggestedKey.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+|_+$/g, "") || "extracted_var";
  const rule: ApiExtractionRule = {
    id: nextApiId("ext"),
    enabled: true,
    variableKey: key,
    source: "jsonpath" as ApiExtractSource,
    expression: path,
  };
  updateActiveDraft((prev) => ({
    ...prev,
    extractions: [...prev.extractions, rule],
  }));
  if (extractedPreview !== undefined) {
    upsertRuntimeVar(key, extractedPreview, `提取 (${path})`);
  }
  activeApiRequestTab.set("assert");
  pushToast({ title: `已提取到运行时变量 {{${key}}}`, tone: "success" });
}

// ============================================================================
// Collections, Folders & Import / Save
// ============================================================================

export function toggleApiFolderExpanded(folderId: string): void {
  apiFolders.update((list) =>
    list.map((f) => (f.id === folderId ? { ...f, expanded: !f.expanded } : f)),
  );
  schedulePersistApi();
}

export type ApiTreeDragNode =
  | { kind: "folder"; id: string }
  | { kind: "request"; id: string };

export type ApiTreeDropTarget =
  | { targetKind: "root" }
  | { targetKind: "folder"; targetId: string; position: "before" | "inside" | "after" }
  | { targetKind: "request"; targetId: string; position: "before" | "after" };

export function createApiFolder(name: string, parentId: string | null = null): ApiCollectionFolder {
  const folder: ApiCollectionFolder = {
    id: nextApiId("fld"),
    name: name.trim() || "新建目录",
    parentId,
    expanded: true,
    preScript: "",
    postScript: "",
  };
  apiFolders.update((list) => [...list, folder]);
  if (parentId) {
    expandAncestorsOfFolder(parentId);
  }
  schedulePersistApi();
  return folder;
}

export function openFolderScriptDialog(folderId: string, phase: "pre" | "post" = "pre"): void {
  apiFolderScriptTargetId.set(folderId);
  apiFolderScriptPhase.set(phase);
  apiFolderScriptDialogOpen.set(true);
}

export function updateApiFolderScripts(
  folderId: string,
  patch: Partial<Pick<ApiCollectionFolder, "preScript" | "postScript">>,
): void {
  apiFolders.update((list) =>
    list.map((f) => (f.id === folderId ? { ...f, ...patch } : f)),
  );
  schedulePersistApi();
}

export function getInheritedFolderScripts(folderId: string | null | undefined): {
  preScripts: Array<{ label: string; script: string }>;
  postScripts: Array<{ label: string; script: string }>;
  folderNames: string[];
} {
  if (!folderId) return { preScripts: [], postScripts: [], folderNames: [] };
  const folderMap = new Map(apiFolders().map((f) => [f.id, f]));
  const chain: ApiCollectionFolder[] = [];
  const seen = new Set<string>();
  let cur: string | null = folderId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const fld = folderMap.get(cur);
    if (!fld) break;
    chain.push(fld);
    cur = fld.parentId;
  }
  chain.reverse();
  const preScripts: Array<{ label: string; script: string }> = [];
  const postScripts: Array<{ label: string; script: string }> = [];
  const folderNames: string[] = [];
  for (const fld of chain) {
    const hasPre = Boolean(fld.preScript?.trim());
    const hasPost = Boolean(fld.postScript?.trim());
    if (hasPre) preScripts.push({ label: fld.name, script: fld.preScript! });
    if (hasPost) postScripts.push({ label: fld.name, script: fld.postScript! });
    if (hasPre || hasPost) folderNames.push(fld.name);
  }
  return { preScripts, postScripts, folderNames };
}

export function isDescendantOrSelfFolder(
  candidateId: string | null,
  ancestorId: string,
  folders = apiFolders(),
): boolean {
  if (!candidateId) return false;
  if (candidateId === ancestorId) return true;
  const folderMap = new Map(folders.map((f) => [f.id, f]));
  const seen = new Set<string>();
  let cur: string | null = candidateId;
  while (cur && !seen.has(cur)) {
    if (cur === ancestorId) return true;
    seen.add(cur);
    cur = folderMap.get(cur)?.parentId ?? null;
  }
  return false;
}

export function getFolderBreadcrumbPath(
  folderId: string | null,
  folders = apiFolders(),
): string {
  if (!folderId) return "";
  const folderMap = new Map(folders.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const parts: string[] = [];
  let cur: string | null = folderId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const fld = folderMap.get(cur);
    if (!fld) break;
    parts.push(fld.name);
    cur = fld.parentId;
  }
  return parts.reverse().join(" / ");
}

export function expandAncestorsOfFolder(folderId: string | null): void {
  if (!folderId) return;
  const folderMap = new Map(apiFolders().map((f) => [f.id, f]));
  const toExpand = new Set<string>();
  const seen = new Set<string>();
  let cur: string | null = folderId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const fld = folderMap.get(cur);
    if (!fld) break;
    if (!fld.expanded) toExpand.add(fld.id);
    cur = fld.parentId;
  }
  if (toExpand.size === 0) return;
  apiFolders.update((list) =>
    list.map((f) => (toExpand.has(f.id) ? { ...f, expanded: true } : f)),
  );
  schedulePersistApi();
}

export function collectFolderRequestIdsRecursive(
  folderId: string | null,
  folders = apiFolders(),
  requests = apiSavedRequests(),
): string[] {
  const result: string[] = [];
  if (folderId === null) {
    const folderMap = new Set(folders.map((f) => f.id));
    const visit = (fid: string) => {
      for (const req of requests) {
        if (req.folderId === fid) result.push(req.id);
      }
      for (const child of folders) {
        if (child.parentId === fid) visit(child.id);
      }
    };
    for (const f of folders) {
      if (!f.parentId || !folderMap.has(f.parentId)) visit(f.id);
    }
    for (const r of requests) {
      if (!r.folderId || !folderMap.has(r.folderId)) result.push(r.id);
    }
    return result;
  }

  const visitSub = (fid: string) => {
    for (const req of requests) {
      if (req.folderId === fid) result.push(req.id);
    }
    for (const child of folders) {
      if (child.parentId === fid) visitSub(child.id);
    }
  };
  visitSub(folderId);
  return result;
}

export function countFolderRequestsRecursive(
  folderId: string,
  folders = apiFolders(),
  requests = apiSavedRequests(),
): number {
  const childMap = new Map<string, string[]>();
  for (const f of folders) {
    if (f.parentId) {
      const arr = childMap.get(f.parentId) ?? [];
      arr.push(f.id);
      childMap.set(f.parentId, arr);
    }
  }
  const subIds = new Set<string>();
  const stack = [folderId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (subIds.has(id)) continue;
    subIds.add(id);
    for (const cid of childMap.get(id) ?? []) stack.push(cid);
  }
  let count = 0;
  for (const r of requests) {
    if (r.folderId && subIds.has(r.folderId)) count += 1;
  }
  return count;
}

export function renameApiFolder(folderId: string, nextName: string): void {
  const name = nextName.trim();
  if (!name) return;
  apiFolders.update((list) =>
    list.map((f) => (f.id === folderId ? { ...f, name } : f)),
  );
  schedulePersistApi();
}

export function renameSavedApiRequest(requestId: string, nextName: string): void {
  const name = nextName.trim();
  if (!name) return;
  apiSavedRequests.update((list) =>
    list.map((r) =>
      r.id === requestId ? { ...r, updatedAt: Date.now(), draft: { ...r.draft, name } } : r,
    ),
  );
  apiTabs.update((list) =>
    list.map((t) =>
      t.savedId === requestId ? { ...t, draft: { ...t.draft, name } } : t,
    ),
  );
  schedulePersistApi();
}

export function createNewRequestInFolder(
  folderId: string | null,
  method: ApiHttpMethod = "GET",
): ApiSavedRequest {
  const req: ApiSavedRequest = {
    id: nextApiId("req"),
    folderId,
    updatedAt: Date.now(),
    draft: createDefaultRequestDraft({
      name: method === "WS" ? "新建 WebSocket" : "新建接口",
      method,
      url: method === "WS" ? "wss://echo.websocket.events" : "",
    }),
  };
  apiSavedRequests.update((list) => [req, ...list]);
  if (folderId) expandAncestorsOfFolder(folderId);
  schedulePersistApi();
  openSavedRequestInTab(req.id);
  return req;
}

export function moveApiTreeNode(drag: ApiTreeDragNode, drop: ApiTreeDropTarget): boolean {
  if (drag.kind === "folder") {
    const curFolders = apiFolders();
    const src = curFolders.find((f) => f.id === drag.id);
    if (!src) return false;

    if (drop.targetKind === "root") {
      if (src.parentId === null) return false;
      const without = curFolders.filter((f) => f.id !== src.id);
      apiFolders.set([...without, { ...src, parentId: null }]);
      schedulePersistApi();
      return true;
    }

    if (drop.targetKind === "folder") {
      const dst = curFolders.find((f) => f.id === drop.targetId);
      if (!dst || dst.id === src.id) return false;
      const nextParentId = drop.position === "inside" ? dst.id : dst.parentId;
      if (nextParentId && isDescendantOrSelfFolder(nextParentId, src.id, curFolders)) {
        return false;
      }
      const without = curFolders
        .filter((f) => f.id !== src.id)
        .map((f) => (drop.position === "inside" && f.id === dst.id ? { ...f, expanded: true } : f));
      const moved: ApiCollectionFolder = { ...src, parentId: nextParentId };
      if (drop.position === "inside") {
        apiFolders.set([...without, moved]);
      } else {
        const dstIdx = without.findIndex((f) => f.id === dst.id);
        const insertIdx = drop.position === "before" ? Math.max(0, dstIdx) : dstIdx + 1;
        without.splice(insertIdx, 0, moved);
        apiFolders.set(without);
      }
      schedulePersistApi();
      return true;
    }

    const dstReq = apiSavedRequests().find((r) => r.id === drop.targetId);
    if (!dstReq) return false;
    const nextParentId = dstReq.folderId;
    if (nextParentId && isDescendantOrSelfFolder(nextParentId, src.id, curFolders)) {
      return false;
    }
    apiFolders.update((list) =>
      list.map((f) => {
        if (f.id === src.id) return { ...f, parentId: nextParentId };
        if (nextParentId && f.id === nextParentId) return { ...f, expanded: true };
        return f;
      }),
    );
    schedulePersistApi();
    return true;
  }

  // drag.kind === "request"
  const curReqs = apiSavedRequests();
  const srcReq = curReqs.find((r) => r.id === drag.id);
  if (!srcReq) return false;

  if (drop.targetKind === "root") {
    const without = curReqs.filter((r) => r.id !== srcReq.id);
    apiSavedRequests.set([...without, { ...srcReq, folderId: null, updatedAt: Date.now() }]);
    schedulePersistApi();
    return true;
  }

  if (drop.targetKind === "folder") {
    const dst = apiFolders().find((f) => f.id === drop.targetId);
    if (!dst) return false;
    const nextFolderId = drop.position === "inside" ? dst.id : dst.parentId;
    const without = curReqs.filter((r) => r.id !== srcReq.id);
    apiSavedRequests.set([
      ...without,
      { ...srcReq, folderId: nextFolderId, updatedAt: Date.now() },
    ]);
    if (drop.position === "inside") {
      apiFolders.update((list) =>
        list.map((f) => (f.id === dst.id ? { ...f, expanded: true } : f)),
      );
    }
    schedulePersistApi();
    return true;
  }

  const dstReq = curReqs.find((r) => r.id === drop.targetId);
  if (!dstReq || dstReq.id === srcReq.id) return false;
  const without = curReqs.filter((r) => r.id !== srcReq.id);
  const dstIdx = without.findIndex((r) => r.id === dstReq.id);
  const insertIdx = drop.position === "before" ? Math.max(0, dstIdx) : dstIdx + 1;
  without.splice(insertIdx, 0, { ...srcReq, folderId: dstReq.folderId, updatedAt: Date.now() });
  apiSavedRequests.set(without);
  if (dstReq.folderId) expandAncestorsOfFolder(dstReq.folderId);
  schedulePersistApi();
  return true;
}

function pushUndoSnapshot(label: string, folders: ApiCollectionFolder[], requests: ApiSavedRequest[]): void {
  if (undoExpireTimer !== null) {
    clearTimeout(undoExpireTimer);
  }
  apiDeletedUndoState.set({ label, folders, requests });
  undoExpireTimer = setTimeout(() => {
    undoExpireTimer = null;
    apiDeletedUndoState.set(null);
  }, 10_000);
}

export function undoLastApiDelete(): void {
  const snap = apiDeletedUndoState();
  if (!snap) return;
  if (undoExpireTimer !== null) {
    clearTimeout(undoExpireTimer);
    undoExpireTimer = null;
  }
  apiDeletedUndoState.set(null);
  if (snap.folders.length > 0) {
    apiFolders.update((list) => {
      const ids = new Set(list.map((f) => f.id));
      return [...list, ...snap.folders.filter((f) => !ids.has(f.id))];
    });
  }
  if (snap.requests.length > 0) {
    apiSavedRequests.update((list) => {
      const ids = new Set(list.map((r) => r.id));
      return [...snap.requests.filter((r) => !ids.has(r.id)), ...list];
    });
  }
  schedulePersistApi();
  pushToast({ title: `已撤销删除「${snap.label}」`, tone: "success" });
}

export function deleteApiFolder(folderId: string): void {
  const targetFolder = apiFolders().find((f) => f.id === folderId);
  const toDelete = new Set<string>([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of apiFolders()) {
      if (f.parentId && toDelete.has(f.parentId) && !toDelete.has(f.id)) {
        toDelete.add(f.id);
        changed = true;
      }
    }
  }
  const removedFolders = apiFolders().filter((f) => toDelete.has(f.id));
  const removedReqs = apiSavedRequests().filter((r) => r.folderId && toDelete.has(r.folderId));
  apiFolders.update((list) => list.filter((f) => !toDelete.has(f.id)));
  apiSavedRequests.update((list) => list.filter((r) => !r.folderId || !toDelete.has(r.folderId)));
  if (targetFolder) {
    pushUndoSnapshot(`${targetFolder.name} (${removedReqs.length})`, removedFolders, removedReqs);
  }
  schedulePersistApi();
}

export function deleteSavedApiRequest(requestId: string): void {
  const removed = apiSavedRequests().find((r) => r.id === requestId);
  apiSavedRequests.update((list) => list.filter((r) => r.id !== requestId));
  apiTabs.update((list) =>
    list.map((t) => (t.savedId === requestId ? { ...t, savedId: null, dirty: true } : t)),
  );
  if (removed) {
    pushUndoSnapshot(removed.draft.name, [], [removed]);
  }
  schedulePersistApi();
}

export function duplicateSavedApiRequest(requestId: string): void {
  const src = apiSavedRequests().find((r) => r.id === requestId);
  if (!src) return;
  const copyDraft = cloneRequestDraft(src.draft);
  copyDraft.name = `${src.draft.name} 副本`;
  const copy: ApiSavedRequest = {
    id: nextApiId("req"),
    folderId: src.folderId,
    updatedAt: Date.now(),
    draft: copyDraft,
  };
  apiSavedRequests.update((list) => [copy, ...list]);
  schedulePersistApi();
  openSavedRequestInTab(copy.id);
}

export function saveTabToCollection(tabId: string): void {
  const tab = apiTabs().find((t) => t.tabId === tabId);
  if (!tab) return;
  if (!tab.savedId) {
    activeApiTabId.set(tabId);
    openSaveDialogForActiveTab();
    return;
  }
  const existing = apiSavedRequests().find((r) => r.id === tab.savedId);
  if (!existing) {
    activeApiTabId.set(tabId);
    openSaveDialogForActiveTab();
    return;
  }
  const cloned = cloneRequestDraft(tab.draft);
  apiSavedRequests.update((list) =>
    list.map((r) =>
      r.id === existing.id ? { ...r, updatedAt: Date.now(), draft: cloned } : r,
    ),
  );
  mutateTab(tab.tabId, (prev) => ({ ...prev, dirty: false }));
  schedulePersistApi();
  pushToast({ title: `已保存「${cloned.name}」`, tone: "success" });
}

export function saveActiveTabToCollection(): void {
  saveTabToCollection(activeApiTabId());
}

function initSaveDialogFieldsForTab(tab: ApiTabItem, asNew: boolean): void {
  let defaultName = tab.draft.name.trim();
  if (!defaultName || defaultName === "未命名请求") {
    const clean = tab.draft.url.replace(/\{\{[^}]+\}\}/g, "var").trim();
    if (clean) {
      try {
        const u = new URL(clean.includes("://") ? clean : `https://${clean}`);
        defaultName = `${tab.draft.method} ${u.pathname || "/"}`;
      } catch {
        defaultName = `${tab.draft.method} ${clean.slice(0, 28)}`;
      }
    } else {
      defaultName = `${tab.draft.method} 新请求`;
    }
  } else if (asNew && tab.savedId) {
    defaultName = `${defaultName} 副本`;
  }
  apiSaveAsNew.set(asNew);
  apiSaveDraftName.set(defaultName);
  const existing = tab.savedId ? apiSavedRequests().find((r) => r.id === tab.savedId) : null;
  apiSaveTargetFolderId.set(existing?.folderId ?? apiFolders()[0]?.id ?? "__root__");
  apiSaveNewFolderName.set("");
  apiSaveDialogOpen.set(true);
}

export function openSaveDialogForActiveTab(): void {
  initSaveDialogFieldsForTab(activeApiTab(), false);
}

export function openSaveAsDialogForTab(tabId: string): void {
  const tab = apiTabs().find((t) => t.tabId === tabId);
  if (!tab) return;
  activeApiTabId.set(tabId);
  initSaveDialogFieldsForTab(tab, true);
}

export function confirmSaveActiveTabDialog(): boolean {
  const tab = activeApiTab();
  const asNew = apiSaveAsNew();
  const name = apiSaveDraftName().trim() || "未命名请求";
  let folderId: string | null =
    apiSaveTargetFolderId() === "__root__" ? null : apiSaveTargetFolderId();
  const newFolder = apiSaveNewFolderName().trim();
  if (newFolder) {
    const created = createApiFolder(newFolder, folderId);
    folderId = created.id;
  }

  const savedId =
    !asNew && tab.savedId && apiSavedRequests().some((r) => r.id === tab.savedId)
      ? tab.savedId
      : nextApiId("req");
  const nextDraft = createDefaultRequestDraft({ ...cloneRequestDraft(tab.draft), name });

  const exists = apiSavedRequests().some((r) => r.id === savedId);
  if (exists) {
    apiSavedRequests.update((list) =>
      list.map((r) =>
        r.id === savedId ? { ...r, folderId, updatedAt: Date.now(), draft: nextDraft } : r,
      ),
    );
  } else {
    apiSavedRequests.update((list) => [
      { id: savedId, folderId, updatedAt: Date.now(), draft: nextDraft },
      ...list,
    ]);
  }
  if (folderId) {
    expandAncestorsOfFolder(folderId);
  }
  mutateTab(tab.tabId, (prev) => ({
    ...prev,
    savedId,
    dirty: false,
    draft: nextDraft,
  }));
  schedulePersistApi();
  apiSaveAsNew.set(false);
  apiSaveDialogOpen.set(false);
  pushToast({ title: `已保存到接口集合「${name}」`, tone: "success" });
  return true;
}

export function openApiImportDialog(mode: "curl" | "openapi" | "postman" = "curl"): void {
  apiImportDialogMode.set(mode);
  apiImportInputText.set("");
  apiImportDialogOpen.set(true);
}

export function importIntoApiLab(rawText: string, mode?: "curl" | "openapi" | "postman"): { ok: boolean; message: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, message: "请先粘贴 cURL 命令或 OpenAPI / Postman JSON" };
  }

  if (mode === "curl" || looksLikeCurlCommand(trimmed)) {
    const parsed = parseCurlCommand(trimmed);
    if (!parsed) {
      return { ok: false, message: "无法解析 cURL 命令，请检查命令格式是否包含 URL" };
    }
    const tab = makeTabFromDraft(parsed, null);
    tab.dirty = true;
    apiTabs.update((list) => [...list, tab]);
    activeApiTabId.set(tab.tabId);
    apiImportDialogOpen.set(false);
    pushToast({ title: "已导入 cURL 到新标签页", description: `${parsed.method} ${parsed.url}`, tone: "success" });
    return { ok: true, message: `已导入 cURL (${parsed.method} ${parsed.url})` };
  }

  const imported = importOpenApiOrPostmanJson(trimmed);
  if (!imported || imported.requests.length === 0) {
    return { ok: false, message: "未识别为有效的 OpenAPI 3.x / Swagger / Postman Collection v2 JSON" };
  }
  apiFolders.update((list) => [...list, ...imported.folders]);
  apiSavedRequests.update((list) => [...imported.requests, ...list]);
  if (imported.environment) {
    apiEnvironments.update((list) => [...list, imported.environment!]);
    apiActiveEnvId.set(imported.environment.id);
  }
  const firstReq = imported.requests[0]!;
  openSavedRequestInTab(firstReq.id);
  apiImportDialogOpen.set(false);
  schedulePersistApi();
  pushToast({ title: `已导入 ${imported.summaryLabel}`, tone: "success" });
  return { ok: true, message: `已导入 ${imported.summaryLabel}` };
}

// ============================================================================
// Environments & Cookie Jar
// ============================================================================

export function setActiveApiEnv(envId: string | null): void {
  apiActiveEnvId.set(envId);
  schedulePersistApi();
}

export function createApiEnvironment(name: string): ApiEnvironment {
  const trimmed = name.trim() || "新环境";
  const env: ApiEnvironment = {
    id: nextApiId("env"),
    name: trimmed,
    color: /prod/i.test(trimmed) ? "red" : "blue",
    isProduction: /prod/i.test(trimmed),
    variables: [{ id: nextApiId("var"), enabled: true, key: "base_url", value: "", secret: false }],
  };
  apiEnvironments.update((list) => [...list, env]);
  apiActiveEnvId.set(env.id);
  apiEnvSelectedId.set(env.id);
  schedulePersistApi();
  return env;
}

export function updateEnvironmentMeta(
  envId: string,
  patch: Partial<Pick<ApiEnvironment, "name" | "color" | "isProduction">>,
): void {
  apiEnvironments.update((list) =>
    list.map((e) => (e.id === envId ? { ...e, ...patch } : e)),
  );
  schedulePersistApi();
}

export function importPostmanEnvironmentIntoStore(rawText: string): { ok: boolean; message: string } {
  const env = importPostmanEnvironmentJson(rawText);
  if (!env) {
    return { ok: false, message: "未识别为有效的 Postman Environment JSON (需含 values 数组)" };
  }
  apiEnvironments.update((list) => [...list, env]);
  apiActiveEnvId.set(env.id);
  apiEnvSelectedId.set(env.id);
  schedulePersistApi();
  pushToast({ title: `已导入环境「${env.name}」(${env.variables.length} 项变量)`, tone: "success" });
  return { ok: true, message: `已导入环境「${env.name}」` };
}

export function upsertRuntimeVar(key: string, value: string, sourceLabel = "runtime"): void {
  const k = key.trim();
  if (!k) return;
  const isSecret = getSecretVarKeySet().has(k);
  apiRuntimeVars.update((list) => {
    const next = [...list];
    const idx = next.findIndex((x) => x.key === k);
    const entry: ApiRuntimeVarEntry = {
      key: k,
      value,
      secret: idx >= 0 ? next[idx]!.secret || isSecret : isSecret,
      updatedAt: Date.now(),
      sourceLabel,
    };
    if (idx >= 0) next[idx] = entry;
    else next.unshift(entry);
    return next.slice(0, 120);
  });
  schedulePersistApi();
}

export function deleteRuntimeVar(key: string): void {
  apiRuntimeVars.update((list) => list.filter((x) => x.key !== key));
  schedulePersistApi();
}

export function clearAllRuntimeVars(): void {
  apiRuntimeVars.set([]);
  schedulePersistApi();
  pushToast({ title: "已清空会话级运行时变量", tone: "info" });
}

export function deleteApiEnvironment(envId: string): void {
  apiEnvironments.update((list) => list.filter((e) => e.id !== envId));
  if (apiActiveEnvId() === envId) {
    apiActiveEnvId.set(apiEnvironments()[0]?.id ?? null);
  }
  if (apiEnvSelectedId() === envId) {
    apiEnvSelectedId.set("__globals__");
  }
  schedulePersistApi();
}

export function updateEnvironmentVariables(envId: string, vars: ApiEnvVarRow[]): void {
  if (envId === "__globals__") {
    apiGlobalVars.set(vars);
  } else {
    apiEnvironments.update((list) =>
      list.map((e) => (e.id === envId ? { ...e, variables: vars } : e)),
    );
  }
  schedulePersistApi();
}

export function clearAllApiCookies(): void {
  apiCookies.set([]);
  schedulePersistApi();
  pushToast({ title: "已清空 API Cookie 存储", tone: "info" });
}

export function deleteApiCookie(cookieId: string): void {
  apiCookies.update((list) => list.filter((c) => c.id !== cookieId));
  schedulePersistApi();
}

export function applyVarPatchesToStore(
  envPatches: Array<{ key: string; value?: string | null }>,
  globalPatches: Array<{ key: string; value?: string | null }>,
): void {
  if (envPatches.length > 0) {
    for (const p of envPatches) {
      if (p.value === null || p.value === undefined) {
        apiRuntimeVars.update((list) => list.filter((x) => x.key !== p.key));
      } else {
        upsertRuntimeVar(p.key, p.value, "脚本 ctx.env.set");
      }
    }
  }
  if (globalPatches.length > 0) {
    apiGlobalVars.update((prev) => {
      const vars = [...prev];
      for (const p of globalPatches) {
        const idx = vars.findIndex((v) => v.key === p.key);
        if (p.value === null || p.value === undefined) {
          if (idx >= 0) vars.splice(idx, 1);
        } else if (idx >= 0) {
          vars[idx] = { ...vars[idx]!, enabled: true, value: p.value };
        } else {
          vars.push({ id: nextApiId("var"), enabled: true, key: p.key, value: p.value, secret: false });
        }
      }
      return vars;
    });
  }
  if (envPatches.length > 0 || globalPatches.length > 0) {
    schedulePersistApi();
  }
}

function parseSetCookieHeader(rawUrl: string, setCookieValue: string): Omit<ApiCookieEntry, "id"> | null {
  const segs = setCookieValue.split(";").map((s) => s.trim());
  const pair = segs[0];
  if (!pair) return null;
  const eq = pair.indexOf("=");
  if (eq <= 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  let domain = "";
  let path = "/";
  for (const attr of segs.slice(1)) {
    const aEq = attr.indexOf("=");
    if (aEq <= 0) continue;
    const ak = attr.slice(0, aEq).trim().toLowerCase();
    const av = attr.slice(aEq + 1).trim();
    if (ak === "domain") domain = av.replace(/^\./, "").toLowerCase();
    else if (ak === "path") path = av || "/";
  }
  if (!domain) {
    try {
      domain = new URL(rawUrl).hostname.toLowerCase();
    } catch {
      domain = "localhost";
    }
  }
  return { domain, name, value, path, updatedAt: Date.now() };
}

function resolveMatchingCookieHeader(rawUrl: string): string | null {
  if (!apiAutoCookies()) return null;
  const list = apiCookies();
  if (list.length === 0) return null;
  let host = "";
  let reqPath = "/";
  try {
    const u = new URL(rawUrl);
    host = u.hostname.toLowerCase();
    reqPath = u.pathname || "/";
  } catch {
    return null;
  }
  const matched = list.filter(
    (c) =>
      (host === c.domain || host.endsWith(`.${c.domain}`)) &&
      reqPath.startsWith(c.path || "/"),
  );
  if (matched.length === 0) return null;
  return matched.map((c) => `${c.name}=${c.value}`).join("; ");
}

export function storeResponseCookies(rawUrl: string, respHeaders: Array<{ name: string; value: string }>): void {
  if (!apiAutoCookies()) return;
  const incoming: Array<Omit<ApiCookieEntry, "id">> = [];
  for (const h of respHeaders) {
    if (h.name.toLowerCase() === "set-cookie") {
      const parsed = parseSetCookieHeader(rawUrl, h.value);
      if (parsed) incoming.push(parsed);
    }
  }
  if (incoming.length === 0) return;
  apiCookies.update((prev) => {
    const next = [...prev];
    for (const c of incoming) {
      const idx = next.findIndex((x) => x.domain === c.domain && x.name === c.name && x.path === c.path);
      if (idx >= 0) next[idx] = { ...next[idx]!, value: c.value, updatedAt: c.updatedAt };
      else next.push({ id: nextApiId("ck"), ...c });
    }
    return next.slice(-200);
  });
  schedulePersistApi();
}

// ============================================================================
// Execute HTTP / SSE / WebSocket Requests
// ============================================================================

export function buildExecutionPayload(
  draft: ApiRequestDraft,
  requestToken: string,
  envMap: Record<string, string>,
  globalsMap: Record<string, string>,
  folderId?: string | null,
): string {
  let finalUrl = applyPathParamsToUrl(draft.url.trim(), draft.pathParams);
  const headers = draft.headers
    .filter((h) => h.enabled && h.key.trim())
    .map((h) => ({ name: h.key.trim(), value: h.value }));

  // Auth injection (respects {{var}} placeholders evaluated by Rust after preScript)
  if (draft.auth.type === "bearer" && draft.auth.bearerToken.trim()) {
    if (!headers.some((h) => h.name.toLowerCase() === "authorization")) {
      headers.push({ name: "Authorization", value: `Bearer ${draft.auth.bearerToken.trim()}` });
    }
  } else if (draft.auth.type === "basic" && draft.auth.basicUsername) {
    const u = interpolateTemplatePreview(draft.auth.basicUsername, envMap, globalsMap).resolved;
    const p = interpolateTemplatePreview(draft.auth.basicPassword, envMap, globalsMap).resolved;
    if (!headers.some((h) => h.name.toLowerCase() === "authorization")) {
      headers.push({
        name: "Authorization",
        value: `Basic ${Buffer.from(`${u}:${p}`, "utf8").toString("base64")}`,
      });
    }
  } else if (draft.auth.type === "apikey" && draft.auth.apiKeyName.trim()) {
    const k = draft.auth.apiKeyName.trim();
    const v = draft.auth.apiKeyValue;
    if (draft.auth.apiKeyIn === "query") {
      finalUrl = syncUrlWithQueryRows(finalUrl, [
        ...parseQueryRowsFromUrl(finalUrl),
        createEmptyKvRow(k, v),
      ]);
    } else if (!headers.some((h) => h.name.toLowerCase() === k.toLowerCase())) {
      headers.push({ name: k, value: v });
    }
  }

  // Cookie jar header
  const previewUrl = interpolateTemplatePreview(finalUrl, envMap, globalsMap).resolved;
  if (!headers.some((h) => h.name.toLowerCase() === "cookie")) {
    const ck = resolveMatchingCookieHeader(previewUrl);
    if (ck) headers.push({ name: "Cookie", value: ck });
  }

  let bodyText = "";
  if (draft.body.mode === "json" || draft.body.mode === "raw") {
    bodyText =
      draft.body.mode === "json"
        ? stripJsonCommentsAndTrailingCommas(draft.body.rawText)
        : draft.body.rawText;
    if (
      draft.body.mode === "json" &&
      bodyText.trim() &&
      !headers.some((h) => h.name.toLowerCase() === "content-type")
    ) {
      headers.push({ name: "Content-Type", value: "application/json" });
    }
  } else if (draft.body.mode === "urlencoded" || draft.body.mode === "multipart") {
    const active = draft.body.formRows.filter((r) => r.enabled && r.key.trim());
    if (active.length > 0) {
      bodyText = active
        .map((r) => `${encodeURIComponent(r.key.trim())}=${r.value}`)
        .join("&");
      if (!headers.some((h) => h.name.toLowerCase() === "content-type")) {
        headers.push({ name: "Content-Type", value: "application/x-www-form-urlencoded" });
      }
    }
  }

  const inherited = getInheritedFolderScripts(folderId);

  return JSON.stringify({
    requestToken,
    method: draft.method,
    url: finalUrl,
    headers,
    body: bodyText,
    env: envMap,
    globals: globalsMap,
    preScripts: inherited.preScripts,
    postScripts: inherited.postScripts,
    preScript: draft.preScript,
    postScript: draft.postScript,
    timeoutMs: draft.options.timeoutMs,
    scriptTimeoutMs: 3000,
    followRedirects: draft.options.followRedirects,
    verifyTls: draft.options.verifyTls,
    httpVersion: draft.options.httpVersion ?? "auto",
    recordToCapture: apiRecordToCapture(),
  });
}

export async function executeDraftHeadless(
  draft: ApiRequestDraft,
  folderId?: string | null,
  opts?: { savedId?: string | null; showInUi?: boolean },
): Promise<ApiRunResult> {
  const token = nextApiId("run");
  const envMap = getEnvMap();
  const globalsMap = getGlobalsMap();
  const payload = buildExecutionPayload(draft, token, envMap, globalsMap, folderId);
  const res = await ApiRunner.executeRequest(payload);
  applyVarPatchesToStore(res.envUpdates, res.globalUpdates);
  for (const ext of evaluateDeclarativeExtractions(draft.extractions, res)) {
    if (ext.value !== null) {
      upsertRuntimeVar(ext.variableKey, ext.value, `规则提取 (${ext.expression})`);
    }
  }
  if (res.finalUrl && res.responseHeaders.length > 0) {
    storeResponseCookies(res.finalUrl, res.responseHeaders);
  }
  if (apiRecordToCapture() && res.captureFlowId !== null && res.captureFlowId !== undefined) {
    refreshCaptureFlowsNow(true);
  }

  const snap: ApiResponseSnapshot = {
    id: nextApiId("snap"),
    timestampMs: Date.now(),
    result: res,
  };
  apiHistory.update((list) => [
    {
      id: nextApiId("hist"),
      timestampMs: snap.timestampMs,
      method: draft.method,
      url: res.finalUrl || draft.url,
      status: res.status,
      durationMs: res.timing.totalMs,
      ok: res.ok,
      draft: cloneRequestDraft(draft),
      responseSnapshot: snap,
    },
    ...list.slice(0, 59),
  ]);

  const savedId = opts?.savedId ?? null;
  if (savedId) {
    apiTabs.update((list) =>
      list.map((t) =>
        t.savedId === savedId
          ? {
              ...t,
              sending: false,
              requestToken: null,
              response: res,
              responseCollapsed: false,
              recentResponses: [snap, ...t.recentResponses].slice(0, 8),
            }
          : t,
      ),
    );
  }

  if (opts?.showInUi) {
    switchAppMode("api");
    if (savedId) {
      openSavedRequestInTab(savedId);
      mutateTab(activeApiTabId(), (prev) => ({
        ...prev,
        response: res,
        responseCollapsed: false,
        recentResponses:
          prev.recentResponses[0]?.id === snap.id
            ? prev.recentResponses
            : [snap, ...prev.recentResponses].slice(0, 8),
      }));
    } else {
      const tab = makeTabFromDraft(draft, null, res);
      apiTabs.update((list) => [...list, tab]);
      activeApiTabId.set(tab.tabId);
    }
    if (res.phase === "pre_script_error" || (res.error && res.status === 0)) {
      activeApiResponseTab.set("tests");
    }
  }
  schedulePersistApi();
  return res;
}

const MUTATING_METHODS = new Set<ApiHttpMethod>(["POST", "PUT", "PATCH", "DELETE"]);

export async function sendActiveApiRequest(opts?: { skipProdConfirm?: boolean }): Promise<void> {
  const tab = activeApiTab();
  if (tab.draft.method === "WS") {
    await toggleActiveWsConnection();
    return;
  }
  if (tab.sending) return;
  if (!tab.draft.url.trim()) {
    pushToast({ title: "请输入请求 URL", tone: "warning" });
    return;
  }

  const env = activeEnvironment();
  if (
    !opts?.skipProdConfirm &&
    !apiProdBypassSession() &&
    env?.isProduction &&
    MUTATING_METHODS.has(tab.draft.method)
  ) {
    apiProdConfirmOpen.set(true);
    return;
  }

  const saved = tab.savedId ? apiSavedRequests().find((r) => r.id === tab.savedId) : undefined;
  const token = nextApiId("run");
  const envMap = getEnvMap();
  const globalsMap = getGlobalsMap();
  const payload = buildExecutionPayload(tab.draft, token, envMap, globalsMap, saved?.folderId);

  mutateTab(tab.tabId, (prev) => ({
    ...prev,
    sending: true,
    requestToken: token,
    responseCollapsed: false,
  }));

  try {
    const res = await ApiRunner.executeRequest(payload);
    applyVarPatchesToStore(res.envUpdates, res.globalUpdates);
    for (const ext of evaluateDeclarativeExtractions(tab.draft.extractions, res)) {
      if (ext.value !== null) {
        upsertRuntimeVar(ext.variableKey, ext.value, `提取 (${ext.expression})`);
      }
    }
    if (res.finalUrl && res.responseHeaders.length > 0) {
      storeResponseCookies(res.finalUrl, res.responseHeaders);
    }
    if (apiRecordToCapture() && res.captureFlowId !== null && res.captureFlowId !== undefined) {
      refreshCaptureFlowsNow(true);
    }

    const snap: ApiResponseSnapshot = {
      id: nextApiId("snap"),
      timestampMs: Date.now(),
      result: res,
    };

    mutateTab(tab.tabId, (prev) => ({
      ...prev,
      sending: false,
      requestToken: null,
      response: res,
      recentResponses: [snap, ...prev.recentResponses].slice(0, 8),
    }));

    if (res.phase === "pre_script_error" || (res.error && res.status === 0)) {
      activeApiResponseTab.set("tests");
    }

    apiHistory.update((list) => [
      {
        id: nextApiId("hist"),
        timestampMs: Date.now(),
        method: tab.draft.method,
        url: res.finalUrl || tab.draft.url,
        status: res.status,
        durationMs: res.timing.totalMs,
        ok: res.ok,
        draft: cloneRequestDraft(tab.draft),
        responseSnapshot: snap,
      },
      ...list.slice(0, 59),
    ]);
    schedulePersistApi();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    mutateTab(tab.tabId, (prev) => ({
      ...prev,
      sending: false,
      requestToken: null,
    }));
    pushToast({ title: "请求执行失败", description: msg, tone: "destructive" });
  }
}

export function cancelActiveApiRequest(): void {
  const tab = activeApiTab();
  if (!tab.sending || !tab.requestToken) return;
  ApiRunner.cancelRequest(tab.requestToken);
  mutateTab(tab.tabId, (prev) => ({ ...prev, sending: false, requestToken: null }));
}

export async function toggleActiveWsConnection(): Promise<void> {
  const tab = activeApiTab();
  if (tab.wsSessionId && tab.wsView?.connected) {
    const sid = tab.wsSessionId;
    await ApiRunner.wsDisconnect(sid);
    const updated = ApiRunner.wsPoll(sid) ?? tab.wsView;
    mutateTab(tab.tabId, (prev) => ({
      ...prev,
      wsSessionId: null,
      wsView: updated ? { ...updated, connected: false, message: "已断开连接" } : null,
    }));
    return;
  }
  if (!tab.draft.url.trim()) {
    pushToast({ title: "请输入 ws:// 或 wss:// 地址", tone: "warning" });
    return;
  }
  mutateTab(tab.tabId, (prev) => ({ ...prev, sending: true }));
  try {
    const view = await ApiRunner.wsConnect(
      JSON.stringify({
        url: tab.draft.url.trim(),
        headers: tab.draft.headers
          .filter((h) => h.enabled && h.key.trim())
          .map((h) => ({ name: h.key.trim(), value: h.value })),
        env: getEnvMap(),
        globals: getGlobalsMap(),
        verifyTls: tab.draft.options.verifyTls,
      }),
    );
    mutateTab(tab.tabId, (prev) => ({
      ...prev,
      sending: false,
      wsSessionId: view.connected ? view.sessionId : null,
      wsView: view,
    }));
    if (!view.ok) {
      pushToast({ title: "WebSocket 连接失败", description: view.message, tone: "destructive" });
    }
  } catch (err) {
    mutateTab(tab.tabId, (prev) => ({ ...prev, sending: false }));
    pushToast({
      title: "WebSocket 连接失败",
      description: err instanceof Error ? err.message : String(err),
      tone: "destructive",
    });
  }
}

export async function sendActiveWsMessage(opcode: "text" | "binary" | "ping" = "text"): Promise<void> {
  const tab = activeApiTab();
  if (!tab.wsSessionId || !tab.wsView?.connected) {
    pushToast({ title: "请先建立 WebSocket 连接", tone: "warning" });
    return;
  }
  const payload = opcode === "ping" ? "ping" : apiWsComposeText();
  const nextView = await ApiRunner.wsSend(tab.wsSessionId, payload, opcode);
  mutateTab(tab.tabId, (prev) => ({
    ...prev,
    wsView: nextView,
    wsSessionId: nextView.connected ? prev.wsSessionId : null,
  }));
}

export function startApiWorkspacePolling(): void {
  if (wsPollStarted) return;
  wsPollStarted = true;
  void hydrateApiWorkspace();

  setInterval(() => {
    if (!uiActive() || appMode() !== "api") return;
    for (const tab of apiTabs()) {
      if (!tab.wsSessionId) continue;
      const latest = ApiRunner.wsPoll(tab.wsSessionId);
      if (latest && latest.revision !== tab.wsView?.revision) {
        mutateTab(tab.tabId, (prev) => ({
          ...prev,
          wsView: latest,
          wsSessionId: latest.connected ? prev.wsSessionId : null,
        }));
      }
    }
  }, 250);
}

// ============================================================================
// Copy Code / Cross-Module Handoffs (Capture <-> API Lab <-> Shaping)
// ============================================================================

export async function copyTabAsCurl(tabId: string): Promise<void> {
  const tab = apiTabs().find((t) => t.tabId === tabId);
  if (!tab) return;
  const curl = generateCodeSnippet(tab.draft, getEnvMap(), getGlobalsMap(), "curl");
  await Clipboard.writeText(curl);
  pushToast({ title: "已复制为 cURL 命令", tone: "success" });
}

export async function copyActiveAsCurl(): Promise<void> {
  await copyTabAsCurl(activeApiTabId());
}

export function openCapturedFlowInApiLab(detail: CaptureFlowDetail): void {
  const skip = new Set([
    "host",
    "content-length",
    "content-encoding",
    "proxy-connection",
    "connection",
    "keep-alive",
  ]);
  const hdrs: ApiKeyValueRow[] = detail.requestHeaders
    .filter((h) => !skip.has(h.name.toLowerCase()) && !h.name.startsWith(":"))
    .map((h) => createEmptyKvRow(h.name, h.value));

  const bodyRaw = detail.requestBody.prettyJson ?? detail.requestBody.text ?? "";
  const ct = detail.requestHeaders.find((h) => h.name.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";
  const bodyMode = !bodyRaw.trim()
    ? "none"
    : ct.includes("x-www-form-urlencoded")
      ? "urlencoded"
      : ct.includes("json") || bodyRaw.trim().startsWith("{") || bodyRaw.trim().startsWith("[")
        ? "json"
        : "raw";

  const method = (detail.summary.protocol === "WS"
    ? "WS"
    : detail.summary.method.toUpperCase() || "GET") as ApiHttpMethod;

  const draft = createDefaultRequestDraft({
    name: detail.summary.path || "/",
    method,
    url: detail.summary.url,
    params: parseQueryRowsFromUrl(detail.summary.url),
    headers: hdrs,
    body:
      bodyMode === "urlencoded"
        ? { mode: "urlencoded", rawText: "", formRows: parseQueryRowsFromUrl(`?${bodyRaw}`) }
        : createDefaultBody(bodyMode, bodyRaw),
  });

  navBackStack.update((list) => [
    ...list.slice(-11),
    { mode: "capture", tab: "overview", pipeId: null, appId: null, ruleId: null, label: "返回抓包" },
  ]);
  appMode.set("api");
  updateLocals({ lastAppMode: "api" }, { immediate: true });
  const tab = makeTabFromDraft(draft, null);
  tab.dirty = true;
  apiTabs.update((list) => [...list, tab]);
  activeApiTabId.set(tab.tabId);
  activeApiRequestTab.set(bodyRaw.trim() ? "body" : "params");
}

function buildDraftFromCaptureDetail(detail: CaptureFlowDetail): ApiRequestDraft {
  const skip = new Set(["host", "content-length", "content-encoding", "proxy-connection", "connection", "keep-alive"]);
  const hdrs: ApiKeyValueRow[] = detail.requestHeaders
    .filter((h) => !skip.has(h.name.toLowerCase()) && !h.name.startsWith(":"))
    .map((h) => createEmptyKvRow(h.name, h.value));
  const bodyRaw = detail.requestBody.prettyJson ?? detail.requestBody.text ?? "";
  const method = (detail.summary.method.toUpperCase() || "GET") as ApiHttpMethod;
  return createDefaultRequestDraft({
    name: `${detail.summary.host}${detail.summary.path.split("?")[0] || "/"}`,
    method,
    url: detail.summary.url,
    params: parseQueryRowsFromUrl(detail.summary.url),
    headers: hdrs,
    body: bodyRaw.trim() ? createDefaultBody("json", bodyRaw) : createDefaultBody("none", ""),
  });
}

export function saveCapturedFlowToApiCollection(detail: CaptureFlowDetail): void {
  const draft = buildDraftFromCaptureDetail(detail);
  let targetFolder = apiFolders().find((f) => f.name === "抓包归档");
  if (!targetFolder) {
    targetFolder = createApiFolder("抓包归档", null);
  }
  const saved: ApiSavedRequest = {
    id: nextApiId("req"),
    folderId: targetFolder.id,
    updatedAt: Date.now(),
    draft,
  };
  apiSavedRequests.update((list) => [saved, ...list]);
  schedulePersistApi();
  pushToast({ title: "已保存到接口集合「抓包归档」", description: draft.name, tone: "success" });
}

export function jumpToCaptureFlowFromApi(flowId: number): void {
  navBackStack.update((list) => [
    ...list.slice(-11),
    { mode: "api", tab: "overview", pipeId: null, appId: null, ruleId: null, label: "返回接口调试" },
  ]);
  appMode.set("capture");
  updateLocals({ lastAppMode: "capture" }, { immediate: true });
  refreshCaptureFlowsNow(true);
  selectCaptureFlowAction(flowId);
}

export function shapeHostFromApiLab(rawUrl: string): void {
  const { resolved } = interpolateTemplatePreview(rawUrl.trim(), getEnvMap(), getGlobalsMap());
  let cleanHost = "";
  try {
    cleanHost = new URL(resolved.includes("://") ? resolved : `https://${resolved}`).hostname.trim();
  } catch {
    cleanHost = "";
  }
  if (!cleanHost) {
    pushToast({ title: "请先填写有效的请求 URL", tone: "warning" });
    return;
  }
  const expr = `dst.domain == "${cleanHost}"`;
  navBackStack.update((list) => [
    ...list.slice(-11),
    { mode: "api", tab: "overview", pipeId: null, appId: null, ruleId: null, label: "返回接口调试" },
  ]);
  const existing = rules().find((r) => r.expression.includes(cleanHost));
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

export function getApiWorkspaceAiSummary() {
  const active = activeEnvironment();
  return {
    folders: apiFolders().map((f) => ({
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      expanded: f.expanded,
      hasPreScript: Boolean(f.preScript?.trim()),
      hasPostScript: Boolean(f.postScript?.trim()),
    })),
    requests: apiSavedRequests().map((r) => ({
      id: r.id,
      folderId: r.folderId,
      name: r.draft.name,
      method: r.draft.method,
      url: r.draft.url,
      authType: r.draft.auth.type,
      bodyMode: r.draft.body.mode,
      assertionsCount: r.draft.assertions.length,
      extractionsCount: r.draft.extractions.length,
      hasPreScript: Boolean(r.draft.preScript.trim()),
      hasPostScript: Boolean(r.draft.postScript.trim()),
      docs: r.draft.docs.slice(0, 240),
    })),
    active_env_id: active?.id ?? null,
    active_env_name: active?.name ?? null,
    environments: apiEnvironments().map((e) => ({
      id: e.id,
      name: e.name,
      isProduction: Boolean(e.isProduction),
      variables: e.variables.map((v) => ({
        key: v.key,
        value: v.secret ? "***" : v.value,
        enabled: v.enabled,
        secret: v.secret,
      })),
    })),
    global_vars: apiGlobalVars().map((v) => ({
      key: v.key,
      value: v.secret ? "***" : v.value,
      enabled: v.enabled,
      secret: v.secret,
    })),
    runtime_vars: apiRuntimeVars().map((v) => ({
      key: v.key,
      value: v.secret ? "***" : v.value,
      secret: v.secret,
      sourceLabel: v.sourceLabel ?? null,
    })),
    cookies_count: apiCookies().length,
    history_count: apiHistory().length,
    open_tabs_count: apiTabs().length,
    active_tab_id: activeApiTabId(),
    active_tab_name: activeApiTab().draft.name,
    ui_prefs: {
      sidebarSection: apiSidebarSection(),
      splitAxis: apiSplitAxis(),
      recordToCapture: apiRecordToCapture(),
      autoCookies: apiAutoCookies(),
    },
  };
}

export function saveApiRequestFromAi(input: {
  requestId?: string;
  fromCaptureFlowId?: number;
  name?: string;
  folderId?: string | null;
  folderName?: string;
  method?: string;
  url?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: string;
  bodyMode?: string;
  preScript?: string;
  postScript?: string;
  docs?: string;
  auth?: Partial<ApiAuthConfig>;
  assertions?: Array<Partial<ApiAssertionRule> & { target?: ApiAssertionRule["target"] }>;
  extractions?: Array<Partial<ApiExtractionRule> & { source?: ApiExtractionRule["source"] }>;
  options?: Partial<ApiRequestOptions>;
  curl?: string;
  openapiJson?: string;
  openInUi?: boolean;
}): { ok: boolean; saved_id?: string; imported_count?: number; message: string } {
  if (input.openapiJson) {
    const imported = importOpenApiOrPostmanJson(input.openapiJson);
    if (!imported || imported.requests.length === 0) {
      throw new Error("无法解析 OpenAPI / Postman JSON");
    }
    apiFolders.update((list) => [...list, ...imported.folders]);
    apiSavedRequests.update((list) => [...imported.requests, ...list]);
    if (imported.environment) {
      apiEnvironments.update((list) => [...list, imported.environment!]);
      apiActiveEnvId.set(imported.environment.id);
    }
    schedulePersistApi();
    if (input.openInUi) {
      switchAppMode("api");
      openSavedRequestInTab(imported.requests[0]!.id);
    }
    return { ok: true, imported_count: imported.requests.length, message: `已导入 ${imported.summaryLabel}` };
  }

  const existing = input.requestId
    ? apiSavedRequests().find((r) => r.id === input.requestId)
    : undefined;
  if (input.requestId && !existing) {
    throw new Error(`未找到接口 ${input.requestId}`);
  }

  let folderId: string | null = existing?.folderId ?? apiFolders()[0]?.id ?? null;
  if (input.folderId !== undefined) {
    if (input.folderId === null || input.folderId === "") {
      folderId = null;
    } else {
      const targetFolder = apiFolders().find((f) => f.id === input.folderId);
      if (!targetFolder) throw new Error(`未找到目录 ${input.folderId}`);
      folderId = targetFolder.id;
    }
  } else if (input.folderName) {
    const f = apiFolders().find((x) => x.name === input.folderName) ?? createApiFolder(input.folderName, null);
    folderId = f.id;
  }

  let base: ApiRequestDraft;
  if (input.curl) {
    const parsed = parseCurlCommand(input.curl);
    if (!parsed) throw new Error("无法解析 cURL 命令");
    base = parsed;
  } else if (input.fromCaptureFlowId !== undefined) {
    const detail = CaptureProxy.getFlowDetail(input.fromCaptureFlowId);
    if (!detail) throw new Error(`未找到抓包记录 #${input.fromCaptureFlowId}`);
    base = buildDraftFromCaptureDetail(detail);
  } else {
    base = existing ? cloneRequestDraft(existing.draft) : createDefaultRequestDraft();
  }

  if (input.name) base.name = input.name;
  if (input.method) base.method = input.method.toUpperCase() as ApiHttpMethod;
  if (input.url !== undefined) {
    base.url = input.url;
    base.params = parseQueryRowsFromUrl(input.url);
    base.pathParams = syncPathParamRows(input.url, base.pathParams);
  }
  if (input.headers) {
    base.headers = input.headers.map((h) => createEmptyKvRow(h.name, h.value));
  }
  if (input.body !== undefined) {
    const mode = (input.bodyMode as ApiRequestDraft["body"]["mode"]) ?? (input.body.trim().startsWith("{") ? "json" : "raw");
    base.body = createDefaultBody(mode, input.body);
  } else if (input.bodyMode) {
    base.body = { ...base.body, mode: input.bodyMode as ApiRequestDraft["body"]["mode"] };
  }
  if (input.preScript !== undefined) base.preScript = input.preScript;
  if (input.postScript !== undefined) base.postScript = input.postScript;
  if (input.docs !== undefined) base.docs = input.docs;
  if (input.auth) base.auth = { ...base.auth, ...input.auth };
  if (input.options) base.options = { ...base.options, ...input.options };
  if (input.assertions) {
    base.assertions = input.assertions.map((a, idx) => ({
      id: a.id || nextApiId("asrt"),
      enabled: a.enabled ?? true,
      name: a.name || `断言 ${idx + 1}`,
      target: a.target ?? "status",
      expression: a.expression ?? "",
      op: a.op ?? "eq",
      expected: a.expected ?? "",
    }));
  }
  if (input.extractions) {
    base.extractions = input.extractions.map((e) => ({
      id: e.id || nextApiId("ext"),
      enabled: e.enabled ?? true,
      variableKey: e.variableKey ?? "",
      source: e.source ?? "jsonpath",
      expression: e.expression ?? "",
    }));
  }

  const savedId = existing?.id ?? nextApiId("req");
  if (existing) {
    apiSavedRequests.update((list) =>
      list.map((r) => (r.id === savedId ? { ...r, folderId, updatedAt: Date.now(), draft: base } : r)),
    );
    apiTabs.update((list) =>
      list.map((t) =>
        t.savedId === savedId ? { ...t, draft: cloneRequestDraft(base), dirty: false } : t,
      ),
    );
  } else {
    apiSavedRequests.update((list) => [{ id: savedId, folderId, updatedAt: Date.now(), draft: base }, ...list]);
  }
  if (folderId) expandAncestorsOfFolder(folderId);
  schedulePersistApi();
  if (input.openInUi) {
    switchAppMode("api");
    openSavedRequestInTab(savedId);
  }
  return {
    ok: true,
    saved_id: savedId,
    message: input.curl
      ? `已从 cURL 保存「${base.name}」`
      : input.fromCaptureFlowId !== undefined
        ? `已从抓包 #${input.fromCaptureFlowId} 保存「${base.name}」`
        : `已保存接口「${base.name}」`,
  };
}
