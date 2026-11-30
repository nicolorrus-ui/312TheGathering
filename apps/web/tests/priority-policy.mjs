// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { createYield, defaultPrioritySettings, ordinaryPass, phaseControlStep, progressYield } from "../src/priorityPolicy.ts";

const start = { gameId: "duel-1", turn: 2, activeSeat: 0, prioritySeat: 0, rawStep: "upkeep", stepId: 12, phaseId: 5,
  players: [{ seat: 0 }, { seat: 1 }], stack: [] };
const position = (rawStep, stepId, phaseId, extras = {}) => ({ ...start, rawStep, stepId, phaseId, ...extras });
const stop = (run, game, settings = {}) => progressYield(run, game, 0, { ...defaultPrioritySettings, ...settings }).stop;
const begin = (target, game = start) => {
  const run = createYield(target, game, 0);
  assert.ok(run);
  return run;
};

assert.equal(phaseControlStep("combat_damage"), "combatDamage");
assert.equal(phaseControlStep("combatFirstStrikeDamage"), "combatFirstStrikeDamage");
assert.equal(createYield({ kind: "step" }, { ...start, stepId: undefined }, 0), undefined);
const nextStep = begin({ kind: "step" });
const nextPhase = begin({ kind: "phase" });
assert.equal(stop(nextStep, position("upkeep", 12, 5)), undefined);
assert.equal(stop(nextStep, position("upkeep", 13, 5)), "Next step reached"); // repeated step
assert.equal(stop(nextPhase, position("draw", 13, 5)), undefined);
assert.equal(stop(nextPhase, position("main1", 14, 6)), "Next phase reached");
const combat = position("combatBegin", 15, 7);
assert.equal(stop(begin({ kind: "phase" }, combat), position("combatBegin", 22, 8)), "Next phase reached");
assert.equal(stop(begin({ kind: "step" }, position("combatFirstStrikeDamage", 19, 7)),
  position("combatDamage", 20, 7)), "Next step reached");
assert.equal(stop(begin({ kind: "turn" }), position("untap", 26, 12, { turn: 3 })), "Turn ended"); // extra turn, same active player

const mine = begin({ kind: "target", side: "own", step: "draw" });
assert.equal(stop(mine, position("main1", 14, 6)), "Target step passed");
const laterTurn = begin({ kind: "target", side: "other", step: "draw" });
assert.equal(stop(laterTurn, position("draw", 13, 5)), undefined);
const nextUpkeep = position("upkeep", 27, 12, { turn: 3, activeSeat: 1 });
const advanced = { ...laterTurn, observedTurn: 3, targetTurn: progressYield(laterTurn, nextUpkeep, 0, defaultPrioritySettings).targetTurn };
assert.equal(advanced.targetTurn, 3);
assert.equal(stop(advanced, position("draw", 28, 12, { turn: 3, activeSeat: 1 })), "Target step reached");
assert.equal(stop(advanced, position("upkeep", 36, 17, { turn: 4, activeSeat: 1 })), "Target step passed");
const extraCombat = begin({ kind: "target", side: "own", step: "combatDeclareAttackers" },
  position("combatEnd", 25, 8));
assert.equal(stop(extraCombat, position("combatDeclareAttackers", 27, 9)), "Target step reached");

const anyMain = { kind: "target", side: "own", step: "main" };
assert.equal(stop(begin(anyMain), position("main1", 14, 6)), "Next main phase reached");
assert.equal(stop(begin(anyMain), position("combatBegin", 15, 7)), "An intervening phase was not observed");
assert.equal(stop(begin(anyMain), position("combatBegin", 15, 6)), undefined); // skipped precombat main
const firstMain = position("main1", 14, 6);
assert.equal(stop(begin(anyMain, firstMain), firstMain), undefined);
assert.equal(stop(begin(anyMain, firstMain), position("combatDeclareAttackers", 17, 7)), undefined);
assert.equal(stop(begin(anyMain, firstMain), position("main2", 23, 8)), "Next main phase reached");
const secondMain = position("main2", 23, 8);
assert.equal(stop(begin(anyMain, secondMain), position("combatBegin", 24, 9)), undefined);
assert.equal(stop(begin(anyMain, secondMain), position("main2", 29, 10)), "Next main phase reached");
let otherMain = begin({ ...anyMain, side: "other" });
for (const turn of [3, 4]) {
  const extraTurn = position("main1", 14 * turn, 5 * turn, { turn });
  assert.equal(stop(otherMain, extraTurn), undefined, "extra turns must not become opponent's main");
  otherMain = { ...otherMain, observedTurn: turn };
}
assert.equal(stop(otherMain, position("main1", 62, 27, { turn: 5, activeSeat: 1 })), "Next main phase reached");
assert.equal(stop(otherMain, position("main1", 72, 31, { turn: 6, activeSeat: 1 })), "Turn sequence changed");
const first = { id: "ability:1" }, second = { id: "ability:2" };
const stackRun = begin({ kind: "stack", id: first.id }, { ...start, stack: [second, first] });
assert.equal(stop(stackRun, { ...start, stack: [first] }), undefined);
assert.equal(stop(stackRun, { ...start, stack: [second] }), "Stack object left");
assert.equal(stop(stackRun, { ...start, stack: [{ id: "ability:3" }, first] }), "New stack object");
assert.equal(stop(stackRun, { ...start, stack: [{ id: "ability:3" }, first] }, { stopOnNewStack: false }), undefined);

