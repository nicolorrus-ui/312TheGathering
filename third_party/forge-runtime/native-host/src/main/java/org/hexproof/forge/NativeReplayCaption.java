// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.*;
import java.util.*;

// Operation captions share the recorded board's visibility. Private prompt text,
// native identifiers and unrecognized response fields never enter an archive.
final class NativeReplayCaption {
    private NativeReplayCaption() { }

    static String describe(JsonObject input, JsonObject output, JsonObject view) {
        return switch (text(output, "type")) {
            case "act" -> actionLabel(input, text(output, "actionId"), view);
            case "pass" -> output.get("exhaustStack").getAsBoolean() ? "Pass until the stack clears" : "Pass priority";
            case "concede" -> "Concede game";
            case "pay" -> output.get("auto").getAsBoolean() ? "Auto pay" : "Confirm payment";
            case "cancel" -> "Cancel decision";
            case "mulliganDecision" -> output.get("keep").getAsBoolean() ? "Keep opening hand" : "Take a mulligan";
            case "mulliganPutBackDecision" -> "Put back " + count(output.getAsJsonArray("cardIds"), "card");
            case "decision" -> output.get("value").getAsBoolean() ? "Choose yes" : "Choose no";
            case "acknowledged" -> "Acknowledge decision";
            case "diceRolledAcknowledged" -> "Acknowledge dice roll";
            case "revealCardsAcknowledged" -> "Acknowledge shown cards";
            case "selectionDecision" -> "Select " + count(output.getAsJsonArray("chosenIndices"), "option");
            case "reorderDecision" -> "Reorder " + count(output.getAsJsonArray("orderedIds"), "item");
            case "numberDecision" -> "Choose number " + output.get("chosenNumber").getAsInt();
            case "cardName" -> "Choose a card name";
            case "colorDecision" -> "Choose colors";
            case "scryDecision" -> {
                List<String> piles = new ArrayList<>();
                for (JsonElement pile : output.getAsJsonArray("zoneCardIds"))
                    piles.add(Integer.toString(pile.getAsJsonArray().size()));
                yield "Arrange cards — pile sizes " + String.join(" / ", piles);
            }
            case "chooseCardsDecision" -> entities("Choose cards", output.getAsJsonArray("chosenCardIds"), "", view);
            case "boardTargets" -> entities("Choose targets", output.getAsJsonArray("chosen"), "id", view);
            case "damageAssignmentOrderDecision" ->
                    entities("Order blockers", output.getAsJsonArray("orderedBlockerIds"), "", view);
            case "declareAttackers", "declareBlockers", "combatDamageAssignmentDecision" -> combat(output, view);
            default -> "Submit decision";
        };
    }

    private static String count(JsonArray items, String noun) {
        return items.size() + " " + noun + (items.size() == 1 ? "" : "s");
    }

    private static String actionLabel(JsonObject input, String id, JsonObject view) {
        JsonArray actions = input.getAsJsonArray("actions");
        if (actions != null) for (JsonElement value : actions) {
            JsonObject action = value.getAsJsonObject();
            if (!id.equals(text(action, "id"))) continue;
            String cardId = text(action, "cardId");
            String source = cardId.isEmpty() ? "" : " " + visibleNames(view).getOrDefault(cardId, "a hidden card");
            return switch (text(action, "type")) {
                case "cast" -> "Cast" + source;
                case "playLand" -> "Play land" + source;
                case "undoLand" -> "Undo land play" + source;
                case "undoMana" -> "Undo mana payment" + source;
                case "spendFloatingMana" -> "Spend floating mana";
                case "activateAbility" -> id.equals("life:2") ? "Pay 2 life"
                        : "Activate ability" + (source.isEmpty() ? "" : " of" + source);
                default -> "Take action" + source;
            };
        }
        return "Take action";
    }

    private static String entities(String action, JsonArray selected, String field, JsonObject view) {
        Map<String, String> names = visibleNames(view);
        List<String> labels = new ArrayList<>();
        for (JsonElement item : selected) {
            String id = field.isEmpty() ? item.getAsString() : text(item.getAsJsonObject(), field);
            labels.add(names.getOrDefault(id, "hidden object"));
        }
        return labeled(action, labels);
    }

    private static String combat(JsonObject output, JsonObject view) {
        Map<String, String> names = visibleNames(view);
        String type = text(output, "type");
        List<String> choices = new ArrayList<>();
        for (JsonElement item : output.getAsJsonArray("assignments")) {
            JsonObject assignment = item.getAsJsonObject();
            String attacker = names.getOrDefault(text(assignment, "attackerId"), "attacker");
            choices.add(switch (type) {
                case "declareAttackers" -> attacker + " attacks " + names.getOrDefault(text(assignment, "targetId"), "defender");
                case "declareBlockers" -> names.getOrDefault(text(assignment, "blockerId"), "blocker") + " blocks " + attacker;
                default -> assignment.get("damage").getAsInt() + " to " + names.getOrDefault(text(assignment, "assigneeId"), "defender");
            });
        }
        String action = switch (type) {
            case "declareAttackers" -> "Declare attackers";
            case "declareBlockers" -> "Declare blockers";
            default -> "Assign combat damage";
        };
        return labeled(action, choices);
    }

    private static String labeled(String action, List<String> choices) {
        return action + " — " + (choices.isEmpty() ? "none" : String.join(", ", choices));
    }

    private static Map<String, String> visibleNames(JsonObject view) {
        Map<String, String> names = new HashMap<>();
        for (JsonElement player : view.getAsJsonArray("players")) index(names, player.getAsJsonObject());
        for (JsonElement zone : view.getAsJsonArray("zones")) {
            JsonArray cards = zone.getAsJsonObject().getAsJsonArray("cards");
            if (cards != null) for (JsonElement card : cards) index(names, card.getAsJsonObject());
        }
        for (JsonElement item : view.getAsJsonArray("stack")) index(names, item.getAsJsonObject());
        return names;
    }

    private static void index(Map<String, String> names, JsonObject object) {
        String id = text(object, "id");
        JsonObject identity = object.getAsJsonObject("identity");
        String label = text(identity == null ? object : identity, "name");
        if (!id.isEmpty() && !label.isEmpty()) names.put(id, label);
    }

    private static String text(JsonObject object, String key) {
        JsonElement value = object.get(key);
        return value != null && value.isJsonPrimitive() ? value.getAsString() : "";
    }
}
