// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useLayoutEffect, useState } from "react";
import type { Card, Snapshot } from "./protocol";

type SavedOrder = { ids: string[]; moveId: number };

function readOrder(key: string): SavedOrder {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(stored?.ids) && Number.isSafeInteger(stored.moveId) && stored.moveId >= 0) {
      return { ids: stored.ids.filter((id: unknown): id is string => typeof id === "string"), moveId: stored.moveId };
    }
  } catch { /* Private browsing and quota limits still allow in-memory sorting. */ }
  return { ids: [], moveId: 0 };
}

export function reconcileHand(order: string[], hand: Card[]): string[] {
  const remaining = new Set(hand.map(card => card.id));
  const kept = order.filter(id => remaining.delete(id));
  return [...kept, ...remaining];
}

// The enclosing fan is keyed by room, game and seat. A Forge card can retain
// its physical ID across a zone change: a fresh arrival belongs at the right,
// even when a leave and return happened between two snapshots.
export function useHandOrder(scope: string, hand: Card[], game: Snapshot) {
  const key = "312.hand-order.v1." + scope;
  const [saved, setSaved] = useState(() => readOrder(key));
  const moves = game.cardMoves ?? [];
  const moveId = Math.max(saved.moveId, moves.at(-1)?.id ?? 0);
  const fresh = new Set(moves.filter(move => move.id > saved.moveId && move.to.zone === "hand" && move.to.objectId)
    .map(move => move.to.objectId!));
  // The viewer-specific history is bounded. After a long disconnection,
  // initialize from Forge if the previous hand incarnations cannot be verified.
  const complete = !moves.length || !saved.ids.length || moves[0].id <= saved.moveId + 1;
  const order = reconcileHand(complete ? saved.ids.filter(id => !fresh.has(id)) : [], hand);
  const encoded = JSON.stringify({ ids: order, moveId });
  useLayoutEffect(() => {
    if (moveId !== saved.moveId || order.length !== saved.ids.length || order.some((id, i) => id !== saved.ids[i])) {
      setSaved({ ids: order, moveId });
    }
    try {
      if (game.gameOver) localStorage.removeItem(key);
      else localStorage.setItem(key, encoded);
    } catch { /* Storage can be disabled. */ }
  }, [key, encoded, game.gameOver]);
  return { order, fresh, save: (ids: string[]) => setSaved({ ids, moveId }) };
}
