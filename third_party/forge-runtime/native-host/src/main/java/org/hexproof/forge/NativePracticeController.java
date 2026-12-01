// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.LobbyPlayer;
import forge.ai.PlayerControllerAi;
import forge.game.Game;
import forge.game.card.Card;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import java.util.List;

/** Scripted openings sit on top of Forge's normal spell, target and combat AI. */
class NativePracticeController extends PlayerControllerAi implements NativePracticeSeat {
    private static final List<String> TRON_LANDS = List.of("Urza's Tower", "Urza's Mine", "Urza's Power Plant");
    private final String format;
    private final Integer starts;

    NativePracticeController(Game game, Player player, LobbyPlayer lobby, Integer starts, String format) {
        super(game, player, lobby);
        this.starts = starts;
        this.format = format;
    }

    @Override public String practiceFormat() { return format; }

    @Override public Player chooseStartingPlayer(boolean firstGame) {
        return starts == null ? super.chooseStartingPlayer(firstGame) : getGame().getRegisteredPlayers().get(starts);
    }

    @Override public boolean mulliganKeepHand(Player firstPlayer, int cardsToReturn) {
        return switch (format) {
            case "modern", "legacy", "vintage" -> true;
            default -> super.mulliganKeepHand(firstPlayer, cardsToReturn);
        };
    }

    @Override public List<SpellAbility> chooseSpellAbilityToPlay() {
        int turn = player.getTurn();
        if ("modern".equals(format) && turn >= 1 && turn <= TRON_LANDS.size()
                && player.getLandsPlayedThisTurn() == 0 && player.canCastSorcery()) {
            String land = TRON_LANDS.get(turn - 1);
            for (Card card : player.getCardsIn(ZoneType.Hand)) {
                if (!card.getName().equals(land)) continue;
                for (SpellAbility ability : card.getAllPossibleAbilities(player, true)) {
                    if (ability.isLandAbility()) return List.of(ability);
                }
            }
        }
        return super.chooseSpellAbilityToPlay();
    }
}
