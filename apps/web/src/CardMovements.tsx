// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { Component, createRef } from "react";
import { createPortal } from "react-dom";
import { CardSurface, type SurfaceCard } from "./CardSurface";
import { cardPhysics } from "./cardPhysics";
import { cardViewportMatrix } from "./cardGrip";
import { finishCardRelease, hasCardReleases, reconcileCardReleases, releasedCard } from "./boardMotion";
import type { CardMove, ExternalPlayable, Identity, MoveEndpoint, PendingCast, Prompt, Snapshot } from "./protocol";

type Point = { x: number; y: number; width: number; transform?: string };
type ObjectView = { at: MoveEndpoint; identity?: Identity; grant?: ExternalPlayable };
type Anchor = { point: Point; element?: HTMLElement; art?: string };
type Scene = { focus: Set<string>; projections: Map<string, Anchor>; cards: Map<string, ObjectView>; objects: Map<string, Anchor>; zones: Map<string, Anchor> };
type Leg = Pick<CardMove, "from" | "to" | "castId"> & { restoreGrant?: boolean };
type Flight = { id: number; ghost: HTMLElement; animation: Animation; landing: Anchor; key?: string;
  face?: SurfaceCard; art?: string; grant?: ExternalPlayable; entering?: HTMLElement };
type Props = { game: Snapshot; online: boolean; pending?: PendingCast; prompt?: Prompt; locked?: boolean };

function pendingEndpoint(cast: PendingCast): MoveEndpoint {
  return { zone: "stack", seat: cast.controllerSeat, objectId: cast.id };
}

function zoneKey(at: MoveEndpoint) {
  return at.zone === "stack" ? "stack" : at.zone + ":" + at.seat;
}

function point(rect: DOMRect, isCard: boolean): Point {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
    width: isCard ? Math.max(25, Math.min(rect.width, 120)) : Math.max(28, Math.min(rect.width * .8, 64)) };
}

function releasedPoint(node: HTMLElement): Point {
  const measured = point(node.getBoundingClientRect(), true);
  const matrix = cardViewportMatrix(node);
  if (matrix) {
    const style = getComputedStyle(node);
    measured.transform = matrix.scale(parseFloat(style.width) / 70, parseFloat(style.height) / 98).toString();
  }
  return measured;
}

function scene(table: HTMLElement, game: Snapshot, focus: Set<string>, pending?: PendingCast): Scene {
  const cards = new Map<string, ObjectView>();
  for (const zone of game.zones) {
    for (const card of zone.cards ?? []) {
      cards.set(card.id, { at: { zone: zone.zone, seat: zone.ownerSeat, objectId: card.id },
        identity: card.visible && !card.faceDown ? card.identity : undefined });
    }
  }
  for (const grant of game.externalPlayables ?? []) {
    cards.set(grant.objectId, { at: { zone: grant.zone, seat: grant.card.ownerSeat, objectId: grant.objectId },
      identity: grant.card.visible && !grant.card.faceDown ? grant.card.identity : undefined, grant });
  }
  for (const item of game.stack) {
    cards.set(item.id, { at: { zone: "stack", seat: item.controllerSeat, objectId: item.id },
      identity: item.identity?.name ? item.identity : undefined });
  }
  if (pending) cards.set(pending.id, { at: pendingEndpoint(pending), identity: pending.identity });
  const objects = new Map<string, Anchor>();
  const zones = new Map<string, Anchor>();
  const projections = new Map<string, Anchor>();
  for (const element of table.querySelectorAll<HTMLElement>("[data-motion-zone], [data-card-id], [data-stack-id]")) {
    const { motionZone, seat, cardId, stackId } = element.dataset;
    if (!motionZone && !focus.has(stackId || cardId || "")) continue;
    const rect = element.getBoundingClientRect();
    if (!rect.width) continue;
    if (motionZone) {
      zones.set(zoneKey({ zone: motionZone, seat: Number(seat) }), { point: point(rect, false) });
    } else {
      const id = stackId || cardId;
      const img = element.querySelector("img");
      if (!id) continue;
      let center = point(rect, true);
      const clip = element.closest(".hand, .stack")?.getBoundingClientRect();
      if (clip && !element.hasAttribute("data-landing") && !element.hasAttribute("data-returning")) {
        const x = Math.max(clip.left, Math.min(center.x, clip.right)), y = Math.max(clip.top, Math.min(center.y, clip.bottom));
        center = (x === center.x && y === center.y) ? releasedPoint(element) : { ...center, x, y };
      } else {
        center = releasedPoint(element);
      }
      const anchors = element.querySelector(".card-surface[data-external]") && element.closest(".own-hand") ? projections : objects;
      anchors.set(id, { point: center, element, art: img?.currentSrc || img?.src });
    }
  }
  if (hasCardReleases(table)) for (const id of focus) {
    const held = releasedCard(table, id);
    if (held) {
      const img = held.querySelector("img");
      objects.set(id, { point: releasedPoint(held), element: held, art: img?.currentSrc || img?.src });
    }
  }
  return { cards, objects, zones, projections, focus };
}

