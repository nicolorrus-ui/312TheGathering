// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { checkGroupGap } from "./arc-gap.mjs";

// Feed successive recipient snapshots while actual pointer input is in flight.
// Real rules, payment, and permission expiry are covered in live-physical-hand.
export async function checkArcLifecycle({ page, game, send, prompt, responses }) {
  const arc = page.locator(".own-hand .physical-arc");
  const slots = arc.locator("[data-arc-id]:not([data-arc-phase=exiting])");
  const slot = (id) => arc.locator(`[data-arc-id="${id}"]`);
  const exiting = arc.locator("[data-arc-phase=exiting]");
  const center = async (loc) => {
    const r = await loc.boundingBox();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const select = (id) => slot(id).locator("[data-card-id]");
  const record = (id, zone, name) => ({ id, objectId: id + "-object", zone, permissionSeat: 0, operations: ["cast"],
    card: { id: id + "-object", identity: { name }, ownerSeat: 0, controllerSeat: 0, visible: true } });
  const a = record("grave-A", "graveyard", "Faithless Looting"), b = record("exile-A", "exile", "Light Up the Stage");
  const c = record("grave-B", "graveyard", "Faithless Looting");
  function update(rows, normal = game.zones.find((z) => z.zone === "hand").cards) {
    const zones = game.zones.map((z) => z.zone === "hand" ? { ...z, cards: normal, count: normal.length } : z);
    for (const zone of ["exile", "graveyard"]) {
      const cards = [a, b, c].filter((r) => r.zone === zone).map((r) => r.card);
      zones.push({ zone, ownerSeat: 0, cards, count: cards.length });
    }
    send("rules.snapshot", { ...game, externalPlayables: rows, zones });
  }
  const frames = (n) => page.evaluate((n) => new Promise((resolve) => {
    function next() { if (--n <= 0) resolve(); else requestAnimationFrame(next); }
    requestAnimationFrame(next);
  }), n);
  const order = () => slots.evaluateAll((nodes) => nodes.map((el) => [el.dataset.arcGroup, el.dataset.arcId]));
  const screenX = async (id) => (await center(select(id))).x;
  async function startDrag(id) {
    const pos = await center(select(id));
    await page.mouse.move(pos.x, pos.y);
    await page.mouse.down();
    await page.mouse.move(pos.x, pos.y - 17);
    await page.locator(".floating-hand-card").waitFor();
  }
  const resting = () => page.waitForFunction(() =>
    !document.querySelector('.physical-arc [data-arc-phase=entering], .physical-arc [data-arc-phase=exiting]'));
  const close = (x, y, margin, why) => assert(Math.abs(x - y) <= margin, why + " " + [x, y]);
  const original = game.zones.find((z) => z.zone === "hand").cards;
  await page.mouse.move(10, 12);
  const sent = responses.length;
  // Hovering the bottom edge lifts the artwork out from under the pointer.
  // Tiny physical motion at its original spot must not lower and lift it again.
  const last = select(original.at(-1).id);
  const bottom = await last.evaluate((el) => {
    const box = el.getBoundingClientRect();
    for (let i = 2; i < 20; i += 2) {
      const y = box.bottom - i;
      for (let x = box.left + box.width * .45; x < box.right; x += 2) {
        if ([x, x + 1].every(px => el.contains(document.elementFromPoint(px, y)))) return { x, y };
      }
    }
    throw Error("Expected an exposed point at the lower card edge");
  });
  await page.mouse.move(bottom.x, bottom.y);
  const raised = slot(original.at(-1).id);
  await page.waitForFunction(id => {
    const row = document.querySelector(`.physical-arc [data-arc-id="${id}"]`);
    return row?.hasAttribute("data-arc-hover") && !row.hasAttribute("data-arc-moving");
  }, original.at(-1).id);
  for (const offset of [1, 0, 1]) {
    await page.mouse.move(bottom.x + offset, bottom.y);
    assert.notEqual(await raised.getAttribute("data-arc-hover"), null, "lower edge retains the hover");
  }
  await page.mouse.move(10, 12);
  await frames(2);
  // Observe the first committed frame in-page. Under CI load a round-trip
  // through Playwright can already span the entire entry animation.
  await arc.evaluate((root, id) => { root.firstArcFrame = new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      const row = root.querySelector(`[data-arc-id="${id}"]`);
      const card = row?.querySelector("[data-card-id]");
      if (!card) return;
      observer.disconnect();
      const r = card.getBoundingClientRect();
      resolve({ x: r.x + r.width / 2, phase: row.dataset.arcPhase });
    });
    observer.observe(root, { childList: true, subtree: true });
  }); }, a.id);
  update([a]);
  const entered = await arc.evaluate((root) => root.firstArcFrame);
  await select(a.id).waitFor({ state: "attached" });
  await resting();
  const settled = await screenX(a.id);
  assert(settled - entered.x > 40, `external entry from ${entered.x} (${entered.phase}) to ${settled}`);
  update([a, b, c]);
  await select(c.id).waitFor({ state: "attached" });
  await resting();
  const current = await order();
  assert.deepEqual(current.slice(0, 3).map(([group]) => group), ["external", "external", "external"]);
  assert.equal(current[2][1], a.id, "new grants enter ahead of retained grants");
  assert.deepEqual(current.slice(3).map(([group]) => group), original.map(() => "hand"));
  const count = await slots.count();
  const handSlots = arc.locator("[data-arc-group=hand]");
  for (const dims of ["width", "height"]) {
    const boxA = await slot(a.id).boundingBox(), boxHand = await handSlots.first().boundingBox();
    close(boxA[dims], boxHand[dims], 2, "shared physical dimensions");
  }
  prompt("chooseAction", { options: [{ kind: "cast", cardId: a.objectId, responseId: "cast-from-grave", label: "Cast" }] });
  await select(a.id).and(page.locator('[data-actionable="true"]')).waitFor();
  await startDrag(a.id);
  const far = await center(handSlots.last());
  await page.mouse.move(far.x, far.y, { steps: 6 });
  await page.mouse.up();
  await page.locator(".floating-hand-card").waitFor({ state: "detached" });
  assert.deepEqual(await order(), current, "external cards cannot join the hand");
  assert.equal(responses.length, sent);

  // Revoke during a grab, then restore before the outgoing spring reaches the edge.
  await page.waitForFunction(() => !document.querySelector(".physical-arc [data-returning]"));
  await startDrag(a.id);
  const field = await center(page.locator(".battlefield.home"));
  await page.mouse.move(field.x, field.y, { steps: 5 });
  update([b, c]);
  await slot(a.id).and(exiting).waitFor({ state: "attached" });
  assert.equal(await slots.count(), count - 1);
  await page.mouse.up();
  assert.equal(responses.length, sent, "revocation immediately disables the old response ID");
  update([a, b, c]);
  await select(a.id).waitFor({ state: "attached" });
  await resting();
  assert.equal(await slot(a.id).count(), 1, "revived permission reuses one physical card");
  assert.equal(await slots.count(), count);
  update([a, b, c], []);
  await handSlots.first().waitFor({ state: "detached" });
  await frames(42);
  const xs = await Promise.all([a, b, c].map((row) => screenX(row.id)));
  close((Math.max(...xs) + Math.min(...xs)) / 2, (await center(arc)).x, 5, "external-only arc is centered");
  await select(b.id).evaluate((el) => {
    window.arcExitXs = [];
    function sample() {
      if (!el.isConnected) return;
      const box = el.getBoundingClientRect();
      window.arcExitXs.push(box.x + box.width / 2);
      requestAnimationFrame(sample);
    }
    sample();
  });
  update([], original);
  await resting();
  await select(b.id).waitFor({ state: "detached" });
  const exitXs = await page.evaluate(() => window.arcExitXs);
  assert(exitXs[0] - Math.min(...exitXs) > 40, "revoked card travels left");
  await resting();
  assert.equal(await slots.count(), original.length);

  await page.emulateMedia({ reducedMotion: "reduce" });
  update([c]);
  await select(c.id).waitFor();
  await frames(2);
  assert.equal(await arc.locator("[data-arc-phase=entering]").count(), 0);
  update([], original);
  await select(c.id).waitFor({ state: "detached" });
  assert.equal(responses.length, sent);
  // Touch input can reorder without priority or a legal spell. Dropping outside
  // either the hand or an authorized battlefield leaves that order unchanged.
  prompt("chooseAction", { options: [] });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  try {
    const normal = await handSlots.locator("[data-card-id]").evaluateAll((els) => els.map((el) => el.dataset.cardId));
    const last = await center(handSlots.last());
    const firstBox = await handSlots.first().boundingBox();
    const end = { x: firstBox.x + firstBox.width * .1, y: firstBox.y + firstBox.height * .5 };
    const touch = (type, point) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: point ? [{ ...point, radiusX: 2, radiusY: 2, id: 1 }] : [],
    });
    await touch("touchStart", last);
    await touch("touchMove", { x: last.x - 4, y: last.y });
    assert.equal(await page.locator(".floating-hand-card").count(), 0, "touch threshold");
    await touch("touchMove", { x: last.x - 15, y: last.y });
    await page.locator(".floating-hand-card").waitFor();
    await touch("touchMove", { x: last.x, y: last.y - 190 });
    await touch("touchMove", end);
    await touch("touchEnd");
    await frames(2);
    const observed = () => handSlots.locator("[data-card-id]").evaluateAll((els) => els.map((el) => el.dataset.cardId));
    assert.deepEqual(await observed(), [normal.at(-1), ...normal.slice(0, -1)]);
    const sorted = await observed();
    const top = { x: 8, y: 40 };
    await touch("touchStart", await center(handSlots.last()));
    await touch("touchMove", top);
    await touch("touchEnd");
    await frames(2);
    assert.deepEqual(await observed(), sorted);
    assert.equal(responses.length, sent);
  } finally { await cdp.detach(); }
  // The original zone viewer also acts as a selection surface for Forge. A
  // card whose proactive cast moved into the arc can still be a target or cost.
  update([a]);
  await select(a.id).waitFor();
  for (const kind of ["chooseBoardTargets", "chooseCards"]) {
    const target = kind === "chooseBoardTargets";
    const panel = page.locator(".decision");
    prompt(kind, target ? {
      minSelections: 1, maxSelections: 1, includesOtherZones: true,
      targets: [{ kind: "card", objectId: a.objectId, responseId: "grave-target", label: "Faithless Looting" }],
    } : { minCardSelections: 1, maxCardSelections: 1, includesOtherZones: true,
      cards: [{ id: a.objectId, name: "Faithless Looting" }] });
    await panel.waitFor();
    await panel.getByRole("button", { name: "Minimize" }).click();
    await page.locator('.zone-button[data-motion-zone="graveyard"][data-seat="0"]').click();
    const viewer = page.getByRole("region", { name: "Zone contents" });
    const choice = viewer.locator(`[data-card-id="${a.objectId}"]`);
    assert.equal(await choice.getAttribute("data-actionable"), "true");
    await choice.click();
    assert.equal(await choice.getAttribute("aria-pressed"), "true");
    await viewer.getByRole("button", { name: "Close" }).click();
    await panel.getByRole("button", { name: "Expand" }).click();
    const before = responses.length;
    await panel.getByRole("button", { name: "Confirm", exact: true }).click();
    await frames(2);
    assert.equal(responses.length, before + 1);
    assert.deepEqual(target ? responses.at(-1).targetIds : responses.at(-1).cardIds, [target ? "grave-target" : a.objectId]);
  }
  // One physical card offers both a cast and an ability. An updated grant or
  // prompt can remove a route while its already opened menu is on screen.
  const multiple = { ...a, operations: ["cast", "activateAbility"] };
  const cast = { kind: "cast", cardId: a.objectId, responseId: "announced-spell", label: "Cast from graveyard" };
  const activate = { kind: "activateAbility", cardId: a.objectId, responseId: "grave-ability", label: "Activate from graveyard" };
  update([multiple]);
  prompt("chooseAction", { options: [cast, activate] });
  await select(a.id).click();
  const menu = page.getByRole("region", { name: "Choose an action", exact: true });
  await menu.getByRole("button", { name: activate.label }).waitFor();
  assert.equal(await slot(a.id).count(), 1);
  const beforeChange = responses.length;
  update([{ ...a, operations: ["activateAbility"] }]);
  await menu.getByRole("button", { name: cast.label }).waitFor({ state: "detached" });
  await menu.getByRole("button", { name: activate.label }).click();
  await frames(2);
  assert.equal(responses.length, beforeChange + 1);
  assert.equal(responses.at(-1).responseId, activate.responseId);
  update([multiple]);
  prompt("chooseAction", { options: [cast, activate] });
  await select(a.id).click();
  await menu.waitFor();
  prompt("chooseAction", { options: [] });
  await menu.waitFor({ state: "detached" });
  assert.equal(responses.length, beforeChange + 1);

  // An object may leave and return under the same Forge physical card ID
  // between snapshots. Only a genuinely new hand incarnation moves to the end.
  const readHand = () => handSlots.evaluateAll(els => els.map(el => el.dataset.arcId));
  const beforeReturn = await readHand();
  const id = beforeReturn[0];
  const handEnd = { seat: 0, zone: "hand", objectId: id };
  const grave = { seat: 0, zone: "graveyard", objectId: id };
  const moves = [{ id: 1, from: handEnd, to: grave }, { id: 2, from: grave, to: handEnd }];
  const reordered = [...beforeReturn.slice(1), id];
  send("rules.snapshot", { ...game, cardMoves: moves });
  await page.waitForFunction(expected =>
    Array.from(document.querySelectorAll(".physical-arc [data-arc-group=hand]")).map(el => el.dataset.arcId)
      .join(",") === expected.join(","), reordered);
  send("rules.snapshot", { ...game, turn: game.turn + 1, cardMoves: moves });
  await frames(2);
  assert.deepEqual(await readHand(), reordered, "already processed moves never reset the hand");
  await checkGroupGap({ page, rows: [a, b, c], hand: original, update, prompt, responses });
  await page.emulateMedia({ reducedMotion: "no-preference" });
}
