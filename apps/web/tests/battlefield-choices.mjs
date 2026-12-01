// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const roomId = "TABLE", gameId = "table-choices";
const players = ["Alice", "Bob"].map((name, seat) => ({ name, seat, life: 20, manaPool: [], status: "playing" }));
const card = (id, name, seat) => ({ id, identity: { name }, visible: true, ownerSeat: seat, controllerSeat: seat });
const mine = card("card-1", "Temple Garden", 0), theirs = card("card-2", "Temple Garden", 1);
mine.land = theirs.land = true;
const bear = card("card-3", "Grizzly Bears", 1), bolt = card("card-4", "Lightning Bolt", 1);
const grave = card("card-5", "Slitherhead", 0), exiled = card("card-6", "Lightning Helix", 1);
const normalHand = ["hand-a", "hand-b", "hand-c"].map(id => card(id, "Island", 0));
const zones = [
  { ownerSeat: 0, zone: "hand", cards: normalHand, count: normalHand.length },
  { ownerSeat: 1, zone: "exile", cards: [exiled], count: 1 },
  { ownerSeat: 0, zone: "graveyard", cards: [grave], count: 1 },
  { ownerSeat: 0, zone: "battlefield", cards: [mine], count: 1 },
  { ownerSeat: 1, zone: "battlefield", cards: [theirs, bear], count: 2 },
  { ownerSeat: 1, zone: "hand", cards: [bolt], count: 1 },
];
const target = (card, responseId) => ({ kind: "card", responseId, objectId: card.id, label: card.identity.name, ...card.identity });
const candidate = (card) => ({ id: card.id, ...card.identity });

