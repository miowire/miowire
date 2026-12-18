import {
  Canvas,
  Scroll,
  Text,
  View,
  computed,
  createAnimatedValue,
  createMotion,
  effect,
  linkedSignal,
  reduceMotion,
  signal,
  type ViewStyle,
} from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import {
  AlertDialog,
  Checkbox,
  ContextMenu,
  DataTable,
  Dialog,
  Editor,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  Popover,
  ResizablePanel,
  ResizablePanelGroup,
  Select,
  Slider,
  Submenu,
  Switch,
  Tooltip,
  Tree,
  type DataTableCell,
  type DataTableClasses,
  type DataTableColumn,
  type DataTableContextMenu,
  type DataTablePress,
  type DataTableProps,
  type DataTableRef,
  type DataTableSort,
  type EditorClasses,
  type EditorCompletionItem,
  type EditorCompletionRequest,
  type EditorContextMenuEvent,
  type EditorDecoration,
  type EditorDiagnostic,
  type EditorHoverEvent,
  type EditorPosition,
  type EditorProps,
  type EditorRange,
  type EditorRef,
  type EditorSearch,
  type EditorSearchResult,
  type ResizablePanelGroupProps,
  type ResizablePanelProps,
  type SelectItem,
  type TreeEntry,
  type TreeItem,
  type TreeProps,
  type TreeRef,
} from "nsh/base";
import { Icon, type IconName } from "./Icon";
import {
  MOTION_DURATION,
  POPUP_MOTION_PROPS,
  POPUP_SURFACE_CLASS,
  POPUP_TRANSITION_CLASS,
} from "./motion";
import { TABULAR_NUMS_STYLE, isDarkAppearance, useAccentPalette } from "./theme";
import { formatSpeed } from "../store/ruleEngine";
import { preferences } from "../store/miowireStore";
import type { ToastNotice } from "../types/miowire";

export function isDark(): boolean {
  return isDarkAppearance();
}

export function isWinAcrylic(): boolean {
  return preferences().windowBackdrop === "acrylic";
}

export function cardSurfaceClass(): string {
  return isWinAcrylic()
    ? "bg-white/46 dark:bg-white/[0.08] border border-white/45 dark:border-white/[0.12] shadow-[0_1px_3px_rgba(0,0,0,0.06)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.22)]"
    : "bg-white/84 dark:bg-[#2B2B2E]/78 border border-black/[0.06] dark:border-white/[0.09] shadow-[0_1px_3px_rgba(0,0,0,0.045)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.24)]";
}

export function inputSurfaceClass(): string {
  return isWinAcrylic()
    ? "bg-white/46 dark:bg-white/[0.08] border border-white/40 dark:border-white/[0.12]"
    : "bg-white/84 dark:bg-[#2B2B2E]/78 border border-black/[0.07] dark:border-white/[0.09]";
}

export function UiPageTransition(props: { keyId: () => string; children: JSX.Element }) {
  const motion = createMotion({
    initial: { opacity: 1, translateY: 0 },
  });
  let lastKey = "";

  effect(() => {
    const nextKey = props.keyId();
    if (!lastKey) {
      lastKey = nextKey;
      return;
    }
    if (nextKey === lastKey) return;
    lastKey = nextKey;
    setTimeout(() => {
      if (reduceMotion()) {
        motion.reset();
        return;
      }
      void motion.play({
        keyframes: [
          { opacity: 0.15, translateY: 7 },
          { opacity: 1, translateY: 0 },
        ],
        duration: MOTION_DURATION.fast,
      });
    }, 0);
  });

  return (
    <View class="flex-1 min-h-0 min-w-0" style={motion.style}>
      {props.children}
    </View>
  );
}

export function UiHelpPopover(props: {
  content: string;
  title?: string;
  accessibilityLabel?: string;
  placement?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
}) {
  const dark = () => isDark();

  return (
    <Popover
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={6}
      popupClass={`${POPUP_SURFACE_CLASS} w-[268px] max-w-[288px] p-3 ${POPUP_TRANSITION_CLASS}`}
      {...POPUP_MOTION_PROPS}
      trigger={
        <View
          role="button"
          accessible
          accessibilityLabel={props.accessibilityLabel ?? props.title ?? "查看说明"}
          class="w-[18px] h-[18px] rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.10] active:scale-[0.94] transition-all duration-150 shrink-0"
        >
          <Icon name="info" size={12.5} color={dark() ? "#8E8E93" : "#6E6E73"} />
        </View>
      }
    >
      <View class="flex-col gap-1">
        {Boolean(props.title) && (
          <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            {props.title}
          </Text>
        )}
        <Text class="text-[11.5px] leading-[17px] text-[#3A3A3C] dark:text-[#D1D1D6]">
          {props.content}
        </Text>
      </View>
    </Popover>
  );
}

export const AppleHelpPopover = UiHelpPopover;

export function AppleCard(props: {
  title?: string;
  subtitle?: string;
  help?: string;
  icon?: IconName;
  iconColor?: string;
  right?: JSX.Element;
  class?: string;
  bodyClass?: string;
  style?: ViewStyle;
  children?: JSX.Element;
}) {
  const dark = () => isDark();

  return (
    <View
      class={`rounded-[14px] ${cardSurfaceClass()} min-w-0 shrink-0 ${props.class ?? ""}`}
      style={props.style}
    >
      {Boolean(props.title || props.right) && (
        <View class="flex-row items-center justify-between gap-2 px-4 pt-3.5 pb-2">
          <View class="flex-row items-center gap-2 min-w-0 flex-1">
            {Boolean(props.icon) && (
              <Icon
                name={props.icon!}
                size={15}
                color={props.iconColor ?? (dark() ? "#E5E5EA" : "#1D1D1F")}
              />
            )}
            <View class="min-w-0 flex-1">
              {Boolean(props.title) && (
                <View class="flex-row items-center gap-1.5 min-w-0">
                  <Text
                    role="header"
                    class="text-[13px] font-semibold tracking-[-0.01em] text-[#1D1D1F] dark:text-[#F5F5F7] truncate"
                  >
                    {props.title}
                  </Text>
                  {Boolean(props.help) && (
                    <UiHelpPopover content={props.help!} title={props.title} />
                  )}
                </View>
              )}
              {Boolean(props.subtitle) && (
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] truncate">
                  {props.subtitle}
                </Text>
              )}
            </View>
          </View>
          {props.right && <View class="shrink-0 flex-row items-center gap-1.5">{props.right}</View>}
        </View>
      )}
      <View class={`px-4 pb-4 ${props.title || props.right ? "pt-1" : "pt-4"} ${props.bodyClass ?? ""}`}>
        {props.children}
      </View>
    </View>
  );
}

export const UiCard = AppleCard;

export type BadgeTone =
  | "neutral"
  | "primary"
  | "success"
  | "warning"
  | "destructive"
  | "bandwidth"
  | "latency"
  | "loss";

