// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { DecisionCard } from "./DecisionCard";
import type { PromptCard } from "./protocol";

type FilterCard = { name: string; typeLine?: string; colors?: string[]; manaValue?: number };
export type CardFilter = { name: string; color: string; type: string; cost: string };
export const emptyCardFilter: CardFilter = { name: "", color: "", type: "", cost: "" };
export function matchingCard(card: FilterCard, filter: CardFilter) {
  return card.name.toLowerCase().includes(filter.name.trim().toLowerCase()) &&
    (!filter.type || card.typeLine?.toLowerCase().includes(filter.type.trim().toLowerCase())) &&
    (!filter.cost || card.manaValue === Number(filter.cost)) &&
    (!filter.color || card.colors && (filter.color === "C" ? card.colors.length === 0 : card.colors.includes(filter.color)));
}
const colorNames: Record<string, string> = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green", C: "Colorless" };
export function CardFilters({ cards, filters, change }: { cards: FilterCard[]; filters: CardFilter; change: (value: CardFilter) => void }) {
  const field = (key: keyof CardFilter, value: string) => change({ ...filters, [key]: value });
  return <div className="decision-filters">
    <input type="search" aria-label="Filter cards" placeholder="Card name" value={filters.name} onChange={(e) => field("name", e.target.value)} />
    {cards.some((c) => c.typeLine) && <input type="search" aria-label="Filter card type" placeholder="Type" value={filters.type} onChange={(e) => field("type", e.target.value)} />}
    {cards.some((c) => c.colors) && <select aria-label="Filter color" value={filters.color} onChange={(e) => field("color", e.target.value)}>
      <option value="">All colors</option>{Object.entries(colorNames).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select>}
    {cards.some((c) => c.manaValue !== undefined) && <select aria-label="Filter mana value" value={filters.cost} onChange={(e) => field("cost", e.target.value)}>
      <option value="">Any cost</option>{[...new Set(cards.flatMap((c) => c.manaValue === undefined ? [] : [c.manaValue]))].sort((a, b) => a - b)
        .map((value) => <option key={value} value={value}>{value}</option>)}</select>}
  </div>;
}

export function CardChoiceGrid({ cards, selected, selectable, choose }: {
  cards: PromptCard[]; selected: string[]; selectable: (card: PromptCard) => boolean; choose: (id: string, event: MouseEvent) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState("");
  const active = cards.some((card) => card.id === current) ? current : cards[0]?.id;

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || !grid.current) return;
    const cell = (event.target as Element).closest<HTMLElement>("[data-choice-index]");
    if (!cell) return;
    if (event.target === cell && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      return;
    }
    const index = Number(cell.dataset.choiceIndex);
    const columns = getComputedStyle(grid.current).gridTemplateColumns.split(" ").length;
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    const next = event.key === "Home" ? 0 : event.key === "End" ? cards.length - 1 : index + offsets[event.key];
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    const target = grid.current.children[Math.max(0, Math.min(cards.length - 1, next))] as HTMLElement;
    (target.querySelector<HTMLButtonElement>("button:enabled") ?? target).focus();
  }

  return <div ref={grid} className="choice-grid" role="group" aria-label="Card choices"
    aria-description="Use the arrow keys to inspect cards." onKeyDown={navigate}>
    {cards.map((card, index) => {
      const enabled = selectable(card);
      // Enabled cards keep their native button action. A disabled card's wrapper
      // can receive roving focus for inspection, without making it selectable.
      return <div key={card.id} data-choice-index={index} data-art-focus
        role={enabled ? undefined : "group"} aria-label={enabled ? undefined : card.name}
        tabIndex={enabled ? undefined : card.id === active ? 0 : -1}
        onFocus={() => setCurrent(card.id)}>
        <button type="button" className="choice-card" aria-label={card.name} disabled={!enabled}
          tabIndex={enabled && card.id === active ? 0 : -1} aria-pressed={card.selected || selected.includes(card.id)}
          data-choice-id={enabled ? card.id : undefined} onClick={(event) => choose(card.id, event)}><DecisionCard card={card} /></button>
      </div>;
    })}
  </div>;
}
