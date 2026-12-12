import { Clipboard, List, Text, View, computed, signal } from "nsh";
import {
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiContextMenu,
  UiEmpty,
  UiHelpPopover,
  UiInput,
  UiMenuItem,
  UiMenuSeparator,
  UiSelect,
  UiSubmenu,
  cardSurfaceClass,
  isDark,
  isWinAcrylic,
  useAccentPalette,
} from "../ui";
import { RuleTraceDrawer } from "../components/RuleTraceDrawer";
import {
  buildVisualDraftForConnection,
  evaluateConnectionsTraceBatch,
  formatPipeSummary,
  formatSpeed,
  resolveBindingPipe,
} from "../store/ruleEngine";
import {
  addAppFromProcess,
  appTrafficList,
  apps,
  connections,
  connectionsPaused,
  createFilterRule,
  engineRunning,
  globalBypass,
  inspectedConnectionId,
  openAppDetail,
  openRuleDetail,
  perAppSpeedSource,
  pipes,
  preferences,
  pushToast,
  rules,
  searchQuery,
  updateAppRule,
} from "../store/miopipeStore";
import { t } from "../i18n";
import type {
  AppRule,
  AppTrafficSnapshot,
  LiveConnection,
  RuleEvaluationResult,
} from "../types/miopipe";

const FALLBACK_TRACE_RESULT: RuleEvaluationResult = {
  blocked: false,
  effectiveLabel: "直通",
  effectiveDownCapBps: null,
  effectiveUpCapBps: null,
  effectiveLatencyMs: 0,
  effectiveLossPct: 0,
  steps: [],
};

type MonitorView = "apps" | "sockets";
type AppSortKey = "down" | "up" | "total" | "conns" | "name";
type AppFilterMode = "all" | "active" | "managed" | "unmanaged";
type ConnFilter = "all" | "shaped" | "blocked" | "impaired";

