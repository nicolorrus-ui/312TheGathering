// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useImperativeHandle, useLayoutEffect, useReducer, useRef, type CSSProperties, type ReactNode, type Ref } from "react";
import { releaseOwnsCard } from "./boardMotion";
import { useCardHover } from "./CardImages";
import { CardSurface, surfaceIdentity } from "./CardSurface";
import { cardPhysics } from "./cardPhysics";
import { arcSlots, reorderAt, type ArcSlot } from "./handArcGeometry";
import { advanceArc, arcPose, createArcMotion, edgePose, noArcAnimation, paintArc, redirectRevokedDrag, type ArcMotion } from "./handArcMotion";
import { useHandOrder } from "./useHandOrder";
import type { Card, ExternalPlayable, Snapshot } from "./protocol";
import "./hand-arc.css";

export type HandArcControl = {
  preview(cardId: string, x: number, y: number): boolean;
  commit(cardId: string, x: number, y: number): boolean;
  clear(): void;
};

type Props = {
  ref?: Ref<HandArcControl>; scope: string; hand: Card[]; external: ExternalPlayable[];
  online: boolean; unknownCount?: number; draggingCardId?: string; snapshot: Snapshot;
  movingObjectIds?: ReadonlySet<string>; visibleObjectIds?: ReadonlySet<string>;
  renderCard(card: Card, external: ExternalPlayable | undefined, exiting: boolean): ReactNode;
};
type Row = { key: string; card?: Card; external?: ExternalPlayable; exiting?: boolean };
type Metrics = { rect: DOMRect; viewport: DOMRect; firstHand?: number; cardWidth: number; cardHeight: number; midY: number; slots: ArcSlot[]; keys: string[]; awake: boolean };
type Preview = { id: string; index: number };
const handKey = (id: string) => "hand:" + id;
const externalKey = (id: string) => "external:" + id;

function insideRestingFace(layout: Metrics, index: number, x: number, y: number, slop = 0) {
  const slot = layout.slots[index];
  const dx = x - layout.rect.left - slot.x, dy = y - layout.midY - slot.y;
  const c = Math.cos(slot.angle), s = Math.sin(slot.angle);
  return Math.abs(dx * c + dy * s) <= layout.cardWidth / 2 + slop &&
    Math.abs(-dx * s + dy * c) <= layout.cardHeight / 2 + slop;
}

export function CardArcLayout(props: Props) {
  return <HandFan key={props.scope} {...props} />;
}

