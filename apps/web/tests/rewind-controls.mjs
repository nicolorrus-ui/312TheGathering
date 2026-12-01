// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const roomId = "REWIND", gameId = "game-1";
const players = ["Alice", "Bob"].map((name, seat) => ({ seat, name, life: 20, manaPool: [], status: "playing" }));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  const errors = [], commands = [];
  let socket;
  page.on("pageerror", e => errors.push(e.message));
  const emit = (type, payload) => socket.send(JSON.stringify({ type, payload }));
  const show = (id, operation) => emit("rules.snapshot", { roomId, gameId, rewindPointId: id, rewindOperation: operation, turn: 1, step: "main1", activeSeat: 0,
    prioritySeat: 1, stack: [], players, zones: [], gameOver: false });
  const status = (state, requesterSeat) => emit("rules.rewind_status", { roomId, gameId,
    status: state, requesterSeat, pointId: "point-a", requestId: "vote" });
  await page.routeWebSocket("**/ws", route => {
    socket = route;
    route.onMessage(raw => {
      const { type, payload } = JSON.parse(raw.toString());
      if (type === "session.hello") {
        emit("session.welcome", { seat: 0, roomId, resumeToken: "test", forgeRulesAvailable: true });
        emit("room.snapshot", { roomId, phase: "started", seats: players.map(p => ({ occupied: true, displayName: p.name })) });
        show("point-a"); show("point-b"); show("point-c");
      } else if (type === "rules.rewind") {
        commands.push(payload);
        if (payload.action === "request") status("pending", 0);
        if (payload.action === "cancel") status("cancelled", 0);
        if (payload.action === "accept") { status("restored", 1); show("point-a"); }
      }
    });
  });
  await page.goto(process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320");
  await page.getByLabel("Player name").fill("Alice");
  await page.getByRole("button", { name: "Enter club" }).click();
  await page.getByRole("button", { name: "Rewind", exact: true }).click();
  const choices = page.getByLabel("Earlier decision");
  assert.equal(await choices.locator("option").count(), 2);
  await choices.selectOption("point-a");
  await page.getByRole("button", { name: "Request rewind" }).click();
  await page.getByRole("button", { name: "Cancel request" }).click();
  await page.getByText("Rewind cancelled.").waitFor();
  status("pending", 1);
  await page.getByRole("button", { name: "Accept rewind" }).click();
  await page.getByText("Rewind restored.").waitFor();
  assert.equal(await choices.locator("option").count(), 0);
  assert.deepEqual(commands, [
    { gameId, action: "request", pointId: "point-a" },
    { gameId, action: "cancel", requestId: "vote" },
    { gameId, action: "accept", requestId: "vote" },
  ]);
  // A fresh client only has the current snapshot. The numbered request
  // can still identify a decision passed automatically before it connected.
  show("after-reconnect", 21);
  const number = page.getByLabel("Operation to return to", { exact: true });
  await number.fill("7");
  await page.getByRole("button", { name: "Request rewind" }).click();
  await page.getByRole("button", { name: "Cancel request" }).waitFor();
  assert.deepEqual(commands.at(-1), { gameId, action: "request", pointId: "after-reconnect", operation: 7 });
  assert.deepEqual(errors, []);
  console.log("PASS select decision, cancel own request, approve opponent request, prune superseded branch");
} finally { await browser.close(); }
