// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chromium } from "playwright-core";

const base = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const roomId = "SIDEBD", gameId = "sideboard-ui";
const players = ["Alice", "Bob"].map((name, seat) => ({ name, seat, life: 20, status: "playing", manaPool: [] }));
const card = (id, name, seat) => ({ id, identity: { name, setCode: "", collectorNumber: "" }, visible: true, ownerSeat: seat, controllerSeat: seat });
const first = card("copy-a", "Lightning Bolt", 0), second = card("copy-b", "Lightning Bolt", 0);
const unoffered = card("island", "Island", 0), other = card("private-wish", "Gaea's Will", 1);
const aliceCards = [first, second, unoffered];
const grant = { id: "wish-permission", objectId: second.id, permissionSeat: 0, card: second, operations: ["cast"], zone: "sideboard" };
const cast = { kind: "cast", responseId: "offer-second", cardId: second.id, label: "Cast Lightning Bolt" };
const pass = { kind: "pass", responseId: "$pass", label: "Pass priority" };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });

async function connect(seat, viewport = { width: 1280, height: 800 }) {
  const watch = seat === undefined;
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const events = new EventEmitter(), replies = [], errors = [], artRequests = [];
  let socket, promptId = 0;
  const send = (type, payload) => socket.send(JSON.stringify({ type, payload }));
  function snapshot(cards = aliceCards, permission = [], activeSeat = 0) {
    const zones = [
      { ownerSeat: 0, zone: "sideboard", count: cards.length, cards: seat === 0 ? cards : [] },
      { ownerSeat: 1, zone: "sideboard", count: 1, cards: seat === 1 ? [other] : [] },
    ];
    send("rules.snapshot", { roomId, gameId, turn: 4, step: "main1", activeSeat, prioritySeat: activeSeat,
      players, gameOver: false, stack: [], zones, externalPlayables: permission });
  }
  function prompt(kind, fields = {}) {
    send("rules.prompt", { roomId, gameId, promptId: ++promptId, pending: true, supported: true, kind, title: kind,
      options: [], cards: [], choices: [], targets: [], contextCards: [], combatSources: [], combatTargets: [],
      orderItems: [], scryDestinations: [], damageTargets: [], ...fields });
  }
  async function answer(button, expected) {
    const [[received]] = await Promise.all([once(events, "response", { signal: AbortSignal.timeout(5000) }), button.click()]);
    assert.deepEqual(received, { gameId, promptId, ...expected });
  }
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/card-art?**", route => {
    artRequests.push(new URL(route.request().url()).searchParams.get("name"));
    return route.fulfill({ status: 404, body: "" });
  });
  await page.route("**/assets/cards/index.json", route => route.fulfill({ json: { version: 1, names: {}, printings: {} } }));
  await page.routeWebSocket("**/ws", route => {
    socket = route;
    route.onMessage(raw => {
      const { type, payload } = JSON.parse(raw.toString());
      if (type === "rules.respond") { replies.push(payload); events.emit("response", payload); }
      if (type !== "session.hello") return;
      send("session.welcome", { roomId, seat: watch ? -1 : seat, role: watch ? "spectator" : "player",
        resumed: true, resumeToken: "sideboard-browser", forgeRulesAvailable: true });
      send("room.snapshot", { roomId, phase: "started", seats: players.map(p => ({ occupied: true, displayName: p.name })),
        liveDeckLists: watch ? [{ seat: 0, name: "Registered deck", mainboard: [],
          sideboard: [{ count: 1, name: "Red Elemental Blast", setCode: "", collectorNumber: "" }] }] : undefined });
      snapshot();
    });
  });
  await page.goto(watch ? base + "/?watch=" + roomId : base);
  if (!watch) {
    await page.getByLabel("Player name").fill(players[seat].name);
    await page.getByRole("button", { name: "Enter club" }).click();
  }
  await page.getByRole("region", { name: "Duel table" }).waitFor();
  const open = page.locator(`.zone-button[data-motion-zone="sideboard"][data-seat="${seat}"]`);
  const viewer = page.getByRole("region", { name: "Zone contents" });
  async function browse() {
    if (!await viewer.isVisible()) await open.click();
    await viewer.getByRole("heading", { name: "Sideboard", exact: true }).waitFor();
  }
  return { page, snapshot, prompt, answer, replies, errors, artRequests, viewer, browse };
}

