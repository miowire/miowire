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
} from "../store/miopipeStore";
import {
  agentApiStatus,
  copyAgentBaseUrl,
  copyAgentSkillMarkdown,
  installAgentSkill,
  refreshAgentApiStatus,
  setAgentApiEnabled,
  uninstallAgentSkill,
} from "../store/agentApiBridge";
import { ApiHistoryDialog } from "../components/ApiHistoryDialog";
import { t } from "../i18n";
import type { LanguageCode, RuleConflictMode, ThemeAppearance, WindowBackdrop } from "../types/miopipe";

type SettingsCategory = "general" | "engine" | "ai" | "data";

export function SettingsPage() {
  const prefs = () => preferences();
  const dark = () => isDark();
  const apiStatus = () => agentApiStatus();
  const drv = () => driverStatus();
  const activeSection = settingsActiveSection;
  const historyOpen = signal(false);
  const skillBadge = (): { label: string; tone: "success" | "warning" | "neutral" } => {
    switch (apiStatus().skillState) {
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
  const skillStatusMessage = (): string => {
    switch (apiStatus().skillState) {
      case "current":
        return t("settingsSkillMsgCurrent");
      case "outdated":
        return t("settingsSkillMsgOutdated");
      case "unmanaged":
        return t("settingsSkillMsgUnmanaged");
      default:
        return t("settingsSkillMsgNotInstalled");
    }
  };

  return (
    <View class="flex-1 min-h-0 flex-col">
      {/* Sticky Category Bar */}
      <View class="px-3.5 pt-2.5 pb-2 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-3 shrink-0">
        <AppleSegmented<SettingsCategory>
          size="sm"
          class="w-[476px] max-w-full"
          accessibilityLabel="设置分类"
          value={activeSection()}
          options={[
            { value: "general", label: t("settingsTabGeneral") },
            { value: "engine", label: t("settingsTabEngine") },
            { value: "ai", label: t("settingsTabAi") },
            { value: "data", label: t("settingsTabData") },
          ]}
          onChange={(sec) => activeSection.set(sec)}
        />
      </View>

      <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3 pb-8">
      {/* Section 1: Appearance & Material + Language */}
      {activeSection() === "general" && (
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
      )}

      {/* Section 2: AI Agent Local HTTP API + Dynamic Discovery + Thin Skill */}
      {activeSection() === "ai" && (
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

          <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] p-3 flex-col gap-2">
            <View class="flex-row items-center justify-between gap-3">
              <View class="min-w-0 flex-1 flex-col gap-0.5">
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {t("settingsSkillHeader")}
                  </Text>
                  <UiBadge label={skillBadge().label} tone={skillBadge().tone} />
                </View>
                <Text
                  style={TABULAR_NUMS_STYLE}
                  class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                >
                  {apiStatus().skillDir}
                </Text>
              </View>
              <View class="flex-row items-center gap-1.5 shrink-0">
                <UiButton
                  size="sm"
                  variant="primary"
                  icon={apiStatus().skillCurrent ? "check" : undefined}
                  label={t("settingsSkillInstallBtn")}
                  accessibilityLabel="安装或更新 Skill"
                  onPress={() => {
                    installAgentSkill();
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
                {apiStatus().skillInstalled && apiStatus().skillManaged && (
                  <UiButton
                    size="sm"
                    variant="destructive"
                    icon="trash"
                    label={t("settingsSkillUninstallBtn")}
                    accessibilityLabel="卸载 Skill"
                    onPress={async () => {
                      const ok = await confirmDestructiveAction({
                        title: t("settingsSkillUninstallTitle"),
                        description: t("settingsSkillUninstallDesc"),
                        confirmLabel: t("settingsSkillUninstallBtn"),
                      });
                      if (ok) uninstallAgentSkill();
                    }}
                  />
                )}
              </View>
            </View>
          </View>
        </View>
      </AppleCard>
      )}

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
            MioPipe v1.0.0 · NSH 0.9.0
          </Text>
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
