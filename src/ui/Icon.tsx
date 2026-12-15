import { Canvas, Path2D, createAnimatedValue, effect, reduceMotion, token, type Tokens } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import { useAccentPalette } from "./theme";

export type IconName =
  | "gauge"
  | "sliders"
  | "appWindow"
  | "filter"
  | "activity"
  | "settings"
  | "play"
  | "pause"
  | "plus"
  | "search"
  | "chevronDown"
  | "chevronRight"
  | "chevronLeft"
  | "chevronUp"
  | "check"
  | "x"
  | "trash"
  | "copy"
  | "clock"
  | "shield"
  | "shieldAlert"
  | "lock"
  | "unlock"
  | "arrowDown"
  | "arrowUp"
  | "gitBranch"
  | "code"
  | "layers"
  | "moreHorizontal"
  | "zap"
  | "wifiOff"
  | "rotateCcw"
  | "folder"
  | "file"
  | "info"
  | "columns"
  | "rows"
  | "list"
  | "send"
  | "edit"
  | "download"
  | "upload"
  | "save"
  | "wrapText"
  | "image"
  | "globe"
  | "square";

export type TokenColorKey = {
  [K in keyof Tokens]: Tokens[K] extends string ? K : never;
}[keyof Tokens];

export interface IconProps {
  name: IconName;
  size?: number;
  tone?: TokenColorKey;
  color?: string;
  strokeWidth?: number;
  class?: string;
}

type ShapeSpec =
  | { kind: "path"; d: string; fill?: boolean }
  | { kind: "circle"; cx: number; cy: number; r: number; fill?: boolean }
  | { kind: "rect"; x: number; y: number; w: number; h: number; rx?: number; fill?: boolean };