function HandFan({ ref, scope, hand, external, online, unknownCount = 0, draggingCardId, snapshot,
  movingObjectIds, visibleObjectIds, renderCard }: Props) {
  const { order, save, fresh } = useHandOrder(scope, hand, snapshot);
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<ExternalPlayable[]>([]);
  const liveIds = useRef(new Set<string>());
  const motions = useRef(new Map<string, ArcMotion>());
  const preview = useRef<Preview>(undefined);
  const hovered = useRef<string>(undefined);
  const measured = useRef<Metrics>(undefined);
  const panFrame = useRef(0);
  const pan = useRef<{ id: string; x: number; y: number; speed: number; last: number }>(undefined);
  const frame = useRef(0);
  const lastTime = useRef(0);
  const initialized = useRef(false);
  const disconnected = useRef<object | undefined>(undefined);
  const refresh = useRef<() => void>(() => {});
  const [, redraw] = useReducer(n => n + 1, 0);
  const hoverCard = useCardHover();

  const current = new Map(external.map(entry => [entry.id, entry]));
  const firstSeen = external.filter(entry => !liveIds.current.has(entry.id));
  const live = [...firstSeen, ...previous.current.filter(entry => liveIds.current.has(entry.id) && current.has(entry.id))
    .map(entry => current.get(entry.id)!)];
  // Retain the artwork for the exit only as long as its face is still visible
  // to this seat. Keep it out of the active layout and hit-testing immediately.
  const leaving = previous.current.filter(entry => !current.has(entry.id) && online &&
    !movingObjectIds?.has(entry.objectId) && !releaseOwnsCard(root.current?.closest(".duel") ?? null, entry.objectId));
  const handById = new Map(hand.map(card => [card.id, card]));
  const rows: Row[] = [
    ...live.map(entry => ({ key: externalKey(entry.id), card: entry.card, external: entry })),
    ...order.map(id => ({ key: handKey(id), card: handById.get(id) })),
    ...Array.from({ length: unknownCount }, (_, i) => ({ key: "back:" + i })),
    ...leaving.map(entry => ({ key: externalKey(entry.id), card: !visibleObjectIds || visibleObjectIds.has(entry.objectId)
      ? entry.card : { id: entry.objectId, visible: false, ownerSeat: entry.card.ownerSeat, controllerSeat: entry.card.controllerSeat },
      external: entry, exiting: true })),
  ];
  const count = rows.length - leaving.length;
  const activeRows = new Map(rows.slice(0, count).map(row => [row.key, row]));

  function tick(now: number) {
    frame.current = 0;
    const seconds = Math.max(0, now - lastTime.current) / 1000;
    lastTime.current = now;
    const done = new Set<string>();
    let active = false;
    const instant = noArcAnimation();
    for (const motion of motions.current.values()) {
      if (!motion.node.hasAttribute("data-arc-moving")) continue;
      if (!instant && motion.phase === "entering" && motion.button.hasAttribute("data-arriving")) {
        active = true;
        continue;
      }
      const running = advanceArc(motion, now, seconds, instant);
      if (motion.phase === "exiting" && (!running || motion.axes.x.value < -(measured.current?.cardWidth ?? 64) * .65)) {
        done.add(motion.node.dataset.arcId!);
        motion.node.removeAttribute("data-arc-moving");
      } else if (running) active = true;
      else motion.node.removeAttribute("data-arc-moving");
    }
    if (done.size) {
      previous.current = previous.current.filter(entry => !done.has(entry.id));
      redraw();
    }
    if (active) frame.current = requestAnimationFrame(tick);
  }

  function wake() {
    if (frame.current) return;
    lastTime.current = performance.now();
    frame.current = requestAnimationFrame(tick);
  }

  function targets() {
    const panel = root.current;
    if (!panel) return;
    const nodes = Array.from(panel.children) as HTMLElement[];
    const cardWidth = nodes[0]?.offsetWidth ?? 64;
    const rect = panel.getBoundingClientRect();
    const cardHeight = nodes[0]?.offsetHeight ?? cardWidth * 1.39;
    const slots = arcSlots(count, live.length, rect.width, cardWidth, cardHeight);
    const mixed = live.length > 0 && live.length < count;
    const firstHand = mixed ? slots[live.length].x : undefined;
    const p = preview.current;
    const visualHand = p && order.includes(p.id) ? reorderAt(order, p.id, Math.min(p.index, order.length - 1)) : order;
    const arranged = [...live.map(entry => externalKey(entry.id)), ...visualHand.map(handKey),
      ...rows.slice(live.length + order.length, count).map(row => row.key)];
    const top = rect.top + parseFloat(getComputedStyle(panel).paddingTop);
    const midY = top + cardHeight / 2;
    panel.style.setProperty("--arc-origin-x", rect.left + "px");
    panel.style.setProperty("--arc-origin-y", top + "px");
    measured.current = { rect, viewport: panel.parentElement!.getBoundingClientRect(), firstHand, cardWidth, cardHeight, midY, slots, keys: arranged, awake: online };
    const index = new Map(arranged.map((key, i) => [key, i]));
    const hoverIndex = !draggingCardId && hovered.current ? index.get(hovered.current) : undefined;
    const present = new Set(rows.map(row => row.key));
    for (const key of motions.current.keys()) if (!present.has(key)) motions.current.delete(key);

    const instant = !initialized.current || !online || !!disconnected.current || noArcAnimation();
    const now = performance.now();
    let entries = 0, exits = 0;
    for (const node of nodes) {
      const key = node.dataset.arcKey!;
      const button = node.querySelector<HTMLElement>(".table-card");
      if (!button) continue;
      let motion = motions.current.get(key);
      const i = index.get(key);
      if (i === undefined) {
        if (!motion) continue;
        if (motion.phase !== "exiting") {
          // On an in-drag revocation the last grabbed face, not its home
          // slot, is the source of the leftward flight.
          if (redirectRevokedDrag(motion, rect, midY)) {
            node.dataset.revokedInGrip = "";
          }
          motion.phase = "exiting";
          motion.start = now + (instant ? 0 : Math.min(3, exits++) * cardPhysics.exitStagger);
          motion.target = edgePose({ x: motion.base, y: motion.axes.y.value, angle: 0 }, cardWidth, true);
        }
        // Revocation can replace a now-hidden face with a new card-back node.
        motion.node = node; motion.button = button;
        node.dataset.arcPhase = "exiting";
        node.dataset.arcMoving = "";
        node.style.zIndex = "1";
        paintArc(motion);
        continue;
      }
      const slot = slots[i];
      const base = slot.x;
      const target = arcPose(slot);
      if (hoverIndex === i) {
        target.y -= cardPhysics.hoverLift;
        target.angle *= .12;
        target.scale = cardPhysics.hoverScale;
      } else if (hoverIndex !== undefined && Math.abs(hoverIndex - i) === 1) {
        target.x += Math.sign(i - hoverIndex) * Math.min(cardPhysics.neighborShift,
          Math.abs(slot.x - slots[hoverIndex].x) * .45);
      }
      const changing = !motion || !(Object.keys(target) as (keyof typeof target)[])
        .every(axis => target[axis] === motion!.target[axis]);
      if (!motion) {
        const entering = !instant && i < live.length;
        motion = createArcMotion(node, button, entering ? edgePose(slot, cardWidth, false) : target,
          entering, entering ? Math.min(3, entries++) * cardPhysics.entryStagger : 0);
        motions.current.set(key, motion);
      } else if (motion.phase === "exiting") {
        motion.phase = "entering";
        delete node.dataset.revokedInGrip;
        motion.start = now;
      } else if (changing && motion.phase === "idle") motion.phase = "settling";
      motion.node = node; motion.button = button;
      motion.target = target; motion.base = base;
      node.style.setProperty("--arc-slot-left", (base - cardWidth / 2) + "px");
      node.style.zIndex = String(hoverIndex === i ? count + 3 : i + 2);
      node.dataset.arcIndex = String(i);
      node.toggleAttribute("data-arc-hover", hoverIndex === i);
      button.parentElement?.style.setProperty("--fan-angle", slot.angle * 180 / Math.PI + "deg");
      if (instant) {
        advanceArc(motion, now, 0, true);
        node.removeAttribute("data-arc-moving");
      } else {
        paintArc(motion);
        if (changing || motion.phase !== "idle") node.dataset.arcMoving = "";
      }
    }
    if ([...motions.current.values()].some(m => m.node.hasAttribute("data-arc-moving"))) wake();
  }

  function setHover(key?: string, source?: Element) {
    if (key === hovered.current) return;
    hovered.current = key;
    const row = key && activeRows.get(key);
    const face = row && row.card && surfaceIdentity(row.card, !!row.external?.preparedSourceId, row.external?.manaCost);
    hoverCard(face || undefined, face ? source ?? root.current ?? undefined : undefined);
    targets();
  }

  function stopPan() {
    cancelAnimationFrame(panFrame.current);
    panFrame.current = 0;
    pan.current = undefined;
  }

  function advancePan(now: number) {
    panFrame.current = 0;
    const run = pan.current, viewport = root.current?.parentElement;
    if (!run || !viewport) return;
    const before = viewport.scrollLeft;
    viewport.scrollLeft += run.speed * Math.min(50, now - run.last) / 1000;
    if (viewport.scrollLeft === before) { stopPan(); return; }
    run.last = now;
    targets();
    previewAt(run.id, run.x, run.y);
  }

  function clear() {
    stopPan();
    if (preview.current) {
      preview.current = undefined;
      targets();
    }
  }

  function previewAt(id: string, x: number, y: number) {
    const geometry = measured.current;
    if (!geometry || !geometry.awake || !order.includes(id)) { clear(); return false; }
    const { rect, viewport, firstHand, slots } = geometry;
    const local = x - rect.left;
    if (x < viewport.left || x > viewport.right || local < 0 ||
        local > rect.width || y < rect.top || y > rect.bottom) { clear(); return false; }
    if (firstHand !== undefined) {
      // The omitted slot has no hit target. The visible faces can overlap
      // it in dense hands, so let the actual uppermost hand face accept a
      // reorder even on the left side of its center.
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-arc-group]");
      const group = hit && root.current?.contains(hit) && !hit.inert ? hit.dataset.arcGroup : undefined;
      // Previewing insertion can move the first hand face out from under
      // the pointer before pointerup. Preserve its already accepted resting
      // footprint until the pointer actually leaves, including corner hits.
      const retained = preview.current?.id === id && preview.current.index === 0 &&
        insideRestingFace(geometry, live.length, x, y, 1);
      if (!retained && (group === "external" || (!group && local < firstHand))) { clear(); return false; }
    }
    const edge = cardPhysics.handPanEdge;
    const signed = Math.max(0, 1 - (viewport.right - x) / edge) - Math.max(0, 1 - (x - viewport.left) / edge);
    const canScroll = rect.width > viewport.width + 1 && (signed < 0 && rect.left < viewport.left - .5 ||
      signed > 0 && rect.right > viewport.right + .5);
    if (canScroll) {
      pan.current = { id, x, y, speed: signed * cardPhysics.handPanSpeed, last: pan.current?.last ?? performance.now() };
      if (!panFrame.current) panFrame.current = requestAnimationFrame(advancePan);
    } else stopPan();
    let i = preview.current?.id === id ? Math.min(order.length - 1, preview.current.index) : order.indexOf(id);
    const handSlots = slots.slice(live.length, live.length + order.length);
    // Centers are the layout destinations before animation and hover avoidance.
    // A small dead band at each midpoint prevents oscillation at a boundary.
    const slack = Math.min(5, (handSlots[1] ? handSlots[1].x - handSlots[0].x : 0) * .12);
    while (i + 1 < handSlots.length && local > (handSlots[i].x + handSlots[i + 1].x) / 2 + slack) i++;
    while (i > 0 && local < (handSlots[i].x + handSlots[i - 1].x) / 2 - slack) i--;
    if (preview.current?.id !== id || preview.current.index !== i) {
      preview.current = { id, index: i };
      targets();
    }
    return true;
  }

  useImperativeHandle(ref, () => ({
    clear, preview: previewAt,
    commit(id, x, y) {
      if (!previewAt(id, x, y) || !preview.current) return false;
      stopPan();
      save(reorderAt(order, id, preview.current.index));
      preview.current = undefined;
      return true;
    },
  }));

  useLayoutEffect(() => {
    const version = snapshot;
    if (!online) disconnected.current = version;
    if (draggingCardId || !online || (hovered.current && !activeRows.has(hovered.current))) {
      if (hovered.current) hoverCard();
      hovered.current = undefined;
    }
    if (!online || (preview.current && (!order.includes(preview.current.id) || fresh.has(preview.current.id)))) preview.current = undefined;
    previous.current = [...live, ...leaving];
    liveIds.current = new Set(live.map(entry => entry.id));
    refresh.current = targets;
    targets();
    initialized.current = true;
    if (online && disconnected.current !== version) disconnected.current = undefined;
  });

  useLayoutEffect(() => {
    const reposition = () => refresh.current();
    const observer = new ResizeObserver(reposition);
    observer.observe(root.current!);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    reduced.addEventListener("change", reposition);
    window.addEventListener("scroll", reposition, true);
    document.addEventListener("visibilitychange", reposition);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", reposition);
      window.removeEventListener("scroll", reposition, true);
      document.removeEventListener("visibilitychange", reposition);
      stopPan();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);

  const mixed = live.length > 0 && live.length < count;
  // Include the rotated outer edges and a usable minimum exposed strip for
  // every duplicate, even if the physical fan must scroll within its row.
  const style = { "--arc-intervals": Math.max(0, count - 1 + Number(mixed)) } as CSSProperties;
  return <div className="hand-fan physical-arc" ref={root} style={style}
    onPointerMove={event => {
      if (draggingCardId || event.buttons || event.pointerType === "touch") return;
      const hit = (event.target as Element).closest<HTMLElement>("[data-arc-key]");
      const geometry = measured.current;
      let key = hit && !hit.inert ? hit.dataset.arcKey : undefined;
      // Lifting a card uncovers its bottom edge and can expose a neighbor
      // or the empty hand behind it. Keep the tip latched to its original
      // exposed strip even if the mouse moves by a fraction of a pixel.
      // Dense rows also use these strips to track horizontal mouse travel.
      if (geometry) {
        const { slots, keys, cardWidth, firstHand } = geometry;
        const intervals = slots.length - 1 + Number(firstHand !== undefined);
        const dense = intervals > 0 && (slots.at(-1)!.x - slots[0].x) / intervals < cardWidth * .53;
        if (hovered.current || (key && dense)) {
          for (let i = slots.length - 1; i >= 0; --i) {
            if (!insideRestingFace(geometry, i, event.clientX, event.clientY, keys[i] === hovered.current ? 1 : 0)) continue;
            const sameGroup = !hit || hit.dataset.arcGroup === (activeRows.get(keys[i])?.external ? "external" : "hand");
            if (sameGroup && (keys[i] === hovered.current || (dense && key))) key = keys[i];
            break;
          }
        }
      }
      setHover(key);
    }}
    onPointerLeave={() => setHover()}
    onFocusCapture={event => {
      if (event.target.matches(":focus-visible")) setHover(event.target.closest<HTMLElement>("[data-arc-key]")?.dataset.arcKey, event.target);
    }}
    onBlurCapture={() => setHover()}>
    {rows.map(row => <div key={row.key} data-arc-key={row.key} data-arc-id={row.external?.id ?? row.card?.id}
      data-arc-group={row.external ? "external" : "hand"} data-external-exiting={row.exiting || undefined}
      inert={row.exiting || undefined} aria-hidden={row.exiting || undefined}>
      {row.card ? renderCard(row.card, row.external, !!row.exiting) :
        <span aria-hidden="true" className="card-slot"><span className="table-card"><CardSurface card={{ visible: false }} /></span></span>}
    </div>)}
  </div>;
}
