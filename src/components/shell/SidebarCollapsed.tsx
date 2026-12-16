import { Scroll, Text, View } from "nsh";
import { isAvailable as desktopAvailable, titleBar } from "nsh/desktop";
import {
  AnimatedNavIcon,
  AppleSegmented,
  Icon,
  MioWireEmblem,
  TABULAR_NUMS_STYLE,
  UiButton,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiStatusDot,
  UiSwitch,
  UiToolbarIconButton,
  UiTooltip,
  cardSurfaceClass,
  isDark,
  useAccentPalette,
} from "../../ui";
import { formatSpeed } from "../../store/ruleEngine";
import { updatePhase } from "../../store/updaterStore";
import {
  activeTab,
  appMode,
  captureSubTab,
  driverStatus,
  engineRunning,
  exitSettingsView,
  globalBypass,
  helperInstalled,
  navBackStack,
  navigateTab,
  openEngineSettings,
  setGlobalCountdown,
  settingsActiveSection,
  switchAppMode,
  toggleEngine,
  toggleGlobalBypass,
  updatePreferences,
} from "../../store/miowireStore";
import {
  caDialogOpen,
  captureBusy,
  captureCategory,
  captureConfig,
  captureDomains,
  captureHostFilter,
  captureProcessFilter,
  captureProcesses,
  captureStatus,
  captureTotalCount,
  refreshCaptureCaStatusAction,
  toggleCaptureProxyAction,
  toggleCaptureRecordingAction,
} from "../../store/captureStore";
import {
  activeApiTab,
  activeEnvironment,
  apiActiveEnvId,
  apiDeletedUndoState,
  apiEnvDialogOpen,
  apiEnvDialogSection,
  apiEnvironments,
  apiHistory,
  apiRecordToCapture,
  apiSavedRequests,
  apiSidebarSearch,
  apiSidebarSection,
  apiTabs,
  createNewApiTab,
  expandAncestorsOfFolder,
  openApiImportDialog,
  openHistoryEntryInTab,
  setActiveApiEnv,
  undoLastApiDelete,
  updateApiUiPrefs,
} from "../../store/apiStore";
import { envColorHex } from "../../store/apiJsonTools";
import { ApiCollectionTree } from "../ApiCollectionTree";
import { t } from "../../i18n";
import {
  formatApiUrlPath,
  methodBadgeColor,
  NAV_ITEMS,
  type SidebarSharedProps,
} from "./shellShared";

