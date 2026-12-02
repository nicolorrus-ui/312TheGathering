// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const artDirectory = process.env.CLUB_TEST_ART_DIR;
const screenshots = process.env.CLUB_TEST_SCREENSHOTS;
const roomId = "ARROWS", gameId = "effect-arrows";
const players = ["Alice", "Bob"].map((name, seat) => ({ name, seat, life: 20, status: "playing", manaPool: [] }));
const identity = name => ({ name, setCode: "", collectorNumber: "" });
const card = (id, name, seat, extra) => ({ id, identity: identity(name), visible: true, ownerSeat: seat, controllerSeat: seat, ...extra });
const bear = id => card(id, "Grizzly Bears", 1, { creature: true, power: "2", toughness: "2", typeLine: "Creature" });
const zone = (zone, ownerSeat, cards) => ({ zone, ownerSeat, cards, count: cards.length });
const zones = [
  zone("battlefield", 0, [card("home-land", "Mountain", 0, { land: true }), card("home-bird", "Birds of Paradise", 0, { creature: true })]),
  zone("battlefield", 1, [bear("twin-a"), bear("twin-b")]),
  zone("graveyard", 1, [card("past", "Brainstorm", 1)]),
  zone("hand", 0, [card("hand-land", "Island", 0)]),
  { zone: "hand", ownerSeat: 1, cards: [], count: 5 },
];
const targetCard = objectId => ({ kind: "card", objectId });
const stackItem = (id, name, controllerSeat, targets) => ({ id, identity: identity(name), text: name, controllerSeat, targets });
const shock = stackItem("stack-10", "Forked Bolt", 0, [targetCard("twin-b"), { kind: "player", seat: 1 }]);
const counter = stackItem("stack-11", "Counterspell", 1, [{ kind: "spell", objectId: shock.id }]);
const grave = stackItem("stack-12", "Surgical Extraction", 0, [targetCard("past")]);
const selector = (id, target) => `.effect-arrow[data-source-id="${id}"][data-target-kind="${target.kind}"][data-target-id="${target.objectId ?? target.seat}"]`;
const art = name => join(artDirectory, name.toLowerCase() + ".jpg");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"] });

async function openTable(watch = false) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: watch ? "no-preference" : "reduce" });
  const errors = [];
  let send;
  const snapshot = (stack, extra = {}) => send("rules.snapshot", {
    roomId, gameId, turn: 3, step: "main1", activeSeat: 0, prioritySeat: 0, players, zones, stack, gameOver: false, ...extra,
  });
  page.on("pageerror", err => errors.push(err.message));
  await page.route("**/assets/cards/index.json", route => route.fulfill({ json: { version: 1, names: {}, printings: {} } }));
  await page.route("**/card-art?**", route => artDirectory
    ? route.fulfill({ path: art(new URL(route.request().url()).searchParams.get("name")), contentType: "image/jpeg" })
    : route.fulfill({ status: 404, body: "" }));
  await page.routeWebSocket("**/ws", route => {
    send = (type, payload) => route.send(JSON.stringify({ type, payload }));
    route.onMessage(raw => {
      if (JSON.parse(raw.toString()).type !== "session.hello") return;
      send("session.welcome", { roomId, seat: watch ? -1 : 0, role: watch ? "spectator" : "player",
        resumed: true, resumeToken: "effect-arrows", forgeRulesAvailable: true });
      send("room.snapshot", { roomId, phase: "started", seats: players.map(p => ({ occupied: true, displayName: p.name })) });
      snapshot([counter, shock]);
    });
  });
  await page.goto(watch ? url + "/?watch=" + roomId : url);
  if (!watch) {
    await page.getByLabel("Player name").fill("Alice");
    await page.getByRole("button", { name: "Enter club" }).click();
  }
  await page.getByRole("region", { name: "Duel table" }).waitFor();
  return { page, snapshot, errors };
}

// Inspect the rendered SVG endpoints in viewport coordinates. IDs alone would
// still pass if a stale coordinate pointed to the other copy of the same card.
async function aimedAt(page, item, target, anchor, otherCopy) {
  const edge = selector(item.id, target);
  await page.waitForFunction(({ edge, anchor, otherCopy }) => {
    const path = document.querySelector(edge + " .effect-arrow-line");
    const box = document.querySelector(anchor)?.getBoundingClientRect();
    if (!path || !box || !box.width || !box.height || !path.getTotalLength()) return false;
    const matrix = path.getScreenCTM();
    if (!matrix) return false;
    const length = path.getTotalLength();
    const end = path.getPointAtLength(length).matrixTransform(matrix);
    const distance = rect => Math.hypot(Math.max(0, rect.left - end.x, end.x - rect.right),
      Math.max(0, rect.top - end.y, end.y - rect.bottom));
    if (distance(box) > 16) return false;
    const other = otherCopy && document.querySelector(otherCopy)?.getBoundingClientRect();
    return !other || distance(box) + 4 < distance(other);
  }, { edge, anchor, otherCopy }, { timeout: 5000 });
  return page.locator(edge + " .effect-arrow-line").getAttribute("d");
}

async function edgeCount(page, count) {
  await page.waitForFunction(n => document.querySelectorAll(".effect-arrow").length === n, count, { timeout: 5000 });
}

async function capture(page, name) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  if (artDirectory) await page.locator(".stack-card-image, .battlefield img").evaluateAll(images =>
    Promise.all(images.filter(i => i instanceof HTMLImageElement).map(i => i.decode())));
  await page.screenshot({ path: join(screenshots, name + ".png"), animations: "disabled" });
}

