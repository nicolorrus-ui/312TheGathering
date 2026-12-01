// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright-core";
import { importDeck } from "./deck-import.mjs";

const url = process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium", args: ["--no-sandbox"] });
const names = ["Replay host", "Replay guest"];
const errors = [];
const prompts = new Map();
const testPages = [];
try {
  const pages = await Promise.all(names.map(async (name) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    testPages.push(page);
    page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
      const envelope = JSON.parse(payload);
      if (envelope.type === "error") console.error(name, envelope.payload.code, envelope.payload.message);
      if (envelope.type === "rules.prompt") {
        if (envelope.payload.pending) prompts.set(page, envelope.payload);
        else prompts.delete(page);
      }
    }));
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (dialog) => dialog.accept());
    await page.route("**/card-art?**", (route) => route.abort());
    await page.goto(url);
    await page.getByLabel("Player name").fill(name);
    await page.getByRole("button", { name: "Enter club" }).click();
    await page.getByText("online", { exact: true }).waitFor();
    await importDeck(page, "Replay deck", "Deck\n36 Mountain (M11) 242\n24 Lightning Bolt (M11) 149");
    return page;
  }));
  const [host, guest] = pages;
  await host.getByLabel("Format", { exact: true }).selectOption("custom");
  await host.getByLabel("Room password").fill("replay-test");
  await host.getByRole("button", { name: "Create private duel" }).click();
  const code = await host.locator(".room-code strong").innerText();
  await guest.getByRole("button", { name: "Join room", exact: true }).click();
  await guest.getByLabel("Room code").fill(code);
  await guest.getByLabel("Room password").fill("replay-test");
  await guest.getByRole("button", { name: "Join duel" }).click();
  await Promise.all(pages.map(async (page) => {
    await page.getByLabel("Your deck").selectOption({ label: "Replay deck" });
    await page.getByRole("button", { name: "Use deck" }).click();
  }));
  await guest.getByRole("button", { name: "Ready", exact: true }).click({ timeout: 120000 });
  await host.getByRole("button", { name: "Ready", exact: true }).click({ timeout: 120000 });
  // The roll, play/draw and other pregame choices can precede the first mulligan.
  let kept = false;
  const answered = new Set();
  const deadline = Date.now() + 90000;
  while (!kept && Date.now() < deadline) {
    for (const [page, prompt] of prompts) {
      const key = `${pages.indexOf(page)}:${prompt.promptId}`;
      if (answered.has(key)) continue;
      const button = (label) => page.getByRole("button", { name: label, exact: true }).last();
      console.log("Forge prompt:", prompt.kind, prompt.title);
      if (prompt.kind === "chooseFromSelection") {
        await page.locator(".decision .choices button").first().click();
        await button("Confirm").click();
      } else {
        const label = prompt.kind === "mulligan" ? "Keep hand" :
          prompt.kind === "chooseBoolean" ? prompt.choices[0].label : "Continue";
        await button(label).click({ timeout: 8000 });
      }
      answered.add(key);
      kept = prompt.kind === "mulligan";
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(kept, "Reached a keep-hand decision");
  await host.getByRole("button", { name: "Concede game", exact: true }).click();
  await host.getByRole("button", { name: "Match replays" }).click();
  await host.getByRole("button", { name: "Download and open" }).first().click();
  await host.getByLabel("Forge replay", { exact: true }).waitFor();
  const fileReady = host.waitForEvent("download");
  await host.getByRole("button", { name: "Export .hpr" }).click();
  const download = await fileReady;
  const path = process.env.CLUB_TEST_REPLAY_EXPORT ?? await download.path();
  if (process.env.CLUB_TEST_REPLAY_EXPORT) await download.saveAs(path);
  const file = await readFile(path);
  const magic = Buffer.from("HEXPROOF-REPLAY-1\n");
  assert.ok(file.subarray(0, magic.length).equals(magic));
  const raw = inflateSync(file.subarray(magic.length + 4));
  assert.equal(raw.length, file.readUInt32BE(magic.length));
  const doc = JSON.parse(raw);
  assert.ok(doc.metadata.finished && doc.metadata.complete);
  assert.ok(!Object.hasOwn(doc.metadata, "token"));
  const operations = doc.frames.filter((f) => f.kind === "Operation");
  assert.ok(operations.some((f) => /keep/i.test(f.text)), "Accepted keep-hand operation is recorded");
  await host.getByRole("button", { name: "Back to replays" }).click();
  await host.getByLabel("Open .hpr file").setInputFiles(path);
  await host.getByText("Event history", { exact: true }).click();
  await host.getByLabel("Player operations only").check();
  await host.locator(".replay-events button").first().click();
  await host.getByRole("button", { name: "Previous frame" }).click();
  assert.deepEqual(errors, []);
  console.log(`PASS real two-seat Forge match, ${doc.frames.length} frames, ${operations.length} accepted operations, .hpr export, reimport and step backward`);
} catch (error) {
  for (const page of testPages) {
    const prompt = prompts.get(page);
    console.error("Last decision", prompt?.kind, prompt?.title, "role alerts", await page.getByRole("alert").allTextContents());
    console.error("Available buttons", (await page.getByRole("button").allTextContents()).slice(-28));
  }
  throw error;
} finally { await browser.close(); }
