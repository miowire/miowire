import { reduceMotion, type Motion } from "nsh";

export const MOTION_DURATION = {
  instant: 120,
  fast: 180,
  base: 240,
  slow: 320,
} as const;

export const MOTION_SPRING = {
  selection: { stiffness: 340, damping: 26, mass: 0.85 },
  settle: { stiffness: 360, damping: 28, mass: 0.82 },
  panel: { stiffness: 360, damping: 30, mass: 0.88 },
} as const;

export const POPUP_SURFACE_CLASS =
  "rounded-[11px] bg-white dark:bg-[#28282B] border border-black/[0.10] dark:border-white/[0.14] shadow-[0_10px_28px_rgba(0,0,0,0.22)] dark:shadow-[0_14px_34px_rgba(0,0,0,0.55)] p-1";

export const POPUP_TRANSITION_CLASS =
  "transition-all duration-150 motion-reduce:transition-none";

export const POPUP_MOTION_PROPS = {
  popupStartingClass: "opacity-0 scale-[0.96] -translate-y-1",
  popupEndingClass: "opacity-0 scale-[0.97] -translate-y-0.5",
} as const;

/**
 * Single-shot Down-up glyph swap matching Apple SF Symbols Replace semantics.
 */
export function playGlyphReplace(motion: Motion): void {
  if (reduceMotion()) {
    motion.reset();
    return;
  }
  void motion.play({
    keyframes: [
      { opacity: 0.2, scale: 0.72 },
      { opacity: 1, scale: 1.08, offset: 0.65 },
      { opacity: 1, scale: 1 },
    ],
    duration: MOTION_DURATION.base,
  });
}

/**
 * Subtle single-shot acknowledgement bounce when toggling the primary engine pill.
 */
export function playActionAck(motion: Motion): void {
  if (reduceMotion()) {
    return;
  }
  void motion.play({
    keyframes: [
      { scale: 1 },
      { scale: 1.03, offset: 0.45 },
      { scale: 1 },
    ],
    duration: MOTION_DURATION.fast,
  });
}
