import { Clipboard, Scroll, Text, View, signal } from "nsh";
import {
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiDialog,
  UiNumberInput,
  UiSwitch,
  UiToolbarIconButton,
  isDark,
} from "../ui";
import {
  apiRunnerDelayMs,
  apiRunnerIterations,
  apiRunnerOpen,
  apiRunnerSelectedItemId,
  apiRunnerSelectedReqIds,
  apiRunnerSession,
  apiRunnerStopOnError,
  apiRunnerTargetFolderId,
  buildCollectionRunReport,
  cancelCollectionRun,
  listRunnerCandidateRequests,
  openRunnerItemInTab,
  startCollectionRun,
} from "../store/apiRunnerStore";
import { apiFolders } from "../store/apiStore";
import { pushToast } from "../store/miowireStore";

export function ApiCollectionRunnerDialog() {
  const dark = () => isDark();
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";
  const showSelector = signal(false);

  const candidates = () => listRunnerCandidateRequests(apiRunnerTargetFolderId());
  const session = () => apiRunnerSession();
  const targetFolderName = () => {
    const fid = apiRunnerTargetFolderId();
    if (!fid) return "全部接口集合";
    return apiFolders().find((f) => f.id === fid)?.name ?? "选定目录";
  };

  const selectedItem = () => {
    const s = session();
    if (!s || s.items.length === 0) return null;
    const id = apiRunnerSelectedItemId();
    return s.items.find((i) => i.itemId === id) ?? s.items[0] ?? null;
  };

  const totalElapsedMs = () => {
    const s = session();
    if (!s) return 0;
    const end = s.finishedAtMs ?? Date.now();
    return Math.max(0, end - s.startedAtMs);
  };

  const copyReport = async (format: "json" | "markdown") => {
    const s = session();
    if (!s) return;
    try {
      await Clipboard.writeText(buildCollectionRunReport(s, format));
      pushToast({
        title: format === "json" ? "已复制 JSON 测试报告" : "已复制 Markdown 测试报告",
        tone: "success",
      });
    } catch {
      pushToast({ title: "复制报告失败", tone: "warning" });
    }
  };

  return (
    <UiDialog
      open={apiRunnerOpen()}
      onOpenChange={(o) => {
        if (!o && session()?.running) cancelCollectionRun();
        apiRunnerOpen.set(o);
      }}
      title={`批量集合运行器 · ${targetFolderName()}`}
      widthClass="w-[940px] max-w-[96%]"
    >
      <View class="flex-col gap-3">
        {/* Controls Toolbar */}
        <View class={`p-2.5 rounded-[10px] border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03] flex-row items-center justify-between gap-2 flex-wrap`}>
          <View class="flex-row items-center gap-3 flex-wrap">
            <View class="flex-row items-center gap-1.5">
              <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                迭代次数
              </Text>
              <View class="w-[82px]">
                <UiNumberInput
                  min={1}
                  max={20}
                  step={1}
                  disabled={Boolean(session()?.running)}
                  value={apiRunnerIterations()}
                  accessibilityLabel="批量运行迭代次数"
                  onChange={(v) => apiRunnerIterations.set(v ?? 1)}
                />
              </View>
            </View>

            <View class="flex-row items-center gap-1.5">
              <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                间隔
              </Text>
              <View class="w-[100px]">
                <UiNumberInput
                  min={0}
                  max={5000}
                  step={50}
                  unit="ms"
                  disabled={Boolean(session()?.running)}
                  value={apiRunnerDelayMs()}
                  accessibilityLabel="请求间隔毫秒"
                  onChange={(v) => apiRunnerDelayMs.set(v ?? 0)}
                />
              </View>
            </View>

            <View class="flex-row items-center gap-1.5">
              <UiSwitch
                checked={apiRunnerStopOnError()}
                disabled={Boolean(session()?.running)}
                accessibilityLabel="遇错立即停止"
                onChange={(v) => apiRunnerStopOnError.set(v)}
              />
              <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D]">
                遇错停止
              </Text>
            </View>

            <UiButton
              size="xs"
              variant="secondary"
              label={`筛选接口 (${apiRunnerSelectedReqIds().length}/${candidates().length})`}
              onPress={() => showSelector.update((v) => !v)}
            />
          </View>

          <View class="flex-row items-center gap-1.5 shrink-0">
            {Boolean(session() && !session()!.running && session()!.items.length > 0) && (
              <>
                <UiButton
                  size="xs"
                  variant="ghost"
                  icon="copy"
                  label="Markdown"
                  onPress={() => void copyReport("markdown")}
                />
                <UiButton
                  size="xs"
                  variant="ghost"
                  icon="download"
                  label="JSON 报告"
                  onPress={() => void copyReport("json")}
                />
              </>
            )}

            {session()?.running ? (
              <UiButton
                size="sm"
                variant="destructive"
                icon="square"
                label="停止运行"
                onPress={cancelCollectionRun}
              />
            ) : (
              <UiButton
                size="sm"
                variant="primary"
                icon="play"
                disabled={candidates().length === 0 || apiRunnerSelectedReqIds().length === 0}
                label="开始批量运行"
                onPress={() => {
                  showSelector.set(false);
                  void startCollectionRun();
                }}
              />
            )}
          </View>
        </View>

        {/* Optional Candidate Request Picker */}
        {showSelector() && (
          <View class={`max-h-[150px] rounded-[9px] border ${borderCls} p-2 flex-col gap-1.5 bg-black/[0.015] dark:bg-white/[0.02]`}>
            <View class="flex-row items-center justify-between">
              <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">
                勾选要参与本次批量运行的接口（按目录顺序依次执行，自动传递变量与 Cookie）
              </Text>
              <View class="flex-row items-center gap-1">
                <UiButton
                  size="xs"
                  variant="ghost"
                  label="全选"
                  onPress={() => apiRunnerSelectedReqIds.set(candidates().map((r) => r.id))}
                />
                <UiButton
                  size="xs"
                  variant="ghost"
                  label="清空"
                  onPress={() => apiRunnerSelectedReqIds.set([])}
                />
              </View>
            </View>
            <Scroll class="flex-1 min-h-0" contentClass="flex-row flex-wrap gap-1.5">
              {candidates().map((req) => {
                const checked = () => apiRunnerSelectedReqIds().includes(req.id);
                return (
                  <UiButton
                    size="xs"
                    variant={checked() ? "tinted" : "secondary"}
                    icon={checked() ? "check" : undefined}
                    label={`${req.draft.method} ${req.draft.name}`}
                    onPress={() => {
                      const cur = apiRunnerSelectedReqIds();
                      apiRunnerSelectedReqIds.set(
                        checked() ? cur.filter((x) => x !== req.id) : [...cur, req.id],
                      );
                    }}
                  />
                );
              })}
            </Scroll>
          </View>
        )}

        {/* Live KPI Summary Bar */}
        {session() && (
          <View class="flex-row items-center gap-2 shrink-0 flex-wrap">
            <UiBadge
              tone={
                session()!.running
                  ? "primary"
                  : session()!.failedRequests > 0
                    ? "destructive"
                    : "success"
              }
              label={
                session()!.running
                  ? `执行中 ${session()!.completedCount}/${session()!.totalPlanned}`
                  : session()!.cancelled
                    ? `已中止 (${session()!.completedCount}/${session()!.totalPlanned})`
                    : `已完成 ${session()!.completedCount}/${session()!.totalPlanned}`
              }
            />
            <UiBadge tone="success" label={`接口通过 ${session()!.passedRequests}`} />
            {session()!.failedRequests > 0 && (
              <UiBadge tone="destructive" label={`接口失败 ${session()!.failedRequests}`} />
            )}
            <UiBadge
              tone={session()!.failedAssertions > 0 ? "warning" : "neutral"}
              label={`断言 ${session()!.passedAssertions} 通过 / ${session()!.failedAssertions} 失败`}
            />
            <Text class="text-[11px] text-[#8E8E93] ml-auto" style={TABULAR_NUMS_STYLE}>
              总耗时 {totalElapsedMs()} ms
            </Text>
          </View>
        )}

        {/* Main 2-Column Live Results Area */}
        <View class="h-[390px] flex-row gap-3 min-h-0">
          {!session() || session()!.items.length === 0 ? (
            <View class={`flex-1 rounded-[10px] border ${borderCls} items-center justify-center p-6 flex-col gap-2`}>
              <Icon name="play" size={22} color={dark() ? "#636366" : "#AEAEB2"} />
              <Text class="text-[12.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
                {candidates().length === 0
                  ? "当前目录暂无可运行的 HTTP/HTTPS Saved 接口"
                  : `已就绪 ${apiRunnerSelectedReqIds().length} 个接口 · 点击右上角「开始批量运行」`}
              </Text>
            </View>
          ) : (
            <>
              {/* Left: Sequential Item List */}
              <View class={`w-[320px] shrink-0 rounded-[10px] border ${borderCls} flex-col overflow-hidden`}>
                <Scroll class="flex-1 min-h-0" contentClass="p-1.5 flex-col gap-1">
                  {session()!.items.map((item) => {
                    const active = () => selectedItem()?.itemId === item.itemId;
                    const passA = item.assertions.filter((a) => a.passed).length;
                    const totalA = item.assertions.length;
                    return (
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`查看批量执行结果 ${item.name}`}
                        onPress={() => apiRunnerSelectedItemId.set(item.itemId)}
                        class={`px-2.5 py-2 rounded-[8px] flex-col gap-1 ${
                          active()
                            ? "bg-[#007AFF]/14 dark:bg-[#0A84FF]/22"
                            : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        }`}
                      >
                        <View class="flex-row items-center justify-between gap-1.5">
                          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                            <UiBadge
                              tone={item.ok ? "success" : "destructive"}
                              label={`#${item.iteration}.${item.orderIndex} ${item.method}`}
                            />
                            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                              {item.name}
                            </Text>
                          </View>
                          <Text
                            class="text-[10.5px] font-mono shrink-0 text-[#5C5C62] dark:text-[#AEAEB2]"
                            style={TABULAR_NUMS_STYLE}
                          >
                            {item.status || "ERR"} · {item.durationMs}ms
                          </Text>
                        </View>
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="text-[10.5px] font-mono text-[#8E8E93] truncate flex-1 min-w-0">
                            {item.url}
                          </Text>
                          {totalA > 0 && (
                            <Text class="text-[10px] font-medium text-[#5C5C62] dark:text-[#98989D] shrink-0">
                              断言 {passA}/{totalA}
                            </Text>
                          )}
                        </View>
                      </View>
                    );
                  })}
                </Scroll>
              </View>

              {/* Right: Detail Inspector */}
              <View class={`flex-1 min-w-0 rounded-[10px] border ${borderCls} flex-col overflow-hidden p-3`}>
                {(() => {
                  const cur = selectedItem();
                  if (!cur) return <View />;
                  return (
                    <Scroll class="flex-1 min-h-0" contentClass="flex-col gap-3">
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="flex-col gap-0.5 min-w-0 flex-1">
                          <View class="flex-row items-center gap-2">
                            <UiBadge
                              tone={cur.ok ? "success" : "destructive"}
                              label={cur.ok ? `PASS · ${cur.status}` : `FAIL · ${cur.status || "ERR"}`}
                            />
                            <Text class="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                              {cur.name}
                            </Text>
                          </View>
                          <Text class="text-[11px] font-mono text-[#8E8E93] truncate">
                            {cur.method} {cur.url}
                          </Text>
                        </View>
                        <UiToolbarIconButton
                          icon="send"
                          accessibilityLabel="在标签页中打开此接口"
                          tooltip="在调试标签页中打开"
                          onPress={() => openRunnerItemInTab(cur)}
                        />
                      </View>

                      {Boolean(cur.error) && (
                        <View class="px-2.5 py-2 rounded-[8px] bg-[#FF3B30]/10 border border-[#FF3B30]/25">
                          <Text class="text-[11.5px] text-[#FF3B30] dark:text-[#FF453A]">
                            {cur.error}
                          </Text>
                        </View>
                      )}

                      {cur.assertions.length > 0 && (
                        <View class="flex-col gap-1">
                          <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">
                            测试断言 ({cur.assertions.filter((a) => a.passed).length}/{cur.assertions.length})
                          </Text>
                          {cur.assertions.map((a) => (
                            <View
                              class={`px-2.5 py-1.5 rounded-[7px] border ${borderCls} flex-row items-center justify-between gap-2`}
                            >
                              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                                <Icon
                                  name={a.passed ? "check" : "x"}
                                  size={12}
                                  color={a.passed ? "#30D158" : "#FF453A"}
                                />
                                <Text class="text-[11.5px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                                  {a.name}
                                </Text>
                              </View>
                              {Boolean(a.error) && (
                                <Text class="text-[10.5px] text-[#FF3B30] dark:text-[#FF453A] truncate max-w-[260px]">
                                  {a.error}
                                </Text>
                              )}
                            </View>
                          ))}
                        </View>
                      )}

                      {cur.consoleLogs.length > 0 && (
                        <View class="flex-col gap-1">
                          <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">
                            控制台日志 ({cur.consoleLogs.length})
                          </Text>
                          <View class={`p-2 rounded-[8px] border ${borderCls} bg-black/[0.02] dark:bg-white/[0.02] flex-col gap-0.5`}>
                            {cur.consoleLogs.map((l) => (
                              <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#AEAEB2]">
                                [{l.level}] {l.message}
                              </Text>
                            ))}
                          </View>
                        </View>
                      )}

                      <View class="flex-col gap-1">
                        <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">
                          响应正文预览
                        </Text>
                        <View class={`p-2.5 rounded-[8px] border ${borderCls} bg-black/[0.02] dark:bg-white/[0.02]`}>
                          <Text class="text-[11px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA]">
                            {cur.responsePreview || "（无响应体）"}
                          </Text>
                        </View>
                      </View>
                    </Scroll>
                  );
                })()}
              </View>
            </>
          )}
        </View>
      </View>
    </UiDialog>
  );
}
