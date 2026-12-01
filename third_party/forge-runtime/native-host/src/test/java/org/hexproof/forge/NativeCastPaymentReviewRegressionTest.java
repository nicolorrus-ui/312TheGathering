// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.card.MagicColor;
import forge.game.GameStage;
import forge.game.card.Card;
import forge.game.mana.Mana;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.zone.ZoneType;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import static org.hexproof.forge.NativeCallbackRegressionTest.*;

public final class NativeCastPaymentReviewRegressionTest {
    public static void main(String[] args) throws Exception {
        NativeProfile.create();
        try (NativeGuiBase base = new NativeGuiBase(args[0])) {
            GuiBase.setInterface(base.proxy());
            FModel.initialize(null, prefs -> {
                prefs.setPref(FPref.DECKGEN_CARDBASED, false);
                prefs.setPref(FPref.YIELD_AUTO_PASS_NO_ACTIONS, false);
                return null;
            });
            for (String scenario : List.of("lands", "floating", "auto-cancel", "irreversible", "draw", "life", "free")) {
                try (NativeSession session = new NativeSession(NativeIsolationRegressionTest.setup("paid-" + scenario, 42), base);
                     var scope = session.context.enter()) {
                    base.setTestSession(session);
                    Player owner = session.game.getRegisteredPlayers().getFirst();
                    session.game.setAge(GameStage.Play);
                    session.game.setStartingPlayer(owner);
                    session.game.getPhaseHandler().devModeSet(PhaseType.MAIN1, owner, false, 2);
                    switch (scenario) {
                        case "lands" -> lands(session, owner);
                        case "floating", "auto-cancel" -> floating(session, owner, scenario.equals("auto-cancel"));
                        case "irreversible", "draw" -> irreversible(session, owner, scenario.equals("draw"));
                        case "life" -> life(session, owner);
                        case "free" -> {
                            Card free = card(session.game, owner, "Memnite", ZoneType.Hand);
                            driveWithPaymentReview(session, owner, () -> require(cast(owner, free), "Zero cost cast failed"),
                                    input -> { throw new AssertionError("Unexpected zero cost decision: " + input); });
                        }
                    }
                    require(!session.hasFailed(), "Failed session " + scenario);
                }
                System.out.println("PASS native cast payment review " + scenario);
            }
        }
    }

    private static void lands(NativeSession session, Player p) throws Exception {
        var forest = card(session.game, p, "Forest", ZoneType.Battlefield);
        var wastes = card(session.game, p, "Wastes", ZoneType.Battlefield);
        var bears = card(session.game, p, "Grizzly Bears", ZoneType.Hand);
        AtomicInteger steps = new AtomicInteger();
        driveWithPaymentReview(session, p, () -> {
            require(!cast(p, bears), "Cancel completed the cast");
            require(p.getCardsIn(ZoneType.Hand).contains(bears) && !forest.isTapped() && !wastes.isTapped()
                    && p.getManaPool().isEmpty() && session.game.getStack().isEmpty(), "Cancel did not restore both lands and hand");
        }, in -> {
            require(session.game.getStack().isEmpty(), "Unconfirmed spell reached the stack");
            int n = steps.getAndIncrement();
            return switch (n) {
                case 0 -> act("card:" + forest.getId());
                case 1 -> {
                    require(forest.isTapped() && !wastes.isTapped(), "First manual payment missing");
                    yield pay(true);
                }
                case 2 -> {
                    review(in, "undo:auto");
                    require(!wastes.isTapped(), "Auto proposal tapped the remaining land early");
                    reject(session, pay(true));
                    yield act("undo:auto");
                }
                case 3 -> {
                    require(in.get("manaCost").getAsString().equals("{1}") && forest.isTapped(), "Undo Auto erased manual payment");
                    yield act("card:" + wastes.getId());
                }
                case 4 -> {
                    review(in, "undo:" + wastes.getId());
                    yield act("undo:" + wastes.getId());
                }
                case 5 -> {
                    require(forest.isTapped() && !wastes.isTapped() && in.get("manaCost").getAsString().equals("{1}"),
                            "Final manual land refund changed another source");
                    reject(session, pay(false));
                    yield act("card:" + wastes.getId());
                }
                case 6 -> {
                    review(in, "undo:" + wastes.getId());
                    yield NativeSession.object("type", "cancel");
                }
                default -> throw new AssertionError(in);
            };
        });
        require(steps.get() == 7, "Missed a manual or auto review");
    }

