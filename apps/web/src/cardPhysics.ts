// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

export const cardPhysics = {
  mass: 1, stiffness: 320, damping: 28, step: 1 / 240, maxFrame: .05,
  mouseThreshold: 5, touchThreshold: 8, perspective: 680,
  dragScale: 1.09, maxTilt: 12, maxTwist: 5, speedToTilt: 8, velocityDecay: 60,
  hoverLift: 26, hoverScale: 1.12, neighborShift: 11,
  handPanEdge: 28, handPanSpeed: 540,
  entryStagger: 35, exitStagger: 30,
  returnDuration: 245, touchdownDuration: 140, revokedDuration: 300, zoneLegDuration: 325, zoneMaxDuration: 850,
} as const;

export const motionReduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export type SpringAxis = { value: number; velocity: number };
export const spring = (value: number): SpringAxis => ({ value, velocity: 0 });
export const physicsStep = (seconds: number) => Math.max(0, Math.min(seconds, cardPhysics.maxFrame));

// Symplectic Euler with bounded substeps keeps pointer and layout springs alike
// at 60/120/144 Hz and prevents a background tab from integrating a long pause.
export function stepSpring(axis: SpringAxis, target: number, dtSeconds: number): boolean {
  const dt = physicsStep(dtSeconds);
  const count = Math.ceil(dt / cardPhysics.step);
  const h = count ? dt / count : 0;
  for (let i = 0; i < count; i++) {
    const force = (target - axis.value) * cardPhysics.stiffness - axis.velocity * cardPhysics.damping;
    axis.velocity += force / cardPhysics.mass * h;
    axis.value += axis.velocity * h;
  }
  if (Math.abs(axis.value - target) < .001 && Math.abs(axis.velocity) < .015) {
    axis.value = target;
    axis.velocity = 0;
    return false;
  }
  return true;
}
