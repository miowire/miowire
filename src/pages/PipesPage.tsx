import { Scroll, Text, View, signal } from "nsh";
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
  UiSwitch,
  confirmDestructiveAction,
  isDark,
  useAccentPalette,
} from "../ui";
import { AddAppDialog } from "../components/AddAppDialog";
import { PipelineEditor } from "../components/PipelineEditor";
import {
  cloneDirectionalPipe,
  defaultDirectionalPipe,
  formatPipeSummary,
  formatSpeed,
} from "../store/ruleEngine";
import {
  apps,
  createPipeGroup,
  createPipeGroupFromModal,
  deletePipeGroup,
  getPipeLiveSpeed,
  openAppDetail,
  openRuleDetail,
  pipes,
  pushToast,
  rules,
  searchQuery,
  selectedPipeId,
  updateAppRule,
  updatePipeGroup,
  type PipeTemplateKind,
} from "../store/miopipeStore";
import { t } from "../i18n";
import type { GroupBandwidthMode, PipeColorRole } from "../types/miopipe";

const PIPE_COLOR_OPTIONS: Array<{ value: PipeColorRole; label: string; hex: string }> = [
  { value: "primary", label: "蓝色", hex: "#007AFF" },
  { value: "success", label: "绿色", hex: "#28A745" },
  { value: "warning", label: "橙色", hex: "#FF9500" },
  { value: "destructive", label: "红色", hex: "#FF3B30" },
  { value: "chart-5", label: "紫色", hex: "#8764B8" },
];

