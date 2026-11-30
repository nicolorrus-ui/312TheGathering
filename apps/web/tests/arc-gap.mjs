// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";

export async function checkGroupGap({ page, rows, hand, update, prompt, responses }) {
  const viewport = page.viewportSize();
  const arc = page.locator(".own-hand .physical-arc");
  const layout = async (external, normal) => {
    await page.mouse.move(0, 0);
    update(external, normal);
    await page.waitForFunction(([e, h]) => {
      const fan = document.querySelector(".own-hand .physical-arc");
      return fan.querySelectorAll("[data-arc-group=external]").length === e &&
        fan.querySelectorAll("[data-arc-group=hand]").length === h;
    }, [external.length, normal.length]);
    await arc.scrollIntoViewIfNeeded();
    return arc.evaluate(async root => {
      root.parentElement.scrollLeft = 0;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const box = root.getBoundingClientRect();
      const cards = group => Array.from(root.querySelectorAll(`[data-arc-group="${group}"] .table-card`), card => {
        const bounds = card.getBoundingClientRect();
        const m = new DOMMatrixReadOnly(getComputedStyle(card).transform);
        const x = (bounds.left + bounds.right) / 2, y = (bounds.top + bounds.bottom) / 2;
        return { id: card.dataset.cardId, x, y, left: bounds.left, right: bounds.right,
          localX: x - box.left, localY: y - box.top, angle: Math.atan2(m.b, m.a) };
      });
      return { center: (box.left + box.right) / 2, width: box.width, external: cards("external"), hand: cards("hand") };
    });
  };
  async function drag(source, x, y) {
    const start = (source.left + source.right) / 2;
    await page.mouse.move(start, source.y);
    await page.mouse.down();
    await page.mouse.move(start, source.y - 16);
    await page.locator(".floating-hand-card").waitFor();
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    await page.locator(".floating-hand-card").waitFor({ state: "detached" });
  }
  const handOrder = () => arc.locator("[data-arc-group=hand] .table-card").evaluateAll(cards => cards.map(card => card.dataset.cardId));
  const results = [];
  const extra = (count, prefix) => Array.from({ length: count }, (_, i) => ({ ...hand[0], id: prefix + i }));
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    for (const normal of [hand, [...hand, ...extra(14, "dense-")]]) {
      // Populate the hidden position in the control fan, then compare all real
      // card poses with that one position removed, on the very same board.
      const reference = await layout([], extra(rows.length + normal.length + 1, "control-"));
      const both = await layout(rows, normal);
      const actual = [...both.external, ...both.hand];
      const expected = reference.hand.filter((_, n) => n !== rows.length);
      assert.equal(actual.length, expected.length);
      assert.ok(Math.abs(both.width - reference.width) < 1, "same usable width including overflow");
      for (const [i, face] of actual.entries()) {
        const target = expected[i];
        assert.ok(Math.hypot(face.localX - target.localX, face.localY - target.localY) < 1, `painted center at slot ${i}, ${width}px`);
        assert.ok(Math.abs(face.angle - target.angle) < .001, `painted rotation at slot ${i}, ${width}px`);
      }

      const lastSpecial = both.external.at(-1), first = both.hand[0];
      const y = (lastSpecial.y + first.y) / 2;
      const points = await arc.evaluate((root, { y, first, special, source }) => {
        const viewport = root.parentElement.getBoundingClientRect();
        const exposed = { empty: [], overlap: [], special: [], hand: [], source: [] };
        for (let x = Math.ceil(Math.max(viewport.left + 2, special.x)); x <= viewport.right - 2; x++) {
          // Browser hit tests honor rotation, clipping, occlusion and the card's
          // real shape. Crossing the invisible slot does not suppress a hit.
          const faces = document.elementsFromPoint(x, y).filter(el => el.matches(".physical-arc .table-card"));
          const top = faces[0]?.dataset.cardId;
          if (top === special.id) exposed.special.push(x);
          if (top === first.id) {
            exposed.hand.push(x);
            if (faces.some(el => el.dataset.cardId === special.id)) exposed.overlap.push(x);
          }
          if (top === source) exposed.source.push(x);
          if (!top && x > special.x && x < first.x) exposed.empty.push(x);
        }
        return Object.fromEntries(Object.entries(exposed).map(([k, xs]) => [k, xs[Math.floor(xs.length / 2)]]));
      }, { y, first, special: lastSpecial, source: both.hand[2].id });
      // Open rows have real background at the hidden position. At high
      // density the normal face overlaps a special face there instead.
      const dense = normal.length > hand.length;
      if (dense) assert.ok(Number.isFinite(points.overlap), `overlapping join at ${width}px`);
      else if (width === 1440) assert.ok(Number.isFinite(points.empty), "sparse join contains real background");
      results.push(`${width}px/${actual.length} cards: ${points.empty === undefined ? "overlap" : "blank"}`);

      const options = actual.map(card => ({ cardId: card.id, kind: "cast", responseId: "cast-" + card.id, label: "Cast" }));
      let sent = responses.length;
      for (const [x, id] of [[points.special, lastSpecial.id], [points.overlap ?? points.hand, first.id]]) {
        assert.ok(Number.isFinite(x), `visible ${id} at ${width}px`);
        prompt("chooseAction", { options });
        await arc.locator(`[data-card-id="${id}"][data-actionable=true]`).waitFor();
        await page.mouse.click(x, y);
        assert.equal(responses.length, ++sent);
        assert.equal(responses.at(-1).responseId, "cast-" + id);
        await page.mouse.move(0, 0);
      }
      const order = both.hand.map(card => card.id);
      assert.ok(Number.isFinite(points.source));
      const source = { left: points.source, right: points.source, y };
      if (points.empty !== undefined) {
        prompt("chooseAction", { options });
        await arc.locator(`[data-card-id="${first.id}"][data-actionable=true]`).waitFor();
        await page.mouse.click(points.empty, y);
        assert.equal(await arc.locator("[data-arc-hover]").count(), 0);
        await drag(source, points.empty, y);
        assert.deepEqual(await handOrder(), order, "empty join cannot accept a sort");
      }
      prompt("chooseAction", { options: [] });
      const target = points.overlap ?? points.hand;
      await drag({ left: points.special, right: points.special, y }, target, y);
      assert.deepEqual(await handOrder(), order, "specials cannot join the normal hand");
      await drag(source, target, y);
      assert.deepEqual(await handOrder(), [order[2], ...order.filter((_, i) => i !== 2)], "top normal card accepts sorting");
      assert.equal(responses.length, sent);
    }
    // Neither single-group arrangement reserves room for the missing group.
    for (const group of ["hand", "external"]) {
      const only = group === "hand" ? await layout([], hand) : await layout(rows, []);
      const edges = only[group];
      const center = (Math.min(...edges.map(row => row.left)) + Math.max(...edges.map(row => row.right))) / 2;
      assert.ok(Math.abs(center - only.center) < 2, `${group}-only centered at ${width}px`);
    }
  }
  // The return animation on a scrolled row must keep its visible section in
  // place. Observe the actual animated frame as well as the resting hand.
  const longHand = [...hand, ...Array.from({ length: 20 }, (_, n) => ({ ...hand[0], id: "overflow-" + n }))];
  await layout(rows, longHand);
  const handPanel = page.locator(".own-hand");
  const lastCard = arc.locator('[data-card-id="overflow-19"]');
  await lastCard.scrollIntoViewIfNeeded();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const scroll = await handPanel.evaluate(node => {
    const measure = () => [node.scrollLeft, document.body.scrollWidth];
    delete node.returnFrame;
    const observer = new MutationObserver(() => {
      if (!node.querySelector("[data-returning]")) return;
      observer.disconnect();
      node.returnFrame = measure();
    });
    observer.observe(node, { subtree: true, attributes: true, attributeFilter: ["data-returning"] });
    return measure();
  });
  assert.ok(scroll[0] > 100, "fixture exercises a horizontally scrolled hand");
  const box = await lastCard.boundingBox();
  await drag({ left: box.x, right: box.x + box.width, y: box.y + box.height / 2 }, 12, 20);
  await page.waitForFunction(() => Boolean(document.querySelector(".own-hand").returnFrame), undefined, { timeout: 3000 });
  assert.deepEqual(await handPanel.evaluate(node => node.returnFrame), scroll, "invalid return keeps the hand scroll and page width");
  await page.waitForFunction(() => !document.querySelector(".own-hand [data-returning]"));
  assert.deepEqual(await handPanel.evaluate(node => [node.scrollLeft, document.body.scrollWidth]), scroll);
  // Hold at the scrollport's left edge, then release on normal cards that
  // were offscreen when this grab started.
  const port = await handPanel.boundingBox(), y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, y - 16);
  await page.locator(".floating-hand-card").waitFor();
  await page.mouse.move(port.x + 5, y, { steps: 4 });
  await page.waitForFunction(before => document.querySelector(".own-hand").scrollLeft < before - 110, scroll[0]);
  await page.mouse.move(port.x + 65, y);
  await page.mouse.up();
  await page.locator(".floating-hand-card").waitFor({ state: "detached" });
  const sorted = await handOrder();
  assert.ok(sorted.indexOf("overflow-19") < longHand.length - 5, "edge pan permits sorting across a scrolled hand");
  assert.equal(sorted.length, longHand.length);
  await page.setViewportSize(viewport);
  console.log("PASS one hidden slot, painted centers and angles, clicks, sorting, scrolling and return", results.join(", "));
}
