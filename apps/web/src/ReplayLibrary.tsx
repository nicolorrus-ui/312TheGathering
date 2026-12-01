// SPDX-License-Identifier: GPL-3.0-or-later
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Board } from "./Board";
import { downloadReplay, exportReplay, importReplay, type ReplayDocument, type ReplayGrant } from "./replay";
import type { useReplayLibrary } from "./useReplayLibrary";
import "./replay.css";

const noop = () => {};
const message = (err: unknown) => err instanceof Error ? err.message : "Replay unavailable.";

class BoardBoundary extends Component<{ children: ReactNode }, { invalid: boolean }> {
  state = { invalid: false };
  static getDerivedStateFromError() { return { invalid: true }; }
  render() { return this.state.invalid ? <p role="alert">This frame contains unsupported board data.</p> : this.props.children; }
}

function ReplayPlayer({ replay, close }: { replay: ReplayDocument; close: () => void }) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [seat, setSeat] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [filter, setFilter] = useState("");
  const [operationsOnly, setOperationsOnly] = useState(false);
  const [listPage, setListPage] = useState(0);
  const [error, setError] = useState("");
  const frames = replay.frames;
  const frame = frames[position];
  const matching = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return frames.filter((f) => (!operationsOnly || f.kind === "Operation" || f.kind === "Rewind")
      && (!needle || f.text.toLowerCase().includes(needle) || f.kind.toLowerCase().includes(needle)));
  }, [frames, filter, operationsOnly]);
  function seek(index: number) {
    setPlaying(false);
    setPosition(index);
  }
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      let next = position + 1;
      while (next < frames.length - 1 && frames[next].kind === "Decision") next++;
      if (next < frames.length) setPosition(next);
      else setPlaying(false);
    }, 700 / speed);
    return () => clearTimeout(timer);
  }, [playing, position, frames, speed]);
  async function save() {
    try {
      const url = URL.createObjectURL(await exportReplay(replay));
      const a = document.createElement("a");
      a.href = url;
      a.download = replay.metadata.replayId + ".hpr";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) { setError(message(e)); }
  }
  const names = new Map(frame.snapshot.zones.flatMap((zone) => zone.cards.map((card) => [card.id, card.identity?.name ?? "Card"] as const)));
  const combat = frame.combat ?? [];
  const pages = Math.ceil(matching.length / 50);
  return <section className="replay-view" aria-label="Forge replay">
    <header className="replay-controls">
      <div className="replay-row"><button onClick={close}>Back to replays</button>
        <strong>{replay.metadata.roomName || "Forge match"}</strong>
        <button onClick={save}>Export .hpr</button></div>
      {!replay.metadata.complete && <p role="status">Incomplete recording. Some events are missing.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="replay-row" aria-label="Playback controls">
        <button onClick={() => seek(position - 1)} disabled={position === 0}>Previous frame</button>
        <button onClick={() => { if (!playing && position === frames.length - 1) setPosition(0); setPlaying(!playing); }}>{playing ? "Pause" : "Play"}</button>
        <button onClick={() => seek(position + 1)} disabled={position === frames.length - 1}>Next frame</button>
        <input type="range" aria-label="Replay position" min={1} max={frames.length} value={frame.sequence} onChange={(e) => seek(Number(e.target.value) - 1)} />
        <output>{frame.sequence} / {frames.length}</output>
        <select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
          {[0.5, 1, 2, 4].map((s) => <option key={s} value={s}>{s}×</option>)}</select>
        <button onClick={() => setSeat(1 - seat)}>Flip table</button>
      </div>
      <p>Game {frame.gameNumber} · Turn {frame.snapshot.turn} · {frame.text || frame.kind}</p>
      {combat.length > 0 && <p>{combat.map((r) => {
        const target = r.targetId ? names.get(r.targetId) : frame.snapshot.players.find((p) => p.seat === r.targetSeat)?.name;
        return (names.get(r.sourceId) ?? "Card") + (r.kind === "attack" ? " attacks " : " blocks ") + (target ?? "target");
      }).join(" · ")}</p>}
      <details><summary>Event history</summary><div className="replay-row">
        <input aria-label="Find an event" placeholder="Find an event" value={filter} onChange={(e) => { setFilter(e.target.value); setListPage(0); }} />
        <label><input type="checkbox" checked={operationsOnly} onChange={(e) => { setOperationsOnly(e.target.checked); setListPage(0); }} /> Player operations only</label>
      </div>
        <div className="replay-events">{matching.slice(listPage * 50, (listPage + 1) * 50).map((f) =>
          <button key={f.sequence} aria-current={f.sequence === frame.sequence ? "step" : undefined} onClick={() => seek(f.sequence - 1)}>
            #{f.sequence} · Game {f.gameNumber}, turn {f.snapshot.turn} · {f.text || f.kind}</button>)}</div>
        {!matching.length && <p>No matching events.</p>}
        {pages > 1 && <div className="replay-row"><button disabled={!listPage} onClick={() => setListPage(listPage - 1)}>Previous events</button>
          <span>{listPage + 1} / {pages}</span><button disabled={listPage + 1 >= pages} onClick={() => setListPage(listPage + 1)}>More events</button></div>}
      </details>
    </header>
    <BoardBoundary key={frame.snapshot.gameId}><Board game={frame.snapshot} seat={seat} locked online spectating playback answer={noop} sendPriority={noop} back={noop} /></BoardBoundary>
  </section>;
}

export function ReplayLibrary({ library, online, close }: { library: ReturnType<typeof useReplayLibrary>; online: boolean; close: () => void }) {
  const [replay, setReplay] = useState<ReplayDocument>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const active = useRef<AbortController>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  async function open(file?: File, grant?: ReplayGrant) {
    if (active.current || (!file && !grant)) return;
    const scope = new AbortController();
    active.current = scope;
    setStatus(file ? "Reading file…" : "Downloading replay…");
    setError("");
    try {
      const doc = file ? await importReplay(file) : await downloadReplay(grant!, (offset) => library.page(grant!, offset, scope.signal),
        (received, total) => { if (!scope.signal.aborted) setStatus(`Downloading frames ${received} / ${total}`); });
      if (!scope.signal.aborted) setReplay(doc);
    } catch (e) { if (!scope.signal.aborted) setError(message(e)); }
    finally {
      if (!scope.signal.aborted) setStatus("");
      active.current = undefined;
    }
  }
  if (replay) return <ReplayPlayer replay={replay} close={() => setReplay(undefined)} />;
  return <main className="shell"><section className="panel replay-library">
    <header className="replay-row"><h1>Match replays</h1><button onClick={close}>Back</button></header>
    <p>Open a desktop or Club .hpr file, or download your match after it finishes. Export a copy to keep it after the server archive expires.</p>
    <label>Open .hpr file<input type="file" accept=".hpr" disabled={Boolean(status)} onChange={(e) => { void open(e.target.files?.[0]); e.target.value = ""; }} /></label>
    {status && <p role="status">{status}</p>}{error && <p role="alert">{error}</p>}
    {library.grants.length > 0 && <ul>{library.grants.map((g) => <li key={g.replayId}>
      <span><strong>{g.roomName}</strong> · {g.players?.join(" vs ")}{g.finished ? "" : " · Completion pending"}</span>
      <button disabled={Boolean(status) || !online} onClick={() => open(undefined, g)}>Download and open</button>
    </li>)}</ul>}
  </section></main>;
}
