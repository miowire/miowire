import { Text, View, signal, type JSX } from "nsh";
import { apiMethodColor } from "../store/apiParsers";
import {
  activeApiTab,
  apiFolders,
  apiSavedRequests,
  apiSidebarSearch,
  countFolderRequestsRecursive,
  createApiFolder,
  createNewRequestInFolder,
  deleteApiFolder,
  deleteSavedApiRequest,
  duplicateSavedApiRequest,
  expandAncestorsOfFolder,
  isDescendantOrSelfFolder,
  moveApiTreeNode,
  openFolderScriptDialog,
  openSavedRequestInTab,
  renameApiFolder,
  renameSavedApiRequest,
  toggleApiFolderExpanded,
  type ApiTreeDragNode,
  type ApiTreeDropTarget,
} from "../store/apiStore";
import { activeTab, switchAppMode } from "../store/miowireStore";
import { openCollectionRunner } from "../store/apiRunnerStore";
import type { ApiCollectionFolder, ApiSavedRequest } from "../types/api";
import {
  Icon,
  TABULAR_NUMS_STYLE,
  UiContextMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiToolbarIconButton,
  UiTooltip,
  isDark,
  useAccentPalette,
} from "../ui";
import { GridCellInput } from "./ApiKvGrid";

type FlatTreeNode =
  | { kind: "folder"; key: string; depth: number; folder: ApiCollectionFolder; reqCount: number; expanded: boolean }
  | { kind: "creating"; key: string; depth: number; parentId: string | null }
  | { kind: "request"; key: string; depth: number; req: ApiSavedRequest };

interface RowRect {
  y: number;
  height: number;
}

interface DragIndicator {
  rowKey: string;
  position: "before" | "inside" | "after" | "root";
  depth: number;
}

