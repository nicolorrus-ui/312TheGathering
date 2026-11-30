// SPDX-License-Identifier: GPL-3.0-or-later

import "./decision-input.css";
import { ManaPip } from "./ManaSymbols";
import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { CardNameSearch } from "./DeclarationSearch";
import { DecisionCard } from "./DecisionCard";
import { OrderStrip } from "./OrderStrip";
import type { DecisionAutomation, ProfileScope } from "./DecisionAutomationSettings";
import { CardChoiceGrid, CardFilters, emptyCardFilter, matchingCard } from "./CardChoiceGrid";
import { dismissPanel } from "./boardMotion";
import type { Choice, Option, Prompt, PromptCard, Response, Target } from "./protocol";

export function DecisionPanel({ title, children, compactActions, hideTitle = false, resizable = false }: {
  title: string; children: ReactNode; compactActions?: ReactNode; hideTitle?: boolean; resizable?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const [large, setLarge] = useState(false);
  const bodyId = useId();
  return <section className={`decision ${expanded ? "floating" : "collapsed"}`} data-large={large || undefined} aria-label={title}>
    <header className={hideTitle ? "decision-actions" : undefined}>{!hideTitle && <h2>{title}</h2>}
      {resizable && expanded && <button className="quiet decision-size" type="button" aria-label={large ? "Standard size" : "Enlarge picker"}
        aria-pressed={large} onClick={(event) => {
          const panel = event.currentTarget.closest<HTMLElement>(".decision");
          panel?.style.removeProperty("width"); panel?.style.removeProperty("height"); setLarge(!large);
        }}>{large ? "Standard size" : "Enlarge"}</button>}
      <button className="quiet" type="button" onClick={(event) => {
      dismissPanel(event.currentTarget.closest(".decision"));
      setExpanded(!expanded);
    }}
      aria-expanded={expanded} aria-controls={bodyId}>{expanded ? "Minimize" : "Expand"}</button></header>
    <div className="decision-body" id={bodyId} hidden={!expanded}>{children}</div>
    {!expanded && compactActions}
  </section>;
}

export function Options({ options, submit }: { options: Option[]; submit: (response: Response) => void }) {
  return <div className="choices">{options.map((option) => <button type="button" key={option.responseId}
    className={option.kind === "keep" || option.kind === "acknowledge" ? "primary" : undefined}
    aria-keyshortcuts={option.kind === "keep" || option.kind === "acknowledge" ? "Space" : option.responseId === "$cancel" ? "Escape" : undefined}
    aria-label={option.kind === "spendFloatingMana" ? `Spend floating ${option.label} mana` : undefined}
    onClick={() => submit({ responseId: option.responseId })}>
    {option.kind === "spendFloatingMana" ? <ManaPip symbol={option.label} /> : option.label}
  </button>)}</div>;
}

const pileNames: Record<string, string> = { libraryTop: "Top of library", libraryBottom: "Bottom of library", graveyard: "Graveyard", exile: "Exile", hand: "Hand" };
const colorSymbols: Record<string, string> = { White: "W", Blue: "U", Black: "B", Red: "R", Green: "G", Colorless: "C" };
const within = (value: number, min: number, max: number) => value >= min && value <= max;

function selectableFirst<T>(items: T[], isSelectable: (item: T) => boolean) {
  const selectable: T[] = [], unavailable: T[] = [];
  for (const item of items) (isSelectable(item) ? selectable : unavailable).push(item);
  return [...selectable, ...unavailable];
}

export function simpleConfirmation(prompt?: Prompt) {
  if (!prompt?.supported || prompt.kind !== "chooseBoolean" || prompt.cancellable || prompt.options.length ||
      prompt.cards.length || prompt.targets.length || prompt.minChoiceTotal !== 1 || prompt.maxChoiceTotal !== 1 ||
      prompt.choices.length !== 2 || prompt.choices.some((choice) => choice.canRepeat || choice.weight !== 1)) return;
  const yes = prompt.choices.find((choice) => choice.responseId === "choice:1");
  const no = prompt.choices.find((choice) => choice.responseId === "choice:0");
  if (yes && no) return { prompt, yes, no };
}

function namesDisplayedCard(prompt: Prompt, text: string) {
  return text && ([prompt.contextCards, prompt.cards, prompt.orderItems, prompt.targets, prompt.contextTargets,
    prompt.combatSources, prompt.combatTargets, prompt.damageTargets].some((group) => group?.some((card) => card.name === text)) ||
    prompt.choices.some((choice) => choice.card?.name === text) || prompt.damageSource?.name === text);
}

export function PromptContext({ prompt }: { prompt: Prompt }) {
  return <>
    {Boolean(prompt.contextCards.length || prompt.contextTargets?.length) && <div className="prompt-context" role="group" aria-label="Decision context">
      {prompt.contextCards.map((card) => <DecisionCard key={card.id} card={card} focusable />)}
      {prompt.contextTargets?.map((target) => <span key={target.responseId}><TargetFace target={target} /></span>)}
    </div>}
    {prompt.detail && prompt.detail !== prompt.title && !namesDisplayedCard(prompt, prompt.detail) &&
      !(prompt.contextCards.length && prompt.detail === prompt.contextText) && <p>{prompt.detail}</p>}
    {!prompt.contextCards.length && prompt.contextText && prompt.contextText !== prompt.detail && prompt.contextText !== prompt.title &&
      <small>{prompt.contextText}</small>}
  </>;
}

function TargetFace({ target }: { target: Target }) {
  return ["card", "spell", "attacker", "planeswalker", "battle"].includes(target.kind)
    ? <DecisionCard card={target} label={target.label} /> : <>{target.label}</>;
}

export function ConfirmationActions({ confirmation, submit }: {
  confirmation: NonNullable<ReturnType<typeof simpleConfirmation>>; submit: (response: Response) => void;
}) {
  const { prompt, yes, no } = confirmation;
  return <>
    <div className="confirmation-question" role="status">
      {!namesDisplayedCard(prompt, prompt.title) && <strong>{prompt.title}</strong>}
      <PromptContext prompt={prompt} />
    </div>
    <button type="button" onClick={() => submit({ responseId: "$submit", choiceIds: [no.responseId] })}>{no.label}</button>
    <button type="button" className="primary" aria-keyshortcuts="Space" onClick={() => submit({ responseId: "$submit", choiceIds: [yes.responseId] })}>{yes.label}</button>
  </>;
}

function NumberField({ label, min, max, value, change, submit }: {
  label: string; min: number; max: number; value: string; change: (value: string) => void; submit: () => void;
}) {
  const current = value !== "" && Number.isInteger(Number(value)) ? Number(value) : min;
  const step = (by: number) => change(String(Math.min(max, Math.max(min, current + by))));
  return <div className="number-stepper" role="group" aria-label={label}>
    <button type="button" aria-label={`Minimum ${label}`} disabled={value === String(min)} onClick={() => change(String(min))}>Min</button>
    <button type="button" aria-label={`Decrease ${label}`} disabled={value === String(min)} onClick={() => step(-1)}>−</button>
    <input type="number" aria-label={label} min={min} max={max} step={1} value={value} onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === "Enter") { e.preventDefault(); if (!e.repeat) submit(); }
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); step(e.key === "ArrowUp" ? 1 : -1); }
        else if (e.key === "Home" || e.key === "End") { e.preventDefault(); change(String(e.key === "Home" ? min : max)); }
      }} />
    <button type="button" aria-label={`Increase ${label}`} disabled={value === String(max)} onClick={() => step(1)}>+</button>
    <button type="button" aria-label={`Maximum ${label}`} disabled={value === String(max)} onClick={() => change(String(max))}>Max</button>
  </div>;
}

