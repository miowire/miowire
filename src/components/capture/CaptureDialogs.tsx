import { Clipboard, Scroll, Text, View, effect, signal } from "nsh";
import {
  AppleSegmented,
  Icon,
  UiBadge,
  UiButton,
  UiDialog,
  UiHelpPopover,
  UiInput,
  UiNumberInput,
  UiStatusDot,
  UiSwitch,
  UiToolbarIconButton,
  isDark,
  useAccentPalette,
} from "../../ui";
import { ApiCodeEditor } from "../ApiCodeEditor";
import {
  activePendingBreakpointId,
  addCaptureBreakpointRule,
  addCaptureScriptRule,
  breakpointInterceptOpen,
  caDialogOpen,
  captureBreakpointDialogOpen,
  captureBusy,
  captureConfig,
  captureScriptDialogOpen,
  captureStatus,
  deleteCaptureBreakpointRule,
  deleteCaptureScriptRule,
  flushCaptureConfigSyncNow,
  detectLocalUpstreamsAction,
  detectedUpstreams,
  harImportDialogOpen,
  importCaptureHarAction,
  installCaptureCaAction,
  pendingBreakpoints,
  refreshCaptureCaStatusAction,
  releaseAllBreakpointsAction,
  replayBusy,
  replayDialogOpen,
  replayDraft,
  resolvePendingBreakpointAction,
  selectedCaptureBreakpointId,
  selectedCaptureScriptId,
  sendEditedReplayAction,
  toggleCaptureBreakpointsEnabled,
  uninstallCaptureCaAction,
  updateCaptureBreakpointRule,
  updateCaptureConfigAction,
  updateCaptureScriptRule,
  upstreamDialogOpen,
  type CaptureBreakpointRuleConfig,
  type CaptureScriptRuleConfig,
} from "../../store/captureStore";
import { driverStatus, pushToast } from "../../store/miowireStore";
import { t } from "../../i18n";

