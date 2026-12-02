// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const output = process.env.CLUB_TEST_SCREENSHOTS;
const roomId = "LAYOUT", gameId = "battlefield-fit";
const players = ["Alice", "Bob"].map((name, seat) => ({ seat, name, life: 20, manaPool: [], status: "playing" }));
const lands = ["Forest", "Plains", "Island", "Mountain"];
const make = (id, name, seat, fields = {}) => ({
  id, visible: true, identity: { name, setCode: "", collectorNumber: "" }, ownerSeat: seat, controllerSeat: seat, ...fields,
});
function cards(seat, crowded) {
  const result = [];
  for (let i = 0; i < (crowded ? 12 : 1); i++) {
    result.push(make(`land-${seat}-${i}`, lands[i % lands.length], seat, { land: true, tapped: i % 4 === 1, typeLine: "Basic Land" }));
  }
  for (let i = 0; i < (crowded ? 9 : 1); i++) {
    const name = i % 3 ? "Squirrel" : "Grizzly Bears";
    const creature = make(`creature-${seat}-${i}`, name, seat, { creature: true, power: "2", toughness: "2",
      tapped: i % 4 === 2, typeLine: "Creature" });
    creature.identity.token = name === "Squirrel";
    result.push(creature);
  }
  if (crowded) {
    for (const [i, name] of ["Jace, the Mind Sculptor", "Liliana of the Veil"].entries()) {
      result.push(make(`walker-${seat}-${i}`, name, seat, { typeLine: "Legendary Planeswalker", counters: [{ name: "LOYALTY", value: 3 + i }] }));
    }
    result.push(make(`utility-${seat}`, "Bone Saw", seat, { typeLine: "Artifact — Equipment" }));
    result.push(make(`gear-${seat}`, "Bone Saw", seat, { typeLine: "Artifact — Equipment", attachedTo: `creature-${seat}-0` }));
    result.push(make(`aura-${seat}`, "Pacifism", seat, {
      controllerSeat: 1 - seat, typeLine: "Enchantment — Aura", attachedTo: `creature-${seat}-0`,
    }));
  }
  return result;
}

