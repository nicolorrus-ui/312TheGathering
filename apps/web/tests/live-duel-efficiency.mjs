// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const step = p => p.game?.rawStep;
const isPriority = p => p.prompt.kind === "chooseAction";
const ownMain = p => isPriority(p) && step(p) === "main1" && p.game.activeSeat === p.seat && !p.game.stack.length;

export function controls({ seats, button, until, zone, active, hand }) {
  const fresh = p => p.game && p.prompt?.pending && p.prompt.gameId === p.game.gameId &&
    !p.handled.has(p.prompt.promptId) && !p.responses.some(r => r.promptId === p.prompt.promptId);
  async function advance(to, label, { yielding, onOther } = {}) {
    for (let n = 0; n < 200; n++) {
      const p = await until(() => seats.find(p => fresh(p) && (p !== yielding || to(p))), label, 12000)
        .catch(e => { throw Error(label + " | " + JSON.stringify(seats.map(p => [p.name, p.game?.turn,
          step(p), p.prompt?.kind, p.prompt?.promptId, p.responses.at(-1)])), { cause: e }); });
      p.handled.add(p.prompt.promptId);
      if (process.env.CLUB_TEST_TRACE) console.log(label, p.name, p.game.turn, step(p), p.prompt.kind,
        p.prompt.promptId, p.game.stack.map(s => [s.id, s.identity?.name]));
      if (to(p)) return p;
      if (onOther && await onOther(p)) continue;
      await progress(p);
    }
    throw Error("Did not reach " + label);
  }
  async function progress(p) {
    const q = p.prompt;
    switch (q.kind) {
      case "chooseBoolean":
        return button(p, q.choices.find(c => c.responseId === "choice:1").label).click();
      case "mulligan": return button(p, "Keep hand").click();
      case "chooseAction": return button(p, "Pass priority").click();
      case "chooseAttackers": return button(p, "No Attack").click();
      case "chooseBlockers": return p.page.getByRole("button", { name: /^(No blocks|Confirm)$/ }).click();
      case "payManaCost": return p.page.getByRole("button", { name: /^(Auto Pay|Confirm payment)$/ }).first().click();
      case "chooseCards": {
        assert.equal(step(p), "cleanup", q.title);
        const selectable = p.page.locator('.own-hand [data-choice-id]:not([aria-pressed="true"])');
        await selectable.first().waitFor();
        for (let i = 0; i < q.minCardSelections; i++) await selectable.first().click();
        return button(p, "Confirm").click();
      }
      default: throw Error(q.kind + " " + q.title);
    }
  }
  const play = (p, name) => active(p, hand(p), name).click();
  const hasCard = (p, name, where = "hand") => zone(p, where).some(c => c.identity?.name === name);
  async function setManual(p) {
    const settings = p.page.getByText("Priority settings", { exact: true });
    await settings.click();
    await p.page.getByLabel("Auto-pass mode").selectOption("manual");
    await settings.click();
    const hold = p.page.getByRole("switch", { name: "Hold priority" });
    if (await hold.getAttribute("aria-checked") === "true") await hold.click();
  }
  async function stays(p) {
    const id = p.prompt.promptId;
    await button(p, "Pass priority").and(p.page.locator(":enabled")).waitFor();
    await delay(500);
    assert.equal(p.prompt.promptId, id, "the destination must offer a stable priority window");
    assert(!p.responses.some(r => r.promptId === id), "the client answered a requested stop");
  }
  async function arm(p, key) {
    const id = p.prompt.promptId;
    await p.page.keyboard.press(key);
    await until(() => p.responses.some(r => r.promptId === id && r.responseId === "$pass") ||
      !p.prompt.pending || p.prompt.promptId !== id, "duration answers its starting priority");
  }
  return { advance, progress, play, hasCard, setManual, stays, arm };
}

