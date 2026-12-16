import { Clipboard, Image, Scroll, Text, View, computed, effect, signal } from "nsh";
import { Menu, isAvailable as desktopAvailable, type MenuItem } from "nsh/desktop";
import type { CaptureFlowDetail, CaptureFlowSummary, CaptureHeaderEntry } from "miowire-native";
import {
  AppleCard,
  AppleDataTable,
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiDialog,
  UiFloatingDrawer,
  UiHelpPopover,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiNumberInput,
  UiSplitPane,
  UiSplitPaneGroup,
  UiStatusDot,
  UiSwitch,
  UiToolbarIconButton,
  UiTooltip,
  UiTree,
  type DataTableCell,
  type DataTableColumn,
  type DataTableContextMenu,
  type DataTableRef,
  type DataTableSort,
  type EditorRef,
  type EditorSearchResult,
  type TreeEntry,
  type TreeItem,
  cardSurfaceClass,
  isDark,
  useAccentPalette,
} from "../ui";
import { ApiCodeEditor } from "../components/ApiCodeEditor";
import {
  addBypassHostFromCapture,
  addCaptureScriptRule,
  caDialogOpen,
  captureBusy,
  captureCategory,
  captureConfig,
  captureFlows,
  captureHostFilter,
  captureProcessFilter,
  captureScriptDialogOpen,
  captureSearch,
  captureSearchBody,
  captureSort,
  captureStatus,
  captureTotalCount,
  captureViewMode,
  clearCaptureFlowsAction,
  copyCaptureCurlAction,
  deleteCaptureFlowAction,
  deleteCaptureScriptRule,
  detectLocalUpstreamsAction,
  detectedUpstreams,
  exportCaptureHarAction,
  harImportDialogOpen,
  importCaptureHarAction,
  installCaptureCaAction,
  openEditRepeatDialog,
  refreshCaptureCaStatusAction,
  repeatFlowAction,
  replayBusy,
  replayDialogOpen,
  replayDraft,
  selectCaptureFlowAction,
  selectedCaptureScriptId,
  selectedFlowDetail,
  selectedFlowId,
  sendEditedReplayAction,
  shapeHostFromCapture,
  shapeProcessFromCapture,
  uninstallCaptureCaAction,
  updateCaptureConfigAction,
  updateCaptureScriptRule,
  updateCaptureUiPrefs,
  upstreamDialogOpen,
  type CaptureCategory,
  type CaptureScriptRuleConfig,
  type CaptureViewMode,
} from "../store/captureStore";
import { openCapturedFlowInApiLab, saveCapturedFlowToApiCollection } from "../store/apiStore";
import { driverStatus, pushToast } from "../store/miowireStore";
import { t } from "../i18n";

type InspectorTab = "response" | "request" | "split" | "overview" | "messages";
type ReqSubTab = "params" | "headers" | "cookies" | "body";
type RespSubTab = "body" | "headers" | "cookies" | "preview";
type BodyViewMode = "pretty" | "raw" | "hex";

// Hoisted drawer/pane UI state so Dialog child re-evaluations never reset active tabs/modes
const drawerInspectorTab = signal<InspectorTab>("response");
const drawerWide = signal<boolean>(false);
const reqPaneSubTab = signal<ReqSubTab>("headers");
const respPaneSubTab = signal<RespSubTab>("body");
const payloadBodyMode = signal<BodyViewMode>("pretty");
const payloadBodyWrap = signal<boolean>(true);
const sseAggregatedMode = signal<boolean>(false);

interface FlowTableRowData {
  [key: string]: unknown;
  id: string;
  status: string;
  method: string;
  url: string;
  proto: string;
  type: string;
  size: string;
  time: string;
  process: string;
}

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function shortContentType(ct: string): string {
  const base = ct.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!base) return "--";
  if (base.includes("json")) return "json";
  if (base.includes("html")) return "html";
  if (base.includes("javascript") || base.includes("ecmascript")) return "js";
  if (base.includes("css")) return "css";
  if (base.includes("xml") || base.includes("svg")) return "xml";
  if (base.includes("event-stream")) return "sse";
  if (base.startsWith("image/")) return base.slice(6) || "img";
  if (base.startsWith("text/")) return base.slice(5) || "text";
  const slash = base.indexOf("/");
  return slash >= 0 ? base.slice(slash + 1) : base;
}

function statusTone(status: number, state: string): "success" | "warning" | "destructive" | "neutral" {
  if (state === "error" || status >= 400) return "destructive";
  if (status >= 300) return "warning";
  if (status >= 200 && status < 300) return "success";
  return "neutral";
}

function statusTextColor(status: number, state: string, dark: boolean): string {
  if (state === "error" || status >= 500 || status >= 400) {
    return dark ? "#FF6961" : "#C92A22";
  }
  if (status >= 300) return dark ? "#FF9F0A" : "#C96400";
  if (status >= 200 && status < 300) return dark ? "#30D158" : "#248A3D";
  return dark ? "#98989D" : "#5C5C62";
}

function protocolTone(proto: string): "primary" | "success" | "warning" | "neutral" {
  if (proto === "WS" || proto === "SSE") return "primary";
  if (proto === "H3->H2" || proto === "H2") return "success";
  if (proto === "TUNNEL") return "warning";
  return "neutral";
}

function methodColor(method: string, dark: boolean): string {
  switch (method.toUpperCase()) {
    case "GET":
      return dark ? "#30D158" : "#248A3D";
    case "POST":
      return dark ? "#0A84FF" : "#007AFF";
    case "PUT":
    case "PATCH":
      return dark ? "#FF9F0A" : "#C96400";
    case "DELETE":
      return dark ? "#FF6961" : "#C92A22";
    default:
      return dark ? "#98989D" : "#5C5C62";
  }
}

function formatClock(ms: number): string {
  if (!ms) return "--:--:--";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function detectBodyLanguage(
  contentType: string,
  text: string,
  hasPrettyJson: boolean,
  mode: BodyViewMode,
): { lang: string | null; badge: string } {
  if (mode === "hex") return { lang: null, badge: "HEX" };
  const ct = contentType.toLowerCase();
  if (hasPrettyJson || ct.includes("json")) return { lang: "json", badge: "JSON" };
  if (ct.includes("html")) return { lang: "html", badge: "HTML" };
  if (ct.includes("xml") || ct.includes("svg")) return { lang: "xml", badge: "XML" };
  if (ct.includes("javascript") || ct.includes("ecmascript") || ct.includes("typescript")) {
    return { lang: "javascript", badge: "JS" };
  }
  if (ct.includes("css")) return { lang: "css", badge: "CSS" };
  const trimmed = text.trimStart().toLowerCase();
  if (trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html")) {
    return { lang: "html", badge: "HTML" };
  }
  if (trimmed.startsWith("<?xml") || trimmed.startsWith("<svg")) {
    return { lang: "xml", badge: "XML" };
  }
  return { lang: null, badge: "TEXT" };
}

function toggleColumnSort(current: DataTableSort, col: DataTableColumn): DataTableSort {
  if (current.key === col.key) {
    return {
      key: col.key,
      direction: current.direction === "descending" ? "ascending" : "descending",
    };
  }
  return {
    key: col.key,
    direction:
      col.key === "id" || col.key === "size" || col.key === "time"
        ? "descending"
        : "ascending",
  };
}

function aggregateSseText(detail: CaptureFlowDetail): string {
  if (detail.sseEvents.length === 0) return "";
  const chunks: string[] = [];
  for (const ev of detail.sseEvents) {
    const raw = ev.data.trim();
    if (!raw || raw === "[DONE]") continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
      const delta = choices?.[0]?.delta as Record<string, unknown> | undefined;
      if (typeof delta?.content === "string") {
        chunks.push(delta.content);
        continue;
      }
      if (typeof parsed.delta === "string") {
        chunks.push(parsed.delta);
        continue;
      }
      if (typeof parsed.text === "string") {
        chunks.push(parsed.text);
        continue;
      }
    } catch {
      // Plain non-JSON SSE event
    }
    chunks.push(raw);
  }
  return chunks.join("");
}

function KeyValueTablePane(props: {
  entries: CaptureHeaderEntry[];
  emptyLabel: string;
}) {
  return (
    <View class="flex-1 min-h-0 flex-col">
      {props.entries.length === 0 ? (
        <View class="flex-1 items-center justify-center p-4">
          <Text class="text-[11.5px] text-[#8E8E93]">{props.emptyLabel}</Text>
        </View>
      ) : (
        <Scroll class="flex-1 min-h-0" contentClass="flex-col">
          {props.entries.map((item, idx) => (
            <View
              class={`px-3 py-1.5 flex-row items-start gap-3 border-b border-black/[0.035] dark:border-white/[0.045] ${
                idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
              }`}
            >
              <Text class="w-[180px] shrink-0 text-[12px] font-semibold text-[#515156] dark:text-[#AEAEB2]">
                {item.name}
              </Text>
              <Text class="flex-1 min-w-0 text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                {item.value || "(empty)"}
              </Text>
            </View>
          ))}
        </Scroll>
      )}
    </View>
  );
}

