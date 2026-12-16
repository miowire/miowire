import { type Signal, type AnimatedValue } from "nsh";
import type { AnimatedNavIconKind, UiMenuItem } from "../../ui";
import type { TranslationKey } from "../../i18n";
import type { ApiHttpMethod } from "../../types/api";
import type { AppMode, NavTab } from "../../types/miowire";

export interface NavDef {
  id: NavTab;
  labelKey: TranslationKey;
  ariaZh: string;
  icon: AnimatedNavIconKind;
}

export type NavTriggerKey = NavTab | "captureFlows" | "captureMode" | "apiMode";

export const NAV_ITEMS: NavDef[] = [
  { id: "overview", labelKey: "navOverview", ariaZh: "概览", icon: "gauge" },
  { id: "pipes", labelKey: "navPipes", ariaZh: "管道", icon: "sliders" },
  { id: "apps", labelKey: "navApps", ariaZh: "应用", icon: "appWindow" },
  { id: "rules", labelKey: "navRules", ariaZh: "规则", icon: "filter" },
  { id: "connections", labelKey: "navConnections", ariaZh: "连接", icon: "activity" },
];

export const NAV_ITEM_HEIGHT = 35;
export const NAV_ITEM_GAP = 4;
export const NAV_STRIDE = NAV_ITEM_HEIGHT + NAV_ITEM_GAP;

export interface AppModeDef {
  id: AppMode;
  labelKey: TranslationKey;
  icon: AnimatedNavIconKind;
  shortcut: string;
}

export const APP_MODES: AppModeDef[] = [
  { id: "shaping", labelKey: "modeShapingFull", icon: "gauge", shortcut: "Ctrl+1" },
  { id: "capture", labelKey: "modeCaptureFull", icon: "layers", shortcut: "Ctrl+2" },
  { id: "api", labelKey: "modeApiFull", icon: "send", shortcut: "Ctrl+3" },
];

export function methodBadgeColor(method: ApiHttpMethod, dark: boolean): string {
  switch (method) {
    case "GET":
      return dark ? "#30D158" : "#248A3D";
    case "POST":
      return dark ? "#FF9F0A" : "#C96400";
    case "PUT":
    case "PATCH":
      return dark ? "#64D2FF" : "#007AFF";
    case "DELETE":
      return dark ? "#FF453A" : "#FF3B30";
    case "WS":
      return dark ? "#BF5AF2" : "#AF52DE";
    default:
      return dark ? "#AEAEB2" : "#515156";
  }
}

export function formatApiUrlPath(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "/";
  return trimmed.replace(/^https?:\/\/[^/?#]+/i, "").replace(/^wss?:\/\/[^/?#]+/i, "") || "/";
}

export interface SidebarSharedProps {
  pillY: AnimatedValue;
  navIconTriggers: Map<NavTriggerKey, Signal<number>>;
  bumpNavIcon: (key: NavTriggerKey) => void;
  toggleGlyphMotion: ReturnType<typeof import("nsh").createMotion>;
  togglePillMotion: ReturnType<typeof import("nsh").createMotion>;
  creatingFolder: Signal<boolean>;
  newFolderName: Signal<string>;
  submitNewFolder: () => void;
  hasNativeBackdrop: () => boolean;
  pillSurfaceCls: () => string;
  statusLabel: () => string;
  statusTone: () => "success" | "warning" | "muted";
  modeStatusTone: (id: AppMode) => "success" | "warning" | "muted";
  currentModeDef: () => AppModeDef;
  countdownLabel: () => string | null;
  navBadgeCount: (id: NavTab) => number | null;
  totalDownBps: () => number;
  totalUpBps: () => number;
  renderModeMenuItems: () => ReturnType<typeof UiMenuItem>;
}
