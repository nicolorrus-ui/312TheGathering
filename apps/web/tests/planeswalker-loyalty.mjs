// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const roomId = "TABLE", gameId = "loyalty";
const players = ["Alice", "Bob"].map((name, seat) => ({ name, seat, life: 20, manaPool: [], status: "playing" }));
const planeswalker = (id, seat, n) => ({
  id, visible: true, identity: { name: "Gideon Blackblade" }, typeLine: "Legendary Planeswalker — Gideon",
  ownerSeat: seat, controllerSeat: seat, counters: [{ name: "LOYALTY", value: n }],
});
const own = planeswalker("gideon-a", 0, 4), away = planeswalker("gideon-b", 1, 5);
const back = { id: "back", visible: false, faceDown: true, controllerSeat: 1, ownerSeat: 1,
  creature: true, typeLine: "Creature", counters: [{ name: "LOYALTY", value: 7 }] };

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const page = await browser.newPage();
  let socket, mine = own, theirs = away;
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const send = (type, payload) => socket.send(JSON.stringify({ type, payload }));
  const show = () => send("rules.snapshot", { roomId, gameId, turn: 3, step: "main1", activeSeat: 0,
    prioritySeat: 0, stack: [], players, gameOver: false, zones: [
      { ownerSeat: 0, zone: "battlefield", count: 1, cards: [mine] },
      { ownerSeat: 1, zone: "battlefield", count: 2, cards: [theirs, back] },
      { ownerSeat: 0, zone: "hand", count: 1, cards: [planeswalker("hand", 0, 4)] },
    ] });
  await page.route("**/card-art?**", route => route.fulfill({ status: 404 }));
  await page.route("**/assets/cards/index.json", route => route.fulfill({ json: { version: 1, names: {}, printings: {} } }));
  await page.routeWebSocket("**/ws", route => {
    socket = route;
    route.onMessage(raw => {
      if (JSON.parse(raw.toString()).type !== "session.hello") return;
      send("session.welcome", { seat: 0, resumeToken: "test", roomId, forgeRulesAvailable: true });
      send("room.snapshot", { roomId, phase: "started", seats: players.map(p => ({ occupied: true, displayName: p.name })) });
      show();
    });
  });
  await page.goto(process.env.CLUB_TEST_URL || "http://127.0.0.1:57320");
  await page.getByLabel("Player name").fill("Alice");
  await page.getByRole("button", { name: "Enter club" }).click();
  const card = id => page.locator(`.table-card[data-card-id="${id}"]`);
  async function expectLoyalty(id, n) {
    const badge = card(id).locator(`[data-loyalty="${n}"]`);
    await badge.waitFor();
    assert.equal(await badge.textContent(), String(n));
    assert.match(await card(id).getAttribute("aria-description"), new RegExp(`Loyalty ${n}\\b`));
  }
  await expectLoyalty(own.id, 4);
  await expectLoyalty(away.id, 5);
  assert.equal(await card("back").locator("[data-loyalty]").count(), 0);
  assert.equal(await card("hand").locator("[data-loyalty]").count(), 0);

  // A creature planeswalker displays P/T and current loyalty at the same time.
  mine = { ...own, typeLine: "Legendary Planeswalker Creature — Gideon Human Soldier", power: "4", toughness: "4",
    creature: true, counters: [{ name: "LOYALTY", value: 3 }, { name: "P1P1", value: 2 }] };
  theirs = { ...away, counters: [] }; // Forge omits a counter when the last copy leaves.
  show();
  await expectLoyalty(own.id, 3);
  await expectLoyalty(away.id, 0);
  const pt = await card(own.id).locator(".pt").boundingBox(), badge = await card(own.id).locator("[data-loyalty]").boundingBox();
  assert(pt.y + pt.height <= badge.y + .5, "loyalty and P/T must both be readable");
  mine = { ...mine, typeLine: "Legendary Creature — Human Soldier" }; // Same object still has three loyalty counters.
  theirs = { ...away, typeLine: "Artifact", counters: [] };
  show();
  await card(own.id).locator("[data-loyalty]").waitFor({ state: "detached" });
  await card(away.id).locator("[data-loyalty]").waitFor({ state: "detached" });
  assert.equal(await card(own.id).locator(".pt").textContent(), "4/4");
  theirs = { ...theirs, typeLine: "Legendary Planeswalker — Gideon", counters: [{ name: "LOYALTY", value: 12 }] };
  show();
  await expectLoyalty(away.id, 12);
  assert.deepEqual(errors, []);
  console.log("PASS live loyalty changes, zero, both battlefields, type changes, P/T coexistence and hidden cards");
} finally {
  await browser.close();
}