type Props = { prompt: Prompt; targetIds: string[]; toggleTarget: (id: string, event?: MouseEvent) => void; toggleCard: (id: string, event?: MouseEvent) => void; clearCards: () => void;
  submit: (response: Response) => void | boolean; disabled: boolean; automation?: DecisionAutomation };

export function Decision({ prompt, targetIds, toggleTarget, toggleCard, clearCards, submit, disabled, automation }: Props) {
  const cards = targetIds;
  const [choices, setChoices] = useState<string[]>([]);
  const [order, setOrder] = useState(() => (prompt.kind === "chooseDamageAssignmentOrder"
    ? prompt.damageTargets : prompt.orderItems).map((item) => item.responseId));
  const [remember, setRemember] = useState<ProfileScope | "once">("once");
  const [scry, setScry] = useState(() => Object.fromEntries(prompt.scryDestinations.map((zone, index) =>
    [zone, index === 0 ? prompt.cards.map((card) => card.id) : []])) as Record<string, string[]>);
  const [number, setNumber] = useState(String(prompt.minNumber));
  const [name, setName] = useState("");
  const [combat, setCombat] = useState<NonNullable<Response["assignments"]>>([]);
  const [damage, setDamage] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [cardFilter, setCardFilter] = useState(emptyCardFilter);
  const confirm = (response: Omit<Response, "responseId"> = {}) => {
    const sent = submit({ responseId: "$submit", ...response });
    if (sent && response.orderedIds && remember !== "once") automation?.remember(remember, prompt, response.orderedIds);
  };

  const piles = useRef<HTMLDivElement>(null);
  const movedCard = useRef<string>(undefined);
  useLayoutEffect(() => {
    const id = movedCard.current;
    if (id) piles.current?.querySelector<HTMLButtonElement>(`[data-order-id="${CSS.escape(id)}"] button`)?.focus({ preventScroll: true });
    movedCard.current = undefined;
  }, [scry]);
  function transferCard(id: string, source: string, destination: string, index: number) {
    if (!scry[source]?.includes(id) || !scry[destination] || destination === source) return;
    const next = [...scry[destination]];
    next.splice(index, 0, id);
    movedCard.current = id;
    setScry({ ...scry, [source]: scry[source].filter(cardId => cardId !== id), [destination]: next });
  }

  const [content, enabled, response] = (() => {
    if (!prompt.supported) return [<p role="alert">This Forge decision is unavailable in the browser. {prompt.kind}</p>, false, {}] as const;
    switch (prompt.kind) {
      case "chooseBoardTargets": {
        const selectable = (target: Target) => !target.selected &&
          (targetIds.includes(target.responseId) || targetIds.length < prompt.maxSelections);
        return [<div className="choices">{selectableFirst(prompt.targets, selectable).map((target) => <button key={target.responseId} type="button"
          className={target.kind === "player" ? undefined : "choice-card"} aria-label={target.label}
          aria-pressed={target.selected || targetIds.includes(target.responseId)} disabled={!selectable(target)}
          data-choice-id={target.selected ? undefined : target.responseId} onClick={(event) => toggleTarget(target.responseId, event)}><TargetFace target={target} /></button>)}</div>,
          within(targetIds.length, prompt.minSelections, prompt.maxSelections), { targetIds }] as const;
      }
      case "chooseCards":
      case "mulliganPutBack":
      case "revealCards": {
        const reveal = prompt.kind === "revealCards";
        if (reveal && prompt.cards.length === 0 && !prompt.detail) {
          return [<p>No cards to show.</p>, false, {}] as const;
        }
        const selectable = (card: PromptCard) => !reveal && !card.readOnly &&
          (cards.includes(card.id) || cards.length < prompt.maxCardSelections);
        const matching = prompt.cards.filter((card) => matchingCard(card, cardFilter));
        const filters = prompt.cards.length > 10 || prompt.cards.some(c => c.typeLine || c.colors || c.manaValue !== undefined);
        return [<>{filters && <CardFilters cards={prompt.cards} filters={cardFilter} change={setCardFilter} />}
          {!reveal && <div className="prompt-filter"><span role="status">{cards.length} selected · {prompt.minCardSelections === prompt.maxCardSelections ? prompt.minCardSelections : `${prompt.minCardSelections}–${prompt.maxCardSelections}`}</span></div>}
          {matching.length === 0 && <p role="status">No matching cards.</p>}
          <CardChoiceGrid cards={selectableFirst(matching, selectable)} selected={cards} selectable={selectable} choose={toggleCard} /></>, !reveal && within(cards.length, prompt.minCardSelections, prompt.maxCardSelections), { cardIds: cards }] as const;
      }
      case "chooseBoolean":
      case "chooseColor":
      case "chooseFromSelection": {
        const total = choices.reduce((sum, id) => sum + (prompt.choices.find((choice) => choice.responseId === id)?.weight ?? 0), 0);
        const replaceChoice = Boolean(prompt.searchKind) && prompt.maxChoiceTotal === 1;
        const canAdd = (choice: Choice) => (replaceChoice ? 0 : total) + choice.weight <= prompt.maxChoiceTotal;
        const selectable = (choice: Choice) => choices.includes(choice.responseId) || canAdd(choice);
        const needle = filter.trim().toLowerCase();
        const listed = prompt.searchKind ? prompt.choices.filter((choice) =>
          (choice.card?.name || choice.label).toLowerCase().includes(needle)) : prompt.choices;
        return [<>{prompt.searchKind && <label>{prompt.searchKind === "type" ? "Search types" : "Search card names"}
          <input type="search" autoComplete="off" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>}
        {prompt.maxChoiceTotal > 1 && <span role="status" className="selection-count">{total} selected · {prompt.minChoiceTotal === prompt.maxChoiceTotal ? prompt.minChoiceTotal : `${prompt.minChoiceTotal}–${prompt.maxChoiceTotal}`}</span>}
        {prompt.searchKind && !listed.length && <p role="status">No matching options.</p>}
        <div className="choices">{selectableFirst(listed, selectable).map((choice) => {
          const count = choices.filter((id) => id === choice.responseId).length;
          const face = choice.card ?? (prompt.searchKind === "name" ? { name: choice.label } : undefined);
          return <div key={choice.responseId} className="choice-group">
            <button type="button" className={face ? "choice-card" : undefined} aria-label={face ? choice.label : undefined} aria-pressed={count > 0} disabled={(!count || choice.canRepeat) && !canAdd(choice)} onClick={() => {
              if (!choice.canRepeat && count) setChoices(choices.filter((id) => id !== choice.responseId));
              else if (canAdd(choice)) setChoices(replaceChoice ? [choice.responseId] : [...choices, choice.responseId]);
            }}>{prompt.kind === "chooseColor" && colorSymbols[choice.label] && <span aria-hidden="true"><ManaPip symbol={colorSymbols[choice.label]} /> </span>}{face ? <><DecisionCard card={face} />{choice.actionLabel && <span>{choice.actionLabel}</span>}</> : choice.label}{choice.canRepeat && count > 0 ? ` ×${count}` : ""}</button>
            {choice.canRepeat && count > 0 && <button type="button" aria-label={`Remove ${choice.label}`} onClick={() => {
              const index = choices.lastIndexOf(choice.responseId);
              setChoices(choices.filter((_, i) => i !== index));
            }}>−</button>}
          </div>;
        })}</div></>, within(total, prompt.minChoiceTotal, prompt.maxChoiceTotal), { choiceIds: choices }] as const;
      }
      case "chooseNumber": {
        const valid = number !== "" && Number.isInteger(Number(number)) && within(Number(number), prompt.minNumber, prompt.maxNumber);
        return [<NumberField label="Number" min={prompt.minNumber} max={prompt.maxNumber} value={number} change={setNumber}
          submit={() => valid && confirm({ chosenNumber: Number(number) })} />, valid, { chosenNumber: Number(number) }] as const;
      }
      case "chooseCardName":
        return [<CardNameSearch names={prompt.legalNames} value={name} change={setName} />,
          Boolean(name.trim()) && (!prompt.legalNames || prompt.legalNames.some((option) =>
            option.toLowerCase() === name.trim().toLowerCase())), { name: name.trim() }] as const;
      case "reorder":
      case "chooseDamageAssignmentOrder":
        return [<OrderStrip label="Effect or card order" change={setOrder}
          resolution={prompt.orderKind === "triggers" || (!prompt.orderKind && prompt.orderItems.some((item) => item.abilityText))} replacement={prompt.replacementOrder}
          items={order.map((id) => {
            const item = prompt.orderItems.find((entry) => entry.responseId === id);
            const target = prompt.damageTargets.find((entry) => entry.responseId === id);
            const label = item?.name || item?.abilityText || item?.oracle || target?.label || id;
            const instruction = item?.abilityText || (item?.oracle !== item?.name ? item?.oracle : undefined);
            // Keep distinct cards image-only. If two abilities share the same
            // face, the actual ability text identifies the choice, even offline.
            const distinguish = item?.name && instruction && prompt.orderItems.some((other) =>
              other.name === item.name && (other.setCode || "") === (item.setCode || "") &&
              (other.collectorNumber || "") === (item.collectorNumber || "") && Boolean(other.token) === Boolean(item.token) &&
              (other.abilityText || other.oracle) !== (item.abilityText || item.oracle));
            const trigger = prompt.orderKind === "triggers";
            const showAbility = distinguish || (trigger && instruction);
            const source = trigger && item?.sourceId ? `Source ${item.sourceId}` : undefined;
            const face = item?.name ? <><DecisionCard card={item} />{showAbility && <span>{instruction}</span>}
              {source && <small>{source}</small>}</>
              : target ? <TargetFace target={target} /> : label;
            return { id, label: [label, showAbility && instruction, source].filter(Boolean).join(" — "),
              description: instruction, face };
        })} />, true, prompt.kind === "reorder" ? { orderedIds: order } : { damageOrderIds: order }] as const;
      case "scry":
        return [<div className="pile-grid" ref={piles}>{prompt.scryDestinations.map((zone) => <section key={zone}>
          <h3>{pileNames[zone] ?? zone}</h3>
          <OrderStrip label={`Cards in ${zone}`} pile={zone} change={ids => setScry({ ...scry, [zone]: ids })}
            transfer={(id, destination, index) => transferCard(id, zone, destination, index)}
            items={scry[zone].map(id => {
              const card = prompt.cards.find(c => c.id === id), label = card?.name ?? id;
              return { id, label, face: <DecisionCard card={card} />,
                control: <select aria-label={`Destination for ${label}`} value={zone} onChange={event => {
                  const to = event.target.value;
                  transferCard(id, zone, to, scry[to].length);
                }}>{prompt.scryDestinations.map(to => <option key={to} value={to}>{pileNames[to] ?? to}</option>)}</select> };
            })} />
        </section>)}</div>, true, { scryPiles: prompt.scryDestinations.map((destination) =>
            ({ destination, cardIds: scry[destination] })) }] as const;
      case "chooseBlockers":
        return [<div className="choice-grid">{prompt.combatSources.map((source) => <section key={source.responseId} className="combat-source">
          <DecisionCard card={source} label={source.label} focusable />
          {prompt.combatTargets.filter((target) => source.validTargetIds.includes(target.responseId)).map((target) => {
            const assignment = { sourceId: source.responseId, targetId: target.responseId };
            const matches = (value: typeof assignment) => value.sourceId === assignment.sourceId && value.targetId === assignment.targetId;
            const chosen = combat.some(matches);
            const full = combat.filter((c) => c.sourceId === source.responseId).length >= (source.maxAssignments ?? Infinity) ||
              combat.filter((c) => c.targetId === target.responseId).length >= (target.maxAssignments ?? Infinity);
            return <button key={target.responseId} type="button" aria-label={target.label} aria-pressed={chosen} disabled={!chosen && full} onClick={() => {
              if (chosen) setCombat(combat.filter((value) => !matches(value)));
              else setCombat([...combat, assignment]);
            }}><TargetFace target={target} /></button>;
          })}
        </section>)}</div>, prompt.combatTargets.every((t) => {
          const n = combat.filter((c) => c.targetId === t.responseId).length;
          return !n || n >= (t.minAssignments ?? 0);
        }), { assignments: combat }] as const;
      case "chooseCombatDamageAssignment": {
        const assigned = prompt.damageTargets.map((target) => ({ targetId: target.responseId, damage: Number(damage[target.responseId] ?? 0) }));
        const total = assigned.reduce((sum, target) => sum + target.damage, 0);
        const valid = total === prompt.totalDamage && assigned.every((t) => damage[t.targetId] !== "" && Number.isInteger(t.damage) && t.damage >= 0);
        return [<><div className="damage-source">{prompt.damageSource && <DecisionCard card={prompt.damageSource} label={prompt.damageSource.label} focusable />}
          <span role="status">{total} / {prompt.totalDamage} assigned</span></div>
          {prompt.damageTargets.map((target) => <div className="damage-row" key={target.responseId} data-art-focus>
            <TargetFace target={target} />{target.lethalDamage >= 0 && ` (lethal ${target.lethalDamage})`}
            <NumberField label={`Damage to ${target.label}`} min={0} max={prompt.totalDamage} value={damage[target.responseId] ?? "0"}
              change={(value) => setDamage({ ...damage, [target.responseId]: value })} submit={() => valid && confirm({ damageAssignments: assigned })} />
          </div>)}</>, valid,
          { damageAssignments: assigned }] as const;
      }
      case "mulligan":
      case "acknowledge":
      case "diceRolled":
        return [null, false, {}] as const;
      default:
        return [<p role="alert">This Forge decision is unavailable in the browser. {prompt.kind}</p>, false, {}] as const;
    }
  })();
  const submitKinds = ["chooseBoardTargets", "chooseCards", "mulliganPutBack", "chooseBoolean", "chooseColor", "chooseFromSelection",
    "chooseNumber", "chooseCardName", "reorder", "chooseDamageAssignmentOrder", "scry",
    "chooseBlockers", "chooseCombatDamageAssignment"];
  const hasSelection = Boolean(cards.length || choices.length || combat.length);
  const clearSelection = () => { clearCards(); setChoices([]); setCombat([]); };
  const confirmLabel = prompt.revealChoice ? "Continue" : prompt.replacementOrder ? "OK" : "Confirm";
  const confirmButton = prompt.supported && submitKinds.includes(prompt.kind) &&
    <button className="primary" type="button" aria-keyshortcuts="Space" disabled={disabled || !enabled} onClick={() => confirm(response)}>{confirmLabel}</button>;
  return <DecisionPanel resizable={Boolean(prompt.cards.length || prompt.choices.length || prompt.orderItems.length || prompt.damageTargets.length)} title={prompt.title || "Forge decision"} hideTitle={Boolean(namesDisplayedCard(prompt, prompt.title))}
    compactActions={prompt.kind === "chooseBoardTargets" && confirmButton ? <footer>{confirmButton}</footer> : undefined}>
    <fieldset disabled={disabled}>
      <div className="decision-content">
        <PromptContext prompt={prompt} />
        {content}
        {prompt.kind === "reorder" && automation?.profileForOrder(prompt, order) && <label className="remember-order">
          Use this order<select aria-label="Use this order" value={remember} onChange={event => setRemember(event.target.value as ProfileScope | "once")}>
            <option value="once">Once</option><option value="game">For this game</option>
            {prompt.orderProfileContext && <option value="browser">Save on this browser</option>}
          </select>
        </label>}
      </div>
      {prompt.supported && <footer>
        <Options options={prompt.options.filter((option) => !option.cardId || option.kind === "undoMana")} submit={submit} />
        {hasSelection && <button type="button" aria-keyshortcuts="Escape" className="quiet" onClick={clearSelection}>Clear</button>}
        {confirmButton}
        {prompt.kind === "reorder" && prompt.replacementOrder &&
          <button type="button" disabled={disabled || !enabled} onClick={() => confirm({ ...response, memorize: true })}>OK &amp; Memorize</button>}
        {prompt.cancellable && !prompt.options.some((option) => option.responseId === "$cancel") &&
          <button className="quiet" type="button" aria-keyshortcuts={hasSelection ? undefined : "Escape"} onClick={() => submit({ responseId: "$cancel" })}>Cancel action</button>}
      </footer>}
    </fieldset>
  </DecisionPanel>;
}
