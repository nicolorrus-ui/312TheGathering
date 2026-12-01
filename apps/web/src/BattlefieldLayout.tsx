// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { dismissOpenDetails } from "./boardMotion";
import type { Card, CardMove, Player } from "./protocol";
import { addToFrozenSheet, fitBattlefields, type Group, type Line, type Sheet, type Slot } from "./battlefieldFit";
import "./battlefield-layout.css";

const groups = ["resources", "utility", "creatures"] as const;
type Layout = { slots: Slot[]; moveId: number };
const labels: Record<Group, string> = { resources: "Lands and mana sources", utility: "Utility permanents", creatures: "Creatures" };

export function currentCardTypes(card: Card): string[] {
  return (card.typeLine ?? "").split(/\s[—–-]\s/, 1)[0].split(/\s+/);
}

function permanentGroup(card: Card): Group {
  // Older native projections also publish current P/T exclusively for creatures.
  const types = currentCardTypes(card);
  if (card.creature ?? (types.includes("Creature") || card.power !== undefined)) return "creatures";
  return card.land || types.includes("Land") || card.manaSource ? "resources" : "utility";
}

function hostOf(card: Card, cards: Map<string, Card>) {
  let host = card;
  const seen = new Set([card.id]);
  while (host.attachedTo && cards.has(host.attachedTo)) {
    if (seen.has(host.attachedTo)) return card;
    host = cards.get(host.attachedTo)!;
    seen.add(host.id);
  }
  return host;
}

function reconcile(previous: Slot[], cards: Map<string, Card>, auto: boolean, frozen: boolean, fresh: Map<string, number>) {
  const old = new Map(previous.filter(slot => !fresh.has(slot.id)).map(slot => [slot.id, slot]));
  const planned = new Map<string, Slot>();
  for (const card of cards.values()) {
    const host = hostOf(card, cards);
    const seat = host.controllerSeat;
    const oldHost = old.get(host.id);
    let group = permanentGroup(host);
    if (!auto) {
      // With arrangement off, keep the existing rows and append to the back row.
      group = oldHost?.seat === seat ? oldHost.group : groups.find(g => previous.some(p => p.seat === seat && p.group === g)) ?? "resources";
    }
    let root = host.id;
    if (frozen) {
      const kept = old.get(card.id);
      if (kept) { planned.set(card.id, kept); continue; }
      // Append arrivals without inserting a new row or widening an existing cluster.
      const lane = previous.find(slot => slot.seat === seat && slot.group === group) ?? previous.find(slot => slot.seat === seat);
      if (lane) { group = lane.group; root = card.id; }
    }
    planned.set(card.id, { id: card.id, seat, group, root, parent: root !== card.id ? card.attachedTo : undefined,
      enteredAt: fresh.get(card.id) ?? old.get(card.id)?.enteredAt });
  }
  const result: Slot[] = [];
  for (const prior of previous) {
    const slot = planned.get(prior.id);
    if (frozen && !slot) { result.push(prior); continue; } // Empty footprint only, never a stale card.
    if (!slot || fresh.has(slot.id) || slot.root !== prior.root || slot.group !== prior.group || slot.seat !== prior.seat) continue;
    result.push(slot);
    planned.delete(slot.id);
  }
  return result.concat([...planned.values()]);
}

function readLayout(key: string): Layout {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (Array.isArray(data?.slots) && Number.isSafeInteger(data.moveId) && data.moveId >= 0 &&
      data.slots.every((p: Slot) => p && typeof p.id === "string" && typeof p.root === "string" &&
        Number.isInteger(p.seat) && groups.includes(p.group))) return data;
  } catch { /* Storage may be unavailable. */ }
  return { slots: [], moveId: 0 };
}

