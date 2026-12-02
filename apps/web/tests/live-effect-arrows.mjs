// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { controls, firstMainSequence } from "./live-duel-efficiency.mjs";

// Each seat keeps its prompt while the other two browsers catch up. Compare
// the actual rendered paths with the independently received Forge snapshots.
async function expectArrows(ctx, expected) {
  const keys = expected.map(([source, kind, target, relation = "target"]) => [source, kind, target, relation].join(":")).sort();
  for (const p of [...ctx.seats, ctx.watch]) {
    await ctx.until(() => {
      const wire = p.game.stack.flatMap(s => {
        const edges = new Map();
        for (const [relation, entries] of [["affected", s.affected], ["target", s.targets]]) {
          for (const t of entries ?? []) edges.set([s.id, t.kind, t.seat ?? t.objectId].join(":"), relation);
        }
        return [...edges].map(([endpoint, relation]) => endpoint + ":" + relation);
      }).sort();
      return JSON.stringify(wire) === JSON.stringify(keys);
    }, p.name + " receives " + keys.join(", "));
    await p.page.waitForFunction(wanted => {
      const arrows = [...document.querySelectorAll(".effect-arrows g.effect-arrow")];
      const actual = arrows.map(a => [a.dataset.sourceId, a.dataset.targetKind, a.dataset.targetId, a.dataset.relation].join(":")).sort();
      return JSON.stringify(actual) === JSON.stringify(wanted) && arrows.every(a =>
        a.querySelector(".effect-arrow-line")?.getTotalLength() > 1 && a.querySelector(".effect-arrow-tip")?.getTotalLength() > 1);
    }, keys, { timeout: 7000 });
  }
}

async function capture(watch, name) {
  const directory = process.env.CLUB_TEST_SCREENSHOTS;
  if (!directory) return;
  await watch.page.mouse.move(1, 1);
  await watch.page.waitForFunction(() => {
    const faces = document.querySelectorAll(".stack [data-stack-id], .battlefield [data-card-id]");
    return faces.length > 0 && [...faces].every(c => c.querySelector("img")?.naturalWidth > 0);
  }, null, { timeout: 30000 });
  await mkdir(directory, { recursive: true });
  await watch.page.screenshot({ path: join(directory, name + ".png"), animations: "disabled" });
}

export const effectArrowDeck = "2 Mox Ruby\n1 Mountain\n1 Memnite\n1 Searing Blaze\n1 Lightning Bolt\n1 Pact of Negation";

export async function checkEffectArrows(ctx) {
  const { advance, play, progress } = controls(ctx);
  const { button, field, seats, zone } = ctx;
  const actor = await firstMainSequence(ctx, ["Mox Ruby", "Mox Ruby", "Mountain", "Memnite"]);
  const other = seats.find(p => p !== actor);
  const creature = zone(actor, "battlefield").find(c => c.identity.name === "Memnite").id;
  const choose = kind => p => p === actor && p.prompt.kind === kind;
  const top = (peer, name) => p => peer === p && p.prompt.kind === "chooseAction" && p.game.stack[0]?.identity.name === name;

  await play(actor, "Searing Blaze");
  await advance(choose("chooseBoardTargets"), "Blaze chooses a player");
  await button(actor, "Target " + actor.name).click();
  await button(actor, "Confirm").click();
  await advance(choose("chooseBoardTargets"), "Blaze chooses that player's creature");
  assert.equal(actor.prompt.targets.filter(t => !t.selected).length, 1);
  await field(actor).locator(`[data-card-id="${creature}"][data-choice-id]`).click();
  await advance(top(actor, "Searing Blaze"), "player and creature targeted by the same spell");
  const blaze = actor.game.stack[0].id;
  const blazeEdges = [[blaze, "card", creature], [blaze, "player", actor.seat]];
  await expectArrows(ctx, blazeEdges);

  await play(actor, "Lightning Bolt");
  await advance(choose("chooseBoardTargets"), "Bolt chooses the other player");
  await button(actor, "Target " + other.name).click();
  await button(actor, "Confirm").click();
  await advance(top(other, "Lightning Bolt"), "opponent may counter Bolt");
  const bolt = other.game.stack[0].id;
  const boltEdges = [...blazeEdges, [bolt, "player", other.seat]];
  await expectArrows(ctx, boltEdges);

  await play(other, "Pact of Negation");
  await advance(p => p === other && p.prompt.kind === "chooseFromSelection", "choose which spell to counter");
  const picker = other.page.locator(".decision");
  const boltChoice = other.prompt.choices.find(c => c.label.startsWith("Lightning Bolt"));
  assert(boltChoice, "Forge offers the targeted Lightning Bolt");
  await picker.getByRole("button", { name: boltChoice.label, exact: true }).click();
  await picker.getByRole("button", { name: "Confirm", exact: true }).click();
  const held = await advance(p => p.prompt.kind === "chooseAction" && p.game.stack[0]?.identity.name === "Pact of Negation",
    "counterspell points to the physical Bolt on the stack");
  await expectArrows(ctx, [...boltEdges, [held.game.stack[0].id, "spell", bolt]]);
  await capture(ctx.watch, "spells-and-counterspell");

  await progress(held);
  const remaining = await advance(p => p.prompt.kind === "chooseAction" && p.game.stack.length === 1 &&
    p.game.stack[0].id === blaze, "Pact resolved, Bolt countered, Blaze still live");
  await expectArrows(ctx, blazeEdges);
  assert.equal(remaining.game.players.find(p => p.seat === other.seat).life, 20);
  await progress(remaining);
  await advance(p => p.prompt.kind === "chooseAction" && !p.game.stack.length && zone(actor, "graveyard").some(c =>
    c.identity?.name === "Memnite"), "Blaze resolves and its last two arrows disappear");
  await expectArrows(ctx, []);
  assert.equal(actor.game.players.find(p => p.seat === actor.seat).life, 17);
  console.log("PASS public card, player and spell arrows followed every stack object through countering and resolution");
}

