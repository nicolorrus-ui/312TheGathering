// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.ai.ComputerUtilMana;
import forge.card.CardStateName;
import forge.game.card.Card;
import forge.game.card.CardCopyService;
import forge.game.mana.Mana;
import forge.game.mana.ManaCostBeingPaid;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Forecast two different cards against one budget. Neither spell is cast and no mana is spent. */
final class NativePracticeMana {
    private NativePracticeMana() {}

    private record Spell(SpellAbility ability, ManaCostBeingPaid cost) {}
    private record Remaining(String left, String right) {}
    private record Payment(ManaCostBeingPaid left, ManaCostBeingPaid right, int life) {
        boolean complete() { return left.isPaid() && right.isPaid(); }
    }

    static boolean canPayPair(Player player, List<Card> cards) {
        var resources = NativeManaPlanner.practiceResources(player);
        List<List<Spell>> spells = new ArrayList<>();
        for (Card card : cards) {
            List<SpellAbility> routes = new ArrayList<>(card.getSpells());
            if (card.isModal() && card.hasState(CardStateName.Backside))
                routes.addAll(card.getState(CardStateName.Backside).getNonManaAbilities());
            if (card.hasState(CardStateName.Secondary))
                routes.addAll(card.getState(CardStateName.Secondary).getNonManaAbilities());
            List<Spell> options = new ArrayList<>();
            for (SpellAbility route : routes) {
                if (!route.isSpell() || route.getPayCosts() == null || route.getPayCosts().hasNoManaCost()
                        || route.getPayCosts().getCostMana().getMana().isNoCost()) continue;
                Card forecast = CardCopyService.getLKICopy(card);
                forecast.setZone(card.getZone());
                CardStateName face = route.getCardStateName();
                if (face != null && forecast.hasState(face)) forecast.setState(face, false);
                SpellAbility ability = route.copy(forecast, player, true);
                var cost = ComputerUtilMana.calculateManaCost(ability.getPayCosts(), ability, player, true, 0, false);
                Spell next = new Spell(ability, cost);
                for (var otherCard : spells)
                    for (var other : otherCard)
                        if (canPay(player, resources, other, next)) return true;
                options.add(next);
            }
            spells.add(options);
        }
        return false;
    }

    private static boolean canPay(Player player, List<NativeManaPlanner.Source> resources, Spell left, Spell right) {
        Payment initial = new Payment(left.cost(), right.cost(), player.getLife());
        if (initial.complete()) return true;
        Map<Remaining, Payment> states = new HashMap<>();
        retain(states, initial);
        for (var source : resources) {
            // All modes of this permanent start from the same state; each physical source is used at most once.
            var nextSource = new HashMap<>(states);
            for (Payment before : states.values()) {
                for (var mode : source.options()) {
                    int life = before.life() - mode.life();
                    if (mode.life() > 0 && life <= 0 && !player.cantLoseForZeroOrLessLife()) continue;
                    Map<Remaining, Payment> partial = new HashMap<>();
                    retain(partial, new Payment(before.left(), before.right(), life));
                    for (Mana mana : mode.output()) {
                        var nextMana = new HashMap<>(partial);
                        for (Payment p : partial.values()) {
                            if (allocate(player, left, mana, p, true, nextMana)
                                    || allocate(player, right, mana, p, false, nextMana)) return true;
                        }
                        partial = nextMana;
                    }
                    for (Payment p : partial.values()) retain(nextSource, p);
                }
            }
            states = nextSource;
        }
        return false;
    }

    private static boolean allocate(Player player, Spell spell, Mana mana, Payment p, boolean left, Map<Remaining, Payment> result) {
        if (!mana.meetsManaRestrictions(spell.ability()) || !spell.ability().allowsPayingWithShard(mana.getSourceCard(), mana.getColor()))
            return false;
        ManaCostBeingPaid cost = left ? p.left() : p.right();
        for (var shard : cost.getDistinctShards()) {
            var remaining = new ManaCostBeingPaid(cost);
            if (!remaining.forecastPayment(mana, player.getManaPool(), shard)) continue;
            var paid = left ? new Payment(remaining, p.right(), p.life()) : new Payment(p.left(), remaining, p.life());
            if (paid.complete()) return true;
            retain(result, paid);
        }
        return false;
    }

    private static void retain(Map<Remaining, Payment> result, Payment state) {
        var key = new Remaining(state.left().toString(), state.right().toString());
        Payment previous = result.get(key);
        if (previous == null || previous.life() < state.life()) result.put(key, state);
    }
}
