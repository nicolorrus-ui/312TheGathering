// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

// Both players use zero-cost permanents so the checks can run from an ordinary shuffled start.
export async function checkBattlefieldLayout({ seats, watch, until, button, zone, active, hand, field }) {
  const wanted = ["Plains", "Mox Pearl", "Memnite", "Bone Saw"];
  let tapped = false, actor, target, gear, positions, tapSource;
  const resourcePositions = p => field(p).locator('[data-field-group="resources"] [data-object]').evaluateAll(nodes =>
    nodes.map(e => { const rect = e.getBoundingClientRect(); return [e.dataset.object,
      rect.left - e.closest(".field-row").getBoundingClientRect().left, rect.width]; }));
  const screenshotDir = process.env.CLUB_TEST_SCREENSHOTS;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  for (let attempt = 0; attempt < 950; attempt++) {
    const peer = await until(() => seats.find(p => p.game && p.prompt?.pending && p.prompt.gameId === p.game.gameId
      && !p.handled.has(p.prompt.promptId)), "native battlefield decision");
    const q = peer.prompt;
    peer.handled.add(q.promptId);
    const mine = zone(peer, "battlefield");
    const ownMain = peer.game.activeSeat === peer.seat && ["main1", "main2"].includes(peer.game.step);
    if (process.env.CLUB_TEST_TRACE) console.log(peer.name, peer.game.turn, q.kind, q.title, mine.map(c => c.identity?.name));
    if (q.kind === "chooseAction") {
      if (!actor || actor === peer) {
        if (mine.some(c => c.id === gear && c.attachedTo === target)) {
          for (const observer of [...seats, watch]) {
            const host = observer.page.locator(`.field-cluster[data-host="${target}"]`);
            await host.locator(`[data-object="${gear}"][data-attached-to="${target}"] button`).waitFor();
            assert.equal(await host.locator(`button[data-card-id="${target}"]`).count(), 1);
            assert.equal(await host.locator(".table-card").count(), 2);
          }
          assert(tapped && mine.find(c => c.id === tapSource)?.tapped);
          if (screenshotDir) await peer.page.screenshot({ path: join(screenshotDir, "battlefield-attached.png") });
          assert.deepEqual([...seats, watch].flatMap(p => p.errors), []);
          console.log("PASS real Forge three battlefield rows, stable resource slots after tap, equipping targets, both seats and spectator");
          return;
        }
        if (ownMain && !peer.game.stack.length) {
          const addition = wanted.find(name => !mine.some(c => c.identity?.name === name) &&
            q.options.some(o => ["cast", "playLand"].includes(o.kind) && zone(peer, "hand").some(c => c.id === o.cardId && c.identity?.name === name)));
          if (addition) {
            await active(peer, hand(peer), addition).click();
            continue;
          }
          if (wanted.every(name => mine.some(c => c.identity?.name === name))) {
            actor = peer;
            target = mine.find(c => c.identity.name === "Memnite").id;
            gear = mine.find(c => c.identity.name === "Bone Saw").id;
            const row = name => field(peer).locator(`[data-field-group="${name}"]`);
            await row("resources").getByRole("button", { name: "Mox Pearl" }).waitFor();
            await row("resources").getByRole("button", { name: "Plains" }).waitFor();
            await row("creatures").getByRole("button", { name: "Memnite" }).waitFor();
            await row("utility").getByRole("button", { name: "Bone Saw" }).waitFor();
            if (!tapped) {
              positions = await resourcePositions(peer);
              tapSource = mine.find(c => c.identity.name === "Plains").id;
              const visibleRows = await field(peer).evaluate(area => {
                const bounds = area.getBoundingClientRect();
                return [...area.querySelectorAll(".field-row")].every(row => {
                  const rect = row.getBoundingClientRect();
                  return rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1;
                });
              });
              assert(visibleRows, "all three home rows fit beside the sparse opposing battlefield");
              if (screenshotDir) {
                await peer.page.locator(".moving-card").first().waitFor({ state: "detached" });
                await peer.page.screenshot({ path: join(screenshotDir, "battlefield-rows.png") });
              }
              await active(peer, field(peer), "Plains").click();
              tapped = true;
            } else {
              assert.deepEqual(await resourcePositions(peer), positions, "tapping a land keeps both resource positions stable");
              await active(peer, field(peer), "Bone Saw").click();
            }
            continue;
          }
        }
      }
      await button(peer, "Pass priority").click();
    } else if (q.kind === "chooseBoardTargets") {
      await field(peer).locator(`button[data-card-id="${target}"]`).click();
    } else if (q.kind === "payManaCost") await peer.page.getByRole("button", { name: /^(Auto Pay|Confirm payment)$/ }).first().click();
    else if (q.kind === "mulligan") await button(peer, "Keep hand").click();
    else if (q.kind === "chooseAttackers") await button(peer, "No Attack").click();
    else if (q.kind === "chooseBlockers") await button(peer, "Confirm").click();
    else if (q.kind === "chooseBoolean") await button(peer, q.choices[0].label).click();
    else if (q.kind === "chooseCards") {
      for (const c of q.cards.filter(c => !c.readOnly).slice(0, q.minCardSelections))
        await peer.page.locator(`.own-hand [data-card-id="${c.id}"]`).click();
      if (q.maxCardSelections !== 1) await button(peer, "Confirm").click();
    } else throw Error(q.kind + " " + q.title);
  }
  throw Error("Native duel did not reach the equipment scenario");
}

