import { Scroll, Text, View, computed, signal } from "nsh";
import {
  AppleCard,
  AppleSegmented,
  CircularIconButton,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiEmpty,
  UiInput,
  UiSelect,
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
  resolveBindingPipe,
} from "../store/ruleEngine";
import {
  apps,
  createPipeGroup,
  deleteAppRule,
  getAppRuntime,
  openPipeDetail,
  pipes,
  searchQuery,
  selectedAppId,
  updateAppRule,
} from "../store/miopipeStore";
import { t } from "../i18n";
import type { ChildBucketMode } from "../types/miopipe";

type AppFilter = "all" | "running" | "shaped" | "blocked";

export function AppsPage() {
  const filter = signal<AppFilter>("all");
  const localSearch = signal("");
  const showTree = signal(true);
  const showAddDialog = signal(false);

  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const filteredApps = computed(() => {
    const q = (localSearch() || searchQuery()).trim().toLowerCase();
    const pipeList = pipes();
    return apps().filter((app) => {
      if (q && !app.name.toLowerCase().includes(q) && !app.exePath.toLowerCase().includes(q)) {
        return false;
      }
      if (filter() === "running") return getAppRuntime(app).running;
      if (filter() === "all") return true;
      const group = app.pipeGroupId ? pipeList.find((g) => g.id === app.pipeGroupId) ?? null : null;
      const resolved = resolveBindingPipe(app.binding, pipeList, group);
      if (filter() === "blocked") return app.enabled && resolved.pipe?.action === "block";
      if (filter() === "shaped") return app.enabled && resolved.pipe !== null;
      return true;
    });
  });

  const currentApp = computed(() => {
    const id = selectedAppId();
    return id ? apps().find((a) => a.id === id) ?? null : null;
  });

  const assignedGroup = computed(() => {
    const app = currentApp();
    if (!app) return null;
    const targetId =
      app.pipeGroupId ?? (app.binding.kind === "pipeRef" ? app.binding.pipeId : null);
    if (!targetId) return null;
    return pipes().find((g) => g.id === targetId) ?? null;
  });

  const openAddModal = () => {
    showAddDialog.set(true);
  };

  const renderListView = () => (
    <View class="flex-1 flex-col min-h-0 min-w-0 p-3.5 gap-3">
      <View class="flex-row items-center justify-between gap-2.5 shrink-0 flex-wrap">
        <UiInput
          value={localSearch()}
          onChange={(v) => localSearch.set(v)}
          placeholder={t("appsSearchPlaceholder")}
          icon="search"
          class="flex-1 min-w-[160px]"
        />

        <View class="flex-row items-center gap-2.5 shrink-0">
          <AppleSegmented<AppFilter>
            size="sm"
            class="w-[244px]"
            value={filter()}
            options={[
              { value: "all", label: t("appsFilterAll") },
              { value: "running", label: t("appsFilterRunning") },
              { value: "shaped", label: t("appsFilterShaped") },
              { value: "blocked", label: t("appsFilterBlocked") },
            ]}
            onChange={(v) => filter.set(v)}
          />

          <UiButton
            size="sm"
            variant="primary"
            icon="plus"
            label={t("appsAddBtn")}
            onPress={openAddModal}
          />
        </View>
      </View>

      <Scroll class="flex-1 min-h-0" contentClass="flex-col gap-2.5 pb-6">
        {filteredApps().length === 0 ? (
          <UiEmpty
            icon="appWindow"
            title={t("appsEmptyTitle")}
            description={t("appsEmptyDesc")}
            actionLabel={t("appsAddBtn")}
            onAction={openAddModal}
          />
        ) : (
          filteredApps().map((app) => {
            const rt = () => getAppRuntime(app);
            const group = app.pipeGroupId ? pipes().find((g) => g.id === app.pipeGroupId) ?? null : null;
            const resolved = resolveBindingPipe(app.binding, pipes(), group);
            const overridesGroup =
              app.pipeGroupId !== null && app.binding.kind !== "followPipeGroup";

            return (
              <AppleCard>
                <View class="flex-row items-center justify-between gap-3">
                  <View
                    testID={`app-row-${app.id}`}
                    role="button"
                    onPress={() => selectedAppId.set(app.id)}
                    class="flex-row items-center gap-3 flex-1 min-w-0 py-0.5 rounded-[9px] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] px-1 -mx-1 transition-colors duration-150"
                  >
                    <View
                      class="w-9 h-9 rounded-[10px] items-center justify-center shrink-0"
                      style={
                        rt().running
                          ? { backgroundColor: accent().softBg }
                          : { backgroundColor: dark() ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.05)" }
                      }
                    >
                      <Icon
                        name="appWindow"
                        size={16}
                        color={rt().running ? accent().icon : dark() ? "#98989D" : "#515156"}
                      />
                    </View>

                    <View class="flex-1 min-w-0 gap-0.5">
                      <View class="flex-row items-center gap-1.5 min-w-0">
                        <Text class="text-[13.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {app.name}
                        </Text>
                        {app.isWildcard && <UiBadge label="通配符" tone="neutral" />}
                        {overridesGroup && <UiBadge label="自身优先" tone="primary" />}
                        {!overridesGroup && group && (
                          <UiBadge label={`管道: ${group.name}`} tone="neutral" />
                        )}
                        {app.includeChildren && rt().childTree.length > 0 && (
                          <UiBadge label={`+${rt().childTree.length} 子进程`} tone="neutral" />
                        )}
                      </View>
                      <Text
                        class="text-[11.5px] text-[#5C5C62] dark:text-[#8E8E93] truncate"
                        style={TABULAR_NUMS_STYLE}
                      >
                        {rt().running ? `PID ${rt().mainPid}` : "离线"}
                        {" · "}
                        {app.enabled && resolved.pipe ? formatPipeSummary(resolved.pipe) : "直通放行"}
                      </Text>
                    </View>

                    <Text
                      class="text-[11.5px] font-medium text-[#515156] dark:text-[#AEAEB2] shrink-0"
                      style={TABULAR_NUMS_STYLE}
                    >
                      ↓{formatSpeed(rt().liveDownBps)} · ↑{formatSpeed(rt().liveUpBps)}
                    </Text>
                    <Icon name="chevronRight" size={14} color={dark() ? "#636366" : "#AEAEB2"} />
                  </View>

                  <View class="flex-row items-center gap-2 shrink-0">
                    <UiSwitch
                      checked={app.enabled}
                      accessibilityLabel={`启用 ${app.name}`}
                      onChange={(checked) =>
                        updateAppRule(app.id, (prev) => ({ ...prev, enabled: checked }))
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

  function AppDetailView() {
    const app = () => currentApp();
    const rt = () => {
      const a = app();
      return a ? getAppRuntime(a) : null;
    };
    const id = () => app()?.id ?? "";
    const linkedPipe = () => assignedGroup();
    const isCustomMode = () => {
      const a = app();
      if (!a) return false;
      return a.binding.kind === "custom" || linkedPipe() === null;
    };
    const currentEffectivePipe = () => {
      const a = app();
      if (!a) return defaultDirectionalPipe();
      return resolveBindingPipe(a.binding, pipes(), linkedPipe()).pipe ?? defaultDirectionalPipe();
    };

    return (
      <Scroll testID="app-detail-scroll" class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3 pb-8">
        {/* Card 1: App Summary & Child Process Tree */}
        <AppleCard
          title={app()?.name ?? ""}
          subtitle={app()?.exePath ?? ""}
          icon="appWindow"
          iconColor={rt()?.running ? accent().icon : dark() ? "#98989D" : "#515156"}
          right={
            <View class="flex-row items-center gap-2">
              <UiBadge
                label={rt()?.running ? `运行中 · PID ${rt()?.mainPid}` : "离线"}
                tone={rt()?.running ? "success" : "neutral"}
              />
              <UiSwitch
                checked={app()?.enabled ?? false}
                accessibilityLabel={`总开关 ${app()?.name ?? ""}`}
                onChange={(checked) => {
                  const aid = id();
                  if (aid) updateAppRule(aid, (prev) => ({ ...prev, enabled: checked }));
                }}
              />
              <CircularIconButton
                icon="trash"
                size="sm"
                variant="destructive"
                accessibilityLabel="移除应用"
                onPress={async () => {
                  const cur = app();
                  if (!cur) return;
                  const ok = await confirmDestructiveAction({
                    title: `移除应用“${cur.name}”？`,
                    description: "移除后将不再针对此应用单独控流。",
                    confirmLabel: "移除",
                  });
                  if (ok) deleteAppRule(cur.id);
                }}
              />
            </View>
          }
        >
          <View class="flex-col gap-3">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <Icon name="gitBranch" size={14} color={accent().icon} />
                <View class="min-w-0 flex-1">
                  <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                    包含子进程（进程树继承）
                  </Text>
                  <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
                    自动追踪该应用拉起的全部子/孙进程
                  </Text>
                </View>
              </View>
              <UiSwitch
                checked={app()?.includeChildren ?? false}
                accessibilityLabel="包含子进程"
                onChange={(checked) => {
                  const aid = id();
                  if (aid) {
                    updateAppRule(aid, (prev) => ({
                      ...prev,
                      includeChildren: checked,
                    }));
                  }
                }}
              />
            </View>

            {app()?.includeChildren && (
              <>
                <AppleSegmented<ChildBucketMode>
                  size="sm"
                  value={app()?.childBucketMode ?? "sharedWithParent"}
                  options={[
                    { value: "sharedWithParent", label: "共享主应用限速桶" },
                    { value: "perProcess", label: "子进程各自独立限速" },
                  ]}
                  onChange={(mode) => {
                    const aid = id();
                    if (aid) {
                      updateAppRule(aid, (prev) => ({
                        ...prev,
                        childBucketMode: mode,
                      }));
                    }
                  }}
                />

                {(rt()?.childTree.length ?? 0) > 0 && (
                  <View class="rounded-[10px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] overflow-hidden">
                    <View
                      role="button"
                      onPress={() => showTree.update((v) => !v)}
                      class="px-3 py-2 flex-row items-center justify-between hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                    >
                      <View class="flex-row items-center gap-1.5">
                        <Icon
                          name={showTree() ? "chevronDown" : "chevronRight"}
                          size={12}
                          color={dark() ? "#98989D" : "#5C5C62"}
                        />
                        <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                          活跃子进程树 ({rt()?.childTree.length ?? 0})
                        </Text>
                      </View>
                      <Text
                        class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93]"
                        style={TABULAR_NUMS_STYLE}
                      >
                        主 PID {rt()?.mainPid}
                      </Text>
                    </View>
                    {showTree() && (
                      <View class="px-3 pb-2.5 pt-1.5 flex-col gap-1.5 border-t border-black/[0.05] dark:border-white/[0.06]">
                        {(rt()?.childTree ?? []).map((child) => (
                          <View class="flex-row items-center justify-between gap-2 pl-2">
                            <Text class="text-[12px] text-[#1D1D1F] dark:text-[#E5E5EA] truncate flex-1">
                              {child.name} (PID {child.pid})
                            </Text>
                            <Text
                              class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] shrink-0"
                              style={TABULAR_NUMS_STYLE}
                            >
                              ↓{formatSpeed(child.liveDownBps)} · ↑{formatSpeed(child.liveUpBps)}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                )}
              </>
            )}
          </View>
        </AppleCard>

        {/* Card 2: Unified Bound Pipe / Jump or Custom Parameters */}
        <AppleCard
          title="控流策略"
          subtitle="绑定管道将实时联动其限速与弱网参数，点击可跳转编辑；也可切换为独立自定义"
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
                  const cur = app();
                  if (!cur) return;
                  const created = createPipeGroup(
                    cloneDirectionalPipe(currentEffectivePipe()),
                    `${cur.name} 专属管道`,
                  );
                  updateAppRule(cur.id, (prev) => ({
                    ...prev,
                    pipeGroupId: created.id,
                    binding: { kind: "followPipeGroup" },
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
                  const aid = id();
                  if (!aid) return;
                  if (val === "__custom__") {
                    const seed = cloneDirectionalPipe(currentEffectivePipe());
                    updateAppRule(aid, (prev) => ({
                      ...prev,
                      pipeGroupId: null,
                      binding: { kind: "custom", pipe: seed },
                    }));
                  } else {
                    updateAppRule(aid, (prev) => ({
                      ...prev,
                      pipeGroupId: val,
                      binding: { kind: "followPipeGroup" },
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
                    label="单应用独立覆写"
                    onPress={() => {
                      const aid = id();
                      const targetPipe = linkedPipe();
                      if (aid && targetPipe) {
                        updateAppRule(aid, (prev) => ({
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
              <>
                {linkedPipe() !== null && (
                  <View
                    class="rounded-[10px] px-3 py-2 flex-row items-center justify-between gap-2 flex-wrap"
                    style={{ backgroundColor: accent().softBg }}
                  >
                    <Text class="text-[11.5px] text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 min-w-[180px]">
                      单应用独立覆写优先于绑定管道「{linkedPipe()!.name}」
                      {linkedPipe()!.bandwidthMode === "shared"
                        ? "（仍受该管道共享总上限约束）"
                        : ""}
                    </Text>
                    <View class="flex-row items-center gap-1.5 shrink-0">
                      <UiButton
                        size="xs"
                        variant="ghost"
                        label="前往编辑管道"
                        onPress={() => {
                          const targetPipe = linkedPipe();
                          if (targetPipe) openPipeDetail(targetPipe.id, { pushBack: true });
                        }}
                      />
                      <UiButton
                        size="xs"
                        variant="secondary"
                        label="恢复跟随管道"
                        onPress={() => {
                          const aid = id();
                          if (aid) {
                            updateAppRule(aid, (prev) => ({
                              ...prev,
                              binding: { kind: "followPipeGroup" },
                            }));
                          }
                        }}
                      />
                    </View>
                  </View>
                )}

                <PipelineEditor
                  pipe={currentEffectivePipe()}
                  onChangePipe={(nextPipe) => {
                    const aid = id();
                    if (aid) {
                      updateAppRule(aid, (prev) => ({
                        ...prev,
                        binding: { kind: "custom", pipe: nextPipe },
                      }));
                    }
                  }}
                />
              </>
            )}
          </View>
        </AppleCard>
      </Scroll>
    );
  }

  function AppsListView() {
    return renderListView();
  }

  return (
    <View class="relative flex-1 flex-col min-h-0 min-w-0">
      {selectedAppId() !== null ? <AppDetailView /> : <AppsListView />}

      <AddAppDialog
        open={showAddDialog()}
        onOpenChange={(open) => showAddDialog.set(open)}
        openDetailAfterAdd
      />
    </View>
  );
}