export function SidebarCollapsed(props: SidebarSharedProps) {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  return (
        <View class="w-[56px] shrink-0 flex-col items-center bg-transparent border-r border-black/[0.045] dark:border-white/[0.06]">
          <View
            desktop={{ windowDrag: true }}
            style={{
              height: desktopAvailable ? Math.max(titleBar().height || 0, 26) : 14,
              width: "100%",
            }}
          />

          <View class="flex-1 w-full flex-col items-center px-1.5 pb-2.5 gap-1.5 min-h-0">
            <View class="py-0.5 flex-col items-center gap-1 shrink-0">
              <View desktop={{ windowDrag: true }} class="w-[28px] h-[28px] rounded-[8px] overflow-hidden shadow-[0_2px_6px_rgba(0,0,0,0.16)]">
                <MioWireEmblem size={28} />
              </View>
              <View
                role="button"
                accessible
                accessibilityLabel="展开侧边栏"
                tooltip={<UiTooltip text="展开侧边栏" placement="right" />}
                onPress={() => updatePreferences({ sidebarCollapsed: false })}
                class="w-[28px] h-[22px] rounded-[6px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
              >
                <Icon name="chevronRight" size={12.5} color={dark() ? "#98989D" : "#5C5C62"} />
              </View>
            </View>

            <UiMenu
              align="start"
              placement="right"
              popupClass="min-w-[196px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="切换工作模式"
                  tooltip={
                    <UiTooltip
                      text={`${t("modeSwitchLabel")} · ${t(props.currentModeDef().labelKey)}`}
                      placement="right"
                    />
                  }
                  style={activeTab() !== "settings" ? { backgroundColor: accent().softBg } : undefined}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center relative hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  {appMode() === "capture" ? (
                    <AnimatedNavIcon
                      kind="layers"
                      size={16}
                      color={
                        activeTab() !== "settings"
                          ? accent().icon
                          : dark()
                            ? "#AEAEB2"
                            : "#515156"
                      }
                      trigger={() => props.navIconTriggers.get("captureMode")?.() ?? 0}
                    />
                  ) : appMode() === "api" ? (
                    <AnimatedNavIcon
                      kind="send"
                      size={16}
                      color={
                        activeTab() !== "settings"
                          ? accent().icon
                          : dark()
                            ? "#AEAEB2"
                            : "#515156"
                      }
                      trigger={() => props.navIconTriggers.get("apiMode")?.() ?? 0}
                    />
                  ) : (
                    <AnimatedNavIcon
                      kind="gauge"
                      size={16}
                      color={
                        activeTab() !== "settings"
                          ? accent().icon
                          : dark()
                            ? "#AEAEB2"
                            : "#515156"
                      }
                      trigger={() => props.navIconTriggers.get("overview")?.() ?? 0}
                    />
                  )}
                  {props.modeStatusTone(appMode()) !== "muted" && (
                    <View
                      class={`w-[6px] h-[6px] rounded-full absolute right-[4px] top-[4px] ${
                        props.modeStatusTone(appMode()) === "warning"
                          ? "bg-[#FF9500]"
                          : "bg-[#34C759] dark:bg-[#30D158]"
                      }`}
                    />
                  )}
                </View>
              }
            >
              {props.renderModeMenuItems()}
            </UiMenu>

            <View class="w-[24px] h-[1px] bg-black/[0.07] dark:bg-white/[0.09] my-0.5 shrink-0" />

            {appMode() === "shaping" ? (
              <View class="flex-col items-center gap-1 shrink-0">
                {NAV_ITEMS.map((item) => {
                  const selected = () => activeTab() === item.id;
                  return (
                    <View
                      role="tab"
                      accessible
                      accessibilityLabel={item.ariaZh}
                      tooltip={<UiTooltip text={t(item.labelKey)} placement="right" />}
                      onPress={() => {
                        if (selected()) {
                          props.bumpNavIcon(item.id);
                        } else {
                          navigateTab(item.id);
                        }
                      }}
                      style={selected() ? { backgroundColor: accent().softBg } : undefined}
                      class="w-[36px] h-[36px] rounded-[9px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                    >
                      <AnimatedNavIcon
                        kind={item.icon}
                        size={16}
                        color={selected() ? accent().icon : dark() ? "#AEAEB2" : "#515156"}
                        trigger={() => props.navIconTriggers.get(item.id)?.() ?? 0}
                      />
                    </View>
                  );
                })}
              </View>
            ) : appMode() === "capture" ? (
              <View class="flex-col items-center gap-1 shrink-0">
                <View
                  role="tab"
                  accessible
                  accessibilityLabel={t("captureFlows")}
                  tooltip={<UiTooltip text={t("captureFlows")} placement="right" />}
                  onPress={() => {
                    captureSubTab.set("flows");
                    captureCategory.set("all");
                    captureHostFilter.set("");
                    captureProcessFilter.set("");
                    props.bumpNavIcon("captureFlows");
                    if (activeTab() === "settings") {
                      switchAppMode("capture");
                    }
                  }}
                  style={activeTab() !== "settings" ? { backgroundColor: accent().softBg } : undefined}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  <AnimatedNavIcon
                    kind="activity"
                    size={16}
                    color={activeTab() !== "settings" ? accent().icon : dark() ? "#AEAEB2" : "#515156"}
                    trigger={() => props.navIconTriggers.get("captureFlows")?.() ?? 0}
                  />
                </View>

                <View
                  role="button"
                  accessible
                  accessibilityLabel="展开筛选侧栏"
                  tooltip={<UiTooltip text="展开域名与进程筛选栏" placement="right" />}
                  onPress={() => updatePreferences({ sidebarCollapsed: false })}
                  class={`w-[36px] h-[36px] rounded-[9px] items-center justify-center relative transition-all duration-150 ${
                    captureHostFilter() || captureProcessFilter()
                      ? "bg-black/[0.07] dark:bg-white/[0.12]"
                      : "hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                  }`}
                >
                  <Icon
                    name="filter"
                    size={15}
                    color={
                      captureHostFilter() || captureProcessFilter()
                        ? accent().icon
                        : dark()
                          ? "#AEAEB2"
                          : "#515156"
                    }
                  />
                  {(captureHostFilter() || captureProcessFilter()) && (
                    <View
                      class="w-[6px] h-[6px] rounded-full absolute right-[4px] top-[4px]"
                      style={{ backgroundColor: accent().solid }}
                    />
                  )}
                </View>
              </View>
            ) : (
              <View class="flex-col items-center gap-1 shrink-0">
                <View
                  role="tab"
                  accessible
                  accessibilityLabel="返回接口调试"
                  tooltip={<UiTooltip text={t("modeApi")} placement="right" />}
                  onPress={() => {
                    if (activeTab() === "settings") {
                      exitSettingsView();
                    } else {
                      props.bumpNavIcon("apiMode");
                    }
                  }}
                  style={activeTab() !== "settings" ? { backgroundColor: accent().softBg } : undefined}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  <Icon name="send" size={15} color={activeTab() !== "settings" ? accent().icon : dark() ? "#AEAEB2" : "#515156"} />
                </View>
                <View
                  role="button"
                  accessible
                  accessibilityLabel={t("apiSidebarNewHttp")}
                  tooltip={<UiTooltip text={t("apiSidebarNewHttp")} placement="right" />}
                  onPress={() => {
                    createNewApiTab();
                    if (activeTab() === "settings") switchAppMode("api");
                  }}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  <Icon name="plus" size={16} color={dark() ? "#AEAEB2" : "#515156"} />
                </View>
                <View
                  role="button"
                  accessible
                  accessibilityLabel="展开集合侧栏"
                  tooltip={<UiTooltip text="展开接口集合与历史" placement="right" />}
                  onPress={() => updatePreferences({ sidebarCollapsed: false })}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  <Icon name="folder" size={15} color={dark() ? "#AEAEB2" : "#515156"} />
                </View>
                <View
                  role="button"
                  accessible
                  accessibilityLabel={t("apiSidebarImportBtn")}
                  tooltip={<UiTooltip text={t("apiSidebarImportBtn")} placement="right" />}
                  onPress={() => openApiImportDialog("curl")}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  <Icon name="download" size={15} color={dark() ? "#AEAEB2" : "#515156"} />
                </View>
                <View
                  role="button"
                  accessible
                  accessibilityLabel={t("apiSidebarManageEnv")}
                  tooltip={<UiTooltip text={activeEnvironment()?.name ?? t("apiSidebarNoEnv")} placement="right" />}
                  onPress={() => {
                    apiEnvDialogSection.set("env");
                    apiEnvDialogOpen.set(true);
                  }}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center relative hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  <Icon name="globe" size={15} color={activeEnvironment() ? accent().icon : dark() ? "#AEAEB2" : "#515156"} />
                  {Boolean(activeEnvironment()) && (
                    <View
                      class="w-[6px] h-[6px] rounded-full absolute right-[4px] top-[4px]"
                      style={{ backgroundColor: accent().solid }}
                    />
                  )}
                </View>
              </View>
            )}

            <View class="flex-1" />

            {appMode() === "capture" && activeTab() !== "settings" ? (
              <View
                role="button"
                accessible
                accessibilityLabel={captureStatus().running ? t("captureStopBtn") : t("captureStartBtn")}
                tooltip={
                  <UiTooltip
                    text={`${captureStatus().running ? `${t("captureStopBtn")} (:${captureStatus().port})` : t("captureStartBtn")} · ${captureStatus().caTrusted ? t("captureCaTrusted") : t("captureCaUntrusted")}`}
                    placement="right"
                  />
                }
                onPress={() => {
                  if (!captureBusy()) void toggleCaptureProxyAction();
                }}
                class={`w-[36px] h-[36px] rounded-[9px] items-center justify-center relative transition-all duration-150 ${
                  captureStatus().running
                    ? "bg-[#FF3B30]/14 hover:bg-[#FF3B30]/22"
                    : "bg-[#34C759]/14 hover:bg-[#34C759]/22"
                }`}
              >
                <Icon
                  name={captureStatus().running ? "square" : "play"}
                  size={14}
                  color={
                    captureStatus().running
                      ? dark()
                        ? "#FF453A"
                        : "#FF3B30"
                      : dark()
                        ? "#30D158"
                        : "#248A3D"
                  }
                />
                <View
                  class={`w-[6px] h-[6px] rounded-full absolute right-[4px] top-[4px] ${
                    !captureStatus().running
                      ? "bg-[#AEAEB2]"
                      : captureStatus().recording
                        ? "bg-[#34C759] dark:bg-[#30D158]"
                        : "bg-[#FF9500]"
                  }`}
                />
              </View>
            ) : appMode() === "api" && activeTab() !== "settings" ? (
              <View
                role="button"
                accessible
                accessibilityLabel={t("apiSidebarRecordCaptureLabel")}
                tooltip={
                  <UiTooltip
                    text={`${t("apiSidebarRecordCaptureLabel")}：${apiRecordToCapture() ? "已开启" : "已关闭"}`}
                    placement="right"
                  />
                }
                onPress={() => updateApiUiPrefs({ recordToCapture: !apiRecordToCapture() })}
                class={`w-[36px] h-[36px] rounded-[9px] items-center justify-center relative transition-all duration-150 ${
                  apiRecordToCapture()
                    ? "bg-[#34C759]/14 hover:bg-[#34C759]/22"
                    : "hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                }`}
              >
                <Icon
                  name="activity"
                  size={14}
                  color={apiRecordToCapture() ? (dark() ? "#30D158" : "#248A3D") : dark() ? "#AEAEB2" : "#515156"}
                />
                <View
                  class={`w-[6px] h-[6px] rounded-full absolute right-[4px] top-[4px] ${
                    apiRecordToCapture() ? "bg-[#34C759] dark:bg-[#30D158]" : "bg-[#AEAEB2]"
                  }`}
                />
              </View>
            ) : (
              <View
                role="button"
                accessible
                accessibilityLabel={
                  !engineRunning() ? "启动驱动" : globalBypass() ? "恢复控流" : "暂停控流"
                }
                tooltip={
                  <UiTooltip
                    text={`${props.statusLabel()} · ${!engineRunning() ? t("btnStartDriver") : globalBypass() ? t("btnResumeShaping") : t("btnBypassAll")}`}
                    placement="right"
                  />
                }
                onPress={() => {
                  if (!engineRunning()) toggleEngine();
                  else toggleGlobalBypass();
                }}
                class={`w-[36px] h-[36px] rounded-[9px] items-center justify-center relative transition-all duration-150 ${
                  !engineRunning()
                    ? "bg-[#34C759]/14 hover:bg-[#34C759]/22"
                    : globalBypass()
                      ? "bg-[#FF9500]/16 hover:bg-[#FF9500]/24"
                      : "hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                }`}
              >
                <Icon
                  name={!engineRunning() || globalBypass() ? "play" : "pause"}
                  size={14}
                  color={
                    !engineRunning()
                      ? dark()
                        ? "#30D158"
                        : "#248A3D"
                      : globalBypass()
                        ? dark()
                          ? "#FF9F0A"
                          : "#C96400"
                        : accent().icon
                  }
                />
                <View
                  class={`w-[6px] h-[6px] rounded-full absolute right-[4px] top-[4px] ${
                    !engineRunning()
                      ? "bg-[#AEAEB2]"
                      : globalBypass()
                        ? "bg-[#FF9500]"
                        : "bg-[#34C759] dark:bg-[#30D158]"
                  }`}
                />
              </View>
            )}

            <View
              role="tab"
              accessible
              accessibilityLabel="设置"
              tooltip={<UiTooltip text={t("navSettings")} placement="right" />}
              onPress={() => {
                if (activeTab() === "settings") {
                  exitSettingsView();
                } else {
                  navigateTab("settings");
                }
              }}
              style={activeTab() === "settings" ? { backgroundColor: accent().softBg } : undefined}
              class="w-[36px] h-[36px] rounded-[9px] items-center justify-center relative hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
            >
              <AnimatedNavIcon
                kind="settings"
                size={16}
                color={activeTab() === "settings" ? accent().icon : dark() ? "#AEAEB2" : "#515156"}
                trigger={() => props.navIconTriggers.get("settings")?.() ?? 0}
              />
              {(updatePhase() === "available" || updatePhase() === "ready") && (
                <View class="w-[6px] h-[6px] rounded-full bg-[#007AFF] dark:bg-[#0A84FF] absolute right-[4px] top-[4px]" />
              )}
            </View>
          </View>
        </View>
  );
}
