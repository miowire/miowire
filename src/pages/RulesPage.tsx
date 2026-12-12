import { Scroll, Text, View, effect, signal } from "nsh";
import {
  AppleCard,
  AppleSegmented,
  CircularIconButton,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiDialog,
  UiEmpty,
  UiInput,
  UiSelect,
  UiSwitch,
  confirmDestructiveAction,
  isDark,
  useAccentPalette,
} from "../ui";
import { ExprBuilder } from "../components/ExprBuilder";
import { PipelineEditor } from "../components/PipelineEditor";
import {
  cloneDirectionalPipe,
  defaultDirectionalPipe,
  defaultVisualDraft,
  formatPipeSummary,
  resolveBindingPipe,
} from "../store/ruleEngine";
import {
  createFilterRule,
  createPipeGroup,
  deleteFilterRule,
  moveRulePriority,
  openPipeDetail,
  pipes,
  preferences,
  rules,
  searchQuery,
  selectedRuleId,
  updateFilterRule,
} from "../store/miopipeStore";
import { t } from "../i18n";
import type { RuleConflictMode } from "../types/miopipe";

type RuleCategory = "all" | "visual" | "expression";

export function RulesPage() {
  const category = signal<RuleCategory>("all");
  const localSearch = signal("");
  const showCreateDialog = signal(false);

  const draftName = signal("");
  const draftMode = signal<"visual" | "expression">("visual");
  const draftConflict = signal<RuleConflictMode>(preferences().defaultConflictMode);
  const draftPipeId = signal<string>(pipes()[0]?.id ?? "");

  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const sortedFiltered = () => {
    const q = (localSearch() || searchQuery()).trim().toLowerCase();
    return [...rules()]
      .sort((a, b) => a.priority - b.priority)
      .filter((r) => {
        if (category() !== "all" && r.mode !== category()) return false;
        if (
          q &&
          !r.name.toLowerCase().includes(q) &&
          !r.expression.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
  };

  const currentRule = () => {
    const id = selectedRuleId();
    return id ? rules().find((r) => r.id === id) ?? null : null;
  };

  const openCreateModal = () => {
    draftName.set("");
    draftMode.set("visual");
    draftConflict.set(preferences().defaultConflictMode);
    draftPipeId.set(pipes()[0]?.id ?? "");
    showCreateDialog.set(true);
  };

  const handleCreateSubmit = () => {
    createFilterRule({
      name: draftName() || undefined,
      mode: draftMode(),
      conflictMode: draftConflict(),
      pipeId: draftPipeId() || undefined,
    });
    showCreateDialog.set(false);
  };

  const renderListView = () => (
    <View class="flex-1 flex-col min-h-0 min-w-0 p-3.5 gap-3">
      <View class="flex-row items-center justify-between gap-2.5 shrink-0 flex-wrap">
        <UiInput
          value={localSearch()}
          onChange={(v) => localSearch.set(v)}
          placeholder={t("rulesSearchPlaceholder")}
          icon="search"
          class="flex-1 min-w-[160px]"
        />

        <View class="flex-row items-center gap-2.5 shrink-0">
          <AppleSegmented<RuleCategory>
            size="sm"
            class="w-[210px]"
            value={category()}
            options={[
              { value: "all", label: t("rulesFilterAll") },
              { value: "visual", label: t("rulesFilterVisual") },
              { value: "expression", label: t("rulesFilterExpression") },
            ]}
            onChange={(v) => category.set(v)}
          />

          <UiButton
            size="sm"
            variant="primary"
            icon="plus"
            label={t("rulesCreateBtn")}
            onPress={openCreateModal}
          />
        </View>
      </View>

      <Scroll class="flex-1 min-h-0" contentClass="flex-col gap-2.5 pb-6">
        {sortedFiltered().length === 0 ? (
          <UiEmpty
            icon="filter"
            title={t("rulesEmptyTitle")}
            description={t("rulesEmptyDesc")}
            actionLabel={t("rulesCreateBtn")}
            onAction={openCreateModal}
          />
        ) : (
          sortedFiltered().map((rule) => {
            const resolved = resolveBindingPipe(rule.binding, pipes(), null);

            return (
              <AppleCard>
                <View class="flex-row items-center justify-between gap-3">
                  <View
                    testID={`rule-row-${rule.priority}`}
                    role="button"
                    onPress={() => selectedRuleId.set(rule.id)}
                    class="flex-row items-center gap-3 flex-1 min-w-0 py-0.5 rounded-[9px] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] px-1 -mx-1 transition-colors duration-150"
                  >
                    <View class="w-9 h-9 rounded-[10px] items-center justify-center shrink-0 bg-[#FF9500]/14 dark:bg-[#FF9F0A]/18">
                      <Text
                        class="text-[12px] font-bold text-[#C96400] dark:text-[#FF9F0A]"
                        style={TABULAR_NUMS_STYLE}
                      >
                        #{rule.priority}
                      </Text>
                    </View>

                    <View class="flex-1 min-w-0 gap-0.5">
                      <View class="flex-row items-center gap-1.5 min-w-0">
                        <Text class="text-[13.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {rule.name}
                        </Text>
                        <UiBadge
                          label={rule.conflictMode === "override" ? "覆盖" : "叠加"}
                          tone={rule.conflictMode === "override" ? "warning" : "primary"}
                        />
                        <UiBadge label={resolved.sourceName} tone="neutral" />
                      </View>
                      <Text class="text-[11.5px] font-mono text-[#5C5C62] dark:text-[#8E8E93] truncate">
                        {rule.expression}
                      </Text>
                    </View>

                    <Text
                      class="text-[11px] font-medium text-[#5C5C62] dark:text-[#8E8E93] shrink-0"
                      style={TABULAR_NUMS_STYLE}
                    >
                      命中 {rule.hitCount}
                    </Text>
                    <Icon name="chevronRight" size={14} color={dark() ? "#636366" : "#AEAEB2"} />
                  </View>

                  <View class="flex-row items-center gap-1.5 shrink-0">
                    <CircularIconButton
                      icon="chevronUp"
                      size="sm"
                      accessibilityLabel={`上移规则 ${rule.name}`}
                      disabled={rule.priority <= 1}
                      onPress={() => moveRulePriority(rule.id, -1)}
                    />
                    <CircularIconButton
                      icon="chevronDown"
                      size="sm"
                      accessibilityLabel={`下移规则 ${rule.name}`}
                      disabled={rule.priority >= rules().length}
                      onPress={() => moveRulePriority(rule.id, 1)}
                    />
                    <UiSwitch
                      checked={rule.enabled}
                      accessibilityLabel={`启用规则 ${rule.name}`}
                      onChange={(checked) =>
                        updateFilterRule(rule.id, (prev) => ({ ...prev, enabled: checked }))
                      }
                    />
                  </View>
                </View>
              </AppleCard>
            );
          })
        )}
      </Scroll>
    </View>
  );

  function RuleDetailView() {
    const r = () => currentRule();
    const id = () => r()?.id ?? "";

    const linkedPipeId = signal<string | null>(
      (() => {
        const cur = r();
        return cur?.binding.kind === "pipeRef" ? cur.binding.pipeId : null;
      })(),
    );
    effect(() => {
      const cur = r();
      const next = cur?.binding.kind === "pipeRef" ? cur.binding.pipeId : null;
      if (next !== linkedPipeId()) linkedPipeId.set(next);
    });

    const linkedPipe = () => {
      const pid = linkedPipeId();
      return pid ? pipes().find((p) => p.id === pid) ?? null : null;
    };

    const isCustomMode = () => linkedPipeId() === null;

    const currentEffectivePipe = () => {
      const cur = r();
      if (!cur) return defaultDirectionalPipe();
      return resolveBindingPipe(cur.binding, pipes(), null).pipe ?? defaultDirectionalPipe();
    };

    const resolvedSummary = () => {
      const cur = r();
      if (!cur) return "未配置";
      const res = resolveBindingPipe(cur.binding, pipes(), null);
      return res.pipe ? formatPipeSummary(res.pipe) : "未配置";
    };

    const defaultVisual = defaultVisualDraft();

    return (
      <Scroll testID="rule-detail-scroll" class="flex-1 min-h-0" contentClass="p-3 flex-col gap-2.5 pb-6">
        {/* Card 1: Metadata & Conflict Mode */}
        <AppleCard
          title={`规则 #${r()?.priority ?? 1} 属性`}
          subtitle="规则层优先级高于下方单应用与绑定管道"
          icon="filter"
          iconColor={dark() ? "#FF9F0A" : "#C96400"}
          right={
            <View class="flex-row items-center gap-1.5">
              <CircularIconButton
                icon="chevronUp"
                size="sm"
                accessibilityLabel="上移优先级"
                disabled={(r()?.priority ?? 1) <= 1}
                onPress={() => {
                  const rid = id();
                  if (rid) moveRulePriority(rid, -1);
                }}
              />
              <CircularIconButton
                icon="chevronDown"
                size="sm"
                accessibilityLabel="下移优先级"
                disabled={(r()?.priority ?? 1) >= rules().length}
                onPress={() => {
                  const rid = id();
                  if (rid) moveRulePriority(rid, 1);
                }}
              />
              <UiSwitch
                checked={r()?.enabled ?? false}
                accessibilityLabel={`启用规则 ${r()?.name ?? ""}`}
                onChange={(checked) => {
                  const rid = id();
                  if (rid) updateFilterRule(rid, (prev) => ({ ...prev, enabled: checked }));
                }}
              />
              <CircularIconButton
                icon="trash"
                size="sm"
                variant="destructive"
                accessibilityLabel="删除规则"
                onPress={async () => {
                  const cur = r();
                  if (!cur) return;
                  const ok = await confirmDestructiveAction({
                    title: `删除规则“${cur.name}”？`,
                    description: "删除后匹配该条件的流量将回落至单应用或所属管道策略。",
                    confirmLabel: "删除",
                  });
                  if (ok) deleteFilterRule(cur.id);
                }}
              />
            </View>
          }
        >
          <View class="flex-col gap-3">
            <View class="flex-row items-end gap-3.5 flex-wrap">
              <View class="flex-1 min-w-[200px] gap-1.5">
                <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                  规则名称
                </Text>
                <UiInput
                  value={r()?.name ?? ""}
                  onChange={(v) => {
                    const rid = id();
                    if (rid) updateFilterRule(rid, (prev) => ({ ...prev, name: v }));
                  }}
                />
              </View>

              <View class="w-[260px] shrink-0 gap-1.5">
                <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                  冲突处理策略
                </Text>
                <AppleSegmented<RuleConflictMode>
                  size="sm"
                  value={r()?.conflictMode ?? "override"}
                  options={[
                    { value: "override", label: "覆盖下方 (Override)" },
                    { value: "stack", label: "叠加 (Stack)" },
                  ]}
                  onChange={(mode) => {
                    const rid = id();
                    if (rid) {
                      updateFilterRule(rid, (prev) => ({
                        ...prev,
                        conflictMode: mode,
                      }));
                    }
                  }}
                />
              </View>
            </View>

            <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D]">
              {r()?.conflictMode === "override"
                ? "覆盖模式：命中此规则后直接按此规则的管道生效，不再叠加下方的单应用/管道规则（适合内网豁免或独立限速）。"
                : "叠加模式：将此规则的限速与延迟/丢包，与下方的单应用/管道规则叠加计算。"}
            </Text>
          </View>
        </AppleCard>

        {/* Card 2: Spacious Full-Width ExprBuilder */}
        <AppleCard title="流量匹配条件" icon="code" iconColor={accent().icon}>
          <ExprBuilder
            mode={r()?.mode ?? "visual"}
            visualDraft={r()?.visualDraft ?? defaultVisual}
            expression={r()?.expression ?? ""}
            onChangeMode={(mode) => {
              const rid = id();
              if (rid) updateFilterRule(rid, (prev) => ({ ...prev, mode }));
            }}
            onChangeVisual={(visualDraft, generatedExpr) => {
              const rid = id();
              if (rid) {
                updateFilterRule(rid, (prev) => ({
                  ...prev,
                  visualDraft,
                  expression: generatedExpr,
                }));
              }
            }}
            onChangeExpression={(expression) => {
              const rid = id();
              if (rid) updateFilterRule(rid, (prev) => ({ ...prev, expression }));
            }}
          />
        </AppleCard>

        {/* Card 3: Bound Pipe Jump or Custom Parameters */}
        <AppleCard
          title="控流策略"
          subtitle={`当前摘要：${resolvedSummary()}`}
          icon="sliders"
          iconColor={accent().icon}
          right={
            isCustomMode() ? (
              <UiButton
                size="xs"
                variant="secondary"
                icon="plus"
                label="存为新管道"
                onPress={() => {
                  const cur = r();
                  if (!cur) return;
                  const created = createPipeGroup(
                    cloneDirectionalPipe(currentEffectivePipe()),
                    `${cur.name} 专属管道`,
                  );
                  updateFilterRule(cur.id, (prev) => ({
                    ...prev,
                    binding: { kind: "pipeRef", pipeId: created.id },
                  }));
                }}
              />
            ) : undefined
          }
        >
          <View class="flex-col gap-3">
            <View class="flex-col gap-1">
              <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                绑定管道
              </Text>
              <UiSelect
                searchable
                value={linkedPipe()?.id ?? "__custom__"}
                items={[
                  { value: "__custom__", title: "独立自定义（不绑定管道）" },
                  ...pipes().map((g) => ({
                    value: g.id,
                    title: `${g.name} (${formatPipeSummary(g.pipe)})`,
                  })),
                ]}
                accessibilityLabel="绑定管道"
                onChange={(val) => {
                  const rid = id();
                  if (!rid) return;
                  if (val === "__custom__") {
                    const seed = cloneDirectionalPipe(currentEffectivePipe());
                    updateFilterRule(rid, (prev) => ({
                      ...prev,
                      binding: { kind: "custom", pipe: seed },
                    }));
                  } else {
                    updateFilterRule(rid, (prev) => ({
                      ...prev,
                      binding: { kind: "pipeRef", pipeId: val },
                    }));
                  }
                }}
              />
            </View>

            {!isCustomMode() && linkedPipe() !== null && (
              <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] p-3 flex-row items-center justify-between gap-3 flex-wrap">
                <View class="flex-1 min-w-[220px] gap-1">
                  <View class="flex-row items-center gap-1.5 flex-wrap">
                    <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                      当前绑定管道：{linkedPipe()!.name}
                    </Text>
                    <UiBadge
                      label={linkedPipe()!.bandwidthMode === "shared" ? "共享总上限" : "成员各自独立"}
                      tone="primary"
                    />
                  </View>
                  <Text
                    class="text-[12px] text-[#5C5C62] dark:text-[#98989D]"
                    style={TABULAR_NUMS_STYLE}
                  >
                    生效参数：{formatPipeSummary(linkedPipe()!.pipe)}
                  </Text>
                </View>

                <View class="flex-row items-center gap-1.5 shrink-0">
                  <UiButton
                    size="sm"
                    variant="primary"
                    icon="sliders"
                    label="前往编辑管道"
                    onPress={() => {
                      const targetPipe = linkedPipe();
                      if (targetPipe) openPipeDetail(targetPipe.id, { pushBack: true });
                    }}
                  />
                  <UiButton
                    size="xs"
                    variant="ghost"
                    label="复制为自定义"
                    onPress={() => {
                      const rid = id();
                      const targetPipe = linkedPipe();
                      if (rid && targetPipe) {
                        updateFilterRule(rid, (prev) => ({
                          ...prev,
                          binding: {
                            kind: "custom",
                            pipe: cloneDirectionalPipe(targetPipe.pipe),
                          },
                        }));
                      }
                    }}
                  />
                </View>
              </View>
            )}

            {isCustomMode() && (
              <PipelineEditor
                pipe={currentEffectivePipe()}
                onChangePipe={(nextPipe) => {
                  const rid = id();
                  if (rid) {
                    updateFilterRule(rid, (prev) => ({
                      ...prev,
                      binding: { kind: "custom", pipe: nextPipe },
                    }));
                  }
                }}
              />
            )}
          </View>
        </AppleCard>
      </Scroll>
    );
  }

  function RulesListView() {
    return renderListView();
  }

  return (
    <View class="relative flex-1 flex-col min-h-0 min-w-0">
      {selectedRuleId() !== null ? <RuleDetailView /> : <RulesListView />}

      {/* Centered Create Rule Modal Dialog */}
      <UiDialog
        open={showCreateDialog()}
        onOpenChange={(open) => showCreateDialog.set(open)}
        title="新建匹配规则"
      >
        <View class="flex-col gap-3.5">
          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              规则名称
            </Text>
            <UiInput
              value={draftName()}
              placeholder="例如: Steam CDN 限速 / Cloudflare 弱网"
              onChange={(v) => draftName.set(v)}
            />
          </View>

          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              条件编写方式
            </Text>
            <AppleSegmented<"visual" | "expression">
              size="sm"
              value={draftMode()}
              options={[
                { value: "visual", label: "可视化构建" },
                { value: "expression", label: "表达式代码 (Wirefilter)" },
              ]}
              onChange={(m) => draftMode.set(m)}
            />
          </View>

          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              冲突处理策略
            </Text>
            <AppleSegmented<RuleConflictMode>
              size="sm"
              value={draftConflict()}
              options={[
                { value: "override", label: "覆盖下方 (Override)" },
                { value: "stack", label: "叠加 (Stack)" },
              ]}
              onChange={(c) => draftConflict.set(c)}
            />
          </View>

          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              初始绑定管道
            </Text>
            <UiSelect
              value={draftPipeId()}
              items={pipes().map((p) => ({ value: p.id, title: p.name }))}
              onChange={(id) => draftPipeId.set(id)}
            />
          </View>

          <View class="flex-row justify-end gap-2 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
            <UiButton
              size="sm"
              variant="secondary"
              label="取消"
              onPress={() => showCreateDialog.set(false)}
            />
            <UiButton
              size="sm"
              variant="primary"
              label="创建并编辑"
              onPress={handleCreateSubmit}
            />
          </View>
        </View>
      </UiDialog>
    </View>
  );
}
