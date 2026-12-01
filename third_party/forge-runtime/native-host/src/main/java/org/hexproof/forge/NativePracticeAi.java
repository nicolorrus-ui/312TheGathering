// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.LobbyPlayer;
import forge.ai.ComputerUtilMana;
import forge.card.ColorSet;
import forge.card.MagicColor;
import forge.game.Game;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.card.CardCollectionView;
import forge.game.cost.CostExile;
import forge.game.cost.CostReturn;
import forge.game.phase.PhaseType;
import forge.game.player.DelayedReveal;
import forge.game.player.Player;
import forge.game.player.PlayerActionConfirmMode;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.zone.ZoneType;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Chooses actions for the two scripted practice openings. Forge executes every play and cost. */
final class NativePracticeAi extends NativePracticeController {
    private static final String WRAITH = "Street Wraith";
    private static final String ORACLE = "Thassa's Oracle";
    private static final String DIAMOND = "Lion's Eye Diamond";
    private static final String PETAL = "Lotus Petal";


    private enum Action { LAND, CAST, CYCLE, MANA }
    private record Play(String name, Action action) {}
    private static final List<Play> LEGACY = List.of(
            new Play("Underground Sea", Action.LAND), new Play("Dark Ritual", Action.CAST),
            new Play("Doomsday", Action.CAST), new Play(DIAMOND, Action.CAST),
            new Play(PETAL, Action.CAST), new Play(PETAL, Action.MANA), new Play("Ponder", Action.CAST),
            new Play(WRAITH, Action.CYCLE), new Play(WRAITH, Action.CYCLE),
            new Play(DIAMOND, Action.MANA), new Play(ORACLE, Action.CAST));
    private static final List<Play> VINTAGE = List.of(
            new Play("Forbidden Orchard", Action.LAND), new Play("Mox Ruby", Action.CAST),
            new Play("Oath of Druids", Action.CAST));

    private final boolean legacy;
    private final List<Play> opening;
    private final Set<SpellAbilityStackInstance> answered = new HashSet<>();
    private int next;
    private Deque<Card> searchChoices;
    private boolean pileArranged;

    NativePracticeAi(Game game, Player player, LobbyPlayer lobby, Integer starts, String format) {
        super(game, player, lobby, starts, format);
        legacy = "legacy".equals(format);
        opening = legacy ? LEGACY : VINTAGE;
    }

    @Override public List<SpellAbility> chooseSpellAbilityToPlay() {
        if (legacy && (next == opening.size() || player.getTurn() > 1)) return super.chooseSpellAbilityToPlay();
        var stack = getGame().getStack();
        SpellAbility top = stack.isEmpty() ? null : stack.peekAbility();
        if (top == null) answered.clear();
        else if (answered.contains(stack.peek())) return null;
        if (top != null && top.isSpell() && player.isOpponentOf(top.getActivatingPlayer())) {
            SpellAbility answer = counterspell(top);
            if (answer != null) {
                answered.add(stack.peek());
                return List.of(answer);
            }
        }
        if (next == opening.size() || player.getTurn() > 1) return super.chooseSpellAbilityToPlay();
        if (!getGame().getPhaseHandler().is(PhaseType.MAIN1, player)) return null;

        Play play = opening.get(next);
        if (play.name().equals(DIAMOND) && play.action() == Action.MANA) {
            // Keep priority after the second cycling cost, before its card draw resolves.
            if (top != null && (!top.isCycling() || !WRAITH.equals(top.getHostCard().getName())
                    || top.getActivatingPlayer() != player)) return null;
            if (top == null) return abandonOpening();
        } else if (top != null) {
            return null;
        }
        if (play.name().equals(DIAMOND) && play.action() == Action.CAST && !pileArranged) return abandonOpening();
        ZoneType zone = play.action() == Action.MANA ? ZoneType.Battlefield : ZoneType.Hand;
        for (Card card : player.getCardsIn(zone)) {
            if (!play.name().equals(card.getName())) continue;
            for (SpellAbility ability : card.getAllPossibleAbilities(player, true)) {
                boolean matches = switch (play.action()) {
                    case LAND -> ability.isLandAbility();
                    case CAST -> ability.isSpell() && ability.isBasicSpell();
                    case CYCLE -> ability.isCycling();
                    case MANA -> ability.isManaAbility();
                };
                if (matches && payable(ability)) {
                    next++;
                    return List.of(ability);
                }
            }
        }
        return abandonOpening();
    }