export function UiBadge(props: {
  label: string;
  tone?: BadgeTone;
  icon?: IconName;
  class?: string;
}) {
  const tone = () => props.tone ?? "neutral";
  const accent = () => useAccentPalette();
  const dark = () => isDark();

  const boxCls = () => {
    switch (tone()) {
      case "primary":
      case "bandwidth":
        return "";
      case "success":
        return "bg-[#34C759]/14 dark:bg-[#30D158]/20";
      case "warning":
      case "latency":
        return "bg-[#FF9500]/14 dark:bg-[#FF9F0A]/20";
      case "destructive":
      case "loss":
        return "bg-[#FF3B30]/12 dark:bg-[#FF453A]/18";
      default:
        return "bg-black/[0.05] dark:bg-white/[0.08]";
    }
  };

  const textCls = () => {
    switch (tone()) {
      case "primary":
      case "bandwidth":
        return "";
      case "success":
        return "text-[#1F7A35] dark:text-[#30D158]";
      case "warning":
      case "latency":
        return "text-[#C96400] dark:text-[#FF9F0A]";
      case "destructive":
      case "loss":
        return "text-[#C92A22] dark:text-[#FF6961]";
      default:
        return "text-[#515156] dark:text-[#AEAEB2]";
    }
  };

  const iconCol = () => {
    switch (tone()) {
      case "primary":
      case "bandwidth":
        return accent().icon;
      case "success":
        return dark() ? "#30D158" : "#1F7A35";
      case "warning":
      case "latency":
        return dark() ? "#FF9F0A" : "#C96400";
      case "destructive":
      case "loss":
        return dark() ? "#FF6961" : "#C92A22";
      default:
        return dark() ? "#AEAEB2" : "#515156";
    }
  };

  const isAccent = () => tone() === "primary" || tone() === "bandwidth";

  return (
    <View
      class={`flex-row items-center gap-1 px-2 py-0.5 rounded-full shrink-0 ${boxCls()} ${props.class ?? ""}`}
      style={isAccent() ? { backgroundColor: accent().softBg } : undefined}
    >
      {props.icon && <Icon name={props.icon} size={10.5} color={iconCol()} />}
      <Text
        class={`text-[10.5px] font-semibold whitespace-nowrap shrink-0 ${textCls()}`}
        style={isAccent() ? { ...TABULAR_NUMS_STYLE, color: accent().icon } : TABULAR_NUMS_STYLE}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function UiStatusDot(props: { tone: "success" | "warning" | "destructive" | "muted" }) {
  const dotCls = () => {
    switch (props.tone) {
      case "success":
        return "bg-[#34C759] dark:bg-[#30D158]";
      case "warning":
        return "bg-[#FF9500] dark:bg-[#FF9F0A]";
      case "destructive":
        return "bg-[#FF3B30] dark:bg-[#FF453A]";
      default:
        return "bg-[#AEAEB2] dark:bg-[#636366]";
    }
  };

  const haloCls = () => {
    switch (props.tone) {
      case "success":
        return "bg-[#34C759]/25 dark:bg-[#30D158]/25";
      case "warning":
        return "bg-[#FF9500]/25 dark:bg-[#FF9F0A]/25";
      default:
        return "";
    }
  };

  return (
    <View class="relative w-3 h-3 items-center justify-center shrink-0">
      {(props.tone === "success" || props.tone === "warning") && (
        <View class={`absolute w-3 h-3 rounded-full ${haloCls()}`} />
      )}
      <View class={`w-2 h-2 rounded-full ${dotCls()}`} />
    </View>
  );
}

export function UiSeparator(props: { class?: string }) {
  return <View class={`h-[1px] bg-black/[0.06] dark:bg-white/[0.08] shrink-0 ${props.class ?? ""}`} />;
}

export function UiEmpty(props: {
  icon: IconName;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const dark = () => isDark();

  return (
    <AppleCard class="mt-2">
      <View class="py-10 px-4 items-center justify-center gap-2.5">
        <View class="w-11 h-11 rounded-full bg-black/[0.05] dark:bg-white/[0.08] items-center justify-center">
          <Icon name={props.icon} size={20} color={dark() ? "#98989D" : "#5C5C62"} />
        </View>
        <Text class="text-[14px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] text-center mt-0.5">
          {props.title}
        </Text>
        <Text class="text-[12.5px] text-[#5C5C62] dark:text-[#98989D] text-center max-w-[360px]">
          {props.description}
        </Text>
        {props.actionLabel && props.onAction && (
          <View class="mt-1">
            <UiButton variant="primary" size="sm" label={props.actionLabel} onPress={props.onAction} />
          </View>
        )}
      </View>
    </AppleCard>
  );
}

export function AppleButton(props: {
  label?: string;
  icon?: IconName;
  variant?: "primary" | "tinted" | "secondary" | "outline" | "ghost" | "destructive";
  size?: "xs" | "sm" | "md";
  disabled?: boolean;
  onPress?: () => void;
  class?: string;
  accessibilityLabel?: string;
  tooltip?: string;
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  testID?: string;
}) {
  const variant = () => (props.variant === "outline" ? "secondary" : (props.variant ?? "secondary"));
  const size = () => props.size ?? "md";
  const accent = () => useAccentPalette();
  const dark = () => isDark();

  const baseCls =
    "flex-row items-center justify-center gap-1.5 transition-all duration-150 active:scale-[0.97] motion-reduce:active:scale-100 motion-reduce:transition-none shrink-0";
  const sizeCls = () => {
    switch (size()) {
      case "xs":
        return "h-[25px] px-2 rounded-[7px]";
      case "sm":
        return "h-[29px] px-2.5 rounded-[8px]";
      default:
        return "h-[33px] px-3.5 rounded-[9px]";
    }
  };

  const variantCls = () => {
    switch (variant()) {
      case "primary":
        return "hover:opacity-92 active:opacity-85 border border-white/[0.18] shadow-[0_1px_2px_rgba(0,0,0,0.16)]";
      case "tinted":
        return "hover:opacity-88 active:opacity-78 border border-black/[0.04] dark:border-white/[0.08]";
      case "destructive":
        return "bg-white hover:bg-[#FF3B30]/[0.06] border border-[#FF3B30]/25 shadow-[0_1px_1.5px_rgba(0,0,0,0.04)] dark:bg-[#FF453A]/12 dark:hover:bg-[#FF453A]/18 dark:border-[#FF453A]/28";
      case "ghost":
        return "bg-transparent hover:bg-black/[0.05] dark:hover:bg-white/[0.08]";
      default:
        return isWinAcrylic()
          ? "bg-white/58 hover:bg-white/76 active:bg-white/48 border border-black/[0.09] shadow-[0_1px_1.5px_rgba(0,0,0,0.05)] dark:bg-white/[0.10] dark:hover:bg-white/[0.15] dark:active:bg-white/[0.07] dark:border-white/[0.13]"
          : "bg-white hover:bg-[#FAFAFC] active:bg-[#F2F2F5] border border-black/[0.12] shadow-[0_1px_1.5px_rgba(0,0,0,0.06)] dark:bg-white/[0.11] dark:hover:bg-white/[0.15] dark:active:bg-white/[0.08] dark:border-white/[0.13] dark:shadow-[0_1px_1.5px_rgba(0,0,0,0.28)]";
    }
  };

  const labelCls = () => {
    switch (variant()) {
      case "primary":
        return "text-white font-semibold";
      case "tinted":
        return "font-semibold";
      case "destructive":
        return "text-[#FF3B30] dark:text-[#FF453A] font-semibold";
      default:
        return "text-[#1D1D1F] dark:text-[#F5F5F7] font-medium";
    }
  };

  const iconColor = () => {
    switch (variant()) {
      case "primary":
        return "#FFFFFF";
      case "tinted":
        return accent().icon;
      case "destructive":
        return dark() ? "#FF453A" : "#FF3B30";
      default:
        return dark() ? "#E5E5EA" : "#1D1D1F";
    }
  };

  return (
    <View
      testID={props.testID}
      role="button"
      accessible
      accessibilityState={props.disabled ? { disabled: true } : undefined}
      accessibilityLabel={props.accessibilityLabel ?? props.label ?? "Button"}
      tooltip={
        props.tooltip ? <UiTooltip text={props.tooltip} placement={props.tooltipPlacement} /> : undefined
      }
      style={
        variant() === "primary"
          ? { backgroundColor: accent().solid }
          : variant() === "tinted"
            ? { backgroundColor: accent().softBg }
            : undefined
      }
      onPress={() => {
        if (!props.disabled) props.onPress?.();
      }}
      class={`${baseCls} ${sizeCls()} ${variantCls()} ${props.disabled ? "opacity-45" : ""} ${props.class ?? ""}`}
    >
      {props.icon && (
        <Icon name={props.icon} size={size() === "xs" ? 11.5 : 13} color={iconColor()} />
      )}
      {Boolean(props.label) && (
        <Text
          style={variant() === "tinted" ? { color: accent().icon } : undefined}
          class={`${
            size() === "xs" ? "text-[11.5px]" : size() === "sm" ? "text-[12px]" : "text-[13px]"
          } ${labelCls()} truncate`}
        >
          {props.label}
        </Text>
      )}
    </View>
  );
}

export const UiButton = AppleButton;

export function CircularIconButton(props: {
  icon: IconName;
  accessibilityLabel: string;
  onPress?: () => void;
  disabled?: boolean;
  active?: boolean;
  variant?: "secondary" | "ghost" | "outline" | "destructive";
  size?: "sm" | "md";
  class?: string;
  tooltip?: string;
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  testID?: string;
}) {
  const dark = () => isDark();
  const size = () => props.size ?? "md";
  const boxCls = () => (size() === "sm" ? "w-[26px] h-[26px]" : "w-[30px] h-[30px]");

  const surfaceCls = () => {
    if (props.variant === "destructive") {
      return "bg-white hover:bg-[#FF3B30]/[0.08] border border-[#FF3B30]/25 dark:bg-[#FF453A]/14 dark:hover:bg-[#FF453A]/22 dark:border-[#FF453A]/28";
    }
    if (props.variant === "ghost") {
      return "bg-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.09]";
    }
    if (props.active) {
      return "bg-black/[0.08] border border-black/[0.15] dark:bg-white/[0.18] dark:border-white/[0.22]";
    }
    return isWinAcrylic()
      ? "bg-white/58 hover:bg-white/76 border border-black/[0.09] shadow-[0_1px_1.5px_rgba(0,0,0,0.05)] dark:bg-white/[0.10] dark:hover:bg-white/[0.15] dark:border-white/[0.12]"
      : "bg-white hover:bg-[#FAFAFC] border border-black/[0.11] shadow-[0_1px_1.5px_rgba(0,0,0,0.05)] dark:bg-white/[0.10] dark:hover:bg-white/[0.15] dark:border-white/[0.12]";
  };

  const iconColor = () => {
    if (props.variant === "destructive") return dark() ? "#FF453A" : "#FF3B30";
    return dark() ? "#E5E5EA" : "#1D1D1F";
  };

  return (
    <View
      testID={props.testID}
      role="button"
      accessible
      accessibilityState={props.disabled ? { disabled: true } : undefined}
      accessibilityLabel={props.accessibilityLabel}
      tooltip={
        props.tooltip ? <UiTooltip text={props.tooltip} placement={props.tooltipPlacement} /> : undefined
      }
      onPress={() => {
        if (!props.disabled) props.onPress?.();
      }}
      class={`${boxCls()} rounded-full items-center justify-center transition-all duration-150 active:scale-[0.93] motion-reduce:active:scale-100 motion-reduce:transition-none shrink-0 ${surfaceCls()} ${
        props.disabled ? "opacity-45" : ""
      } ${props.class ?? ""}`}
    >
      <Icon name={props.icon} size={size() === "sm" ? 12 : 13.5} color={iconColor()} />
    </View>
  );
}

export const UiIconButton = CircularIconButton;

export function UiTooltip(props: {
  text: string;
  placement?: "top" | "bottom" | "left" | "right";
  delay?: number;
}) {
  return (
    <Tooltip
      placement={props.placement ?? "bottom"}
      offset={6}
      delay={props.delay ?? 320}
      class="px-2 py-1 rounded-[7px] bg-[#1D1D1F]/95 dark:bg-[#2C2C2E]/96 border border-black/[0.12] dark:border-white/[0.14] shadow-[0_4px_14px_rgba(0,0,0,0.22)] transition-opacity duration-120 motion-reduce:transition-none"
      startingClass="opacity-0"
      endingClass="opacity-0"
    >
      <Text class="text-[11px] font-medium text-white dark:text-[#F5F5F7]">
        {props.text}
      </Text>
    </Tooltip>
  );
}

export function UiToolbarIconButton(props: {
  icon: IconName;
  tooltip: string;
  accessibilityLabel?: string;
  testID?: string;
  onPress?: () => void;
  disabled?: boolean;
  active?: boolean;
  tone?: "default" | "accent" | "success" | "warning" | "destructive";
  dotTone?: "success" | "warning" | "destructive" | "accent" | null;
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  class?: string;
}) {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  const effectiveTone = () => (props.active && (!props.tone || props.tone === "default") ? "accent" : (props.tone ?? "default"));

  const surfaceCls = () => {
    switch (effectiveTone()) {
      case "accent":
        return "hover:opacity-90";
      case "success":
        return "bg-[#34C759]/14 hover:bg-[#34C759]/22 dark:bg-[#30D158]/18 dark:hover:bg-[#30D158]/26";
      case "warning":
        return "bg-[#FF9500]/16 hover:bg-[#FF9500]/24 dark:bg-[#FF9F0A]/20 dark:hover:bg-[#FF9F0A]/28";
      case "destructive":
        return "bg-[#FF3B30]/14 hover:bg-[#FF3B30]/22 dark:bg-[#FF453A]/18 dark:hover:bg-[#FF453A]/26";
      default:
        return "bg-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.09]";
    }
  };

  const iconColor = () => {
    switch (effectiveTone()) {
      case "accent":
        return accent().icon;
      case "success":
        return dark() ? "#30D158" : "#248A3D";
      case "warning":
        return dark() ? "#FF9F0A" : "#C96400";
      case "destructive":
        return dark() ? "#FF6961" : "#C92A22";
      default:
        return dark() ? "#E5E5EA" : "#1D1D1F";
    }
  };

  const dotStyle = () => {
    if (!props.dotTone) return undefined;
    switch (props.dotTone) {
      case "success":
        return { backgroundColor: dark() ? "#30D158" : "#34C759" };
      case "warning":
        return { backgroundColor: dark() ? "#FF9F0A" : "#FF9500" };
      case "destructive":
        return { backgroundColor: dark() ? "#FF453A" : "#FF3B30" };
      case "accent":
        return { backgroundColor: accent().solid };
    }
  };

  return (
    <View
      testID={props.testID}
      role="button"
      accessible
      accessibilityState={props.disabled ? { disabled: true } : undefined}
      accessibilityLabel={props.accessibilityLabel ?? props.tooltip}
      tooltip={<UiTooltip text={props.tooltip} placement={props.tooltipPlacement ?? "bottom"} />}
      style={effectiveTone() === "accent" ? { backgroundColor: accent().softBg } : undefined}
      onPress={() => {
        if (!props.disabled) props.onPress?.();
      }}
      class={`w-[28px] h-[28px] rounded-[7px] items-center justify-center relative shrink-0 transition-all duration-150 active:scale-[0.94] motion-reduce:active:scale-100 motion-reduce:transition-none ${surfaceCls()} ${
        props.disabled ? "opacity-40" : ""
      } ${props.class ?? ""}`}
    >
      <Icon name={props.icon} size={14} color={iconColor()} />
      {props.dotTone && (
        <View
          class="w-[6px] h-[6px] rounded-full absolute right-[3px] top-[3px]"
          style={dotStyle()}
        />
      )}
    </View>
  );
}

export function AppleSwitch(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const accent = () => useAccentPalette();

  return (
    <Switch
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? "Toggle"}
      onChange={({ checked }) => props.onChange(checked)}
      trackClass="w-[42px] h-[24px] rounded-full p-[2px] bg-black/[0.14] dark:bg-white/[0.18] transition-colors duration-200 motion-reduce:transition-none disabled:opacity-45 shrink-0"
      trackStyle={props.checked ? { backgroundColor: accent().solid } : undefined}
      thumbClass="w-[20px] h-[20px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.26)] checked:translate-x-[18px] origin-left checked:origin-right active:scale-x-125 transition-transform duration-200 motion-reduce:transition-none motion-reduce:active:scale-x-100"
    />
  );
}

export const UiSwitch = AppleSwitch;

export function UiCheckbox(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const accent = () => useAccentPalette();

  return (
    <Checkbox
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label ?? "选择"}
      onChange={({ checked }) => props.onChange(checked)}
      class="flex-row items-center gap-2 focus-visible:ring-2 focus-visible:ring-ring rounded-[6px]"
      indicatorClass="w-4 h-4 rounded-[5px] border border-black/[0.20] dark:border-white/[0.24] bg-white/80 dark:bg-white/[0.08] items-center justify-center transition-colors duration-150 motion-reduce:transition-none disabled:opacity-45"
      indicatorStyle={
        props.checked ? { backgroundColor: accent().solid, borderColor: accent().solid } : undefined
      }
      indicator={props.checked ? <Icon name="check" size={11} color="#FFFFFF" strokeWidth={2.5} /> : undefined}
    >
      {props.label ? <Text class="text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7]">{props.label}</Text> : undefined}
    </Checkbox>
  );
}

export function AppleSlider(props: {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
  onPreview?: (value: number) => void;
  onChange: (value: number) => void;
  class?: string;
}) {
  const accent = () => useAccentPalette();
  let revCount = 0;
  let lastCommitted = props.value;
  let dragging = false;

  // Remount slider only when props.value changes externally (e.g. preset chip or numeric input),
  // never during native drag so GPUI tracks the thumb at full frame rate without JS bridge contention.
  const rev = computed(() => {
    const v = props.value;
    if (!dragging && v !== lastCommitted) {
      lastCommitted = v;
      revCount += 1;
    }
    return revCount;
  });

  return (
    <View class={`justify-center ${props.class ?? ""}`}>
      {[rev()].map(() => (
        <Slider
          defaultValue={lastCommitted}
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          disabled={props.disabled}
          accessibilityLabel={props.accessibilityLabel ?? "调节滑块"}
          onChange={({ value }) => {
            if (typeof value === "number") {
              dragging = true;
              props.onPreview?.(value);
            }
          }}
          onChangeEnd={({ value }) => {
            dragging = false;
            if (typeof value === "number") {
              lastCommitted = value;
              props.onChange(value);
            }
          }}
          class="h-6 justify-center"
          trackClass="h-6 justify-center"
          indicatorClass="h-[5px] rounded-full bg-black/[0.10] dark:bg-white/[0.15]"
          rangeClass="rounded-full"
          rangeStyle={{ backgroundColor: accent().solid }}
          thumbClass="w-4 h-4 rounded-full bg-white border border-black/[0.14] shadow-[0_1px_3px_rgba(0,0,0,0.25)] disabled:opacity-45"
        />
      ))}
    </View>
  );
}

export const UiSlider = AppleSlider;

function formatNumDraft(v: number | null): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "";
  return String(Math.round(v * 100) / 100);
}

