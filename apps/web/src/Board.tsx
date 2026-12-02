// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ButtonHTMLAttributes } from "react";
import { cancelCardRelease, dismissOpenDetails, dismissPanel } from "./boardMotion";
import { cardArtURL, CardImage, useCardHover, type CardHover } from "./CardImages";
import { CardArcLayout, type HandArcControl } from "./CardArcLayout";
import { CardSurface, surfaceIdentity } from "./CardSurface";
import { DecisionAutomationSettings, useDecisionAutomation } from "./DecisionAutomationSettings";
import { BroadcastOracle } from "./BroadcastOracle";
import { CardMovements } from "./CardMovements";
import { BattlefieldRows, BattlefieldSettings, currentCardTypes, useBattlefieldFit, useBattlefieldLayout } from "./BattlefieldLayout";
import { battlefieldChoice, requiresZonePicker, BattlefieldActions, rangeIds, useBattlefieldBox } from "./BattlefieldChoice";
import { CardFilters, matchingCard, emptyCardFilter, type CardFilter } from "./CardChoiceGrid";
import { SpellStack, type StackEntry } from "./SpellStack";
import { EffectArrows } from "./EffectArrows";
import { useBlockDeclaration } from "./useBlockDeclaration";
import { isManaChoice, ManaChoiceMenu, ActionMenu, type ManaAnchor } from "./ManaChoiceMenu";
import { ConfirmationActions, Decision, Options, simpleConfirmation } from "./Decisions";
import { useAttackDeclaration, type AttackControl } from "./useAttackDeclaration";
import { useCardDrag, type DragCard } from "./useCardDrag";
import { useDuelShortcuts } from "./useDuelShortcuts";
import { PhaseControls, usePriorityStops, YieldMenu } from "./PhaseControls";
import { usePriorityController } from "./usePriorityController";
import type { Card, ExternalPlayable, GameMetadata, Option, Player, Prompt, Response, RulesPriority, Snapshot, Zone } from "./protocol";

const manaColor: Record<string, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green", C: "colorless" };
const undoAction = (option: Option) => option.kind === "undoLand" || option.kind === "undoMana";

const noHover: CardHover = () => {};
const noExternal: ExternalPlayable[] = [];

function activeUse(option: Option) {
  return option.kind === "cast" || option.kind === "activateAbility" || option.kind === "playLand";
}

function surfaceProps(external?: ExternalPlayable, unavailable = false) {
  if (!external) return {};
  const prepared = Boolean(external.preparedSourceId);
  const sourceLabel = prepared ? "Prepared" : external.zone[0].toUpperCase() + external.zone.slice(1);
  return { sourceLabel, prepared, manaCost: external.manaCost, unavailable };
}

function fanPosition(index: number, count: number): CSSProperties {
  const position = count < 2 ? 0 : 2 * index / (count - 1) - 1;
  return { "--fan-angle": `${position * Math.min(12, (count - 1) * 2.3)}deg`,
    "--fan-offset": `${position ** 2 * Math.min(12, (count - 1) * 2.5)}px` } as CSSProperties;
}

const disclosed = (card: Card) => Boolean(card.visible && card.identity?.name);
const visibleFace = (card: Card) => card.visible && !card.faceDown && card.identity?.name ? card.identity : undefined;

function TableCard({ card, actionable, selected, activate, drag, dragging, inspect, hover, style, attack, inZoneViewer, battlefield, external, choiceId }: {
  card: Card; actionable?: boolean; selected?: boolean; activate?: (event: MouseEvent<HTMLButtonElement>) => void; choiceId?: string;
  drag?: ButtonHTMLAttributes<HTMLButtonElement>; inspect?: () => void; hover: CardHover; style?: CSSProperties;
  dragging?: boolean; attack?: AttackControl; inZoneViewer?: boolean; battlefield?: boolean; external?: ExternalPlayable;
}) {
  const face = surfaceIdentity(card, Boolean(external?.preparedSourceId), external?.manaCost);
  const declaration = face && !inZoneViewer ? card.annotations?.filter((item) =>
    item.kind === "namedCard" || item.kind === "chosenType").map((item) =>
    (item.kind === "namedCard" ? "Named: " : "Type: ") + item.value).join(" · ") : undefined;
  // Forge omits counters with zero copies. Only the current permanent types
  // determine whether a loyalty total is applicable, including on face-down cards.
  const loyalty = battlefield && currentCardTypes(card).includes("Planeswalker")
    ? card.counters?.find(counter => counter.name.toUpperCase() === "LOYALTY")?.value ?? 0 : undefined;
  const name = face?.name ?? (card.faceDown ? "Face-down permanent" : "Hidden card");
  return <div className={`card-slot ${card.tapped ? "tapped" : ""}`} data-dragging={dragging || undefined} style={style}>
    <button key={face ? cardArtURL(face) : "back"} type="button" className={`table-card ${face && card.land ? "land" : ""} ${face ? "" : "card-back"}`}
      data-card-id={card.id} data-choice-id={choiceId} data-attack-state={attack?.state} data-actionable={Boolean(actionable)} data-tapped={Boolean(card.tapped)}
      aria-label={name} aria-description={[declaration, loyalty !== undefined && `Loyalty ${loyalty}`, card.copy && "Copy", card.summoningSick && "Summoning sickness", attack?.label ? `${attack.state === "blocking" ? "Blocking" : "Assigned to"} ${attack.label}` : attack?.state === "target" && "Legal combat target"].filter(Boolean).join(". ") || undefined}
      aria-pressed={choiceId ? Boolean(selected) : selected || undefined}
      aria-disabled={!activate && !drag || undefined} tabIndex={!activate && !drag ? -1 : undefined}
      onClick={activate} {...drag}
      onMouseEnter={(event) => hover(face, event.currentTarget)} onMouseLeave={() => hover()}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) hover(face, event.currentTarget); }}
      onBlur={() => hover()} onContextMenu={inspect && ((event) => { event.preventDefault(); inspect(); })}>
      <CardSurface card={card} {...surfaceProps(external, !actionable)}>
        {!inZoneViewer && (card.power !== undefined || loyalty !== undefined) && <span className="permanent-totals">
          {card.power !== undefined && <b className="pt">{card.power}/{card.toughness}</b>}
          {loyalty !== undefined && <b className="loyalty-badge" title={`Loyalty ${loyalty}`} data-loyalty={loyalty}>{loyalty}</b>}
        </span>}
        {attack?.state === "blocking" ? <span className="combat-tag">Blocking {attack.label}</span> : attack?.state === "attacking" ? <span className="combat-tag">→ {attack.label}</span>
          : card.attacking && <span className="combat-tag">Attacking</span>}
        {Boolean(card.blocking?.length) && <span className="combat-tag">Blocking</span>}
      </CardSurface>
    </button>
    {declaration && <span className="permanent-declaration">{declaration}</span>}
  </div>;
}

