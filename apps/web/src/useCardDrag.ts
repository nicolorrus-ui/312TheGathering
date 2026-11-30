// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent,
  type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { prepareCardRelease } from "./boardMotion";
import type { HandArcControl } from "./CardArcLayout";
import { type CardPose, type Grip, measureGrip } from "./cardGrip";
import { cardPhysics as tuning, motionReduced, spring, stepSpring, type SpringAxis } from "./cardPhysics";
import "./card-drag.css";

export type DragCard = { cardId: string; zone: string; gameId: string;
  group: "hand" | "external" | "zone"; externalId?: string };
type Config = {
  gameId: string; scope?: string; enabled: boolean; arc: RefObject<HandArcControl | null>;
  incarnation?: (card: DragCard) => number | string | undefined;
  isPresent: (card: DragCard) => boolean; canPlay: (card: DragCard) => boolean;
  onPlay: (card: DragCard) => void; onLift: () => void;
};
type Gesture = {
  card: DragCard; scope?: string; incarnation?: number | string; returning?: Animation; resumeReturn: boolean; source: HTMLButtonElement; duel: HTMLElement; pointerId: number; grip: Grip;
  startX: number; startY: number; x: number; y: number; lastMove: number; frameTime: number;
  lifted: boolean; velocityX: number; velocityY: number; lift: SpringAxis;
  pitch: SpringAxis; yaw: SpringAxis; twist: SpringAxis; scale: SpringAxis;
  area: "dragging" | "reordering" | "playTarget"; moved: boolean;
};

const currentPoses = new WeakMap<HTMLElement, CardPose>();
export const draggedPose = (source: HTMLElement) => currentPoses.get(source);

function poseMatrix(g: Gesture) {
  const orientation = new DOMMatrix();
  orientation.m34 = -1 / tuning.perspective;
  const posed = orientation.rotateAxisAngle(1, 0, 0, g.pitch.value).rotateAxisAngle(0, 1, 0, g.yaw.value)
    .rotateAxisAngle(0, 0, 1, g.twist.value).scale(g.scale.value);
  // Blend the measured planar homography into the lifted pose. Rotating around
  // the material grip (including perspective) leaves that point fixed throughout.
  const start = 1 - g.lift.value;
  for (const key of ["m11", "m12", "m14", "m21", "m22", "m24"] as const) {
    posed[key] += (g.grip.plane[key] - posed[key]) * start;
  }
  return posed;
}

function paint(ghost: HTMLElement, g: Gesture, now: number) {
  const dt = Math.max(0, (now - g.frameTime) / 1000);
  g.frameTime = now;
  const reduced = motionReduced(), speed = Math.hypot(g.velocityX, g.velocityY);
  const decay = Math.exp(-Math.max(0, now - g.lastMove - 18) / tuning.velocityDecay);
  const gain = Math.min(tuning.speedToTilt, tuning.maxTilt / (speed || 1)) * decay;
  const pitch = reduced ? 0 : -g.velocityY * gain, yaw = reduced ? 0 : g.velocityX * gain;
  if (reduced) {
    g.lift.value = 1; g.pitch.value = 0; g.yaw.value = 0; g.twist.value = 0; g.scale.value = 1;
  } else {
    stepSpring(g.lift, 1, dt);
    stepSpring(g.pitch, pitch, dt);
    stepSpring(g.yaw, yaw, dt);
    stepSpring(g.twist, -yaw * tuning.maxTwist / tuning.maxTilt, dt);
    stepSpring(g.scale, tuning.dragScale, dt);
  }
  const matrix = poseMatrix(g);
  ghost.style.transform = `translate3d(${g.x - g.grip.x}px,${g.y - g.grip.y}px,0) ${matrix.toString()}`;
  ghost.style.setProperty("--card-light-x", (44 + 2 * g.yaw.value) + "%");
  ghost.style.setProperty("--card-light-y", (35 + 2 * g.pitch.value) + "%");
  ghost.style.setProperty("--card-sheen", String(.03 + (Math.abs(g.yaw.value) + Math.abs(g.pitch.value)) * .004));
  ghost.style.setProperty("--card-lift", String(g.lift.value));
  ghost.dataset.gripState = g.area;
  const center = matrix.transformPoint({ x: g.grip.width / 2 - g.grip.x, y: g.grip.height / 2 - g.grip.y });
  currentPoses.set(g.source, { centerX: g.x + center.x / center.w, centerY: g.y + center.y / center.w,
    width: g.grip.width, height: g.grip.height, tiltX: g.pitch.value, tiltY: g.yaw.value,
    angle: Math.atan2(matrix.m12, matrix.m11), scale: Math.hypot(matrix.m11, matrix.m12) });
  return !reduced && (g.lift.value !== 1 || Math.abs(g.pitch.value) + Math.abs(g.yaw.value) + Math.abs(g.twist.value) > .002
    || Math.abs(pitch) + Math.abs(yaw) > .002 || g.scale.value !== tuning.dragScale);
}