async function exercise(touch) {
  const page = await browser.newPage({ viewport: touch ? { width: 844, height: 390 } : { width: 1440, height: 900 },
    hasTouch: touch, isMobile: touch });
  const errors = [], events = new EventEmitter();
  page.on("pageerror", (error) => errors.push(error.message));
  let socket, promptId = 0;
  const send = (type, payload) => socket.send(JSON.stringify({ type, payload }));
  await page.route("**/assets/cards/index.json", (r) => r.fulfill({ json: { version: 1, names: {}, printings: {} } }));
  await page.route("**/card-art?**", (r) => r.fulfill({ status: 404, body: "" }));
  await page.routeWebSocket("**/ws", (route) => {
    socket = route;
    route.onMessage((raw) => {
      const { type, payload } = JSON.parse(raw.toString());
      if (type === "rules.respond") events.emit("answer", payload);
      if (type !== "session.hello") return;
      send("session.welcome", { seat: 0, resumeToken: "table-seat", roomId, forgeRulesAvailable: true });
      send("room.snapshot", { roomId, phase: "started", seats: players.map(({ name }) => ({ occupied: true, displayName: name })) });
      send("rules.snapshot", { roomId, gameId, turn: 1, activeSeat: 0, prioritySeat: 0, step: "main1",
        players, zones, stack: [], gameOver: false, externalPlayables: [
          { id: "grave-5", objectId: grave.id, card: grave, zone: "graveyard", permissionSeat: 0, operations: ["activateAbility"] },
        ] });
    });
  });
  await page.goto(process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320");
  await page.getByLabel("Player name").fill("Alice");
  await page.getByRole("button", { name: "Enter club" }).click();
  const table = (card) => page.locator(`.battlefield button[data-card-id="${card.id}"]`);
  await table(theirs).waitFor();
  const panel = page.locator(".decision");
  const dock = page.getByRole("group", { name: "Priority controls" });
  const select = (button) => touch ? button.tap() : button.press("Enter");
  async function prompt(kind, fields, direct) {
    const title = `Choose ${++promptId}`;
    send("rules.prompt", { roomId, gameId, title, promptId, kind, supported: true, pending: true, cards: [], targets: [],
      contextCards: [], choices: [], options: [], orderItems: [], scryDestinations: [], combatSources: [], combatTargets: [], damageTargets: [], ...fields });
    if (direct) {
      await dock.getByText(title, { exact: true }).waitFor();
      assert.equal(await panel.count(), 0);
    } else await panel.getByRole("heading", { name: title }).waitFor();
  }
  async function answer(button, fields) {
    const [[received]] = await Promise.all([once(events, "answer", { signal: AbortSignal.timeout(6000) }), select(button)]);
    assert.deepEqual(received, { gameId, promptId, responseId: "$submit", ...fields });
  }
  await prompt("chooseBoardTargets", { minSelections: 1, maxSelections: 1, cancellable: true,
    targets: [target(mine, "target:0"), target(theirs, "target:1")] }, true);
  assert.equal(await table(bear).getAttribute("data-actionable"), "false");
  await select(table(theirs));
  await answer(dock.getByRole("button", { name: "Confirm" }), { targetIds: ["target:1"] });

  await prompt("chooseBoardTargets", { minSelections: 0, maxSelections: 1, targets: [target(bear, "target:0")] }, true);
  await answer(dock.getByRole("button", { name: "Skip" }), { targetIds: [] });
  await prompt("chooseCards", { minCardSelections: 1, maxCardSelections: 1, cancellable: true, cards: [candidate(bear)] }, true);
  await answer(dock.getByRole("button", { name: "Cancel" }), { responseId: "$cancel" });
  await prompt("chooseCards", { minCardSelections: 1, maxCardSelections: 1, cards: [candidate(bear)] }, true);
  await answer(table(bear), { cardIds: [bear.id] });
  await prompt("chooseCards", { revealChoice: true, minCardSelections: 1, maxCardSelections: 1, cards: [candidate(bear)] }, false);
  await select(panel.getByRole("button", { name: bear.identity.name, exact: true }));
  await answer(panel.getByRole("button", { name: "Continue", exact: true }), { cardIds: [bear.id] });

  await prompt("chooseBoardTargets", { minSelections: 2, maxSelections: 2,
    targets: [target(bear, "target:0"), target(mine, "target:1")] }, true);
  await select(table(mine)); await select(table(bear));
  await answer(dock.getByRole("button", { name: "Confirm" }), { targetIds: ["target:1", "target:0"] });
  await prompt("chooseCards", { minCardSelections: 1, maxCardSelections: 2, cards: [mine, theirs, bear].map(candidate) }, true);
  const confirm = dock.getByRole("button", { name: "Confirm" });
  assert.equal(await confirm.isDisabled(), true);
  await select(table(theirs)); await select(table(mine));
  assert.equal(await table(bear).getAttribute("data-actionable"), "false");
  await select(table(mine)); await select(table(bear));
  await answer(confirm, { cardIds: [theirs.id, bear.id] });

  await prompt("chooseCards", { includesOtherZones: true, minCardSelections: 0, maxCardSelections: 1, cards: [bear, bolt].map(candidate) }, true);
  await select(table(bear));
  await answer(dock.getByRole("button", { name: "Confirm" }), { cardIds: [bear.id] });
  await prompt("chooseCards", { includesOtherZones: true, minCardSelections: 0, maxCardSelections: 1, cards: [candidate(bear)] }, false);
  await select(panel.getByRole("button", { name: bear.identity.name, exact: true }));
  await answer(panel.getByRole("button", { name: "Confirm" }), { cardIds: [bear.id] });
  const player = { kind: "player", responseId: "target:1", seat: 1, label: "Bob · Seat 2" };
  await prompt("chooseBoardTargets", { minSelections: 1, maxSelections: 1, targets: [target(bear, "target:0"), player] }, true);
  await select(page.getByRole("button", {name: "Target Bob"}));
  await answer(dock.getByRole("button", { name: "Confirm" }), { targetIds: [player.responseId] });

  // A graveyard or exile card is selected in the decision window, even with a
  // single legal answer or a duplicate in the special-playables hand strip.
  const viewer = page.getByRole("region", { name: "Zone contents" });
  await select(page.locator('.zone-button[data-motion-zone="graveyard"][data-seat="0"]'));
  await viewer.waitFor();
  for (const [kind, object] of [["chooseBoardTargets", grave], ["chooseCards", exiled]]) {
    const isCard = kind === "chooseCards", id = isCard ? object.id : "target:grave";
    const selected = isCard ? { cardIds: [id] } : { targetIds: [id] };
    const fields = isCard ? { unorderedSelection: true, minCardSelections: 1, maxCardSelections: 1, cards: [candidate(object)] }
      : { minSelections: 1, maxSelections: 1, targets: [target(object, id)] };
    await prompt(kind, { ...fields, forcedResponse: { responseId: "$submit", ...selected } }, false);
    assert.equal(await viewer.count(), 0, "an already-open zone must not cover the picker");
    assert.equal(await page.locator('.own-hand [data-card-id="card-5"]').getAttribute("data-actionable"), "false");
    await select(panel.getByRole("button", { name: object.identity.name, exact: true }));
    await answer(panel.getByRole("button", { name: "Confirm", exact: true }), selected);
  }
  await prompt("chooseBoardTargets", { minSelections: 0, maxSelections: 1,
    targets: [target(theirs, "target:permanent"), target(exiled, "target:exiled"), player] }, false);
  assert.equal(await table(theirs).getAttribute("data-actionable"), "false");
  assert(await page.getByRole("button", { name: "Target Bob" }).isDisabled());
  await answer(panel.getByRole("button", { name: "Confirm", exact: true }), { targetIds: [] });
  await prompt("chooseCards", { graveyardOrExileChoice: true, includesOtherZones: true,
    minCardSelections: 0, maxCardSelections: 1, cards: [candidate(bear), candidate(bolt)] }, false);
  await select(panel.getByRole("button", { name: bear.identity.name, exact: true }));
  await answer(panel.getByRole("button", { name: "Confirm", exact: true }), { cardIds: [bear.id] });
  await prompt("chooseCards", { minCardSelections: 0, maxCardSelections: 3, unorderedSelection: true, cards: normalHand.map(candidate) }, true);
  const hand = (id) => page.locator(`.own-hand button[data-card-id="${id}"]`);
  assert.equal(await hand(grave.id).getAttribute("data-choice-id"), null);
  await select(hand("hand-a"));
  if (!touch) {
    await hand("hand-c").click({ modifiers: ["Shift"] });
    assert.equal(await hand("hand-b").getAttribute("aria-pressed"), "true");
    await hand("hand-b").click({ modifiers: ["Control"] });
  } else await select(hand("hand-c"));
  await answer(dock.getByRole("button", {name: "Confirm"}), {cardIds: ["hand-a", "hand-c"]});

  if (!touch) {
    await prompt("chooseCards", { minCardSelections: 0, maxCardSelections: 3, unorderedSelection: true,
      cards: [mine, theirs, bear].map(candidate) }, true);
    const field = page.locator(".battlefield.away");
    const start = await field.evaluate(el => {
      const r = el.getBoundingClientRect();
      for (let y=r.top+2; y<r.bottom; y+=3) for (let x=r.left+2; x<r.right; x+=5) {
        const hit=document.elementFromPoint(x,y);
        if (el.contains(hit) && !hit.closest("button")) return {x,y};
      }
    });
    const rect = await table(theirs).boundingBox();
    await page.mouse.move(start.x,start.y); await page.mouse.down();
    await page.mouse.move(rect.x + rect.width/2,rect.y + rect.height/2,{steps:5}); await page.mouse.up();
    assert.equal(await table(theirs).getAttribute("aria-pressed"), "true");
    await dock.getByRole("button", { name: "Clear", exact: true }).click();
    assert.equal(await table(theirs).getAttribute("aria-pressed"), "false");
    await answer(dock.getByRole("button", {name: "Confirm"}), {cardIds: []});
  }
  await prompt("chooseBlockers", { combatSources: [{ label: mine.identity.name, responseId: "source:0", objectId: mine.id,
    maxAssignments: 1, validTargetIds: ["attacker:0"] }], combatTargets: [{ responseId: "attacker:0", objectId: bear.id, label: bear.identity.name,
      kind: "attacker", minAssignments: 1, maxAssignments: 1 }] }, true);
  await select(table(mine));
  assert.equal(await table(bear).getAttribute("data-actionable"), "true");
  await select(table(bear));
  await answer(dock.getByRole("button", { name: "Confirm blocks" }), { assignments: [{ sourceId: "source:0", targetId: "attacker:0" }] });
  assert.deepEqual(errors, []);
  await page.close();
}
try {
  await exercise(false);
  await exercise(true);
  console.log("Passed desktop and touch battlefield target, card selection, cancellation, and mixed-zone decisions");
} finally { await browser.close(); }