export function EditRepeatDialog() {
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

export function HarImportDialog() {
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

export function CaCertDialog() {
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

export function UpstreamProxyDialog() {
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

export function CaptureScriptsDialog() {
  const rules = () => captureConfig().scriptRules;
  const activeRule = () => {
    const sel = selectedCaptureScriptId();
    return rules().find((r) => r.id === sel) ?? rules()[0] ?? null;
  };
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";

  return (
    <UiDialog
      open={captureScriptDialogOpen()}
      onOpenChange={(o) => {
        if (!o) flushCaptureConfigSyncNow();
        captureScriptDialogOpen.set(o);
      }}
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

export function CaptureBreakpointsDialog() {
  const cfg = () => captureConfig();
  const rules = () => cfg().breakpointRules;
  const activeRule = () => {
    const sel = selectedCaptureBreakpointId();
    return rules().find((r) => r.id === sel) ?? rules()[0] ?? null;
  };
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";

  return (
    <UiDialog
      open={captureBreakpointDialogOpen()}
      onOpenChange={(o) => {
        if (!o) flushCaptureConfigSyncNow();
        captureBreakpointDialogOpen.set(o);
      }}
      title="交互式断点规则（Reqable / Charles 风格）"
      widthClass="w-[780px] max-w-[96%]"
    >
      <View class="flex-col gap-3">
        <View class="px-3 py-2 rounded-[9px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex-row items-center justify-between gap-2">
          <View class="flex-col gap-0.5 flex-1 min-w-0">
            <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              启用交互式断点拦截
            </Text>
            <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
              命中启用规则的请求或响应将暂时挂起，由你现场修改报文后再放行、Mock 或中止。
            </Text>
          </View>
          <UiSwitch
            checked={cfg().breakpointsEnabled}
            accessibilityLabel="启用交互式断点总开关"
            onChange={(enabled) => toggleCaptureBreakpointsEnabled(enabled)}
          />
        </View>

        <View class="h-[370px] flex-row gap-3 min-h-0">
          <View class={`w-[228px] shrink-0 rounded-[9px] border ${borderCls} flex-col overflow-hidden bg-black/[0.015] dark:bg-white/[0.02]`}>
            <View class={`h-[34px] px-2.5 border-b ${borderCls} flex-row items-center justify-between shrink-0`}>
              <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                断点规则 ({rules().length})
              </Text>
              <UiButton
                size="xs"
                variant="primary"
                icon="plus"
                label="新建断点"
                accessibilityLabel="新建抓包断点规则"
                onPress={() => addCaptureBreakpointRule()}
              />
            </View>

            <Scroll class="flex-1 min-h-0" contentClass="p-1.5 flex-col gap-1">
              {rules().length === 0 ? (
                <View class="p-3 flex-col gap-1.5">
                  <Text class="text-[11.5px] leading-[17px] text-[#5C5C62] dark:text-[#98989D]">
                    暂无断点规则；点击「新建断点」添加 URL 匹配条件。
                  </Text>
                </View>
              ) : (
                rules().map((r) => {
                  const selected = () => activeRule()?.id === r.id;
                  return (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={`选择断点规则 ${r.name}`}
                      onPress={() => selectedCaptureBreakpointId.set(r.id)}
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
                          {[r.breakOnRequest ? "Req" : "", r.breakOnResponse ? "Resp" : ""]
                            .filter(Boolean)
                            .join("+") || "Disabled"}{" "}
                          · {r.urlPattern || "*"}
                        </Text>
                      </View>
                      <UiSwitch
                        checked={r.enabled}
                        accessibilityLabel={`启用断点 ${r.name}`}
                        onChange={(enabled) => updateCaptureBreakpointRule(r.id, { enabled })}
                      />
                    </View>
                  );
                })
              )}
            </Scroll>
          </View>

          <View class="flex-1 min-w-0 flex-col gap-3 min-h-0">
            {(() => {
              const r = activeRule();
              if (!r) {
                return (
                  <View class={`flex-1 rounded-[9px] border ${borderCls} items-center justify-center p-6 flex-col gap-2`}>
                    <Text class="text-[12.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                      点击左侧「新建断点」开始配置请求/响应暂停规则
                    </Text>
                  </View>
                );
              }
              return (
                <View class="flex-1 min-h-0 flex-col gap-3">
                  <View class="flex-row items-center gap-2 shrink-0">
                    <UiInput
                      compact
                      class="w-[180px]"
                      value={r.name}
                      placeholder="规则名称"
                      accessibilityLabel="断点规则名称"
                      onChange={(name) => updateCaptureBreakpointRule(r.id, { name })}
                    />
                    <UiInput
                      compact
                      code
                      class="flex-1 min-w-0"
                      value={r.urlPattern}
                      placeholder="URL 通配符或子串（如 *api.example.com/login*）"
                      accessibilityLabel="断点规则 URL 匹配"
                      onChange={(urlPattern) => updateCaptureBreakpointRule(r.id, { urlPattern })}
                    />
                    <UiToolbarIconButton
                      icon="trash"
                      accessibilityLabel={`删除断点规则 ${r.name}`}
                      tooltip="删除规则"
                      onPress={() => deleteCaptureBreakpointRule(r.id)}
                    />
                  </View>

                  <View class="flex-col gap-1">
                    <Text class="text-[11px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                      限定 HTTP 方法（留空表示匹配所有方法，逗号分隔如 GET,POST）
                    </Text>
                    <UiInput
                      compact
                      code
                      value={r.methods.join(", ")}
                      placeholder="ALL（留空）或输入 GET, POST, PUT"
                      accessibilityLabel="断点限定方法"
                      onChange={(txt) =>
                        updateCaptureBreakpointRule(r.id, {
                          methods: txt
                            .split(/[,;\s]+/)
                            .map((s) => s.trim().toUpperCase())
                            .filter(Boolean),
                        })
                      }
                    />
                  </View>

                  <View class={`rounded-[9px] border ${borderCls} p-3 flex-col gap-2.5 bg-black/[0.015] dark:bg-white/[0.02]`}>
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-col gap-0.5">
                        <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                          请求发出前暂停 (Request Breakpoint)
                        </Text>
                        <Text class="text-[11px] text-[#8E8E93]">
                          发送至上游前拦截，可改 Method / URL / Header / Body 或直接返回 Mock 响应。
                        </Text>
                      </View>
                      <UiSwitch
                        checked={r.breakOnRequest}
                        accessibilityLabel="请求发出前断点"
                        onChange={(breakOnRequest) =>
                          updateCaptureBreakpointRule(r.id, { breakOnRequest })
                        }
                      />
                    </View>

                    <View class={`h-[1px] bg-black/[0.06] dark:bg-white/[0.08]`} />

                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-col gap-0.5">
                        <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                          响应返回前暂停 (Response Breakpoint)
                        </Text>
                        <Text class="text-[11px] text-[#8E8E93]">
                          收到服务器响应后拦截，可修改 HTTP 状态码、响应头或 JSON / 文本正文。
                        </Text>
                      </View>
                      <UiSwitch
                        checked={r.breakOnResponse}
                        accessibilityLabel="响应返回前断点"
                        onChange={(breakOnResponse) =>
                          updateCaptureBreakpointRule(r.id, { breakOnResponse })
                        }
                      />
                    </View>
                  </View>
                </View>
              );
            })()}
          </View>
        </View>
      </View>
    </UiDialog>
  );
}

function parseRawHeaderLines(raw: string): Array<{ name: string; value: string }> {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(":");
      if (idx <= 0) return null;
      return {
        name: line.slice(0, idx).trim(),
        value: line.slice(idx + 1).trim(),
      };
    })
    .filter((x): x is { name: string; value: string } => Boolean(x && x.name));
}

export function CaptureBreakpointInterceptDialog() {
  const list = () => pendingBreakpoints();
  const activeItem = () => {
    const curId = activePendingBreakpointId();
    return list().find((b) => b.id === curId) ?? list()[0] ?? null;
  };

  const methodDraft = signal("GET");
  const urlDraft = signal("");
  const statusDraft = signal(200);
  const headersDraft = signal("");
  const bodyDraft = signal("");

  let lastSyncedKey = "";
  effect(() => {
    const cur = activeItem();
    const open = breakpointInterceptOpen();
    if (!open || !cur) {
      lastSyncedKey = "";
      return;
    }
    const key = `${cur.id}:${cur.phase}`;
    if (key !== lastSyncedKey) {
      lastSyncedKey = key;
      setTimeout(() => {
        methodDraft.set(cur.method);
        urlDraft.set(cur.url);
        statusDraft.set(cur.status || 200);
        headersDraft.set(cur.headers.map((h) => `${h.name}: ${h.value}`).join("\n"));
        bodyDraft.set(cur.body);
      }, 0);
    }
  });

  return (
    <UiDialog
      open={breakpointInterceptOpen() && Boolean(activeItem())}
      onOpenChange={(o) => breakpointInterceptOpen.set(o)}
      title={
        activeItem()
          ? `断点命中 · ${activeItem()!.phase === "request" ? "请求拦截 (Request)" : "响应拦截 (Response)"}`
          : "断点拦截"
      }
      widthClass="w-[820px] max-w-[96%]"
    >
      {(() => {
        const cur = activeItem();
        if (!cur) return <View />;
        const isReq = cur.phase === "request";
        const bodyIsJson =
          cur.headers.some(
            (h) => h.name.toLowerCase() === "content-type" && h.value.toLowerCase().includes("json"),
          ) || bodyDraft().trim().startsWith("{") || bodyDraft().trim().startsWith("[");

        return (
          <View class="flex-col gap-3">
            {list().length > 1 && (
              <Scroll horizontal class="h-[30px] shrink-0" contentClass="flex-row items-center gap-1.5">
                {list().map((item, idx) => (
                  <UiButton
                    size="xs"
                    variant={item.id === cur.id ? "primary" : "secondary"}
                    label={`#${idx + 1} ${item.phase === "request" ? "REQ" : "RESP"} ${item.method} ${item.host}`}
                    onPress={() => activePendingBreakpointId.set(item.id)}
                  />
                ))}
              </Scroll>
            )}

            <View class="flex-row items-center gap-2 shrink-0">
              <UiBadge
                tone={isReq ? "primary" : "warning"}
                label={isReq ? "REQUEST 暂停中" : `RESPONSE · ${cur.status}`}
              />
              <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D] truncate flex-1 min-w-0">
                规则：{cur.ruleName} · {cur.host}
              </Text>
              {cur.bodyTruncated && (
                <UiBadge tone="warning" label="正文超 512KB 已截断预览" />
              )}
            </View>

            {isReq ? (
              <View class="flex-row items-center gap-2 shrink-0">
                <UiInput
                  compact
                  code
                  class="w-[92px]"
                  value={methodDraft()}
                  accessibilityLabel="断点请求方法"
                  onChange={(v) => methodDraft.set(v.toUpperCase())}
                />
                <UiInput
                  compact
                  code
                  class="flex-1 min-w-0"
                  value={urlDraft()}
                  accessibilityLabel="断点请求 URL"
                  onChange={(v) => urlDraft.set(v)}
                />
              </View>
            ) : (
              <View class="flex-row items-center gap-2 shrink-0">
                <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                  HTTP 状态码
                </Text>
                <UiNumberInput
                  min={100}
                  max={599}
                  step={1}
                  value={statusDraft()}
                  accessibilityLabel="断点响应状态码"
                  onChange={(n) => statusDraft.set(n ?? 200)}
                />
                <Text class="text-[11.5px] font-mono text-[#8E8E93] truncate flex-1 min-w-0">
                  {cur.method} {cur.url}
                </Text>
              </View>
            )}

            <View class="flex-col gap-1">
              <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">
                Headers（每行格式 Name: Value）
              </Text>
              <View class="h-[118px] flex-col">
                <ApiCodeEditor
                  value={headersDraft()}
                  language="text"
                  softWrap
                  onChange={({ value }) => headersDraft.set(value)}
                  accessibilityLabel="断点 Headers 编辑框"
                />
              </View>
            </View>

            <View class="flex-col gap-1">
              <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">
                Body 报文体
              </Text>
              <View class="h-[188px] flex-col">
                <ApiCodeEditor
                  value={bodyDraft()}
                  language={bodyIsJson ? "json" : "text"}
                  softWrap
                  onChange={({ value }) => bodyDraft.set(value)}
                  accessibilityLabel="断点 Body 编辑框"
                />
              </View>
            </View>

            <View class="flex-row items-center justify-between gap-2 pt-1 shrink-0">
              <UiButton
                size="sm"
                variant="ghost"
                label={`全部放行 (${list().length})`}
                onPress={releaseAllBreakpointsAction}
              />
              <View class="flex-row items-center gap-2">
                <UiButton
                  size="sm"
                  variant="destructive"
                  label="中止 (502)"
                  onPress={() => resolvePendingBreakpointAction(cur.id, { action: "abort" })}
                />
                {isReq && (
                  <UiButton
                    size="sm"
                    variant="secondary"
                    label="直接返回 Mock"
                    onPress={() =>
                      resolvePendingBreakpointAction(cur.id, {
                        action: "mock",
                        status: statusDraft(),
                        headers: parseRawHeaderLines(headersDraft()),
                        body: bodyDraft(),
                      })
                    }
                  />
                )}
                <UiButton
                  size="sm"
                  variant="primary"
                  icon="play"
                  label="修改并放行"
                  onPress={() =>
                    resolvePendingBreakpointAction(cur.id, {
                      action: "continue",
                      ...(isReq ? { method: methodDraft(), url: urlDraft() } : { status: statusDraft() }),
                      headers: parseRawHeaderLines(headersDraft()),
                      body: bodyDraft(),
                    })
                  }
                />
              </View>
            </View>
          </View>
        );
      })()}
    </UiDialog>
  );
}
