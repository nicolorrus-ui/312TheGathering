// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

export type ArcSlot = { x: number; y: number; angle: number };

// Both groups use the same circle and the same stride. A mixed fan reserves
// one ordinary position at the join, without creating a card for that position.
export function arcSlots(count: number, specials: number, width: number, cardWidth: number, height: number): ArcSlot[] {
  if (!count) return [];
  const mixed = specials > 0 && specials < count;
  const intervals = count - 1 + Number(mixed);
  const angleLimit = Math.min(12, intervals * 2) * Math.PI / 180;
  const rotatedWidth = cardWidth * Math.cos(angleLimit) + height * Math.sin(angleLimit);
  const usable = Math.max(0, width - rotatedWidth - 12);
  const stride = intervals ? Math.min(cardWidth * .65, usable / intervals) : 0;
  const half = intervals * stride / 2;
  // Cap the sagitta so a long, horizontally scrollable hand remains in its row.
  const angle = half ? Math.min(angleLimit, half / cardWidth * Math.PI / 30, 2 * Math.atan(15 / half)) : 0;
  const radius = angle ? half / Math.sin(angle) : 1;
  return Array.from({ length: count }, (_, index) => {
    const slot = index + Number(mixed && index >= specials);
    const dx = slot * stride - half;
    const rotation = Math.asin(dx / radius);
    return { x: width / 2 + dx, y: radius * (1 - Math.cos(rotation)), angle: rotation };
  });
}

export function reorderAt(ids: string[], id: string, index: number): string[] {
  const next = ids.filter(entry => entry !== id);
  next.splice(index, 0, id);
  return next;
}
