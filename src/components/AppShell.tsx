import {
  ErrorBoundary,
  Scroll,
  Text,
  View,
  createAnimatedValue,
  createMotion,
  effect,
  keymap,
  reduceMotion,
  signal,
  type Signal,
} from "nsh";
import { isAvailable as desktopAvailable, titleBar } from "nsh/desktop";
import {
  AnimatedNavIcon,
  AppleSegmented,
  Icon,
  MOTION_SPRING,
  MioWireEmblem,
  TABULAR_NUMS_STYLE,
  UiButton,
  UiContextMenu,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiPageTransition,
  UiStatusDot,
  UiSwitch,
  UiToastStack,
  UiToolbarIconButton,
  UiTooltip,
  cardSurfaceClass,
  isDark,
  isWinAcrylic,
  playActionAck,
  playGlyphReplace,
  useAccentPalette,
  type AnimatedNavIconKind,
} from "../ui";
import { formatCountdown, formatSpeed } from "../store/ruleEngine";
import {
  availableUpdate,
  scheduleStartupUpdateCheck,
  updatePhase,
} from "../store/updaterStore";
import {
  activeTab,
  appMode,
  apps,
  captureSubTab,
  connections,
  dismissToast,
  driverStatus,
  engineRunning,
  globalBypass,
  globalExpiresAt,
  helperInstalled,
  navBackStack,
  navigateTab,
  nowTickMs,
  openEngineSettings,
  pipes,
  popNavBack,
  preferences,
  rules,
  selectedAppId,
  selectedPipeId,
  selectedRuleId,
  setGlobalCountdown,
  settingsActiveSection,
  switchAppMode,
  systemLiveDownBps,
  systemLiveUpBps,
  toasts,
  toggleEngine,
  toggleGlobalBypass,
  updatePreferences,
} from "../store/miowireStore";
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
  startCapturePolling,
  toggleCaptureProxyAction,
  toggleCaptureRecordingAction,
} from "../store/captureStore";
import {
  activeApiTab,
  activeEnvironment,
  apiActiveEnvId,
  apiDeletedUndoState,
  apiEnvDialogOpen,
  apiEnvDialogSection,
  apiEnvironments,
  apiFolders,
  apiHistory,
  apiRecordToCapture,
  apiSavedRequests,
  apiSidebarSearch,
  apiSidebarSection,
  apiTabs,
  createApiFolder,
  createNewApiTab,
  deleteApiFolder,
  deleteSavedApiRequest,
  duplicateSavedApiRequest,
  openApiImportDialog,
  openHistoryEntryInTab,
  openSavedRequestInTab,
  setActiveApiEnv,
  startApiWorkspacePolling,
  toggleApiFolderExpanded,
  undoLastApiDelete,
  updateApiUiPrefs,
} from "../store/apiStore";
import { envColorHex } from "../store/apiJsonTools";
import { ApiLabPage } from "../pages/ApiLabPage";
import { AppsPage } from "../pages/AppsPage";
import { CapturePage } from "../pages/CapturePage";
import { ConnectionsPage } from "../pages/ConnectionsPage";
import { OverviewPage } from "../pages/OverviewPage";
import { PipesPage } from "../pages/PipesPage";
import { RulesPage } from "../pages/RulesPage";
import { SettingsPage } from "../pages/SettingsPage";
import { t, type TranslationKey } from "../i18n";
import type { ApiHttpMethod, ApiSavedRequest } from "../types/api";
import type { AppMode, NavTab } from "../types/miowire";

interface NavDef {
  id: NavTab;
  labelKey: TranslationKey;
  ariaZh: string;
  icon: AnimatedNavIconKind;
}

type NavTriggerKey = NavTab | "captureFlows" | "captureMode" | "apiMode";

const NAV_ITEMS: NavDef[] = [
  { id: "overview", labelKey: "navOverview", ariaZh: "概览", icon: "gauge" },
  { id: "pipes", labelKey: "navPipes", ariaZh: "管道", icon: "sliders" },
  { id: "apps", labelKey: "navApps", ariaZh: "应用", icon: "appWindow" },
  { id: "rules", labelKey: "navRules", ariaZh: "规则", icon: "filter" },
  { id: "connections", labelKey: "navConnections", ariaZh: "连接", icon: "activity" },
];

const NAV_ITEM_HEIGHT = 35;
const NAV_ITEM_GAP = 4;
const NAV_STRIDE = NAV_ITEM_HEIGHT + NAV_ITEM_GAP;

interface AppModeDef {
  id: AppMode;
  labelKey: TranslationKey;
  icon: AnimatedNavIconKind;
  shortcut: string;
}

const APP_MODES: AppModeDef[] = [
  { id: "shaping", labelKey: "modeShapingFull", icon: "gauge", shortcut: "Ctrl+1" },
  { id: "capture", labelKey: "modeCaptureFull", icon: "layers", shortcut: "Ctrl+2" },
  { id: "api", labelKey: "modeApiFull", icon: "send", shortcut: "Ctrl+3" },
];

function methodBadgeColor(method: ApiHttpMethod, dark: boolean): string {
  switch (method) {
    case "GET":
      return dark ? "#30D158" : "#248A3D";
    case "POST":
      return dark ? "#FF9F0A" : "#C96400";
    case "PUT":
    case "PATCH":
      return dark ? "#64D2FF" : "#007AFF";
    case "DELETE":
      return dark ? "#FF453A" : "#FF3B30";
    case "WS":
      return dark ? "#BF5AF2" : "#AF52DE";
    default:
      return dark ? "#AEAEB2" : "#515156";
  }
}

