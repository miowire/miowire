import {
  Clipboard,
  Scroll,
  Text,
  View,
  keymap,
  signal,
} from "nsh";
import {
  AppleCodeEditor,
  AppleNumberInput,
  AppleSegmented,
  AppleSelect,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiCheckbox,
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
  cardSurfaceClass,
  isDark,
  useAccentPalette,
  type EditorRef,
  type EditorSearchResult,
} from "../ui";
import {
  ApiCodeGenDialog,
  ApiEnvAndCookieDialog,
  ApiImportDialog,
  ApiSaveRequestDialog,
} from "../components/ApiLabDialogs";
import { t } from "../i18n";
import {
  activeApiRequestTab,
  activeApiResponseTab,
  activeApiTab,
  activeApiTabId,
  apiCodeGenDialogOpen,
  apiEnvDialogOpen,
  apiEnvDialogSection,
  apiRecordToCapture,
  apiRequestPaneSize,
  apiSplitAxis,
  apiTabs,
  apiWsComposeMode,
  apiWsComposeText,
  cancelActiveApiRequest,
  closeApiTab,
  copyActiveAsCurl,
  createNewApiTab,
  duplicateApiTab,
  formatActiveJsonBody,
  getEnvMap,
  getGlobalsMap,
  jumpToCaptureFlowFromApi,
  openApiImportDialog,
  openSaveDialogForActiveTab,
  saveActiveTabToCollection,
  sendActiveApiRequest,
  sendActiveWsMessage,
  shapeHostFromApiLab,
  toggleActiveWsConnection,
  updateActiveDraft,
  updateActiveParamsWithUrlSync,
  updateActiveUrlWithParamSync,
  updateApiUiPrefs,
} from "../store/apiStore";
import {
  apiMethodColor,
  createEmptyKvRow,
  interpolateTemplatePreview,
} from "../store/apiParsers";
import { activeTab, appMode, pushToast } from "../store/miowireStore";
import type {
  ApiAuthType,
  ApiBodyMode,
  ApiHttpMethod,
  ApiKeyValueRow,
  ApiRequestTabId,
  ApiResponseTabId,
} from "../types/api";

const METHODS: ApiHttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "WS"];

const scriptPhase = signal<"pre" | "post">("pre");
const kvBulkMode = signal<boolean>(false);
const respBodyMode = signal<"pretty" | "raw" | "hex">("pretty");
const respBodyWrap = signal<boolean>(true);
const respSearchQuery = signal<string>("");
const respSearchResult = signal<EditorSearchResult>({ count: 0, current: null });
const respSseAggregated = signal<boolean>(false);

