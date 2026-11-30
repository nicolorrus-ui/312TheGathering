// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chromium } from "playwright-core";

const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const players = ["Alice", "Bob"].map((name, seat) => ({ name, seat, life: 20, manaPool: [], status: "playing" }));
const roomId = "MOTION", identity = { name: "Grizzly Bears", setCode: "10e", collectorNumber: "268" };
const at = (zone, seat, objectId) => ({ zone, seat, objectId });
const card = (id, ownerSeat = 0) => ({ id, ownerSeat, controllerSeat: ownerSeat, visible: true, identity });
const spell = { id: "stack-4", identity, text: identity.name, controllerSeat: 0 };
const empty = () => ({ roomId, gameId: "motion-test", turn: 1, activeSeat: 0, prioritySeat: 0,
  step: "main1", players, stack: [], gameOver: false, zones: players.flatMap(({ seat }) =>
    ["library", "hand", "battlefield", "exile", "graveyard"].map((zone) => ({ zone, ownerSeat: seat, count: 0, cards: [] }))) });
const point = (rect) => [rect.x + rect.width / 2, rect.y + rect.height / 2];
const near = (a, b) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 3, `centers ${a} / ${b}`);

async function verifyStackPile(page, update, send, events) {
  const pile = page.getByRole("complementary", { name: "Spell and ability stack" });
  const object = (id) => pile.locator(`[data-stack-id="${id}"]`);
  const middle = { ...spell, id: "stack-5", identity: { name: "Prodigal Sorcerer" }, text: "Deal 1 damage to any target." };
  const newest = { ...spell, id: "stack-6", identity: { name: "Counterspell" }, text: "Counter target spell." };
  const push = (stack) => update({ ...empty(), stack });
  const inspect = page.getByRole("region", { name: "Card preview" });
  const collapse = page.getByRole("button", { name: "Collapse stack", exact: true });
  const expand = page.getByRole("button", { name: "Expand stack", exact: true });
  const settle = () => pile.evaluate(async (stack) => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(stack.closest(".stack-position").getAnimations({ subtree: true }).map((animation) => animation.finished));
  });
  const edge = async (id) => {
    const rect = await object(id).boundingBox();
    const [x, y] = [rect.x + 7, rect.y + rect.height / 2];
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-stack-id]")?.dataset.stackId,
      [x, y]), id, "the lower card must have a pointer-accessible edge");
    return [x, y];
  };
  assert.equal(await pile.getByText("Stack", { exact: true }).count(), 0);
  assert.ok(await object(spell.id).evaluate((button) => {
    for (let wrapper = button.parentElement; wrapper && !wrapper.matches(".table"); wrapper = wrapper.parentElement) {
      const css = getComputedStyle(wrapper);
      if (css.borderTopWidth !== "0px" || css.backgroundColor !== "rgba(0, 0, 0, 0)" || css.boxShadow !== "none") return false;
    }
    return true;
  }), "a lone stack card must not have a visible tray around it");

  let promptId = 0;
  for (const width of [1440, 390]) {
    promptId++;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    // Forge sends top first. Verify the actual pointer hit where all three card images overlap.
    push([newest, middle, spell]);
    await object(newest.id).waitFor();
    await settle();
    const [front, back] = await Promise.all([object(newest.id).boundingBox(), object(spell.id).boundingBox()]);
    assert.ok(front.x > back.x && Math.abs(front.y - back.y) < 2, "the newest card must be to the right");
    const overlap = Math.min(front.x + front.width, back.x + back.width) - Math.max(front.x, back.x);
    assert.ok(overlap > 2, "three stack cards should visibly overlap");
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-stack-id]")?.dataset.stackId,
      [Math.max(front.x, back.x) + overlap / 2, front.y + front.height / 2]);
    assert.equal(hit, newest.id, "the newest object must cover older spells and abilities");
    await page.mouse.move(...await edge(middle.id));
    const preview = page.locator('.card-hover-preview img[src*="name=prodigal+sorcerer"]');
    await preview.waitFor();
    const previewArt = await preview.boundingBox();
    const stackArt = await object(middle.id).locator(".stack-card-image").boundingBox();
    for (const dimension of ["width", "height"]) {
      assert.ok(Math.abs(stackArt[dimension] - previewArt[dimension] * .7) < 2,
        `stack art ${dimension} (${stackArt[dimension]}) should be 70% of the hover preview (${previewArt[dimension]})`);
    }
    await page.mouse.click(...await edge(middle.id));
    await inspect.getByText(middle.text, { exact: true }).waitFor();
    await inspect.getByRole("button", { name: "Close" }).click();

    const toggle = await collapse.boundingBox();
    assert.ok(toggle.y + toggle.height <= front.y + 1, "the toggle sits above the stack");
    assert.equal((await collapse.innerText()).trim(), ">");
    await collapse.click();
    await expand.waitFor();
    assert.equal((await expand.innerText()).trim(), "<");
    assert.equal(await expand.getAttribute("aria-expanded"), "false");
    assert.equal(await pile.count(), 0, "collapsed cards must leave the accessibility tree");
    const hitAfterCollapse = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-stack-id]")?.dataset.stackId,
      point(front));
    assert.equal(hitAfterCollapse, undefined, "a collapsed stack must release its hit area");
    push([middle, spell]);
    await page.locator('[data-stack-id="stack-6"]').waitFor({ state: "detached" });
    assert.equal(await expand.count(), 1, "resolving the top object keeps the stack collapsed");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 390) await expand.click();
    else await expand.press("Enter");
    await object(middle.id).waitFor();
    await settle();

    const target = { kind: "spell", objectId: spell.id, responseId: "target:0", label: spell.identity.name };
    send("rules.prompt", { roomId, gameId: empty().gameId, promptId, pending: true, supported: true,
      kind: "chooseBoardTargets", title: "Choose a target", minSelections: 1, maxSelections: 1, targets: [target],
      options: [], choices: [], cards: [], contextCards: [], orderItems: [], scryDestinations: [], damageTargets: [] });
    const choice = page.getByText("Choose a target", { exact: true });
    await choice.waitFor();
    assert.equal(await page.locator(".decision").count(), 0);
    const [[reply]] = await Promise.all([once(events, "response", { signal: AbortSignal.timeout(6000) }),
      page.mouse.click(...await edge(spell.id))]);
    assert.deepEqual(reply, { gameId: empty().gameId, promptId, responseId: "$submit", targetIds: [target.responseId] });
    send("rules.prompt", { roomId, gameId: empty().gameId, promptId, pending: false });
    await choice.waitFor({ state: "detached" });
    push([middle, spell]);
    await object(newest.id).waitFor({ state: "detached" });
    await settle();
    const center = point(await object(middle.id).boundingBox());
    await page.mouse.click(...center);
    await inspect.getByText(middle.text, { exact: true }).waitFor();
    await inspect.getByRole("button", { name: "Close" }).click();
  }
  const many = Array.from({ length: 36 }, (_, index) => ({ ...middle, id: `ability-${index}` }));
  push(many);
  const last = many.at(-1).id;
  await object(last).waitFor({ state: "attached" });
  await settle();
  await pile.hover();
  await page.mouse.wheel(0, 2000);
  await page.waitForFunction(() => {
    const stack = document.querySelector("[data-motion-zone=stack] aside");
    return stack.scrollLeft < 0 && Math.abs(stack.scrollLeft) + stack.clientWidth >= stack.scrollWidth - 2;
  });
  await page.mouse.click(...await edge(last));
  await inspect.getByText(middle.text, { exact: true }).waitFor();
  await inspect.getByRole("button", { name: "Close" }).click();
  assert.ok(await pile.evaluate((stack) => stack.scrollLeft < 0));
  await object(last).focus();
  await page.keyboard.press("Home");
  await page.waitForFunction(() => Math.abs(document.querySelector("[data-motion-zone=stack] aside").scrollLeft) < 1);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.stackId), many[0].id);
  await page.keyboard.press("End");
  await page.waitForFunction(() => {
    const stack = document.querySelector("[data-motion-zone=stack] aside");
    return Math.abs(stack.scrollLeft) + stack.clientWidth >= stack.scrollWidth - 2;
  });
  assert.equal(await page.evaluate(() => document.activeElement.dataset.stackId), last);
  push([newest, ...many]);
  await object(newest.id).waitFor({ state: "attached" });
  await settle();
  await page.waitForFunction(() => Math.abs(document.querySelector("[data-motion-zone=stack] aside").scrollLeft) < 1);
  const topCenter = point(await object(newest.id).boundingBox());
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-stack-id]")?.dataset.stackId,
    topCenter), newest.id, "a new spell should be in front and visible after scrolling deep into the stack");
  await collapse.click();
  push([]);
  await expand.waitFor({ state: "detached" });
  assert.equal(await collapse.count(), 0, "an empty stack has no toggle");
  push([spell]);
  await object(spell.id).waitFor();
  assert.equal(await collapse.getAttribute("aria-expanded"), "true");
  await settle();
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  // Pause real Web Animations so Chromium can measure the start, midpoint and landing.
  await page.addInitScript(() => {
    window.projectMaterialPoint = (card, [x, y]) => {
      const pin = document.createElement("i");
      pin.style.cssText = `position:absolute;pointer-events:none;width:0;height:0;left:${x}px;top:${y}px`;
      card.append(pin);
      const bounds = pin.getBoundingClientRect();
      pin.remove();
      return [bounds.x, bounds.y];
    };
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const run = animate.apply(this, args);
      if (this.matches(".moving-card, [data-returning], .card-release[data-motion-phase=exiting]")) run.pause();
      return run;
    };
  });
  await page.route("**/assets/cards/index.json", (r) => r.fulfill({ status: 404, body: "" }));
  await page.route("**/card-art?**", (r) => r.fulfill({ contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" fill="green"/></svg>' }));
  let socket, count = 0, connections = 0;
  const events = new EventEmitter();
  const moves = [];
  const send = (type, payload) => socket.send(JSON.stringify({ type, payload }));
  const update = (game, ...next) => {
    moves.push(...next.map(([from, to, castId]) => ({ id: ++count, from, to, castId })));
    send("rules.snapshot", { ...game, cardMoves: [...moves] });
  };
  const stack = () => ({ ...empty(), stack: [spell] });
  await page.routeWebSocket("**/ws", (ws) => {
    socket = ws;
    ws.onMessage((raw) => {
      const { type, payload, id } = JSON.parse(raw.toString());
      if (type === "rules.respond") events.emit("response", payload, id);
      if (type !== "session.hello") return;
      ++connections;
      send("session.welcome", { seat: 0, resumed: connections > 1, resumeToken: "motion-seat", roomId, forgeRulesAvailable: true });
      send("room.snapshot", { roomId, phase: "started", seats: players.map((p) => ({ occupied: true, displayName: p.name })) });
      const resumed = connections > 1 ? { ...garden, stack: [spell], transientStack: [trigger] } : stack();
      update(resumed, [at("hand", 0), at("stack", 0, spell.id)]);
      if (connections > 1) events.emit("resumed");
    });
  });
  await page.goto(url);
  await page.getByLabel("Player name").fill("Alice");
  await page.getByRole("button", { name: "Enter club" }).click();
  const tray = page.getByRole("complementary", { name: "Spell and ability stack" });
  const thumbnail = tray.getByRole("button", { name: identity.name });
  await thumbnail.waitFor();
  const ghost = page.locator(".moving-card");
  assert.equal(await ghost.count(), 0, "historical moves replayed at join");
  await verifyStackPile(page, update, send, events);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const [table, pile, image] = await Promise.all([page.locator(".table"), tray, thumbnail.locator("img")].map((e) => e.boundingBox()));
    assert.ok(pile.x > table.x + table.width / 2 && Math.abs(point(pile)[1] - page.viewportSize().height / 2) < 2);
    assert.ok(image.width >= 40 && image.height > image.width, "stack should show a portrait thumbnail");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 390) {
      const action = page.locator(".priority-actions .primary");
      await action.evaluate(button => button.scrollIntoView({ block: "center" }));
      const [control, stack] = await Promise.all([action.boundingBox(), tray.boundingBox()]);
      assert.ok(stack.y + stack.height <= control.y || control.y + control.height <= stack.y ||
        stack.x + stack.width <= control.x || control.x + control.width <= stack.x,
        "scrolling to the priority button keeps it clear of the stack");
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator(".table").evaluate((el) => { el.style.minHeight = "1650px"; window.scrollTo(0, 420); });
  const scrolled = await tray.boundingBox();
  assert.ok(Math.abs(point(scrolled)[1] - 480) < 2, "stack must remain centered when the battlefield scrolls");
  await page.locator(".table").evaluate((el) => { el.style.minHeight = ""; window.scrollTo(0, 0); });
  const finish = async () => {
    await ghost.evaluate((e) => e.getAnimations()[0].finish());
    await ghost.waitFor({ state: "detached" });
    assert.equal(await page.locator("[data-arriving]").count(), 0);
  };
  // Receiving the real stack entry preserves
  // its thumbnail and must not replay the inbound flight, even when the first flight is unfinished.
  const owned = card("card-81");
  const ownedHand = empty();
  Object.assign(ownedHand.zones.find((zone) => zone.zone === "hand" && zone.ownerSeat === 0), { count: 1, cards: [owned] });
  const origin = at("hand", 0, owned.id);
  const pending = { ...empty(), pendingCast: { id: "casting-81", controllerSeat: 0, identity, from: origin } };
  const pendingCard = tray.locator("[data-pending]");
  const paid = { ...spell, id: "stack-81", castId: "casting-81" };
  update(ownedHand);
  await page.locator('[data-card-id="card-81"]').waitFor();
  update(pending);
  await pendingCard.waitFor({ state: "attached" });
  assert.equal(await pendingCard.getAttribute("data-actionable"), "false");
  await ghost.waitFor();
  assert.equal(await ghost.getAttribute("data-to"), "stack");
  await finish();
  update(ownedHand);
  await ghost.waitFor();
  assert.equal(await ghost.getAttribute("data-from"), "stack");
  assert.equal(await ghost.getAttribute("data-to"), "hand");
  await finish();
  update(pending);
  await pendingCard.waitFor({ state: "attached" });
  await ghost.waitFor();
  await pendingCard.evaluate((el) => el.dataset.testContinuity = "before-payment");
  await ghost.evaluate((el) => el.dataset.testContinuity = "original-flight");
  update({ ...empty(), stack: [paid] }, [origin, at("stack", 0, paid.id), paid.castId]);
  await tray.locator('[data-stack-id="stack-81"]').waitFor({ state: "attached" });
  assert.equal(await tray.getByRole("button").count(), 1);
  assert.equal(await pendingCard.count(), 0);
  assert.equal(await tray.locator("[data-stack-id]").getAttribute("data-test-continuity"), "before-payment");
  assert.equal(await ghost.getAttribute("data-test-continuity"), "original-flight");
  await finish();

  // An observer learns the ordinary spell's public face when it enters the stack.
  // Its cancellation returns a back to the hand, without an identifiable hand slot.
  const unknownOrigin = at("hand", 1);
  update({ ...empty(), pendingCast: { id: "casting-82", controllerSeat: 1, from: unknownOrigin, identity } });
  await pendingCard.waitFor({ state: "attached" });
  await ghost.waitFor();
  await finish();
  update(empty());
  await ghost.waitFor();
  assert.equal(await ghost.getAttribute("data-to"), "hand");
  assert.ok(await ghost.evaluate((el) => el.classList.contains("card-back") && !el.textContent && !el.querySelector("img")));
  await finish();
  // A cast and its resolution can arrive together. The public announcement supplies
  // the exact stack source even though the hand source was anonymous all along.
  update({ ...empty(), pendingCast: { id: "casting-83", controllerSeat: 1, from: unknownOrigin, identity } });
  await pendingCard.waitFor({ state: "attached" });
  await ghost.waitFor();
  await finish();
  const resolved = empty();
  Object.assign(resolved.zones.find((zone) => zone.zone === "battlefield" && zone.ownerSeat === 1),
    { count: 1, cards: [card("card-83", 1)] });
  update(resolved, [unknownOrigin, at("stack", 1, "stack-83"), "casting-83"],
    [at("stack", 1, "stack-83"), at("battlefield", 1, "card-83")]);
  await ghost.waitFor();
  assert.equal(await ghost.getAttribute("data-from"), "stack");
  assert.equal(await ghost.getAttribute("data-to"), "battlefield");
  assert.equal(await ghost.count(), 1);
  await finish();
  // Public destinations use the exact visible card; hidden destinations expose only the pile.
  for (const [zone, seat, known] of [["hand", 0, true], ["hand", 1, false], ["library", 0, false],
    ["battlefield", 0, true], ["graveyard", 0, true], ["exile", 0, true]]) {
    update(stack());
    await thumbnail.waitFor();
    const from = point(await thumbnail.boundingBox());
    const result = empty();
    const pile = result.zones.find((z) => z.ownerSeat === seat && z.zone === zone);
    pile.count = 1;
    if (known) pile.cards = [card("card-4", seat)];
    update(result, [at("stack", 0, spell.id), at(zone, seat, known ? "card-4" : undefined)]);
    await ghost.waitFor();
    assert.equal(await tray.count(), 0);
    assert.equal(await ghost.evaluate((e) => e.classList.contains("card-back")), !known);
    assert.equal(await ghost.locator("img").count(), known ? 1 : 0);
    near(point(await ghost.boundingBox()), from);
    const target = known && (zone === "hand" || zone === "battlefield") ? page.locator('[data-card-id="card-4"]')
      : page.locator(`[data-motion-zone="${zone}"][data-seat="${seat}"]`);
    const to = point(await target.boundingBox());
    const sample = async (fraction) => {
      await ghost.evaluate((e, f) => {
        const animation = e.getAnimations()[0];
        animation.currentTime = animation.effect.getTiming().duration * f;
      }, fraction);
      return point(await ghost.boundingBox());
    };
    const mid = await sample(.4);
    assert.ok(Math.hypot(mid[0] - from[0], mid[1] - from[1]) > 5 && Math.hypot(mid[0] - to[0], mid[1] - to[1]) > 5);
    near(await sample(.999), to);
    await finish();
    update(result);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await ghost.count(), 0, "the next snapshot replayed a move");
  }
  function single(endpoint) {
    const game = empty();
    const zone = game.zones.find((z) => z.ownerSeat === endpoint.seat && z.zone === endpoint.zone);
    zone.count = 1;
    if (endpoint.objectId) zone.cards.push(card(endpoint.objectId, endpoint.seat));
    return game;
  }
  // Triggered and clicked abilities are independent stack objects; physical
  // card movement and a pointer release are both optional.
  const host = at("battlefield", 0, "garden");
  const garden = single(host);
  const trigger = { ...spell, sourceId: host.objectId, id: "garden-etb" };
  const gardenActivation = { ...trigger, id: "garden-activation" };
  const permanent = page.locator('.battlefield [data-card-id="garden"]');
  const flights = page.locator('[data-motion-phase="ability-to-stack"]');
  const measureAt = async (node, f) => {
    await node.evaluate((el, fraction) => {
      const run = el.getAnimations()[0], { delay, duration } = run.effect.getTiming();
      run.currentTime = delay + duration * fraction;
    }, f);
    return point(await node.boundingBox());
  };
  const finishAll = async () => {
    await ghost.evaluateAll(nodes => nodes.forEach(n => n.getAnimations()[0].finish()));
    await ghost.first().waitFor({ state: "detached" });
    assert.equal(await page.locator("[data-arriving]").count(), 0);
  };
  update(garden);
  await permanent.waitFor();
  update({ ...garden, stack: [gardenActivation, trigger] });
  await page.waitForFunction(() => document.querySelectorAll('[data-motion-phase="ability-to-stack"]').length === 2);
  for (const [i, item] of [trigger, gardenActivation].entries()) {
    const flight = flights.nth(i), thumb = tray.locator(`[data-stack-id="${item.id}"]`);
    near(await measureAt(flight, 0), point(await permanent.boundingBox()));
    await flight.locator("img").waitFor();
    near(await measureAt(flight, .9999), point(await thumb.boundingBox()));
  }
  assert.equal(await permanent.getAttribute("data-arriving"), null, "the source stays on the battlefield");
  update({ ...garden, stack: [gardenActivation, trigger] });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await flights.count(), 2);
  await finishAll();
  // A permanent and its ETB can appear in the very same snapshot. First the
  // real card finishes entering, then its ability departs from that position.
  const precursor = at("hand", 0, host.objectId);
  update(single(precursor));
  await page.locator('.own-hand [data-card-id="garden"]').waitFor();
  update({ ...garden, stack: [trigger] }, [precursor, host]);
  await flights.waitFor();
  const entry = page.locator('.moving-card[data-to="battlefield"]');
  assert.ok(await entry.count());
  assert.ok(await flights.evaluate(e => e.getAnimations()[0].effect.getTiming().delay > 0));
  near(await measureAt(entry, .9999), point(await permanent.boundingBox()));
  near(await measureAt(flights, 0), point(await permanent.boundingBox()));
  await finishAll();
  update(garden);
  await tray.locator("[data-stack-id]").first().waitFor({ state: "detached" });
  const oldOrigin = point(await permanent.boundingBox());
  const graveHost = at("graveyard", 0, host.objectId);
  update(single(graveHost), [host, graveHost]);
  await page.locator('.moving-card[data-to="graveyard"]').waitFor();
  update({ ...single(graveHost), stack: [trigger] });
  await flights.waitFor();
  near(await measureAt(flights, 0), oldOrigin);
  assert.equal(await ghost.count(), 2, "the death trigger must not absorb the move to the graveyard");
  await finishAll();
  // Rapid automatic passing can finish a trigger before the next actionable
  // snapshot. The publication keeps only a visual, never an interactive item.
  update(garden);
  await permanent.waitFor();
  const transient = { ...trigger, id: "transient" };
  update({ ...garden, transientStack: [transient] });
  await flights.waitFor();
  assert.equal(await tray.locator("[data-stack-id]").count(), 0);
  near(await measureAt(flights, 0), point(await permanent.boundingBox()));
  near(await measureAt(flights, .9999), point(await page.locator('[data-motion-zone="stack"]').boundingBox()));
  await finishAll();
  update({ ...garden, transientStack: [transient] });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await flights.count(), 0);
  // A triggered permanent can enter and leave within the same automatic
  // publication, with no battlefield card DOM in either snapshot.
  update(single(precursor));
  await page.locator('.own-hand [data-card-id="garden"]').waitFor();
  update({ ...single(graveHost), transientStack: [trigger] }, [precursor, host], [host, graveHost]);
  await flights.waitFor();
  assert.equal(await flights.getAttribute("data-from"), "battlefield");
  near(await measureAt(flights, 0), point(await page.locator('.battlefield.home').boundingBox()));
  assert.equal(await ghost.count(), 2);
  await finishAll();
  update(garden);
  await permanent.waitFor();
  update(empty(), [host, at("hand", 0)]);
  await ghost.waitFor();
  await finishAll();
  update({ ...empty(), stack: [{ ...trigger, id: "unlocated", identity: {} }] });
  await flights.waitFor();
  near(await measureAt(flights, 0), point(await page.locator('.own-info .player-life').boundingBox()));
  assert.equal(await flights.locator("img").count(), 0, "a hidden source must not identify its former battlefield position or face");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await flights.waitFor({ state: "detached" });
  update({ ...garden, transientStack: [transient], stack: [trigger] });
  await tray.locator(`[data-stack-id="${trigger.id}"]`).waitFor();
  assert.equal(await ghost.count(), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const faceDown = single(host);
  faceDown.zones.find(z => z.zone === "battlefield" && z.ownerSeat === 0).cards[0].faceDown = true;
  update({ ...faceDown, stack: [{ ...trigger, id: "hidden", identity: {}, text: "Face-down ability" }] });
  await flights.waitFor();
  assert.equal(await flights.locator("img").count(), 0);
  assert.equal(await flights.textContent(), "");
  await finishAll();
  for (const [from, to] of [[at("library", 0), at("hand", 0, "card-4")],
    [at("hand", 0, "card-4"), at("battlefield", 0, "card-4")],
    [at("hand", 0, "card-4"), at("graveyard", 0, "card-4")],
    [at("battlefield", 0, "card-4"), at("hand", 0, "card-4")]]) {
    update(single(from));
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const arrived = single(to);
    update(arrived, [from, to]);
    await ghost.waitFor();
    assert.equal(await ghost.locator("img").count(), from.objectId ? 1 : 0);
    if (to.zone === "battlefield") {
      arrived.zones.find((zone) => zone.zone === to.zone).cards[0].faceDown = true;
      update(arrived);
      await ghost.locator("img").waitFor({ state: "detached" });
      assert.equal(await ghost.textContent(), "");
    }
    await finish();
  }
  const anonymousHand = at("hand", 1), grave = at("graveyard", 1, "card-9"), board = at("battlefield", 1, "card-4");
  update(single(board));
  await page.locator('.away [data-card-id="card-4"]').waitFor();
  update(single(grave), [board, anonymousHand], [anonymousHand, grave]);
  await page.waitForFunction(() => document.querySelectorAll(".moving-card.card-back").length === 2);
  assert.equal(await ghost.locator("img").count(), 0, "an anonymous hand must not link two physical cards");
  await ghost.evaluateAll((cards) => cards.forEach((e) => e.getAnimations()[0].finish()));
  await ghost.first().waitFor({ state: "detached" });
  const hand = single(at("hand", 0, "card-4"));
  const held = at("hand", 0, "card-4"), onStack = at("stack", 0, spell.id), library = at("library", 0);
  update(hand);
  await page.locator('.own-hand [data-card-id="card-4"]').waitFor();
  update(stack(), [held, onStack]);
  await page.locator('.moving-card[data-to="stack"]').waitFor();
  await ghost.evaluate((e) => { e.getAnimations()[0].currentTime = 100; });
  const inFlight = point(await ghost.boundingBox());
  update(empty(), [onStack, library]);
  await page.locator('.moving-card[data-to="library"]').waitFor();
  near(point(await ghost.boundingBox()), inFlight);
  assert.equal(await ghost.evaluate((e) => e.getAnimations()[0].effect.getKeyframes().length), 3);
  await finish();
  update(hand);
  await page.locator('.own-hand [data-card-id="card-4"]').waitFor();
  update(empty(), [held, onStack], [onStack, library]);
  await ghost.waitFor();
  assert.equal(await ghost.evaluate((e) => e.getAnimations()[0].effect.getKeyframes().length), 3);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await ghost.waitFor({ state: "detached" });
  update(stack(), [library, onStack]);
  await thumbnail.waitFor();
  assert.equal(await ghost.count(), 0);
  assert.equal(await page.locator("[data-arriving]").count(), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  update(hand, [onStack, held]);
  await ghost.waitFor();
  await page.locator(".table").evaluate((el) => { el.style.minHeight = "1650px"; window.scrollTo(0, 300); });
  await ghost.waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-arriving]").count(), 0, "scrolling releases the card at its new screen position");
  await page.locator(".table").evaluate((el) => { el.style.minHeight = ""; window.scrollTo(0, 0); });
  send("rules.prompt", { roomId, gameId: hand.gameId, promptId: 9011, pending: true, supported: true, kind: "chooseAction",
    options: [{ kind: "cast", cardId: held.objectId, responseId: "cast", label: "Cast" }], targets: [], choices: [], cards: [] });
  const inHand = page.locator('.own-hand [data-card-id="card-4"][data-actionable="true"]');
  await inHand.dragTo(page.locator(".battlefield.away"));
  const returning = page.locator(".own-hand [data-returning]");
  await returning.waitFor();
  await returning.evaluate(card => {
    const run = card.getAnimations().find(animation => animation.id === "physical-card-return");
    run.pause();
    run.currentTime = 65;
    card.addEventListener("pointerdown", event => {
      const local = [event.offsetX, event.offsetY];
      card.testRegrab = { local, projected: window.projectMaterialPoint(card, local) };
    }, { capture: true, once: true });
  });
  const caught = point(await returning.boundingBox());
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-card-id]")?.dataset.cardId,
    caught), held.objectId, "the real button should travel with a returning card");
  await page.mouse.move(...caught);
  await page.mouse.down();
  const pressed = await returning.evaluate(card => card.testRegrab);
  near(pressed.projected, caught);
  await page.mouse.move(caught[0] + 8, caught[1]);
  const liftedAgain = page.locator(".floating-hand-card");
  await liftedAgain.waitFor();
  // The projected center of a tilted card's bounding rectangle can shift
  // while it lifts. The material point under the actual press must stay put.
  const grip = await liftedAgain.evaluate((el, local) => window.projectMaterialPoint(el, local), pressed.local);
  near(grip, [caught[0] + 8, caught[1]]);
  await page.mouse.move(...point(await page.locator(".battlefield.away").boundingBox()));
  await page.mouse.up();
  await returning.waitFor();
  update(single(at("hand", 0)));
  await returning.waitFor({ state: "detached" });
  assert.equal(await page.locator(".floating-hand-card, .own-hand img").count(), 0,
    "a cancelled drag must lose its face as soon as the viewer loses the hand card");
  // The server can take as long as needed to accept or reject a play. Keep
  // the released card at the pointer, and use that pose when the move arrives.
  update(hand);
  const priorityFor = (promptId, id, kind) => send("rules.prompt", { roomId, gameId: hand.gameId, promptId,
    pending: true, supported: true, kind: "chooseAction", targets: [], choices: [], cards: [],
    options: [{ kind, cardId: id, responseId: "use", label: "Use card" }] });
  const dropToPlay = async (button) => {
    await button.waitFor();
    const incoming = once(events, "response", { signal: AbortSignal.timeout(6000) });
    await button.dragTo(page.locator(".battlefield.home"));
    const [, request] = await incoming;
    const heldArt = page.locator(".card-release[data-motion-phase=pending]");
    await heldArt.waitFor();
    await heldArt.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
    assert.ok(await button.isHidden(), "source must stay visually reserved until the reply");
    return { request, center: point(await heldArt.boundingBox()) };
  };
  priorityFor(9012, held.objectId, "cast");
  const rejected = await dropToPlay(inHand);
  socket.send(JSON.stringify({ type: "error", id: rejected.request, payload: { code: "bad_response", message: "Choice expired" } }));
  await returning.waitFor();
  assert.equal(await page.locator(".card-release").count(), 0);
  await returning.evaluate((el) => el.getAnimations()[0].finish());
  await returning.waitFor({ state: "detached" });
  priorityFor(9013, held.objectId, "cast");
  const accepted = await dropToPlay(inHand);
  send("rules.responded", { accepted: true });
  update({ ...empty(), pendingCast: { id: "casting-drop", controllerSeat: 0, identity, from: held } });
  await ghost.waitFor();
  near(point(await ghost.boundingBox()), accepted.center);
  assert.equal(await page.locator(".card-release").count(), 0);
  await finish();
  update(hand);
  await ghost.waitFor();
  assert.equal(await ghost.getAttribute("data-to"), "hand");
  await finish();

  // A legal activation can put an ability onto the stack without moving the
  // graveyard card at all. Only the native stack source can claim its release.
  const fromGrave = at("graveyard", 0, "card-7"), graveHand = single(fromGrave);
  graveHand.externalPlayables = [{ id: "grant-7", objectId: "card-7", zone: "graveyard", permissionSeat: 0,
    card: card("card-7"), operations: ["activateAbility"] }];
  update(graveHand);
  priorityFor(9014, "card-7", "activateAbility");
  const activation = await dropToPlay(page.locator('.own-hand [data-card-id="card-7"][data-actionable=true]'));
  update({ ...graveHand, stack: [{ ...spell, id: "activated-7", sourceId: "card-7" }] });
  await ghost.waitFor();
  near(point(await ghost.boundingBox()), activation.center);
  assert.equal(await ghost.getAttribute("data-to"), "stack");
  assert.equal(await page.locator(".card-release").count(), 0);
  await finish();
  // The seat can lose its permission after release but before any movement.
  // Redact a flying face on the very next undisclosed snapshot.
  update(graveHand);
  priorityFor(9015, "card-7", "activateAbility");
  await dropToPlay(page.locator('.own-hand [data-card-id="card-7"][data-actionable=true]'));
  update(single(fromGrave));
  const revoked = page.locator(".card-release[data-motion-phase=exiting]");
  await revoked.waitFor();
  assert.equal(await revoked.locator("img").count(), 1);
  update(single(at("graveyard", 0)));
  await revoked.locator("img").waitFor({ state: "detached" });
  assert.equal(await revoked.textContent(), "");
  await revoked.evaluate((el) => el.getAnimations()[0].finish());
  await revoked.waitFor({ state: "detached" });

  // Discarding a card can grant a use of that same physical object. Its
  // real zone movement and its new left-hand projection must take turns.
  update(hand);
  await page.locator('.own-hand [data-card-id="card-4"]').waitFor();
  const grant = { ...graveHand.externalPlayables[0], id: "fresh-4", objectId: held.objectId, card: card(held.objectId) };
  const arrivedGrave = single(at("graveyard", 0, held.objectId));
  arrivedGrave.externalPlayables = [grant];
  update(arrivedGrave, [held, at("graveyard", 0, held.objectId)]);
  await ghost.waitFor();
  assert.equal(await ghost.getAttribute("data-to"), "graveyard");
  const newGrant = page.locator(`.own-hand [data-card-id="${held.objectId}"]`);
  await newGrant.waitFor({ state: "attached" });
  assert.ok(await newGrant.evaluate((el) => el.hasAttribute("data-arriving")), "defer duplicate grant while its real card is travelling");
  await finish();
  await newGrant.waitFor();

  // A failed independent spell printing still leaves the actual generated
  // spell's name, cost, type and rules legible in both fan and inspection.
  const independent = { name: "Ancestral Recall", setCode: "", collectorNumber: "", token: true };
  await page.route("**/card-art?**", (route) =>
    new URL(route.request().url()).searchParams.get("name") === "ancestral recall"
      ? route.fulfill({ status: 404, body: "" }) : route.fallback());
  const prepared = { ...card("prepared"), typeLine: "Instant", oracle: "Target player draws three cards.", identity: independent };
  const drawn = empty();
  Object.assign(drawn.zones.find((zone) => zone.ownerSeat === 0 && zone.zone === "exile"), { count: 1, cards: [prepared] });
  drawn.externalPlayables = [{ ...grant, id: "prepared:7", objectId: prepared.id, zone: "exile",
    preparedSourceId: "emeritus", operations: ["cast"], card: prepared, manaCost: "{U}" }];
  update(drawn);
  const spellFace = page.locator('.own-hand [data-card-id="prepared"]');
  const printed = spellFace.locator(".card-spell-face");
  for (const text of [independent.name, prepared.typeLine, prepared.oracle, "{U}"]) {
    await printed.getByText(text, { exact: true }).waitFor();
  }
  await spellFace.click({ button: "right" });
  await page.locator(".inspection .card-spell-face").getByText(prepared.oracle).waitFor();
  await page.locator(".inspection").getByRole("button", { name: "Close" }).click();
  await Promise.all([once(events, "resumed", { signal: AbortSignal.timeout(6000) }),
    socket.close({ code: 1001, reason: "exercise resumption" })]);
  await thumbnail.waitFor();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await ghost.count(), 0, "reconnecting should not replay the server's recent history");
  assert.deepEqual(errors, []);
  console.log("PASS stack pile, ETB and activation flights, transient stack, pending release and rejection, zone flights, privacy, reconnect and reduced motion");
} finally {
  await browser.close();
}
