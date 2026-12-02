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
type AbilityOrigin = ObjectView & { anchor?: Anchor };
type Leg = Pick<CardMove, "from" | "to" | "castId"> & { restoreGrant?: boolean };
type Flight = { id: number; ghost: HTMLElement; animation: Animation; landing: Anchor; key?: string; refit?: () => void;
  face?: SurfaceCard; art?: string; grant?: ExternalPlayable; entering?: HTMLElement; abilitySourceId?: string };
type Props = { game: Snapshot; online: boolean; pending?: PendingCast; prompt?: Prompt; locked?: boolean };

// Transient entries were visible to this recipient between two publications.
function stackEntries(game: Snapshot) {
  return game.transientStack?.length ? [...game.transientStack, ...game.stack] : game.stack;
}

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
  for (const item of stackEntries(game)) {
    cards.set(item.id, { at: { zone: "stack", seat: item.controllerSeat, objectId: item.id },
      identity: item.identity?.name ? item.identity : undefined });
  }
  if (pending) cards.set(pending.id, { at: pendingEndpoint(pending), identity: pending.identity });
  const objects = new Map<string, Anchor>();
  const zones = new Map<string, Anchor>();
  const projections = new Map<string, Anchor>();
  for (const element of table.querySelectorAll<HTMLElement>("[data-motion-zone], [data-card-id], [data-stack-id]")) {
    const { motionZone, seat, cardId, stackId } = element.dataset;
    if (!motionZone && (!focus.has(stackId || cardId || "") || (stackId && element.closest("[inert]")))) continue;
    const rect = element.getBoundingClientRect();
    if (!rect.width) continue;
    if (motionZone) {
      zones.set(zoneKey({ zone: motionZone, seat: Number(seat) }), { point: point(rect, false) });
    } else {
      const id = stackId || cardId;
      const img = element.querySelector("img");
      if (!id) continue;
      let center = point(rect, true);
      const clip = element.closest(".hand, .stack, .field-row")?.getBoundingClientRect();
      if (clip && !element.hasAttribute("data-landing") && !element.hasAttribute("data-returning")) {
        const battlefield = element.closest(".battlefield")?.getBoundingClientRect();
        const x = Math.max(clip.left, Math.min(center.x, clip.right));
        let y = Math.max(clip.top, Math.min(center.y, clip.bottom));
        if (battlefield) y = Math.max(battlefield.top, Math.min(y, battlefield.bottom));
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
  private fieldResize = new ResizeObserver(() => {
    for (const flight of this.flights) flight.refit?.();
  });
  private departed = new Map<string, AbilityOrigin>();
  private reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  componentDidMount() {
    this.disposed = false;
    this.lastMove = watermark(this.props.game);
    this.awaitingSnapshot = !this.props.online;
    this.reduced.addEventListener("change", this.clear);
    this.layer.current?.parentElement?.querySelectorAll(".battlefield").forEach(field => this.fieldResize.observe(field));
    window.addEventListener("resize", this.clear);
    document.addEventListener("visibilitychange", this.clear);
    document.addEventListener("scroll", this.onScroll, true);
  }

  componentWillUnmount() {
    this.disposed = true;
    this.clear();
    this.fieldResize.disconnect();
    this.reduced.removeEventListener("change", this.clear);
    window.removeEventListener("resize", this.clear);
    document.removeEventListener("visibilitychange", this.clear);
    document.removeEventListener("scroll", this.onScroll, true);
  }

  // Read before React removes the source. The destination is measured after the same commit.
  getSnapshotBeforeUpdate(prev: Props) {
    const table = this.layer.current?.parentElement;
    const { game, online } = this.props;
    if (!table || prev.game === game || prev.game.gameId !== game.gameId || !online || this.awaitingSnapshot || this.reduced.matches) return null;
    const oldStack = new Set(stackEntries(prev.game).map((entry) => entry.id));
    const added = stackEntries(game).filter((entry) => entry.sourceId && !oldStack.has(entry.id));
    const moving = added.length > 0 || this.flights.size > 0 || hasCardReleases(table) ||
      watermark(game) > this.lastMove || prev.pending?.id !== this.props.pending?.id;
    if (!moving) return null;
    // Capture projective geometry only for objects participating in this batch.
    const ids = (game.cardMoves ?? []).filter((move) => move.id > this.lastMove)
      .flatMap((move) => [move.from.objectId, move.to.objectId]);
    for (const cast of [prev.pending, this.props.pending]) if (cast) ids.push(cast.id, cast.from.objectId);
    if (added.length) {
      for (const item of added) ids.push(item.id, item.sourceId);
      // A cast trigger can originate from a spell still on the stack.
      for (const item of [...prev.game.stack, ...game.stack]) if (item.castId) ids.push(item.id);
    }
    return scene(table, prev.game, new Set(ids.filter((id): id is string => !!id)), prev.pending);
  }

  componentDidUpdate(prev: Props, _state: unknown, before: Scene | null) {
    const { game, online } = this.props;
    if (!online) this.awaitingSnapshot = true;
    if (this.awaitingSnapshot || prev.game.gameId !== game.gameId || document.hidden || this.reduced.matches) {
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
      if (prev.game !== game) this.departed.clear();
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
              if (flight.key === origin.objectId) {
                flight.key = stackId;
                flight.ghost.dataset.motionToId = stackId;
              }
            }
          }
        } else {
          moves.push({ from: origin, to: old.from, restoreGrant: true });
        }
      }
      if (pending) moves.push({ from: pending.from, to: pendingEndpoint(pending) });
    }
    this.lastMove = Math.max(this.lastMove, watermark(game));
    for (const path of paths(moves)) this.fly(path, before, after);

    this.flyAbilities(prev.game, game, before, after, moves, table);
    this.departed.clear();
    for (const id of before.focus) {
      const card = before.cards.get(id);
      if (card?.at.zone === "battlefield" && after.cards.get(id)?.at.zone !== "battlefield") {
        this.departed.set(id, { at: card.at, ...find(card.at, before) });
      }
    }
    // A later disclosure can expire while a card is travelling. Remove its face
    // immediately if this viewer can no longer see the destination object.
    for (const flight of this.flights) {
      if (flight.key && flight.face && !after.cards.get(flight.key)?.identity?.name) {
        // A fast pass may resolve an ability before it reaches the pile. Its
        // disclosed host can still finish that visual without restoring a button.
        if (flight.abilitySourceId && !after.cards.has(flight.key) &&
            after.cards.get(flight.abilitySourceId)?.identity?.name === flight.face.identity?.name) continue;
        flight.face = undefined;
        flight.ghost.classList.add("card-back");
        this.forceUpdate();
      }
    }
    this.syncReleases(table, priorityReturned);
  }

  private flyAbilities(prev: Snapshot, game: Snapshot, before: Scene, after: Scene, moves: Leg[], table: Element) {
    const arrived = new Set(stackEntries(prev).map((entry) => entry.id));
    for (const move of moves) if (move.to.zone === "stack" && move.to.objectId) arrived.add(move.to.objectId);
    // The journal is chronological; Forge's current stack is top-first.
    // Paint newer arrivals last, each at its own thumbnail.
    const arrivals = [...(game.transientStack ?? []), ...[...game.stack].reverse()];
    for (const item of arrivals) {
      if (item.castId || !item.sourceId || arrived.has(item.id)) continue;
      arrived.add(item.id);
      const fromBefore = before.cards.get(item.sourceId), fromAfter = after.cards.get(item.sourceId);
      // A permanent may just have entered, left, or been sacrificed to pay the
      // activation cost. Its battlefield location is the visible origin in each case.
      const spell = [...game.stack, ...prev.stack].find((entry) => entry.castId && entry.sourceId === item.sourceId);
      let host = fromBefore ?? fromAfter;
      let source = fromBefore ? before : after;
      if (fromAfter?.at.zone === "battlefield") {
        host = fromAfter;
        source = after;
      } else if (fromBefore?.at.zone !== "battlefield" && spell) {
        source = after.cards.has(spell.id) ? after : before;
        host = source.cards.get(spell.id);
      }
      let origin: AbilityOrigin | undefined = host && { at: host.at, ...find(host.at, source) };
      if (origin?.at.zone !== "battlefield" && !releasedCard(table, item.sourceId)) {
        // An ETB followed by a sacrifice can both resolve before either board
        // is painted. Use the same public battlefield waypoint as the card.
        const entry = moves.find(leg => leg.to.zone === "battlefield" && leg.to.objectId === item.sourceId);
        // A leaves-the-battlefield trigger can arrive one publication after
        // its source disappears. Keep only its previous public board location.
        origin = entry ? { at: entry.to, anchor: after.zones.get(zoneKey(entry.to)), identity: item.identity }
          : this.departed.get(item.sourceId) ?? origin;
      }
      // A redacted stack entry cannot identify which formerly public card
      // activated from a hidden zone. A still-present face-down permanent
      // does have a publicly identifiable board position.
      if (!item.identity?.name && !fromAfter?.identity && fromAfter?.at.zone !== "battlefield") origin = undefined;
      if (!origin?.anchor) {
        // Certain rules objects and undisclosed hosts have no accessible card
        // coordinate. The public controller chip does not identify a hidden slot.
        const at = { zone: "player", seat: item.controllerSeat };
        origin = { at, ...find(at, after) };
      }
      this.fly([{ from: origin.at, to: { zone: "stack", seat: item.controllerSeat, objectId: item.id } }],
        before, after, { id: item.sourceId, origin });
    }
  }

  private syncReleases(table: Element, priorityReturned: boolean) {
    if (!hasCardReleases(table)) return;
    const game = this.props.game;
    const visible = new Set(game.zones.flatMap((zone) => zone.cards.filter((card) => card.visible && card.identity?.name).map((card) => card.id)));
    const permitted = new Set((game.externalPlayables ?? []).map((grant) => grant.objectId));
    for (const id of permitted) visible.add(id);
    reconcileCardReleases(table, visible, permitted, !this.props.online || game.gameOver, priorityReturned);
  }

  private fly(path: Leg[], before: Scene, after: Scene, ability?: { id: string; origin: AbilityOrigin }) {
    const start = path[0].from, end = path[path.length - 1].to;
    const source = ability?.origin ?? find(start, before, true), destination = find(end, after, path[path.length - 1].restoreGrant);
    const landing = destination.anchor, layer = this.layer.current;
    if (!source.anchor || !landing || !layer) return;
    const stops: Point[] = [];
    const previous = start.objectId && [...this.flights].find((flight) => flight.key === start.objectId);
    // If an ETB appeared in the same batch as the permanent entering, finish
    // that journey first, then send a separate image from the battlefield.
    const delay = ability && previous && previous.ghost.dataset.to === start.zone
      ? Math.max(0, Number(previous.animation.effect?.getComputedTiming().endTime ?? 0) - Number(previous.animation.currentTime ?? 0)) : 0;
    if (previous && !ability) {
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
    if (end.objectId) ghost.dataset.motionToId = end.objectId;
    const visible = source.identity?.name && destination.identity?.name &&
      path.every((leg) => leg.from.objectId && leg.to.objectId);
    const grant = source.grant ?? destination.grant;
    const face = visible && destination.identity ? { visible: true, identity: destination.identity,
      typeLine: grant?.card.typeLine, oracle: grant?.card.oracle } : undefined;
    const art = landing.art || (source.identity?.name === destination.identity?.name ? source.anchor.art : undefined);
    if (!face) ghost.classList.add("card-back");
    ghost.dataset.motionPhase = ability ? "ability-to-stack" : "zone-transition";
    if (delay) ghost.style.opacity = "0";
    layer.append(ghost);
    if (start.objectId && (!ability || source.anchor.element?.classList.contains("card-release"))) finishCardRelease(layer, start.objectId);
    const frames = () => stops.map(({ x, y, width, transform }) => ({
      transform: transform ?? `translate3d(${x - width / 2}px,${y - width * .7}px,0) scale(${width / 70})`,
      opacity: 1, easing: "cubic-bezier(.22,.65,.24,1)",
    }));
    const animation = ghost.animate(frames(), { duration: Math.min(cardPhysics.zoneMaxDuration, (stops.length - 1) * cardPhysics.zoneLegDuration), delay, fill: delay ? "forwards" : "both" });
    // Battlefield fit can resize both rows one layout pass after a permanent arrives.
    // Keep the landing and its waiting ETB departure at the same physical card.
    const arriving = end.zone === "battlefield" && landing.element?.matches(".table-card") ? landing.element : undefined;
    const departing = delay && start.zone === "battlefield" && source.anchor.element?.matches(".table-card") ? source.anchor.element : undefined;
    const refit = arriving || departing ? () => {
      if (arriving?.isConnected) stops[stops.length - 1] = releasedPoint(arriving);
      else if (departing?.isConnected && Number(animation.currentTime ?? 0) <= delay) stops[0] = releasedPoint(departing);
      else return;
      (animation.effect as KeyframeEffect).setKeyframes(frames());
    } : undefined;
    // Moving into the graveyard/exile can also create a grant. Fly to the
    // real zone, then let the projection enter from its usual left edge.
    const entering = end.objectId && destination.grant && !before.cards.get(end.objectId)?.grant
      ? after.projections.get(end.objectId)?.element : undefined;
    entering?.setAttribute("data-arriving", "");
    const flight = { id: ++this.sequence, ghost, animation, landing, key: end.objectId, face, art, grant, entering, abilitySourceId: ability?.id, refit };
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
    this.departed.clear();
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
