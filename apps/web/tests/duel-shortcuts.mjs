// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { game, metadata, room } from "./design-cases.mjs";
import { checkStopMigration } from "./priority-stop-migration.mjs";

const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const fixture = async (name) => JSON.parse(await readFile(new URL(
  "../../../testdata/protocol/v3/rules-prompt-" + name + ".json", import.meta.url), "utf8")).payload;

async function duel(spectator = false, storageState) {
  const page = await browser.newPage({ storageState });
  const responses = [], preferences = [], errors = [];
  const events = new EventEmitter();
  let socket, latestRequest, promptId = 0, publication = 0;
  const send = (type, payload, seq) => socket.send(JSON.stringify({ type, payload, seq }));
  const snapshot = (overrides = {}) => send("rules.snapshot", { ...game, stepId: 10, phaseId: 5, stack: [], promptFollows: true, ...overrides }, ++publication);
  const prompt = async (name, overrides = {}) => {
    const data = await fixture(name);
    if (name === "auto-pass") {
      data.priorityActions = overrides.priorityActions ?? "other";
      if (data.priorityActions === "none") data.options = data.options.filter(o => o.kind === "pass");
      if (data.priorityActions === "other") data.options.push({ responseId: "cast:1", kind: "cast", label: "Cast spell", cardId: "hand-1" });
    }
    send("rules.prompt", { ...data, ...overrides, promptId: ++promptId }, publication);
  };
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/card-art?**", (route) => route.abort());
  await page.routeWebSocket("**/ws", (route) => {
    socket = route;
    route.onMessage((raw) => {
      const { type, payload, id } = JSON.parse(raw);
      if (type === "rules.respond") { latestRequest = id; responses.push(payload); events.emit("response"); }
      if (type === "rules.priority") { preferences.push(payload); events.emit("preference"); }
      if (type === "session.hello") {
        send("session.welcome", { roomId: room.roomId, seat: spectator ? null : 0, role: spectator ? "spectator" : "player",
          resumeToken: "shortcut-seat", resumed: Boolean(payload.resumeToken), forgeRulesAvailable: true });
      }
      if (type === (spectator ? "room.join" : "session.hello")) {
        if (spectator) send("room.joined", { roomId: room.roomId, role: "spectator" });
        send("room.snapshot", room);
        send("game.snapshot", metadata);
        snapshot();
      }
    });
  });
  await page.goto(spectator ? url + "?watch=" + room.roomId : url);
  if (!spectator) {
    await page.getByLabel("Player name").fill(game.players[0].name);
    await page.getByRole("button", { name: "Enter club" }).click();
  }
  await page.getByRole("region", { name: "Duel table" }).waitFor();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const press = (key) => page.keyboard.press(key);
  const answer = async (action, expected) => {
    const start = responses.length;
    try {
      await Promise.all([once(events, "response", { signal: AbortSignal.timeout(5000) }), action()]);
    } catch (error) {
      throw new Error("No reply for " + JSON.stringify({ promptId, ...expected, errors,
        controls: await page.locator(".action-dock button").evaluateAll(elements => elements.map(el => [el.textContent, el.disabled])),
        status: await page.locator(".waiting").allTextContents(), focus: await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 150)),
      }), { cause: error });
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(responses.slice(start), [{ gameId: game.gameId, promptId, ...expected }]);
  };
  const silent = async (action) => {
    const start = responses.length;
    await action();
    await delay(120);
    assert.deepEqual(responses.slice(start), []);
  };
  const close = async () => { assert.deepEqual(errors, []); await page.close(); };
  const hold = page.getByRole("switch", { name: "Hold priority" });
  const checkHold = async (expected) => {
    await page.getByRole("switch", { name: "Hold priority", checked: expected }).waitFor();
    if (preferences.at(-1)?.hold !== expected) await once(events, "preference", { signal: AbortSignal.timeout(5000) });
    assert.equal(preferences.at(-1).hold, expected);
  };
  const reject = () => socket.send(JSON.stringify({ type: "error", id: latestRequest,
    payload: { code: "invalid_message", message: "Forge declined this response" } }));
  return { page, prompt, snapshot, button, press, answer, silent, reject, close, preferences, hold, checkHold };
}

