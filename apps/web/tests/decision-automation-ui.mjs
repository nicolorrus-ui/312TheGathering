// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
  page.setDefaultTimeout(6000);
  const errors = [], answers = [], events = new EventEmitter();
  page.on("pageerror", error => errors.push(error.message));
  const roomId = "AUTOPROOF";
  const players = ["Alice", "Bob"].map((name, seat) => ({ name, seat, life: 20, manaPool: [], status: "playing" }));
  let socket, gameId = "game-1", promptId = 0;
  function send(type, payload, id) { socket.send(JSON.stringify({ type, payload, id })); }
  function snapshot(rewindRequiresInput = false) {
    send("rules.snapshot", { roomId, gameId, rewindRequiresInput, turn: 2, activeSeat: 0, prioritySeat: 0, step: "main1", players, zones: [], stack: [], gameOver: false });
  }
  await page.routeWebSocket("**/ws", route => {
    socket = route;
    route.onMessage(raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === "rules.respond") { answers.push(message); events.emit("answer", message); }
      if (message.type !== "session.hello") return;
      send("session.welcome", { seat: 0, resumeToken: "automation-seat", roomId, forgeRulesAvailable: true });
      send("room.snapshot", { roomId, phase: "started", seats: players.map(({ name }) => ({ occupied: true, displayName: name })) });
      snapshot();
    });
  });
  const base = { pending: true, supported: true, options: [], targets: [], choices: [], cards: [], contextCards: [],
    orderItems: [], scryDestinations: [], combatSources: [], combatTargets: [], damageTargets: [] };
  const items = ["Soul Warden", "Ajani's Welcome"].map((name, i) => ({ name, sourceId: "permanent-" + i,
    abilityText: "You gain 1 life.", responseId: "order:" + i, triggerKey: "stable-effect-" + i }));
  const triggers = { kind: "reorder", orderKind: "triggers", orderItems: items, orderControllerSeat: 0, orderContext: "ctx", orderProfileContext: "static-gain" };
  const forced = { kind: "chooseCards", unorderedSelection: true, cards: [{ id: "card-1", name: "Mountain" }], minCardSelections: 1,
    maxCardSelections: 1, forcedResponse: { responseId: "$submit", cardIds: ["card-1"] } };
  const show = fields => send("rules.prompt", { ...base, roomId, gameId, promptId: ++promptId, title: "Pending choice " + promptId, ...fields });
  const outcome = async (act, fields) => {
    const [answer] = await Promise.all([once(events, "answer", { signal: AbortSignal.timeout(6000) }), act()]);
    assert.deepEqual(answer[0].payload, { promptId, gameId, responseId: "$submit", ...fields });
    return answer[0].id;
  };
  await page.goto(process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320");
  await page.getByLabel("Player name").fill("Alice");
  await page.getByRole("button", { name: "Enter club" }).click();
  const duel = page.locator(".duel");
  await duel.waitFor();
  const panel = page.locator(".decision");
  const confirm = () => panel.getByRole("button", { name: "Confirm", exact: true }).click();
  const settings = page.locator(".decision-settings");
  const toggleSettings = () => settings.locator("summary").click();
  const order = panel.getByRole("combobox", { name: /Use this order/ });
  const flip = () => panel.locator(".order-strip button").nth(1).press("ArrowLeft");
  async function assertManual() {
    await panel.getByRole("heading", { name: "Pending choice " + promptId }).waitFor();
    assert.equal(answers.filter(answer => answer.payload.gameId === gameId && answer.payload.promptId === promptId).length, 0);
  }
  await page.evaluate(() => {
    window.openedDecisions = [];
    new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(".decision")) window.openedDecisions.push(node.getAttribute("aria-label"));
        for (const child of node.querySelectorAll(".decision")) window.openedDecisions.push(child.getAttribute("aria-label"));
      }
    }).observe(document.querySelector(".duel"), { subtree: true, childList: true });
  });

  const request = await outcome(() => show(forced), { cardIds: ["card-1"] });
  assert.deepEqual(await page.evaluate(() => window.openedDecisions), [], "a proven choice must never open the panel");
  send("error", { code: "rules_rejected", message: "Forge declined this response." }, request);
  await panel.getByRole("heading", { name: "Pending choice 1" }).waitFor();
  assert.equal(answers.length, 1);
  await panel.getByRole("button", { name: "Mountain" }).click();
  await outcome(confirm, { cardIds: ["card-1"] });
  assert.equal(answers.length, 2, "one automatic attempt, one manual resubmission");

  // A reconnect can receive a restored snapshot without the original vote.
  // The first decision stays visible despite a proven automatic response.
  snapshot(true);
  show(forced);
  await assertManual();
  await panel.getByRole("button", { name: "Mountain" }).click();
  await outcome(confirm, { cardIds: ["card-1"] });
  snapshot();
  await outcome(() => show(forced), { cardIds: ["card-1"] });

  show(triggers);
  await assertManual();
  await panel.getByText("Source permanent-1").waitFor();
  await panel.getByText(/goes on the stack last and resolves first/).waitFor();
  await flip();
  await order.selectOption("game");
  await outcome(confirm, { orderedIds: ["order:1", "order:0"] });
  const recurrence = { ...triggers, orderItems: items.map((item, i) => ({ ...item, responseId: "next:" + i })) };
  await outcome(() => show(recurrence), { orderedIds: ["next:1", "next:0"] });

  // Rejoining this game keeps the session order. Starting another game does not.
  await page.reload();
  await duel.waitFor();
  await outcome(() => show(recurrence), { orderedIds: ["next:1", "next:0"] });
  gameId = "game-2";
  snapshot();
  show(recurrence);
  await assertManual();
  await flip();
  await order.selectOption("browser");
  await outcome(confirm, { orderedIds: ["next:1", "next:0"] });
  gameId = "game-3";
  snapshot();
  const nextGame = { ...triggers, orderContext: "new-incarnations",
    orderItems: items.map((item, i) => ({ ...item, sourceId: "new-" + i })) };
  await outcome(() => show(nextGame), { orderedIds: ["order:1", "order:0"] });
  show({ ...nextGame, orderItems: [nextGame.orderItems[0], { ...nextGame.orderItems[1], sourceId: "changed-source" }] });
  await assertManual();
  await outcome(confirm, { orderedIds: ["order:0", "order:1"] });
  await toggleSettings();
  await settings.getByLabel("Use remembered trigger orders").uncheck();
  await toggleSettings();
  show(nextGame);
  await assertManual();
  await outcome(confirm, { orderedIds: ["order:0", "order:1"] });
  await toggleSettings();
  await settings.getByRole("button", { name: "Restore default settings" }).click();
  assert.equal(await settings.getByLabel("Use remembered trigger orders").isChecked(), true);
  assert.equal(await settings.getByLabel("Your simultaneous triggers").inputValue(), "conservative");
  await toggleSettings();
  await outcome(() => show(nextGame), { orderedIds: ["order:1", "order:0"] });
  await toggleSettings();
  await settings.getByRole("button", { name: "Forget order" }).click();
  await toggleSettings();
  show(triggers);
  await assertManual();
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole("button", { name: "Minimize", exact: true }).click();
  await toggleSettings();
  const bounds = await settings.locator(".log-content").boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390, "small-screen settings fit");
  assert.deepEqual(errors, []);
  console.log("Verified silent automatic decision, manual retry after rejection, scoped remembered orders, settings and deletion.");
} finally { await browser.close(); }