function PayloadCodePane(props: {
  body: CaptureFlowDetail["requestBody"];
  findPlaceholder?: string;
}) {
  const mode = payloadBodyMode;
  const wrap = payloadBodyWrap;
  const findQuery = signal<string>("");
  const searchResult = signal<EditorSearchResult>({ count: 0, current: null });
  let editorRef: EditorRef | null = null;
  const dark = () => isDark();

  const displayBody = () => {
    if (mode() === "hex") return props.body.hexPreview || "(empty)";
    if (mode() === "pretty" && props.body.prettyJson) return props.body.prettyJson;
    return props.body.text || "(empty)";
  };

  const langMeta = () =>
    detectBodyLanguage(
      props.body.contentType,
      props.body.text,
      Boolean(props.body.prettyJson),
      mode(),
    );

  return (
    <View class="flex-1 min-h-0 flex-col">
      <View class="h-[30px] px-2 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-1.5 shrink-0">
        <View class="flex-row items-center gap-1.5 shrink-0">
          <AppleSegmented<BodyViewMode>
            size="sm"
            class="w-[172px]"
            value={mode()}
            options={[
              { value: "pretty", label: "Pretty" },
              { value: "raw", label: "Raw" },
              { value: "hex", label: "Hex" },
            ]}
            onChange={(m) => mode.set(m)}
          />
          <UiBadge label={langMeta().badge} tone="neutral" />
          {Boolean(props.body.contentEncoding) && (
            <UiBadge label={props.body.contentEncoding} tone="neutral" />
          )}
          {props.body.truncated && <UiBadge label="Truncated" tone="warning" />}
        </View>

        <View class="flex-row items-center gap-1 min-w-0">
          <UiInput
            compact
            clearable
            class="w-[156px]"
            icon="search"
            value={findQuery()}
            placeholder={props.findPlaceholder ?? t("captureBodySearchPlaceholder")}
            onChange={(v) => findQuery.set(v)}
          />
          {Boolean(findQuery().trim()) && (
            <View class="flex-row items-center gap-0.5 px-1.5 h-[24px] rounded-[6px] bg-black/[0.04] dark:bg-white/[0.07]">
              <Text class="text-[10.5px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]" style={TABULAR_NUMS_STYLE}>
                {searchResult().count > 0 && searchResult().current !== null && searchResult().current !== undefined
                  ? `${searchResult().current! + 1}/${searchResult().count}`
                  : `0/${searchResult().count}`}
              </Text>
              <View
                role="button"
                accessible
                accessibilityLabel="上一个匹配"
                tooltip={<UiTooltip text="上一个匹配" placement="bottom" />}
                onPress={() => editorRef?.run("findPrevious")}
                class="p-0.5 rounded-[5px] hover:bg-black/[0.06] dark:hover:bg-white/[0.10]"
              >
                <Icon name="chevronUp" size={11} color={dark() ? "#AEAEB2" : "#515156"} />
              </View>
              <View
                role="button"
                accessible
                accessibilityLabel="下一个匹配"
                tooltip={<UiTooltip text="下一个匹配" placement="bottom" />}
                onPress={() => editorRef?.run("findNext")}
                class="p-0.5 rounded-[5px] hover:bg-black/[0.06] dark:hover:bg-white/[0.10]"
              >
                <Icon name="chevronDown" size={11} color={dark() ? "#AEAEB2" : "#515156"} />
              </View>
            </View>
          )}
          <UiToolbarIconButton
            icon="wrapText"
            active={wrap()}
            accessibilityLabel={t("captureWrapToggle")}
            tooltip={wrap() ? "关闭自动换行" : "开启自动换行"}
            onPress={() => wrap.update((w) => !w)}
          />
          {props.body.sizeBytes > 0 && (
            <UiToolbarIconButton
              icon="copy"
              accessibilityLabel={t("captureCopyBtn")}
              tooltip="复制正文"
              onPress={async () => {
                await Clipboard.writeText(displayBody());
                pushToast({ title: t("captureCopiedBody"), tone: "info" });
              }}
            />
          )}
        </View>
      </View>

      <ApiCodeEditor
        ref={(r) => {
          editorRef = r;
        }}
        value={displayBody()}
        language={langMeta().lang}
        readOnly
        softWrap={wrap()}
        class="flex-1 min-h-0 rounded-none border-0 bg-transparent text-[#1D1D1F] dark:text-[#E5E5EA] overflow-hidden"
        externalSearch={findQuery().trim() ? { query: findQuery().trim() } : null}
        onExternalSearchChange={(result) => searchResult.set(result)}
        accessibilityLabel="抓包正文代码视图"
      />
    </View>
  );
}

function ImagePreviewPane(props: { body: CaptureFlowDetail["responseBody"] }) {
  const loadError = signal<string | null>(null);
  const dark = () => isDark();
  const dimsLabel = () => {
    if (props.body.imageWidth && props.body.imageHeight) {
      return `${props.body.imageWidth} × ${props.body.imageHeight}`;
    }
    return "--";
  };

  return (
    <View class="flex-1 min-h-0 flex-col p-2.5 gap-2">
      <View class="flex-row items-center justify-between gap-2 shrink-0">
        <View class="flex-row items-center gap-1.5">
          <UiBadge label={dimsLabel()} tone="primary" />
          <UiBadge label={props.body.contentType || "image"} tone="neutral" />
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]" style={TABULAR_NUMS_STYLE}>
            {formatBytesCompact(props.body.sizeBytes)}
          </Text>
        </View>
        {Boolean(props.body.imageDataUri) && (
          <UiButton
            size="sm"
            variant="ghost"
            icon="copy"
            label="Data URI"
            onPress={async () => {
              if (props.body.imageDataUri) {
                await Clipboard.writeText(props.body.imageDataUri);
                pushToast({ title: t("captureCopiedBody"), tone: "info" });
              }
            }}
          />
        )}
      </View>

      <View
        class={`flex-1 min-h-0 rounded-[8px] border items-center justify-center p-3 overflow-hidden ${
          dark()
            ? "bg-[#141416] border-white/[0.09]"
            : "bg-[#F4F4F6] border-black/[0.07]"
        }`}
      >
        {props.body.imageDataUri && !loadError() ? (
          <Image
            src={props.body.imageDataUri}
            style={{ width: "100%", height: "100%", objectFit: "contain" }}
            onError={({ message }) => loadError.set(message)}
          />
        ) : (
          <View class="flex-col items-center gap-1.5">
            <Icon name="image" size={24} color={dark() ? "#636366" : "#8E8E93"} />
            <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] text-center">
              {loadError() ?? t("captureEmptyImagePreview")}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

function RequestSubPane(props: { detail: CaptureFlowDetail }) {
  const active = reqPaneSubTab;
  const d = () => props.detail;

  const effectiveTab = (): ReqSubTab => {
    const cur = active();
    if (cur === "params" && d().queryParams.length === 0) return "headers";
    if (cur === "cookies" && d().requestCookies.length === 0) return "headers";
    return cur;
  };

  const activeKvEntries = (): CaptureHeaderEntry[] => {
    switch (effectiveTab()) {
      case "params":
        return d().queryParams;
      case "cookies":
        return d().requestCookies;
      case "headers":
        return d().requestHeaders;
      default:
        return [];
    }
  };

  return (
    <View class="flex-1 min-h-0 flex-col bg-transparent overflow-hidden">
      <View class="h-[30px] px-2.5 border-b border-black/[0.05] dark:border-white/[0.06] bg-black/[0.02] dark:bg-white/[0.025] flex-row items-center justify-between gap-2 shrink-0">
        <View class="flex-row items-center gap-1.5">
          <Text class="text-[11px] font-bold uppercase tracking-[0.04em] text-[#515156] dark:text-[#AEAEB2]">
            {t("captureTabRequest")}
          </Text>
          <Text class="text-[10.5px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
            ↑ {formatBytesCompact(d().summary.reqBytes)}
          </Text>
        </View>
        <View class="flex-row items-center gap-0.5">
          {([
            ["params", `${t("captureTabParams")}(${d().queryParams.length})`],
            ["headers", `${t("captureTabHeaders")}(${d().requestHeaders.length})`],
            ["cookies", `${t("captureTabCookies")}(${d().requestCookies.length})`],
            ["body", t("captureTabBody")],
          ] as Array<[ReqSubTab, string]>).map(([id, label]) => {
            const selected = () => effectiveTab() === id;
            return (
              <UiButton
                size="xs"
                variant={selected() ? "tinted" : "ghost"}
                label={label}
                onPress={() => active.set(id)}
              />
            );
          })}
          {effectiveTab() !== "body" && activeKvEntries().length > 0 && (
            <UiToolbarIconButton
              icon="copy"
              accessibilityLabel="复制请求表格"
              tooltip="复制当前表格"
              onPress={async () => {
                const txt = activeKvEntries()
                  .map((h) => `${h.name}: ${h.value}`)
                  .join("\n");
                await Clipboard.writeText(txt);
                pushToast({ title: t("captureCopiedHeaders"), tone: "info" });
              }}
            />
          )}
        </View>
      </View>

      {effectiveTab() === "params" && (
        <KeyValueTablePane entries={d().queryParams} emptyLabel="No query parameters" />
      )}
      {effectiveTab() === "headers" && (
        <KeyValueTablePane entries={d().requestHeaders} emptyLabel="No request headers" />
      )}
      {effectiveTab() === "cookies" && (
        <KeyValueTablePane entries={d().requestCookies} emptyLabel="No request cookies" />
      )}
      {effectiveTab() === "body" && <PayloadCodePane body={d().requestBody} />}
    </View>
  );
}

function ResponseSubPane(props: { detail: CaptureFlowDetail }) {
  const active = respPaneSubTab;
  const d = () => props.detail;
  const hasImage = () => Boolean(d().responseBody.imageDataUri);

  const effectiveTab = (): RespSubTab => {
    const cur = active();
    if (cur === "preview" && !hasImage()) return "body";
    if (cur === "cookies" && d().responseCookies.length === 0) return "headers";
    return cur;
  };

  const tabItems = (): Array<[RespSubTab, string]> => {
    const items: Array<[RespSubTab, string]> = [
      ["body", t("captureTabBody")],
      ["headers", `${t("captureTabHeaders")}(${d().responseHeaders.length})`],
      ["cookies", `${t("captureTabCookies")}(${d().responseCookies.length})`],
    ];
    if (hasImage()) {
      items.push(["preview", t("captureTabPreview")]);
    }
    return items;
  };

  const activeKvEntries = (): CaptureHeaderEntry[] => {
    if (effectiveTab() === "headers") return d().responseHeaders;
    if (effectiveTab() === "cookies") return d().responseCookies;
    return [];
  };

  return (
    <View class="flex-1 min-h-0 flex-col bg-transparent overflow-hidden">
      <View class="h-[30px] px-2.5 border-b border-black/[0.05] dark:border-white/[0.06] bg-black/[0.02] dark:bg-white/[0.025] flex-row items-center justify-between gap-2 shrink-0">
        <View class="flex-row items-center gap-1.5">
          <Text class="text-[11px] font-bold uppercase tracking-[0.04em] text-[#515156] dark:text-[#AEAEB2]">
            {t("captureTabResponse")}
          </Text>
          <UiBadge
            label={d().summary.status > 0 ? String(d().summary.status) : d().summary.state}
            tone={statusTone(d().summary.status, d().summary.state)}
          />
          <Text class="text-[10.5px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
            ↓ {formatBytesCompact(d().summary.respBytes)} · {d().summary.durationMs}ms
          </Text>
        </View>
        <View class="flex-row items-center gap-0.5">
          {tabItems().map(([id, label]) => {
            const selected = () => effectiveTab() === id;
            return (
              <UiButton
                size="xs"
                variant={selected() ? "tinted" : "ghost"}
                label={label}
                onPress={() => active.set(id)}
              />
            );
          })}
          {(effectiveTab() === "headers" || effectiveTab() === "cookies") &&
            activeKvEntries().length > 0 && (
              <UiToolbarIconButton
                icon="copy"
                accessibilityLabel="复制响应表格"
                tooltip="复制当前表格"
                onPress={async () => {
                  const txt = activeKvEntries()
                    .map((h) => `${h.name}: ${h.value}`)
                    .join("\n");
                  await Clipboard.writeText(txt);
                  pushToast({ title: t("captureCopiedHeaders"), tone: "info" });
                }}
              />
            )}
        </View>
      </View>

      {effectiveTab() === "body" && <PayloadCodePane body={d().responseBody} />}
      {effectiveTab() === "headers" && (
        <KeyValueTablePane entries={d().responseHeaders} emptyLabel="No response headers" />
      )}
      {effectiveTab() === "cookies" && (
        <KeyValueTablePane entries={d().responseCookies} emptyLabel="No Set-Cookie headers" />
      )}
      {effectiveTab() === "preview" && <ImagePreviewPane body={d().responseBody} />}
    </View>
  );
}

function OverviewAndTimingPane(props: { detail: CaptureFlowDetail }) {
  const accent = () => useAccentPalette();
  const d = () => props.detail;
  const s = () => d().summary;

  return (
    <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-3">
      <View class="flex-col gap-1.5">
        {[
          ["URL", s().url],
          ["Method / Status", `${s().method} · ${s().status || "--"} (${s().state})`],
          ["Protocol", s().protocol],
          ["Content-Type", s().contentType || "--"],
          [
            t("captureProcessLabel"),
            s().processName
              ? `${s().processName}${s().processPid ? ` (PID ${s().processPid})` : ""}`
              : t("captureUnknownProcess"),
          ],
          ["Payload", `↑ ${formatBytesCompact(s().reqBytes)} · ↓ ${formatBytesCompact(s().respBytes)}`],
          ["Time", formatClock(s().startedAtMs)],
        ].map(([k, v]) => (
          <View class="flex-row items-start justify-between gap-3 py-1 border-b border-black/[0.04] dark:border-white/[0.05]">
            <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D] shrink-0">
              {k}
            </Text>
            <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] text-right flex-1 min-w-0">
              {v}
            </Text>
          </View>
        ))}

        {s().protocol === "TUNNEL" && (
          <View class="mt-1 p-2.5 rounded-[9px] bg-[#FF9500]/10 border border-[#FF9500]/25">
            <Text class="text-[11.5px] text-[#B25A00] dark:text-[#FF9F0A]">
              {t("captureTunnelNotice")}
            </Text>
          </View>
        )}

        {Boolean(s().error) && (
          <View class="mt-1 p-2.5 rounded-[9px] bg-[#FF3B30]/10 border border-[#FF3B30]/25">
            <Text class="text-[11.5px] text-[#C92A22] dark:text-[#FF6961]">{s().error}</Text>
          </View>
        )}
      </View>

      <View class="h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />

      <View class="flex-col gap-2">
        <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          {t("captureTabTiming")}
        </Text>
        {[
          ["DNS / TCP Connect", d().timing.dnsTcpMs, "#007AFF"],
          ["TLS Handshake", d().timing.tlsMs, "#AF52DE"],
          ["TTFB (Wait)", d().timing.ttfbMs, "#FF9500"],
          ["Body Download", d().timing.downloadMs, "#34C759"],
          ["Total Duration", d().timing.totalMs, accent().solid],
        ].map(([label, val, color]) => {
          const total = Math.max(1, d().timing.totalMs);
          const pct = Math.min(100, Math.max(4, Math.round(((val as number) / total) * 100)));
          return (
            <View class="flex-col gap-1">
              <View class="flex-row items-center justify-between">
                <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D]">{label as string}</Text>
                <Text
                  class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  style={TABULAR_NUMS_STYLE}
                >
                  {val as number} ms
                </Text>
              </View>
              <View class="h-[6px] rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
                <View
                  class="h-full rounded-full"
                  style={{ width: `${pct}%`, backgroundColor: color as string }}
                />
              </View>
            </View>
          );
        })}
      </View>

      {d().scriptLogs && d().scriptLogs.length > 0 && (
        <>
          <View class="h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />
          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              抓包脚本控制台日志 ({d().scriptLogs.length})
            </Text>
            {d().scriptLogs.map((log) => (
              <View class="px-2.5 py-1.5 rounded-[7px] bg-black/[0.03] dark:bg-white/[0.04] flex-row items-start justify-between gap-2">
                <Text
                  class={`text-[11px] font-mono flex-1 min-w-0 ${
                    log.level === "error"
                      ? "text-[#FF3B30] dark:text-[#FF453A]"
                      : log.level === "warn"
                        ? "text-[#C96400] dark:text-[#FF9F0A]"
                        : "text-[#1D1D1F] dark:text-[#E5E5EA]"
                  }`}
                >
                  {log.message}
                </Text>
                <Text class="text-[10px] text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                  +{log.elapsedMs}ms
                </Text>
              </View>
            ))}
          </View>
        </>
      )}
    </Scroll>
  );
}