function find(at: MoveEndpoint, state: Scene, projection = false) {
  const card = at.objectId ? state.cards.get(at.objectId) : undefined;
  if (at.objectId && card && zoneKey(card.at) === zoneKey(at)) {
    const anchor = state.objects.get(at.objectId);
    return { anchor: (projection && !anchor?.element?.classList.contains("card-release") && state.projections.get(at.objectId))
        || anchor || state.zones.get(zoneKey(at)), identity: card.identity, grant: card.grant };
  }
  return { anchor: state.zones.get(zoneKey(at)), identity: undefined };
}

function watermark(game: Snapshot) {
  return (game.cardMoves ?? []).reduce((maximum, move) => Math.max(maximum, move.id), 0);
}

// Keep intermediate stack stops even if a batched snapshot never mounted their
// thumbnails. Anonymous endpoints cannot link two separate movements.
function paths(moves: Leg[]) {
  const all: Leg[][] = [];
  const ends = new Map<string, Leg[]>();
  for (const move of moves) {
    const id = move.from.objectId;
    const existing = id ? ends.get(id) : undefined;
    const path = existing && zoneKey(existing[existing.length - 1].to) === zoneKey(move.from) ? existing : [];
    if (!path.length) all.push(path);
    if (id) ends.delete(id);
    path.push(move);
    if (move.to.objectId) ends.set(move.to.objectId, path);
  }
  return all;
}

export class CardMovements extends Component<Props, unknown, Scene | null> {
  private layer = createRef<HTMLDivElement>();
  private lastMove = 0;
  private sequence = 0;
  private disposed = false;
  private awaitingSnapshot = false;
  private flights = new Set<Flight>();
  private reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  componentDidMount() {
    this.disposed = false;
    this.lastMove = watermark(this.props.game);
    this.awaitingSnapshot = !this.props.online;
    this.reduced.addEventListener("change", this.clear);
    window.addEventListener("resize", this.clear);
    document.addEventListener("visibilitychange", this.clear);
    document.addEventListener("scroll", this.onScroll, true);
  }

  componentWillUnmount() {
    this.disposed = true;
    this.clear();
    this.reduced.removeEventListener("change", this.clear);
    window.removeEventListener("resize", this.clear);
    document.removeEventListener("visibilitychange", this.clear);
    document.removeEventListener("scroll", this.onScroll, true);
  }

  // Read before React removes the source. The destination is measured after the same commit.
  getSnapshotBeforeUpdate(prev: Props) {
    const table = this.layer.current?.parentElement;
    const { game, online } = this.props;
    const moving = this.flights.size > 0 || hasCardReleases(table ?? null) || watermark(game) > this.lastMove || prev.pending?.id !== this.props.pending?.id;
    if (!table || !moving || prev.game === game || !online || this.awaitingSnapshot || this.reduced.matches) return null;
    // Capture projective geometry only for objects participating in this batch.
    const ids = (game.cardMoves ?? []).filter((move) => move.id > this.lastMove)
      .flatMap((move) => [move.from.objectId, move.to.objectId]);
    for (const cast of [prev.pending, this.props.pending]) if (cast) ids.push(cast.id, cast.from.objectId);
    for (const item of game.stack) ids.push(item.id, item.sourceId);
    return scene(table, prev.game, new Set(ids.filter((id): id is string => !!id)), prev.pending);
  }

