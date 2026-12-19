import { Clipboard, Scroll, Text, View, signal } from "nsh";
import {
  ACCENT_PRESETS,
  AppleCard,
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiHelpPopover,
  UiIconButton,
  UiInput,
  UiNumberInput,
  UiSwitch,
  confirmDestructiveAction,
  isDark,
} from "../ui";
import {
  apps,
  driverBusy,
  driverStatus,
  elevateAndStartDriverAction,
  engineRunning,
  exportConfigSnapshotJson,
  helperInstalled,
  importConfigSnapshotJson,
  installHelperTaskAction,
  pipes,
  preferences,
  pushToast,
  refreshDriverStatusAction,
  resetAllPreferences,
  rules,
  settingsActiveSection,
  toggleEngine,
  uninstallHelperTaskAction,
  updatePreferences,
} from "../store/miowireStore";
import { getLocalsFilePath } from "../store/localsStore";
import {
  agentApiStatus,
  aiRedactCaptureSecrets,
  copyAgentBaseUrl,
  copyAgentSkillMarkdown,
  installAgentSkillTarget,
  installAgentSkillToCustomDir,
  openAgentSkillDir,
  refreshAgentApiStatus,
  setAgentApiEnabled,
  setAiRedactCaptureSecrets,
  uninstallAgentSkillTarget,
} from "../store/agentApiBridge";
import {
  activeUpdateSource,
  availableUpdate,
  cancelUpdateDownloadAction,
  checkAppUpdateAction,
  downloadAppUpdateAction,
  getCurrentAppVersion,
  installAndRestartUpdateAction,
  installOnQuitUpdateAction,
  openManualUpdateUrlAction,
  updateError,
  updatePhase,
  updateProgress,
} from "../store/updaterStore";
import {
  captureBusy,
  captureConfig,
  captureStatus,
  detectLocalUpstreamsAction,
  detectedUpstreams,
  installCaptureCaAction,
  refreshCaptureCaStatusAction,
  uninstallCaptureCaAction,
  updateCaptureConfigAction,
} from "../store/captureStore";
import { ApiHistoryDialog } from "../components/ApiHistoryDialog";
import { t } from "../i18n";
import type { SkillTargetStatus } from "miowire-native";
import type {
  LanguageCode,
  RuleConflictMode,
  ThemeAppearance,
  UpdateMirrorId,
  WindowBackdrop,
} from "../types/miowire";

type SettingsCategory = "general" | "engine" | "capture" | "ai" | "data";

