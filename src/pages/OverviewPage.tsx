import { Scroll, Text, View, computed } from "nsh";
import {
  AppleCard,
  Icon,
  TABULAR_NUMS_STYLE,
  TrafficChart,
  UiBadge,
  UiButton,
  UiEmpty,
  UiHelpPopover,
  UiMenu,
  UiMenuItem,
  UiSwitch,
  isDark,
  useAccentPalette,
} from "../ui";
import {
  formatCountdown,
  formatPipeSummary,
  formatSpeed,
  resolveBindingPipe,
} from "../store/ruleEngine";
import {
  apps,
  connections,
  downloadHistory,
  driverBusy,
  driverStatus,
  elevateAndStartDriverAction,
  engineRunning,
  getAppRuntime,
  getPipeLiveSpeed,
  globalBypass,
  installHelperTaskAction,
  navigateTab,
  nowTickMs,
  openAppDetail,
  openEngineSettings,
  openPipeDetail,
  openRuleDetail,
  pipes,
  preferences,
  rules,
  setItemCountdown,
  systemLiveDownBps,
  systemLiveUpBps,
  updateAppRule,
  updateFilterRule,
  updatePipeGroup,
  updatePreferences,
  uploadHistory,
} from "../store/miopipeStore";
import { t } from "../i18n";