async function confirmShortcuts() {
  const { page, snapshot, prompt, button, press, answer, silent, close } = await duel();
  const graveyard = game.zones.find(z => z.ownerSeat === 0 && z.zone === "graveyard");
  snapshot({ zones: [...game.zones, { ...graveyard, zone: "exile", cards: graveyard.cards.map(c => ({ ...c, id: c.id + "-exile" })) }] });
  await prompt("auto-pass");
  await button("Pass priority").waitFor();
  await silent(() => press("l"));
  assert.equal(await page.locator('details[open] summary[aria-keyshortcuts="L"]').count(), 1);
  assert.equal(await page.locator(".decision-settings[open]").count(), 0);
  await press("l");
  for (const [key, name] of [["g", "graveyard"], ["x", "exile"]]) {
    await silent(() => press(key));
    await page.getByRole("region", { name: "Zone contents" }).getByRole("heading", { name }).waitFor();
    await silent(() => press("Escape"));
    assert.equal(await page.getByRole("region", { name: "Zone contents" }).count(), 0);
  }
  await silent(() => press("Alt+e"));
  await answer(() => page.keyboard.down("Space"), { responseId: "$pass" });
  await prompt("acknowledge");
  await button("Continue").waitFor();
  await silent(() => page.keyboard.down("Space")); // OS autorepeat across prompts
  await page.keyboard.up("Space");
  await answer(() => press("Space"), { responseId: "$ack" });

  await prompt("card-name");
  const confirm = button("Confirm");
  await confirm.waitFor();
  assert.ok(await confirm.isDisabled());
  await silent(() => press("Space"));
  const input = page.getByRole("searchbox", { name: "Card name" });
  await input.fill("Black Lotus");
  await silent(async () => { await press("Space"); await press("e"); });
  assert.equal(await input.inputValue(), "Black Lotus e");
  await input.fill("");
  await page.getByRole("group", { name: "Matching legal card names" }).getByRole("button", { name: "Lightning Bolt" }).click();
  await answer(() => press("Space"), { responseId: "$submit", name: "Lightning Bolt" });

  await prompt("attack-defenders");
  await button("All Strike").click();
  await answer(() => press("Space"), { responseId: "$submit",
    assignments: [{ sourceId: "combat-source:0", targetId: "combat-target:0" }] });
  await prompt("payment", { options: [{ responseId: "$auto-pay", kind: "autoPay", label: "Auto Pay" }] });
  await button("Auto Pay").waitFor();
  await answer(() => press("Space"), { responseId: "$auto-pay" });
  await prompt("replacement");
  await button("Pay").waitFor();
  await answer(() => press("Space"), { responseId: "$submit", choiceIds: ["choice:1"] });

  await prompt("replacement");
  await button("Pay").and(page.locator(":enabled")).waitFor();
  await button("Pay").focus();
  await press("Shift+Tab");
  assert.ok(await button("Decline").evaluate((element) => element === document.activeElement));
  await answer(() => press("Space"), { responseId: "$submit", choiceIds: ["choice:0"] });
  await close();
}