export function SettingsPage() {
  const prefs = () => preferences();
  const dark = () => isDark();
  const apiStatus = () => agentApiStatus();
  const drv = () => driverStatus();
  const activeSection = settingsActiveSection;
  const historyOpen = signal(false);
  const targetBadge = (target: SkillTargetStatus): { label: string; tone: "success" | "warning" | "neutral" } => {
    switch (target.state) {
      case "current":
        return { label: t("settingsSkillCurrent"), tone: "success" };
      case "outdated":
        return { label: t("settingsSkillOutdated"), tone: "warning" };
      case "unmanaged":
        return { label: t("settingsSkillUnmanaged"), tone: "warning" };
      default:
        return { label: t("settingsSkillNotInstalled"), tone: "neutral" };
    }
  };
  const targetDisplayName = (target: SkillTargetStatus): string => {
    switch (target.id) {
      case "agents":
        return t("settingsSkillTargetAgents");
      case "claude":
        return t("settingsSkillTargetClaude");
      case "codex":
        return t("settingsSkillTargetCodex");
      case "cursor":
        return t("settingsSkillTargetCursor");
      case "windsurf":
        return t("settingsSkillTargetWindsurf");
      case "gemini":
        return t("settingsSkillTargetGemini");
      default:
        return target.label;
    }
  };
  const targetInstallLabel = (target: SkillTargetStatus): string => {
    if (target.current) return t("settingsSkillUpToDateAction");
    if (target.state === "outdated") return t("settingsSkillUpdateAction");
    return t("settingsSkillInstallAction");
  };
  const primarySkillTarget = (): SkillTargetStatus => {
    const st = apiStatus();
    return (
      st.skillTargets.find((item) => item.recommended || item.id === "agents") ?? {
        id: "agents",
        label: "Universal Agents (~/.agents)",
        recommended: true,
        detected: st.skillInstalled,
        installed: st.skillInstalled,
        current: st.skillCurrent,
        managed: st.skillManaged,
        state: st.skillState,
        message: st.skillMessage,
        displayPath: "~/.agents/skills/miowire",
        dir: st.skillDir,
        file: st.skillPath,
      }
    );
  };
  const otherSkillTargets = (): SkillTargetStatus[] =>
    apiStatus().skillTargets.filter((item) => !item.recommended && item.id !== "agents");

  return (
    <View class="flex-1 min-h-0 flex-col">
      {/* Sticky Category Bar */}
      <View class="px-3.5 pt-2.5 pb-2 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-3 shrink-0">
        <AppleSegmented<SettingsCategory>
          size="sm"
          class="w-[560px] max-w-full"
          accessibilityLabel="设置分类"
          value={activeSection()}
          options={[
            { value: "general", label: t("settingsTabGeneral") },
            { value: "engine", label: t("settingsTabEngine") },
            { value: "capture", label: t("settingsTabCapture") },
            { value: "ai", label: t("settingsTabAi") },
            { value: "data", label: t("settingsTabData") },
          ]}
          onChange={(sec) => activeSection.set(sec)}
        />
      </View>

      <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3 pb-8">
      {/* Section 1: Appearance & Material + Language + Software Update */}
      {activeSection() === "general" && (
      <View class="flex-col gap-3">
      <AppleCard title={t("settingsAppearanceTitle")} icon="sliders">
        <View class="flex-col gap-3">
          <View class="flex-row items-center justify-between gap-4">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t("settingsLanguageTitle")}
              </Text>
            </View>
            <AppleSegmented<LanguageCode>
              size="sm"
              class="w-[180px]"
              value={prefs().language}
              options={[
                { value: "zh-CN", label: "简体中文" },
                { value: "en-US", label: "English" },
              ]}
              onChange={(language) => updatePreferences({ language })}
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t("settingsThemeTitle")}
              </Text>
            </View>
            <AppleSegmented<ThemeAppearance>
              size="sm"
              class="w-[228px]"
              value={prefs().appearance}
              options={[
                { value: "system", label: t("settingsThemeSystem") },
                { value: "light", label: t("settingsThemeLight") },
                { value: "dark", label: t("settingsThemeDark") },
              ]}
              onChange={(appearance) => updatePreferences({ appearance })}
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("settingsBackdropTitle")}
              </Text>
            </View>
            <AppleSegmented<WindowBackdrop>
              size="sm"
              class="w-[216px]"
              value={prefs().windowBackdrop}
              options={[
                { value: "mica", label: t("settingsBackdropMica") },
                { value: "acrylic", label: t("settingsBackdropAcrylic") },
                { value: "none", label: t("settingsBackdropNone") },
              ]}
              onChange={(windowBackdrop) => updatePreferences({ windowBackdrop })}
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t("settingsAccentTitle")}
              </Text>
            </View>
            <View class="flex-row items-center gap-2.5 shrink-0">
              {ACCENT_PRESETS.map((preset) => {
                const selected = () => (prefs().accentColor ?? "blue") === preset.id;
                const hex = () => (dark() ? preset.swatchDark : preset.swatchLight);
                return (
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={preset.label}
                    onPress={() => updatePreferences({ accentColor: preset.id })}
                    class={`w-[24px] h-[24px] rounded-full items-center justify-center transition-transform duration-150 active:scale-[0.9] ${
                      selected()
                        ? "border-[1.5px] border-black/[0.28] dark:border-white/[0.55] p-[2px]"
                        : ""
                    }`}
                  >
                    <View
                      class="w-[18px] h-[18px] rounded-full items-center justify-center shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                      style={{ backgroundColor: hex() }}
                    >
                      {selected() && <View class="w-[6px] h-[6px] rounded-full bg-white" />}
                    </View>
                  </View>
                );
              })}
            </View>
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("settingsTrayTitle")}
              </Text>
            </View>
            <UiSwitch
              checked={prefs().minimizeToTray}
              accessibilityLabel="关闭时最小化到托盘"
              onChange={(minimizeToTray) => updatePreferences({ minimizeToTray })}
            />
          </View>
        </View>
      </AppleCard>

      <AppleCard
        title={t("settingsUpdateTitle")}
        icon="rotateCcw"
        iconColor={dark() ? "#0A84FF" : "#007AFF"}
        right={<UiBadge label={`v${getCurrentAppVersion()}`} tone="neutral" />}
      >
        <View class="flex-col gap-3">
          <View class="flex-row items-center justify-between gap-4 flex-wrap">
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("settingsUpdateMirrorLabel")}
              </Text>
              <UiHelpPopover
                content={t("settingsUpdateMirrorHint")}
                title={t("settingsUpdateTitle")}
              />
            </View>
            <AppleSegmented<UpdateMirrorId>
              size="sm"
              class="w-[264px]"
              accessibilityLabel="下载加速源"
              value={prefs().updateMirror ?? "ghproxy"}
              options={[
                { value: "ghproxy", label: t("settingsUpdateMirrorGhProxy") },
                { value: "official", label: t("settingsUpdateMirrorOfficial") },
              ]}
              onChange={(updateMirror) => updatePreferences({ updateMirror })}
            />
          </View>

          <View class="flex-row items-center justify-between gap-3 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06] flex-wrap">
            <View class="min-w-[180px] flex-1 flex-col gap-0.5">
              <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                {(() => {
                  const phase = updatePhase();
                  const upd = availableUpdate();
                  const prog = updateProgress();
                  if (phase === "checking") return t("settingsUpdateChecking");
                  if (phase === "downloading") {
                    return t("settingsUpdateDownloading", { pct: prog?.pct ?? 0 });
                  }
                  if (phase === "ready" && upd) {
                    return t("settingsUpdateReady", { version: upd.version });
                  }
                  if (phase === "installing") return t("settingsUpdateInstalling");
                  if (phase === "available" && upd) {
                    return t("settingsUpdateAvailable", { version: upd.version });
                  }
                  if (phase === "error") return updateError() ?? "更新检测异常";
                  return t("settingsUpdateUpToDate");
                })()}
              </Text>
              {activeUpdateSource() && (
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] truncate">
                  {activeUpdateSource()}
                </Text>
              )}
            </View>

            <View class="flex-row items-center gap-1.5 shrink-0">
              {updatePhase() === "downloading" ? (
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon="x"
                  label={t("settingsUpdateCancelBtn")}
                  onPress={cancelUpdateDownloadAction}
                />
              ) : updatePhase() === "ready" ? (
                <>
                  <UiButton
                    size="sm"
                    variant="secondary"
                    label={t("settingsUpdateInstallQuitBtn")}
                    onPress={() => {
                      void installOnQuitUpdateAction();
                    }}
                  />
                  <UiButton
                    size="sm"
                    variant="primary"
                    icon="zap"
                    label={t("settingsUpdateInstallRestartBtn")}
                    onPress={() => {
                      void installAndRestartUpdateAction();
                    }}
                  />
                </>
              ) : updatePhase() === "available" && availableUpdate() ? (
                availableUpdate()!.canInstall ? (
                  <UiButton
                    size="sm"
                    variant="primary"
                    icon="arrowDown"
                    label={t("settingsUpdateDownloadBtn")}
                    onPress={() => {
                      void downloadAppUpdateAction();
                    }}
                  />
                ) : (
                  <UiButton
                    size="sm"
                    variant="primary"
                    icon="arrowDown"
                    label={t("settingsUpdateManualDownloadBtn")}
                    onPress={() => {
                      void openManualUpdateUrlAction();
                    }}
                  />
                )
              ) : (
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon="rotateCcw"
                  disabled={updatePhase() === "checking" || updatePhase() === "installing"}
                  label={t("settingsUpdateCheckBtn")}
                  accessibilityLabel="检查更新"
                  onPress={() => {
                    void checkAppUpdateAction();
                  }}
                />
              )}
            </View>
          </View>

          {updatePhase() === "downloading" && (
            <View class="w-full h-[5px] rounded-full bg-black/[0.06] dark:bg-white/[0.10] overflow-hidden">
              {(updateProgress()?.pct ?? 0) > 0 && (
                <View
                  class="h-full rounded-full"
                  style={{
                    width: `${updateProgress()?.pct ?? 0}%`,
                    backgroundColor: dark() ? "#0A84FF" : "#007AFF",
                  }}
                />
              )}
            </View>
          )}

          {Boolean(availableUpdate()?.notes) &&
            (updatePhase() === "available" || updatePhase() === "ready") && (
              <View class="rounded-[9px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] px-3 py-2">
                <Text class="text-[11.5px] text-[#515156] dark:text-[#AEAEB2]">
                  {availableUpdate()!.notes}
                </Text>
              </View>
            )}
        </View>
      </AppleCard>
      </View>
      )}

      {/* Section 2b: Capture Proxy, Root CA & Upstream Chaining */}
      {activeSection() === "capture" && (() => {
        const st = () => captureStatus();
        const cfg = () => captureConfig();
        return (
          <View class="flex-col gap-3">
            <AppleCard title={t("captureCaDialogTitle")} icon="shield">
              <View class="flex-col gap-3">
                <View class="flex-row items-start justify-between gap-3">
                  <View class="flex-col min-w-0 flex-1">
                    <Text class="text-[13px] leading-[18px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {st().caTrusted ? t("captureCaTrustedDesc") : t("captureCaUntrustedDesc")}
                    </Text>
                    <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#98989D] truncate mt-1">
                      {st().caCertPath || "--"}
                    </Text>
                  </View>
                  <View class="shrink-0">
                    <UiBadge
                      label={st().caTrusted ? t("captureCaTrusted") : t("captureCaUntrusted")}
                      tone={st().caTrusted ? "success" : "warning"}
                    />
                  </View>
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
                </View>
              </View>
            </AppleCard>

            <AppleCard title={t("captureOptionsDialogTitle")} icon="sliders">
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
                    onChange={(v) => updateCaptureConfigAction({ systemProxy: v })}
                  />
                </View>

                <View class="flex-row items-center justify-between gap-3">
                  <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {t("captureDecryptHttpsSwitch")}
                  </Text>
                  <UiSwitch
                    checked={cfg().decryptHttps}
                    onChange={(v) => updateCaptureConfigAction({ decryptHttps: v })}
                  />
                </View>

                <View class="flex-row items-center justify-between gap-3">
                  <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {t("captureStripAltSvcSwitch")}
                  </Text>
                  <UiSwitch
                    checked={cfg().stripAltSvc}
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
                    accessibilityLabel="强制 QUIC 降级"
                    onChange={(v) => updateCaptureConfigAction({ blockQuicUdp443: v })}
                  />
                </View>

                <View class="h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />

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
                  class="w-[340px] max-w-full"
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
                      class="w-[110px]"
                      onChange={(v) => {
                        if (v !== null) updateCaptureConfigAction({ upstreamPort: Math.round(v) });
                      }}
                    />
                  </View>
                )}

                <View class="flex-col gap-1">
                  <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D]">
                    {t("captureBypassHostsLabel")}
                  </Text>
                  <UiInput
                    value={cfg().bypassHosts.join(", ")}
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
            </AppleCard>
          </View>
        );
      })()}

      {/* Section 2: AI Agent Local HTTP API + Multi-Client Thin Skill Installer */}
      {activeSection() === "ai" && (() => {
        const primary = primarySkillTarget();
        const primaryBadge = targetBadge(primary);
        const primaryName = targetDisplayName(primary);
        const secondaryTargets = otherSkillTargets();

        return (
          <View class="flex-col gap-3">
            <AppleCard
              title={t("settingsAiTitle")}
              icon="zap"
              iconColor={dark() ? "#0A84FF" : "#007AFF"}
              right={
                <UiBadge
                  label={
                    apiStatus().running
                      ? t("settingsAiRunningBadge", { port: apiStatus().boundPort })
                      : t("settingsAiStoppedBadge")
                  }
                  tone={apiStatus().running ? "success" : "neutral"}
                />
              }
            >
              <View class="flex-col gap-3">
                <View class="flex-row items-center justify-between gap-4">
                  <View class="min-w-0 flex-1 flex-col gap-0.5">
                    <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {t("settingsAiEnableTitle")}
                    </Text>
                    <Text
                      style={TABULAR_NUMS_STYLE}
                      class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] truncate"
                    >
                      {apiStatus().running
                        ? t("settingsAiRunningAddr", {
                            baseUrl: apiStatus().baseUrl,
                            inst: apiStatus().instanceId.slice(0, 8),
                          })
                        : t("settingsAiPortRange", { range: apiStatus().portRange })}
                    </Text>
                  </View>
                  <UiSwitch
                    checked={apiStatus().enabled}
                    accessibilityLabel="启用本地 AI API"
                    onChange={(enabled) => {
                      setAgentApiEnabled(enabled);
                    }}
                  />
                </View>

                <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
                  <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                    <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {t("settingsAiRedactCaptureTitle")}
                    </Text>
                    <UiHelpPopover
                      title={t("settingsAiRedactCaptureTitle")}
                      content={t("settingsAiRedactCaptureDesc")}
                    />
                  </View>
                  <UiSwitch
                    checked={aiRedactCaptureSecrets()}
                    accessibilityLabel="切换抓包凭证自动脱敏"
                    onChange={(checked) => {
                      setAiRedactCaptureSecrets(checked);
                    }}
                  />
                </View>

                {Boolean(apiStatus().lastError) && (
                  <View class="rounded-[9px] bg-[#FF3B30]/10 border border-[#FF3B30]/25 px-3 py-2">
                    <Text class="text-[11.5px] text-[#FF3B30] dark:text-[#FF453A]">
                      {apiStatus().lastError}
                    </Text>
                  </View>
                )}

                <View class="flex-row items-center justify-end gap-2 pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
                  <UiButton
                    size="sm"
                    variant="secondary"
                    icon="clock"
                    label={
                      apiStatus().historyCount > 0
                        ? t("settingsAiViewHistoryCount", { count: apiStatus().historyCount })
                        : t("settingsAiViewHistory")
                    }
                    accessibilityLabel="查看 API 请求历史"
                    onPress={() => {
                      historyOpen.set(true);
                    }}
                  />
                  <UiButton
                    size="sm"
                    variant="secondary"
                    icon="copy"
                    label={t("settingsAiCopyUrl")}
                    accessibilityLabel="复制 API 地址"
                    onPress={() => {
                      void copyAgentBaseUrl();
                    }}
                  />
                </View>
              </View>
            </AppleCard>

            <AppleCard
              title={t("settingsSkillHeader")}
              icon="code"
              iconColor={dark() ? "#0A84FF" : "#007AFF"}
              right={
                <View class="flex-row items-center gap-1.5 shrink-0">
                  <UiButton
                    size="sm"
                    variant="secondary"
                    icon="folder"
                    label={t("settingsSkillCustomDirBtn")}
                    accessibilityLabel="安装 Skill 到自定义目录"
                    onPress={() => {
                      void installAgentSkillToCustomDir();
                    }}
                  />
                  <UiButton
                    size="sm"
                    variant="secondary"
                    icon="copy"
                    label={t("settingsSkillCopyMdBtn")}
                    accessibilityLabel="复制 SKILL.md"
                    onPress={() => {
                      void copyAgentSkillMarkdown();
                    }}
                  />
                  <UiButton
                    size="sm"
                    variant="secondary"
                    icon="rotateCcw"
                    label={t("settingsSkillRedetectBtn")}
                    accessibilityLabel="重新检测 Skill"
                    onPress={() => {
                      refreshAgentApiStatus();
                    }}
                  />
                </View>
              }
            >
              <View class="flex-col gap-3">
                {/* Primary Recommended Target: Universal ~/.agents */}
                <View class="rounded-[11px] bg-[#007AFF]/[0.05] dark:bg-[#0A84FF]/[0.09] border border-[#007AFF]/22 p-3 flex-row items-center justify-between gap-3 flex-wrap">
                  <View class="min-w-[200px] flex-1 flex-col gap-1">
                    <View class="flex-row items-center gap-1.5 flex-wrap">
                      <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {primaryName}
                      </Text>
                      <UiBadge label={t("settingsSkillRecommended")} tone="primary" />
                      <UiBadge label={primaryBadge.label} tone={primaryBadge.tone} />
                    </View>
                    <Text
                      style={TABULAR_NUMS_STYLE}
                      class="text-[11px] text-[#5C5C62] dark:text-[#AEAEB2] truncate"
                    >
                      {primary.dir}
                    </Text>
                  </View>

                  <View class="flex-row items-center gap-1.5 shrink-0">
                    <UiButton
                      size="sm"
                      variant="primary"
                      icon={primary.current ? "check" : undefined}
                      disabled={primary.current}
                      label={targetInstallLabel(primary)}
                      accessibilityLabel="安装或更新 Skill"
                      onPress={() => {
                        installAgentSkillTarget(primary.id, primaryName);
                      }}
                    />
                    {primary.installed && (
                      <UiButton
                        size="sm"
                        variant="secondary"
                        icon="folder"
                        label={t("settingsSkillOpenDirBtn")}
                        accessibilityLabel="打开 Skill 目录"
                        onPress={() => {
                          openAgentSkillDir(primary.dir);
                        }}
                      />
                    )}
                    {primary.installed && primary.managed && (
                      <UiButton
                        size="sm"
                        variant="destructive"
                        icon="trash"
                        label={t("settingsSkillUninstallBtn")}
                        accessibilityLabel="卸载 Skill"
                        onPress={async () => {
                          const ok = await confirmDestructiveAction({
                            title: t("settingsSkillUninstallTitle"),
                            description: t("settingsSkillUninstallTargetDesc", {
                              path: primary.displayPath,
                            }),
                            confirmLabel: t("settingsSkillUninstallBtn"),
                          });
                          if (ok) uninstallAgentSkillTarget(primary.id, primaryName);
                        }}
                      />
                    )}
                  </View>
                </View>

                {/* Other AI Clients */}
                <View class="flex-col gap-1.5">
                  <Text class="text-[11.5px] font-semibold text-[#5C5C62] dark:text-[#8E8E93] px-0.5">
                    {t("settingsSkillOtherClientsLabel")}
                  </Text>
                  <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] px-3">
                    {secondaryTargets.map((target, idx) => {
                      const badge = targetBadge(target);
                      const name = targetDisplayName(target);
                      return (
                        <View
                          class={`flex-row items-center justify-between gap-3 py-2.5 ${
                            idx > 0 ? "border-t border-black/[0.05] dark:border-white/[0.06]" : ""
                          }`}
                        >
                          <View class="min-w-0 flex-1 flex-col gap-0.5">
                            <View class="flex-row items-center gap-1.5 flex-wrap">
                              <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                                {name}
                              </Text>
                              {target.detected && (
                                <UiBadge label={t("settingsSkillDetected")} tone="neutral" />
                              )}
                              {(target.installed || target.state === "unmanaged") && (
                                <UiBadge label={badge.label} tone={badge.tone} />
                              )}
                            </View>
                            <Text
                              style={TABULAR_NUMS_STYLE}
                              class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                            >
                              {target.displayPath}
                            </Text>
                          </View>

                          <View class="flex-row items-center gap-1.5 shrink-0">
                            <UiButton
                              size="sm"
                              variant={target.state === "outdated" ? "primary" : "secondary"}
                              icon={target.current ? "check" : undefined}
                              disabled={target.current}
                              label={targetInstallLabel(target)}
                              accessibilityLabel={`安装或更新 ${name} Skill`}
                              onPress={() => {
                                installAgentSkillTarget(target.id, name);
                              }}
                            />
                            {target.installed && (
                              <UiButton
                                size="sm"
                                variant="ghost"
                                icon="folder"
                                accessibilityLabel={`打开 ${name} Skill 目录`}
                                onPress={() => {
                                  openAgentSkillDir(target.dir);
                                }}
                              />
                            )}
                            {target.installed && target.managed && (
                              <UiButton
                                size="sm"
                                variant="destructive"
                                icon="trash"
                                label={t("settingsSkillUninstallBtn")}
                                accessibilityLabel={`卸载 ${name} Skill`}
                                onPress={async () => {
                                  const ok = await confirmDestructiveAction({
                                    title: t("settingsSkillUninstallTitle"),
                                    description: t("settingsSkillUninstallTargetDesc", {
                                      path: target.displayPath,
                                    }),
                                    confirmLabel: t("settingsSkillUninstallBtn"),
                                  });
                                  if (ok) uninstallAgentSkillTarget(target.id, name);
                                }}
                              />
                            )}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </View>
              </View>
            </AppleCard>
          </View>
        );
      })()}

      {/* Section 3: Privilege & WinDivert 2.2 Driver */}
      {activeSection() === "engine" && (
      <View class="flex-col gap-3">
      <AppleCard
        title={t("settingsDriverTitle")}
        icon="shield"
        iconColor={dark() ? "#30D158" : "#248A3D"}
        right={
          <UiBadge
            label={
              drv().active
                ? t("settingsDriverBadgeActive")
                : drv().helperRegistered
                  ? t("settingsDriverBadgeReady")
                  : t("settingsDriverBadgeMock")
            }
            tone={drv().active ? "success" : drv().helperRegistered ? "primary" : "warning"}
          />
        }
      >
        <View class="flex-col gap-3">
          <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] p-3 flex-row items-center justify-between gap-3">
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("settingsHelperTitle")}
              </Text>
              <UiHelpPopover content={t("settingsHelperDesc")} title={t("settingsHelperTitle")} />
            </View>
            <View class="flex-row items-center gap-1.5 shrink-0">
              {!drv().active && !drv().isElevated && (
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon="zap"
                  disabled={driverBusy()}
                  label={t("settingsElevateStartBtn")}
                  onPress={() => {
                    void elevateAndStartDriverAction();
                  }}
                />
              )}
              <UiButton
                size="sm"
                variant={drv().helperRegistered ? "secondary" : "primary"}
                disabled={driverBusy()}
                label={drv().helperRegistered ? t("settingsHelperUninstall") : t("settingsHelperInstall")}
                onPress={() => {
                  if (drv().helperRegistered) {
                    void uninstallHelperTaskAction();
                  } else {
                    void installHelperTaskAction();
                  }
                }}
              />
            </View>
          </View>

          <View class="flex-row items-center justify-between gap-2 pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="flex-row items-center gap-2 min-w-0 flex-1">
              <Icon
                name={engineRunning() ? "check" : "wifiOff"}
                size={14}
                color={engineRunning() ? (dark() ? "#30D158" : "#248A3D") : dark() ? "#98989D" : "#5C5C62"}
              />
              <View class="min-w-0 flex-1">
                <View class="flex-row items-center gap-2 flex-wrap">
                  <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {engineRunning() ? t("settingsWinDivertStatusOn") : t("settingsWinDivertStatusOff")}
                  </Text>
                  <UiBadge
                    label={
                      drv().mode === "daemon"
                        ? t("settingsDriverModeDaemon", { pid: drv().daemonPid ?? "-" })
                        : drv().mode === "in_process"
                          ? t("settingsDriverModeInProcess", { pid: "-" })
                          : t("settingsDriverModeMonitor")
                    }
                    tone={drv().active ? "success" : "neutral"}
                  />
                </View>
                <Text
                  class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] mt-0.5 truncate"
                  style={TABULAR_NUMS_STYLE}
                >
                  {t("settingsDriverLiveStats", {
                    passed: Math.round(drv().packetsPassed),
                    shaped: Math.round(drv().packetsShaped),
                    delayed: Math.round(drv().packetsDelayed),
                    dropped: Math.round(drv().packetsDropped),
                    blocked: Math.round(drv().packetsBlocked),
                    flows: drv().flowEntries,
                    dns: drv().dnsCacheEntries,
                  })}
                </Text>
              </View>
            </View>
            <UiButton
              size="sm"
              variant={engineRunning() ? "destructive" : "primary"}
              label={engineRunning() ? t("settingsWinDivertStop") : t("settingsWinDivertStart")}
              onPress={toggleEngine}
            />
          </View>

          <View class="flex-row items-center justify-between gap-2 pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="flex-row items-center gap-2 min-w-0 flex-1">
              <Icon
                name={drv().driverFilesPresent && drv().driverSignatureValid ? "check" : "shieldAlert"}
                size={14}
                color={
                  drv().driverFilesPresent && drv().driverSignatureValid
                    ? dark()
                      ? "#30D158"
                      : "#248A3D"
                    : dark()
                      ? "#FF9F0A"
                      : "#C96400"
                }
              />
              <View class="min-w-0 flex-1">
                <Text class="text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  {t("settingsWinDivertSignCheck")}
                </Text>
                {drv().driverDir && (
                  <Text
                    class="text-[10.5px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                    style={TABULAR_NUMS_STYLE}
                  >
                    {drv().driverDir}
                  </Text>
                )}
              </View>
            </View>
            <View class="flex-row items-center gap-1.5 shrink-0">
              <UiBadge
                label={
                  drv().driverFilesPresent && drv().driverSignatureValid
                    ? t("settingsWinDivertSigValid", { version: drv().driverVersion })
                    : t("settingsWinDivertSigMissing")
                }
                tone={drv().driverFilesPresent && drv().driverSignatureValid ? "success" : "warning"}
              />
              <UiButton
                size="xs"
                variant="ghost"
                icon="rotateCcw"
                accessibilityLabel="刷新驱动状态"
                onPress={refreshDriverStatusAction}
              />
            </View>
          </View>

          {drv().lastError && (
            <View class="rounded-[9px] px-2.5 py-2 bg-[#FF3B30]/10 border border-[#FF3B30]/25">
              <Text class="text-[11px] text-[#C92A22] dark:text-[#FF6961] truncate">
                {drv().lastError}
              </Text>
            </View>
          )}
        </View>
      </AppleCard>

      {/* Section 4: Fail-Safe & Engine Defaults */}
      <AppleCard
        title={t("settingsFailSafeTitle")}
        icon="shieldAlert"
        iconColor={dark() ? "#FF9F0A" : "#C96400"}
      >
        <View class="flex-col gap-3">
          <View class="flex-row items-center justify-between gap-4">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("settingsConflictTitle")}
              </Text>
            </View>
            <AppleSegmented<RuleConflictMode>
              size="sm"
              class="w-[220px]"
              value={prefs().defaultConflictMode}
              options={[
                { value: "override", label: t("settingsConflictOverride") },
                { value: "stack", label: t("settingsConflictStack") },
              ]}
              onChange={(defaultConflictMode) => updatePreferences({ defaultConflictMode })}
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("settingsQueueTitle")}
              </Text>
              <UiHelpPopover content={t("settingsQueueDesc")} title={t("settingsQueueTitle")} />
            </View>
            <UiNumberInput
              value={prefs().maxQueueMb}
              min={16}
              max={512}
              step={16}
              unit="MB"
              accessibilityLabel="延迟队列总内存上限"
              onChange={(v) =>
                updatePreferences({ maxQueueMb: Math.max(16, Math.round(v ?? 64)) })
              }
              class="w-[120px] shrink-0"
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("settingsConfirmDangerousTitle")}
              </Text>
            </View>
            <UiSwitch
              checked={prefs().confirmDangerousRules}
              accessibilityLabel="高风险配置二次确认"
              onChange={(confirmDangerousRules) =>
                updatePreferences({ confirmDangerousRules })
              }
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("overviewBypassLanTitle")}
              </Text>
            </View>
            <UiSwitch
              checked={prefs().bypassLan}
              accessibilityLabel="设置豁免局域网"
              onChange={(bypassLan) => updatePreferences({ bypassLan })}
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("overviewBypassLoopbackTitle")}
              </Text>
              <UiHelpPopover
                content={t("overviewBypassLoopbackDesc")}
                title={t("overviewBypassLoopbackTitle")}
              />
            </View>
            <UiSwitch
              checked={prefs().bypassLoopback}
              accessibilityLabel="设置豁免本机回环"
              onChange={(bypassLoopback) => updatePreferences({ bypassLoopback })}
            />
          </View>

          <View class="flex-row items-center justify-between gap-4 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
            <View class="min-w-0 flex-1">
              <Text class="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("overviewBypassDnsTitle")}
              </Text>
            </View>
            <UiSwitch
              checked={prefs().bypassDns}
              accessibilityLabel="设置豁免 DNS"
              onChange={(bypassDns) => updatePreferences({ bypassDns })}
            />
          </View>
        </View>
      </AppleCard>
      </View>
      )}

      {/* Section 5: Data, Persistence & Diagnostics */}
      {activeSection() === "data" && (
      <AppleCard title={t("settingsDataTitle")} icon="info">
        <View class="flex-row items-center justify-between gap-3 flex-wrap">
          <View class="flex-row items-center gap-2 flex-wrap">
            <UiButton
              size="sm"
              variant="secondary"
              icon="copy"
              label={t("settingsExportJson")}
              accessibilityLabel="导出配置 JSON"
              onPress={async () => {
                await Clipboard.writeText(exportConfigSnapshotJson());
                pushToast({
                  title: t("settingsExportToastTitle"),
                  description: t("settingsExportToastDesc", {
                    pipes: pipes().length,
                    apps: apps().length,
                    rules: rules().length,
                  }),
                  tone: "success",
                });
              }}
            />
            <UiButton
              size="sm"
              variant="secondary"
              icon="layers"
              label={t("settingsImportJson")}
              accessibilityLabel="从剪贴板导入配置"
              onPress={async () => {
                const raw = await Clipboard.readText();
                const res = importConfigSnapshotJson(raw);
                if (!res.ok) {
                  pushToast({
                    title: t("settingsImportFailTitle"),
                    description: res.message,
                    tone: "destructive",
                  });
                }
              }}
            />
            <UiButton
              size="sm"
              variant="destructive"
              icon="rotateCcw"
              label={t("settingsResetPrefs")}
              onPress={async () => {
                const ok = await confirmDestructiveAction({
                  title: t("settingsResetTitle"),
                  description: t("settingsResetDesc"),
                  confirmLabel: t("settingsResetAction"),
                });
                if (ok) {
                  resetAllPreferences();
                }
              }}
            />
          </View>

          <Text
            class="text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93]"
            style={TABULAR_NUMS_STYLE}
          >
            MioWire v0.1.0 · NSH 0.9.0
          </Text>
        </View>

        <View class="my-2.5 h-[1px] bg-black/[0.055] dark:bg-white/[0.07]" />

        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-2 shrink-0">
            <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t("settingsLocalsTitle")}
            </Text>
            <UiBadge label={t("settingsLocalsBadge")} tone="neutral" />
          </View>
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0 justify-end">
            <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#98989D] truncate min-w-0">
              {getLocalsFilePath() ?? "Storage (miowire.locals.v1)"}
            </Text>
            <UiIconButton
              size="sm"
              variant="ghost"
              icon="copy"
              accessibilityLabel="复制 locals.json 路径"
              tooltip={t("settingsLocalsCopied")}
              onPress={async () => {
                const targetPath = getLocalsFilePath() ?? "Storage (miowire.locals.v1)";
                await Clipboard.writeText(targetPath);
                pushToast({
                  title: t("settingsLocalsCopied"),
                  description: targetPath,
                  tone: "info",
                });
              }}
            />
          </View>
        </View>
      </AppleCard>
      )}
      </Scroll>

      <ApiHistoryDialog
        open={historyOpen()}
        onOpenChange={(o) => historyOpen.set(o)}
      />
    </View>
  );
}
