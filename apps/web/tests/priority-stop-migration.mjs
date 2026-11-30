// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";

// Older releases saved both sides of these steps as soon as a player entered a duel.
const legacySteps = ["upkeep", "main1", "combatBegin", "combatDeclareAttackers", "combatDeclareBlockers",
  "combatFirstStrikeDamage", "combatDamage", "combatEnd", "main2", "endOfTurn"];
export const legacyDefaults = legacySteps.flatMap(step => ["own:" + step, "other:" + step]);
const legacyKey = "hexproof-club.priority.v1";

export function oldProfile(url, stops) {
  return { cookies: [], origins: [{ origin: new URL(url).origin,
    localStorage: [{ name: legacyKey, value: JSON.stringify(stops) }] }] };
}

async function checkRail(page, expected) {
  const selected = await page.locator('.phase-stop[aria-pressed="true"]').evaluateAll(elements =>
    elements.map(el => el.dataset.side + ":" + el.closest("li").dataset.phase));
  assert.deepEqual(selected.sort(), [...expected].sort());
}

async function checkInitialStopPublication(player, expected) {
  await player.checkHold(true);
  const wireStops = expected.map(stop => stop.replace(/:endOfTurn$/, ":end")).sort();
  for (const preference of player.preferences) assert.deepEqual([...preference.stops].sort(), wireStops);
}

async function reloadPlayer(player) {
  player.preferences.length = 0;
  await player.page.reload();
  await player.page.getByRole("region", { name: "Duel table" }).waitFor();
}

export async function checkStopMigration(duel, url) {
  const player = await duel(false, oldProfile(url, [...legacyDefaults].reverse()));
  const settings = player.page.locator(".priority-settings summary");
  const draw = player.button("My turn · Draw stop");
  await checkInitialStopPublication(player, []);
  await checkRail(player.page, []);
  await settings.getByText("Old phase stops cleared").waitFor();
  await draw.click();
  await reloadPlayer(player);
  await checkInitialStopPublication(player, ["own:draw"]);
  await settings.click();
  await player.button("Restore previous phase stops").click();
  await checkRail(player.page, [...legacyDefaults, "own:draw"]);
  await settings.click();
  await draw.click();
  await reloadPlayer(player);
  // The player deliberately recreated the exact v1 mask. It is now an explicit selection.
  await checkInitialStopPublication(player, legacyDefaults);
  await checkRail(player.page, legacyDefaults);
  await player.close();

  const keep = await duel(false, oldProfile(url, legacyDefaults));
  const keepSettings = keep.page.locator(".priority-settings summary");
  await keep.button("My turn · Draw stop").click();
  await keepSettings.click();
  await keep.button("Keep current stops").click();
  await reloadPlayer(keep);
  await checkInitialStopPublication(keep, ["own:draw"]);
  assert.equal(await keepSettings.getByText("Old phase stops cleared").count(), 0);
  await keepSettings.click();
  assert.equal(await keep.button("Restore previous phase stops").count(), 0);
  await keep.close();

  const editedStops = legacyDefaults.filter(stop => stop !== "own:main2");
  const edited = await duel(false, oldProfile(url, editedStops));
  const editedSettings = edited.page.locator(".priority-settings summary");
  await checkInitialStopPublication(edited, editedStops);
  await checkRail(edited.page, editedStops);
  await editedSettings.click();
  assert.equal(await edited.button("Restore previous phase stops").count(), 0);
  await edited.page.getByLabel("Phase rail clicks set").selectOption("once");
  await editedSettings.click();
  await edited.button("My turn · Draw stop").click();
  await editedSettings.click();
  await edited.button("Clear permanent stops").click();
  await checkRail(edited.page, ["own:draw"]);
  assert.equal(await edited.button("My turn · Draw stop").getAttribute("data-once"), "true");
  await reloadPlayer(edited);
  await checkInitialStopPublication(edited, []);
  await checkRail(edited.page, []);
  await edited.close();

  const viewer = await duel(true, oldProfile(url, legacyDefaults));
  assert.deepEqual(viewer.preferences, []);
  assert.equal(await viewer.page.evaluate(() => localStorage.getItem("hexproof-club.priority.v2")), null);
  assert.deepEqual(await viewer.page.evaluate(key => JSON.parse(localStorage.getItem(key)), legacyKey), legacyDefaults);
  await viewer.close();
}