async function endStepShortcut() {
  const { page, prompt, snapshot, button, press, answer, silent, reject, close, preferences, hold, checkHold } = await duel();
  const pass = { responseId: "$pass" };
  await prompt("auto-pass");
  await button("Pass priority").waitFor();
  await checkHold(true);
  await silent(() => press("e"));
  await hold.click();
  assert.ok(preferences.at(-1).fullControl);
  await answer(() => press("e"), pass);
  await answer(async () => { snapshot({ step: "main2", stepId: 16, phaseId: 7 }); await prompt("auto-pass"); }, pass);
  await silent(() => snapshot({ step: "end", stepId: 17, phaseId: 8, prioritySeat: 1, promptFollows: false }));
  await silent(async () => {
    snapshot({ step: "end", stepId: 17, phaseId: 8 });
    await prompt("auto-pass", { priorityActions: "none" });
  });
  await answer(() => press("Space"), pass);
  await silent(async () => { snapshot({ prioritySeat: 1, promptFollows: false });
    await page.locator('.auto-pass button[aria-keyshortcuts="E"]:enabled').waitFor({ state: "attached" });
    await press("e");
  });
  await button("Cancel auto-pass").waitFor();
  await button("Cancel auto-pass").click();
  await silent(async () => { snapshot({ stack: [{ id: "my-trigger", controllerSeat: 0, text: "Trigger" }] });
    await prompt("auto-pass", { priorityActions: "other" }); });
  await answer(() => press("Space"), pass);
  await silent(async () => { snapshot({ step: "upkeep" }); await prompt("auto-pass"); });
  await answer(() => press("p"), pass);
  await answer(async () => { snapshot({ step: "draw", stepId: 11 }); await prompt("auto-pass", { priorityActions: "other" }); }, pass);
  await silent(async () => { snapshot({ stepId: 12, phaseId: 6 }); await prompt("auto-pass", { priorityActions: "none" }); });
  await answer(() => press("Enter"), pass);
  // During T our trigger can arrive on the opponent's turn while they hold priority.
  // A later batch of triggers from both players still interrupts with ours on top.
  const stack = id => [{ id, controllerSeat: 1, text: "Ability" }];
  const turn = { activeSeat: 1 };
  await silent(async () => { snapshot({ ...turn, stack: stack("first") }); await prompt("auto-pass"); });
  await answer(() => press("t"), pass);
  const myTrigger = { id: "second", controllerSeat: 0, text: "My new ability" };
  await silent(() => snapshot({ ...turn, prioritySeat: 1, promptFollows: false, stack: [myTrigger] }));
  await answer(async () => { snapshot({ ...turn, stack: [myTrigger] }); await prompt("auto-pass"); }, pass);
  await button("Cancel auto-pass").waitFor();
  await silent(async () => { snapshot({ ...turn, stack: [{ ...myTrigger, id: "third" }, ...stack("their-trigger")] });
    await prompt("auto-pass"); });
  await answer(() => press("Space"), pass);
  await silent(async () => { snapshot(); await prompt("auto-pass"); });
  await answer(() => press("t"), pass);
  const target = { responseId: "target:0", kind: "player", label: "Alex", seat: 0 };
  const forced = { responseId: "$submit", targetIds: [target.responseId] };
  const forceTarget = async (overrides) => {
    snapshot(overrides);
    await prompt("board-targets", { targets: [target], maxSelections: 1, cancellable: false, forcedResponse: forced });
  };
  await answer(() => forceTarget(), forced);
  await answer(async () => { snapshot(); await prompt("auto-pass", { priorityActions: "other" }); }, pass);
  await silent(async () => { snapshot(); await prompt("replacement"); });
  assert.equal(await button("Cancel auto-pass").count(), 0, "an actual manual choice ends the yield");
  await answer(() => press("Space"), { responseId: "$submit", choiceIds: ["choice:1"] });
  await answer(async () => { snapshot(); await prompt("auto-pass", { priorityActions: "none" }); }, pass);
  await silent(async () => { snapshot(); await prompt("auto-pass", { priorityActions: "other" }); });
  await answer(() => press("t"), pass);
  // The choice and a new stack object can appear in a single publication. The
  // player answers the choice first and must still have a chance to respond.
  await silent(async () => { snapshot({ stack: stack("response") }); await prompt("replacement"); });
  await answer(() => press("Space"), { responseId: "$submit", choiceIds: ["choice:1"] });
  await silent(async () => { snapshot({ stack: stack("response") }); await prompt("auto-pass", { priorityActions: "none" }); });
  await answer(() => press("t"), pass);
  const newStack = { stack: stack("another-response") };
  await answer(() => forceTarget(newStack), forced);
  await silent(() => reject());
  assert.equal(await button("Cancel auto-pass").count(), 0, "a rejected automatic choice revokes the yield");
  await answer(() => button("Target " + game.players[0].name).click(), forced);
  await silent(async () => { snapshot(newStack); await prompt("auto-pass", { priorityActions: "none" }); });
  await answer(() => press("Space"), pass);
  await close();
}

async function policyInterrupts() {
  const { page, prompt, snapshot, button, press, answer, silent, reject, close, hold } = await duel();
  const pass = { responseId: "$pass" };
  const at = (rawStep, stepId, priorityActions, extras) => {
    snapshot({ rawStep, stepId, ...extras });
    return prompt("auto-pass", { priorityActions });
  };
  await hold.click();
  await button("My turn · Draw stop").click();
  await silent(() => at("upkeep", 12, "other"));
  await answer(() => press("p"), pass);
  await silent(() => at("draw", 13, "other", { stack: [{ id: "draw-trigger", controllerSeat: 0, text: "Draw trigger" }] }));
  await answer(() => press("Space"), pass);
  // Releasing this priority explicitly doesn't remove a permanent stop for the next priority.
  await silent(() => at("draw", 13, "manaOnly"));
  await answer(() => press("t"), pass);
  await silent(() => at("draw", 13, "none"));
  await answer(() => press("Space"), pass);
  await page.getByText("Priority settings", { exact: true }).click();
  await page.getByLabel("Phase rail clicks set").selectOption("once");
  await page.getByText("Priority settings", { exact: true }).click();
  await button("Opponent's turn · Upkeep stop").click();
  await silent(() => at("upkeep", 20, "none", { activeSeat: 1, turn: 5 }));
  assert.equal(await button("Opponent's turn · Upkeep stop").getAttribute("aria-pressed"), "false");
  await answer(() => press("Space"), pass);
  await answer(() => at("upkeep", 20, "manaOnly", { activeSeat: 1, turn: 5 }), pass);
  await silent(async () => { reject(); await button("Pass priority").and(page.locator(":enabled")).waitFor(); });
  await answer(() => press("Space"), pass);
  // An unrelated decision after a rejection must still be able to auto-pass.
  await answer(() => at("upkeep", 21, "none", { activeSeat: 1, turn: 5 }), pass);
  await close();
}