function MessagesStreamPane(props: { detail: CaptureFlowDetail }) {
  const sseAggregated = sseAggregatedMode;
  const d = () => props.detail;

  return (
    <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-2">
      {d().wsFrames.length > 0 && (
        <>
          <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            WebSocket Frames ({d().wsFrames.length})
          </Text>
          {d().wsFrames.map((f) => (
            <View class="p-2 rounded-[9px] border border-black/[0.06] dark:border-white/[0.08] flex-col gap-1">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-1.5">
                  <UiBadge
                    label={f.direction === "send" ? "↑ SEND" : "↓ RECV"}
                    tone={f.direction === "send" ? "success" : "primary"}
                  />
                  <UiBadge label={f.opcode} tone="neutral" />
                  <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]" style={TABULAR_NUMS_STYLE}>
                    {formatBytesCompact(f.length)}
                  </Text>
                </View>
                <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#98989D]" style={TABULAR_NUMS_STYLE}>
                  {formatClock(f.timestampMs)}
                </Text>
              </View>
              <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA]">
                {f.preview || "(empty)"}
              </Text>
            </View>
          ))}
        </>
      )}

      {d().sseEvents.length > 0 && (
        <>
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              SSE Events ({d().sseEvents.length})
            </Text>
            <UiButton
              size="sm"
              variant={sseAggregated() ? "primary" : "secondary"}
              label={sseAggregated() ? t("captureSseRawEvents") : t("captureSseAggregate")}
              onPress={() => sseAggregated.update((v) => !v)}
            />
          </View>
          {sseAggregated() ? (
            <View class="p-2.5 rounded-[9px] bg-[#F7F7F9] dark:bg-[#18181A] border border-black/[0.06] dark:border-white/[0.08]">
              <Text class="text-[12px] leading-[18px] text-[#1D1D1F] dark:text-[#E5E5EA]">
                {aggregateSseText(d()) || "(empty)"}
              </Text>
            </View>
          ) : (
            d().sseEvents.map((ev) => (
              <View class="p-2 rounded-[9px] border border-black/[0.06] dark:border-white/[0.08] flex-col gap-1">
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-1.5">
                    <UiBadge label={ev.event ?? "message"} tone="primary" />
                    {Boolean(ev.id) && (
                      <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#98989D]">#{ev.id}</Text>
                    )}
                  </View>
                  <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#98989D]" style={TABULAR_NUMS_STYLE}>
                    {formatClock(ev.timestampMs)}
                  </Text>
                </View>
                <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA]">
                  {ev.data}
                </Text>
              </View>
            ))
          )}
        </>
      )}

      {d().wsFrames.length === 0 && d().sseEvents.length === 0 && (
        <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D] py-4 text-center">
          {t("captureNoMessagesYet")}
        </Text>
      )}
    </Scroll>
  );
}

