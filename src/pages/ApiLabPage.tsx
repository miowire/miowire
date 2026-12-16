import {
  Clipboard,
  Image,
  Scroll,
  Text,
  View,
  keymap,
  signal,
} from "nsh";
import {
  AppleNumberInput,
  AppleSegmented,
  AppleSelect,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiCheckbox,
  UiContextMenu,
  UiHelpPopover,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiSplitPane,
  UiSplitPaneGroup,
  UiSwitch,
  UiToolbarIconButton,
  UiTooltip,
  isDark,
  useAccentPalette,
  type EditorRef,
  type EditorSearchResult,
} from "../ui";
import { ApiCodeEditor } from "../components/ApiCodeEditor";
import {
  ApiCodeGenDialog,
  ApiCommandPaletteDialog,
  ApiEnvAndCookieDialog,
  ApiFolderScriptDialog,
  ApiImportDialog,
  ApiProdConfirmDialog,
  ApiResponseDiffDialog,
  ApiSaveRequestDialog,
  ApiUnsavedCloseConfirmDialog,
} from "../components/ApiLabDialogs";
import { ApiJsonTree } from "../components/ApiJsonTree";
import { ApiKvGrid, GridCellInput } from "../components/ApiKvGrid";
import { t } from "../i18n";
import {
  evalJsonPath,
  evaluateDeclarativeAssertions,
  evaluateDeclarativeExtractions,
  isSensitiveHeaderName,
  maskSecretText,
  parseAiSseStream,
  parseResponseJsonSafe,
  stripJsonCommentsAndTrailingCommas,
} from "../store/apiJsonTools";
import {
  activeApiRequestTab,
  activeApiResponseTab,
  activeApiTab,
  activeApiTabId,
  apiCodeGenDialogOpen,
  apiCommandPaletteOpen,
  apiEnvDialogOpen,
  apiEnvDialogSection,
  apiFolders,
  apiRecordToCapture,
  apiRequestPaneSize,
  apiSavedRequests,
  apiSplitAxis,
  apiTabs,
  apiWsComposeMode,
  apiWsComposeText,
  cancelActiveApiRequest,
  closeAllApiTabs,
  closeOtherApiTabs,
  closeRightApiTabs,
  copyActiveAsCurl,
  copyTabAsCurl,
  createNewApiTab,
  duplicateApiTab,
  formatActiveJsonBody,
  getEnvMap,
  getFolderBreadcrumbPath,
  getGlobalsMap,
  getInheritedFolderScripts,
  getSecretValuesList,
  getSecretVarKeySet,
  jumpToCaptureFlowFromApi,
  openApiImportDialog,
  openFolderScriptDialog,
  openResponseDiffModal,
  openSaveAsDialogForTab,
  openSaveDialogForActiveTab,
  requestCloseApiTabs,
  restoreTabResponseSnapshot,
  saveActiveTabToCollection,
  saveTabToCollection,
  sendActiveApiRequest,
  sendActiveWsMessage,
  setActiveTabRespBodyMode,
  setActiveTabScriptPhase,
  shapeHostFromApiLab,
  toggleActiveResponseCollapsed,
  toggleActiveWsConnection,
  updateActiveDraft,
  updateActiveParamsWithUrlSync,
  updateActivePathParams,
  updateActiveUrlWithParamSync,
  updateApiUiPrefs,
} from "../store/apiStore";
import {
  formatJsScript,
} from "../store/editorIntelliSense";
import {
  apiMethodColor,
  interpolateTemplatePreview,
  nextApiId,
} from "../store/apiParsers";
import { pushToast } from "../store/miowireStore";
import type {
  ApiAssertionOp,
  ApiAssertionTarget,
  ApiBodyMode,
  ApiExtractSource,
  ApiHttpMethod,
  ApiRequestTabId,
  ApiResponseTabId,
  ApiResponseViewMode,
} from "../types/api";

const METHODS: ApiHttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "WS"];

const BODY_MODES: Array<{ value: ApiBodyMode; label: string }> = [
  { value: "none", label: "none" },
  { value: "json", label: "JSON" },
  { value: "urlencoded", label: "Form" },
  { value: "multipart", label: "Multi" },
  { value: "raw", label: "Raw" },
];

// Compact local UI toggle states
const respSearchOpen = signal<boolean>(false);
const respSearchQuery = signal<string>("");
const respSearchResult = signal<EditorSearchResult>({ count: 0, current: null });
const respFilterOpen = signal<boolean>(false);
const respFilterQuery = signal<string>("");
const respBodyWrap = signal<boolean>(true);
const sseViewMode = signal<"ai" | "events" | "raw">("ai");
const aiReasoningOpen = signal<boolean>(false);
const wireShowSecrets = signal<boolean>(false);

const PRE_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "+ HMAC签名",
    code: [
      'const ts = String(ctx.mock.timestamp());',
      'const sig = ctx.crypto.hmacSha256("your-secret", `${ts}:${ctx.request.body || ""}`);',
      'ctx.request.headers.set("X-Timestamp", ts);',
      'ctx.request.headers.set("X-Signature", sig);',
      'console.log("Signature generated", sig.slice(0, 12));',
    ].join("\n"),
  },
  {
    label: "+ OAuth子请求",
    code: [
      '// 异步请求登录接口刷新 Token（await ctx.fetch）',
      'const res = await ctx.fetch(ctx.env.get("base_url") + "/oauth/token", {',
      '  method: "POST",',
      '  body: { grant_type: "client_credentials" },',
      "});",
      "const tok = res.json()?.access_token;",
      'if (tok) ctx.env.set("token", tok);',
    ].join("\n"),
  },
  {
    label: "+ AES-CBC加密",
    code: [
      'const cipher = ctx.crypto.aesEncrypt(ctx.request.body || "", "0123456789abcdef", {',
      '  mode: "cbc",',
      '  iv: "abcdef9876543210",',
      '  outputEncoding: "base64",',
      "});",
      "ctx.request.setJson({ cipher });",
    ].join("\n"),
  },
  {
    label: "+ JWT签发",
    code: [
      'const jwt = ctx.crypto.jwtSign({ sub: "user_1", role: "admin" }, "my-jwt-secret", {',
      '  alg: "HS256",',
      "  expiresInSec: 3600,",
      "});",
      'ctx.request.headers.set("Authorization", "Bearer " + jwt);',
    ].join("\n"),
  },
  {
    label: "+ Mock随机",
    code: [
      "ctx.request.setJson({",
      "  id: ctx.mock.uuid(),",
      "  name: ctx.mock.cnName(),",
      "  phone: ctx.mock.cnPhone(),",
      "  email: ctx.mock.email(),",
      "});",
    ].join("\n"),
  },
];

const POST_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "+ 断言200",
    code: [
      'ctx.test("HTTP 状态码为 200", () => {',
      "  ctx.expect(ctx.response.status).toBe(200);",
      "});",
    ].join("\n"),
  },
  {
    label: "+ 提取Token",
    code: [
      "const json = ctx.response.json();",
      "const tok = json?.token || json?.data?.token;",
      "if (tok) {",
      '  ctx.env.set("token", tok);',
      '  console.log("已写入运行时变量 {{token}}");',
      "}",
    ].join("\n"),
  },
  {
    label: "+ 校验JWT",
    code: [
      'const tok = ctx.response.json()?.token;',
      'if (tok) {',
      '  const check = ctx.crypto.jwtVerify(tok, "my-jwt-secret");',
      '  ctx.test("JWT 有效", () => ctx.expect(check.valid).toBe(true));',
      "}",
    ].join("\n"),
  },
  {
    label: "+ 耗时<1s",
    code: [
      'ctx.test("响应耗时小于 1000ms", () => {',
      "  ctx.expect(ctx.response.durationMs).toBeLessThan(1000);",
      "});",
    ].join("\n"),
  },
];

function formatBytesCompact(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function statusBadgeTone(status: number, ok: boolean): "success" | "warning" | "destructive" | "neutral" {
  if (!ok && status === 0) return "destructive";
  if (status >= 200 && status < 300) return "success";
  if (status >= 300 && status < 400) return "neutral";
  if (status >= 400 && status < 500) return "warning";
  if (status >= 500) return "destructive";
  return "neutral";
}

function aggregateSseData(events: Array<{ data: string }>): string {
  return events
    .map((ev) => ev.data)
    .filter((d) => d && d !== "[DONE]")
    .join("\n");
}

function renderGanttWaterfall(timing: {
  dnsTcpMs: number;
  tlsMs: number;
  ttfbMs: number;
  downloadMs: number;
  totalMs: number;
}, dark: boolean) {
  const total = Math.max(1, timing.totalMs);
  const conn = Math.max(0, timing.dnsTcpMs);
  const tls = Math.max(0, timing.tlsMs);
  const wait = Math.max(0, timing.ttfbMs - conn - tls);
  const dl = Math.max(0, timing.downloadMs);

  const phases = [
    { label: "DNS / TCP", start: 0, dur: conn, color: "#007AFF" },
    { label: "TLS 握手", start: conn, dur: tls, color: "#AF52DE" },
    { label: "服务端处理 (TTFB)", start: conn + tls, dur: wait, color: "#34C759" },
    { label: "内容下载", start: conn + tls + wait, dur: dl, color: "#FF9F0A" },
  ];

  return (
    <View class="flex-col gap-2">
      {phases.map((p) => {
        const leftPct = Math.min(98, Math.round((p.start / total) * 100));
        const widthPct = p.dur > 0 ? Math.max(3, Math.min(100 - leftPct, Math.round((p.dur / total) * 100))) : 0;
        return (
          <View class="flex-row items-center gap-3">
            <Text class="w-[126px] text-[11.5px] text-[#5C5C62] dark:text-[#AEAEB2] shrink-0">
              {p.label}
            </Text>
            <View class="flex-1 h-[8px] rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden relative">
              {widthPct > 0 && (
                <View
                  class="h-full rounded-full absolute top-0"
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    backgroundColor: p.color,
                  }}
                />
              )}
            </View>
            <Text
              class="w-[56px] text-right text-[11.5px] font-medium shrink-0"
              style={{
                ...TABULAR_NUMS_STYLE,
                color: p.dur > 0 ? (dark ? "#F5F5F7" : "#1D1D1F") : "#8E8E93",
              }}
            >
              {p.dur > 0 ? `${p.dur} ms` : "—"}
            </Text>
          </View>
        );
      })}
      <View class="pt-1.5 border-t border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between">
        <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">总耗时</Text>
        <Text class="text-[12.5px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7]" style={TABULAR_NUMS_STYLE}>
          {timing.totalMs} ms
        </Text>
      </View>
    </View>
  );
}

