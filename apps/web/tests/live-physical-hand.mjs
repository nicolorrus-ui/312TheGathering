// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { importDeck } from "./deck-import.mjs";
import { checkStackPriority, checkAutoResolution } from "./live-stack-priority.mjs";

const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const cases = {
  prepared: "45 Mox Sapphire\n15 Emeritus of Ideation // Ancestral Recall",
  reprepare: "32 Mox Sapphire\n9 Emeritus of Ideation // Ancestral Recall\n12 Tome Scour\n7 Unsummon",
  flashback: "37 Mox Ruby\n23 Faithless Looting",
  exile: "26 Mox Ruby\n18 Mountain\n16 Act on Impulse",
  scavenge: "30 Slitherhead\n30 Memnite",
  stackPriority: "20 Khalni Garden\n24 Mishra's Bauble\n16 Pact of the Titan",
  stackAuto: "60 Khalni Garden",
};
const only = process.argv.slice(2);
const button = (peer, name) => peer.page.getByRole("button", { name, exact: true });
const zone = (peer, name) => peer.game.zones.find((entry) => entry.zone === name && entry.ownerSeat === peer.seat)?.cards ?? [];
const external = (peer) => peer.game.externalPlayables ?? [];
const slots = (peer, group) => peer.page.locator(`.own-hand [data-arc-group="${group}"]:not([data-arc-phase="exiting"])`);
const active = (peer, region, name) => region.locator('[data-actionable="true"]').and(peer.page.getByRole("button", { name })).first();
const hand = (peer) => slots(peer, "hand");
const field = (peer) => peer.page.getByRole("region", { name: "Your battlefield", exact: true });
const actual = (region, id) => region.locator(`[data-card-id="${id}"]`);
const ids = (region) => region.locator("[data-card-id]").evaluateAll((items) => items.map((item) => item.dataset.cardId));

async function until(check, name, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(30);
  }
  throw Error("Timed out waiting for " + name);
}

async function peerPage(contexts, name) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const peer = { page, name, seat: -1, handled: new Set(), responses: [], errors: [], projections: [] };
  page.on("pageerror", (error) => peer.errors.push(error.message));
  page.on("websocket", (ws) => {
    ws.on("framesent", ({ payload }) => {
      const frame = JSON.parse(payload);
      if (frame.type === "rules.respond") peer.responses.push(frame.payload);
    });
    ws.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(payload);
      if (frame.type === "rules.snapshot") {
        peer.game = frame.payload;
        peer.projections.push((peer.game.externalPlayables ?? []).map((row) => row.permissionSeat));
        peer.seat = peer.game.players.find((p) => p.name === name)?.seat ?? -1;
      }
      if (frame.type === "rules.prompt") peer.prompt = frame.payload;
      if (frame.type === "session.welcome") peer.welcome = frame.payload;
    });
  });
  return peer;
}

async function start(contexts, deck) {
  const seats = await Promise.all(["Blue", "Gold"].map(async (name) => {
    const peer = await peerPage(contexts, name);
    await peer.page.goto(url);
    await peer.page.getByLabel("Player name").fill(name);
    await button(peer, "Enter club").click();
    await peer.page.getByText("online", { exact: true }).waitFor();
    await importDeck(peer.page, "Arc deck", "Deck\n" + deck);
    return peer;
  }));
  const [host, guest] = seats;
  await host.page.getByLabel("Format", { exact: true }).selectOption("custom");
  await host.page.getByLabel("Room password").fill("arc test room");
  await host.page.getByLabel("Live mode").check();
  await button(host, "Create live duel").click();
  const code = await host.page.locator(".room-code strong").innerText();
  const watch = await peerPage(contexts, "Spectator");
  await watch.page.goto(url + "/?watch=" + code);
  await button(guest, "Join room").click();
  await guest.page.getByLabel("Room code").fill(code);
  await guest.page.getByLabel("Room password").fill("arc test room");
  await button(guest, "Join duel").click();
  await Promise.all(seats.map(async (peer) => {
    await peer.page.getByLabel("Your deck").selectOption({ label: "Arc deck" });
    await button(peer, "Use deck").click();
  }));
  await button(guest, "Ready").click({ timeout: 60000 });
  await button(guest, "Cancel ready").waitFor();
  await button(host, "Ready").click({ timeout: 60000 });
  return { seats, watch };
}

