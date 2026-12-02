// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.game.GameStage;
import forge.game.ability.AbilityFactory;
import forge.game.ability.AbilityUtils;
import forge.game.card.Card;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.hexproof.forge.NativeCallbackRegressionTest.*;

final class NativeSideboardChoiceRegressionTest {
    static void run(NativeGuiBase base) throws Exception {
        for (String source : List.of("Wizened Arbiter", "Spawnsire of Ulamog", "Extrapolate the Impossible", "Command the Chaff", "Chaff with only lands")) {
            try (NativeSession session = new NativeSession(NativeIsolationRegressionTest.setup("outside-game-choice", 42), base);
                 var scope = session.context.enter()) {
                base.setTestSession(session);
                var game = session.game;
                Player viewer = game.getPlayers().get(0), other = game.getPlayers().get(1);
                game.setAge(GameStage.Play);
                game.setStartingPlayer(other);
                game.getPhaseHandler().devModeSet(PhaseType.MAIN1, other, false, 1);
                switch (source) {
                    case "Wizened Arbiter", "Spawnsire of Ulamog" -> controlled(session, viewer, other, source);
                    case "Chaff with only lands" -> chaffWithOnlyLands(session, viewer, other);
                    default -> authorized(session, viewer, other, source);
                }
            }
            System.out.println("PASS native sideboard resolution " + source);
        }
    }

    private static void controlled(NativeSession s, Player master, Player controlled, String source) throws Exception {
        var game = s.game;
        boolean arbiter = source.equals("Wizened Arbiter");
        Card hidden = card(game, controlled, arbiter ? "Path to Exile" : "Ulamog's Crusher", ZoneType.Sideboard);
        Card another = card(game, controlled, arbiter ? "Swords to Plowshares" : "Hand of Emrakul", ZoneType.Sideboard);
        Card host = card(game, controlled, source, ZoneType.Battlefield);
        controlled.addController(game.getNextTimestamp(), master);
        SpellAbility sa = arbiter ? AbilityFactory.getAbility(host.getSVar("DBChooseSb"), host)
                : host.getSpellAbilities().stream().filter(a -> a.hasParam("ValidZone")).findFirst().orElseThrow();
        sa.setActivatingPlayer(controlled);
        drive(s, master, () -> {
            AbilityUtils.resolve(sa);
            require(hidden.isInZone(ZoneType.Sideboard) && another.isInZone(ZoneType.Sideboard) && game.getStack().isEmpty(),
                    "Controlling player accessed a private sideboard");
        }, input -> { throw new AssertionError("Outside cards shouldn't be presented to a controlling player: " + input); });
    }

    private static JsonObject offeredCard(JsonObject input, Card card) {
        return input.getAsJsonArray("cards").asList().stream().map(v -> v.getAsJsonObject())
                .filter(c -> c.get("id").getAsString().equals(NativeSession.cardId(card))).findFirst().orElseThrow();
    }

