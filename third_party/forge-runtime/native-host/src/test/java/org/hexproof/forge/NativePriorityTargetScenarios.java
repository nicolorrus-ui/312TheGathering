// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.game.GameStage;
import forge.game.ability.AbilityFactory;
import forge.game.ability.AbilityUtils;
import forge.game.card.Card;
import forge.game.cost.CostExile;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import java.util.concurrent.atomic.AtomicInteger;
import static org.hexproof.forge.NativeCallbackRegressionTest.*;

/** Real priority inputs for target restrictions and independently legal ways to use one card. */
final class NativePriorityTargetScenarios {
    static void run(NativeGuiBase base) throws Exception {
        forceOfNegation(base);
        otherCastingChoices(base);
        landFace(base);
        lastCardEnablesTarget(base);
    }

    private static Player opponentTurn(NativeGuiBase base, NativeSession session) {
        base.setTestSession(session);
        var game = session.game;
        Player owner = game.getPlayers().get(0), opponent = game.getPlayers().get(1);
        game.setAge(GameStage.Play);
        game.setStartingPlayer(opponent);
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, opponent, false, 2);
        game.getPhaseHandler().setPriority(owner);
        return owner;
    }

    private static JsonObject option(JsonObject input, Card card) {
        return input.getAsJsonArray("actions").asList().stream().map(value -> value.getAsJsonObject())
                .filter(action -> NativeSession.cardId(card).equals(action.get("cardId").getAsString()))
                .findFirst().orElse(null);
    }

    private static void forceOfNegation(NativeGuiBase base) throws Exception {
        try (var session = new NativeSession(NativeIsolationRegressionTest.setup("priority-force", 42), base);
                var scope = session.context.enter()) {
            var game = session.game;
            Player owner = opponentTurn(base, session), opponent = game.getPlayers().get(1);
            var force = card(game, owner, "Force of Negation", ZoneType.Hand);
            card(game, owner, "Merfolk of the Pearl Trident", ZoneType.Hand);
            require(force.getAllPossibleAbilities(owner, true).stream().anyMatch(sa -> sa.getPayCosts()
                    .getCostParts().stream().anyMatch(CostExile.class::isInstance)), "Missing blue-card alternative");
            var flashback = card(game, owner, "Force of Negation", ZoneType.Graveyard);
            card(game, owner, "Lier, Disciple of the Drowned", ZoneType.Battlefield);
            var exiled = card(game, owner, "Negate", ZoneType.Exile);
            var lightUp = card(game, owner, "Light Up the Stage", ZoneType.Graveyard);
            lightUp.addRemembered(exiled);
            var permission = AbilityFactory.getAbility(lightUp.getSVar("DBEffect"), lightUp);
            permission.setActivatingPlayer(owner);
            AbilityUtils.resolve(permission);
            game.getAction().checkStaticAbilities();
            require(!flashback.getAllPossibleAbilities(owner, true).isEmpty()
                    && !exiled.getAllPossibleAbilities(owner, true).isEmpty(),
                    "Native flashback or exile casting permission missing");
            var vial = card(game, opponent, "Aether Vial", ZoneType.Battlefield);
            var activation = vial.getSpellAbilities().stream().filter(SpellAbility::isActivatedAbility)
                    .findFirst().orElseThrow();
            var human = owner.getController();
            AtomicInteger prompts = new AtomicInteger();
            drive(session, owner, () -> {
                require(human.chooseSpellAbilityToPlay() == null, "Could not pass on an empty stack");
                for (int i = 0; i < 3; i++) card(game, owner, "Island", ZoneType.Battlefield);
                var creature = card(game, opponent, "Memnite", ZoneType.Stack).getFirstSpellAbility();
                creature.setActivatingPlayer(opponent);
                game.getStack().add(creature);
                require(human.chooseSpellAbilityToPlay() == null, "Could not pass on a creature spell");
                card(game, opponent, "Inspiring Statuary", ZoneType.Graveyard);
                game.getAction().checkStaticAbilities();
                require(human.chooseSpellAbilityToPlay() == null, "Graveyard Statuary changed the priority window");
                card(game, owner, "Inspiring Statuary", ZoneType.Battlefield);
                game.getAction().checkStaticAbilities();
                require(human.chooseSpellAbilityToPlay() == null, "Granting improvise turned a creature into a Force target");
                activation.setActivatingPlayer(opponent);
                game.getStack().add(activation);
                require(human.chooseSpellAbilityToPlay() == null, "Could not pass on Vial over a creature spell");
                var verdict = card(game, opponent, "Supreme Verdict", ZoneType.Stack).getFirstSpellAbility();
                verdict.setActivatingPlayer(opponent);
                game.getStack().add(verdict);
                var response = card(game, opponent, "Ornithopter", ZoneType.Stack).getFirstSpellAbility();
                response.setActivatingPlayer(opponent);
                game.getStack().add(response);
                require(!verdict.isCounterableBy(force.getFirstSpellAbility()), "Verdict should be uncounterable");
                require(human.chooseSpellAbilityToPlay() == null, "Could not pass on an eligible spell below the top");
            }, input -> {
                int step = prompts.getAndIncrement();
                require(input.get("type").getAsString().equals("chooseAction"), "Missing native priority: " + input);
                String expected = step == 0 ? "none" : step == 5 ? "other" : "manaOnly";
                require(input.get("priorityActions").getAsString().equals(expected)
                        && (option(input, force) != null) == (step == 5)
                        && (option(input, flashback) != null) == (step == 5)
                        && (option(input, exiled) != null) == (step == 5),
                        "Wrong Force of Negation priority at step " + step + ": " + input);
                return NativeSession.object("type", "pass");
            });
            require(prompts.get() == 6 && force.isInZone(ZoneType.Hand), "Missing Force priority or card moved");
            System.out.println("PASS native Force of Negation mandatory target, pitch cost and non-top uncounterable spell");
        }
    }

    private static void otherCastingChoices(NativeGuiBase base) throws Exception {
        try (var session = new NativeSession(NativeIsolationRegressionTest.setup("priority-target-choices", 42), base);
                var scope = session.context.enter()) {
            var game = session.game;
            Player owner = opponentTurn(base, session), opponent = game.getPlayers().get(1);
            var censor = card(game, owner, "Censor", ZoneType.Hand);
            var pongify = card(game, owner, "Pongify", ZoneType.Hand);
            var defabricate = card(game, owner, "Defabricate", ZoneType.Hand);
            var optional = card(game, owner, "Mindbreak Trap", ZoneType.Hand);
            var modal = card(game, owner, "Cryptic Command", ZoneType.Hand);
            var overload = card(game, owner, "Counterflux", ZoneType.Hand);
            var repeal = card(game, owner, "Repeal", ZoneType.Hand);
            var vial = card(game, opponent, "Aether Vial", ZoneType.Battlefield);
            card(game, owner, "Island", ZoneType.Battlefield);
            AtomicInteger prompts = new AtomicInteger();
            drive(session, owner, () -> {
                var chosen = owner.getController().chooseSpellAbilityToPlay();
                require(chosen != null && chosen.size() == 1 && chosen.getFirst().getHostCard() == censor
                        && chosen.getFirst().isActivatedAbility(), "Choosing Censor did not select its cycling ability");
                card(game, opponent, "Memnite", ZoneType.Battlefield);
                var activation = vial.getSpellAbilities().stream().filter(SpellAbility::isActivatedAbility)
                        .findFirst().orElseThrow();
                activation.setActivatingPlayer(opponent);
                game.getStack().add(activation);
                require(owner.getController().chooseSpellAbilityToPlay() == null, "Could not pass on Vial activation");
            }, input -> {
                int step = prompts.getAndIncrement();
                require(input.get("type").getAsString().equals("chooseAction"), "Unexpected selection: " + input);
                require((option(input, pongify) != null) == (step == 1), "Wrong battlefield target: " + input);
                require((option(input, defabricate) != null) == (step == 1), "Wrong modal stack target: " + input);
                require(option(input, optional) != null && option(input, modal) != null && option(input, overload) != null
                        && option(input, repeal) != null, "Lost optional, modal, overload or X casting route: " + input);
                if (step == 1) return NativeSession.object("type", "pass");
                var action = option(input, censor);
                require(action != null && action.get("type").getAsString().equals("activateAbility"),
                        "Censor presented an impossible spell over cycling: " + input);
                var select = NativeSession.object("type", "act");
                select.add("actionId", action.get("id"));
                return select;
            });
            require(prompts.get() == 2, "Missing alternative casting route or cycling prompt");
            System.out.println("PASS native targeting for cycling, optional targets, single/multiple modes, overload and X");
        }
    }

    private static void lastCardEnablesTarget(NativeGuiBase base) throws Exception {
        try (var session = new NativeSession(NativeIsolationRegressionTest.setup("priority-hellbent", 42), base);
                var scope = session.context.enter()) {
            var game = session.game;
            Player owner = opponentTurn(base, session);
            var raiders = card(game, owner, "Gathan Raiders", ZoneType.Battlefield);
            var spell = card(game, owner, "Reprisal", ZoneType.Hand);
            card(game, owner, "Plains", ZoneType.Battlefield);
            card(game, owner, "Plains", ZoneType.Battlefield);
            game.getAction().checkStaticAbilities();
            game.copyLastState();
            require(raiders.getNetPower() == 3 && owner.getCardsIn(ZoneType.Hand).size() == 1, "Wrong hellbent setup");
            drive(session, owner, () -> {
                var human = owner.getController();
                var selected = human.chooseSpellAbilityToPlay();
                require(selected != null && selected.size() == 1 && selected.getFirst().getHostCard() == spell
                        && human.playChosenSpellAbility(selected.getFirst()), "Could not cast the last card in hand");
                require(raiders.getNetPower() == 5 && game.getStack().peekAbility().getTargets().contains(raiders),
                        "Reprisal did not target the now-legal Raiders");
            }, input -> {
                return switch (input.get("type").getAsString()) {
                    case "chooseAction" -> {
                        var action = option(input, spell);
                        require(action != null, "Reprisal absent before its target gains power: " + input);
                        var select = NativeSession.object("type", "act");
                        select.add("actionId", action.get("id"));
                        yield select;
                    }
                    case "chooseBoardTargets" -> {
                        var candidates = input.getAsJsonArray("candidates");
                        require(candidates.size() == 1, "Wrong Raiders target list: " + input);
                        var select = NativeSession.object("type", "boardTargets");
                        var chosen = new JsonArray();
                        chosen.add(candidates.get(0));
                        select.add("chosen", chosen);
                        yield select;
                    }
                    case "payManaCost" -> NativeSession.object("type", "pay");
                    default -> throw new AssertionError("Unexpected Reprisal input: " + input);
                };
            });
            System.out.println("PASS native Reprisal cast targeting Gathan Raiders after hellbent");
        }
    }

    private static void landFace(NativeGuiBase base) throws Exception {
        try (var session = new NativeSession(NativeIsolationRegressionTest.setup("priority-land-face", 42), base);
                var scope = session.context.enter()) {
            var game = session.game;
            Player owner = opponentTurn(base, session);
            game.getPhaseHandler().devModeSet(PhaseType.MAIN1, owner, false, 3);
            game.getPhaseHandler().setPriority(owner);
            var jwari = card(game, owner, "Jwari Disruption", ZoneType.Hand);
            drive(session, owner, () -> {
                var human = owner.getController();
                var selected = human.chooseSpellAbilityToPlay();
                require(selected != null && selected.size() == 1 && selected.getFirst().isLandAbility()
                        && human.playChosenSpellAbility(selected.getFirst()), "Could not play Jwari's land face");
                require(owner.getCardsIn(ZoneType.Battlefield).stream().anyMatch(c -> c.getName().equals("Jwari Ruins")),
                        "The land face did not enter the battlefield");
            }, input -> {
                require(input.get("type").getAsString().equals("chooseAction"), "Unexpected Jwari input: " + input);
                var action = option(input, jwari);
                require(action != null && action.get("type").getAsString().equals("playLand"),
                        "Jwari presented a counterspell on an empty stack: " + input);
                var select = NativeSession.object("type", "act");
                select.add("actionId", action.get("id"));
                return select;
            });
            System.out.println("PASS native Jwari Ruins land face with no target for the spell face");
        }
    }
}
