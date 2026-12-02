// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import forge.game.GameStage;
import forge.game.ability.AbilityUtils;
import forge.game.card.Card;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.zone.ZoneType;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.hexproof.forge.NativeCallbackRegressionTest.*;

public final class NativeSideboardRegressionTest {
    public static void main(String[] args) throws Exception {
        NativeProfile.create();
        try (NativeGuiBase base = new NativeGuiBase(args[0])) {
            GuiBase.setInterface(base.proxy());
            FModel.initialize(null, prefs -> {
                prefs.setPref(FPref.DECKGEN_CARDBASED, false);
                prefs.setPref(FPref.YIELD_AUTO_PASS_NO_ACTIONS, false);
                return null;
            });
            if (args.length == 1 || args[1].equals("choices")) NativeSideboardChoiceRegressionTest.run(base);
            if (args.length > 1 && args[1].equals("choices")) return;
            for (String mode : args.length > 1 ? List.of(args[1]) : List.of("cast", "land", "expires", "control", "companion")) {
                try (NativeSession session = new NativeSession(NativeIsolationRegressionTest.setup("sideboard", 42), base);
                     var scope = session.context.enter()) {
                    base.setTestSession(session);
                    var game = session.game;
                    Player p = game.getPlayers().get(mode.equals("control") ? 1 : 0);
                    game.setAge(GameStage.Play);
                    game.setStartingPlayer(p);
                    game.getPhaseHandler().devModeSet(PhaseType.MAIN1, p, false, 3);
                    game.getPhaseHandler().setPriority(p);
                    if (mode.equals("companion")) companion(session, p);
                    else scenario(session, p, mode);
                }
                System.out.println("PASS native sideboard " + mode);
            }
        }
    }

