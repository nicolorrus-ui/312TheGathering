// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { memo, useLayoutEffect, useRef, useState } from "react";
import type { Snapshot, StackTarget } from "./protocol";
import { effectArrowPath } from "./effectArrowGeometry";
import "./effect-arrows.css";

type Bounds = { left: number; top: number; right: number; bottom: number };
type Edge = {
  source: string; controller: number; kind: StackTarget["kind"]; id: string;
  relation: "target" | "affected"; zone?: string; seat?: number; lane: number; arrivalLane: number;
};
type Stroke = { edge: Edge; path: string; head: string };

function effectEdges(game: Snapshot) {
  const edges: Edge[] = [];
  if (game.gameOver || !game.stack.some(item => item.targets?.length || item.affected?.length)) return edges;
  const zones = new Map(game.zones.flatMap(zone => zone.cards
    .filter(card => card.visible || card.faceDown && zone.zone === "battlefield")
    .map(card => [card.id, zone] as const)));
  const stackIds = new Set(game.stack.map(item => item.id));
  const byDestination = new Map<string, Edge[]>();
  for (const effect of game.stack) {
    const seen = new Set<string>();
    const start = edges.length;
    for (const relation of ["target", "affected"] as const) {
      for (const target of (relation === "target" ? effect.targets : effect.affected) ?? []) {
        const id = target.kind === "player" ? String(target.seat) : target.objectId;
        const key = target.kind + ":" + id;
        if (seen.has(key)) continue;
        const zone = target.kind === "card" ? zones.get(id) : undefined;
        if (target.kind === "card" && !zone || target.kind === "spell" && !stackIds.has(id) ||
            target.kind === "player" && !game.players.some(player => player.seat === target.seat)) continue;
        const edge: Edge = { source: effect.id, controller: effect.controllerSeat, kind: target.kind, id,
          relation, zone: zone?.zone, seat: zone?.ownerSeat, lane: 0, arrivalLane: 0 };
        seen.add(key);
        edges.push(edge);
        if (!byDestination.has(key)) byDestination.set(key, []);
        byDestination.get(key)!.push(edge);
      }
    }
    // Fan out different destinations, and also separate curves arriving at the same object.
    for (let i = start; i < edges.length; i++) edges[i].lane = i - start - (edges.length - start - 1) / 2;
  }
  for (const group of byDestination.values()) group.forEach((edge, i) => {
    edge.arrivalLane = i - (group.length - 1) / 2;
    edge.lane += edge.arrivalLane;
  });
  return edges;
}

function intersect(a: Bounds, b: Bounds) {
  const rect = { left: Math.max(a.left, b.left), right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) };
  return rect.right - rect.left >= 1 && rect.bottom - rect.top >= 1 ? rect : undefined;
}

function local(rect: Bounds, origin: Bounds): Bounds {
  return { left: rect.left - origin.left, right: rect.right - origin.left, top: rect.top - origin.top, bottom: rect.bottom - origin.top };
}

function exposedPart(rect: Bounds, cover: Bounds): Bounds | undefined {
  const overlap = intersect(rect, cover);
  if (!overlap) return rect;
  // Keep the largest strip still on top. Its edge belongs to the intended permanent
  // even in a grid where both a later row and an adjacent permanent overlap this one.
  const strips = [{ ...rect, right: overlap.left }, { ...rect, left: overlap.right },
    { ...rect, bottom: overlap.top }, { ...rect, top: overlap.bottom }];
  let best: Bounds | undefined;
  let maxArea = 0;
  for (const strip of strips) {
    const area = (strip.right - strip.left) * (strip.bottom - strip.top);
    if (area > maxArea) { best = strip; maxArea = area; }
  }
  return best;
}

function sameEdge(a: Edge, b: Edge) {
  return a.source === b.source && a.controller === b.controller && a.kind === b.kind && a.id === b.id &&
    a.zone === b.zone && a.seat === b.seat && a.lane === b.lane && a.arrivalLane === b.arrivalLane && a.relation === b.relation;
}

