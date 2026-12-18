import { Clipboard, Image, Scroll, Text, View, computed, signal } from "nsh";
import {
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiToolbarIconButton,
  UiTooltip,
  isDark,
  useAccentPalette,
  type EditorRef,
  type EditorSearchResult,
} from "../../ui";
import { ApiCodeEditor } from "../ApiCodeEditor";
import { ApiJsonTree } from "../ApiJsonTree";
import { ApiKvGrid } from "../ApiKvGrid";
import { t } from "../../i18n";
import {
  evalJsonPath,
  evaluateDeclarativeAssertions,
  evaluateDeclarativeExtractions,
  isSensitiveHeaderName,
  maskSecretText,
  parseAiSseStream,
  parseResponseJsonSafe,
} from "../../store/apiJsonTools";
import {
  activeApiRequestTab,
  activeApiResponseTab,
  activeApiTab,
  apiWsComposeMode,
  apiWsComposeText,
  copyActiveAsCurl,
  getSecretValuesList,
  jumpToCaptureFlowFromApi,
  openResponseDiffModal,
  restoreTabResponseSnapshot,
  sendActiveWsMessage,
  setActiveTabRespBodyMode,
  toggleActiveResponseCollapsed,
  updateActiveDraft,
} from "../../store/apiStore";
import { pushToast } from "../../store/miowireStore";
import type { ApiResponseTabId, ApiResponseViewMode } from "../../types/api";

// Compact local UI toggle states
export const respSearchOpen = signal<boolean>(false);
const respSearchQuery = signal<string>("");
const debouncedRespSearch = signal<string>("");
const respSearchResult = signal<EditorSearchResult>({ count: 0, current: null });
const respFilterOpen = signal<boolean>(false);
const respFilterQuery = signal<string>("");
const debouncedRespFilter = signal<string>("");
let respSearchTimer: ReturnType<typeof setTimeout> | null = null;
let respFilterTimer: ReturnType<typeof setTimeout> | null = null;

function setRespSearchInput(next: string): void {
  respSearchQuery.set(next);
  if (respSearchTimer !== null) {
    clearTimeout(respSearchTimer);
    respSearchTimer = null;
  }
  if (!next.trim()) {
    debouncedRespSearch.set("");
    return;
  }
  respSearchTimer = setTimeout(() => {
    respSearchTimer = null;
    debouncedRespSearch.set(next);
  }, 120);
}

function setRespFilterInput(next: string): void {
  respFilterQuery.set(next);
  if (respFilterTimer !== null) {
    clearTimeout(respFilterTimer);
    respFilterTimer = null;
  }
  if (!next.trim()) {
    debouncedRespFilter.set("");
    return;
  }
  respFilterTimer = setTimeout(() => {
    respFilterTimer = null;
    debouncedRespFilter.set(next);
  }, 150);
}
const respBodyWrap = signal<boolean>(true);
const sseViewMode = signal<"ai" | "events" | "raw">("ai");
const aiReasoningOpen = signal<boolean>(false);
const wireShowSecrets = signal<boolean>(false);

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


export function ApiResponsePane() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  let respEditorRef: EditorRef | null = null;
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";
  const tab = () => activeApiTab();
  const draft = () => tab().draft;
  const resp = () => tab().response;
  const isWs = () => draft().method === "WS";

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
              <Text class="text-[11.5px] text-[#8E8E93] text-center max-w-[300px]">
                支持 HTTP/1.1 · H2 · SSE · WS · QuickJS 与声明式断言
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

    const bodyText = computed(() => {
      const filt = debouncedRespFilter().trim();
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
    });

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
    const hasPreview = hasImagePreview;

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
              class={hasPreview ? "w-[256px]" : "w-[210px]"}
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
                  onChange={setRespSearchInput}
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
                onChange={setRespFilterInput}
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
                filterText={debouncedRespFilter()}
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
                externalSearch={debouncedRespSearch().trim() ? { query: debouncedRespSearch().trim() } : null}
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

  if (isWs()) {
    return renderWebSocketConsole();
  }
  return renderHttpResponsePane();
}
