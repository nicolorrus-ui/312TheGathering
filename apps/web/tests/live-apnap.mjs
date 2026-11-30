// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

export async function checkApnap(ctx) {
  const { seats, watch, button, zone, until } = ctx;
  const { advance, play, progress } = controls(ctx);
  const main = p => p.prompt.kind === "chooseAction" && p.game.rawStep === "main1" &&
    p.game.activeSeat === p.seat && !p.game.stack.length;
  const nap = await advance(main, "first player sets up two triggers");
  const ap = seats.find(p => p !== nap);
  for (const p of seats) {
    const settings = p.page.getByText("Decision settings", { exact: true });
    await settings.click();
    await p.page.getByLabel("Your simultaneous triggers").selectOption("manual");
    await settings.click();
  }

  const setup = async (p, cards) => {
    for (const name of cards) {
      await play(p, name);
      await advance(actor => actor === p && main(actor), "set up " + name, { onOther: async actor => {
        if (actor.prompt.kind !== "reorder") return;
        await button(actor, "Confirm").click();
        return true;
      } });
    }
  };
  await setup(nap, ["Mox Pearl", "Mox Pearl", "Soul Warden", "Soul Warden"]);
  await progress(nap);
  await advance(p => p === ap && main(p), "other player's turn");
  await setup(ap, ["Mox Pearl", "Mox Pearl", "Mox Pearl", "Soul Warden", "Soul Warden"]);

  const wardens = p => zone(p, "battlefield").filter(c => c.identity.name === "Soul Warden").map(c => c.id);
  assert.equal(wardens(ap).length, 2);
  assert.equal(wardens(nap).length, 2);
  const start = ap.prompt.promptId, orders = new Map(), seatsAsked = [];
  let target, targetPrompt;
  await play(ap, "Topplegeist");
  for (let n = 0; n < 4; n++) {
    const p = await advance(p => ["reorder", "chooseBoardTargets"].includes(p.prompt.kind) ||
      (p === ap && p.prompt.kind === "chooseAction" && p.game.stack.length === 5), "simultaneous trigger batch");
    const q = p.prompt;
    if (q.kind === "chooseAction") break;
    if (q.kind === "chooseBoardTargets") {
      assert.equal(p, ap);
      assert(orders.has(ap), "choose Topplegeist's target after its controller ordered the triggers");
      assert.equal(targetPrompt, undefined);
      assert.deepEqual(q.targets.map(t => t.objectId).sort(), wardens(nap).sort());
      assert.equal(q.minSelections, 1);
      target = q.targets[1];
      targetPrompt = q.promptId;
      await p.page.locator(`.battlefield [data-card-id="${target.objectId}"][data-choice-id]`).click();
      await button(p, "Confirm").click();
      continue;
    }
    assert.equal(q.orderKind, "triggers");
    assert.equal(q.orderControllerSeat, p.seat);
    assert.equal(orders.has(p), false, "one ordering choice per controller");
    const local = wardens(p);
    if (p === ap) local.push(zone(ap, "battlefield").find(c => c.identity.name === "Topplegeist").id);
    assert.deepEqual(q.orderItems.map(o => o.sourceId).sort(), local.sort(), "all presented sources belong to the chooser");
    const last = q.orderItems.at(-1);
    const ordered = [last, ...q.orderItems.slice(0, -1)];
    const strip = p.page.getByRole("list", { name: "Effect or card order" });
    await strip.locator(`[data-order-id="${last.responseId}"] button`).press("Home");
    assert.deepEqual(await strip.locator("[data-order-id]").evaluateAll(nodes => nodes.map(el => el.dataset.orderId)),
      ordered.map(o => o.responseId));
    await button(p, "Confirm").click();
    await until(() => p.responses.some(r => r.promptId === q.promptId), "controller submitted their own trigger order");
    assert.deepEqual(p.responses.find(r => r.promptId === q.promptId).orderedIds, ordered.map(o => o.responseId));
    orders.set(p, ordered);
    seatsAsked.push(p.seat);
  }

  assert.deepEqual(seatsAsked, [ap.seat, nap.seat], "the active player puts their triggers on the stack first");
  assert(target && targetPrompt);
  assert.deepEqual(ap.responses.find(r => r.promptId === targetPrompt).targetIds, [target.responseId]);
  assert.equal(ap.choiceHistory.filter(q => q.promptId > start && q.kind === "reorder").length, 1);
  assert.equal(nap.choiceHistory.filter(q => q.promptId > start && q.kind === "reorder").length, 1);
  assert.equal(watch.choiceHistory.length, 0, "the spectator never receives an ordering choice");

  const expected = [nap, ap].flatMap(p => orders.get(p).map(o => ({ source: o.sourceId, owner: p.seat, name: o.name })));
  const stack = ap.game.stack;
  const ids = stack.map(s => s.id);
  assert.equal(new Set(ids).size, 5);
  const all = [...seats, watch];
  const matchingStack = async length => until(() => all.every(p => p.game.stack.length === length &&
    p.game.stack.every((s, i) => s.id === ids[ids.length - length + i])), "all clients see the same remaining stack");
  await matchingStack(5);
  for (const p of all) assert.deepEqual(p.game.stack.map(s => ({ source: s.sourceId, owner: s.controllerSeat, name: s.identity.name })), expected);
  for (const [i, trigger] of expected.entries()) {
    const life = new Map(ap.game.players.map(p => [p.seat, p.life]));
    const tappedBefore = zone(nap, "battlefield").find(c => c.id === target.objectId).tapped === true;
    await progress(ap);
    await advance(p => p === ap && p.prompt.kind === "chooseAction" && p.game.stack.length === 4 - i,
      "resolve individual trigger " + ids[i]);
    await matchingStack(4 - i);
    for (const player of ap.game.players)
      assert.equal(player.life, life.get(player.seat) + Number(trigger.name === "Soul Warden" && trigger.owner === player.seat));
    assert.equal(zone(nap, "battlefield").find(c => c.id === target.objectId).tapped === true,
      tappedBefore || trigger.name === "Topplegeist");
  }
  console.log("PASS real APNAP, private per-seat ordering, direct post-sort targeting and LIFO resolution", {
    seatsAsked, targetPrompt, target: target.objectId, resolved: expected.map((t, i) => [ids[i], t.source, t.owner, t.name]),
  });
}