function FlowInspectorDrawerBody(props: {
  getDetail: () => CaptureFlowDetail;
  hasPrev: () => boolean;
  hasNext: () => boolean;
  onPrev: () => void;
  onNext: () => void;
  wide: () => boolean;
  onToggleWide: () => void;
}) {
  const inspectorTab = drawerInspectorTab;
  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const det = props.getDetail;
  const s = () => det().summary;
  const hasMessages = () => {
    const d = det();
    const sum = d.summary;
    return (
      d.wsFrames.length > 0 ||
      d.sseEvents.length > 0 ||
      sum.protocol === "WS" ||
      sum.protocol === "SSE"
    );
  };

  const tabOptions = (): Array<{ value: InspectorTab; label: string; testID: string }> => {
    const d = det();
    const base: Array<{ value: InspectorTab; label: string; testID: string }> = [
      { value: "response", label: t("captureTabResponse"), testID: "capture-tab-response" },
      { value: "request", label: t("captureTabRequest"), testID: "capture-tab-request" },
      { value: "split", label: t("captureInspectorSplitTab"), testID: "capture-tab-split" },
      { value: "overview", label: t("captureInspectorOverviewTiming"), testID: "capture-tab-overview" },
    ];
    if (hasMessages()) {
      base.push({
        value: "messages",
        label: `WS/SSE (${d.wsFrames.length + d.sseEvents.length})`,
        testID: "capture-tab-messages",
      });
    }
    return base;
  };

  const activeTab = (): InspectorTab =>
    inspectorTab() === "messages" && !hasMessages() ? "response" : inspectorTab();

  return (
    <View class="flex-1 min-h-0 flex-col">
      {/* Drawer Header: Row 1 Stepping + Badges + Actions | Row 2 Full-Width URL | Row 3 Reqable-style Tab Bar */}
      <View class="px-3.5 pt-2.5 border-b border-black/[0.06] dark:border-white/[0.08] flex-col gap-2 shrink-0">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            <View class="flex-row items-center gap-0.5 pr-1 border-r border-black/[0.08] dark:border-white/[0.10] shrink-0">
              <UiToolbarIconButton
                testID="capture-drawer-prev"
                icon="chevronUp"
                disabled={!props.hasPrev()}
                accessibilityLabel={t("captureInspectorPrevFlow")}
                tooltip={t("captureInspectorPrevFlow")}
                onPress={props.onPrev}
              />
              <UiToolbarIconButton
                testID="capture-drawer-next"
                icon="chevronDown"
                disabled={!props.hasNext()}
                accessibilityLabel={t("captureInspectorNextFlow")}
                tooltip={t("captureInspectorNextFlow")}
                onPress={props.onNext}
              />
            </View>
            <UiBadge label={`#${s().id}`} tone="neutral" />
            <Text class="text-[12.5px] font-bold shrink-0" style={{ color: methodColor(s().method, dark()) }}>
              {s().method}
            </Text>
            <UiBadge
              label={s().status > 0 ? String(s().status) : s().state}
              tone={statusTone(s().status, s().state)}
            />
            <UiBadge label={s().protocol} tone={protocolTone(s().protocol)} />
            <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] shrink-0" style={TABULAR_NUMS_STYLE}>
              ↓ {formatBytesCompact(s().respBytes)} · {s().state === "active" ? "..." : `${s().durationMs}ms`}
            </Text>
            {Boolean(s().processName) && (
              <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] truncate ml-0.5">
                · {s().processName}
              </Text>
            )}
          </View>

          <View class="flex-row items-center gap-0.5 shrink-0">
            <UiToolbarIconButton
              testID="capture-inspector-repeat"
              icon="rotateCcw"
              tone="accent"
              disabled={replayBusy()}
              accessibilityLabel={t("captureActionRepeat")}
              tooltip={t("captureActionRepeat")}
              onPress={() => void repeatFlowAction(s().id)}
            />
            <UiToolbarIconButton
              testID="capture-inspector-edit"
              icon="edit"
              accessibilityLabel={t("captureActionEditRepeat")}
              tooltip={t("captureActionEditRepeat")}
              onPress={() => openEditRepeatDialog(det())}
            />
            <UiToolbarIconButton
              testID="capture-inspector-to-api"
              icon="send"
              tone="accent"
              accessibilityLabel={t("captureActionSendToApi")}
              tooltip={t("captureActionSendToApi")}
              onPress={() => openCapturedFlowInApiLab(det())}
            />
            <UiToolbarIconButton
              testID="capture-inspector-curl"
              icon="copy"
              accessibilityLabel={t("captureActionCopyCurl")}
              tooltip={t("captureActionCopyCurl")}
              onPress={() => void copyCaptureCurlAction(s().id)}
            />
            <UiMenu
              align="end"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="更多抓包操作"
                  tooltip={<UiTooltip text="更多抓包操作" placement="bottom" />}
                  class="h-[28px] w-[28px] rounded-[7px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
                >
                  <Icon name="moreHorizontal" size={14} color={dark() ? "#AEAEB2" : "#515156"} />
                </View>
              }
            >
              <UiMenuItem
                label={t("captureActionSendToApi")}
                icon="send"
                onSelect={() => openCapturedFlowInApiLab(det())}
              />
              <UiMenuItem
                label={t("captureActionSaveToApi")}
                icon="folder"
                onSelect={() => saveCapturedFlowToApiCollection(det())}
              />
              <UiMenuItem
                label={t("captureActionCopyUrl")}
                icon="copy"
                onSelect={async () => {
                  await Clipboard.writeText(s().url);
                  pushToast({ title: t("captureActionCopyUrl"), description: s().url, tone: "info" });
                }}
              />
              <UiMenuSeparator />
              {Boolean(s().processName) && (
                <UiMenuItem
                  label={t("captureActionShapeProcess")}
                  icon="zap"
                  onSelect={() => shapeProcessFromCapture(s().processName, s().processPath)}
                />
              )}
              {Boolean(s().host) && (
                <UiMenuItem
                  label={t("captureActionShapeHost")}
                  icon="filter"
                  onSelect={() => shapeHostFromCapture(s().host)}
                />
              )}
              {Boolean(s().host) && (
                <UiMenuItem
                  label={t("captureActionBypassHost")}
                  icon="shield"
                  onSelect={() => addBypassHostFromCapture(s().host)}
                />
              )}
              <UiMenuSeparator />
              <UiMenuItem
                label="删除此条记录"
                icon="trash"
                destructive
                onSelect={() => deleteCaptureFlowAction(s().id)}
              />
            </UiMenu>

            <UiToolbarIconButton
              testID="capture-drawer-wide"
              icon="columns"
              active={props.wide()}
              accessibilityLabel={t("captureInspectorWideToggle")}
              tooltip={props.wide() ? "恢复标准详情宽度" : "加宽详情浮窗"}
              onPress={props.onToggleWide}
            />
            <UiToolbarIconButton
              testID="capture-drawer-close"
              icon="x"
              accessibilityLabel="关闭详情"
              tooltip="关闭详情浮窗 (Esc)"
              onPress={() => selectCaptureFlowAction(null)}
            />
          </View>
        </View>

        {/* Row 2: Full-width URL Bar */}
        <View class="flex-row items-center gap-1.5 px-2.5 h-[28px] rounded-[8px] bg-black/[0.035] dark:bg-white/[0.05] min-w-0">
          <Text class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
            {s().url}
          </Text>
          <View
            role="button"
            accessible
            accessibilityLabel={t("captureActionCopyUrl")}
            tooltip={<UiTooltip text={t("captureActionCopyUrl")} placement="bottom" />}
            onPress={async () => {
              await Clipboard.writeText(s().url);
              pushToast({ title: t("captureActionCopyUrl"), description: s().url, tone: "info" });
            }}
            class="p-0.5 rounded-[5px] hover:bg-black/[0.06] dark:hover:bg-white/[0.10] shrink-0"
          >
            <Icon name="copy" size={12} color={dark() ? "#98989D" : "#5C5C62"} />
          </View>
        </View>

        {/* Row 3: Direct Reactive Tabs (Zero onLayout Race) */}
        <View class="flex-row items-center gap-1">
          {tabOptions().map((tab) => {
            const selected = () => activeTab() === tab.value;
            return (
              <View
                testID={tab.testID}
                role="tab"
                accessible
                accessibilityLabel={tab.label}
                onPress={() => inspectorTab.set(tab.value)}
                class={`relative px-3 h-[30px] items-center justify-center rounded-t-[7px] transition-colors ${
                  selected()
                    ? "bg-black/[0.05] dark:bg-white/[0.08]"
                    : "hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                }`}
              >
                <Text
                  class={`text-[12px] ${
                    selected()
                      ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                      : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                  }`}
                >
                  {tab.label}
                </Text>
                {selected() && (
                  <View
                    class="absolute left-2 right-2 bottom-0 h-[2px] rounded-full"
                    style={{ backgroundColor: accent().solid }}
                  />
                )}
              </View>
            );
          })}
        </View>
      </View>

      {/* Full-Height Body (Response default, Request, Side-by-Side Split, Overview & Timing, WS/SSE) */}
      {activeTab() === "response" && <ResponseSubPane detail={det()} />}
      {activeTab() === "request" && <RequestSubPane detail={det()} />}
      {activeTab() === "split" && (
        <UiSplitPaneGroup axis="horizontal" class="flex-1 min-h-0">
          <UiSplitPane minSize={260}>
            <RequestSubPane detail={det()} />
          </UiSplitPane>
          <UiSplitPane minSize={260}>
            <ResponseSubPane detail={det()} />
          </UiSplitPane>
        </UiSplitPaneGroup>
      )}
      {activeTab() === "overview" && <OverviewAndTimingPane detail={det()} />}
      {activeTab() === "messages" && <MessagesStreamPane detail={det()} />}
    </View>
  );
}

