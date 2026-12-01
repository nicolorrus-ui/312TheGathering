// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.*;
import java.util.*;

// Private post-match captions. Resolve entity names only from the recorded view;
// never archive a private prompt's candidate list, response tokens or library order.
final class NativeReplayCaption {
    private NativeReplayCaption() { }

    static String describe(JsonObject input, JsonObject output, JsonObject view) {
        String type = text(output, "type", "");
        String title = input.has("presentation")
                ? text(input.getAsJsonObject("presentation"), "title", "Decision") : "Decision";
        return switch (type) {
            case "act" -> actionLabel(input, output);
            case "pass" -> output.get("exhaustStack").getAsBoolean() ? "Pass until the stack clears" : "Pass priority";
            case "concede" -> "Concede game";
            case "pay" -> output.get("auto").getAsBoolean() ? "Auto pay" : "Confirm payment";
            case "cancel" -> "Cancel " + title;
            case "mulliganDecision" -> output.get("keep").getAsBoolean() ? "Keep opening hand" : "Take a mulligan";
            case "decision" -> title + " — " + (output.get("value").getAsBoolean()
                    ? text(input, "confirmLabel", "Yes") : text(input, "denyLabel", "No"));
            case "acknowledged", "diceRolledAcknowledged", "revealCardsAcknowledged" -> "Acknowledge " + title;
            case "selectionDecision" -> {
                List<String> selected = new ArrayList<>();
                for (JsonElement index : output.getAsJsonArray("chosenIndices")) {
                    JsonElement option = input.getAsJsonArray("options").get(index.getAsInt());
                    selected.add(option.isJsonObject() ? text(option.getAsJsonObject(), "label", "Choice " + (index.getAsInt() + 1))
                            : option.getAsString());
                }
                yield title + " — " + (selected.isEmpty() ? "none" : String.join(", ", selected));
            }
            case "scryDecision" -> {
                List<String> piles = new ArrayList<>();
                for (JsonElement pile : output.getAsJsonArray("zoneCardIds"))
                    piles.add(Integer.toString(pile.getAsJsonArray().size()));
                yield title + " — pile sizes " + String.join(" / ", piles);
            }
            default -> {
                Map<String, String> names = new HashMap<>();
                for (JsonElement player : view.getAsJsonArray("players")) index(names, player.getAsJsonObject());
                for (JsonElement zone : view.getAsJsonArray("zones")) {
                    JsonArray cards = zone.getAsJsonObject().getAsJsonArray("cards");
                    if (cards != null) for (JsonElement card : cards) index(names, card.getAsJsonObject());
                }
                for (JsonElement item : view.getAsJsonArray("stack")) index(names, item.getAsJsonObject());
                List<String> parts = new ArrayList<>();
                for (var entry : output.entrySet()) {
                    if (!entry.getKey().equals("type"))
                        parts.add(render(entry.getValue(), names));
                }
                yield parts.isEmpty() ? title : title + " — " + String.join(", ", parts);
            }
        };
    }

    private static String actionLabel(JsonObject input, JsonObject output) {
        String id = text(output, "actionId", "");
        JsonArray actions = input.getAsJsonArray("actions");
        if (actions != null) for (JsonElement value : actions) {
            JsonObject action = value.getAsJsonObject();
            if (id.equals(text(action, "id", "")))
                return text(action, "label", text(action, "type", "Activate"));
        }
        return "Activate";
    }

    private static void index(Map<String, String> names, JsonObject object) {
        String id = text(object, "id", "");
        JsonElement face = object.get("identity");
        JsonObject identity = face != null && face.isJsonObject() ? face.getAsJsonObject() : null;
        String label = identity == null ? text(object, "name", "") : text(identity, "name", "");
        if (!id.isEmpty() && !label.isEmpty()) names.put(id, label + " (" + id + ")");
    }

    private static String render(JsonElement value, Map<String, String> names) {
        if (value == null || value.isJsonNull()) return "none";
        if (value.isJsonPrimitive()) {
            String raw = value.getAsString();
            if (names.containsKey(raw)) return names.get(raw);
            // Do not identify an unexposed card selected from a private zone.
            return raw.startsWith("card-") ? "hidden card" : raw;
        }
        List<String> parts = new ArrayList<>();
        if (value.isJsonArray()) {
            for (JsonElement child : value.getAsJsonArray()) parts.add(render(child, names));
        } else {
            for (var field : value.getAsJsonObject().entrySet()) {
                if (field.getKey().equals("oracle") || field.getKey().equals("selected")) continue;
                parts.add(field.getKey() + " " + render(field.getValue(), names));
            }
        }
        return parts.isEmpty() ? "none" : String.join(", ", parts);
    }

    private static String text(JsonObject object, String key, String fallback) {
        JsonElement value = object.get(key);
        return value != null && value.isJsonPrimitive() ? value.getAsString() : fallback;
    }
}
