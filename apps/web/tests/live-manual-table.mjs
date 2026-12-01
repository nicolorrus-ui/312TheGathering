// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { importDeck } from "./deck-import.mjs";

const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const errors = [];

async function enter(name, card) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", err => errors.push(String(err)));
  await page.goto(url);
  await page.getByLabel("Player name").fill(name);
  await button(page, "Enter club").click();
  await page.getByText("online", { exact: true }).waitFor();
  await importDeck(page, name + "'s deck", "60 " + card);
  return page;
}

try {
  const a = await enter("Table A", "Mountain");
  const b = await enter("Table B", "Island");
  await a.getByLabel("Rules", { exact: true }).selectOption("manual");
  await a.getByLabel("Format", { exact: true }).selectOption("custom");
  await a.getByLabel("Room password").fill("manual fixture");
  await button(a, "Create private duel").click();
  const room = await a.locator(".room-code strong").innerText();
  await button(b, "Join room").click();
  await b.getByLabel("Room code").fill(room);
  await b.getByLabel("Room password").fill("manual fixture");
  await button(b, "Join duel").click();
  for (const [p, name] of [[a, "Table A"], [b, "Table B"]]) {
    await p.getByLabel("Your deck").selectOption({ label: name + "'s deck" });
    await button(p, "Use deck").click();
    await button(p, "Ready").click();
  }
  await Promise.all([a, b].map(page => page.getByRole("heading", { name: "Manual tabletop" }).waitFor()));
  assert.equal(await a.getByRole("button", { name: "Island", exact: true }).count(), 0);
  await a.getByLabel("Life total", { exact: true }).fill("-5");
  await button(a, "Set total").click();
  await b.getByRole("heading", { name: "Table A · -5 life" }).waitFor();
  await a.getByLabel("Token", { exact: true }).selectOption("custom");
  await a.getByLabel("Token name").fill("Test Fox");
  await a.getByLabel("Characteristics").fill("3/3 white Fox");
  await button(a, "Create token").click();
  await a.getByRole("button", { name: /Test Fox.*3\/3/ }).click();
  await a.getByLabel("Permanent counter").fill("Moon");
  await a.getByLabel("Count", { exact: true }).fill("4");
  await button(a, "Set counter").click();
  await b.getByRole("button", { name: /Test Fox.*Moon × 4/ }).waitFor();
  await a.getByLabel("Whose library").selectOption("1");
  await button(a, "Look at top cards").click();
  await button(b, "Allow").click();
  await a.getByLabel("Library order").selectOption("1");
  await button(a, "First").click();
  await a.getByLabel("Destination for Island").selectOption("hand");
  await button(a, "Apply library changes").click();
  await a.getByRole("button", { name: "Island", exact: true }).waitFor();
  assert.equal((await a.locator(".manual-cards strong").allTextContents()).filter(name => name === "Island").length, 1);
  await a.reload();
  await a.getByRole("heading", { name: "Table A (you) · -5 life" }).waitFor();
  assert.equal(await a.getByLabel("Library order").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS two manual seats, private projection, signed life, custom tokens and counters, approved library editing and reconnect.");
} finally {
  await browser.close();
}
