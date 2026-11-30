// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { cardPhysics, spring, stepSpring } from "./cardPhysics";
import { cardViewportMatrix } from "./cardGrip";

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

const paperEasing = (() => {
  const axis = spring(0), stops = [0];
  for (let frame = 1; frame < 30; frame++) {
    stepSpring(axis, 1, 1 / 60);
    stops.push(Number(axis.value.toFixed(4)));
  }
  const curve = "linear(" + [...stops, 1].join(",") + ")";
  return CSS.supports("animation-timing-function", curve) ? curve : "cubic-bezier(.15,.7,.24,1)";
})();

function play(element: HTMLElement, frames: Keyframe[], duration: number, finish: () => void,
  timing: KeyframeAnimationOptions = {}) {
  const animation = element.animate(frames, { duration, easing: "cubic-bezier(.2,.65,.28,1)", ...timing });
  const cancel = () => animation.cancel();
  reduced.addEventListener("change", cancel);
  window.addEventListener("resize", cancel);
  document.addEventListener("scroll", cancel, true);
  document.addEventListener("visibilitychange", cancel);
  const done = () => {
    reduced.removeEventListener("change", cancel);
    window.removeEventListener("resize", cancel);
    document.removeEventListener("scroll", cancel, true);
    document.removeEventListener("visibilitychange", cancel);
    finish();
  };
  animation.finished.then(done, done);
  return animation;
}

type Release = { source: HTMLElement; ghost: HTMLElement; external: boolean; exiting?: boolean };
const pending = new WeakMap<Element, Map<string, Release>>();

function boardFor(element: Element | null | undefined) { return element?.closest(".duel"); }
export function hasCardReleases(board: Element | null) {
  const duel = boardFor(board);
  return !!duel && !!pending.get(duel)?.size;
}
export function releaseOwnsCard(board: Element | null, cardId: string) {
  const duel = boardFor(board);
  return !!duel && !!pending.get(duel)?.has(cardId);
}

export function releasedCard(board: Element, id: string) {
  const duel = boardFor(board);
  return duel && pending.get(duel)?.get(id)?.ghost;
}

function forget(duel: Element, id: string, entry: Release) {
  if (pending.get(duel)?.get(id) !== entry) return;
  pending.get(duel)?.delete(id);
  entry.ghost.getAnimations().forEach((animation) => animation.cancel());
  entry.ghost.remove();
  delete entry.source.dataset.heldRelease;
  delete entry.source.dataset.landing;
}

/** Only the actual grant/cast/zone movement may consume the released visual. */
export function finishCardRelease(board: Element, id: string) {
  const duel = boardFor(board), entry = duel && pending.get(duel)?.get(id);
  if (duel && entry) forget(duel, id, entry);
}

function returnToSlot(source: HTMLElement, start: DOMMatrix, width: number, height: number) {
  if (!source.isConnected || reduced.matches || document.hidden) return;
  // Compose on the live button: both the physical face and its hit target
  // follow the slot's current spring. A press can interrupt this very pose.
  source.getAnimations().find((animation) => animation.id === "physical-card-return")?.cancel();
  const end = cardViewportMatrix(source), css = getComputedStyle(source);
  if (!end || !parseFloat(css.width) || !parseFloat(css.height)) return;
  const [ox, oy] = css.transformOrigin.split(" ").map(parseFloat);
  const relative = end.inverse().multiply(start).scale(width / parseFloat(css.width), height / parseFloat(css.height));
  const local = new DOMMatrix().translate(-ox, -oy).multiply(relative).translate(ox, oy);
  source.dataset.returning = "";
  play(source, [{ transform: local.toString() }, { transform: "none" }], cardPhysics.returnDuration,
    () => {
      if (!source.getAnimations().some((a) => a.id === "physical-card-return")) delete source.dataset.returning;
    }, { easing: paperEasing, composite: "add", id: "physical-card-return" });
}

/** Cancel from the action menu, a rejected response, or a later priority decision. */
export function cancelCardRelease(board: Element | null, cardId?: string) {
  const duel = boardFor(board);
  if (!duel) return;
  for (const [id, entry] of pending.get(duel) ?? []) {
    if (cardId && cardId !== id) continue;
    const plane = cardViewportMatrix(entry.ghost);
    const { width, height } = getComputedStyle(entry.ghost);
    forget(duel, id, entry);
    if (plane) returnToSlot(entry.source, plane, parseFloat(width), parseFloat(height));
  }
}

