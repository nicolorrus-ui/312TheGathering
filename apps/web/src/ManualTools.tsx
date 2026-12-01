// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useState } from "react";
import type { ManualCard, ManualSeat, TableSend } from "./manualTable";

const tokenTypes = {
  Soldier: "1/1 white Token Creature — Soldier",
  Goblin: "1/1 red Token Creature — Goblin",
  Zombie: "2/2 black Token Creature — Zombie",
  Treasure: "Token Artifact — Treasure",
  Clue: "Token Artifact — Clue",
  Food: "Token Artifact — Food",
};

export function TokenTool({ send }: { send: TableSend }) {
  const [preset, setPreset] = useState("Soldier");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const custom = preset === "custom";
  return <form className="manual-tool" onSubmit={event => {
    event.preventDefault();
    send("game.create_token", { name: custom ? name.trim() : preset, setCode: "", collectorNumber: "",
      typeLine: custom ? description.trim() : tokenTypes[preset as keyof typeof tokenTypes], position: { x: .5, y: .5 } });
  }}><label>Token<select aria-label="Token" value={preset} onChange={event => setPreset(event.target.value)}>
    {Object.keys(tokenTypes).map(type => <option key={type}>{type}</option>)}<option value="custom">Custom token</option>
  </select></label>
    {custom && <><label>Token name<input aria-label="Token name" value={name} maxLength={256} required onChange={event => setName(event.target.value)} /></label>
      <label>Characteristics<input aria-label="Characteristics" placeholder="2/2 blue creature with flying" value={description} maxLength={256}
        onChange={event => setDescription(event.target.value)} /></label></>}
    <button type="submit" disabled={custom && !name.trim()}>Create token</button>
  </form>;
}

export function PermanentCounter({ card, send }: { card: ManualCard; send: TableSend }) {
  const [label, setLabel] = useState("+1/+1");
  const [value, setValue] = useState("1");
  return <form className="manual-tool" onSubmit={event => {
    event.preventDefault();
    const name = label.trim();
    const existing = card.counters?.find(counter => counter.label?.toLowerCase() === name.toLowerCase());
    send("game.set_card_counter", { cardId: card.id, kind: "ability", label: name, counterId: existing?.id, value: Number(value) });
  }}><label>Permanent counter<input aria-label="Permanent counter" list="permanent-counter-types" maxLength={24} required value={label}
    onChange={event => setLabel(event.target.value)} /></label>
    <datalist id="permanent-counter-types">{Array.from(new Set(["+1/+1", "-1/-1", "Loyalty", "Charge", "Stun",
      ...(card.counters ?? []).map(counter => counter.label).filter((name): name is string => Boolean(name))]))
      .map(name => <option key={name} value={name} />)}</datalist>
    <label>Count<input aria-label="Count" required type="number" min="0" max="2147483647" value={value} onChange={event => setValue(event.target.value)} /></label>
    <button disabled={!label.trim()}>Set counter</button>
  </form>;
}

export function PlayerTotals({ player, send }: { player: ManualSeat; send: TableSend }) {
  const [key, setKey] = useState("life");
  const counter = player.counters?.find(item => item.key === key);
  const value = counter?.value ?? player.life;
  return <div className="manual-tool"><label>Player total<select aria-label="Player total" value={key} onChange={event => setKey(event.target.value)}>
    <option value="life">Life</option>{player.counters?.map((item, i) =>
      <option key={item.key} value={item.key}>{item.label || "Counter " + (i + 1)} · {item.value}</option>)}
  </select></label>
    {counter && <form className="manual-tool" key={counter.key + counter.label} onSubmit={event => {
      event.preventDefault();
      send("game.set_counter", { counter: key, label: String(new FormData(event.currentTarget).get("label") ?? "").trim() });
    }}><label>Counter name<input aria-label="Counter name" list="player-counter-types" name="label" maxLength={24} defaultValue={counter.label} /></label>
      <datalist id="player-counter-types"><option value="Poison" /><option value="Energy" /><option value="Experience" /></datalist>
      <button>Rename</button></form>}
    <form className="manual-tool" key={key + ":" + value} onSubmit={event => {
      event.preventDefault();
      send("game.set_counter", { counter: key, value: Number(new FormData(event.currentTarget).get("value")) });
    }}><label>{key === "life" ? "Life total" : "Counter value"}<input aria-label={key === "life" ? "Life total" : "Counter value"} name="value" type="number" min="-2147483648"
      max="2147483647" required defaultValue={value} /></label><button>Set total</button></form>
  </div>;
}
