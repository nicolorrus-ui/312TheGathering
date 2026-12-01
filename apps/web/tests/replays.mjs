// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deflateSync, inflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const fixture = async (name) => JSON.parse(await readFile(new URL(`../../../testdata/protocol/v3/${name}.json`, import.meta.url))).payload;
const [grant, pageData] = await Promise.all([fixture("forge-replay-grant"), fixture("forge-replay-page")]);
const first = pageData.frames[0];
const second = { ...first, kind: "Operation", sequence: 2, text: "Cast Lightning Bolt.", elapsedMs: 1300 };
const magic = Buffer.from("HEXPROOF-REPLAY-1\n");
const oldFrame = structuredClone(first);
delete oldFrame.text;
delete oldFrame.snapshot.players[0].manaPool;
const document = { schemaVersion: 1, metadata: { ...grant }, frames: [oldFrame] };
delete document.metadata.roomName;
delete document.metadata.players;
delete document.metadata.token;
const raw = Buffer.from(JSON.stringify(document));
const size = Buffer.alloc(4);
size.writeUInt32BE(raw.length);
const legacy = Buffer.concat([magic, size, deflateSync(raw)]);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const commands = [];
  await page.route("**/card-art?**", (r) => r.abort());
  await page.routeWebSocket("**/ws", (socket) => socket.onMessage((raw) => {
    const { type, id, payload } = JSON.parse(raw.toString());
    commands.push(type);
    if (type === "session.hello") {
      socket.send(JSON.stringify({ type: "session.welcome", id, payload: { resumeToken: "seat", forgeRulesAvailable: true } }));
      socket.send(JSON.stringify({ type: "replay.forge_grant", payload: grant }));
    } else if (type === "replay.forge_get") {
      assert.equal(payload.token, grant.token);
      const offset = payload.offset;
      assert.ok(offset === 0 || offset === 1);
      socket.send(JSON.stringify({ type: "replay.forge_page", id, payload: { ...pageData, offset, total: 2, frames: [offset ? second : first] } }));
    }
  }));
  await page.goto(process.env.CLUB_TEST_URL ?? "http://127.0.0.1:57320");
  await page.getByRole("button", { name: "Match replays" }).click();
  const file = page.getByLabel("Open .hpr file");
  const upload = (buffer) => file.setInputFiles({ name: "desktop.hpr", mimeType: "application/octet-stream", buffer });
  const bad = Buffer.from(legacy);
  bad.writeUInt32BE(1, magic.length);
  await upload(bad);
  await page.getByRole("alert").waitFor();
  await upload(legacy);
  await page.getByLabel("Forge replay", { exact: true }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Next frame" }).isDisabled());
  await page.getByRole("region", { name: "Alice's hand" }).waitFor();
  await page.getByRole("button", { name: "Back to replays" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByLabel("Player name").fill("Alice");
  await page.getByRole("button", { name: "Enter club" }).click();
  await page.getByRole("button", { name: "Match replays" }).click();
  await page.getByRole("button", { name: "Download and open" }).click();
  await page.getByText("Event history", { exact: true }).click();
  await page.getByLabel("Player operations only").check();
  await page.getByRole("button", { name: /#2.*Cast Lightning Bolt/ }).click();
  assert.ok(await page.getByRole("button", { name: "Next frame" }).isDisabled());
  await page.getByRole("button", { name: "Previous frame" }).click();
  const nextDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export .hpr" }).click();
  const out = await readFile(await (await nextDownload).path());
  assert.deepEqual(out.subarray(0, magic.length), magic);
  const inflated = inflateSync(out.subarray(magic.length + 4));
  assert.equal(out.readUInt32BE(magic.length), inflated.length);
  const parsed = JSON.parse(inflated);
  assert.deepEqual(parsed.frames, [first, second]);
  assert.ok(!Object.hasOwn(parsed.metadata, "token") && !Object.hasOwn(parsed.metadata, "server"));
  assert.ok(!commands.some((c) => c.startsWith("rules.") || c.startsWith("game.")));
  assert.deepEqual(errors, []);
  console.log("PASS legacy .hpr import, bounded inflation, participant pages, operation seek, reverse step, portable export and read-only playback");
} finally { await browser.close(); }
