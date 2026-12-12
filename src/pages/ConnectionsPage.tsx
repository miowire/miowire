import { Clipboard, List, Text, View, signal } from "nsh";
import {
  AppleSegmented,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiContextMenu,
  UiEmpty,
  UiInput,
  UiMenuItem,
  UiMenuSeparator,
  UiSubmenu,
  cardSurfaceClass,
  isWinAcrylic,
} from "../ui";
import { RuleTraceDrawer } from "../components/RuleTraceDrawer";
import {
  buildVisualDraftForConnection,
  evaluateConnectionTrace,
  formatSpeed,
} from "../store/ruleEngine";
import {
  addAppFromProcess,
  apps,
  connections,
  connectionsPaused,
  createFilterRule,
  engineRunning,
  globalBypass,
  inspectedConnectionId,
  openAppDetail,
  openRuleDetail,
  pipes,
  preferences,
  pushToast,
  rules,
  searchQuery,
  updateAppRule,
} from "../store/miopipeStore";
import { t } from "../i18n";
import type { LiveConnection } from "../types/miopipe";

type ConnFilter = "all" | "shaped" | "blocked" | "impaired";

export function ConnectionsPage() {
  const filter = signal<ConnFilter>("all");
  const localQuery = signal("");

  const filteredConnections = () => {
    const q = (localQuery() || searchQuery()).trim().toLowerCase();
    return connections().filter((conn) => {
      if (q) {
        const hitText =
          conn.appName.toLowerCase().includes(q) ||
          conn.remoteAddr.toLowerCase().includes(q) ||
          (conn.remoteDomain?.toLowerCase().includes(q) ?? false) ||
          String(conn.remotePort).includes(q);
        if (!hitText) return false;
      }

      if (filter() === "all") return true;
      const evalRes = evaluateConnectionTrace(
        conn,
        apps(),
        pipes(),
        rules(),
        preferences(),
        engineRunning(),
        globalBypass(),
      );
      if (filter() === "blocked") return evalRes.blocked;
      if (filter() === "impaired") return evalRes.effectiveLatencyMs > 0 || evalRes.effectiveLossPct > 0;
      if (filter() === "shaped") {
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
  };

  const renderRow = (conn: () => LiveConnection) => {
    const isSelected = () => inspectedConnectionId() === conn().id;
    const evalRes = () =>
      evaluateConnectionTrace(
        conn(),
        apps(),
        pipes(),
        rules(),
        preferences(),
        engineRunning(),
        globalBypass(),
      );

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
            {/* Row 1: Protocol Pill + Host/IP + Matched Effective Pipe Pill */}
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

            {/* Row 2: App / Child Tree + Live Speed & Latency/Loss Stats */}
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
        <UiSubmenu label="绑定到管道" icon="sliders">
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
    <View class="relative flex-1 flex-col min-h-0 min-w-0 p-3.5 gap-3">
      {/* Toolbar directly cloned from MioBox ConnectionsPage */}
      <View class="flex-row items-center justify-between gap-2.5 shrink-0 flex-wrap">
        <UiButton
          size="sm"
          variant={connectionsPaused() ? "primary" : "secondary"}
          icon={connectionsPaused() ? "play" : "pause"}
          label={connectionsPaused() ? t("connResumeBtn") : t("connPauseBtn")}
          onPress={() => connectionsPaused.update((v) => !v)}
        />

        <UiInput
          value={localQuery()}
          onChange={(v) => localQuery.set(v)}
          placeholder={t("connSearchPlaceholder")}
          icon="search"
          class="flex-1 min-w-[160px]"
        />

        <View class="flex-row items-center gap-2 shrink-0">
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
          <View class="px-2.5 h-[30px] rounded-full bg-black/[0.05] dark:bg-white/[0.08] items-center justify-center">
            <Text
              class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
              style={TABULAR_NUMS_STYLE}
            >
              {filteredConnections().length}
            </Text>
          </View>
        </View>
      </View>

      {/* Virtualized 2-line Frosted Cards */}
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
        {(item) => renderRow(item)}
      </List>

      <RuleTraceDrawer />
    </View>
  );
}
