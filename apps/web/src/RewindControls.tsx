// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
import { useState } from "react";
import type { Snapshot } from "./protocol";

export type RewindStatus = {
  roomId: string; gameId: string; status: string; pointId: string; requestId: string; requesterSeat: number;
};
type Point = { id: string; label: string };
export type RewindTimeline = { gameId: string; points: Point[]; status?: RewindStatus; branch: number };

export function rememberDecision(previous: RewindTimeline | undefined, game: Snapshot): RewindTimeline | undefined {
  if (!game.rewindPointId || game.gameOver) return undefined;
  const timeline = previous?.gameId === game.gameId ? previous : { gameId: game.gameId, points: [], branch: 0 };
  if (timeline.points.at(-1)?.id === game.rewindPointId) return timeline;
  const top = game.stack.at(-1);
  const label = [`#${timeline.points.length + 1}`, `Turn ${game.turn}`, game.step, top?.identity?.name].filter(Boolean).join(" · ");
  return { ...timeline, points: [...timeline.points, { id: game.rewindPointId, label }] };
}

export function updateRewind(previous: RewindTimeline | undefined, status: RewindStatus): RewindTimeline | undefined {
  if (!previous || status.gameId !== previous.gameId) return previous;
  if (status.status !== "restored") return { ...previous, status };
  const target = previous.points.findIndex(point => point.id === status.pointId);
  // The next snapshot adds the selected point back as the current decision.
  return { ...previous, status, branch: previous.branch + 1, points: previous.points.slice(0, Math.max(0, target)) };
}

export function RewindControls({ timeline, seat, send, online }: {
  timeline: RewindTimeline; seat: number; online: boolean; send: (type: string, payload: object) => unknown;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState("");
  const { status, points, gameId } = timeline;
  const pending = status?.status === "pending" ? status : undefined;
  const options = points.slice(0, -1);
  const selected = options.some(point => point.id === chosen) ? chosen : options.at(-1)?.id;
  function vote(action: string) { send("rules.rewind", { gameId, action, requestId: pending?.requestId }); }
  return <div className="rewind-control">
    <button className="quiet" disabled={!online || (!pending && !options.length)} aria-expanded={open || !!pending}
      onClick={() => setOpen(!open)}>Rewind</button>
    {(open || pending) && <section className="panel rewind-panel" aria-label="Rewind to a decision">
      {pending ? <>
        <strong>{pending.requesterSeat === seat ? "Waiting for the other player" : "Opponent requests a rewind"}</strong>
        <p>{points.find(point => point.id === pending.pointId)?.label ?? "An earlier decision in this game"}</p>
        <p>Both players will return to this decision. Cards already seen remain known.</p>
        {pending.requesterSeat === seat
          ? <button disabled={!online} onClick={() => vote("cancel")}>Cancel request</button>
          : <><button disabled={!online} onClick={() => vote("accept")}>Accept rewind</button>
            <button disabled={!online} onClick={() => vote("decline")}>Decline</button></>}
      </> : <>
        <label>Earlier decision<select value={selected ?? ""} onChange={event => setChosen(event.target.value)}>
          {options.map(point => <option key={point.id} value={point.id}>{point.label}</option>)}</select></label>
        <button disabled={!online || !selected} onClick={() => send("rules.rewind", { gameId, action: "request", pointId: selected })}>Request rewind</button>
        <button onClick={() => setOpen(false)}>Close</button>
        {status && <small role="status">Rewind {status.status}.</small>}
      </>}
    </section>}
  </div>;
}
