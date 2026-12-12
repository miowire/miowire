import { Text, View, effect, signal } from "nsh";
import {
  AppleDrawer,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiSeparator,
  isDark,
  useAccentPalette,
} from "../ui";
import {
  buildVisualDraftForConnection,
  evaluateConnectionTrace,
  formatCapShort,
  formatSpeed,
} from "../store/ruleEngine";
import {
  apps,
  connections,
  createFilterRule,
  engineRunning,
  globalBypass,
  inspectedConnectionId,
  openAppDetail,
  openRuleDetail,
  pipes,
  preferences,
  rules,
} from "../store/miopipeStore";
import type { LiveConnection, TraceStepStatus } from "../types/miopipe";

function stepBadge(status: TraceStepStatus): {
  label: string;
  tone: "success" | "warning" | "neutral" | "primary" | "destructive";
} {
  switch (status) {
    case "applied":
      return { label: "生效", tone: "success" };
    case "stacked":
      return { label: "叠加", tone: "primary" };
    case "overridden":
      return { label: "被覆盖", tone: "neutral" };
    case "bypassed":
      return { label: "豁免直通", tone: "warning" };
    default:
      return { label: "透传", tone: "neutral" };
  }
}

export function RuleTraceDrawer() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();

  // Snapshot metadata & match trace only when inspectedConnectionId changes so 1Hz throughput ticks
  // never re-evaluate or remount the step cards inside the drawer.
  const inspectedConnMeta = signal<LiveConnection | null>(null);
  let lastId: string | null = null;
  effect(() => {
    const id = inspectedConnectionId();
    if (id === lastId) return;
    lastId = id;
    inspectedConnMeta.set(id ? connections().find((c) => c.id === id) ?? null : null);
  });

  const liveConn = () => {
    const id = inspectedConnectionId();
    return id ? connections().find((c) => c.id === id) ?? null : null;
  };

  const evalRes = () => {
    const c = inspectedConnMeta();
    if (!c) return null;
    return evaluateConnectionTrace(
      c,
      apps(),
      pipes(),
      rules(),
      preferences(),
      engineRunning(),
      globalBypass(),
    );
  };

  const stepIconColor = (tone: "success" | "warning" | "neutral" | "primary" | "destructive") => {
    switch (tone) {
      case "success":
        return dark() ? "#30D158" : "#248A3D";
      case "warning":
        return dark() ? "#FF9F0A" : "#C96400";
      case "primary":
        return accent().icon;
      case "destructive":
        return dark() ? "#FF6961" : "#C92A22";
      default:
        return dark() ? "#8E8E93" : "#5C5C62";
    }
  };

  return (
    <AppleDrawer
      open={inspectedConnectionId() !== null}
      onClose={() => inspectedConnectionId.set(null)}
      widthClass="w-[420px] max-w-[92%]"
      title={inspectedConnMeta() ? `命中链诊断 · ${inspectedConnMeta()!.appName}` : "命中链诊断"}
      subtitle={
        inspectedConnMeta()
          ? `PID ${inspectedConnMeta()!.pid}${inspectedConnMeta()!.parentAppName ? ` · 继承自 ${inspectedConnMeta()!.parentAppName}` : ""} → ${inspectedConnMeta()!.remoteAddr}:${inspectedConnMeta()!.remotePort}`
          : undefined
      }
      footer={
        inspectedConnectionId() !== null ? (
          <>
            <UiButton
              size="sm"
              variant="secondary"
              label="去应用页配置"
              onPress={() => {
                const c = inspectedConnMeta();
                if (!c) return;
                const found = apps().find(
                  (a) =>
                    a.name.toLowerCase() === c.appName.toLowerCase() ||
                    (c.parentAppName && a.name.toLowerCase() === c.parentAppName.toLowerCase()),
                );
                inspectedConnectionId.set(null);
                if (found) openAppDetail(found.id, { pushBack: true });
              }}
            />
            <UiButton
              size="sm"
              variant="primary"
              icon="plus"
              label="为该目标 IP 建规则"
              onPress={() => {
                const c = inspectedConnMeta();
                if (!c) return;
                const created = createFilterRule({
                  name: `${c.appName} → ${c.remoteAddr}`,
                  draft: buildVisualDraftForConnection({
                    appName: c.appName,
                    remoteAddr: c.remoteAddr,
                    remotePort: c.remotePort,
                    protocol: c.protocol,
                  }),
                });
                inspectedConnectionId.set(null);
                openRuleDetail(created.id, { pushBack: true });
              }}
            />
          </>
        ) : undefined
      }
    >
      {inspectedConnectionId() !== null && (
        <>
          <View class="rounded-[12px] bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] p-3.5 flex-col gap-2.5">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                最终合成结果
              </Text>
              <UiBadge
                label={evalRes()?.blocked ? "已拦截" : evalRes()?.effectiveLabel ?? "直通"}
                tone={evalRes()?.blocked ? "destructive" : "primary"}
              />
            </View>
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-1 min-w-0 gap-0.5">
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">下载上限 / 实时</Text>
                <Text
                  class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate"
                  style={TABULAR_NUMS_STYLE}
                >
                  {formatCapShort(evalRes()?.effectiveDownCapBps ?? null)} · {formatSpeed(liveConn()?.liveDownBps ?? 0)}
                </Text>
              </View>
              <View class="flex-1 min-w-0 gap-0.5">
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">上传上限 / 实时</Text>
                <Text
                  class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate"
                  style={TABULAR_NUMS_STYLE}
                >
                  {formatCapShort(evalRes()?.effectiveUpCapBps ?? null)} · {formatSpeed(liveConn()?.liveUpBps ?? 0)}
                </Text>
              </View>
            </View>
            <View class="flex-row items-center justify-between pt-1 border-t border-black/[0.05] dark:border-white/[0.06]">
              <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]">注入延迟 / 丢包</Text>
              <Text
                class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                style={TABULAR_NUMS_STYLE}
              >
                +{evalRes()?.effectiveLatencyMs ?? 0}ms · {evalRes()?.effectiveLossPct ?? 0}%
              </Text>
            </View>
          </View>

          <UiSeparator />

          <View class="flex-col gap-2">
            <Text class="text-[11.5px] font-medium text-[#515156] dark:text-[#98989D]">
              规则裁决顺序（从高到低：安全豁免 → 规则 → 单应用 → 管道）
            </Text>
            {(evalRes()?.steps ?? []).map((step) => {
              const badge = stepBadge(step.status);
              return (
                <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] p-3 flex-col gap-1.5">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <Icon
                        name={
                          step.layer === "failsafe"
                            ? "shield"
                            : step.layer === "rule"
                              ? "filter"
                              : step.layer === "app"
                                ? "appWindow"
                                : "sliders"
                        }
                        size={13}
                        color={stepIconColor(badge.tone)}
                      />
                      <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                        {step.title}
                      </Text>
                    </View>
                    <UiBadge label={badge.label} tone={badge.tone} />
                  </View>
                  <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D]">{step.detail}</Text>
                </View>
              );
            })}
          </View>

          {Boolean(inspectedConnMeta()?.remoteDomain) && (
            <View class="rounded-[10px] bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.05] dark:border-white/[0.07] p-2.5 flex-row items-center gap-2">
              <Icon name="info" size={13} color={accent().icon} />
              <Text class="text-[11.5px] text-[#515156] dark:text-[#AEAEB2] flex-1">
                DNS 旁路嗅探关联域名：{inspectedConnMeta()?.remoteDomain}
              </Text>
            </View>
          )}
        </>
      )}
    </AppleDrawer>
  );
}
