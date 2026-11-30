// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { cardPhysics, motionReduced, spring, stepSpring, type SpringAxis } from "./cardPhysics";
import type { ArcSlot } from "./handArcGeometry";
import { draggedPose } from "./useCardDrag";

type Values = ArcSlot & { scale: number; tilt: number; pitch: number };
type Axes = { [K in keyof Values]: SpringAxis };
export type ArcMotion = {
  node: HTMLElement; button: HTMLElement; axes: Axes; target: Values; base: number;
  phase: "idle" | "entering" | "exiting" | "settling"; start: number;
};
const keys = ["x", "y", "angle", "scale", "tilt", "pitch"] as const;

export function arcPose(slot: ArcSlot, scale = 1): Values {
  return { ...slot, scale, tilt: 0, pitch: 0 };
}

export function edgePose(slot: ArcSlot, cardWidth: number, exit: boolean): Values {
  return { x: -cardWidth * .8, y: slot.y + (exit ? 9 : 5), angle: exit ? -.18 : -.13,
    tilt: exit ? -8 : -10, pitch: exit ? 3 : -3, scale: .95 };
}

export function createArcMotion(node: HTMLElement, button: HTMLElement, start: Values, entering: boolean, delay: number): ArcMotion {
  return { node, button, base: start.x, axes: {
    x: spring(start.x), y: spring(start.y), angle: spring(start.angle), scale: spring(start.scale),
    tilt: spring(start.tilt), pitch: spring(start.pitch),
  }, target: start, phase: entering ? "entering" : "idle", start: performance.now() + delay };
}

export function redirectRevokedDrag(motion: ArcMotion, rect: DOMRect, baseCenterY: number) {
  const pose = draggedPose(motion.button);
  if (!pose) return false;
  const values = { x: pose.centerX - rect.left, y: pose.centerY - baseCenterY, angle: pose.angle,
    scale: pose.scale, tilt: pose.tiltY, pitch: pose.tiltX };
  for (const key of keys) motion.axes[key] = spring(values[key]);
  return true;
}

export function paintArc(motion: ArcMotion) {
  const { node, button, axes, base } = motion;
  button.style.transform = `translate3d(${axes.x.value - base}px,${axes.y.value}px,0) perspective(${cardPhysics.perspective}px) rotateX(${axes.pitch.value}deg) rotateY(${axes.tilt.value}deg) rotateZ(${axes.angle.value}rad) scale(${axes.scale.value})`;
  const lift = Math.max(0, Math.min(1, (axes.scale.value - 1) / (cardPhysics.hoverScale - 1)));
  button.style.setProperty("--card-lift", String(lift));
  button.style.setProperty("--card-light-x", (43 + Math.sin(axes.angle.value) * 32 + axes.tilt.value) + "%");
  button.style.setProperty("--card-light-y", (25 + axes.pitch.value) + "%");
  button.style.setProperty("--card-sheen", String(.045 + .065 * lift));
  node.dataset.arcPhase = motion.phase;
}

export function advanceArc(motion: ArcMotion, now: number, seconds: number, instant: boolean): boolean {
  if (!instant && now < motion.start) return true;
  let running = false;
  for (const key of keys) {
    if (instant) motion.axes[key] = spring(motion.target[key]);
    else if (stepSpring(motion.axes[key], motion.target[key], seconds)) running = true;
  }
  if (!running && motion.phase !== "exiting") motion.phase = "idle";
  paintArc(motion);
  return running;
}

export function noArcAnimation() {
  return document.hidden || motionReduced();
}
