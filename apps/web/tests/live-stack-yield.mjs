// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";

export async function checkSelectedStackYield(ctx) {
  const { seats, watch, button, zone } = ctx;
  const { advance, play, stays, setManual, arm } = controls(ctx);
  const isPriority = p => p.prompt.kind === "chooseAction";
  const actor = await advance(p => isPriority(p) && p.game.activeSeat === p.seat &&
    p.game.rawStep === "main1", "main phase with two copies of Pact");
  const name = "Pact of the Titan";
  await play(actor, name);
  await advance(p => p === actor && isPriority(p) && p.game.stack.length === 1, "respond to first Pact");
  const first = actor.game.stack[0].id;
  await play(actor, name);
  await advance(p => p === actor && isPriority(p) && p.game.stack.length === 2, "hold second Pact");
  assert.deepEqual(actor.game.stack.map(obj => obj.identity.name), [name, name]);
  assert.equal(actor.game.stack[1].id, first);
  assert.notEqual(actor.game.stack[0].id, first);
  await setManual(actor);
  // The covered edge is also an inspection target. The inspected instance supplies the yield ID.
  const card = actor.page.locator(`.stack [data-stack-id="${first}"]`);
  const point = await card.evaluate(el => {
    const r = el.getBoundingClientRect();
    for (let x = r.left + 1; x < r.right; x += 2) {
      const y = r.top + r.height / 2;
      if (document.elementFromPoint(x, y)?.closest("[data-stack-id]") === el) return { x, y };
    }
    throw Error("Earlier stack object has no exposed edge");
  });
  await actor.page.mouse.click(point.x, point.y);
  const before = actor.responses.length;
  await button(actor, "Yield until this resolves").click();
  await advance(p => p === actor && isPriority(p) && !p.game.stack.length, "selected older Pact left the stack", { yielding: actor });
  await stays(actor);
  assert(zone(actor, "battlefield").filter(c => c.identity?.name?.includes("Giant")).length >= 2,
    "both spells resolved before the selected older spell's stop");
  assert(actor.responses.slice(before).filter(r => r.responseId === "$pass").length >= 2, "multiple real priority passes");

  const settings = actor.page.getByText("Priority settings", { exact: true });
  await settings.click();
  await actor.page.getByLabel("Phase rail clicks set").selectOption("once");
  await settings.click();
  const stop = button(actor, "My turn · Beginning of combat stop");
  await stop.click();
  assert.equal(await stop.getAttribute("aria-pressed"), "true");
  await arm(actor, "t");
  await advance(p => p === actor && isPriority(p) && p.game.rawStep === "combatBegin", "one-time combat stop", { yielding: actor });
  await stays(actor);
  assert.equal(await stop.getAttribute("aria-pressed"), "false");
  assert.equal(await button(actor, "Cancel auto-pass").count(), 0);
  await settings.click();
  await actor.page.getByLabel("Phase rail clicks set").selectOption("permanent");
  await actor.page.getByLabel("Stop yielding for new stack objects").uncheck();
  await settings.click();
  await stop.click();
  await arm(actor, "t");
  const other = await advance(p => p !== actor && isPriority(p) && p.game.rawStep === "combatBegin",
    "explicitly release current permanent-stop prompt", { yielding: actor });
  await play(other, name);
  await advance(p => p === actor && isPriority(p) && p.game.rawStep === "combatBegin" && p.game.stack.length === 1,
    "permanent stop still protects a second priority in the same step", { yielding: actor });
  await stays(actor);
  assert.equal(await stop.getAttribute("aria-pressed"), "true");
  assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
  console.log("PASS real two identical spells, earlier stack ID, consumed one-time stop and explicit rearm at a permanent stop", first);
}

export async function checkManaPriority(ctx) {
  const { seats, watch, button, until } = ctx;
  const { advance, progress, play, stays } = controls(ctx);
  const ordinary = p => p.prompt.kind === "chooseAction";
  const actor = await advance(p => ordinary(p) && p.game.rawStep === "upkeep" && p.prompt.priorityActions === "none",
    "no available action before first land");
  const settings = actor.page.getByText("Priority settings", { exact: true });
  const mode = actor.page.getByLabel("Auto-pass mode");
  const ignoreMana = actor.page.getByLabel("Pass with only mana abilities");
  const hold = actor.page.getByRole("switch", { name: "Hold priority" });
  await settings.click();
  await mode.selectOption("conservative");
  await ignoreMana.uncheck();
  await settings.click();
  const emptyId = actor.prompt.promptId;
  await hold.click();
  await until(() => actor.responses.some(r => r.promptId === emptyId && r.responseId === "$pass"), "conservative passes when only pass is legal");
  const other = await advance(p => p !== actor && ordinary(p), "opponent's first response");
  await hold.click();
  await progress(other);
  await advance(p => p === actor && ordinary(p) && p.game.rawStep === "main1" && p.game.activeSeat === p.seat, "play a real Plains");
  await play(actor, "Plains");
  await advance(p => p === actor && ordinary(p) && p.prompt.priorityActions === "manaOnly", "native mana-only priority");
  assert(actor.prompt.options.some(o => o.manaAbility && o.cardId), "native Plains action classified as a mana ability");
  await hold.click();
  await stays(actor);
  await settings.click();
  await mode.selectOption("smart");
  await stays(actor);
  const manaId = actor.prompt.promptId;
  await ignoreMana.check();
  await until(() => actor.responses.some(r => r.promptId === manaId && r.responseId === "$pass"), "smart passes when mana-only is enabled");
  assert.equal(actor.responses.filter(r => r.promptId === manaId).length, 1);
  await mode.selectOption("manual");
  await settings.click();

  await advance(p => p !== actor && ordinary(p), "other seat holds while arming yield", { yielding: actor });
  await actor.page.keyboard.press("t");
  await button(actor, "Cancel auto-pass").waitFor();
  const gameId = actor.game.gameId;
  await actor.page.reload();
  await until(() => actor.welcome?.resumed && actor.game?.gameId === gameId, "reconnect the yielding seat");
  await actor.page.getByRole("switch", { name: "Hold priority", checked: false }).waitFor();
  assert.equal(await button(actor, "Cancel auto-pass").count(), 0);
  await progress(other);
  await advance(p => p === actor && ordinary(p), "first manually held priority after reconnect");
  await stays(actor);
  assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
  await actor.page.locator(".auto-pass summary").click();
  await actor.page.getByLabel("Target turn").selectOption("own");
  await actor.page.getByLabel("Target step").selectOption("main");
  await button(actor, "Until selected step").click();
  await advance(p => p === actor && ordinary(p) && p.game.rawStep === "main2", "first actual main phase after combat", { yielding: actor });
  await stays(actor);
  console.log("PASS real no-action conservative pass, conservative and disabled-mana retention, smart mana-only pass, reconnect drops yield and next own main is postcombat");
}
