// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { cardPhysics } from "./cardPhysics";

export type ArcSlot = { x: number; y: number; angle: number };

// Calculate all centers on a single circular arc, including the space between
// groups. The origin for x is the fan's left edge, y is below its middle card.
export function arcSlots(count: number, specials: number, width: number, cardWidth: number): ArcSlot[] {
  if (!count) return [];
  const usable = Math.max(0, width - cardWidth - Math.min(24, width * .05));
  const groupGap = specials && specials < count ? Math.min(usable / Math.max(2, count), cardPhysics.groupGap) : 0;
  const step = count <= 1 ? 0 : Math.min(cardWidth * .65, (usable - groupGap) / (count - 1));
  const half = (step * (count - 1) + groupGap) / 2;
  const maxAngle = Math.min(12, (count - 1) * 2, half / cardWidth * 6) * Math.PI / 180;
  const radius = maxAngle ? half / Math.sin(maxAngle) : 1;
  return Array.from({ length: count }, (_, index) => {
    const dx = index * step + (index >= specials ? groupGap : 0) - half;
    const angle = Math.asin(dx / radius);
    return { x: width / 2 + dx, y: radius * (1 - Math.cos(angle)), angle };
  });
}

export function reorderAt(ids: string[], id: string, index: number): string[] {
  const next = ids.filter(entry => entry !== id);
  next.splice(index, 0, id);
  return next;
}
