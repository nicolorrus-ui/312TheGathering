// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useState } from "react";
import type { useSession } from "./session";
import { CardImage } from "./CardImages";
import { ManualLibrary } from "./ManualLibrary";
import { PermanentCounter, PlayerTotals, TokenTool } from "./ManualTools";
import type { ManualCard, ManualGame } from "./manualTable";
import "./manual-table.css";

const phases = ["untap", "upkeep", "draw", "main_1", "begin_combat", "declare_attackers", "declare_blockers",
  "combat_damage", "end_combat", "main_2", "end"];
const publicZones = ["battlefield", "graveyard", "exile"] as const;
const phaseName = (phase: string) => phase.replaceAll("_", " ");
type Location = { zone: string; seat: number; cards: ManualCard[] };

export function ManualBoard({ session, game, seat }: { session: ReturnType<typeof useSession>; game: ManualGame; seat: number }) {
  const { send } = session;
  const [cardId, setCardId] = useState("");
  const [destination, setDestination] = useState("battlefield");
  const [lookCount, setLookCount] = useState(3);
  const [sourceSeat, setSourceSeat] = useState(seat);
  const viewer = game.seats.find(player => player.seat === seat);
  if (!viewer) return null;
  const zones: Location[] = game.seats.flatMap(player =>
    publicZones.map(zone => ({ seat: player.seat, zone, cards: player[zone] ?? [] })));
  zones.push({ seat, zone: "hand", cards: viewer.hand ?? [] }, { seat: -1, zone: "stack", cards: game.stack ?? [] },
    { seat: -1, zone: "reveal", cards: game.revealed ?? [] });
  const source = zones.find(location => location.cards.some(card => card.id === cardId));
  const selected = source?.cards.find(card => card.id === cardId);
  const controlled = source?.seat === seat || (source?.seat === -1 && selected?.ownerSeat === seat);
  const locked = session.connection !== "online" || Boolean(game.result);
  function cardRow({ cards, zone }: Location) {
    return <div className="manual-cards">{cards.map(card => <button type="button" aria-pressed={card.id === cardId}
      key={card.id} onClick={() => setCardId(card.id)} data-tapped={card.tapped || undefined}>
      {card.name && !(card.token && !card.setCode) &&
        <CardImage identity={{ name: card.name, setCode: card.setCode ?? "", collectorNumber: card.collectorNumber ?? "", token: card.token }}
          className="manual-art" decorative compact />}
      <strong>{card.faceDown ? "Face down" + (card.name ? " · " + card.name : "") : card.name || "Face down"}</strong>
      {card.token && <small>{card.typeLine || "Token"}</small>}
      {card.tapped && <small>Tapped</small>}
      {zone === "battlefield" && card.counters?.map(counter => <small key={counter.id}>{counter.label || "Counter"} × {counter.value}</small>)}
    </button>)}</div>;
  }
  return <main className="shell manual-table"><header><div><h1>Manual tabletop</h1><p>Game {game.gameNumber} · {game.seats.find(player => player.seat === game.activeSeat)?.displayName} · {phaseName(game.currentPhase)}</p></div>
    {game.result ? <div><p>{game.result.winnerSeat < 0 ? "Draw" : (game.seats.find(p => p.seat === game.result!.winnerSeat)?.displayName + " wins")}</p>
      <button disabled={session.connection !== "online"} onClick={() => send("game.return_to_room")}>Return to room</button></div>
      : <button disabled={locked} onClick={() => { if (window.confirm("Concede this game?")) send("game.concede"); }}>Concede game</button>}</header>
    <div className="manual-layout"><section className="manual-zones">
      {[...game.seats].sort((a, b) => Number(a.seat === seat) - Number(b.seat === seat)).map(player =>
        <section className="panel" key={player.seat}><h2>{player.displayName}{player.seat === seat ? " (you)" : ""} · {player.life} life</h2>
          <p>Library {player.libraryCount} · Hand {player.handCount}
            {player.counters?.filter(counter => counter.label || counter.value).map(counter =>
              <span key={counter.key}> · {counter.label || counter.key} {counter.value}</span>)}</p>
          {zones.filter(location => location.seat === player.seat).map(location => <section key={location.zone}>
            <h3>{location.zone} <small>{location.cards.length}</small></h3>{cardRow(location)}</section>)}</section>)}
      <section className="panel">{zones.filter(location => location.seat === -1).map(location => <section key={location.zone}>
        <h3>{location.zone} <small>{location.cards.length}</small></h3>{cardRow(location)}</section>)}</section>
      <details className="panel"><summary>Game log</summary>{game.log?.map(entry => <p key={entry.id}>{entry.text}</p>)}</details>
    </section>
    <fieldset disabled={locked} className="manual-controls">
      <section className="panel"><h2>Table controls</h2>
        <div className="manual-actions"><button onClick={() => send("game.draw", { count: 1 })}>Draw a card</button>
          <button onClick={() => send("game.shuffle_library")}>Shuffle library</button>
          <button onClick={() => send("game.mulligan")}>Mulligan</button></div>
        <div className="manual-tool"><label>Phase<select aria-label="Phase" disabled={game.activeSeat !== seat} value={game.currentPhase}
          onChange={event => send("game.set_phase", { phase: event.target.value })}>{phases.map(phase => <option value={phase} key={phase}>{phaseName(phase)}</option>)}</select></label>
          <button disabled={game.activeSeat !== seat} onClick={() => send("game.next_turn")}>Next turn</button></div>
        <PlayerTotals player={viewer} send={send} /><TokenTool send={send} /></section>
      <section className="panel"><h2>Library</h2><div className="manual-tool"><label>Whose library<select aria-label="Whose library" value={sourceSeat} onChange={event => setSourceSeat(Number(event.target.value))}>
        {game.seats.map(player => <option value={player.seat} key={player.seat}>{player.displayName}</option>)}</select></label>
        <label>Top cards<input aria-label="Top cards" type="number" min="1" max="1000" value={lookCount || ""} onChange={event => setLookCount(Number(event.target.value))} /></label></div>
        <div className="manual-actions"><button disabled={session.pendingLibrary || !Number.isInteger(lookCount) || lookCount < 1 || lookCount > 1000}
          onClick={() => send("game.dump_zone", { zone: "library", seat: sourceSeat, topCount: lookCount })}>Look at top cards</button>
          <button disabled={session.pendingLibrary} onClick={() => send("game.dump_zone", { zone: "library", seat: sourceSeat })}>Inspect full library</button></div>
        {session.pendingLibrary && <p role="status">Waiting for the library owner.</p>}
        {session.libraryRequest && <div role="group" aria-label="Library permission"><p>{session.libraryRequest.requesterName} requests access to {session.libraryRequest.topCount ? "the top " + session.libraryRequest.topCount + " cards of" : "all cards in"} your library.</p>
          {[true, false].map(approved => <button key={String(approved)} onClick={() =>
            send("game.respond_zone_dump", { approvalId: session.libraryRequest!.approvalId, approved })}>{approved ? "Allow" : "Decline"}</button>)}</div>}
      </section>
      {session.libraryView && <ManualLibrary key={session.libraryView.sourceSeat + ":" + session.libraryView.cards.map(card => card.id).join(",")}
        view={session.libraryView} send={send} close={session.closeLibrary} />}
      {source && selected && <section className="panel"><h2>{selected.name ?? "Face down"}</h2>
        {controlled && <><div className="manual-tool"><label>Move to<select aria-label="Move to" value={destination} onChange={event => setDestination(event.target.value)}>
          {["battlefield", "hand", "graveyard", "exile", "stack", "reveal", "library top", "library bottom"].map(zone => <option key={zone}>{zone}</option>)}</select></label>
          <button disabled={source.zone === destination} onClick={() => {
            const library = destination.startsWith("library ");
            send("game.move_card", { cardId, fromZone: source.zone, toZone: library ? "library" : destination,
              ...(library ? { libraryPlacement: destination.slice(8) } : {}),
              ...(destination === "battlefield" ? { position: { x: .5, y: .5 } } : {}) });
          }}>Move card</button></div>
          {source.zone === "battlefield" && <>
            <button onClick={() => send("game.set_tapped", { cardId, tapped: !selected.tapped })}>{selected.tapped ? "Untap" : "Tap"}</button>
            <button onClick={() => send("game.set_face_down", { cardId, faceDown: !selected.faceDown })}>{selected.faceDown ? "Turn face up" : "Turn face down"}</button>
            <PermanentCounter key={cardId} card={selected} send={send} /></>}
        </>}
      </section>}
    </fieldset></div>
  </main>;
}
