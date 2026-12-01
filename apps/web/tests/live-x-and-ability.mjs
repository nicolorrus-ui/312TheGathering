// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import assert from "node:assert/strict";
import { controls, firstMainSequence } from "./live-duel-efficiency.mjs";

export async function checkXAndAbility(ctx) {
  const { button, zone, until, field } = ctx;
  const { advance, play, progress } = controls(ctx);
  const p = await firstMainSequence(ctx, ["Mox Pearl", "Mox Pearl", "Mox Ruby"]);
  const mine = (peer, kind) => peer === p && p.prompt.kind === kind;
  const stack = (actor, name) => mine(actor, "chooseAction") && p.game.stack.some(s => s.identity?.name === name);
  const permanent = name => zone(p, "battlefield").find(c => c.identity?.name === name);
  const bombName = "Ratchet Bomb", serpentName = "Stonecoil Serpent";
  const untapped = () => zone(p, "battlefield").filter(card => !card.tapped).length;

  await play(p, serpentName);
  await advance(actor => mine(actor, "chooseNumber"), "announce X for Stonecoil Serpent");
  const number = p.prompt.promptId;
  assert(p.prompt.minNumber <= 2 && p.prompt.maxNumber >= 2);
  const value = p.page.getByRole("spinbutton", { name: "Number", exact: true });
  await button(p, "Maximum Number").click();
  assert.equal(await value.inputValue(), String(p.prompt.maxNumber));
  await value.press("Home");
  assert.equal(await value.inputValue(), String(p.prompt.minNumber));
  await value.press("ArrowUp");
  assert.equal(await value.inputValue(), String(p.prompt.minNumber + 1));
  assert(!p.responses.some(r => r.promptId === number), "editing X waits for confirmation");
  await value.fill("2");
  await value.press("Enter");
  await advance(actor => mine(actor, "payManaCost"), "pay the announced value of X");
  assert.deepEqual(p.responses.filter(r => r.promptId === number).map(r => r.chosenNumber), [2]);
  const beforePay = untapped();
  const payment = actor => mine(actor, "payManaCost");
  const pearl = field(p).getByRole("button", { name: "Mox Pearl", exact: true }).and(field(p).locator('[data-actionable="true"]')).first();
  await pearl.click();
  await advance(payment, "one white mana paid towards X=2");
  assert.equal(untapped(), beforePay - 1);
  await button(p, "Auto Pay").click();
  await advance(payment, "auto-pay the remaining one mana and review");
  await button(p, "Confirm payment").waitFor();
  assert.equal(p.game.stack.length, 0);
  await button(p, "Undo").click();
  await advance(payment, "undo only the automatic part of the payment");
  assert.equal(untapped(), beforePay - 1, "the first manually selected source stays tapped");
  await button(p, "Auto Pay").click();
  await advance(payment, "review the remaining payment again");
  await button(p, "Confirm payment").click();
  await advance(actor => stack(actor, serpentName), "the paid X spell on the real stack");
  assert.equal(beforePay - untapped(), 2, "X=2 tapped exactly two one-mana sources");
  await progress(p);
  await advance(actor => mine(actor, "chooseAction") && permanent(serpentName), "Stonecoil Serpent resolved");
  const snake = permanent(serpentName);
  assert.deepEqual([snake.power, snake.toughness], ["2", "2"]);
  assert(snake.counters.some(counter => counter.value === 2), "Forge resolved X into two counters");
  console.log("PASS direct X input submitted exactly once, paid two mana, and entered as a 2/2 with two counters", number, snake.id);

  await play(p, "Mox Ruby");
  await advance(actor => mine(actor, "chooseAction") && !p.game.stack.length &&
    zone(p, "battlefield").filter(card => card.identity?.name === "Mox Ruby").length === 2, "two mana available for Ratchet Bomb");
  await play(p, bombName);
  await advance(actor => mine(actor, "chooseAction") && !p.game.stack.length && permanent(bombName), "both Ratchet Bomb abilities available");
  const bomb = permanent(bombName);
  const source = field(p).locator(`button[data-card-id="${bomb.id}"]`);
  await source.click();
  const menu = p.page.locator(".ability-menu");
  await menu.waitFor().catch(async error => {
    throw new Error("Source menu missing for " + JSON.stringify([bomb.id, p.prompt,
      await p.page.locator(".action-dock").innerText()]), { cause: error });
  });
  const charge = menu.getByRole("button", { name: /put a charge counter/i });
  await charge.waitFor();
  assert.equal(await menu.getByRole("button", { name: /destroy/i }).count(), 1, "the alternative sacrifice action is present");
  const sourceBox = await source.boundingBox(), menuBox = await menu.boundingBox();
  assert(sourceBox && menuBox);
  const x = sourceBox.x + sourceBox.width / 2;
  const gap = Math.min(Math.abs(sourceBox.y - menuBox.y - menuBox.height),
    Math.abs(menuBox.y - sourceBox.y - sourceBox.height));
  assert(x >= menuBox.x && x <= menuBox.x + menuBox.width && gap < 16,
    "source menu must remain adjacent even when clamped against a viewport edge: " + JSON.stringify([sourceBox, menuBox]));
  assert.equal(await p.page.locator(".decision:visible").count(), 0);
  const shortcut = await charge.getAttribute("aria-keyshortcuts");
  assert.match(shortcut, /^[1-9]$/);
  const menuPrompt = p.prompt.promptId;
  await charge.focus();
  await p.page.keyboard.press(shortcut);
  await until(() => p.responses.some(r => r.promptId === menuPrompt), "numbered source action submitted");
  await advance(actor => stack(actor, bombName), "Ratchet Bomb charge ability on the stack");
  assert(p.game.stack.some(item => item.sourceId === bomb.id && /charge counter/i.test(item.text)), "exact chosen source ability on stack");
  assert(permanent(bombName).tapped, "activating the ability paid its tap cost");
  await progress(p);
  await advance(actor => mine(actor, "chooseAction") && permanent(bombName)?.counters?.some(c => c.value === 1),
    "charge ability resolved on its original permanent");
  console.log("PASS numbered source menu put Ratchet Bomb's charge ability on stack, tapped the source and resolved one counter", bomb.id, menuPrompt);
}