export function PipesPage() {
  const showCreateDialog = signal(false);
  const showAddMemberDialog = signal(false);
  const localSearch = signal("");

  const draftName = signal("");
  const draftColor = signal<PipeColorRole>("primary");
  const draftMode = signal<GroupBandwidthMode>("perMember");
  const draftTemplate = signal<PipeTemplateKind>("cap5m");

  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const filteredPipes = () => {
    const q = (localSearch() || searchQuery()).trim().toLowerCase();
    if (!q) return pipes();
    return pipes().filter(
      (p) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q),
    );
  };

  const currentPipe = () => {
    const id = selectedPipeId();
    return id ? pipes().find((p) => p.id === id) ?? null : null;
  };

  const boundApps = (pipeId: string) =>
    apps().filter(
      (a) =>
        a.pipeGroupId === pipeId ||
        (a.binding.kind === "pipeRef" && a.binding.pipeId === pipeId),
    );

  const boundRules = (pipeId: string) =>
    rules().filter((r) => r.binding.kind === "pipeRef" && r.binding.pipeId === pipeId);

  const roleColorHex = (role: PipeColorRole) =>
    PIPE_COLOR_OPTIONS.find((c) => c.value === role)?.hex ?? accent().icon;

  const openCreateModal = () => {
    draftName.set("");
    draftColor.set("primary");
    draftMode.set("perMember");
    draftTemplate.set("cap5m");
    showCreateDialog.set(true);
  };

  const handleCreateSubmit = () => {
    createPipeGroupFromModal({
      name: draftName(),
      colorRole: draftColor(),
      bandwidthMode: draftMode(),
      template: draftTemplate(),
    });
    showCreateDialog.set(false);
  };

  const renderListView = () => (
    <View class="flex-1 flex-col min-h-0 min-w-0 p-3.5 gap-3">
      <View class="flex-row items-center justify-between gap-2.5 shrink-0 flex-wrap">
        <UiInput
          value={localSearch()}
          onChange={(v) => localSearch.set(v)}
          placeholder={t("pipesSearchPlaceholder")}
          icon="search"
          class="flex-1 min-w-[180px]"
        />

        <View class="flex-row items-center gap-2 shrink-0">
          <View class="px-2.5 h-[29px] rounded-full bg-black/[0.05] dark:bg-white/[0.08] items-center justify-center">
            <Text
              class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
              style={TABULAR_NUMS_STYLE}
            >
              {t("pipesCount", { count: filteredPipes().length })}
            </Text>
          </View>
          <UiButton
            size="sm"
            variant="primary"
            icon="plus"
            label={t("pipesCreateBtn")}
            onPress={openCreateModal}
          />
        </View>
      </View>

      <Scroll class="flex-1 min-h-0" contentClass="flex-col gap-2.5 pb-6">
        {filteredPipes().length === 0 ? (
          <UiEmpty
            icon="sliders"
            title={t("pipesEmptyTitle")}
            description={t("pipesEmptyDesc")}
            actionLabel={t("pipesCreateBtn")}
            onAction={openCreateModal}
          />
        ) : (
          filteredPipes().map((pipe) => {
            const memberCount = () => boundApps(pipe.id).length + boundRules(pipe.id).length;
            const colHex = () => roleColorHex(pipe.colorRole);

            return (
              <AppleCard>
                <View class="flex-row items-center justify-between gap-3">
                  <View
                    testID={`pipe-row-${pipe.id}`}
                    role="button"
                    onPress={() => selectedPipeId.set(pipe.id)}
                    class="flex-row items-center gap-3 flex-1 min-w-0 py-0.5 rounded-[9px] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] px-1 -mx-1 transition-colors duration-150"
                  >
                    <View
                      class="w-9 h-9 rounded-[10px] items-center justify-center shrink-0"
                      style={{ backgroundColor: `${colHex()}1A` }}
                    >
                      <Icon name="sliders" size={16} color={colHex()} />
                    </View>

                    <View class="flex-1 min-w-0 gap-0.5">
                      <View class="flex-row items-center gap-2 min-w-0">
                        <Text class="text-[13.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {pipe.name}
                        </Text>
                        <UiBadge
                          label={pipe.bandwidthMode === "shared" ? "共享总带宽" : "成员独立"}
                          tone={pipe.bandwidthMode === "shared" ? "primary" : "neutral"}
                        />
                        <View class="px-2 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] shrink-0">
                          <Text
                            class="text-[10.5px] font-medium text-[#515156] dark:text-[#AEAEB2]"
                            style={TABULAR_NUMS_STYLE}
                          >
                            {memberCount()} 个绑定
                          </Text>
                        </View>
                      </View>
                      <Text
                        class="text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                        style={TABULAR_NUMS_STYLE}
                      >
                        {formatPipeSummary(pipe.pipe)} · 实时 ↓{formatSpeed(getPipeLiveSpeed(pipe).down)}
                      </Text>
                    </View>

                    <Icon name="chevronRight" size={14} color={dark() ? "#636366" : "#AEAEB2"} />
                  </View>

                  <View class="flex-row items-center gap-2 shrink-0">
                    <UiSwitch
                      checked={pipe.enabled}
                      accessibilityLabel={`启用管道 ${pipe.name}`}
                      onChange={(checked) =>
                        updatePipeGroup(pipe.id, (prev) => ({ ...prev, enabled: checked }))
                      }
                    />
                    <CircularIconButton
                      icon="copy"
                      size="sm"
                      accessibilityLabel={`复制管道 ${pipe.name}`}
                      onPress={() =>
                        createPipeGroup(cloneDirectionalPipe(pipe.pipe), `${pipe.name} 副本`)
                      }
                    />
                    <CircularIconButton
                      icon="trash"
                      size="sm"
                      variant="destructive"
                      accessibilityLabel={`删除管道 ${pipe.name}`}
                      onPress={async () => {
                        const ok = await confirmDestructiveAction({
                          title: `删除管道“${pipe.name}”？`,
                          description: "已绑定此管道的应用和规则不会丢失参数，会自动转为独立的自定义参数。",
                          confirmLabel: "删除",
                        });
                        if (ok) deletePipeGroup(pipe.id);
                      }}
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

  function PipeDetailView() {
    const p = () => currentPipe();
    const id = () => p()?.id ?? "";

    return (
      <Scroll testID="pipe-detail-scroll" class="flex-1 min-h-0" contentClass="p-3 flex-col gap-2 pb-6">
        {/* Card 1: Basic Info & Bandwidth Aggregation */}
        <AppleCard
          title="管道基本属性"
          subtitle="修改参数后，所有未自定义覆写的绑定应用与规则立即同步生效"
          icon="sliders"
          iconColor={roleColorHex(p()?.colorRole ?? "primary")}
          right={
            <View class="flex-row items-center gap-2">
              <UiSwitch
                checked={p()?.enabled ?? false}
                accessibilityLabel={`启用管道 ${p()?.name ?? ""}`}
                onChange={(checked) => {
                  const pid = id();
                  if (pid) updatePipeGroup(pid, (prev) => ({ ...prev, enabled: checked }));
                }}
              />
              <CircularIconButton
                icon="copy"
                size="sm"
                accessibilityLabel="复制管道"
                onPress={() => {
                  const cur = p();
                  if (cur) createPipeGroup(cloneDirectionalPipe(cur.pipe), `${cur.name} 副本`);
                }}
              />
              <CircularIconButton
                icon="trash"
                size="sm"
                variant="destructive"
                accessibilityLabel="删除管道"
                onPress={async () => {
                  const cur = p();
                  if (!cur) return;
                  const ok = await confirmDestructiveAction({
                    title: `删除管道“${cur.name}”？`,
                    description: "已绑定此管道的应用和规则不会丢失参数，会自动转为独立的自定义参数。",
                    confirmLabel: "删除",
                  });
                  if (ok) deletePipeGroup(cur.id);
                }}
              />
            </View>
          }
        >
          <View class="flex-col gap-2.5">
            <View class="flex-row items-end gap-3 flex-wrap">
              <View class="flex-1 min-w-[150px] gap-1">
                <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                  管道名称
                </Text>
                <UiInput
                  accessibilityLabel="管道名称"
                  value={p()?.name ?? ""}
                  onChange={(v) => {
                    const pid = id();
                    if (pid) updatePipeGroup(pid, (prev) => ({ ...prev, name: v }));
                  }}
                />
              </View>

              <View class="flex-[1.3] min-w-[180px] gap-1">
                <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                  备注说明
                </Text>
                <UiInput
                  value={p()?.description ?? ""}
                  placeholder="描述此管道的用途…"
                  onChange={(v) => {
                    const pid = id();
                    if (pid) updatePipeGroup(pid, (prev) => ({ ...prev, description: v }));
                  }}
                />
              </View>

              <View class="flex-col gap-1 shrink-0">
                <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                  颜色标识
                </Text>
                <View class="flex-row items-center gap-1.5 h-[34px]">
                  {PIPE_COLOR_OPTIONS.map((c) => {
                    const sel = () => p()?.colorRole === c.value;
                    return (
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={c.label}
                        onPress={() => {
                          const pid = id();
                          if (pid) {
                            updatePipeGroup(pid, (prev) => ({
                              ...prev,
                              colorRole: c.value,
                            }));
                          }
                        }}
                        class={`w-[24px] h-[24px] rounded-full items-center justify-center transition-transform duration-150 active:scale-[0.9] ${
                          sel() ? "border-[1.5px] border-black/[0.28] dark:border-white/[0.55] p-[2px]" : ""
                        }`}
                      >
                        <View
                          class="w-[18px] h-[18px] rounded-full items-center justify-center shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                          style={{ backgroundColor: c.hex }}
                        >
                          {sel() && <View class="w-[6px] h-[6px] rounded-full bg-white" />}
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>
            </View>

            <View class="flex-row items-center justify-between gap-3 flex-wrap pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
              <View class="flex-1 min-w-[200px] gap-0.5">
                <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                  多成员带宽聚合模式
                </Text>
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] truncate">
                  {p()?.bandwidthMode === "shared"
                    ? "全管道共享总带宽：所有绑定成员共同竞争且不突破此管道总上限。"
                    : "成员独立套用：作为公共模板下发给未单独覆写的成员，互不挤占。"}
                </Text>
              </View>
              <AppleSegmented<GroupBandwidthMode>
                size="sm"
                class="w-[260px] shrink-0"
                value={p()?.bandwidthMode ?? "perMember"}
                options={[
                  { value: "perMember", label: "成员各自独立" },
                  { value: "shared", label: "共享总上限" },
                ]}
                onChange={(mode) => {
                  const pid = id();
                  if (pid) {
                    updatePipeGroup(pid, (prev) => ({
                      ...prev,
                      bandwidthMode: mode,
                    }));
                  }
                }}
              />
            </View>
          </View>
        </AppleCard>

        {/* Card 2: Spacious Full-Width Dual-Direction Traffic Shaping Editor */}
        <AppleCard title="上下行限速与弱网参数" icon="zap" iconColor={accent().icon}>
          <PipelineEditor
            pipe={p()?.pipe ?? defaultDirectionalPipe()}
            onChangePipe={(nextPipe) => {
              const pid = id();
              if (pid) updatePipeGroup(pid, (prev) => ({ ...prev, pipe: nextPipe }));
            }}
          />
        </AppleCard>

        {/* Card 3: Bound Apps & Rules */}
        <AppleCard
          title="已挂载此管道的成员"
          subtitle="点击成员可跳转至对应应用或规则详情页"
          icon="layers"
          right={
            <UiButton
              size="xs"
              variant="secondary"
              icon="plus"
              label="添加应用成员"
              onPress={() => showAddMemberDialog.set(true)}
            />
          }
        >
          {boundApps(id()).length === 0 && boundRules(id()).length === 0 ? (
            <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D] py-2">
              还没有应用或规则绑定此管道，可点击右上角「添加应用成员」。
            </Text>
          ) : (
            <View class="flex-col gap-1.5">
              {boundApps(id()).map((app) => {
                const pid = id();
                const isOverridden =
                  app.pipeGroupId === pid &&
                  app.binding.kind !== "followPipeGroup" &&
                  !(app.binding.kind === "pipeRef" && app.binding.pipeId === pid);

                return (
                  <View class="rounded-[10px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] px-3 py-2 flex-row items-center justify-between gap-2">
                    <View
                      role="button"
                      onPress={() => openAppDetail(app.id, { pushBack: true })}
                      class="flex-row items-center gap-2 flex-1 min-w-0"
                    >
                      <Icon name="appWindow" size={14} color={accent().icon} />
                      <View class="min-w-0 flex-1">
                        <View class="flex-row items-center gap-1.5 min-w-0">
                          <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                            {app.name}
                          </Text>
                          <UiBadge
                            label={isOverridden ? "单应用覆盖" : "跟随生效"}
                            tone={isOverridden ? "warning" : "success"}
                          />
                        </View>
                        <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] truncate">
                          {app.exePath}
                        </Text>
                      </View>
                    </View>

                    <UiButton
                      size="xs"
                      variant="ghost"
                      label="移出"
                      onPress={() => {
                        updateAppRule(app.id, (prev) => ({
                          ...prev,
                          pipeGroupId: prev.pipeGroupId === pid ? null : prev.pipeGroupId,
                          binding:
                            prev.binding.kind === "pipeRef" && prev.binding.pipeId === pid
                              ? { kind: "followPipeGroup" }
                              : prev.binding,
                        }));
                        pushToast({ title: `已将 ${app.name} 移出管道`, tone: "info" });
                      }}
                    />
                  </View>
                );
              })}

              {boundRules(id()).map((rule) => (
                <View class="rounded-[10px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] px-3 py-2 flex-row items-center justify-between gap-2">
                  <View
                    role="button"
                    onPress={() => openRuleDetail(rule.id, { pushBack: true })}
                    class="flex-row items-center gap-2 flex-1 min-w-0"
                  >
                    <Icon name="filter" size={14} color={dark() ? "#FF9F0A" : "#C96400"} />
                    <View class="min-w-0 flex-1">
                      <View class="flex-row items-center gap-1.5">
                        <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          规则 #{rule.priority}: {rule.name}
                        </Text>
                        <UiBadge label="规则绑定" tone="primary" />
                      </View>
                      <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#8E8E93] truncate">
                        {rule.expression}
                      </Text>
                    </View>
                  </View>
                  <UiButton
                    size="xs"
                    variant="ghost"
                    label="查看"
                    onPress={() => openRuleDetail(rule.id, { pushBack: true })}
                  />
                </View>
              ))}
            </View>
          )}
        </AppleCard>
      </Scroll>
    );
  }

  function PipesListView() {
    return renderListView();
  }

  return (
    <View class="relative flex-1 flex-col min-h-0 min-w-0">
      {selectedPipeId() !== null ? <PipeDetailView /> : <PipesListView />}

      {/* Centered Create Pipe Modal Dialog */}
      <UiDialog
        open={showCreateDialog()}
        onOpenChange={(open) => showCreateDialog.set(open)}
        title="新建管道"
      >
        <View class="flex-col gap-3.5">
          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              管道名称
            </Text>
            <UiInput
              value={draftName()}
              placeholder="例如: 会议保底限速 / 4G 弱网模拟"
              onChange={(v) => draftName.set(v)}
            />
          </View>

          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              初始模板
            </Text>
            <AppleSegmented<PipeTemplateKind>
              size="sm"
              value={draftTemplate()}
              options={[
                { value: "blank", label: "空白直通" },
                { value: "cap5m", label: "限速 5M/1M" },
                { value: "weak3g", label: "3G 弱网" },
                { value: "block", label: "完全拦截" },
              ]}
              onChange={(t) => draftTemplate.set(t)}
            />
          </View>

          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              多成员带宽聚合模式
            </Text>
            <AppleSegmented<GroupBandwidthMode>
              size="sm"
              value={draftMode()}
              options={[
                { value: "perMember", label: "成员独立模板" },
                { value: "shared", label: "全管道共享总带宽" },
              ]}
              onChange={(m) => draftMode.set(m)}
            />
          </View>

          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
              标识颜色
            </Text>
            <View class="flex-row items-center gap-2">
              {PIPE_COLOR_OPTIONS.map((c) => {
                const sel = () => draftColor() === c.value;
                return (
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={c.label}
                    onPress={() => draftColor.set(c.value)}
                    class={`w-[24px] h-[24px] rounded-full items-center justify-center ${
                      sel() ? "border-[1.5px] border-black/[0.28] dark:border-white/[0.55] p-[2px]" : ""
                    }`}
                  >
                    <View
                      class="w-[18px] h-[18px] rounded-full items-center justify-center"
                      style={{ backgroundColor: c.hex }}
                    >
                      {sel() && <View class="w-[6px] h-[6px] rounded-full bg-white" />}
                    </View>
                  </View>
                );
              })}
            </View>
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
              label="创建并配置"
              onPress={handleCreateSubmit}
            />
          </View>
        </View>
      </UiDialog>

      {/* Add Member Dialog */}
      <AddAppDialog
        open={showAddMemberDialog()}
        onOpenChange={(open) => showAddMemberDialog.set(open)}
        defaultPipeId={currentPipe()?.id ?? null}
        title={currentPipe() ? `添加应用到「${currentPipe()!.name}」` : "添加应用成员"}
        openDetailAfterAdd={false}
      />
    </View>
  );
}
