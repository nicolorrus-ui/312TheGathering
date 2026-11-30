// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.card.CardView;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;

import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Keep each viewer's own authorized peek until their related pile or card-type decision. */
final class NativePeekChoices {
    private record Disclosure(JsonArray cards, Runnable show) {}
    private record Frame(SpellAbility peek, SpellAbility choice, Map<Player, Disclosure> pending) {}
    private final ThreadLocal<Frame> active = new ThreadLocal<>();

    void resolve(SpellAbility ability, Runnable action) {
        SpellAbility next = ability.getSubAbility();
        if (ability.getApi() != ApiType.PeekAndReveal || next == null || !usesPeek(next)) {
            action.run();
            return;
        }
        Frame parent = active.get();
        Frame frame = new Frame(ability, next, new LinkedHashMap<>());
        active.set(frame);
        try {
            action.run();
            // The chosen types or available piles can be empty, or a conditional decision skipped.
            for (Disclosure disclosure : frame.pending().values()) disclosure.show().run();
        } finally {
            if (parent == null) active.remove(); else active.set(parent);
        }
    }

    private static boolean usesPeek(SpellAbility next) {
        if (next.getApi() == ApiType.TwoPiles)
            return next.hasParam("DefinedCards") && !next.hasParam("FaceDown");
        SpellAbility pick = next.getAdditionalAbility("RepeatSubAbility");
        return next.getApi() == ApiType.RepeatEach && next.hasParam("RepeatTypesFrom")
                && pick != null && pick.getApi() == ApiType.ChooseCard;
    }

    boolean defer(SpellAbility effect, Player viewer, JsonArray cards, Runnable show) {
        Frame frame = active.get();
        if (frame == null || frame.peek() != effect || cards.isEmpty()) return false;
        SpellAbility next = frame.choice();
        if (next.getApi() == ApiType.RepeatEach) {
            if (viewer != effect.getActivatingPlayer()) return false;
        } else if (!isPileParticipant(next, viewer)) {
            return false;
        }
        return frame.pending().putIfAbsent(viewer, new Disclosure(cards, show)) == null;
    }

    private static boolean isPileParticipant(SpellAbility piles, Player viewer) {
        String separator = piles.getParam("Separator");
        String chooser = piles.getParamOrDefault("Chooser", piles.getParam("Defined"));
        return (separator == null ? piles.getHostCard().getController() == viewer : singlePlayer(piles, separator, viewer))
                || !piles.hasParam("LeftRightPile") && chooser != null && singlePlayer(piles, chooser, viewer);
    }

    private static boolean singlePlayer(SpellAbility piles, String definition, Player viewer) {
        var players = AbilityUtils.getDefinedPlayers(piles.getHostCard(), definition, piles);
        return players.size() == 1 && players.get(0) == viewer;
    }

    void merge(SpellAbility effect, Player viewer, JsonObject input) {
        Frame frame = active.get();
        if (frame == null || frame.choice() != effect) return;
        boolean pile = effect.getApi() == ApiType.TwoPiles;
        if (pile ? !input.has("cards") : !input.has("searchKind") || !"type".equals(input.get("searchKind").getAsString())) return;
        input.addProperty("revealChoice", true);
        Disclosure disclosure = frame.pending().remove(viewer);
        if (disclosure == null) return;
        JsonObject container = pile ? input : input.getAsJsonObject("presentation");
        String key = pile ? "cards" : "shownCards";
        JsonArray shown = container.has(key) ? container.getAsJsonArray(key) : new JsonArray();
        Set<String> ids = new HashSet<>();
        for (JsonElement item : shown) ids.add(item.getAsJsonObject().get("id").getAsString());
        for (JsonElement item : disclosure.cards()) {
            JsonObject card = item.getAsJsonObject();
            if (!ids.add(card.get("id").getAsString())) continue;
            JsonObject addition = card.deepCopy();
            if (pile) addition.addProperty("readOnly", true);
            shown.add(addition);
        }
        container.add(key, shown);
    }

    static boolean choosingPiles(SpellAbility effect) {
        return effect != null && effect.getApi() == ApiType.TwoPiles;
    }

    // Forge represents each pile by a synthetic CardView followed by its members.
    static Object chosenPile(SpellAbility effect, List<?> choices, Object chosen) {
        if (!choosingPiles(effect) || !(chosen instanceof CardView)
                || choices.isEmpty() || !(choices.get(0) instanceof CardView first) || first.getId() != Integer.MIN_VALUE)
            return chosen;
        CardView heading = first;
        for (Object item : choices) {
            if (item instanceof CardView card && card.getId() == Integer.MIN_VALUE + 1) heading = card;
            if (item == chosen) return heading;
        }
        return chosen;
    }
}
