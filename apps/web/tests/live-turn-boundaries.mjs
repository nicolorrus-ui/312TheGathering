// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

const priority = p => p.prompt.kind === "chooseAction";
const step = p => p.game.rawStep;

// Play through public room controls and wait for Forge to offer the cast.
async function castFromOpening(ctx, spell, mox, land) {
  const { advance, progress, play } = controls(ctx);
  for (let n = 0; n < 32; n++) {
    const p = await advance(p => priority(p) && step(p) === "main1" && p.game.activeSeat === p.seat, "precombat main for " + spell);
    const actions = p.prompt.options.flatMap(option => {
      const card = ctx.zone(p, "hand").find(c => c.id === option.cardId);
      return card && (option.kind === "cast" || option.kind === "playLand") ? [card.identity.name] : [];
    });
    const ready = actions.includes(spell) && ctx.zone(p, "battlefield").filter(c =>
      (c.identity.name === mox || c.identity.name === land) && !c.tapped).length >=
        (spell === "Necropotence" ? 3 : 2);
    if (ready) { await play(p, spell); return p; }
    const resource = [mox, land].find(name => actions.includes(name));
    if (resource) await play(p, resource); else await progress(p);
  }
  throw Error("Could not cast " + spell);
}

export async function checkExtraTurn(ctx) {
  const p = await castFromOpening(ctx, "Time Walk", "Mox Sapphire", "Island");
  const { advance, setManual, stays, arm } = controls(ctx);
  await advance(actor => actor === p && priority(p) && ctx.zone(p, "graveyard").some(c =>
    c.identity.name === "Time Walk") && !p.game.stack.length, "Time Walk resolved");
  const turn = p.game.turn;
  await setManual(p);
  await arm(p, "t");
  await advance(actor => actor === p && priority(p) && p.game.turn > turn, "first actual priority of extra turn", { yielding: p });
  assert.equal(p.game.activeSeat, p.seat);
  await stays(p);
  console.log("PASS Time Walk ended the previous authorization at the same player's extra turn", turn, p.game.turn, step(p));
}

export async function checkSkippedDraw(ctx) {
  const p = await castFromOpening(ctx, "Necropotence", "Mox Jet", "Swamp");
  const { advance, setManual, stays } = controls(ctx);
  await advance(actor => actor === p && priority(p) && p.game.activeSeat === p.seat && step(p) === "upkeep" &&
    ctx.zone(p, "battlefield").some(c => c.identity.name === "Necropotence"), "own upkeep under Necropotence");
  await setManual(p);
  const turn = p.game.turn;
  await p.page.locator(".auto-pass summary").click();
  await p.page.getByLabel("Target turn").selectOption("own");
  await p.page.getByLabel("Target step").selectOption("draw");
  await ctx.button(p, "Until selected step").click();
  await advance(actor => actor === p && priority(p) && step(p) !== "upkeep", "passed skipped draw step", { yielding: p });
  assert.equal(p.game.turn, turn);
  assert.equal(step(p), "main1");
  await stays(p);
  console.log("PASS skipped draw retains first actual main-phase priority", turn, p.game.stepId);
}

export async function checkDoubleStrike(ctx) {
  const p = await castFromOpening(ctx, "Fencing Ace", "Mox Pearl", "Plains");
  const { advance, setManual, stays, arm } = controls(ctx);
  await advance(actor => actor === p && priority(p) && p.game.activeSeat === p.seat && step(p) === "combatBegin" &&
    ctx.zone(p, "battlefield").some(c => c.identity.name === "Fencing Ace" && !c.summoningSick), "combat with a ready Fencing Ace");
  await setManual(p);
  await arm(p, "p");
  await advance(actor => actor === p && p.prompt.kind === "chooseAttackers" && p.prompt.combatSources.length > 0,
    "phase yield stops at mandatory attack declaration", { yielding: p });
  await ctx.button(p, "All Strike").waitFor();
  assert.equal(await ctx.button(p, "Cancel auto-pass").count(), 0);
  await ctx.button(p, "All Strike").click();
  await ctx.button(p, "Confirm").click();
  await advance(actor => actor === p && priority(p) && step(p) === "combatFirstStrikeDamage", "first strike damage priority");
  const phase = p.game.phaseId, first = p.game.stepId;
  await arm(p, "s");
  await advance(actor => actor === p && priority(p) && p.game.stepId !== first, "regular combat damage priority", { yielding: p });
  assert.equal(step(p), "combatDamage");
  assert.equal(p.game.phaseId, phase);
  await stays(p);
  console.log("PASS double strike damage steps", first, p.game.stepId, "in combat phase", phase);
}
