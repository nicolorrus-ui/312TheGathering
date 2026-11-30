// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.game.card.Card;
import forge.game.ability.AbilityKey;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import static org.hexproof.forge.NativeSession.*;

/** Actual simultaneous stack placement. The typed callback also exposes orders that desktop Forge silently remembers. */
final class NativeTriggerOrder {
    private NativeTriggerOrder() { }

    static List<SpellAbility> ask(NativeSession session, Player owner, List<SpellAbility> abilities) {
        JsonObject input = object("type", "reorder");
        input.add("presentation", object("title", "Order simultaneous triggers"));
        input.addProperty("orderKind", "triggers");
        input.addProperty("orderOwnerId", session.playerId(owner));
        JsonArray items = new JsonArray();
        Map<String, SpellAbility> allowed = new LinkedHashMap<>();
        List<String> portable = new ArrayList<>();
        List<String> contexts = new ArrayList<>();
        List<String> keys = new ArrayList<>();
        Set<Card> sources = Collections.newSetFromMap(new IdentityHashMap<>());
        boolean complete = true;
        for (SpellAbility ability : abilities) {
            Card source = ability.getHostCard();
            String id = "order-" + allowed.size();
            allowed.put(id, ability);
            JsonObject item = object("id", id);
            JsonObject face = new JsonObject();
            if (source != null && NativeSnapshot.canSeeIdentity(source, owner) && !source.isFaceDown()) {
                face.add("identity", NativeSnapshot.identity(source));
                String text = ability.getStackDescription();
                item.addProperty("abilityText", text);
                item.addProperty("oracle", text);
                if (source.isInZone(ZoneType.Battlefield)) {
                    item.addProperty("sourceId", cardId(source));
                    sources.add(source);
                }
                String key = simpleTrigger(owner, ability);
                if (key != null) {
                    item.addProperty("triggerKey", key);
                    keys.add(key);
                    String context = eventContext(ability, owner);
                    if (context == null) complete = false;
                    else {
                        contexts.add(key + "/" + source.getId() + "/" + source.getGameTimestamp() + "/" + context);
                        portable.add(key + "/" + context);
                    }
                }
                else complete = false;
            } else {
                face.add("identity", object("name", "Face-down card"));
                complete = false;
            }
            item.add("card", face);
            items.add(item);
        }
        if (complete && !keys.isEmpty()) {
            Collections.sort(contexts);
            var phase = session.game.getPhaseHandler();
            input.addProperty("orderContext", digest(phase.getPhase() + "/" + (phase.getPlayerTurn() == owner) + "/" + contexts));
            if (new HashSet<>(keys).size() == keys.size()) {
                Collections.sort(portable);
                input.addProperty("orderProfileContext", digest(phase.getPhase() + "/" + (phase.getPlayerTurn() == owner) + "/" + portable));
            }
            if (sources.size() == 1 && Collections.frequency(keys, keys.getFirst()) == keys.size()) {
                input.addProperty("orderInterchangeable", true);
            }
        }
        input.add("items", items);
        return session.ask(owner, input, raw -> {
            if (!text(raw, "type", "").equals("reorderDecision")) throw new IllegalArgumentException("Expected a trigger order");
            List<SpellAbility> ordered = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            for (var element : raw.getAsJsonArray("orderedIds")) {
                String id = element.getAsString();
                if (!allowed.containsKey(id) || !seen.add(id)) throw new IllegalArgumentException("Invalid trigger order");
                ordered.add(allowed.get(id));
            }
            if (ordered.size() != abilities.size()) throw new IllegalArgumentException("Incomplete trigger order");
            return ordered;
        });
    }

    /** Positive proof for intrinsic, unconditional, fixed effects on their controller.
     * No target, optional choice, replacement, computed amount or captured event object can affect this program. */
    private static String simpleTrigger(Player owner, SpellAbility ability) {
        if (!(ability instanceof WrappedAbility wrapped) || wrapped.getDecider() != null
                || ability.getActivatingPlayer() != owner || ability.getHostCard().getController() != owner
                || !ability.getHostCard().isInPlay() || ability.getTrigger() == null || !ability.getTrigger().isIntrinsic())
            return null;
        var trigger = ability.getTrigger().getMapParams();
        if (!Set.of("Mode", "Phase", "ValidPlayer", "TriggerZones", "Execute", "TriggerDescription",
                "Origin", "Destination", "ValidCard", "Secondary").containsAll(trigger.keySet())) return null;
        List<Object> program = new ArrayList<>();
        program.add(ability.getHostCard().getName());
        program.add(new TreeMap<>(trigger));
        for (SpellAbility action = wrapped.getWrappedAbility(); action != null; action = action.getSubAbility()) {
            if (action.usesTargeting() || action.getApi() == null) return null;
            var amountKey = switch (action.getApi()) {
                case Draw -> "NumCards";
                case GainLife, LoseLife -> "LifeAmount";
                default -> "";
            };
            if (amountKey.isEmpty() || !Set.of("DB", "AB", "Defined", amountKey, "SubAbility", "SpellDescription")
                    .containsAll(action.getMapParams().keySet()) || !"You".equals(action.getParamOrDefault("Defined", "You"))
                    || !action.getParamOrDefault(amountKey, "1").matches("[0-9]{1,3}")) return null;
            program.add(new TreeMap<>(action.getMapParams()));
        }
        return digest(NativeHost.JSON.toJson(program));
    }

    private static String eventContext(SpellAbility ability, Player owner) {
        var event = ability.getTriggeringObjects();
        return switch (ability.getTrigger().getMode()) {
            case Phase -> {
                Object active = event.get(AbilityKey.Player);
                yield active instanceof Player player ? Boolean.toString(player == owner) : null;
            }
            case ChangesZone -> {
                Object entering = event.get(AbilityKey.Card);
                yield entering instanceof Card card && card.isInPlay() && NativeSnapshot.canSeeIdentity(card, owner)
                        ? card.getName() + "/" + card.getType() + "/" + card.getNetPower() + "/" + card.getNetToughness()
                            + "/" + (card.getController() == owner) + "/" + (card.getOwner() == owner) : null;
            }
            default -> null;
        };
    }

    private static String digest(String text) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }
}
