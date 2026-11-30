// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.card.ColorSet;
import forge.card.MagicColor;
import forge.game.GameStage;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
import static org.hexproof.forge.NativeCallbackRegressionTest.*;

public final class NativeDuelPolicyRegressionTest {
    public static void main(String[] args) throws Exception {
        NativeProfile.create();
        try (NativeGuiBase base = new NativeGuiBase(args[0])) {
            GuiBase.setInterface(base.proxy());
            FModel.initialize(null, prefs -> {
                prefs.setPref(FPref.DECKGEN_CARDBASED, false);
                return null;
            });
            try (NativeSession session = new NativeSession(NativeIsolationRegressionTest.setup("duel-policy", 42), base);
                    var scope = session.context.enter()) {
                base.setTestSession(session);
                var game = session.game;
                Player owner = game.getPlayers().get(0);
                game.setAge(GameStage.Play);
                game.setStartingPlayer(owner);
                // Feed the real phase handler successive and repeated entries without a snapshot in between.
                NativePhaseClock clock = new NativePhaseClock(game);
                var phase = game.getPhaseHandler();
                phase.devModeSet(PhaseType.COMBAT_BEGIN, owner, false, 2);
                phase.devModeSet(PhaseType.COMBAT_DECLARE_ATTACKERS, owner, false, 2);
                phase.devModeSet(PhaseType.COMBAT_DECLARE_BLOCKERS, owner, false, 2);
                phase.devModeSet(PhaseType.COMBAT_FIRST_STRIKE_DAMAGE, owner, false, 2);
                checkClock(clock, 4, 1, "combat");
                phase.devModeSet(PhaseType.COMBAT_DAMAGE, owner, false, 2);
                checkClock(clock, 5, 1, "combat");
                phase.devModeSet(PhaseType.COMBAT_END, owner, false, 2);
                phase.devModeSet(PhaseType.COMBAT_BEGIN, owner, false, 2);
                checkClock(clock, 7, 2, "combat");
                phase.devModeSet(PhaseType.MAIN2, owner, false, 2);
                phase.devModeSet(PhaseType.MAIN2, owner, false, 2);
                checkClock(clock, 9, 4, "postcombatMain");
                phase.devModeSet(PhaseType.UPKEEP, owner, false, 3);
                phase.devModeSet(PhaseType.UPKEEP, owner, false, 3);
                checkClock(clock, 11, 5, "beginning");
                phase.devModeSet(PhaseType.UPKEEP, owner, false, 4);
                checkClock(clock, 12, 6, "beginning");
                System.out.println("PASS native step and phase occurrences, first strike, extra combat, repeated main and extra own turn");

                var controller = (NativeDecisionController) owner.getController();
                ColorSet red = ColorSet.fromMask(MagicColor.RED);
                drive(session, owner, () -> require(controller.chooseColors("Required color", null, 1, 1, red).equals(red),
                        "Native color changed"), input -> {
                    require("scalar".equals(NativeSession.text(input, "forcedSelection", "")),
                            "Missing mandatory color evidence " + input);
                    return choice(0);
                });
                drive(session, owner, () -> controller.chooseColors("Optional color", null, 0, 1, red), input -> {
                    require(!input.has("forcedSelection"), "Optional one-color menu became forced");
                    return choice();
                });
                System.out.println("PASS native mandatory and optional singleton colors");
            }
        }
    }

    private static JsonObject choice(int... indices) {
        JsonObject answer = NativeSession.object("type", "selectionDecision");
        JsonArray selected = new JsonArray();
        for (int index : indices) selected.add(index);
        answer.add("chosenIndices", selected);
        return answer;
    }

    private static void checkClock(NativePhaseClock clock, int step, int phase, String name) {
        JsonObject state = new JsonObject();
        clock.project(state);
        require(state.get("stepId").getAsInt() == step && state.get("phaseId").getAsInt() == phase
                && state.get("phase").getAsString().equals(name), "Unexpected phase clock " + state);
    }
}
