// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

type Bounds = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;
type Point = { x: number; y: number };
type Options = { stackTarget?: boolean; lane?: number; arrivalLane?: number; viewport?: Bounds };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const center = (r: Bounds): Point => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
const xy = (p: Point) => `${Number(p.x.toFixed(1))} ${Number(p.y.toFixed(1))}`;

// Intersect a ray from the center with the actual visible rectangle. An older
// stack entry, for example, may only have a narrow strip of its face exposed.
function edge(r: Bounds, toward: Point): Point {
  const c = center(r);
  const dx = toward.x - c.x, dy = toward.y - c.y;
  const sx = dx ? (r.right - r.left) / (2 * Math.abs(dx)) : Infinity;
  const sy = dy ? (r.bottom - r.top) / (2 * Math.abs(dy)) : Infinity;
  const scale = Math.min(sx, sy);
  return Number.isFinite(scale) ? { x: c.x + dx * scale, y: c.y + dy * scale } : c;
}

function arrowHead(tip: Point, control: Point, size: number) {
  const dx = tip.x - control.x, dy = tip.y - control.y;
  const scale = size / (Math.hypot(dx, dy) || 1);
  const back = { x: tip.x - dx * scale, y: tip.y - dy * scale };
  const wing = { x: -dy * scale * .48, y: dx * scale * .48 };
  return `M ${xy({ x: back.x + wing.x, y: back.y + wing.y })} L ${xy(tip)} L ${xy({ x: back.x - wing.x, y: back.y - wing.y })}`;
}

// Spread arrowheads along the edge when several effects point at one object.
// Compress the spacing on narrow exposed strips so tips stay on the right card.
function spreadAlong(value: number, low: number, high: number, lane: number) {
  if (!lane) return value;
  const inset = Math.min(4, (high - low) * .12);
  const start = clamp(value, low + inset, high - inset);
  const room = lane > 0 ? high - inset - start : start - low - inset;
  return room > 0 ? start + room * Math.tanh(lane * 9 / room) : start;
}

// Turn out into the open space beside touching cards, then back towards the
// exposed edge of the target. The stack's toggle normally occupies the top.
function outsideCurve(source: Bounds, target: Bounds, horizontal: boolean, lane: number, arrivalLane: number, viewport?: Bounds) {
  const a = center(source), b = center(target);
  const low = horizontal ? Math.min(source.top, target.top) : Math.min(source.left, target.left);
  const high = horizontal ? Math.max(source.bottom, target.bottom) : Math.max(source.right, target.right);
  const above = viewport ? low - (horizontal ? viewport.top : viewport.left) : Infinity;
  const below = viewport ? (horizontal ? viewport.bottom : viewport.right) - high : Infinity;
  const spread = horizontal ? Math.abs(a.x - b.x) : Math.abs(a.y - b.y);
  const height = clamp(23 + spread * .14 + lane * 6, 15, 63);
  const positive = below >= height + 4 || below >= above;
  const extent = Math.max(1, Math.min(height, (positive ? below : above) - 2));
  const outer = positive ? high + extent : low - extent;
  const point = (along: number, across: number): Point => horizontal ? { x: along, y: across } : { x: across, y: along };
  const sign = (horizontal ? Math.sign(b.x - a.x) : Math.sign(b.y - a.y)) || 1;
  function port(r: Bounds, direction: number, slide: number) {
    const left = horizontal ? r.left : r.top, right = horizontal ? r.right : r.bottom;
    // If the centers line up, separate the two ports rather than folding the
    // curve onto itself. Otherwise shorten it towards the other object.
    const along = spreadAlong((left + right) / 2 + Math.min(18, (right - left) * .22) * direction, left, right, slide);
    const across = horizontal ? (positive ? r.bottom : r.top) : (positive ? r.right : r.left);
    return { end: point(along, across), control: point(along, outer) };
  }
  const direction = spread < 12 ? -sign : sign;
  const start = port(source, direction, 0), end = port(target, -direction, arrivalLane);
  return { path: `M ${xy(start.end)} C ${xy(start.control)} ${xy(end.control)} ${xy(end.end)}`,
    head: arrowHead(end.end, end.control, clamp(extent * .38, 4, 8)) };
}

export function effectArrowPath(source: Bounds, target: Bounds, { stackTarget, lane = 0, arrivalLane = 0, viewport }: Options = {}) {
  const a = center(source), b = center(target);
  const gapX = Math.max(0, source.left - target.right, target.left - source.right);
  const gapY = Math.max(0, source.top - target.bottom, target.top - source.bottom);
  if (stackTarget || Math.hypot(gapX, gapY) < 15) {
    return outsideCurve(source, target, !!stackTarget || Math.abs(a.x - b.x) >= Math.abs(a.y - b.y), lane, arrivalLane, viewport);
  }

  const from = edge(source, b), to = edge(target, a);
  const dx = to.x - from.x, dy = to.y - from.y, distance = Math.hypot(dx, dy);
  const bend = clamp(distance * .09, 4, 46) + clamp(lane * 11, -36, 36);
  const control = { x: (from.x + to.x) / 2 - dy / distance * bend,
    y: (from.y + to.y) / 2 + dx / distance * bend };
  if (viewport) {
    control.x = clamp(control.x, viewport.left, viewport.right);
    control.y = clamp(control.y, viewport.top, viewport.bottom);
  }
  const start = edge(source, control), end = edge(target, control);
  if (Math.min(Math.abs(end.x - target.left), Math.abs(end.x - target.right)) < .01) {
    end.y = spreadAlong(end.y, target.top, target.bottom, arrivalLane * Math.sign(dx));
  } else {
    end.x = spreadAlong(end.x, target.left, target.right, -arrivalLane * Math.sign(dy));
  }
  return { path: `M ${xy(start)} Q ${xy(control)} ${xy(end)}`,
    head: arrowHead(end, control, clamp(distance * .18, 4, 9)) };
}
