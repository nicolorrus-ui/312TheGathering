// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.card.CardStateName;
import forge.game.Game;
import forge.game.card.Card;
import forge.game.card.CardPlayOption;
import forge.game.player.Player;
import forge.game.zone.ZoneType;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** A private view of existing play permissions. Only a live Forge input authorizes an action. */
final class NativeExternalPlayables {
    private final Player viewer;
    private final List<Player> acting;
    private final String playerId;
    private final NativeExternalPermissions permissions;
    private final Map<Card, Card> preparedSources = new HashMap<>();
    final JsonArray entries = new JsonArray();

    NativeExternalPlayables(Game game, Player viewer) {
        this.viewer = viewer;
        permissions = new NativeExternalPermissions(game);
        playerId = NativeSnapshot.playerId(game, viewer);
        acting = game.getRegisteredPlayers().stream().filter(player ->
                player.getController().getLobbyPlayer() == viewer.getOriginalLobbyPlayer()).toList();
        for (Card source : game.getCardsIn(ZoneType.Battlefield)) {
            Card spell = source.getPreparedSpell();
            if (spell != null && NativeSnapshot.canSeeIdentity(source, viewer)) preparedSources.put(spell, source);
        }
    }

    boolean canSeeLibraryTop(Card card) {
        return card.mayContinuouslyLook(viewer) || acting.stream().anyMatch(player ->
                card.mayContinuouslyLook(player) || card.mayPlay(player).stream().anyMatch(CardPlayOption::grantsZonePermissions));
    }

    void consider(Card card, ZoneType zone) {
        if (zone == ZoneType.Hand || zone == ZoneType.Battlefield || card.isImmutable()
                || !NativeSnapshot.canSeeIdentity(card, viewer)) return;
        var operations = new LinkedHashSet<String>();
        for (Player player : acting) {
            if (zone != ZoneType.Sideboard || player == viewer) permissions.collect(card, zone, player, operations);
        }
        if (operations.isEmpty()) return;
        JsonObject entry = new JsonObject();
        String id = NativeSnapshot.cardId(card);
        entry.addProperty("id", id + ":" + card.getGameTimestamp());
        entry.addProperty("objectId", id);
        entry.addProperty("playerId", playerId);
        entry.addProperty("zone", zone.name().toLowerCase(Locale.ROOT));
        var face = card.isFaceDown() ? card.getState(CardStateName.Original) : card.getCurrentState();
        var mana = face.getManaCost();
        if (card.isFaceDown()) {
            // This view has already passed both canBeShownTo and canFaceDownBeShownTo.
            // Preserve the face-down flag in the original zone; this is the permitted play face.
            entry.addProperty("typeLine", face.getType().toString());
            entry.addProperty("oracle", face.getOracleText());
        }
        if (mana != null && !mana.isNoCost()) entry.addProperty("manaCost", mana.toString());
        Card source = preparedSources.get(card);
        if (source != null) entry.addProperty("preparedSourceId", NativeSnapshot.cardId(source));
        JsonArray routes = new JsonArray();
        operations.forEach(routes::add);
        entry.add("operations", routes);
        entries.add(entry);
    }
}
