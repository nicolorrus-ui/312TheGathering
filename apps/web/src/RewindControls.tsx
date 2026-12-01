// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
import { useState } from "react";
import type { Snapshot } from "./protocol";

export type RewindStatus = {
  roomId: string; gameId: string; status: string; pointId: string; requestId: string; requesterSeat: number; operation?: number;
};
type Point = { id: string; label: string; operation?: number };
export type RewindTimeline = { gameId: string; points: Point[]; status?: RewindStatus; branch: number };

export function rememberDecision(previous: RewindTimeline | undefined, game: Snapshot): RewindTimeline | undefined {
  if (!game.rewindPointId || game.gameOver) return undefined;
  const timeline = previous?.gameId === game.gameId ? previous : { gameId: game.gameId, points: [], branch: 0 };
  if (timeline.points.at(-1)?.id === game.rewindPointId) return timeline;
  const top = game.stack[0];
  const operation = game.rewindOperation;
  const label = [`#${operation ?? timeline.points.length + 1}`, `Turn ${game.turn}`, game.step, top?.identity?.name].filter(Boolean).join(" · ");
  return { ...timeline, points: [...timeline.points, { id: game.rewindPointId, operation, label }] };
}

export function updateRewind(previous: RewindTimeline | undefined, status: RewindStatus): RewindTimeline | undefined {
  if (!previous || status.gameId !== previous.gameId) return previous;
  if (status.status !== "restored") return { ...previous, status };
  // The next snapshot adds the selected point back as the current decision.
  const operation = status.operation;
  const points = operation
    ? previous.points.filter(p => p.operation !== undefined && p.operation < operation)
    : previous.points.slice(0, Math.max(0, previous.points.findIndex(p => p.id === status.pointId)));
  return { ...previous, status, branch: previous.branch + 1, points };
}

export function RewindControls({ timeline, seat, send, online }: {
  timeline: RewindTimeline; seat: number; online: boolean; send: (type: string, payload: object) => unknown;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState("");
  const [number, setNumber] = useState<string>();
  const { status, points, gameId } = timeline;
  const pending = status?.status === "pending" ? status : undefined;
  const options = points.slice(0, -1);
  const selected = options.some(point => point.id === chosen) ? chosen : options.at(-1)?.id;
  const current = points.at(-1);
  const latest = current?.operation === undefined ? undefined : current.operation - 1;
  const input = number ?? String(latest ?? "");
  const target = Number(input);
  const valid = latest !== undefined && Number.isInteger(target) && target >= 1 && target <= latest;
  const known = options.find(p => p.operation === target);
  function vote(action: string) { send("rules.rewind", { gameId, action, requestId: pending?.requestId }); }
  return <div className="rewind-control">
    <button className="quiet" disabled={!online || (!pending && !options.length && !latest)} aria-expanded={open || !!pending}
      onClick={() => setOpen(!open)}>Rewind</button>
    {(open || pending) && <section className="panel rewind-panel" aria-label="Rewind to a decision">
      {pending ? <>
        <strong>{pending.requesterSeat === seat ? "Waiting for the other player" : "Opponent requests a rewind"}</strong>
        <p>{points.find(point => point.id === pending.pointId)?.label ?? (pending.operation ? `Operation #${pending.operation}` : "An earlier decision in this game")}</p>
        <p>Both players will return to this decision. Cards already seen remain known.</p>
        {pending.requesterSeat === seat
          ? <button disabled={!online} onClick={() => vote("cancel")}>Cancel request</button>
          : <><button disabled={!online} onClick={() => vote("accept")}>Accept rewind</button>
            <button disabled={!online} onClick={() => vote("decline")}>Decline</button></>}
      </> : <>
        {latest === undefined ? <label>Earlier decision<select value={selected ?? ""} onChange={event => setChosen(event.target.value)}>
          {options.map(point => <option key={point.id} value={point.id}>{point.label}</option>)}</select></label> : latest === 0 ? <p>At the first decision.</p> : <>
            <label>Operation to return to (1–{latest})<input aria-label="Operation to return to" type="number" min={1} max={latest} value={input}
              onChange={e => setNumber(e.target.value)} list="known-rewind-operations" /></label>
            <datalist id="known-rewind-operations">{options.map(p => <option key={p.id} value={p.operation}>{p.label}</option>)}</datalist>
            {known && <small>{known.label}</small>}
          </>}
        <button disabled={!online || (latest === undefined ? !selected : !valid)}
          onClick={() => send("rules.rewind", latest === undefined ? { gameId, action: "request", pointId: selected }
            : { gameId, action: "request", pointId: current?.id, operation: target })}>Request rewind</button>
        <button onClick={() => setOpen(false)}>Close</button>
        {status && <small role="status">Rewind {status.status}.</small>}
      </>}
    </section>}
  </div>;
}
