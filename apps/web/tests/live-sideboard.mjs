// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

export const sideboardCases = {
  burningWish: "4 Mox Ruby\n1 Mountain\n2 Burning Wish\n\nSideboard\n2 Rite of Flame\n1 Forest\n1 Ornithopter",
  wish: "6 Mox Ruby\n3 Wish\n\nSideboard\n1 Forest\n1 Mind Stone\n1 Plains\n1 Ornithopter",
  companion: "6 Mox Ruby\n2 Mountain\n\nSideboard\n1 Jegantha, the Wellspring",
};
const ownMain = p => p.prompt.kind === "chooseAction" && p.game.rawStep === "main1" &&
  p.game.activeSeat === p.seat && p.game.stack.length === 0;
const board = p => p.game.zones.find(z => z.zone === "sideboard" && z.ownerSeat === p.seat);
const trigger = p => p.page.locator('.own-info button[data-motion-zone="sideboard"]');
const inspection = p => p.page.getByRole("region", { name: "Zone contents" });
const grants = p => (p.game.externalPlayables ?? []).filter(x => x.zone === "sideboard");
const nameOf = c => c.identity?.name;
const companion = "Jegantha, the Wellspring";

async function inspect(p, expectedCount) {
  await trigger(p).click();
  const viewer = inspection(p);
  await viewer.getByRole("heading", { name: "Sideboard", exact: true }).waitFor();
  assert.equal(board(p).count, expectedCount);
  assert.equal(await viewer.locator("button[data-card-id]").count(), expectedCount);
  return viewer;
}

async function browse(ctx, actor, count) {
  for (const p of ctx.seats) {
    await ctx.until(() => p.game?.zones.some(z => z.zone === "sideboard"), p.name + " receives own sideboard");
    assert.deepEqual(p.game.zones.filter(z => z.zone === "sideboard").map(z => z.ownerSeat), [p.seat]);
    assert(board(p).cards.every(c => c.visible && c.identity?.name));
    assert.equal(await p.page.locator('button[data-motion-zone="sideboard"]').count(), 1);
    const before = p.responses.length;
    const viewer = await inspect(p, count);
    assert.equal(await viewer.locator('[data-actionable="true"]').count(), 0);
    if (count) {
      await viewer.locator("button[data-card-id]").first().hover();
      await p.page.locator(".card-hover-preview").waitFor();
    } else {
      await viewer.getByText("Sideboard is empty.", { exact: true }).waitFor();
    }
    await viewer.getByRole("button", { name: "Close" }).click();
    assert.equal(p.responses.length, before, "browsing must never submit a game action");
    assert.deepEqual(grants(p), []);
  }
  assert(ctx.seats.some(p => p !== actor && p.game.activeSeat !== p.seat), "the off-turn player inspected their sideboard");
  await ctx.until(() => ctx.watch.game?.gameId === actor.game.gameId, "spectator connected");
  assert(!ctx.watch.game.zones.some(z => z.zone === "sideboard"));
  assert.equal(await ctx.watch.page.locator('button[data-motion-zone="sideboard"]').count(), 0);
}

async function deployRubies(ctx, actor) {
  const { advance, play } = controls(ctx);
  while (ctx.zone(actor, "hand").some(c => nameOf(c) === "Mox Ruby")) {
    await play(actor, "Mox Ruby");
    await advance(p => p === actor && ownMain(p), "resolve Mox Ruby");
  }
}

async function chooseCard(p, card) {
  const dialog = p.page.locator(".decision");
  await dialog.locator(`[data-choice-id="${card.id}"]`).click();
  await dialog.getByRole("button", { name: /^(Confirm|Continue)$/ }).click();
}