    private static void floating(NativeSession session, Player p, boolean cancel) throws Exception {
        var source = card(session.game, p, "Forest", ZoneType.Battlefield);
        source.setTapped(true);
        Mana globe = new Mana(MagicColor.GREEN, source, null, p);
        p.getManaPool().addMana(globe);
        var elf = card(session.game, p, "Llanowar Elves", ZoneType.Hand);
        AtomicInteger steps = new AtomicInteger();
        driveWithPaymentReview(session, p, () -> {
            require(cast(p, elf) != cancel, "Wrong floating mana cast result");
            if (cancel) {
                require(session.game.getStack().isEmpty() && elf.isInZone(ZoneType.Hand)
                        && p.getManaPool().totalMana() == 1 && p.getManaPool().iterator().next() == globe, "Cancel replaced floating mana");
            } else {
                require(session.game.getStack().size() == 1 && elf.isInZone(ZoneType.Stack) && p.getManaPool().isEmpty(),
                        "Confirmed cast did not spend exactly the chosen mana");
            }
        }, in -> {
            require(session.game.getStack().isEmpty(), "Unconfirmed floating payment completed the cast");
            return switch (steps.getAndIncrement()) {
                case 0 -> {
                    require(in.get("canAutoPay").getAsBoolean() && p.getManaPool().totalMana() == 1, "Preexisting floating mana was spent without input");
                    yield act("pool:" + MagicColor.GREEN);
                }
                case 1 -> {
                    review(in, "undo:pool");
                    yield act("undo:pool");
                }
                case 2 -> {
                    require(p.getManaPool().iterator().next() == globe, "Undo did not restore identical floating mana");
                    yield pay(true);
                }
                case 3 -> {
                    review(in, "undo:auto");
                    require(p.getManaPool().iterator().next() == globe, "Auto spent floating mana before Confirm");
                    yield cancel ? NativeSession.object("type", "cancel") : pay(false);
                }
                default -> throw new AssertionError(in);
            };
        });
        require(steps.get() == 4, "Missing floating payment review");
    }

    private static void life(NativeSession session, Player p) throws Exception {
        var skirge = card(session.game, p, "Vault Skirge", ZoneType.Hand);
        var wastes = card(session.game, p, "Wastes", ZoneType.Battlefield);
        AtomicInteger steps = new AtomicInteger();
        driveWithPaymentReview(session, p, () -> {
            require(cast(p, skirge) && skirge.isInZone(ZoneType.Stack), "Phyrexian spell did not reach the stack");
            require(p.getLife() == 18 && wastes.isTapped(), "Life payment did not commit exactly once");
        }, in -> {
            require(p.getLife() == 20, "Unconfirmed choices spent life");
            return switch (steps.getAndIncrement()) {
                case 0 -> act("card:" + wastes.getId());
                case 1, 3 -> act("life:2");
                case 2 -> { review(in, "undo:life"); yield act("undo:life"); }
                case 4 -> { review(in, "undo:life"); yield pay(false); }
                default -> throw new AssertionError(in);
            };
        });
        require(steps.get() == 5, "Missed Phyrexian payment review");
    }