const ArrowLayer = memo(function ArrowLayer({ edges }: { edges: Edge[] }) {
  const overlay = useRef<SVGSVGElement>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);

  useLayoutEffect(() => {
    const svg = overlay.current!;
    const duel = svg.closest<HTMLElement>(".duel")!;
    const table = svg.parentElement!;
    let frame = 0;
    let watching = new Set<Element>();
    const resize = new ResizeObserver(wake);

    function wake() {
      if (!frame && !document.hidden) frame = requestAnimationFrame(measure);
    }

    function measure() {
      frame = 0;
      const viewport: Bounds = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      const measured = new Map<Element, DOMRect>();
      const anchors = new Set<Element>([duel, table]);
      function rect(el: Element) {
        if (!measured.has(el)) measured.set(el, el.getBoundingClientRect());
        return measured.get(el)!;
      }
      function visible(el: Element | null | undefined, clip?: Element | null) {
        if (!el || el.closest("[hidden], [inert], [aria-hidden=true]")) return;
        anchors.add(el);
        const box = intersect(rect(el), viewport);
        if (!box || !clip) return box;
        anchors.add(clip);
        return intersect(box, rect(clip));
      }

      // Forge sends the topmost card first. Older cards have only their left strip exposed.
      const stack = duel.querySelector(".stack:not([inert])");
      const stackRects = new Map<string, Bounds>();
      const flights = new Map([...table.querySelectorAll<HTMLElement>(".moving-card[data-motion-to-id]")]
        .map(el => [el.dataset.to + ":" + el.dataset.motionToId, el]));
      if (stack) {
        let exposedRight = rect(stack).right;
        for (const card of stack.querySelectorAll<HTMLElement>("[data-stack-id]")) {
          const box = visible(card, stack);
          if (!box) continue;
          const exposed = intersect(box, { ...box, right: exposedRight });
          exposedRight = Math.min(exposedRight, box.left);
          if (!exposed || card.dataset.pending) continue;
          const id = card.dataset.stackId!;
          const moving = flights.get("stack:" + id);
          // Movement sprites live in an aria-hidden, noninteractive layer.
          if (moving) anchors.add(moving);
          stackRects.set(id, moving && intersect(rect(moving), viewport) || exposed);
        }
      }
      const endpoints = new Map<string, Bounds | undefined>();
      const areas = new Map([...table.querySelectorAll<HTMLElement>("[data-motion-zone][data-seat]")]
        .map(el => [el.dataset.motionZone + ":" + el.dataset.seat, el]));
      const inspection = duel.querySelector<HTMLElement>(".inspection");
      const objects = new Map<Element, { cards: HTMLElement[]; indices: Map<string, number> }>();
      function cardBox(area: Element | null | undefined, id: string, battlefield: boolean) {
        if (!area) return;
        let field = objects.get(area);
        if (!field) {
          const cards = [...area.querySelectorAll<HTMLElement>(".table-card[data-card-id]")]
            .filter(el => !el.closest('[data-arc-group="external"]'));
          field = { cards, indices: new Map(cards.map((el, i) => [el.dataset.cardId!, i])) };
          objects.set(area, field);
        }
        const { cards, indices } = field;
        const i = indices.get(id);
        if (i === undefined) return;
        const card = cards[i];
        let box = visible(card, area);
        if (battlefield && box && card.closest("[data-overlapped], [data-covered]") && !card.matches(":focus-visible")) {
          for (let j = i + 1; j < cards.length && box; j++) box = exposedPart(box, rect(cards[j]));
        }
        return box;
      }
      let inspecting = false;
      function destination(edge: Edge) {
        const key = edge.kind + ":" + edge.id;
        if (endpoints.has(key)) return endpoints.get(key);
        let box: Bounds | undefined;
        if (edge.kind === "spell") box = stackRects.get(edge.id);
        else if (edge.kind === "player") box = visible(areas.get("player:" + edge.id));
        else {
          box = cardBox(inspection, edge.id, false);
          if (box) inspecting = true;
          else {
            const area = areas.get(edge.zone + ":" + edge.seat);
            // Off-page permanents and extra playable projections are not physical targets.
            box = edge.zone === "battlefield" || edge.zone === "hand" ? cardBox(area, edge.id, edge.zone === "battlefield") : visible(area);
            const moving = flights.get(edge.zone + ":" + edge.id);
            if (box && moving) { anchors.add(moving); box = intersect(rect(moving), viewport) ?? box; }
          }
        }
        endpoints.set(key, box);
        return box;
      }

      const links = edges.flatMap(edge => {
        const source = stackRects.get(edge.source);
        const target = source && destination(edge);
        return source && target ? [{ edge, source, target }] : [];
      });
      if (svg.hasAttribute("data-inspecting") !== inspecting) svg.toggleAttribute("data-inspecting", inspecting);
      const origin = rect(svg);
      const bounds = local(origin, origin);
      const next = links.map(({ edge, source, target }) => ({ edge,
        ...effectArrowPath(local(source, origin), local(target, origin), { lane: edge.lane, arrivalLane: edge.arrivalLane,
          stackTarget: edge.kind === "spell", viewport: bounds }) }));
      setStrokes(previous => previous.length === next.length && next.every((s, i) => sameEdge(s.edge, previous[i].edge) &&
        s.path === previous[i].path && s.head === previous[i].head) ? previous : next);

      // ResizeObserver covers layout changes but not transforms. Follow only live anchor
      // animations (including a translated stack or a flying card), and sleep once settled.
      const ancestry = new Set<Element>();
      for (const element of anchors) {
        if (!watching.has(element)) resize.observe(element);
        for (let node: Element | null = element; node && !ancestry.has(node) && node !== duel; node = node.parentElement) ancestry.add(node);
      }
      for (const old of watching) if (!anchors.has(old)) resize.unobserve(old);
      watching = anchors;
      if ([...ancestry].some(el => el.getAnimations().some(a => a.playState === "running" &&
          a.effect?.getTiming().iterations !== Infinity))) wake();
    }

    const mutation = new MutationObserver(records => {
      if (records.some(record => !svg.contains(record.target))) wake();
    });
    mutation.observe(duel, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["style", "class", "inert", "hidden", "open", "data-tapped", "data-attack-state", "data-collapsed", "data-arriving"] });
    function onMotion(event: Event) {
      if (event.target instanceof Element && !svg.contains(event.target)) wake();
    }
    duel.addEventListener("transitionrun", onMotion, true);
    duel.addEventListener("animationstart", onMotion, true);
    document.addEventListener("scroll", wake, true);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("resize", wake);
    measure();
    return () => {
      mutation.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      duel.removeEventListener("transitionrun", onMotion, true);
      duel.removeEventListener("animationstart", onMotion, true);
      document.removeEventListener("scroll", wake, true);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("resize", wake);
    };
  }, [edges]);

  return <svg className="effect-arrows" aria-hidden="true" focusable="false" ref={overlay}>
    {strokes.map(({edge, path, head}) => <g key={JSON.stringify([edge.source, edge.kind, edge.id])} className="effect-arrow"
      data-source-id={edge.source} data-controller-seat={edge.controller} data-target-kind={edge.kind} data-target-id={edge.id} data-relation={edge.relation}>
      <path className="effect-arrow-line" d={path} /><path className="effect-arrow-tip" d={head} />
    </g>)}
  </svg>;
}, (a, b) => a.edges.length === b.edges.length && b.edges.every((edge, i) => sameEdge(edge, a.edges[i])));

export const EffectArrows = memo(function EffectArrows({ game }: { game: Snapshot }) {
  const edges = effectEdges(game);
  return edges.length ? <ArrowLayer key={game.gameId} edges={edges} /> : null;
});