export function AppleNumberInput(props: {
  value: number | null;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  placeholder?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  onChange: (value: number | null) => void;
  class?: string;
}) {
  const draft = linkedSignal(() => formatNumDraft(props.value));
  const syncedValue = () => formatNumDraft(props.value);

  const clampNum = (n: number): number => {
    let res = n;
    if (props.min !== undefined && res < props.min) res = props.min;
    if (props.max !== undefined && res > props.max) res = props.max;
    return Math.round(res * 100) / 100;
  };

  const commitDraft = () => {
    const raw = draft().trim();
    if (!raw) {
      draft.set(syncedValue());
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      draft.set(syncedValue());
      return;
    }
    const clamped = clampNum(parsed);
    const formatted = formatNumDraft(clamped);
    draft.set(formatted);
    props.onChange(clamped);
  };

  const stepBy = (dir: 1 | -1) => {
    if (props.disabled) return;
    const base = props.value ?? props.min ?? 0;
    const next = clampNum(base + dir * (props.step ?? 1));
    const formatted = formatNumDraft(next);
    draft.set(formatted);
    props.onChange(next);
  };

  return (
    <View
      class={`h-[34px] pl-2.5 flex-row items-center gap-1.5 rounded-[9px] ${inputSurfaceClass()} focus-within:border-[#007AFF] dark:focus-within:border-[#0A84FF] ${
        props.disabled ? "opacity-45" : ""
      } ${props.class ?? ""}`}
    >
      <Input
        value={draft()}
        placeholder={props.placeholder}
        readonly={props.disabled}
        accessibilityLabel={props.accessibilityLabel ?? "数值输入"}
        onBlur={() => {
          commitDraft();
        }}
        onSubmit={() => {
          commitDraft();
        }}
        onChange={({ value: text }) => {
          draft.set(text);
        }}
        class="flex-1 min-w-0 h-[30px] text-[13px] text-[#1D1D1F] dark:text-[#F5F5F7]"
      />

      {Boolean(props.unit) && (
        <Text class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0">
          {props.unit}
        </Text>
      )}

      <View class="flex-row w-[44px] h-full rounded-r-[8px] border-l border-black/[0.07] dark:border-white/[0.09] bg-black/[0.025] dark:bg-white/[0.04] shrink-0">
        <View
          role="button"
          accessible
          accessibilityLabel="减少"
          onPress={() => stepBy(-1)}
          class="flex-1 h-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09] border-r border-black/[0.06] dark:border-white/[0.08]"
        >
          <Text class="text-[13px] leading-[13px] font-medium text-[#515156] dark:text-[#AEAEB2]">
            -
          </Text>
        </View>
        <View
          role="button"
          accessible
          accessibilityLabel="增加"
          onPress={() => stepBy(1)}
          class="flex-1 h-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
        >
          <Text class="text-[13px] leading-[13px] font-medium text-[#515156] dark:text-[#AEAEB2]">
            +
          </Text>
        </View>
      </View>
    </View>
  );
}