    private static void scenario(NativeSession s, Player p, String mode) throws Exception {
        var game = s.game;
        boolean controlled = mode.equals("control");
        int owner = controlled ? 1 : 0;
        Card spell = card(game, p, "Rite of Flame", ZoneType.Sideboard);
        Card land = card(game, p, "Forest", ZoneType.Sideboard);
        card(game, p, "Mountain", ZoneType.Battlefield);
        Card wish = card(game, p, "Wish", ZoneType.Graveyard);
        JsonObject own = NativeSnapshot.capture(game, s.id, owner, p);
        require(own.toString().contains(spell.getName()) && sideboard(own, owner).get("count").getAsInt() == 2,
                "Missing owner's live sideboard");
        for (int viewer : List.of(-1, 1-owner)) {
            var other = NativeSnapshot.capture(game, s.id, viewer, p);
            require(sideboard(other, owner) == null && !other.toString().contains(spell.getName()), "Private sideboard leaked");
            if (viewer >= 0) require(sideboard(other, viewer).get("count").getAsInt() == 0, "Empty owner sideboard missing");
        }
        require(!grant(own, spell, "cast") && !grant(own, land, "playLand"), "Sideboard inspection granted an action");
        var effect = wish.getSpells().getFirst();
        effect.setActivatingPlayer(p);
        AbilityUtils.resolve(effect);
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, s.id, owner, p);
        require(grant(own, spell, "cast") && grant(own, land, "playLand"), "Wish lost its two permitted operations");
        if (controlled) {
            Player master = game.getPlayers().get(0);
            long stamp = game.getNextTimestamp();
            p.addController(stamp, master);
            game.getAction().checkStaticAbilities();
            require(!NativeSnapshot.capture(game, s.id, 0, p).toString().contains(spell.getName()), "Mindslaver revealed the other sideboard");
            require(!grant(NativeSnapshot.capture(game, s.id, 1, p), spell, "cast"), "Controlled player retained priority permission");
            drive(s, p, () -> p.getController().chooseSpellAbilityToPlay(), input -> {
                require(!input.toString().contains(spell.getName()) && !input.toString().contains(NativeSession.cardId(land)),
                        "Turn controller received private sideboard action");
                return NativeSession.object("type", "pass");
            });
            p.removeController(stamp);
            require(grant(NativeSnapshot.capture(game, s.id, 1, p), spell, "cast"), "Returned control lost Wish");
            return;
        }
        if (mode.equals("expires")) {
            game.getEndOfTurn().executeUntil();
        } else if (mode.equals("land")) {
            play(s, p, land, false);
            require(land.isInZone(ZoneType.Battlefield), "Wish land did not enter");
        } else {
            play(s, p, spell, true);
            require(!game.getStack().isEmpty(), "Confirmed sideboard spell didn't reach the stack");
            for (int viewer : List.of(-1, 0, 1)) {
                JsonObject snapshot = NativeSnapshot.capture(game, s.id, viewer, p);
                s.cardMoves.project(snapshot, viewer);
                var moves = snapshot.getAsJsonArray("cardMoves");
                require(moves != null && moves.asList().stream().map(v -> v.getAsJsonObject().getAsJsonObject("from"))
                        .anyMatch(from -> from.get("zone").getAsString().equals("sideboard") && from.has("objectId") == (viewer == owner)),
                        "Confirmed cast lacks a private-origin/public-stack move");
            }
        }
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, s.id, owner, p);
        require(!grant(own, spell, "cast") && !grant(own, land, "playLand"), "Wish survived expiry or a successful play");
        require(sideboard(own, owner).get("count").getAsInt() == (mode.equals("expires") ? 2 : 1), "Live count wasn't updated");
    }

    private static void play(NativeSession s, Player p, Card target, boolean cancelFirst) throws Exception {
        AtomicInteger prompts = new AtomicInteger();
        drive(s, p, () -> {
            if (cancelFirst) {
                var first = p.getController().chooseSpellAbilityToPlay();
                require(!p.getController().playChosenSpellAbility(first.getFirst()), "Spell was not cancelled");
                require(target.isInZone(ZoneType.Sideboard), "Cancellation did not restore the original sideboard card");
                s.game.getAction().checkStaticAbilities();
                require(grant(NativeSnapshot.capture(s.game, s.id, 0, p), target, "cast"), "Cancelled attempt consumed Wish");
            }
            var abilities = p.getController().chooseSpellAbilityToPlay();
            require(abilities != null && abilities.size() == 1 && abilities.getFirst().getHostCard() == target, "Wrong sideboard object chosen");
            require(p.getController().playChosenSpellAbility(abilities.getFirst()), "Unexpected sideboard play result");
        }, in -> {
            String kind = in.get("type").getAsString();
            if (kind.equals("chooseAction")) {
                require(in.getAsJsonArray("actions").asList().stream().map(v -> v.getAsJsonObject())
                        .anyMatch(a -> a.has("cardId") && NativeSession.cardId(target).equals(a.get("cardId").getAsString())
                                && a.get("type").getAsString().equals(target.isLand() ? "playLand" : "cast")), "Missing native Wish option: " + in);
                JsonObject action = NativeSession.object("type", "act");
                action.addProperty("actionId", "card:" + target.getId());
                return action;
            }
            require(kind.equals("payManaCost"), "Unexpected sideboard cast prompt " + in);
            prompts.incrementAndGet();
            for (int seat : List.of(-1, 0, 1)) {
                JsonObject view = JsonParser.parseString(s.snapshot(seat)).getAsJsonObject();
                JsonObject pending = view.getAsJsonObject("pendingCast");
                require(pending != null && pending.getAsJsonObject("identity").get("name").getAsString().equals(target.getName()),
                        "Paying cast didn't disclose its announced face");
                JsonObject origin = pending.getAsJsonObject("from");
                require(origin.get("zone").getAsString().equals("sideboard") && origin.has("objectId") == (seat == 0),
                        "Private sideboard origin lost/redacted incorrectly");
            }
            if (cancelFirst && prompts.get() == 1) return NativeSession.object("type", "cancel");
            JsonObject pay = NativeSession.object("type", "pay");
            pay.addProperty("auto", true);
            return pay;
        });
        if (!target.isLand()) require(prompts.get() == (cancelFirst ? 2 : 1), "Expected a reversible mana payment");
    }

    private static void companion(NativeSession s, Player owner) throws Exception {
        var game = s.game;
        Card original = card(game, owner, "Jegantha, the Wellspring", ZoneType.Sideboard);
        for (int i = 0; i < 3; i++) card(game, owner, "Wastes", ZoneType.Battlefield);
        AtomicInteger declarations = new AtomicInteger();
        drive(s, owner, () -> {
            owner.assignCompanion(game, owner.getController());
            game.getAction().checkStaticAbilities();
            Card publicCard = owner.getCardsIn(ZoneType.Command).stream().filter(c -> c.getId() == original.getId()).findFirst().orElseThrow();
            for (int seat : List.of(-1, 0, 1)) {
                var snapshot = NativeSnapshot.capture(game, s.id, seat, owner);
                require(grant(snapshot, publicCard, "activateAbility") == (seat == 0), "Companion special action has the wrong owner");
            }
            require(owner.getCardsIn(ZoneType.Sideboard).isEmpty(), "Designated companion still in sideboard");
            var chosen = owner.getController().chooseSpellAbilityToPlay();
            require(chosen.size() == 1 && chosen.getFirst().getHostCard() == publicCard, "Incorrect special action");
            require(owner.getController().playChosenSpellAbility(chosen.getFirst()), "Couldn't take companion");
            require(game.getStack().isEmpty() && owner.getCardsIn(ZoneType.Hand).stream().anyMatch(c -> c.getId() == original.getId()),
                    "Companion didn't move directly into hand");
        }, in -> {
            return switch (in.get("type").getAsString()) {
                case "chooseBoolean" -> {
                    var answer = NativeSession.object("type", "decision");
                    answer.addProperty("value", true);
                    yield answer;
                }
                case "chooseCards" -> {
                    declarations.incrementAndGet();
                    var ids = new com.google.gson.JsonArray();
                    ids.add(NativeSession.cardId(original));
                    var answer = NativeSession.object("type", "chooseCardsDecision");
                    answer.add("chosenCardIds", ids);
                    yield answer;
                }
                case "chooseAction" -> {
                    var answer = NativeSession.object("type", "act");
                    answer.addProperty("actionId", "card:" + original.getId());
                    yield answer;
                }
                case "payManaCost" -> {
                    require(in.get("manaCost").getAsString().equals("{3}"), "Companion special action did not cost three");
                    var answer = NativeSession.object("type", "pay");
                    answer.addProperty("auto", true);
                    yield answer;
                }
                default -> throw new AssertionError("Unexpected companion decision " + in);
            };
        });
        require(declarations.get() == 1, "Player did not select their companion");
    }

    private static JsonObject sideboard(JsonObject snapshot, int seat) {
        return snapshot.getAsJsonArray("zones").asList().stream().map(v -> v.getAsJsonObject())
                .filter(z -> z.get("zone").getAsString().equals("sideboard") && z.get("ownerId").getAsString().equals("player-" + seat))
                .findFirst().orElse(null);
    }

    private static boolean grant(JsonObject snapshot, Card c, String operation) {
        var permissions = snapshot.getAsJsonArray("externalPlayables");
        return permissions != null && permissions.asList().stream().map(v -> v.getAsJsonObject())
                .anyMatch(g -> g.get("objectId").getAsString().equals(NativeSession.cardId(c))
                        && g.getAsJsonArray("operations").asList().stream().anyMatch(op -> op.getAsString().equals(operation)));
    }
}
