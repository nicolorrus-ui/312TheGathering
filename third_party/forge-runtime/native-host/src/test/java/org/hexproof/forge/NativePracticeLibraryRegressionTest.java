// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonParser;
import forge.card.MagicColor;
import forge.game.GameStage;
import forge.game.ability.AbilityKey;
import forge.game.card.Card;
import forge.game.mana.Mana;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.zone.ZoneType;
import java.util.ArrayList;
import java.util.List;
import java.util.Collections;
import static org.hexproof.forge.NativeCallbackRegressionTest.card;
import static org.hexproof.forge.NativeCallbackRegressionTest.require;

/** Exercises Forge draws, including payment forecasts during an opponent's turn. */
final class NativePracticeLibraryRegressionTest {
    static void run(NativeGuiBase base) {
        for (String format : List.of("modern", "legacy", "vintage")) opening(base, format);
        for (String format : List.of("standard", "pioneer")) {
            try (NativeSession session = new NativeSession(NativeAiRegressionTest.setup("practice-" + format, 1), base);
                 var scope = session.context.enter()) {
                Player human = session.game.getPlayers().get(0);
                Player bot = session.game.getPlayers().get(1);
                session.game.setAge(GameStage.Play);
                session.game.setStartingPlayer(human);
                session.game.getPhaseHandler().devModeSet(PhaseType.MAIN1, human, false, 3);
                var seat = (NativePracticeSeat) bot.getController();
                fill(bot, ZoneType.Library, "Forest", "Forest", "Forest", "Shock", "Shock", "Shock");
                require(!seat.prepareOpeningHand(bot, human), "The random opening was replaced");
                require(bot.drawCards(3).stream().map(Card::getName).toList().equals(List.of("Shock", "Shock", "Forest")),
                        "Each card of a multiple draw must see the newly drawn hand");
                fill(human, ZoneType.Library, "Forest", "Shock");
                require(human.drawCard().getFirst().isLand(), "The practice policy changed a human draw");

                fill(bot, ZoneType.Hand, "Fatal Push", "Fatal Push");
                List<Card> lands = fill(bot, ZoneType.Battlefield, "Swamp", "Swamp");
                lands.getLast().setTapped(true);
                draw(bot, "Forest"); // each Push is individually payable, both together are not
                lands.getLast().setTapped(false);
                draw(bot, "Shock"); // same name, distinct cards; there are no targets for either
                require(lands.stream().noneMatch(Card::isTapped), "Forecast tapped lands");

                fill(bot, ZoneType.Hand, "Counterspell", "Fatal Push", "Shock");
                fill(bot, ZoneType.Battlefield, "Blood Crypt", "Forest");
                draw(bot, "Forest"); // one dual cannot pay both the red and the black requirements
                fill(bot, ZoneType.Battlefield, "Swamp", "Mountain");
                draw(bot, "Shock"); // only the last pair fits

                fill(bot, ZoneType.Hand, "Dryad Militant", "Fatal Push");
                fill(bot, ZoneType.Battlefield, "Forest", "Swamp");
                draw(bot, "Shock"); // green pays the hybrid white/green shard
                fill(bot, ZoneType.Hand, "Matter Reshaper", "Fatal Push");
                fill(bot, ZoneType.Battlefield, "Swamp", "Mountain", "Mountain", "Mountain");
                draw(bot, "Forest"); // four mana, but no colorless
                fill(bot, ZoneType.Battlefield, "Swamp", "Mountain", "Mountain", "Wastes");
                draw(bot, "Shock");

                fill(bot, ZoneType.Hand, "Fatal Push", "Shock");
                fill(bot, ZoneType.Battlefield, "Swamp", "Ancient Ziggurat");
                draw(bot, "Forest"); // Ziggurat cannot pay for instants
                fill(bot, ZoneType.Hand, "Burst Lightning", "Burst Lightning");
                fill(bot, ZoneType.Battlefield, "Mountain", "Rockface Village");
                draw(bot, "Forest");
                fill(bot, ZoneType.Hand, "Hired Claw", "Burst Lightning");
                draw(bot, "Shock"); // assign Village to the creature and Mountain to the instant
                fill(bot, ZoneType.Hand, "Unholy Annex // Ritual Chamber", "Fatal Push");
                fill(bot, ZoneType.Battlefield, "Swamp", "Swamp", "Forest", "Forest");
                draw(bot, "Shock"); // the cheaper side of the Room, including generic mana

                fill(bot, ZoneType.Hand, "Fatal Push", "Shock");
                var swamp = fill(bot, ZoneType.Battlefield, "Swamp").getFirst();
                bot.getManaPool().addMana(new Mana(MagicColor.RED, swamp, null, bot));
                draw(bot, "Shock");
                require(bot.getManaPool().totalMana() == 1 && !swamp.isTapped(), "Forecast consumed actual resources");

                fill(bot, ZoneType.Hand);
                fill(bot, ZoneType.Library, "Mountain");
                require(bot.drawCard().getFirst().isLand(), "A missing card type prevented a native draw");
                fill(bot, ZoneType.Hand);
                fill(bot, ZoneType.Library, "Forest", "Shock");
                card(session.game, human, "Maralen of the Mornsong", ZoneType.Battlefield);
                session.game.getAction().checkStaticAbilities();
                require(bot.drawCards(2).isEmpty() && bot.getCardsIn(ZoneType.Library).size() == 2,
                        "A prohibited draw changed the practice library");
            }
        }
        System.out.println("PASS native practice library: multi-draw, actual two-card costs, colors, restricted and floating mana, human isolation");
    }