export const UiNumberInput = AppleNumberInput;

export function AppleInput(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  icon?: IconName;
  invalid?: boolean;
  multiline?: boolean;
  code?: boolean;
  compact?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
}) {
  const dark = () => isDark();
  let revCount = 0;
  let lastSynced = props.value;

  const rev = computed(() => {
    const v = props.value;
    if (v !== lastSynced) {
      lastSynced = v;
      revCount += 1;
    }
    return revCount;
  });

  return (
    <View
      class={`flex-row items-center ${props.compact && !props.multiline ? "gap-1.5 rounded-[8px] px-2.5 h-[28px]" : "gap-2 rounded-[9px] px-3"} ${inputSurfaceClass()} ${
        props.invalid
          ? "border-[#FF3B30] dark:border-[#FF453A]"
          : "focus-within:border-[#007AFF] dark:focus-within:border-[#0A84FF]"
      } ${props.multiline ? "py-2 h-[84px] items-start" : props.compact ? "h-[28px]" : "h-[34px]"} ${
        props.disabled ? "opacity-45" : ""
      } ${props.class ?? ""}`}
    >
      {props.icon && (
        <View class={props.multiline ? "pt-0.5 shrink-0" : "shrink-0"}>
          <Icon name={props.icon} size={props.compact ? 13 : 14} color={dark() ? "#8E8E93" : "#5C5C62"} />
        </View>
      )}
      {[rev()].map(() => (
        <Input
          testID={props.testID}
          defaultValue={lastSynced}
          placeholder={props.placeholder}
          multiline={props.multiline}
          autoCorrect={props.code ? false : undefined}
          autoCapitalize={props.code ? "none" : undefined}
          readonly={props.disabled}
          accessibilityLabel={props.accessibilityLabel ?? props.placeholder ?? "输入框"}
          onChange={({ value }) => {
            lastSynced = value;
            props.onChange(value);
          }}
          class={`flex-1 min-w-0 text-[#1D1D1F] dark:text-[#F5F5F7] ${
            props.multiline
              ? "h-[68px] text-[13px]"
              : props.compact
                ? "h-[24px] text-[12px]"
                : "h-[30px] text-[13px]"
          }`}
        />
      ))}
      {props.clearable && props.value.length > 0 && !props.disabled && (
        <View
          role="button"
          accessible
          accessibilityLabel="清空输入"
          tooltip={<UiTooltip text="清空搜索" placement="bottom" />}
          onPress={() => props.onChange("")}
          class="w-[18px] h-[18px] rounded-full items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12] shrink-0"
        >
          <Icon name="x" size={11} color={dark() ? "#98989D" : "#5C5C62"} />
        </View>
      )}
    </View>
  );
}

