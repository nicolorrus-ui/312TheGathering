// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

const ownMain = (p) => p.prompt.kind === "chooseAction" && p.game.rawStep === "main1" &&
  p.game.activeSeat === p.seat && !p.game.stack.length;

async function setup(ctx, names) {
  const { advance, play } = controls(ctx);
  const actor = await advance(ownMain, "first main phase");
  for (const name of names) {
    await play(actor, name);
    await advance(p => p === actor && ownMain(p), name + " resolved");
  }
  return actor;
}

async function chooseTarget(ctx, actor, name, targetZones, modal) {
  const { advance } = controls(ctx);
  await advance(p => p === actor && p.prompt.kind === "chooseBoardTargets", "choose target for " + name);
  const q = actor.prompt;
  const targets = q.targets.filter(t => t.kind === "card");
  const zones = new Set(targets.map(t => actor.game.zones.find(z => z.cards.some(c => c.id === t.objectId))?.zone));
  assert.deepEqual(zones, new Set(targetZones));
  const target = targets.find(t => t.name === name);
  assert.ok(target, JSON.stringify(targets));
  const dialog = actor.page.locator(".decision");
  if (modal) {
    await dialog.waitFor();
    assert.equal(await actor.page.getByRole("region", { name: "Zone contents" }).count(), 0);
    assert.equal(await dialog.locator("[data-choice-id]").count(), q.targets.filter(t => !t.selected).length);
    await dialog.locator(`[data-choice-id="${target.responseId}"]`).click();
    await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  } else {
    await actor.page.getByRole("status", { name: "Battlefield choice" }).waitFor();
    assert.equal(await dialog.count(), 0);
    const confirm = ctx.button(actor, "Confirm");
    const requiresConfirm = await confirm.count() > 0;
    await actor.page.locator(`.battlefield button[data-card-id="${target.objectId}"][data-choice-id]`).click();
    if (requiresConfirm) await confirm.click();
  }
  await ctx.until(() => actor.responses.some(r => r.promptId === q.promptId), "Forge target response");
  assert.deepEqual(actor.responses.find(r => r.promptId === q.promptId).targetIds, [target.responseId]);
  for (const other of [...ctx.seats, ctx.watch].filter(p => p !== actor)) {
    assert.ok(other.choiceHistory.every(otherPrompt => otherPrompt.promptId !== q.promptId));
    assert.equal(await other.page.locator(".decision").count(), 0);
  }
  const hiddenHand = actor.game.zones.find(z => z.zone === "hand" && z.ownerSeat !== actor.seat);
  assert.ok(hiddenHand.count > 0 && hiddenHand.cards.every(c => !c.visible && !c.identity && !c.oracle));
  return q;
}

export async function checkZoneTargets(ctx) {
  const { advance, play } = controls(ctx);
  const actor = await setup(ctx, ["Mox Pearl", "Plains", "Mox Emerald", "Memnite"]);
  await play(actor, "Swords to Plowshares");
  await chooseTarget(ctx, actor, "Memnite", ["battlefield"], false);
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "exile").some(c => c.identity?.name === "Memnite"),
    "Swords exiled the creature");
  await play(actor, "Pull from Eternity");
  const single = await chooseTarget(ctx, actor, "Memnite", ["exile"], true);
  assert.equal(single.targets.length, 1);
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "graveyard").some(c => c.identity?.name === "Memnite"),
    "Pull from Eternity returned the selected exile card to the graveyard");
  await play(actor, "Reclaim");
  await chooseTarget(ctx, actor, "Memnite", ["graveyard"], true);
  await advance(p => p === actor && ownMain(p) && !ctx.zone(p, "graveyard").some(c => c.identity?.name === "Memnite"),
    "Reclaim moved the selected graveyard card to the library");
  const library = actor.game.zones.find(z => z.ownerSeat === actor.seat && z.zone === "library");
  assert.equal(library.count, 1);
  console.log("PASS real battlefield target, singleton exile target dialog, and graveyard target dialog");
}

export async function checkMixedZoneTargets(ctx) {
  const { advance, play } = controls(ctx);
  const actor = await setup(ctx, ["Mox Jet", "Mox Jet", "Mox Jet", "Mox Ruby", "Memnite"]);
  await play(actor, "Lightning Bolt");
  await chooseTarget(ctx, actor, "Memnite", ["battlefield"], false);
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "graveyard").some(c => c.identity?.name === "Memnite"),
    "the creature went to the graveyard");
  await play(actor, "Kami of Mourning");
  await chooseTarget(ctx, actor, "Memnite", ["battlefield", "graveyard"], true);
  await advance(p => p === actor && ownMain(p), "Kami of Mourning's trigger resolved");
  console.log("PASS real mixed battlefield and graveyard target dialog");
}

export async function checkForcedGraveyardTarget(ctx) {
  const { advance, play } = controls(ctx);
  const actor = await setup(ctx, ["Island", "Mox Sapphire", "Mox Sapphire", "Mox Sapphire", "Pact of the Titan"]);
  await play(actor, "Archaeomancer");
  const mandatory = await chooseTarget(ctx, actor, "Pact of the Titan", ["graveyard"], true);
  assert.equal(mandatory.targets.length, 1);
  assert.equal(mandatory.minSelections, 1);
  assert.ok(!mandatory.cancellable);
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "hand").some(c => c.identity?.name === "Pact of the Titan"),
    "Archaeomancer returned its mandatory singleton target to hand");
  console.log("PASS mandatory singleton Archaeomancer graveyard trigger waited for the player");
}

export async function checkGraveyardCardChoice(ctx) {
  const { advance } = controls(ctx);
  const actor = await setup(ctx, ["Island", "Relic of Progenitus", "Pact of the Titan"]);
  const relic = "Relic of Progenitus";
  const source = ctx.zone(actor, "battlefield").find(c => c.identity?.name === relic);
  await ctx.field(actor).locator(`button[data-card-id="${source.id}"]`).click();
  const menu = actor.page.locator(".ability-menu");
  await ctx.until(async () => actor.prompt.kind === "chooseBoardTargets" || await menu.isVisible(), "choose Relic's tap ability");
  if (await menu.isVisible()) await menu.getByRole("button", { name: /target player exiles/i }).click();
  await advance(p => p === actor && p.prompt.kind === "chooseBoardTargets", "Relic targets a player");
  await ctx.button(actor, "Target " + actor.name).click();
  await ctx.button(actor, "Confirm").click();
  await advance(p => p === actor && ["chooseBoardTargets", "chooseCards"].includes(p.prompt.kind), "choose a graveyard card as Relic resolves");
  const q = actor.prompt;
  const pact = ctx.zone(actor, "graveyard").find(c => c.identity?.name === "Pact of the Titan");
  assert.ok(pact, "Pact is still in the graveyard while the player chooses");
  const ids = q.kind === "chooseCards" ? q.cards.map(c => c.id) : q.targets.map(t => t.objectId);
  assert.deepEqual(ids, [pact.id]);
  const dialog = actor.page.locator(".decision");
  await dialog.getByRole("button", { name: /Pact of the Titan/ }).click();
  await dialog.getByRole("button", { name: /^(Confirm|Continue)$/ }).click();
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "exile").some(c => c.identity?.name === "Pact of the Titan"),
    "Relic exiled the chosen card");
  console.log("PASS mandatory singleton non-targeted Relic graveyard choice waited for the player");
}