function FlowInspectorDrawer(props: {
  getDetail: () => CaptureFlowDetail | null;
  hasPrev: () => boolean;
  hasNext: () => boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  const wideDrawer = drawerWide;
  const hasDetail = computed(() => Boolean(props.getDetail()));
  const drawerOpen = computed(() => hasDetail() && !replayDialogOpen());

  effect(() => {
    if (selectedFlowId() === null) {
      drawerInspectorTab.set("response");
      reqPaneSubTab.set("headers");
      respPaneSubTab.set("body");
      payloadBodyMode.set("pretty");
      payloadBodyWrap.set(true);
      sseAggregatedMode.set(false);
    }
  });

  return (
    <UiFloatingDrawer
      open={drawerOpen()}
      onClose={() => selectCaptureFlowAction(null)}
      accessibilityLabel="抓包请求详情"
      widthClass={wideDrawer() ? "w-[1060px] max-w-[94%]" : "w-[740px] max-w-[84%]"}
    >
      {hasDetail() && (
        <FlowInspectorDrawerBody
          getDetail={() => props.getDetail()!}
          hasPrev={props.hasPrev}
          hasNext={props.hasNext}
          onPrev={props.onPrev}
          onNext={props.onNext}
          wide={() => wideDrawer()}
          onToggleWide={() => wideDrawer.update((w) => !w)}
        />
      )}
    </UiFloatingDrawer>
  );
}

function EditRepeatDialog() {
  const draft = () => replayDraft();
  const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

  return (
    <UiDialog
      open={replayDialogOpen()}
      onOpenChange={(o) => replayDialogOpen.set(o)}
      title={t("captureReplayTitle")}
      widthClass="w-[680px] max-w-[95%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-center gap-2 flex-wrap">
          <AppleSegmented<string>
            size="sm"
            class="w-[310px] shrink-0"
            value={METHODS.includes(draft().method) ? draft().method : "GET"}
            options={METHODS.map((m) => ({ value: m, label: m }))}
            onChange={(m) => replayDraft.update((prev) => ({ ...prev, method: m }))}
          />
          <UiInput
            class="flex-1 min-w-[240px]"
            code
            value={draft().url}
            placeholder="https://api.example.com/v1/..."
            onChange={(v) => replayDraft.update((prev) => ({ ...prev, url: v }))}
          />
        </View>

        <View class="flex-col gap-1">
          <Text class="text-[11.5px] font-semibold text-[#515156] dark:text-[#AEAEB2]">
            {t("captureReplayHeadersLabel")}
          </Text>
          <View class="h-[110px] flex-col">
            <ApiCodeEditor
              value={draft().headersText}
              softWrap
              onChange={({ value }) => replayDraft.update((prev) => ({ ...prev, headersText: value }))}
              accessibilityLabel={t("captureReplayHeadersLabel")}
            />
          </View>
        </View>

        <View class="flex-col gap-1">
          <Text class="text-[11.5px] font-semibold text-[#515156] dark:text-[#AEAEB2]">
            {t("captureReplayBodyLabel")}
          </Text>
          <View class="h-[170px] flex-col">
            <ApiCodeEditor
              value={draft().body}
              language="json"
              softWrap
              showStatusBar
              onChange={({ value }) => replayDraft.update((prev) => ({ ...prev, body: value }))}
              accessibilityLabel={t("captureReplayBodyLabel")}
            />
          </View>
        </View>

        <View class="flex-row items-center justify-end gap-2 pt-1">
          <UiButton
            size="sm"
            variant="ghost"
            label={t("commonCancel")}
            onPress={() => replayDialogOpen.set(false)}
          />
          <UiButton
            size="sm"
            variant="primary"
            icon="send"
            disabled={replayBusy()}
            label={t("captureReplaySendBtn")}
            onPress={() => void sendEditedReplayAction()}
          />
        </View>
      </View>
    </UiDialog>
  );
}

function HarImportDialog() {
  const harText = signal<string>("");

  return (
    <UiDialog
      open={harImportDialogOpen()}
      onOpenChange={(o) => harImportDialogOpen.set(o)}
      title={t("captureImportHarTitle")}
      widthClass="w-[620px] max-w-[95%]"
    >
      <View class="flex-col gap-3">
        <Text class="text-[12px] leading-[17px] text-[#5C5C62] dark:text-[#98989D]">
          {t("captureImportHarHint")}
        </Text>

        <View class="h-[210px] flex-col">
          <ApiCodeEditor
            value={harText()}
            language="json"
            softWrap
            showStatusBar
            placeholder='{"log":{"version":"1.2","entries":[...]}}'
            onChange={({ value }) => harText.set(value)}
            accessibilityLabel={t("captureImportHarTitle")}
          />
        </View>

        <View class="flex-row items-center justify-between gap-2">
          <UiButton
            size="sm"
            variant="secondary"
            icon="copy"
            label={t("captureImportHarPasteBtn")}
            onPress={async () => {
              const clip = await Clipboard.readText();
              if (clip) harText.set(clip);
            }}
          />
          <View class="flex-row items-center gap-2">
            <UiButton
              size="sm"
              variant="ghost"
              label={t("commonCancel")}
              onPress={() => harImportDialogOpen.set(false)}
            />
            <UiButton
              size="sm"
              variant="primary"
              icon="upload"
              disabled={!harText().trim()}
              label={t("captureImportHarSubmit")}
              onPress={() => {
                if (importCaptureHarAction(harText())) {
                  harText.set("");
                }
              }}
            />
          </View>
        </View>
      </View>
    </UiDialog>
  );
}

function CaCertDialog() {
  const st = () => captureStatus();
  const dark = () => isDark();

  return (
    <UiDialog
      open={caDialogOpen()}
      onOpenChange={(o) => caDialogOpen.set(o)}
      title={t("captureCaDialogTitle")}
      widthClass="w-[500px] max-w-[94%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-start justify-between gap-2.5 p-2.5 rounded-[10px] bg-black/[0.03] dark:bg-white/[0.05]">
          <View class="flex-row items-start gap-2 min-w-0 flex-1">
            <View class="mt-1 shrink-0">
              <UiStatusDot tone={st().caTrusted ? "success" : "warning"} />
            </View>
            <Text class="flex-1 min-w-0 text-[12.5px] leading-[18px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
              {st().caTrusted ? t("captureCaTrustedDesc") : t("captureCaUntrustedDesc")}
            </Text>
          </View>
          <View class="shrink-0">
            <UiBadge
              label={st().caTrusted ? t("captureCaTrusted") : t("captureCaUntrusted")}
              tone={st().caTrusted ? "success" : "warning"}
            />
          </View>
        </View>

        <View class="flex-col gap-1">
          <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
            {t("captureCaCertPath")}
          </Text>
          <View class="px-2.5 py-2 rounded-[8px] bg-black/[0.03] dark:bg-white/[0.05] w-full">
            <Text class="text-[11.5px] font-mono leading-[16px] text-[#1D1D1F] dark:text-[#E5E5EA]">
              {st().caCertPath || "--"}
            </Text>
          </View>
          {Boolean(st().caThumbprint) && (
            <Text class="text-[10.5px] font-mono text-[#5C5C62] dark:text-[#8E8E93]">
              SHA-1: {st().caThumbprint}
            </Text>
          )}
        </View>

        <View class="flex-row items-center gap-2 flex-wrap">
          <UiButton
            size="sm"
            variant={st().caTrusted ? "secondary" : "primary"}
            icon="shield"
            disabled={captureBusy()}
            label={t("captureCaInstallBtn")}
            onPress={() => void installCaptureCaAction()}
          />
          {st().caTrusted && (
            <UiButton
              size="sm"
              variant="destructive"
              icon="trash"
              disabled={captureBusy()}
              label={t("captureCaUninstallBtn")}
              onPress={() => void uninstallCaptureCaAction()}
            />
          )}
          <UiButton
            size="sm"
            variant="ghost"
            icon="rotateCcw"
            label={t("captureCaRecheckBtn")}
            onPress={() => void refreshCaptureCaStatusAction()}
          />
          <UiButton
            size="sm"
            variant="ghost"
            icon="copy"
            label={t("captureCaCopyCliEnv")}
            onPress={async () => {
              const pemPath = st().caCertPath.replace(/miowire-ca\.cer$/i, "miowire-ca-cert.pem");
              await Clipboard.writeText(`$env:NODE_EXTRA_CA_CERTS="${pemPath}"\n$env:SSL_CERT_FILE="${pemPath}"`);
              pushToast({ title: t("captureCaEnvCopied"), tone: "success" });
            }}
          />
        </View>

        <Text class={`text-[11px] leading-[16px] ${dark() ? "text-[#98989D]" : "text-[#5C5C62]"}`}>
          {t("captureCaZeroIntrusiveHint")}
        </Text>
      </View>
    </UiDialog>
  );
}

function UpstreamProxyDialog() {
  const cfg = () => captureConfig();
  const bypassText = () => cfg().bypassHosts.join(", ");

  return (
    <UiDialog
      open={upstreamDialogOpen()}
      onOpenChange={(o) => upstreamDialogOpen.set(o)}
      title={t("captureOptionsDialogTitle")}
      widthClass="w-[540px] max-w-[95%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t("capturePortLabel")}
          </Text>
          <UiNumberInput
            value={cfg().port}
            min={1024}
            max={65535}
            step={1}
            class="w-[120px]"
            accessibilityLabel={t("capturePortLabel")}
            onChange={(v) => {
              if (v !== null) updateCaptureConfigAction({ port: Math.round(v) });
            }}
          />
        </View>

        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t("captureSysProxySwitch")}
          </Text>
          <UiSwitch
            checked={cfg().systemProxy}
            accessibilityLabel={t("captureSysProxySwitch")}
            onChange={(v) => updateCaptureConfigAction({ systemProxy: v })}
          />
        </View>

        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t("captureDecryptHttpsSwitch")}
          </Text>
          <UiSwitch
            checked={cfg().decryptHttps}
            accessibilityLabel={t("captureDecryptHttpsSwitch")}
            onChange={(v) => updateCaptureConfigAction({ decryptHttps: v })}
          />
        </View>

        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t("captureStripAltSvcSwitch")}
          </Text>
          <UiSwitch
            checked={cfg().stripAltSvc}
            accessibilityLabel={t("captureStripAltSvcSwitch")}
            onChange={(v) => updateCaptureConfigAction({ stripAltSvc: v })}
          />
        </View>

        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
            <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
              {t("captureBlockQuicSwitch")}
            </Text>
            <UiHelpPopover
              title={t("captureBlockQuicSwitch")}
              content={t("captureBlockQuicHelp")}
            />
            {cfg().blockQuicUdp443 && !driverStatus().active && !driverStatus().helperRegistered && (
              <UiBadge label={t("captureBlockQuicNeedsDriver")} tone="warning" />
            )}
          </View>
          <UiSwitch
            checked={cfg().blockQuicUdp443}
            accessibilityLabel="抓包设置强制 QUIC 降级"
            onChange={(v) => updateCaptureConfigAction({ blockQuicUdp443: v })}
          />
        </View>

        <View class="h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />

        <View class="flex-col gap-2">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t("captureUpstreamTitle")}
            </Text>
            <UiButton
              size="sm"
              variant="secondary"
              icon="search"
              label={t("captureDetectUpstreamBtn")}
              onPress={() => void detectLocalUpstreamsAction()}
            />
          </View>

          <AppleSegmented<"direct" | "http" | "socks5">
            size="sm"
            class="w-full"
            value={cfg().upstreamMode}
            options={[
              { value: "direct", label: t("captureUpstreamDirect") },
              { value: "http", label: "HTTP Proxy" },
              { value: "socks5", label: "SOCKS5" },
            ]}
            onChange={(m) => updateCaptureConfigAction({ upstreamMode: m })}
          />

          {detectedUpstreams().length > 0 && (
            <View class="flex-row items-center gap-1.5 flex-wrap">
              {detectedUpstreams().map((u) => (
                <UiButton
                  size="sm"
                  variant="tinted"
                  label={`${u.label} (:${u.port})`}
                  onPress={() =>
                    updateCaptureConfigAction({
                      upstreamMode: u.protocol === "socks5" ? "socks5" : "http",
                      upstreamHost: u.host,
                      upstreamPort: u.port,
                    })
                  }
                />
              ))}
            </View>
          )}

          {cfg().upstreamMode !== "direct" && (
            <View class="flex-row items-center gap-2">
              <UiInput
                class="flex-1"
                value={cfg().upstreamHost}
                placeholder="127.0.0.1"
                code
                onChange={(v) => updateCaptureConfigAction({ upstreamHost: v })}
              />
              <UiNumberInput
                value={cfg().upstreamPort}
                min={1}
                max={65535}
                step={1}
                class="w-[104px]"
                onChange={(v) => {
                  if (v !== null) updateCaptureConfigAction({ upstreamPort: Math.round(v) });
                }}
              />
            </View>
          )}
        </View>

        <View class="flex-col gap-1">
          <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#98989D]">
            {t("captureBypassHostsLabel")}
          </Text>
          <UiInput
            value={bypassText()}
            placeholder="*.apple.com, *.icloud.com"
            code
            onChange={(v) => {
              const items = v
                .split(/[\n,]/)
                .map((x) => x.trim())
                .filter(Boolean);
              updateCaptureConfigAction({ bypassHosts: items });
            }}
          />
        </View>
      </View>
    </UiDialog>
  );
}

const CAPTURE_SCRIPT_TEMPLATES: Array<{
  label: string;
  phase: CaptureScriptRuleConfig["phase"];
  pattern: string;
  script: string;
}> = [
  {
    label: "注入鉴权签名头",
    phase: "request",
    pattern: "*",
    script: [
      "async function onRequest(ctx) {",
      '  const sig = ctx.crypto.hmacSha256("demo-secret", ctx.request.url);',
      '  ctx.request.headers.set("X-MioWire-Sig", sig);',
      '  console.log("已签名请求:", ctx.request.method, ctx.request.url);',
      "}",
    ].join("\n"),
  },
  {
    label: "本地 Mock JSON",
    phase: "request",
    pattern: "*/mock/*",
    script: [
      "async function onRequest(ctx) {",
      "  ctx.respond({",
      "    status: 200,",
      "    json: { ok: true, id: ctx.mock.uuid(), message: \"MioWire Mock Response\" },",
      "  });",
      "}",
    ].join("\n"),
  },
  {
    label: "改写响应体 JSON",
    phase: "response",
    pattern: "*",
    script: [
      "async function onResponse(ctx) {",
      "  try {",
      "    const data = ctx.response.json();",
      '    if (data && typeof data === "object") {',
      "      data._patchedByMioWire = true;",
      "      ctx.response.setJson(data);",
      "    }",
      "  } catch (_) {}",
      "}",
    ].join("\n"),
  },
  {
    label: "重定向到本地服务",
    phase: "request",
    pattern: "https://api.example.com/*",
    script: [
      "async function onRequest(ctx) {",
      '  ctx.request.url = ctx.request.url.replace("https://api.example.com", "http://127.0.0.1:8080");',
      '  console.log("已重定向:", ctx.request.url);',
      "}",
    ].join("\n"),
  },
];