export const UiInput = AppleInput;

export function AppleSelect(props: {
  items: SelectItem[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  accessibilityLabel?: string;
  class?: string;
}) {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  const selectedTitle = () =>
    props.items.find((i) => i.value === props.value)?.title ?? props.placeholder ?? "请选择";

  return (
    <Select
      items={props.items}
      value={props.value}
      disabled={props.disabled}
      searchable={props.searchable}
      searchPlaceholder="搜索…"
      accessibilityLabel={props.accessibilityLabel ?? "Select"}
      onChange={({ value }) => {
        if (value !== null) props.onChange(value);
      }}
      popupClass={`${POPUP_SURFACE_CLASS} min-w-[160px] ${POPUP_TRANSITION_CLASS}`}
      {...POPUP_MOTION_PROPS}
      searchClass="mb-1 h-[28px] px-2.5 rounded-[7px] bg-black/[0.04] dark:bg-white/[0.08] border border-black/[0.06] dark:border-white/[0.10] text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7]"
      itemClass="rounded-[7px] px-2.5 py-1.5 text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7] focus:bg-black/[0.08] dark:focus:bg-white/[0.14] selected:font-semibold flex-row items-center justify-between"
      trigger={
        <View
          class={`h-[32px] px-2.5 rounded-[8px] flex-row items-center justify-between gap-2 ${
            isWinAcrylic()
              ? "bg-white/58 hover:bg-white/76 border border-black/[0.09] shadow-[0_1px_1.5px_rgba(0,0,0,0.05)] dark:bg-white/[0.10] dark:hover:bg-white/[0.15] dark:border-white/[0.13]"
              : "bg-white hover:bg-[#FAFAFC] border border-black/[0.12] shadow-[0_1px_1.5px_rgba(0,0,0,0.06)] dark:bg-white/[0.11] dark:hover:bg-white/[0.15] dark:border-white/[0.13]"
          } ${props.disabled ? "opacity-55" : ""} ${props.class ?? ""}`}
        >
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 truncate">
            {selectedTitle()}
          </Text>
          <Icon name="chevronDown" size={13} color={dark() ? "#98989D" : "#515156"} />
        </View>
      }
      renderItem={(item) => (
        <View class="flex-row items-center justify-between gap-3 w-full min-w-0">
          <Text class="text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 truncate">
            {item.title}
          </Text>
          {item.value === props.value && <Icon name="check" size={13} color={accent().icon} />}
        </View>
      )}
    />
  );
}

export const UiSelect = AppleSelect;

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  testID?: string;
}

