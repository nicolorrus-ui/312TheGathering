// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";

// Observe the actual animated geometry before either seat answers. A rightward
// animation starting at the middle of the battlefield would miss this check.
async function trackAbilityFlights(peer) {
  await peer.page.evaluate(() => {
    window.stackFlights = [];
    const center = (el) => {
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const positions = (selector, key) => Object.fromEntries(
      Array.from(document.querySelectorAll(selector), node => [node.dataset[key], center(node)]));
    const lastBoard = {};
    const sampleBoard = () => {
      Object.assign(lastBoard, positions(".battlefield [data-card-id]", "cardId"));
      requestAnimationFrame(sampleBoard);
    };
    requestAnimationFrame(sampleBoard);
    const observer = new MutationObserver(records => {
      for (const change of records) for (const ghost of change.addedNodes) {
        if (!ghost.matches?.('.moving-card[data-from="battlefield"][data-to="stack"]')) continue;
        const animation = ghost.getAnimations()[0];
        if (!animation) continue;
        const stops = animation.effect.getKeyframes().map(frame => {
          const p = new DOMMatrix(frame.transform).transformPoint(
            new DOMPoint(ghost.offsetWidth / 2, ghost.offsetHeight / 2));
          return { x: p.x / p.w, y: p.y / p.w };
        });
        window.stackFlights.push({ start: stops[0], end: stops.at(-1),
          permanents: positions(".battlefield [data-card-id]", "cardId"), lastBoard: { ...lastBoard },
          entries: positions("[data-stack-id]", "stackId") });
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

async function checkFlight(peer, item, departed = false) {
  const key = { id: item.id, sourceId: item.sourceId, departed };
  await peer.page.waitForFunction(({ id, sourceId, departed }) =>
    window.stackFlights.some(f => f.entries[id] && (departed ? f.lastBoard : f.permanents)[sourceId]),
  key, { timeout: 6000 });
  const sample = await peer.page.evaluate(({ id, sourceId, departed }) => {
    const f = window.stackFlights.find(f => f.entries[id] && (departed ? f.lastBoard : f.permanents)[sourceId]);
    const delta = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
    return { originError: delta(f.start, (departed ? f.lastBoard : f.permanents)[sourceId]), landingError: delta(f.end, f.entries[id]),
      distance: delta(f.start, f.end) };
  }, key);
  assert(sample.distance > 80 && sample.originError < 4 && sample.landingError < 4,
    peer.name + " ability movement " + JSON.stringify(sample));
  return sample;
}

export async function checkStackPriority({ seats, watch, until, button, zone, active, hand, field }) {
  const bauble = "Mishra's Bauble", garden = "Khalni Garden", pact = "Pact of the Titan";
  const viewers = [...seats, watch];
  await Promise.all(viewers.map(trackAbilityFlights));
  const hold = peer => peer.page.getByRole("switch", { name: "Hold priority" });
  for (const peer of seats) {
    await hold(peer).waitFor();
    assert.equal(await hold(peer).getAttribute("aria-checked"), "true", "fresh seat holds priority");
  }
  const opponentWindows = new Set();
  let actor, stage = "waiting", heldOwnSpell = false, choseTarget = false, flights;
  let opponentResponded = false, receivedResponse = false, activatedObject, startAt, sawTrigger, sawReturningAbility;
  for (let turns = 0; turns < 180; turns++) {
    const peer = await until(() => seats.find(p => p.game && p.prompt?.pending &&
      p.prompt.gameId === p.game.gameId && !p.handled.has(p.prompt.promptId) && !p.responses.some(r => r.promptId === p.prompt.promptId)), "next priority test input");
    const q = peer.prompt;
    peer.handled.add(q.promptId);
    const top = peer.game.stack[0];
    const myMain = peer.game.activeSeat === peer.seat && ["main1", "main2"].includes(peer.game.step);
    if (process.env.CLUB_TEST_TRACE)
      console.log(stage, peer.name, peer.game.turn, peer.game.step, q.kind, q.title, top);
    if (q.kind === "chooseBoolean") {
      await button(peer, q.choices.find(c => c.responseId === "choice:1").label).click();
    } else if (q.kind === "mulligan") {
      await button(peer, "Keep hand").click();
    } else if (q.kind === "chooseBoardTargets" && stage === "activation") {
      assert.equal(peer, actor);
      await button(peer, "Target " + seats.find(p => p !== actor).name).click();
      await button(peer, "Confirm").click();
      choseTarget = true;
    } else if (q.kind === "chooseAttackers") {
      await button(peer, "No Attack").click();
    } else if (q.kind === "chooseBlockers") {
      await peer.page.getByRole("button", { name: /^(No blocks|Confirm)$/ }).click();
    } else if (q.kind === "payManaCost") {
      await peer.page.getByRole("button", { name: /^(Auto Pay|Confirm payment)$/ }).first().click();
    } else if (q.kind === "chooseAction") {
      if (top?.identity?.name === pact) {
        assert.notEqual(top.controllerSeat, actor.seat);
        if (peer === actor) receivedResponse = true;
        await button(peer, "Pass priority").click();
        continue;
      }
      if (top) {
        assert.equal(top.controllerSeat, actor.seat);
        if (peer === actor) {
          if (stage === "heldSpell") heldOwnSpell = true;
          else if (q.afterOwnStackAction) {
            await until(() => peer.responses.some(r => r.promptId === q.promptId && r.responseId === "$pass"), "one automatic response to own spell or activation");
            continue;
          } else if (stage === "enters") sawTrigger = true;
          else if (stage === "activation" && receivedResponse) sawReturningAbility = true;
          else assert.fail("Unexpected second manual priority on " + stage);
        } else {
          opponentWindows.add(stage);
          if (stage !== "heldSpell") {
            assert.equal(await hold(actor).getAttribute("aria-checked"), "false");
            assert.equal(await button(actor, "Pass priority").and(actor.page.locator(":enabled")).count(), 0, "only the acting seat may pass");
          }
          if (stage === "enters") {
            assert.equal(top.identity?.name, garden);
            flights = await Promise.all(viewers.map(viewer => checkFlight(viewer, top)));
          }
          if (stage === "activation" && !opponentResponded) {
            assert.equal(top.sourceId, activatedObject);
            await Promise.all(viewers.map(p => checkFlight(p, top, true)));
            opponentResponded = true;
            await active(peer, hand(peer), pact).click();
            continue;
          }
        }
      } else if (!actor && myMain) {
        const cards = zone(peer, "hand").map(card => card.identity?.name);
        const otherHand = zone(seats.find(p => p !== peer), "hand");
        if (cards.includes(garden) && cards.filter(name => name === bauble).length >= 2 &&
            otherHand.some(c => c.identity?.name === pact)) {
          actor = peer;
          stage = "heldSpell";
          await active(peer, hand(peer), bauble).click();
          continue;
        }
      } else if (peer === actor && myMain && opponentWindows.has(stage)) {
        if (stage === "heldSpell") {
          assert(heldOwnSpell, "Hold permits responding to your own spell");
          await peer.page.keyboard.press("Control");
          await until(async () => await hold(peer).getAttribute("aria-checked") === "false", "Ctrl toggles Hold");
          startAt = actor.priorityHistory.length;
          stage = "enters";
          await active(peer, hand(peer), garden).click();
          continue;
        }
        if (stage === "enters") {
          assert(zone(peer, "battlefield").some(c => c.identity?.name === "Plant"));
          stage = "spell";
          await active(peer, hand(peer), bauble).click();
          continue;
        }
        if (stage === "spell") {
          stage = "activation";
          const source = active(peer, field(peer), bauble);
          activatedObject = await source.getAttribute("data-card-id");
          await field(peer).locator(`[data-card-id="${activatedObject}"]`).click();
          continue;
        }
        if (stage === "activation") {
          const automatic = actor.priorityHistory.slice(startAt).filter(h => h.afterOwn);
          assert.equal(automatic.length, 2, "exactly one self-initiated priority each for the cast and activation");
          assert.equal(new Set(automatic.map(h => h.topId)).size, 2);
          for (const h of automatic) assert(actor.responses.some(r => r.promptId === h.id && r.responseId === "$pass"));
          assert(sawTrigger && sawReturningAbility, "the trigger and the ability after a response retain ordinary priority");
          assert(choseTarget, "the activated ability asked for a target");
          assert(receivedResponse, "the hold-off seat received priority on the opponent's response");
          assert(zone(peer, "graveyard").some(c => c.identity?.name === bauble), "the sacrifice was paid");
          assert.deepEqual(viewers.flatMap(p => p.errors), []);
          console.log("PASS real held spell, one automatic pass after own spell and activation, retained ETB and returned ability priority, opponent decisions, mandatory target and source-to-stack animation", flights);
          return;
        }
      }
      await button(peer, "Pass priority").click();
    } else {
      throw Error("Unexpected real priority decision " + q.kind + ": " + q.title);
    }
  }
  throw Error("Priority scenario did not finish: " + stage);
}

// Even when both responses are delegated, the public ETB must reach the stack
// visibly before it resolves. Pure land decks ensure there is no instant response.
export async function checkAutoResolution({ seats, watch, until, button, zone, active, hand }) {
  const viewers = [...seats, watch];
  await Promise.all(viewers.map(trackAbilityFlights));
  for (const peer of seats) {
    const hold = peer.page.getByRole("switch", { name: "Hold priority" });
    await hold.waitFor();
    const stop = peer.page.getByRole("button", { name: "Opponent's turn · First main stop", exact: true });
    if (await stop.getAttribute("aria-pressed") === "true") await stop.click();
    await peer.page.keyboard.press("Control");
    await until(async () => await hold.getAttribute("aria-checked") === "false", "Ctrl disables Hold");
  }
  for (let i = 0; i < 100; i++) {
    const peer = await until(() => seats.find(p => p.game && p.prompt?.pending &&
      !p.handled.has(p.prompt.promptId)), "first main phase");
    const q = peer.prompt;
    peer.handled.add(q.promptId);
    if (q.kind === "chooseBoolean") await button(peer, q.choices.find(c => c.responseId === "choice:1").label).click();
    else if (q.kind === "mulligan") await button(peer, "Keep hand").click();
    else if (q.kind === "chooseAction" && peer.game.activeSeat === peer.seat && peer.game.step === "main1") {
      const counts = seats.map(p => p.responses.length);
      await active(peer, hand(peer), "Khalni Garden").click();
      await until(() => zone(peer, "battlefield").some(c => c.identity?.name === "Plant"),
        "Garden trigger resolves without another decision", 15000);
      for (const [seat, p] of seats.entries()) {
        const sent = p.responses.slice(counts[seat]);
        const actions = sent.filter(r => r.responseId !== "$pass");
        assert.equal(actions.length, Number(p === peer), "only the land play needed a manual action");
        for (const r of sent.filter(r => r.responseId === "$pass")) {
          assert(p.priorityHistory.some(h => h.id === r.promptId && ["none", "manaOnly"].includes(h.actions)),
            "the client passed only a native no-action or mana-only priority");
        }
      }
      const sourceId = zone(peer, "battlefield").find(c => c.identity?.name === "Khalni Garden").id;
      for (const p of viewers) {
        await p.page.waitForFunction(id => window.stackFlights.some(f => f.permanents[id]), sourceId, { timeout: 6000 });
      }
      assert.deepEqual(viewers.flatMap(p => p.errors), []);
      console.log("PASS real ETB source-to-stack animation and resolution with both seats automatically passing");
      return;
    } else if (q.kind === "chooseAction") {
      if (["none", "manaOnly"].includes(q.priorityActions)) {
        await until(() => peer.responses.some(r => r.promptId === q.promptId), "ordinary delegated priority");
      } else await button(peer, "Pass priority").click();
    } else throw Error("Unexpected automatic resolution test input " + q.kind);
  }
  throw Error("Did not reach the first main phase");
}