export function useBattlefieldLayout(scope: string, viewer: string, permanents: Card[], moves: CardMove[] | undefined,
  selecting: boolean, awaitingPrompt: boolean, gameOver: boolean) {
  const key = "312.battlefield.v1." + scope;
  const prefKey = "312.battlefield.auto.v1." + viewer;
  const storedAuto = useMemo(() => {
    try { return localStorage.getItem(prefKey) !== "off"; } catch { return true; }
  }, [prefKey]);
  const [preference, setPreference] = useState<{ key: string; enabled: boolean }>();
  const auto = preference?.key === prefKey ? preference.enabled : storedAuto;
  const [command, setCommand] = useState<"arrange" | "reset">();
  const initial = useMemo(() => readLayout(key), [key]);
  const previous = useRef<{ key: string; layout: Layout; frozen: boolean }>(undefined);
  const prior = previous.current?.key === key ? previous.current : undefined;
  const saved = prior?.layout ?? initial;
  // A native snapshot and its prompt are separate frames. Keep the previous
  // footprint until the next decision says the player has finished choosing.
  const frozen = selecting || Boolean(awaitingPrompt && prior?.frozen);
  const moveId = Math.max(saved.moveId, moves?.at(-1)?.id ?? 0);
  const fresh = new Map((moves ?? []).filter(m => m.id > saved.moveId && m.to.zone === "battlefield" && m.to.objectId)
    .map(m => [m.to.objectId!, m.id]));
  const cards = useMemo(() => new Map(permanents.map(c => [c.id, c])), [permanents]);
  // Beyond the retained move history a physical ID may have left and returned.
  const historyGap = moves?.length && moves[0].id > saved.moveId + 1;
  const slots = reconcile(command === "reset" || historyGap && !frozen ? [] : saved.slots,
    cards, auto || !!command, frozen, fresh);
  const encoded = JSON.stringify({ slots, moveId });
  useLayoutEffect(() => {
    previous.current = { key, layout: { slots, moveId }, frozen };
    try {
      if (gameOver) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, encoded);
    } catch { /* The current match still has its in-memory layout. */ }
    if (command) setCommand(undefined);
  }, [key, encoded, command, gameOver, frozen]);
  function setAutomatic(enabled: boolean) {
    setPreference({ key: prefKey, enabled });
    try { localStorage.setItem(prefKey, enabled ? "on" : "off"); } catch { /* In-memory preference. */ }
  }
  const stableSlots = useMemo(() => slots, [encoded]);
  return { cards, slots: stableSlots, auto, frozen, setAutomatic, arrange: () => setCommand("arrange"),
    reset: () => { setAutomatic(true); setCommand("reset"); } };
}
type Field = ReturnType<typeof useBattlefieldLayout>;

export function BattlefieldSettings({ field }: { field: Field }) {
  return <details className="field-settings"><summary onClick={event => dismissOpenDetails(event.currentTarget)}>Layout</summary>
    <div className="field-settings-menu" role="group" aria-label="Battlefield layout">
      <label><input type="checkbox" checked={field.auto} disabled={field.frozen}
        onChange={event => field.setAutomatic(event.target.checked)} />Auto-arrange battlefield</label>
      <button type="button" disabled={field.frozen} onClick={field.arrange}>Arrange now</button>
      <button type="button" disabled={field.frozen} onClick={field.reset}>Reset layout</button>
    </div>
  </details>;
}

function publicName(card: Card) {
  if (card.faceDown) return "Face-down permanent";
  return card.visible && card.identity?.name || "Permanent";
}

function clusterMembers(root: string, slots: Slot[]) {
  // Keep a nested Aura beside the equipment it enchants, even if Forge lists
  // several attachments on the same creature in a different order.
  const children = new Map<string, Slot[]>();
  for (const slot of slots) if (slot.id !== root) {
    const parent = slot.parent ?? root;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(slot);
  }
  const members: Slot[] = [];
  const visited = new Set<string>();
  function visit(slot: Slot) {
    if (visited.has(slot.id)) return;
    visited.add(slot.id);
    members.push(slot);
    children.get(slot.id)?.forEach(visit);
  }
  const host = slots.find(slot => slot.id === root);
  if (host) visit(host);
  slots.forEach(visit);
  return members;
}