export async function checkDurations(ctx) {
  const { button, zone, seats, watch } = ctx;
  const { advance, progress, play, hasCard, setManual, stays, arm } = controls(ctx);
  const actor = await advance(p => ownMain(p) && hasCard(p, "Lightning Bolt") && hasCard(p, "Mountain"), "land and Bolt");
  await play(actor, "Mountain");
  const mine = (p, id) => p === actor && isPriority(p) && step(p) === id;
  await advance(p => mine(p, "combatBegin"), "begin combat");
  const assertBolt = () => {
    assert(zone(actor, "battlefield").some(c => c.identity?.name === "Mountain" && !c.tapped));
    const boltIds = zone(actor, "hand").filter(c => c.identity?.name === "Lightning Bolt").map(c => c.id);
    assert(actor.prompt.options.some(o => o.kind === "cast" && boltIds.includes(o.cardId)), "Bolt is legal during combat");
  };
  assertBolt();
  const phase = actor.game.phaseId;
  const startingPriority = actor.priorityHistory.length - 1;
  assert(phase && actor.game.stepId, "native phase and step occurrences");
  const firstTurn = actor.game.turn, crossed = [];
  await setManual(actor);
  const settings = actor.page.getByText("Priority settings", { exact: true });
  await settings.click();
  await actor.page.getByLabel("Auto-pass mode").selectOption("smart");
  await settings.click();
  await stays(actor); // Smart still gives the player the legal Bolt response.
  await arm(actor, "p");
  await advance(p => mine(p, "main2"), "next phase", { yielding: actor, onOther: p => {
    if (p.game.phaseId === phase) crossed.push(step(p));
  } });
  await stays(actor);
  assertBolt();
  assert(crossed.includes("combatDeclareAttackers") && crossed.includes("combatEnd"));
  assert.notEqual(actor.game.phaseId, phase);
  assert.equal(actor.game.turn, firstTurn);
  const duringCombat = actor.priorityHistory.slice(startingPriority, -1);
  assert(duringCombat.length >= 3 && duringCombat.every(h => h.actions === "other" &&
    actor.responses.some(r => r.promptId === h.id && r.responseId === "$pass")), "all actionable combat windows yielded");
  console.log("PASS one P across combat with untapped Mountain and legal Bolt", crossed, phase, actor.game.phaseId,
    "automatic passes", duringCombat.map(h => h.id));
  await arm(actor, "e");
  await advance(p => mine(p, "endOfTurn"), "E end step", { yielding: actor });
  await stays(actor);
  assert.equal(actor.game.turn, firstTurn);
  await arm(actor, "t");
  await advance(p => p === actor && isPriority(p) && p.game.turn !== firstTurn, "T turn change", { yielding: actor });
  await stays(actor);
  assert.equal(actor.game.turn, firstTurn + 1);
  console.log("PASS E and T at", firstTurn, "end step and", actor.game.turn, step(actor));
  const from = actor.game.stepId;
  await arm(actor, "s");
  await advance(p => p === actor && isPriority(p) && p.game.stepId !== from, "next step", { yielding: actor });
  await stays(actor);
  assert.equal(step(actor), "draw");
  await actor.page.getByText("Auto-pass", { exact: true }).click();
  await actor.page.getByLabel("Target turn").selectOption("other");
  await actor.page.getByLabel("Target step").selectOption("combatEnd");
  await button(actor, "Until selected step").click();
  await advance(p => mine(p, "combatEnd"), "chosen opposing end of combat", { yielding: actor });
  await stays(actor);
  assert.equal(actor.game.activeSeat, seats.find(p => p !== actor).seat);
  await button(actor, "Opponent's turn · Second main stop").click();
  await arm(actor, "e");
  await advance(p => mine(p, "main2"), "manual stop interrupts E", { yielding: actor });
  await stays(actor);
  await button(actor, "Opponent's turn · Second main stop").click();
  // Arm while the other seat owns priority, then take control back before it passes.
  await progress(actor);
  await advance(p => p === actor && ownMain(p), "next own main for Hold");
  await progress(actor);
  await advance(p => p !== actor && isPriority(p), "opponent owns priority before Hold");
  const other = seats.find(p => p !== actor);
  await actor.page.keyboard.press("e");
  await button(actor, "Cancel auto-pass").waitFor();
  await actor.page.keyboard.press("Control");
  await actor.page.getByRole("switch", { name: "Hold priority", checked: true }).waitFor();
  assert.equal(await button(actor, "Cancel auto-pass").count(), 0);
  await progress(other);
  await advance(p => p === actor && isPriority(p), "Hold restores manual control");
  await stays(actor);
  assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
  console.log("PASS S, chosen opponent step, manual stop and Ctrl cancellation");
}