// Grab an exposed point of the card. The center of a narrow, overlapped card
// can belong to its neighbour, even when the card's bounding box is visible.
async function hitPoint(card) {
  return card.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const slot = el.closest("[data-arc-id]");
    for (const fy of [.5, .35, .7, .15, .85]) {
      for (const fx of [.5, .15, .8, .08, .92, .3, .65]) {
        const x = rect.left + fx * rect.width, y = rect.top + fy * rect.height;
        const hit = document.elementFromPoint(x, y);
        if (el.contains(hit) || (slot && hit?.closest("[data-arc-id]") === slot)) return { x, y };
      }
    }
    throw Error("No visible grip point on " + el.outerHTML.slice(0, 180));
  });
}

async function drag(peer, card, target) {
  const p = await hitPoint(card);
  await peer.page.mouse.move(p.x, p.y);
  await peer.page.mouse.down();
  try {
    await peer.page.mouse.move(p.x + 10, p.y - 3);
    await peer.page.mouse.move(target.x, target.y, { steps: 7 });
  } finally {
    await peer.page.mouse.up();
  }
}

async function verifyOrder(peer) {
  assert.notEqual(peer.game.activeSeat, peer.seat);
  const cards = hand(peer);
  await cards.first().waitFor();
  const before = await ids(cards);
  assert(before.length >= 6);
  const names = zone(peer, "hand").map((c) => c.identity.name);
  assert(new Set(names).size < names.length, "deck contains individually identified duplicates");
  const box = await cards.last().boundingBox();
  const responses = peer.responses.length;
  await drag(peer, actual(cards, before[0]), { x: box.x + box.width * .85, y: box.y + box.height * .5 });
  const order = [...before.slice(1), before[0]];
  await until(async () => (await ids(cards)).join() === order.join(), "off-turn reorder");
  assert.equal(peer.responses.length, responses);
  assert.deepEqual(zone(peer, "hand").map((c) => c.id), before, "server keeps its hand order");
  const gameId = peer.game.gameId;
  await peer.page.reload();
  await until(() => peer.welcome?.resumed && peer.game?.gameId === gameId, "seat resume");
  await until(async () => (await ids(cards)).join() === order.join(), "restored local order");
  assert.equal(peer.responses.length, responses);
}

async function dropExternal(peer, row) {
  const captures = process.env.CLUB_TEST_SCREENSHOTS;
  const source = actual(slots(peer, "external"), row.objectId);
  await source.waitFor();
  assert.equal(await source.getAttribute("data-actionable"), "true");
  const real = zone(peer, row.zone).find((card) => card.id === row.objectId);
  assert(real, "source still exists in authoritative origin");
  const counter = peer.responses.length;
  await peer.page.locator(`.zone-button[data-motion-zone="${row.zone}"][data-seat="${real.ownerSeat}"]`).click();
  const viewer = peer.page.getByRole("region", { name: "Zone contents" });
  const copy = actual(viewer, row.objectId);
  await copy.waitFor();
  assert.equal(await copy.getAttribute("data-actionable"), "false", "zone viewer only inspects a projected card");
  await copy.hover();
  await peer.page.locator(".card-hover-preview").waitFor();
  await viewer.getByRole("button", { name: "Close" }).click();
  assert.equal(peer.responses.length, counter);
  const pos = await field(peer).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const xCenter = r.width / 2;
    if (document.elementFromPoint(r.left + xCenter, r.top + 24)?.closest(".battlefield.home") === el)
      return { x: r.left + xCenter, y: r.top + 24 };
    for (let y = 12; y < r.height; y += 12) for (let x = 20; x < r.width; x += 20) {
      if (document.elementFromPoint(r.left + x, r.top + y)?.closest(".battlefield.home") === el)
        return { x: r.left + x, y: r.top + y };
    }
    throw Error("No drop point");
  });
  const profile = process.env.CLUB_TEST_MOTION_PROFILE === "1";
  if (captures || profile) {
    if (captures) await mkdir(captures, { recursive: true });
    await peer.page.mouse.move(10, 10);
    await source.evaluate((el) => new Promise((resolve) => {
      function poll() {
        if (!el.closest("[data-arc-moving]")) resolve();
        else requestAnimationFrame(poll);
      }
      poll();
    }));
    const label = row.preparedSourceId ? "prepared" : row.zone + "-" + row.operations.join("-");
    if (captures) await peer.page.screenshot({ path: join(captures, label + "-arc.png") });
    const grip = await hitPoint(source);
    await peer.page.mouse.move(grip.x, grip.y);
    await peer.page.mouse.down();
    await peer.page.mouse.move(pos.x, pos.y, { steps: 8 });
    await peer.page.locator(".floating-hand-card").waitFor();
    if (profile) {
      const intervals = peer.page.evaluate(() => new Promise((resolve) => {
        const samples = [];
        let last;
        function record(now) {
          if (last !== undefined) samples.push(now - last);
          last = now;
          if (samples.length === 90) resolve(samples.sort((a, b) => a - b));
          else requestAnimationFrame(record);
        }
        requestAnimationFrame(record);
      }));
      for (let i = 0; i < 60; i++) {
        await peer.page.mouse.move(pos.x + 100 * Math.sin(i / 6), pos.y + 10 * Math.sin(i / 3));
        await sleep(14);
      }
      await peer.page.mouse.move(pos.x, pos.y);
      const samples = await intervals;
      console.log("Chromium drag frame intervals (ms)", { median: samples[45], p95: samples[85],
        max: samples.at(-1), frames: samples.length, viewport: peer.page.viewportSize() });
    }
    if (captures) await peer.page.screenshot({ path: join(captures, label + "-drag.png") });
    await peer.page.mouse.up();
  } else await drag(peer, source, pos);
  await until(() => peer.responses.length === counter + 1, "one external action", 6000);
  const submitted = peer.responses.at(-1);
  assert(peer.lastOptions.some((o) => o.cardId === row.objectId && o.responseId === submitted.responseId));
}

