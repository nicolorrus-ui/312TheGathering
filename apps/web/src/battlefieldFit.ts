// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

export type Group = "resources" | "utility" | "creatures";
export type Slot = { id: string; seat: number; group: Group; root: string; parent?: string; enteredAt?: number };
type Cell = { slot: Slot; x: number; vacant?: true };
export type Line = Cell[];
type Sides<T> = [T, T];
export type Sheet = { lines: Line[]; perPage: number; pitchX: number; pitchY: number; paper: number; outerHeight: number };
type Size = { width: Sides<number>; height: number; preferred: number; declaringAttackers: boolean; reservePager: boolean };

const ratio = 1.39;
const pagerWidth = 42;

function linesFor(clusters: Slot[][], width: number, paper: number, pitch: number, share: boolean): Line[] {
  // Reserve enough room around the stable centre of each card for both
  // a tapped face and the 30-degree attack declaration pose.
  const edge = Math.ceil(.29 * paper) + 2;
  const end = width - paper - edge;
  const lines: Line[] = [];
  let line: Line = [];
  let x = edge;
  for (const cluster of clusters) {
    const prior = line.at(-1)?.slot;
    const groupBreak = prior && prior.group !== cluster[0].group;
    const start = x + (groupBreak ? 12 : 0);
    const span = (cluster.length - 1) * pitch;
    // Keep a host and its attachments on one line whenever the cluster fits.
    if (line.length && (groupBreak && !share || start > end ||
        start + span > end && edge + span <= end)) {
      line = [];
      x = edge;
    } else x = start;
    for (const slot of cluster) {
      if (line.length && x > end) {
        line = [];
        x = edge;
      }
      if (!line.length) lines.push(line);
      line.push({ slot, x });
      x += pitch;
    }
  }
  return lines;
}

function two<T>(make: (side: 0 | 1) => T): Sides<T> { return [make(0), make(1)]; }

export function fitBattlefields(clusters: Sides<Slot[][]>, size: Size) {
  const natural = size.preferred;
  const small = Math.max(62, Math.floor(natural * .86));
  // Only the attacking seat previews a draft at 30 degrees. Reserving that
  // extra height on both sides during the entire game wastes a playable row.
  const aspect = [ratio, size.declaringAttackers ? 1.72 : ratio];
  const floor = Math.ceil(small * (aspect[0] + aspect[1]) + 16);
  const available = Math.max(floor, size.height);
  function layout(paper: number, pitchX: number, pitchY: number, share: boolean, pages = false) {
    const outerHeight = two(i => Math.ceil(paper * aspect[i]) + 4);
    const stride = Math.max(38, Math.ceil(paper * ratio * pitchY) + 4);
    const spacing = Math.round(paper * pitchX) + 3;
    const fieldWidth = (i: number) => size.width[i] - (size.reservePager ? pagerWidth : 0);
    let lines = two(i => linesFor(clusters[i], fieldWidth(i), paper, spacing, share));
    const needed = (side: number, count: number) => {
      if (!count && !size.reservePager) return 36;
      return outerHeight[side] + Math.max(0, count - 1) * stride + 4;
    };
    // The two grid tracks share one fixed minimum. Changing their ratio cannot
    // make the table grow. Empty space can move across the turn divider.
    const demand = two(i => needed(i, lines[i].length));
    const sum = demand[0] + demand[1];
    let awayHeight = (available - sum) / 2 + demand[0];
    let perPage = two(i => Math.max(1, lines[i].length));
    if (sum > available) {
      if (!pages) return;
      const base = two(i => needed(i, Math.min(1, lines[i].length)));
      let extra = Math.max(0, Math.floor((available - base[0] - base[1]) / stride));
      perPage = [1, 1];
      while (extra-- > 0) {
        const side = lines[0].length / perPage[0] > lines[1].length / perPage[1] ? 0 : 1;
        perPage[side]++;
      }
      const desired = two(i => needed(i, Math.min(perPage[i], lines[i].length)));
      awayHeight = desired[0] + (available - desired[0] - desired[1]) / 2;
      lines = two(i => !size.reservePager && lines[i].length > perPage[i]
        ? linesFor(clusters[i], size.width[i] - pagerWidth, paper, spacing, share) : lines[i]);
    }
    const fraction = awayHeight / available;
    const sheets = two<Sheet>(i => ({ lines: lines[i], perPage: perPage[i], paper, pitchX: spacing, pitchY: stride, outerHeight: outerHeight[i] }));
    return { sheets, floor, fraction };
  }
  // Try normal faces and separate rows first. Then use the unused ends of
  // type rows, reduce spacing, and only then trade some card size for room.
  return layout(natural, 1.39, 1.04, false) ?? layout(natural, 1.15, 1.04, true) ??
    layout(natural, .85, .85, true) ?? layout(natural, .65, .63, true) ?? layout(natural, .65, .38, true) ??
    layout(small, .84, .85, true) ?? layout(small, .65, .63, true) ?? layout(small, .65, .35, true, true)!;
}

export function addToFrozenSheet(sheet: Sheet, clusters: Slot[][], width: number): Sheet {
  // A snapshot may add or remove a permanent while the player is aiming.
  // Existing centres and the divider stay fixed until that decision finishes.
  const pending = new Map(clusters.flat().map(slot => [slot.id, slot]));
  let changed = false;
  const lines = sheet.lines.map(line => line.map(cell => {
    if (cell.vacant) return cell;
    const current = pending.get(cell.slot.id);
    if (current && current.enteredAt === cell.slot.enteredAt) {
      pending.delete(cell.slot.id);
      return cell;
    }
    // The same physical ID can return to this seat or another one. Leave
    // its old footprint empty, with the new incarnation appended below.
    changed = true;
    return { ...cell, vacant: true as const };
  }));
  if (!changed && !pending.size) return sheet;
  const edge = Math.ceil(.29 * sheet.paper) + 2;
  const rightmost = width - pagerWidth - sheet.paper - edge;
  for (const slot of pending.values()) {
    let line = lines.at(-1);
    const last = line?.at(-1);
    let x = last ? last.x + sheet.pitchX + (last.slot.group === slot.group ? 0 : 12) : edge;
    if (!line || x > rightmost) {
      line = [];
      lines.push(line);
      x = edge;
    }
    line.push({ slot, x });
  }
  return { ...sheet, lines };
}
