// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import type { PendingCast, Prompt, Response } from "./protocol";

export type TriggerMode = "manual" | "conservative" | "always";
export type Preferences = { forced: boolean; castFollowup: boolean; useSaved: boolean; triggers: TriggerMode };
export const defaultPreferences: Preferences = { forced: true, castFollowup: false, useSaved: true, triggers: "conservative" };
export type TriggerProfile = { context: string; order: string[]; labels: string[]; portableContext?: string; originGame?: string };

function distinctIds(ids: string[]) {
  return ids.length > 0 && ids.every(id => typeof id === "string" && id.trim()) && new Set(ids).size === ids.length;
}

function sameMembers(first: string[], second: string[]) {
  if (first.length !== second.length || !distinctIds(first) || !distinctIds(second)) return false;
  const ids = new Set(first);
  return second.every(id => ids.has(id));
}

export function profileMatches(a: TriggerProfile, b: TriggerProfile) {
  return a.context === b.context && sameMembers(a.order, b.order);
}

function ownTriggerOrder(prompt: Prompt, seat: number) {
  return prompt.kind === "reorder" && prompt.orderKind === "triggers" && !prompt.replacementOrder &&
    !prompt.cancellable && !prompt.options.length && prompt.orderControllerSeat === seat &&
    distinctIds(prompt.orderItems.map(item => item.responseId));
}

export function portableMatch(a: TriggerProfile, b: TriggerProfile) {
  return Boolean(a.portableContext && a.portableContext === b.portableContext && sameMembers(a.order, b.order));
}

export function profileBindingKey(profile: TriggerProfile) {
  return JSON.stringify([profile.portableContext, [...profile.order].sort()]);
}

// The adapter only emits reusable keys when it can describe both the abilities
// and their event context. Response IDs are local to one prompt.
export function profileForOrder(prompt: Prompt, seat: number, ids: string[]): TriggerProfile | undefined {
  if (!ownTriggerOrder(prompt, seat) || ids.length < 2 || !prompt.orderContext ||
      !sameMembers(ids, prompt.orderItems.map(item => item.responseId))) return;
  const items = new Map(prompt.orderItems.map(item => [item.responseId, item]));
  const ordered = ids.map(id => items.get(id)!);
  const order = ordered.map(item => item.triggerKey ?? "");
  if (!distinctIds(order) || ordered.some(item => !item.sourceId)) return;
  const sourceBindings = ordered.map(item => JSON.stringify([item.triggerKey, item.sourceId])).sort();
  const context = JSON.stringify([prompt.orderContext, sourceBindings]);
  return { context, portableContext: prompt.orderProfileContext, order, labels: ordered.map(item => {
    const text = item.abilityText || item.oracle;
    return text && text !== item.name ? [item.name, text].filter(Boolean).join(" · ") : item.name || text || "Ability";
  }) };
}

function forcedSelection(prompt: Prompt, preferences: Preferences, seat: number, pendingCast?: PendingCast): Response | undefined {
  const proof = prompt.forcedResponse;
  if (!proof || proof.responseId !== "$submit" || prompt.revealChoice || prompt.searchKind || prompt.legalNames || prompt.includesOtherZones || prompt.graveyardOrExileChoice ||
      prompt.replacementOrder || prompt.orderKind || prompt.orderItems.length || prompt.scryDestinations.length ||
      prompt.combatSources.length || prompt.damageTargets.length || prompt.manaSourceId) return;
  if (prompt.cancellable || prompt.forcedCastId) {
    if (!preferences.castFollowup || prompt.kind !== "chooseBoardTargets" || !prompt.cancellable || !prompt.forcedCastId ||
        !pendingCast || pendingCast.id !== prompt.forcedCastId || pendingCast.controllerSeat !== seat ||
        prompt.options.some(option => option.responseId !== "$cancel")) return;
  } else if (!preferences.forced || prompt.options.length) return;

  // Check the proof against the actual viewer's candidates. Rebuild the response
  // using only current IDs so mixed versions and contradictory prompts stay manual.
  let field: "cardIds" | "choiceIds" | "targetIds", ids: string[], minimum: number, maximum: number;
  switch (prompt.kind) {
    case "chooseCards":
      if (!prompt.unorderedSelection || prompt.targets.length || prompt.choices.length || prompt.cards.some(card => card.readOnly || card.selected)) return;
      field = "cardIds"; ids = prompt.cards.map(card => card.id);
      minimum = prompt.minCardSelections; maximum = prompt.maxCardSelections;
      break;
    case "chooseBoardTargets":
      if (prompt.cards.length || prompt.choices.length || prompt.targets.some(target => target.selected) ||
          (prompt.targets.length > 1 && (!prompt.unorderedSelection || prompt.cancellable))) return;
      field = "targetIds"; ids = prompt.targets.map(target => target.responseId);
      minimum = prompt.minSelections; maximum = prompt.maxSelections;
      break;
    case "chooseFromSelection":
      if (prompt.targets.length || prompt.cards.length || prompt.choices.length !== 1 ||
          prompt.choices[0].canRepeat || prompt.choices[0].weight !== 1) return;
      field = "choiceIds"; ids = prompt.choices.map(choice => choice.responseId);
      minimum = prompt.minChoiceTotal; maximum = prompt.maxChoiceTotal;
      break;
    default:
      return;
  }
  const answer = proof[field];
  if (Object.keys(proof).some(key => key !== "responseId" && key !== field) || !Array.isArray(answer) ||
      minimum !== maximum || minimum !== ids.length || !sameMembers(ids, answer)) return;
  return { responseId: "$submit", [field]: answer };
}

export function decisionResponse(prompt: Prompt | undefined, seat: number, preferences: Preferences,
  profiles: TriggerProfile[], pendingCast?: PendingCast): Response | undefined {
  if (!prompt?.supported || !prompt.pending) return;
  if (prompt.kind !== "reorder") return forcedSelection(prompt, preferences, seat, pendingCast);
  if (preferences.triggers === "manual" || !ownTriggerOrder(prompt, seat)) return;
  const ids = prompt.orderItems.map(item => item.responseId);
  const candidate = profileForOrder(prompt, seat, ids);
  const profile = preferences.useSaved && candidate && profiles.find(stored => profileMatches(stored, candidate));
  if (profile) {
    const responseIds = new Map(prompt.orderItems.map(item => [item.triggerKey, item.responseId]));
    return { responseId: "$submit", orderedIds: profile.order.map(key => responseIds.get(key)!) };
  }
  if (ids.length === 1 || prompt.orderInterchangeable === true || preferences.triggers === "always") {
    return { responseId: "$submit", orderedIds: ids };
  }
}
