// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls } from "./live-duel-efficiency.mjs";
import { legacyDefaults, oldProfile } from "./priority-stop-migration.mjs";

export function legacyPriorityProfiles(url) {
  return [oldProfile(url, legacyDefaults), oldProfile(url, ["other:main2"])];
}

export async function checkLegacyPriority(ctx) {
  const { seats: [returning, custom], button, until } = ctx;
  const { advance, progress, setManual, stays, arm } = controls(ctx);
  const at = (p, step) => p.prompt?.pending && p.prompt.kind === "chooseAction" && p.game.rawStep === step;
  const passed = (p, id) => p.responses.some(r => r.promptId === id && r.responseId === "$pass");
  function assertPasses(turn, steps) {
    const history = returning.priorityHistory.filter(q => q.turn === turn);
    for (const step of steps) {
      const windows = history.filter(q => q.step === step);
      assert(windows.length && windows.every(q => passed(returning, q.id)), "expected automatic passes at " + step);
    }
    console.log("Turn", turn, "automatic passes", history.filter(q => steps.includes(q.step)).map(q => [q.step, q.id]));
  }

  const toss = await advance(p => p.prompt.kind === "chooseBoolean", "who plays first");
  await button(toss, toss === returning ? "Play" : "Draw").click();
  await advance(p => p === returning && at(p, "upkeep"), "first upkeep of the returning player");
  assert.equal(returning.game.activeSeat, returning.seat);
  assert.equal(await returning.page.locator('.phase-stop[aria-pressed="true"]').count(), 0);
  assert.equal(await custom.page.locator('.phase-stop[aria-pressed="true"]').count(), 1);
  assert.equal(await button(custom, "Opponent's turn · Second main stop").getAttribute("aria-pressed"), "true");

  const firstTurn = returning.game.turn, upkeep = returning.prompt.promptId;
  assert.equal(returning.prompt.priorityActions, "none");
  await returning.page.getByRole("switch", { name: "Hold priority", checked: true }).click();
  await until(() => passed(returning, upkeep), "turning Hold off passes an empty upkeep");
  await advance(p => p === custom && at(p, "upkeep"), "opponent gets upkeep priority");
  await setManual(custom);
  await arm(custom, "t");
  await advance(p => p === returning && at(p, "main1"), "Smart retains the land play", { yielding: custom });
  assert(returning.prompt.options.some(o => o.kind === "playLand"));
  await stays(returning);
  assert.match(await returning.page.locator(".waiting").innerText(), /play a land/i);
  await returning.page.locator(".auto-pass summary").click();
  await button(returning, "Until end of turn").click();

  // Both seats have authorized the whole turn. Neither test driver clicks through combat.
  await until(() => at(custom, "main2"), "customized browser stops at opponent's second main");
  await stays(custom);
  const customReason = await custom.page.locator(".waiting").innerText();
  assert.match(customReason, /Phase stop.*Opponent.s turn.*Second main/i);
  console.log("Retained customized stop", custom.prompt.promptId, customReason);
  await progress(custom);
  await advance(p => p === returning && at(p, "upkeep") && p.game.turn === firstTurn + 1,
    "returning player's T reaches the first priority of the next turn", { yielding: returning });
  await stays(returning);
  assert.match(await returning.page.locator(".waiting").innerText(), /Turn ended/i);
  assertPasses(firstTurn, ["main1", "combatBegin", "combatDeclareAttackers", "combatEnd", "main2", "endOfTurn"]);
  await progress(returning);

  // After acknowledging the boundary, ordinary Smart passing also crosses multiple empty steps.
  await advance(p => p === custom && at(p, "main2"), "opponent's second main under ordinary Smart passing",
    { yielding: returning });
  assertPasses(firstTurn + 1, ["draw", "main1", "combatBegin", "combatEnd"]);
}