function PlayerChip({ player, zone, zones, own, active, target, selected, selectTarget, selectZone, attack, zoneCandidate }: {
  player: Player; zone: (name: string) => Zone | undefined; zones: string[]; own: boolean;
  zoneCandidate?: (zone: Zone) => boolean; active: boolean; attack?: AttackControl; target?: boolean; selected?: boolean; selectTarget: () => void; selectZone?: (zone: Zone) => void;
}) {
  return <div className="player-chip">
    <button type="button" className="player-life" data-motion-zone="player" data-seat={player.seat} data-attack-state={attack?.state} data-actionable={Boolean(target)} data-active={active}
      onClick={selectTarget} disabled={!target} aria-label={`Target ${player.name}`} aria-description={`${player.life} life`}
      aria-pressed={target ? selected : undefined}>
      <span className="monogram" aria-hidden="true">{player.name.slice(0, 1).toUpperCase()}</span>
      <span className="player-name" title={player.name}>{player.name}</span>
      <strong className="life-total" key={player.life}>{player.life}</strong>
    </button>
    <div className="zones">{zones.map((name) => {
      const entry = zone(name);
      const shortcut = own && (name === "graveyard" ? "G" : name === "exile" ? "X" : undefined);
      return <button aria-keyshortcuts={shortcut || undefined} title={shortcut ? name + " (" + shortcut + ")" : undefined} className="zone-button" type="button" key={name} data-actionable={entry && zoneCandidate?.(entry) || undefined} data-motion-zone={name === "hand" ? undefined : name} data-seat={player.seat} disabled={!selectZone || !entry || (name !== "sideboard" && !entry.cards?.some(disclosed))}
        onClick={() => entry && selectZone?.(entry)}>{name === "sideboard" ? "Sideboard" : name} <strong>{entry?.count ?? 0}</strong></button>;
    })}</div>
  </div>;
}

type Props = { game: Snapshot; seat: number; prompt?: Prompt; locked: boolean; metadata?: GameMetadata;
  rejectedAutomation?: boolean; answer: (prompt: Prompt, response: Response, automatic?: boolean) => void | boolean; back: () => void; tournamentTable?: boolean;
  online: boolean; sendPriority: (preference: RulesPriority) => void; spectating?: boolean };
