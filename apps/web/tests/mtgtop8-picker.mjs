// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const entries = ["Mountains", "Forests", "Swamps"].map((name, i) => ({
  id: String(101 + i), name, player: "Player " + (i + 1), rank: String(i + 1),
}));

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  const sent = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("websocket", (ws) => ws.on("framesent", ({ payload }) => sent.push(JSON.parse(payload.toString()))));
  // Keep upstream deterministic while using a real Club room, registration, and Forge validation.
  const formats = new Set();
  let failEvents = true;
  let release;
  const delayed = new Promise((resolve) => { release = resolve; });
  await page.route("**/club-mtgtop8/**", async (route) => {
    const [, , format, , event, , deck] = new URL(route.request().url()).pathname.split("/");
    formats.add(format);
    if (!event && failEvents) {
      await delayed;
      failEvents = false;
      return route.fulfill({ status: 503, body: "" });
    }
    if (!event) return route.fulfill({ json: { events: [{ id: "7", name: "Open Championship", date: "01/12/26" }] } });
    assert.equal(event, "7");
    if (!deck) return route.fulfill({ json: { decks: entries } });
    const land = { 101: "Mountain", 102: "Forest", 103: "Swamp" }[deck];
    assert.ok(land);
    return route.fulfill({ json: { decklist: `60 ${land}\n\nSB: 1 Island\n` } });
  });
  await page.goto(url);
  await page.getByLabel("Player name").fill("Deck picker test");
  await button(page, "Enter club").click();
  await page.getByText("online", { exact: true }).waitFor();
  await page.getByLabel("Format", { exact: true }).selectOption("pauper");
  await page.getByLabel("Room password").fill("picker");
  await button(page, "Create private duel").click();
  await button(page, "Browse MTGTop8").click();
  let dialog = page.getByRole("dialog", { name: "Pauper decks on MTGTop8" });
  await dialog.getByRole("status").filter({ hasText: "Loading events" }).waitFor();
  release();
  await dialog.getByRole("alert").waitFor();
  await button(dialog, "Retry").click();
  await dialog.getByLabel("Filter events").fill("unlisted");
  await dialog.getByText("No matches.").waitFor();
  await dialog.getByLabel("Filter events").fill("open");
  await dialog.getByRole("button", { name: /Open Championship/ }).click();
  await dialog.getByLabel("Filter decks or players").fill("player 1");
  assert.equal(await dialog.locator(".mtgtop8-results button").count(), 1);
  await dialog.getByRole("button", { name: /Mountains/ }).click();
  await page.getByText("Mountains selected", { exact: true }).waitFor();
  const chosen = sent.filter(({ type }) => type === "deck.select");
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].payload.deckFormat, "pauper");
  assert.equal(chosen[0].payload.mainboard[0].count, 60);
  assert.equal(chosen[0].payload.sideboard[0].name, "Island");
  assert.equal(await page.getByLabel("Your deck").inputValue(), "mtgtop8:7:101");
  await button(page, "Leave").click();
  await button(page, "Tournaments").click();
  await page.getByLabel("Tournament name").fill("Conquest deck picker");
  await page.getByLabel("Structure").selectOption("conquest");
  await button(page, "Create Forge tournament").click();
  for (const [index, entry] of entries.entries()) {
    await button(page, "Browse MTGTop8").nth(index).click();
    dialog = page.getByRole("dialog", { name: "Modern decks on MTGTop8" });
    await dialog.getByRole("button", { name: /Open Championship/ }).click();
    if (index > 0) assert.ok(await dialog.getByRole("button", { name: /Mountains/ }).isDisabled());
    await dialog.getByRole("button", { name: new RegExp(entry.name) }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.getByLabel("Deck " + (index + 1)).inputValue(), "mtgtop8:7:" + entry.id);
  }
  await button(page, "Validate and register lineup").click();
  await button(page, "Check in").waitFor({ timeout: 60000 });
  const lineup = sent.find(({ type }) => type === "tournament.register").payload.lineup;
  assert.deepEqual(lineup.map(({ name }) => name), entries.map(({ name }) => name));
  assert.ok(lineup.every((deck) => deck.deckFormat === "modern" && deck.sideboard[0].name === "Island"));
  assert.deepEqual([...formats], ["pauper", "modern"]);
  assert.deepEqual(errors, []);
  console.log("Passed MTGTop8 room selection, error recovery, filtering and Conquest lineup registration with Forge.");
} finally {
  await browser.close();
}