export async function checkChangingBattlefield({ seats, watch, until, button, zone, active, hand, field }) {
  const factoryName = "Mishra's Factory";
  const castOrder = [factoryName, "Mox Pearl", "Mox Jet", "Mox Emerald", "Mox Sapphire", "Sleeper Agent", "Chatterstorm"];
  const table = p => p.game.zones.filter(z => z.zone === "battlefield").flatMap(z => z.cards);
  const group = (p, seat, name) => p.page.locator(`.battlefield[data-seat="${seat}"] [data-field-group="${name}"]`);
  const order = row => row.locator("[data-card-id]").evaluateAll(buttons => buttons.map(b => b.dataset.cardId));
  let actor, factoryId, oldOrder, animated = false, activated = false, transferred = false;
  for (let action = 0; action < 160; action++) {
    const reverted = () => animated && table(actor).find(c => c.id === factoryId)?.creature === false;
    const peer = await until(() => reverted() || seats.find(p => p.game && p.prompt?.pending && !p.handled.has(p.prompt.promptId)),
      "Forge priority or the land losing its creature type");
    if (peer === true) {
      for (const p of [...seats, watch]) {
        await group(p, actor.seat, "resources").locator(`[data-card-id="${factoryId}"]`).waitFor();
        assert.deepEqual(await order(group(p, actor.seat, "creatures")), oldOrder);
      }
      assert(transferred);
      console.log("PASS real Mishra’s Factory moved between resource and creature rows in both directions,",
        oldOrder.length, "independent Squirrel tokens retained order, and Sleeper Agent changed controller");
      return;
    }
    const q = peer.prompt, ownMain = peer.game.activeSeat === peer.seat && ["main1", "main2"].includes(peer.game.step);
    peer.handled.add(q.promptId);
    if (process.env.CLUB_TEST_TRACE) console.log(peer.name, peer.game.turn, peer.game.step, q.kind, q.title, q.choices?.map(c => c.label));
    if (q.kind === "chooseAction") {
      if (!actor && ownMain) actor = peer;
      if (actor === peer && ownMain && !peer.game.stack.length) {
        const next = castOrder.find(name => zone(peer, "hand").some(c => c.identity?.name === name &&
          q.options.some(o => o.cardId === c.id && ["cast", "playLand"].includes(o.kind))));
        if (next) { await active(peer, hand(peer), next).click(); continue; }
        const cards = table(peer), land = cards.find(c => c.identity?.name === factoryName);
        const agent = cards.find(c => c.identity?.name === "Sleeper Agent");
        const squirrels = cards.filter(c => c.identity?.token && c.typeLine?.includes("Squirrel"));
        if (!activated && squirrels.length >= 6 && agent?.controllerSeat !== peer.seat && land && agent) {
          assert.equal(agent.ownerSeat, peer.seat);
          for (const p of [...seats, watch]) {
            await group(p, agent.controllerSeat, "creatures").locator(`[data-card-id="${agent.id}"]`).waitFor();
            await group(p, peer.seat, "resources").locator(`[data-card-id="${land.id}"]`).waitFor();
          }
          transferred = true;
          factoryId = land.id;
          oldOrder = await order(group(peer, peer.seat, "creatures"));
          assert.deepEqual(new Set(oldOrder), new Set(squirrels.map(c => c.id)));
          await active(peer, field(peer), factoryName).click();
          activated = true;
          const local = peer.page.getByRole("group", { name: "Choose an action", exact: true });
          if (await local.isVisible()) await local.getByRole("button", { name: /2\/2|becomes?.*creature/i }).click();
          continue;
        }
        if (activated && !animated && land?.creature) {
          assert(land.land && land.typeLine.includes("Artifact"));
          for (const p of [...seats, watch]) {
            const row = group(p, peer.seat, "creatures");
            await row.locator(`[data-card-id="${factoryId}"]`).waitFor();
            assert.deepEqual(await order(row), [...oldOrder, factoryId]);
            assert.equal(await group(p, peer.seat, "resources").locator(`[data-card-id="${factoryId}"]`).count(), 0);
          }
          const viewport = peer.page.viewportSize();
          await peer.page.setViewportSize({ width: 390, height: 844 });
          await peer.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
          const area = field(peer), reached = new Set();
          const nextPage = area.getByRole("button", { name: "Next battlefield page" });
          do {
            assert(await area.evaluate(e => [e, ...e.querySelectorAll(".field-row")].every(node => {
              const css = getComputedStyle(node);
              return (!["auto", "scroll"].includes(css.overflowX) || node.scrollWidth <= node.clientWidth + 1)
                && (!["auto", "scroll"].includes(css.overflowY) || node.scrollHeight <= node.clientHeight + 1);
            })),
            "dense mobile battlefields fit without scrolling");
            const ids = await group(peer, peer.seat, "creatures").locator("[data-card-id]").evaluateAll(buttons =>
              buttons.filter(button => {
                const r = button.getBoundingClientRect();
                return [0.1, 0.35, 0.65, 0.9].some(x => [0.1, 0.35, 0.65, 0.9].some(y =>
                  button.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height * y))));
              }).map(button => button.dataset.cardId));
            ids.forEach(id => reached.add(id));
            if (!await nextPage.count() || !await nextPage.isEnabled()) break;
            await nextPage.click();
          } while (true);
          assert.deepEqual(reached, new Set([...oldOrder, factoryId]),
            "each token and the animated land have an exposed hit target without scrolling");
          await peer.page.setViewportSize(viewport);
          animated = true;
        }
      }
      await button(peer, "Pass priority").click();
    } else if (q.kind === "chooseBoardTargets") {
      const target = q.targets.find(t => t.seat !== undefined && t.seat !== peer.seat);
      assert(target);
      const destination = peer.page.locator(`.player-life[data-seat="${target.seat}"]`);
      const offered = await until(async () => peer.responses.some(r => r.promptId === q.promptId) ? "automatic"
        : await destination.getAttribute("data-actionable") === "true" && "click", "control-change target");
      if (offered === "click") await destination.click();
    } else if (q.kind === "chooseFromSelection") {
      const ability = q.choices.find(c => /2\/2|becomes?.*creature/i.test(c.label));
      assert(ability, JSON.stringify(q.choices));
      await button(peer, ability.label).click();
    } else if (q.kind === "payManaCost") await peer.page.getByRole("button", { name: /^(Auto Pay|Confirm payment)$/ }).first().click();
    else if (q.kind === "mulligan") await button(peer, "Keep hand").click();
    else if (q.kind === "chooseBoolean") await button(peer, q.choices[0].label).click();
    else if (q.kind === "chooseAttackers") await button(peer, "No Attack").click();
    else if (q.kind === "chooseBlockers" || q.kind === "reorder") await button(peer, "Confirm").click();
    else throw Error(q.kind + " " + q.title);
  }
  throw Error("Did not see the animated land revert");
}
