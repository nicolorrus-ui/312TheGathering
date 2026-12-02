// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, type RefObject, type MouseEvent } from "react";
import type { Prompt, Response, Snapshot } from "./protocol";
import { PromptContext } from "./Decisions";

export function requiresZonePicker(prompt: Prompt | undefined, game: Snapshot) {
  if (!prompt?.supported || (prompt.kind !== "chooseCards" && prompt.kind !== "chooseBoardTargets")) return false;
  if (prompt.graveyardOrExileChoice) return true;
  // Some generic Forge selectors identify their objects without declaring a
  // zone scope. Use IDs from the viewer's snapshot, never names or rules text.
  const ids = prompt.kind === "chooseCards" ? new Set(prompt.cards.map(card => card.id))
    : new Set(prompt.targets.filter(target => target.kind === "card").map(target => target.objectId));
  return game.zones.some(zone => ["graveyard", "exile", "sideboard"].includes(zone.zone) && zone.cards.some(card => ids.has(card.id)));
}

export function battlefieldChoice(prompt: Prompt | undefined, game: Snapshot) {
  if (!prompt?.supported || prompt.revealChoice || !["chooseBoardTargets", "chooseCards", "mulliganPutBack"].includes(prompt.kind)) return;
  const physical = new Set<string>();
  for (const zone of game.zones) {
    for (const card of zone.cards) {
      if (zone.zone === "battlefield" || (["hand", "graveyard", "exile", "command"].includes(zone.zone) &&
          card.visible && card.identity?.name && (zone.zone !== "hand" || !card.faceDown))) physical.add(card.id);
    }
  }
  const permanents = new Set(game.zones.filter((z) => z.zone === "battlefield").flatMap((z) => z.cards.map((c) => c.id)));
  const candidates = new Map<string, string>();
  const selected = new Set<string>();
  let min: number, max: number;
  if (prompt.kind === "chooseBoardTargets") {
    for (const target of prompt.targets) {
      let key: string | undefined;
      if (target.kind === "player" && game.players.some((p) => p.seat === target.seat)) key = `seat:${target.seat}`;
      else if (target.kind === "spell" && game.stack.some((s) => s.id === target.objectId)) key = `stack:${target.objectId}`;
      else if (target.kind === "card" && target.objectId && physical.has(target.objectId)) key = target.objectId;
      if (!key || candidates.has(key)) return;
      candidates.set(key, target.responseId);
      if (target.selected) selected.add(target.responseId);
    }
    min = prompt.minSelections;
    max = prompt.maxSelections;
  } else if (prompt.kind === "chooseCards" || prompt.kind === "mulliganPutBack") {
    for (const card of prompt.cards) {
      if (card.readOnly || !physical.has(card.id) || candidates.has(card.id)) return;
      candidates.set(card.id, card.id);
    }
    min = prompt.minCardSelections;
    max = prompt.maxCardSelections;
  } else return;
  // Forge can expose a broad target domain with only its battlefield candidates
  // present in the current viewer projection. Keep that domain browsable.
  if (!candidates.size || prompt.includesOtherZones && [...candidates.keys()].every((id) => permanents.has(id))) return;
  const response = (ids: string[]): Response => prompt.kind !== "chooseBoardTargets"
    ? { responseId: "$submit", cardIds: ids } : { responseId: "$submit", targetIds: ids };
  const singleton = max === 1 && min === 1 && candidates.size - selected.size === 1;
  return { candidates, selected, min, max, response, prompt, singleton };
}

export function BattlefieldActions({ choice, ids, clear, submit }: {
  choice: NonNullable<ReturnType<typeof battlefieldChoice>>; ids: string[]; clear: () => void; submit: (response: Response) => void;
}) {
  const { prompt, min, max, response } = choice;
  return <>
    <div className="confirmation-question" role="status" aria-label="Battlefield choice">
      <strong>{prompt.title}</strong><PromptContext prompt={prompt} />
      {!choice.singleton && <span>{ids.length} selected · {min === max ? min : `${min}–${max}`} required</span>}
    </div>
    {ids.length > 0 && <button type="button" aria-keyshortcuts="Escape" onClick={clear}>Clear</button>}
    {prompt.cancellable && <button type="button" aria-keyshortcuts={ids.length ? undefined : "Escape"} className="quiet" onClick={() => submit({ responseId: "$cancel" })}>Cancel</button>}
    {!choice.singleton && <button className="primary" type="button" aria-keyshortcuts="Space" disabled={ids.length < min || ids.length > max}
      onClick={() => submit(response(ids))}>{max === 1 && min === 0 && !ids.length && !choice.selected.size ? "Skip" : "Confirm"}</button>}
  </>;
}