export function AppleSegmented<T extends string>(props: {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  disabled?: boolean;
  accessibilityLabel?: string;
  class?: string;
}) {
  const trackWidth = signal(0);
  const pillX = createAnimatedValue(0);
  const padding = 3;

  const pillWidth = () => {
    const count = Math.max(1, props.options.length);
    const w = trackWidth();
    if (w <= padding * 2) return 0;
    return (w - padding * 2) / count;
  };

  effect(() => {
    const idx = Math.max(
      0,
      props.options.findIndex((o) => o.value === props.value),
    );
    const pw = pillWidth();
    if (pw > 0) {
      setTimeout(() => {
        if (reduceMotion()) {
          pillX.set(idx * pw);
        } else {
          void pillX.spring(idx * pw, { stiffness: 380, damping: 30, mass: 0.8 });
        }
      }, 0);
    }
  });

  const heightCls = () => (props.size === "sm" ? "h-[30px]" : "h-[34px]");

  return (
    <View
      accessibilityLabel={props.accessibilityLabel ?? "分段选择"}
      onLayout={({ bounds }) => {
        if (Math.abs(bounds.size.width - trackWidth()) > 0.5) {
          trackWidth.set(bounds.size.width);
          const idx = Math.max(
            0,
            props.options.findIndex((o) => o.value === props.value),
          );
          const pw = (bounds.size.width - padding * 2) / Math.max(1, props.options.length);
          pillX.set(idx * pw);
        }
      }}
      class={`relative flex-row items-center rounded-[10px] p-[3px] bg-black/[0.06] dark:bg-black/[0.28] border border-black/[0.04] dark:border-white/[0.07] shrink-0 ${heightCls()} ${
        props.disabled ? "opacity-55" : ""
      } ${props.class ?? ""}`}
    >
      {pillWidth() > 0 && (
        <View
          class={`pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] rounded-[7px] shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:shadow-[0_1px_4px_rgba(0,0,0,0.38)] border border-black/[0.05] dark:border-white/[0.13] ${
            isWinAcrylic() ? "bg-white/72 dark:bg-white/[0.18]" : "bg-white dark:bg-[#48484C]"
          }`}
          style={{
            width: pillWidth(),
            transform: [{ translateX: pillX }],
          }}
        />
      )}
      {props.options.map((opt) => {
        const active = () => props.value === opt.value;
        return (
          <View
            testID={opt.testID}
            role="tab"
            accessible
            accessibilityLabel={opt.label}
            onPress={() => {
              if (!props.disabled) props.onChange(opt.value);
            }}
            class={`flex-1 min-w-0 h-full items-center justify-center rounded-[7px] px-1.5 transition-opacity duration-150 ${
              pillWidth() <= 0 && active()
                ? isWinAcrylic()
                  ? "bg-white/72 dark:bg-white/[0.18]"
                  : "bg-white dark:bg-[#3A3A3D]"
                : ""
            }`}
          >
            <Text
              class={`${props.size === "sm" ? "text-[12px]" : "text-[12.5px]"} truncate max-w-full ${
                active()
                  ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  : "font-medium text-[#515156] dark:text-[#98989D] hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7]"
              }`}
            >
              {opt.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export const UiSegmented = AppleSegmented;

export function TrafficChart(props: {
  data: number[];
  lineColor: string;
  fillTopColor: string;
  fillBottomColor: string;
  peakLabel: string;
  height?: number;
}) {
  const height = () => props.height ?? 78;

  return (
    <Canvas
      class="w-full"
      style={{ height: height() }}
      draw={(cx, size) => {
        const w = size.width;
        const h = size.height;
        if (w <= 4 || h <= 4) return;

        const dark = isDark();
        const padTop = 20;
        const padBottom = 6;
        const plotH = Math.max(10, h - padTop - padBottom);
        const vals = props.data.length >= 2 ? props.data : [0, 0];
        const peak = Math.max(1024, ...vals);

        cx.strokeStyle = dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)";
        cx.lineWidth = 1;
        cx.setLineDash([3, 3]);
        for (const ratio of [0.25, 0.62]) {
          const gy = padTop + plotH * ratio;
          cx.beginPath();
          cx.moveTo(0, gy);
          cx.lineTo(w, gy);
          cx.stroke();
        }
        cx.setLineDash([]);

        const n = vals.length;
        const stepX = w / Math.max(1, n - 1);
        const pts = vals.map((v, i) => ({
          x: i * stepX,
          y: padTop + plotH * (1 - Math.min(1, Math.max(0, v) / peak)),
        }));

        const grad = cx.createLinearGradient(0, padTop, 0, h);
        grad.addColorStop(0, props.fillTopColor);
        grad.addColorStop(1, props.fillBottomColor);

        cx.beginPath();
        cx.moveTo(pts[0]!.x, h);
        cx.lineTo(pts[0]!.x, pts[0]!.y);
        for (let i = 1; i < pts.length; i++) {
          const prev = pts[i - 1]!;
          const curr = pts[i]!;
          const midX = (prev.x + curr.x) / 2;
          cx.bezierCurveTo(midX, prev.y, midX, curr.y, curr.x, curr.y);
        }
        cx.lineTo(pts[pts.length - 1]!.x, h);
        cx.closePath();
        cx.fillStyle = grad;
        cx.fill();

        cx.beginPath();
        cx.moveTo(pts[0]!.x, pts[0]!.y);
        for (let i = 1; i < pts.length; i++) {
          const prev = pts[i - 1]!;
          const curr = pts[i]!;
          const midX = (prev.x + curr.x) / 2;
          cx.bezierCurveTo(midX, prev.y, midX, curr.y, curr.x, curr.y);
        }
        cx.strokeStyle = props.lineColor;
        cx.lineWidth = 2;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        cx.stroke();

        cx.font = "500 10px Inter";
        cx.fontVariantNumeric = "tabular-nums";
        cx.textAlign = "right";
        cx.textBaseline = "top";
        cx.fillStyle = dark ? "rgba(255,255,255,0.68)" : "rgba(29,29,31,0.72)";
        cx.fillText(`${props.peakLabel}: ${formatSpeed(Math.max(...vals))}`, w - 2, 0);
      }}
    />
  );
}

export function AppleDrawer(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  widthClass?: string;
  headerRight?: JSX.Element;
  footer?: JSX.Element;
  children?: JSX.Element;
}) {
  const dark = () => isDark();

  return (
    <Dialog
      open={props.open}
      animation="fade"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
      accessibilityLabel={props.title}
      backdropClass="bg-black/[0.16] dark:bg-black/[0.38]"
      class="w-full h-full flex-row justify-end pt-[48px] px-3.5 pb-3.5 pointer-events-none"
    >
      <View
        class={`pointer-events-auto relative ${
          props.widthClass ?? "w-[460px] max-w-[92%]"
        } h-full flex-col rounded-[14px] overflow-hidden bg-white dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_12px_36px_rgba(0,0,0,0.18)] dark:shadow-[0_14px_40px_rgba(0,0,0,0.48)]`}
      >
        <View class="flex-row items-center justify-between gap-2 px-4 pt-3.5 pb-2.5 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
          <View class="min-w-0 flex-1 gap-0.5">
            <Text role="header" class="text-[14px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
              {props.title}
            </Text>
            {Boolean(props.subtitle) && (
              <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] truncate">
                {props.subtitle}
              </Text>
            )}
          </View>
          <View class="flex-row items-center gap-1.5 shrink-0">
            {props.headerRight}
            <View
              role="button"
              accessible
              accessibilityLabel="关闭面板"
              onPress={props.onClose}
              class="p-1.5 rounded-[7px] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
            >
              <Icon name="x" size={13} color={dark() ? "#98989D" : "#5C5C62"} />
            </View>
          </View>
        </View>

        <Scroll
          class={`flex-1 min-h-0 ${props.footer ? "" : "mb-2.5"}`}
          contentClass="p-4 flex-col gap-3.5 pb-5"
        >
          {props.children}
        </Scroll>

        {props.footer && (
          <View class="flex-row items-center justify-end gap-2 px-4 py-3 border-t border-black/[0.06] dark:border-white/[0.08] shrink-0">
            {props.footer}
          </View>
        )}
      </View>
    </Dialog>
  );
}

export function UiFloatingDrawer(props: {
  open: boolean;
  onClose: () => void;
  accessibilityLabel: string;
  widthClass?: string;
  children?: JSX.Element;
}) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
      accessibilityLabel={props.accessibilityLabel}
      backdropClass="bg-black/[0.12] dark:bg-black/[0.36]"
      class="w-full h-full flex-row justify-end pt-[46px] pr-3 pb-3 pl-8 pointer-events-none"
    >
      <View
        class={`pointer-events-auto relative ${
          props.widthClass ?? "w-[740px] max-w-[84%]"
        } h-full flex-col rounded-[14px] overflow-hidden bg-white dark:bg-[#1E1E22] border border-black/[0.09] dark:border-white/[0.12] shadow-[0_16px_48px_rgba(0,0,0,0.22)] dark:shadow-[0_18px_54px_rgba(0,0,0,0.58)]`}
      >
        {props.children}
      </View>
    </Dialog>
  );
}

export function UiMenu(props: {
  trigger: JSX.Element;
  children: JSX.Element;
  align?: "start" | "center" | "end";
  placement?: "bottom" | "top" | "left" | "right";
  popupClass?: string;
}) {
  return (
    <Menu
      align={props.align ?? "start"}
      placement={props.placement ?? "bottom"}
      offset={4}
      popupClass={`${POPUP_SURFACE_CLASS} ${props.popupClass ?? "min-w-[184px]"} ${POPUP_TRANSITION_CLASS}`}
      {...POPUP_MOTION_PROPS}
      trigger={props.trigger}
    >
      {props.children}
    </Menu>
  );
}

export function UiMenuItem(props: {
  label: string;
  icon?: IconName;
  destructive?: boolean;
  disabled?: boolean;
  checked?: boolean;
  shortcut?: string;
  statusTone?: "success" | "warning" | "muted";
  onSelect: () => void;
}) {
  const dark = () => isDark();
  const accent = () => useAccentPalette();

  return (
    <MenuItem
      destructive={props.destructive}
      disabled={props.disabled}
      checked={props.checked}
      onSelect={props.onSelect}
      class="group rounded-[7px] px-2.5 py-1.5 flex-row items-center gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.10] focus:bg-black/[0.08] dark:focus:bg-white/[0.14] data-destructive:hover:bg-[#FF3B30]/12 disabled:opacity-45"
    >
      {props.icon && (
        <Icon
          name={props.icon}
          size={13}
          color={
            props.destructive
              ? dark()
                ? "#FF453A"
                : "#FF3B30"
              : dark()
                ? "#AEAEB2"
                : "#515156"
          }
        />
      )}
      <Text
        class={`text-[12.5px] flex-1 min-w-0 truncate ${
          props.destructive
            ? "text-[#FF3B30] dark:text-[#FF453A]"
            : "text-[#1D1D1F] dark:text-[#F5F5F7]"
        }`}
      >
        {props.label}
      </Text>
      {props.statusTone && <UiStatusDot tone={props.statusTone} />}
      {Boolean(props.shortcut) && (
        <Text
          class="text-[10.5px] font-medium text-[#6E6E73] dark:text-[#98989D] shrink-0"
          style={TABULAR_NUMS_STYLE}
        >
          {props.shortcut}
        </Text>
      )}
      {props.checked && <Icon name="check" size={12} color={accent().icon} />}
    </MenuItem>
  );
}

export function UiMenuSeparator() {
  return <MenuSeparator class="my-1 h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />;
}

export function UiSubmenu(props: { label: string; icon?: IconName; children: JSX.Element }) {
  const dark = () => isDark();
  return (
    <Submenu
      offset={4}
      trigger={
        <View class="rounded-[7px] px-2.5 py-1.5 flex-row items-center gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.10] focus:bg-black/[0.08] dark:focus:bg-white/[0.14]">
          {props.icon && <Icon name={props.icon} size={13} color={dark() ? "#AEAEB2" : "#515156"} />}
          <Text class="text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 truncate">
            {props.label}
          </Text>
          <Icon name="chevronRight" size={12} color={dark() ? "#8E8E93" : "#5C5C62"} />
        </View>
      }
    >
      {props.children}
    </Submenu>
  );
}

export function UiContextMenu(props: { trigger: JSX.Element; children: JSX.Element }) {
  return (
    <ContextMenu
      offset={4}
      popupClass={`${POPUP_SURFACE_CLASS} min-w-[200px] ${POPUP_TRANSITION_CLASS}`}
      {...POPUP_MOTION_PROPS}
      trigger={props.trigger}
    >
      {props.children}
    </ContextMenu>
  );
}

export function UiDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  widthClass?: string;
  children: JSX.Element;
}) {
  const dark = () => isDark();

  return (
    <Dialog
      open={props.open}
      onOpenChange={({ open }) => props.onOpenChange(open)}
      accessibilityLabel={props.title}
      backdropClass="bg-black/[0.24] dark:bg-black/[0.48]"
      class="w-full h-full items-center justify-center p-6 pointer-events-none"
    >
      <View
        class={`pointer-events-auto ${
          props.widthClass ?? "w-[440px] max-w-[92%]"
        } max-h-[88%] rounded-[14px] bg-white dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_16px_44px_rgba(0,0,0,0.22)] dark:shadow-[0_18px_48px_rgba(0,0,0,0.52)] flex-col overflow-hidden`}
      >
        <View class="px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08] flex-row items-center justify-between gap-2 shrink-0">
          <Text role="header" class="text-[14px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
            {props.title}
          </Text>
          <View
            role="button"
            accessible
            accessibilityLabel="关闭对话框"
            onPress={() => props.onOpenChange(false)}
            class="p-1.5 rounded-[7px] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
          >
            <Icon name="x" size={13} color={dark() ? "#98989D" : "#5C5C62"} />
          </View>
        </View>
        <View class="p-4 flex-col">{props.children}</View>
      </View>
    </Dialog>
  );
}