async function stackResponseStop() {
  const { page, snapshot, prompt, button, hold, answer, silent, press, close } = await duel();
  const pass = { responseId: "$pass" };
  const settings = page.getByText("Priority settings", { exact: true });
  const publish = (id, controllerSeat = 1) => {
    snapshot({ stack: [{ id, controllerSeat, text: "Ability" }] });
    return prompt("auto-pass", { priorityActions: "other" });
  };
  await hold.click();
  await settings.click();
  await page.getByLabel("Stop yielding for new stack objects").uncheck();
  await page.getByLabel("Keep priority to respond to stack objects").check();
  await settings.click();
  await silent(() => publish("first", 0));
  await answer(() => press("t"), pass);
  await silent(() => publish("second"));
  await button("Pass priority").and(page.locator(":enabled")).waitFor();
  await answer(() => button("Pass priority").click(), pass);
  await settings.click();
  await page.getByLabel("Keep priority to respond to stack objects").uncheck();
  await settings.click();
  await silent(() => publish("second"));
  await answer(() => press("t"), pass);
  await answer(() => publish("third"), pass);
  await close();
}

async function holdShortcut() {
  const { page, prompt, snapshot, button, press, answer, silent, close, preferences, hold, checkHold } = await duel();
  await checkHold(true);
  const initialCount = preferences.length;
  for (const chord of ["Control+c", "Control+ArrowRight", "Shift+Control"]) await press(chord);
  await page.keyboard.down("Control");
  await page.mouse.click(1, 1);
  await page.keyboard.up("Control");
  await page.keyboard.down("Control");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.keyboard.up("Control");
  await prompt("card-name");
  const input = page.getByRole("searchbox", { name: "Card name" });
  await input.focus();
  await press("Control");
  await checkHold(true);
  assert.equal(preferences.length, initialCount);
  await input.evaluate(el => el.blur());
  await page.keyboard.down("Control");
  await page.keyboard.down("Control");
  await checkHold(true);
  await page.keyboard.up("Control");
  await checkHold(false);
  assert.equal(preferences.length, initialCount + 1);
  preferences.length = 0;
  await page.reload();
  await checkHold(false);
  await hold.click();
  await checkHold(true);

  const spell = { id: "own-spell", controllerSeat: 0, text: "Spell" };
  const trigger = { id: "own-trigger", controllerSeat: 0, text: "Triggered ability" };
  const activation = { id: "their-activation", controllerSeat: 1, text: "Activated ability" };
  const stack = [trigger, spell];
  snapshot({ stack });
  await prompt("auto-pass");
  await button("Pass priority").waitFor();
  await answer(() => press("Control"), { responseId: "$pass" });
  await checkHold(false);
  assert.equal(await button("Pass priority").count(), 0);
  assert.equal(await button("Pass until stack resolves").count(), 0);
  // The opponent is choosing a response to our object. Their snapshot can
  // arrive before the clear for our already answered decision.
  snapshot({ prioritySeat: 1, stack, promptFollows: false });
  await hold.evaluate(el => el.blur()); // Space on a focused switch toggles the switch natively.
  await silent(() => press("Space"));
  await checkHold(false);
  // Their response on top restores our normal decision.
  snapshot({ stack: [activation, ...stack] });
  await silent(() => prompt("auto-pass", { afterOwnStackAction: true }));
  await button("Pass priority").waitFor();
  await answer(() => press("Space"), { responseId: "$pass" });
  // Their response resolves, then our trigger resolves; both newly exposed
  // objects receive fresh, unmarked priority windows with a spell available.
  snapshot({ stack });
  await answer(() => prompt("auto-pass"), { responseId: "$pass" });
  snapshot({ stack: [spell] });
  await answer(() => prompt("auto-pass"), { responseId: "$pass" });
  snapshot({ stack: [spell] });
  await silent(async () => { await prompt("replacement"); await button("Pay").waitFor(); });
  await answer(() => press("Space"), { responseId: "$submit", choiceIds: ["choice:1"] });
  // An already-published ordinary priority decision can belong to the player
  // whose turn we control. Use the acting priority seat in the snapshot.
  snapshot({ stack: [activation], prioritySeat: 1 });
  await answer(() => prompt("auto-pass"), { responseId: "$pass" });
  await close();
}

try {
  await checkStopMigration(duel, url);
  await confirmShortcuts();
  await holdShortcut();
  await endStepShortcut();
  await policyInterrupts();
  await stackResponseStop();
  const viewer = await duel(true);
  await viewer.silent(async () => { await viewer.prompt("auto-pass"); await viewer.press("Space"); await viewer.press("e"); await viewer.press("Control"); });
  assert.deepEqual(viewer.preferences, []);
  await viewer.close();
  console.log("PASS confirmation, Hold, Stop, post-action, continuous yields, permanent and one-time stops, rejection recovery and input guards.");
} finally { await browser.close(); }
