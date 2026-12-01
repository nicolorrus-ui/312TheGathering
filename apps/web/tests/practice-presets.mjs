// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

// Run against a dedicated Club server with the practice Forge overlay.
import assert from "node:assert/strict";
import { on, once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

const origin = new URL(process.env.CLUB_TEST_URL || "http://127.0.0.1:57320");
const fixtures = {
  standard: "Red Deck Wins", pioneer: "The Rock", modern: "UrzaTron",
  legacy: "Doomsday", vintage: "Oath of Druids",
};
const tron = ["Urza's Tower", "Urza's Mine", "Urza's Power Plant"];
// Every opening hand can cast two spells before the bot draws. The Force costs
// reveal all four copies in public zones without exposing the bot's hand.
const freeArtifacts = ["Memnite", "Ornithopter", "Phyrexian Walker", "Shield Sphere", "Spellbook",
  "Tormod's Crypt", "Paradise Mantle", "Bone Saw", "Kite Shield", "Herbal Poultice", "Lodestone Bauble",
  "Welding Jar", "Gustha's Scepter", "Darksteel Relic", "Accorder's Shield"];
const spells = {
  standard: ["Captain James T. Kirk", "Burst Lightning", "Emberheart Challenger", "Hired Claw", "Sunspine Lynx",
    "Stadium Headliner", "Nova Hellkite", "Master of Barbs", "Samut, Hazoret's Champion", "The Naked Time"],
  pioneer: ["Tarmogoyf", "Fatal Push", "Bitter Triumph", "Culling Ritual", "Professor Dellian Fel", "Graveyard Trespasser",
    "Thoughtseize", "Emeritus of Abundance", "Sheoldred, the Apocalypse", "Duress", "Unholy Annex", "Abrupt Decay"],
};

async function waitForSlot() {
  const timeout = AbortSignal.timeout(90000);
  while (!timeout.aborted) {
    const status = await fetch(new URL("/forge-ready", origin), { signal: timeout });
    if (status.ok && (await status.json()).status === "ready") return;
    await sleep(300, undefined, { signal: timeout });
  }
}

function reply(prompt) {
  assert(prompt.supported, `unsupported decision ${prompt.kind}`);
  if (prompt.forcedResponse) return prompt.forcedResponse;
  switch (prompt.kind) {
    case "mulligan": return { responseId: "$keep" };
    case "chooseAction": return { responseId: "$pass" };
    case "chooseAttackers":
    case "chooseBlockers": return { responseId: "$submit", assignments: [] };
    case "acknowledge":
    case "diceRolled":
    case "revealCards": return { responseId: "$ack" };
    case "chooseCards": return { responseId: "$submit",
      cardIds: prompt.cards.filter(c => !c.readOnly).slice(0, prompt.minCardSelections).map(c => c.id) };
    case "chooseBoolean":
    case "chooseFromSelection": return { responseId: "$submit",
      choiceIds: prompt.choices.slice(0, prompt.minChoiceTotal).map(c => c.responseId) };
    default: throw new Error(`Unexpected human decision ${prompt.kind} — ${prompt.title}`);
  }
}

// Observe only the ordinary human seat. Outside Vintage, the pregame deck
// is all Plains to leave the bot's combo uninterrupted.
async function run(format) {
  await waitForSlot();
  const url = new URL("/ws", origin);
  url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url);
  const timeout = AbortSignal.timeout(150000);
  const frames = on(ws, "message", { signal: timeout, close: ["close"] });
  let id = 0;
  function send(type, payload = {}) {
    const request = String(++id);
    ws.send(JSON.stringify({ type, id: request, payload }));
    return request;
  }
  async function read() {
    const { value, done } = await frames.next();
    assert(!done, "club disconnected");
    const frame = JSON.parse(value[0].data);
    if (frame.type === "error") throw new Error(JSON.stringify(frame.payload));
    return frame;
  }
  async function request(type, payload) {
    const sent = send(type, payload);
    for (;;) {
      const frame = await read();
      if (sent === frame.id) return frame.payload;
    }
  }

  let room, game, lastPrompt, kept = false, counterTargets = 0, oathResolved = false;
  const answered = new Set(), botTurns = new Set(), lands = new Map(), played = new Set();
  try {
    await once(ws, "open", { signal: timeout });
    const human = `Practice QA ${format}`;
    await request("session.hello", { displayName: human, clientVersion: "club-practice-test/1", protocol: "hexproof.v3" });
    const created = await request("room.create", { name: `Practice ${format}`, format: "modern", deckFormat: format,
      matchMode: "bo1", practice: true, rulesMode: "forge", maxSeats: 2, cardLoadMode: "background",
      password: "", allowSpectators: false, spectatorsSeeHands: false });
    room = created.roomId;
    assert(room);
    console.log(`Created ${format} practice room ${room}`);
    const names = format === "vintage" ? freeArtifacts : ["Plains"];
    await request("deck.select", { format: "modern", deckFormat: format, name: "Practice test deck",
      mainboard: names.map(name => ({ name, count: 60 / names.length, setCode: "", collectorNumber: "" })), sideboard: [] });
    send("player.ready", { ready: true });
    for (;;) {
      const { type, payload } = await read();
      if (type === "room.snapshot") {
        assert.equal(payload.seats[1].displayName, `Practice opponent · ${fixtures[format]}`);
        continue;
      }
      if (type === "rules.prompt" && payload.pending && !answered.has(payload.promptId)) {
        assert.equal(payload.gameId, game?.gameId);
        answered.add(payload.promptId);
        lastPrompt = payload.kind;
        if (payload.kind === "mulligan") {
          const hand = game.zones.find(z => z.ownerSeat === 0 && z.zone === "hand");
          assert.equal(hand.count, 7);
          assert(hand.cards.every(c => names.includes(c.identity?.name)));
          const botHand = game.zones.find(z => z.ownerSeat === 1 && z.zone === "hand");
          assert.equal(botHand.count, 7);
          assert(botHand.cards.every(c => !c.visible && !c.identity), "bot's opening cards must remain private");
          kept = true;
        }
        let action;
        if (format === "vintage" && counterTargets < 2 && payload.kind === "chooseAction" && !game.stack.length) {
          action = payload.options.find(o => o.kind === "cast");
          if (action) counterTargets++;
        }
        if (payload.kind === "payManaCost") action = payload.options.find(o => o.responseId === "$auto-pay" || o.responseId === "$pay");
        send("rules.respond", { gameId: payload.gameId, promptId: payload.promptId,
          ...(action ? { responseId: action.responseId } : reply(payload)) });
        continue;
      }
      if (type !== "rules.snapshot") continue;
      game = payload;
      if (game.activeSeat === 1 && game.turn > 0) botTurns.add(game.turn);
      for (const zone of game.zones) {
        if (zone.ownerSeat !== 1 || zone.zone !== "battlefield") continue;
        for (const card of zone.cards) {
          const name = card.identity?.name;
          if (!name || !card.visible) continue;
          if (card.land && !lands.has(card.id)) lands.set(card.id, { name, turn: game.turn });
          if (!card.land) played.add(name);
        }
      }
      for (const obj of game.stack) {
        if (obj.controllerSeat === 1 && obj.identity?.name) played.add(obj.identity.name);
      }
      const publicField = game.zones.find(z => z.ownerSeat === 1 && z.zone === "battlefield")?.cards ?? [];
      if (format === "legacy" && game.gameOver) {
        assert.equal(game.winnerSeat, 1);
        assert.equal(botTurns.size, 1, "Doomsday must win during its first turn");
        assert(played.has("Doomsday") && played.has("Thassa's Oracle"), "expected the public Doomsday and Oracle plays");
        break;
      }
      if (format === "vintage" && !oathResolved && publicField.some(c => c.identity?.name === "Oath of Druids")) {
        assert.equal(botTurns.size, 1, "Oath should resolve during the bot's first turn");
        oathResolved = true;
      }
      if (oathResolved && counterTargets === 2) {
        const forces = zone => game.zones.find(z => z.ownerSeat === 1 && z.zone === zone)?.cards
          .filter(c => c.identity?.name === "Force of Will").length ?? 0;
        if (forces("exile") === 2 && forces("graveyard") === 2) break;
      }
      if (format === "modern" && lands.size >= 3) {
        assert.deepEqual([...lands.values()].slice(0, 3).map(l => l.name), tron);
        assert.deepEqual([...lands.values()].slice(0, 3).map(l => l.turn), [...botTurns].slice(0, 3));
        break;
      }
      if (spells[format] && lands.size && spells[format].some(s => [...played].some(name => name.split(" // ")[0] === s))) break;
      assert(!game.gameOver && botTurns.size <= 6,
        `${format}: expected plays not seen in time: lands=${JSON.stringify([...lands.values()])}, plays=${[...played]}`);
    }
    assert(kept, "tested human opening hand and submitted the keep decision");
    console.log(`PASS ${format}: ${botTurns.size} bot turn(s), lands ${[...lands.values()].map(l => l.name).join(", ")}; public plays ${[...played].join(", ")}`);
  } catch (e) {
    throw new Error(`${format} room ${room ?? "(not created)"}, turn ${game?.turn ?? "-"} ${game?.step ?? ""}, last decision ${lastPrompt ?? "-"}: ${e.message}`, { cause: e });
  } finally {
    try {
      if (room && ws.readyState === WebSocket.OPEN && !timeout.aborted) await request("room.leave");
    } finally {
      await frames.return();
      ws.close();
    }
  }
}

const formats = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(fixtures);
for (const format of formats) {
  assert(Object.hasOwn(fixtures, format), `no practice scenario for ${format}`);
  await run(format);
}