export function reconcileCardReleases(board: Element, visible: Set<string>, permitted: Set<string>,
  clear: boolean, priorityReturned: boolean) {
  const duel = boardFor(board);
  if (!duel) return;
  for (const [id, entry] of pending.get(duel) ?? []) {
    if (clear || !entry.external && !visible.has(id)) {
      forget(duel, id, entry);
    } else if (entry.external && !permitted.has(id)) {
      // Real movement already took its release above. Only a lost grant reaches
      // here; its physical card can still be visible in the origin zone.
      const ghost = entry.ghost;
      if (!visible.has(id) && !ghost.hasAttribute("data-hidden-face")) {
        const back = document.createElement("span");
        back.className = "card-texture-back card-back";
        ghost.replaceChildren(back);
        ghost.dataset.hiddenFace = "";
      }
      if (entry.exiting) continue;
      const box = ghost.getBoundingClientRect(), start = cardViewportMatrix(ghost);
      if (!start || document.hidden || reduced.matches) { forget(duel, id, entry); continue; }
      entry.exiting = true;
      ghost.getAnimations().forEach((animation) => animation.cancel());
      ghost.dataset.motionPhase = "exiting";
      ghost.style.transformOrigin = "0 0";
      const end = new DOMMatrix().translate(-box.right - 30, 12).multiply(start).rotate(-6);
      play(ghost, [{ transform: start.toString() }, { transform: end.toString() }], cardPhysics.revokedDuration,
        () => forget(duel, id, entry));
    } else if (entry.exiting && permitted.has(id)) {
      const restored = duel.querySelector<HTMLElement>(`.own-hand [data-card-id="${CSS.escape(id)}"]`);
      if (restored && restored !== entry.source) {
        delete entry.source.dataset.heldRelease;
        delete entry.source.dataset.landing;
        entry.source = restored;
      }
      cancelCardRelease(duel, id);
    } else if (priorityReturned) {
      cancelCardRelease(duel, id);
    }
  }
}

export function prepareCardRelease(ghost: HTMLElement, card: HTMLElement, grip: { x: number; y: number },
  pointer: { x: number; y: number }, kind: "returning" | "landing") {
  const duel = boardFor(card), id = card.dataset.cardId;
  if (!duel || !id || document.hidden) return;
  const plane = cardViewportMatrix(ghost);
  if (!plane) return;
  const { width, height } = getComputedStyle(ghost);
  if (kind === "returning") return () => returnToSlot(card, plane, parseFloat(width), parseFloat(height));
  finishCardRelease(duel, id);
  // Keep the exact rendered printing, material and grab pose while Forge or
  // the action chooser decides. The next authoritative move takes this anchor.
  const held = ghost.cloneNode(true) as HTMLElement;
  held.className = "card-release";
  held.dataset.motionPhase = "pending";
  held.setAttribute("aria-hidden", "true");
  held.style.width = width;
  held.style.height = height;
  held.style.transformOrigin = "0 0";
  const flat = new DOMMatrix().translate(pointer.x - grip.x, pointer.y - grip.y).toString();
  held.style.transform = flat;
  held.style.setProperty("--card-lift", ".12");
  held.style.setProperty("--card-sheen", ".04");
  held.style.boxShadow = "";
  card.dataset.heldRelease = id;
  card.dataset.landing = "";
  duel.append(held);
  if (!reduced.matches) held.animate([{ transform: plane.toString() }, { transform: flat }],
    { duration: cardPhysics.touchdownDuration, easing: "cubic-bezier(.2,.65,.28,1)" });
  const releases = pending.get(duel) ?? new Map<string, Release>();
  releases.set(id, { ghost: held, source: card, external: !!held.querySelector(".card-surface[data-external]") });
  pending.set(duel, releases);
}

export function dismissPanel(panel: Element | null) {
  const duel = panel?.closest(".duel");
  if (!panel || !duel || reduced.matches || document.hidden) return;
  const { left, top, width, height } = panel.getBoundingClientRect();
  const frame = document.createElement("div");
  frame.className = "closing-panel";
  frame.setAttribute("aria-hidden", "true");
  Object.assign(frame.style, { left: left + "px", top: top + "px", width: width + "px", height: height + "px" });
  duel.append(frame);
  // The contents and controls disappear immediately, only their empty frame fades.
  play(frame, [{ opacity: .65 }, { opacity: 0, transform: "translateY(3px)" }], 110, () => frame.remove());
}

export function dismissOpenDetails(summary: HTMLElement) {
  if (summary.parentElement?.hasAttribute("open")) dismissPanel(summary.nextElementSibling);
}
