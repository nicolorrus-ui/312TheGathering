// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const roomId = "LAYOUT", gameId = "field";
const players = ["Alice", "Bob"].map((name, seat) => ({ seat, name, life: 20, manaPool: [], status: "playing" }));
const card = (id, name, typeLine, seat = 0, fields = {}) => ({
  id, visible: true, identity: { name }, typeLine, controllerSeat: seat, ownerSeat: seat, ...fields,
});
const host = card("host", "Memnite", "Artifact Creature — Construct");
const stone = card("stone", "Mox Pearl", "Artifact", 0, { manaSource: true });
const land = card("land", "Island", "Basic Land — Island");
const utility = card("utility", "Bone Saw", "Artifact — Equipment");
const animate = card("animate", "Dryad Arbor", "Land Creature — Forest Dryad", 0, { land: true, manaSource: true });
const hidden = { id: "hidden", controllerSeat: 0, ownerSeat: 0, faceDown: true, visible: false, creature: true };
const aura = card("aura", "Pacifism", "Enchantment — Aura", 1, { attachedTo: host.id });
const other = [aura, card("their-land", "Forest", "Land", 1), card("their-utility", "Bone Saw", "Artifact — Equipment", 1),
  card("their-creature", "Memnite", "Artifact Creature", 1)];
