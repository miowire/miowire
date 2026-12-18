import { Clipboard, Image, Scroll, Text, View, computed, effect, signal } from "nsh";
import { Menu, isAvailable as desktopAvailable, type MenuItem } from "nsh/desktop";
import type { CaptureFlowDetail, CaptureHeaderEntry } from "miowire-native";
import {
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiFloatingDrawer,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiSplitPane,
  UiSplitPaneGroup,
  UiToolbarIconButton,
  UiTooltip,
  type EditorRef,
  type EditorSearchResult,
  isDark,
  useAccentPalette,
} from "../../ui";
import { ApiCodeEditor } from "../ApiCodeEditor";
import {
  addBypassHostFromCapture,
  copyCaptureCurlAction,
  deleteCaptureFlowAction,
  openEditRepeatDialog,
  repeatFlowAction,
  replayBusy,
  replayDialogOpen,
  selectCaptureFlowAction,
  selectedFlowId,
  shapeHostFromCapture,
  shapeProcessFromCapture,
} from "../../store/captureStore";
import { openCapturedFlowInApiLab, saveCapturedFlowToApiCollection } from "../../store/apiStore";
import { pushToast } from "../../store/miowireStore";
import { t } from "../../i18n";
import {
  aggregateSseText,
  type BodyViewMode,
  detectBodyLanguage,
  formatBytesCompact,
  formatClock,
  type InspectorTab,
  methodColor,
  protocolTone,
  type ReqSubTab,
  type RespSubTab,
  statusTextColor,
  statusTone,
} from "./captureFormatters";

const drawerInspectorTab = signal<InspectorTab>("response");
const drawerWide = signal<boolean>(false);
const reqPaneSubTab = signal<ReqSubTab>("headers");
const respPaneSubTab = signal<RespSubTab>("body");
const payloadBodyMode = signal<BodyViewMode>("pretty");
const payloadBodyWrap = signal<boolean>(true);
const sseAggregatedMode = signal<boolean>(false);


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
  const debouncedFindQuery = signal<string>("");
  const searchResult = signal<EditorSearchResult>({ count: 0, current: null });
  let editorRef: EditorRef | null = null;
  let findTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleFindQuery = (next: string) => {
    findQuery.set(next);
    if (findTimer !== null) {
      clearTimeout(findTimer);
      findTimer = null;
    }
    if (!next.trim()) {
      debouncedFindQuery.set("");
      return;
    }
    findTimer = setTimeout(() => {
      findTimer = null;
      debouncedFindQuery.set(next);
    }, 120);
  };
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
            onChange={scheduleFindQuery}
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
        externalSearch={debouncedFindQuery().trim() ? { query: debouncedFindQuery().trim() } : null}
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

export function FlowInspectorDrawer(props: {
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
      queueMicrotask(() => {
        if (selectedFlowId() === null) {
          drawerInspectorTab.set("response");
          reqPaneSubTab.set("headers");
          respPaneSubTab.set("body");
          payloadBodyMode.set("pretty");
          payloadBodyWrap.set(true);
          sseAggregatedMode.set(false);
        }
      });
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