function formatApiUrlPath(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "/";
  return trimmed.replace(/^https?:\/\/[^/?#]+/i, "").replace(/^wss?:\/\/[^/?#]+/i, "") || "/";
}

export function AppShell() {
  const initialIdx = Math.max(
    0,
    NAV_ITEMS.findIndex((n) => n.id === activeTab()),
  );
  const pillY = createAnimatedValue(initialIdx * NAV_STRIDE);
  const navIconTriggers = new Map<NavTriggerKey, Signal<number>>([
    ["overview", signal(0)],
    ["pipes", signal(0)],
    ["apps", signal(0)],
    ["rules", signal(0)],
    ["connections", signal(0)],
    ["settings", signal(0)],
    ["captureFlows", signal(0)],
    ["captureMode", signal(0)],
    ["apiMode", signal(0)],
  ]);
  const bumpNavIcon = (key: NavTriggerKey) => {
    navIconTriggers.get(key)?.update((n) => n + 1);
  };
  const toggleGlyphMotion = createMotion();
  const togglePillMotion = createMotion();

  let prevTab: NavTab | null = null;
  effect(() => {
    const current = activeTab();
    const idx = Math.max(
      0,
      NAV_ITEMS.findIndex((n) => n.id === current),
    );
    const targetY = idx * NAV_STRIDE;
    if (prevTab === null || reduceMotion()) {
      pillY.set(targetY);
    } else if (current !== prevTab) {
      void pillY.spring(targetY, MOTION_SPRING.selection);
      bumpNavIcon(current);
    }
    prevTab = current;
  });

  const creatingFolder = signal(false);
  const newFolderName = signal("");

  let prevMode: AppMode | null = null;
  effect(() => {
    const mode = appMode();
    if (prevMode !== null && mode !== prevMode) {
      if (mode === "capture") {
        bumpNavIcon("captureMode");
        bumpNavIcon("captureFlows");
      } else if (mode === "api") {
        bumpNavIcon("apiMode");
      } else {
        bumpNavIcon(activeTab());
      }
    }
    prevMode = mode;
  });

  let prevEngineState: string | null = null;
  effect(() => {
    const stateKey = `${engineRunning()}-${globalBypass()}`;
    if (prevEngineState !== null && stateKey !== prevEngineState) {
      playGlyphReplace(toggleGlyphMotion);
      if (engineRunning() && !globalBypass()) {
        playActionAck(togglePillMotion);
      }
    }
    prevEngineState = stateKey;
  });

  keymap.bind({
    "mod+1": () => switchAppMode("shaping"),
    "mod+2": () => switchAppMode("capture"),
    "mod+3": () => switchAppMode("api"),
    "mod+,": () => navigateTab("settings"),
    "alt+left": () => popNavBack(),
    "mod+shift+p": () => toggleGlobalBypass(),
  });

  const hasNativeBackdrop = () => preferences().windowBackdrop !== "none";
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  scheduleStartupUpdateCheck();
  startCapturePolling();
  startApiWorkspacePolling();

  const totalDownBps = () => systemLiveDownBps();
  const totalUpBps = () => systemLiveUpBps();

  const statusLabel = () => {
    if (!engineRunning()) return t("statusStopped");
    if (globalBypass()) return t("statusBypass");
    return t("statusActive");
  };

  const statusTone = (): "success" | "warning" | "muted" => {
    if (!engineRunning()) return "muted";
    if (globalBypass()) return "warning";
    return "success";
  };

  const countdownLabel = () => formatCountdown(globalExpiresAt(), nowTickMs());

  const navBadgeCount = (id: NavTab): number | null => {
    if (id === "pipes") return pipes().filter((p) => p.enabled).length;
    if (id === "apps") return apps().filter((a) => a.enabled).length;
    if (id === "rules") return rules().filter((r) => r.enabled).length;
    if (id === "connections") return connections().length;
    return null;
  };

  const hasSecondary = () => {
    if (navBackStack().length > 0) return true;
    const tab = activeTab();
    return (
      (tab === "pipes" && selectedPipeId() !== null) ||
      (tab === "apps" && selectedAppId() !== null) ||
      (tab === "rules" && selectedRuleId() !== null)
    );
  };

  const secondaryContext = (): {
    backLabel: string;
    backAccessibilityLabel: string;
    title: string;
    onBack: () => void;
  } | null => {
    const stack = navBackStack();
    const topBack = stack.length > 0 ? stack[stack.length - 1] : null;
    const tab = activeTab();

    if (tab === "pipes" && selectedPipeId()) {
      const p = pipes().find((x) => x.id === selectedPipeId());
      if (p) {
        return {
          backLabel: topBack?.label ?? t("backPipes"),
          backAccessibilityLabel: topBack?.label ?? "返回列表",
          title: p.name,
          onBack: popNavBack,
        };
      }
    }
    if (tab === "apps" && selectedAppId()) {
      const a = apps().find((x) => x.id === selectedAppId());
      if (a) {
        return {
          backLabel: topBack?.label ?? t("backApps"),
          backAccessibilityLabel: topBack?.label ?? "返回列表",
          title: a.name,
          onBack: popNavBack,
        };
      }
    }
    if (tab === "rules" && selectedRuleId()) {
      const r = rules().find((x) => x.id === selectedRuleId());
      if (r) {
        return {
          backLabel: topBack?.label ?? t("backRules"),
          backAccessibilityLabel: topBack?.label ?? "返回列表",
          title: `#${r.priority} · ${r.name}`,
          onBack: popNavBack,
        };
      }
    }
    if (topBack) {
      const navItem = NAV_ITEMS.find((n) => n.id === tab);
      return {
        backLabel: topBack.label,
        backAccessibilityLabel: topBack.label,
        title: navItem ? t(navItem.labelKey) : "MioWire",
        onBack: popNavBack,
      };
    }
    return null;
  };

  const pageTitle = () => {
    const sec = secondaryContext();
    if (sec) return sec.title;
    if (activeTab() === "settings") return t("navSettings");
    if (appMode() === "capture") return t("modeCapture");
    if (appMode() === "api") return activeApiTab().draft.name || t("modeApiFull");
    const navItem = NAV_ITEMS.find((n) => n.id === activeTab());
    return navItem ? t(navItem.labelKey) : "MioWire";
  };

  const transitionKey = () => {
    const tab = activeTab();
    if (tab === "settings") return "settings";
    if (appMode() === "capture") return `capture:${captureSubTab()}`;
    if (appMode() === "api") return "api";
    if (tab === "pipes") return `pipes:${selectedPipeId() ?? "list"}`;
    if (tab === "apps") return `apps:${selectedAppId() ?? "list"}`;
    if (tab === "rules") return `rules:${selectedRuleId() ?? "list"}`;
    return tab;
  };

  const renderPage = () => {
    if (activeTab() === "settings") {
      return <SettingsPage />;
    }
    if (appMode() === "capture") {
      return <CapturePage />;
    }
    if (appMode() === "api") {
      return <ApiLabPage />;
    }
    switch (activeTab()) {
      case "pipes":
        return <PipesPage />;
      case "apps":
        return <AppsPage />;
      case "rules":
        return <RulesPage />;
      case "connections":
        return <ConnectionsPage />;
      default:
        return <OverviewPage />;
    }
  };

  const isSidebarCollapsed = () => Boolean(preferences().sidebarCollapsed);

  const modeStatusTone = (id: AppMode): "success" | "warning" | "muted" => {
    if (id === "capture") {
      return captureStatus().running ? "success" : "muted";
    }
    if (id === "api") {
      if (activeApiTab().sending || activeApiTab().wsView?.connected) {
        return "success";
      }
      return apiRecordToCapture() && captureStatus().running ? "success" : "muted";
    }
    return statusTone();
  };

  const currentModeDef = () =>
    APP_MODES.find((m) => m.id === appMode()) ?? APP_MODES[0]!;

  const submitNewFolder = () => {
    const name = newFolderName().trim();
    if (name) {
      createApiFolder(name, null);
    }
    newFolderName.set("");
    creatingFolder.set(false);
  };

  const renderModeMenuItems = () => (
    <>
      {APP_MODES.map((item) => (
        <UiMenuItem
          label={t(item.labelKey)}
          icon={item.icon}
          statusTone={modeStatusTone(item.id)}
          shortcut={item.shortcut}
          checked={appMode() === item.id && activeTab() !== "settings"}
          onSelect={() => {
            if (item.id === "capture" && appMode() === "capture" && activeTab() !== "settings") {
              bumpNavIcon("captureMode");
              bumpNavIcon("captureFlows");
            } else if (item.id === "api" && appMode() === "api" && activeTab() !== "settings") {
              bumpNavIcon("apiMode");
            } else {
              switchAppMode(item.id);
            }
          }}
        />
      ))}
    </>
  );

  const pillSurfaceCls = () =>
    isWinAcrylic()
      ? "bg-white/48 hover:bg-white/68 border border-white/40 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] dark:border-white/[0.12]"
      : "bg-white/75 hover:bg-white/95 border border-black/[0.08] dark:bg-white/[0.09] dark:hover:bg-white/[0.14] dark:border-white/[0.10]";

  return (
    <View
      class={`flex-1 flex-row min-h-0 min-w-0 ${
        !hasNativeBackdrop()
          ? "bg-[#F3F3F7] dark:bg-[#1C1C1E]"
          : isWinAcrylic()
            ? "bg-[#F4F5F7]/[0.48] dark:bg-[#1A1A1E]/[0.48]"
            : "bg-transparent"
      }`}
    >
      {/* Left Unified Collapsible Sidebar (Both Shaping & Capture Modes) */}
      {isSidebarCollapsed() ? (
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
                      text={`${t("modeSwitchLabel")} · ${t(currentModeDef().labelKey)}`}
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
                      trigger={() => navIconTriggers.get("captureMode")?.() ?? 0}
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
                      trigger={() => navIconTriggers.get("apiMode")?.() ?? 0}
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
                      trigger={() => navIconTriggers.get("overview")?.() ?? 0}
                    />
                  )}
                  {modeStatusTone(appMode()) !== "muted" && (
                    <View
                      class={`w-[6px] h-[6px] rounded-full absolute right-[4px] top-[4px] ${
                        modeStatusTone(appMode()) === "warning"
                          ? "bg-[#FF9500]"
                          : "bg-[#34C759] dark:bg-[#30D158]"
                      }`}
                    />
                  )}
                </View>
              }
            >
              {renderModeMenuItems()}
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
                          bumpNavIcon(item.id);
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
                        trigger={() => navIconTriggers.get(item.id)?.() ?? 0}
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
                    bumpNavIcon("captureFlows");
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
                    trigger={() => navIconTriggers.get("captureFlows")?.() ?? 0}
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
                  role="button"
                  accessible
                  accessibilityLabel={t("apiSidebarNewHttp")}
                  tooltip={<UiTooltip text={t("apiSidebarNewHttp")} placement="right" />}
                  onPress={() => {
                    createNewApiTab();
                    if (activeTab() === "settings") switchAppMode("api");
                  }}
                  style={activeTab() !== "settings" ? { backgroundColor: accent().softBg } : undefined}
                  class="w-[36px] h-[36px] rounded-[9px] items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-all duration-150"
                >
                  <Icon name="plus" size={16} color={activeTab() !== "settings" ? accent().icon : dark() ? "#AEAEB2" : "#515156"} />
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
                    text={`${statusLabel()} · ${!engineRunning() ? t("btnStartDriver") : globalBypass() ? t("btnResumeShaping") : t("btnBypassAll")}`}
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
                  bumpNavIcon("settings");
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
                trigger={() => navIconTriggers.get("settings")?.() ?? 0}
              />
              {(updatePhase() === "available" || updatePhase() === "ready") && (
                <View class="w-[6px] h-[6px] rounded-full bg-[#007AFF] dark:bg-[#0A84FF] absolute right-[4px] top-[4px]" />
              )}
            </View>
          </View>
        </View>
      ) : (
      <View class={`${appMode() === "api" ? "w-[232px]" : "w-[210px]"} shrink-0 flex-col bg-transparent`}>
        <View
          desktop={{ windowDrag: true }}
          style={{
            height: desktopAvailable ? Math.max(titleBar().height || 0, 26) : 14,
            paddingLeft: desktopAvailable ? titleBar().left : 0,
          }}
        />

        <View class="flex-1 flex-col px-3 pb-3 min-h-0">
          {/* Compact Brand Lockup + Unified Collapse Toggle */}
          <View desktop={{ windowDrag: true }} class="flex-row items-center justify-between gap-2 px-2 pb-2.5 shrink-0">
            <View class="flex-row items-center gap-2.5 min-w-0">
              <View class="w-[30px] h-[30px] rounded-[9px] overflow-hidden shadow-[0_2px_6px_rgba(0,0,0,0.16)] shrink-0">
                <MioWireEmblem size={30} />
              </View>
              <View class="flex-col min-w-0 justify-center">
                <Text class="text-[14.5px] font-bold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  MioWire
                </Text>
              </View>
            </View>

            <View desktop={{ windowDrag: false }}>
              <View
                role="button"
                accessible
                accessibilityLabel="收起侧边栏"
                tooltip={<UiTooltip text="收起侧边栏" placement="right" />}
                onPress={() => updatePreferences({ sidebarCollapsed: true })}
                class="w-[26px] h-[26px] rounded-[7px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09] shrink-0"
              >
                <Icon name="chevronLeft" size={13.5} color={dark() ? "#98989D" : "#5C5C62"} />
              </View>
            </View>
          </View>

          {/* MyDouyin-style Dropdown Workspace Mode Switcher */}
          <View class="mb-2.5 shrink-0">
            <UiMenu
              align="start"
              placement="bottom"
              popupClass="w-[186px] min-w-[186px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="切换工作模式"
                  class="h-[34px] px-2 rounded-[10px] bg-black/[0.045] hover:bg-black/[0.075] dark:bg-white/[0.07] dark:hover:bg-white/[0.11] border border-black/[0.05] dark:border-white/[0.08] flex-row items-center justify-between gap-2 transition-colors"
                >
                  <View class="flex-row items-center gap-2 min-w-0 flex-1">
                    <View
                      style={{ backgroundColor: accent().softBg }}
                      class="w-[22px] h-[22px] rounded-[6px] items-center justify-center shrink-0"
                    >
                      {appMode() === "capture" ? (
                        <AnimatedNavIcon
                          kind="layers"
                          size={13}
                          color={accent().icon}
                          trigger={() => navIconTriggers.get("captureMode")?.() ?? 0}
                        />
                      ) : appMode() === "api" ? (
                        <AnimatedNavIcon
                          kind="send"
                          size={13}
                          color={accent().icon}
                          trigger={() => navIconTriggers.get("apiMode")?.() ?? 0}
                        />
                      ) : (
                        <AnimatedNavIcon
                          kind="gauge"
                          size={13}
                          color={accent().icon}
                          trigger={() => navIconTriggers.get("overview")?.() ?? 0}
                        />
                      )}
                    </View>
                    <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {t(currentModeDef().labelKey)}
                    </Text>
                    <UiStatusDot tone={modeStatusTone(appMode())} />
                  </View>
                  <Icon
                    name="chevronDown"
                    size={12.5}
                    color={dark() ? "#98989D" : "#5C5C62"}
                  />
                </View>
              }
            >
              {renderModeMenuItems()}
            </UiMenu>
          </View>

          <View class="mb-2 mx-1 h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />

          {/* Mode-Specific Sidebar Navigation */}
          {appMode() === "shaping" ? (
            <View class="relative flex-1 flex-col gap-1 min-h-0">
              {activeTab() !== "settings" && (
                <View
                  class="pointer-events-none absolute left-0 right-0 h-[35px] rounded-[9px] flex-row items-center bg-black/[0.08] dark:bg-white/[0.13] border border-black/[0.03] dark:border-white/[0.05]"
                  style={{ transform: [{ translateY: pillY }] }}
                >
                  <View
                    class="w-[3px] h-[16px] rounded-full ml-1"
                    style={{ backgroundColor: accent().solid }}
                  />
                </View>
              )}

              {NAV_ITEMS.map((item) => {
                const selected = () => activeTab() === item.id;
                const badge = () => navBadgeCount(item.id);
                const iconColor = () =>
                  selected() ? accent().icon : dark() ? "#AEAEB2" : "#515156";

                return (
                  <View
                    role="tab"
                    accessible
                    accessibilityLabel={item.ariaZh}
                    onPress={() => {
                      if (activeTab() === item.id) {
                        bumpNavIcon(item.id);
                      } else {
                        navigateTab(item.id);
                      }
                    }}
                    class={`relative h-[35px] px-3 rounded-[9px] flex-row items-center justify-between transition-all duration-150 active:scale-[0.985] motion-reduce:active:scale-100 motion-reduce:transition-none ${
                      selected() ? "" : "hover:bg-black/[0.045] dark:hover:bg-white/[0.065]"
                    }`}
                  >
                    <View class="flex-row items-center gap-2.5 min-w-0">
                      <AnimatedNavIcon
                        kind={item.icon}
                        size={16}
                        color={iconColor()}
                        trigger={() => navIconTriggers.get(item.id)?.() ?? 0}
                      />
                      <Text
                        class={`text-[13px] truncate ${
                          selected()
                            ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                            : "font-medium text-[#3A3A3C] dark:text-[#E5E5EA]"
                        }`}
                      >
                        {t(item.labelKey)}
                      </Text>
                    </View>

                    {badge() !== null && (
                      <View class="px-1.5 py-0.5 rounded-full bg-black/[0.07] dark:bg-white/[0.13]">
                        <Text
                          class="text-[10.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                          style={TABULAR_NUMS_STYLE}
                        >
                          {badge()}
                        </Text>
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          ) : appMode() === "capture" ? (
            <View class="flex-1 flex-col gap-1 min-h-0">
              <View class="flex-row items-center gap-1 shrink-0">
                <View
                  role="tab"
                  accessible
                  accessibilityLabel={t("captureFlows")}
                  onPress={() => {
                    captureSubTab.set("flows");
                    captureCategory.set("all");
                    captureHostFilter.set("");
                    captureProcessFilter.set("");
                    bumpNavIcon("captureFlows");
                    if (activeTab() === "settings") {
                      switchAppMode("capture");
                    }
                  }}
                  class={`flex-1 min-w-0 h-[33px] px-2.5 rounded-[9px] flex-row items-center justify-between transition-all duration-150 ${
                    activeTab() !== "settings" && captureCategory() === "all" && !captureHostFilter() && !captureProcessFilter()
                      ? "bg-black/[0.08] dark:bg-white/[0.13] border border-black/[0.03] dark:border-white/[0.05]"
                      : "hover:bg-black/[0.045] dark:hover:bg-white/[0.065]"
                  }`}
                >
                  <View class="flex-row items-center gap-2 min-w-0">
                    <AnimatedNavIcon
                      kind="activity"
                      size={15}
                      color={activeTab() !== "settings" ? accent().icon : dark() ? "#AEAEB2" : "#515156"}
                      trigger={() => navIconTriggers.get("captureFlows")?.() ?? 0}
                    />
                    <Text
                      class={`text-[12.5px] truncate ${
                        activeTab() !== "settings" && captureCategory() === "all"
                          ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                          : "font-medium text-[#3A3A3C] dark:text-[#E5E5EA]"
                      }`}
                    >
                      {t("captureFlows")}
                    </Text>
                  </View>

                  {captureTotalCount() > 0 && (
                    <View class="px-1.5 py-0.5 rounded-full bg-black/[0.07] dark:bg-white/[0.13]">
                      <Text
                        class="text-[10.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                        style={TABULAR_NUMS_STYLE}
                      >
                        {captureTotalCount()}
                      </Text>
                    </View>
                  )}
                </View>
              </View>

              <Scroll class="flex-1 min-h-0" contentClass="flex-col gap-2 pt-1 pb-1">
                {Boolean(captureHostFilter() || captureProcessFilter()) && (
                  <View
                    role="button"
                    accessible
                    accessibilityLabel="清除侧栏抓包筛选"
                    onPress={() => {
                      captureHostFilter.set("");
                      captureProcessFilter.set("");
                    }}
                    class="px-2.5 py-1 rounded-[7px] bg-[#007AFF]/12 dark:bg-[#0A84FF]/18 flex-row items-center justify-between"
                  >
                    <Text class="text-[11px] font-medium text-[#007AFF] dark:text-[#64D2FF] truncate">
                      {t("captureSidebarAll")}
                    </Text>
                    <Icon name="x" size={11} color={dark() ? "#64D2FF" : "#007AFF"} />
                  </View>
                )}

                {captureDomains().length > 0 && (
                  <View class="flex-col gap-0.5">
                    <Text class="px-2 py-0.5 text-[10.5px] font-semibold text-[#5C5C62] dark:text-[#8E8E93]">
                      {t("captureSidebarDomains")}
                    </Text>
                    {captureDomains()
                      .slice(0, 12)
                      .map((dom) => {
                        const active = () => captureHostFilter() === dom.name;
                        return (
                          <View
                            role="button"
                            accessible
                            accessibilityLabel={`筛选域名 ${dom.name}`}
                            onPress={() => captureHostFilter.set(active() ? "" : dom.name)}
                            class={`px-2 py-1 rounded-[7px] flex-row items-center justify-between gap-1 ${
                              active()
                                ? "bg-black/[0.08] dark:bg-white/[0.13]"
                                : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                            }`}
                          >
                            <Text class="text-[11.5px] text-[#1D1D1F] dark:text-[#E5E5EA] truncate flex-1 min-w-0">
                              {dom.name}
                            </Text>
                            <Text class="text-[10px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                              {dom.count}
                            </Text>
                          </View>
                        );
                      })}
                  </View>
                )}

                {captureProcesses().length > 0 && (
                  <View class="flex-col gap-0.5">
                    <Text class="px-2 py-0.5 text-[10.5px] font-semibold text-[#5C5C62] dark:text-[#8E8E93]">
                      {t("captureSidebarProcesses")}
                    </Text>
                    {captureProcesses()
                      .slice(0, 12)
                      .map((proc) => {
                        const active = () => captureProcessFilter() === proc.name;
                        return (
                          <View
                            role="button"
                            accessible
                            accessibilityLabel={`筛选进程 ${proc.name}`}
                            onPress={() => captureProcessFilter.set(active() ? "" : proc.name)}
                            class={`px-2 py-1 rounded-[7px] flex-row items-center justify-between gap-1 ${
                              active()
                                ? "bg-black/[0.08] dark:bg-white/[0.13]"
                                : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                            }`}
                          >
                            <Text class="text-[11.5px] text-[#1D1D1F] dark:text-[#E5E5EA] truncate flex-1 min-w-0">
                              {proc.name}
                            </Text>
                            <Text class="text-[10px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                              {proc.count}
                            </Text>
                          </View>
                        );
                      })}
                  </View>
                )}

                {captureDomains().length === 0 && captureProcesses().length === 0 && (
                  <View class="px-2.5 py-2 rounded-[9px] bg-black/[0.025] dark:bg-white/[0.035] border border-black/[0.04] dark:border-white/[0.05]">
                    <Text class="text-[11px] leading-[16px] text-[#5C5C62] dark:text-[#98989D]">
                      {t("captureEmptyDesc")}
                    </Text>
                  </View>
                )}
              </Scroll>
            </View>
          ) : (
            <View class="flex-1 flex-col gap-1.5 min-h-0">
              {/* Row 1: Environment Switcher + New Request Menu + Import */}
              <View class="flex-row items-center gap-1 shrink-0">
                <View class="flex-1 min-w-0">
                  <UiMenu
                    align="start"
                    placement="bottom"
                    popupClass="w-[216px] min-w-[216px]"
                    trigger={
                      <View
                        role="button"
                        accessible
                        accessibilityLabel="切换接口环境变量"
                        class="h-[28px] px-2 rounded-[8px] bg-black/[0.04] hover:bg-black/[0.075] dark:bg-white/[0.06] dark:hover:bg-white/[0.10] border border-black/[0.05] dark:border-white/[0.07] flex-row items-center justify-between gap-1.5"
                      >
                        <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                          {activeEnvironment() ? (
                            <View
                              class="w-[7px] h-[7px] rounded-full shrink-0"
                              style={{
                                backgroundColor: envColorHex(
                                  activeEnvironment()!.color ??
                                    (activeEnvironment()!.isProduction ? "red" : "green"),
                                  dark(),
                                ),
                              }}
                            />
                          ) : (
                            <Icon name="globe" size={12} color={dark() ? "#98989D" : "#5C5C62"} />
                          )}
                          <Text class="text-[11.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                            {activeEnvironment()?.name ?? t("apiSidebarNoEnv")}
                          </Text>
                        </View>
                        <Icon name="chevronDown" size={11} color={dark() ? "#98989D" : "#5C5C62"} />
                      </View>
                    }
                  >
                    <UiMenuItem
                      label={t("apiSidebarNoEnv")}
                      checked={apiActiveEnvId() === null}
                      onSelect={() => setActiveApiEnv(null)}
                    />
                    {apiEnvironments().map((env) => (
                      <UiMenuItem
                        label={`${env.name} (${env.variables.filter((v) => v.enabled).length})`}
                        checked={apiActiveEnvId() === env.id}
                        statusTone={env.isProduction ? "warning" : undefined}
                        onSelect={() => setActiveApiEnv(env.id)}
                      />
                    ))}
                    <UiMenuSeparator />
                    <UiMenuItem
                      label={t("apiSidebarManageEnv")}
                      icon="settings"
                      onSelect={() => {
                        apiEnvDialogSection.set("env");
                        apiEnvDialogOpen.set(true);
                      }}
                    />
                  </UiMenu>
                </View>

                <UiMenu
                  align="end"
                  placement="bottom"
                  trigger={
                    <View
                      testID="api-sidebar-new-btn"
                      role="button"
                      accessible
                      accessibilityLabel={t("apiSidebarNewHttp")}
                      tooltip={<UiTooltip text="新建请求 / 目录" placement="bottom" />}
                      class="w-[28px] h-[28px] rounded-[8px] bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] border border-black/[0.05] dark:border-white/[0.07] items-center justify-center shrink-0"
                    >
                      <Icon name="plus" size={13} color={dark() ? "#F5F5F7" : "#1D1D1F"} />
                    </View>
                  }
                >
                  <UiMenuItem
                    label={t("apiSidebarNewHttp")}
                    icon="send"
                    shortcut="Ctrl+T"
                    onSelect={() => {
                      createNewApiTab();
                      if (activeTab() === "settings") switchAppMode("api");
                    }}
                  />
                  <UiMenuItem
                    label={t("apiSidebarNewWs")}
                    icon="zap"
                    onSelect={() => {
                      createNewApiTab({
                        method: "WS",
                        name: "WebSocket 会话",
                        url: "wss://echo.websocket.events",
                      });
                      if (activeTab() === "settings") switchAppMode("api");
                    }}
                  />
                  <UiMenuSeparator />
                  <UiMenuItem
                    label={t("apiSidebarNewFolder")}
                    icon="folder"
                    onSelect={() => {
                      apiSidebarSection.set("collections");
                      creatingFolder.set(true);
                    }}
                  />
                </UiMenu>

                <View
                  testID="api-sidebar-import-btn"
                  role="button"
                  accessible
                  accessibilityLabel={t("apiSidebarImportBtn")}
                  tooltip={<UiTooltip text={t("apiSidebarImportBtn")} placement="bottom" />}
                  onPress={() => openApiImportDialog("curl")}
                  class="w-[28px] h-[28px] rounded-[8px] bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] border border-black/[0.05] dark:border-white/[0.07] items-center justify-center shrink-0"
                >
                  <Icon name="download" size={13} color={dark() ? "#F5F5F7" : "#1D1D1F"} />
                </View>
              </View>

              {creatingFolder() && (
                <View class="flex-row items-center gap-1 shrink-0">
                  <UiInput
                    value={newFolderName()}
                    onChange={(v) => newFolderName.set(v)}
                    placeholder="输入目录名…"
                    class="flex-1 min-w-0"
                  />
                  <UiToolbarIconButton
                    icon="check"
                    tone="accent"
                    accessibilityLabel="创建目录"
                    tooltip="创建目录"
                    onPress={submitNewFolder}
                  />
                  <UiToolbarIconButton
                    icon="x"
                    accessibilityLabel="取消"
                    tooltip="取消"
                    onPress={() => {
                      newFolderName.set("");
                      creatingFolder.set(false);
                    }}
                  />
                </View>
              )}

              {/* Row 2: Collections / History Switcher */}
              <View class="flex-row items-center gap-1 shrink-0">
                <AppleSegmented<"collections" | "history">
                  size="sm"
                  class="flex-1 min-w-0"
                  value={apiSidebarSection()}
                  options={[
                    { value: "collections", label: t("apiSidebarCollections") },
                    {
                      value: "history",
                      label:
                        apiHistory().length > 0
                          ? `${t("apiSidebarHistory")} (${apiHistory().length})`
                          : t("apiSidebarHistory"),
                    },
                  ]}
                  onChange={(sec) => apiSidebarSection.set(sec)}
                />
                {apiSidebarSection() === "history" && apiHistory().length > 0 && (
                  <UiToolbarIconButton
                    icon="trash"
                    accessibilityLabel="清空调试历史"
                    tooltip="清空调试历史"
                    onPress={() => apiHistory.set([])}
                  />
                )}
              </View>

              {/* Row 3: Search Filter + Locate Active Tab */}
              <View class="flex-row items-center gap-1 shrink-0">
                <UiInput
                  value={apiSidebarSearch()}
                  onChange={(v) => apiSidebarSearch.set(v)}
                  placeholder={t("apiSidebarSearchPlaceholder")}
                  icon="search"
                  class="flex-1 min-w-0"
                />
                {Boolean(apiSidebarSearch().trim()) ? (
                  <UiToolbarIconButton
                    icon="x"
                    accessibilityLabel="清空搜索"
                    tooltip="清空搜索"
                    onPress={() => apiSidebarSearch.set("")}
                  />
                ) : activeApiTab().savedId ? (
                  <UiToolbarIconButton
                    icon="activity"
                    accessibilityLabel="定位当前打开接口"
                    tooltip="在集合中定位当前标签"
                    onPress={() => {
                      apiSidebarSection.set("collections");
                      const cur = apiSavedRequests().find((r) => r.id === activeApiTab().savedId);
                      if (cur?.folderId) {
                        const fld = apiFolders().find((f) => f.id === cur.folderId);
                        if (fld && !fld.expanded) toggleApiFolderExpanded(fld.id);
                      }
                    }}
                  />
                ) : null}
              </View>

              {apiDeletedUndoState() && (
                <View class="px-2.5 py-1.5 rounded-[8px] bg-[#007AFF]/12 dark:bg-[#0A84FF]/18 border border-[#007AFF]/25 flex-row items-center justify-between gap-2 shrink-0">
                  <Text class="text-[11px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                    已删除 {apiDeletedUndoState()!.label}
                  </Text>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel="撤销删除"
                    onPress={undoLastApiDelete}
                    class="px-2 py-0.5 rounded-[5px] bg-[#007AFF] dark:bg-[#0A84FF] shrink-0"
                  >
                    <Text class="text-[10.5px] font-semibold text-white">撤销</Text>
                  </View>
                </View>
              )}

              {/* Row 4: Collection Tree or History List */}
              <Scroll class="flex-1 min-h-0" contentClass="flex-col gap-1 pt-0.5 pb-1">
                {apiSidebarSection() === "collections" ? (() => {
                  const kw = apiSidebarSearch().trim().toLowerCase();
                  const filteredReqs = apiSavedRequests().filter(
                    (r) =>
                      !kw ||
                      r.draft.name.toLowerCase().includes(kw) ||
                      r.draft.url.toLowerCase().includes(kw) ||
                      r.draft.method.toLowerCase().includes(kw),
                  );
                  const activeSavedId = activeApiTab().savedId;

                  const renderSavedRow = (req: ApiSavedRequest, indented: boolean) => {
                    const isOpen = activeSavedId === req.id && activeTab() !== "settings";
                    return (
                      <UiContextMenu
                        trigger={
                          <View
                            class={`group h-[28px] rounded-[7px] flex-row items-center justify-between gap-1 ${
                              indented ? "pl-5 pr-1.5" : "px-2"
                            } ${
                              isOpen
                                ? "bg-black/[0.08] dark:bg-white/[0.13]"
                                : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                            }`}
                          >
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={`打开接口 ${req.draft.name}`}
                              onPress={() => {
                                openSavedRequestInTab(req.id);
                                if (activeTab() === "settings") switchAppMode("api");
                              }}
                              class="flex-1 min-w-0 flex-row items-center gap-1.5"
                            >
                              <Text
                                class="w-[34px] text-[9.5px] font-bold tracking-tight shrink-0"
                                style={{ color: methodBadgeColor(req.draft.method, dark()) }}
                              >
                                {req.draft.method}
                              </Text>
                              <Text
                                class={`text-[11.5px] truncate flex-1 min-w-0 ${
                                  isOpen
                                    ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                                    : "text-[#1D1D1F] dark:text-[#E5E5EA]"
                                }`}
                              >
                                {req.draft.name}
                              </Text>
                            </View>
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={`删除接口 ${req.draft.name}`}
                              onPress={() => deleteSavedApiRequest(req.id)}
                              class="w-[18px] h-[18px] rounded-[4px] items-center justify-center opacity-0 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.12] shrink-0"
                            >
                              <Icon name="trash" size={10} color={dark() ? "#98989D" : "#5C5C62"} />
                            </View>
                          </View>
                        }
                      >
                        <UiMenuItem
                          label="打开标签"
                          icon="send"
                          onSelect={() => {
                            openSavedRequestInTab(req.id);
                            if (activeTab() === "settings") switchAppMode("api");
                          }}
                        />
                        <UiMenuItem
                          label="创建副本"
                          icon="copy"
                          onSelect={() => duplicateSavedApiRequest(req.id)}
                        />
                        <UiMenuSeparator />
                        <UiMenuItem
                          label="删除接口"
                          icon="trash"
                          destructive
                          onSelect={() => deleteSavedApiRequest(req.id)}
                        />
                      </UiContextMenu>
                    );
                  };

                  const rootReqs = filteredReqs.filter(
                    (r) => !r.folderId || !apiFolders().some((f) => f.id === r.folderId),
                  );

                  if (apiFolders().length === 0 && filteredReqs.length === 0) {
                    return (
                      <View class="px-2.5 py-2.5 rounded-[9px] bg-black/[0.025] dark:bg-white/[0.035] border border-black/[0.04] dark:border-white/[0.05]">
                        <Text class="text-[11px] leading-[16px] text-[#5C5C62] dark:text-[#98989D]">
                          暂无匹配的保存接口，点击右上角 + 或导入 cURL / OpenAPI。
                        </Text>
                      </View>
                    );
                  }

                  return (
                    <View class="flex-col gap-0.5">
                      {apiFolders().map((folder) => {
                        const childReqs = filteredReqs.filter((r) => r.folderId === folder.id);
                        if (kw && childReqs.length === 0 && !folder.name.toLowerCase().includes(kw)) {
                          return null;
                        }
                        const expanded = kw ? true : folder.expanded;
                        return (
                          <View class="flex-col gap-0.5">
                            <UiContextMenu
                              trigger={
                                <View class="h-[27px] px-1.5 rounded-[7px] flex-row items-center justify-between gap-1 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]">
                                  <View
                                    role="button"
                                    accessible
                                    accessibilityLabel={`折叠或展开目录 ${folder.name}`}
                                    onPress={() => toggleApiFolderExpanded(folder.id)}
                                    class="flex-row items-center gap-1 min-w-0 flex-1"
                                  >
                                    <Icon
                                      name={expanded ? "chevronDown" : "chevronRight"}
                                      size={11}
                                      color={dark() ? "#98989D" : "#5C5C62"}
                                    />
                                    <Icon name="folder" size={12.5} color={accent().icon} />
                                    <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                                      {folder.name}
                                    </Text>
                                  </View>
                                  <View class="flex-row items-center gap-1 shrink-0">
                                    <Text class="text-[10px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
                                      {childReqs.length}
                                    </Text>
                                    <View
                                      role="button"
                                      accessible
                                      accessibilityLabel={`删除目录 ${folder.name}`}
                                      onPress={() => deleteApiFolder(folder.id)}
                                      class="w-[18px] h-[18px] rounded-[4px] items-center justify-center opacity-0 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.12]"
                                    >
                                      <Icon name="trash" size={10} color={dark() ? "#98989D" : "#5C5C62"} />
                                    </View>
                                  </View>
                                </View>
                              }
                            >
                              <UiMenuItem
                                label={expanded ? "折叠目录" : "展开目录"}
                                icon="folder"
                                onSelect={() => toggleApiFolderExpanded(folder.id)}
                              />
                              <UiMenuSeparator />
                              <UiMenuItem
                                label="删除目录及子接口"
                                icon="trash"
                                destructive
                                onSelect={() => deleteApiFolder(folder.id)}
                              />
                            </UiContextMenu>
                            {expanded && childReqs.map((r) => renderSavedRow(r, true))}
                          </View>
                        );
                      })}
                      {rootReqs.map((r) => renderSavedRow(r, false))}
                    </View>
                  );
                })() : (() => {
                  const kw = apiSidebarSearch().trim().toLowerCase();
                  const items = apiHistory().filter(
                    (h) =>
                      !kw ||
                      h.draft.name.toLowerCase().includes(kw) ||
                      h.url.toLowerCase().includes(kw) ||
                      h.method.toLowerCase().includes(kw),
                  );
                  if (items.length === 0) {
                    return (
                      <View class="px-2.5 py-2.5 rounded-[9px] bg-black/[0.025] dark:bg-white/[0.035] border border-black/[0.04] dark:border-white/[0.05]">
                        <Text class="text-[11px] leading-[16px] text-[#5C5C62] dark:text-[#98989D]">
                          发起 HTTP/WS 调试后，记录将自动保存于此。
                        </Text>
                      </View>
                    );
                  }
                  return (
                    <View class="flex-col gap-0.5">
                      {items.slice(0, 60).map((h) => (
                        <View
                          role="button"
                          accessible
                          accessibilityLabel={`打开历史请求 ${h.method} ${h.url}`}
                          onPress={() => {
                            openHistoryEntryInTab(h.id);
                            if (activeTab() === "settings") switchAppMode("api");
                          }}
                          class="px-2 py-1.5 rounded-[7px] flex-col gap-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        >
                          <View class="flex-row items-center justify-between gap-1.5">
                            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                              <Text
                                class="text-[9.5px] font-bold shrink-0"
                                style={{ color: methodBadgeColor(h.method, dark()) }}
                              >
                                {h.method}
                              </Text>
                              <Text class="text-[11.5px] font-medium text-[#1D1D1F] dark:text-[#E5E5EA] truncate flex-1 min-w-0">
                                {formatApiUrlPath(h.url)}
                              </Text>
                            </View>
                            <Text
                              class={`text-[10px] font-semibold shrink-0 ${
                                h.status >= 200 && h.status < 300
                                  ? "text-[#248A3D] dark:text-[#30D158]"
                                  : h.status >= 400 || !h.ok
                                    ? "text-[#FF3B30] dark:text-[#FF453A]"
                                    : "text-[#8E8E93]"
                              }`}
                              style={TABULAR_NUMS_STYLE}
                            >
                              {h.status > 0 ? String(h.status) : !h.ok ? "ERR" : `${h.durationMs}ms`}
                            </Text>
                          </View>
                          <Text class="text-[10px] text-[#8E8E93] truncate">
                            {h.url}
                          </Text>
                        </View>
                      ))}
                    </View>
                  );
                })()}
              </Scroll>
            </View>
          )}

          {/* Bottom Pinned Live Throughput + Unified Bypass Control Card */}
          {(updatePhase() === "available" || updatePhase() === "ready") && availableUpdate() && (
            <View
              role="button"
              accessible
              accessibilityLabel="发现新版本，前往软件更新"
              onPress={() => {
                settingsActiveSection.set("general");
                navigateTab("settings");
              }}
              class="mt-1.5 rounded-[10px] px-2.5 py-1.5 bg-[#007AFF]/12 hover:bg-[#007AFF]/18 dark:bg-[#0A84FF]/18 border border-[#007AFF]/25 flex-row items-center justify-between gap-1.5 shrink-0"
            >
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <Icon name="arrowDown" size={11.5} color={dark() ? "#0A84FF" : "#007AFF"} />
                <Text class="text-[11px] font-semibold text-[#007AFF] dark:text-[#64D2FF] truncate">
                  {t("settingsUpdateSidebarBadge", { version: availableUpdate()!.version })}
                </Text>
              </View>
              <Icon name="chevronRight" size={11} color={dark() ? "#64D2FF" : "#007AFF"} />
            </View>
          )}

          {appMode() === "capture" && activeTab() !== "settings" ? (
            <View class={`mt-2 rounded-[12px] p-2.5 ${cardSurfaceClass()} flex-col gap-2 shrink-0`}>
              <View class="flex-row items-center justify-between gap-1.5">
                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <UiStatusDot
                    tone={
                      !captureStatus().running
                        ? "muted"
                        : captureStatus().recording
                          ? "success"
                          : "warning"
                    }
                  />
                  <Text class="text-[11.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate" style={TABULAR_NUMS_STYLE}>
                    {!captureStatus().running
                      ? t("captureStoppedStatus")
                      : captureStatus().recording
                        ? t("captureRunningStatus", { port: captureStatus().port })
                        : t("capturePausedStatus", { port: captureStatus().port })}
                  </Text>
                </View>
                <View
                  role="button"
                  accessible
                  accessibilityLabel="查看证书状态"
                  onPress={() => {
                    void refreshCaptureCaStatusAction();
                    caDialogOpen.set(true);
                  }}
                >
                  <Text
                    class={`text-[10.5px] font-medium shrink-0 ${
                      captureStatus().caTrusted
                        ? "text-[#248A3D] dark:text-[#30D158]"
                        : "text-[#C96400] dark:text-[#FF9F0A]"
                    }`}
                  >
                    {captureStatus().caTrusted ? t("captureCaTrusted") : t("captureCaUntrusted")}
                  </Text>
                </View>
              </View>

              <View class="h-[1px] bg-black/[0.05] dark:bg-white/[0.06]" />

              <View class="flex-row items-center gap-1.5">
                <View
                  testID="sidebar-capture-toggle-proxy"
                  role="button"
                  accessible
                  accessibilityLabel={captureStatus().running ? t("captureStopBtn") : t("captureStartBtn")}
                  onPress={() => {
                    if (!captureBusy()) void toggleCaptureProxyAction();
                  }}
                  class={`flex-1 min-w-0 h-[28px] px-2.5 rounded-[8px] flex-row items-center justify-center gap-1.5 transition-all duration-150 active:scale-[0.97] ${
                    captureBusy() ? "opacity-50" : ""
                  } ${
                    captureStatus().running
                      ? "bg-[#FF3B30]/12 hover:bg-[#FF3B30]/20 border border-[#FF3B30]/30"
                      : "bg-[#34C759]/15 hover:bg-[#34C759]/22 border border-[#34C759]/35"
                  }`}
                >
                  <Icon
                    name={captureStatus().running ? "square" : "play"}
                    size={11}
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
                  <Text
                    class={`text-[11.5px] font-semibold truncate ${
                      captureStatus().running
                        ? "text-[#FF3B30] dark:text-[#FF453A]"
                        : "text-[#248A3D] dark:text-[#30D158]"
                    }`}
                  >
                    {captureStatus().running ? t("captureStopBtn") : t("captureStartBtn")}
                  </Text>
                </View>

                <View
                  testID="sidebar-capture-toggle-recording"
                  role="button"
                  accessible
                  accessibilityState={!captureStatus().running ? { disabled: true } : undefined}
                  accessibilityLabel={
                    captureStatus().recording ? t("capturePauseRecBtn") : t("captureResumeRecBtn")
                  }
                  tooltip={
                    <UiTooltip
                      text={captureStatus().recording ? t("capturePauseRecBtn") : t("captureResumeRecBtn")}
                      placement="top"
                    />
                  }
                  onPress={() => {
                    if (captureStatus().running) toggleCaptureRecordingAction();
                  }}
                  class={`w-[28px] h-[28px] rounded-[8px] items-center justify-center transition-colors duration-150 ${
                    !captureStatus().running ? "opacity-40" : ""
                  } ${pillSurfaceCls()}`}
                >
                  <Icon
                    name={captureStatus().recording ? "pause" : "play"}
                    size={11.5}
                    color={
                      captureStatus().running && !captureStatus().recording
                        ? dark()
                          ? "#FF9F0A"
                          : "#C96400"
                        : dark()
                          ? "#AEAEB2"
                          : "#515156"
                    }
                  />
                </View>
              </View>
            </View>
          ) : appMode() === "api" && activeTab() !== "settings" ? (
            <View class={`mt-2 rounded-[12px] p-2.5 ${cardSurfaceClass()} flex-col gap-2 shrink-0`}>
              <View class="flex-row items-center justify-between gap-1.5">
                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <UiStatusDot
                    tone={
                      captureConfig().upstreamMode !== "direct"
                        ? "warning"
                        : apiRecordToCapture()
                          ? "success"
                          : "muted"
                    }
                  />
                  <Text class="text-[11px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate" style={TABULAR_NUMS_STYLE}>
                    {captureConfig().upstreamMode !== "direct"
                      ? t("apiSidebarRouteUpstream", {
                          proto: captureConfig().upstreamMode.toUpperCase(),
                          port: captureConfig().upstreamPort,
                        })
                      : t("apiSidebarRouteDirect")}
                  </Text>
                </View>
                <Text class="text-[10px] text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                  {apiTabs().length} Tab
                </Text>
              </View>

              <View class="h-[1px] bg-black/[0.05] dark:bg-white/[0.06]" />

              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[11.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  {t("apiSidebarRecordCaptureLabel")}
                </Text>
                <UiSwitch
                  checked={apiRecordToCapture()}
                  accessibilityLabel={t("apiSidebarRecordCaptureLabel")}
                  onChange={(v) => updateApiUiPrefs({ recordToCapture: v })}
                />
              </View>
            </View>
          ) : (
            <View class={`mt-2 rounded-[12px] p-2.5 ${cardSurfaceClass()} flex-col gap-2 shrink-0`}>
            <View class="flex-row items-center justify-between gap-1.5">
              <Text
                class="text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158] truncate"
                style={TABULAR_NUMS_STYLE}
              >
                ↓ {formatSpeed(totalDownBps())}
              </Text>
              <Text
                class="text-[11px] font-semibold text-[#D97706] dark:text-[#FF9F0A] truncate"
                style={TABULAR_NUMS_STYLE}
              >
                ↑ {formatSpeed(totalUpBps())}
              </Text>
            </View>

            <View class="h-[1px] bg-black/[0.05] dark:bg-white/[0.06]" />

            <View class="flex-row items-center justify-between gap-1.5">
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <UiStatusDot tone={statusTone()} />
                <Text class="text-[11.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  {statusLabel()}
                </Text>
              </View>
              {countdownLabel() && (
                <Text
                  class="text-[10.5px] font-semibold text-[#C96400] dark:text-[#FF9F0A] shrink-0"
                  style={TABULAR_NUMS_STYLE}
                >
                  {countdownLabel()}
                </Text>
              )}
            </View>

            <View style={togglePillMotion.style} class="flex-row items-center gap-1.5">
              <View
                role="button"
                accessible
                accessibilityLabel={
                  !engineRunning() ? "启动驱动" : globalBypass() ? "恢复控流" : "暂停控流"
                }
                onPress={() => {
                  if (!engineRunning()) toggleEngine();
                  else toggleGlobalBypass();
                }}
                class={`flex-1 min-w-0 h-[28px] px-2.5 rounded-[8px] flex-row items-center justify-center gap-1.5 transition-all duration-150 active:scale-[0.97] ${
                  !engineRunning()
                    ? "bg-[#34C759]/15 hover:bg-[#34C759]/22 border border-[#34C759]/35"
                    : globalBypass()
                      ? "bg-[#FF9500]/16 hover:bg-[#FF9500]/24 border border-[#FF9500]/35"
                      : isWinAcrylic()
                        ? "bg-white/60 hover:bg-white/80 border border-black/[0.08] dark:bg-white/[0.10] dark:hover:bg-white/[0.16] dark:border-white/[0.13]"
                        : "bg-black/[0.04] hover:bg-black/[0.08] border border-black/[0.06] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] dark:border-white/[0.10]"
                }`}
              >
                <View style={toggleGlyphMotion.style}>
                  <Icon
                    name={!engineRunning() || globalBypass() ? "play" : "pause"}
                    size={11.5}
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
                </View>
                <Text
                  class={`text-[11.5px] font-semibold truncate ${
                    !engineRunning()
                      ? "text-[#248A3D] dark:text-[#30D158]"
                      : globalBypass()
                        ? "text-[#C96400] dark:text-[#FF9F0A]"
                        : "text-[#1D1D1F] dark:text-[#F5F5F7]"
                  }`}
                >
                  {!engineRunning()
                    ? t("btnStartDriver")
                    : globalBypass()
                      ? t("btnResumeShaping")
                      : t("btnBypassAll")}
                </Text>
              </View>

              <UiMenu
                align="start"
                trigger={
                  <View
                    role="button"
                    accessible
                    accessibilityLabel="设置临时定时控流"
                    class={`w-[28px] h-[28px] rounded-[8px] items-center justify-center transition-colors duration-150 ${pillSurfaceCls()}`}
                  >
                    <Icon name="clock" size={12.5} color={dark() ? "#AEAEB2" : "#515156"} />
                  </View>
                }
              >
                <UiMenuItem label={t("menuCountdown5m")} icon="clock" onSelect={() => setGlobalCountdown(5)} />
                <UiMenuItem label={t("menuCountdown15m")} icon="clock" onSelect={() => setGlobalCountdown(15)} />
                <UiMenuItem label={t("menuCountdown60m")} icon="clock" onSelect={() => setGlobalCountdown(60)} />
                <UiMenuSeparator />
                <UiMenuItem
                  label={t("menuCountdownCancel")}
                  icon="x"
                  disabled={!globalExpiresAt()}
                  onSelect={() => setGlobalCountdown(null)}
                />
              </UiMenu>
            </View>
          </View>
          )}

          {/* Bottom-Left Persistent Global Settings Row (Option A) */}
          <View
            role="tab"
            accessible
            accessibilityLabel="设置"
            onPress={() => {
              if (activeTab() === "settings") {
                bumpNavIcon("settings");
              } else {
                navigateTab("settings");
              }
            }}
            class={`mt-1.5 h-[34px] px-3 rounded-[9px] flex-row items-center justify-between shrink-0 transition-all duration-150 active:scale-[0.985] ${
              activeTab() === "settings"
                ? "bg-black/[0.08] dark:bg-white/[0.13] border border-black/[0.03] dark:border-white/[0.05]"
                : "hover:bg-black/[0.045] dark:hover:bg-white/[0.065]"
            }`}
          >
            <View class="flex-row items-center gap-2.5 min-w-0">
              <AnimatedNavIcon
                kind="settings"
                size={16}
                color={activeTab() === "settings" ? accent().icon : dark() ? "#AEAEB2" : "#515156"}
                trigger={() => navIconTriggers.get("settings")?.() ?? 0}
              />
              <Text
                class={`text-[13px] truncate ${
                  activeTab() === "settings"
                    ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                    : "font-medium text-[#3A3A3C] dark:text-[#E5E5EA]"
                }`}
              >
                {t("navSettings")}
              </Text>
            </View>

            {(updatePhase() === "available" || updatePhase() === "ready") && (
              <View class="w-2 h-2 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] shrink-0" />
            )}
          </View>
        </View>
      </View>
      )}

      {/* Main Content Area with Borderless Drag Bar & Secondary Breadcrumb Back Button */}
      <View class="flex-1 flex-col min-w-0 min-h-0 bg-transparent">
        <View
          desktop={{ windowDrag: true }}
          class="shrink-0 flex-row items-center bg-transparent"
          style={{
            height: desktopAvailable
              ? Math.max(
                  titleBar().height || 0,
                  (appMode() === "capture" || appMode() === "api") && activeTab() !== "settings" ? 36 : 44,
                )
              : (appMode() === "capture" || appMode() === "api") && activeTab() !== "settings"
                ? 36
                : 44,
            paddingLeft: 16,
            paddingRight: desktopAvailable ? Math.max((titleBar().right || 0) + 14, 152) : 16,
          }}
        >
          {/* Left Slot: Secondary Page Back Breadcrumb (when drilled in) */}
          <View class="flex-1 min-w-0 flex-row items-center">
            {hasSecondary() && (
              <View desktop={{ windowDrag: false }}>
                <View
                  role="button"
                  accessible
                  accessibilityLabel={secondaryContext()?.backAccessibilityLabel ?? "返回列表"}
                  onPress={() => secondaryContext()?.onBack()}
                  class={`flex-row items-center gap-1 pl-2 pr-2.5 py-1 rounded-full transition-colors duration-150 ${pillSurfaceCls()}`}
                >
                  <Icon name="chevronLeft" size={13} color={accent().icon} />
                  <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                    {secondaryContext()?.backLabel ?? "返回"}
                  </Text>
                </View>
              </View>
            )}
          </View>

          {/* Center Slot: Page or Detail Item Title */}
          <View class="shrink-0 px-3 items-center justify-center max-w-[360px]">
            <Text class="text-[14px] font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
              {pageTitle()}
            </Text>
          </View>

          {/* Right Slot: Active Mode Status Pill (Safely Left of Window Caption Controls) */}
          <View class="flex-1 min-w-0 flex-row items-center justify-end">
            <View desktop={{ windowDrag: false }}>
              {(appMode() === "capture" || appMode() === "api") && activeTab() !== "settings" ? null : (
                <View
                  role="button"
                  accessible
                  accessibilityLabel="驱动与特权状态"
                  onPress={openEngineSettings}
                  class={`flex-row items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors duration-150 ${
                    driverStatus().active || helperInstalled()
                      ? pillSurfaceCls()
                      : "bg-[#FF9500]/14 hover:bg-[#FF9500]/22 border border-[#FF9500]/30"
                  }`}
                >
                  <View
                    class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      !engineRunning()
                        ? "bg-[#AEAEB2]"
                        : driverStatus().active || helperInstalled()
                          ? "bg-[#34C759] dark:bg-[#30D158]"
                          : "bg-[#FF9500]"
                    }`}
                  />
                  <Text
                    class={`text-[11.5px] font-medium truncate ${
                      driverStatus().active || helperInstalled()
                        ? "text-[#515156] dark:text-[#98989D]"
                        : "text-[#C96400] dark:text-[#FF9F0A]"
                    }`}
                    style={TABULAR_NUMS_STYLE}
                  >
                    {driverStatus().active
                      ? t("driverActiveBadge")
                      : helperInstalled()
                        ? t("driverHelperReady")
                        : driverStatus().isElevated
                          ? t("driverMonitorOnly")
                          : t("driverNonAdminMonitor")}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </View>

        <View class="relative flex-1 min-w-0 min-h-0">
          <ErrorBoundary
            fallback={(err, reset) => (
              <View class="flex-1 items-center justify-center p-8 gap-3">
                <Text class="text-[14px] font-semibold text-[#C92A22] dark:text-[#FF6961]">
                  {t("errorBoundaryTitle")}
                </Text>
                <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D]">{String(err)}</Text>
                <UiButton label={t("retry")} variant="primary" onPress={reset} />
              </View>
            )}
          >
            <UiPageTransition keyId={transitionKey}>{renderPage()}</UiPageTransition>
          </ErrorBoundary>

          <UiToastStack items={toasts()} onDismiss={dismissToast} />
        </View>
      </View>
    </View>
  );
}
