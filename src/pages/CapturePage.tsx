import { Clipboard, Scroll, Text, View, signal } from "nsh";
import type { CaptureFlowDetail, CaptureFlowSummary } from "miowire-native";
import {
  AppleCard,
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiContextMenu,
  UiDialog,
  UiEmpty,
  UiInput,
  UiMenuItem,
  UiMenuSeparator,
  UiNumberInput,
  UiStatusDot,
  UiSwitch,
  cardSurfaceClass,
  isDark,
  useAccentPalette,
} from "../ui";
import {
  addBypassHostFromCapture,
  caDialogOpen,
  captureBusy,
  captureCategory,
  captureConfig,
  captureFlows,
  captureHostFilter,
  captureProcessFilter,
  captureSearch,
  captureStatus,
  captureTotalCount,
  clearCaptureFlowsAction,
  copyCaptureCurlAction,
  detectLocalUpstreamsAction,
  detectedUpstreams,
  exportCaptureHarAction,
  installCaptureCaAction,
  refreshCaptureCaStatusAction,
  selectCaptureFlowAction,
  selectedFlowDetail,
  selectedFlowId,
  shapeHostFromCapture,
  shapeProcessFromCapture,
  toggleCaptureProxyAction,
  toggleCaptureRecordingAction,
  uninstallCaptureCaAction,
  updateCaptureConfigAction,
  upstreamDialogOpen,
  type CaptureCategory,
} from "../store/captureStore";
import { pushToast } from "../store/miowireStore";
import { t } from "../i18n";

type InspectorTab = "overview" | "request" | "response" | "messages" | "timing";
type BodyViewMode = "pretty" | "raw" | "hex";

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function statusTone(status: number, state: string): "success" | "warning" | "destructive" | "neutral" {
  if (state === "error" || status >= 500) return "destructive";
  if (status >= 400 || status >= 300) return "warning";
  if (status >= 200 && status < 300) return "success";
  return "neutral";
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

function FlowBodyViewer(props: {
  headers: Array<{ name: string; value: string }>;
  body: CaptureFlowDetail["requestBody"];
  mode: BodyViewMode;
  onModeChange: (m: BodyViewMode) => void;
}) {
  const dark = () => isDark();
  const displayBody = () => {
    if (props.mode === "hex") return props.body.hexPreview || "(empty)";
    if (props.mode === "pretty" && props.body.prettyJson) return props.body.prettyJson;
    return props.body.text || "(empty)";
  };

  return (
    <View class="flex-col gap-2.5">
      <View class="rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] p-2.5 flex-col gap-1.5">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Headers ({props.headers.length})
          </Text>
          <UiButton
            size="sm"
            variant="ghost"
            icon="copy"
            label={t("captureCopyBtn")}
            onPress={async () => {
              const txt = props.headers.map((h) => `${h.name}: ${h.value}`).join("\n");
              await Clipboard.writeText(txt);
              pushToast({ title: t("captureCopiedHeaders"), tone: "info" });
            }}
          />
        </View>
        {props.headers.length === 0 ? (
          <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D]">(none)</Text>
        ) : (
          props.headers.map((h) => (
            <View class="flex-row items-start gap-2 text-[11.5px] border-t border-black/[0.04] dark:border-white/[0.05] pt-1">
              <Text class="w-[126px] shrink-0 font-semibold text-[#515156] dark:text-[#AEAEB2]">
                {h.name}
              </Text>
              <Text class="flex-1 min-w-0 font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                {h.value}
              </Text>
            </View>
          ))
        )}
      </View>

      <View class="rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] p-2.5 flex-col gap-2">
        <View class="flex-row items-center justify-between gap-2 flex-wrap">
          <View class="flex-row items-center gap-1.5">
            <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              Body ({formatBytesCompact(props.body.sizeBytes)})
            </Text>
            {Boolean(props.body.contentEncoding) && (
              <UiBadge label={props.body.contentEncoding} tone="neutral" />
            )}
            {props.body.truncated && <UiBadge label="Truncated" tone="warning" />}
          </View>
          <View class="flex-row items-center gap-1.5">
            <AppleSegmented<BodyViewMode>
              size="sm"
              class="w-[172px]"
              value={props.mode}
              options={[
                { value: "pretty", label: "Pretty" },
                { value: "raw", label: "Raw" },
                { value: "hex", label: "Hex" },
              ]}
              onChange={props.onModeChange}
            />
            {props.body.sizeBytes > 0 && (
              <UiButton
                size="sm"
                variant="ghost"
                icon="copy"
                onPress={async () => {
                  await Clipboard.writeText(displayBody());
                  pushToast({ title: t("captureCopiedBody"), tone: "info" });
                }}
              />
            )}
          </View>
        </View>

        <View
          class={`rounded-[8px] p-2.5 border ${
            dark()
              ? "bg-[#18181A] border-white/[0.07]"
              : "bg-[#F7F7F9] border-black/[0.06]"
          }`}
        >
          <Text class="text-[11.5px] leading-[17px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA]">
            {displayBody()}
          </Text>
        </View>
      </View>
    </View>
  );
}

