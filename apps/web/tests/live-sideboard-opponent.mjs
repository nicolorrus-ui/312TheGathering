// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

// Any opening seven contain a Chaff, an Academy, and at least three Sapphires.
export const commandChaffDeck = "4 Mox Sapphire\n2 Tolarian Academy\n2 Command the Chaff\n\nSideboard\n1 Platinum Angel\n1 Ornithopter\n1 Forest";

const chaff = "Command the Chaff", angel = "Platinum Angel";
const name = card => card.identity?.name;
const sideboard = peer => peer.game.zones.find(zone => zone.zone === "sideboard" && zone.ownerSeat === peer.seat);
const ownMain = p => p.prompt.kind === "chooseAction" && p.game.activeSeat === p.seat && p.game.rawStep === "main1" && !p.game.stack.length;

async function privateViews({ seats, watch }) {
  for (const p of seats) {
    assert.deepEqual(p.game.zones.filter(z => z.zone === "sideboard").map(z => z.ownerSeat), [p.seat]);
    assert.equal(await p.page.locator('button[data-motion-zone="sideboard"]').count(), 1);
    assert.equal(await p.page.locator('.opponent-info button[data-motion-zone="sideboard"]').count(), 0);
    assert(!(p.game.externalPlayables ?? []).some(entry => entry.zone === "sideboard"));
  }
  assert(!watch.game.zones.some(z => z.zone === "sideboard"));
  assert.equal(await watch.page.locator('button[data-motion-zone="sideboard"]').count(), 0);
}

export async function checkCommandChaff(ctx) {
  const { advance, play, progress } = controls(ctx);
  const actor = await advance(ownMain, "main phase for Command the Chaff");
  const opponent = ctx.seats.find(p => p !== actor);
  await ctx.until(() => ctx.watch.game?.gameId === actor.game.gameId && sideboard(opponent), "three distinct views");
  await privateViews(ctx);
  const ownIds = sideboard(actor).cards.map(c => c.id);
  const theirCards = sideboard(opponent).cards;
  assert.equal(theirCards.length, 3);
  assert(theirCards.every(c => !ownIds.includes(c.id)));

  while (ctx.zone(actor, "hand").some(c => name(c) === "Mox Sapphire")) {
    await play(actor, "Mox Sapphire");
    await advance(p => p === actor && ownMain(p), "resolve Sapphire");
  }
  await play(actor, "Tolarian Academy");
  await advance(p => p === actor && ownMain(p), "Academy on the battlefield");
  // A real land drop remains available, so it cannot be the reason Forest is read-only.
  const openingTurn = actor.game.turn;
  await progress(actor);
  await advance(p => p === actor && ownMain(p) && p.game.turn > openingTurn, "a new turn with an unused land drop");
  const secondAcademy = ctx.zone(actor, "hand").find(c => name(c) === "Tolarian Academy");
  assert(secondAcademy && actor.prompt.options.some(o => o.cardId === secondAcademy.id && o.kind === "playLand"));
  await play(actor, chaff);
  const chooser = await advance(p => p.prompt.kind === "chooseCards", "private choice from the targeted sideboard", {
    onOther: async p => {
      const q = p.prompt;
      if (q.kind !== "chooseBoardTargets") return false;
      assert.equal(p, actor);
      assert(q.targets.every(t => t.kind === "player" && t.seat === opponent.seat));
      await p.page.getByRole("button", { name: "Target " + opponent.name, exact: true }).click();
      return true;
    },
  });
  assert.equal(chooser, actor);
  const legal = actor.prompt.cards.filter(c => !c.readOnly);
  assert.deepEqual(actor.prompt.cards.map(c => c.name).sort(), theirCards.map(name).sort(), "the caster sees the whole opposing sideboard");
  assert.deepEqual(legal.map(c => c.id).sort(), theirCards.filter(c => name(c) !== "Forest").map(c => c.id).sort(),
    "Command can cast a spell but cannot play a land");
  const selected = legal.find(c => c.name === angel);
  assert(selected);
  await privateViews(ctx);
  const dialog = actor.page.locator(".decision");
  const forest = dialog.getByRole("button", { name: "Forest", exact: true });
  await forest.locator('[data-art-name="Forest"]').waitFor();
  assert(await forest.isDisabled(), "the land can be inspected but never chosen");
  for (const card of legal) await dialog.locator(`[data-choice-id="${card.id}"]`).waitFor();
  for (const other of [opponent, ctx.watch]) {
    assert.equal(await other.page.locator(".decision [data-choice-id]").count(), 0);
  }
  await dialog.locator(`[data-choice-id="${selected.id}"]`).click();
  await dialog.getByRole("button", { name: /^(Confirm|Continue)$/ }).click();
  const onStack = await advance(p => p.prompt.kind === "chooseAction" &&
    p.game.stack.some(card => name(card) === angel), "the opposing card is cast on the public stack", {
    onOther: p => { assert.notEqual(p.prompt.kind, "payManaCost", "Chaff waives the mana cost"); },
  });
  await ctx.until(() => [...ctx.seats, ctx.watch].every(p => p.game.stack.some(card =>
    name(card) === angel && card.controllerSeat === actor.seat)), "all three recipients see the public spell");
  await progress(onStack);
  await advance(p => p === actor && ownMain(p) && ctx.zone(p, "battlefield").some(card =>
    name(card) === angel && card.ownerSeat === opponent.seat && card.controllerSeat === actor.seat), "opposing card resolves under caster's control");
  await ctx.until(() => ctx.watch.game.zones.some(z => z.zone === "battlefield" && z.ownerSeat === actor.seat && z.cards.some(c => name(c) === angel)) &&
    sideboard(opponent).count === 2, "spectator sees the permanent and the owner's private zone updates");
  assert.deepEqual(sideboard(actor).cards.map(c => c.id), ownIds);
  assert.deepEqual(sideboard(opponent).cards.map(name).sort(), ["Forest", "Ornithopter"]);
  assert(ctx.zone(actor, "exile").some(c => name(c) === chaff));
  await privateViews(ctx);
  assert.equal(await actor.page.locator(".decision [data-choice-id]").count(), 0);
  console.log("PASS Command the Chaff privately offered the opposing spells, showed Forest read-only, and cast Platinum Angel under the correct controller");
}