function CaptureScriptsDialog() {
  const rules = () => captureConfig().scriptRules;
  const activeRule = () => {
    const sel = selectedCaptureScriptId();
    return rules().find((r) => r.id === sel) ?? rules()[0] ?? null;
  };
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";

  return (
    <UiDialog
      open={captureScriptDialogOpen()}
      onOpenChange={(o) => captureScriptDialogOpen.set(o)}
      title="抓包流量重写与本地 Mock 脚本"
      widthClass="w-[820px] max-w-[96%]"
    >
      <View class="h-[460px] flex-row gap-3 min-h-0">
        {/* Left: Rule List */}
        <View class={`w-[228px] shrink-0 rounded-[9px] border ${borderCls} flex-col overflow-hidden bg-black/[0.015] dark:bg-white/[0.02]`}>
          <View class={`h-[34px] px-2.5 border-b ${borderCls} flex-row items-center justify-between shrink-0`}>
            <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              重写规则 ({rules().length})
            </Text>
            <UiButton
              size="xs"
              variant="primary"
              icon="plus"
              label="新建规则"
              accessibilityLabel="新建抓包脚本规则"
              onPress={() => addCaptureScriptRule()}
            />
          </View>

          <Scroll class="flex-1 min-h-0" contentClass="p-1.5 flex-col gap-1">
            {rules().length === 0 ? (
              <View class="p-3 flex-col gap-1.5">
                <Text class="text-[11.5px] leading-[17px] text-[#5C5C62] dark:text-[#98989D]">
                  暂未配置抓包脚本；点击右上角「新建规则」或直接在右侧一键应用常用模板。
                </Text>
              </View>
            ) : (
              rules().map((r) => {
                const selected = () => activeRule()?.id === r.id;
                return (
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={`选择抓包规则 ${r.name}`}
                    onPress={() => selectedCaptureScriptId.set(r.id)}
                    class={`px-2 py-1.5 rounded-[7px] flex-row items-center justify-between gap-1.5 ${
                      selected()
                        ? "bg-[#007AFF]/14 dark:bg-[#0A84FF]/22"
                        : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    }`}
                  >
                    <View class="flex-col min-w-0 flex-1">
                      <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                        {r.name}
                      </Text>
                      <Text class="text-[10px] font-mono text-[#8E8E93] truncate">
                        {r.phase} · {r.urlPattern || "*"}
                      </Text>
                    </View>
                    <UiSwitch
                      checked={r.enabled}
                      accessibilityLabel={`启用规则 ${r.name}`}
                      onChange={(enabled) => updateCaptureScriptRule(r.id, { enabled })}
                    />
                  </View>
                );
              })
            )}
          </Scroll>
        </View>

        {/* Right: Rule Editor */}
        <View class="flex-1 min-w-0 flex-col gap-2 min-h-0">
          <View class="flex-row items-center gap-1 flex-wrap shrink-0">
            <Text class="text-[11px] text-[#8E8E93] mr-1">快捷模板:</Text>
            {CAPTURE_SCRIPT_TEMPLATES.map((tpl) => (
              <UiButton
                size="xs"
                variant="secondary"
                label={tpl.label}
                onPress={() => {
                  const cur = activeRule();
                  if (!cur) {
                    addCaptureScriptRule({
                      name: tpl.label,
                      phase: tpl.phase,
                      urlPattern: tpl.pattern,
                      script: tpl.script,
                    });
                  } else {
                    updateCaptureScriptRule(cur.id, {
                      phase: tpl.phase,
                      urlPattern: tpl.pattern,
                      script: tpl.script,
                    });
                  }
                }}
              />
            ))}
          </View>

          {(() => {
            const r = activeRule();
            if (!r) {
              return (
                <View class={`flex-1 rounded-[9px] border ${borderCls} items-center justify-center p-6 flex-col gap-2`}>
                  <Text class="text-[12.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                    点击左侧「新建规则」或上方任意快捷模板开始编写抓包脚本
                  </Text>
                </View>
              );
            }
            return (
              <View class="flex-1 min-h-0 flex-col gap-2">
                <View class="flex-row items-center gap-2 shrink-0">
                  <UiInput
                    compact
                    class="w-[156px]"
                    value={r.name}
                    placeholder="规则名称"
                    accessibilityLabel="抓包规则名称"
                    onChange={(name) => updateCaptureScriptRule(r.id, { name })}
                  />
                  <UiInput
                    compact
                    code
                    class="flex-1 min-w-0"
                    value={r.urlPattern}
                    placeholder="URL 通配符（如 *api.example.com/* 或 *）"
                    accessibilityLabel="抓包规则 URL 匹配"
                    onChange={(urlPattern) => updateCaptureScriptRule(r.id, { urlPattern })}
                  />
                  <AppleSegmented<"request" | "response" | "both">
                    size="sm"
                    class="w-[164px] shrink-0"
                    value={r.phase}
                    options={[
                      { value: "request", label: "请求" },
                      { value: "response", label: "响应" },
                      { value: "both", label: "双向" },
                    ]}
                    onChange={(phase) => updateCaptureScriptRule(r.id, { phase })}
                  />
                  <UiToolbarIconButton
                    icon="trash"
                    accessibilityLabel={`删除抓包规则 ${r.name}`}
                    tooltip="删除规则"
                    onPress={() => deleteCaptureScriptRule(r.id)}
                  />
                </View>

                <View class="flex-1 min-h-0 flex-col">
                  <ApiCodeEditor
                    value={r.script}
                    language="javascript"
                    scriptScope="capture"
                    softWrap
                    showStatusBar
                    placeholder="// 编写 async function onRequest(ctx) 或 async function onResponse(ctx)"
                    onChange={({ value }) => updateCaptureScriptRule(r.id, { script: value })}
                    accessibilityLabel="抓包重写脚本编辑器"
                  />
                </View>
              </View>
            );
          })()}
        </View>
      </View>
    </UiDialog>
  );
}