export const affectedArrowDeck = "2 Mox Pearl\n1 Ancient Tomb\n1 Memnite\n1 Ornithopter\n1 Mishra's Bauble\n1 Wrath of God";

export async function checkAffectedArrows(ctx) {
  const { advance, play, progress } = controls(ctx);
  const { button, seats, zone } = ctx;
  const baubleName = "Mishra's Bauble", sweepName = "Wrath of God";
  const actor = await firstMainSequence(ctx, ["Mox Pearl", "Mox Pearl", "Ancient Tomb", "Memnite", "Ornithopter", baubleName]);
  const other = seats.find(p => p !== actor);
  const board = () => zone(actor, "battlefield");
  const creatures = board().filter(c => c.creature).map(c => c.id);
  assert.equal(creatures.length, 2);
  const bauble = board().find(c => c.identity.name === baubleName);
  await ctx.field(actor).locator(`[data-card-id="${bauble.id}"]`).click();
  await advance(p => p === actor && p.prompt.kind === "chooseBoardTargets", "activate Bauble on the other player");
  await button(actor, "Target " + other.name).click();
  await button(actor, "Confirm").click();
  const pending = name => p => p.prompt.kind === "chooseAction" && p.game.stack[0]?.identity.name === name;
  const active = await advance(pending(baubleName), "sacrificed Bauble's ability is on the stack");
  assert(zone(actor, "graveyard").some(c => c.identity.name === baubleName));
  await expectArrows(ctx, [[active.game.stack[0].id, "player", other.seat]]);
  await progress(active);
  await advance(p => p === actor && p.prompt.kind === "chooseAction" && !p.game.stack.length, "Bauble resolved");
  await expectArrows(ctx, []);

  await play(actor, sweepName);
  const held = await advance(pending(sweepName), "Wrath affects both creatures and leaves the mana sources alone");
  const wrath = held.game.stack[0];
  assert.equal(wrath.targets?.length ?? 0, 0, "Wrath has no chosen targets");
  await expectArrows(ctx, creatures.map(id => [wrath.id, "card", id, "affected"]));
  await capture(ctx.watch, "wrath-of-god");
  await progress(held);
  await advance(p => p.prompt.kind === "chooseAction" && !p.game.stack.length &&
    board().every(c => !c.creature), "Wrath resolves");
  await expectArrows(ctx, []);
  assert.equal(zone(actor, "graveyard").filter(c => ["Memnite", "Ornithopter"].includes(c.identity.name)).length, 2);
  console.log("PASS activated ability from a departed source and untargeted Wrath arrows on public creatures");
}

export async function checkTriggeredArrow(ctx) {
  const { advance, play, progress } = controls(ctx);
  const actor = await firstMainSequence(ctx, ["Mountain", "Mox Ruby"]);
  const other = ctx.seats.find(p => p !== actor);
  const name = "Sparkmage Apprentice";
  await play(actor, name);
  const source = await advance(p => p.prompt.kind === "chooseAction" && p.game.stack[0]?.identity.name === name, "cast the creature");
  const creatureSpell = source.game.stack[0].id;
  await expectArrows(ctx, []);
  await progress(source);
  await advance(p => p === actor && p.prompt.kind === "chooseBoardTargets", "choose the ETB damage recipient");
  await ctx.button(actor, "Target " + other.name).click();
  await ctx.button(actor, "Confirm").click();
  const trigger = await advance(p => p.prompt.kind === "chooseAction" && p.game.stack[0]?.identity.name === name,
    "the creature's triggered ability is a new stack object");
  const effect = trigger.game.stack[0];
  assert.notEqual(effect.id, creatureSpell);
  assert(ctx.zone(actor, "battlefield").some(c => c.id === effect.sourceId));
  await expectArrows(ctx, [[effect.id, "player", other.seat]]);
  await progress(trigger);
  await advance(p => p.prompt.kind === "chooseAction" && !p.game.stack.length &&
    p.game.players.find(player => player.seat === other.seat).life === 19, "ETB damage has resolved");
  await expectArrows(ctx, []);
  console.log("PASS only the creature's targeted ETB trigger displays an arrow");
}