export async function checkBurningWish(ctx) {
  const { advance, play } = controls(ctx);
  const actor = await advance(ownMain, "Burning Wish main phase");
  await browse(ctx, actor, 4);
  await deployRubies(ctx, actor);
  await play(actor, "Burning Wish");
  await advance(p => p === actor && p.prompt.kind === "chooseCards", "Burning Wish selects a sorcery");
  const choice = actor.prompt;
  const legal = choice.cards.filter(c => !c.readOnly);
  assert.deepEqual(legal.map(c => c.name), ["Rite of Flame", "Rite of Flame"]);
  const initial = board(actor).cards.map(c => c.id);
  assert(legal.every(c => initial.includes(c.id)));
  const picker = actor.page.locator(".decision");
  assert.equal(await picker.locator(".choice-card:enabled").count(), 2);
  assert.equal(await picker.getByRole("button", { name: /Forest|Ornithopter/ }).and(picker.locator(":enabled")).count(), 0);
  for (const p of [...ctx.seats, ctx.watch].filter(p => p !== actor)) {
    assert.equal(await p.page.locator(".decision [data-choice-id]").count(), 0);
  }
  await chooseCard(actor, legal[1]);
  await advance(p => p === actor && ownMain(p), "selected sorcery enters hand");
  assert.equal(board(actor).count, 3);
  assert(board(actor).cards.some(c => c.id === legal[0].id) && !board(actor).cards.some(c => c.id === legal[1].id));
  assert(ctx.zone(actor, "hand").some(c => nameOf(c) === "Rite of Flame"));
  assert(ctx.zone(actor, "exile").some(c => nameOf(c) === "Burning Wish"));
  const opponent = ctx.seats.find(p => p !== actor);
  assert.equal(board(opponent).count, 4);
  const knownHand = p => p.game.zones.find(z => z.zone === "hand" && z.ownerSeat === actor.seat).cards;
  await ctx.until(() => knownHand(opponent).some(c => nameOf(c) === "Rite of Flame"), "opponent sees the revealed sorcery");
  assert.deepEqual(knownHand(opponent).filter(c => c.visible).map(nameOf), ["Rite of Flame"]);
  for (const peer of [opponent, ctx.watch]) {
    assert(!peer.game.cardMoves?.some(m => m.from.zone === "sideboard" && m.from.objectId));
  }
  await play(actor, "Rite of Flame");
  await advance(p => p === actor && ownMain(p), "cast the revealed sorcery from hand");
  assert(ctx.zone(actor, "graveyard").some(c => nameOf(c) === "Rite of Flame"));
  await play(actor, "Burning Wish");
  await advance(p => p === actor && p.prompt.kind === "chooseCards", "the second Burning Wish may choose no card");
  assert.equal(actor.prompt.minCardSelections, 0);
  assert.deepEqual(actor.prompt.cards.filter(c => !c.readOnly).map(c => c.id), [legal[0].id]);
  await actor.page.locator(".decision").getByRole("button", { name: /^(Confirm|Continue)$/ }).click();
  await advance(p => p === actor && ownMain(p), "declined the optional Wish");
  assert.equal(board(actor).count, 3);
  assert.equal(ctx.zone(actor, "exile").filter(c => nameOf(c) === "Burning Wish").length, 2);
  console.log("PASS Burning Wish picked one legal duplicate, revealed and cast it, and declined the next optional selection");
}

