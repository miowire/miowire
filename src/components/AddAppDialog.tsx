import { Scroll, Text, View, effect, signal } from "nsh";
import {
  AppleSegmented,
  CircularIconButton,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiDialog,
  UiInput,
  UiSelect,
  UiSwitch,
  useAccentPalette,
} from "../ui";
import { formatPipeSummary } from "../store/ruleEngine";
import {
  addAppFromProcess,
  addCustomAppPath,
  apps,
  pickDirectoryPath,
  pickExecutablePath,
  pipes,
  processesLoading,
  refreshRunningProcesses,
  runningProcesses,
} from "../store/miopipeStore";
import type { RunningProcessOption } from "../types/miopipe";

type AddAppMode = "process" | "browse";

function formatDirPattern(dir: string, recursive: boolean): string {
  const trimmed = dir.replace(/[\\/]+$/, "");
  return recursive ? `${trimmed}\\**\\*.exe` : `${trimmed}\\*.exe`;
}

export function AddAppDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultPipeId?: string | null;
  title?: string;
  openDetailAfterAdd?: boolean;
}) {
  const accent = () => useAccentPalette();
  const mode = signal<AddAppMode>("process");
  const query = signal("");
  const selectedPipeId = signal<string>(props.defaultPipeId ?? "__custom__");
  const pathDraft = signal("");
  const pickedDir = signal<string | null>(null);
  const includeSubdirs = signal(true);

  let wasOpen = false;
  effect(() => {
    const isOpen = props.open;
    if (isOpen && !wasOpen) {
      selectedPipeId.set(props.defaultPipeId ?? "__custom__");
      query.set("");
      pathDraft.set("");
      pickedDir.set(null);
      includeSubdirs.set(true);
      void refreshRunningProcesses();
    }
    wasOpen = isOpen;
  });

  const targetPipeId = (): string | null => {
    const v = selectedPipeId();
    return v === "__custom__" ? null : v;
  };

  const filteredProcs = () => {
    const q = query().trim().toLowerCase();
    const list = runningProcesses();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.exePath.toLowerCase().includes(q) ||
        String(p.pid).includes(q),
    );
  };

  const isAlreadyAdded = (proc: RunningProcessOption) =>
    apps().some(
      (a) =>
        a.name.toLowerCase() === proc.name.toLowerCase() &&
        a.exePath.toLowerCase() === proc.exePath.toLowerCase(),
    );

  const handlePickExe = async () => {
    const file = await pickExecutablePath();
    if (file) {
      pickedDir.set(null);
      pathDraft.set(file);
    }
  };

  const handlePickDir = async () => {
    const dir = await pickDirectoryPath();
    if (dir) {
      pickedDir.set(dir);
      pathDraft.set(formatDirPattern(dir, includeSubdirs()));
    }
  };

  const handleToggleSubdirs = (checked: boolean) => {
    includeSubdirs.set(checked);
    const dir = pickedDir();
    if (dir) {
      pathDraft.set(formatDirPattern(dir, checked));
    } else {
      const cur = pathDraft().trim();
      if (/(\\\\?|\*)?\*\.exe$/i.test(cur)) {
        const base = cur.replace(/[\\/]+(?:\*\*[\\/]+)?\*\.exe$/i, "");
        if (base) pathDraft.set(formatDirPattern(base, checked));
      }
    }
  };

  const handleConfirmBrowse = () => {
    const raw = pathDraft().trim();
    if (!raw) return;
    const isWild = raw.includes("*") || raw.includes("?");
    addCustomAppPath(raw, isWild, targetPipeId(), {
      openDetail: props.openDetailAfterAdd !== false,
    });
    props.onOpenChange(false);
  };

  return (
    <UiDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.title ?? "添加应用控流目标"}
      widthClass="w-[640px] max-w-[94%]"
    >
      <View class="flex-col gap-3">
        <AppleSegmented<AddAppMode>
          size="sm"
          value={mode()}
          options={[
            { value: "process", label: "从运行中进程选择" },
            { value: "browse", label: "浏览本地文件 / 目录" },
          ]}
          onChange={(m) => mode.set(m)}
        />

        <View class="flex-row items-center gap-2.5">
          <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D] shrink-0">
            绑定管道
          </Text>
          <UiSelect
            searchable
            value={selectedPipeId()}
            items={[
              { value: "__custom__", title: "独立自定义（不绑定管道）" },
              ...pipes().map((g) => ({
                value: g.id,
                title: `${g.name} (${formatPipeSummary(g.pipe)})`,
              })),
            ]}
            accessibilityLabel="初始绑定管道"
            onChange={(val) => selectedPipeId.set(val)}
            class="flex-1 min-w-0"
          />
        </View>

        {mode() === "process" ? (
          <View class="flex-col gap-2.5">
            <View class="flex-row items-center gap-2">
              <UiInput
                value={query()}
                onChange={(v) => query.set(v)}
                placeholder="搜索进程名、完整路径或 PID…"
                icon="search"
                accessibilityLabel="搜索运行中进程"
                class="flex-1 min-w-0"
              />
              <View class="px-2.5 h-[30px] rounded-full bg-black/[0.05] dark:bg-white/[0.08] items-center justify-center shrink-0">
                <Text
                  class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  style={TABULAR_NUMS_STYLE}
                >
                  {filteredProcs().length} / {runningProcesses().length}
                </Text>
              </View>
              <CircularIconButton
                icon="rotateCcw"
                size="sm"
                accessibilityLabel="刷新进程列表"
                onPress={() => void refreshRunningProcesses()}
              />
            </View>

            <View class="rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] p-1.5 overflow-hidden">
              <Scroll class="h-[340px]" contentClass="flex-col gap-1.5 pb-1">
                {processesLoading() && runningProcesses().length === 0 ? (
                  <View class="py-16 items-center justify-center">
                    <Text class="text-[12.5px] text-[#5C5C62] dark:text-[#98989D]">
                      正在扫描本机运行中进程…
                    </Text>
                  </View>
                ) : filteredProcs().length === 0 ? (
                  <View class="py-14 px-6 items-center justify-center gap-1.5">
                    <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                      没有匹配的运行中进程
                    </Text>
                    <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] text-center">
                      请调整搜索关键词、点击右侧刷新，或切换到「浏览本地文件 / 目录」手动选择程序。
                    </Text>
                  </View>
                ) : (
                  filteredProcs().map((proc) => {
                    const added = () => isAlreadyAdded(proc);
                    return (
                      <View class="rounded-[9px] bg-white/90 dark:bg-[#2C2C30]/90 border border-black/[0.05] dark:border-white/[0.07] px-3 py-2 flex-row items-center justify-between gap-2.5 shrink-0">
                        <View class="min-w-0 flex-1 gap-0.5">
                          <View class="flex-row items-center gap-1.5 min-w-0 flex-wrap">
                            <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                              {proc.name}
                            </Text>
                            <UiBadge label={`PID ${proc.pid}`} tone="neutral" />
                            {proc.childCount > 0 && (
                              <UiBadge label={`+${proc.childCount} 实例`} tone="neutral" />
                            )}
                            {added() && <UiBadge label="已添加" tone="success" />}
                          </View>
                          <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] truncate">
                            {proc.hasFullPath === false
                              ? `受保护系统进程（按进程名 ${proc.name} 匹配）`
                              : proc.exePath}
                          </Text>
                        </View>
                        <UiButton
                          size="xs"
                          variant={added() ? "secondary" : "primary"}
                          label={added() ? "更新绑定" : "添加"}
                          onPress={() => {
                            addAppFromProcess(proc, targetPipeId(), {
                              openDetail: props.openDetailAfterAdd !== false,
                            });
                            props.onOpenChange(false);
                          }}
                        />
                      </View>
                    );
                  })
                )}
              </Scroll>
            </View>
          </View>
        ) : (
          <View class="flex-col gap-3">
            <View class="flex-row items-center gap-2.5">
              <UiButton
                size="md"
                variant="secondary"
                icon="file"
                label="选择程序文件 (.exe)"
                onPress={() => void handlePickExe()}
                class="flex-1"
              />
              <UiButton
                size="md"
                variant="secondary"
                icon="folder"
                label="选择本地目录"
                onPress={() => void handlePickDir()}
                class="flex-1"
              />
            </View>

            <View class="flex-col gap-1.5">
              <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                目标路径或通配符
              </Text>
              <UiInput
                value={pathDraft()}
                placeholder="例如: C:\Program Files\App\app.exe 或 D:\Games\**\*.exe"
                accessibilityLabel="程序路径或通配符"
                onChange={(v) => pathDraft.set(v)}
              />
            </View>

            {(pickedDir() !== null || pathDraft().includes("*")) && (
              <View class="rounded-[10px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] px-3 py-2 flex-row items-center justify-between gap-2">
                <View class="flex-1 min-w-0">
                  <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    包含子目录 (**\*.exe)
                  </Text>
                  <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] truncate">
                    开启后会递归匹配所选文件夹及全部子目录下的可执行程序
                  </Text>
                </View>
                <UiSwitch
                  checked={includeSubdirs()}
                  accessibilityLabel="包含子目录"
                  onChange={handleToggleSubdirs}
                />
              </View>
            )}

            <View
              class="rounded-[10px] px-3 py-2"
              style={{ backgroundColor: accent().softBg }}
            >
              <Text class="text-[11.5px] text-[#1D1D1F] dark:text-[#F5F5F7]">
                {pathDraft().trim()
                  ? pathDraft().includes("*") || pathDraft().includes("?")
                    ? `匹配方式：通配符规则 · ${pathDraft().trim()}`
                    : `匹配方式：精确程序路径 · ${pathDraft().trim()}`
                  : "请通过上方按钮浏览本机文件或文件夹，或直接输入带 * 的路径模板。"}
              </Text>
            </View>

            <View class="flex-row justify-end gap-2 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
              <UiButton
                size="sm"
                variant="secondary"
                label="取消"
                onPress={() => props.onOpenChange(false)}
              />
              <UiButton
                size="sm"
                variant="primary"
                label={props.openDetailAfterAdd === false ? "添加成员" : "添加并配置"}
                disabled={!pathDraft().trim()}
                onPress={handleConfirmBrowse}
              />
            </View>
          </View>
        )}
      </View>
    </UiDialog>
  );
}