try {
  const { page, snapshot, errors } = await openTable();
  const twin = id => `.battlefield [data-card-id="${id}"]`;
  const avatar = '.player-life[data-seat="1"]';
  const readPath = () => aimedAt(page, shock, shock.targets[0], twin("twin-b"), twin("twin-a"));
  await edgeCount(page, 3);
  const desktopPath = await readPath();
  await aimedAt(page, shock, shock.targets[1], avatar);
  await aimedAt(page, counter, counter.targets[0], '[data-stack-id="stack-10"] .stack-edge');
  assert(await page.locator(".effect-arrow-line").evaluateAll(paths => paths.every(path => {
    const mid = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return !document.elementFromPoint(mid.x, mid.y)?.closest(".effect-arrows") &&
      getComputedStyle(path).pointerEvents === "none";
  })), "arrows must allow pointer events through to the table");
  await capture(page, "multi-target-desktop");
  // Aimed-at cards remain clickable. Dismiss the ordinary card inspection.
  await page.locator(twin("twin-b")).click();
  const preview = page.getByRole("region", { name: "Card preview" });
  await preview.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Collapse stack" }).click();
  await edgeCount(page, 0);
  await page.getByRole("button", { name: "Expand stack" }).click();
  await edgeCount(page, 3);
  await readPath();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.notEqual(await readPath(), desktopPath);
  await aimedAt(page, shock, shock.targets[1], avatar);
  await capture(page, "multi-target-mobile");
  await page.setViewportSize({ width: 1440, height: 900 });
  await readPath();

  // The older instance is outside the pile's scrollport until brought into view.
  const deepPile = Array.from({ length: 16 }, (_, i) => ({ ...shock, id: "deep-" + i, targets: [shock.targets[1]] }));
  snapshot(deepPile);
  const pile = page.getByRole("complementary", { name: "Spell and ability stack" });
  const oldest = deepPile.at(-1);
  assert.notEqual(await aimedAt(page, deepPile[0], shock.targets[1], avatar),
    await aimedAt(page, deepPile[1], shock.targets[1], avatar), "stack instances aimed at the same recipient keep separate curves");
  await page.locator(selector(oldest.id, shock.targets[1])).waitFor({ state: "detached" });
  await pile.locator("button").first().press("End");
  await aimedAt(page, oldest, shock.targets[1], avatar);
  await page.locator(selector(deepPile[0].id, shock.targets[1])).waitFor({ state: "detached" });
  await pile.locator("button").last().press("Home");
  await aimedAt(page, deepPile[0], shock.targets[1], avatar);
  await page.locator(selector(oldest.id, shock.targets[1])).waitFor({ state: "detached" });
  snapshot([counter, shock]);
  await edgeCount(page, 3);

  // Same-size stack replacement, source and target retargeting. Transient
  // history may still contain a removed object while its exit animation runs.
  const redirected = { ...shock, targets: [targetCard("twin-a")] };
  snapshot([grave, redirected], { transientStack: [counter] });
  await edgeCount(page, 2);
  await aimedAt(page, redirected, redirected.targets[0], twin("twin-a"), twin("twin-b"));
  assert.equal(await page.locator(selector(counter.id, counter.targets[0])).count(), 0);
  const graveButton = '.zone-button[data-motion-zone="graveyard"][data-seat="1"]';
  const buttonPath = await aimedAt(page, grave, grave.targets[0], graveButton);
  await page.locator(graveButton).click();
  const viewer = page.getByRole("region", { name: "Zone contents" });
  await viewer.waitFor();
  assert.notEqual(await aimedAt(page, grave, grave.targets[0], '.inspection [data-card-id="past"]'), buttonPath);
  await viewer.getByRole("button", { name: "Close" }).click();
  await aimedAt(page, grave, grave.targets[0], graveButton);
  // Forge can report the recipients of a non-targeted effect separately.
  // An object reported as both a target and an affected recipient gets one arrow.
  const wrath = { ...stackItem("stack-13", "Wrath of God", 1, []), affected: [targetCard("twin-b"), targetCard("home-bird")] };
  const combined = { ...redirected, affected: redirected.targets };
  snapshot([wrath, combined]);
  await edgeCount(page, 3);
  await aimedAt(page, wrath, wrath.affected[1], twin("home-bird"));
  await aimedAt(page, wrath, wrath.affected[0], twin("twin-b"), twin("twin-a"));
  await aimedAt(page, combined, combined.targets[0], twin("twin-a"), twin("twin-b"));
  snapshot([redirected]);
  await edgeCount(page, 1);
  await aimedAt(page, redirected, redirected.targets[0], twin("twin-a"), twin("twin-b"));
  snapshot([], { transientStack: [grave, redirected] });
  await edgeCount(page, 0);
  assert.deepEqual(errors, []);
  await page.close();

  const watch = await openTable(true);
  await edgeCount(watch.page, 3);
  await aimedAt(watch.page, shock, shock.targets[1], avatar);
  // A missing or undisclosed object must never be located by its label or
  // inferred from the position of one of the opponent's card backs.
  watch.snapshot([{ ...shock, targets: [{ kind: "card", objectId: "unknown", label: "Grizzly Bears" }], affected: [] }]);
  await edgeCount(watch.page, 0);
  watch.snapshot([shock]);
  await edgeCount(watch.page, 2);
  watch.snapshot([shock], { gameOver: true, winnerSeat: 0 });
  await edgeCount(watch.page, 0);
  assert.deepEqual(watch.errors, []);
  await watch.page.close();
  console.log("PASS effect arrows: multiple targets and copies, stack overlap, mobile resize, inspection, public zones, spectator, resolution and redaction");
} finally { await browser.close(); }