    private List<SpellAbility> abandonOpening() {
        next = opening.size();
        return super.chooseSpellAbilityToPlay();
    }

    private boolean payable(SpellAbility ability) {
        return ability.canPlay() && !getAi().hasFailedToCast(ability)
                && (ability.isLandAbility() || ComputerUtilMana.canPayManaCost(ability, player, 0, false));
    }

    private SpellAbility counterspell(SpellAbility target) {
        SpellAbility normalForce = null;
        for (Card card : player.getCardsIn(ZoneType.Hand)) {
            if (!(legacy ? "Daze" : "Force of Will").equals(card.getName())) continue;
            for (SpellAbility ability : card.getAllPossibleAbilities(player, true)) {
                if (ability.getApi() != ApiType.Counter || !ability.canTargetSpellAbility(target) || !payable(ability)) continue;
                if (ability.getPayCosts().hasSpecificCostType(legacy ? CostReturn.class : CostExile.class)) {
                    return target(ability, target);
                }
                if (!legacy && ability.isBasicSpell()) normalForce = ability;
            }
        }
        return normalForce == null ? null : target(normalForce, target);
    }

    private static SpellAbility target(SpellAbility ability, SpellAbility target) {
        ability.resetTargets();
        ability.getTargets().add(target);
        return ability;
    }

    @Override public Card chooseSingleCardForZoneChange(ZoneType destination, List<ZoneType> origin, SpellAbility source,
            CardCollection options, DelayedReveal reveal, String prompt, boolean optional, Player decider) {
        if (legacy && next < opening.size() && destination == ZoneType.Library && named(source, "Doomsday")) {
            if (searchChoices == null) searchChoices = new ArrayDeque<>(pileFrom(options));
            if (!searchChoices.isEmpty() && options.contains(searchChoices.peek())) {
                if (reveal != null) reveal(reveal);
                return searchChoices.remove();
            }
        }
        return super.chooseSingleCardForZoneChange(destination, origin, source, options, reveal, prompt, optional, decider);
    }

    private static List<Card> pileFrom(CardCollectionView offered) {
        List<Card> selected = new ArrayList<>();
        for (String name : DOOMSDAY_PILE) {
            Card card = offered.stream().filter(c -> name.equals(c.getName()) && !selected.contains(c)).findFirst().orElse(null);
            if (card == null) return List.of();
            selected.add(card);
        }
        return selected;
    }

    @Override public CardCollectionView orderMoveToZoneList(CardCollectionView cards, ZoneType destination, SpellAbility source) {
        if (legacy && next < opening.size() && destination == ZoneType.Library && source != null
                && source.getApi() == ApiType.RearrangeTopOfLibrary) {
            List<Card> order = List.of();
            if (named(source, "Doomsday")) {
                order = pileFrom(cards);
                pileArranged = order.size() == cards.size() && !order.isEmpty();
            } else if (named(source, "Ponder") && pileArranged) {
                order = new ArrayList<>(cards);
            }
            if (!order.isEmpty() && order.size() == cards.size()) {
                // Forge moves each returned card to position zero.
                Collections.reverse(order);
                return new CardCollection(order);
            }
        }
        return super.orderMoveToZoneList(cards, destination, source);
    }

    @Override public boolean confirmAction(SpellAbility source, PlayerActionConfirmMode mode, String message,
            List<String> options, Card card, Map<String, Object> params) {
        if (legacy && next < opening.size() && pileArranged && named(source, "Ponder")
                && source.getApi() == ApiType.RearrangeTopOfLibrary && source.hasParam("MayShuffle")) return false;
        return super.confirmAction(source, mode, message, options, card, params);
    }

    @Override public byte chooseColor(String message, SpellAbility source, ColorSet colors) {
        if (legacy && next < opening.size() && colors.hasBlue() && (named(source, PETAL) || named(source, DIAMOND))) {
            return MagicColor.BLUE;
        }
        return super.chooseColor(message, source, colors);
    }

    private static boolean named(SpellAbility ability, String name) {
        return ability != null && name.equals(ability.getHostCard().getName());
    }
}
