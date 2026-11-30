// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { dismissOpenDetails } from "./boardMotion";
import type { Card, CardMove, Player } from "./protocol";
import "./battlefield-layout.css";

const groups = ["resources", "utility", "creatures"] as const;
type Group = typeof groups[number];
type Slot = { id: string; seat: number; group: Group; root: string; parent?: string };
type Layout = { slots: Slot[]; moveId: number };
const labels: Record<Group, string> = { resources: "Lands and mana sources", utility: "Utility permanents", creatures: "Creatures" };

function permanentGroup(card: Card): Group {
  // Older native projections also publish current P/T exclusively for creatures.
  const types = (card.typeLine ?? "").split(/\s[—–-]\s/, 1)[0].split(/\s+/);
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

function reconcile(previous: Slot[], cards: Map<string, Card>, auto: boolean, frozen: boolean, fresh: Set<string>) {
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
    planned.set(card.id, { id: card.id, seat, group, root, parent: root !== card.id ? card.attachedTo : undefined });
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
  const fresh = new Set((moves ?? []).filter(m => m.id > saved.moveId && m.to.zone === "battlefield" && m.to.objectId)
    .map(m => m.to.objectId!));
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
  return { cards, slots, auto, frozen, setAutomatic, arrange: () => setCommand("arrange"),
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

export function BattlefieldRows({ field, seat, away, players, renderCard }: {
  field: Field; seat: number; away?: boolean; players: Player[]; renderCard: (card: Card) => ReactNode;
}) {
  const lanes = away ? groups : [...groups].reverse();
  return <>{lanes.map(group => {
    const clusters = new Map<string, Slot[]>();
    for (const slot of field.slots) {
      if (slot.seat !== seat || slot.group !== group) continue;
      if (!clusters.has(slot.root)) clusters.set(slot.root, []);
      clusters.get(slot.root)!.push(slot);
    }
    if (!clusters.size) return null;
    const empty = ![...clusters.values()].some(slots => slots.some(s => field.cards.has(s.id)));
    return <div key={group} role="group" aria-hidden={empty || undefined} aria-label={field.auto ? labels[group] : "Battlefield row"} data-field-group={group}
      className={`permanents field-row ${group === "resources" ? "lands" : ""}`}>
      {[...clusters].map(([root, slots]) => {
        const present = new Set(slots.filter(s => field.cards.has(s.id)).map(s => s.id));
        const linked = slots.some(s => present.has(field.cards.get(s.id)?.attachedTo ?? ""));
        return <div key={root} className="field-cluster" data-host={field.cards.has(root) ? root : undefined}
          data-linked={linked || undefined}>
          {clusterMembers(root, slots).map(slot => {
            const card = field.cards.get(slot.id);
            const host = card?.attachedTo && field.cards.get(card.attachedTo);
            const controller = card && card.controllerSeat !== seat && players.find(p => p.seat === card.controllerSeat);
            return <div key={slot.id} className="field-piece" data-object={card?.id} aria-hidden={!card || undefined}
              data-attached-to={host ? host.id : undefined} data-linked={host && present.has(host.id) || undefined}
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
  })}</>;
}
