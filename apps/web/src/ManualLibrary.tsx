// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useState } from "react";
import type { LibraryView, TableSend } from "./manualTable";

const destinations = [
  ["library_top", "Library top"], ["library_bottom", "Library bottom"], ["hand", "Your hand"],
  ["battlefield", "Your battlefield"], ["graveyard", "Owner's graveyard"], ["exile", "Owner's exile"],
];

export function ManualLibrary({ view, send, close }: { view: LibraryView; send: TableSend; close: () => void }) {
  const [rows, setRows] = useState(() => view.cards.map(card => ({ card, destination: "library_top" })));
  const [selected, setSelected] = useState(0);
  const current = rows[selected];
  function move(index: number) {
    if (index < 0 || index >= rows.length || !current) return;
    const next = rows.slice();
    next.splice(selected, 1);
    next.splice(index, 0, current);
    setRows(next);
    setSelected(index);
  }
  return <section className="panel manual-library" aria-label="Private library view">
    <header><h2>Library · top first</h2><button type="button" onClick={close}>Close</button></header>
    {rows.length === 0 ? <p>The library is empty.</p> : <>
      <select aria-label="Library order" size={Math.min(10, Math.max(3, rows.length))} value={selected}
        onChange={event => setSelected(Number(event.target.value))}>
        {rows.map(({ card, destination }, index) => <option key={card.id} value={index}>
          {index + 1}. {card.name} · {destinations.find(([id]) => id === destination)?.[1]}</option>)}
      </select>
      <div className="manual-actions">
        <button type="button" disabled={selected === 0} onClick={() => move(0)}>First</button>
        <button type="button" disabled={selected === 0} onClick={() => move(selected - 1)}>Earlier</button>
        <button type="button" disabled={selected === rows.length - 1} onClick={() => move(selected + 1)}>Later</button>
        <button type="button" disabled={selected === rows.length - 1} onClick={() => move(rows.length - 1)}>Last</button>
      </div>
      <label>Destination for {current.card.name}<select aria-label={"Destination for " + current.card.name} value={current.destination} onChange={event =>
        setRows(rows.map((row, i) => i === selected ? { ...row, destination: event.target.value } : row))}>
        {destinations.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <button className="primary" type="button" onClick={() => send("game.resolve_library_view", {
        assignments: rows.map(({ card, destination }) => ({ cardId: card.id, toZone: destination })),
        sourceSeat: view.sourceSeat, approvalId: view.approvalId, remainderPlacement: "top", remainderCardIds: [],
        ...(rows.some(row => row.destination === "battlefield") ? { position: { x: 0.5, y: 0.5 } } : {}),
      })}>Apply library changes</button>
    </>}
  </section>;
}