const initial = [animate, utility, host, hidden, stone, land];
const groups = ["creatures", "utility", "resources"];

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  let socket, mine = initial, away = other, cardMoves = [];
  let promptId = 0, step = "main1";
  const errors = [], outbound = [];
  page.on("pageerror", error => errors.push(error.message));
  const send = (type, payload) => socket.send(JSON.stringify({ type, payload }));
  function snapshot() {
    const zones = [mine, away].map((cards, ownerSeat) => ({ ownerSeat, zone: "battlefield", count: cards.length, cards }));
    send("rules.snapshot", { roomId, gameId, players, zones, cardMoves, turn: 4, step, activeSeat: 0, prioritySeat: 0, stack: [], gameOver: false });
  }
  await page.route("**/assets/cards/index.json", route => route.fulfill({ json: { version: 1, names: {}, printings: {} } }));
  await page.route("**/card-art?**", route => route.fulfill({ status: 404, body: "" }));
  await page.routeWebSocket("**/ws", route => {
    socket = route;
    route.onMessage(raw => {
      const { type } = JSON.parse(raw.toString());
      outbound.push(type);
      if (type !== "session.hello") return;
      send("session.welcome", { resumeToken: "layout-seat", roomId, seat: 0, resumed: true, forgeRulesAvailable: true });
      send("room.snapshot", { roomId, phase: "started", seats: players.map(p => ({ occupied: true, displayName: p.name })) });
      snapshot();
    });
  });
  await page.goto(process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320");
  await page.getByLabel("Player name").fill("Alice");
  await page.getByRole("button", { name: "Enter club" }).click();
  const home = page.locator(".battlefield.home");
  const piece = id => page.locator(`[data-object="${id}"]`);
  const rows = area => area.locator(".field-row").evaluateAll(items => items.map(e => e.dataset.fieldGroup));
  const ids = group => home.locator(`[data-field-group="${group}"] [data-card-id]`).evaluateAll(items => items.map(e => e.dataset.cardId));
  const position = id => piece(id).evaluate(e => {
    const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height];
  });
  await piece("hidden").getByRole("button", { name: "Face-down permanent" }).waitFor();
  assert((await piece("land").getByRole("button").boundingBox()).width >= 80, "readable desktop permanents");
  assert.deepEqual(await rows(home), groups);
  assert.deepEqual(await rows(page.locator(".battlefield.away")), groups.toReversed());
  assert.deepEqual(await ids("creatures"), ["animate", "host", "aura", "hidden"]);
  assert.deepEqual(await ids("resources"), ["stone", "land"]);
  await piece("aura").getByText("Bob", { exact: true }).waitFor();
  assert.equal(await piece("aura").getAttribute("data-attached-to"), "host");
  assert(await home.locator(".table-card").evaluateAll(buttons => buttons.every(button => {
    const r = button.getBoundingClientRect();
    return [0.2, 0.5, 0.8].some(x => [0.2, 0.5, 0.8].some(y =>
      button.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height * y))));
  })), "each permanent has its own pointer target even when groups share a row");
  const landmarks = await Promise.all(["host", "utility", "land"].map(position));
  mine = initial.toReversed().map(c => c.id === "stone" ? { ...c, tapped: true }
    : c.id === "host" ? { ...c, attacking: true, counters: [{ name: "+1/+1", value: 1 }] } : c);
  step = "combatDeclareAttackers";
  snapshot();
  await piece("stone").locator('[data-tapped="true"]').waitFor();
  assert.deepEqual(await Promise.all(["host", "utility", "land"].map(position)), landmarks);

  send("rules.prompt", { roomId, gameId, promptId: ++promptId, pending: true, supported: true, kind: "chooseAttackers",
    title: "Declare attackers", detail: "", contextCards: [], options: [], choices: [], targets: [], cards: [], combatSources: [],
    combatTargets: [], orderItems: [], scryDestinations: [], damageTargets: [] });
  await page.getByRole("button", { name: "No Attack" }).waitFor();
  const picking = await position("host");
  const newCard = card("new", "Sol Ring", "Artifact", 0, { manaSource: true });
  mine = [newCard, ...mine.filter(c => c.id !== "animate").map(c => c.id === "host" ? { ...c, typeLine: "Artifact", creature: false } : c)];
  snapshot();
  await piece("new").waitFor();
  assert.equal(await piece("animate").count(), 0);
  assert.deepEqual(await ids("creatures"), ["host", "aura", "hidden"]);
  assert.deepEqual(await position("host"), picking);
  away = other.map(c => c.id === "aura" ? { ...c, attachedTo: undefined } : c);
  snapshot();
  await home.locator('[data-object="aura"]:not([data-attached-to])').waitFor();
  assert.equal(await home.locator('[data-host="host"]').getAttribute("data-linked"), null);
  assert.deepEqual(await position("host"), picking);
  away = other;
  snapshot();
  await home.locator('[data-object="aura"][data-attached-to="host"]').waitFor();
  send("rules.prompt", { roomId, gameId, promptId: ++promptId, pending: false });
  await home.locator('[data-field-group="utility"] [data-object="host"]').waitFor();
  assert.deepEqual(await ids("utility"), ["utility", "host", "aura"]);
  assert.deepEqual(await ids("creatures"), ["hidden"]);

  await page.locator(".field-settings summary").click();
  const toggle = page.getByRole("checkbox", { name: "Auto-arrange battlefield" });
  await toggle.uncheck();
  const creature = card("arrival", "Dryad Arbor", "Land Creature — Forest Dryad");
  mine = [creature, ...mine];
  snapshot();
  await home.locator('[data-field-group="resources"] [data-object="arrival"]').waitFor();
  await page.getByRole("button", { name: "Arrange now" }).click();
  await home.locator('[data-field-group="creatures"] [data-object="arrival"]').waitFor();
  await page.reload();
  await page.locator(".field-settings summary").click();
  assert.equal(await toggle.isChecked(), false);
  assert.deepEqual(await ids("creatures"), ["hidden", "arrival"]);
  await page.getByRole("button", { name: "Reset layout" }).click();
  assert.equal(await toggle.isChecked(), true);
  assert.deepEqual(await ids("creatures"), ["arrival", "hidden"]);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  send("rules.prompt", { roomId, gameId, promptId: ++promptId, kind: "chooseBoardTargets", pending: true, supported: true,
    title: "Choose targets", minSelections: 1, maxSelections: 2, choices: [], options: [], cards: [], contextCards: [],
    targets: [{ kind: "card", objectId: "land", responseId: "island" }, { kind: "player", seat: 1, responseId: "opponent" }] });
  const island = piece("land").locator("button[data-actionable=true]");
  const nextPage = home.getByRole("button", { name: "Next battlefield page" });
  await page.getByRole("status", { name: "Battlefield choice" }).waitFor();
  while (!await island.count() && await nextPage.count() && await nextPage.isEnabled()) await nextPage.click();
  await island.click();
  const cardRect = await island.boundingBox(), fieldRect = await home.boundingBox();
  assert(cardRect.width >= 60 && cardRect.y >= fieldRect.y && cardRect.y + cardRect.height <= fieldRect.y + fieldRect.height + 1,
    "the complete selected permanent fits in the mobile battlefield");
  const overflow = await home.evaluate(e => ({ x: e.scrollLeft, y: e.scrollTop, excessHeight: e.scrollHeight - e.clientHeight }));
  assert(overflow.x === 0 && overflow.y === 0 && overflow.excessHeight <= 1,
    "selecting the bottom resource row does not require battlefield scrolling: " + JSON.stringify(overflow));
  await page.getByRole("button", { name: "Target Bob" }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click({ trial: true });
  send("rules.prompt", { roomId, gameId, promptId, pending: false });
  away = [];
  snapshot();
  await page.locator(".battlefield.away .field-row").first().waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1440, height: 900 });
  mine = [land, utility];
  snapshot();
  await piece("hidden").waitFor({ state: "detached" });
  assert(await home.evaluate(e => e.scrollHeight <= e.clientHeight + 1),
    "two developed rows fit beside an empty opposing battlefield");

  // A physical ID survives exile and return. Even across two objects returning
  // at once, each old footprint stays still and the new card is clickable once.
  mine = [land, utility, host];
  away = [aura];
  snapshot();
  await home.locator('[data-object="aura"][data-attached-to="host"]').waitFor();
  send("rules.prompt", { roomId, gameId, promptId: ++promptId, kind: "chooseBoardTargets", pending: true, supported: true,
    title: "Choose permanents", minSelections: 0, maxSelections: 3, choices: [], options: [], cards: [], contextCards: [],
    orderItems: [], scryDestinations: [], combatSources: [], combatTargets: [], damageTargets: [],
    targets: [land, utility, aura].map(c => ({ kind: "card", objectId: c.id, responseId: c.id })) });
  await page.getByRole("status", { name: "Battlefield choice" }).waitFor();
  const beforeBlink = await Promise.all([land, utility, host, aura].map(c => position(c.id)));
  const move = (id, c, from, to, seat) => ({ id, from: { zone: from, seat: 0, objectId: c.id }, to: { zone: to, seat, objectId: c.id } });
  mine = [host];
  cardMoves = [move(1, land, "battlefield", "exile", 0), move(2, utility, "battlefield", "exile", 0)];
  snapshot();
  await piece("land").waitFor({ state: "detached" });
  await piece("utility").waitFor({ state: "detached" });
  mine = [host, utility];
  away = [aura, { ...land, controllerSeat: 1 }];
  cardMoves = [...cardMoves, move(3, land, "exile", "battlefield", 1), move(4, utility, "exile", "battlefield", 0)];
  snapshot();
  await page.locator('.battlefield.away [data-object="land"]').waitFor();
  await home.locator('[data-object="utility"]').waitFor();
  for (const c of [land, utility, aura]) {
    assert.equal(await piece(c.id).count(), 1, c.id + " has exactly one selectable battlefield position");
    await piece(c.id).locator("button").click({ trial: true });
  }
  assert.notDeepEqual(await position("utility"), beforeBlink[1], "same-seat reentry gets a new position");
  assert.deepEqual(await Promise.all([host, aura].map(c => position(c.id))), beforeBlink.slice(2));
  const emptyPositions = await home.locator('.field-piece[aria-hidden="true"]').evaluateAll(entries => entries.map(e => {
    const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height];
  }));
  for (const original of beforeBlink.slice(0, 2)) {
    assert(emptyPositions.some(position => position.every((n, i) => n === original[i])), "each old footprint stayed empty");
  }
  assert(!outbound.includes("rules.respond"));
  assert.deepEqual(errors, []);
  console.log("PASS mirrored battlefield groups, real attachment IDs, stable tapping and selection geometry, scoped layout controls, mobile width");
} finally { await browser.close(); }