export function Board({ game, seat, prompt, locked, rejectedAutomation = false, metadata, answer, back, tournamentTable, online, sendPriority, spectating = false }: Props) {
  const [reviewId, setReviewId] = useState<string>();
  const showHover = useCardHover();
  const [openedZone, setOpenedZone] = useState<{ zone: string; ownerSeat: number }>();
  const [zoneSearch, setZoneSearch] = useState<{ key: string; filter: CardFilter }>();
  const [actionMenu, setActionMenu] = useState<{ promptId: number; optionIds: string[]; externalId?: string }>();
  const [targetSelection, setTargetSelection] = useState<{ gameId: string; promptId: number; ids: string[]; anchor?: string }>();
  const manaAnchor = useRef<ManaAnchor>(undefined);
  const targetIds = targetSelection?.gameId === game.gameId && targetSelection.promptId === prompt?.promptId ? targetSelection.ids : [];
  const isCurrent = prompt?.gameId === game.gameId && prompt.roomId === game.roomId;
  const currentPrompt = !spectating && online && !game.gameOver && isCurrent && prompt?.pending ? prompt : undefined;
  const da = useDecisionAutomation(game.roomId, game.gameId, seat);
  const zonePicker = requiresZonePicker(currentPrompt, game);
  const pickerPromptId = zonePicker ? currentPrompt?.promptId : undefined;
  useLayoutEffect(() => {
    if (pickerPromptId !== undefined) {
      setOpenedZone(undefined);
      setReviewId(undefined);
    }
  }, [game.gameId, pickerPromptId]);
  const autoChoice = rejectedAutomation || zonePicker ? undefined : da.responseFor(currentPrompt, game.pendingCast);
  const decision = autoChoice ? undefined : currentPrompt;
  const scope = JSON.stringify([game.roomId, game.gameId, seat, spectating]);
  const arc = useRef<HandArcControl>(null);
  const sideboard = !spectating ? game.zones.find(zone => zone.zone === "sideboard" && zone.ownerSeat === seat) : undefined;
  const available = useMemo(() => !spectating && !game.gameOver
    ? game.externalPlayables?.filter((entry) => entry.permissionSeat === seat &&
      (entry.zone !== "sideboard" || sideboard?.cards.some(card => card.id === entry.objectId && disclosed(card)))) ?? noExternal : noExternal,
  [spectating, game.gameOver, game.externalPlayables, seat, sideboard]);
  const hand = game.zones.find((entry) => entry.ownerSeat === seat && entry.zone === "hand");

  const handFaces = useMemo(() => hand?.cards.filter(visibleFace) ?? [], [hand]);
  const disclosedObjects = useMemo(() => new Set(game.zones.flatMap((zone) =>
    zone.cards.filter(disclosed).map((card) => card.id))), [game.zones]);

  // A real card can leave and re-enter a hand within one published snapshot.
  // A grip on the old object must not carry over just because Forge reused its ID.
  const priorHandVersions = useRef(new Map<string, number>());
  const handVersions = useMemo(() => {
    const versions = new Map(hand?.cards.map((card) => [card.id, priorHandVersions.current.get(card.id) ?? 0]));
    for (const move of game.cardMoves ?? []) {
      const id = move.to.objectId;
      if (move.to.zone === "hand" && id && versions.has(id)) versions.set(id, Math.max(versions.get(id)!, move.id));
    }
    return versions;
  }, [hand, game.cardMoves]);
  useLayoutEffect(() => { priorHandVersions.current = handVersions; }, [handVersions]);

  function projection(card: DragCard) {
    return card.externalId ? available.find((item) => item.id === card.externalId && item.objectId === card.cardId) : undefined;
  }
  function locate(card: DragCard) {
    if (card.gameId !== game.gameId) return;
    if (card.group === "external" || card.zone === "sideboard") return projection(card)?.card;
    if (card.group === "hand") return hand?.cards.find((item) => item.id === card.cardId && visibleFace(item));
    return game.zones.filter((zone) => zone.zone === card.zone).flatMap((zone) => zone.cards).find((item) => item.id === card.cardId);
  }
  function playOptions(card: DragCard) {
    const grant = projection(card);
    if (!online || locked || game.gameOver || !decision?.supported || !locate(card)) return [];
    return decision.options.filter((option) => option.cardId === card.cardId && activeUse(option) &&
      (!grant || grant.operations.some((kind) => kind === option.kind)) &&
      (decision.kind === "chooseAction" || option.kind === "cast" || option.kind === "playLand" ||
        (grant && decision.kind === "payManaCost")));
  }
  const cardDrag = useCardDrag({ gameId: game.gameId, scope, enabled: online && !spectating && !game.gameOver, arc,
    incarnation: (card) => card.group === "hand" ? handVersions.get(card.cardId) : card.externalId,
    isPresent: (card) => Boolean(locate(card)), canPlay: (card) => playOptions(card).length > 0,
    onPlay: (card) => chooseAction(playOptions(card), card.externalId), onLift: () => showHover() });
  const activeDrag = cardDrag.dragging;
  const dragView = activeDrag && locate(activeDrag);
  const cardInMotion = Boolean(activeDrag);
  const moves = game.cardMoves ?? [];
  const watermark = moves.at(-1)?.id ?? 0;
  const previousMove = useRef(watermark);
  const movingObjectIds = new Set(moves.filter((move) => move.id > previousMove.current && move.from.objectId)
    .map((move) => move.from.objectId!));
  if (game.pendingCast?.from.objectId) movingObjectIds.add(game.pendingCast.from.objectId);
  useLayoutEffect(() => { previousMove.current = watermark; }, [watermark]);
  const boardRef = useDuelShortcuts(!spectating && online && !locked && !game.gameOver && !cardInMotion && (!decision || decision.supported));
  const priority = decision?.kind === "chooseAction";
  const pass = decision?.options.find((option) => option.responseId === "$pass");
  const myTurn = game.activeSeat === seat;
  const priorityStops = usePriorityStops(game.roomId, online && !game.gameOver, sendPriority, !spectating);
  const priorityControl = usePriorityController({ game, seat, decision: currentPrompt, automaticDecision: !!autoChoice, online: online && !spectating, locked,
    busy: cardInMotion || !!decision && actionMenu?.promptId === decision.promptId, rejected: rejectedAutomation, ...priorityStops });
  const autoResponse = autoChoice ?? priorityControl.autoResponse;
  useEffect(() => {
    if (currentPrompt && online && !locked && !rejectedAutomation && autoResponse) {
      const sent = answer(currentPrompt, autoResponse, true);
      if (sent && autoChoice) da.pinOrder(currentPrompt);
    }
  }, [currentPrompt, online, locked, rejectedAutomation, autoResponse, answer]);
  const hidePass = Boolean(priorityControl.passing || priorityControl.continuing);
  const owner = game.players.find((player) => player.seat === seat);
  const opponent = game.players.find((player) => player.seat !== seat);
  const allPermanents = useMemo(() => game.zones.filter(zone => zone.zone === "battlefield").flatMap(zone => zone.cards ?? []), [game.zones]);
  const selecting = Boolean(!game.gameOver && decision?.supported &&
    (decision.targets?.length || decision.combatSources?.length || isManaChoice(decision) ||
      ["chooseCards", "chooseBoardTargets", "mulliganPutBack", "chooseAttackers", "chooseBlockers", "payManaCost",
        "chooseDamageAssignmentOrder", "chooseCombatDamageAssignment"].includes(decision.kind)));
  const field = useBattlefieldLayout(scope, JSON.stringify(spectating ? ["spectator"] : ["seat", owner?.name]),
    allPermanents, game.cardMoves, selecting, !decision && !!game.promptFollows && !game.gameOver, game.gameOver);
  const fit = useBattlefieldFit(field, opponent?.seat, seat, scope, decision?.kind === "chooseAttackers");
  const attackPrompt = !game.gameOver && decision?.supported && decision.kind === "chooseAttackers" ? decision : undefined;
  const attacks = useAttackDeclaration(attackPrompt, opponent?.seat);
  useEffect(() => {
    if (!openedZone) return;
    const open = game.zones.find(zone => zone.ownerSeat === openedZone.ownerSeat && zone.zone === openedZone.zone);
    if (!open || (open.zone === "sideboard" ? open !== sideboard : !open.cards.some(disclosed))) setOpenedZone(undefined);
  }, [game.zones, sideboard, openedZone]);
  const payment = decision?.supported && decision.kind === "payManaCost" ? decision : undefined;
  const manaPrompt = !game.gameOver && isManaChoice(decision) ? decision : undefined;
  const confirmation = !game.gameOver && !manaPrompt && simpleConfirmation(decision);
  const paymentAction = payment?.options.find((option) => option.responseId === "$auto-pay") ??
    payment?.options.find((option) => option.responseId === "$pay");

  const boardChoice = !game.gameOver && !zonePicker ? battlefieldChoice(decision, game) : undefined;
  const blockPrompt = decision?.supported && !game.gameOver && decision.kind === "chooseBlockers" &&
    [...decision.combatSources, ...decision.combatTargets].every((item) => allPermanents.some((c) => c.id === item.objectId)) ? decision : undefined;
  const blocks = useBlockDeclaration(blockPrompt);
  useBattlefieldBox(boardRef, !locked && online && boardChoice?.prompt.unorderedSelection && boardChoice.max > 1
    ? JSON.stringify([scope, decision?.promptId]) : undefined, (ids, additive) => {
    if (!boardChoice || !decision) return;
    const next = additive ? [...targetIds] : [];
    for (const id of ids) if (next.length < boardChoice.max && !boardChoice.selected.has(id) && !next.includes(id)) next.push(id);
    replaceSelection(next);
  });
  if (!owner || !opponent) return <main className="shell"><p>Waiting for both seats.</p></main>;
  const zoneFor = (who: number, zone: string) => game.zones.find((entry) => entry.ownerSeat === who && entry.zone === zone);
  const visibleZone = openedZone?.zone === "sideboard" ? (openedZone.ownerSeat === seat ? sideboard : undefined)
    : openedZone && zoneFor(openedZone.ownerSeat, openedZone.zone);
  const zoneSearchKey = JSON.stringify([scope, decision?.promptId, visibleZone?.ownerSeat, visibleZone?.zone]);
  const zoneFilter = zoneSearch?.key === zoneSearchKey ? zoneSearch.filter : emptyCardFilter;
  const zoneChoices = visibleZone?.cards.filter(disclosed).map((card) => {
    const candidate = decision?.cards.find((c) => c.id === card.id);
    return { card, name: card.identity!.name, typeLine: candidate?.typeLine || card.typeLine,
      colors: candidate?.colors, manaValue: candidate?.manaValue };
  }) ?? [];
  const filteringZone = !!visibleZone && !!boardChoice && zoneChoices.length > 6;
  function viewerFace(card: Card) {
    const grant = available.find((entry) => entry.objectId === card.id);
    if (grant) return grant.card;
    return card.faceDown && disclosed(card) ? { ...card, faceDown: false } : card;
  }
  const libraryTopCard = visibleZone?.zone === "library" ? visibleZone.cards.find(disclosed) : undefined;
  const libraryTop = libraryTopCard && viewerFace(libraryTopCard);
  const pendingCast = game.gameOver ? undefined : game.pendingCast;
  // A real stack instance inherits the announcement's render key. Abilities of
  // the same card keep their distinct stack IDs.
  const visibleStack = game.stack.map((object) => ({ ...object, renderKey: object.castId }));
  const stack: StackEntry[] = pendingCast ? [{ ...pendingCast, pending: true, renderKey: pendingCast.id,
    text: pendingCast.identity.name || "Face-down spell" }, ...visibleStack] : visibleStack;
  const reviewedStackObject = reviewId ? stack.find((object) => object.id === reviewId || object.renderKey === reviewId) : undefined;
  const review: Card | undefined = libraryTop ?? (reviewedStackObject ? { id: reviewedStackObject.id, identity: reviewedStackObject.identity,
    visible: true, copy: reviewedStackObject.copy, oracle: reviewedStackObject.text, ownerSeat: -1, controllerSeat: -1 }
    : reviewId ? available.find((item) => item.objectId === reviewId)?.card ??
      visibleZone?.cards.filter(disclosed).map(viewerFace).find((card) => card.id === reviewId) ?? game.zones.flatMap((zone) => zone.cards ?? []).find((card) => card.id === reviewId && visibleFace(card)) : undefined);
  const opponentHand = zoneFor(opponent.seat, "hand");
  const opponentHandCount = opponentHand?.count ?? 0;
  const reviewedPermission = available.find((entry) => entry.objectId === review?.id);
  const reviewFace = review && surfaceIdentity(review, Boolean(reviewedPermission?.preparedSourceId), reviewedPermission?.manaCost);
  const notices = spectating ? undefined : game.viewerNotices;
  const actionPermission = actionMenu?.externalId ? available.find((entry) => entry.id === actionMenu.externalId) : undefined;
  const currentMenu = actionMenu && decision?.promptId === actionMenu.promptId
    ? decision.options.filter((option) => actionMenu.optionIds.includes(option.responseId) &&
      (!actionMenu.externalId || !activeUse(option) || actionPermission?.operations.some((kind) => kind === option.kind))) : undefined;
  const actionSource = currentMenu?.[0]?.cardId;
  const actionCard = actionSource && currentMenu?.every((option) => option.cardId === actionSource)
    ? actionPermission?.card ?? game.zones.flatMap((zone) => zone.cards).find((card) => card.id === actionSource) : undefined;
  const respond = (response: Response) => {
    if (decision && !locked) {
      setActionMenu(undefined);
      const zoneAction = visibleZone && (visibleZone.zone === "sideboard" || visibleZone.zone === "command") &&
        decision.options.some(option => option.responseId === response.responseId && visibleZone.cards.some(card => card.id === option.cardId));
      if (zoneAction || boardChoice && openedZone) { setReviewId(undefined); setOpenedZone(undefined); }
      showHover();
      return answer(decision, response);
    }
  };

  const hoverCard: CardHover = (identity, source) => showHover(activeDrag ? undefined : identity, source);

  function replaceSelection(ids: string[], anchor?: string) {
    if (decision && !locked) setTargetSelection({ gameId: decision.gameId, promptId: decision.promptId, ids, anchor });
  }

  function selectId(id: string, max: number, event?: MouseEvent) {
    if (!decision || locked || !online) return;
    if (boardChoice?.singleton) return respond(boardChoice.response([id]));
    const anchor = targetSelection?.gameId === decision.gameId && targetSelection.promptId === decision.promptId ? targetSelection.anchor : undefined;
    if (event?.shiftKey && decision.unorderedSelection && max > 1) {
      const next = [...targetIds];
      for (const value of rangeIds(event, anchor, id)) if (next.length < max && !next.includes(value)) next.push(value);
      replaceSelection(next, anchor ?? id);
    } else if (targetIds.includes(id)) replaceSelection(targetIds.filter((value) => value !== id), id);
    else if (max === 1) replaceSelection([id], id);
    else if (targetIds.length < max) replaceSelection([...targetIds, id], id);
  }
  function toggleTarget(id: string, event?: MouseEvent) {
    if (decision?.kind === "chooseBoardTargets" && decision.targets.some((item) => item.responseId === id && !item.selected))
      selectId(id, decision.maxSelections, event);
  }

  function chooseAction(options: Option[], externalId?: string, origin?: HTMLElement) {
    if (!decision || locked) return;
    const cardId = options[0]?.cardId;
    if (cardId) {
      const source = origin ?? boardRef.current?.querySelector<HTMLElement>(`.table-card[data-card-id="${CSS.escape(cardId)}"]`);
      if (source) manaAnchor.current = { gameId: game.gameId, cardId, node: source, rect: source.getBoundingClientRect() };
    }
    if (options.length === 1) return respond({ responseId: options[0].responseId });
    if (options.length > 1) return setActionMenu({ promptId: decision.promptId, optionIds: options.map((option) => option.responseId), externalId });
  }

  function toggleDecisionCard(id: string, event?: MouseEvent) {
    if (decision?.supported && decision.cards.some((card) => card.id === id && !card.readOnly))
      selectId(id, decision.maxCardSelections, event);
  }

  function showCard(card: Card, zone: string, view: {
    style?: CSSProperties; viewer?: boolean; inArc?: boolean; external?: ExternalPlayable; exiting?: boolean;
  } = {}) {
    const { external, inArc, viewer } = view;
    const targets = !zonePicker && !external && decision?.kind === "chooseBoardTargets" ? decision.targets.filter((t) => t.objectId === card.id && !t.selected) : [];
    const cardPrompt = decision?.kind === "chooseCards" || decision?.kind === "mulliganPutBack";
    const cardCandidate = !zonePicker && !external && cardPrompt ? decision.cards.find((c) => c.id === card.id && !c.readOnly) : undefined;
    const id = cardCandidate ? card.id : targets.length === 1 ? targets[0].responseId : undefined;
    const selected = Boolean(id && targetIds.includes(id));
    const max = decision && (cardPrompt ? decision.maxCardSelections : decision.maxSelections);
    const canSelect = id && max !== undefined && (selected || max === 1 || targetIds.length < max);
    const choose = !locked && canSelect ? (event: MouseEvent) => selectId(id, max!, event) : undefined;
    // Outside-game grants and a declared companion can be used while browsing their own zone.
    const sideViewer = viewer && zone === "sideboard";
    const directViewer = sideViewer || viewer && zone === "command" && card.ownerSeat === seat;
    const grant = viewer ? available.find(item => item.objectId === card.id && item.zone === zone) : undefined;
    const movedEntry = grant && !directViewer;
    const options = decision?.supported ? decision.options.filter((option) => option.cardId === card.id && !undoAction(option) &&
      (!sideViewer || !activeUse(option) || grant?.operations.some(kind => kind === option.kind)) &&
      !(movedEntry && activeUse(option) && (decision.kind === "chooseAction" || decision.kind === "payManaCost"))) : [];
    const descriptor: DragCard = { cardId: card.id, zone, gameId: game.gameId,
      group: external ? "external" : inArc ? "hand" : "zone", externalId: (external ?? (directViewer ? grant : undefined))?.id };
    const play = external || inArc || viewer && !movedEntry ? playOptions(descriptor) : [];
    const clickOptions = directViewer ? options : options.filter((option) => !play.includes(option));
    const interact = online && !spectating && !game.gameOver && !view.exiting;
    const canDrag = interact && !zonePicker && (Boolean(inArc) || play.length > 0);
    const inspect = spectating || !visibleFace(card) ? undefined : () => setReviewId(card.id);
    const combat = !locked && zone === "battlefield" ? blockPrompt ? blocks.cardControl(card.id)
      : attackPrompt ? attacks.cardControl(card.id) : undefined : undefined;
    const activate = spectating || view.exiting ? undefined
      : (boardChoice || (attackPrompt || blockPrompt) && zone === "battlefield") && !external ? choose ?? combat?.activate ?? (viewer ? inspect : undefined)
      : (event: MouseEvent) => {
        if (choose) choose(event);
        else if (interact && !locked && clickOptions.length && !external) chooseAction(clickOptions, directViewer ? grant?.id : undefined, event.currentTarget as HTMLElement);
        else if (interact && play.length && !viewer) chooseAction(play, external?.id, event.currentTarget as HTMLElement);
        else inspect?.();
      };
    const actionable = !locked && !view.exiting && Boolean(external ? play.length : choose || combat?.activate || options.length);
    return <TableCard key={card.id} card={card} actionable={actionable} choiceId={id} attack={combat} inZoneViewer={viewer} battlefield={zone === "battlefield" && !viewer && !external} external={external}
      selected={combat?.state === "choosing" || combat?.state === "attacking" || combat?.state === "blocking" ||
        combat?.state === "defending" || selected || cardCandidate?.selected || (!external && decision?.targets.some((t) => t.objectId === card.id && t.selected))}
      activate={activate} inspect={inspect} hover={inArc ? noHover : hoverCard} style={view.style}
      dragging={activeDrag?.cardId === card.id && activeDrag.group === descriptor.group && activeDrag.zone === zone}
      drag={canDrag ? cardDrag.handlers(descriptor) : undefined} />;
  }

  function showHand(zone: Zone | undefined, away: boolean) {
    const count = zone?.count ?? 0;
    const known = zone?.cards.filter(visibleFace) ?? [];
    return <div className="hand-fan">
      {known.map((card, index) => showCard(card, "hand", { style: fanPosition(index, count) }))}
      {Array.from({ length: Math.max(0, count - known.length) }, (_, i) => {
        const style = fanPosition(known.length + i, count);
        return away ? <span key={i} aria-hidden="true" className="opponent-card-back card-back" style={style} />
          : <span key={i} aria-hidden="true" className="card-slot" style={style}><span className="table-card card-back" /></span>;
      })}
    </div>;
  }

  const showPlayer = (player: Player, own: boolean) => {
    const targets = !zonePicker && decision ? decision.targets.filter((target) => target.kind === "player" && target.seat === player.seat && !target.selected) : [];
    const canSelect = targets.length === 1 && (targetIds.includes(targets[0].responseId) || decision!.maxSelections === 1 || targetIds.length < decision!.maxSelections);
    const combat = attackPrompt ? attacks.playerControl(player.seat) : undefined;
    return <PlayerChip player={player} own={own} attack={combat} zone={(zone) => zoneFor(player.seat, zone)}
      zones={[...(own ? [] : ["hand"]), "library", "graveyard", "exile", ...(zoneFor(player.seat, "command")?.count ? ["command"] : []),
        ...(own && sideboard ? ["sideboard"] : [])]}
      zoneCandidate={(zone) => zone.cards.some((card) => boardChoice?.candidates.has(card.id))}
      active={!game.gameOver && game.activeSeat === player.seat}
      selected={targets.some((target) => targetIds.includes(target.responseId))}
      target={!locked && Boolean(combat?.activate || canSelect)}
      selectTarget={combat?.activate ?? (() => targets.length === 1 && toggleTarget(targets[0].responseId))}
      selectZone={(zone) => {
        setReviewId(undefined);
        setOpenedZone({ ownerSeat: zone.ownerSeat, zone: zone.zone });
      }} />;
  };
  const showPermanent = (card: Card) => showCard(card, "battlefield");
  const combatTarget = attacks.choosing ?? blocks.source;
  const choiceKey = JSON.stringify([decision?.promptId, combatTarget?.responseId]);
  const fieldChoices = new Set<string>(boardChoice?.candidates.keys());
  for (const target of decision?.targets ?? []) if (target.objectId) fieldChoices.add(target.objectId);
  for (const target of decision?.combatTargets ?? []) {
    if (target.objectId && combatTarget?.validTargetIds.includes(target.responseId)) fieldChoices.add(target.objectId);
  }
  const selectedPermanent = (id: string) => {
    const key = boardChoice?.candidates.get(id) ?? decision?.targets.find(t => t.objectId === id)?.responseId;
    const combat = attackPrompt ? attacks.cardControl(id) : blockPrompt ? blocks.cardControl(id) : undefined;
    return Boolean(key && (targetIds.includes(key) || boardChoice?.selected.has(key)) ||
      combat?.state === "blocking" || combat?.state === "attacking" || combat?.state === "choosing");
  };
  const turnLabel = game.gameOver ? "Game over" : myTurn && !spectating ? "Your turn"
    : `${(myTurn ? owner : opponent).name}'s turn`;
  const priorityOptions = priority ? decision.options.filter((option) =>
    undoAction(option) || !option.cardId && option.kind !== "pass" && option.responseId !== "$pass-stack") : [];

  return <main ref={boardRef} className="duel" {...cardDrag.clickGuard}>
    <section ref={fit.table} className="table" aria-label="Duel table" data-drag-active={Boolean(activeDrag && playOptions(activeDrag).length)}
      style={{ ...fit.style, "--stack-overlap-count": Math.max(0, stack.length - 1) } as CSSProperties}>
      <div className="player-info opponent-info">{showPlayer(opponent, false)}</div>
      <section data-motion-zone="hand" data-seat={opponent.seat} className="hand opponent-hand revealed-hand"
        aria-label={`${spectating ? opponent.name + "'s" : "Opponent"} hand, ${opponentHandCount} cards`}>
        {showHand(opponentHand, true)}
      </section>
      <aside className="duel-tools">
        {!spectating && <DecisionAutomationSettings automation={da} />}
        <BattlefieldSettings field={field} />
        {metadata && <p className="score">Game {metadata.gameNumber} · {metadata.score[seat] ?? 0}–{metadata.score[opponent.seat] ?? 0}</p>}
        {(metadata || Boolean(notices?.length)) && <details className="log"><summary aria-keyshortcuts="L" onClick={(event) => dismissOpenDetails(event.currentTarget)}>Game log</summary>
          <div className="log-content">
            {notices && notices.length > 0 && <>
              <h3>Your notices</h3>
              <ol aria-label="Your notices" reversed>{notices.slice().reverse().map((notice) =>
                <li key={notice.id}>{notice.turn > 0 ? `Turn ${notice.turn}` : "Pregame"} · {notice.text}</li>)}</ol>
              {metadata && <h3>Table history</h3>}
            </>}
            {metadata && <ol aria-label="Game log">{metadata.log.map((entry) => <li key={entry.id}>{entry.text}</li>)}</ol>}
          </div>
        </details>}
      </aside>
      <section className="battlefield away" data-motion-zone="battlefield" data-seat={opponent.seat} aria-label={spectating ? `${opponent.name}'s battlefield` : "Opponent battlefield"}>
        <BattlefieldRows key={scope + ":away"} field={field} seat={opponent.seat} sheet={fit.sheets[0]} players={game.players} selected={selectedPermanent} choices={fieldChoices} choiceKey={choiceKey} renderCard={showPermanent} />
      </section>
      <div className="center-line">
        <span className="waiting" role="status" data-decision={Boolean(decision && !locked)}>{
          game.gameOver ? (game.winnerSeat === undefined ? "Draw" : game.winnerSeat === seat && !spectating ? "You won"
            : `${(game.winnerSeat === seat ? owner : opponent).name} won`)
            : !online ? "Reconnecting…" : spectating ? "Watching live" : priorityControl.status ? priorityControl.status : locked ? "Syncing…"
            : attackPrompt ? (attacks.choosing ? `Choose a defender for ${attacks.choosing.label}` : "Declare attackers")
            : priority ? "Your priority" : decision ? "Your decision" : "Waiting for opponent"
        }</span>
      </div>
      <section className="battlefield home" data-motion-zone="battlefield" data-seat={seat} aria-label={spectating ? `${owner.name}'s battlefield` : "Your battlefield"}>
        <BattlefieldRows key={scope + ":home"} field={field} seat={seat} sheet={fit.sheets[1]} players={game.players} selected={selectedPermanent} choices={fieldChoices} choiceKey={choiceKey} renderCard={showPermanent} />
      </section>
      <div className="player-info own-info">{showPlayer(owner, true)}
        <div className="mana-pool" aria-label="Mana pool"><small>Mana pool</small>
          {owner.manaPool.length ? owner.manaPool.map((mana) =>
            <span key={mana.name} className={`mana ${manaColor[mana.name] ?? ""}`}>{mana.name} {mana.value}</span>) : <span>Empty</span>}
        </div>
      </div>
      <section className="hand own-hand" data-motion-zone="hand" data-seat={seat} aria-label={spectating ? `${owner.name}'s hand` : "Your hand"}>
        {spectating ? showHand(hand, false) : <CardArcLayout ref={arc} scope={scope} snapshot={game}
          online={online} hand={handFaces} external={available}
          unknownCount={Math.max(0, (hand?.count ?? 0) - handFaces.length)}
          draggingCardId={activeDrag?.cardId} movingObjectIds={movingObjectIds}
          visibleObjectIds={disclosedObjects}
          renderCard={(card, external, exiting) => showCard(card, external?.zone ?? "hand", { inArc: true, external, exiting })} />}
      </section>
      <div className="stack-track">
        <SpellStack objects={stack} targets={locked || zonePicker || decision?.kind !== "chooseBoardTargets" ? undefined : decision.targets} targetIds={targetIds} max={decision?.maxSelections ?? 0}
          hoverCard={hoverCard} toggleTarget={toggleTarget} inspect={(id) => { setOpenedZone(undefined); setReviewId(id); }} />
      </div>
      {online && !game.gameOver && <EffectArrows key={scope} game={game} />}
      <CardMovements key={`${game.roomId}:${game.gameId}:${seat}:${spectating}`} game={game} online={online} pending={pendingCast} locked={locked} prompt={decision} />
      {!spectating && <div className="action-dock">
        {decision && !priority && !payment && !attackPrompt && !blockPrompt && !confirmation && !manaPrompt && !boardChoice && <Decision key={`${decision.gameId}:${decision.promptId}`} prompt={decision}
          toggleTarget={toggleTarget} targetIds={targetIds} toggleCard={toggleDecisionCard} clearCards={() => replaceSelection([])} submit={respond} disabled={locked} automation={da} />}
        {priorityControl.continuing && <button type="button" className="stop-yield" aria-keyshortcuts="Escape"
          onClick={priorityControl.cancel}>Cancel auto-pass</button>}
        <fieldset className="priority-actions" aria-label="Priority controls" disabled={locked}>
          {boardChoice ? <BattlefieldActions choice={boardChoice} ids={targetIds} clear={() => replaceSelection([])} submit={respond} /> : confirmation ? <ConfirmationActions confirmation={confirmation} submit={respond} /> : blockPrompt ? <>
            <div className="confirmation-question" role="status"><strong>{blockPrompt.title || "Declare blockers"}</strong>
              <span>{blocks.source ? `Choose an attacker for ${blocks.source.label}` : "Choose a blocker, then the attacker it blocks."}</span>
              <span>{blocks.pairs.length} assigned</span></div>
            {(blocks.source || blocks.pairs.length > 0) && <button type="button" aria-keyshortcuts="Escape" onClick={blocks.clear}>Clear</button>}
            <button type="button" className="primary" disabled={!blocks.complete} aria-keyshortcuts="Space"
              onClick={() => respond({ responseId: "$submit", assignments: blocks.pairs })}>{blocks.pairs.length ? "Confirm blocks" : "No blocks"}</button>
          </> : attackPrompt ? <>
            <div className="attack-shortcuts">
              <button type="button" disabled={!attacks.canStrikeAll} onClick={attacks.strikeAll}>All Strike</button>
              <button type="button" onClick={() => respond({ responseId: "$submit", assignments: [] })}>No Attack</button>
            </div>
            {attacks.hasDraft && <button className="quiet" type="button" aria-keyshortcuts="Escape" onClick={attacks.clear}>Cancel</button>}
            <button className="primary" type="button" aria-keyshortcuts="Space" disabled={Boolean(attacks.choosing)}
              onClick={() => respond({ responseId: "$submit", assignments: attacks.assignments })}>Confirm</button>
          </> : <>
            {payment && <section className="mana-payment" aria-label="Mana payment">
              <strong role="status">{payment.title || "Pay mana"}</strong>
              <Options options={payment.options.filter((option) => option !== paymentAction &&
                (!option.cardId || option.kind === "undoMana"))} submit={respond} />
              {payment.cancellable && !payment.options.some((option) => option.responseId === "$cancel") &&
                <button type="button" className="quiet" onClick={() => respond({ responseId: "$cancel" })}>Cancel action</button>}
            </section>}
            {priorityOptions.length > 0 && <Options options={priorityOptions} submit={respond} />}
            {!priorityControl.continuing && !priorityStops.hold && !game.gameOver && (priority || !decision) &&
              <YieldMenu game={game} seat={seat} disabled={!priorityControl.canBegin} begin={priorityControl.begin} />}
            {game.gameOver && metadata?.result?.matchFinished ? <button className="primary" type="button" onClick={back}>
              {tournamentTable ? "Return to tournament" : "Return to room"}
            </button> : paymentAction ? <button type="button" className="primary" aria-keyshortcuts="Space"
              onClick={() => respond({ responseId: paymentAction.responseId })}>
              {paymentAction.responseId === "$auto-pay" ? "Auto Pay" : paymentAction.label}
            </button> :
              !payment && !hidePass && <button type="button" className="primary" aria-keyshortcuts="Space" title="Pass priority (Space)" disabled={!priority || !pass}
                onClick={() => pass && respond({ responseId: pass.responseId })}>Pass priority</button>}
          </>}
        </fieldset>
      </div>}
    </section>
    {currentMenu && currentMenu.length > 0 && decision && <ActionMenu gameId={decision.gameId} sourceId={actionSource} options={currentMenu}
      name={actionCard ? visibleFace(actionCard)?.name : undefined} anchor={manaAnchor.current} locked={locked} submit={respond} close={() => {
        cancelCardRelease(boardRef.current, actionSource);
        const source = manaAnchor.current?.node;
        if (source?.isConnected && source.dataset.cardId === actionSource) source.focus({preventScroll:true});
        setActionMenu(undefined);
      }} />}
    {manaPrompt && <ManaChoiceMenu key={`${manaPrompt.gameId}:${manaPrompt.promptId}`} prompt={manaPrompt}
      anchor={manaAnchor.current} locked={locked} submit={respond} />}
    <PhaseControls game={game} turnLabel={turnLabel} myTurn={myTurn} online={online} {...priorityStops}
      spectatorNames={spectating ? [owner.name, opponent.name] : undefined} />
    {activeDrag && dragView && <div ref={cardDrag.floating} className="floating-hand-card" aria-hidden="true">
      <CardSurface card={dragView} {...surfaceProps(projection(activeDrag), !playOptions(activeDrag).length)} />
    </div>}
    {review && <section className="inspection" aria-label={libraryTop ? "Library top" : "Card preview"}><header className="inspection-actions">
      {reviewedStackObject && !reviewedStackObject.pending && !spectating && !priorityStops.hold &&
        <button type="button" disabled={!priorityControl.canBegin} onClick={() => {
          priorityControl.begin({ kind: "stack", id: reviewedStackObject.id }); setReviewId(undefined);
        }}>Yield until this resolves</button>}
      <button type="button" aria-keyshortcuts="Escape" className="quiet" onClick={(event) => {
        dismissPanel(event.currentTarget.closest(".inspection"));
        setReviewId(undefined);
        if (libraryTop) setOpenedZone(undefined);
      }}>Close</button></header>
      {review.identity?.name && !review.faceDown ? <>
        <CardImage identity={reviewFace} className="preview-card-image" eager fallbackName english={spectating} />
        {spectating && <BroadcastOracle key={cardArtURL(review.identity)} card={review.identity} />}
      </>
        : <span className="preview-card-image choice-card-back card-back" role="img" aria-label="Face-down card" />}
      {reviewedStackObject && reviewedStackObject.text && reviewedStackObject.text !== review.identity?.name && <p>{reviewedStackObject.text}</p>}
      {review.counters?.map((counter) => <p key={counter.name}>{counter.name} × {counter.value}</p>)}
    </section>}
    {visibleZone && visibleZone.zone !== "library" && !review && (visibleZone.zone === "sideboard" || visibleZone.cards.some(disclosed)) && <section className="inspection" aria-label="Zone contents"><header><h2>{visibleZone.zone === "sideboard" ? "Sideboard" : visibleZone.zone}</h2>
      <button type="button" aria-keyshortcuts="Escape" className="quiet" onClick={(event) => {
        dismissPanel(event.currentTarget.closest(".inspection"));
        setOpenedZone(undefined);
      }}>Close</button></header>
      {visibleZone.zone === "sideboard" && !visibleZone.count && <p>Sideboard is empty.</p>}
      {filteringZone && <CardFilters cards={zoneChoices} filters={zoneFilter} change={filter => setZoneSearch({ key: zoneSearchKey, filter })} />}
      <div className="choice-grid">{zoneChoices.filter(c => !filteringZone || matchingCard(c, zoneFilter))
        .map(({card}) => showCard(viewerFace(card), visibleZone.zone, { viewer: true }))}</div>
      {visibleZone.zone !== "sideboard" && boardChoice && !boardChoice.singleton && <footer className="zone-choice-actions">
        <span role="status">{targetIds.length} selected</span>
        <button type="button" disabled={locked || !targetIds.length} onClick={() => replaceSelection([])}>Clear</button>
        <button type="button" className="primary" disabled={locked || targetIds.length < boardChoice.min || targetIds.length > boardChoice.max}
          onClick={() => respond(boardChoice.response(targetIds))}>Confirm</button>
      </footer>}
    </section>}
  </main>;
}