    private static void opening(NativeGuiBase base, String format) {
        List<String> fixed = switch (format) {
            case "modern" -> List.of("Urza's Tower", "Urza's Mine", "Urza's Power Plant");
            case "legacy" -> List.of("Underground Sea", "Dark Ritual", "Doomsday", "Lion's Eye Diamond",
                    "Ponder", "Daze", "Lotus Petal");
            default -> List.of("Forbidden Orchard", "Mox Ruby", "Oath of Druids", "Force of Will",
                    "Force of Will", "Force of Will", "Force of Will");
        };
        var config = NativeAiRegressionTest.setup("practice-" + format, 1);
        config.addProperty("startingPlayerIndex", format.equals("legacy") ? 0 : 1);
        List<String> registered = new ArrayList<>(fixed);
        if (format.equals("legacy")) registered.addAll(NativePracticeSeat.DOOMSDAY_PILE);
        while (registered.size() < 60) registered.add("Forest");
        var deck = new JsonArray();
        for (String name : registered) deck.add(NativeSession.object("name", name));
        config.getAsJsonArray("players").get(1).getAsJsonObject().add("deck", deck);
        try (NativeSession session = new NativeSession(config, base)) {
            session.start();
            require(promptType(session).equals("mulligan"), "The preset practice deck must go directly to mulligans");
            var bot = session.game.getPlayers().get(1);
            var hand = bot.getCardsIn(ZoneType.Hand).stream().map(Card::getName).toList();
            var library = bot.getCardsIn(ZoneType.Library).stream().map(Card::getName).toList();
            require(hand.size() == 7 && library.size() == 53, "Wrong native opening size for " + format + ": " + hand + " and library " + library.size());
            for (String name : fixed)
                require(Collections.frequency(hand, name) == Collections.frequency(fixed, name),
                        "Missing physical copy from the opening for " + format + ": " + name);
            require(session.game.getPlayers().get(0).getCardsIn(ZoneType.Hand).size() == 7,
                    "Preset changed the human opening");
            if (format.equals("legacy")) {
                require(library.getFirst().equals("Forest"), "First natural draw took a required Doomsday pile card");
                for (String name : NativePracticeSeat.DOOMSDAY_PILE)
                    require(Collections.frequency(library, name) == Collections.frequency(NativePracticeSeat.DOOMSDAY_PILE, name),
                            "Missing reserved Legacy card: " + name);
            }
        }
    }

    private static String promptType(NativeSession session) {
        return JsonParser.parseString(session.prompt(0)).getAsJsonObject().getAsJsonObject("input").get("type").getAsString();
    }

    private static List<Card> fill(Player owner, ZoneType zone, String... names) {
        owner.getZone(zone).setCards(List.of());
        List<Card> cards = new ArrayList<>();
        for (String name : names) cards.add(card(owner.getGame(), owner, name, zone));
        owner.getZone(zone).setCards(cards);
        return cards;
    }

    private static void draw(Player bot, String expected) {
        fill(bot, ZoneType.Library, expected.equals("Forest") ? "Shock" : "Forest", expected);
        var game = bot.getGame();
        game.getAction().checkStaticAbilities();
        var hand = new ArrayList<>(bot.getCardsIn(ZoneType.Hand));
        var effect = card(game, bot, "Divination", ZoneType.Graveyard).getSpells().getFirst();
        effect.setActivatingPlayer(bot);
        var actual = bot.drawCards(1, effect, AbilityKey.newMap());
        require(actual.size() == 1 && expected.equals(actual.getFirst().getName()),
                "Expected " + expected + " from practice draw; got " + actual + " with " + hand
                + " and " + bot.getCardsIn(ZoneType.Battlefield));
        bot.getZone(ZoneType.Hand).setCards(hand);
    }
}