const PRE_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "+ HMAC签名",
    code: [
      'const ts = Math.floor(Date.now() / 1000).toString();',
      'const sig = ctx.crypto.hmacSha256("your-secret", `${ts}:${ctx.request.body || ""}`);',
      'ctx.request.headers.set("X-Timestamp", ts);',
      'ctx.request.headers.set("X-Signature", sig);',
      'console.log("Signature generated", sig.slice(0, 12));',
    ].join("\n"),
  },
  {
    label: "+ MD5随机数",
    code: [
      'const nonce = ctx.crypto.uuid();',
      'ctx.env.set("nonce", nonce);',
      'ctx.request.headers.set("X-Nonce", nonce);',
      'ctx.request.headers.set("X-Digest", ctx.crypto.md5(nonce));',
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
      '  console.log("已写入环境变量 {{token}}");',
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
  const parts: string[] = [];
  for (const ev of events) {
    const trimmed = ev.data.trim();
    if (!trimmed || trimmed === "[DONE]") continue;
    try {
      const obj = JSON.parse(trimmed) as {
        choices?: Array<{ delta?: { content?: string }; text?: string }>;
      };
      const delta = obj.choices?.[0]?.delta?.content ?? obj.choices?.[0]?.text;
      if (typeof delta === "string") {
        parts.push(delta);
        continue;
      }
    } catch {
      // Fall back to raw SSE payload line
    }
    parts.push(ev.data);
  }
  return parts.join("");
}

function KvEditorPane(props: {
  rows: () => ApiKeyValueRow[];
  onChange: (next: ApiKeyValueRow[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  quickChips?: Array<{ label: string; key: string; value: string }>;
}) {
  const dark = () => isDark();
  const bulkText = () =>
    props
      .rows()
      .filter((r) => r.key.trim() || r.value)
      .map((r) => `${r.enabled ? "" : "// "}${r.key}: ${r.value}`)
      .join("\n");

  const applyBulkText = (text: string) => {
    const out: ApiKeyValueRow[] = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const disabled = trimmed.startsWith("//");
      const clean = disabled ? trimmed.slice(2).trim() : trimmed;
      const sep = clean.includes(":") ? clean.indexOf(":") : clean.indexOf("=");
      if (sep <= 0) continue;
      out.push(
        createEmptyKvRow(clean.slice(0, sep).trim(), clean.slice(sep + 1).trim(), !disabled),
      );
    }
    props.onChange(out);
  };

  const rowsWithTrailingBlank = () => {
    const base = props.rows();
    return [...base, { id: "__blank__", enabled: true, key: "", value: "" }];
  };

  const updateRowAt = (idx: number, patch: Partial<ApiKeyValueRow>) => {
    const base = [...props.rows()];
    if (idx >= base.length) {
      const created = createEmptyKvRow(patch.key ?? "", patch.value ?? "", patch.enabled ?? true);
      if (created.key || created.value) {
        props.onChange([...base, created]);
      }
      return;
    }
    base[idx] = { ...base[idx]!, ...patch };
    props.onChange(base);
  };

  return (
    <View class="flex-1 min-h-0 flex-col">
      <View class="h-[30px] px-2.5 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-2 shrink-0">
        <View class="flex-row items-center gap-1 min-w-0 flex-1 overflow-hidden">
          {(props.quickChips ?? []).map((chip) => (
            <View
              role="button"
              accessible
              accessibilityLabel={`快捷添加 ${chip.label}`}
              onPress={() => {
                const base = props.rows().filter((r) => r.key.trim().toLowerCase() !== chip.key.toLowerCase());
                props.onChange([...base, createEmptyKvRow(chip.key, chip.value)]);
              }}
              class="h-[21px] px-2 rounded-[6px] bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] items-center justify-center shrink-0"
            >
              <Text class="text-[10.5px] font-medium text-[#515156] dark:text-[#AEAEB2]">
                {chip.label}
              </Text>
            </View>
          ))}
        </View>

        <View
          role="button"
          accessible
          accessibilityLabel="切换批量文本编辑"
          onPress={() => kvBulkMode.update((b) => !b)}
          class={`h-[22px] px-2 rounded-[6px] flex-row items-center gap-1 shrink-0 ${
            kvBulkMode()
              ? "bg-[#007AFF]/14 dark:bg-[#0A84FF]/22"
              : "hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          }`}
        >
          <Icon
            name="edit"
            size={11}
            color={kvBulkMode() ? (dark() ? "#0A84FF" : "#007AFF") : dark() ? "#98989D" : "#5C5C62"}
          />
          <Text
            class={`text-[10.5px] font-medium ${
              kvBulkMode() ? "text-[#007AFF] dark:text-[#64D2FF]" : "text-[#5C5C62] dark:text-[#98989D]"
            }`}
          >
            {kvBulkMode() ? "表格模式" : "批量编辑"}
          </Text>
        </View>
      </View>

      {kvBulkMode() ? (
        <View class="flex-1 min-h-0 p-2">
          <AppleCodeEditor
            value={bulkText()}
            language="text"
            softWrap
            placeholder="每行一条：Key: Value（以 // 开头表示禁用）"
            onChange={({ value }) => applyBulkText(value)}
            accessibilityLabel="批量键值编辑器"
          />
        </View>
      ) : (
        <Scroll class="flex-1 min-h-0" contentClass="p-2 flex-col gap-1.5">
          {rowsWithTrailingBlank().map((row, idx) => {
            const isBlank = row.id === "__blank__";
            return (
              <View class="flex-row items-center gap-1.5">
                <View class="w-[22px] items-center justify-center shrink-0">
                  {!isBlank && (
                    <UiCheckbox
                      checked={row.enabled}
                      accessibilityLabel={`启用 ${row.key || idx}`}
                      onChange={(enabled) => updateRowAt(idx, { enabled })}
                    />
                  )}
                </View>
                <UiInput
                  compact
                  class="w-[155px] shrink-0"
                  value={row.key}
                  placeholder={props.keyPlaceholder}
                  onChange={(key) => updateRowAt(idx, { key })}
                />
                <UiInput
                  compact
                  class="flex-1 min-w-0"
                  value={row.value}
                  placeholder={props.valuePlaceholder}
                  onChange={(value) => updateRowAt(idx, { value })}
                />
                <View class="w-[24px] items-center justify-center shrink-0">
                  {!isBlank && (
                    <UiToolbarIconButton
                      icon="trash"
                      accessibilityLabel={`删除 ${row.key || idx}`}
                      tooltip="删除行"
                      onPress={() => {
                        props.onChange(props.rows().filter((_, i) => i !== idx));
                      }}
                    />
                  )}
                </View>
              </View>
            );
          })}
        </Scroll>
      )}
    </View>
  );
}

export function ApiLabPage() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  let respEditorRef: EditorRef | null = null;

  keymap.bind({
    "mod+enter": () => {
      if (appMode() === "api" && activeTab() !== "settings") {
        void sendActiveApiRequest();
      }
    },
    "mod+s": () => {
      if (appMode() === "api" && activeTab() !== "settings") {
        saveActiveTabToCollection();
      }
    },
    "mod+t": () => {
      if (appMode() === "api" && activeTab() !== "settings") {
        createNewApiTab();
      }
    },
    "mod+w": () => {
      if (appMode() === "api" && activeTab() !== "settings") {
        closeApiTab(activeApiTab().tabId);
      }
    },
  });

  const tab = () => activeApiTab();
  const draft = () => tab().draft;
  const resp = () => tab().response;
  const isWs = () => draft().method === "WS";

  const urlPreview = () => {
    const raw = draft().url;
    if (!raw.includes("{{")) return null;
    return interpolateTemplatePreview(raw, getEnvMap(), getGlobalsMap());
  };

  const reqTabItems = (): Array<{ id: ApiRequestTabId; label: string; count?: number }> => {
    const d = draft();
    const activeParams = d.params.filter((r) => r.enabled && r.key.trim()).length;
    const activeHeaders = d.headers.filter((r) => r.enabled && r.key.trim()).length;
    const bodyBadge =
      d.body.mode === "none"
        ? undefined
        : d.body.mode === "urlencoded" || d.body.mode === "multipart"
          ? d.body.formRows.filter((r) => r.enabled && r.key.trim()).length || 1
          : d.body.rawText.trim()
            ? 1
            : undefined;
    const scriptBadge =
      (d.preScript.trim() ? 1 : 0) + (d.postScript.trim() ? 1 : 0);
    return [
      { id: "params", label: t("apiTabParams"), count: activeParams || undefined },
      { id: "body", label: t("apiTabBody"), count: bodyBadge },
      { id: "headers", label: t("apiTabHeaders"), count: activeHeaders || undefined },
      { id: "auth", label: t("apiTabAuth"), count: d.auth.type !== "none" ? 1 : undefined },
      { id: "scripts", label: t("apiTabScripts"), count: scriptBadge || undefined },
      { id: "settings", label: t("apiTabSettings") },
    ];
  };

  const respTabItems = (): Array<{
    id: ApiResponseTabId;
    label: string;
    badge?: { text: string; tone: "success" | "destructive" | "neutral" };
  }> => {
    const r = resp();
    const hdrCount = r ? r.responseHeaders.length : 0;
    const ckCount = r ? r.responseCookies.length : 0;
    const tests = r?.assertions ?? [];
    const passed = tests.filter((a) => a.passed).length;
    const logs = r?.consoleLogs ?? [];
    const testBadge =
      tests.length > 0
        ? {
            text: `${passed}/${tests.length}`,
            tone: (passed === tests.length ? "success" : "destructive") as "success" | "destructive",
          }
        : logs.length > 0 || r?.error
          ? {
              text: String(logs.length || "!"),
              tone: (r?.error ? "destructive" : "neutral") as "destructive" | "neutral",
            }
          : undefined;
    return [
      { id: "body", label: t("apiRespTabBody") },
      {
        id: "headers",
        label: t("apiRespTabHeaders"),
        badge: hdrCount > 0 ? { text: String(hdrCount), tone: "neutral" } : undefined,
      },
      {
        id: "cookies",
        label: t("apiRespTabCookies"),
        badge: ckCount > 0 ? { text: String(ckCount), tone: "neutral" } : undefined,
      },
      {
        id: "tests",
        label: t("apiRespTabTests"),
        badge: testBadge,
      },
      { id: "timing", label: t("apiRespTabTiming") },
    ];
  };

  const renderRequestBodyEditor = () => {
    const b = () => draft().body;
    const mode = () => b().mode;
    return (
      <View class="flex-1 min-h-0 flex-col">
        <View class="h-[32px] px-2.5 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-2 shrink-0">
          <AppleSegmented<ApiBodyMode>
            size="sm"
            class="w-[340px]"
            value={mode()}
            options={[
              { value: "none", label: "无" },
              { value: "json", label: "JSON" },
              { value: "urlencoded", label: "Form" },
              { value: "multipart", label: "Multipart" },
              { value: "raw", label: "Raw" },
            ]}
            onChange={(nextMode) =>
              updateActiveDraft((prev) => ({
                ...prev,
                body: { ...prev.body, mode: nextMode },
              }))
            }
          />
          {mode() === "json" && (
            <UiButton
              size="sm"
              variant="secondary"
              icon="code"
              label="美化 JSON"
              onPress={formatActiveJsonBody}
            />
          )}
        </View>

        {mode() === "none" ? (
          <View class="flex-1 items-center justify-center p-6">
            <Text class="text-[12px] text-[#8E8E93]">当前请求不包含 Body 载荷（可在上方切换为 JSON / Form / Raw）。</Text>
          </View>
        ) : mode() === "urlencoded" || mode() === "multipart" ? (
          <KvEditorPane
            rows={() => b().formRows}
            onChange={(formRows) =>
              updateActiveDraft((prev) => ({ ...prev, body: { ...prev.body, formRows } }))
            }
            keyPlaceholder="字段名 (key)"
            valuePlaceholder="字段值（支持 {{变量}}）"
          />
        ) : (
          <View class="flex-1 min-h-0 p-2">
            <AppleCodeEditor
              value={b().rawText}
              language={mode() === "json" ? "json" : "text"}
              softWrap
              placeholder={
                mode() === "json"
                  ? '{\n  "key": "{{value}}"\n}'
                  : "输入原始请求正文文本…"
              }
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  body: { ...prev.body, rawText: value },
                }))
              }
              accessibilityLabel="请求 Body 编辑器"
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
        <View class="flex-col gap-1.5">
          <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">认证方式</Text>
          <AppleSegmented<ApiAuthType>
            size="sm"
            class="w-[340px]"
            value={auth().type}
            options={[
              { value: "none", label: "无认证" },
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
              Bearer Token（自动注入 Authorization: Bearer …）
            </Text>
            <UiInput
              value={auth().bearerToken}
              placeholder="{{token}} 或粘贴 JWT…"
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
              <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">用户名</Text>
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
              <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">密码</Text>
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
              <View class="flex-1 flex-col gap-1">
                <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">参数名</Text>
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
                <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">参数值</Text>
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

  const renderRequestScriptsEditor = () => {
    const isPre = () => scriptPhase() === "pre";
    const snippets = () => (isPre() ? PRE_SNIPPETS : POST_SNIPPETS);
    const appendSnippet = (code: string) => {
      updateActiveDraft((prev) => {
        const cur = isPre() ? prev.preScript : prev.postScript;
        const next = cur.trim() ? `${cur.trimEnd()}\n\n${code}` : code;
        return isPre() ? { ...prev, preScript: next } : { ...prev, postScript: next };
      });
    };

    return (
      <View class="flex-1 min-h-0 flex-col overflow-hidden">
        <View class="h-[34px] px-2.5 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-2 shrink-0">
          <AppleSegmented<"pre" | "post">
            size="sm"
            class="w-[152px] shrink-0"
            value={scriptPhase()}
            options={[
              { value: "pre", label: "前置脚本" },
              { value: "post", label: "后置断言" },
            ]}
            onChange={(p) => scriptPhase.set(p)}
          />

          <Scroll horizontal class="flex-1 min-w-0" contentClass="flex-row items-center justify-end gap-1">
            {snippets().map((sn) => (
              <View
                role="button"
                accessible
                accessibilityLabel={sn.label}
                onPress={() => appendSnippet(sn.code)}
                class="h-[21px] px-2 rounded-[6px] bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] items-center justify-center shrink-0"
              >
                <Text class="text-[10.5px] font-medium text-[#515156] dark:text-[#AEAEB2] shrink-0">
                  {sn.label}
                </Text>
              </View>
            ))}
          </Scroll>
        </View>

        <View class="flex-1 min-h-0 p-2 flex-col gap-1.5">
          {isPre() ? (
            <AppleCodeEditor
              value={draft().preScript}
              language="javascript"
              softWrap
              placeholder="// 在发包前执行（QuickJS 沙箱）：可用 ctx.request / ctx.env / ctx.crypto.hmacSha256 / console.log"
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({ ...prev, preScript: value }))
              }
              accessibilityLabel="接口调试前置脚本编辑器"
            />
          ) : (
            <AppleCodeEditor
              value={draft().postScript}
              language="javascript"
              softWrap
              placeholder="// 在收到响应后执行：可用 ctx.response.json() / ctx.env.set(...) / ctx.test(name, () => ctx.expect(...))"
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({ ...prev, postScript: value }))
              }
              accessibilityLabel="接口调试后置断言编辑器"
            />
          )}
          <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#8E8E93] px-0.5 truncate">
            内置 quickjs-jit 沙箱（独立工作线程，单次 3s 超时，支持 ctx / pm 与 HMAC-SHA256 / MD5）
          </Text>
        </View>
      </View>
    );
  };

  const renderRequestSettings = () => {
    const opts = () => draft().options;
    return (
      <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3">
        <View class="flex-row items-center justify-between gap-4">
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            请求超时上限（ms）
          </Text>
          <AppleNumberInput
            class="w-[120px]"
            value={opts().timeoutMs}
            min={500}
            max={300000}
            step={1000}
            onChange={(timeoutMs) =>
              updateActiveDraft((prev) => ({
                ...prev,
                options: { ...prev.options, timeoutMs: timeoutMs ?? 30000 },
              }))
            }
          />
        </View>

        <View class="flex-row items-center justify-between gap-4 pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            自动跟随 HTTP 重定向（301 / 302 / 307 / 308）
          </Text>
          <UiSwitch
            checked={opts().followRedirects}
            accessibilityLabel="自动跟随重定向"
            onChange={(followRedirects) =>
              updateActiveDraft((prev) => ({
                ...prev,
                options: { ...prev.options, followRedirects },
              }))
            }
          />
        </View>

        <View class="flex-row items-center justify-between gap-4 pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
            <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
              校验服务器 SSL / TLS 证书
            </Text>
            <UiHelpPopover
              title="校验 TLS 证书"
              content="调试本地自签名 https://localhost 服务时可关闭此项跳过证书校验；生产接口建议保持开启。"
            />
          </View>
          <UiSwitch
            checked={opts().verifyTls}
            accessibilityLabel="校验 SSL 证书"
            onChange={(verifyTls) =>
              updateActiveDraft((prev) => ({
                ...prev,
                options: { ...prev.options, verifyTls },
              }))
            }
          />
        </View>
      </Scroll>
    );
  };

  const renderWebSocketConsole = () => {
    const ws = () => tab().wsView;
    const connected = () => Boolean(ws()?.connected);
    const frames = () => ws()?.frames ?? [];

    return (
      <View class="flex-1 min-h-0 flex-col">
        <View class="h-[34px] px-3 border-b border-black/[0.06] dark:border-white/[0.08] flex-row items-center justify-between gap-2 shrink-0">
          <View class="flex-row items-center gap-2 min-w-0 flex-1">
            <UiBadge
              label={connected() ? "已连接" : "未连接"}
              tone={connected() ? "success" : "neutral"}
            />
            <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] truncate">
              {ws()?.message || "点击右上角「连接」建立 WebSocket 双向长连接"}
            </Text>
          </View>
          <Text class="text-[11px] text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
            {frames().length} 帧
          </Text>
        </View>

        <View class="p-2.5 border-b border-black/[0.06] dark:border-white/[0.08] flex-col gap-2 shrink-0">
          <View class="flex-row items-center justify-between gap-2">
            <AppleSegmented<"text" | "binary">
              size="sm"
              class="w-[160px]"
              value={apiWsComposeMode()}
              options={[
                { value: "text", label: "Text / JSON" },
                { value: "binary", label: "Binary Hex" },
              ]}
              onChange={(m) => apiWsComposeMode.set(m)}
            />
            <View class="flex-row items-center gap-1.5">
              <UiButton
                size="sm"
                variant="secondary"
                label="Ping"
                disabled={!connected()}
                onPress={() => void sendActiveWsMessage("ping")}
              />
              <UiButton
                size="sm"
                variant="primary"
                icon="send"
                label="发送帧"
                disabled={!connected()}
                onPress={() => void sendActiveWsMessage(apiWsComposeMode())}
              />
            </View>
          </View>
          <View class="h-[88px]">
            <AppleCodeEditor
              value={apiWsComposeText()}
              language={apiWsComposeMode() === "text" ? "json" : "text"}
              softWrap
              onChange={({ value }) => apiWsComposeText.set(value)}
              accessibilityLabel="WebSocket 发送载荷编辑器"
            />
          </View>
        </View>

        {frames().length === 0 ? (
          <View class="flex-1 items-center justify-center p-6">
            <Text class="text-[12px] text-[#8E8E93]">连接建立后，发送与接收到的 WebSocket 消息帧将按时间顺序实时显示。</Text>
          </View>
        ) : (
          <Scroll class="flex-1 min-h-0" contentClass="p-2 flex-col gap-1.5">
            {frames().map((f) => {
              const isSend = f.direction === "send";
              return (
                <View class="rounded-[9px] px-2.5 py-2 border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] flex-col gap-1">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-1.5">
                      <Icon
                        name={isSend ? "arrowUp" : "arrowDown"}
                        size={12}
                        color={isSend ? (dark() ? "#30D158" : "#248A3D") : dark() ? "#0A84FF" : "#007AFF"}
                      />
                      <Text
                        class={`text-[11px] font-semibold ${
                          isSend
                            ? "text-[#248A3D] dark:text-[#30D158]"
                            : "text-[#007AFF] dark:text-[#64D2FF]"
                        }`}
                      >
                        {isSend ? "发送" : "接收"}
                      </Text>
                      <UiBadge label={f.opcode.toUpperCase()} tone="neutral" />
                    </View>
                    <Text class="text-[10.5px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
                      #{f.seq} · {f.length} B
                    </Text>
                  </View>
                  <Text class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {f.preview}
                  </Text>
                </View>
              );
            })}
          </Scroll>
        )}
      </View>
    );
  };

  const renderHttpResponsePane = () => {
    const r = resp();
    if (!r) {
      return (
        <View class="flex-1 items-center justify-center p-6 gap-2">
          <Icon name="send" size={22} color={dark() ? "#48484A" : "#AEAEB2"} />
          <Text class="text-[12.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
            {t("apiRespEmptyHint")}
          </Text>
        </View>
      );
    }

    const bodyText = () => {
      if (respBodyMode() === "hex") return r.responseBody.hexPreview || "(empty)";
      if (respBodyMode() === "pretty" && r.responseBody.prettyJson) return r.responseBody.prettyJson;
      return r.responseBody.text || "(empty)";
    };

    const bodyLang = () => {
      if (respBodyMode() === "hex") return "text";
      const ct = r.responseBody.contentType.toLowerCase();
      if (r.responseBody.prettyJson || ct.includes("json")) return "json";
      if (ct.includes("html") || ct.includes("xml") || ct.includes("svg")) return "xml";
      return "text";
    };

    return (
      <View class="flex-1 min-h-0 flex-col">
        {/* Status + Metrics Bar */}
        <View class="h-[34px] px-2.5 border-b border-black/[0.06] dark:border-white/[0.08] flex-row items-center justify-between gap-2 shrink-0">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            <UiBadge
              label={r.status > 0 ? `${r.status} ${r.statusText}` : r.statusText}
              tone={statusBadgeTone(r.status, r.ok)}
            />
            {Boolean(r.protocol) && <UiBadge label={r.protocol} tone="neutral" />}
            {r.redirectCount > 0 && (
              <UiBadge label={`${r.redirectCount} 次重定向`} tone="neutral" />
            )}
            <Text class="text-[11px] font-medium text-[#5C5C62] dark:text-[#98989D] truncate min-w-0" style={TABULAR_NUMS_STYLE}>
              {`${r.timing.totalMs} ms · ${formatBytesCompact(r.responseBody.sizeBytes)}`}
            </Text>
          </View>

          <View class="flex-row items-center gap-1 shrink-0">
            {r.captureFlowId !== null && r.captureFlowId !== undefined && (
              <UiButton
                size="xs"
                variant="secondary"
                icon="activity"
                label={`抓包 #${r.captureFlowId}`}
                accessibilityLabel="在抓包模式中查看此事务"
                onPress={() => jumpToCaptureFlowFromApi(r.captureFlowId!)}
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

        {/* Response Sub-Tabs */}
        <Scroll
          horizontal
          class="h-[32px] border-b border-black/[0.05] dark:border-white/[0.06] shrink-0"
          contentClass="px-2 flex-row items-center gap-0.5"
        >
          {respTabItems().map((item) => {
            const active = () => activeApiResponseTab() === item.id;
            return (
              <View
                role="tab"
                accessible
                accessibilityLabel={item.label}
                onPress={() => activeApiResponseTab.set(item.id)}
                class={`h-[24px] px-2 rounded-[7px] flex-row items-center gap-1 transition-colors shrink-0 ${
                  active()
                    ? "bg-black/[0.08] dark:bg-white/[0.13]"
                    : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                }`}
              >
                <Text
                  class={`text-[11.5px] ${
                    active()
                      ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                      : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                  }`}
                >
                  {item.label}
                </Text>
                {item.badge && <UiBadge label={item.badge.text} tone={item.badge.tone} />}
              </View>
            );
          })}
        </Scroll>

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
                <View class="h-[30px] px-2.5 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between shrink-0">
                  <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                    SSE 事件流（{r.sseEvents.length} 条）
                  </Text>
                  <AppleSegmented<"events" | "merged">
                    size="sm"
                    class="w-[150px]"
                    value={respSseAggregated() ? "merged" : "events"}
                    options={[
                      { value: "events", label: "逐条事件" },
                      { value: "merged", label: "聚合文本" },
                    ]}
                    onChange={(v) => respSseAggregated.set(v === "merged")}
                  />
                </View>
                {respSseAggregated() ? (
                  <View class="flex-1 min-h-0 p-2">
                    <AppleCodeEditor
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
                      <View class="rounded-[8px] p-2 bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.06] flex-col gap-1">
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
            ) : (
              <View class="flex-1 min-h-0 flex-col">
                <View class="h-[30px] px-2 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-1.5 shrink-0">
                  <View class="flex-row items-center gap-1 min-w-0 flex-1 overflow-hidden">
                    <AppleSegmented<"pretty" | "raw" | "hex">
                      size="sm"
                      class="w-[156px] shrink-0"
                      value={respBodyMode()}
                      options={[
                        { value: "pretty", label: "Pretty" },
                        { value: "raw", label: "Raw" },
                        { value: "hex", label: "Hex" },
                      ]}
                      onChange={(m) => respBodyMode.set(m)}
                    />
                    {Boolean(r.responseBody.contentEncoding) && (
                      <UiBadge label={r.responseBody.contentEncoding} tone="neutral" />
                    )}
                  </View>
                  <View class="flex-row items-center gap-1 shrink-0">
                    <UiInput
                      compact
                      clearable
                      class="w-[108px]"
                      icon="search"
                      value={respSearchQuery()}
                      placeholder="搜索响应…"
                      onChange={(q) => respSearchQuery.set(q)}
                    />
                    {Boolean(respSearchQuery().trim()) && (
                      <View class="flex-row items-center gap-0.5 px-1.5 h-[22px] rounded-[6px] bg-black/[0.04] dark:bg-white/[0.07]">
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
                    <UiToolbarIconButton
                      icon="wrapText"
                      active={respBodyWrap()}
                      accessibilityLabel="自动换行"
                      tooltip="自动换行"
                      onPress={() => respBodyWrap.update((w) => !w)}
                    />
                  </View>
                </View>

                <AppleCodeEditor
                  ref={(ref) => {
                    respEditorRef = ref;
                  }}
                  value={bodyText()}
                  language={bodyLang()}
                  readOnly
                  softWrap={respBodyWrap()}
                  folding={respBodyMode() !== "hex"}
                  search={respSearchQuery().trim() ? { query: respSearchQuery().trim() } : null}
                  onSearchChange={({ result }) => respSearchResult.set(result)}
                  class="flex-1 min-h-0 rounded-none border-0 bg-transparent overflow-hidden"
                  accessibilityLabel="接口响应正文"
                />
              </View>
            )}
          </View>
        )}

        {/* Response Headers */}
        {activeApiResponseTab() === "headers" && (
          <Scroll class="flex-1 min-h-0" contentClass="flex-col">
            {r.responseHeaders.map((h, idx) => (
              <View
                class={`px-3 py-1.5 flex-row items-start gap-3 border-b border-black/[0.04] dark:border-white/[0.05] ${
                  idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
                }`}
              >
                <Text class="w-[170px] shrink-0 text-[12px] font-semibold text-[#515156] dark:text-[#AEAEB2]">
                  {h.name}
                </Text>
                <Text class="flex-1 min-w-0 text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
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
                  class={`px-3 py-1.5 flex-row items-start gap-3 border-b border-black/[0.04] dark:border-white/[0.05] ${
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

        {/* Assertions & Console */}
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

            {r.assertions.length > 0 && (
              <View class="flex-col gap-1.5">
                <Text class="text-[11.5px] font-semibold text-[#5C5C62] dark:text-[#AEAEB2]">
                  断言结果（{r.assertions.filter((a) => a.passed).length}/{r.assertions.length} 通过）
                </Text>
                {r.assertions.map((a) => (
                  <View
                    class={`rounded-[8px] px-2.5 py-2 border flex-col gap-1 ${
                      a.passed
                        ? "bg-[#34C759]/8 border-[#34C759]/25"
                        : "bg-[#FF3B30]/10 border-[#FF3B30]/25"
                    }`}
                  >
                    <View class="flex-row items-center gap-1.5">
                      <Icon
                        name={a.passed ? "check" : "x"}
                        size={12.5}
                        color={a.passed ? (dark() ? "#30D158" : "#248A3D") : dark() ? "#FF453A" : "#FF3B30"}
                      />
                      <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {a.name}
                      </Text>
                    </View>
                    {a.error && (
                      <Text class="text-[11px] font-mono text-[#FF3B30] dark:text-[#FF6961] pl-4">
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
                  脚本控制台输出（Console）
                </Text>
                <View class="rounded-[9px] bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] p-2 flex-col gap-1">
                  {r.consoleLogs.map((l) => (
                    <View class="flex-row items-start gap-2">
                      <Text class="text-[10.5px] font-mono text-[#8E8E93] w-[42px] shrink-0" style={TABULAR_NUMS_STYLE}>
                        +{l.elapsedMs}ms
                      </Text>
                      <UiBadge
                        label={l.level}
                        tone={l.level === "error" ? "destructive" : l.level === "warn" ? "warning" : "neutral"}
                      />
                      <Text class="flex-1 min-w-0 text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {l.message}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {r.assertions.length === 0 && r.consoleLogs.length === 0 && !r.error && (
              <View class="py-10 items-center justify-center">
                <Text class="text-[12px] text-[#8E8E93]">
                  未编写断言或 console 日志（可在左侧「脚本 → 后置断言」中一键插入断言模板）。
                </Text>
              </View>
            )}
          </Scroll>
        )}

        {/* Timing Waterfall */}
        {activeApiResponseTab() === "timing" && (
          <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-2.5">
            {[
              { label: "DNS + TCP 连接", ms: r.timing.dnsTcpMs, color: "#007AFF" },
              { label: "TLS 安全握手", ms: r.timing.tlsMs, color: "#AF52DE" },
              { label: "等待首字节 (TTFB)", ms: r.timing.ttfbMs, color: "#FF9500" },
              { label: "响应体下载", ms: r.timing.downloadMs, color: "#34C759" },
              { label: "请求总耗时", ms: r.timing.totalMs, color: accent().solid },
            ].map((stage) => {
              const pct = Math.max(
                4,
                Math.min(100, r.timing.totalMs > 0 ? Math.round((stage.ms / r.timing.totalMs) * 100) : 0),
              );
              return (
                <View class="flex-col gap-1">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {stage.label}
                    </Text>
                    <Text class="text-[12px] font-semibold text-[#5C5C62] dark:text-[#AEAEB2]" style={TABULAR_NUMS_STYLE}>
                      {stage.ms} ms
                    </Text>
                  </View>
                  <View class="h-[6px] rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
                    <View
                      class="h-full rounded-full"
                      style={{ width: `${stage.ms === 0 ? 0 : pct}%`, backgroundColor: stage.color }}
                    />
                  </View>
                </View>
              );
            })}
          </Scroll>
        )}
      </View>
    );
  };

  return (
    <View class="flex-1 min-h-0 flex-col px-3.5 pb-3 pt-1 gap-2">
      {/* Row 1: Multi-Tab Bar + Quick Utility Icon Bar */}
      <View class="h-[32px] flex-row items-center justify-between gap-2 shrink-0">
        <Scroll horizontal class="flex-1 min-w-0" contentClass="flex-row items-center gap-1 pr-1">
          {apiTabs().map((tItem) => {
            const selected = () => tItem.tabId === activeApiTabId();
            return (
              <View
                class={`h-[28px] max-w-[200px] pl-2.5 pr-1.5 rounded-[8px] flex-row items-center gap-1 border transition-colors shrink-0 ${
                  selected()
                    ? `${cardSurfaceClass()} border-black/[0.09] dark:border-white/[0.14]`
                    : "border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                }`}
              >
                <View
                  role="tab"
                  accessible
                  accessibilityLabel={tItem.draft.name}
                  onPress={() => activeApiTabId.set(tItem.tabId)}
                  class="flex-1 min-w-0 flex-row items-center gap-1.5"
                >
                  <Text
                    class="text-[10.5px] font-bold shrink-0"
                    style={{ color: apiMethodColor(tItem.draft.method, dark()) }}
                  >
                    {tItem.draft.method}
                  </Text>
                  <Text
                    class={`text-[11.5px] truncate min-w-0 ${
                      selected()
                        ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                        : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                    }`}
                  >
                    {tItem.draft.name || tItem.draft.url || "未命名请求"}
                  </Text>
                  {tItem.dirty && (
                    <View class="w-[5px] h-[5px] rounded-full bg-[#FF9500] shrink-0" />
                  )}
                </View>
                <View
                  role="button"
                  accessible
                  accessibilityLabel={`关闭标签 ${tItem.draft.name}`}
                  onPress={() => closeApiTab(tItem.tabId)}
                  class="w-[16px] h-[16px] rounded-[4px] items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12] shrink-0"
                >
                  <Icon name="x" size={10.5} color={dark() ? "#8E8E93" : "#5C5C62"} />
                </View>
              </View>
            );
          })}

          <UiToolbarIconButton
            testID="api-new-tab-btn"
            icon="plus"
            accessibilityLabel="新建请求标签页"
            tooltip="新建标签页 (Ctrl+T)"
            onPress={() => createNewApiTab()}
          />
        </Scroll>

        <View class="flex-row items-center gap-1 shrink-0">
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
            tooltip="环境变量与 Cookie 管理"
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
          <UiToolbarIconButton
            testID="api-split-axis-btn"
            icon={apiSplitAxis() === "horizontal" ? "rows" : "columns"}
            accessibilityLabel="切换请求响应分栏方向"
            tooltip={apiSplitAxis() === "horizontal" ? "切换为上下分栏" : "切换为左右分栏"}
            onPress={() =>
              updateApiUiPrefs({
                splitAxis: apiSplitAxis() === "horizontal" ? "vertical" : "horizontal",
              })
            }
          />
        </View>
      </View>

      {/* Row 2: Hero URL Bar + Send / Save / More */}
      <View class="flex-col gap-1 shrink-0">
        <View class="flex-row items-center gap-2">
          <UiMenu
            align="start"
            placement="bottom"
            popupClass="min-w-[116px]"
            trigger={
              <View
                role="button"
                accessible
                accessibilityLabel="选择请求方法"
                class={`h-[34px] px-3 rounded-[9px] ${cardSurfaceClass()} flex-row items-center gap-1.5 shrink-0`}
              >
                <Text
                  class="text-[12px] font-bold"
                  style={{ color: apiMethodColor(draft().method, dark()) }}
                >
                  {draft().method}
                </Text>
                <Icon name="chevronDown" size={12} color={dark() ? "#98989D" : "#5C5C62"} />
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

          <UiInput
            class="flex-1 min-w-0 font-mono"
            clearable
            value={draft().url}
            placeholder={t("apiUrlPlaceholder")}
            onChange={(nextUrl) => updateActiveUrlWithParamSync(nextUrl)}
          />

          {isWs() ? (
            <UiButton
              testID="api-ws-connect-btn"
              size="md"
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
              variant="destructive"
              icon="x"
              label={t("apiCancelBtn")}
              onPress={cancelActiveApiRequest}
            />
          ) : (
            <UiButton
              testID="api-send-btn"
              size="md"
              variant="primary"
              icon="send"
              label={t("apiSendBtn")}
              accessibilityLabel="发送请求"
              onPress={() => void sendActiveApiRequest()}
            />
          )}

          <UiButton
            testID="api-save-btn"
            size="md"
            variant="secondary"
            label={t("apiSaveBtn")}
            accessibilityLabel="保存请求"
            onPress={saveActiveTabToCollection}
          />

          <UiMenu
            align="end"
            placement="bottom"
            popupClass="min-w-[172px]"
            trigger={
              <View
                role="button"
                accessible
                accessibilityLabel="更多接口操作"
                tooltip={<UiTooltip text="更多操作" placement="bottom" />}
                class={`w-[34px] h-[34px] rounded-[9px] ${cardSurfaceClass()} items-center justify-center shrink-0`}
              >
                <Icon name="moreHorizontal" size={14} color={dark() ? "#AEAEB2" : "#515156"} />
              </View>
            }
          >
            <UiMenuItem label="另存到集合…" icon="folder" onSelect={openSaveDialogForActiveTab} />
            <UiMenuItem label="复制标签页" icon="plus" onSelect={() => duplicateApiTab(tab().tabId)} />
            <UiMenuSeparator />
            <UiMenuItem label="复制为 cURL" icon="copy" onSelect={() => void copyActiveAsCurl()} />
            <UiMenuItem label="生成请求代码…" icon="code" onSelect={() => apiCodeGenDialogOpen.set(true)} />
            <UiMenuSeparator />
            <UiMenuItem
              label="对此域名注入弱网"
              icon="filter"
              onSelect={() => shapeHostFromApiLab(draft().url)}
            />
          </UiMenu>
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
            class="px-2.5 py-1 rounded-[7px] bg-black/[0.025] dark:bg-white/[0.035] flex-row items-center justify-between gap-2"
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

      {/* Row 3: Request / Response Split Workbench */}
      <View class={`flex-1 min-h-0 rounded-[12px] overflow-hidden ${cardSurfaceClass()}`}>
        <UiSplitPaneGroup
          axis={apiSplitAxis()}
          onResize={({ sizes }) => {
            if (typeof sizes[0] === "number" && Number.isFinite(sizes[0])) {
              updateApiUiPrefs({ requestPaneSize: Math.round(sizes[0]) });
            }
          }}
        >
          <UiSplitPane size={apiRequestPaneSize()} minSize={260} class="flex-col min-w-0 min-h-0 overflow-hidden">
            {/* Request Sub-Tab Bar */}
            <Scroll
              horizontal
              class="h-[34px] border-b border-black/[0.06] dark:border-white/[0.08] shrink-0"
              contentClass="px-2.5 flex-row items-center gap-1"
            >
              {reqTabItems().map((item) => {
                const active = () => activeApiRequestTab() === item.id;
                return (
                  <View
                    role="tab"
                    accessible
                    accessibilityLabel={`请求 ${item.label}`}
                    onPress={() => activeApiRequestTab.set(item.id)}
                    class={`h-[24px] px-2.5 rounded-[7px] flex-row items-center gap-1.5 transition-colors shrink-0 ${
                      active()
                        ? "bg-black/[0.08] dark:bg-white/[0.13]"
                        : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    }`}
                  >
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
                      <UiBadge label={String(item.count)} tone="primary" />
                    )}
                  </View>
                );
              })}
            </Scroll>

            {activeApiRequestTab() === "params" && (
              <KvEditorPane
                rows={() => draft().params}
                onChange={updateActiveParamsWithUrlSync}
                keyPlaceholder="Query 参数名"
                valuePlaceholder="参数值（支持 {{变量}}）"
              />
            )}
            {activeApiRequestTab() === "headers" && (
              <KvEditorPane
                rows={() => draft().headers}
                onChange={(headers) => updateActiveDraft((prev) => ({ ...prev, headers }))}
                keyPlaceholder="Header 名称"
                valuePlaceholder="Header 值"
                quickChips={[
                  { label: "+ JSON", key: "Content-Type", value: "application/json" },
                  { label: "+ Accept", key: "Accept", value: "application/json" },
                  { label: "+ User-Agent", key: "User-Agent", value: "MioWire-API/0.1" },
                ]}
              />
            )}
            {activeApiRequestTab() === "body" && renderRequestBodyEditor()}
            {activeApiRequestTab() === "auth" && renderRequestAuthEditor()}
            {activeApiRequestTab() === "scripts" && renderRequestScriptsEditor()}
            {activeApiRequestTab() === "settings" && renderRequestSettings()}
          </UiSplitPane>

          <UiSplitPane minSize={260} class="flex-col min-w-0 min-h-0 overflow-hidden">
            {isWs() ? renderWebSocketConsole() : renderHttpResponsePane()}
          </UiSplitPane>
        </UiSplitPaneGroup>
      </View>

      <ApiImportDialog />
      <ApiEnvAndCookieDialog />
      <ApiCodeGenDialog />
      <ApiSaveRequestDialog />
    </View>
  );
}
