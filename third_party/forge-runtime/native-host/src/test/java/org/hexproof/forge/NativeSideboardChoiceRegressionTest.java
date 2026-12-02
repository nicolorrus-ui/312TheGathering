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
        for (String source : List.of("Wizened Arbiter", "Spawnsire of Ulamog", "Extrapolate the Impossible", "Command the Chaff")) {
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

    private static void authorized(NativeSession s, Player viewer, Player owner, String source) throws Exception {
        var game = s.game;
        boolean revealed = source.equals("Extrapolate the Impossible");
        Card permitted = card(game, owner, "Platinum Angel", ZoneType.Sideboard);
        Card other = card(game, owner, "Lodestone Golem", ZoneType.Sideboard);
        Card privateCard = card(game, owner, "Tormod's Crypt", ZoneType.Sideboard);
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
            var ids = new JsonArray();
            ids.add(NativeSession.cardId(permitted));
            JsonObject answer = NativeSession.object("type", "chooseCardsDecision");
            answer.add("chosenCardIds", ids);
            return answer;
        });
        require(choices.get() == 1 && permitted.isInZone(revealed ? ZoneType.Hand : ZoneType.Stack),
                "Authorized choice failed to resolve");
    }
}