export function ApiCollectionTree() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();

  const creatingUnderParentId = signal<string | null | undefined>(undefined);
  const newSubfolderName = signal("");
  const renamingTarget = signal<{ kind: "folder" | "request"; id: string } | null>(null);
  const renameDraftText = signal("");

  const draggingNode = signal<ApiTreeDragNode | null>(null);
  const dropIndicator = signal<DragIndicator | null>(null);

  const rowBounds = new Map<string, RowRect>();
  let grabCandidate: {
    node: ApiTreeDragNode;
    rowKey: string;
    startPageY: number;
    srcCenterY: number;
  } | null = null;
  let pendingDropTarget: ApiTreeDropTarget | null = null;

  const resetDrag = () => {
    grabCandidate = null;
    pendingDropTarget = null;
    draggingNode.set(null);
    dropIndicator.set(null);
  };

  const commitNewSubfolder = () => {
    const parentId = creatingUnderParentId();
    if (parentId === undefined) return;
    const name = newSubfolderName().trim();
    if (name) {
      createApiFolder(name, parentId);
    }
    newSubfolderName.set("");
    creatingUnderParentId.set(undefined);
  };

  const commitRename = () => {
    const target = renamingTarget();
    if (!target) return;
    const nextName = renameDraftText().trim();
    if (nextName) {
      if (target.kind === "folder") renameApiFolder(target.id, nextName);
      else renameSavedApiRequest(target.id, nextName);
    }
    renamingTarget.set(null);
    renameDraftText.set("");
  };

  const kw = () => apiSidebarSearch().trim().toLowerCase();

  const buildFlatTree = (): FlatTreeNode[] => {
    const folders = apiFolders();
    const reqs = apiSavedRequests();
    const query = kw();
    const folderMap = new Map(folders.map((f) => [f.id, f]));

    const reqMatches = (r: ApiSavedRequest) =>
      !query ||
      r.draft.name.toLowerCase().includes(query) ||
      r.draft.url.toLowerCase().includes(query) ||
      r.draft.method.toLowerCase().includes(query);

    const branchVisible = (folderId: string): boolean => {
      if (!query) return true;
      const fld = folderMap.get(folderId);
      if (fld && fld.name.toLowerCase().includes(query)) return true;
      if (reqs.some((r) => r.folderId === folderId && reqMatches(r))) return true;
      return folders.some((c) => c.parentId === folderId && branchVisible(c.id));
    };

    const nodes: FlatTreeNode[] = [];

    const visitFolder = (folder: ApiCollectionFolder, depth: number) => {
      if (!branchVisible(folder.id)) return;
      const expanded = query ? true : folder.expanded;
      const reqCount = countFolderRequestsRecursive(folder.id, folders, reqs);
      nodes.push({
        kind: "folder",
        key: `fld:${folder.id}`,
        depth,
        folder,
        reqCount,
        expanded,
      });

      if (creatingUnderParentId() === folder.id) {
        nodes.push({
          kind: "creating",
          key: `creating:${folder.id}`,
          depth: depth + 1,
          parentId: folder.id,
        });
      }

      if (!expanded) return;

      for (const child of folders) {
        if (child.parentId === folder.id) {
          visitFolder(child, depth + 1);
        }
      }
      for (const r of reqs) {
        if (r.folderId === folder.id && reqMatches(r)) {
          nodes.push({
            kind: "request",
            key: `req:${r.id}`,
            depth: depth + 1,
            req: r,
          });
        }
      }
    };

    for (const f of folders) {
      if (!f.parentId || !folderMap.has(f.parentId)) {
        visitFolder(f, 0);
      }
    }

    for (const r of reqs) {
      if ((!r.folderId || !folderMap.has(r.folderId)) && reqMatches(r)) {
        nodes.push({
          kind: "request",
          key: `req:${r.id}`,
          depth: 0,
          req: r,
        });
      }
    }

    return nodes;
  };

  const evaluateDropTarget = (curLocalY: number, flat: FlatTreeNode[], drag: ApiTreeDragNode) => {
    const rootRect = rowBounds.get("__root_drop__");
    if (rootRect && curLocalY >= rootRect.y - 4) {
      pendingDropTarget = { targetKind: "root" };
      dropIndicator.set({ rowKey: "__root_drop__", position: "root", depth: 0 });
      return;
    }

    let matched: FlatTreeNode | null = null;
    let matchedRect: RowRect | null = null;
    for (const item of flat) {
      if (item.kind === "creating") continue;
      const rect = rowBounds.get(item.key);
      if (!rect) continue;
      if (curLocalY >= rect.y && curLocalY <= rect.y + rect.height) {
        matched = item;
        matchedRect = rect;
        break;
      }
    }

    if (!matched || !matchedRect) {
      // Clamp before first row or after last row
      const validRows = flat.filter((x) => x.kind !== "creating");
      if (validRows.length > 0) {
        const first = validRows[0]!;
        const last = validRows[validRows.length - 1]!;
        const firstRect = rowBounds.get(first.key);
        const lastRect = rowBounds.get(last.key);
        if (firstRect && curLocalY < firstRect.y) {
          matched = first;
          matchedRect = firstRect;
        } else if (lastRect && curLocalY > lastRect.y + lastRect.height) {
          matched = last;
          matchedRect = lastRect;
        }
      }
    }

    if (!matched || !matchedRect) {
      pendingDropTarget = null;
      dropIndicator.set(null);
      return;
    }

    if (matched.kind === "folder") {
      const targetId = matched.folder.id;
      if (drag.kind === "folder" && isDescendantOrSelfFolder(targetId, drag.id)) {
        pendingDropTarget = null;
        dropIndicator.set(null);
        return;
      }
      const frac = Math.max(0, Math.min(1, (curLocalY - matchedRect.y) / Math.max(1, matchedRect.height)));
      const position: "before" | "inside" | "after" =
        frac < 0.24 ? "before" : frac > 0.76 ? "after" : "inside";
      pendingDropTarget = { targetKind: "folder", targetId, position };
      dropIndicator.set({ rowKey: matched.key, position, depth: matched.depth });
      return;
    }

    if (matched.kind === "request") {
      const targetId = matched.req.id;
      if (drag.kind === "request" && drag.id === targetId) {
        pendingDropTarget = null;
        dropIndicator.set(null);
        return;
      }
      if (
        drag.kind === "folder" &&
        matched.req.folderId &&
        isDescendantOrSelfFolder(matched.req.folderId, drag.id)
      ) {
        pendingDropTarget = null;
        dropIndicator.set(null);
        return;
      }
      const frac = Math.max(0, Math.min(1, (curLocalY - matchedRect.y) / Math.max(1, matchedRect.height)));
      const position: "before" | "after" = frac < 0.5 ? "before" : "after";
      pendingDropTarget = { targetKind: "request", targetId, position };
      dropIndicator.set({ rowKey: matched.key, position, depth: matched.depth });
    }
  };

  return (
    <>
      {() => {
        const flat = buildFlatTree();
        if (flat.length === 0) {
          return (
            <View class="px-2.5 py-2.5 rounded-[9px] bg-black/[0.025] dark:bg-white/[0.035] border border-black/[0.04] dark:border-white/[0.05]">
              <Text class="text-[11px] leading-[16px] text-[#5C5C62] dark:text-[#98989D]">
                暂无匹配的保存接口，点击右上角 + 或导入 cURL / OpenAPI。
              </Text>
            </View>
          );
        }

        const activeSavedId = activeApiTab().savedId;

        return (
          <View
            class="flex-col gap-0.5 relative"
            onMoveShouldSetResponderCapture={(_e, g) =>
              Boolean(grabCandidate && !kw() && !renamingTarget() && Math.abs(g.dy) >= 5)
            }
            onResponderGrant={() => {
              if (grabCandidate) {
                draggingNode.set(grabCandidate.node);
              }
              return true;
            }}
            onResponderMove={(e) => {
              const drag = draggingNode();
              if (!drag || !grabCandidate) return;
              const curLocalY = grabCandidate.srcCenterY + (e.pageY - grabCandidate.startPageY);
              evaluateDropTarget(curLocalY, flat, drag);
            }}
            onResponderRelease={() => {
              const drag = draggingNode();
              if (drag && pendingDropTarget) {
                moveApiTreeNode(drag, pendingDropTarget);
              }
              resetDrag();
            }}
            onResponderTerminate={resetDrag}
          >
            {flat.map((item): JSX.Element => {
              if (item.kind === "creating") {
                return (
                  <View
                    style={{ paddingLeft: 6 + item.depth * 13 }}
                    class="h-[28px] pr-1 flex-row items-center gap-1"
                  >
                    <Icon name="folder" size={12} color={accent().icon} />
                    <GridCellInput
                      value={newSubfolderName()}
                      placeholder="输入子目录名…"
                      accessibilityLabel="新子目录名称输入框"
                      onChange={(v) => newSubfolderName.set(v)}
                    />
                    <UiToolbarIconButton
                      icon="check"
                      tone="accent"
                      accessibilityLabel="确认新建子目录"
                      tooltip="创建"
                      onPress={commitNewSubfolder}
                    />
                    <UiToolbarIconButton
                      icon="x"
                      accessibilityLabel="取消新建子目录"
                      tooltip="取消"
                      onPress={() => {
                        newSubfolderName.set("");
                        creatingUnderParentId.set(undefined);
                      }}
                    />
                  </View>
                );
              }

              const ind = () => dropIndicator();
              const isDropBefore = () => ind()?.rowKey === item.key && ind()?.position === "before";
              const isDropAfter = () => ind()?.rowKey === item.key && ind()?.position === "after";
              const isDropInside = () => ind()?.rowKey === item.key && ind()?.position === "inside";

              if (item.kind === "folder") {
                const f = item.folder;
                const isDraggingSelf = () =>
                  draggingNode()?.kind === "folder" && draggingNode()?.id === f.id;
                const isRenaming = () =>
                  renamingTarget()?.kind === "folder" && renamingTarget()?.id === f.id;

                return (
                  <View
                    onLayout={({ bounds }) => {
                      rowBounds.set(item.key, { y: bounds.origin.y, height: bounds.size.height });
                    }}
                    onTouchStart={(e) => {
                      const rect = rowBounds.get(item.key);
                      if (!rect) return;
                      grabCandidate = {
                        node: { kind: "folder", id: f.id },
                        rowKey: item.key,
                        startPageY: e.pageY,
                        srcCenterY: rect.y + rect.height / 2,
                      };
                    }}
                    class={`relative ${isDraggingSelf() ? "opacity-45" : ""}`}
                  >
                    {isDropBefore() && (
                      <View
                        class="h-[2px] right-1 top-0 absolute rounded-full bg-[#007AFF] dark:bg-[#0A84FF]"
                        style={{ left: 6 + item.depth * 13 }}
                      />
                    )}
                    <UiContextMenu
                      trigger={
                        <View
                          style={{ paddingLeft: 6 + item.depth * 13 }}
                          class={`group h-[27px] pr-1.5 rounded-[7px] flex-row items-center justify-between gap-1 ${
                            isDropInside()
                              ? "bg-[#007AFF]/15 dark:bg-[#0A84FF]/24 border border-[#007AFF] dark:border-[#0A84FF]"
                              : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                          }`}
                        >
                          {isRenaming() ? (
                            <View class="flex-1 min-w-0 flex-row items-center gap-1">
                              <Icon name="folder" size={12} color={accent().icon} />
                              <GridCellInput
                                value={renameDraftText()}
                                placeholder="目录名称"
                                accessibilityLabel="重命名名称输入框"
                                onChange={(v) => renameDraftText.set(v)}
                              />
                              <UiToolbarIconButton
                                icon="check"
                                tone="accent"
                                tooltip="确认重命名"
                                accessibilityLabel="确认重命名"
                                onPress={commitRename}
                              />
                              <UiToolbarIconButton
                                icon="x"
                                tooltip="取消重命名"
                                accessibilityLabel="取消重命名"
                                onPress={() => renamingTarget.set(null)}
                              />
                            </View>
                          ) : (
                            <>
                              <View
                                role="button"
                                accessible
                                accessibilityLabel={`折叠或展开目录 ${f.name}`}
                                onPress={() => toggleApiFolderExpanded(f.id)}
                                class="flex-row items-center gap-1 min-w-0 flex-1"
                              >
                                <Icon
                                  name={item.expanded ? "chevronDown" : "chevronRight"}
                                  size={11}
                                  color={dark() ? "#98989D" : "#5C5C62"}
                                />
                                <Icon name="folder" size={12.5} color={accent().icon} />
                                <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                                  {f.name}
                                </Text>
                              </View>
                              <View class="flex-row items-center gap-0.5 shrink-0">
                                <View
                                  role="button"
                                  accessible
                                  accessibilityLabel={`在 ${f.name} 下新建子目录`}
                                  tooltip={<UiTooltip text="新建子目录" placement="top" />}
                                  onPress={() => {
                                    if (!f.expanded) toggleApiFolderExpanded(f.id);
                                    newSubfolderName.set("");
                                    creatingUnderParentId.set(f.id);
                                  }}
                                  class="w-[18px] h-[18px] rounded-[4px] items-center justify-center opacity-0 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.12]"
                                >
                                  <Icon name="plus" size={10} color={dark() ? "#98989D" : "#5C5C62"} />
                                </View>
                                {Boolean(f.preScript?.trim() || f.postScript?.trim()) && (
                                  <Text class="text-[9.5px] font-mono font-bold text-[#007AFF] dark:text-[#64D2FF] px-0.5">
                                    fx
                                  </Text>
                                )}
                                <Text class="text-[10px] text-[#8E8E93] px-0.5" style={TABULAR_NUMS_STYLE}>
                                  {item.reqCount}
                                </Text>
                                <View
                                  role="button"
                                  accessible
                                  accessibilityLabel={`删除目录 ${f.name}`}
                                  onPress={() => deleteApiFolder(f.id)}
                                  class="w-[18px] h-[18px] rounded-[4px] items-center justify-center opacity-0 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.12]"
                                >
                                  <Icon name="trash" size={10} color={dark() ? "#98989D" : "#5C5C62"} />
                                </View>
                              </View>
                            </>
                          )}
                        </View>
                      }
                    >
                      <UiMenuItem
                        label="新建子目录"
                        icon="folder"
                        onSelect={() => {
                          if (!f.expanded) toggleApiFolderExpanded(f.id);
                          newSubfolderName.set("");
                          creatingUnderParentId.set(f.id);
                        }}
                      />
                      <UiMenuItem
                        label="在此新建接口"
                        icon="plus"
                        onSelect={() => {
                          createNewRequestInFolder(f.id, "GET");
                          if (activeTab() === "settings") switchAppMode("api");
                        }}
                      />
                      <UiMenuItem
                        label="批量运行此目录…"
                        icon="play"
                        onSelect={() => openCollectionRunner(f.id)}
                      />
                      <UiMenuItem
                        label="目录公共脚本…"
                        icon="code"
                        onSelect={() => openFolderScriptDialog(f.id, "pre")}
                      />
                      <UiMenuItem
                        label="重命名"
                        icon="edit"
                        onSelect={() => {
                          renameDraftText.set(f.name);
                          renamingTarget.set({ kind: "folder", id: f.id });
                        }}
                      />
                      <UiMenuItem
                        label={item.expanded ? "折叠目录" : "展开目录"}
                        icon="chevronDown"
                        onSelect={() => toggleApiFolderExpanded(f.id)}
                      />
                      {f.parentId !== null && (
                        <UiMenuItem
                          label="移至顶层根目录"
                          icon="arrowUp"
                          onSelect={() => moveApiTreeNode({ kind: "folder", id: f.id }, { targetKind: "root" })}
                        />
                      )}
                      <UiMenuSeparator />
                      <UiMenuItem
                        label="删除目录及子内容"
                        icon="trash"
                        destructive
                        onSelect={() => deleteApiFolder(f.id)}
                      />
                    </UiContextMenu>
                    {isDropAfter() && (
                      <View
                        class="h-[2px] right-1 bottom-0 absolute rounded-full bg-[#007AFF] dark:bg-[#0A84FF]"
                        style={{ left: 6 + item.depth * 13 }}
                      />
                    )}
                  </View>
                );
              }

              // Request leaf row
              const req = item.req;
              const isOpen = activeSavedId === req.id && activeTab() !== "settings";
              const isDraggingSelf = () =>
                draggingNode()?.kind === "request" && draggingNode()?.id === req.id;
              const isRenaming = () =>
                renamingTarget()?.kind === "request" && renamingTarget()?.id === req.id;

              return (
                <View
                  onLayout={({ bounds }) => {
                    rowBounds.set(item.key, { y: bounds.origin.y, height: bounds.size.height });
                  }}
                  onTouchStart={(e) => {
                    const rect = rowBounds.get(item.key);
                    if (!rect) return;
                    grabCandidate = {
                      node: { kind: "request", id: req.id },
                      rowKey: item.key,
                      startPageY: e.pageY,
                      srcCenterY: rect.y + rect.height / 2,
                    };
                  }}
                  class={`relative ${isDraggingSelf() ? "opacity-45" : ""}`}
                >
                  {isDropBefore() && (
                    <View
                      class="h-[2px] right-1 top-0 absolute rounded-full bg-[#007AFF] dark:bg-[#0A84FF]"
                      style={{ left: 6 + item.depth * 13 }}
                    />
                  )}
                  <UiContextMenu
                    trigger={
                      <View
                        style={{ paddingLeft: 6 + item.depth * 13 }}
                        class={`group h-[28px] pr-1.5 rounded-[7px] flex-row items-center justify-between gap-1 ${
                          isOpen
                            ? "bg-black/[0.08] dark:bg-white/[0.13]"
                            : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        }`}
                      >
                        {isRenaming() ? (
                          <View class="flex-1 min-w-0 flex-row items-center gap-1">
                            <GridCellInput
                              value={renameDraftText()}
                              placeholder="接口名称"
                              accessibilityLabel="重命名名称输入框"
                              onChange={(v) => renameDraftText.set(v)}
                            />
                            <UiToolbarIconButton
                              icon="check"
                              tone="accent"
                              tooltip="确认重命名"
                              accessibilityLabel="确认重命名"
                              onPress={commitRename}
                            />
                            <UiToolbarIconButton
                              icon="x"
                              tooltip="取消重命名"
                              accessibilityLabel="取消重命名"
                              onPress={() => renamingTarget.set(null)}
                            />
                          </View>
                        ) : (
                          <>
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={`打开接口 ${req.draft.name}`}
                              onPress={() => {
                                if (req.folderId) expandAncestorsOfFolder(req.folderId);
                                openSavedRequestInTab(req.id);
                                if (activeTab() === "settings") switchAppMode("api");
                              }}
                              class="flex-1 min-w-0 flex-row items-center gap-1.5"
                            >
                              <Text
                                class="w-[34px] text-[9.5px] font-bold tracking-tight shrink-0"
                                style={{ color: apiMethodColor(req.draft.method, dark()) }}
                              >
                                {req.draft.method}
                              </Text>
                              <Text
                                class={`text-[11.5px] truncate flex-1 min-w-0 ${
                                  isOpen
                                    ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                                    : "text-[#1D1D1F] dark:text-[#E5E5EA]"
                                }`}
                              >
                                {req.draft.name}
                              </Text>
                            </View>
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={`删除接口 ${req.draft.name}`}
                              onPress={() => deleteSavedApiRequest(req.id)}
                              class="w-[18px] h-[18px] rounded-[4px] items-center justify-center opacity-0 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.12] shrink-0"
                            >
                              <Icon name="trash" size={10} color={dark() ? "#98989D" : "#5C5C62"} />
                            </View>
                          </>
                        )}
                      </View>
                    }
                  >
                    <UiMenuItem
                      label="打开标签"
                      icon="send"
                      onSelect={() => {
                        if (req.folderId) expandAncestorsOfFolder(req.folderId);
                        openSavedRequestInTab(req.id);
                        if (activeTab() === "settings") switchAppMode("api");
                      }}
                    />
                    <UiMenuItem
                      label="重命名"
                      icon="edit"
                      onSelect={() => {
                        renameDraftText.set(req.draft.name);
                        renamingTarget.set({ kind: "request", id: req.id });
                      }}
                    />
                    <UiMenuItem
                      label="创建副本"
                      icon="copy"
                      onSelect={() => duplicateSavedApiRequest(req.id)}
                    />
                    {req.folderId !== null && (
                      <UiMenuItem
                        label="移至顶层根目录"
                        icon="arrowUp"
                        onSelect={() => moveApiTreeNode({ kind: "request", id: req.id }, { targetKind: "root" })}
                      />
                    )}
                    <UiMenuSeparator />
                    <UiMenuItem
                      label="删除接口"
                      icon="trash"
                      destructive
                      onSelect={() => deleteSavedApiRequest(req.id)}
                    />
                  </UiContextMenu>
                  {isDropAfter() && (
                    <View
                      class="h-[2px] right-1 bottom-0 absolute rounded-full bg-[#007AFF] dark:bg-[#0A84FF]"
                      style={{ left: 6 + item.depth * 13 }}
                    />
                  )}
                </View>
              );
            })}

            {draggingNode() && (
              <View
                onLayout={({ bounds }) => {
                  rowBounds.set("__root_drop__", { y: bounds.origin.y, height: bounds.size.height });
                }}
                class={`mt-1 h-[28px] rounded-[6px] border border-dashed items-center justify-center ${
                  dropIndicator()?.rowKey === "__root_drop__"
                    ? "bg-[#007AFF]/15 dark:bg-[#0A84FF]/22 border-[#007AFF] dark:border-[#0A84FF]"
                    : "border-black/[0.14] dark:border-white/[0.16] bg-black/[0.02] dark:bg-white/[0.025]"
                }`}
              >
                <Text class="text-[10.5px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">
                  拖放到此处移至顶层根目录
                </Text>
              </View>
            )}
          </View>
        );
      }}
    </>
  );
}