function FlowInspectorPane(props: { detail: CaptureFlowDetail }) {
  const inspectorTab = signal<InspectorTab>("overview");
  const bodyMode = signal<BodyViewMode>("pretty");
  const sseAggregated = signal<boolean>(false);
  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const d = () => props.detail;
  const s = () => d().summary;
  const hasMessages = () => d().wsFrames.length > 0 || d().sseEvents.length > 0 || s().protocol === "WS" || s().protocol === "SSE";

  const tabOptions = () => {
    const base: Array<{ value: InspectorTab; label: string }> = [
      { value: "overview", label: t("captureTabOverview") },
      { value: "request", label: t("captureTabRequest") },
      { value: "response", label: t("captureTabResponse") },
    ];
    if (hasMessages()) {
      base.push({ value: "messages", label: t("captureTabMessages") });
    }
    base.push({ value: "timing", label: t("captureTabTiming") });
    return base;
  };

  return (
    <View class={`w-[430px] max-w-[49%] shrink-0 rounded-[12px] ${cardSurfaceClass()} flex-col min-h-0 overflow-hidden`}>
      {/* Header */}
      <View class="px-3 py-2.5 border-b border-black/[0.06] dark:border-white/[0.07] flex-col gap-1.5 shrink-0">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1 flex-wrap">
            <UiBadge label={s().method} tone="neutral" />
            <UiBadge label={s().status > 0 ? String(s().status) : s().state} tone={statusTone(s().status, s().state)} />
            <UiBadge label={s().protocol} tone={protocolTone(s().protocol)} />
            {Boolean(s().processName) && <UiBadge label={s().processName} tone="neutral" />}
          </View>
          <View
            role="button"
            accessible
            accessibilityLabel="关闭详情"
            onPress={() => selectCaptureFlowAction(null)}
            class="p-1 rounded-[7px] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] shrink-0"
          >
            <Icon name="x" size={13} color={dark() ? "#98989D" : "#5C5C62"} />
          </View>
        </View>

        <Text class="text-[12px] font-mono font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
          {s().url}
        </Text>

        {/* Cross-module Quick Linkage Bar */}
        <View class="flex-row items-center gap-1.5 flex-wrap pt-0.5">
          <UiButton
            size="sm"
            variant="secondary"
            icon="copy"
            label={t("captureActionCopyCurl")}
            onPress={() => void copyCaptureCurlAction(s().id)}
          />
          {Boolean(s().processName) && (
            <UiButton
              size="sm"
              variant="secondary"
              icon="zap"
              label={t("captureActionShapeProcess")}
              onPress={() => shapeProcessFromCapture(s().processName, s().processPath)}
            />
          )}
          {Boolean(s().host) && (
            <UiButton
              size="sm"
              variant="secondary"
              icon="filter"
              label={t("captureActionShapeHost")}
              onPress={() => shapeHostFromCapture(s().host)}
            />
          )}
          {Boolean(s().host) && (
            <UiButton
              size="sm"
              variant="ghost"
              icon="shield"
              label={t("captureActionBypassHost")}
              onPress={() => addBypassHostFromCapture(s().host)}
            />
          )}
        </View>
      </View>

      {/* Segmented Inspector Tabs */}
      <View class="px-3 py-2 border-b border-black/[0.05] dark:border-white/[0.06] shrink-0">
        <AppleSegmented<InspectorTab>
          size="sm"
          class="w-full"
          value={
            inspectorTab() === "messages" && !hasMessages()
              ? "overview"
              : inspectorTab()
          }
          options={tabOptions()}
          onChange={(tab) => inspectorTab.set(tab)}
        />
      </View>

      {/* Scrollable Inspector Body */}
      <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-2.5">
        {inspectorTab() === "overview" && (
          <View class="flex-col gap-2">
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
              ["Duration", `${s().durationMs} ms`],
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
                <Text class="text-[11.5px] text-[#C92A22] dark:text-[#FF6961]">
                  {s().error}
                </Text>
              </View>
            )}
          </View>
        )}

        {inspectorTab() === "request" && (
          <FlowBodyViewer
            headers={d().requestHeaders}
            body={d().requestBody}
            mode={bodyMode()}
            onModeChange={(m) => bodyMode.set(m)}
          />
        )}

        {inspectorTab() === "response" && (
          <FlowBodyViewer
            headers={d().responseHeaders}
            body={d().responseBody}
            mode={bodyMode()}
            onModeChange={(m) => bodyMode.set(m)}
          />
        )}

        {inspectorTab() === "messages" && (
          <View class="flex-col gap-2">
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
                          {Boolean(ev.id) && <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#98989D]">#{ev.id}</Text>}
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
          </View>
        )}

        {inspectorTab() === "timing" && (
          <View class="flex-col gap-2.5">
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
                    <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]" style={TABULAR_NUMS_STYLE}>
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
        )}
      </Scroll>
    </View>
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
        <View class="flex-row items-center justify-between gap-2 p-2.5 rounded-[10px] bg-black/[0.03] dark:bg-white/[0.05]">
          <View class="flex-row items-center gap-2 min-w-0 flex-1">
            <UiStatusDot tone={st().caTrusted ? "success" : "warning"} />
            <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
              {st().caTrusted ? t("captureCaTrustedDesc") : t("captureCaUntrustedDesc")}
            </Text>
          </View>
          <UiBadge label={st().caTrusted ? t("captureCaTrusted") : t("captureCaUntrusted")} tone={st().caTrusted ? "success" : "warning"} />
        </View>

        <View class="flex-col gap-1">
          <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
            {t("captureCaCertPath")}
          </Text>
          <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA] p-2 rounded-[8px] bg-black/[0.03] dark:bg-white/[0.05]">
            {st().caCertPath || "--"}
          </Text>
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