export function ConnectionsPage() {
  const monitorView = signal<MonitorView>("apps");

  // Per-App Traffic Monitor state
  const appSearch = signal("");
  const appSort = signal<AppSortKey>("down");
  const appFilter = signal<AppFilterMode>("all");

  // Per-Socket detail state
  const filter = signal<ConnFilter>("all");
  const localQuery = signal("");

  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const configuredAppIndex = computed(() => {
    const byPath = new Map<string, AppRule>();
    const byName = new Map<string, AppRule>();
    for (const a of apps()) {
      if (!a.isWildcard && a.exePath) {
        const lowPath = a.exePath.toLowerCase();
        if (!byPath.has(lowPath)) byPath.set(lowPath, a);
      }
      const lowName = a.name.toLowerCase();
      if (!byName.has(lowName)) byName.set(lowName, a);
    }
    return { byPath, byName };
  });

  const findConfiguredApp = (entry: AppTrafficSnapshot): AppRule | null => {
    const idx = configuredAppIndex();
    if (entry.hasFullPath) {
      const byPathHit = idx.byPath.get(entry.exePath.toLowerCase());
      if (byPathHit) return byPathHit;
    }
    return idx.byName.get(entry.name.toLowerCase()) ?? null;
  };

  const quickAddAppRule = (
    entry: AppTrafficSnapshot,
    pipeGroupId: string | null,
    openDetail: boolean,
  ) => {
    const existing = findConfiguredApp(entry);
    if (existing) {
      if (pipeGroupId !== null) {
        updateAppRule(existing.id, (prev) => ({
          ...prev,
          enabled: true,
          pipeGroupId,
          binding: { kind: "followPipeGroup" },
        }));
        const pipeName = pipes().find((p) => p.id === pipeGroupId)?.name ?? pipeGroupId;
        pushToast({ title: `已将 ${entry.name} 归入「${pipeName}」`, tone: "success" });
      }
      if (openDetail) {
        openAppDetail(existing.id, { pushBack: true });
      }
      return;
    }

    const created = addAppFromProcess(
      {
        name: entry.name,
        exePath: entry.exePath,
        pid: entry.pid,
        childCount: Math.max(0, entry.processCount - 1),
        hasFullPath: entry.hasFullPath,
      },
      pipeGroupId,
      { openDetail: false },
    );
    if (openDetail) {
      openAppDetail(created.id, { pushBack: true });
    }
  };

  const filteredSortedApps = computed(() => {
    const q = (appSearch() || searchQuery()).trim().toLowerCase();
    const mode = appFilter();
    const sortBy = appSort();

    const filtered = appTrafficList().filter((entry) => {
      if (q && !entry.name.toLowerCase().includes(q) && !entry.exePath.toLowerCase().includes(q)) {
        return false;
      }
      if (mode === "active") return entry.liveDownBps > 0 || entry.liveUpBps > 0;
      const cfg = findConfiguredApp(entry);
      if (mode === "managed") return cfg !== null && cfg.enabled;
      if (mode === "unmanaged") return cfg === null;
      return true;
    });

    const list = [...filtered];
    list.sort((a, b) => {
      if (sortBy === "down") {
        return (
          b.liveDownBps - a.liveDownBps ||
          b.liveUpBps - a.liveUpBps ||
          b.connectionCount - a.connectionCount ||
          a.name.localeCompare(b.name)
        );
      }
      if (sortBy === "up") {
        return (
          b.liveUpBps - a.liveUpBps ||
          b.liveDownBps - a.liveDownBps ||
          b.connectionCount - a.connectionCount ||
          a.name.localeCompare(b.name)
        );
      }
      if (sortBy === "total") {
        const ta = a.liveDownBps + a.liveUpBps;
        const tb = b.liveDownBps + b.liveUpBps;
        return tb - ta || b.connectionCount - a.connectionCount || a.name.localeCompare(b.name);
      }
      if (sortBy === "conns") {
        return (
          b.connectionCount - a.connectionCount ||
          b.liveDownBps + b.liveUpBps - (a.liveDownBps + a.liveUpBps) ||
          a.name.localeCompare(b.name)
        );
      }
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
    return list;
  });

  const socketTraceMap = computed(() =>
    monitorView() === "sockets"
      ? evaluateConnectionsTraceBatch(
          connections(),
          apps(),
          pipes(),
          rules(),
          preferences(),
          engineRunning(),
          globalBypass(),
        )
      : new Map<string, RuleEvaluationResult>(),
  );

  const filteredConnections = computed(() => {
    const q = (localQuery() || searchQuery()).trim().toLowerCase();
    const traceMap = socketTraceMap();
    const mode = filter();
    return connections().filter((conn) => {
      if (q) {
        const hitText =
          conn.appName.toLowerCase().includes(q) ||
          conn.remoteAddr.toLowerCase().includes(q) ||
          (conn.remoteDomain?.toLowerCase().includes(q) ?? false) ||
          String(conn.remotePort).includes(q);
        if (!hitText) return false;
      }

      if (mode === "all") return true;
      const evalRes = traceMap.get(conn.id) ?? FALLBACK_TRACE_RESULT;
      if (mode === "blocked") return evalRes.blocked;
      if (mode === "impaired") return evalRes.effectiveLatencyMs > 0 || evalRes.effectiveLossPct > 0;
      if (mode === "shaped") {
        return (
          evalRes.blocked ||
          evalRes.effectiveDownCapBps !== null ||
          evalRes.effectiveUpCapBps !== null ||
          evalRes.effectiveLatencyMs > 0 ||
          evalRes.effectiveLossPct > 0
        );
      }
      return true;
    });
  });

  const renderAppRow = (entry: () => AppTrafficSnapshot) => {
    const configured = () => findConfiguredApp(entry());
    const effectiveSummary = (): { label: string; tone: "destructive" | "primary" | "warning" | "neutral" } => {
      const cfg = configured();
      if (!cfg) return { label: t("connUnmanagedBadge"), tone: "neutral" };
      if (!cfg.enabled) return { label: t("commonDisabled"), tone: "neutral" };
      const group = cfg.pipeGroupId ? pipes().find((p) => p.id === cfg.pipeGroupId) ?? null : null;
      const resolved = resolveBindingPipe(cfg.binding, pipes(), group);
      if (!resolved.pipe) return { label: t("commonUnlimited"), tone: "neutral" };
      if (resolved.pipe.action === "block") return { label: resolved.sourceName, tone: "destructive" };
      return { label: `${resolved.sourceName} · ${formatPipeSummary(resolved.pipe)}`, tone: "primary" };
    };

    const openAppSockets = () => {
      localQuery.set(entry().name);
      monitorView.set("sockets");
    };

    return (
      <UiContextMenu
        trigger={
          <View
            testID={`app-traffic-row-${entry().appKey}`}
            class={`rounded-[12px] px-3.5 py-2.5 ${cardSurfaceClass()} transition-colors duration-150 ${
              isWinAcrylic()
                ? "hover:bg-white/62 dark:hover:bg-white/[0.12]"
                : "hover:bg-white/95 dark:hover:bg-[#323236]/88"
            }`}
          >
            <View class="flex-row items-center justify-between gap-3 min-w-0">
              {/* Left: Icon + Name + Rule Status + Path/Connection Counts (clicking opens app sockets) */}
              <View
                role="button"
                accessible
                accessibilityLabel={`${entry().name} ${t("connSocketsSummary", {
                  total: entry().connectionCount,
                  wan: entry().wanConnectionCount,
                  lan: entry().lanConnectionCount,
                })}`}
                onPress={openAppSockets}
                class="flex-row items-center gap-2.5 flex-1 min-w-0 py-0.5 rounded-[8px]"
              >
                <View
                  class="w-8 h-8 rounded-[9px] items-center justify-center shrink-0"
                  style={{ backgroundColor: accent().softBg }}
                >
                  <Icon name="appWindow" size={15} color={accent().icon} />
                </View>

                <View class="flex-1 min-w-0 gap-0.5">
                  <View class="flex-row items-center gap-1.5 min-w-0">
                    <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {entry().name}
                    </Text>
                    {entry().processCount > 1 && (
                      <UiBadge
                        label={t("connProcInstances", { count: entry().processCount })}
                        tone="neutral"
                      />
                    )}
                    <UiBadge label={effectiveSummary().label} tone={effectiveSummary().tone} />
                  </View>

                  <Text
                    style={TABULAR_NUMS_STYLE}
                    class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                  >
                    {t("connSocketsSummary", {
                      total: entry().connectionCount,
                      wan: entry().wanConnectionCount,
                      lan: entry().lanConnectionCount,
                    })}
                    {entry().hasFullPath ? ` · ${entry().exePath}` : ` · PID ${entry().pid}`}
                  </Text>
                </View>
              </View>

              {/* Right: Live Download / Upload Speeds + Quick Add/Edit Button */}
              <View class="flex-row items-center gap-3 shrink-0">
                <View class="w-[152px] flex-row items-center justify-end gap-2.5 shrink-0">
                  <Text
                    style={TABULAR_NUMS_STYLE}
                    class="text-[12px] font-semibold text-[#248A3D] dark:text-[#30D158] truncate"
                  >
                    ↓ {formatSpeed(entry().liveDownBps)}
                  </Text>
                  <Text
                    style={TABULAR_NUMS_STYLE}
                    class="text-[12px] font-semibold text-[#D97706] dark:text-[#FF9F0A] truncate"
                  >
                    ↑ {formatSpeed(entry().liveUpBps)}
                  </Text>
                </View>

                {configured() ? (
                  <UiButton
                    size="xs"
                    variant="secondary"
                    icon="sliders"
                    label={t("connConfigureBtn")}
                    accessibilityLabel={`配置应用 ${entry().name}`}
                    onPress={() => {
                      const cfg = configured();
                      if (cfg) openAppDetail(cfg.id, { pushBack: true });
                    }}
                  />
                ) : (
                  <UiButton
                    size="xs"
                    variant="primary"
                    icon="plus"
                    label={t("connQuickAddBtn")}
                    accessibilityLabel={`加入应用规则 ${entry().name}`}
                    onPress={() => quickAddAppRule(entry(), null, false)}
                  />
                )}
              </View>
            </View>
          </View>
        }
      >
        {configured() ? (
          <UiMenuItem
            label={t("connCtxOpenAppRule")}
            icon="sliders"
            onSelect={() => {
              const cfg = configured();
              if (cfg) openAppDetail(cfg.id, { pushBack: true });
            }}
          />
        ) : (
          <UiMenuItem
            label={t("connCtxQuickAddApp")}
            icon="plus"
            onSelect={() => quickAddAppRule(entry(), null, false)}
          />
        )}
        {!configured() && (
          <UiMenuItem
            label={t("connCtxAddAndEditApp")}
            icon="appWindow"
            onSelect={() => quickAddAppRule(entry(), null, true)}
          />
        )}
        <UiSubmenu label={t("connCtxBindPipe")} icon="sliders">
          {pipes().map((p) => (
            <UiMenuItem
              label={p.name}
              icon="sliders"
              onSelect={() => quickAddAppRule(entry(), p.id, false)}
            />
          ))}
        </UiSubmenu>
        <UiMenuItem label={t("connCtxViewSockets")} icon="activity" onSelect={openAppSockets} />
        <UiMenuSeparator />
        <UiMenuItem
          label={t("connCtxCopyPath")}
          icon="copy"
          onSelect={() => {
            void Clipboard.writeText(entry().exePath);
            pushToast({ title: entry().exePath, tone: "info" });
          }}
        />
        <UiMenuItem
          label={t("connCtxBlockApp")}
          icon="wifiOff"
          destructive
          onSelect={() => {
            quickAddAppRule(entry(), "pipe-block-all", false);
          }}
        />
      </UiContextMenu>
    );
  };

  const renderSocketRow = (conn: () => LiveConnection) => {
    const isSelected = () => inspectedConnectionId() === conn().id;
    const evalRes = () => socketTraceMap().get(conn().id) ?? FALLBACK_TRACE_RESULT;

    const badgeTone = (): "destructive" | "primary" | "warning" | "neutral" => {
      const res = evalRes();
      if (res.blocked) return "destructive";
      if (res.effectiveLabel.startsWith("豁免")) return "warning";
      if (
        res.effectiveLabel !== "直通" &&
        res.effectiveLabel !== "全局直通" &&
        res.effectiveLabel !== "未启动"
      ) {
        return "primary";
      }
      return "neutral";
    };

    const hostTitle = () =>
      conn().remoteDomain
        ? `${conn().remoteDomain} (${conn().remoteAddr}:${conn().remotePort})`
        : `${conn().remoteAddr}:${conn().remotePort}`;

    return (
      <UiContextMenu
        trigger={
          <View
            testID={`conn-row-${conn().id}`}
            role="button"
            onPress={() => inspectedConnectionId.set(conn().id)}
            class={`rounded-[12px] px-3.5 py-2.5 ${cardSurfaceClass()} transition-colors duration-150 ${
              isSelected()
                ? isWinAcrylic()
                  ? "border-black/[0.24] dark:border-white/[0.32] bg-white/68 dark:bg-white/[0.15]"
                  : "border-black/[0.22] dark:border-white/[0.26] bg-white/95 dark:bg-[#343438]/90"
                : isWinAcrylic()
                  ? "hover:bg-white/60 dark:hover:bg-white/[0.12]"
                  : "hover:bg-white/92 dark:hover:bg-[#323236]/84"
            }`}
          >
            <View class="flex-row items-center justify-between gap-2 min-w-0">
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <View class="px-1.5 py-0.5 rounded-[5px] bg-black/[0.06] dark:bg-white/[0.10] shrink-0">
                  <Text class="text-[10.5px] font-bold uppercase text-[#3A3A3C] dark:text-[#D1D1D6]">
                    {conn().protocol}
                  </Text>
                </View>
                <Text
                  class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 truncate"
                  style={TABULAR_NUMS_STYLE}
                >
                  {hostTitle()}
                </Text>
              </View>

              <UiBadge label={evalRes().effectiveLabel} tone={badgeTone()} />
            </View>

            <View class="flex-row items-center justify-between gap-2 mt-1.5 min-w-0">
              <Text
                class="text-[11.5px] text-[#515156] dark:text-[#98989D] flex-1 truncate"
                style={TABULAR_NUMS_STYLE}
              >
                {conn().appName} · PID {conn().pid}
                {conn().parentAppName ? ` · ↳ ${conn().parentAppName}` : ""}
                {conn().isLan ? " · LAN" : ""}
              </Text>
              <Text
                class="text-[11.5px] font-medium text-[#515156] dark:text-[#AEAEB2] shrink-0"
                style={TABULAR_NUMS_STYLE}
              >
                ↓ {formatSpeed(conn().liveDownBps)} · ↑ {formatSpeed(conn().liveUpBps)}
                {evalRes().effectiveLatencyMs > 0 ? ` · +${evalRes().effectiveLatencyMs}ms` : ""}
                {conn().injectedLostPkts > 0 ? ` · 丢${conn().injectedLostPkts}` : ""}
              </Text>
            </View>
          </View>
        }
      >
        <UiMenuItem
          label="查看命中链诊断…"
          icon="info"
          onSelect={() => inspectedConnectionId.set(conn().id)}
        />
        <UiMenuItem
          label={`配置 ${conn().appName} 管道…`}
          icon="appWindow"
          onSelect={() => {
            const c = conn();
            const existing = apps().find((a) => a.name.toLowerCase() === c.appName.toLowerCase());
            if (existing) {
              openAppDetail(existing.id, { pushBack: true });
            } else {
              const created = addAppFromProcess(
                { name: c.appName, exePath: c.exePath, pid: c.pid, childCount: 0 },
                null,
              );
              openAppDetail(created.id, { pushBack: true });
            }
          }}
        />
        <UiMenuSeparator />
        <UiMenuItem
          label={`对目标 IP (${conn().remoteAddr}) 建规则…`}
          icon="filter"
          onSelect={() => {
            const c = conn();
            const created = createFilterRule({
              name: `${c.appName} → ${c.remoteAddr}`,
              draft: buildVisualDraftForConnection({
                appName: c.appName,
                remoteAddr: c.remoteAddr,
                remotePort: c.remotePort,
                protocol: c.protocol,
              }),
            });
            openRuleDetail(created.id, { pushBack: true });
          }}
        />
        {conn().remoteDomain && (
          <UiMenuItem
            label={`对域名 (${conn().remoteDomain}) 建规则…`}
            icon="code"
            onSelect={() => {
              const c = conn();
              const created = createFilterRule({
                name: `域名 ${c.remoteDomain}`,
                draft: buildVisualDraftForConnection({
                  remoteDomain: c.remoteDomain ?? "",
                }),
              });
              openRuleDetail(created.id, { pushBack: true });
            }}
          />
        )}
        <UiSubmenu label={t("connCtxBindPipe")} icon="sliders">
          {pipes().map((p) => (
            <UiMenuItem
              label={p.name}
              icon="sliders"
              onSelect={() => {
                const c = conn();
                const existing = apps().find((a) => a.name.toLowerCase() === c.appName.toLowerCase());
                if (existing) {
                  updateAppRule(existing.id, (prev) => ({
                    ...prev,
                    enabled: true,
                    pipeGroupId: p.id,
                    binding: { kind: "followPipeGroup" },
                  }));
                  pushToast({ title: `已将 ${c.appName} 归入「${p.name}」`, tone: "success" });
                } else {
                  addAppFromProcess({ name: c.appName, exePath: c.exePath, pid: c.pid, childCount: 0 }, p.id);
                }
              }}
            />
          ))}
        </UiSubmenu>
        <UiMenuSeparator />
        <UiMenuItem
          label={`复制 ${conn().remoteAddr}:${conn().remotePort}`}
          icon="copy"
          onSelect={() => {
            void Clipboard.writeText(`${conn().remoteAddr}:${conn().remotePort}`);
            pushToast({ title: "已复制目标地址到剪贴板", tone: "info" });
          }}
        />
        <UiMenuItem
          label={`立即拦截 ${conn().appName}`}
          icon="wifiOff"
          destructive
          onSelect={() => {
            const c = conn();
            const created = addAppFromProcess(
              { name: c.appName, exePath: c.exePath, pid: c.pid, childCount: 0 },
              "pipe-block-all",
            );
            updateAppRule(created.id, (prev) => ({
              ...prev,
              enabled: true,
              pipeGroupId: "pipe-block-all",
              binding: { kind: "followPipeGroup" },
            }));
            pushToast({ title: `已拦截 ${c.appName}`, tone: "destructive" });
          }}
        />
      </UiContextMenu>
    );
  };

  return (
    <View class="relative flex-1 flex-col min-h-0 min-w-0 p-3.5 gap-2.5">
      {/* Row 1: Monitor View Switcher + Pause / Count */}
      <View class="flex-row items-center justify-between gap-2.5 shrink-0 flex-wrap">
        <AppleSegmented<MonitorView>
          size="sm"
          class="w-[228px]"
          accessibilityLabel="监控视图切换"
          value={monitorView()}
          options={[
            { value: "apps", label: t("connViewByApp") },
            { value: "sockets", label: t("connViewSockets") },
          ]}
          onChange={(v) => monitorView.set(v)}
        />

        <View class="flex-row items-center gap-2 shrink-0">
          {monitorView() === "apps" && perAppSpeedSource() === "needs_elevation" && (
            <View class="flex-row items-center gap-1 px-2 h-[28px] rounded-full bg-black/[0.04] dark:bg-white/[0.06]">
              <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
                {t("connEtwShortLabel")}
              </Text>
              <UiHelpPopover
                content={t("connEtwHint")}
                align="end"
                accessibilityLabel={t("connEtwShortLabel")}
              />
            </View>
          )}
          <UiButton
            size="sm"
            variant={connectionsPaused() ? "primary" : "secondary"}
            icon={connectionsPaused() ? "play" : "pause"}
            label={connectionsPaused() ? t("connResumeBtn") : t("connPauseBtn")}
            onPress={() => connectionsPaused.update((v) => !v)}
          />
          <View class="px-2.5 h-[30px] rounded-full bg-black/[0.05] dark:bg-white/[0.08] items-center justify-center">
            <Text
              class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
              style={TABULAR_NUMS_STYLE}
            >
              {monitorView() === "apps" ? filteredSortedApps().length : filteredConnections().length}
            </Text>
          </View>
        </View>
      </View>

      {monitorView() === "apps" ? (
        <View class="flex-1 flex-col min-h-0 min-w-0 gap-2.5">
          {/* Row 2: Search + Filter + Sort */}
          <View class="flex-row items-center justify-between gap-2 shrink-0 flex-wrap">
            <UiInput
              value={appSearch()}
              onChange={(v) => appSearch.set(v)}
              placeholder={t("connAppSearchPlaceholder")}
              icon="search"
              class="flex-1 min-w-[160px]"
            />

            <View class="flex-row items-center gap-2 shrink-0">
              <AppleSegmented<AppFilterMode>
                size="sm"
                class="w-[244px]"
                value={appFilter()}
                options={[
                  { value: "all", label: t("connAppFilterAll") },
                  { value: "active", label: t("connAppFilterActive") },
                  { value: "managed", label: t("connAppFilterManaged") },
                  { value: "unmanaged", label: t("connAppFilterUnmanaged") },
                ]}
                onChange={(v) => appFilter.set(v)}
              />

              <UiSelect
                value={appSort()}
                accessibilityLabel="排序方式"
                class="w-[122px]"
                items={[
                  { value: "down", title: t("connSortDown") },
                  { value: "up", title: t("connSortUp") },
                  { value: "total", title: t("connSortTotal") },
                  { value: "conns", title: t("connSortConns") },
                  { value: "name", title: t("connSortName") },
                ]}
                onChange={(v) => appSort.set(v as AppSortKey)}
              />
            </View>
          </View>

          <List
            testID="app-traffic-list"
            class="flex-1 min-h-0"
            contentClass="gap-2 pb-2"
            estimatedItemSize={64}
            each={filteredSortedApps()}
            keyExtractor={(item) => item.appKey}
            empty={
              <UiEmpty
                icon="appWindow"
                title={t("connAppEmptyTitle")}
                description={t("connAppEmptyDesc")}
              />
            }
          >
            {(item) => renderAppRow(item)}
          </List>
        </View>
      ) : (
        <View class="flex-1 flex-col min-h-0 min-w-0 gap-2.5">
          {/* Per-Socket Filter Bar */}
          <View class="flex-row items-center justify-between gap-2 shrink-0 flex-wrap">
            <UiInput
              value={localQuery()}
              onChange={(v) => localQuery.set(v)}
              placeholder={t("connSearchPlaceholder")}
              icon="search"
              class="flex-1 min-w-[160px]"
            />

            <AppleSegmented<ConnFilter>
              size="sm"
              class="w-[228px]"
              value={filter()}
              options={[
                { value: "all", label: t("connFilterAll") },
                { value: "shaped", label: t("connFilterShaped") },
                { value: "impaired", label: t("connFilterImpaired") },
                { value: "blocked", label: t("connFilterBlocked") },
              ]}
              onChange={(v) => filter.set(v)}
            />
          </View>

          <List
            testID="connections-list"
            class="flex-1 min-h-0"
            contentClass="gap-2 pb-2"
            estimatedItemSize={68}
            each={filteredConnections()}
            keyExtractor={(item) => item.id}
            empty={
              <UiEmpty
                icon="activity"
                title={t("connEmptyTitle")}
                description={t("connEmptyDesc")}
              />
            }
          >
            {(item) => renderSocketRow(item)}
          </List>
        </View>
      )}

      <RuleTraceDrawer />
    </View>
  );
}