    private static void chaffWithOnlyLands(NativeSession s, Player actor, Player target) throws Exception {
        var game = s.game;
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, actor, false, 3);
        Card forest = card(game, target, "Forest", ZoneType.Sideboard);
        Card plains = card(game, target, "Plains", ZoneType.Sideboard);
        Card host = card(game, actor, "Command the Chaff", ZoneType.Stack);
        SpellAbility sa = host.getSpells().getFirst();
        sa.setActivatingPlayer(actor);
        sa.getTargets().add(target);
        var seen = new AtomicInteger();
        drive(s, actor, () -> AbilityUtils.resolve(sa), in -> {
            require(in.get("type").getAsString().equals("revealCards") && in.getAsJsonArray("cards").size() == 2,
                    "All-land sideboard must still be available for its private look: " + in);
            offeredCard(in, forest);
            offeredCard(in, plains);
            require(!s.snapshot(-1).contains("Plains") && !s.snapshot(0).contains("Plains"), "Sideboard look escaped its private prompt");
            seen.incrementAndGet();
            return NativeSession.object("type", "revealCardsAcknowledged");
        });
        require(seen.get() == 1 && target.getCardsIn(ZoneType.Sideboard).size() == 2, "All-land look played a land or skipped its reveal");
    }

    private static void authorized(NativeSession s, Player viewer, Player owner, String source) throws Exception {
        var game = s.game;
        boolean revealed = source.equals("Extrapolate the Impossible");
        Card permitted = card(game, owner, "Platinum Angel", ZoneType.Sideboard);
        Card other = card(game, owner, "Lodestone Golem", ZoneType.Sideboard);
        Card privateCard = card(game, owner, revealed ? "Tormod's Crypt" : "Forest", ZoneType.Sideboard);
        Card modal = revealed ? null : card(game, owner, "Valakut Awakening", ZoneType.Sideboard);
        if (!revealed) game.getPhaseHandler().devModeSet(PhaseType.MAIN1, viewer, false, 3); // A legal unused land play.
        Card host = card(game, revealed ? owner : viewer, source, ZoneType.Stack);
        SpellAbility sa = host.getSpells().getFirst();
        sa.setActivatingPlayer(revealed ? owner : viewer);
        if (revealed) {
            // Start at the real subability after the owner has revealed these two cards.
            host.addRemembered(permitted);
            host.addRemembered(other);
            sa = sa.getSubAbility();
        } else sa.getTargets().add(owner);
        SpellAbility resolve = sa;
        AtomicInteger choices = new AtomicInteger();
        drive(s, viewer, () -> AbilityUtils.resolve(resolve), input -> {
            String kind = input.get("type").getAsString();
            if (kind.equals("revealCards")) return NativeSession.object("type", "revealCardsAcknowledged");
            if (kind.equals("chooseBoolean")) {
                JsonObject yes = NativeSession.object("type", "decision");
                yes.addProperty("value", true);
                return yes;
            }
            require(kind.equals("chooseCards"), "Unexpected chooser input " + input);
            choices.incrementAndGet();
            require(com.google.gson.JsonParser.parseString(s.prompt(0)).getAsJsonObject().get("decidingPlayerId").getAsString().equals("player-0"), "Effect's private chooser changed");
            require(!s.snapshot(0).contains(privateCard.getName()) && !s.snapshot(-1).contains(privateCard.getName()),
                    "An authorized choice made the other player's sideboard permanently visible");
            String offered = input.toString();
            require(offered.contains(permitted.getName()) && offered.contains(other.getName()) &&
                    offered.contains(privateCard.getName()) != revealed, "Effect exposed the wrong choices: " + offered);
            if (!revealed) {
                require(input.get("min").getAsInt() == 0 && input.get("max").getAsInt() == 1, "Casting must be optional");
                JsonObject land = offeredCard(input, privateCard);
                require(land.get("readOnly").getAsBoolean(), "The land was selectable for a cast-only effect");
                require(!offeredCard(input, modal).has("readOnly"), "Spell half of MDFC wasn't a candidate");
                JsonObject forged = NativeSession.object("type", "chooseCards");
                JsonObject output = NativeSession.object("type", "chooseCardsDecision");
                JsonArray wrong = new JsonArray();
                wrong.add(NativeSession.cardId(privateCard));
                output.add("chosenCardIds", wrong);
                forged.add("output", output);
                try {
                    s.submit(forged);
                    throw new AssertionError("Read-only land answer accepted");
                } catch (IllegalArgumentException expected) {
                    require(!s.prompt(0).isEmpty(), "Rejected land answer consumed the choice");
                }
            }
            var ids = new JsonArray();
            ids.add(NativeSession.cardId(revealed ? permitted : modal));
            JsonObject answer = NativeSession.object("type", "chooseCardsDecision");
            answer.add("chosenCardIds", ids);
            return answer;
        });
        require(choices.get() == 1 && (revealed ? permitted.isInZone(ZoneType.Hand) : modal.isInZone(ZoneType.Stack)),
                "Authorized choice failed to resolve");
        if (!revealed) require(game.getStack().peekAbility().isSpell() && privateCard.isInZone(ZoneType.Sideboard),
                "Casting an MDFC played a land or disturbed the read-only card");
    }
}
