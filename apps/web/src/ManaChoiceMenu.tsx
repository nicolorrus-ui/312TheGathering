// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { ManaPip } from "./ManaSymbols";
import type { Option, Prompt, Response } from "./protocol";
import "./mana-choices.css";

export type ManaAnchor = { gameId: string; cardId: string; rect: DOMRect; node?: HTMLElement };

export function isManaChoice(prompt?: Prompt) {
  return prompt?.kind === "chooseFromSelection" && prompt.supported && (prompt.manaSourceId || prompt.actionSourceId) &&
    !prompt.revealChoice && (prompt.minChoiceTotal === 0 || prompt.minChoiceTotal === 1) && prompt.maxChoiceTotal === 1 &&
    prompt.choices.length > 0 && prompt.choices.every((choice) => choice.weight === 1 && !choice.canRepeat);
}

function AbilityLabel({ label }: { label: string }) {
  return <span className="mana-ability-label">{label.split(/(\{[\w/]+\})/g).map((part, index) => part.startsWith("{") && part.endsWith("}")
    ? <ManaPip key={index} symbol={part.slice(1, -1)} /> : part)}</span>;
}

function AnchoredMenu({ title, gameId, sourceId, anchor, vertical, children, close }: {
  title: string; gameId: string; sourceId?: string; anchor?: ManaAnchor; vertical?: boolean; children: ReactNode; close?: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = menu.current;
    if (!node) return;
    const board = node.closest(".duel");
    const selector = sourceId ? `.table-card[data-card-id="${CSS.escape(sourceId)}"]` : undefined;
    let remembered = anchor?.gameId === gameId && anchor.cardId === sourceId ? anchor.rect : undefined;
    const position = () => {
      const source = anchor?.gameId === gameId && anchor.cardId === sourceId && anchor.node?.isConnected
        ? anchor.node : selector && board?.querySelector(selector);
      if (source) remembered = source.getBoundingClientRect();
      const box = remembered ?? board?.querySelector(".battlefield.home")?.getBoundingClientRect();
      if (!box) return;
      const width = node.offsetWidth, height = node.offsetHeight, margin = 6;
      const top = box.top >= height + 2 * margin ? box.top - height - margin : box.bottom + margin;
      const left = box.left + (box.width - width) / 2;
      node.style.left = Math.max(margin, Math.min(left, innerWidth - width - margin)) + "px";
      node.style.top = Math.max(margin, Math.min(top, innerHeight - height - margin)) + "px";
      node.style.visibility = "visible";
    };
    position();
    // A payment prompt can resize a battlefield or move the card amongst its
    // neighbours without resizing the duel table or replacing the card node.
    const resize = new ResizeObserver(position);
    resize.observe(node);
    const cards = new MutationObserver(position);
    const table = board?.querySelector(".table");
    if (table) {
      resize.observe(table);
      cards.observe(table, { childList: true, subtree: true });
      table.querySelectorAll(".battlefield").forEach(field => {
        resize.observe(field);
        cards.observe(field, { attributes: true, attributeFilter: ["class", "style", "data-attack-state"], subtree: true });
      });
      table.addEventListener("transitionend", position);
    }
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    node.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      resize.disconnect();
      cards.disconnect();
      table?.removeEventListener("transitionend", position);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [anchor, gameId, sourceId]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.repeat || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (!buttons.length) return;
    if (/^[1-9]$/.test(event.key)) {
      event.preventDefault();
      buttons.find((b) => b.getAttribute("aria-keyshortcuts") === event.key)?.click();
      return;
    }
    if (event.key === "Escape" && close) { event.preventDefault(); close(); return; }
    const offset = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 0;
    if (offset) { event.preventDefault(); buttons[(index + offset + buttons.length) % buttons.length].focus(); }
  }
  return <div ref={menu} className={`mana-choice-menu${vertical ? " ability-menu" : ""}`} role="group" aria-label={title} onKeyDown={keys}>{children}</div>;
}

export function ActionMenu({ name, options, locked, submit, close, ...props }: {
  name?: string; gameId: string; sourceId?: string; anchor?: ManaAnchor; options: Option[];
  locked: boolean; submit: (response: Response) => void; close: () => void;
}) {
  return <AnchoredMenu title="Choose an action" vertical close={close} {...props}>
    {name && <strong>{name}</strong>}
    {options.map((option, i) => <button key={option.responseId} type="button" disabled={locked} aria-label={option.label}
      aria-keyshortcuts={i < 9 ? String(i + 1) : undefined} onClick={() => submit({ responseId: option.responseId })}>
      {i < 9 && <kbd aria-hidden="true">{i + 1}</kbd>}<AbilityLabel label={option.label} /></button>)}
    <button type="button" className="quiet" onClick={close}>Close</button>
  </AnchoredMenu>;
}

export function ManaChoiceMenu({ prompt, anchor, locked, submit }: {
  prompt: Prompt; anchor?: ManaAnchor; locked: boolean; submit: (response: Response) => void;
}) {
  const optional = prompt.minChoiceTotal === 0;
  const choose = (choiceIds: string[]) => !locked && submit({ responseId: "$submit", choiceIds });
  const groups = prompt.choices.map((choice) => choice.manaSymbols?.join(""));
  const abilityList = Boolean(prompt.actionSourceId) || groups.some(Boolean) && groups.some(group => !group);
  return <AnchoredMenu title={prompt.title || "Choose mana"} gameId={prompt.gameId} sourceId={prompt.manaSourceId ?? prompt.actionSourceId}
    vertical={abilityList} anchor={anchor} close={optional ? () => choose([]) : undefined}>
    {abilityList && <strong>{prompt.title}</strong>}
    {prompt.choices.map((choice, index) => <button key={choice.responseId} type="button" disabled={locked}
      aria-keyshortcuts={index < 9 ? String(index + 1) : undefined}
      aria-label={choice.label} title={choice.label} onClick={() => choose([choice.responseId])}>
      {abilityList && index < 9 && <kbd aria-hidden="true">{index + 1}</kbd>}
      {!abilityList && groups[index] && groups.indexOf(groups[index]) === groups.lastIndexOf(groups[index]) ?
        choice.manaSymbols!.map((symbol, offset) => <ManaPip symbol={symbol} key={offset} />) : <AbilityLabel label={choice.label} />}
    </button>)}
    {optional && <button type="button" className="mana-choice-cancel" disabled={locked} aria-label={prompt.actionSourceId ? "Cancel action choice" : "Cancel mana choice"}
      title="Cancel" onClick={() => choose([])}>{prompt.actionSourceId ? "Cancel" : "×"}</button>}
  </AnchoredMenu>;
}
