// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.game.GameStage;
import forge.game.card.Card;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import java.util.List;
import static org.hexproof.forge.NativeCallbackRegressionTest.card;
import static org.hexproof.forge.NativeCallbackRegressionTest.require;

/** Exercises each choice across Forge's real casting, mana, stack and resolution boundaries. */
final class NativePracticeComboRegressionTest {
    static final List<String> LEGACY_HAND = List.of("Underground Sea", "Dark Ritual", "Doomsday", "Lion's Eye Diamond",
            "Ponder", "Daze", "Lotus Petal");
    private static final List<String> PILE = List.of("Street Wraith", "Street Wraith", "Thassa's Oracle", "Edge of Autumn", "Cavern of Souls");
    static final List<String> VINTAGE_HAND = List.of("Forbidden Orchard", "Mox Ruby", "Oath of Druids",
            "Force of Will", "Force of Will", "Force of Will", "Force of Will");

    static void run(NativeGuiBase base) {
        for (String format : List.of("legacy", "vintage")) {
            exercise(base, format, false);
            exercise(base, format, true);
        }
        System.out.println("PASS Legacy Doomsday pile, Ponder, cycling response, Oracle, Vintage Oath and alternate-cost counters");
    }

    private static void exercise(NativeGuiBase base, String format, boolean interrupt) {
        boolean legacy = format.equals("legacy");
        var config = NativeAiRegressionTest.setup("practice-" + format, 1);
        try (NativeSession session = new NativeSession(config, base); var scope = session.context.enter()) {
            var game = session.game;
            Player ai = game.getRegisteredPlayers().get(1);
            Player human = game.getRegisteredPlayers().get(0);
            var controller = (NativePracticeAi) ai.getController();
            game.setAge(GameStage.Play);
            game.setStartingPlayer(ai);
            game.getPhaseHandler().devModeSet(PhaseType.MAIN1, ai, false, 1);
            ai.incrementTurn();
            ai.setLife(20, null);
            human.setLife(20, null);
            for (String name : legacy ? LEGACY_HAND : VINTAGE_HAND) card(game, ai, name, ZoneType.Hand);
            for (String name : PILE.reversed()) card(game, ai, name, ZoneType.Library);
            for (int i = 0; i < 7; i++) card(game, ai, "Island", ZoneType.Library);
            act(controller, legacy ? "Underground Sea" : "Forbidden Orchard");
            if (interrupt) {
                Card targetCard = card(game, human, "Dark Ritual", ZoneType.Stack);
                SpellAbility target = targetCard.getFirstSpellAbility();
                target.setActivatingPlayer(human);
                game.getStack().add(target);
                SpellAbility answer = act(controller, legacy ? "Daze" : "Force of Will");
                require(answer.getTargets().getFirstTargetedSpell() == target, "Counter missed the opposing spell");
                require(game.getStack().size() == 2, "Counter was not actually cast");
                if (legacy) require(names(ai, ZoneType.Hand).contains("Underground Sea"), "Daze did not return the land");
                else require(ai.getLife() == 19 && names(ai, ZoneType.Exile).equals(List.of("Force of Will")), "Force did not pay life and exile");
                var again = controller.chooseSpellAbilityToPlay();
                require(again == null || again.isEmpty(), "AI answered its own counterspell");
                return;
            }
            if (!legacy) {
                act(controller, "Mox Ruby");
                game.getStack().resolveStack();
                act(controller, "Oath of Druids");
                require(game.getStack().peekAbility().getHostCard().getName().equals("Oath of Druids")
                        && ai.getCardsIn(ZoneType.Battlefield).stream().allMatch(Card::isTapped), "Oath mana was not paid");
                game.getStack().resolveStack();
                require(names(ai, ZoneType.Battlefield).contains("Oath of Druids"), "Oath did not resolve");
                return;
            }
            for (String name : List.of("Dark Ritual", "Doomsday", "Lion's Eye Diamond", "Lotus Petal")) {
                act(controller, name);
                game.getStack().resolveStack();
                if (name.equals("Doomsday")) require(names(ai, ZoneType.Library).equals(PILE), "Doomsday library: " + names(ai, ZoneType.Library));
            }
            act(controller, "Lotus Petal");
            act(controller, "Ponder");
            game.getStack().resolveStack();
            require(names(ai, ZoneType.Library).equals(PILE.subList(1, 5)), "Ponder changed the order");
            act(controller, "Street Wraith");
            game.getStack().resolveStack();
            act(controller, "Street Wraith");
            act(controller, "Lion's Eye Diamond");
            require(game.getStack().peekAbility().isCycling() && ai.getCardsIn(ZoneType.Hand).isEmpty(), "LED must resolve before the second draw");
            game.getStack().resolveStack();
            act(controller, "Thassa's Oracle");
            game.getStack().resolveStack();
            require(names(ai, ZoneType.Battlefield).contains("Thassa's Oracle") && ai.getLife() == 6
                    && names(ai, ZoneType.Library).equals(PILE.subList(3, 5)), "Oracle resolved with the wrong life or library");
        }
    }

    private static SpellAbility act(NativePracticeAi controller, String expected) {
        List<SpellAbility> abilities = controller.chooseSpellAbilityToPlay();
        require(abilities != null && abilities.size() == 1 && expected.equals(abilities.getFirst().getHostCard().getName()),
                "Expected " + expected + ", got " + abilities);
        var ability = abilities.getFirst();
        controller.playChosenSpellAbility(ability);
        return ability;
    }

    private static List<String> names(Player player, ZoneType zone) {
        return player.getCardsIn(zone).stream().map(Card::getName).toList();
    }
}
