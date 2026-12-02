// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.card.CardType;
import forge.game.Game;
import forge.game.ability.AbilityUtils;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.spellability.SpellAbility;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import java.util.Set;
import java.util.regex.Pattern;

/** Public recipients of simple effects as the board stands now. Never resolve an ability to preview it. */
final class NativeEffectRecipients {
    private NativeEffectRecipients() { }

    private static final Set<String> METADATA = Set.of("SP", "AB", "DB", "Cost", "SpellDescription", "StackDescription", "ValidDescription", "AILogic");
    private static final Set<String> SIMPLE_TRIGGER = Set.of("Mode", "Phase", "ValidPlayer", "ValidActivatingPlayer", "TriggerZones", "Execute",
            "TriggerDescription", "Origin", "Destination", "ValidCard", "Secondary");
    private static final Set<String> SIMPLE_TRIGGER_MODES = Set.of("ChangesZone", "SpellCast", "Phase");
    private static final Set<String> PLAYER_GROUPS = Set.of("You", "Player", "Opponent", "Player.Opponent", "Player.Other");
    private static final Pattern POSITIVE = Pattern.compile("[1-9][0-9]*");
    private static final Pattern SIGNED = Pattern.compile("[+-]?[0-9]+");

    static void project(JsonObject entry, SpellAbility ability, Set<String> visibleCards) {
        Card source = ability.getHostCard();
        if (!NativeSnapshot.canSeeIdentity(source, null) || ability.getActivatingPlayer() == null) return;
        if (ability instanceof WrappedAbility wrapped) {
            if (wrapped.getDecider() != null || wrapped.getTrigger() == null
                    || !SIMPLE_TRIGGER_MODES.contains(wrapped.getTrigger().getParamOrDefault("Mode", ""))
                    || !SIMPLE_TRIGGER.containsAll(wrapped.getTrigger().getMapParams().keySet())) return;
            ability = wrapped.getWrappedAbility();
        }
        ApiType api = ability.getApi();
        if (api == null || ability.usesTargeting() || ability.getSubAbility() != null) return;
        JsonArray recipients = new JsonArray();
        switch (api) {
            case DestroyAll, DamageAll -> {
                boolean destroy = api == ApiType.DestroyAll;
                Set<String> allowed = destroy ? Set.of("ValidCards", "NoRegen") : Set.of("ValidCards", "ValidPlayers", "NumDmg");
                String valid = ability.getParamOrDefault("ValidCards", destroy ? "Permanent" : "");
                String players = ability.getParamOrDefault("ValidPlayers", "");
                if (!simple(ability, allowed) || !players.isEmpty() && !PLAYER_GROUPS.contains(players)
                        || !destroy && !POSITIVE.matcher(ability.getParamOrDefault("NumDmg", "")).matches()) return;
                if (!valid.isEmpty()) {
                    // Never evaluate dynamic SVar filters, hidden-zone conditions or choices in a snapshot.
                    for (String type : valid.split(",", -1)) {
                        if (!CardType.isACardType(type) && !type.equals("Permanent") && !type.equals("Permanent.nonLand")) return;
                    }
                    var battlefield = source.getGame().getCardsIn(ZoneType.Battlefield);
                    for (Card card : AbilityUtils.filterListByType(battlefield, valid, ability)) {
                        String id = NativeSnapshot.cardId(card);
                        if (visibleCards.contains(id) && (!destroy || card.canBeDestroyed())) add(recipients, "card", id);
                    }
                }
                if (!players.isEmpty()) addPlayers(recipients, ability, players);
            }
            case DealDamage -> {
                String defined = ability.getParamOrDefault("Defined", "");
                if (!simple(ability, Set.of("Defined", "NumDmg")) || !POSITIVE.matcher(ability.getParamOrDefault("NumDmg", "")).matches()) return;
                if (PLAYER_GROUPS.contains(defined)) addPlayers(recipients, ability, defined);
                else if (defined.equals("Self")) addSelf(recipients, source, visibleCards);
            }
            case GainLife, LoseLife, Draw -> {
                String amount = api == ApiType.Draw ? "NumCards" : "LifeAmount";
                String defined = ability.getParamOrDefault("Defined", "You");
                if (simple(ability, Set.of("Defined", amount)) && PLAYER_GROUPS.contains(defined)
                        && POSITIVE.matcher(ability.getParamOrDefault(amount, api == ApiType.Draw ? "1" : "")).matches()) {
                    addPlayers(recipients, ability, defined);
                }
            }
            case Pump -> {
                if (!simple(ability, Set.of("Defined", "NumAtt", "NumDef")) || !"Self".equals(ability.getParamOrDefault("Defined", "Self"))
                        || !SIGNED.matcher(ability.getParamOrDefault("NumAtt", "0")).matches()
                        || !SIGNED.matcher(ability.getParamOrDefault("NumDef", "0")).matches()) return;
                addSelf(recipients, source, visibleCards);
            }
            default -> { return; }
        }
        if (!recipients.isEmpty()) entry.add("affected", recipients);
    }

    private static boolean simple(SpellAbility ability, Set<String> effectParams) {
        for (String key : ability.getMapParams().keySet()) {
            if (!METADATA.contains(key) && !effectParams.contains(key)) return false;
        }
        return true;
    }

    private static void addPlayers(JsonArray recipients, SpellAbility ability, String defined) {
        Game game = ability.getHostCard().getGame();
        for (var player : AbilityUtils.getDefinedPlayers(ability.getHostCard(), defined, ability)) {
            if (player.isInGame()) add(recipients, "player", NativeSnapshot.playerId(game, player));
        }
    }

    private static void addSelf(JsonArray recipients, Card source, Set<String> visibleCards) {
        Card current = source.getGame().getCardState(source, null);
        if (current != null && current.isInPlay() && !current.isPhasedOut() && current.equalsWithGameTimestamp(source)
                && visibleCards.contains(NativeSnapshot.cardId(current))) add(recipients, "card", NativeSnapshot.cardId(current));
    }

    private static void add(JsonArray recipients, String kind, String id) {
        JsonObject object = new JsonObject();
        object.addProperty("kind", kind);
        object.addProperty("id", id);
        recipients.add(object);
    }
}