export async function checkStackInterruption(ctx) {
  const { seats, watch } = ctx;
  const { advance, play, setManual, stays, arm } = controls(ctx);
  const actor = await advance(ownMain, "main before opponent response");
  const other = seats.find(p => p !== actor);
  await setManual(actor);
  await arm(actor, "p");
  await advance(p => p === other && isPriority(p) && !p.game.stack.length, "opponent can cast before combat", { yielding: actor });
  await play(other, "Pact of the Titan");
  await advance(p => p === actor && isPriority(p) && p.game.stack.length === 1, "stop on new opponent stack identity", { yielding: actor });
  await stays(actor);
  const original = actor.game.stack[0].id;
  assert.equal(actor.game.stack[0].controllerSeat, other.seat);
  assert.equal(actor.game.stack[0].identity.name, "Pact of the Titan");
  // Re-arm with that known object on stack. Its departure must preserve the yield.
  await arm(actor, "p");
  await advance(p => p === other && isPriority(p) && !p.game.stack.length, "opponent priority after former spell resolves", { yielding: actor });
  await play(other, "Pact of the Titan");
  await advance(p => p === actor && isPriority(p) && p.game.stack.length === 1 && p.game.stack[0].id !== original, "new identical spell on stack", { yielding: actor });
  await stays(actor);
  const [added] = actor.game.stack;
  assert.notEqual(added.id, original);
  assert.equal(added.identity.name, "Pact of the Titan");
  assert.equal(added.controllerSeat, other.seat);
  assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
  console.log("PASS opponent breaks phase yield with a new stack object", original, added.id);
}

export async function checkExtraCombat(ctx) {
  const { seats, watch, zone } = ctx;
  const { advance, progress, play, hasCard, setManual, stays, arm } = controls(ctx);
  const ruby = "Mox Ruby", assault = "Relentless Assault";
  let actor;
  for (let n = 0; n < 200; n++) {
    const p = await advance(ownMain, "pay for extra combat");
    const mana = zone(p, "battlefield").filter(c => c.identity?.name === ruby && !c.tapped).length;
    if (mana >= 4 && hasCard(p, assault)) {
      actor = p;
      await play(actor, assault);
      break;
    }
    if (hasCard(p, ruby)) await play(p, ruby); else await progress(p);
  }
  assert(actor, "must cast Relentless Assault");
  await advance(p => p === actor && isPriority(p) && p.game.stack.length === 0 &&
    hasCard(p, assault, "graveyard"), "resolved Relentless Assault");
  await setManual(actor);
  const trace = [];
  const turn = actor.game.turn;
  // The spell inserts combat + a postcombat main ahead of the regular combat.
  for (const next of ["combatBegin", "main2", "combatBegin", "main2"]) {
    const from = actor.game.phaseId;
    await arm(actor, "p");
    await advance(p => p === actor && isPriority(p) && p.game.phaseId !== from, "phase after " + from,
      { yielding: actor });
    await stays(actor);
    assert.equal(step(actor), next);
    assert.equal(actor.game.turn, turn);
    trace.push([actor.game.turn, step(actor), actor.game.phaseId]);
  }
  assert.equal(new Set(trace.map(v => v[2])).size, 4);
  assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
  console.log("PASS extra combat and additional main are distinct phase boundaries", trace);
}

export async function firstMainSequence(ctx, cards) {
  const { advance, play } = controls(ctx);
  const actor = await advance(ownMain, "first main of the seven-card custom deck");
  for (const name of cards) {
    await play(actor, name);
    await advance(p => p === actor && ownMain(p) && !p.game.stack.length, "resolve " + name);
  }
  return actor;
}