  componentDidUpdate(prev: Props, _state: unknown, before: Scene | null) {
    const { game, online } = this.props;
    if (!online) this.awaitingSnapshot = true;
    if (this.awaitingSnapshot || document.hidden || this.reduced.matches) {
      if (online && prev.game !== game) this.awaitingSnapshot = false;
      this.clear();
      this.lastMove = watermark(game);
      return;
    }
    const table = this.layer.current?.parentElement;
    if (!table) return;
    const priorityReturned = !this.props.locked && (this.props.prompt?.kind === "chooseAction" &&
      (prev.prompt?.promptId !== this.props.prompt.promptId || !!prev.locked)
      || game.prioritySeat >= 0 && prev.game.prioritySeat !== game.prioritySeat && !this.props.pending);
    if (!before) {
      if (priorityReturned || prev.game !== game) this.syncReleases(table, priorityReturned);
      return;
    }
    const pending = this.props.pending;
    const after = scene(table, game, before.focus, pending);
    let moves: Leg[] = (game.cardMoves ?? []).filter((move) => move.id > this.lastMove);
    if (prev.pending?.id !== pending?.id) {
      const old = prev.pending;
      if (old) {
        const origin = pendingEndpoint(old);
        const incoming = moves.find((move) => move.castId === old.id);
        const stackId = incoming?.to.objectId ?? game.stack.find((item) => item.castId === old.id)?.id;
        if (stackId) {
          // This viewer already saw the announcement. Continue any resolution in the
          // same batch from that thumbnail, without replaying the inbound movement.
          moves = moves.filter((move) => move !== incoming).map((move) => move.from.objectId === stackId
            ? { from: origin, to: move.to } : move);
          if (!moves.some((move) => move.from === origin)) {
            for (const flight of this.flights) {
              if (flight.key === origin.objectId) flight.key = stackId;
            }
          }
        } else {
          moves.push({ from: origin, to: old.from, restoreGrant: true });
        }
      }
      if (pending) moves.push({ from: pending.from, to: pendingEndpoint(pending) });
    }
    // A non-hand activation can put an *ability* on the stack while its
    // physical source stays in its zone. Forge supplies the source object ID.
    for (const item of game.stack) {
      const source = item.sourceId && before.cards.get(item.sourceId);
      if (source && item.sourceId && releasedCard(table, item.sourceId) && !prev.game.stack.some((old) => old.id === item.id)
          && !moves.some((leg) => leg.from.objectId === item.sourceId || leg.to.objectId === item.id)) {
        moves.push({ from: source.at, to: { zone: "stack", seat: item.controllerSeat, objectId: item.id } });
      }
    }
    this.lastMove = Math.max(this.lastMove, watermark(game));
    for (const path of paths(moves)) this.fly(path, before, after);
    // A later disclosure can expire while a card is travelling. Remove its face
    // immediately if this viewer can no longer see the destination object.
    for (const flight of this.flights) {
      if (flight.key && flight.face && !after.cards.get(flight.key)?.identity?.name) {
        flight.face = undefined;
        flight.ghost.classList.add("card-back");
        this.forceUpdate();
      }
    }
    this.syncReleases(table, priorityReturned);
  }

  private syncReleases(table: Element, priorityReturned: boolean) {
    if (!hasCardReleases(table)) return;
    const game = this.props.game;
    const visible = new Set(game.zones.flatMap((zone) => zone.cards.filter((card) => card.visible && card.identity?.name).map((card) => card.id)));
    const permitted = new Set((game.externalPlayables ?? []).map((grant) => grant.objectId));
    for (const id of permitted) visible.add(id);
    reconcileCardReleases(table, visible, permitted, !this.props.online || game.gameOver, priorityReturned);
  }

