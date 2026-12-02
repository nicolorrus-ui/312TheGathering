// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package org.hexproof.forge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import forge.card.GamePieceType;
import forge.card.MagicColor;
import forge.card.mana.ManaAtom;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameEndReason;
import forge.game.GameRules;
import forge.game.GameStage;
import forge.game.GameType;
import forge.game.Match;
import forge.game.card.Card;
import forge.game.card.CardFactory;
import forge.game.card.CounterEnumType;
import forge.game.mana.Mana;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.PlayerOutcome;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.AbilitySub;
import forge.game.ability.AbilityFactory;
import forge.game.zone.ZoneType;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences;
import forge.model.FModel;
import forge.player.LobbyPlayerHuman;
import java.util.List;
import java.util.HashSet;
import java.util.Set;

/** Synthetic boards exercise projection/privacy; no full-game coverage is claimed. */
public final class NativeSnapshotRegressionTest {
    public static void main(String[] args) throws Exception {
        NativeProfile.create();
        try (NativeGuiBase gui = new NativeGuiBase(args[0])) {
            GuiBase.setInterface(gui.proxy());
            FModel.initialize(null, prefs -> {
                prefs.setPref(ForgePreferences.FPref.DECKGEN_CARDBASED, false);
                return null;
            });
            run();
            externalPermissions();
            effectRecipients();
        }
    }

