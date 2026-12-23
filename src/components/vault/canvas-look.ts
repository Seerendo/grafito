import type { CSSProperties } from "react";
import {
  CANVAS_COLUMNS,
  CANVAS_ROW,
  type Canvas,
  type CanvasColor,
  type CanvasPattern,
} from "@/domain/vault/app-canvas";

/** How the canvas of an application is painted, and where the pointer is on it. */

const TINT: Record<CanvasColor, string | undefined> = {
  none: undefined,
  surface: "var(--color-elevated)",
  blue: tint(1),
  orange: tint(2),
  green: tint(3),
  yellow: tint(4),
  pink: tint(5),
  violet: tint(7),
  red: tint(8),
};
function tint(color: number) {
  return `color-mix(in oklab, var(--chart-${color}) 14%, var(--color-bg))`;
}
const INK = "color-mix(in oklab, var(--color-fg) 14%, transparent)";
const PATTERN: Record<CanvasPattern, CSSProperties> = {
  none: {},
  dots: {
    backgroundImage: `radial-gradient(${INK} 1.2px, transparent 1.2px)`,
    backgroundSize: "16px 16px",
  },
  squares: {
    backgroundImage: `linear-gradient(${INK} 1px, transparent 1px), linear-gradient(90deg, ${INK} 1px, transparent 1px)`,
    backgroundSize: "32px 32px",
  },
  lines: {
    backgroundImage: `linear-gradient(${INK} 1px, transparent 1px)`,
    backgroundSize: "100% 32px",
  },
  fade: {
    backgroundImage:
      "linear-gradient(160deg, color-mix(in oklab, var(--color-fg) 9%, transparent), transparent 60%)",
  },
};
export const canvasLook = ({ color, pattern }: Canvas): CSSProperties => ({
  backgroundColor: TINT[color],
  ...PATTERN[pattern],
});

/** Where on the canvas something is let go. */
export function spotUnder(canvas: HTMLElement, at: { clientX: number; clientY: number }) {
  const box = canvas.getBoundingClientRect();
  if (at.clientX < box.left || at.clientX > box.right) return null;
  if (at.clientY < box.top || at.clientY > box.bottom) return null;
  return {
    x: Math.round(((at.clientX - box.left) / box.width) * CANVAS_COLUMNS),
    y: Math.round((at.clientY - box.top) / CANVAS_ROW),
  };
}