export function OverviewPage() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const totalDownBps = () => systemLiveDownBps();
  const totalUpBps = () => systemLiveUpBps();
  const totalDelayedPkts = computed(() => Math.round(driverStatus().packetsDelayed));
  const totalLostPkts = computed(() =>
    Math.round(driverStatus().packetsDropped + driverStatus().packetsBlocked),
  );

  const activePipes = computed(() => pipes().filter((p) => p.enabled));
  const enabledAppCount = computed(() => apps().filter((a) => a.enabled).length);
  const activeCustomApps = computed(() =>
    apps().filter((a) => a.enabled && a.binding.kind !== "followPipeGroup"),
  );
  const activeRules = computed(() => rules().filter((r) => r.enabled));
  const hasAnyActiveControl = () =>
    activePipes().length > 0 || activeCustomApps().length > 0 || activeRules().length > 0;

  return (
    <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3 pb-6">
      {/* Driver Status Notice Pill Card (shown while in monitor-only standby) */}
      {!driverStatus().active && (
        <View class="rounded-[12px] px-3.5 py-2.5 bg-[#FF9500]/10 dark:bg-[#FF9F0A]/14 border border-[#FF9500]/28 flex-row items-center justify-between gap-3 flex-wrap shrink-0">
          <View class="flex-row items-center gap-2 flex-1 min-w-[240px]">
            <Icon name="shieldAlert" size={16} color={dark() ? "#FF9F0A" : "#C96400"} />
            <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
              {driverStatus().isElevated ? t("overviewM1Title") : t("overviewM1NonAdminTitle")}
            </Text>
          </View>
          <View class="flex-row items-center gap-2 shrink-0">
            {!driverStatus().isElevated && !driverStatus().helperRegistered ? (
              <>
                <UiButton
                  size="sm"
                  variant="primary"
                  icon="shield"
                  disabled={driverBusy()}
                  label={t("authPermanentBtn")}
                  onPress={() => {
                    void installHelperTaskAction();
                  }}
                />
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon="zap"
                  disabled={driverBusy()}
                  label={t("authOnceBtn")}
                  onPress={() => {
                    void elevateAndStartDriverAction();
                  }}
                />
              </>
            ) : (
              <>
                <UiButton
                  size="sm"
                  variant="primary"
                  icon="play"
                  disabled={driverBusy()}
                  label={t("authStartNowBtn")}
                  onPress={() => {
                    void elevateAndStartDriverAction();
                  }}
                />
                <UiButton
                  size="sm"
                  variant="secondary"
                  label={t("authSettingsBtn")}
                  onPress={openEngineSettings}
                />
              </>
            )}
          </View>
        </View>
      )}

      {/* Row 1: MioBox-style Side-by-Side TrafficChart Cards (Download + Upload) */}
      <View class="flex-row gap-3.5 min-w-0 shrink-0">
        <AppleCard
          title={t("overviewDownRate")}
          class="flex-1 min-w-0"
          right={
            <Text
              class="text-[14px] font-semibold text-[#248A3D] dark:text-[#30D158] truncate"
              style={TABULAR_NUMS_STYLE}
            >
              {formatSpeed(totalDownBps())}
            </Text>
          }
        >
          <View class="flex-col gap-1.5">
            <TrafficChart
              data={downloadHistory()}
              lineColor={dark() ? "#30D158" : "#248A3D"}
              fillTopColor={dark() ? "rgba(48,209,88,0.28)" : "rgba(36,138,61,0.20)"}
              fillBottomColor="rgba(36,138,61,0.0)"
              peakLabel={t("commonPeak")}
            />
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">{t("overviewGlobalInbound")}</Text>
              <Text
                class="text-[11.5px] font-medium text-[#515156] dark:text-[#AEAEB2]"
                style={TABULAR_NUMS_STYLE}
              >
                {engineRunning() && !globalBypass()
                  ? t("overviewShapedSummary", {
                      pipes: activePipes().length,
                      apps: enabledAppCount(),
                    })
                  : t("overviewBypassUnlimited")}
              </Text>
            </View>
          </View>
        </AppleCard>

        <AppleCard
          title={t("overviewUpRate")}
          class="flex-1 min-w-0"
          right={
            <Text
              class="text-[14px] font-semibold text-[#D97706] dark:text-[#FF9F0A] truncate"
              style={TABULAR_NUMS_STYLE}
            >
              {formatSpeed(totalUpBps())}
            </Text>
          }
        >
          <View class="flex-col gap-1.5">
            <TrafficChart
              data={uploadHistory()}
              lineColor={dark() ? "#FF9F0A" : "#D97706"}
              fillTopColor={dark() ? "rgba(255,159,10,0.26)" : "rgba(217,119,6,0.22)"}
              fillBottomColor="rgba(217,119,6,0.0)"
              peakLabel={t("commonPeak")}
            />
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">{t("overviewImpairStats")}</Text>
              <Text
                class="text-[11.5px] font-medium text-[#515156] dark:text-[#AEAEB2]"
                style={TABULAR_NUMS_STYLE}
              >
                {t("overviewDelayDropStats", {
                  delayed: totalDelayedPkts(),
                  lost: totalLostPkts(),
                })}
              </Text>
            </View>
          </View>
        </AppleCard>
      </View>

      {/* Row 2: Global Safety Exemption + Quick Metrics Overview */}
      <View class="flex-row gap-3.5 min-w-0 shrink-0">
        <AppleCard
          title={t("overviewExemptionTitle")}
          icon="shield"
          iconColor={dark() ? "#30D158" : "#248A3D"}
          class="flex-1 min-w-0"
        >
          <View class="flex-col gap-2.5">
            <View class="flex-row items-center justify-between gap-2 py-0.5">
              <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                {t("overviewBypassLanTitle")}
              </Text>
              <UiSwitch
                checked={preferences().bypassLan}
                accessibilityLabel="豁免局域网"
                onChange={(checked) => updatePreferences({ bypassLan: checked })}
              />
            </View>

            <View class="flex-row items-center justify-between gap-2 pt-2.5 pb-0.5 border-t border-black/[0.05] dark:border-white/[0.06]">
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  {t("overviewBypassLoopbackTitle")}
                </Text>
                <UiHelpPopover
                  content={t("overviewBypassLoopbackDesc")}
                  title={t("overviewBypassLoopbackTitle")}
                />
              </View>
              <UiSwitch
                checked={preferences().bypassLoopback}
                accessibilityLabel="豁免本机回环"
                onChange={(checked) => updatePreferences({ bypassLoopback: checked })}
              />
            </View>

            <View class="flex-row items-center justify-between gap-2 pt-2.5 pb-0.5 border-t border-black/[0.05] dark:border-white/[0.06]">
              <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                {t("overviewBypassDnsTitle")}
              </Text>
              <UiSwitch
                checked={preferences().bypassDns}
                accessibilityLabel="豁免 DNS"
                onChange={(checked) => updatePreferences({ bypassDns: checked })}
              />
            </View>
          </View>
        </AppleCard>

        <AppleCard
          title={t("overviewEngineMetricsTitle")}
          icon="gauge"
          iconColor={accent().icon}
          class="flex-1 min-w-0"
        >
          <View class="flex-col gap-2.5">
            <View class="flex-row gap-2.5">
              <View
                role="button"
                accessible
                onPress={() => navigateTab("pipes")}
                class="flex-1 min-w-0 rounded-[10px] p-2.5 bg-black/[0.025] hover:bg-black/[0.05] dark:bg-white/[0.04] dark:hover:bg-white/[0.08] border border-black/[0.05] dark:border-white/[0.06] gap-0.5"
              >
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">{t("overviewActivePipes")}</Text>
                <Text
                  class="text-[18px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  style={TABULAR_NUMS_STYLE}
                >
                  {activePipes().length}
                </Text>
              </View>
              <View
                role="button"
                accessible
                onPress={() => navigateTab("apps")}
                class="flex-1 min-w-0 rounded-[10px] p-2.5 bg-black/[0.025] hover:bg-black/[0.05] dark:bg-white/[0.04] dark:hover:bg-white/[0.08] border border-black/[0.05] dark:border-white/[0.06] gap-0.5"
              >
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">{t("overviewControlledApps")}</Text>
                <Text
                  class="text-[18px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  style={TABULAR_NUMS_STYLE}
                >
                  {enabledAppCount()}
                </Text>
              </View>
            </View>

            <View class="flex-row gap-2.5">
              <View
                role="button"
                accessible
                onPress={() => navigateTab("rules")}
                class="flex-1 min-w-0 rounded-[10px] p-2.5 bg-black/[0.025] hover:bg-black/[0.05] dark:bg-white/[0.04] dark:hover:bg-white/[0.08] border border-black/[0.05] dark:border-white/[0.06] gap-0.5"
              >
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">{t("overviewActiveRules")}</Text>
                <Text
                  class="text-[18px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  style={TABULAR_NUMS_STYLE}
                >
                  {activeRules().length}
                </Text>
              </View>
              <View
                role="button"
                accessible
                onPress={() => navigateTab("connections")}
                class="flex-1 min-w-0 rounded-[10px] p-2.5 bg-black/[0.025] hover:bg-black/[0.05] dark:bg-white/[0.04] dark:hover:bg-white/[0.08] border border-black/[0.05] dark:border-white/[0.06] gap-0.5"
              >
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">{t("overviewActiveConnections")}</Text>
                <Text
                  class="text-[18px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  style={TABULAR_NUMS_STYLE}
                >
                  {connections().length}
                </Text>
              </View>
            </View>
          </View>
        </AppleCard>
      </View>

      {/* Row 3: Active Traffic Control Switchboard */}
      <AppleCard
        title={t("overviewSwitchboardTitle")}
        icon="layers"
        right={
          <View class="flex-row items-center gap-1.5">
            <UiButton size="xs" variant="secondary" label={t("overviewManagePipes")} onPress={() => navigateTab("pipes")} />
            <UiButton size="xs" variant="secondary" label={t("overviewManageApps")} onPress={() => navigateTab("apps")} />
          </View>
        }
      >
        {!hasAnyActiveControl() ? (
          <UiEmpty
            icon="sliders"
            title={t("overviewEmptyTitle")}
            description={t("overviewEmptyDesc")}
            actionLabel={t("overviewEmptyAction")}
            onAction={() => navigateTab("pipes")}
          />
        ) : (
          <View class="flex-col gap-1.5">
            {activePipes().map((pipe) => {
              const cd = () => formatCountdown(pipe.expiresAt, nowTickMs());
              return (
                <View class="flex-row items-center justify-between gap-3 px-3 py-2.5 rounded-[11px] bg-black/[0.02] hover:bg-black/[0.04] dark:bg-white/[0.03] dark:hover:bg-white/[0.06] border border-black/[0.04] dark:border-white/[0.06]">
                  <View
                    role="button"
                    accessible
                    onPress={() => openPipeDetail(pipe.id, { pushBack: true })}
                    class="flex-1 min-w-0 flex-row items-center gap-2.5"
                  >
                    <View
                      class="w-8 h-8 rounded-[9px] items-center justify-center shrink-0"
                      style={{ backgroundColor: accent().softBg }}
                    >
                      <Icon name="sliders" size={14} color={accent().icon} />
                    </View>
                    <View class="min-w-0 flex-1 gap-0.5">
                      <View class="flex-row items-center gap-1.5 min-w-0">
                        <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {t("overviewPipePrefix", { name: pipe.name })}
                        </Text>
                        <UiBadge
                          label={pipe.bandwidthMode === "shared" ? t("overviewModeShared") : t("overviewModePerMember")}
                          tone="neutral"
                        />
                        {cd() && <UiBadge label={t("commonRemaining", { time: cd()! })} tone="warning" icon="clock" />}
                      </View>
                      <Text
                        class="text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                        style={TABULAR_NUMS_STYLE}
                      >
                        {formatPipeSummary(pipe.pipe)} · {t("commonRealtime")} ↓{formatSpeed(getPipeLiveSpeed(pipe).down)} ↑{formatSpeed(getPipeLiveSpeed(pipe).up)}
                      </Text>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-2 shrink-0">
                    <UiMenu
                      align="end"
                      trigger={
                        <UiButton size="xs" variant="ghost" icon="clock" accessibilityLabel="设置定时" />
                      }
                    >
                      <UiMenuItem label={t("overviewTimer5m")} icon="clock" onSelect={() => setItemCountdown("pipe", pipe.id, 5)} />
                      <UiMenuItem label={t("overviewTimer15m")} icon="clock" onSelect={() => setItemCountdown("pipe", pipe.id, 15)} />
                      <UiMenuItem label={t("overviewTimerClear")} icon="x" onSelect={() => setItemCountdown("pipe", pipe.id, null)} />
                    </UiMenu>
                    <UiSwitch
                      checked={pipe.enabled}
                      accessibilityLabel={`切换管道 ${pipe.name}`}
                      onChange={(checked) =>
                        updatePipeGroup(pipe.id, (prev) => ({ ...prev, enabled: checked }))
                      }
                    />
                  </View>
                </View>
              );
            })}

            {activeCustomApps().map((app) => {
              const resolved = resolveBindingPipe(app.binding, pipes(), null);
              const rt = () => getAppRuntime(app);
              const cd = () => formatCountdown(app.expiresAt, nowTickMs());
              return (
                <View class="flex-row items-center justify-between gap-3 px-3 py-2.5 rounded-[11px] bg-black/[0.02] hover:bg-black/[0.04] dark:bg-white/[0.03] dark:hover:bg-white/[0.06] border border-black/[0.04] dark:border-white/[0.06]">
                  <View
                    role="button"
                    accessible
                    onPress={() => openAppDetail(app.id, { pushBack: true })}
                    class="flex-1 min-w-0 flex-row items-center gap-2.5"
                  >
                    <View
                      class="w-8 h-8 rounded-[9px] items-center justify-center shrink-0"
                      style={{ backgroundColor: accent().softBg }}
                    >
                      <Icon name="appWindow" size={14} color={accent().icon} />
                    </View>
                    <View class="min-w-0 flex-1 gap-0.5">
                      <View class="flex-row items-center gap-1.5 min-w-0">
                        <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {t("overviewAppPrefix", { name: app.name })}
                        </Text>
                        <UiBadge label={t("overviewSelfPriority")} tone="primary" />
                        {app.includeChildren && rt().childTree.length > 0 && (
                          <UiBadge label={t("overviewChildCount", { count: rt().childTree.length })} tone="neutral" icon="gitBranch" />
                        )}
                        {cd() && <UiBadge label={t("commonRemaining", { time: cd()! })} tone="warning" icon="clock" />}
                      </View>
                      <Text
                        class="text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                        style={TABULAR_NUMS_STYLE}
                      >
                        {resolved.pipe ? formatPipeSummary(resolved.pipe) : t("commonUnlimited")} · {t("commonRealtime")} ↓{formatSpeed(rt().liveDownBps)} ↑{formatSpeed(rt().liveUpBps)}
                      </Text>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-2 shrink-0">
                    <UiMenu
                      align="end"
                      trigger={
                        <UiButton size="xs" variant="ghost" icon="clock" accessibilityLabel="设置定时" />
                      }
                    >
                      <UiMenuItem label={t("overviewTimer5m")} icon="clock" onSelect={() => setItemCountdown("app", app.id, 5)} />
                      <UiMenuItem label={t("overviewTimer15m")} icon="clock" onSelect={() => setItemCountdown("app", app.id, 15)} />
                      <UiMenuItem label={t("overviewTimerClear")} icon="x" onSelect={() => setItemCountdown("app", app.id, null)} />
                    </UiMenu>
                    <UiSwitch
                      checked={app.enabled}
                      accessibilityLabel={`切换应用 ${app.name}`}
                      onChange={(checked) =>
                        updateAppRule(app.id, (prev) => ({ ...prev, enabled: checked }))
                      }
                    />
                  </View>
                </View>
              );
            })}

            {activeRules().map((rule) => {
              const resolved = resolveBindingPipe(rule.binding, pipes(), null);
              const cd = () => formatCountdown(rule.expiresAt, nowTickMs());
              return (
                <View class="flex-row items-center justify-between gap-3 px-3 py-2.5 rounded-[11px] bg-black/[0.02] hover:bg-black/[0.04] dark:bg-white/[0.03] dark:hover:bg-white/[0.06] border border-black/[0.04] dark:border-white/[0.06]">
                  <View
                    role="button"
                    accessible
                    onPress={() => openRuleDetail(rule.id, { pushBack: true })}
                    class="flex-1 min-w-0 flex-row items-center gap-2.5"
                  >
                    <View class="w-8 h-8 rounded-[9px] items-center justify-center shrink-0 bg-[#FF9500]/14 dark:bg-[#FF9F0A]/18">
                      <Icon name="filter" size={14} color={dark() ? "#FF9F0A" : "#C96400"} />
                    </View>
                    <View class="min-w-0 flex-1 gap-0.5">
                      <View class="flex-row items-center gap-1.5 min-w-0">
                        <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {t("overviewRulePrefix", { priority: rule.priority, name: rule.name })}
                        </Text>
                        <UiBadge
                          label={rule.conflictMode === "override" ? t("settingsConflictOverride") : t("settingsConflictStack")}
                          tone={rule.conflictMode === "override" ? "warning" : "primary"}
                        />
                        {cd() && <UiBadge label={t("commonRemaining", { time: cd()! })} tone="warning" icon="clock" />}
                      </View>
                      <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] truncate">
                        {rule.expression} · {t("overviewBoundPipe", { name: resolved.sourceName })}
                      </Text>
                    </View>
                  </View>

                  <UiSwitch
                    checked={rule.enabled}
                    accessibilityLabel={`切换规则 ${rule.name}`}
                    onChange={(checked) =>
                      updateFilterRule(rule.id, (prev) => ({ ...prev, enabled: checked }))
                    }
                  />
                </View>
              );
            })}
          </View>
        )}
      </AppleCard>
    </Scroll>
  );
}
