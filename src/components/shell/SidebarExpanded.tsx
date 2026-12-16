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
  isWinAcrylic,
  useAccentPalette,
} from "../../ui";
import { formatSpeed } from "../../store/ruleEngine";
import { availableUpdate, updatePhase } from "../../store/updaterStore";
import {
  activeTab,
  appMode,
  captureSubTab,
  driverStatus,
  engineRunning,
  exitSettingsView,
  globalBypass,
  globalExpiresAt,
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

export function SidebarExpanded(props: SidebarSharedProps) {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  return (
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
                          trigger={() => props.navIconTriggers.get("captureMode")?.() ?? 0}
                        />
                      ) : appMode() === "api" ? (
                        <AnimatedNavIcon
                          kind="send"
                          size={13}
                          color={accent().icon}
                          trigger={() => props.navIconTriggers.get("apiMode")?.() ?? 0}
                        />
                      ) : (
                        <AnimatedNavIcon
                          kind="gauge"
                          size={13}
                          color={accent().icon}
                          trigger={() => props.navIconTriggers.get("overview")?.() ?? 0}
                        />
                      )}
                    </View>
                    <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {t(props.currentModeDef().labelKey)}
                    </Text>
                    <UiStatusDot tone={props.modeStatusTone(appMode())} />
                  </View>
                  <Icon
                    name="chevronDown"
                    size={12.5}
                    color={dark() ? "#98989D" : "#5C5C62"}
                  />
                </View>
              }
            >
              {props.renderModeMenuItems()}
            </UiMenu>
          </View>

          <View class="mb-2 mx-1 h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />

          {/* Mode-Specific Sidebar Navigation */}
          {appMode() === "shaping" ? (
            <View class="relative flex-1 flex-col gap-1 min-h-0">
              {activeTab() !== "settings" && (
                <View
                  class="pointer-events-none absolute left-0 right-0 h-[35px] rounded-[9px] flex-row items-center bg-black/[0.08] dark:bg-white/[0.13] border border-black/[0.03] dark:border-white/[0.05]"
                  style={{ transform: [{ translateY: props.pillY }] }}
                >
                  <View
                    class="w-[3px] h-[16px] rounded-full ml-1"
                    style={{ backgroundColor: accent().solid }}
                  />
                </View>
              )}

              {NAV_ITEMS.map((item) => {
                const selected = () => activeTab() === item.id;
                const badge = () => props.navBadgeCount(item.id);
                const iconColor = () =>
                  selected() ? accent().icon : dark() ? "#AEAEB2" : "#515156";

                return (
                  <View
                    role="tab"
                    accessible
                    accessibilityLabel={item.ariaZh}
                    onPress={() => {
                      if (activeTab() === item.id) {
                        props.bumpNavIcon(item.id);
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
                        trigger={() => props.navIconTriggers.get(item.id)?.() ?? 0}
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
                    props.bumpNavIcon("captureFlows");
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
                      trigger={() => props.navIconTriggers.get("captureFlows")?.() ?? 0}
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
              {activeTab() === "settings" && (
                <View
                  role="button"
                  accessible
                  accessibilityLabel="返回接口工作台"
                  onPress={exitSettingsView}
                  class="h-[30px] px-2.5 rounded-[8px] bg-[#007AFF]/12 hover:bg-[#007AFF]/18 dark:bg-[#0A84FF]/18 dark:hover:bg-[#0A84FF]/26 border border-[#007AFF]/25 flex-row items-center justify-between gap-1.5 shrink-0"
                >
                  <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                    <Icon name="chevronLeft" size={12} color={accent().icon} />
                    <Text class="text-[11.5px] font-semibold truncate" style={{ color: accent().icon }}>
                      返回接口工作台
                    </Text>
                  </View>
                  <Text class="text-[10px] text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                    {apiTabs().length} Tab
                  </Text>
                </View>
              )}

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
                      props.creatingFolder.set(true);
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

              {props.creatingFolder() && (
                <View class="flex-row items-center gap-1 shrink-0">
                  <UiInput
                    value={props.newFolderName()}
                    onChange={(v) => props.newFolderName.set(v)}
                    placeholder="输入目录名…"
                    class="flex-1 min-w-0"
                  />
                  <UiToolbarIconButton
                    icon="check"
                    tone="accent"
                    accessibilityLabel="创建目录"
                    tooltip="创建目录"
                    onPress={props.submitNewFolder}
                  />
                  <UiToolbarIconButton
                    icon="x"
                    accessibilityLabel="取消"
                    tooltip="取消"
                    onPress={() => {
                      props.newFolderName.set("");
                      props.creatingFolder.set(false);
                    }}
                  />
                </View>
              )}

              {/* Row 2: Collections / History Switcher (Fixed Full-Width, No Shift) */}
              <AppleSegmented<"collections" | "history">
                size="sm"
                class="w-full shrink-0"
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
                onChange={(sec) => {
                  apiSidebarSection.set(sec);
                  if (activeTab() === "settings") exitSettingsView();
                }}
              />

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
                        expandAncestorsOfFolder(cur.folderId);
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
                {apiSidebarSection() === "collections" ? (
                  <ApiCollectionTree />
                ) : (() => {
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

              {apiSidebarSection() === "history" && apiHistory().length > 0 && (
                <View class="pt-1 border-t border-black/[0.05] dark:border-white/[0.06] px-1 flex-row items-center justify-between gap-2 shrink-0">
                  <Text class="text-[11px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
                    共 {apiHistory().length} 条历史记录
                  </Text>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel="清空调试历史"
                    onPress={() => apiHistory.set([])}
                    class="px-2 py-1 rounded-[6px] flex-row items-center gap-1 hover:bg-[#FF3B30]/10 dark:hover:bg-[#FF453A]/16"
                  >
                    <Icon name="trash" size={11} color={dark() ? "#FF6961" : "#D70015"} />
                    <Text class="text-[11px] font-medium text-[#D70015] dark:text-[#FF6961]">
                      清空历史
                    </Text>
                  </View>
                </View>
              )}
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
                  } ${props.pillSurfaceCls()}`}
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
                ↓ {formatSpeed(props.totalDownBps())}
              </Text>
              <Text
                class="text-[11px] font-semibold text-[#D97706] dark:text-[#FF9F0A] truncate"
                style={TABULAR_NUMS_STYLE}
              >
                ↑ {formatSpeed(props.totalUpBps())}
              </Text>
            </View>

            <View class="h-[1px] bg-black/[0.05] dark:bg-white/[0.06]" />

            <View class="flex-row items-center justify-between gap-1.5">
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <UiStatusDot tone={props.statusTone()} />
                <Text class="text-[11.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  {props.statusLabel()}
                </Text>
              </View>
              {props.countdownLabel() && (
                <Text
                  class="text-[10.5px] font-semibold text-[#C96400] dark:text-[#FF9F0A] shrink-0"
                  style={TABULAR_NUMS_STYLE}
                >
                  {props.countdownLabel()}
                </Text>
              )}
            </View>

            <View style={props.togglePillMotion.style} class="flex-row items-center gap-1.5">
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
                <View style={props.toggleGlyphMotion.style}>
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
                    class={`w-[28px] h-[28px] rounded-[8px] items-center justify-center transition-colors duration-150 ${props.pillSurfaceCls()}`}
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
                exitSettingsView();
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
                trigger={() => props.navIconTriggers.get("settings")?.() ?? 0}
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

            {activeTab() === "settings" ? (
              <View class="flex-row items-center gap-0.5 px-1.5 py-0.5 rounded-[5px] bg-black/[0.06] dark:bg-white/[0.10] shrink-0">
                <Icon name="chevronLeft" size={10.5} color={accent().icon} />
                <Text class="text-[10.5px] font-semibold" style={{ color: accent().icon }}>
                  返回
                </Text>
              </View>
            ) : (updatePhase() === "available" || updatePhase() === "ready") ? (
              <View class="w-2 h-2 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] shrink-0" />
            ) : null}
          </View>
        </View>
      </View>
  );
}