async function gameCase(mode) {
  const contexts = [];
  try {
    const { seats, watch } = await start(contexts, cases[mode]);
    if (mode === "stackPriority")
      return await checkStackPriority({ seats, watch, until, button, zone, active, hand, field });
    if (mode === "stackAuto")
      return await checkAutoResolution({ seats, watch, until, button, zone, active, hand });
    let actor, originalCast = 0, spent, selectedTarget = false, beforeRecall = 0;
    let rearmed, bounced = false, exileAtAttack;
    const preparation = mode === "prepared" || mode === "reprepare";
    let arranged = false, grantedAt, remaining, gone = false, maxPrepared = 0, sawLowMana = false, offPriority = false;
    const end = Date.now() + 210000;
    while (Date.now() < end) {
      const peer = await until(() => seats.find((s) => s.game && s.prompt?.pending && s.prompt.gameId === s.game.gameId
        && !s.handled.has(s.prompt.promptId)), "real Forge decision");
      const q = peer.prompt;
      peer.handled.add(q.promptId);
      peer.lastOptions = q.options ?? [];
      const me = !actor || actor === peer;
      const myMain = peer.game.activeSeat === peer.seat && ["main1", "main2"].includes(peer.game.step);
      const exiled = zone(peer, "exile");
      const mine = zone(peer, "battlefield"), available = external(peer);
      if (process.env.CLUB_TEST_TRACE) console.log(mode, peer.name, peer.game.turn, peer.game.step, q.kind,
        "rights", available.map((r) => r.card.identity?.name), "field", mine.map((c) => [c.identity?.name, c.power]));

      if (!offPriority && actor && actor !== peer && q.kind === "chooseAction" && actor.game.prioritySeat === peer.seat) {
        const retained = external(actor)[0];
        if (retained) {
          const other = actual(slots(actor, "external"), retained.objectId);
          await other.waitFor();
          await until(async () => (await other.getAttribute("data-actionable")) === "false", "waiting seat cannot submit", 5000);
          offPriority = true;
        }
      }
      if (actor && actor === peer && q.kind === "chooseAction" && !peer.game.stack.length) {
        if (mode === "reprepare" && bounced && !mine.some((c) => c.id === rearmed.preparedSourceId)) {
          assert(zone(peer, "hand").some((c) => c.identity?.name === "Emeritus of Ideation"));
          assert(!available.some((r) => r.id === rearmed.id) && !exiled.some((c) => c.id === rearmed.objectId));
          gone = true;
        }
        if (mode === "prepared" && spent && zone(peer, "hand").length >= beforeRecall + 3) {
          assert(selectedTarget && mine.filter((c) => c.identity?.name.startsWith("Emeritus of Ideation")).length >= 2);
          assert(!available.some((r) => r.id === spent.id));
          assert(available.some((r) => r.card.identity.name === "Ancestral Recall"), "only the used prepared source loses its spell");
          gone = true;
        }
        if (mode === "flashback" && spent && exiled.some((c) => c.identity?.name === "Faithless Looting"))
          gone = !available.some((r) => r.id === spent.id);
        if (mode === "scavenge" && spent && mine.some((c) => c.identity?.name === "Memnite" && c.power === "2"))
          gone = !available.some((r) => r.id === spent.id);
        if (mode === "exile" && remaining && peer.game.turn > grantedAt) {
          assert(remaining.some((id) => exiled.some((c) => c.id === id)), "unplayed cards stay in exile");
          assert(remaining.every((id) => !available.some((r) => r.objectId === id)), "temporary rights expire");
          gone = true;
        }
        if (gone) break;
      }
      if (mode === "prepared" && !arranged && q.kind === "chooseAction" && myMain) {
        await verifyOrder(seats.find((s) => s !== peer));
        arranged = true;
      }
      if (q.kind === "chooseAction") {
        const play = async (name) => {
          const control = active(peer, hand(peer), name);
          if (!await control.count()) return false;
          await control.click();
          return true;
        };
        const moxName = preparation ? "Mox Sapphire" : "Mox Ruby";
        const mox = mine.filter((c) => c.identity?.name === moxName);
        const mana = mox.filter((c) => !c.tapped).length;
        const permanent = mine.filter((c) => c.identity?.name?.startsWith("Emeritus of Ideation"));
        const usable = (r) => q.options.some((o) => o.cardId === r.objectId);
        if (me) {
          if (preparation) {
            const copies = available.filter((r) => r.card.identity.name === "Ancestral Recall");
            maxPrepared = Math.max(maxPrepared, copies.length);
            if (copies.length) {
              assert(copies.every((r) => r.zone === "exile" && permanent.some((c) => c.id === r.preparedSourceId)));
              assert.equal(new Set(copies.map((r) => r.id)).size, copies.length);
              assert.equal(new Set(copies.map((r) => r.preparedSourceId)).size, copies.length);
              assert.equal((await ids(hand(peer))).length, zone(peer, "hand").length);
            }
            if (mode === "reprepare" && spent && copies.length && copies[0].id !== spent.id) {
              rearmed = copies[0];
              assert.equal(rearmed.preparedSourceId, spent.preparedSourceId);
              assert(exileAtAttack !== undefined && exiled.length >= exileAtAttack + 8, "attack paid eight graveyard cards");
              if (mana && !bounced && await play("Unsummon")) { bounced = true; continue; }
            }
            const required = mode === "prepared" ? 2 : 1;
            if (copies.length >= required && !spent && mana > 0 && copies.some(usable)) {
              spent = copies.find(usable);
              beforeRecall = zone(peer, "hand").length;
              await dropExternal(peer, spent);
              continue;
            }
            if (myMain && mox.length < 9 && await play(moxName)) continue;
            if (myMain && mode === "reprepare" && zone(peer, "graveyard").length < 8 && mana
                && !bounced && await play("Tome Scour")) { actor = peer; continue; }
            if (myMain && originalCast < required && mana >= 5 && await play(/^Emeritus of Ideation/)) {
              originalCast++; actor = peer; continue;
            }
          } else if (mode === "flashback") {
            const row = available.find((r) => r.zone === "graveyard" && r.card.identity.name === "Faithless Looting");
            if (row && mana < 3) sawLowMana = true;
            if (myMain && row && !spent && usable(row) && mana >= 3) {
              spent = row; await dropExternal(peer, row); continue;
            }
            if (myMain && !originalCast && mana && await play("Faithless Looting")) { actor = peer; originalCast++; continue; }
            if (myMain && mox.length < 6 && await play(moxName)) continue;
          } else if (mode === "exile") {
            const rows = available.filter((r) => r.zone === "exile");
            if (rows.length && !remaining) {
              const land = rows.find((r) => r.card.identity.name === "Mountain" && usable(r));
              if (land) {
                actor = peer; grantedAt = peer.game.turn;
                remaining = rows.filter((r) => r.objectId !== land.objectId).map((r) => r.objectId);
                assert(remaining.length);
                await dropExternal(peer, land);
                continue;
              }
            }
            if (remaining && peer.game.turn === grantedAt)
              assert(mine.some((c) => c.identity?.name === "Mountain") || q.kind !== "chooseAction");
            if (myMain && !remaining && mox.length < 7 && await play(moxName)) continue;
            if (myMain && !remaining && mana >= 3 && await play("Act on Impulse")) { actor = peer; continue; }
          } else {
            const row = available.find((r) => r.card.identity.name === "Slitherhead");
            if (row && myMain && !spent) {
              if (!mine.length && await play("Memnite")) { actor = peer; continue; }
              if (mine.length && usable(row)) { actor = peer; spent = row; await dropExternal(peer, row); continue; }
            }
          }
        }
        await button(peer, "Pass priority").click();
      } else if (q.kind === "mulligan") await button(peer, "Keep hand").click();
      else if (q.kind === "chooseBoolean") {
        const proceed = q.choices.find((choice) => choice.responseId === "choice:1");
        assert(proceed, q.title);
        await button(peer, proceed.label).click();
      }
      else if (q.kind === "payManaCost") await peer.page.getByRole("button", { name: /^(Auto Pay|Confirm payment)$/ }).first().click();
      else if (q.kind === "chooseBoardTargets") {
        if (mode === "reprepare" && bounced) {
          await active(peer, field(peer), /^Emeritus of Ideation/).click();
        } else if (preparation) {
          if (mode === "prepared") assert(spent);
          await button(peer, "Target " + peer.name).click();
          await peer.page.locator(".decision").getByRole("button", { name: "Confirm", exact: true }).click();
          selectedTarget = true;
        } else await active(peer, field(peer), "Memnite").click();
      } else if (q.kind === "chooseCards") {
        const panel = peer.page.locator(".decision");
        const prefer = mode === "flashback" ? "Faithless Looting" : mode === "scavenge" ? "Slitherhead" : "";
        for (let i = 0; i < q.minCardSelections; i++) {
          const choices = panel.locator('.choice-card:enabled[aria-pressed="false"]');
          const preferred = choices.and(peer.page.getByRole("button", { name: prefer, exact: true })).first();
          if (prefer && await preferred.count()) await preferred.click(); else await choices.first().click();
        }
        await panel.getByRole("button", { name: /^(Confirm|Continue)$/ }).click();
      } else if (q.kind === "chooseFromSelection") {
        const panel = peer.page.locator(".decision");
        await panel.locator(".choices button:enabled").first().click();
        await panel.getByRole("button", { name: /^(Confirm|Continue)$/ }).click();
      } else if (q.kind === "chooseAttackers") {
        if (mode === "reprepare" && actor === peer && spent && exileAtAttack === undefined
          && zone(peer, "graveyard").length >= 8 && await button(peer, "All Strike").isEnabled()) {
          exileAtAttack = exiled.length;
          await button(peer, "All Strike").click();
          await button(peer, "Confirm").click();
        } else await button(peer, "No Attack").click();
      }
      else if (q.kind === "chooseBlockers") await button(peer, "Confirm").click();
      else if (["revealCards", "acknowledge", "diceRolled"].includes(q.kind)) await button(peer, "Continue").click();
      else throw Error("Unexpected Forge decision " + q.kind + " " + q.title);
    }
    assert(gone, "Did not complete " + mode);
    assert(watch.projections.length && watch.projections.every((rows) => rows.length === 0));
    assert(seats.every((p) => p.projections.every((rows) => rows.every((s) => s === p.seat))));
    assert.deepEqual([...seats, watch].flatMap((p) => p.errors), []);
    if (mode === "reprepare") assert(rearmed && bounced, "attacking granted a fresh spell until its source left");
    if (mode === "prepared") assert(offPriority, "prepared spell persists while waiting for the opponent");
    if (mode === "flashback") assert(sawLowMana, "graveyard permission persists before three mana are available");
    console.log(`PASS real ${mode} (${actor.name}, turn ${actor.game.turn})`, {
      ...(arranged && { offTurnReorderAndResume: true }), ...(maxPrepared && { preparedSources: maxPrepared }),
      ...(rearmed && { rearmedAndRevoked: true }), ...(sawLowMana && { lowMana: true }), ...(offPriority && { offPriority: true }),
    });
  } finally { await Promise.all(contexts.map((c) => c.close())); }
}

try {
  for (const mode of only.length ? only : Object.keys(cases)) await gameCase(mode);
} finally { await browser.close(); }
