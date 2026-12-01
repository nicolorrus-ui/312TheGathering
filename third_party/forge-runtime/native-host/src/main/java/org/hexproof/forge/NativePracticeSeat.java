// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.game.card.Card;
import forge.game.player.Player;
import forge.game.player.PlayerController;
import forge.game.zone.ZoneType;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** These hooks are installed only on the bot seat of a preset practice room. */
interface NativePracticeSeat extends PlayerController.PracticeLibrary {
    List<String> DOOMSDAY_PILE = List.of("Street Wraith", "Street Wraith", "Thassa's Oracle", "Edge of Autumn", "Cavern of Souls");

    String practiceFormat();

    @Override default boolean prepareOpeningHand(Player player, Player first) {
        List<String> fixed = switch (practiceFormat()) {
            case "modern" -> List.of("Urza's Tower", "Urza's Mine", "Urza's Power Plant");
            case "legacy" -> List.of("Underground Sea", "Dark Ritual", "Doomsday", "Lion's Eye Diamond", "Ponder", "Daze", "Lotus Petal");
            case "vintage" -> List.of("Forbidden Orchard", "Mox Ruby", "Oath of Druids", "Force of Will", "Force of Will",
                    "Force of Will", "Force of Will");
            default -> List.of();
        };
        if (fixed.isEmpty()) return false;
        var library = player.getZone(ZoneType.Library);
        List<Card> rest = new ArrayList<>(player.getCardsIn(ZoneType.Library));
        List<Card> ordered = new ArrayList<>();
        for (String name : fixed) {
            Card next = rest.stream().filter(c -> c.getName().equals(name)).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("Missing practice opening card: " + name));
            rest.remove(next);
            ordered.add(next);
        }
        if ("legacy".equals(practiceFormat()) && player != first) {
            // Keep all five pile pieces in the library through the bot's normal first-turn draw.
            for (int i = 0; i < rest.size(); i++) {
                String name = rest.get(i).getName();
                int needed = Collections.frequency(DOOMSDAY_PILE, name);
                if (needed == 0 || rest.stream().filter(c -> c.getName().equals(name)).count() > needed) {
                    ordered.add(rest.remove(i));
                    break;
                }
            }
        }
        ordered.addAll(rest); // retain the native shuffle of all other actual card objects
        library.setCards(ordered);
        return true;
    }

    @Override default Card selectDraw(Player player, boolean fromBottom) {
        if (!"standard".equals(practiceFormat()) && !"pioneer".equals(practiceFormat())) return null;
        List<Card> spells = player.getCardsIn(ZoneType.Hand).stream().filter(card -> !card.isLand()).toList();
        boolean drawSpell = spells.size() < 2 || NativePracticeMana.canPayPair(player, spells);
        var library = player.getCardsIn(ZoneType.Library);
        for (int i = 0; i < library.size(); i++) {
            Card candidate = library.get(fromBottom ? library.size() - 1 - i : i);
            if (candidate.isLand() != drawSpell) return candidate;
        }
        return null; // no matching card left; Forge draws normally, including library loss
    }
}