export async function checkUniqueChoices(ctx) {
  const { button, until, zone } = ctx;
  const { advance, play } = controls(ctx);
  const actor = await firstMainSequence(ctx, ["Mox Ruby", "Mox Ruby", "Memnite"]);
  const main = p => p === actor && ownMain(p) && !p.game.stack.length;
  const choice = p => p === actor && p.prompt.kind === "chooseBoardTargets";
  await play(actor, "Brute Force");
  await advance(choice, "default lets the caster choose");
  assert.equal(actor.prompt.minSelections, 1);
  assert.equal(actor.prompt.targets.length, 1);
  assert(actor.prompt.cancellable);
  const before = actor.prompt.promptId;
  await delay(500);
  assert(!actor.responses.some(r => r.promptId === before));
  await button(actor, "Cancel").click();
  await advance(main, "cancelled cast");
  const settings = actor.page.getByText("Decision settings", { exact: true });
  await settings.click();
  await actor.page.getByLabel("Choose the only required target when casting, even if I could cancel").check();
  await settings.click();
  await play(actor, "Brute Force");
  await advance(p => p === actor && p.prompt.kind === "payManaCost", "proven target reaches payment without a target click",
    { yielding: actor });
  const proof = actor.choiceHistory.find(q => q.promptId > before && q.kind === "chooseBoardTargets");
  assert(proof?.forcedCastId && proof.forcedResponse);
  assert.deepEqual(actor.responses.filter(r => r.promptId === proof.promptId).map(r => r.targetIds), [proof.forcedResponse.targetIds]);
  await actor.page.getByRole("button", { name: /^(Auto Pay|Confirm payment)$/ }).first().click();
  await advance(main, "Brute Force resolves");
  assert.equal(zone(actor, "battlefield").find(c => c.identity?.name === "Memnite").power, "4");
  await play(actor, "Coordinated Assault");
  await advance(choice, "optional target remains with the player");
  assert.equal(actor.prompt.minSelections, 0);
  assert.equal(actor.prompt.targets.length, 1);
  assert(!actor.prompt.forcedResponse);
  const optionalId = actor.prompt.promptId;
  await delay(500);
  assert(!actor.responses.some(r => r.promptId === optionalId));
  const confirm = actor.page.getByRole("button", { name: /^(Skip|Confirm)$/ }).and(actor.page.locator(":enabled")).first();
  await confirm.click();
  await until(() => actor.responses.some(r => r.promptId === optionalId && r.targetIds?.length === 0), "declined optional target");
  await advance(p => main(p) && zone(p, "graveyard").some(c => c.identity?.name === "Coordinated Assault"),
    "the spell with no targets resolved");
  console.log("PASS cancellable unique target defaults to manual, opted-in unique target, optional one-target spell", before, proof.promptId, optionalId);
}