// Check real pointer hit testing across each displayed card, including thin exposed
// edges on rotated and overlapping cards. This never scrolls an offscreen card into view.
function geometry() {
  return [...document.querySelectorAll(".battlefield")].map(field => {
    const bounds = field.getBoundingClientRect();
    const rows = [...field.querySelectorAll(".field-row")];
    const items = [...field.querySelectorAll("button.table-card")].map(button => {
      const r = button.getBoundingClientRect();
      const x0 = Math.max(0, bounds.left, r.left), x1 = Math.min(innerWidth, bounds.right, r.right);
      const y0 = Math.max(0, bounds.top, r.top), y1 = Math.min(innerHeight, bounds.bottom, r.bottom);
      const hit = (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1 && button.contains(document.elementFromPoint(x, y));
      let x = (x0 + x1) / 2, y = (y0 + y1) / 2, point;
      if (hit(x, y)) point = [x, y];
      else for (y = Math.ceil(y0 + 1); y < y1 && !point; y += 3)
        for (x = Math.ceil(x0 + 1); x < x1; x += 3) if (hit(x, y)) { point = [x, y]; break; }
      const loyalty = button.querySelector("[data-loyalty]");
      let loyaltyVisible;
      if (button.dataset.cardId.startsWith("walker-")) {
        loyaltyVisible = false;
        if (loyalty) {
          const b = loyalty.getBoundingClientRect();
          loyaltyVisible = [0.2, 0.5, 0.8].every(f => hit(b.left + b.width * f, b.top + b.height / 2));
        }
      }
      return { id: button.dataset.cardId, width: button.offsetWidth, height: button.offsetHeight, point, loyaltyVisible };
    });
    const scrolls = [field, ...rows].filter(el => {
      const css = getComputedStyle(el);
      return (el === field || ["auto", "scroll"].includes(css.overflowX)) && el.scrollWidth > el.clientWidth + 1
        || (el === field || ["auto", "scroll"].includes(css.overflowY)) && el.scrollHeight > el.clientHeight + 1;
    });
    return { seat: field.dataset.seat, fieldWidth: Math.round(bounds.width), fieldHeight: Math.round(bounds.height),
      scrolls: scrolls.map(el => [el.dataset.fieldGroup ?? "field", el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]), items };
  });
}

async function traverse(page, seat, visit) {
  const field = page.locator(`.battlefield[data-seat="${seat}"]`);
  const next = field.getByRole("button", { name: "Next battlefield page" });
  const previous = field.getByRole("button", { name: "Previous battlefield page" });
  while (await previous.count() && await previous.isEnabled()) await previous.click();
  let index = 0;
  for (;;) {
    const measured = (await page.evaluate(geometry)).find(f => f.seat === String(seat));
    if (await visit(measured, ++index)) return true;
    if (!await next.count() || !await next.isEnabled()) return false;
    await next.click();
  }
}

async function clickCenter(page, button) {
  await button.and(page.locator(":enabled")).waitFor();
  const point = await button.evaluate(element => {
    const r = element.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    return element.contains(document.elementFromPoint(x, y)) ? [x, y] : null;
  });
  const label = await button.getAttribute("aria-label") ?? await button.textContent();
  assert.ok(point, "the center of " + label + " must be clickable");
  await page.mouse.click(...point);
}

const layouts = [
  ["home-heavy", 1440, 900, true, false], ["away-heavy", 1440, 900, false, true],
  ["both-heavy", 1440, 900, true, true], ["laptop", 1024, 720, true, true], ["narrow", 390, 844, true, true],
  ["watch", 1440, 900, true, true, true], ["watch-narrow", 390, 844, true, false, true],
  ["stack", 1440, 900, true, true, false, true],
  ["landscape-stack", 844, 390, false, false, false, true], ["small-landscape-stack", 568, 320, false, false, false, true],
];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const issues = [];
async function check([label, width, height, home, away, watch, stack]) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const fields = [cards(0, home), cards(1, away)];
    const zones = fields.flatMap((entries, seat) => [{ zone: "battlefield", ownerSeat: seat, count: entries.length, cards: entries },
      { zone: "hand", ownerSeat: seat, count: 5, cards: !seat || watch ? ["Ponder", "Plains", "Lightning Bolt", "Birds of Paradise", "Brainstorm"]
        .map((name, i) => make(`hand-${seat}-${i}`, name, seat)) : [] }]);
    if (!watch) zones.push({ zone: "sideboard", ownerSeat: 0, count: 1, cards: [make("reserve", "Forest", 0)] });
    if (label === "narrow") zones.push({ zone: "command", ownerSeat: 0, count: 1, cards: [make("companion", "Jegantha, the Wellspring", 0)] });
    const game = { roomId, gameId, players, zones, turn: 7, activeSeat: 0, prioritySeat: 0, gameOver: false, step: "main1",
      stack: stack ? [{ id: "spell", controllerSeat: 1, identity: { name: "Swords to Plowshares" }, text: "Swords to Plowshares" }] : [] };
    const room = { roomId, name: "Club duel", phase: "started", seats: players.map(p => ({ occupied: true, displayName: p.name })),
      liveDeckLists: players.map(p => ({ seat: p.seat, name: p.seat ? "Bant" : "Selesnya", mainboard: [{ count: 8, name: "Forest", setCode: "", collectorNumber: "" }], sideboard: [] })) };
    let send;
    const events = new EventEmitter();
    await page.routeWebSocket("**/ws", socket => {
      send = (type, payload) => socket.send(JSON.stringify({ type, payload }));
      socket.onMessage(raw => {
        const { type, payload } = JSON.parse(raw.toString());
        if (type === "rules.respond") events.emit("response", payload);
        if (type !== "session.hello") return;
        send("session.welcome", { roomId, seat: 0, role: watch ? "spectator" : "player", resumeToken: "test-seat", resumed: true, forgeRulesAvailable: true });
        send("room.snapshot", room); send("rules.snapshot", game);
      });
    });
    await page.route("**/assets/cards/index.json", route => route.fulfill({ json: { version: 1, printings: {}, names: {} } }));
    const artDirectory = process.env.CLUB_TEST_ART_DIR;
    await page.route("**/card-art?**", route => {
      if (!artDirectory) return route.fulfill({ status: 404, body: "" });
      const name = new URL(route.request().url()).searchParams.get("name");
      return route.fulfill({ path: join(artDirectory, name + ".jpg"), contentType: "image/jpeg" });
    });
    await page.goto(watch ? url + "/?watch=" + roomId : url);
    if (!watch) {
      await page.getByLabel("Player name").fill("Alice");
      await page.getByRole("button", { name: "Enter club" }).click();
    }
    await page.locator(".battlefield.away .table-card").first().waitFor();
    if (watch) await page.getByRole("complementary", { name: "Registered decklists" }).waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    if (output) {
      await mkdir(output, { recursive: true });
      if (artDirectory) {
        await page.waitForFunction(() => [...document.querySelectorAll(".battlefield .table-card")].every(button => {
          const image = button.querySelector("img");
          return image?.complete && image.naturalWidth > 0;
        }));
        await page.locator(".battlefield img, .hand img").evaluateAll(images => Promise.all(images.map(i => i.decode())));
      }
      await page.screenshot({ path: join(output, label + ".png"), animations: "disabled" });
    }
    if (width === 390 && !watch) {
      await clickCenter(page, page.getByRole("button", { name: "Sideboard 1", exact: true }));
      const contents = page.getByRole("region", { name: "Zone contents" });
      await contents.getByRole("button", { name: "Forest", exact: true }).waitFor();
      await contents.getByRole("button", { name: "Close" }).click();
      const open = page.getByRole("button", { name: "Show turn phases" });
      const stop = page.getByRole("button", { name: "My turn · Upkeep stop" });
      await open.click();
      const before = await stop.getAttribute("aria-pressed");
      await stop.click();
      assert.notEqual(await stop.getAttribute("aria-pressed"), before);
      await page.keyboard.press("Escape");
      await stop.waitFor({ state: "hidden" });
      await page.getByRole("switch", { name: "Hold priority" }).click({ trial: true });
    }
    if (width === 390 && watch) {
      const toggle = page.getByRole("button", { name: "Decklists" });
      await toggle.click();
      await page.getByRole("tab", { name: "Bob" }).click();
      await page.getByRole("tabpanel", { name: "Bob" }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
        "opening a spectator decklist keeps the page inside the viewport");
      await toggle.click();
    }
    const fieldsMeasured = [];
    for (const seat of [1, 0]) {
      const items = [], scrolls = [];
      let pages, fieldWidth, fieldHeight;
      await traverse(page, seat, (measured, index) => {
        pages = index;
        ({ fieldWidth, fieldHeight } = measured);
        items.push(...measured.items);
        scrolls.push(...measured.scrolls);
      });
      fieldsMeasured.push({ seat, items, scrolls, fieldWidth, fieldHeight, pages });
    }
    const summary = fieldsMeasured.map(f => ({ seat: f.seat, width: f.fieldWidth, height: f.fieldHeight, size: [f.items[0]?.width, f.items[0]?.height],
      count: f.items.length, pages: f.pages, obscuredLoyalty: f.items.filter(c => c.loyaltyVisible === false).map(c => c.id), unreachable: f.items.filter(c => !c.point).map(c => c.id), scrolls: f.scrolls }));
    const documentSize = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    console.log(JSON.stringify({ label, viewport: [width, height], documentSize, fields: summary }));
    if (output) await writeFile(join(output, label + ".json"), JSON.stringify({ label, width, height, documentSize, fields: summary }, null, 2));
    if (documentSize[0] > width + 1 || documentSize[1] > height + 1) issues.push(label + ": page exceeds viewport");
    if (width >= 1000 && home !== away) {
      const crowdedSeat = home ? 0 : 1;
      const crowded = fieldsMeasured.find(f => f.seat === crowdedSeat);
      const sparse = fieldsMeasured.find(f => f.seat !== crowdedSeat);
      if (crowded.fieldHeight <= sparse.fieldHeight || crowded.pages !== 1) issues.push(label + ": crowded battlefield did not gain space");
    }
    for (const f of fieldsMeasured) {
      const seen = f.items.map(c => c.id).sort();
      const expected = fields[f.seat].map(c => c.id).sort();
      if (JSON.stringify(seen) !== JSON.stringify(expected) || f.scrolls.length || f.items.some(c => !c.point)) issues.push(label + ": field " + f.seat);
      if (f.items.some(c => c.loyaltyVisible === false)) issues.push(label + ": obscured loyalty in field " + f.seat);
    }
    if (errors.length) issues.push(...errors);
    if (!watch && summary.every(f => !f.unreachable.length && !f.scrolls.length)) {
      // Make Forge-provided objects selectable, then use real pointer clicks on an attachment,
      // a token and a tapped land. Confirm the specific IDs that actually reached the wire.
      const all = fields.flat();
      const crowdedSeat = home ? 0 : 1;
      const ids = home || away ? [`aura-${crowdedSeat}`, `creature-${crowdedSeat}-1`, `land-${crowdedSeat}-1`] : ["creature-1-0", "land-1-0"];
      const targets = all.map(c => ({ kind: "card", objectId: c.id, responseId: c.id, name: c.identity.name, label: c.identity.name }));
      if (stack) targets.push({ kind: "spell", objectId: "spell", responseId: "stack-spell", label: "Swords to Plowshares" });
      send("rules.prompt", { roomId, gameId, promptId: 1, pending: true, supported: true, kind: "chooseBoardTargets", title: "Choose permanents",
        minSelections: 0, maxSelections: ids.length + (stack ? 1 : 0), options: [], choices: [], cards: [], contextCards: [], targets });
      await page.getByRole("status", { name: "Battlefield choice" }).waitFor();
      for (const id of ids) {
        const clicked = await traverse(page, crowdedSeat, async measured => {
          const point = measured.items.find(c => c.id === id)?.point;
          if (!point) return false;
          await page.mouse.click(...point);
          return true;
        });
        assert.ok(clicked, "target remains under the pointer on " + label + ": " + id);
        assert.equal(await page.locator(`button[data-card-id="${id}"]`).getAttribute("aria-pressed"), "true");
      }
      if (stack) {
        assert.equal(await page.getByRole("button", { name: "Collapse stack" }).getAttribute("aria-expanded"), "true");
        const spell = page.getByRole("button", { name: "Swords to Plowshares", exact: true });
        await clickCenter(page, spell);
        assert.equal(await spell.getAttribute("aria-pressed"), "true");
      }
      const [[selection]] = await Promise.all([once(events, "response", { signal: AbortSignal.timeout(5000) }),
        clickCenter(page, page.getByRole("button", { name: "Confirm", exact: true }))]);
      assert.deepEqual(selection.targetIds, stack ? [...ids, "stack-spell"] : ids);
      if (stack && height <= 390) {
        send("rules.prompt", { roomId, gameId, promptId: 2, pending: true, supported: true, kind: "chooseAction",
          options: [{ kind: "pass", responseId: "$pass", label: "Pass priority" }], choices: [], targets: [], cards: [] });
        const [[pass]] = await Promise.all([once(events, "response", { signal: AbortSignal.timeout(5000) }),
          clickCenter(page, page.getByRole("button", { name: "Pass priority", exact: true }))]);
        assert.deepEqual(pass, { gameId, promptId: 2, responseId: "$pass" });
      }
    }
  } finally { await context.close(); }
}
try {
  for (const layout of layouts) {
    try { await check(layout); }
    catch (error) { issues.push(layout[0] + ": " + error.message); }
  }
  assert.deepEqual(issues, []);
} finally { await browser.close(); }
