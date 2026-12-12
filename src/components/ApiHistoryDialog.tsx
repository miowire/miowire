import { Clipboard, Scroll, Text, View, effect, signal } from "nsh";
import type { ApiHistoryEntry } from "miopipe-native";
import {
  AppleSegmented,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiDialog,
  confirmDestructiveAction,
  useAccentPalette,
} from "../ui";
import { pushToast } from "../store/miopipeStore";
import {
  agentApiHistory,
  clearAgentApiHistory,
  refreshAgentApiHistory,
} from "../store/agentApiBridge";
import { t } from "../i18n";

type DetailTab = "response" | "request";

function formatShortTime(tsMs: number): string {
  const d = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatFullTime(tsMs: number): string {
  const d = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function statusTone(status: number): "success" | "warning" | "destructive" | "neutral" {
  if (status >= 200 && status < 300) return "success";
  if (status >= 400 && status < 500) return "warning";
  if (status >= 500) return "destructive";
  return "neutral";
}

function buildClipboardSummary(item: ApiHistoryEntry): string {
  return [
    `时间：${formatFullTime(item.timestampMs)}`,
    `状态：HTTP ${item.status}（${item.durationMs} ms）`,
    `接口：${item.method} ${item.route}`,
    `能力：${item.capability ?? "—"}`,
    `目标：${item.target ?? "—"}`,
    `RequestId：${item.requestId}`,
    "",
    "=== 请求详情 ===",
    item.requestDetail.trim() ? item.requestDetail : "(无请求体)",
    "",
    "=== 响应详情 ===",
    item.responseDetail.trim() ? item.responseDetail : "(无响应体)",
  ].join("\n");
}

export function ApiHistoryDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const selectedId = signal<string | null>(null);
  const detailTab = signal<DetailTab>("response");
  const copyFeedback = signal<string>("");
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  const accent = () => useAccentPalette();

  const items = () => agentApiHistory();
  const selectedItem = () => {
    const list = items();
    if (list.length === 0) return null;
    const id = selectedId();
    return (id ? list.find((e) => e.requestId === id) : undefined) ?? list[0];
  };

  effect(() => {
    if (props.open) {
      refreshAgentApiHistory();
      copyFeedback.set("");
    }
  });

  effect(() => {
    void selectedId();
    copyFeedback.set("");
  });

  effect(() => {
    const list = items();
    if (list.length === 0) {
      if (selectedId() !== null) selectedId.set(null);
      return;
    }
    const cur = selectedId();
    if (!cur || !list.some((e) => e.requestId === cur)) {
      selectedId.set(list[0].requestId);
    }
  });

  return (
    <UiDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("historyTitle", { count: items().length })}
      widthClass="w-[880px] max-w-[94%]"
    >
      <View class="flex-col gap-3">
        {/* Toolbar */}
        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] flex-1 min-w-0 truncate">
            {t("historyToolbarDesc")}
          </Text>
          <View class="flex-row items-center gap-2 shrink-0">
            {Boolean(copyFeedback()) && (
              <Text class="text-[11.5px] font-medium text-[#248A3D] dark:text-[#30D158] shrink-0">
                {copyFeedback()}
              </Text>
            )}
            <UiButton
              size="sm"
              variant="secondary"
              icon="rotateCcw"
              label={t("commonRefresh")}
              accessibilityLabel="刷新请求历史"
              onPress={() => {
                refreshAgentApiHistory();
              }}
            />
            <UiButton
              size="sm"
              variant="secondary"
              icon="copy"
              label={t("historyCopyDetailBtn")}
              disabled={!selectedItem()}
              accessibilityLabel="复制请求详情"
              onPress={async () => {
                const cur = selectedItem();
                if (!cur) return;
                await Clipboard.write({ text: buildClipboardSummary(cur) });
                copyFeedback.set(t("historyCopiedInline"));
                if (copyTimer !== null) clearTimeout(copyTimer);
                copyTimer = setTimeout(() => {
                  copyFeedback.set("");
                  copyTimer = null;
                }, 2500);
                pushToast({
                  title: t("historyCopiedInline"),
                  description: `${cur.method} ${cur.capability ?? cur.route} (${cur.requestId})`,
                  tone: "success",
                });
              }}
            />
            <UiButton
              size="sm"
              variant="destructive"
              icon="trash"
              label={t("historyClearBtn")}
              disabled={items().length === 0}
              class={items().length === 0 ? "dark:opacity-70" : undefined}
              accessibilityLabel="清空请求历史"
              onPress={async () => {
                const ok = await confirmDestructiveAction({
                  title: t("historyClearConfirmTitle"),
                  description: t("historyClearConfirmDesc", { count: items().length }),
                  confirmLabel: t("historyClearBtn"),
                });
                if (ok) {
                  clearAgentApiHistory();
                }
              }}
            />
          </View>
        </View>

        {/* Master-Detail Container */}
        <View class="h-[440px] flex-row gap-3">
          {/* Left list */}
          <View class="w-[290px] shrink-0 h-full rounded-[11px] border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] overflow-hidden">
            {items().length === 0 ? (
              <View class="h-full items-center justify-center px-6 gap-1.5">
                <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {t("historyEmptyListTitle")}
                </Text>
                <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] text-center">
                  {t("historyEmptyListDesc")}
                </Text>
              </View>
            ) : (
              <Scroll class="h-full" contentClass="flex-col gap-1.5 p-1.5">
                {items().map((entry) => {
                  const isSelected = () => selectedItem()?.requestId === entry.requestId;
                  const title = entry.capability ?? entry.route;
                  const subtitle = entry.target
                    ? `${formatShortTime(entry.timestampMs)} · ${entry.durationMs} ms · ${entry.target}`
                    : `${formatShortTime(entry.timestampMs)} · ${entry.durationMs} ms`;
                  return (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={`${entry.method} ${title} HTTP ${entry.status}`}
                      onPress={() => selectedId.set(entry.requestId)}
                      style={
                        isSelected()
                          ? {
                              borderColor: accent().solid,
                              backgroundColor: accent().softBg,
                            }
                          : undefined
                      }
                      class={`rounded-[9px] border px-2.5 py-2 flex-col gap-1 shrink-0 transition-colors ${
                        isSelected()
                          ? ""
                          : "bg-white/90 dark:bg-[#2C2C30]/90 border-black/[0.05] dark:border-white/[0.07] hover:bg-black/[0.03] dark:hover:bg-white/[0.06]"
                      }`}
                    >
                      <View class="flex-row items-center gap-1.5 min-w-0">
                        <UiBadge label={String(entry.status)} tone={statusTone(entry.status)} />
                        <Text class="text-[11px] font-semibold text-[#515156] dark:text-[#AEAEB2] shrink-0">
                          {entry.method}
                        </Text>
                        <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                          {title}
                        </Text>
                      </View>
                      <Text
                        style={TABULAR_NUMS_STYLE}
                        class="text-[10.5px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                      >
                        {subtitle}
                      </Text>
                    </View>
                  );
                })}
              </Scroll>
            )}
          </View>

          {/* Right detail */}
          <View class="flex-1 min-w-0 h-full flex-col gap-2.5">
            {selectedItem() ? (
              <View class="flex-1 min-h-0 flex-col gap-2.5">
                {/* Summary metadata */}
                <View class="rounded-[11px] border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] p-3 flex-col gap-1.5 shrink-0">
                  <View class="flex-row items-center gap-3">
                    <Text class="w-[64px] text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0">
                      {t("historyLabelEndpoint")}
                    </Text>
                    <Text
                      style={TABULAR_NUMS_STYLE}
                      class="flex-1 min-w-0 text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate"
                    >
                      {selectedItem()!.method} {selectedItem()!.route}
                    </Text>
                    <Text class="w-[74px] text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0">
                      {t("historyLabelStatusLatency")}
                    </Text>
                    <View class="w-[144px] flex-row items-center gap-2 shrink-0">
                      <UiBadge
                        label={`HTTP ${selectedItem()!.status}`}
                        tone={statusTone(selectedItem()!.status)}
                      />
                      <Text
                        style={TABULAR_NUMS_STYLE}
                        class="text-[11.5px] text-[#1D1D1F] dark:text-[#F5F5F7]"
                      >
                        {selectedItem()!.durationMs} ms
                      </Text>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-3">
                    <Text class="w-[64px] text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0">
                      {t("historyLabelCapability")}
                    </Text>
                    <Text class="flex-1 min-w-0 text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {selectedItem()!.capability ?? "—"}
                    </Text>
                    <Text class="w-[74px] text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0">
                      {t("historyLabelTime")}
                    </Text>
                    <Text
                      style={TABULAR_NUMS_STYLE}
                      class="w-[144px] text-[11.5px] text-[#515156] dark:text-[#AEAEB2] shrink-0 truncate"
                    >
                      {formatFullTime(selectedItem()!.timestampMs)}
                    </Text>
                  </View>

                  <View class="flex-row items-center gap-3">
                    <Text class="w-[64px] text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0">
                      {t("historyLabelTarget")}
                    </Text>
                    <Text class="flex-1 min-w-0 text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {selectedItem()!.target ?? "—"}
                    </Text>
                    <Text class="w-[74px] text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0">
                      RequestId
                    </Text>
                    <Text
                      style={TABULAR_NUMS_STYLE}
                      class="w-[144px] text-[11px] font-mono text-[#5C5C62] dark:text-[#8E8E93] shrink-0 truncate"
                    >
                      {selectedItem()!.requestId}
                    </Text>
                  </View>
                </View>

                {/* Tab switch + Monospace JSON inspector */}
                <View class="flex-1 min-h-0 rounded-[11px] border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] flex-col overflow-hidden">
                  <View class="px-3 py-2 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between shrink-0">
                    <AppleSegmented<DetailTab>
                      size="sm"
                      class="w-[210px]"
                      value={detailTab()}
                      options={[
                        { value: "response", label: t("historyTabResponse") },
                        { value: "request", label: t("historyTabRequest") },
                      ]}
                      onChange={(t) => detailTab.set(t)}
                    />
                    <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">
                      {t("historyMaxSizeNote")}
                    </Text>
                  </View>

                  <Scroll class="h-[282px]" contentClass="p-3">
                    <Text
                      style={TABULAR_NUMS_STYLE}
                      class="text-[11.5px] leading-[17px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA]"
                    >
                      {detailTab() === "response"
                        ? selectedItem()!.responseDetail.trim() || t("historyNoResponseBody")
                        : selectedItem()!.requestDetail.trim() || t("historyNoRequestBody")}
                    </Text>
                  </Scroll>
                </View>
              </View>
            ) : (
              <View class="h-full rounded-[11px] border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] items-center justify-center px-6">
                <Text class="text-[12.5px] text-[#5C5C62] dark:text-[#8E8E93]">
                  {t("historyEmptyDetailText")}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
    </UiDialog>
  );
}
