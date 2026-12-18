import {
  ErrorBoundary,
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
  Icon,
  MOTION_SPRING,
  TABULAR_NUMS_STYLE,
  UiButton,
  UiMenuItem,
  UiPageTransition,
  UiSplitPane,
  UiSplitPaneGroup,
  UiStatusDot,
  UiToastStack,
  UiTooltip,
  isDark,
  isWinAcrylic,
  playActionAck,
  playGlyphReplace,
  useAccentPalette,
} from "../ui";
import { formatCountdown } from "../store/ruleEngine";
import { scheduleStartupUpdateCheck, updatePhase } from "../store/updaterStore";
import {
  activeTab,
  apiSidebarWidth,
  appMode,
  apps,
  captureSubTab,
  connections,
  dismissToast,
  driverStatus,
  engineRunning,
  exitSettingsView,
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
  setSidebarWidth,
  sidebarWidth,
  switchAppMode,
  systemLiveDownBps,
  systemLiveUpBps,
  toasts,
  toggleGlobalBypass,
} from "../store/miowireStore";
import { captureStatus, startCapturePolling } from "../store/captureStore";
import { activeApiTab, apiRecordToCapture, createApiFolder, startApiWorkspacePolling } from "../store/apiStore";
import { ApiLabPage } from "../pages/ApiLabPage";
import { AppsPage } from "../pages/AppsPage";
import { CapturePage } from "../pages/CapturePage";
import { ConnectionsPage } from "../pages/ConnectionsPage";
import { OverviewPage } from "../pages/OverviewPage";
import { PipesPage } from "../pages/PipesPage";
import { RulesPage } from "../pages/RulesPage";
import { SettingsPage } from "../pages/SettingsPage";
import { t } from "../i18n";
import type { AppMode, NavTab } from "../types/miowire";
import { SidebarCollapsed } from "./shell/SidebarCollapsed";
import { SidebarExpanded } from "./shell/SidebarExpanded";
import {
  APP_MODES,
  NAV_ITEMS,
  NAV_STRIDE,
  type NavTriggerKey,
  type SidebarSharedProps,
} from "./shell/shellShared";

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
    queueMicrotask(() => navIconTriggers.get(key)?.update((n) => n + 1));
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
    const isInitial = prevTab === null;
    const changed = current !== prevTab;
    prevTab = current;
    if (isInitial || changed) {
      queueMicrotask(() => {
        if (isInitial || reduceMotion()) {
          pillY.set(targetY);
        } else {
          void pillY.spring(targetY, MOTION_SPRING.selection);
          bumpNavIcon(current);
        }
      });
    }
  });

  const creatingFolder = signal(false);
  const newFolderName = signal("");

  let prevMode: AppMode | null = null;
  effect(() => {
    const mode = appMode();
    if (prevMode !== null && mode !== prevMode) {
      queueMicrotask(() => {
        if (mode === "capture") {
          bumpNavIcon("captureMode");
          bumpNavIcon("captureFlows");
        } else if (mode === "api") {
          bumpNavIcon("apiMode");
        } else {
          bumpNavIcon(activeTab());
        }
      });
    }
    prevMode = mode;
  });

  let prevEngineState: string | null = null;
  effect(() => {
    const running = engineRunning();
    const bypass = globalBypass();
    const stateKey = `${running}-${bypass}`;
    if (prevEngineState !== null && stateKey !== prevEngineState) {
      queueMicrotask(() => {
        playGlyphReplace(toggleGlyphMotion);
        if (running && !bypass) {
          playActionAck(togglePillMotion);
        }
      });
    }
    prevEngineState = stateKey;
  });

  keymap.bind({
    "mod+1": () => switchAppMode("shaping"),
    "mod+2": () => switchAppMode("capture"),
    "mod+3": () => switchAppMode("api"),
    "mod+,": () => {
      if (activeTab() === "settings") exitSettingsView();
      else navigateTab("settings");
    },
    "alt+left": () => popNavBack(),
    "mod+shift+p": () => toggleGlobalBypass(),
  });

  const hasNativeBackdrop = () => preferences().windowBackdrop !== "none";
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  queueMicrotask(() => {
    scheduleStartupUpdateCheck();
    startCapturePolling();
    startApiWorkspacePolling();
  });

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
      const title =
        tab === "settings"
          ? t("navSettings")
          : appMode() === "capture"
            ? t("modeCapture")
            : appMode() === "api"
              ? activeApiTab().draft.name || t("modeApiFull")
              : navItem
                ? t(navItem.labelKey)
                : "MioWire";
      return {
        backLabel: topBack.label,
        backAccessibilityLabel: topBack.label,
        title,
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

  const sidebarProps: SidebarSharedProps = {
    pillY,
    navIconTriggers,
    bumpNavIcon,
    toggleGlyphMotion,
    togglePillMotion,
    creatingFolder,
    newFolderName,
    submitNewFolder,
    hasNativeBackdrop,
    pillSurfaceCls,
    statusLabel,
    statusTone,
    modeStatusTone,
    currentModeDef,
    countdownLabel,
    navBadgeCount,
    totalDownBps,
    totalUpBps,
    renderModeMenuItems,
  };

  const activeSidebarWidth = () => (appMode() === "api" ? apiSidebarWidth() : sidebarWidth());
  const activeSidebarMinWidth = () => (appMode() === "api" ? 210 : 180);
  const activeSidebarMaxWidth = () => (appMode() === "api" ? 480 : 360);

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
      <UiSplitPaneGroup
        hairline
        axis="horizontal"
        disabled={isSidebarCollapsed()}
        handleAccessibilityLabel="调整侧边栏宽度"
        class="flex-1 min-h-0 min-w-0"
      >
        <UiSplitPane
          testID="app-sidebar-pane"
          fixed
          size={isSidebarCollapsed() ? 56 : activeSidebarWidth()}
          minSize={isSidebarCollapsed() ? 56 : activeSidebarMinWidth()}
          maxSize={isSidebarCollapsed() ? 56 : activeSidebarMaxWidth()}
          onResize={({ size }) => {
            if (!isSidebarCollapsed() && Number.isFinite(size)) {
              setSidebarWidth(appMode(), size);
            }
          }}
          class="flex-col min-h-0 overflow-hidden bg-transparent"
        >
          {/* Left Unified Collapsible Sidebar (Both Shaping & Capture Modes) */}
          {isSidebarCollapsed() ? <SidebarCollapsed {...sidebarProps} /> : <SidebarExpanded {...sidebarProps} />}
        </UiSplitPane>

        <UiSplitPane minSize={520} class="flex-col min-w-0 min-h-0 bg-transparent">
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
            paddingRight: desktopAvailable ? Math.max((titleBar().right || 0) + 10, 146) : 16,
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

          {/* Right Slot: Active Mode Status Pill + Persistent Settings Button (Safely Left of Window Caption Controls) */}
          <View class="flex-1 min-w-0 flex-row items-center justify-end">
            <View desktop={{ windowDrag: false }} class="flex-row items-center gap-1.5">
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

              <View
                testID="nav-settings"
                role="button"
                accessible
                accessibilityLabel="设置"
                tooltip={
                  <UiTooltip
                    text={
                      activeTab() === "settings"
                        ? `${t("navSettings")} · 点击返回`
                        : updatePhase() === "available" || updatePhase() === "ready"
                          ? `${t("navSettings")} · 有可用更新`
                          : t("navSettings")
                    }
                    placement="bottom"
                  />
                }
                onPress={() => {
                  if (activeTab() === "settings") {
                    exitSettingsView();
                  } else {
                    navigateTab("settings");
                  }
                }}
                style={activeTab() === "settings" ? { backgroundColor: accent().softBg } : undefined}
                class="w-[28px] h-[28px] rounded-[7px] items-center justify-center relative shrink-0 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-all duration-150 active:scale-[0.92]"
              >
                <AnimatedNavIcon
                  kind="settings"
                  size={14.5}
                  color={activeTab() === "settings" ? accent().icon : dark() ? "#AEAEB2" : "#515156"}
                  trigger={() => navIconTriggers.get("settings")?.() ?? 0}
                />
                {(updatePhase() === "available" || updatePhase() === "ready") && (
                  <View class="w-[6px] h-[6px] rounded-full bg-[#007AFF] dark:bg-[#0A84FF] absolute right-[4px] top-[4px]" />
                )}
              </View>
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
        </UiSplitPane>
      </UiSplitPaneGroup>
    </View>
  );
}
