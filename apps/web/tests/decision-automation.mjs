// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { decisionResponse, defaultPreferences, profileForOrder } from "../src/decisionAutomation.ts";

const base = {
  roomId: "room", gameId: "game", pending: true, promptId: 1, supported: true, cancellable: false,
  choices: [], targets: [], cards: [], scryDestinations: [], orderItems: [], options: [], combatSources: [], damageTargets: [],
};
const submit = (field, ids) => ({ responseId: "$submit", [field]: ids });
const response = (prompt, prefs = {}, profiles = [], cast) => decisionResponse(prompt, 0, { ...defaultPreferences, ...prefs }, profiles, cast);
const target = { ...base, kind: "chooseBoardTargets", targets: [{ responseId: "target:12" }],
  minSelections: 1, maxSelections: 1, forcedResponse: submit("targetIds", ["target:12"]) };
assert.deepEqual(response(target), target.forcedResponse);
const cards = { ...base, kind: "chooseCards", unorderedSelection: true, cards: [{ id: "c1" }, { id: "c2" }], minCardSelections: 2, maxCardSelections: 2,
  forcedResponse: submit("cardIds", ["c2", "c1"]) };
assert.deepEqual(response(cards), cards.forcedResponse);
const mode = { ...base, kind: "chooseFromSelection", choices: [{ responseId: "mode:0", weight: 1, canRepeat: false }],
  minChoiceTotal: 1, maxChoiceTotal: 1, forcedResponse: submit("choiceIds", ["mode:0"]) };
assert.deepEqual(response(mode), mode.forcedResponse);
for (const [label, prompt] of Object.entries({
  unsupported: { ...target, supported: false }, unproven: { ...target, forcedResponse: undefined },
  resolved: { ...target, pending: false }, optional: { ...target, minSelections: 0 },
  upTo: { ...target, minSelections: 0, maxSelections: 1 }, staleId: { ...target, targets: [{ responseId: "target:13" }] },
  alternative: { ...target, targets: [...target.targets, { responseId: "target:13" }] },
  stage: { ...target, options: [{ responseId: "$done" }] }, cancel: { ...target, cancellable: true },
  orderedSelection: { ...cards, unorderedSelection: undefined },
  graveyardOrExile: { ...target, graveyardOrExileChoice: true },
  multipleZones: { ...target, includesOtherZones: true },
  search: { ...mode, searchKind: "type" }, name: { ...mode, legalNames: ["Island"] },
  optionalOrder: { ...cards, minCardSelections: 1 }, readOnly: { ...cards, cards: [{ id: "c1", readOnly: true }, { id: "c2" }] },
  reveal: { ...cards, revealChoice: true }, repeated: { ...cards, forcedResponse: submit("cardIds", ["c1", "c1"]) },
  weighted: { ...mode, choices: [{ responseId: "mode:0", weight: 2 }] },
  repeatable: { ...mode, choices: [{ responseId: "mode:0", weight: 1, canRepeat: true }] },
  badResponse: { ...target, forcedResponse: { ...target.forcedResponse, chosenNumber: 1 } },
  noChoice: { ...target, minSelections: 0, maxSelections: 0, targets: [], forcedResponse: submit("targetIds", []) },
  mixed: { ...cards, choices: [{ responseId: "other" }] },
  ...Object.fromEntries(["payManaCost", "chooseAttackers", "chooseBlockers", "chooseCombatDamageAssignment", "scry",
    "chooseAction", "acknowledge", "mulligan", "chooseDamageAssignmentOrder", "chooseBoolean", "chooseNumber",
    "chooseCardName", "chooseColor"].map(kind => [kind, { ...target, kind }])),
})) assert.equal(response(prompt), undefined, label);
assert.equal(response(target, { forced: false }), undefined);

const castPrompt = { ...target, forcedCastId: "cast:9", cancellable: true, options: [{ responseId: "$cancel" }] };
const cast = { id: "cast:9", controllerSeat: 0 };
assert.equal(response(castPrompt, {}, [], cast), undefined);
assert.deepEqual(response(castPrompt, { castFollowup: true }, [], cast), target.forcedResponse);
for (const other of [undefined, { ...cast, id: "cast:8" }, { ...cast, controllerSeat: 1 }])
  assert.equal(response(castPrompt, { castFollowup: true }, [], other), undefined);
assert.equal(response({ ...castPrompt, options: [{ responseId: "$skip" }] }, { castFollowup: true }, [], cast), undefined);

const items = [
  { name: "A", responseId: "order:0", sourceId: "card:11", triggerKey: "ability:a" },
  { name: "B", responseId: "order:1", sourceId: "card:12", triggerKey: "ability:b" },
];
const triggers = { ...base, kind: "reorder", orderKind: "triggers", orderItems: items,
  orderControllerSeat: 0, orderContext: "same-event-sources-incarnations" };
const profile = profileForOrder(triggers, 0, ["order:1", "order:0"]);
assert.ok(profile);
assert.equal(response(triggers), undefined);
assert.deepEqual(response({ ...triggers, orderItems: [items[1]] }), submit("orderedIds", ["order:1"]));
assert.deepEqual(response(triggers, { triggers: "always" }), submit("orderedIds", ["order:0", "order:1"]));
assert.deepEqual(response({ ...triggers, orderInterchangeable: true }), submit("orderedIds", ["order:0", "order:1"]));
assert.equal(response({ ...triggers, orderInterchangeable: true }, { triggers: "manual" }, [profile]), undefined);
const recurrence = { ...triggers, orderItems: [{ ...items[1], responseId: "new:b" }, { ...items[0], responseId: "new:a" }] };
assert.deepEqual(response(recurrence, {}, [profile]), submit("orderedIds", ["new:b", "new:a"]));
assert.equal(response(recurrence, { useSaved: false }, [profile]), undefined);
assert.equal(response(recurrence, { triggers: "manual" }, [profile]), undefined);
for (const changed of [{ orderContext: "other-event" }, { orderContext: undefined }, { orderItems: [items[1], items[1]] },
  { orderItems: [items[0], { ...items[1], triggerKey: items[0].triggerKey }] },
  { orderItems: [items[0], { ...items[1], triggerKey: "other" }] },
  { orderItems: [items[0], { ...items[1], sourceId: "card:13" }] },
  { orderItems: [items[0], { ...items[1], sourceId: undefined }] }])
  assert.equal(response({ ...triggers, ...changed }, {}, [profile]), undefined);
for (const changed of [{ orderKind: undefined }, { orderControllerSeat: undefined }, { orderControllerSeat: 1 },
  { orderKind: "generic" }, { orderKind: "zone" }, { orderKind: "replacement" }, { replacementOrder: true }, { cancellable: true }])
  assert.equal(response({ ...triggers, ...changed, orderInterchangeable: true }, { triggers: "always" }, [profile]), undefined);
console.log("Verified forced-choice proof, cast opt-in, trigger order matching and explicit overrides.");