export async function confirmDestructiveAction(opts: {
  title: string;
  description: string;
  confirmLabel: string;
}): Promise<boolean> {
  const res = await AlertDialog.show({
    title: opts.title,
    description: opts.description,
    actions: [
      { id: "cancel", label: "取消", role: "cancel" },
      { id: "confirm", label: opts.confirmLabel, role: "destructive" },
    ],
  });
  return res.action === "confirm";
}

function ToastItemCard(props: { item: ToastNotice; onDismiss: (id: string) => void }) {
  let closing = false;
  const dark = () => isDark();
  const toastMotion = createMotion({
    enter: {
      keyframes: [
        { opacity: 0, translateX: 14, scale: 0.96 },
        { opacity: 1, translateX: 0, scale: 1 },
      ],
      duration: 200,
    },
  });

  const handleDismiss = () => {
    if (closing) return;
    closing = true;
    if (reduceMotion()) {
      props.onDismiss(props.item.id);
      return;
    }
    void toastMotion
      .play({
        keyframes: [
          { opacity: 1, translateX: 0, scale: 1 },
          { opacity: 0, translateX: 12, scale: 0.97 },
        ],
        duration: 130,
      })
      .finally(() => {
        props.onDismiss(props.item.id);
      });
  };

  const accentBorder = () =>
    props.item.tone === "destructive"
      ? "border-[#FF3B30]/35"
      : props.item.tone === "warning"
        ? "border-[#FF9500]/35"
        : props.item.tone === "success"
          ? "border-[#34C759]/35"
          : "border-black/[0.08] dark:border-white/[0.12]";

  const dotBg = () =>
    props.item.tone === "destructive"
      ? "bg-[#FF3B30]"
      : props.item.tone === "warning"
        ? "bg-[#FF9500]"
        : props.item.tone === "success"
          ? "bg-[#34C759]"
          : "bg-[#1D1D1F] dark:bg-[#F5F5F7]";

  return (
    <View
      style={toastMotion.style}
      class={`pointer-events-none rounded-[12px] px-3.5 py-2.5 bg-white/95 dark:bg-[#28282B]/95 border ${accentBorder()} shadow-[0_8px_24px_rgba(0,0,0,0.16)] flex-row items-start gap-2.5`}
    >
      <View class={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${dotBg()}`} />
      <View class="flex-1 min-w-0">
        <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
          {props.item.title}
        </Text>
        {Boolean(props.item.description) && (
          <Text class="text-[11.5px] text-[#515156] dark:text-[#98989D] mt-0.5 line-clamp-2">
            {props.item.description}
          </Text>
        )}
      </View>
      <View
        role="button"
        accessible
        accessibilityLabel="关闭通知"
        onPress={handleDismiss}
        class="pointer-events-auto p-1 rounded-[6px] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] shrink-0"
      >
        <Icon name="x" size={12} color={dark() ? "#98989D" : "#5C5C62"} />
      </View>
    </View>
  );
}

export function UiToastStack(props: {
  items: ToastNotice[];
  onDismiss: (id: string) => void;
}) {
  return (
    <View class="pointer-events-none absolute right-3.5 bottom-10 flex-col gap-2 max-w-[320px]">
      {props.items.map((item) => (
        <ToastItemCard item={item} onDismiss={props.onDismiss} />
      ))}
    </View>
  );
}

export type {
  DataTableCell,
  DataTableClasses,
  DataTableColumn,
  DataTableContextMenu,
  DataTablePress,
  DataTableProps,
  DataTableRef,
  DataTableSort,
};

export function AppleDataTable<T = Record<string, unknown>>(props: DataTableProps<T>) {
  const defaultClasses: DataTableClasses = {
    root: `flex-1 min-h-0 rounded-[12px] overflow-hidden ${cardSurfaceClass()}`,
    header: "bg-black/[0.025] dark:bg-white/[0.04] border-b border-black/[0.07] dark:border-white/[0.09]",
    headerCell:
      "px-2.5 text-[11.5px] font-semibold text-[#515156] dark:text-[#98989D] hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7] hover:bg-black/[0.045] dark:hover:bg-white/[0.065] transition-colors",
    headerCellSorted: "text-[#1D1D1F] dark:text-[#F5F5F7] bg-black/[0.03] dark:bg-white/[0.05]",
    sortIndicator: "ml-0.5 opacity-80",
    sortAscending: "text-[#8E8E93] selected:text-[#007AFF] dark:selected:text-[#0A84FF]",
    sortDescending: "text-[#8E8E93] selected:text-[#007AFF] dark:selected:text-[#0A84FF]",
    resizeHandle: "bg-black/[0.06] dark:bg-white/[0.08]",
    row: "border-b border-black/[0.035] dark:border-white/[0.045] transition-colors",
    rowOdd: "bg-black/[0.018] dark:bg-white/[0.022]",
    rowHover: "bg-black/[0.045] dark:bg-white/[0.065]",
    rowSelected: "bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/[0.20]",
    rowActive: "bg-[#007AFF]/[0.09] dark:bg-[#0A84FF]/[0.15]",
    cell: "px-2.5 text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7]",
    empty: "flex-1 items-center justify-center p-6",
  };

  return (
    <DataTable<T>
      rowHeight={36}
      headerHeight={32}
      stripe
      resizableColumns
      movableColumns={false}
      columnSelectable={false}
      fontSize={12.5}
      {...props}
      classes={{ ...defaultClasses, ...(props.classes ?? {}) }}
    />
  );
}

export const UiDataTable = AppleDataTable;

export type {
  EditorClasses,
  EditorCompletionItem,
  EditorCompletionRequest,
  EditorContextMenuEvent,
  EditorDecoration,
  EditorDiagnostic,
  EditorHoverEvent,
  EditorPosition,
  EditorRange,
  EditorProps,
  EditorRef,
  EditorSearch,
  EditorSearchResult,
  ResizablePanelGroupProps,
  ResizablePanelProps,
  TreeEntry,
  TreeItem,
  TreeProps,
  TreeRef,
};

export function UiSplitPaneGroup(props: ResizablePanelGroupProps & { hairline?: boolean }) {
  const isVertical = () => props.axis === "vertical";
  return (
    <ResizablePanelGroup
      {...props}
      handleClass={
        props.hairline
          ? isVertical()
            ? "h-[5px] bg-transparent hover:bg-[#007AFF]/14 active:bg-[#007AFF]/22 transition-colors"
            : "w-[5px] bg-transparent hover:bg-[#007AFF]/14 active:bg-[#007AFF]/22 transition-colors"
          : isVertical()
            ? "h-[9px] bg-black/[0.03] dark:bg-white/[0.03] group-hover:bg-[#007AFF]/14 group-active:bg-[#007AFF]/22 transition-colors"
            : "w-[9px] bg-black/[0.03] dark:bg-white/[0.03] group-hover:bg-[#007AFF]/14 group-active:bg-[#007AFF]/22 transition-colors"
      }
      renderHandle={(ctx) => {
        const active = ctx.state !== "idle";
        if (props.hairline) {
          if (ctx.axis === "vertical") {
            return (
              <View class="h-[5px] w-full items-center justify-center">
                <View
                  class={`w-full h-[1px] transition-colors ${
                    active ? "bg-[#007AFF] dark:bg-[#0A84FF]" : "bg-black/[0.08] dark:bg-white/[0.10]"
                  }`}
                />
              </View>
            );
          }
          return (
            <View class="w-[5px] h-full items-center justify-center">
              <View
                class={`h-full w-[1px] flex-1 transition-colors ${
                  active ? "bg-[#007AFF] dark:bg-[#0A84FF]" : "bg-black/[0.08] dark:bg-white/[0.10]"
                }`}
              />
            </View>
          );
        }
        if (ctx.axis === "vertical") {
          return (
            <View class="h-[9px] w-full items-center justify-center">
              <View class="w-full h-[1px] bg-black/[0.09] dark:bg-white/[0.11] items-center justify-center">
                <View
                  class={`h-[4px] w-12 rounded-full transition-colors ${
                    active ? "bg-[#007AFF] dark:bg-[#0A84FF]" : "bg-[#8E8E93] dark:bg-[#98989D]"
                  }`}
                />
              </View>
            </View>
          );
        }
        return (
          <View class="w-[9px] h-full items-center justify-center">
            <View class="h-full w-[1px] bg-black/[0.09] dark:bg-white/[0.11] items-center justify-center">
              <View
                class={`w-[4px] h-9 rounded-full transition-colors ${
                  active ? "bg-[#007AFF] dark:bg-[#0A84FF]" : "bg-[#8E8E93] dark:bg-[#98989D]"
                }`}
              />
            </View>
          </View>
        );
      }}
    />
  );
}

export function UiSplitPane(props: ResizablePanelProps) {
  return <ResizablePanel {...props} />;
}

export function AppleCodeEditor(props: EditorProps) {
  const defaultClasses: EditorClasses = {
    gutter: "px-2 bg-black/[0.02] dark:bg-white/[0.025] border-r border-black/[0.05] dark:border-white/[0.06]",
    lineNumber: "text-[#8E8E93] dark:text-[#636366] text-[11px]",
    activeLineNumber: "text-[#1D1D1F] dark:text-[#F5F5F7] font-semibold",
    foldMarker: "text-[#8E8E93] hover:text-[#1D1D1F] dark:text-[#8E8E93] dark:hover:text-[#F5F5F7]",
    content: "px-2.5 py-1.5",
    activeLine: "bg-black/[0.03] dark:bg-white/[0.04]",
    selection: "bg-[#007AFF]/20 dark:bg-[#0A84FF]/30",
    searchMatch: "bg-[#FF9F0A]/28 dark:bg-[#FF9F0A]/32 rounded-[2px]",
    currentSearchMatch: "bg-[#FF9500]/55 dark:bg-[#FF9F0A]/60 rounded-[2px]",
    indentGuide: "bg-black/[0.07] dark:bg-white/[0.08]",
    placeholder: "text-[#8E8E93] dark:text-[#636366]",
    matchingBracket: "bg-[#007AFF]/12 dark:bg-[#0A84FF]/20 border border-[#007AFF]/35 dark:border-[#0A84FF]/45 rounded-[2px]",
    foldPlaceholder: "text-[#8E8E93] bg-black/[0.05] dark:bg-white/[0.08] rounded-[3px] px-1 text-[10.5px]",
    diagnosticError: "text-[#FF3B30] dark:text-[#FF453A]",
    diagnosticWarning: "text-[#FF9500] dark:text-[#FF9F0A]",
    diagnosticInfo: "text-[#007AFF] dark:text-[#0A84FF]",
    diagnosticHint: "text-[#8E8E93]",
    completionMenu: "rounded-[10px] border border-black/[0.10] dark:border-white/[0.14] bg-white dark:bg-[#242427] shadow-[0_12px_30px_rgba(0,0,0,0.20)] py-1 px-1",
    completionItem: "px-2 py-1 rounded-[6px] text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]",
    selectedCompletionItem: "bg-[#007AFF]/14 dark:bg-[#0A84FF]/24 text-[#1D1D1F] dark:text-[#F5F5F7]",
    completionMatch: "font-semibold text-[#007AFF] dark:text-[#0A84FF]",
    completionDetail: "text-[10.5px] font-mono text-[#6E6E73] dark:text-[#98989D]",
    completionKind: "text-[10px] font-medium text-[#8E8E93]",
    completionDocumentation: "rounded-[10px] border border-black/[0.10] dark:border-white/[0.14] bg-white dark:bg-[#242427] shadow-[0_12px_30px_rgba(0,0,0,0.20)] p-2.5 text-[11.5px] leading-[17px] text-[#3A3A3C] dark:text-[#D1D1D6]",
  };

  return (
    <Editor
      fontSize={12}
      lineHeight={18}
      lineNumbers
      folding
      highlighting
      scrollBeyondLastLine={false}
      {...props}
      class={`flex-1 min-h-0 rounded-[8px] border border-black/[0.07] dark:border-white/[0.09] bg-[#F8F8FA] dark:bg-[#141416] text-[#1D1D1F] dark:text-[#E5E5EA] overflow-hidden ${props.class ?? ""}`}
      classes={{ ...defaultClasses, ...(props.classes ?? {}) }}
    />
  );
}

export const UiCodeEditor = AppleCodeEditor;

export function UiTree(props: TreeProps) {
  return (
    <Tree
      listClass="p-1.5 flex-col gap-0.5"
      itemClass="group rounded-[7px] px-2 py-1 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] selected:bg-[#007AFF]/[0.13] dark:selected:bg-[#0A84FF]/[0.20] transition-colors"
      {...props}
    />
  );
}
