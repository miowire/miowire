import { colorScheme, setTheme, type TextStyle, type Theme } from "nsh";
import themeJson from "../../theme.json";
import { preferences } from "../store/miowireStore";
import type { AccentPresetId } from "../types/miowire";

export interface AccentPreset {
  id: AccentPresetId;
  label: string;
  swatchLight: string;
  swatchDark: string;
  solidLight: string;
  solidDark: string;
  iconLight: string;
  iconDark: string;
  softLight: string;
  softDark: string;
  primaryLight: string;
  primaryDark: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  {
    id: "blue",
    label: "蓝色",
    swatchLight: "#007AFF",
    swatchDark: "#0A84FF",
    solidLight: "#007AFF",
    solidDark: "#0A84FF",
    iconLight: "#007AFF",
    iconDark: "#0A84FF",
    softLight: "rgba(0, 122, 255, 0.12)",
    softDark: "rgba(10, 132, 255, 0.18)",
    primaryLight: "#007AFF",
    primaryDark: "#0A84FF",
  },
  {
    id: "graphite",
    label: "石墨灰",
    swatchLight: "#6E6E73",
    swatchDark: "#8E8E93",
    solidLight: "#636366",
    solidDark: "#7C7C82",
    iconLight: "#1D1D1F",
    iconDark: "#F5F5F7",
    softLight: "rgba(110, 110, 115, 0.14)",
    softDark: "rgba(142, 142, 147, 0.22)",
    primaryLight: "#636366",
    primaryDark: "#7C7C82",
  },
  {
    id: "purple",
    label: "紫色",
    swatchLight: "#8764B8",
    swatchDark: "#A183CB",
    solidLight: "#8764B8",
    solidDark: "#A183CB",
    iconLight: "#8764B8",
    iconDark: "#A183CB",
    softLight: "rgba(135, 100, 184, 0.14)",
    softDark: "rgba(161, 131, 203, 0.22)",
    primaryLight: "#8764B8",
    primaryDark: "#A183CB",
  },
  {
    id: "orange",
    label: "橙色",
    swatchLight: "#FF9500",
    swatchDark: "#FF9F0A",
    solidLight: "#FF9500",
    solidDark: "#FF9F0A",
    iconLight: "#D97706",
    iconDark: "#FF9F0A",
    softLight: "rgba(255, 149, 0, 0.14)",
    softDark: "rgba(255, 159, 10, 0.18)",
    primaryLight: "#D97706",
    primaryDark: "#FF9F0A",
  },
  {
    id: "green",
    label: "绿色",
    swatchLight: "#28A745",
    swatchDark: "#30D158",
    solidLight: "#28A745",
    solidDark: "#30D158",
    iconLight: "#248A3D",
    iconDark: "#30D158",
    softLight: "rgba(40, 167, 69, 0.13)",
    softDark: "rgba(48, 209, 88, 0.18)",
    primaryLight: "#248A3D",
    primaryDark: "#30D158",
  },
];

export const TABULAR_NUMS_STYLE: TextStyle = {
  fontVariant: ["tabular-nums"],
};

const BASE_THEME: Theme = themeJson as Theme;

export function isDarkAppearance(): boolean {
  const pref = preferences().appearance;
  return pref === "dark" || (pref === "system" && colorScheme() === "dark");
}

export function useAccentPalette() {
  const dark = isDarkAppearance();
  const id = preferences().accentColor ?? "blue";
  const preset = ACCENT_PRESETS.find((p) => p.id === id) ?? ACCENT_PRESETS[0]!;
  return {
    id: preset.id,
    dark,
    swatch: dark ? preset.swatchDark : preset.swatchLight,
    solid: dark ? preset.solidDark : preset.solidLight,
    icon: dark ? preset.iconDark : preset.iconLight,
    softBg: dark ? preset.softDark : preset.softLight,
  };
}

export function applyAccentTheme(accentId: AccentPresetId): void {
  const preset = ACCENT_PRESETS.find((p) => p.id === accentId) ?? ACCENT_PRESETS[0]!;
  if (preset.id === "blue") {
    setTheme(null);
    return;
  }
  setTheme({
    cssVars: {
      theme: BASE_THEME.cssVars.theme,
      light: {
        ...BASE_THEME.cssVars.light,
        primary: preset.primaryLight,
        ring: preset.primaryLight,
        "sidebar-primary": preset.primaryLight,
        "sidebar-ring": preset.primaryLight,
      },
      dark: {
        ...BASE_THEME.cssVars.dark,
        primary: preset.primaryDark,
        ring: preset.primaryDark,
        "sidebar-primary": preset.primaryDark,
        "sidebar-ring": preset.primaryDark,
      },
    },
  });
}