    private static void effectRecipients() {
        Game game = new Match(new GameRules(GameType.Constructed), List.of(
                new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerHuman("A")),
                new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerHuman("B"))), "effect-recipients").createGame();
        Player a = game.getPlayers().get(0), b = game.getPlayers().get(1);
        game.setAge(GameStage.Play);
        game.setStartingPlayer(a);
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, a, false, 2);
        Card bear = card(game, a, "Grizzly Bears", ZoneType.Battlefield);
        Card faceDown = card(game, b, "Willbender", ZoneType.Battlefield);
        faceDown.turnFaceDown(true);
        card(game, a, "Willbender", ZoneType.Hand);
        Card myr = card(game, a, "Darksteel Myr", ZoneType.Battlefield);
        card(game, a, "Island", ZoneType.Battlefield);
        Card wrath = card(game, a, "Wrath of God", ZoneType.Stack);
        putEffect(game, a, wrath.getFirstSpellAbility());
        String faceDownId = NativeSnapshot.cardId(faceDown);
        for (int seat : List.of(-1, 0, 1)) {
            checkRecipients(game, seat, Set.of(faceDownId, NativeSnapshot.cardId(bear)));
        }
        var saved = NativeSnapshot.capture(game, "effects", -1, a);
        check(saved.equals(NativeSnapshot.capture(game, "effects", -1, a)) && bear.isInPlay()
                && a.getLife() == b.getLife(), "Publishing effects changed the game");
        assertAbsent(saved, "Willbender");
        b.getZone(ZoneType.Battlefield).remove(faceDown);
        b.getZone(ZoneType.Graveyard).add(faceDown);
        checkRecipients(game, -1, Set.of(NativeSnapshot.cardId(bear)));
        game.getStack().remove(game.getStack().peek());

        Card blast = card(game, b, "Steam Blast", ZoneType.Stack);
        putEffect(game, b, blast.getFirstSpellAbility());
        checkRecipients(game, -1, Set.of("player-0", "player-1", NativeSnapshot.cardId(bear), NativeSnapshot.cardId(myr)));
        game.getStack().remove(game.getStack().peek());
        for (Player caster : List.of(a, b)) {
            Card sizzle = card(game, caster, "Sizzle", ZoneType.Stack);
            putEffect(game, caster, sizzle.getFirstSpellAbility());
            checkRecipients(game, -1, Set.of(NativeSnapshot.playerId(game, caster == a ? b : a)));
            game.getStack().remove(game.getStack().peek());
        }
        Card bolt = card(game, a, "Lightning Bolt", ZoneType.Stack);
        SpellAbility targeted = bolt.getFirstSpellAbility();
        targeted.getTargets().add(b);
        putEffect(game, a, targeted);
        JsonObject targetedView = NativeSnapshot.capture(game, "effects", -1, a).getAsJsonArray("stack").get(0).getAsJsonObject();
        check(!targetedView.has("affected") && targetedView.getAsJsonArray("targets").size() == 1
                && targetedView.getAsJsonArray("targets").get(0).getAsJsonObject().get("id").getAsString().equals("player-1"),
                "Targeted damage was conflated with a defined recipient");
        game.getStack().remove(game.getStack().peek());
        Card draw = card(game, a, "Vision Skeins", ZoneType.Stack);
        putEffect(game, a, draw.getFirstSpellAbility());
        checkRecipients(game, -1, Set.of("player-0", "player-1"));
        draw.turnFaceDown(true);
        checkRecipients(game, -1, Set.of());
        game.getStack().remove(game.getStack().peek());
        Card conditional = card(game, b, "Wrath of the Skies", ZoneType.Stack);
        putEffect(game, b, conditional.getFirstSpellAbility());
        checkRecipients(game, -1, Set.of()); // energy and payment are decided on resolution.
        game.getStack().remove(game.getStack().peek());

        Card warden = card(game, b, "Soul Warden", ZoneType.Battlefield);
        var gain = warden.getTriggers().getFirst();
        putEffect(game, b, new forge.game.trigger.WrappedAbility(gain, gain.ensureAbility(), null));
        checkRecipients(game, -1, Set.of("player-1"));
        game.getStack().remove(game.getStack().peek());
        Card swiftspear = card(game, b, "Monastery Swiftspear", ZoneType.Battlefield);
        var trigger = swiftspear.getTriggers().getFirst();
        var prowess = new forge.game.trigger.WrappedAbility(trigger, trigger.getOverridingAbility(), null);
        putEffect(game, b, prowess);
        checkRecipients(game, -1, Set.of(NativeSnapshot.cardId(swiftspear)));
        game.getStack().remove(game.getStack().peek());
        check(NativeSnapshot.capture(game, "effects", -1, a).getAsJsonArray("stack").isEmpty(), "Effect survived departure");
        System.out.println("PASS native public effect recipients: mass destruction, both players, prowess, live objects and private/conditional scopes");
    }

    private static void putEffect(Game game, Player player, SpellAbility ability) {
        ability.setActivatingPlayer(player);
        game.getStack().add(ability);
    }

    private static void checkRecipients(Game game, int viewer, Set<String> expected) {
        JsonObject item = NativeSnapshot.capture(game, "effects", viewer, game.getPlayers().get(0))
                .getAsJsonArray("stack").get(0).getAsJsonObject();
        Set<String> received = new HashSet<>();
        if (item.has("affected")) for (var reference : item.getAsJsonArray("affected")) {
            received.add(reference.getAsJsonObject().get("id").getAsString());
        }
        check(received.equals(expected) && item.getAsJsonArray("targets").isEmpty(), "Wrong non-target recipients " + item);
    }

    static void run() {
        Game game = new Match(new GameRules(GameType.Constructed), List.of(
                new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerHuman("Snapshot A")),
                new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerHuman("Snapshot B"))), "snapshot-regression").createGame();
        game.setAge(GameStage.Play);
        Player owner = game.getPlayers().get(0);
        Player opponent = game.getPlayers().get(1);
        game.setStartingPlayer(opponent);
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, owner, false, 2);
        Card hand = card(game, owner, "Lightning Bolt", ZoneType.Hand);
        Card opponentHand = card(game, opponent, "Black Lotus", ZoneType.Hand);
        Card top = card(game, owner, "Ancestral Recall", ZoneType.Library);
        Card below = card(game, owner, "Time Walk", ZoneType.Library);
        Card otherLibrary = card(game, opponent, "Demonic Tutor", ZoneType.Library);
        card(game, opponent, "Force of Will", ZoneType.Sideboard);
        Card battlefield = card(game, owner, "Grizzly Bears", ZoneType.Battlefield);
        battlefield.setTapped(true);
        battlefield.setCounters(CounterEnumType.P1P1, 2);
        battlefield.setDamage(1);
        Card aura = card(game, owner, "Rancor", ZoneType.Battlefield);
        aura.attachToEntity(battlefield, null);
        owner.getManaPool().addMana(new Mana(MagicColor.GREEN, battlefield, null, owner));
        for (byte color : ManaAtom.MANATYPES) {
            if (color != ManaAtom.GREEN) owner.getManaPool().addMana(new Mana(color, battlefield, null, owner));
        }
        owner.getManaPool().addMana(new Mana((byte) ManaAtom.COLORLESS, battlefield, null, owner),
                new Mana((byte) ManaAtom.COLORLESS, battlefield, null, owner));
        owner.setCounters(CounterEnumType.ENERGY, 3);
        Card graveyard = card(game, opponent, "Shock", ZoneType.Graveyard);
        Card commander = card(game, owner, "Isamaru, Hound of Konda", ZoneType.Command);
        Card partner = card(game, owner, "Keleth, Sunmane Familiar", ZoneType.Command);
        owner.addCommander(commander);
        owner.addCommander(partner);
        owner.incCommanderCast(commander);
        owner.incCommanderCast(commander);
        Card faceDown = card(game, owner, "Willbender", ZoneType.Battlefield);
        faceDown.turnFaceDown(true);
        Card secretExile = card(game, opponent, "Phage the Untouchable", ZoneType.Exile);
        secretExile.turnFaceDown(true);
        Card allowedExile = card(game, owner, "Serra Angel", ZoneType.Exile);
        allowedExile.turnFaceDown(true);
        allowedExile.addMayLookFaceDownExile(owner);
        Card publicStack = card(game, owner, "Giant Growth", ZoneType.Stack);
        SpellAbility publicAbility = publicStack.getSpellAbilities().get(0);
        publicAbility.setActivatingPlayer(owner);
        publicAbility.getTargets().add(battlefield);
        AbilitySub sub = (AbilitySub) AbilityFactory.getAbility("DB$ Pump | ValidTgts$ Creature | NumAtt$ 1 | NumDef$ 1", publicStack);
        sub.getTargets().add(battlefield);
        publicAbility.setSubAbility(sub);
        publicAbility.setStackDescription("Giant Growth: target creature gets +3/+3.");
        game.getStack().add(publicAbility);
        // Add projection-only references after the native legality check.
        // These synthetic targets test redaction, not this spell's rules.
        publicAbility.getTargets().add(faceDown);
        publicAbility.getTargets().add(hand);
        sub.getTargets().add(opponent);
        Card hiddenStack = card(game, owner, "Exalted Angel", ZoneType.Stack);
        SpellAbility hiddenAbility = hiddenStack.getSpellAbilities().stream()
                .filter(SpellAbility::isCastFaceDown).findFirst().orElseThrow();
        hiddenAbility.setActivatingPlayer(owner);
        hiddenAbility.setStackDescription("Exalted Angel PRIVATE_PRINTING_MARKER");
        hiddenStack.turnFaceDown(true);
        game.getStack().add(hiddenAbility);

        Card counter = card(game, opponent, "Counterspell", ZoneType.Stack);
        SpellAbility counterAbility = counter.getSpellAbilities().get(0);
        counterAbility.setActivatingPlayer(opponent);
        counterAbility.getTargets().add(publicAbility);
        counterAbility.setStackDescription("Counterspell: counter target spell.");
        game.getStack().add(counterAbility);

        JsonObject own = NativeSnapshot.capture(game, "snapshot-regression", 0, opponent);
        JsonObject other = NativeSnapshot.capture(game, "snapshot-regression", 1, opponent);
        JsonObject spectator = NativeSnapshot.capture(game, "snapshot-regression", -1, opponent);
        check(own.get("priorityPlayerId").getAsString().equals("player-1"), "native priority override lost");
        check(own.get("activePlayerId").getAsString().equals("player-0"), "active player mapping lost");
        check(own.get("startingPlayerId").getAsString().equals("player-1"), "starting player mapping lost");
        check(zone(own, 0, "hand").getAsJsonArray("cards").size() == 1, "owner cannot see hand");
        check(zone(other, 0, "hand").getAsJsonArray("cards").isEmpty(), "opponent can see private hand IDs");
        check(zone(spectator, 0, "hand").get("count").getAsInt() == 1, "hidden hand count lost");
        check(zone(spectator, 1, "hand").getAsJsonArray("cards").isEmpty(), "spectator borrowed opponent view");
        for (JsonObject view : List.of(own, other, spectator)) {
            check(zone(view, 0, "library").getAsJsonArray("cards").isEmpty(), "unknown library exposed");
            check(zone(view, 0, "library").get("count").getAsInt() == 2, "library count lost");
            if (view == other) check(zone(view, 1, "sideboard").toString().contains("Force of Will"), "owner's sideboard missing");
            else assertAbsent(view, "Force of Will");
            assertAbsent(view, "Time Walk", "Demonic Tutor", "Phage the Untouchable", "Exalted Angel", "PRIVATE_PRINTING_MARKER");
            check(view.getAsJsonArray("stack").size() == 3, "stack objects omitted");
            JsonArray stack = view.getAsJsonArray("stack");
            JsonObject first = stack.get(0).getAsJsonObject();
            JsonObject last = stack.get(2).getAsJsonObject();
            check(first.getAsJsonObject("identity").get("name").getAsString().equals("Counterspell"), "native stack must be top-first");
            check(first.getAsJsonArray("targets").get(0).getAsJsonObject().get("id").equals(last.get("id")), "counterspell lost the exact stack target");
            JsonArray targets = last.getAsJsonArray("targets");
            check(targets.size() == (view == own ? 4 : 3), "stack targets omit public objects or expose private hand IDs");
            check(targets.get(targets.size() - 1).getAsJsonObject().get("id").getAsString().equals("player-1"), "native sub-instance player target lost");
            check(view.toString().contains("Face-down spell"), "face-down stack text not anonymized");
            for (var element : view.getAsJsonArray("stack")) {
                JsonObject entry = element.getAsJsonObject();
                if (entry.get("text").getAsString().equals("Face-down spell")) {
                    check(entry.getAsJsonObject("identity").isEmpty(), "anonymous stack identity contains a printing name");
                }
            }
            check(view.toString().contains("Giant Growth"), "public spell omitted");
            check(findCard(view, graveyard).has("identity"), "public graveyard omitted");
        }
        assertAbsent(other, "Lightning Bolt", "Willbender", "Serra Angel", NativeSnapshot.cardId(hand));
        assertAbsent(spectator, "Lightning Bolt", "Black Lotus", "Willbender", "Serra Angel", NativeSnapshot.cardId(hand), NativeSnapshot.cardId(opponentHand));
        check(findCard(own, faceDown).getAsJsonObject("identity").get("name").getAsString().equals("Willbender"), "controller lost face-down lookup");
        check(findCard(other, faceDown).getAsJsonObject("identity").isEmpty(), "face-down printing leaked to opponent");
        check(findCard(spectator, faceDown).getAsJsonObject("identity").isEmpty(), "face-down printing leaked to spectator");
        check(findCard(spectator, faceDown).get("visibility").getAsString().equals("visible"), "anonymous battlefield object is not actionable");
        check(findCard(spectator, faceDown).get("power").getAsString().equals("2"), "face-down public power lost");
        check(!findCard(own, secretExile).has("identity") && !findCard(other, secretExile).has("identity"), "exile ownership granted an illegal lookup");
        check(findCard(own, allowedExile).has("identity") && !findCard(other, allowedExile).has("identity"), "explicit face-down exile visibility lost");
        check(findCard(spectator, battlefield).get("tapped").getAsBoolean(), "public tapped state lost");
        check(findCard(spectator, battlefield).get("damage").getAsInt() == 1, "public marked damage lost");
        check(findCard(spectator, battlefield).getAsJsonObject("counters").size() == 1, "public counters lost");
        check(findCard(spectator, aura).get("attachedTo").getAsString().equals(NativeSnapshot.cardId(battlefield)), "attachment relation lost");
        check(spectator.getAsJsonArray("players").get(0).getAsJsonObject().getAsJsonObject("manaPool").get("G").getAsInt() == 1, "public mana pool lost");
        for (JsonObject snapshot : List.of(own, other, spectator)) {
            var mana = snapshot.getAsJsonArray("players").get(0).getAsJsonObject().getAsJsonObject("manaPool");
            check(mana.size() == 6 && mana.get("C").getAsInt() == 3, "Colorless mana missing or conflated with generic mana: " + mana);
        }
        owner.getManaPool().clearPool(false);
        check(NativeSnapshot.capture(game, "snapshot-regression", -1, opponent).getAsJsonArray("players")
                .get(0).getAsJsonObject().getAsJsonObject("manaPool").isEmpty(), "Spent mana remained visible");

        // The native permission oracle authorizes the owner without granting spectators access.
        top.addMayLookAt(100L, List.of(owner));
        below.addMayLookAt(101L, List.of(owner));
        JsonObject withLook = NativeSnapshot.capture(game, "snapshot-regression", 0, opponent);
        JsonArray topCards = zone(withLook, 0, "library").getAsJsonArray("cards");
        check(topCards.size() == 1 && topCards.get(0).getAsJsonObject().get("id").getAsString().equals(NativeSnapshot.cardId(top)), "library top visibility/order is wrong");
        assertAbsent(withLook, "Time Walk");
        check(zone(NativeSnapshot.capture(game, "snapshot-regression", -1, opponent), 0, "library").getAsJsonArray("cards").isEmpty(), "private top look leaked to spectator");
        top.removeMayLookAt(100L);
        check(zone(NativeSnapshot.capture(game, "snapshot-regression", 0, opponent), 0, "library").getAsJsonArray("cards").isEmpty(), "revoked top-card permission persisted");

        String captured = spectator.toString();
        JsonArray commanderViews = spectator.getAsJsonArray("players").get(0).getAsJsonObject().getAsJsonArray("commanders");
        check(commanderViews.size() == 2, "multiple commander designations lost");
        JsonObject firstCommander = commanderViews.get(0).getAsJsonObject();
        check(firstCommander.get("casts").getAsInt() == 2 && firstCommander.get("tax").getAsInt() == 4,
                "commander cast history/surcharge lost");
        check(firstCommander.get("objectId").getAsString().equals(NativeSnapshot.cardId(commander))
                && firstCommander.get("zone").getAsString().equals("command"), "public commander link lost");
        check(commanderViews.get(1).getAsJsonObject().get("casts").getAsInt() == 0, "partners share a cast counter");
        owner.getZone(ZoneType.Command).remove(commander);
        owner.getZone(ZoneType.Hand).add(commander);
        JsonObject privateCommander = NativeSnapshot.capture(game, "snapshot-regression", -1, opponent)
                .getAsJsonArray("players").get(0).getAsJsonObject().getAsJsonArray("commanders").get(0).getAsJsonObject();
        check(!privateCommander.has("objectId") && privateCommander.get("zone").getAsString().equals("hidden"),
                "commander summary leaked a hidden hand link");
        JsonObject ownCommander = NativeSnapshot.capture(game, "snapshot-regression", 0, opponent)
                .getAsJsonArray("players").get(0).getAsJsonObject().getAsJsonArray("commanders").get(0).getAsJsonObject();
        check(ownCommander.get("zone").getAsString().equals("hand"), "owner lost visible commander location");
        owner.getZone(ZoneType.Hand).remove(commander);
        owner.getZone(ZoneType.Library).add(commander);
        commander.addMayLookAt(102L, List.of(owner));
        ownCommander = NativeSnapshot.capture(game, "snapshot-regression", 0, opponent)
                .getAsJsonArray("players").get(0).getAsJsonObject().getAsJsonArray("commanders").get(0).getAsJsonObject();
        check(!ownCommander.has("objectId"), "commander summary exposed a non-top library card");
        battlefield.setTapped(false);
        card(game, owner, "Mountain", ZoneType.Hand);
        check(captured.equals(spectator.toString()), "published JSON retains live Forge state");
        check(!captured.equals(NativeSnapshot.capture(game, "snapshot-regression", -1, opponent).toString()), "new stable boundary did not update public state");
        checkCopyAndSickness(game, owner, battlefield, counterAbility);
        owner.getStats().setOutcome(PlayerOutcome.concede());
        opponent.getStats().setOutcome(PlayerOutcome.win());
        game.setGameOver(GameEndReason.AllOpponentsLost);
        JsonObject terminal = NativeSnapshot.capture(game, "snapshot-regression", -1, opponent);
        check(terminal.get("gameOver").getAsBoolean() && terminal.get("winnerId").getAsString().equals("player-1"), "terminal winner lost");
        check(terminal.getAsJsonArray("players").get(0).getAsJsonObject().get("status").getAsString().equals("conceded"), "concession status lost");
        assertAbsent(terminal, "Lightning Bolt", "Black Lotus", "Force of Will", NativeSnapshot.cardId(otherLibrary));
        System.out.println("NATIVE_SNAPSHOT_REGRESSION_PASS: owner/opponent/spectator privacy, native look permissions, face-down stack, public state, detached publication, terminal outcome");
    }

    private static void checkCopyAndSickness(Game game, Player owner, Card original, SpellAbility targetSpell) {
        Card clone = card(game, owner, "Clone", ZoneType.Battlefield);
        SpellAbility cause = AbilityFactory.getAbility("DB$ Clone | Defined$ Self", clone);
        long timestamp = game.getNextTimestamp();
        clone.addCloneState(CardFactory.getCloneStates(original, clone, cause), timestamp);
        original.setSickness(true);
        Card hasty = card(game, owner, "Raging Goblin", ZoneType.Battlefield);
        hasty.setSickness(true);
        Card token = card(game, owner, "Grizzly Bears", ZoneType.Battlefield);
        token.setGamePieceType(GamePieceType.TOKEN);
        Card tokenCopy = card(game, owner, "Grizzly Bears", ZoneType.Battlefield);
        tokenCopy.setGamePieceType(GamePieceType.TOKEN);
        tokenCopy.setCopiedPermanent(original);
        SpellAbility spellCopy = CardFactory.copySpellAbilityAndPossiblyHost(cause, targetSpell, owner);
        game.getStackZone().add(spellCopy.getHostCard());
        game.getStack().add(spellCopy);

        JsonObject state = NativeSnapshot.capture(game, "snapshot-regression", -1, owner);
        check(findCard(state, clone).get("copy").getAsBoolean(), "Clone lost its copy marker");
        check(findCard(state, tokenCopy).get("copy").getAsBoolean(), "token copy lost its copy marker");
        check(!findCard(state, token).has("copy") && !findCard(state, original).has("copy"), "ordinary token or original labeled copy");
        check(findCard(state, original).get("summoningSick").getAsBoolean(), "new creature missing sickness marker");
        check(!findCard(state, hasty).get("summoningSick").getAsBoolean(), "haste marked sick");
        var stack = state.getAsJsonArray("stack");
        check(stack.get(0).getAsJsonObject().get("copy").getAsBoolean() && !stack.get(1).getAsJsonObject().has("copy"),
                "copied spell and original not distinguished");
        clone.removeCloneState(timestamp);
        original.setSickness(false);
        state = NativeSnapshot.capture(game, "snapshot-regression", -1, owner);
        check(!findCard(state, clone).has("copy") && !findCard(state, original).get("summoningSick").getAsBoolean(),
                "expired copy or sickness marker persisted");
    }

    private static void externalPermissions() {
        Game game = new Match(new GameRules(GameType.Constructed), List.of(
                new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerHuman("Actor")),
                new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerHuman("Opponent"))), "permissions").createGame();
        Player actor = game.getPlayers().get(0), opponent = game.getPlayers().get(1);
        game.setAge(GameStage.Play);
        game.getPhaseHandler().devModeSet(PhaseType.UPKEEP, opponent, false, 4);
        List<Card> graveSpells = List.of("Deep Analysis", "Raven's Crime", "Radical Idea",
                "Uro, Titan of Nature's Wrath", "Malevolent Hermit", "Raffine's Guidance",
                "Detective's Phoenix", "Brokkos, Apex of Forever", "Tenacious Underdog").stream()
                .map(name -> card(game, actor, name, ZoneType.Graveyard)).toList();
        Card unearth = card(game, actor, "Hellspark Elemental", ZoneType.Graveyard);
        Card automatic = card(game, actor, "Bloodghast", ZoneType.Graveyard);
        Card island = card(game, actor, "Island", ZoneType.Graveyard);
        Card crucible = card(game, actor, "Crucible of Worlds", ZoneType.Battlefield);
        Card ordinary = card(game, actor, "Grizzly Bears", ZoneType.Exile);
        Card foretold = card(game, actor, "Saw It Coming", ZoneType.Exile);
        foretold.turnFaceDown(true);
        foretold.addMayLookFaceDownExile(actor);
        foretold.setForetold(true);
        foretold.setTurnInZone(4);
        Card plotted = card(game, actor, "Slickshot Show-Off", ZoneType.Exile);
        plotted.setPlotted(true);
        plotted.setTurnInZone(4);
        game.getAction().checkStaticAbilities();
        JsonObject own = NativeSnapshot.capture(game, "permissions", 0, opponent);
        for (Card spell : graveSpells) expectRoute(own, spell, "cast");
        expectRoute(own, unearth, "activateAbility");
        expectRoute(own, island, "playLand");
        expectRoute(own, plotted, "cast");
        expectRoute(own, foretold, "cast");
        JsonObject face = external(own, foretold);
        check("Instant".equals(face.get("typeLine").getAsString()) && face.get("oracle").getAsString().contains("Counter target spell")
                && "{1}{U}{U}".equals(face.get("manaCost").getAsString())
                && findCard(own, foretold).get("isFaceDown").getAsBoolean(), "foretold face or zone flag lost");
        check(external(own, automatic) == null && external(own, ordinary) == null,
                "an automatic trigger or ordinary exiled card created a permission");
        check(!NativeSnapshot.capture(game, "permissions", 1, opponent).has("externalPlayables"),
                "opponent received another player's external permissions");
        check(!NativeSnapshot.capture(game, "permissions", -1, opponent).has("externalPlayables"),
                "spectator received private permissions");
        check(!NativeSnapshot.capture(game, "permissions", 1, opponent).toString().contains("Saw It Coming"),
                "face-down foretold identity exposed to the opponent");
        Card second = card(game, actor, "Ramunap Excavator", ZoneType.Battlefield);
        game.getAction().checkStaticAbilities();
        String firstId = external(own, island).get("id").getAsString();
        game.getAction().moveToGraveyard(crucible, null);
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, opponent);
        check(firstId.equals(external(own, island).get("id").getAsString()), "loss of one grant changed identity");
        game.getAction().moveToGraveyard(second, null);
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, opponent);
        check(external(own, island) == null && findCard(own, island) != null,
                "loss of final grant must remove the route and preserve the graveyard card");
        // A real spell script remembers objects and installs a continuous permission in Command.
        Card impulse = card(game, actor, "Act on Impulse", ZoneType.Stack);
        card(game, actor, "Forest", ZoneType.Library);
        card(game, actor, "Shock", ZoneType.Library);
        card(game, actor, "Island", ZoneType.Library);
        SpellAbility exileThree = impulse.getFirstSpellAbility();
        exileThree.setActivatingPlayer(actor);
        forge.game.ability.AbilityUtils.resolve(exileThree);
        List<Card> three = actor.getCardsIn(ZoneType.Exile).stream().filter(c -> !List.of(ordinary, plotted, foretold).contains(c)).toList();
        check(three.size() == 3, "Act on Impulse did not exile three cards");
        own = NativeSnapshot.capture(game, "permissions", 0, opponent);
        for (Card c : three) expectRoute(own, c, c.isLand() ? "playLand" : "cast");
        game.getEndOfTurn().executeUntil();
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, opponent);
        for (Card c : three) check(external(own, c) == null && c.isInZone(ZoneType.Exile), "expired grant affected zone or persisted");

        Card modal = card(game, actor, "Sea Gate Restoration", ZoneType.Exile);
        modal.setPlotted(true);
        own = NativeSnapshot.capture(game, "permissions", 0, actor);
        expectRoute(own, modal, "cast");
        check(external(own, modal).getAsJsonArray("operations").size() == 1, "plot granted the reverse land face");
        modal.setPlotted(false);
        Card host = card(game, actor, "Hostage Taker", ZoneType.Battlefield);
        host.addRemembered(modal);
        host.addStaticAbility(host.getSVar("STPlay"));
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, actor);
        expectRoute(own, modal, "cast");
        check(external(own, modal).getAsJsonArray("operations").size() == 1, "cast-only grant exposed land route");
        host.addStaticAbility(impulse.getSVar("Play"));
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, actor);
        expectRoute(own, modal, "playLand");
        expectRoute(own, modal, "cast");
        Card unavailable = card(game, actor, "Ancestral Vision", ZoneType.Graveyard);
        unavailable.addIntrinsicKeyword("Flashback");
        check(external(NativeSnapshot.capture(game, "permissions", 0, actor), unavailable) == null,
                "bare flashback granted a no-cost card a cast route");

        Card ordinaryAdventure = card(game, actor, "Bonecrusher Giant", ZoneType.Exile);
        Card onStack = card(game, actor, "Bonecrusher Giant", ZoneType.Stack);
        onStack.setState(forge.card.CardStateName.Secondary, true);
        SpellAbility stomp = onStack.getFirstSpellAbility();
        stomp.setActivatingPlayer(actor);
        var resolution = forge.game.ability.AbilityKey.newMap();
        resolution.put(forge.game.ability.AbilityKey.StackSa, stomp);
        resolution.put(forge.game.ability.AbilityKey.Fizzle, false);
        game.getAction().moveToGraveyard(onStack, null, resolution);
        game.getAction().checkStaticAbilities();
        Card onAdventure = game.getCardState(onStack);
        check(onAdventure.isInZone(ZoneType.Exile) && onAdventure.isOnAdventure(), "Stomp did not resolve to Adventure exile");
        own = NativeSnapshot.capture(game, "permissions", 0, actor);
        expectRoute(own, onAdventure, "cast");
        check(external(own, ordinaryAdventure) == null, "ordinary exiled Adventure acquired a cast permission");
        Card top = card(game, actor, "Island", ZoneType.Library);
        Card unknown = card(game, actor, "Demonic Tutor", ZoneType.Library);
        card(game, actor, "Courser of Kruphix", ZoneType.Battlefield);
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, opponent);
        expectRoute(own, top, "playLand");
        check(external(own, unknown) == null, "non-top library card got a permission");

        // One physical Hellspark can be unearthed or cast with Lurrus.
        Card lurrus = card(game, actor, "Lurrus of the Dream-Den", ZoneType.Battlefield);
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, actor, false, 5);
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, actor);
        expectRoute(own, unearth, "activateAbility");
        expectRoute(own, unearth, "cast");
        check(own.getAsJsonArray("externalPlayables").asList().stream().filter(value ->
                value.getAsJsonObject().get("objectId").getAsString().equals(NativeSnapshot.cardId(unearth))).count() == 1,
                "two native routes created duplicate entries");
        game.getAction().moveToGraveyard(lurrus, null);
        game.getAction().checkStaticAbilities();
        own = NativeSnapshot.capture(game, "permissions", 0, actor);
        check(external(own, unearth).getAsJsonArray("operations").size() == 1, "removed route survived its grant");
        expectRoute(own, unearth, "activateAbility");

        Card first = card(game, actor, "Emeritus of Ideation", ZoneType.Battlefield);
        Card twin = card(game, actor, "Emeritus of Ideation", ZoneType.Battlefield);
        prepare(game, actor, first);
        prepare(game, actor, twin);
        Card recall = first.getPreparedSpell(), twinRecall = twin.getPreparedSpell();
        own = NativeSnapshot.capture(game, "permissions", 0, opponent);
        check(!external(own, recall).get("id").equals(external(own, twinRecall).get("id"))
                && external(own, recall).get("preparedSourceId").getAsString().equals(NativeSnapshot.cardId(first))
                && external(own, twinRecall).get("preparedSourceId").getAsString().equals(NativeSnapshot.cardId(twin)),
                "two prepared spells do not map back to their respective sources");
        first.addTempController(opponent, game.getNextTimestamp());
        game.getAction().checkStaticAbilities();
        check(external(NativeSnapshot.capture(game, "permissions", 0, opponent), recall) == null,
                "former controller kept a prepared permission");
        expectRoute(NativeSnapshot.capture(game, "permissions", 1, opponent), recall, "cast");
        first.setPrepared(null);
        prepare(game, opponent, first);
        check(!NativeSnapshot.cardId(recall).equals(NativeSnapshot.cardId(first.getPreparedSpell())), "new prepared copy reused old object");
        game.getAction().moveToGraveyard(twin, null);
        check(external(NativeSnapshot.capture(game, "permissions", 0, opponent), twinRecall) == null,
                "prepared permission survived its source leaving");
        System.out.println("PASS native external spell, land, activation, permission expiry, prepared identity and privacy");
    }

    private static void prepare(Game game, Player actor, Card creature) {
        SpellAbility prepare = AbilityFactory.getAbility("DB$ AlterAttribute | Defined$ Self | Attributes$ Prepared", creature);
        prepare.setActivatingPlayer(actor);
        forge.game.ability.AbilityUtils.resolve(prepare);
        game.getAction().checkStaticAbilities();
    }

    private static JsonObject external(JsonObject snapshot, Card card) {
        if (snapshot.has("externalPlayables")) {
            for (var value : snapshot.getAsJsonArray("externalPlayables")) {
                var entry = value.getAsJsonObject();
                if (entry.get("objectId").getAsString().equals(NativeSnapshot.cardId(card))) return entry;
            }
        }
        return null;
    }

    private static void expectRoute(JsonObject snapshot, Card card, String route) {
        JsonObject entry = external(snapshot, card);
        check(entry != null && entry.getAsJsonArray("operations").asList().stream()
                .anyMatch(value -> route.equals(value.getAsString())), "missing " + route + " for " + card.getName());
    }

    private static Card card(Game game, Player owner, String name, ZoneType zone) {
        Card card = CardFactory.getCard(FModel.getMagicDb().getCommonCards().getCard(name), owner, game);
        if (zone == ZoneType.Stack) game.getStackZone().add(card);
        else owner.getZone(zone).add(card);
        return card;
    }

    private static JsonObject zone(JsonObject view, int player, String zone) {
        for (var element : view.getAsJsonArray("zones")) {
            JsonObject candidate = element.getAsJsonObject();
            if (candidate.get("ownerId").getAsString().equals("player-" + player)
                    && candidate.get("zone").getAsString().equals(zone)) return candidate;
        }
        throw new AssertionError("Missing zone " + zone);
    }

    private static JsonObject findCard(JsonObject view, Card card) {
        for (var zone : view.getAsJsonArray("zones")) {
            for (var element : zone.getAsJsonObject().getAsJsonArray("cards")) {
                JsonObject candidate = element.getAsJsonObject();
                if (candidate.get("id").getAsString().equals(NativeSnapshot.cardId(card))) return candidate;
            }
        }
        throw new AssertionError("Missing public card " + card.getId());
    }

    private static void assertAbsent(JsonObject value, String... secrets) {
        String raw = value.toString();
        for (String secret : secrets) {
            String needle = secret.startsWith("card-") ? "\"" + secret + "\"" : secret;
            check(!raw.contains(needle), "Private data leaked: " + secret);
        }
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