export function CapturePage() {
  const st = () => captureStatus();
  const cfg = () => captureConfig();
  const flows = () => captureFlows();
  const detail = () => selectedFlowDetail();
  const dark = () => isDark();

  return (
    <View class="flex-1 min-h-0 px-4 pt-1.5 pb-4 flex-col gap-2.5">
      {/* Compact Top Control Bar */}
      <AppleCard class="px-3 py-2 flex-row items-center justify-between gap-2 flex-wrap shrink-0">
        <View class="flex-row items-center gap-1.5 flex-wrap">
          <UiButton
            size="sm"
            variant={st().running ? "secondary" : "primary"}
            icon={st().running ? "pause" : "play"}
            disabled={captureBusy()}
            label={st().running ? t("captureStopBtn") : t("captureStartBtn")}
            accessibilityLabel={st().running ? "停止抓包代理" : "开启抓包代理"}
            onPress={() => void toggleCaptureProxyAction()}
          />
          <UiButton
            size="sm"
            variant="ghost"
            icon={st().recording ? "pause" : "play"}
            label={st().recording ? t("capturePauseRecBtn") : t("captureResumeRecBtn")}
            onPress={toggleCaptureRecordingAction}
          />
          <UiButton
            size="sm"
            variant="ghost"
            icon="trash"
            disabled={captureTotalCount() === 0}
            label={t("captureClearBtn")}
            onPress={clearCaptureFlowsAction}
          />
          <UiButton
            size="sm"
            variant="ghost"
            icon="copy"
            disabled={captureTotalCount() === 0}
            label={t("captureExportHarBtn")}
            onPress={() => void exportCaptureHarAction()}
          />
        </View>

        <View class="flex-row items-center gap-1.5 flex-wrap">
          <UiButton
            size="sm"
            variant={cfg().systemProxy ? "tinted" : "outline"}
            label={cfg().systemProxy ? t("captureSysProxyOn") : t("captureSysProxyOff")}
            onPress={() => updateCaptureConfigAction({ systemProxy: !cfg().systemProxy })}
          />
          <UiButton
            size="sm"
            variant={st().caTrusted ? "secondary" : "outline"}
            icon="shield"
            label={st().caTrusted ? t("captureCaTrusted") : t("captureCaInstallShort")}
            accessibilityLabel="CA 证书管理"
            onPress={() => {
              void refreshCaptureCaStatusAction();
              caDialogOpen.set(true);
            }}
          />
          <UiButton
            size="sm"
            variant="secondary"
            icon="sliders"
            label={
              cfg().upstreamMode === "direct"
                ? t("captureUpstreamDirectBtn")
                : `${cfg().upstreamMode.toUpperCase()} :${cfg().upstreamPort}`
            }
            accessibilityLabel="抓包代理与上游设置"
            onPress={() => {
              void detectLocalUpstreamsAction();
              upstreamDialogOpen.set(true);
            }}
          />
        </View>
      </AppleCard>

      {/* Search & Category Bar */}
      <View class="flex-row items-center gap-2 flex-wrap shrink-0">
        <UiInput
          class="flex-1 min-w-[200px]"
          icon="search"
          value={captureSearch()}
          placeholder={t("captureSearchPlaceholder")}
          onChange={(v) => captureSearch.set(v)}
        />
        <AppleSegmented<CaptureCategory>
          size="sm"
          class="w-[290px] shrink-0"
          value={captureCategory()}
          options={[
            { value: "all", label: t("captureCatAll") },
            { value: "json", label: "JSON" },
            { value: "ws", label: "WS" },
            { value: "sse", label: "SSE" },
            { value: "error", label: t("captureCatError") },
          ]}
          onChange={(c) => captureCategory.set(c)}
        />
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

      {/* Main 2-Pane Split: Flows Table + Inspector */}
      <View class="flex-1 min-h-0 flex-row gap-2.5">
        <View class={`flex-1 min-w-0 min-h-0 rounded-[12px] ${cardSurfaceClass()} flex-col overflow-hidden`}>
          {/* Table Header */}
          <View class="px-3 py-2 border-b border-black/[0.06] dark:border-white/[0.08] flex-row items-center gap-2 shrink-0 bg-black/[0.02] dark:bg-white/[0.03]">
            <Text class="w-[54px] text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">Method</Text>
            <Text class="w-[46px] text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">Status</Text>
            <Text class="w-[58px] text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">Proto</Text>
            <Text class="flex-1 min-w-0 text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">URL</Text>
            <Text class="w-[86px] text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">Process</Text>
            <Text class="w-[64px] text-right text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">Time</Text>
          </View>

          {flows().length === 0 ? (
            <View class="flex-1 items-center justify-center p-4">
              <UiEmpty
                icon="activity"
                title={st().running ? t("captureWaitingFlowsTitle", { port: st().port }) : t("captureEmptyTitle")}
                description={st().running ? t("captureWaitingFlowsDesc") : t("captureEmptyDesc")}
                actionLabel={st().running ? undefined : t("captureStartBtn")}
                onAction={st().running ? undefined : () => void toggleCaptureProxyAction()}
              />
            </View>
          ) : (
            <Scroll class="flex-1 min-h-0" contentClass="flex-col">
              {flows().map((row: CaptureFlowSummary) => {
                const selected = () => selectedFlowId() === row.id;
                return (
                  <UiContextMenu
                    trigger={
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`${row.method} ${row.host}${row.path}`}
                        onPress={() => selectCaptureFlowAction(row.id)}
                        class={`px-3 py-2 border-b border-black/[0.04] dark:border-white/[0.05] flex-row items-center gap-2 transition-colors ${
                          selected()
                            ? "bg-[#007AFF]/12 dark:bg-[#0A84FF]/18"
                            : "hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                        }`}
                      >
                        <Text
                          class="w-[54px] text-[11.5px] font-bold truncate"
                          style={{ color: methodColor(row.method, dark()) }}
                        >
                          {row.method}
                        </Text>
                        <View class="w-[46px] shrink-0">
                          <UiBadge
                            label={row.status > 0 ? String(row.status) : "..."}
                            tone={statusTone(row.status, row.state)}
                          />
                        </View>
                        <View class="w-[58px] shrink-0">
                          <UiBadge label={row.protocol} tone={protocolTone(row.protocol)} />
                        </View>
                        <View class="flex-1 min-w-0 flex-col">
                          <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                            {row.host}
                            <Text class="font-normal text-[#5C5C62] dark:text-[#98989D]">
                              {row.path}
                            </Text>
                          </Text>
                        </View>
                        <Text class="w-[86px] text-[11px] text-[#5C5C62] dark:text-[#98989D] truncate">
                          {row.processName || "--"}
                        </Text>
                        <Text
                          class="w-[64px] text-[11px] text-right text-[#5C5C62] dark:text-[#98989D] shrink-0"
                          style={TABULAR_NUMS_STYLE}
                        >
                          {row.state === "active"
                            ? formatBytesCompact(row.respBytes)
                            : `${row.durationMs}ms`}
                        </Text>
                      </View>
                    }
                  >
                    <UiMenuItem
                      label={t("captureActionCopyCurl")}
                      icon="copy"
                      onSelect={() => void copyCaptureCurlAction(row.id)}
                    />
                    <UiMenuSeparator />
                    {Boolean(row.processName) && (
                      <UiMenuItem
                        label={t("captureActionShapeProcess")}
                        icon="zap"
                        onSelect={() => shapeProcessFromCapture(row.processName, row.processPath)}
                      />
                    )}
                    {Boolean(row.host) && (
                      <UiMenuItem
                        label={t("captureActionShapeHost")}
                        icon="filter"
                        onSelect={() => shapeHostFromCapture(row.host)}
                      />
                    )}
                    {Boolean(row.host) && (
                      <UiMenuItem
                        label={t("captureActionBypassHost")}
                        icon="shield"
                        onSelect={() => addBypassHostFromCapture(row.host)}
                      />
                    )}
                  </UiContextMenu>
                );
              })}
            </Scroll>
          )}
        </View>

        {detail() && <FlowInspectorPane detail={detail()!} />}
      </View>

      <CaCertDialog />
      <UpstreamProxyDialog />
    </View>
  );
}