type Finish = "click" | "abort" | "revoked" | "returning" | "landing";
export function useCardDrag(config: Config) {
  const latest = useRef(config);
  const gesture = useRef<Gesture>(undefined);
  const [dragging, setDragging] = useState<DragCard>();
  const floating = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const release = useRef<(() => void) | undefined>(undefined);
  const swallowClick = useRef(false);

  function classify(g: Gesture) {
    const current = latest.current;
    const hit = document.elementFromPoint(g.x, g.y);
    const inDuel = g.duel.contains(hit);
    if (g.card.group === "hand") {
      if (inDuel && hit?.closest(".own-hand")) {
        if (current.arc.current?.preview(g.card.cardId, g.x, g.y)) return "reordering";
      } else current.arc.current?.clear();
    }
    return inDuel && hit?.closest(".battlefield.home") && current.canPlay(g.card) ? "playTarget" : "dragging";
  }

  function animate(now: number) {
    frame.current = 0;
    const g = gesture.current;
    if (!g?.lifted || !floating.current) return;
    if (g.moved) {
      g.area = classify(g);
      g.moved = false;
    }
    if (paint(floating.current, g, now)) frame.current = requestAnimationFrame(animate);
  }
  function schedule() {
    if (!frame.current) frame.current = requestAnimationFrame(animate);
  }

  function finish(kind: Finish) {
    const g = gesture.current;
    if (!g) return;
    gesture.current = undefined;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (kind !== "click") swallowClick.current = true;
    if (!g.lifted && g.resumeReturn && g.returning?.playState === "paused") g.returning.play();
    if (g.lifted && (kind === "returning" || kind === "landing") && floating.current) {
      release.current = prepareCardRelease(floating.current, g.source, g.grip, { x: g.x, y: g.y }, kind);
    }
    latest.current.arc.current?.clear();
    delete g.source.dataset.gripState;
    if (g.duel.hasPointerCapture(g.pointerId)) g.duel.releasePointerCapture(g.pointerId);
    if (kind === "revoked") {
      // A fan exit in this commit can start at the live pose even when its
      // layout effect runs after the board cleared the interaction.
      const lastPose = currentPoses.get(g.source);
      requestAnimationFrame(() => {
        if (currentPoses.get(g.source) === lastPose) currentPoses.delete(g.source);
      });
    } else {
      currentPoses.delete(g.source);
    }
    setDragging(undefined);
  }

  useLayoutEffect(() => {
    latest.current = config;
    const g = gesture.current;
    if (!g) return;
    if (!config.enabled || g.card.gameId !== config.gameId || g.scope !== config.scope) finish("abort");
    else if (!g.source.isConnected || !config.isPresent(g.card) || g.incarnation !== config.incarnation?.(g.card)) finish("revoked");
    else if (g.lifted) { g.moved = true; schedule(); }
  });
  useLayoutEffect(() => {
    const g = gesture.current, ghost = floating.current;
    if (dragging && g && ghost) {
      ghost.style.width = g.grip.width + "px";
      ghost.style.height = g.grip.height + "px";
      ghost.style.transformOrigin = `${g.grip.x}px ${g.grip.y}px`;
      paint(ghost, g, performance.now());
      schedule();
    } else {
      release.current?.();
      release.current = undefined;
    }
  }, [dragging]);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const g = gesture.current;
      if (!g || event.pointerId !== g.pointerId) return;
      const x = event.clientX, y = event.clientY, now = performance.now();
      if (!g.lifted) {
        const threshold = event.pointerType === "touch" ? tuning.touchThreshold : tuning.mouseThreshold;
        if (Math.hypot(x - g.startX, y - g.startY) < threshold) return;
        g.lifted = true; g.frameTime = now;
        g.returning?.cancel();
        // Capture on the stable table; a reorder may move the source node.
        g.duel.setPointerCapture(event.pointerId);
        g.source.dataset.gripState = "dragging";
        latest.current.onLift();
        setDragging(g.card);
      }
      if (x !== g.x || y !== g.y) {
        const elapsed = Math.max(4, now - g.lastMove);
        g.velocityX = (x - g.x) / elapsed;
        g.velocityY = (y - g.y) / elapsed;
        g.lastMove = now;
        g.x = x; g.y = y; g.moved = true;
      }
      // Pointer position and hit tests use the current raw sample. One frame
      // services all samples, separately integrating only the card's attitude.
      schedule();
    };
    const up = (event: PointerEvent) => {
      const g = gesture.current;
      if (!g || event.pointerId !== g.pointerId) return;
      if (!g.lifted) { finish("click"); return; }
      g.x = event.clientX; g.y = event.clientY;
      const current = latest.current;
      if (!current.enabled || !current.isPresent(g.card) || g.incarnation !== current.incarnation?.(g.card)) { finish("revoked"); return; }
      g.area = classify(g);
      if (floating.current) paint(floating.current, g, performance.now());
      if (g.area === "reordering") current.arc.current?.commit(g.card.cardId, g.x, g.y);
      if (g.area === "playTarget") { finish("landing"); current.onPlay(g.card); }
      else finish("returning");
    };
    const cancel = () => finish("returning");
    const pointerCancel = (event: PointerEvent) => { if (gesture.current?.pointerId === event.pointerId) cancel(); };
    const lost = (event: PointerEvent) => {
      if (gesture.current?.duel === event.target && event.pointerId === gesture.current.pointerId) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && gesture.current) { event.preventDefault(); cancel(); }
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", pointerCancel, true);
    window.addEventListener("lostpointercapture", lost, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    document.addEventListener("visibilitychange", cancel);
    document.addEventListener("keydown", escape);
    return () => {
      const g = gesture.current;
      if (g) {
        currentPoses.delete(g.source);
        if (!g.lifted && g.resumeReturn && g.returning?.playState === "paused") g.returning.play();
        delete g.source.dataset.gripState;
        if (g.duel.hasPointerCapture(g.pointerId)) g.duel.releasePointerCapture(g.pointerId);
      }
      gesture.current = undefined;
      cancelAnimationFrame(frame.current);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", pointerCancel, true);
      window.removeEventListener("lostpointercapture", lost, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      document.removeEventListener("visibilitychange", cancel);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  function handlers(card: DragCard) {
    return {
      draggable: false,
      "data-card-grip": true,
      onDragStart: (event: DragEvent) => event.preventDefault(),
      onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
        const current = latest.current;
        if (event.button !== 0 || !event.isPrimary || gesture.current || !current.enabled || !current.isPresent(card)) return;
        const source = event.currentTarget, duel = source.closest<HTMLElement>(".duel");
        if (!duel) return;
        const returning = source.getAnimations().find(a => a.id === "physical-card-return" && (a.playState === "running" || a.playState === "paused"));
        const resumeReturn = returning?.playState === "running";
        if (resumeReturn) returning.pause();
        const x = event.clientX, y = event.clientY, grip = measureGrip(source, { x, y });
        if (!grip) { if (resumeReturn) returning.play(); return; }
        const now = performance.now();
        source.dataset.gripState = "pressed";
        gesture.current = { card, scope: current.scope, incarnation: current.incarnation?.(card), returning, resumeReturn, source, grip, duel,
          pointerId: event.pointerId, startX: x, startY: y, x, y,
          lastMove: now, frameTime: now, lifted: false, velocityX: 0, velocityY: 0, lift: spring(0),
          pitch: spring(0), yaw: spring(0), twist: spring(grip.angle * 180 / Math.PI), scale: spring(grip.scale),
          area: "dragging", moved: true };
      },
    };
  }

  return { dragging, floating, handlers, clickGuard: {
    onPointerDownCapture: (event: ReactPointerEvent) => { if (event.isPrimary) swallowClick.current = false; },
    onClickCapture: (event: MouseEvent) => {
      if (swallowClick.current && event.detail !== 0) {
        swallowClick.current = false;
        event.preventDefault(); event.stopPropagation();
      }
    },
  } };
}
