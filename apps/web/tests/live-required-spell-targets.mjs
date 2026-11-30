// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

const force = "Force of Negation", pact = "Pact of the Titan", creature = "Memnite", equipment = "Bone Saw";

export async function checkRequiredSpellTargets(ctx) {
  const { seats, button, until, zone, hand, field, hitPoint, drag } = ctx;
  const { advance, progress, play, stays } = controls(ctx);
  const priority = p => p.prompt.kind === "chooseAction";
  const caster = await advance(p => priority(p) && p.game.rawStep === "upkeep" && p.game.activeSeat === p.seat,
    "first upkeep with both complete hands");
  const defender = seats.find(p => p !== caster);
  const casts = (p, name) => {
    const ids = zone(p, "hand").filter(c => c.identity?.name === name).map(c => c.id);
    return p.prompt.options.filter(o => o.kind === "cast" && ids.includes(o.cardId));
  };
  const hold = defender.page.getByRole("switch", { name: "Hold priority" });
  assert.equal(await defender.page.locator('.phase-stop[aria-pressed="true"]').count(), 0);
  await hold.click();
  await defender.page.getByRole("switch", { name: "Hold priority", checked: false }).waitFor();
  await progress(caster);
  await advance(p => p === defender && priority(p), "off-turn empty stack");
  assert.deepEqual(defender.game.stack, []);
  assert.equal(zone(defender, "hand").filter(c => c.identity.name === force).length, 2);
  assert.equal(zone(defender, "battlefield").length, 0, "the defender has no mana sources");
  async function checkUncastable(label) {
    const q = defender.prompt;
    const card = hand(defender).getByRole("button", { name: force, exact: true }).first();
    assert(casts(defender, pact).length, "a different legal action keeps the response window open");
    await stays(defender);
    assert.deepEqual(casts(defender, force), [], label + ": no cast option without the required target");
    assert.equal(await card.getAttribute("data-actionable"), "false");
    const { x, y } = await hitPoint(card);
    await defender.page.mouse.click(x, y);
    const review = defender.page.getByRole("region", { name: "Card preview" });
    await until(async () => await review.isVisible() || defender.responses.some(r => r.promptId === q.promptId),
      "clicking an uncastable hand card opens its preview");
    assert.equal(defender.responses.some(r => r.promptId === q.promptId), false, label + ": clicking Force submitted a cast");
    await review.getByRole("button", { name: "Close" }).click();
    const board = await field(defender).boundingBox();
    await drag(defender, card, { x: board.x + board.width / 2, y: board.y + board.height / 2 });
    await stays(defender);
    assert.equal(defender.prompt.promptId, q.promptId);
    assert.equal(await defender.page.getByRole("group", { name: "Choose an action" }).count(), 0);
  }
  await checkUncastable("Empty stack");
  await progress(defender);
  const main = p => p === caster && priority(p) && p.game.rawStep === "main1" && !p.game.stack.length;
  await advance(main, "cast a creature");
  await play(caster, creature);
  const topIs = (p, name) => priority(p) && p.game.stack[0]?.identity?.name === name;
  await advance(p => p === defender && topIs(p, creature), "opposing creature on the stack");
  await checkUncastable("Creature on the stack");

  // Spend the other legal instant. When Pact resolves, Force is the only possible instant left.
  const memnite = defender.game.stack[0].id;
  await play(defender, pact);
  await advance(p => main(p) && zone(caster, "battlefield").some(c => c.identity.name === creature),
    "Memnite resolves without a click from the defender", { yielding: defender });
  const emptyResponse = defender.priorityHistory.find(q => q.topId === memnite && q.actions === "none");
  assert(emptyResponse && defender.responses.some(r => r.promptId === emptyResponse.id && r.responseId === "$pass"),
    "a creature alone offers no legal Force cast and receives an automatic pass");

  const afterCreature = caster.prompt.promptId;
  await progress(caster);
  await advance(p => p === caster && priority(p) && p.game.rawStep === "main2", "second main", { yielding: defender });
  const idle = defender.priorityHistory.filter(q => q.id > afterCreature && !q.topId);
  assert(idle.length && idle.every(q => q.actions === "none" &&
    defender.responses.some(r => r.promptId === q.id && r.responseId === "$pass")), "empty stack with only Force passes");

  await play(caster, equipment);
  await advance(p => p === defender && topIs(p, equipment), "respond to the opposing noncreature spell", { yielding: defender });
  await stays(defender);
  assert(casts(defender, force).length, "opponent's noncreature is a legal Force target");
  const boneSaw = defender.game.stack[0].id;
  await play(defender, force);
  const choice = kind => p => p === defender && p.prompt.kind === kind;
  await advance(choice("chooseFromSelection"), "choose Force's alternate cost");
  const alternate = defender.prompt.choices.find(c => /exile a blue card from your hand/i.test(c.label));
  assert(alternate, "Forge offers the off-turn alternate cost");
  await button(defender, alternate.label).click();
  await advance(choice("chooseFromSelection"), "choose the opposing spell to counter");
  assert.deepEqual(defender.prompt.choices.map(c => c.label), [equipment]);
  const decision = defender.page.locator(".decision");
  await decision.getByRole("button", { name: equipment, exact: true }).click();
  await decision.getByRole("button", { name: "Confirm", exact: true }).click();
  await advance(choice("chooseCards"), "pay the alternate cost with the other Force");
  assert.deepEqual(defender.prompt.cards.map(c => c.name), [force]);
  const pitch = defender.prompt.cards[0].id;
  await hand(defender).locator(`[data-choice-id="${pitch}"]`).click();
  await advance(p => p === caster && topIs(p, force), "counterspell is now on the stack", { yielding: defender });
  assert.equal(caster.game.stack[1].id, boneSaw);
  assert.equal(caster.game.stack[0].controllerSeat, defender.seat);
  await progress(caster);
  await advance(p => p === caster && priority(p) && !p.game.stack.length &&
    zone(caster, "exile").some(c => c.identity.name === equipment), "countered equipment goes to exile", { yielding: defender });
  assert(zone(defender, "exile").some(c => c.identity.name === force));
  assert(zone(defender, "graveyard").some(c => c.identity.name === force));
  console.log("PASS no-target clicks and drops, automatic passes with only Force, and alternate-cost counter resolving to exile");
}