export async function checkWish(ctx) {
  const { advance, play, progress } = controls(ctx);
  const actor = await advance(ownMain, "Wish main phase");
  await browse(ctx, actor, 4);
  const other = ctx.seats.find(p => p !== actor);
  for (const [index, name] of ["Forest", "Mind Stone", undefined].entries()) {
    await deployRubies(ctx, actor);
    await play(actor, "Wish");
    await advance(p => p === actor && ownMain(p) && grants(p).length, "Wish grants play from the sideboard");
    const remaining = 4 - index;
    assert.equal(board(actor).count, remaining);
    assert(grants(actor).every(g => g.permissionSeat === actor.seat));
    assert.deepEqual(grants(other), []);
    assert.deepEqual(grants(ctx.watch), []);
    assert(!ctx.watch.game.zones.some(z => z.zone === "sideboard"));
    const turn = actor.game.turn;
    if (!name) {
      await progress(actor);
      await advance(p => p.game.turn > turn && p.prompt.kind === "chooseAction", "unused Wish permission expires");
      await ctx.until(() => grants(actor).length === 0, "next turn has no sideboard grant");
      assert.equal(board(actor).count, remaining);
      break;
    }
    const grant = grants(actor).find(g => nameOf(g.card) === name);
    const operation = name === "Forest" ? "playLand" : "cast";
    assert(grant?.operations.includes(operation));
    const cast = actor.prompt.options.find(o => o.cardId === grant.objectId && o.kind === operation);
    assert(cast, name + " is legal at this priority");
    const promptId = actor.prompt.promptId;
    const beforeTap = ctx.zone(actor, "battlefield").filter(c => c.tapped).map(c => c.id).sort();
    const viewer = await inspect(actor, remaining);
    const card = viewer.getByRole("button", { name, exact: true });
    assert.equal(await card.getAttribute("data-actionable"), "true");
    await card.click();
    await ctx.until(() => actor.responses.some(r => r.responseId === cast.responseId && r.promptId === promptId), "sideboard card dispatched its legal action");
    if (operation === "cast") {
      await advance(p => p === actor && p.prompt.kind === "payManaCost", "outside spell requires normal mana payment");
      const pending = actor.game.pendingCast;
      assert.equal(pending.from.zone, "sideboard");
      assert.equal(pending.from.objectId, grant.objectId);
      for (const peer of [other, ctx.watch]) {
        await ctx.until(() => peer.game.pendingCast?.id === pending.id, "announced sideboard spell visible");
        assert.equal(peer.game.pendingCast.from.objectId, undefined);
        assert.equal(peer.game.pendingCast.sourceId, undefined);
        assert(!peer.game.zones.some(z => z.zone === "sideboard" && z.ownerSeat === actor.seat));
        assert.equal(await peer.page.locator(".stack [data-pending]").getAttribute("aria-label"), name);
      }
      await ctx.button(actor, "Auto Pay").click();
      await advance(p => p === actor && p.prompt.kind === "payManaCost", "staged outside payment");
      await ctx.button(actor, "Undo").click();
      await advance(p => p === actor && p.prompt.kind === "payManaCost", "undid staged payment");
      await ctx.button(actor, "Cancel").click();
      await advance(p => p === actor && ownMain(p), "cancel outside cast back to sideboard");
      assert.equal(actor.game.pendingCast, undefined);
      assert.equal(board(actor).count, remaining);
      assert.deepEqual(ctx.zone(actor, "battlefield").filter(c => c.tapped).map(c => c.id).sort(), beforeTap);
      assert(grants(actor).some(g => nameOf(g.card) === name), "cancellation preserves the unused Wish");
      const retry = await inspect(actor, remaining);
      await retry.getByRole("button", { name, exact: true }).click();
      await advance(p => p === actor && p.prompt.kind === "payManaCost", "retry the outside spell");
      await ctx.button(actor, "Auto Pay").click();
      await advance(p => p === actor && p.prompt.kind === "payManaCost", "confirm the pending payment");
      await ctx.button(actor, "Confirm payment").click();
      const priority = await advance(p => p.prompt.kind === "chooseAction" && p.game.stack.some(s => s.identity?.name === name), "outside spell uses the stack");
      assert.equal(priority.game.stack.filter(s => s.identity?.name === name).length, 1);
      await ctx.until(() => ctx.zone(actor, "battlefield").filter(c => c.tapped).length === beforeTap.length + 2, "the artifact cost two mana");
      await progress(priority);
    }
    await advance(p => p === actor && ownMain(p) && ctx.zone(p, "battlefield").some(c => nameOf(c) === name), name + " entered play");
    assert.equal(board(actor).count, remaining - 1);
    assert.equal(board(other).count, 4);
    assert.deepEqual(grants(actor), [], "one Wish authorizes one card");
    const readOnly = await inspect(actor, remaining - 1);
    assert.equal(await readOnly.locator('[data-actionable="true"]').count(), 0);
    await readOnly.getByRole("button", { name: "Close" }).click();
    await progress(actor);
    await advance(p => p === actor && ownMain(p) && p.game.turn > turn, "next own turn");
  }
  console.log("PASS Wish played a land, cast and paid for an artifact, and expired unused on a later turn");
}

export async function checkCompanion(ctx) {
  const { advance, play, progress } = controls(ctx);
  const actor = await advance(ownMain, "main phase after companion declaration", { onOther: async p => {
    const card = p.prompt.cards?.find(c => c.name === companion && !c.readOnly);
    if (p.prompt.kind !== "chooseCards" || !card) return false;
    await chooseCard(p, card);
    return true;
  } });
  await browse(ctx, actor, 0);
  await deployRubies(ctx, actor);
  const card = ctx.zone(actor, "command").find(c => nameOf(c) === companion);
  assert(card, "declared companion is publicly in the command zone");
  const option = actor.prompt.options.find(o => o.cardId === card.id && o.kind === "activateAbility");
  assert(option, "Forge offers the companion special action");
  const projected = actor.page.locator(`.own-hand [data-arc-group="external"] button[data-card-id="${card.id}"]`);
  await projected.waitFor();
  assert.equal(await projected.getAttribute("data-actionable"), "true");
  await actor.page.locator('.own-info button[data-motion-zone="command"]').click();
  await inspection(actor).getByRole("button", { name: companion, exact: true }).click();
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "hand").some(c => nameOf(c) === companion), "pay three to put companion in hand");
  assert.equal(ctx.zone(actor, "battlefield").filter(c => c.tapped).length, 3);
  assert.equal(board(actor).count, 0);
  assert(!ctx.zone(actor, "command").some(c => nameOf(c) === companion));
  const turn = actor.game.turn;
  await progress(actor);
  await advance(p => p === actor && ownMain(p) && p.game.turn > turn, "untap to cast the companion");
  await deployRubies(ctx, actor);
  await play(actor, companion);
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "battlefield").some(c => nameOf(c) === companion), "cast and resolve the companion");
  console.log("PASS declared companion paid three into hand and was cast on the following turn");
}