export function CapturePage() {
  const st = () => captureStatus();
  const cfg = () => captureConfig();
  const detail = () => selectedFlowDetail();
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  const expandedHosts = signal<string[]>([]);
  let flowTableRef: DataTableRef | null = null;

  const sortedFlows = computed<CaptureFlowSummary[]>(() => {
    const sort = captureSort();
    const dir = sort.direction === "ascending" ? 1 : -1;
    const list = [...captureFlows()];
    list.sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "status":
          cmp = a.status - b.status;
          break;
        case "method":
          cmp = a.method.localeCompare(b.method);
          break;
        case "proto":
          cmp = a.protocol.localeCompare(b.protocol);
          break;
        case "url":
          cmp = `${a.host}${a.path}`.localeCompare(`${b.host}${b.path}`);
          break;
        case "type":
          cmp = shortContentType(a.contentType).localeCompare(shortContentType(b.contentType));
          break;
        case "size":
          cmp = a.reqBytes + a.respBytes - (b.reqBytes + b.respBytes);
          break;
        case "time":
          cmp = a.durationMs - b.durationMs;
          break;
        case "process":
          cmp = a.processName.localeCompare(b.processName);
          break;
        default:
          cmp = a.id - b.id;
          break;
      }
      if (cmp !== 0) return cmp * dir;
      return b.id - a.id;
    });
    return list;
  });

  const flowColumns = computed<DataTableColumn[]>(() => [
    { key: "status", title: t("captureColStatus"), width: 60, minWidth: 54, sortable: true, align: "center" },
    { key: "method", title: t("captureColMethod"), width: 58, minWidth: 50, sortable: true, align: "start" },
    {
      key: "url",
      title: t("captureColUrl"),
      width: 320,
      minWidth: 180,
      grow: 1,
      sortable: true,
      align: "start",
    },
    { key: "type", title: t("captureColType"), width: 64, minWidth: 50, sortable: true, align: "start" },
    { key: "size", title: t("captureColSize"), width: 64, minWidth: 52, sortable: true, align: "end" },
    {
      key: "time",
      title: t("captureColTime"),
      width: 66,
      minWidth: 58,
      sortable: true,
      align: "end",
    },
    { key: "process", title: t("captureColProcess"), width: 104, minWidth: 72, sortable: true, align: "start" },
  ]);

  const flowTableRows = computed<FlowTableRowData[]>(() =>
    sortedFlows().map((f) => ({
      id: String(f.id),
      status: f.status > 0 ? String(f.status) : "...",
      method: f.method,
      url: `${f.host}${f.path}`,
      proto: f.protocol,
      type: shortContentType(f.contentType),
      size: formatBytesCompact(f.respBytes || f.reqBytes),
      time: f.state === "active" ? "..." : `${f.durationMs}ms`,
      process: f.processName || "--",
    })),
  );

  const selectedRowIndex = computed<number | null>(() => {
    const sel = selectedFlowId();
    if (sel === null) return null;
    const idx = sortedFlows().findIndex((f) => f.id === sel);
    return idx >= 0 ? idx : null;
  });

  const treeData = computed(() => {
    const groups = new Map<
      string,
      { key: string; origin: string; host: string; flows: CaptureFlowSummary[] }
    >();
    const flowById = new Map<string, CaptureFlowSummary>();

    for (const f of sortedFlows()) {
      const origin = `${f.scheme || "http"}://${f.host || "unknown"}`;
      const key = `host:${origin}`;
      let g = groups.get(key);
      if (!g) {
        g = { key, origin, host: f.host || "unknown", flows: [] };
        groups.set(key, g);
      }
      g.flows.push(f);
      flowById.set(`flow:${f.id}`, f);
    }

    const items: TreeItem[] = Array.from(groups.values()).map((g) => ({
      id: g.key,
      label: g.origin,
      children: g.flows.map((f) => ({
        id: `flow:${f.id}`,
        label: `${f.method} ${f.path}`,
      })),
    }));

    return { items, groups, flowById };
  });

  const seenHosts = new Set<string>();
  effect(() => {
    const items = treeData().items;
    const toExpand: string[] = [];
    for (const item of items) {
      if (!seenHosts.has(item.id)) {
        seenHosts.add(item.id);
        if (seenHosts.size <= 6) {
          toExpand.push(item.id);
        }
      }
    }
    if (toExpand.length > 0) {
      expandedHosts.update((prev) => Array.from(new Set([...prev, ...toExpand])));
    }
  });

  const renderTreeItem = (entry: TreeEntry) => {
    if (entry.folder) {
      const grp = treeData().groups.get(entry.id);
      const expanded = () => expandedHosts().includes(entry.id);
      return (
        <View class="flex-row items-center justify-between gap-2 w-full min-w-0">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
            <Icon
              name={expanded() ? "chevronDown" : "chevronRight"}
              size={11}
              color={dark() ? "#8E8E93" : "#5C5C62"}
            />
            <Icon name="globe" size={12.5} color={accent().icon} />
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
              {grp?.origin ?? entry.label}
            </Text>
          </View>
          <UiBadge label={String(grp?.flows.length ?? 0)} tone="neutral" />
        </View>
      );
    }

    const f = treeData().flowById.get(entry.id);
    if (!f) {
      return <Text class="text-[12px] truncate">{entry.label}</Text>;
    }
    return (
      <View class="flex-row items-center justify-between gap-2 w-full min-w-0 pl-4">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <Text
            class="w-[46px] text-[11px] font-bold shrink-0"
            style={{ color: methodColor(f.method, dark()) }}
          >
            {f.method}
          </Text>
          <Text class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
            {f.path}
          </Text>
        </View>
        <View class="flex-row items-center gap-1.5 shrink-0">
          <UiBadge
            label={f.status > 0 ? String(f.status) : "..."}
            tone={statusTone(f.status, f.state)}
          />
          <Text class="w-[50px] text-right text-[11px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
            {f.state === "active" ? "..." : `${f.durationMs}ms`}
          </Text>
        </View>
      </View>
    );
  };

  const renderFlowCell = (cell: DataTableCell) => {
    const f = sortedFlows()[cell.row];
    if (!f) {
      return <Text class="text-[12px] truncate">{cell.text}</Text>;
    }

    switch (cell.key) {
      case "id":
        return (
          <Text style={TABULAR_NUMS_STYLE} class="text-[11.5px] text-[#8E8E93]">
            {f.id}
          </Text>
        );
      case "status":
        return (
          <Text
            style={[
              TABULAR_NUMS_STYLE,
              { color: statusTextColor(f.status, f.state, dark()) },
            ]}
            class="text-[11.5px] font-bold text-center w-full"
          >
            {f.status > 0 ? String(f.status) : f.state === "error" ? "ERR" : "..."}
          </Text>
        );
      case "method":
        return (
          <Text class="text-[11.5px] font-bold truncate" style={{ color: methodColor(f.method, dark()) }}>
            {f.method}
          </Text>
        );
      case "proto":
        return (
          <View class="flex-row items-center justify-center w-full">
            <UiBadge label={f.protocol} tone={protocolTone(f.protocol)} />
          </View>
        );
      case "url":
        return (
          <Text class="text-[12px] truncate w-full">
            <Text class="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{f.host}</Text>
            <Text class="font-mono text-[#5C5C62] dark:text-[#98989D]">{f.path}</Text>
          </Text>
        );
      case "type":
        return (
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] truncate">
            {shortContentType(f.contentType)}
          </Text>
        );
      case "size":
        return (
          <Text style={TABULAR_NUMS_STYLE} class="text-[11.5px] text-[#5C5C62] dark:text-[#AEAEB2]">
            {formatBytesCompact(f.respBytes || f.reqBytes)}
          </Text>
        );
      case "time":
        return (
          <Text style={TABULAR_NUMS_STYLE} class="text-[11.5px] text-[#5C5C62] dark:text-[#AEAEB2]">
            {f.state === "active" ? "..." : `${f.durationMs}ms`}
          </Text>
        );
      case "process":
        return (
          <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] truncate">
            {f.processName || "--"}
          </Text>
        );
      default:
        return <Text class="text-[12px] truncate">{cell.text}</Text>;
    }
  };

  const handleFlowContextMenu = (ev: DataTableContextMenu) => {
    if (!desktopAvailable || ev.row === null || ev.row === undefined) {
      flowTableRef?.clearMenuTarget();
      return;
    }
    const f = sortedFlows()[ev.row];
    if (!f) {
      flowTableRef?.clearMenuTarget();
      return;
    }
    const items: (MenuItem | false | null | undefined)[] = [
      {
        label: t("captureActionRepeat"),
        onSelect: () => void repeatFlowAction(f.id),
      },
      {
        label: t("captureActionEditRepeat"),
        onSelect: () => {
          selectCaptureFlowAction(f.id);
          const d = selectedFlowDetail();
          if (d && d.summary.id === f.id) openEditRepeatDialog(d);
        },
      },
      {
        label: t("captureActionSendToApi"),
        onSelect: () => {
          selectCaptureFlowAction(f.id);
          const d = selectedFlowDetail();
          if (d && d.summary.id === f.id) openCapturedFlowInApiLab(d);
        },
      },
      {
        label: t("captureActionSaveToApi"),
        onSelect: () => {
          selectCaptureFlowAction(f.id);
          const d = selectedFlowDetail();
          if (d && d.summary.id === f.id) saveCapturedFlowToApiCollection(d);
        },
      },
      { type: "separator" },
      {
        label: t("captureActionCopyUrl"),
        onSelect: () => {
          void Clipboard.writeText(f.url);
          pushToast({ title: t("captureActionCopyUrl"), description: f.url, tone: "info" });
        },
      },
      {
        label: t("captureActionCopyCurl"),
        onSelect: () => void copyCaptureCurlAction(f.id),
      },
      { type: "separator" },
      Boolean(f.host) && {
        label: `${t("captureActionFilterHost")} (${f.host})`,
        onSelect: () => captureHostFilter.set(f.host),
      },
      Boolean(f.processName) && {
        label: `${t("captureActionFilterProc")} (${f.processName})`,
        onSelect: () => captureProcessFilter.set(f.processName),
      },
      Boolean(f.processName) && {
        label: t("captureActionShapeProcess"),
        onSelect: () => shapeProcessFromCapture(f.processName, f.processPath),
      },
      Boolean(f.host) && {
        label: t("captureActionShapeHost"),
        onSelect: () => shapeHostFromCapture(f.host),
      },
      Boolean(f.host) && {
        label: t("captureActionBypassHost"),
        onSelect: () => addBypassHostFromCapture(f.host),
      },
      { type: "separator" },
      {
        label: "删除此条记录",
        onSelect: () => deleteCaptureFlowAction(f.id),
      },
    ];

    void Menu.popup(items, { x: ev.x, y: ev.y }).finally(() => {
      flowTableRef?.clearMenuTarget();
    });
  };

  const CATEGORY_OPTIONS: Array<{ value: CaptureCategory; label: string }> = [
    { value: "all", label: t("captureCatAll") },
    { value: "json", label: "JSON" },
    { value: "text", label: t("captureCatText") },
    { value: "media", label: t("captureCatMedia") },
    { value: "ws", label: "WS" },
    { value: "sse", label: "SSE" },
    { value: "error", label: t("captureCatError") },
  ];

  return (
    <View class="flex-1 min-h-0 px-2 pt-0.5 pb-2 flex-col gap-1.5">
      {/* Row 1: Clean Icon-Button + Tooltip DevTools Toolbar (Lifecycle moved to Sidebar Bottom Card) */}
      <View class={`px-2 py-1.5 rounded-[12px] ${cardSurfaceClass()} flex-row items-center justify-between gap-2 shrink-0`}>
        <View class="flex-1 min-w-[160px] flex-row items-center gap-1">
          <UiInput
            compact
            clearable
            code
            testID="capture-search-input"
            class="flex-1 min-w-[140px]"
            icon="search"
            value={captureSearch()}
            placeholder={t("captureSearchPlaceholder")}
            accessibilityLabel="抓包搜索过滤"
            onChange={(v) => captureSearch.set(v)}
          />
          <UiToolbarIconButton
            testID="capture-search-body-toggle"
            icon="code"
            active={captureSearchBody()}
            accessibilityLabel="同时搜索请求与响应正文"
            tooltip={captureSearchBody() ? "正文搜索已开启（点击关闭）" : "同时搜索请求与响应正文"}
            onPress={() => updateCaptureUiPrefs({ searchBody: !captureSearchBody() })}
          />
        </View>

        <View class="w-[1px] h-4 bg-black/[0.08] dark:bg-white/[0.10] shrink-0" />

        <View class="flex-row items-center gap-1 shrink-0">
          <View class="p-0.5 rounded-[8px] bg-black/[0.04] dark:bg-white/[0.06] flex-row items-center gap-0.5">
            <UiToolbarIconButton
              testID="capture-view-sequence"
              icon="list"
              active={captureViewMode() === "sequence"}
              accessibilityLabel={t("captureViewSequence")}
              tooltip="按时间序列显示"
              onPress={() => updateCaptureUiPrefs({ viewMode: "sequence" })}
            />
            <UiToolbarIconButton
              testID="capture-view-tree"
              icon="gitBranch"
              active={captureViewMode() === "tree"}
              accessibilityLabel={t("captureViewTree")}
              tooltip="按域名树分组显示"
              onPress={() => updateCaptureUiPrefs({ viewMode: "tree" })}
            />
          </View>

          <UiToolbarIconButton
            testID="capture-clear-flows"
            icon="trash"
            disabled={captureTotalCount() === 0}
            accessibilityLabel={t("captureClearBtn")}
            tooltip={t("captureClearBtn")}
            onPress={clearCaptureFlowsAction}
          />

          <View class="w-[1px] h-4 bg-black/[0.08] dark:bg-white/[0.10] mx-0.5 shrink-0" />

          <UiToolbarIconButton
            testID="capture-ca-btn"
            icon="shield"
            dotTone={st().caTrusted ? "success" : "warning"}
            accessibilityLabel="CA 证书管理"
            tooltip={st().caTrusted ? "HTTPS 根证书（已信任）" : "HTTPS 根证书（未安装，点击配置）"}
            onPress={() => {
              void refreshCaptureCaStatusAction();
              caDialogOpen.set(true);
            }}
          />
          <UiToolbarIconButton
            testID="capture-scripts-btn"
            icon="code"
            dotTone={cfg().scriptRules.some((r) => r.enabled) ? "accent" : null}
            accessibilityLabel="抓包脚本重写"
            tooltip={
              cfg().scriptRules.some((r) => r.enabled)
                ? `抓包流量重写与 Mock 脚本（已启用 ${cfg().scriptRules.filter((r) => r.enabled).length} 条）`
                : "抓包流量重写与本地 Mock 脚本"
            }
            onPress={() => captureScriptDialogOpen.set(true)}
          />
          <UiToolbarIconButton
            testID="capture-upstream-btn"
            icon="sliders"
            dotTone={cfg().upstreamMode === "direct" ? null : "accent"}
            accessibilityLabel="抓包代理与上游设置"
            tooltip={
              cfg().upstreamMode === "direct"
                ? "抓包端口与二级上游代理（当前直连）"
                : `抓包代理与上游设置（${cfg().upstreamMode.toUpperCase()} :${cfg().upstreamPort}）`
            }
            onPress={() => {
              void detectLocalUpstreamsAction();
              upstreamDialogOpen.set(true);
            }}
          />
          <UiMenu
            align="end"
            trigger={
              <View
                testID="capture-har-menu"
                role="button"
                accessible
                accessibilityLabel="HAR 导入导出"
                tooltip={<UiTooltip text="导入 / 导出 HAR 1.2" placement="bottom" />}
                class="h-[28px] w-[28px] rounded-[7px] items-center justify-center bg-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-all duration-150 active:scale-[0.94] shrink-0"
              >
                <Icon name="download" size={14} color={dark() ? "#E5E5EA" : "#1D1D1F"} />
              </View>
            }
          >
            <UiMenuItem
              label={t("captureImportHarBtn")}
              icon="upload"
              onSelect={() => harImportDialogOpen.set(true)}
            />
            <UiMenuItem
              label={t("captureExportHarBtn")}
              icon="download"
              disabled={captureTotalCount() === 0}
              onSelect={() => void exportCaptureHarAction()}
            />
          </UiMenu>
        </View>
      </View>

      {/* Row 2: Single-Row Compact Category Chips + Active Filters */}
      <View class="flex-row items-center gap-1 shrink-0">
        {CATEGORY_OPTIONS.map((opt) => (
          <UiButton
            size="sm"
            variant={captureCategory() === opt.value ? "tinted" : "ghost"}
            label={opt.label}
            onPress={() => captureCategory.set(opt.value)}
          />
        ))}
        {Boolean(captureHostFilter()) && (
          <UiButton
            size="sm"
            variant="tinted"
            icon="x"
            label={`Host: ${captureHostFilter()}`}
            onPress={() => captureHostFilter.set("")}
          />
        )}
        {Boolean(captureProcessFilter()) && (
          <UiButton
            size="sm"
            variant="tinted"
            icon="x"
            label={`App: ${captureProcessFilter()}`}
            onPress={() => captureProcessFilter.set("")}
          />
        )}
      </View>

      {st().running && cfg().decryptHttps && !st().caTrusted && (
        <View class="h-[30px] px-2.5 rounded-[8px] bg-[#FF9500]/12 dark:bg-[#FF9F0A]/14 border border-[#FF9500]/28 flex-row items-center justify-between gap-2 shrink-0">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
            <Icon name="shieldAlert" size={13} color={dark() ? "#FF9F0A" : "#C96400"} />
            <Text class="text-[11.5px] font-medium text-[#8A4D00] dark:text-[#FFCF70] truncate">
              HTTPS 根证书尚未信任，浏览器 HTTPS 请求将被拦截
            </Text>
          </View>
          <View class="flex-row items-center gap-1 shrink-0">
            <UiButton
              size="xs"
              variant="primary"
              label="一键安装 CA"
              disabled={captureBusy()}
              onPress={() => void installCaptureCaAction()}
            />
            <UiButton
              size="xs"
              variant="ghost"
              label="仅透传"
              onPress={() => updateCaptureConfigAction({ decryptHttps: false })}
            />
          </View>
        </View>
      )}

      {/* Row 3: Full-Width Flow Table (Never Squeezed; Detail Opens in Floating Right Drawer) */}
      <View class={`flex-1 min-w-0 min-h-0 rounded-[12px] ${cardSurfaceClass()} flex-col overflow-hidden`}>
        {sortedFlows().length === 0 ? (
          <View class="flex-1 min-h-0 flex-col">
            <View class="h-[26px] px-1 border-b border-black/[0.06] dark:border-white/[0.07] bg-black/[0.02] dark:bg-white/[0.025] flex-row items-center shrink-0">
              {flowColumns().map((col) => (
                <View
                  style={
                    col.grow
                      ? { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: col.minWidth ?? 120 }
                      : { width: col.width ?? undefined, flexShrink: 0 }
                  }
                  class={`px-1 flex-row items-center ${
                    col.align === "center"
                      ? "justify-center"
                      : col.align === "end"
                        ? "justify-end"
                        : "justify-start"
                  }`}
                >
                  <Text class="text-[11px] font-semibold text-[#515156] dark:text-[#98989D] truncate">
                    {col.title}
                  </Text>
                </View>
              ))}
            </View>
            <View class="flex-1 items-center justify-center p-6 gap-2">
              <Icon name="activity" size={20} color={dark() ? "#636366" : "#AEAEB2"} />
              <Text class="text-[12.5px] text-[#5C5C62] dark:text-[#8E8E93] text-center max-w-[420px]">
                {st().running
                  ? t("captureEmptyFlatListening", { port: st().port })
                  : t("captureEmptyFlatIdle")}
              </Text>
            </View>
          </View>
        ) : captureViewMode() === "sequence" ? (
          <AppleDataTable<FlowTableRowData>
            testID="capture-flows-table"
            ref={(r) => {
              flowTableRef = r;
            }}
            rowHeight={28}
            headerHeight={26}
            fontSize={12}
            accessibilityLabel={t("captureFlows")}
            columns={flowColumns()}
            data={flowTableRows()}
            sort={captureSort()}
            selection={selectedRowIndex() !== null ? { row: selectedRowIndex() } : null}
            classes={{
              root: "flex-1 min-h-0 border-0 rounded-none bg-transparent shadow-none",
              headerCell:
                "px-1 text-[11px] font-semibold text-[#515156] dark:text-[#98989D] hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7] hover:bg-black/[0.045] dark:hover:bg-white/[0.065] transition-colors",
              cell: "px-1 text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7]",
              rowOdd: "bg-black/[0.028] dark:bg-white/[0.032]",
            }}
            onSelectionChange={({ selection }) => {
              if (selectedFlowId() === null) return;
              const row = selection?.row;
              if (row !== null && row !== undefined) {
                const f = sortedFlows()[row];
                if (f && selectedFlowId() !== f.id) selectCaptureFlowAction(f.id);
              }
            }}
            onSortChange={({ sort }) => {
              captureSort.set(sort ?? { key: "id", direction: "descending" });
            }}
            onColumnPress={({ column }) => {
              const col = flowColumns()[column];
              if (col?.sortable) captureSort.set(toggleColumnSort(captureSort(), col));
            }}
            onRowPress={({ row }) => {
              const f = sortedFlows()[row];
              if (f) selectCaptureFlowAction(f.id);
            }}
            onDoublePress={({ target }) => {
              if ("row" in target && typeof target.row === "number") {
                const f = sortedFlows()[target.row];
                if (f) selectCaptureFlowAction(f.id);
              }
            }}
            onRowActivate={({ row }) => {
              const f = sortedFlows()[row];
              if (f) selectCaptureFlowAction(f.id);
            }}
            onContextMenu={handleFlowContextMenu}
            renderCell={renderFlowCell}
          />
        ) : (
          <UiTree
            class="flex-1 min-h-0"
            items={treeData().items}
            expanded={expandedHosts()}
            onExpandedChange={({ expanded }) => expandedHosts.set(expanded)}
            selected={selectedFlowId() !== null ? `flow:${selectedFlowId()}` : null}
            onSelectedChange={({ selected }) => {
              if (selected.startsWith("flow:")) {
                const id = Number(selected.slice(5));
                if (Number.isFinite(id)) selectCaptureFlowAction(id);
              }
            }}
            onAction={({ id }) => {
              if (id.startsWith("flow:")) {
                const fid = Number(id.slice(5));
                if (Number.isFinite(fid)) selectCaptureFlowAction(fid);
              }
            }}
            renderItem={renderTreeItem}
            accessibilityLabel={t("captureViewTree")}
          />
        )}
      </View>

      {/* Row 4: Sleek DevTools Bottom Status Bar */}
      <View class="h-[24px] px-2.5 rounded-[8px] bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-3 shrink-0">
        <View class="flex-row items-center gap-2.5 min-w-0">
          <View class="flex-row items-center gap-1.5">
            <UiStatusDot tone={st().running ? "success" : "muted"} />
            <Text class="text-[11px] font-medium text-[#1D1D1F] dark:text-[#E5E5EA]" style={TABULAR_NUMS_STYLE}>
              {st().running ? t("captureStatusListening", { port: st().port }) : t("captureStatusIdle")}
            </Text>
          </View>
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
            {st().systemProxyActive ? t("captureSysProxyOn") : t("captureSysProxyOff")}
          </Text>
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
            {cfg().upstreamMode === "direct"
              ? t("captureUpstreamDirectBtn")
              : `${cfg().upstreamMode.toUpperCase()} ${cfg().upstreamHost}:${cfg().upstreamPort}`}
          </Text>
        </View>
        <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]" style={TABULAR_NUMS_STYLE}>
          {t("captureStatusShowing", {
            shown: sortedFlows().length,
            total: captureTotalCount(),
          })}
        </Text>
      </View>

      <FlowInspectorDrawer
        getDetail={() => detail()}
        hasPrev={() => (selectedRowIndex() ?? 0) > 0}
        hasNext={() =>
          selectedRowIndex() !== null && selectedRowIndex()! < sortedFlows().length - 1
        }
        onPrev={() => {
          const idx = selectedRowIndex();
          if (idx !== null && idx > 0) {
            const prev = sortedFlows()[idx - 1];
            if (prev) selectCaptureFlowAction(prev.id);
          }
        }}
        onNext={() => {
          const idx = selectedRowIndex();
          if (idx !== null && idx + 1 < sortedFlows().length) {
            const next = sortedFlows()[idx + 1];
            if (next) selectCaptureFlowAction(next.id);
          }
        }}
      />
      <CaCertDialog />
      <UpstreamProxyDialog />
      <CaptureScriptsDialog />
      <EditRepeatDialog />
      <HarImportDialog />
    </View>
  );
}