try {
  const { page, snapshot, prompt, answer, replies, errors, viewer, browse } = await connect(0);
  const row = c => viewer.locator(`button[data-card-id="${c.id}"]`);
  const arc = id => page.locator(`.own-hand [data-arc-group=external]:not([data-arc-phase=exiting]) [data-card-id="${id}"]`);
  const menu = page.getByRole("group", { name: "Choose an action" });
  const button = name => page.getByRole("button", { name, exact: true });
  assert.equal(await page.locator('.opponent-info [data-motion-zone="sideboard"]').count(), 0);
  await browse();
  assert.deepEqual(await viewer.locator("[data-card-id]").evaluateAll(nodes => nodes.map(n => n.dataset.cardId).sort()),
    aliceCards.map(c => c.id).sort());
  assert.equal(await viewer.getByRole("button", { name: "Lightning Bolt", exact: true }).count(), 2);
  assert.equal(await page.locator(".own-hand [data-arc-group=external]").count(), 0);
  snapshot(aliceCards, [], 1);
  await viewer.getByRole("button", { name: "Close" }).click();
  await browse();
  assert.equal(await row(second).getAttribute("data-actionable"), "false");
  await row(second).click();
  const preview = page.getByRole("region", { name: "Card preview" });
  if (await preview.isVisible()) await preview.getByRole("button", { name: "Close" }).click();
  assert.deepEqual(replies, []);
  await browse();
  snapshot([]);
  await viewer.getByText("Sideboard is empty.", { exact: true }).waitFor();
  await viewer.getByRole("button", { name: "Close" }).click();
  await browse();
  assert.equal(await viewer.locator("[data-card-id]").count(), 0);

  snapshot(aliceCards, [grant]);
  prompt("chooseAction", { options: [pass, cast] });
  await row(second).and(page.locator('[data-actionable="true"]')).waitFor();
  assert.equal(await row(first).getAttribute("data-actionable"), "false");
  await answer(row(second), { responseId: cast.responseId });
  await viewer.waitFor({ state: "detached" });

  // The grant can survive through a window where Forge only offers a pass.
  prompt("chooseAction", { options: [pass] });
  await browse();
  assert.equal(await row(second).getAttribute("data-actionable"), "false");
  assert.equal(await arc(second.id).getAttribute("data-actionable"), "false");
  const alternate = { ...cast, label: "Use alternative cost", responseId: "alternative-cost" };
  prompt("chooseAction", { options: [pass, cast, alternate] });
  await row(second).and(page.locator('[data-actionable="true"]')).click();
  await menu.waitFor();
  snapshot(aliceCards, []);
  await menu.waitFor({ state: "detached" });
  await arc(second.id).waitFor({ state: "detached" });
  await browse();
  assert.equal(await row(second).getAttribute("data-actionable"), "false");
  assert.equal(replies.length, 1, "revoking a grant cannot submit an old menu command");

  // An outside-the-game choice consumes one physical card, even when an
  // identical printing remains. Browsing the zone cannot complete the choice.
  prompt("chooseCards", { title: "Choose a card from outside the game", minCardSelections: 1, maxCardSelections: 1,
    cards: [first, second].map(c => ({ id: c.id, ...c.identity })) });
  const picker = page.locator(".decision");
  await picker.getByRole("heading", { name: "Choose a card from outside the game" }).waitFor();
  await viewer.waitFor({ state: "detached" });
  assert.equal(replies.length, 1);
  await picker.getByRole("button", { name: "Lightning Bolt", exact: true }).nth(1).click();
  await picker.getByRole("button", { name: "Minimize" }).click();
  await browse();
  assert.equal(await row(second).getAttribute("data-actionable"), "false");
  await viewer.getByRole("button", { name: "Close" }).click();
  await picker.getByRole("button", { name: "Expand" }).click();
  await answer(picker.getByRole("button", { name: "Confirm", exact: true }), { responseId: "$submit", cardIds: [second.id] });
  snapshot([first, unoffered]);
  prompt("chooseAction", { options: [pass] });
  await browse();
  await row(first).waitFor();
  assert.equal(await row(second).count(), 0);
  prompt("payManaCost", { title: "Pay mana", options: [{ kind: "pay", responseId: "$pay", label: "Confirm payment" }] });
  await answer(button("Confirm payment"), { responseId: "$pay" });
  assert.equal(replies.length, 3);
  assert.deepEqual(errors, []);
  await page.close();

  const narrow = await connect(0, { width: 390, height: 844 });
  await narrow.browse();
  narrow.prompt("payManaCost", { title: "Pay mana", options: [{ kind: "pay", responseId: "$pay", label: "Confirm payment" }] });
  await narrow.answer(narrow.page.getByRole("button", { name: "Confirm payment" }), { responseId: "$pay" });
  assert.deepEqual(narrow.errors, []);
  await narrow.page.close();

  for (const seat of [1, undefined]) {
    const peer = await connect(seat);
    peer.snapshot(aliceCards, [grant], 1);
    await peer.page.locator('.player-life[data-seat="1"][data-active="true"]').waitFor();
    if (seat === 1) {
      await peer.browse();
      assert.deepEqual(await peer.viewer.locator("[data-card-id]").evaluateAll(nodes => nodes.map(n => n.dataset.cardId)), [other.id]);
      assert.equal(await peer.page.locator('.zone-button[data-motion-zone="sideboard"][data-seat="0"]').count(), 0);
    } else {
      await peer.page.getByRole("complementary", { name: "Registered decklists" }).getByText("Red Elemental Blast").waitFor();
      assert.equal(await peer.page.locator('.zone-button[data-motion-zone="sideboard"]').count(), 0);
    }
    assert.doesNotMatch(await peer.page.locator("body").innerHTML(), /copy-a|copy-b|Lightning Bolt/);
    assert(!peer.artRequests.includes("lightning bolt"), "no private sideboard image was requested");
    assert.deepEqual(peer.replies, []);
    assert.deepEqual(peer.errors, []);
    await peer.page.close();
  }
  console.log("PASS sideboard browsing, current permissions and responses, same-name copies, mandatory choice, payment and recipient privacy");
} finally { await browser.close(); }
