// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.common.eventbus.Subscribe;
import com.google.gson.JsonObject;
import forge.game.Game;
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;

/** Counts actual Forge entries, including ones between two published decisions. */
final class NativePhaseClock {
    private final Game game;
    private long stepId, phaseId;
    private int turn = -1;
    private String phase = "";
    private PhaseType step;

    NativePhaseClock(Game game) {
        this.game = game;
        game.subscribeToEvents(this);
    }

    @Subscribe public synchronized void entered(GameEventTurnPhase event) {
        if (event.phase() == null) return;
        stepId++;
        PhaseType next = event.phase();
        int nextTurn = game.getPhaseHandler().getTurn();
        String nextPhase = switch (next) {
            case UNTAP, UPKEEP, DRAW -> "beginning";
            case MAIN1 -> "precombatMain";
            case MAIN2 -> "postcombatMain";
            case END_OF_TURN, CLEANUP -> "ending";
            default -> "combat";
        };
        if (nextTurn != turn || !nextPhase.equals(phase) || next.isMain()
                || next == PhaseType.COMBAT_BEGIN || next == PhaseType.UNTAP || next == PhaseType.END_OF_TURN)
            phaseId++;
        turn = nextTurn;
        step = next;
        phase = nextPhase;
    }

    synchronized void project(JsonObject snapshot) {
        if (step == null || step != game.getPhaseHandler().getPhase() || turn != game.getPhaseHandler().getTurn()) return;
        snapshot.addProperty("phase", phase);
        snapshot.addProperty("stepId", stepId);
        snapshot.addProperty("phaseId", phaseId);
    }
}