const ICON_SHAPES: Record<IconName, ShapeSpec[]> = {
  gauge: [
    { kind: "path", d: "M12 14l4-4" },
    { kind: "path", d: "M3.34 19a10 10 0 1 1 17.32 0" },
    { kind: "circle", cx: 12, cy: 14, r: 1.5, fill: true },
  ],
  sliders: [
    { kind: "path", d: "M4 21v-7" },
    { kind: "path", d: "M4 10V3" },
    { kind: "path", d: "M12 21v-9" },
    { kind: "path", d: "M12 8V3" },
    { kind: "path", d: "M20 21v-5" },
    { kind: "path", d: "M20 12V3" },
    { kind: "path", d: "M2 14h4" },
    { kind: "path", d: "M10 8h4" },
    { kind: "path", d: "M18 16h4" },
  ],
  appWindow: [
    { kind: "rect", x: 3, y: 4, w: 18, h: 16, rx: 3 },
    { kind: "path", d: "M3 9h18" },
    { kind: "circle", cx: 6.5, cy: 6.5, r: 0.8, fill: true },
    { kind: "circle", cx: 9.5, cy: 6.5, r: 0.8, fill: true },
  ],
  filter: [
    { kind: "path", d: "M22 3H2l8 9.46V19l4 2v-8.54L22 3z" },
  ],
  activity: [
    { kind: "path", d: "M22 12h-4l-3 9L9 3l-3 9H2" },
  ],
  settings: [
    { kind: "circle", cx: 12, cy: 12, r: 3 },
    {
      kind: "path",
      d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
    },
  ],
  play: [
    { kind: "path", d: "M7 5l12 7-12 7V5z", fill: true },
  ],
  pause: [
    { kind: "rect", x: 6, y: 5, w: 4, h: 14, rx: 1, fill: true },
    { kind: "rect", x: 14, y: 5, w: 4, h: 14, rx: 1, fill: true },
  ],
  plus: [
    { kind: "path", d: "M12 5v14" },
    { kind: "path", d: "M5 12h14" },
  ],
  search: [
    { kind: "circle", cx: 11, cy: 11, r: 7 },
    { kind: "path", d: "m20 20-3.5-3.5" },
  ],
  chevronDown: [{ kind: "path", d: "m6 9 6 6 6-6" }],
  chevronRight: [{ kind: "path", d: "m9 6 6 6-6 6" }],
  chevronLeft: [{ kind: "path", d: "m15 18-6-6 6-6" }],
  chevronUp: [{ kind: "path", d: "m18 15-6-6-6 6" }],
  check: [{ kind: "path", d: "m5 12 4.5 4.5L19 7" }],
  x: [
    { kind: "path", d: "m18 6-12 12" },
    { kind: "path", d: "m6 6 12 12" },
  ],
  trash: [
    { kind: "path", d: "M3 6h18" },
    { kind: "path", d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" },
    { kind: "path", d: "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" },
  ],
  copy: [
    { kind: "rect", x: 9, y: 9, w: 11, h: 11, rx: 2 },
    { kind: "path", d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" },
  ],
  clock: [
    { kind: "circle", cx: 12, cy: 12, r: 9 },
    { kind: "path", d: "M12 7v5l3 2" },
  ],
  shield: [
    { kind: "path", d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" },
  ],
  shieldAlert: [
    { kind: "path", d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" },
    { kind: "path", d: "M12 8v4" },
    { kind: "circle", cx: 12, cy: 16, r: 0.9, fill: true },
  ],
  lock: [
    { kind: "rect", x: 5, y: 11, w: 14, h: 10, rx: 2 },
    { kind: "path", d: "M8 11V7a4 4 0 0 1 8 0v4" },
  ],
  unlock: [
    { kind: "rect", x: 5, y: 11, w: 14, h: 10, rx: 2 },
    { kind: "path", d: "M8 11V7a4 4 0 0 1 7.6-1.7" },
  ],
  arrowDown: [
    { kind: "path", d: "M12 5v14" },
    { kind: "path", d: "m18 13-6 6-6-6" },
  ],
  arrowUp: [
    { kind: "path", d: "M12 19V5" },
    { kind: "path", d: "m6 11 6-6 6 6" },
  ],
  gitBranch: [
    { kind: "path", d: "M6 3v12" },
    { kind: "circle", cx: 18, cy: 6, r: 3 },
    { kind: "circle", cx: 6, cy: 18, r: 3 },
    { kind: "path", d: "M18 9a9 9 0 0 1-9 9" },
  ],
  code: [
    { kind: "path", d: "m16 18 6-6-6-6" },
    { kind: "path", d: "m8 6-6 6 6 6" },
  ],
  layers: [
    { kind: "path", d: "M12 3l9 4.5-9 4.5-9-4.5Z" },
    { kind: "path", d: "M3 12l9 4.5 9-4.5" },
    { kind: "path", d: "M3 16.5L12 21l9-4.5" },
  ],
  moreHorizontal: [
    { kind: "circle", cx: 6, cy: 12, r: 1.4, fill: true },
    { kind: "circle", cx: 12, cy: 12, r: 1.4, fill: true },
    { kind: "circle", cx: 18, cy: 12, r: 1.4, fill: true },
  ],
  zap: [
    { kind: "path", d: "M13 2 3 14h9l-1 8 10-12h-9l1-8z" },
  ],
  wifiOff: [
    { kind: "path", d: "M2 2l20 20" },
    { kind: "path", d: "M8.5 16.5a5 5 0 0 1 7 0" },
    { kind: "path", d: "M5 12.859a10 10 0 0 1 5.17-2.69" },
    { kind: "path", d: "M19 12.859a10 10 0 0 0-2.007-1.523" },
    { kind: "circle", cx: 12, cy: 20, r: 1, fill: true },
  ],
  rotateCcw: [
    { kind: "path", d: "M3 12a9 9 0 1 0 3-6.7L3 8" },
    { kind: "path", d: "M3 3v5h5" },
  ],
  folder: [
    { kind: "path", d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" },
  ],
  file: [
    { kind: "path", d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" },
    { kind: "path", d: "M14 2v4a2 2 0 0 0 2 2h4" },
  ],
  info: [
    { kind: "circle", cx: 12, cy: 12, r: 9 },
    { kind: "path", d: "M12 16v-4" },
    { kind: "circle", cx: 12, cy: 8, r: 0.9, fill: true },
  ],
  columns: [
    { kind: "rect", x: 3, y: 4, w: 18, h: 16, rx: 2 },
    { kind: "path", d: "M12 4v16" },
  ],
  rows: [
    { kind: "rect", x: 3, y: 4, w: 18, h: 16, rx: 2 },
    { kind: "path", d: "M3 12h18" },
  ],
  list: [
    { kind: "path", d: "M8 6h13" },
    { kind: "path", d: "M8 12h13" },
    { kind: "path", d: "M8 18h13" },
    { kind: "circle", cx: 4, cy: 6, r: 0.9, fill: true },
    { kind: "circle", cx: 4, cy: 12, r: 0.9, fill: true },
    { kind: "circle", cx: 4, cy: 18, r: 0.9, fill: true },
  ],
  send: [
    { kind: "path", d: "m22 2-7 20-4-9-9-4Z" },
    { kind: "path", d: "M22 2 11 13" },
  ],
  edit: [
    { kind: "path", d: "M12 20h9" },
    { kind: "path", d: "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" },
  ],
  download: [
    { kind: "path", d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" },
    { kind: "path", d: "m7 10 5 5 5-5" },
    { kind: "path", d: "M12 15V3" },
  ],
  upload: [
    { kind: "path", d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" },
    { kind: "path", d: "m17 8-5-5-5 5" },
    { kind: "path", d: "M12 3v12" },
  ],
  wrapText: [
    { kind: "path", d: "M3 6h18" },
    { kind: "path", d: "M3 12h15a3 3 0 1 1 0 6h-4" },
    { kind: "path", d: "m16 16-2 2 2 2" },
    { kind: "path", d: "M3 18h7" },
  ],
  image: [
    { kind: "rect", x: 3, y: 3, w: 18, h: 18, rx: 2 },
    { kind: "circle", cx: 9, cy: 9, r: 2 },
    { kind: "path", d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" },
  ],
  globe: [
    { kind: "circle", cx: 12, cy: 12, r: 9 },
    { kind: "path", d: "M3 12h18" },
    { kind: "path", d: "M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z" },
  ],
  square: [
    { kind: "rect", x: 6, y: 6, w: 12, h: 12, rx: 2, fill: true },
  ],
  save: [
    { kind: "path", d: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" },
    { kind: "path", d: "M17 21v-8H7v8" },
    { kind: "path", d: "M7 3v5h8" },
  ],
};

export function Icon(props: IconProps) {
  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        const col = props.color ?? token(props.tone ?? "foreground");
        const s = Math.min(dim.width, dim.height) / 24;
        cx.scale(s, s);
        cx.strokeStyle = col;
        cx.fillStyle = col;
        cx.lineWidth = strokeWidth();
        cx.lineCap = "round";
        cx.lineJoin = "round";

        for (const item of ICON_SHAPES[props.name]) {
          if (item.kind === "path") {
            const p = new Path2D(item.d);
            if (item.fill) cx.fill(p);
            else cx.stroke(p);
          } else if (item.kind === "circle") {
            cx.beginPath();
            cx.arc(item.cx, item.cy, item.r, 0, Math.PI * 2);
            if (item.fill) cx.fill();
            else cx.stroke();
          } else {
            cx.beginPath();
            cx.roundRect(item.x, item.y, item.w, item.h, item.rx ?? 2);
            if (item.fill) cx.fill();
            else cx.stroke();
          }
        }
      }}
    />
  );
}

/** Apple-style squircle brand mark with soft depth matching MioBox app icon proportions. */
export function MioWireEmblem(props: { size?: number }) {
  const size = () => props.size ?? 56;
  return (
    <Canvas
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        const s = Math.min(dim.width, dim.height) / 48;
        cx.scale(s, s);

        const accent = useAccentPalette();
        const grad = cx.createLinearGradient(0, 0, 48, 48);
        grad.addColorStop(0, accent.solid);
        grad.addColorStop(1, accent.dark ? "#1B3B73" : "#0051B8");

        cx.fillStyle = grad;
        cx.beginPath();
        cx.roundRect(0, 0, 48, 48, 12.5);
        cx.fill();

        // Subtle inner highlight border
        cx.strokeStyle = "rgba(255,255,255,0.22)";
        cx.lineWidth = 1;
        cx.beginPath();
        cx.roundRect(0.6, 0.6, 46.8, 46.8, 12);
        cx.stroke();

        cx.strokeStyle = "#FFFFFF";
        cx.lineWidth = 3.1;
        cx.lineCap = "round";
        cx.lineJoin = "round";

        // Dual-direction pipe waves
        cx.beginPath();
        cx.moveTo(11, 17.5);
        cx.bezierCurveTo(18, 17.5, 20, 12, 27, 12);
        cx.lineTo(35, 12);
        cx.stroke();

        cx.beginPath();
        cx.moveTo(31, 8.5);
        cx.lineTo(36, 12);
        cx.lineTo(31, 15.5);
        cx.stroke();

        cx.beginPath();
        cx.moveTo(37, 30.5);
        cx.bezierCurveTo(30, 30.5, 28, 36, 21, 36);
        cx.lineTo(13, 36);
        cx.stroke();

        cx.beginPath();
        cx.moveTo(17, 32.5);
        cx.lineTo(12, 36);
        cx.lineTo(17, 39.5);
        cx.stroke();

        // Center valve node
        cx.fillStyle = "#FFFFFF";
        cx.beginPath();
        cx.arc(24, 24, 3.5, 0, Math.PI * 2);
        cx.fill();
      }}
    />
  );
}

export type AnimatedNavIconKind =
  | "gauge"
  | "sliders"
  | "appWindow"
  | "filter"
  | "activity"
  | "layers"
  | "send"
  | "settings";

export interface AnimatedNavIconProps {
  kind: AnimatedNavIconKind;
  size?: number;
  tone?: TokenColorKey;
  color?: string;
  strokeWidth?: number;
  class?: string;
  trigger: () => number;
}

function setupNavIconCanvas(
  cx: Parameters<Parameters<typeof Canvas>[0]["draw"]>[0],
  dim: { width: number; height: number },
  color: string | undefined,
  tone: TokenColorKey | undefined,
  strokeWidth: number,
  insetRatio = 0.04,
) {
  const col = color ?? token(tone ?? "foreground");
  const scaleFactor = 1 - insetRatio * 2;
  const s = (Math.min(dim.width, dim.height) / 24) * scaleFactor;
  cx.translate(dim.width * insetRatio, dim.height * insetRatio);
  cx.scale(s, s);
  cx.strokeStyle = col;
  cx.fillStyle = col;
  cx.lineWidth = strokeWidth;
  cx.lineCap = "round";
  cx.lineJoin = "round";
}

function AnimatedGaugeIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const needleRad = createAnimatedValue(0);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      needleRad.set(0);
      return;
    }
    void needleRad.keyframes(
      [0, { offset: 0.32, value: -1.55 }, { offset: 0.72, value: 0.48 }, { offset: 0.88, value: -0.14 }, 0],
      { duration: 520 },
    );
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth());
        cx.stroke(new Path2D("M3.34 19a10 10 0 1 1 17.32 0"));

        cx.save();
        cx.translate(12, 14);
        cx.rotate(needleRad);
        cx.beginPath();
        cx.moveTo(0, 0);
        cx.lineTo(4, -4);
        cx.stroke();
        cx.restore();

        cx.beginPath();
        cx.arc(12, 14, 1.5, 0, Math.PI * 2);
        cx.fill();
      }}
    />
  );
}

function AnimatedSlidersIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const phase = createAnimatedValue(0);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      phase.set(0);
      return;
    }
    void phase.keyframes(
      [0, { offset: 0.38, value: 1 }, { offset: 0.74, value: -0.32 }, 0],
      { duration: 480 },
    );
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth());
        // Full vertical tracks softly attenuated; sliding fader bars travel in counter-phase
        cx.save();
        cx.globalAlpha = 0.42;
        cx.stroke(new Path2D("M4 21V3M12 21V3M20 21V3"));
        cx.restore();

        cx.save();
        cx.translate(0, phase.mul(-3.2));
        cx.stroke(new Path2D("M2 14h4"));
        cx.restore();

        cx.save();
        cx.translate(0, phase.mul(3.6));
        cx.stroke(new Path2D("M10 8h4"));
        cx.restore();

        cx.save();
        cx.translate(0, phase.mul(-2.8));
        cx.stroke(new Path2D("M18 16h4"));
        cx.restore();
      }}
    />
  );
}

function AnimatedAppWindowIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const lift = createAnimatedValue(0);
  const dotScale1 = createAnimatedValue(1);
  const dotScale2 = createAnimatedValue(1);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      lift.set(0);
      dotScale1.set(1);
      dotScale2.set(1);
      return;
    }
    void lift.keyframes(
      [0, { offset: 0.36, value: -1.8 }, { offset: 0.72, value: 0.35 }, 0],
      { duration: 460 },
    );
    void dotScale1.keyframes(
      [1, { offset: 0.34, value: 1.55 }, { offset: 0.72, value: 0.85 }, 1],
      { duration: 420 },
    );
    void dotScale2.keyframes(
      [1, { offset: 0.2, value: 1 }, { offset: 0.54, value: 1.55 }, { offset: 0.82, value: 0.85 }, 1],
      { duration: 480 },
    );
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth(), 0.06);
        cx.save();
        cx.translate(0, lift);
        cx.beginPath();
        cx.roundRect(3, 4, 18, 16, 3);
        cx.stroke();
        cx.stroke(new Path2D("M3 9h18"));

        cx.save();
        cx.translate(6.5, 6.5);
        cx.scale(dotScale1, dotScale1);
        cx.beginPath();
        cx.arc(0, 0, 0.85, 0, Math.PI * 2);
        cx.fill();
        cx.restore();

        cx.save();
        cx.translate(9.5, 6.5);
        cx.scale(dotScale2, dotScale2);
        cx.beginPath();
        cx.arc(0, 0, 0.85, 0, Math.PI * 2);
        cx.fill();
        cx.restore();

        cx.restore();
      }}
    />
  );
}

function AnimatedFilterIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const tilt = createAnimatedValue(0);
  const dropY = createAnimatedValue(0);
  const dropAlpha = createAnimatedValue(0);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      tilt.set(0);
      dropY.set(0);
      dropAlpha.set(0);
      return;
    }
    void tilt.keyframes(
      [0, { offset: 0.26, value: -0.18 }, { offset: 0.56, value: 0.14 }, { offset: 0.82, value: -0.05 }, 0],
      { duration: 480 },
    );
    dropY.set(0);
    dropAlpha.set(0);
    void dropY.timing(3.8, { duration: 460 }).then(({ finished }) => {
      if (finished) dropY.set(0);
    });
    void dropAlpha.keyframes(
      [0, { offset: 0.35, value: 0.95 }, { offset: 0.8, value: 0.75 }, 0],
      { duration: 460 },
    );
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth(), 0.06);
        cx.save();
        cx.translate(12, 11);
        cx.rotate(tilt);
        cx.translate(-12, -11);
        cx.stroke(new Path2D("M22 3H2l8 9.46V19l4 2v-8.54L22 3z"));
        cx.restore();

        cx.save();
        cx.globalAlpha = dropAlpha;
        cx.translate(0, dropY);
        cx.beginPath();
        cx.arc(12, 17.5, 1.15, 0, Math.PI * 2);
        cx.fill();
        cx.restore();
      }}
    />
  );
}

function AnimatedActivityIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const dashOffset = createAnimatedValue(0);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      dashOffset.set(0);
      return;
    }
    dashOffset.set(48);
    void dashOffset.timing(0, { duration: 560 });
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth());
        const pulse = new Path2D("M22 12h-4l-3 9L9 3l-3 9H2");

        cx.save();
        cx.globalAlpha = 0.22;
        cx.stroke(pulse);
        cx.restore();

        cx.save();
        cx.setLineDash([48, 48]);
        cx.lineDashOffset = dashOffset;
        cx.stroke(pulse);
        cx.restore();
      }}
    />
  );
}

function AnimatedLayersIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const spread = createAnimatedValue(0);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      spread.set(0);
      return;
    }
    void spread.keyframes([0, { offset: 0.42, value: 1 }, { offset: 0.76, value: -0.18 }, 0], {
      duration: 460,
    });
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth(), 0.06);

        cx.save();
        cx.translate(0, spread.mul(-2.8));
        cx.stroke(new Path2D("M12 3l9 4.5-9 4.5-9-4.5Z"));
        cx.restore();

        cx.save();
        cx.translate(0, spread.mul(-0.35));
        cx.stroke(new Path2D("M3 12l9 4.5 9-4.5"));
        cx.restore();

        cx.save();
        cx.translate(0, spread.mul(2.5));
        cx.stroke(new Path2D("M3 16.5L12 21l9-4.5"));
        cx.restore();
      }}
    />
  );
}

function AnimatedSettingsIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const gearRad = createAnimatedValue(0);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      gearRad.set(0);
      return;
    }
    gearRad.set(0);
    void gearRad.timing(Math.PI / 2, { duration: 460 }).then(({ finished }) => {
      if (finished) gearRad.set(0);
    });
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth(), 0.06);
        cx.save();
        cx.translate(12, 12);
        cx.rotate(gearRad);
        cx.translate(-12, -12);

        cx.beginPath();
        cx.arc(12, 12, 3, 0, Math.PI * 2);
        cx.stroke();
        cx.stroke(
          new Path2D(
            "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
          ),
        );
        cx.restore();
      }}
    />
  );
}

function AnimatedSendIcon(props: Omit<AnimatedNavIconProps, "kind">) {
  const offset = createAnimatedValue(0);
  let lastTrigger = 0;

  effect(() => {
    const n = props.trigger();
    if (n <= 0 || n === lastTrigger) return;
    lastTrigger = n;
    if (reduceMotion()) {
      offset.set(0);
      return;
    }
    offset.set(0);
    void offset.timing(1, { duration: 150 }).then(({ finished }) => {
      if (!finished) return;
      void offset.spring(0, { damping: 14, stiffness: 280 });
    });
  });

  const size = () => props.size ?? 16;
  const strokeWidth = () => props.strokeWidth ?? 1.8;

  return (
    <Canvas
      class={props.class}
      style={{ width: size(), height: size() }}
      draw={(cx, dim) => {
        setupNavIconCanvas(cx, dim, props.color, props.tone, strokeWidth(), 0.06);
        cx.save();
        cx.translate(offset.mul(1.8), offset.mul(-1.8));
        cx.stroke(new Path2D("M22 2L11 13"));
        cx.stroke(new Path2D("M22 2L15 22L11 13L2 9L22 2Z"));
        cx.restore();
      }}
    />
  );
}

/** Single-shot vector animations (mirroring MioBox nav icons) for all sidebar tabs. */
export function AnimatedNavIcon(props: AnimatedNavIconProps): JSX.Element {
  switch (props.kind) {
    case "gauge":
      return <AnimatedGaugeIcon {...props} />;
    case "sliders":
      return <AnimatedSlidersIcon {...props} />;
    case "appWindow":
      return <AnimatedAppWindowIcon {...props} />;
    case "filter":
      return <AnimatedFilterIcon {...props} />;
    case "activity":
      return <AnimatedActivityIcon {...props} />;
    case "layers":
      return <AnimatedLayersIcon {...props} />;
    case "send":
      return <AnimatedSendIcon {...props} />;
    case "settings":
      return <AnimatedSettingsIcon {...props} />;
  }
}
