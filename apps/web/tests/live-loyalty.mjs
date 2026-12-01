// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

const walker = "Nissa, Voice of Zendikar";
const manaRock = "Mox Emerald";
const damageSpell = "Lava Dart";
const ownMain = p => p.prompt.kind === "chooseAction" && p.game.rawStep === "main1" &&
  p.game.activeSeat === p.seat && p.game.stack.length === 0;

export async function checkLoyalty(ctx) {
  const { seats, watch, until, zone } = ctx;
  const { advance, play, progress } = controls(ctx);
  async function resolveCard(p, name) {
    await play(p, name);
    await advance(peer => peer === p && ownMain(p), "resolve " + name);
  }
  async function playResources(p) {
    while (zone(p, "hand").some(c => c.identity?.name === manaRock)) await resolveCard(p, manaRock);
    if (zone(p, "hand").some(c => c.identity?.name === "Mountain")) await resolveCard(p, "Mountain");
  }

  const first = await advance(ownMain, "first player develops their battlefield");
  await playResources(first);
  await progress(first);
  const actor = await advance(p => ownMain(p) && p !== first, "second player draws their eighth card");
  // Any eight cards from this nine-card deck include two Emeralds, a Mountain and Nissa.
  await playResources(actor);
  await resolveCard(actor, walker);
  const nissa = zone(actor, "battlefield").find(c => c.identity?.name === walker);
  assert(nissa, "Nissa entered the battlefield");
  const permanent = peer => peer.game.zones.find(z => z.zone === "battlefield" && z.ownerSeat === actor.seat)
    .cards.find(c => c.id === nissa.id);
  const face = peer => peer.page.locator(`.battlefield button[data-card-id="${nissa.id}"]`);

  async function verifyLoyalty(value) {
    for (const peer of [...seats, watch]) {
      await until(() => permanent(peer)?.counters?.find(c => c.name.toUpperCase() === "LOYALTY")?.value === value,
        `${peer.name} receives ${value} loyalty`);
      if (process.env.CLUB_TEST_TRACE) console.log(peer.name, nissa.id, "Forge loyalty", value);
      const badge = face(peer).locator(`[data-loyalty="${value}"]`);
      await badge.waitFor();
      assert.equal((await badge.innerText()).trim(), String(value));
      assert.match(await face(peer).getAttribute("aria-description") ?? "", new RegExp(`Loyalty ${value}\\b`));
    }
  }

  async function loyaltyAbility(label, value) {
    await face(actor).click();
    await actor.page.locator(".ability-menu").getByRole("button", { name: label }).click();
    const priority = await advance(p => p.prompt.kind === "chooseAction" && p.game.stack[0]?.sourceId === nissa.id,
      "the loyalty cost is paid while the ability is still on the stack");
    await verifyLoyalty(value);
    await progress(priority);
    await advance(p => p === actor && ownMain(p), "resolve Nissa's ability");
  }

  await verifyLoyalty(3);
  await loyaltyAbility(/create a 0\/1 green plant/i, 4);
  // Keep the active table compact for the next activation and both damage-target clicks.
  await actor.page.setViewportSize({ width: 1024, height: 720 });
  await verifyLoyalty(4);
  const plant = zone(actor, "battlefield").find(c => c.identity?.name === "Plant");
  assert(plant, "the +1 ability made a Plant");
  for (const peer of [...seats, watch]) {
    assert.equal(await peer.page.locator(`.battlefield [data-card-id="${plant.id}"] [data-loyalty]`).count(), 0);
    const tappedCenters = await peer.page.locator(".field-piece > .card-slot.tapped .table-card").evaluateAll(cards =>
      cards.map(card => {
        const slot = card.closest(".field-piece").getBoundingClientRect();
        const face = card.getBoundingClientRect();
        return Math.abs((face.left + face.right - slot.left - slot.right) / 2);
      }));
    assert(tappedCenters.length >= 3 && tappedCenters.every(distance => distance <= 1),
      `tapped mana sources rotate around their battlefield positions for ${peer.name}`);
    await until(async () => peer.page.evaluate(() => {
      const root = document.scrollingElement;
      return root.scrollWidth <= innerWidth + 1 && root.scrollHeight <= innerHeight + 1 &&
        [...document.querySelectorAll(".battlefield, .battlefield .field-row")].every(n =>
          n.scrollWidth <= n.clientWidth + 1 && n.scrollHeight <= n.clientHeight + 1);
    }), "the page and both populated battlefields fit " + peer.name, 5000);
  }
  const turn = actor.game.turn;
  await progress(actor);
  await advance(p => p === actor && ownMain(p) && p.game.turn > turn, "Nissa's next legal loyalty activation");
  await resolveCard(actor, "Mountain");
  await loyaltyAbility(/put a \+1\/\+1 counter on each creature/i, 2);
  assert(zone(actor, "battlefield").find(c => c.id === plant.id)?.counters?.some(c => c.value === 1));

  for (const remaining of [1, 0]) {
    await play(actor, damageSpell);
    await advance(p => p === actor && p.prompt.kind === "chooseBoardTargets", "choose the battlefield planeswalker");
    const target = actor.prompt.targets.find(t => t.objectId === nissa.id);
    assert(target, "the planeswalker is a legal target");
    const id = actor.prompt.promptId;
    await actor.page.getByRole("status", { name: "Battlefield choice" }).waitFor();
    const confirm = ctx.button(actor, "Confirm");
    const needsConfirmation = await confirm.count() > 0;
    await face(actor).click();
    if (needsConfirmation) await confirm.click();
    await until(() => actor.responses.some(r => r.promptId === id), "direct click submitted the planeswalker");
    assert.deepEqual(actor.responses.find(r => r.promptId === id).targetIds, [target.responseId]);
    await advance(p => p === actor && ownMain(p), "resolve one damage to Nissa");
    if (remaining) await verifyLoyalty(remaining);
  }
  for (const peer of [...seats, watch]) {
    await until(() => peer.game.zones.find(z => z.zone === "graveyard" && z.ownerSeat === actor.seat)
      .cards.some(c => c.identity?.name === walker), "lethal damage sends Nissa to the graveyard");
    assert(!permanent(peer));
    await face(peer).waitFor({ state: "detached" });
    assert.equal(await peer.page.locator(".battlefield [data-loyalty]").count(), 0);
  }
  console.log("PASS Nissa loyalty 3 → 4 → 2 → 1 → graveyard for both players and spectator, with clickable, scroll-free boards");
}