  private fly(path: Leg[], before: Scene, after: Scene) {
    const start = path[0].from, end = path[path.length - 1].to;
    const source = find(start, before, true), destination = find(end, after, path[path.length - 1].restoreGrant);
    const landing = destination.anchor, layer = this.layer.current;
    if (!source.anchor || !landing || !layer) return;
    const stops: Point[] = [];
    const previous = start.objectId && [...this.flights].find((flight) => flight.key === start.objectId);
    if (previous) {
      stops.push(releasedPoint(previous.ghost));
      this.remove(previous);
    }
    stops.push(source.anchor.point);
    for (const leg of path.slice(0, -1)) {
      const way = find(leg.to, after).anchor ?? find(leg.to, before).anchor;
      if (way) stops.push(way.point);
    }
    stops.push(landing.point);
    const ghost = document.createElement("div");
    ghost.className = "moving-card";
    ghost.dataset.from = start.zone;
    ghost.dataset.to = end.zone;
    const visible = source.identity?.name && destination.identity?.name &&
      path.every((leg) => leg.from.objectId && leg.to.objectId);
    const grant = source.grant ?? destination.grant;
    const face = visible && destination.identity ? { visible: true, identity: destination.identity,
      typeLine: grant?.card.typeLine, oracle: grant?.card.oracle } : undefined;
    const art = landing.art || (source.identity?.name === destination.identity?.name ? source.anchor.art : undefined);
    if (!face) ghost.classList.add("card-back");
    ghost.dataset.motionPhase = "zone-transition";
    layer.append(ghost);
    if (start.objectId) finishCardRelease(layer, start.objectId);
    const animation = ghost.animate(stops.map(({ x, y, width, transform }) => ({
      transform: transform ?? `translate3d(${x - width / 2}px,${y - width * .7}px,0) scale(${width / 70})`,
      easing: "cubic-bezier(.22,.65,.24,1)",
    })), { duration: Math.min(cardPhysics.zoneMaxDuration, (stops.length - 1) * cardPhysics.zoneLegDuration), fill: "both" });
    // Moving into the graveyard/exile can also create a grant. Fly to the
    // real zone, then let the projection enter from its usual left edge.
    const entering = end.objectId && destination.grant && !before.cards.get(end.objectId)?.grant
      ? after.projections.get(end.objectId)?.element : undefined;
    entering?.setAttribute("data-arriving", "");
    const flight = { id: ++this.sequence, ghost, animation, landing, key: end.objectId, face, art, grant, entering };
    landing.element?.setAttribute("data-arriving", "");
    this.flights.add(flight);
    this.forceUpdate();
    animation.onfinish = () => this.remove(flight);
  }

  private remove(flight: Flight) {
    this.flights.delete(flight);
    flight.animation.cancel();
    flight.ghost.remove();
    if (!this.disposed) this.forceUpdate();
    for (const node of [flight.landing.element, flight.entering]) {
      if (node && ![...this.flights].some((other) => other.landing.element === node || other.entering === node)) {
        node.removeAttribute("data-arriving");
      }
    }
  }

  private clear = () => {
    for (const flight of this.flights) this.remove(flight);
    const board = this.layer.current;
    if (board) reconcileCardReleases(board, new Set(), new Set(), true, false);
  };

  private onScroll = (event: Event) => {
    if (event.target === document) this.clear();
    else if (event.target instanceof Element) {
      for (const flight of this.flights) {
        if (flight.landing.element && event.target.contains(flight.landing.element)) this.remove(flight);
      }
    }
  };

  render() {
    return <div ref={this.layer} className="card-movements" aria-hidden="true">
      {[...this.flights].map((flight) => createPortal(<CardSurface card={flight.face ?? { visible: false }}
        prepared={!!flight.grant?.preparedSourceId} manaCost={flight.grant?.manaCost} art={flight.art} />,
      flight.ghost, String(flight.id)))}
    </div>;
  }
}