export function rangeIds(event: MouseEvent, anchor: string | undefined, id: string) {
  const group = event.currentTarget.closest(".battlefield, .hand, .inspection, .choice-grid, .choices");
  if (!group || !anchor) return [id];
  const nodes = Array.from(group.querySelectorAll<HTMLElement>("[data-choice-id]"));
  if (group.matches(".own-hand")) nodes.sort((a, b) => Number(a.closest<HTMLElement>("[data-arc-index]")?.dataset.arcIndex) -
    Number(b.closest<HTMLElement>("[data-arc-index]")?.dataset.arcIndex));
  const ids = nodes.map(node => node.dataset.choiceId!);
  const start = ids.indexOf(anchor), end = ids.indexOf(id);
  return start < 0 || end < 0 ? [id] : ids.slice(Math.min(start, end), Math.max(start, end) + 1);
}

// Capture on empty battlefield space only. Cards keep their own click and drag interactions.
export function useBattlefieldBox(board: RefObject<HTMLElement | null>, scope: string | undefined, add: (ids: string[], additive: boolean) => void) {
  const latest = useRef(add);
  useEffect(() => { latest.current = add; }, [add]);
  useEffect(() => {
    const root = board.current;
    if (!scope || !root) return;
    let active: { x: number; y: number; pointer: number; box: HTMLDivElement; additive: boolean } | undefined;
    function end() {
      if (!active) return;
      const { pointer, box } = active;
      active = undefined;
      box.remove();
      if (root?.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
    }
    function down(event: PointerEvent) {
      if (active || event.pointerType === "touch" || event.button !== 0 || !(event.target instanceof Element) ||
          !event.target.closest(".battlefield") || event.target.closest("button, input, summary, [role=button]")) return;
      const box = document.createElement("div");
      box.className = "decision-selection-box";
      box.setAttribute("aria-hidden", "true");
      root!.append(box);
      active = { x: event.clientX, y: event.clientY, pointer: event.pointerId, box, additive: event.ctrlKey || event.metaKey || event.shiftKey };
      root!.setPointerCapture(event.pointerId);
      event.preventDefault();
    }
    function move(event: PointerEvent) {
      if (!active || active.pointer !== event.pointerId) return;
      const { x, y, box } = active;
      Object.assign(box.style, { left: Math.min(x, event.clientX) + "px", top: Math.min(y, event.clientY) + "px",
        width: Math.abs(x - event.clientX) + "px", height: Math.abs(y - event.clientY) + "px" });
    }
    function up(event: PointerEvent) {
      if (!active || active.pointer !== event.pointerId) return;
      if (Math.hypot(active.x - event.clientX, active.y - event.clientY) > 5) {
        move(event);
        const hit = active.box.getBoundingClientRect();
        const ids = Array.from(root!.querySelectorAll<HTMLElement>(".battlefield [data-choice-id]")).filter((node) => {
          const rect = node.getBoundingClientRect(), field = node.closest(".battlefield")!.getBoundingClientRect();
          const row = node.closest(".permanents")?.getBoundingClientRect() ?? field;
          return Math.max(rect.left, field.left, row.left, hit.left) < Math.min(rect.right, field.right, row.right, hit.right) &&
            Math.max(rect.top, field.top, row.top, hit.top) < Math.min(rect.bottom, field.bottom, row.bottom, hit.bottom);
        }).map((node) => node.dataset.choiceId!);
        latest.current(ids, active.additive);
      }
      end();
    }
    const escape = (event: KeyboardEvent) => { if (active && event.key === "Escape") { event.preventDefault(); end(); } };
    root.addEventListener("pointerdown", down);
    root.addEventListener("pointermove", move);
    root.addEventListener("pointerup", up);
    root.addEventListener("pointercancel", end);
    root.addEventListener("lostpointercapture", end);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", end);
    return () => {
      end();
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", up);
      root.removeEventListener("pointercancel", end);
      root.removeEventListener("lostpointercapture", end);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", end);
    };
  }, [board, scope]);
}