export function ApiLabPage() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  let respEditorRef: EditorRef | null = null;

  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";
  const tab = () => activeApiTab();
  const draft = () => tab().draft;
  const resp = () => tab().response;
  const isWs = () => draft().method === "WS";

  keymap.bind({
    "mod+enter": () => {
      void sendActiveApiRequest();
    },
    "mod+s": () => {
      saveActiveTabToCollection();
    },
    "mod+t": () => {
      createNewApiTab();
    },
    "mod+w": () => {
      requestCloseApiTabs([activeApiTabId()], false);
    },
    "mod+shift+w": () => {
      closeAllApiTabs(false);
    },
    "mod+k": () => {
      apiCommandPaletteOpen.update((v) => !v);
    },
    "mod+f": () => {
      if (resp()) {
        respSearchOpen.set(true);
      }
    },
  });

  const urlPreview = () => {
    const raw = draft().url.trim();
    if (!raw.includes("{{")) return null;
    return interpolateTemplatePreview(raw, getEnvMap(), getGlobalsMap(), {
      secretKeys: getSecretVarKeySet(),
    });
  };

  const tabDisplayTitle = (tItem: ReturnType<typeof activeApiTab>): string => {
    const rawName = (tItem.draft.name || "").trim();
    const cleaned = rawName.replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\s+/i, "").trim();
    const base = cleaned || tItem.draft.url || "未命名请求";
    const dupCount = apiTabs().filter((x) => {
      const xn = (x.draft.name || "").replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\s+/i, "").trim() || x.draft.url;
      return xn === base;
    }).length;
    if (dupCount > 1 && tItem.savedId) {
      const saved = apiSavedRequests().find((r) => r.id === tItem.savedId);
      const fldPath = saved?.folderId ? getFolderBreadcrumbPath(saved.folderId) : "";
      if (fldPath) return `${base} · ${fldPath}`;
    }
    return base;
  };

  const activeFolderName = () => {
    const sid = tab().savedId;
    if (!sid) return null;
    const saved = apiSavedRequests().find((r) => r.id === sid);
    return saved?.folderId ? getFolderBreadcrumbPath(saved.folderId) || null : null;
  };

  const mergedAssertionOutcomes = () => {
    const r = resp();
    if (!r) return [];
    const dec = evaluateDeclarativeAssertions(draft().assertions, r);
    const js = r.assertions.map((a, idx) => ({
      id: `js_${idx}`,
      name: a.name,
      passed: a.passed,
      actualPreview: a.error ?? "通过",
      expectedPreview: "",
      error: a.error ?? undefined,
    }));
    return [...dec, ...js];
  };

  const reqTabItems = (): Array<{ id: ApiRequestTabId; label: string; count?: number }> => {
    const d = draft();
    const pCount =
      d.pathParams.filter((r) => r.enabled).length +
      d.params.filter((r) => r.enabled && r.key.trim()).length;
    const hCount = d.headers.filter((r) => r.enabled && r.key.trim()).length;
    const aCount =
      d.assertions.filter((r) => r.enabled).length +
      d.extractions.filter((r) => r.enabled && r.variableKey.trim()).length;
    const sCount = (d.preScript.trim() ? 1 : 0) + (d.postScript.trim() ? 1 : 0);
    return [
      { id: "params", label: "Params", count: pCount || undefined },
      { id: "body", label: "Body" },
      { id: "headers", label: "Headers", count: hCount || undefined },
      { id: "auth", label: "Auth" },
      { id: "assert", label: "断言", count: aCount || undefined },
      { id: "scripts", label: "脚本", count: sCount || undefined },
      { id: "docs", label: "文档" },
    ];
  };

  const respTabItems = (): Array<{
    id: ApiResponseTabId;
    label: string;
    ariaLabel?: string;
    count?: number;
  }> => {
    const r = resp();
    const hdrCount = r?.responseHeaders.length ?? 0;
    const ckCount = r?.responseCookies.length ?? 0;
    const testTotal = mergedAssertionOutcomes().length + (r?.consoleLogs.length ?? 0);
    return [
      { id: "body", label: t("apiRespTabBody") },
      { id: "headers", label: t("apiRespTabHeaders"), count: hdrCount || undefined },
      { id: "cookies", label: t("apiRespTabCookies"), count: ckCount || undefined },
      { id: "wire", label: "实际请求" },
      { id: "tests", label: "控制台", ariaLabel: t("apiRespTabTests"), count: testTotal || undefined },
      { id: "timing", label: t("apiRespTabTiming") },
    ];
  };

  const renderRequestBodyEditor = () => {
    const body = () => draft().body;
    return (
      <View class="flex-1 min-h-0 flex-col">
        <View class={`h-[32px] px-2.5 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0`}>
          <AppleSegmented<ApiBodyMode>
            size="sm"
            class="w-[336px] max-w-full shrink"
            value={body().mode}
            options={BODY_MODES}
            onChange={(mode) =>
              updateActiveDraft((prev) => ({
                ...prev,
                body: { ...prev.body, mode },
              }))
            }
          />
          {body().mode === "json" && (
            <UiButton
              size="xs"
              variant="secondary"
              icon="code"
              label="格式化"
              accessibilityLabel="格式化 JSON 请求体"
              class="shrink-0"
              onPress={formatActiveJsonBody}
            />
          )}
        </View>

        {body().mode === "none" ? (
          <View class="flex-1 items-center justify-center p-6">
            <Text class="text-[12px] text-[#8E8E93]">
              当前请求无 Body（GET / HEAD / DELETE 通常无需请求体）。
            </Text>
          </View>
        ) : body().mode === "urlencoded" || body().mode === "multipart" ? (
          <ApiKvGrid
            rows={() => draft().body.formRows}
            onChange={(formRows) =>
              updateActiveDraft((prev) => ({ ...prev, body: { ...prev.body, formRows } }))
            }
            keyPlaceholder="字段名"
            valuePlaceholder="字段值（支持 {{变量}}）"
          />
        ) : (
          <View class="flex-1 min-h-0 flex-col p-1.5">
            <ApiCodeEditor
              value={body().rawText}
              language={body().mode === "json" ? "json" : "text"}
              enableTemplateVars
              showStatusBar
              softWrap
              placeholder={
                body().mode === "json"
                  ? '{\n  // 支持在此写注释与 {{变量}} 补全/悬停预览\n  "name": "{{$uuid}}"\n}'
                  : "输入原始请求体文本（支持 {{变量}} 补全）…"
              }
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  body: { ...prev.body, rawText: value },
                }))
              }
              accessibilityLabel="请求体编辑器"
            />
          </View>
        )}
      </View>
    );
  };

  const renderRequestAuthEditor = () => {
    const auth = () => draft().auth;
    return (
      <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3">
        <View class="flex-row items-center gap-3">
          <Text class="w-[74px] text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2] shrink-0">
            认证类型
          </Text>
          <AppleSegmented<typeof draft extends () => infer D ? D extends { auth: { type: infer A } } ? A : never : never>
            size="sm"
            class="w-[340px]"
            value={auth().type}
            options={[
              { value: "none", label: "None" },
              { value: "bearer", label: "Bearer" },
              { value: "basic", label: "Basic" },
              { value: "apikey", label: "API Key" },
            ]}
            onChange={(type) =>
              updateActiveDraft((prev) => ({ ...prev, auth: { ...prev.auth, type } }))
            }
          />
        </View>

        {auth().type === "bearer" && (
          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">
              Bearer Token（自动注入 Authorization: Bearer ...，支持 {"{{token}}"}）
            </Text>
            <UiInput
              value={auth().bearerToken}
              placeholder="{{token}} 或 eyJhbGciOi..."
              onChange={(bearerToken) =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  auth: { ...prev.auth, bearerToken },
                }))
              }
            />
          </View>
        )}

        {auth().type === "basic" && (
          <View class="flex-row gap-2.5">
            <View class="flex-1 flex-col gap-1">
              <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">用户名</Text>
              <UiInput
                value={auth().basicUsername}
                placeholder="username"
                onChange={(basicUsername) =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    auth: { ...prev.auth, basicUsername },
                  }))
                }
              />
            </View>
            <View class="flex-1 flex-col gap-1">
              <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">密码</Text>
              <UiInput
                value={auth().basicPassword}
                placeholder="password"
                onChange={(basicPassword) =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    auth: { ...prev.auth, basicPassword },
                  }))
                }
              />
            </View>
          </View>
        )}

        {auth().type === "apikey" && (
          <View class="flex-col gap-2.5">
            <View class="flex-row gap-2.5">
              <View class="w-[180px] flex-col gap-1">
                <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">字段名</Text>
                <UiInput
                  value={auth().apiKeyName}
                  placeholder="X-API-Key"
                  onChange={(apiKeyName) =>
                    updateActiveDraft((prev) => ({
                      ...prev,
                      auth: { ...prev.auth, apiKeyName },
                    }))
                  }
                />
              </View>
              <View class="flex-1 flex-col gap-1">
                <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">字段值</Text>
                <UiInput
                  value={auth().apiKeyValue}
                  placeholder="{{api_key}}"
                  onChange={(apiKeyValue) =>
                    updateActiveDraft((prev) => ({
                      ...prev,
                      auth: { ...prev.auth, apiKeyValue },
                    }))
                  }
                />
              </View>
            </View>
            <View class="flex-row items-center gap-2">
              <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">注入位置：</Text>
              <AppleSelect
                value={auth().apiKeyIn}
                items={[
                  { value: "header", title: "Request Header" },
                  { value: "query", title: "Query Params" },
                ]}
                onChange={(val) =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    auth: { ...prev.auth, apiKeyIn: val === "query" ? "query" : "header" },
                  }))
                }
              />
            </View>
          </View>
        )}

        {auth().type === "none" && (
          <Text class="text-[12px] text-[#8E8E93]">
            未启用认证预设，可直接在 Headers 或脚本中设置鉴权头。
          </Text>
        )}
      </Scroll>
    );
  };

  const renderDeclarativeAssertionsAndExtractions = () => {
    const r = resp();
    const evalAst = r ? evaluateDeclarativeAssertions(draft().assertions, r) : [];
    const evalExt = r ? evaluateDeclarativeExtractions(draft().extractions, r) : [];

    return (
      <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-4">
        {/* Section 1: Declarative Assertions */}
        <View class="flex-col gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              声明式断言（无需编写 JS，收到响应后实时判定）
            </Text>
            <UiButton
              size="xs"
              variant="secondary"
              icon="plus"
              label="添加断言"
              accessibilityLabel="添加声明式断言"
              onPress={() =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  assertions: [
                    ...prev.assertions,
                    {
                      id: nextApiId("ast"),
                      enabled: true,
                      name: "状态码为 200",
                      target: "status",
                      expression: "",
                      op: "eq",
                      expected: "200",
                    },
                  ],
                }))
              }
            />
          </View>

          {draft().assertions.length === 0 ? (
            <View class={`rounded-[8px] px-3 py-2.5 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03]`}>
              <Text class="text-[11.5px] text-[#8E8E93]">
                暂无声明式断言；可在右侧 JSON Tree 中右键字段一键「+ 断言」，或点击右上角「添加断言」。
              </Text>
            </View>
          ) : (
            <View class={`rounded-[8px] border ${borderCls} overflow-hidden flex-col`}>
              {draft().assertions.map((rule, idx) => {
                const outcome = evalAst.find((x) => x.id === rule.id);
                return (
                  <View
                    class={`px-2 py-1.5 flex-row items-center gap-1.5 border-b ${borderCls} ${
                      !rule.enabled ? "opacity-45" : ""
                    }`}
                  >
                    <UiCheckbox
                      checked={rule.enabled}
                      accessibilityLabel={`启用断言 ${idx + 1}`}
                      onChange={(enabled) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          assertions: prev.assertions.map((a) =>
                            a.id === rule.id ? { ...a, enabled } : a,
                          ),
                        }))
                      }
                    />
                    <View class="w-[96px] shrink-0">
                      <AppleSelect
                        value={rule.target}
                        items={[
                          { value: "status", title: "Status" },
                          { value: "jsonpath", title: "JSONPath" },
                          { value: "header", title: "Header" },
                          { value: "body", title: "Body" },
                          { value: "durationMs", title: "耗时ms" },
                        ]}
                        onChange={(v) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            assertions: prev.assertions.map((a) =>
                              a.id === rule.id ? { ...a, target: v as ApiAssertionTarget } : a,
                            ),
                          }))
                        }
                      />
                    </View>
                    {(rule.target === "jsonpath" || rule.target === "header") && (
                      <View class="w-[120px] shrink-0">
                        <UiInput
                          compact
                          value={rule.expression}
                          placeholder={rule.target === "jsonpath" ? "$.data.id" : "Content-Type"}
                          onChange={(expression) =>
                            updateActiveDraft((prev) => ({
                              ...prev,
                              assertions: prev.assertions.map((a) =>
                                a.id === rule.id ? { ...a, expression } : a,
                              ),
                            }))
                          }
                        />
                      </View>
                    )}
                    <View class="w-[78px] shrink-0">
                      <AppleSelect
                        value={rule.op}
                        items={[
                          { value: "eq", title: "==" },
                          { value: "neq", title: "!=" },
                          { value: "contains", title: "包含" },
                          { value: "lt", title: "<" },
                          { value: "gt", title: ">" },
                          { value: "exists", title: "存在" },
                          { value: "notEmpty", title: "非空" },
                        ]}
                        onChange={(v) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            assertions: prev.assertions.map((a) =>
                              a.id === rule.id ? { ...a, op: v as ApiAssertionOp } : a,
                            ),
                          }))
                        }
                      />
                    </View>
                    {rule.op !== "exists" && rule.op !== "notEmpty" && (
                      <UiInput
                        compact
                        class="flex-1 min-w-0"
                        value={rule.expected}
                        placeholder="期望值…"
                        onChange={(expected) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            assertions: prev.assertions.map((a) =>
                              a.id === rule.id ? { ...a, expected } : a,
                            ),
                          }))
                        }
                      />
                    )}
                    {outcome && (
                      <UiBadge
                        label={outcome.passed ? "通过" : outcome.error ?? "失败"}
                        tone={outcome.passed ? "success" : "destructive"}
                      />
                    )}
                    <UiToolbarIconButton
                      icon="trash"
                      accessibilityLabel={`删除断言 ${idx + 1}`}
                      tooltip="删除"
                      onPress={() =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          assertions: prev.assertions.filter((a) => a.id !== rule.id),
                        }))
                      }
                    />
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* Section 2: Declarative Variable Extraction */}
        <View class="flex-col gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              声明式变量提取（自动写入会话级运行时变量，不修改静态环境）
            </Text>
            <UiButton
              size="xs"
              variant="secondary"
              icon="plus"
              label="添加提取"
              accessibilityLabel="添加声明式变量提取"
              onPress={() =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  extractions: [
                    ...prev.extractions,
                    {
                      id: nextApiId("ext"),
                      enabled: true,
                      variableKey: "token",
                      source: "jsonpath",
                      expression: "$.data.token",
                    },
                  ],
                }))
              }
            />
          </View>

          {draft().extractions.length === 0 ? (
            <View class={`rounded-[8px] px-3 py-2.5 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03]`}>
              <Text class="text-[11.5px] text-[#8E8E93]">
                暂无提取规则；提取的 Token 或 ID 可直接在后续接口中通过 {"{{token}}"} 引用。
              </Text>
            </View>
          ) : (
            <View class={`rounded-[8px] border ${borderCls} overflow-hidden flex-col`}>
              {draft().extractions.map((ext, idx) => {
                const preview = evalExt.find((x) => x.id === ext.id);
                return (
                  <View
                    class={`px-2 py-1.5 flex-row items-center gap-1.5 border-b ${borderCls} ${
                      !ext.enabled ? "opacity-45" : ""
                    }`}
                  >
                    <UiCheckbox
                      checked={ext.enabled}
                      accessibilityLabel={`启用提取 ${idx + 1}`}
                      onChange={(enabled) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.map((e) =>
                            e.id === ext.id ? { ...e, enabled } : e,
                          ),
                        }))
                      }
                    />
                    <UiInput
                      compact
                      class="w-[110px] shrink-0 font-mono"
                      value={ext.variableKey}
                      placeholder="变量名"
                      onChange={(variableKey) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.map((e) =>
                            e.id === ext.id ? { ...e, variableKey } : e,
                          ),
                        }))
                      }
                    />
                    <View class="w-[96px] shrink-0">
                      <AppleSelect
                        value={ext.source}
                        items={[
                          { value: "jsonpath", title: "JSONPath" },
                          { value: "header", title: "Header" },
                          { value: "cookie", title: "Cookie" },
                        ]}
                        onChange={(v) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            extractions: prev.extractions.map((e) =>
                              e.id === ext.id ? { ...e, source: v as ApiExtractSource } : e,
                            ),
                          }))
                        }
                      />
                    </View>
                    <UiInput
                      compact
                      class="flex-1 min-w-0 font-mono"
                      value={ext.expression}
                      placeholder={ext.source === "jsonpath" ? "$.data.service" : "X-Request-Id"}
                      onChange={(expression) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.map((e) =>
                            e.id === ext.id ? { ...e, expression } : e,
                          ),
                        }))
                      }
                    />
                    {preview && (
                      <UiBadge
                        label={preview.value !== null ? preview.value.slice(0, 18) : "未命中"}
                        tone={preview.value !== null ? "primary" : "warning"}
                      />
                    )}
                    <UiToolbarIconButton
                      icon="trash"
                      accessibilityLabel={`删除提取 ${idx + 1}`}
                      tooltip="删除"
                      onPress={() =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.filter((e) => e.id !== ext.id),
                        }))
                      }
                    />
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </Scroll>
    );
  };

  const renderRequestScriptsEditor = () => {
    const isPre = () => tab().scriptPhase === "pre";
    const snippets = () => (isPre() ? PRE_SNIPPETS : POST_SNIPPETS);
    const savedReq = () =>
      tab().savedId ? apiSavedRequests().find((r) => r.id === tab().savedId) : undefined;
    const inheritedInfo = () => getInheritedFolderScripts(savedReq()?.folderId);

    const appendSnippet = (code: string) => {
      updateActiveDraft((prev) => {
        const cur = isPre() ? prev.preScript : prev.postScript;
        const next = cur.trim() ? `${cur.trimEnd()}\n\n${code}` : code;
        return isPre() ? { ...prev, preScript: next } : { ...prev, postScript: next };
      });
    };

    const formatActiveScript = () => {
      updateActiveDraft((prev) => {
        const cur = isPre() ? prev.preScript : prev.postScript;
        const formatted = formatJsScript(cur);
        return isPre() ? { ...prev, preScript: formatted } : { ...prev, postScript: formatted };
      });
    };

    return (
      <View class="flex-1 min-h-0 flex-col overflow-hidden">
        <View class={`h-[34px] px-2.5 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0 overflow-hidden`}>
          <View class="flex-row items-center gap-1.5 min-w-0 shrink">
            <AppleSegmented<"pre" | "post">
              size="sm"
              class="w-[144px] shrink-0"
              value={tab().scriptPhase}
              options={[
                { value: "pre", label: "前置脚本" },
                { value: "post", label: "后置断言" },
              ]}
              onChange={(p) => setActiveTabScriptPhase(p)}
            />
            {inheritedInfo().folderNames.length > 0 && savedReq()?.folderId && (
              <View
                role="button"
                accessible
                accessibilityLabel="查看继承的目录公共脚本"
                onPress={() => openFolderScriptDialog(savedReq()!.folderId!, tab().scriptPhase)}
                class="px-1.5 py-0.5 rounded-[5px] bg-[#007AFF]/10 dark:bg-[#0A84FF]/18 shrink-0"
              >
                <Text class="text-[10px] font-medium text-[#007AFF] dark:text-[#64D2FF] whitespace-nowrap">
                  继承 {inheritedInfo().folderNames.length} 目录脚本
                </Text>
              </View>
            )}
          </View>

          <View class="flex-row items-center gap-1.5 shrink-0">
            <UiMenu
              align="end"
              placement="bottom"
              popupClass="min-w-[200px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="插入脚本代码模板"
                  class="h-[22px] px-2 rounded-[6px] bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] flex-row items-center gap-1"
                >
                  <Icon name="zap" size={11} color={dark() ? "#64D2FF" : "#007AFF"} />
                  <Text class="text-[11px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    代码模板
                  </Text>
                  <Icon name="chevronDown" size={10} color={dark() ? "#98989D" : "#5C5C62"} />
                </View>
              }
            >
              {snippets().map((sn) => (
                <UiMenuItem
                  label={sn.label}
                  icon="code"
                  onSelect={() => appendSnippet(sn.code)}
                />
              ))}
            </UiMenu>
            <UiButton
              size="xs"
              variant="secondary"
              icon="code"
              label="格式化"
              accessibilityLabel="格式化脚本代码"
              onPress={formatActiveScript}
            />
          </View>
        </View>

        <View class="flex-1 min-h-0 p-2 flex-col">
          {isPre() ? (
            <ApiCodeEditor
              value={draft().preScript}
              language="javascript"
              scriptScope="api-pre"
              softWrap
              showStatusBar
              placeholder="// 支持 async/await、await ctx.fetch(...)、ctx.crypto (AES/RSA/JWT/HMAC)、ctx.mock、ctx.env；输入 ctx. 触发补全"
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({ ...prev, preScript: value }))
              }
              accessibilityLabel="接口调试前置脚本编辑器"
            />
          ) : (
            <ApiCodeEditor
              value={draft().postScript}
              language="javascript"
              scriptScope="api-post"
              softWrap
              showStatusBar
              placeholder="// 支持 async/await、ctx.response.json()、ctx.env.set(...)、ctx.test(name, async () => ...)"
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({ ...prev, postScript: value }))
              }
              accessibilityLabel="接口调试后置断言编辑器"
            />
          )}
        </View>
      </View>
    );
  };

  const renderRequestDocsEditor = () => (
    <View class="flex-1 min-h-0 p-2.5 flex-col gap-1.5">
      <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
        接口文档备注（Markdown）
      </Text>
      <ApiCodeEditor
        value={draft().docs}
        language="markdown"
        softWrap
        placeholder={"# 接口说明\n\n记录业务背景、错误码约定或测试注意事项…"}
        onChange={({ value }) =>
          updateActiveDraft((prev) => ({ ...prev, docs: value }))
        }
        accessibilityLabel="接口文档备注编辑器"
      />
    </View>
  );

  const renderWebSocketConsole = () => {
    const view = () => tab().wsView;
    const frames = () => view()?.frames ?? [];
    return (
      <View class="flex-1 min-h-0 flex-col">
        <View class={`h-[34px] px-3 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0`}>
          <View class="flex-row items-center gap-2 min-w-0">
            <UiBadge
              label={view()?.connected ? "WS 已连接" : "未连接"}
              tone={view()?.connected ? "success" : "neutral"}
            />
            <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#AEAEB2] truncate">
              {view()?.message ?? "点击右上角「连接」发起 WebSocket 握手"}
            </Text>
          </View>
          <Text class="text-[11px] text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
            {frames().length} 帧
          </Text>
        </View>

        <View class={`p-2.5 border-b ${borderCls} flex-col gap-2 shrink-0`}>
          <View class="flex-row items-center justify-between gap-2">
            <AppleSegmented<"text" | "binary">
              size="sm"
              class="w-[172px]"
              value={apiWsComposeMode()}
              options={[
                { value: "text", label: "Text (JSON)" },
                { value: "binary", label: "Base64" },
              ]}
              onChange={(m) => apiWsComposeMode.set(m)}
            />
            <View class="flex-row items-center gap-1.5">
              <UiButton
                size="sm"
                variant="secondary"
                label="Ping"
                disabled={!view()?.connected}
                onPress={() => void sendActiveWsMessage("ping")}
              />
              <UiButton
                size="sm"
                variant="primary"
                icon="send"
                label="发送帧"
                disabled={!view()?.connected}
                onPress={() => void sendActiveWsMessage(apiWsComposeMode())}
              />
            </View>
          </View>

          <View class="h-[96px] flex-col">
            <ApiCodeEditor
              value={apiWsComposeText()}
              language="json"
              enableTemplateVars
              softWrap
              placeholder='{"type":"subscribe","channel":"ticker"}'
              onChange={({ value }) => apiWsComposeText.set(value)}
              accessibilityLabel="WebSocket 发送帧编辑器"
            />
          </View>
        </View>

        <Scroll class="flex-1 min-h-0" contentClass="p-2.5 flex-col gap-1.5">
          {frames().length === 0 ? (
            <View class="py-10 items-center justify-center">
              <Text class="text-[12px] text-[#8E8E93]">暂无 WebSocket 收发帧记录。</Text>
            </View>
          ) : (
            [...frames()].reverse().map((fr) => (
              <View class={`rounded-[8px] px-2.5 py-2 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03] flex-col gap-1`}>
                <View class="flex-row items-center justify-between">
                  <View class="flex-row items-center gap-1.5">
                    <UiBadge
                      label={fr.direction === "send" ? "↑ SEND" : "↓ RECV"}
                      tone={fr.direction === "send" ? "primary" : "success"}
                    />
                    <Text class="text-[11px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">
                      {fr.opcode.toUpperCase()}
                    </Text>
                  </View>
                  <Text class="text-[10.5px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
                    {formatBytesCompact(fr.length)}
                  </Text>
                </View>
                <Text class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {fr.preview}
                </Text>
              </View>
            ))
          )}
        </Scroll>
      </View>
    );
  };

  const renderHttpResponsePane = () => {
    const r = resp();
    if (!r) {
      return (
        <View class="flex-1 min-h-0 flex-col">
          <View class={`h-[34px] px-3 border-b ${borderCls} flex-row items-center justify-between shrink-0`}>
            <Text class="text-[12px] text-[#8E8E93]">请求尚未开始</Text>
            <UiToolbarIconButton
              icon="chevronRight"
              accessibilityLabel="折叠响应面板"
              tooltip="折叠响应面板"
              onPress={toggleActiveResponseCollapsed}
            />
          </View>
          <View class="flex-1 items-center justify-center p-8">
            <View class="flex-col items-center gap-2">
              <View class="w-[44px] h-[44px] rounded-full bg-black/[0.04] dark:bg-white/[0.06] items-center justify-center">
                <Icon name="send" size={18} color={dark() ? "#98989D" : "#5C5C62"} />
              </View>
              <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t("apiRespEmptyHint")}
              </Text>
              <Text class="text-[11.5px] text-[#8E8E93] text-center">
                支持 HTTP/1.1 · H2 · SSE · WebSocket · QuickJS 沙箱与声明式断言
              </Text>
            </View>
          </View>
        </View>
      );
    }

    const baseJsonText = () => {
      const mode = tab().respBodyMode;
      if (mode === "hex") return r.responseBody.hexPreview || "(空)";
      if (mode === "raw") return r.responseBody.text || "";
      return r.responseBody.prettyJson ?? r.responseBody.text ?? "";
    };

    const bodyText = () => {
      const filt = respFilterQuery().trim();
      if (filt && (tab().respBodyMode === "pretty" || tab().respBodyMode === "raw")) {
        const parsed = parseResponseJsonSafe(r);
        if (parsed.ok) {
          const hit = evalJsonPath(parsed.data, filt);
          return hit.matched
            ? JSON.stringify(hit.values.length === 1 ? hit.primary : hit.values, null, 2)
            : `// JSONPath ${filt} 未匹配到节点`;
        }
      }
      return baseJsonText();
    };

    const bodyLang = () => {
      if (tab().respBodyMode === "hex" || tab().respBodyMode === "raw") return "text";
      if (r.responseBody.prettyJson) return "json";
      const ct = (r.responseBody.contentType || "").toLowerCase();
      if (ct.includes("html") || ct.includes("xml") || ct.includes("svg")) return "xml";
      return "text";
    };

    const allAssertions = mergedAssertionOutcomes();
    const passCount = allAssertions.filter((a) => a.passed).length;
    const allPassed = allAssertions.length > 0 && passCount === allAssertions.length;
    const secrets = getSecretValuesList();
    const aiSse = r.sseEvents.length > 0 ? parseAiSseStream(r.sseEvents) : null;
    const hasImagePreview = Boolean(r.responseBody.imageDataUri);
    const hasHtmlPreview = (r.responseBody.contentType || "").toLowerCase().includes("html");
    const hasPreview = hasImagePreview || hasHtmlPreview;

    const bodyModes: Array<{ value: ApiResponseViewMode; label: string }> = hasPreview
      ? [
          { value: "pretty", label: "Pretty" },
          { value: "tree", label: "Tree" },
          { value: "raw", label: "Raw" },
          { value: "hex", label: "Hex" },
          { value: "preview", label: "预览" },
        ]
      : [
          { value: "pretty", label: "Pretty" },
          { value: "tree", label: "Tree" },
          { value: "raw", label: "Raw" },
          { value: "hex", label: "Hex" },
        ];

    return (
      <View class="flex-1 min-h-0 flex-col">
        {/* Response Row 1 (34px, aligns across split with Request Underline Tabs): Underline Tabs + Collapse */}
        <View class={`h-[34px] px-2.5 border-b ${borderCls} flex-row items-center justify-between gap-1 shrink-0`}>
          <View class="flex-row items-center gap-0.5 flex-1 min-w-0 overflow-hidden">
            {respTabItems().map((item) => {
              const active = () => activeApiResponseTab() === item.id;
              return (
                <View
                  role="tab"
                  accessible
                  accessibilityLabel={item.ariaLabel ?? item.label}
                  onPress={() => activeApiResponseTab.set(item.id)}
                  class="h-[34px] px-1.5 flex-col items-center justify-center relative shrink-0 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                >
                  <View class="flex-row items-center gap-0.5">
                    <Text
                      class={`text-[11.5px] whitespace-nowrap ${
                        active()
                          ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                          : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                      }`}
                    >
                      {item.label}
                    </Text>
                    {item.count !== undefined && (
                      <Text class="text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158] whitespace-nowrap">
                        ({item.count})
                      </Text>
                    )}
                  </View>
                  {active() && (
                    <View
                      class="h-[2px] left-1.5 right-1.5 bottom-0 absolute rounded-full"
                      style={{ backgroundColor: accent().solid }}
                    />
                  )}
                </View>
              );
            })}
          </View>
          <UiToolbarIconButton
            icon="chevronRight"
            accessibilityLabel="折叠响应面板"
            tooltip="折叠响应面板"
            onPress={toggleActiveResponseCollapsed}
          />
        </View>

        {/* Response Row 2 (30px): Status + Assertions Pill + Protocol/Timing + Capture Link & History */}
        <View class={`h-[30px] px-2.5 border-b ${borderCls} bg-black/[0.012] dark:bg-white/[0.018] flex-row items-center justify-between gap-1.5 shrink-0`}>
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            <View class="shrink-0">
              <UiBadge
                label={r.status > 0 ? `${r.status} ${r.statusText}` : r.statusText}
                tone={statusBadgeTone(r.status, r.ok)}
              />
            </View>
            {allAssertions.length > 0 && (
              <View
                role="button"
                accessible
                accessibilityLabel={`断言状态 ${passCount}/${allAssertions.length}`}
                onPress={() => activeApiRequestTab.set("assert")}
                class="shrink-0"
              >
                <UiBadge
                  label={`断言 ${passCount}/${allAssertions.length}`}
                  tone={allPassed ? "success" : "destructive"}
                />
              </View>
            )}
            {Boolean(r.protocol) && (
              <View class="shrink-0">
                <UiBadge label={r.protocol} tone="neutral" />
              </View>
            )}
            {r.redirectCount > 0 && (
              <View class="shrink-0">
                <UiBadge label={`${r.redirectCount} 重定向`} tone="neutral" />
              </View>
            )}
            <Text class="text-[11px] font-medium text-[#5C5C62] dark:text-[#98989D] whitespace-nowrap shrink-0" style={TABULAR_NUMS_STYLE}>
              {`${r.timing.totalMs} ms · ${formatBytesCompact(r.responseBody.sizeBytes)}`}
            </Text>
          </View>

          <View class="flex-row items-center gap-0.5 shrink-0">
            {r.captureFlowId !== null && r.captureFlowId !== undefined && (
              <UiToolbarIconButton
                icon="activity"
                accessibilityLabel="在抓包模式中查看此事务"
                tooltip={`在抓包模式中查看 #${r.captureFlowId}`}
                onPress={() => jumpToCaptureFlowFromApi(r.captureFlowId!)}
              />
            )}
            <UiMenu
              align="end"
              placement="bottom"
              popupClass="min-w-[210px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="本接口最近响应历史"
                  tooltip={<UiTooltip text={`本接口历史 (${tab().recentResponses.length})`} placement="bottom" />}
                  class="w-[24px] h-[24px] rounded-[6px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
                >
                  <Icon name="clock" size={13} color={dark() ? "#AEAEB2" : "#515156"} />
                </View>
              }
            >
              {tab().recentResponses.map((snap, idx) => (
                <UiMenuItem
                  label={`#${tab().recentResponses.length - idx} · ${snap.result.status || "ERR"} · ${snap.result.timing.totalMs}ms`}
                  checked={snap.result === r}
                  onSelect={() => restoreTabResponseSnapshot(snap.id)}
                />
              ))}
              {tab().recentResponses.length >= 2 && (
                <>
                  <UiMenuSeparator />
                  <UiMenuItem
                    label="对比两次响应差异 (Diff)…"
                    icon="code"
                    onSelect={() => openResponseDiffModal()}
                  />
                </>
              )}
            </UiMenu>
          </View>
        </View>

        {/* Dedicated Response Body View-Mode & Body-Actions Strip */}
        {activeApiResponseTab() === "body" && r.sseEvents.length === 0 && (
          <View class={`h-[32px] px-2 border-b ${borderCls} flex-row items-center justify-between gap-1.5 shrink-0`}>
            <AppleSegmented<ApiResponseViewMode>
              size="sm"
              class={hasPreview ? "w-[250px]" : "w-[206px]"}
              value={tab().respBodyMode}
              options={bodyModes}
              onChange={(m) => setActiveTabRespBodyMode(m)}
            />
            <View class="flex-row items-center gap-0.5 shrink-0">
              <UiToolbarIconButton
                icon="search"
                active={respSearchOpen()}
                accessibilityLabel="搜索响应体"
                tooltip="搜索响应 (Ctrl+F)"
                onPress={() => respSearchOpen.update((v) => !v)}
              />
              <UiToolbarIconButton
                icon="filter"
                active={respFilterOpen()}
                accessibilityLabel="JSONPath 过滤"
                tooltip="JSONPath 过滤"
                onPress={() => respFilterOpen.update((v) => !v)}
              />
              {(tab().respBodyMode === "pretty" || tab().respBodyMode === "raw") && (
                <UiToolbarIconButton
                  icon="wrapText"
                  active={respBodyWrap()}
                  accessibilityLabel="自动换行"
                  tooltip="自动换行"
                  onPress={() => respBodyWrap.update((w) => !w)}
                />
              )}
              <UiToolbarIconButton
                icon="copy"
                accessibilityLabel="复制响应体"
                tooltip="复制响应体"
                onPress={async () => {
                  await Clipboard.writeText(bodyText());
                  pushToast({ title: "已复制响应内容", tone: "info" });
                }}
              />
            </View>
          </View>
        )}

        {/* Optional Collapsible Search / JSONPath Filter Strip */}
        {(respSearchOpen() || respFilterOpen()) && activeApiResponseTab() === "body" && (
          <View class={`h-[34px] px-2.5 border-b ${borderCls} bg-black/[0.015] dark:bg-white/[0.02] flex-row items-center gap-2 shrink-0`}>
            {respSearchOpen() && (
              <View class="flex-1 min-w-0 flex-row items-center gap-1">
                <UiInput
                  compact
                  clearable
                  class="flex-1 min-w-0"
                  icon="search"
                  value={respSearchQuery()}
                  placeholder="在响应中查找文本…"
                  onChange={(q) => respSearchQuery.set(q)}
                />
                {Boolean(respSearchQuery().trim()) && (
                  <View class="flex-row items-center gap-0.5 px-1.5 h-[24px] rounded-[6px] bg-black/[0.04] dark:bg-white/[0.07] shrink-0">
                    <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#AEAEB2]" style={TABULAR_NUMS_STYLE}>
                      {respSearchResult().count > 0 && respSearchResult().current != null
                        ? `${respSearchResult().current! + 1}/${respSearchResult().count}`
                        : `0/${respSearchResult().count}`}
                    </Text>
                    <UiToolbarIconButton
                      icon="chevronUp"
                      accessibilityLabel="上一个匹配"
                      tooltip="上一个匹配"
                      onPress={() => respEditorRef?.run("findPrevious")}
                    />
                    <UiToolbarIconButton
                      icon="chevronDown"
                      accessibilityLabel="下一个匹配"
                      tooltip="下一个匹配"
                      onPress={() => respEditorRef?.run("findNext")}
                    />
                  </View>
                )}
              </View>
            )}
            {respFilterOpen() && (
              <UiInput
                compact
                clearable
                class="flex-1 min-w-0 font-mono"
                icon="filter"
                value={respFilterQuery()}
                placeholder="JSONPath / 节点过滤 (如 $.data.items[0])…"
                onChange={(q) => respFilterQuery.set(q)}
              />
            )}
          </View>
        )}

        {/* Response Body */}
        {activeApiResponseTab() === "body" && (
          <View class="flex-1 min-h-0 flex-col">
            {r.error && r.status === 0 ? (
              <View class="p-4 flex-col gap-2">
                <View class="rounded-[10px] p-3 bg-[#FF3B30]/10 border border-[#FF3B30]/25 flex-col gap-1">
                  <Text class="text-[12.5px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                    {r.phase === "pre_script_error" ? "前置脚本异常（已安全中止发包）" : "请求失败"}
                  </Text>
                  <Text class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {r.error}
                  </Text>
                </View>
              </View>
            ) : r.sseEvents.length > 0 ? (
              <View class="flex-1 min-h-0 flex-col">
                <View class={`h-[30px] px-2.5 border-b ${borderCls} flex-row items-center justify-between shrink-0`}>
                  <View class="flex-row items-center gap-2 min-w-0">
                    <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                      SSE ({r.sseEvents.length} 条)
                    </Text>
                    {aiSse?.isAiStream && aiSse.model && (
                      <UiBadge label={aiSse.model} tone="primary" />
                    )}
                    {aiSse?.isAiStream && aiSse.tokenSummary && (
                      <Text class="text-[10.5px] text-[#8E8E93]">{aiSse.tokenSummary}</Text>
                    )}
                  </View>
                  <AppleSegmented<"ai" | "events" | "raw">
                    size="sm"
                    class="w-[186px]"
                    value={aiSse?.isAiStream ? sseViewMode() : sseViewMode() === "ai" ? "events" : sseViewMode()}
                    options={
                      aiSse?.isAiStream
                        ? [
                            { value: "ai", label: "AI 视图" },
                            { value: "events", label: "事件流" },
                            { value: "raw", label: "原始" },
                          ]
                        : [
                            { value: "events", label: "逐条事件" },
                            { value: "raw", label: "聚合文本" },
                          ]
                    }
                    onChange={(v) => sseViewMode.set(v)}
                  />
                </View>

                {aiSse?.isAiStream && sseViewMode() === "ai" ? (
                  <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-2.5">
                    {aiSse.reasoning && (
                      <View class={`rounded-[8px] border ${borderCls} bg-black/[0.025] dark:bg-white/[0.035] overflow-hidden`}>
                        <View
                          role="button"
                          accessible
                          accessibilityLabel="展开或折叠 AI 思考过程"
                          onPress={() => aiReasoningOpen.update((v) => !v)}
                          class="px-2.5 py-1.5 flex-row items-center justify-between"
                        >
                          <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">
                            思考过程 ({aiSse.reasoning.length} 字符)
                          </Text>
                          <Icon
                            name={aiReasoningOpen() ? "chevronDown" : "chevronRight"}
                            size={12}
                            color={dark() ? "#98989D" : "#5C5C62"}
                          />
                        </View>
                        {aiReasoningOpen() && (
                          <View class={`px-2.5 pb-2 border-t ${borderCls} pt-1.5`}>
                            <Text class="text-[11.5px] font-mono text-[#5C5C62] dark:text-[#98989D]">
                              {aiSse.reasoning}
                            </Text>
                          </View>
                        )}
                      </View>
                    )}

                    {aiSse.toolCalls.length > 0 && (
                      <View class="flex-col gap-1.5">
                        {aiSse.toolCalls.map((tc) => (
                          <View class={`rounded-[8px] px-2.5 py-2 border ${borderCls} bg-[#007AFF]/8 flex-col gap-1`}>
                            <Text class="text-[11px] font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                              Tool Call · {tc.name || "function"}
                            </Text>
                            <Text class="text-[11px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                              {tc.args}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}

                    <View class="h-[260px] flex-col">
                      <ApiCodeEditor
                        value={aiSse.content || aggregateSseData(r.sseEvents)}
                        language="markdown"
                        readOnly
                        softWrap
                        accessibilityLabel="AI 流式生成正文"
                      />
                    </View>
                  </Scroll>
                ) : sseViewMode() === "raw" ? (
                  <View class="flex-1 min-h-0 p-2 flex-col">
                    <ApiCodeEditor
                      value={aggregateSseData(r.sseEvents)}
                      language="markdown"
                      readOnly
                      softWrap
                      accessibilityLabel="SSE 聚合输出"
                    />
                  </View>
                ) : (
                  <Scroll class="flex-1 min-h-0" contentClass="p-2 flex-col gap-1.5">
                    {r.sseEvents.map((ev) => (
                      <View class={`rounded-[8px] p-2 bg-black/[0.025] dark:bg-white/[0.04] border ${borderCls} flex-col gap-1`}>
                        <View class="flex-row items-center justify-between">
                          <Text class="text-[11px] font-semibold text-[#007AFF] dark:text-[#64D2FF]">
                            #{ev.seq} {ev.event || "message"}
                          </Text>
                          {ev.id && (
                            <Text class="text-[10.5px] text-[#8E8E93]">id: {ev.id}</Text>
                          )}
                        </View>
                        <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                          {ev.data}
                        </Text>
                      </View>
                    ))}
                  </Scroll>
                )}
              </View>
            ) : tab().respBodyMode === "tree" ? (
              <ApiJsonTree
                rawJson={r.responseBody.prettyJson ?? r.responseBody.text ?? ""}
                filterText={respFilterQuery()}
              />
            ) : tab().respBodyMode === "preview" && hasImagePreview ? (
              <Scroll class="flex-1 min-h-0" contentClass="p-4 items-center justify-center flex-col gap-2">
                <Image
                  src={r.responseBody.imageDataUri!}
                  style={{ width: "100%", height: 320, objectFit: "contain" }}
                />
                <Text class="text-[11px] text-[#8E8E93]">
                  {r.responseBody.contentType} · {r.responseBody.imageWidth ?? "?"} × {r.responseBody.imageHeight ?? "?"}
                </Text>
              </Scroll>
            ) : (
              <ApiCodeEditor
                ref={(ref) => {
                  respEditorRef = ref;
                }}
                value={bodyText()}
                language={bodyLang()}
                readOnly
                softWrap={respBodyWrap()}
                externalSearch={respSearchQuery().trim() ? { query: respSearchQuery().trim() } : null}
                onExternalSearchChange={(result) => respSearchResult.set(result)}
                accessibilityLabel="API 响应体代码视图"
              />
            )}
          </View>
        )}

        {/* Response Headers */}
        {activeApiResponseTab() === "headers" && (
          <Scroll class="flex-1 min-h-0" contentClass="flex-col">
            {r.responseHeaders.map((h, idx) => (
              <View
                class={`px-3 py-1.5 flex-row items-start gap-3 border-b ${borderCls} ${
                  idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
                }`}
              >
                <Text class="w-[170px] shrink-0 text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {h.name}
                </Text>
                <Text class="flex-1 min-w-0 text-[12px] font-mono text-[#5C5C62] dark:text-[#AEAEB2]">
                  {h.value}
                </Text>
              </View>
            ))}
          </Scroll>
        )}

        {/* Response Cookies */}
        {activeApiResponseTab() === "cookies" && (
          <Scroll class="flex-1 min-h-0" contentClass="flex-col">
            {r.responseCookies.length === 0 ? (
              <View class="py-10 items-center justify-center">
                <Text class="text-[12px] text-[#8E8E93]">本次响应未返回 Set-Cookie。</Text>
              </View>
            ) : (
              r.responseCookies.map((c, idx) => (
                <View
                  class={`px-3 py-1.5 flex-row items-start gap-3 border-b ${borderCls} ${
                    idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
                  }`}
                >
                  <Text class="w-[150px] shrink-0 text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {c.name}
                  </Text>
                  <Text class="flex-1 min-w-0 text-[12px] font-mono text-[#5C5C62] dark:text-[#AEAEB2]">
                    {c.value}
                  </Text>
                </View>
              ))
            )}
          </Scroll>
        )}

        {/* Actual Wire / Sent Request Inspector */}
        {activeApiResponseTab() === "wire" && (
          <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-3">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                实际发出报文（已合并变量、Auth、Cookie 与前置脚本修改）
              </Text>
              <View class="flex-row items-center gap-1.5 shrink-0">
                <UiToolbarIconButton
                  icon={wireShowSecrets() ? "unlock" : "lock"}
                  active={wireShowSecrets()}
                  accessibilityLabel={wireShowSecrets() ? "隐藏敏感请求头" : "显示敏感请求头"}
                  tooltip={wireShowSecrets() ? "已显示明文，点击遮罩" : "已遮罩密钥，点击显隐"}
                  onPress={() => wireShowSecrets.update((v) => !v)}
                />
                <UiButton
                  size="xs"
                  variant="secondary"
                  icon="copy"
                  label="复制为 cURL"
                  onPress={() => void copyActiveAsCurl()}
                />
              </View>
            </View>

            <View class={`rounded-[8px] p-2.5 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03] flex-col gap-1`}>
              <Text class="text-[12px] font-mono font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {r.requestMethodSent || draft().method}{" "}
                {wireShowSecrets() ? r.finalUrl : maskSecretText(r.finalUrl, secrets)}
              </Text>
              <View class="flex-row items-center gap-3 pt-0.5">
                {Boolean(r.remoteAddr) && (
                  <Text class="text-[11px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
                    远端: {r.remoteAddr}
                  </Text>
                )}
                {Boolean(r.tlsCipher) && (
                  <Text class="text-[11px] text-[#8E8E93]">
                    TLS: {r.tlsCipher}
                  </Text>
                )}
              </View>
            </View>

            <View class={`rounded-[8px] border ${borderCls} overflow-hidden flex-col`}>
              <View class={`px-2.5 py-1.5 border-b ${borderCls} bg-black/[0.025] dark:bg-white/[0.035]`}>
                <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#AEAEB2]">
                  请求头 ({r.requestHeadersSent.length})
                </Text>
              </View>
              {r.requestHeadersSent.map((h, idx) => {
                const isSecret = isSensitiveHeaderName(h.name);
                const shownVal =
                  wireShowSecrets() || !isSecret
                    ? wireShowSecrets()
                      ? h.value
                      : maskSecretText(h.value, secrets)
                    : "••••••";
                return (
                  <View
                    class={`px-2.5 py-1.5 flex-row items-start gap-3 border-b ${borderCls} ${
                      idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
                    }`}
                  >
                    <Text class="w-[155px] shrink-0 text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {h.name}
                    </Text>
                    <Text class="flex-1 min-w-0 text-[11.5px] font-mono text-[#5C5C62] dark:text-[#AEAEB2]">
                      {shownVal}
                    </Text>
                  </View>
                );
              })}
            </View>

            {Boolean(r.requestBodySent) && (
              <View class="flex-col gap-1">
                <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#AEAEB2]">
                  实际发送请求体
                </Text>
                <View class="h-[150px] flex-col">
                  <ApiCodeEditor
                    value={wireShowSecrets() ? r.requestBodySent : maskSecretText(r.requestBodySent, secrets)}
                    language={r.requestBodySent.trim().startsWith("{") ? "json" : "text"}
                    readOnly
                    softWrap
                    accessibilityLabel="实际发送请求体视图"
                  />
                </View>
              </View>
            )}
          </Scroll>
        )}

        {/* Unified Assertions (Declarative + Script) & Console */}
        {activeApiResponseTab() === "tests" && (
          <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-2.5">
            {Boolean(r.error) && (
              <View class="rounded-[9px] p-2.5 bg-[#FF3B30]/10 border border-[#FF3B30]/25 flex-col gap-1">
                <Text class="text-[12px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                  脚本 / 请求执行异常
                </Text>
                <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {r.error}
                </Text>
              </View>
            )}

            {allAssertions.length > 0 && (
              <View class="flex-col gap-1.5">
                <Text class="text-[11.5px] font-semibold text-[#5C5C62] dark:text-[#AEAEB2]">
                  断言结果（{passCount}/{allAssertions.length} 通过）
                </Text>
                {allAssertions.map((a) => (
                  <View
                    class={`rounded-[8px] px-2.5 py-2 border flex-col gap-1 ${
                      a.passed
                        ? "bg-[#34C759]/8 border-[#34C759]/25"
                        : "bg-[#FF3B30]/10 border-[#FF3B30]/25"
                    }`}
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {a.name}
                      </Text>
                      <UiBadge label={a.passed ? "PASS" : "FAIL"} tone={a.passed ? "success" : "destructive"} />
                    </View>
                    {a.error && (
                      <Text class="text-[11px] font-mono text-[#FF3B30] dark:text-[#FF453A]">
                        {a.error}
                      </Text>
                    )}
                  </View>
                ))}
              </View>
            )}

            {r.consoleLogs.length > 0 && (
              <View class="flex-col gap-1.5">
                <Text class="text-[11.5px] font-semibold text-[#5C5C62] dark:text-[#AEAEB2]">
                  脚本控制台输出 (Console)
                </Text>
                <View class={`rounded-[8px] p-2 bg-black/[0.03] dark:bg-white/[0.04] border ${borderCls} flex-col gap-1`}>
                  {r.consoleLogs.map((log) => (
                    <View class="flex-row items-start gap-2">
                      <Text class="text-[10.5px] font-mono text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                        +{log.elapsedMs}ms
                      </Text>
                      <Text
                        class={`text-[10.5px] font-mono font-semibold shrink-0 ${
                          log.level === "error"
                            ? "text-[#FF3B30]"
                            : log.level === "warn"
                              ? "text-[#C96400]"
                              : "text-[#007AFF] dark:text-[#64D2FF]"
                        }`}
                      >
                        {log.level}
                      </Text>
                      <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 min-w-0">
                        {maskSecretText(log.message, secrets)}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {!r.error && allAssertions.length === 0 && r.consoleLogs.length === 0 && (
              <View class="py-10 items-center justify-center">
                <Text class="text-[12px] text-[#8E8E93]">
                  未配置断言规则或脚本，且无 console.log 输出。
                </Text>
              </View>
            )}
          </Scroll>
        )}

        {/* Connection Metadata & Gantt Waterfall Timing */}
        {activeApiResponseTab() === "timing" && (
          <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-4">
            <View class={`rounded-[9px] p-3 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03] flex-col gap-1.5`}>
              <View class="flex-row items-center gap-2">
                <Text class="w-[72px] text-[11px] text-[#8E8E93] shrink-0">最终 URL</Text>
                <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 min-w-0">
                  {maskSecretText(r.finalUrl, secrets)}
                </Text>
              </View>
              <View class="flex-row items-center gap-4">
                <Text class="text-[11px] text-[#8E8E93]">
                  协议: {r.protocol || "HTTP/1.1"}
                </Text>
                {Boolean(r.remoteAddr) && (
                  <Text class="text-[11px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
                    远端: {r.remoteAddr}
                  </Text>
                )}
                {Boolean(r.tlsCipher) && (
                  <Text class="text-[11px] text-[#8E8E93]">TLS: {r.tlsCipher}</Text>
                )}
              </View>
            </View>

            <View class={`rounded-[9px] p-3 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03]`}>
              {renderGanttWaterfall(r.timing, dark())}
            </View>
          </Scroll>
        )}
      </View>
    );
  };

  return (
    <View class={`flex-1 min-h-0 flex-col border-t ${borderCls}`}>
      {/* Row 1: Calm Edge-to-Edge IDE Tab Strip + Quick Utility Toolbar */}
      <View class={`h-[34px] pl-2 pr-2.5 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0`}>
        <View class="flex-1 min-w-0 flex-row items-center gap-0.5 h-full">
          <Scroll horizontal class="flex-1 min-w-0 h-full" contentClass="flex-row items-center h-full">
            {apiTabs().map((tItem, tabIdx) => {
              const selected = () => tItem.tabId === activeApiTabId();
              return (
                <UiContextMenu
                  trigger={
                    <View
                      class={`h-full w-[184px] max-w-[184px] pl-2.5 pr-1.5 flex-row items-center gap-1 border-r ${borderCls} relative transition-colors shrink-0 overflow-hidden ${
                        selected()
                          ? "bg-white/75 dark:bg-[#1E1E22]"
                          : "bg-black/[0.015] dark:bg-white/[0.02] opacity-80 hover:opacity-100 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                      }`}
                    >
                      {selected() && (
                        <View
                          class="h-[2px] left-0 right-0 top-0 absolute"
                          style={{ backgroundColor: accent().solid }}
                        />
                      )}
                      <View
                        role="tab"
                        accessible
                        accessibilityLabel={tItem.draft.name}
                        onPress={() => activeApiTabId.set(tItem.tabId)}
                        class="flex-1 min-w-0 flex-row items-center gap-1.5 overflow-hidden"
                      >
                        <Text
                          class="w-[30px] text-[10px] font-bold shrink-0"
                          style={{ color: apiMethodColor(tItem.draft.method, dark()) }}
                        >
                          {tItem.draft.method}
                        </Text>
                        <Text
                          class={`text-[11.5px] truncate flex-1 min-w-0 ${
                            selected()
                              ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                              : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                          }`}
                        >
                          {tabDisplayTitle(tItem)}
                        </Text>
                        {tItem.dirty && (
                          <View class="w-[5px] h-[5px] rounded-full bg-[#FF9500] shrink-0" />
                        )}
                      </View>
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`关闭标签 ${tItem.draft.name}`}
                        onPress={() => requestCloseApiTabs([tItem.tabId], false)}
                        class="w-[16px] h-[16px] rounded-[4px] items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12] shrink-0"
                      >
                        <Icon name="x" size={10} color={dark() ? "#8E8E93" : "#5C5C62"} />
                      </View>
                    </View>
                  }
                >
                  <UiMenuItem
                    label="复制新建"
                    icon="plus"
                    onSelect={() => duplicateApiTab(tItem.tabId)}
                  />
                  <UiMenuItem
                    label="复制 cURL"
                    icon="copy"
                    onSelect={() => void copyTabAsCurl(tItem.tabId)}
                  />
                  <UiMenuSeparator />
                  <UiMenuItem
                    label="保存"
                    icon="save"
                    onSelect={() => saveTabToCollection(tItem.tabId)}
                  />
                  <UiMenuItem
                    label="另存为"
                    icon="folder"
                    disabled={!tItem.savedId}
                    onSelect={() => openSaveAsDialogForTab(tItem.tabId)}
                  />
                  <UiMenuSeparator />
                  <UiMenuItem
                    label="关闭"
                    shortcut="Ctrl+W"
                    onSelect={() => requestCloseApiTabs([tItem.tabId], false)}
                  />
                  <UiMenuItem
                    label="强制关闭"
                    onSelect={() => requestCloseApiTabs([tItem.tabId], true)}
                  />
                  <UiMenuSeparator />
                  <UiMenuItem
                    label="关闭其他"
                    disabled={apiTabs().length <= 1}
                    onSelect={() => closeOtherApiTabs(tItem.tabId, false)}
                  />
                  <UiMenuItem
                    label="强制关闭其他"
                    disabled={apiTabs().length <= 1}
                    onSelect={() => closeOtherApiTabs(tItem.tabId, true)}
                  />
                  <UiMenuItem
                    label="关闭右侧"
                    disabled={tabIdx >= apiTabs().length - 1}
                    onSelect={() => closeRightApiTabs(tItem.tabId, false)}
                  />
                  <UiMenuItem
                    label="强制关闭右侧"
                    disabled={tabIdx >= apiTabs().length - 1}
                    onSelect={() => closeRightApiTabs(tItem.tabId, true)}
                  />
                  <UiMenuItem
                    label="关闭所有"
                    shortcut="Ctrl+Shift+W"
                    onSelect={() => closeAllApiTabs(false)}
                  />
                  <UiMenuItem
                    label="强制关闭所有"
                    onSelect={() => closeAllApiTabs(true)}
                  />
                </UiContextMenu>
              );
            })}
          </Scroll>

          <UiToolbarIconButton
            testID="api-new-tab-btn"
            icon="plus"
            accessibilityLabel="新建请求标签页"
            tooltip="新建 HTTP 标签页 (Ctrl+T)"
            onPress={() => createNewApiTab()}
          />
          <UiMenu
            align="start"
            placement="bottom"
            popupClass="min-w-[180px]"
            trigger={
              <View
                role="button"
                accessible
                accessibilityLabel="更多新建标签选项"
                class="w-[18px] h-[24px] rounded-[4px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
              >
                <Icon name="chevronDown" size={10.5} color={dark() ? "#98989D" : "#5C5C62"} />
              </View>
            }
          >
            <UiMenuItem
              label="新建 HTTP 请求"
              icon="send"
              shortcut="Ctrl+T"
              onSelect={() => createNewApiTab()}
            />
            <UiMenuItem
              label="新建 WebSocket 会话"
              icon="zap"
              onSelect={() =>
                createNewApiTab({
                  method: "WS",
                  name: "WebSocket 会话",
                  url: "wss://echo.websocket.events",
                })
              }
            />
            <UiMenuSeparator />
            <UiMenuItem
              label="从剪贴板导入 cURL"
              icon="download"
              onSelect={async () => {
                const clip = (await Clipboard.readText()) ?? "";
                if (!clip.trim()) {
                  openApiImportDialog("curl");
                } else {
                  updateActiveUrlWithParamSync(clip);
                }
              }}
            />
          </UiMenu>
        </View>

        <View class="flex-row items-center gap-0.5 shrink-0">
          <UiToolbarIconButton
            testID="api-palette-btn"
            icon="search"
            accessibilityLabel="命令面板"
            tooltip="快速搜索与命令面板 (Ctrl+K)"
            onPress={() => apiCommandPaletteOpen.set(true)}
          />
          <UiToolbarIconButton
            testID="api-import-btn"
            icon="download"
            accessibilityLabel="导入接口"
            tooltip="导入 cURL / OpenAPI / Postman"
            onPress={() => openApiImportDialog("curl")}
          />
          <UiToolbarIconButton
            testID="api-env-btn"
            icon="globe"
            accessibilityLabel="环境变量与 Cookie"
            tooltip="环境变量、矩阵与 Cookie"
            onPress={() => {
              apiEnvDialogSection.set("env");
              apiEnvDialogOpen.set(true);
            }}
          />
          <UiToolbarIconButton
            testID="api-codegen-btn"
            icon="code"
            accessibilityLabel="生成请求代码"
            tooltip="生成 cURL / Fetch / Python / Rust 代码"
            onPress={() => apiCodeGenDialogOpen.set(true)}
          />
          <UiMenu
            align="end"
            placement="bottom"
            popupClass="min-w-[172px]"
            trigger={
              <View
                testID="api-split-axis-btn"
                role="button"
                accessible
                accessibilityLabel="分栏方向与比例设置"
                tooltip={<UiTooltip text="分栏布局与比例" placement="bottom" />}
                class="w-[26px] h-[26px] rounded-[6px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
              >
                <Icon
                  name={apiSplitAxis() === "horizontal" ? "rows" : "columns"}
                  size={13.5}
                  color={dark() ? "#AEAEB2" : "#515156"}
                />
              </View>
            }
          >
            <UiMenuItem
              label="左右分栏"
              icon="rows"
              checked={apiSplitAxis() === "horizontal"}
              onSelect={() => updateApiUiPrefs({ splitAxis: "horizontal" })}
            />
            <UiMenuItem
              label="上下分栏"
              icon="columns"
              checked={apiSplitAxis() === "vertical"}
              onSelect={() => updateApiUiPrefs({ splitAxis: "vertical" })}
            />
            <UiMenuSeparator />
            <UiMenuItem
              label="请求区 40%"
              onSelect={() => updateApiUiPrefs({ requestPaneSize: 380 })}
            />
            <UiMenuItem
              label="均衡 50%"
              onSelect={() => updateApiUiPrefs({ requestPaneSize: null })}
            />
            <UiMenuItem
              label="请求区 65%"
              onSelect={() => updateApiUiPrefs({ requestPaneSize: 660 })}
            />
            <UiMenuSeparator />
            <UiMenuItem
              label={tab().responseCollapsed ? "展开响应面板" : "折叠响应面板"}
              onSelect={toggleActiveResponseCollapsed}
            />
          </UiMenu>
        </View>
      </View>

      {/* Row 2 (Full-Width Above Split, Reqable style): Editable Title + Unified Hero URL Omnibox + Standalone Send */}
      <View class={`border-b ${borderCls} bg-black/[0.01] dark:bg-white/[0.015] flex-col shrink-0`}>
        {/* Sub-row A: Folder chip + Inline Request Title + Compact Save Icon + Overflow Menu */}
        <View class={`h-[32px] px-3 border-b ${borderCls} flex-row items-center justify-between gap-2`}>
          <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
            {activeFolderName() && (
              <View class="flex-row items-center gap-1 px-1.5 py-0.5 rounded-[4px] bg-black/[0.04] dark:bg-white/[0.06] shrink-0">
                <Icon name="folder" size={11} color={dark() ? "#98989D" : "#5C5C62"} />
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] shrink-0">
                  {activeFolderName()}
                </Text>
              </View>
            )}
            <GridCellInput
              value={draft().name}
              placeholder="未命名接口（点击输入标题）"
              accessibilityLabel="请求名称"
              onChange={(name) => updateActiveDraft((prev) => ({ ...prev, name }))}
            />
          </View>

          <View class="flex-row items-center gap-0.5 shrink-0">
            <UiToolbarIconButton
              testID="api-save-btn"
              icon="save"
              active={tab().dirty}
              tone={tab().dirty ? "accent" : undefined}
              accessibilityLabel="保存请求"
              tooltip={tab().dirty ? "保存修改 (Ctrl+S)" : "保存请求 (Ctrl+S)"}
              onPress={saveActiveTabToCollection}
            />
            <UiMenu
              align="end"
              placement="bottom"
              popupClass="min-w-[220px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="更多接口与超时设置"
                  tooltip={<UiTooltip text="更多操作与请求选项" placement="bottom" />}
                  class="w-[24px] h-[24px] rounded-[5px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09] shrink-0"
                >
                  <Icon name="moreHorizontal" size={13} color={dark() ? "#AEAEB2" : "#515156"} />
                </View>
              }
            >
              <UiMenuItem label="另存到集合…" icon="folder" onSelect={openSaveDialogForActiveTab} />
              <UiMenuItem label="复制标签页" icon="plus" onSelect={() => duplicateApiTab(tab().tabId)} />
              <UiMenuSeparator />
              <UiMenuItem
                label={`超时限制：${draft().options.timeoutMs / 1000}s（点击切换）`}
                icon="clock"
                onSelect={() =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    options: {
                      ...prev.options,
                      timeoutMs: prev.options.timeoutMs >= 30_000 ? 10_000 : 30_000,
                    },
                  }))
                }
              />
              <UiMenuItem
                label="自动跟随重定向 (3xx)"
                checked={draft().options.followRedirects}
                onSelect={() =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    options: {
                      ...prev.options,
                      followRedirects: !prev.options.followRedirects,
                    },
                  }))
                }
              />
              <UiMenuItem
                label="验证 HTTPS 服务端证书"
                checked={draft().options.verifyTls}
                onSelect={() =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    options: {
                      ...prev.options,
                      verifyTls: !prev.options.verifyTls,
                    },
                  }))
                }
              />
              <UiMenuSeparator />
              <UiMenuItem label="复制为 cURL" icon="copy" onSelect={() => void copyActiveAsCurl()} />
              <UiMenuItem label="生成请求代码…" icon="code" onSelect={() => apiCodeGenDialogOpen.set(true)} />
              <UiMenuItem
                label="对此域名注入弱网"
                icon="filter"
                onSelect={() => shapeHostFromApiLab(draft().url)}
              />
            </UiMenu>
          </View>
        </View>

        {/* Sub-row B: Full-Width Method + URL + Capture-Sync Toggle Capsule + Standalone Send CTA */}
        <View class="px-3 py-1.5 flex-row items-center gap-2">
          <View class="flex-1 min-w-0 h-[36px] rounded-[8px] border border-black/[0.11] dark:border-white/[0.13] bg-white/90 dark:bg-[#1A1A1D] flex-row items-center px-1.5 gap-1 focus-within:border-[#007AFF] dark:focus-within:border-[#0A84FF]">
            <UiMenu
              align="start"
              placement="bottom"
              popupClass="min-w-[116px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="选择请求方法"
                  class="h-[26px] px-1.5 rounded-[6px] flex-row items-center gap-1 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] shrink-0"
                >
                  <Text
                    class="text-[12px] font-bold"
                    style={{ color: apiMethodColor(draft().method, dark()) }}
                  >
                    {draft().method}
                  </Text>
                  <Icon name="chevronDown" size={11} color={dark() ? "#98989D" : "#5C5C62"} />
                </View>
              }
            >
              {METHODS.map((m) => (
                <UiMenuItem
                  label={m}
                  checked={draft().method === m}
                  onSelect={() => updateActiveDraft((prev) => ({ ...prev, method: m }))}
                />
              ))}
            </UiMenu>

            <View class="w-[1px] h-[16px] bg-black/[0.10] dark:bg-white/[0.12] shrink-0" />

            <GridCellInput
              testID="api-url-input"
              value={draft().url}
              mono
              placeholder={t("apiUrlPlaceholder")}
              accessibilityLabel={t("apiUrlPlaceholder")}
              onChange={(nextUrl) => updateActiveUrlWithParamSync(nextUrl)}
            />

            <UiToolbarIconButton
              icon="activity"
              active={apiRecordToCapture()}
              tone={apiRecordToCapture() ? "accent" : undefined}
              accessibilityLabel="接口请求同步到抓包流"
              tooltip={apiRecordToCapture() ? "已开启：发包同步记入抓包流" : "已关闭：不记入抓包流"}
              onPress={() => updateApiUiPrefs({ recordToCapture: !apiRecordToCapture() })}
            />
          </View>

          {isWs() ? (
            <UiButton
              testID="api-ws-connect-btn"
              size="md"
              class="h-[36px] px-4 shrink-0"
              variant={tab().wsView?.connected ? "destructive" : "primary"}
              icon={tab().wsView?.connected ? "square" : "play"}
              disabled={tab().sending}
              label={
                tab().sending
                  ? "连接中…"
                  : tab().wsView?.connected
                    ? t("apiWsDisconnectBtn")
                    : t("apiWsConnectBtn")
              }
              accessibilityLabel={tab().wsView?.connected ? t("apiWsDisconnectBtn") : t("apiWsConnectBtn")}
              onPress={() => void toggleActiveWsConnection()}
            />
          ) : tab().sending ? (
            <UiButton
              testID="api-cancel-btn"
              size="md"
              class="h-[36px] px-4 shrink-0"
              variant="destructive"
              icon="x"
              label={t("apiCancelBtn")}
              onPress={cancelActiveApiRequest}
            />
          ) : (
            <UiButton
              testID="api-send-btn"
              size="md"
              class="h-[36px] px-4 shrink-0"
              variant="primary"
              icon="send"
              label={t("apiSendBtn")}
              accessibilityLabel="发送请求"
              onPress={() => void sendActiveApiRequest()}
            />
          )}
        </View>

        {urlPreview() && (
          <View
            role="button"
            accessible
            accessibilityLabel="查看或修改环境变量解析"
            onPress={() => {
              apiEnvDialogSection.set("env");
              apiEnvDialogOpen.set(true);
            }}
            class="mx-3 mb-1.5 px-2.5 py-0.5 rounded-[6px] bg-black/[0.025] dark:bg-white/[0.035] flex-row items-center justify-between gap-2"
          >
            <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#98989D] truncate flex-1 min-w-0">
              {urlPreview()!.resolved}
            </Text>
            {urlPreview()!.unresolved.length > 0 && (
              <UiBadge
                label={`未定义变量: ${urlPreview()!.unresolved.join(", ")}`}
                tone="warning"
              />
            )}
          </View>
        )}
      </View>

      {/* Split Request & Response Workbench Starting Below URL Bar */}
      <View class="flex-1 min-h-0">
        {[apiSplitAxis()].map((axis) => (
          <UiSplitPaneGroup
            hairline
            axis={axis}
            class="flex-1 min-h-0"
            onResize={({ sizes }) => {
              if (typeof sizes[0] === "number" && Number.isFinite(sizes[0])) {
                updateApiUiPrefs({ requestPaneSize: Math.round(sizes[0]) });
              }
            }}
          >
            <UiSplitPane
              size={tab().responseCollapsed ? undefined : (apiRequestPaneSize() ?? undefined)}
              minSize={220}
              class="flex-col min-w-0 min-h-0 overflow-hidden"
            >
            {/* Request Underline Sub-Tabs (Aligned 34px across divider with Response Sub-Tabs) */}
            <Scroll
              horizontal
              class={`h-[34px] border-b ${borderCls} shrink-0`}
              contentClass="px-2.5 flex-row items-center gap-0.5"
            >
              {reqTabItems().map((item) => {
                const active = () => activeApiRequestTab() === item.id;
                return (
                  <View
                    role="tab"
                    accessible
                    accessibilityLabel={`请求 ${item.label}`}
                    onPress={() => activeApiRequestTab.set(item.id)}
                    class="h-[34px] px-2.5 flex-col items-center justify-center relative shrink-0 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                  >
                    <View class="flex-row items-center gap-0.5">
                      <Text
                        class={`text-[11.5px] ${
                          active()
                            ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                            : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                        }`}
                      >
                        {item.label}
                      </Text>
                      {item.count !== undefined && (
                        <Text class="text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                          ({item.count})
                        </Text>
                      )}
                    </View>
                    {active() && (
                      <View
                        class="h-[2px] left-1.5 right-1.5 bottom-0 absolute rounded-full"
                        style={{ backgroundColor: accent().solid }}
                      />
                    )}
                  </View>
                );
              })}
            </Scroll>

            {activeApiRequestTab() === "params" && (
              draft().pathParams.length > 0 ? (
                <View class="flex-1 min-h-0 flex-col">
                  <View class={`h-[146px] border-b ${borderCls} flex-col shrink-0`}>
                    <ApiKvGrid
                      title="路径参数 (Path Params)"
                      rows={() => draft().pathParams}
                      onChange={updateActivePathParams}
                      lockedKeys
                      keyPlaceholder="路径占位符"
                      valuePlaceholder="替换值"
                    />
                  </View>
                  <View class="flex-1 min-h-0 flex-col">
                    <ApiKvGrid
                      title="Query 参数"
                      rows={() => draft().params}
                      onChange={updateActiveParamsWithUrlSync}
                      keyPlaceholder="Query 参数名"
                      valuePlaceholder="参数值（支持 {{变量}}）"
                    />
                  </View>
                </View>
              ) : (
                <ApiKvGrid
                  title="参数列表"
                  rows={() => draft().params}
                  onChange={updateActiveParamsWithUrlSync}
                  keyPlaceholder="Query 参数名"
                  valuePlaceholder="参数值（支持 {{变量}}）"
                />
              )
            )}
            {activeApiRequestTab() === "headers" && (
              <ApiKvGrid
                rows={() => draft().headers}
                onChange={(headers) => updateActiveDraft((prev) => ({ ...prev, headers }))}
                keyPlaceholder="Header 名称"
                valuePlaceholder="Header 值"
                presetHeaders
                quickChips={[
                  { label: "+ JSON", key: "Content-Type", value: "application/json" },
                  { label: "+ Accept", key: "Accept", value: "application/json" },
                ]}
              />
            )}
            {activeApiRequestTab() === "body" && renderRequestBodyEditor()}
            {activeApiRequestTab() === "auth" && renderRequestAuthEditor()}
            {activeApiRequestTab() === "assert" && renderDeclarativeAssertionsAndExtractions()}
            {activeApiRequestTab() === "scripts" && renderRequestScriptsEditor()}
            {activeApiRequestTab() === "docs" && renderRequestDocsEditor()}
            {activeApiRequestTab() === "settings" && (
              <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3">
                <View class="flex-row items-center justify-between gap-4">
                  <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    超时上限 (ms)
                  </Text>
                  <AppleNumberInput
                    value={draft().options.timeoutMs}
                    min={500}
                    max={300000}
                    step={1000}
                    onChange={(v) =>
                      updateActiveDraft((prev) => ({
                        ...prev,
                        options: { ...prev.options, timeoutMs: Math.round(v ?? 30_000) },
                      }))
                    }
                  />
                </View>
                <View class="flex-row items-center justify-between gap-4">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      自动跟随重定向 (3xx)
                    </Text>
                    <UiHelpPopover
                      title="跟随重定向"
                      content="开启后自动追踪 301/302/303/307/308（最多 5 跳）。"
                    />
                  </View>
                  <UiSwitch
                    checked={draft().options.followRedirects}
                    accessibilityLabel="自动跟随重定向"
                    onChange={(followRedirects) =>
                      updateActiveDraft((prev) => ({
                        ...prev,
                        options: { ...prev.options, followRedirects },
                      }))
                    }
                  />
                </View>
                <View class="flex-row items-center justify-between gap-4">
                  <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    验证 HTTPS 服务端证书
                  </Text>
                  <UiSwitch
                    checked={draft().options.verifyTls}
                    accessibilityLabel="验证 TLS 证书"
                    onChange={(verifyTls) =>
                      updateActiveDraft((prev) => ({
                        ...prev,
                        options: { ...prev.options, verifyTls },
                      }))
                    }
                  />
                </View>
              </Scroll>
            )}
          </UiSplitPane>

          <UiSplitPane
            size={tab().responseCollapsed ? 38 : undefined}
            fixed={tab().responseCollapsed}
            minSize={tab().responseCollapsed ? 38 : 220}
            class="flex-col min-w-0 min-h-0 overflow-hidden"
          >
            {tab().responseCollapsed ? (
              <View class="flex-1 items-center pt-2">
                <UiToolbarIconButton
                  icon="chevronLeft"
                  accessibilityLabel="展开响应面板"
                  tooltip="展开响应面板"
                  onPress={toggleActiveResponseCollapsed}
                />
              </View>
            ) : isWs() ? (
              renderWebSocketConsole()
            ) : (
              renderHttpResponsePane()
            )}
          </UiSplitPane>
          </UiSplitPaneGroup>
        ))}
      </View>

      <ApiImportDialog />
      <ApiEnvAndCookieDialog />
      <ApiCodeGenDialog />
      <ApiSaveRequestDialog />
      <ApiUnsavedCloseConfirmDialog />
      <ApiProdConfirmDialog />
      <ApiResponseDiffDialog />
      <ApiCommandPaletteDialog />
      <ApiFolderScriptDialog />
    </View>
  );
}