function orderedClusters(slots: Slot[], seat: number, away: boolean) {
  const result: Slot[][] = [];
  for (const group of away ? groups : [...groups].reverse()) {
    const roots = new Map<string, Slot[]>();
    for (const slot of slots) if (slot.seat === seat && slot.group === group) {
      if (!roots.has(slot.root)) roots.set(slot.root, []);
      roots.get(slot.root)!.push(slot);
    }
    for (const [root, members] of roots) result.push(clusterMembers(root, members));
  }
  return result;
}

export function useBattlefieldFit(field: Field, away: number | undefined, home: number, scope: string, declaringAttackers: boolean) {
  const table = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ width: [900, 900] as [number, number], height: 320, preferred: 80 });
  useLayoutEffect(() => {
    const fields = table.current?.querySelectorAll<HTMLElement>(".battlefield");
    if (!fields || fields.length !== 2) return;
    function measure() {
      const width = (el: HTMLElement) => {
        const style = getComputedStyle(el);
        return Math.floor(el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
      };
      const [a, h] = fields!;
      const w = [width(a), width(h)] as [number, number];
      const height = Math.round(a.getBoundingClientRect().height + h.getBoundingClientRect().height);
      const preferred = Math.round(Math.max(64, Math.min(112, innerWidth * .08, innerHeight * .10)));
      setSize(old => old.width[0] === w[0] && old.width[1] === w[1] && old.height === height &&
        old.preferred === preferred ? old : { width: w, height, preferred });
    }
    measure();
    const observer = new ResizeObserver(measure);
    fields.forEach(area => observer.observe(area));
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [scope, away]);
  const clusters = useMemo<[Slot[][], Slot[][]]>(() => [
    orderedClusters(field.slots, away ?? -1, true), orderedClusters(field.slots, home, false),
  ], [field.slots, away, home]);
  const freezeKey = field.frozen ? JSON.stringify([scope, size, declaringAttackers]) : undefined;
  const previous = useRef<{ key?: string; fit: ReturnType<typeof fitBattlefields> }>(undefined);
  const saved = freezeKey && previous.current?.key === freezeKey ? previous.current.fit : undefined;
  const fit = useMemo(() => {
    if (!saved) return fitBattlefields(clusters, { ...size, declaringAttackers, reservePager: field.frozen });
    const sheets: [Sheet, Sheet] = [addToFrozenSheet(saved.sheets[0], clusters[0], size.width[0]),
      addToFrozenSheet(saved.sheets[1], clusters[1], size.width[1])];
    return sheets.every((sheet, i) => sheet === saved.sheets[i]) ? saved : { ...saved, sheets };
  }, [saved, clusters, size, declaringAttackers, field.frozen]);
  useLayoutEffect(() => { previous.current = { key: freezeKey, fit }; }, [freezeKey, fit]);
  const style = {
    "--away-field-share": fit.fraction + "fr", "--home-field-share": (1 - fit.fraction) + "fr",
    "--away-field-min": fit.floor * fit.fraction + "px", "--home-field-min": fit.floor * (1 - fit.fraction) + "px",
  } as CSSProperties;
  return { table, style, sheets: fit.sheets };
}

function segments(line: Line, same: (a: Slot, b: Slot) => boolean) {
  const result: Line[] = [];
  for (const cell of line) {
    let last = result.at(-1);
    if (!last || !same(last[0].slot, cell.slot)) result.push(last = []);
    last.push(cell);
  }
  return result;
}

function slotKey(slot: Slot) { return `${slot.id}/${slot.enteredAt ?? 0}`; }

export function BattlefieldRows({ field, seat, sheet, players, renderCard, selected, choices, choiceKey }: {
  field: Field; seat: number; sheet: Sheet; players: Player[]; renderCard: (card: Card) => ReactNode;
  selected: (id: string) => boolean; choices: ReadonlySet<string>; choiceKey: string;
}) {
  const [requested, setRequested] = useState(0);
  const count = Math.max(1, Math.ceil(sheet.lines.length / sheet.perPage));
  const page = Math.min(requested, count - 1);
  useLayoutEffect(() => { if (page !== requested) setRequested(page); }, [requested, page]);
  const handled = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (handled.current === choiceKey) return;
    handled.current = choiceKey;
    const relevant = sheet.lines.map(line => line.some(({ slot, vacant }) => !vacant && choices.has(slot.id)));
    if (relevant.slice(page * sheet.perPage, (page + 1) * sheet.perPage).includes(true)) return;
    const first = relevant.indexOf(true);
    if (first >= 0) setRequested(Math.floor(first / sheet.perPage));
  }, [choiceKey, choices, page, sheet]);
  const visible = sheet.lines.slice(page * sheet.perPage, (page + 1) * sheet.perPage);
  const selectedCount = count > 1 ? sheet.lines.flat().filter(({ slot, vacant }) => !vacant && selected(slot.id)).length : 0;
  if (!visible.length) return null;
  const pitch = new Map(visible.flatMap(line => line.slice(0, -1).map((cell, i) => [cell, line[i + 1].x - cell.x] as const)));
  const edge = Math.ceil(.29 * sheet.paper) + 2;
  const faceHeight = sheet.paper * 1.39;
  return <div className="field-sheet" style={{ "--field-card-width": sheet.paper + "px",
    "--field-card-height": faceHeight + "px", height: sheet.outerHeight + (visible.length - 1) * sheet.pitchY } as CSSProperties}>
    {visible.map((line, index) => segments(line, (a, b) => a.group === b.group).map(row => {
      const group = row[0].slot.group;
      const left = row[0].x - edge;
      return <div key={slotKey(row[0].slot)} role="group" aria-label={field.auto ? labels[group] : "Battlefield row"}
        data-field-group={group} data-covered={index < visible.length - 1 && sheet.pitchY < faceHeight || undefined} className={`permanents field-row ${group === "resources" ? "lands" : ""}`}
        style={{ top: index * sheet.pitchY, left, height: sheet.outerHeight, width: row.at(-1)!.x - left + sheet.paper + edge }}>
        {segments(row, (a, b) => a.root === b.root).map(cluster => {
          const root = cluster[0].slot.root;
          const linked = cluster.some(({ slot, vacant }) => !vacant && field.cards.get(slot.id)?.attachedTo);
          const start = cluster[0].x;
          return <div key={slotKey(cluster[0].slot)} className="field-cluster" data-host={cluster.some(cell => !cell.vacant) && field.cards.has(root) ? root : undefined}
            data-linked={linked || undefined} style={{ left: start - left, top: (sheet.outerHeight - faceHeight) / 2,
              width: cluster.at(-1)!.x - start + sheet.paper, height: faceHeight }}>
            {cluster.map(cell => {
              const { slot, x } = cell;
              const card = cell.vacant ? undefined : field.cards.get(slot.id);
              const host = card?.attachedTo && field.cards.get(card.attachedTo);
              const controller = card && card.controllerSeat !== seat && players.find(p => p.seat === card.controllerSeat);
              return <div key={slotKey(slot)} className="field-piece" data-object={card?.id} aria-hidden={!card || undefined}
                style={{ left: x - start }} data-overlapped={(pitch.get(cell) ?? Infinity) < sheet.paper * 1.2 || undefined}
                data-attached-to={host ? host.id : undefined} data-linked={host ? true : undefined}
                role={host || controller ? "group" : undefined} aria-label={host || controller ?
                  [host && `Attached to ${publicName(host)}`, controller && `Controlled by ${controller.name}`].filter(Boolean).join(". ") : undefined}
                title={host ? `Attached to ${publicName(host)}` : undefined}>
                {card && renderCard(card)}
                {controller && <span className="field-controller">{controller.name}</span>}
              </div>;
            })}
          </div>;
        })}
      </div>;
    }))}
    {count > 1 && <nav className="field-pages" aria-label={`${players.find(player => player.seat === seat)?.name} battlefield pages`}>
      <button type="button" aria-label="Previous battlefield page" disabled={page === 0} onClick={() => setRequested(page - 1)}>‹</button>
      <span aria-live="polite">{page + 1}/{count}</span>
      {selectedCount > 0 && <small aria-label={`${selectedCount} selected`}>✓{selectedCount}</small>}
      <button type="button" aria-label="Next battlefield page" disabled={page === count - 1} onClick={() => setRequested(page + 1)}>›</button>
    </nav>}
  </div>;
}