const publishedHistory = { ...start, transientStack: [first] };
assert.equal(stop(begin({ kind: "phase" }, publishedHistory), publishedHistory), undefined);
assert.equal(stop(begin({ kind: "phase" }, publishedHistory), { ...publishedHistory, transientStack: [second] }), "New stack object");
const otherTurn = { ...start, activeSeat: 1, prioritySeat: 1 };
const restOfTurn = begin({ kind: "turn" }, otherTurn);
const myTrigger = { id: "my-trigger", controllerSeat: 0 }, theirSpell = { id: "their-spell", controllerSeat: 1 };
const newTrigger = { ...otherTurn, stack: [myTrigger] };
assert.equal(stop(restOfTurn, newTrigger), undefined);
assert.equal(stop(restOfTurn, { ...newTrigger, stack: [], transientStack: [myTrigger] }), undefined);
assert.equal(stop(restOfTurn, { ...newTrigger, stack: [myTrigger, theirSpell] }), "New stack object");
assert.equal(stop(restOfTurn, { ...newTrigger, transientStack: [theirSpell] }), "New stack object");
assert.equal(stop(restOfTurn, { ...newTrigger, transientStack: [theirSpell] }, { stopOnNewStack: false }), undefined);
assert.equal(stop(restOfTurn, { ...newTrigger, turn: 3 }), "Turn ended");
assert.equal(stop(restOfTurn, newTrigger, { mode: "manual" }), "New stack object");
assert.equal(stop(restOfTurn, newTrigger, { afterOwn: false }), "New stack object");
assert.equal(stop(restOfTurn, newTrigger, { retainStackPriority: true, stopOnNewStack: false }), "New stack object");
assert.equal(stop(restOfTurn, { ...newTrigger, players: [{ seat: 0 }, { seat: 1, controllingSeat: 0 }] }), "New stack object");
const priority = { supported: true, kind: "chooseAction", options: [{ responseId: "$pass" }] };
const auto = (p, settings = {}, game = start) => ordinaryPass({ ...priority, ...p }, game, { ...defaultPrioritySettings, ...settings });
assert.equal(auto({}), undefined);
assert.equal(auto({ priorityActions: "unknown" }), undefined);
assert.equal(auto({ priorityActions: "other" }), undefined);
assert.equal(auto({ priorityActions: "manaOnly" }, { ignoreMana: false }), undefined);
assert.equal(auto({ priorityActions: "manaOnly" }, { mode: "conservative" }), undefined);
assert.ok(auto({ priorityActions: "none" }, { mode: "conservative" }));
assert.ok(auto({ priorityActions: "manaOnly" }));
const mineOnTop = { ...start, stack: [{ id: "trigger:1", controllerSeat: 0 }, { id: "spell:2", controllerSeat: 1 }] };
const withResponse = { priorityActions: "other" };
assert.ok(auto(withResponse, {}, mineOnTop));
assert.ok(auto(withResponse, { mode: "conservative" }, mineOnTop));
assert.equal(auto(withResponse, { mode: "manual" }, mineOnTop), undefined);
assert.equal(auto(withResponse, { afterOwn: false }, mineOnTop), undefined);
for (const kind of ["payManaCost", "chooseBoardTargets", "orderItems"])
  assert.equal(auto({ kind, afterOwnStackAction: true }, {}, mineOnTop), undefined);
assert.equal(auto({ options: [{ responseId: "$pass-stack" }] }, {}, mineOnTop), undefined);
assert.equal(auto({ supported: false }, {}, mineOnTop), undefined);
const justActed = { ...withResponse, afterOwnStackAction: true };
assert.equal(auto(justActed), undefined);
assert.equal(auto(justActed, {}, { ...mineOnTop, stack: [...mineOnTop.stack].reverse() }), undefined);
assert.equal(auto(justActed, {}, { ...mineOnTop, prioritySeat: 1 }), undefined);
console.log("PASS priority classification, step/phase instances, skipped targets, extra turns, extra combat and stack identity");