    private static void irreversible(NativeSession session, Player p, boolean draws) throws Exception {
        var source = card(session.game, p, draws ? "Horizon Canopy" : "Lotus Petal", ZoneType.Battlefield);
        var elf = card(session.game, p, "Llanowar Elves", ZoneType.Hand);
        Card fee = draws ? card(session.game, p, "Wastes", ZoneType.Battlefield) : null;
        Card top = draws ? card(session.game, p, "Island", ZoneType.Library) : null;
        if (draws) {
            var forest = card(session.game, p, "Forest", ZoneType.Battlefield);
            forest.setTapped(true);
            p.getManaPool().addMana(new Mana(MagicColor.GREEN, forest, null, p));
        }
        AtomicInteger steps = new AtomicInteger();
        driveWithPaymentReview(session, p, () -> {
            if (draws) {
                var activate = source.getSpellAbilities().stream().filter(a -> a.getApi() == forge.game.ability.ApiType.Draw)
                        .findFirst().orElseThrow();
                require(p.getController().playChosenSpellAbility(activate) && session.game.getStack().size() == 1,
                        "Canopy draw ability did not reach the stack");
                session.game.getStack().resolveStack();
                require(fee.isTapped() && top.isInZone(ZoneType.Hand), "Canopy did not pay its fee and draw a card");
            }
            require(!cast(p, elf), "Canceled cast succeeded");
            require(source.isInZone(ZoneType.Graveyard) && p.getManaPool().getAmountOfColor(MagicColor.GREEN) == 1
                    && elf.isInZone(ZoneType.Hand), "Cancel reversed the sacrifice or lost its mana");
            if (draws) require(fee.isTapped() && top.isInZone(ZoneType.Hand), "Cancel reversed the nested fee or the known draw");
        }, in -> {
            switch (in.get("type").getAsString()) {
                case "chooseBoolean" -> {
                    JsonObject decision = NativeSession.object("type", "decision");
                    decision.addProperty("value", true);
                    return decision;
                }
                case "chooseFromSelection" -> {
                    var chosen = new JsonArray();
                    chosen.add(4); // green
                    var decision = NativeSession.object("type", "selectionDecision");
                    decision.add("chosenIndices", chosen);
                    return decision;
                }
            }
            int step = steps.getAndIncrement();
            if (step == 0) return act("card:" + (draws ? fee : source).getId());
            if (draws && step == 1) return act("pool:" + MagicColor.GREEN);
            review(in, draws ? "undo:pool" : null);
            require(source.isInZone(ZoneType.Graveyard), "Source was not sacrificed");
            reject(session, act("undo:" + source.getId()));
            return NativeSession.object("type", "cancel");
        });
        require(steps.get() == (draws ? 3 : 2), "Irreversible payment never reached Confirm");
    }

    private static void review(JsonObject input, String undo) {
        require(input.get("type").getAsString().equals("payManaCost") && input.get("canConfirmFromPool").getAsBoolean()
                && !input.get("canAutoPay").getAsBoolean() && input.get("canCancel").getAsBoolean()
                && input.get("manaCost").getAsString().equals("0"), "Expected pending confirmation: " + input);
        var ids = input.getAsJsonArray("actions").asList().stream().map(x -> x.getAsJsonObject().get("id").getAsString()).toList();
        require(ids.equals(undo == null ? List.of() : List.of(undo)), "Wrong actions during confirmation: " + ids);
    }

    private static boolean cast(Player p, Card spell) { return p.getController().playChosenSpellAbility(spell.getSpells().getFirst()); }
    private static JsonObject pay(boolean auto) {
        JsonObject result = NativeSession.object("type", "pay");
        result.addProperty("auto", auto);
        return result;
    }
    private static JsonObject act(String id) {
        JsonObject result = NativeSession.object("type", "act");
        result.addProperty("actionId", id);
        return result;
    }
    private static void reject(NativeSession session, JsonObject output) {
        String before = session.prompt(0);
        var invalid = NativeSession.object("type", "payManaCost");
        invalid.add("output", output);
        try { session.submit(invalid); throw new AssertionError("Accepted unavailable action: " + output); }
        catch (IllegalArgumentException expected) { require(before.equals(session.prompt(0)), "Rejected action consumed payment prompt"); }
    }
}