export async function checkTriggerMemory(ctx) {
  const { button, seats, watch } = ctx;
  const { advance, play, progress, setManual, arm } = controls(ctx);
  const actor = await firstMainSequence(ctx, ["Mox Pearl", "Mox Pearl", "Soul Warden", "Ajani's Welcome"]);
  await play(actor, "Memnite");
  await advance(p => p === actor && isPriority(p) && p.game.stack[0]?.identity?.name === "Memnite", "Memnite on stack");
  await setManual(actor);
  await arm(actor, "t");
  await advance(p => p === actor && p.prompt.kind === "reorder", "simultaneous triggered abilities", { yielding: actor });
  const q = actor.prompt;
  assert.equal(q.orderKind, "triggers");
  assert.equal(q.orderControllerSeat, actor.seat);
  assert(q.orderContext && q.orderItems.every(o => o.sourceId && o.triggerKey));
  const list = actor.page.getByRole("list", { name: "Effect or card order" });
  await list.waitFor();
  assert.equal(await button(actor, "Cancel auto-pass").count(), 0, "manual trigger ordering ends the turn yield");
  await list.getByRole("button").first().press("End");
  await actor.page.getByLabel("Use this order").selectOption("game");
  const settings = actor.page.getByText("Priority settings", { exact: true });
  await settings.click();
  await actor.page.getByLabel("Auto-pass mode").selectOption("smart");
  await settings.click();
  const ordered = Array.from(q.orderItems).reverse(), expected = ordered.map(o => o.name);
  await button(actor, "Confirm").click();
  const hasBoth = p => p === actor && isPriority(p) && p.game.stack.length === 2;
  const other = await advance(p => p !== actor && isPriority(p) && p.game.stack.length === 2,
    "Smart passes ordinary priority after manual trigger order", { yielding: actor });
  const first = actor.priorityHistory.find(p => p.id > q.promptId);
  assert(first && ["none", "manaOnly"].includes(first.actions) && !first.afterOwn);
  assert(actor.responses.some(r => r.promptId === first.id && r.responseId === "$pass"));
  await setManual(actor);
  const checkOrder = async (label, current) => {
    assert.deepEqual(current.game.stack.map(s => s.identity.name), expected, label);
    const nextId = current.game.stack[1].id;
    await progress(current);
    await advance(p => p === actor && isPriority(p) && p.game.stack.length === 1 &&
      p.game.stack[0].id === nextId, "last trigger remains on stack");
    assert.equal(actor.game.stack[0].identity.name, expected[1]);
    await progress(actor);
    await advance(p => p === actor && isPriority(p) && !p.game.stack.length, "both triggers resolved");
  };
  await checkOrder("top of stack resolves first", other);
  await play(actor, "Memnite");
  await advance(hasBoth, "remembered order on the second Memnite", { onOther: p => {
    if (p.prompt.kind === "reorder") return true; // observe, do not answer
  } });
  const second = actor.choiceHistory.find(d => d.kind === "reorder" && d.promptId !== q.promptId);
  assert.equal(second?.orderContext, q.orderContext);
  const byName = name => second.orderItems.find(o => o.name === name).responseId;
  assert.deepEqual(actor.responses.filter(r => r.promptId === second.promptId).map(r => r.orderedIds), [expected.map(byName)]);
  await checkOrder("remembered game order also resolves first-to-last", actor);
  assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
  console.log("PASS two native trigger batches followed the chosen game order", expected, q.promptId, second.promptId);
}

export async function checkForcedSacrifice(ctx) {
  const { zone, seats, watch, button } = ctx;
  const { advance, play, setManual, arm, stays } = controls(ctx);
  const actor = await firstMainSequence(ctx, ["Mox Jet", "Mox Jet", "Mox Jet"]);
  await play(actor, "Fleshbag Marauder");
  await advance(p => p === actor && isPriority(p) && p.game.stack[0]?.identity?.name === "Fleshbag Marauder" &&
    zone(p, "battlefield").some(c => c.identity?.name === "Fleshbag Marauder"), "Marauder sacrifice trigger on stack");
  await setManual(actor);
  await button(actor, "My turn · Beginning of combat stop").click();
  await arm(actor, "t");
  await advance(p => p === actor && isPriority(p) && step(p) === "combatBegin", "combat stop after forced sacrifice", { yielding: actor });
  await stays(actor);
  assert(zone(actor, "graveyard").some(c => c.identity?.name === "Fleshbag Marauder"));
  const proof = actor.choiceHistory.find(q => q.targets.some(t => t.name === "Fleshbag Marauder"));
  assert(proof?.forcedResponse && !proof.cancellable && proof.minSelections === 1 && proof.maxSelections === 1);
  assert.deepEqual(actor.responses.filter(r => r.promptId === proof.promptId).map(r => r.targetIds), [proof.forcedResponse.targetIds]);
  assert(actor.responses.some(r => r.promptId > proof.promptId && r.responseId === "$pass"), "T kept passing after the proven sacrifice");
  assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
  console.log("PASS T continued after the sole mandatory Fleshbag Marauder sacrifice and stopped at combat", proof.promptId);
}
