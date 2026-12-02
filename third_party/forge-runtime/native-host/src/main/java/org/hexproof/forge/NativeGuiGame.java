// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import com.google.gson.*;
import forge.game.*;
import forge.card.mana.ManaAtom;
import forge.card.MagicColor;
import forge.game.card.*;
import forge.game.combat.*;
import forge.game.player.*;
import forge.game.spellability.SpellAbilityView;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.input.*;
import forge.gui.interfaces.IGuiGame;
import forge.player.*;
import forge.util.FSerializableFunction;
import forge.util.Localizer;
import java.lang.reflect.*;
import java.util.*;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import static org.hexproof.forge.NativeSession.*;

/** Converts native human GUI requests into bounded remote decisions. */
final class NativeGuiGame implements InvocationHandler {
    private static final Set<String> TARGET_ZONE_HEADINGS = Set.of(
            "--CARDS ON BATTLEFIELD:--", "--CARDS IN EXILE:--", "--CARDS IN GRAVEYARD:--",
            "--CARDS IN LIBRARY:--", "--CARDS IN STACK:--", "--CARDS IN ANTE:--");
    final PlayerControllerHuman human;
    private final NativeSession session;
    private final IGuiGame proxy;
    private String message = "", okLabel = "OK", cancelLabel = "Cancel";
    private CardView messageCard;
    private Input messageInput;
    private boolean okEnabled, cancelEnabled, scheduled;
    private volatile boolean priorityUndoPending;
    private record CardSelectionBounds(Set<Integer> ids, int min, int max) { }
    private volatile CardSelectionBounds cardSelectionBounds;
    private InputChooseStartingHand startingHandInput;
    private int startingHandIndex, startingHandCount;
    private static final Set<String> PRESENTATION = Set.of("setCurrentPlayer", "setSelectables", "clearSelectables", "setWeaklySelectable", "clearWeaklySelectable", "setHighlighted", "setCard", "updateSingleCard", "updateCards", "updateRevealedCards", "updateStack", "updatePhase", "updateTurn", "updateZones", "hideZones", "refreshCardDetails", "refreshField", "updateManaPool", "updateLives", "updateShards", "updateDependencies", "showManaPool", "hideManaPool", "showCombat", "setPanelSelection", "updateAutoPassPrompt", "refreshYieldUi", "notifyStackAddition", "notifyStackRemoval", "handleLandPlayed", "handleGameEvent", "alertUser", "flashIncorrectAction", "enableOverlay", "disableOverlay", "updatePlayerControl", "awaitNextInput", "cancelAwaitNextInput", "showWaitingTimer", "restoreOldZones", "openView", "afterGameEnd", "finishGame", "setPlayerAvatar", "setGameView", "setOriginalGameController", "setGameController", "setSpectator", "applyYieldUpdate");

    NativeGuiGame(NativeSession session, PlayerControllerHuman human) {
        this.session = session; this.human = human;
        proxy = (IGuiGame) Proxy.newProxyInstance(IGuiGame.class.getClassLoader(), new Class<?>[]{IGuiGame.class}, this);
    }
    IGuiGame proxy() { return proxy; }
    private Player owner() { return human.getPlayer(); }
    @Override public Object invoke(Object p, Method m, Object[] a) throws Throwable {
        try (var scope = session.context.enter()) { return invokeScoped(p, m, a); }
    }
    private Object invokeScoped(Object p, Method m, Object[] a) throws Throwable {
        if (m.isDefault()) return InvocationHandler.invokeDefault(p, m, a);
        return switch (m.getName()) {
            case "toString" -> "HexproofNativeGuiGame-" + session.index(owner());
            case "getGameView" -> session.game.getView();
            case "isNetGame", "isGamePaused", "isSelecting", "isUiSetToSkipPhase" -> false;
            case "tempShowZones" -> a[1];
            case "openZones" -> new PlayerZoneUpdates();
            case "setSelection" -> {
                var selection = (forge.gamemodes.match.Selection) a[0];
                Set<Integer> ids = new HashSet<>();
                for (CardView card : selection.cards()) ids.add(card.getId());
                cardSelectionBounds = new CardSelectionBounds(Set.copyOf(ids), selection.min(), selection.max());
                yield null;
            }
            case "showPromptMessage" -> {
                message = (String) a[1];
                messageCard = (CardView) a[2];
                messageInput = human.getInputProxy().getInput();
                scheduleInput(); yield null;
            }
            case "updateButtons" -> {
                okLabel = (String) a[1]; cancelLabel = (String) a[2];
                okEnabled = (Boolean) a[3]; cancelEnabled = (Boolean) a[4];
                yield null;
            }
            case "getAbilityToPlay" -> {
                @SuppressWarnings("unchecked") List<SpellAbilityView> abilities = (List<SpellAbilityView>) a[1];
                if (human.getInputProxy().getInput() instanceof InputPassPriority
                        && human instanceof NativeDecisionController controller) {
                    abilities = abilities.stream().filter(view -> {
                        var ability = controller.abilityFor(view);
                        return ability == null || NativePriority.hasPossibleTargets(ability);
                    }).toList();
                }
                // Match the native desktop's public click behavior. A lone
                // ability already represents the action the player selected.
                Object result;
                if (abilities.isEmpty()) result = null;
                else if (abilities.size() == 1 && a[2] == null) result = abilities.get(0);
                else if (abilities.size() == 1 && !abilities.get(0).promptIfOnlyPossibleAbility()) {
                    result = abilities.get(0).canPlay() ? abilities.get(0) : null;
                } else {
                    var entries = new ArrayList<NativeManaChoices.Entry<NativeManaChoices.Activation>>();
                    Card source = null;
                    boolean hasMana = false, hasOther = false;
                    if (human instanceof NativeDecisionController controller) for (var view : abilities) {
                        if (!view.canPlay()) continue;
                        SpellAbility ability = controller.abilityFor(view);
                        if (ability == null || (source != null && source != ability.getHostCard())) {
                            entries.clear();
                            break;
                        }
                        source = ability.getHostCard();
                        if (ability.isManaAbility()) hasMana = true; else hasOther = true;
                        entries.addAll(NativeManaChoices.activationOptions(ability));
                    }
                    if (source != null && hasOther && !hasMana && !entries.isEmpty() && mayExpose(source)) {
                        var legal = abilities.stream().filter(SpellAbilityView::canPlay).toList();
                        List<?> selected = choose("Choose an ability", 0, 1, legal, null, List.of(), cardId(source));
                        result = selected.isEmpty() ? null : selected.get(0);
                    } else if (entries.isEmpty() || !hasMana) result = chooseOne("Choose an ability", abilities, true, null);
                    else {
                        var choice = NativeManaChoices.choose(session, owner(), source,
                                hasOther ? "Choose an ability" : "Choose a mana ability", entries, true);
                        var controller = (NativeDecisionController) human;
                        controller.queueManaChoice(choice);
                        result = choice == null ? null : choice.ability().getView();
                    }
                }
                if (result == null) scheduleInput();
                yield result;
            }
            case "one", "oneOrNone" -> chooseOne((String) a[0], (List<?>) a[1], m.getName().equals("oneOrNone"), a.length > 2 ? a[2] : null);
            case "getChoices" -> choose((String) a[0], (Integer) a[1], (Integer) a[2], (List<?>) a[3], a[5]);
            case "many" -> {
                List<?> choices = (List<?>) a[4];
                int min = (Integer) a[2], max = (Integer) a[3];
                List<?> destination = (List<?>) a[5];
                if (max == 1) yield choose((String) a[0], min, max, choices, null);
                // Match AbstractGuiGame's native many -> dual-list conversion.
                // Negative bounds mean any number; getChoices(-1,-1) instead reveals.
                int remainingMin = max >= 0 ? choices.size() - max : -1;
                int remainingMax = min >= 0 ? choices.size() - min : -1;
                boolean simultaneousEntry = human instanceof NativeDecisionController controller && controller.selectingBattlefieldBatch();
                yield NativeOrdering.order(session, owner(), (String) a[0], remainingMin, remainingMax,
                        choices, destination, List.of(), !simultaneousEntry).ordered();
            }
            case "getInteger" -> number((String) a[0], (Integer) a[1], (Integer) a[2]);
            case "showConfirmDialog" -> bool((String) a[0], (String) a[2], (String) a[3]);
            case "confirm" -> bool((String) a[1], ((List<?>) a[3]).get(0).toString(), ((List<?>) a[3]).get(1).toString(), (CardView) a[0]);
            case "showOptionDialog" -> option((String) a[0], (List<?>) a[3]);
            case "chooseSingleEntityForEffect" -> {
                List<?> choices = (List<?>) a[1];
                DelayedReveal delayed = (DelayedReveal) a[2];
                if (delayed != null) {
                    List<CardView> shown = choices.stream().allMatch(CardView.class::isInstance)
                            ? NativeLibrarySearch.visibleChoices(delayed, choices) : delayed.getCards();
                    List<?> chosen = choose((String) a[0], (Boolean) a[3] ? 0 : 1, 1, choices, null, shown);
                    yield chosen.isEmpty() ? null : chosen.get(0);
                }
                yield chooseOne((String) a[0], choices, (Boolean) a[3], null);
            }
            case "chooseEntitiesForEffect" -> {
                List<?> choices = (List<?>) a[1];
                DelayedReveal delayed = (DelayedReveal) a[4];
                boolean cardChoice = choices.stream().allMatch(CardView.class::isInstance);
                List<CardView> shown = delayed == null ? List.of() : cardChoice
                        ? NativeLibrarySearch.visibleChoices(delayed, choices) : delayed.getCards();
                int min = (Integer) a[2], max = (Integer) a[3];
                // The physical cards enter together. Their resulting triggers
                // and replacement effects remain separate native decisions.
                boolean simultaneousEntry = cardChoice && human instanceof NativeDecisionController controller
                        && controller.selectingBattlefieldBatch();
                yield NativeOrdering.order(session, owner(), (String) a[0], choices.size() - max,
                        choices.size() - min, choices, null, shown, !simultaneousEntry).ordered();
            }
            case "reveal" -> { reveal((String) a[0], (List<?>) a[1], requiresRevealConfirmation()); yield null; }
            case "message" -> { session.notice(owner(), (String) a[0]); yield null; }
            case "order" -> NativeOrdering.order(session, owner(), (String) a[0], (Integer) a[2], (Integer) a[3], (List<?>) a[4], (List<?>) a[5]);
            case "insertInList" -> NativeOrdering.insertInList(session, owner(), (String) a[0], a[1], (List<?>) a[2]);
            case "assignCombatDamage" -> {
                @SuppressWarnings("unchecked") List<CardView> blockers = (List<CardView>) a[1];
                yield assignCombatDamage((CardView) a[0], blockers, (Integer) a[2], (GameEntityView) a[3], (Boolean) a[4], (Boolean) a[5]);
            }
            case "assignGenericAmount" -> {
                @SuppressWarnings("unchecked") Map<Object, Integer> targets = (Map<Object, Integer>) a[1];
                yield assignGenericAmount(targets, (Integer) a[2], (Boolean) a[3], (String) a[4]);
            }
            case "showErrorDialog" -> throw new IllegalStateException("Forge reported an error dialog");
            default -> {
                if (PRESENTATION.contains(m.getName())) yield null;
                throw new UnsupportedOperationException("Unsupported native GUI callback: " + m.getName());
            }
        };
    }
    private void scheduleInput() {
        if (scheduled) return;
        scheduled = true;
        session.later(() -> { scheduled = false; renderInput(); });
    }
    private JsonObject input(String type, String title) {
        JsonObject result = object("type", type);
        JsonObject presentation = object("title", title);
        presentation.addProperty("description", message);
        result.add("presentation", presentation);
        return result;
    }
    private JsonObject callbackInput(String type, String title) {
        // Modal callbacks supply their own heading. The queued input's last
        // message can describe an earlier spell, target or payment entirely.
        JsonObject result = input(type, title);
        result.getAsJsonObject("presentation").addProperty("description", "");
        return result;
    }
    private void renderInput() {
        Input current = human.getInputProxy().getInput();
        if (priorityUndoPending) return;
        if (current == null || current instanceof InputLockUI || session.game.isGameOver()) return;
        if (current instanceof InputSyncronizedBase waiting && !waiting.isAwaitingInput()) return;
        if (current instanceof InputPayMana paying && paying.isPaymentActionPending()) return;
        if (current instanceof InputConfirmMulligan mulligan && mulligan.isCardSelectionPending()) return;
        JsonObject input;
        Function<JsonObject, Runnable> prepare;
        if (current instanceof InputChooseStartingHand startingHand) {
            if (startingHandInput != startingHand) {
                startingHandInput = startingHand;
                startingHandIndex = 0;
                startingHandCount = 1 + (int) owner().getExtraZones().stream()
                        .filter(zone -> zone.getZoneType() == ZoneType.ExtraHand).count();
            }
            input = input("chooseBoolean", "Starting hand " + (startingHandIndex + 1) + " of " + startingHandCount);
            input.getAsJsonObject("presentation").addProperty("description",
                    "Review the cards in your hand. Keep this hand or view the next starting hand.");
            input.addProperty("confirmLabel", "View next hand");
            input.addProperty("denyLabel", "Keep this hand");
            prepare = raw -> {
                requireType(raw, "decision");
                boolean next = raw.get("value").getAsBoolean();
                return () -> {
                    // Native OK rotates the complete hand; native Cancel accepts
                    // it. BackupPlanService owns disposal of the unused hands.
                    button(next);
                    if (next) startingHandIndex = (startingHandIndex + 1) % startingHandCount;
                };
            };
        } else if (current instanceof InputConfirmMulligan) {
            input = input("mulligan", "Opening hand");
            input.addProperty("mulliganCount", owner().getStats().getMulliganCount());
            Map<String, Card> actions = new LinkedHashMap<>();
            JsonArray options = new JsonArray();
            for (Card card : owner().getCardsIn(ZoneType.Hand)) {
                if (!card.getName().equals("Serum Powder")) continue;
                String id = "card:" + card.getId();
                JsonObject action = object("id", id);
                action.addProperty("type", "activateAbility");
                action.addProperty("cardId", cardId(card));
                action.addProperty("label", "Serum Powder — Exile hand and redraw");
                options.add(action); actions.put(id, card);
            }
            if (!options.isEmpty()) input.add("actions", options);
            prepare = raw -> {
                if (text(raw, "type", "").equals("act")) {
                    Card card = actions.get(text(raw, "actionId", ""));
                    if (card == null) throw new IllegalArgumentException("Mulligan action unavailable");
                    return () -> select(card);
                }
                requireType(raw, "mulliganDecision");
                boolean keep = raw.get("keep").getAsBoolean();
                return () -> button(keep);
            };
        } else if (current instanceof InputConfirm) {
            input = input("chooseBoolean", "Confirm decision");
            input.addProperty("confirmLabel", okLabel); input.addProperty("denyLabel", cancelLabel);
            prepare = raw -> { requireType(raw, "decision"); boolean yes = raw.get("value").getAsBoolean(); return () -> button(yes); };
        } else if (current instanceof InputPassPriority || current instanceof InputPayMana) {
            boolean paying = current instanceof InputPayMana;
            input = input(paying ? "payManaCost" : "chooseAction", paying ? "Pay mana" : "Choose an action");
            Map<String, Runnable> actions = new LinkedHashMap<>();
            JsonArray options = new JsonArray();
            List<SpellAbility> priorityAbilities = new ArrayList<>();
            boolean unclassifiedAction = false;
            Iterable<Card> candidates = session.game.getCardsInGame();
            // getCardsInGame deliberately excludes sideboards. Only add the
            // acting player's own candidates when that player controls the decision.
            if (!paying && owner().getController().getLobbyPlayer() == owner().getOriginalLobbyPlayer()) {
                candidates = com.google.common.collect.Iterables.concat(candidates,
                        owner().getZone(ZoneType.Sideboard).getCardsPlayerCanActivate(owner()));
            }
            for (Card c : candidates) {
                if (!mayExpose(c)) continue;
                String description = current.getActivateAction(c);
                if (description == null) continue;
                String actionId = "card:" + c.getId();
                JsonObject action = object("id", actionId);
                String actionType = "activateAbility";
                if (!paying) {
                    // Use the same native ability list as InputPassPriority.
                    // This includes land faces and spells cast from exile.
                    var offered = c.getAllPossibleAbilities(owner(), true);
                    var abilities = offered.stream().filter(NativePriority::hasPossibleTargets).toList();
                    if (!offered.isEmpty() && abilities.isEmpty()) continue;
                    priorityAbilities.addAll(abilities);
                    if (abilities.isEmpty()) unclassifiedAction = true;
                    if (!abilities.isEmpty() && abilities.stream().allMatch(SpellAbility::isManaAbility))
                        action.addProperty("manaAbility", true);
                    if (!abilities.isEmpty()) {
                        var ability = abilities.get(0);
                        actionType = ability.isLandAbility() ? "playLand" : ability.isSpell() ? "cast" : "activateAbility";
                        if (ability != offered.getFirst())
                            description = Localizer.getInstance().getMessage(ability.isLandAbility() ? "lblPlayLand"
                                    : ability.isSpell() ? "lblCastSpell" : "lblActivateAbility");
                    }
                }
                action.addProperty("type", actionType);
                action.addProperty("cardId", cardId(c));
                action.addProperty("label", c.getName() + " — " + description);
                options.add(action);
                actions.put(actionId, () -> select(c));
            }
            Map<String, BooleanSupplier> undoChecks = new LinkedHashMap<>();
            if (paying)
                addUndoManaActions((InputPayMana) current, options, actions, undoChecks);
            else
                addPriorityUndoActions((InputPassPriority) current, options, actions, undoChecks);
            if (paying) {
                InputPayMana payment = (InputPayMana) current;
                String paymentId = paymentIdentity(payment);
                if (!paymentId.isEmpty())
                    input.addProperty("paymentId", paymentId);
                input.addProperty("manaCost", payment.getUnpaidManaCost());
                input.addProperty("canConfirmFromPool", payment.awaitsPaymentConfirmation());
                input.addProperty("canAutoPay", !payment.awaitsPaymentConfirmation() && okEnabled && payment.supportsAutomaticPayment());
                input.addProperty("canCancel", cancelEnabled);
                if (payment instanceof InputPayManaOfCostPayment cost && cost.canPayLifeForMana()) {
                    JsonObject action = object("id", "life:2");
                    action.addProperty("type", "activateAbility"); action.addProperty("label", "Pay 2 life");
                    options.add(action); actions.put("life:2", () -> human.selectPlayer(owner().getView(), null));
                }
                for (byte color : ManaAtom.MANATYPES) {
                    if (!payment.canPayFromPool(color)) continue;
                    String id = "pool:" + color;
                    JsonObject action = object("id", id);
                    action.addProperty("type", "spendFloatingMana");
                    action.addProperty("label", MagicColor.toShortString(color));
                    options.add(action); actions.put(id, () -> human.useMana(color));
                }
            }
            input.add("actions", options);
            if (!paying) {
                boolean noOther = NativePriority.autoPassEligible(owner(), priorityAbilities);
                input.addProperty("autoPassEligible", undoChecks.isEmpty() && noOther);
                // Only the actual offered actions prove a pass or mana-only prompt.
                // The AI payment estimate remains a separate legacy smart-pass hint.
                String classification = "other";
                if (unclassifiedAction) classification = "unknown";
                else if (options.isEmpty()) classification = "none";
                else if (options.asList().stream().allMatch(entry -> entry.getAsJsonObject().has("manaAbility")))
                    classification = "manaOnly";
                input.addProperty("priorityActions", classification);
                if (human instanceof NativeDecisionController controller && controller.priorityAfterOwnStackAction())
                    input.addProperty("afterOwnStackAction", true);
            }
            prepare = raw -> {
                String type = text(raw, "type", "");
                if (type.equals("act")) {
                    String actionId = text(raw, "actionId", "");
                    Runnable action = actions.get(actionId);
                    if (action == null) throw new IllegalArgumentException("Action unavailable");
                    BooleanSupplier undoCheck = undoChecks.get(actionId);
                    if (undoCheck != null && (human.getInputProxy().getInput() != current || !undoCheck.getAsBoolean()))
                        throw new IllegalArgumentException("Action is no longer retractable");
                    return () -> {
                        if (human instanceof NativeDecisionController controller) {
                            controller.queueManaChoice(null);
                            controller.usedPriorityAction();
                        }
                        action.run();
                    };
                }
                if (paying && type.equals("cancel") && cancelEnabled) return () -> button(false);
                if (paying && type.equals("pay")) {
                    var payment = (InputPayMana) current;
                    boolean auto = !raw.has("auto") || raw.get("auto").getAsBoolean();
                    boolean offered = input.get(auto ? "canAutoPay" : "canConfirmFromPool").getAsBoolean();
                    if (!offered || auto == payment.awaitsPaymentConfirmation())
                        throw new IllegalArgumentException("Payment option is no longer available");
                    return () -> {
                        if (auto != payment.awaitsPaymentConfirmation()) button(true);
                        else payment.showMessage();
                    };
                }
                if (!paying && type.equals("pass")) return ((InputPassPriority) current)::passPriority;
                throw new IllegalArgumentException("Unsupported action response");
            };
        } else if (current instanceof InputAttack || current instanceof InputBlock) {
            renderCombat(current);
            return;
        } else if (current instanceof InputLondonMulligan london) {
            renderCardSelection(current, new ArrayList<>(owner().getCardsIn(ZoneType.Hand)), london.getCardsToReturn(), london.getCardsToReturn());
            return;
        } else if (current instanceof InputSelectEntitiesFromList<?> nativeChoices
                && nativeChoices.getValidChoices().stream().allMatch(c -> c instanceof Card)
                && (current.getClass() == InputSelectEntitiesFromList.class
                    || current.getClass() == InputSelectCardsFromList.class
                    || !nativeChoices.getValidChoices().stream().allMatch(c -> ((Card) c).isInPlay()))) {
            List<Card> cards = nativeChoices.getValidChoices().stream().map(c -> (Card) c).toList();
            boolean battlefield = !cards.isEmpty() && cards.stream().allMatch(Card::isInPlay);
            boolean batch = current.getClass() == InputSelectEntitiesFromList.class
                    || current.getClass() == InputSelectCardsFromList.class;
            if (batch && battlefield) {
                // Identical permanents are distinguishable on the table. Click
                // them there instead of opening a second card list.
                renderBattlefieldSelection(current, cards);
                return;
            }
            if (current.getClass() == InputSelectEntitiesFromList.class || current.getClass() == InputSelectCardsFromList.class) {
                // Forge already sends the complete cardinality to its GUI.
                // Preserve that batch instead of losing selections between
                // one-card prompts (for example, discard two cards).
                CardSelectionBounds bounds = cardSelectionBounds;
                Set<Integer> ids = new HashSet<>();
                for (Card card : cards) ids.add(card.getId());
                if (bounds == null || !bounds.ids().equals(ids) || bounds.min() < 0 || bounds.max() < bounds.min())
                    throw new IllegalStateException("Native card selection metadata is unavailable");
                renderCardSelection(current, cards, bounds.min(), Math.min(bounds.max(), cards.size()));
            } else {
                // Specialized native subclasses can enable completion from
                // properties other than count. Keep their own click checks.
                renderCardSelection(current, cards, okEnabled ? 0 : 1, 1);
            }
            return;
        } else if (current instanceof InputSelectManyBase<?> || current instanceof InputSelectTargets) {
            // A native click is one incremental choice. Forge keeps its selected
            // state and decides whether further clicks or an OK are required.
            input = input("chooseBoardTargets", "Choose a card or player");
            Map<String, Runnable> choices = new LinkedHashMap<>();
            JsonArray candidates = new JsonArray();
            for (Card c : session.game.getCardsInGame()) {
                if (!mayExpose(c) || current.getActivateAction(c) == null) continue;
                JsonObject candidate = object("kind", "card"); candidate.addProperty("id", cardId(c));
                if (current instanceof InputSelectManyBase<?> selection)
                    candidate.addProperty("selected", selection.getSelected().contains(c));
                candidates.add(candidate); choices.put("card:" + cardId(c), () -> select(c));
            }
            if (current instanceof InputSelectTargets targets) {
                if (targets.includesOtherZones()) input.addProperty("includesOtherZones", true);
                if (targets.targetsGraveyardOrExile()) input.addProperty("graveyardOrExileChoice", true);
                for (Player player : targets.getSelectablePlayers()) {
                    JsonObject candidate = object("kind", "player"); candidate.addProperty("id", session.playerId(player));
                    candidates.add(candidate); choices.put("player:" + session.playerId(player), () -> human.selectPlayer(player.getView(), null));
                }
            }
            if (current instanceof InputSelectEntitiesFromList<?> list) {
                for (Object entity : list.getValidChoices()) if (entity instanceof Player player) {
                    JsonObject candidate = object("kind", "player"); candidate.addProperty("id", session.playerId(player));
                    candidates.add(candidate); choices.put("player:" + session.playerId(player), () -> human.selectPlayer(player.getView(), null));
                }
            }
            if (current instanceof InputSelectTargets target && candidates.size() == 1 && !okEnabled
                    && human instanceof NativeDecisionController controller) {
                SpellAbility ability = target.singleRequiredTargetAbility();
                if (ability != null) {
                    String cast = controller.manuallyCasting(ability) ? session.cardMoves.pendingId(ability.getHostCard()) : null;
                    if (!cancelEnabled || cast != null) {
                        input.addProperty("forcedSelection", "target");
                        if (cast != null && cancelEnabled) input.addProperty("forcedCastId", cast);
                    }
                }
            }
            input.add("candidates", candidates);
            input.addProperty("minTargets", okEnabled ? 0 : 1);
            input.addProperty("maxTargets", 1);
            input.addProperty("chosenTargets", 0);
            input.addProperty("cancellable", cancelEnabled);
            boolean canFinish = okEnabled, canCancel = cancelEnabled;
            prepare = raw -> {
                if (text(raw, "type", "").equals("cancel") && canCancel) return () -> button(false);
                requireType(raw, "boardTargets");
                JsonArray selected = raw.getAsJsonArray("chosen");
                if (selected.size() == 0 && canFinish) return () -> button(true);
                if (selected.size() != 1) throw new IllegalArgumentException("One native input action is required");
                JsonObject item = selected.get(0).getAsJsonObject();
                Runnable action = choices.get(text(item, "kind", "") + ":" + text(item, "id", ""));
                if (action == null) throw new IllegalArgumentException("Selected entity unavailable");
                return action;
            };
        } else throw new UnsupportedOperationException("Unsupported native input: " + current.getClass().getName());
        JsonObject source = current == messageInput ? promptSource(messageCard, input) : null;
        session.publish(owner(), input, source, guarded(current, prepare), true);
    }
    // InputPayMana keeps the ability being paid, but does not publish its id.
    // The same ability stays in place across each mana step. Another card's
    // ability has a different id; recasting the same card may reuse its id.
    // Clients discard queued taps whenever they leave the payment input.
    private static String paymentIdentity(InputPayMana payment) {
        try {
            Field field = InputPayMana.class.getDeclaredField("saPaidFor");
            field.setAccessible(true);
            if (field.get(payment) instanceof SpellAbility ability && ability.getId() > 0)
                return "sa:" + ability.getId();
        } catch (ReflectiveOperationException ignored) {
            // An older Forge build has no stable payment identity. Click-ahead stays off.
        }
        return "";
    }

    private void addPriorityUndoActions(InputPassPriority priority, JsonArray options,
            Map<String, Runnable> actions, Map<String, BooleanSupplier> undoChecks) {
        Player player = owner();
        SpellAbility mana = NativePriorityManaUndo.source(player);
        if (mana != null && mayExpose(mana.getHostCard())) {
            String id = "undo:" + mana.getHostCard().getId();
            options.add(undoAction(id, "undoMana", mana.getHostCard(), "Undo mana"));
            BooleanSupplier valid = () -> NativePriorityManaUndo.canUndo(player, mana);
            undoChecks.put(id, valid);
            actions.put(id, () -> runPriorityUndo(priority, valid, () -> session.game.getStack().undo()));
        }
        if (human instanceof NativeDecisionController controller) {
            NativeLandUndo.Entry land = controller.landUndo.source();
            if (land != null && mayExpose(land.card())) {
                String id = "undo:land:" + land.card().getId();
                options.add(undoAction(id, "undoLand", land.card(), "Undo land"));
                BooleanSupplier valid = () -> controller.landUndo.source() == land;
                undoChecks.put(id, valid);
                actions.put(id, () -> runPriorityUndo(priority, valid, () -> controller.landUndo.undo(land)));
            }
        }
    }

    private JsonObject undoAction(String id, String type, Card card, String label) {
        JsonObject action = object("id", id);
        action.addProperty("type", type);
        action.addProperty("cardId", cardId(card));
        action.addProperty("label", label);
        return action;
    }

    private void runPriorityUndo(InputPassPriority priority, BooleanSupplier valid, Runnable undo) {
        priorityUndoPending = true;
        session.game.getAction().invoke(() -> {
            try {
                if (human.getInputProxy().getInput() == priority && priority.isAwaitingInput() && valid.getAsBoolean())
                    undo.run();
            } finally {
                priorityUndoPending = false;
                // Refresh the current input if priority changed while queued.
                Input current = human.getInputProxy().getInput();
                if (current == priority && priority.isAwaitingInput()) priority.showMessageInitial();
                else scheduleInput();
            }
        });
    }

    private void addUndoManaActions(InputPayMana payment, JsonArray options,
            Map<String, Runnable> actions, Map<String, BooleanSupplier> undoChecks) {
        InputPayMana.PaymentUndo choice = payment.lastPaymentUndo();
        if (choice == null) return;
        String id = choice.id();
        JsonObject action = object("id", id);
        action.addProperty("type", "undoMana");
        action.addProperty("label", "Undo");
        if (choice.source() != null && mayExpose(choice.source().getHostCard()))
            action.addProperty("cardId", cardId(choice.source().getHostCard()));
        options.add(action);
        undoChecks.put(id, () -> payment.lastPaymentUndo() == choice);
        actions.put(id, () -> {
            if (!payment.undoLastPayment(choice)) payment.showMessage();
        });
    }

    private void renderBattlefieldSelection(Input current, List<Card> cards) {
        CardSelectionBounds bounds = cardSelectionBounds;
        Set<Integer> ids = new HashSet<>();
        for (Card card : cards)
            ids.add(card.getId());
        if (bounds == null || !bounds.ids().equals(ids) || bounds.min() < 0 || bounds.max() < bounds.min())
            throw new IllegalStateException("Native card selection metadata is unavailable");
        int minimum = bounds.min();
        int maximum = Math.min(bounds.max(), cards.size());
        JsonObject in = input("chooseBoardTargets", "Choose a card or player");
        Map<String, Card> allowed = new LinkedHashMap<>();
        JsonArray candidates = new JsonArray();
        for (Card card : cards) {
            String id = cardId(card);
            JsonObject candidate = object("kind", "card");
            candidate.addProperty("id", id);
            candidates.add(candidate);
            allowed.put(id, card);
        }
        in.add("candidates", candidates);
        in.addProperty("unorderedSelection", true);
        if (!cancelEnabled && minimum > 0 && minimum == maximum && minimum == cards.size()
                && human instanceof NativeDecisionController c && c.selectingRequiredObjects())
            in.addProperty("forcedSelection", "objects");
        in.addProperty("minTargets", minimum);
        in.addProperty("maxTargets", maximum);
        in.addProperty("chosenTargets", 0);
        in.addProperty("cancellable", cancelEnabled);
        boolean canCancel = cancelEnabled;
        session.publish(owner(), in, guarded(current, raw -> {
            if (text(raw, "type", "").equals("cancel") && canCancel)
                return () -> button(false);
            requireType(raw, "boardTargets");
            JsonArray selected = raw.getAsJsonArray("chosen");
            if (selected.size() < minimum || selected.size() > maximum)
                throw new IllegalArgumentException("Invalid battlefield selection count");
            List<Card> chosen = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            for (JsonElement element : selected) {
                JsonObject item = element.getAsJsonObject();
                String id = text(item, "id", "");
                Card card = allowed.get(id);
                if (!"card".equals(text(item, "kind", "")) || card == null || !seen.add(id))
                    throw new IllegalArgumentException("Invalid battlefield selection");
                chosen.add(card);
            }
            return () -> {
                for (Card card : chosen)
                    select(card);
                if (human.getInputProxy().getInput() == current && okEnabled)
                    button(true);
            };
        }), true);
    }

    private void renderCardSelection(Input current, List<Card> cards, int min, int max) {
        boolean mulligan = current instanceof InputLondonMulligan;
        JsonObject in = input(mulligan ? "mulliganPutBack" : "chooseCards",
                mulligan ? "Choose cards to put back" : "Choose cards");
        JsonArray identities = new JsonArray(), ids = new JsonArray(); Map<String, Card> allowed = new HashMap<>();
        NativePromptCard presentation = new NativePromptCard(session, owner());
        for (Card c : cards) {
            JsonObject identity = presentation.describe(c.getView());
            if (current instanceof InputSelectManyBase<?> selection && selection.getSelected().contains(c))
                identity.addProperty("selected", true);
            identities.add(identity);
            ids.add(cardId(c));
            allowed.put(cardId(c), c);
        }
        in.add("cards", identities);
        if (current.getClass() == InputSelectEntitiesFromList.class || current.getClass() == InputSelectCardsFromList.class)
            in.addProperty("unorderedSelection", true);
        if (mulligan) {
            in.add("handCardIds", ids); in.addProperty("count", min);
        } else {
            in.addProperty("min", min); in.addProperty("max", max);
        }
        // London's native Cancel button auto-selects cards; it is not a way to
        // revoke keeping the hand, so require the player's explicit selection.
        boolean canCancel = !mulligan && cancelEnabled, couldFinish = okEnabled;
        in.addProperty("cancellable", canCancel);
        if (!mulligan && !canCancel && min > 0 && min == max && min == allowed.size()
                && in.has("unorderedSelection") && human instanceof NativeDecisionController c && c.selectingRequiredObjects())
            in.addProperty("forcedSelection", "objects");
        session.publish(owner(), in, guarded(current, raw -> {
            if (text(raw, "type", "").equals("cancel") && canCancel) return () -> button(false);
            requireType(raw, mulligan ? "mulliganPutBackDecision" : "chooseCardsDecision");
            JsonArray chosen = raw.getAsJsonArray(mulligan ? "cardIds" : "chosenCardIds");
            if (chosen.size() < min || chosen.size() > max) throw new IllegalArgumentException("Invalid native card selection count");
            List<Card> selected = new ArrayList<>(); Set<String> seen = new HashSet<>();
            for (JsonElement id : chosen) {
                Card c = allowed.get(id.getAsString());
                if (c == null || !seen.add(id.getAsString())) throw new IllegalArgumentException("Invalid native card selection");
                selected.add(c);
            }
            return () -> {
                for (Card c : selected) select(c);
                if (human.getInputProxy().getInput() == current
                        && (selected.isEmpty() || current instanceof InputLondonMulligan
                        || (current.getClass() == InputSelectEntitiesFromList.class
                            || current.getClass() == InputSelectCardsFromList.class || !couldFinish) && okEnabled)) button(true);
            };
        }), true);
    }
    private Function<JsonObject, Runnable> guarded(Input input, Function<JsonObject, Runnable> prepare) {
        return raw -> {
            Runnable action = prepare.apply(raw);
            // The validated priority undo has its own game-thread identity
            // check and refresh. A replaced input must not turn a stale source
            // click into either a session failure or an undo of newer history.
            boolean priorityUndo = input instanceof InputPassPriority
                    && text(raw, "type", "").equals("act")
                    && text(raw, "actionId", "").startsWith("undo:");
            return () -> {
                if (!priorityUndo && human.getInputProxy().getInput() != input)
                    throw new IllegalStateException("Native input changed before response");
                action.run();
                if (human.getInputProxy().getInput() == input
                        && (!(input instanceof InputPayMana paying) || !paying.isPaymentActionPending())
                        && (!(input instanceof InputConfirmMulligan mulligan) || !mulligan.isCardSelectionPending())) scheduleInput();
            };
        };
    }
    private boolean mayExpose(Card card) {
        return card.getView().canBeShownTo(owner().getView());
    }
    private void button(boolean yes) { if (yes) human.selectButtonOk(); else human.selectButtonCancel(); }
    private void select(Card card) {
        Input current = human.getInputProxy().getInput();
        boolean selected = human.selectCard(card.getView(), null, null);
        // Target clicks can fail a native cross-target restriction (for example,
        // Agadeem's Awakening's different mana values), or remove a target.
        // Forge refreshes that input; false is not a terminal engine error.
        if (!selected && !(current instanceof InputSelectTargets))
            throw new IllegalArgumentException("Native input rejected card");
    }
    private void renderCombat(Input current) {
        Combat combat = session.game.getCombat();
        if (current instanceof InputAttack) {
            renderAttackers(current, combat);
            return;
        }
        JsonObject in = input("chooseBlockers", "Declare blockers");
        JsonArray attackers = new JsonArray();
        Map<String, Card> cards = new HashMap<>();
        Map<String, Card> attackingCards = new HashMap<>();
        Map<String, Integer> assignmentLimits = new HashMap<>();
        Map<String, Set<String>> validAssignments = new HashMap<>();
        JsonArray blockers = new JsonArray(), limits = new JsonArray();
        for (Card blocker : owner().getCreaturesInPlay()) if (CombatUtil.canBlock(blocker, combat)) {
            String id = cardId(blocker);
            blockers.add(id); cards.put(id, blocker);
            int maximum = blocker.canBlockAny() ? combat.getAttackers().size()
                    : (int) Math.min(combat.getAttackers().size(), Math.max(1L, 1L + blocker.canBlockAdditional()));
            assignmentLimits.put(id, maximum);
            validAssignments.put(id, new HashSet<>());
            JsonObject limit = object("blockerId", id); limit.addProperty("maxAssignments", maximum); limits.add(limit);
        }
        in.add("availableBlockerIds", blockers);
        in.add("blockerAssignmentLimits", limits);
        for (Card attacker : combat.getAttackers()) {
            JsonObject entry = object("attackerId", cardId(attacker));
            JsonArray valid = new JsonArray();
            for (Card blocker : cards.values()) if (CombatUtil.canBlock(attacker, blocker, combat)) {
                valid.add(cardId(blocker));
                validAssignments.get(cardId(blocker)).add(cardId(attacker));
            }
            entry.add("validBlockerIds", valid);
            entry.addProperty("minBlockers", CombatUtil.getMinNumBlockersForAttacker(attacker, owner()));
            attackers.add(entry); attackingCards.put(cardId(attacker), attacker);
        }
        in.add("attackers", attackers);
        session.publish(owner(), in, guarded(current, raw -> {
            requireType(raw, "declareBlockers");
            List<BlockAssignment> assignments = new ArrayList<>();
            Map<String, Set<String>> chosen = new HashMap<>();
            for (JsonElement element : raw.getAsJsonArray("assignments")) {
                JsonObject assignment = element.getAsJsonObject();
                String sourceId = text(assignment, "blockerId", "");
                String targetId = text(assignment, "attackerId", "");
                Card source = cards.get(sourceId);
                Card target = attackingCards.get(targetId);
                if (source == null || target == null) throw new IllegalArgumentException("Invalid combat assignment");
                Set<String> destinations = chosen.computeIfAbsent(sourceId, ignored -> new HashSet<>());
                if (!validAssignments.get(sourceId).contains(targetId) || !destinations.add(targetId)
                        || destinations.size() > assignmentLimits.get(sourceId))
                    throw new IllegalArgumentException("Invalid combat assignment combination");
                assignments.add(new BlockAssignment(source, target));
            }
            return () -> declareBlockers(combat, assignments);
        }), true);
    }
    private record BlockAssignment(Card blocker, Card attacker) {}
    private void declareBlockers(Combat combat, List<BlockAssignment> assignments) {
        List<BlockAssignment> added = new ArrayList<>();
        String error = null;
        for (BlockAssignment block : assignments) {
            if (combat.isBlocking(block.blocker(), block.attacker())) continue;
            if (!CombatUtil.canBlock(block.attacker(), block.blocker(), combat)) {
                error = block.blocker() + " cannot block " + block.attacker() + " in this declaration.";
                break;
            }
            select(block.attacker());
            select(block.blocker());
            added.add(block);
        }
        if (error == null) error = CombatUtil.validateBlocks(combat, owner());
        if (error == null) {
            button(true);
            return;
        }
        // The browser submits a whole declaration. Undo just its tentative
        // assignments before the input is offered again, including empty drafts.
        for (BlockAssignment block : added) combat.removeBlockAssignment(block.attacker(), block.blocker());
        message = error;
        session.notice(owner(), error);
    }
    private void renderAttackers(Input current, Combat combat) {
        JsonObject input = input("chooseAttackers", "Declare attackers");
        JsonArray sources = new JsonArray(), targets = new JsonArray();
        Map<String, Card> cards = new LinkedHashMap<>();
        Map<String, GameEntity> defenders = new LinkedHashMap<>();
        Map<Card, Set<String>> allowed = new LinkedHashMap<>();
        AttackConstraints constraints = combat.getAttackConstraints();
        for (GameEntity defender : combat.getDefenders()) {
            String id = defender instanceof Player p ? session.playerId(p) : cardId((Card)defender);
            defenders.put(id, defender);
        }
        Set<String> availableTargets = new LinkedHashSet<>();
        for (Card card : combat.getAttackingPlayer().getCreaturesInPlay()) {
            AttackRestriction restriction = constraints.getRestrictions().get(card);
            Set<String> legal = new LinkedHashSet<>();
            for (var target : defenders.entrySet()) {
                if (CombatUtil.canAttack(card, target.getValue())
                        && (restriction == null || restriction.canAttack(target.getValue()))
                        && constraints.getGlobalRestrictions().isLegal(Map.of(card, target.getValue()))) {
                    legal.add(target.getKey());
                }
            }
            if (legal.isEmpty()) continue;
            availableTargets.addAll(legal);
            allowed.put(card, legal);
            String id = cardId(card);
            cards.put(id, card);
            JsonObject source = object("attackerId", id);
            JsonArray options = new JsonArray();
            legal.forEach(options::add);
            source.add("validTargetIds", options);
            sources.add(source);
        }
        for (var entry : defenders.entrySet()) {
            if (!availableTargets.contains(entry.getKey())) continue;
            GameEntity defender = entry.getValue();
            JsonObject target = object("id", entry.getKey());
            target.addProperty("kind", defender instanceof Player ? "player" : ((Card)defender).isBattle() ? "battle" : "planeswalker");
            target.addProperty("label", defender.getName());
            targets.add(target);
        }
        input.add("attackers", sources);
        input.add("attackTargets", targets);
        session.publish(owner(), input, guarded(current, raw -> {
            requireType(raw, "declareAttackers");
            Map<Card, GameEntity> declared = new LinkedHashMap<>();
            for (JsonElement element : raw.getAsJsonArray("assignments")) {
                JsonObject assignment = element.getAsJsonObject();
                Card source = cards.get(text(assignment, "attackerId", ""));
                String targetId = text(assignment, "targetId", "");
                if (source == null || !allowed.get(source).contains(targetId)
                        || declared.putIfAbsent(source, defenders.get(targetId)) != null)
                    throw new IllegalArgumentException("Invalid attacker or defender");
            }
            // Cards already put into combat without being declared can be ineligible for selection.
            for (Card attacker : combat.getAttackers())
                if (!allowed.containsKey(attacker)) declared.put(attacker, combat.getDefenderByAttacker(attacker));
            // Apply the same whole-declaration check as CombatUtil.validateAttackers before
            // consuming the prompt. A rejected draft leaves both combat and the prompt intact.
            int violations = constraints.countViolations(declared);
            if (violations < 0 || violations > constraints.getLegalAttackers().getRight())
                throw new IllegalArgumentException("Illegal attack declaration");
            return () -> {
                for (Card previous : combat.getAttackers())
                    if (!declared.containsKey(previous)) combat.removeFromCombat(previous);
                declared.forEach((attacker, defender) -> {
                    if (combat.getDefenderByAttacker(attacker) != defender) {
                        if (combat.isAttacking(attacker)) combat.removeFromCombat(attacker);
                        combat.addAttacker(attacker, defender);
                    }
                });
                button(true);
            };
        }), true);
    }
    private Object chooseOne(String title, List<?> choices, boolean optional, Object display) {
        // TargetSelection mixes CardViews with presentation-only zone headings.
        // Keep the original card objects and its explicit finish sentinel, but
        // never publish a heading as a legal response. Pure card targets then
        // use the existing card picker, including their printable identities.
        if (display == null && choices.stream().anyMatch(CardView.class::isInstance)
                && choices.stream().allMatch(c -> c instanceof CardView
                    || c instanceof String text
                        && (TARGET_ZONE_HEADINGS.contains(text) || "[FINISH TARGETING]".equals(text)))) {
            choices = choices.stream().filter(c -> !TARGET_ZONE_HEADINGS.contains(c)).toList();
        }
        // Small enumerated face choices (for example the three dungeons) need
        // visible options. Large naming domains retain catalog-backed input.
        if (choices.size() > 512 && choices.get(0) instanceof CardFaceView) {
            JsonObject in = callbackInput("chooseCardName", title);
            in.addProperty("message", title); in.addProperty("canCancel", optional);
            Map<String, Object> legal = new HashMap<>();
            JsonArray names = new JsonArray();
            for (Object choice : choices) {
                String name = ((CardFaceView) choice).getName();
                if (legal.putIfAbsent(name.toLowerCase(Locale.ROOT), choice) == null) names.add(name);
            }
            in.add("legalNames", names);
            return session.ask(owner(), in, raw -> {
                if (text(raw, "type", "").equals("cancel") && optional) return null;
                requireType(raw, "cardName");
                String name = text(raw, "name", "").trim();
                Object answer = legal.get(name.toLowerCase(Locale.ROOT));
                if (answer == null) throw new IllegalArgumentException("Name is outside the native legal candidate set");
                return answer;
            });
        }
        List<?> selected = choose(title, optional ? 0 : 1, 1, choices, display);
        return selected.isEmpty() ? null : NativePeekChoices.chosenPile(session.context.resolvingEffect(), choices, selected.get(0));
    }
    private List<?> choose(String title, int min, int max, List<?> choices, Object display) {
        return choose(title, min, max, choices, display, List.of());
    }
    private List<?> choose(String title, int min, int max, List<?> choices, Object display, List<CardView> revealed) {
        return choose(title, min, max, choices, display, revealed, null);
    }
    @SuppressWarnings("unchecked")
    private List<?> choose(String title, int min, int max, List<?> choices, Object display, List<CardView> revealed, String actionSource) {
        if (min == -1 && max == -1) { reveal(title, choices, requiresRevealConfirmation()); return List.of(); }
        if (choices.size() > 512 || min < 0 || max < min) throw new UnsupportedOperationException("Choice list needs a dedicated bounded protocol");
        int upper = Math.min(max, choices.size());
        if (!choices.isEmpty() && choices.stream().allMatch(c -> c instanceof CardView) && display == null) {
            JsonObject in = callbackInput("chooseCards", title); JsonArray cards = new JsonArray();
            if (!revealed.isEmpty() || session.context.selectingFromDisclosure()) in.addProperty("revealChoice", true);
            Map<String, Object> allowed = new LinkedHashMap<>();
            NativePromptCard presentation = new NativePromptCard(session, owner());
            for (Object choice : choices) {
                CardView card = (CardView) choice;
                cards.add(presentation.describe(card)); allowed.put("card-" + card.getId(), choice);
            }
            in.add("cards", presentation.withRevealed(cards, revealed)); in.addProperty("min", min); in.addProperty("max", upper);
            session.context.peekChoices.merge(session.context.resolvingEffect(), owner(), in);
            return session.ask(owner(), in, raw -> {
                requireType(raw, "chooseCardsDecision");
                JsonArray selected = raw.getAsJsonArray("chosenCardIds");
                if (selected.size() < min || selected.size() > upper) throw new IllegalArgumentException("Invalid card selection count");
                Set<String> seen = new HashSet<>(); List<Object> result = new ArrayList<>();
                for (JsonElement id : selected) {
                    Object card = allowed.get(id.getAsString());
                    if (card == null || !seen.add(id.getAsString())) throw new IllegalArgumentException("Invalid card selection ID");
                    result.add(card);
                }
                return result;
            });
        }
        JsonObject in = callbackInput("chooseFromSelection", title);
        if (actionSource != null) in.addProperty("actionSourceId", actionSource);
        String searchKind = ((NativeDecisionController) human).searchKind();
        if (searchKind != null) in.addProperty("searchKind", searchKind);
        JsonArray options = new JsonArray();
        NativePromptCard presentation = new NativePromptCard(session, owner());
        List<CardView> shown = "name".equals(searchKind) ? ((NativeDecisionController) human).namedFromHand() : revealed;
        if (!shown.isEmpty()) {
            in.addProperty("revealChoice", true);
            JsonArray seen = new JsonArray();
            for (CardView known : shown) seen.add(presentation.describe(known));
            in.getAsJsonObject("presentation").add("shownCards", seen);
        }
        for (Object choice : choices) {
            String label = display == null ? label(choice) : ((FSerializableFunction<Object, String>) display).apply(choice);
            options.add(presentation.scalarOption(choice, label, display != null, false, revealed));
        }
        if (min == 1 && upper == 1 && options.size() == 1 && human instanceof NativeDecisionController c
                && c.selectingRequiredScalar()) in.addProperty("forcedSelection", "scalar");
        in.add("options", options); in.addProperty("minTotal", min); in.addProperty("maxTotal", upper);
        session.context.peekChoices.merge(session.context.resolvingEffect(), owner(), in);
        return session.ask(owner(), in, raw -> {
            requireType(raw, "selectionDecision");
            JsonArray selected = raw.getAsJsonArray("chosenIndices");
            if (selected.size() < min || selected.size() > upper) throw new IllegalArgumentException("Invalid choice count");
            Set<Integer> seen = new HashSet<>(); List<Object> result = new ArrayList<>();
            for (JsonElement e : selected) {
                int i = e.getAsInt();
                if (i < 0 || i >= choices.size() || !seen.add(i)) throw new IllegalArgumentException("Invalid choice index");
                result.add(choices.get(i));
            }
            return result;
        });
    }
    private int number(String title, int min, int max) {
        return number(title, min, max, null);
    }
    private int number(String title, int min, int max, Object target) {
        JsonObject in = callbackInput("chooseNumber", title); in.addProperty("min", min); in.addProperty("max", max);
        if (target instanceof GameEntityView entity) {
            JsonObject reference = object("kind", entity instanceof CardView ? "card" : "player");
            reference.addProperty("id", entityId(entity));
            JsonArray targets = new JsonArray(); targets.add(reference);
            in.getAsJsonObject("presentation").add("targets", targets);
        }
        return session.ask(owner(), in, raw -> {
            requireType(raw, "numberDecision"); int value = raw.get("chosenNumber").getAsInt();
            if (value < min || value > max) throw new IllegalArgumentException("Number outside native bounds");
            return value;
        });
    }
    private boolean bool(String title, String yes, String no) {
        return bool(title, yes, no, null);
    }
    private boolean bool(String title, String yes, String no, CardView card) {
        JsonObject in = callbackInput("chooseBoolean", title); in.addProperty("confirmLabel", yes); in.addProperty("denyLabel", no);
        return session.ask(owner(), in, promptSource(card, in), raw -> { requireType(raw, "decision"); return raw.get("value").getAsBoolean(); });
    }
    private int option(String title, List<?> options) {
        Object chosen = chooseOne(title, options, true, null);
        return chosen == null ? -1 : options.indexOf(chosen);
    }
    private String label(Object choice) {
        if (choice instanceof CardView c) return c.getName();
        if (choice instanceof PlayerView p) return p.getName();
        if (choice instanceof SpellAbilityView sa) return sa.getDescription();
        return Objects.toString(choice, "");
    }
    private boolean requiresRevealConfirmation() {
        return session.context.revealsForChoice()
                || human instanceof NativeDecisionController controller && controller.revealingForChoice();
    }
    private void reveal(String title, List<?> cards, boolean selection) {
        if (cards.stream().allMatch(c -> c instanceof CardView)) {
            if (!selection) {
                NativePromptCard allowed = new NativePromptCard(session, owner());
                String heading = title == null || title.isBlank() ? "Cards shown" : title;
                StringBuilder names = new StringBuilder();
                for (Object value : cards) {
                    String name = allowed.describe((CardView) value).getAsJsonObject("identity").get("name").getAsString();
                    // The per-seat log bounds each entry to 4096 characters.
                    if (!names.isEmpty() && heading.length() + names.length() + name.length() + 3 > 4096) {
                        session.notice(owner(), heading + "\n" + names);
                        names.setLength(0);
                    }
                    if (!names.isEmpty()) names.append(", ");
                    names.append(name);
                }
                session.notice(owner(), heading + "\n" + (names.isEmpty() ? "No cards." : names));
                return;
            }
            JsonObject in = callbackInput("revealCards", title); JsonArray options = new JsonArray();
            NativePromptCard presentation = new NativePromptCard(session, owner());
            for (Object value : cards) options.add(presentation.describe((CardView) value));
            in.add("cards", options);
            Runnable show = () -> session.ask(owner(), in, raw -> { requireType(raw, "revealCardsAcknowledged"); return true; });
            if (!session.context.peekChoices.defer(session.context.resolvingEffect(), owner(), options, show)) show.run();
        } else {
            boolean aiAdvisory = title != null && title.startsWith(Localizer.getInstance().getMessage("lblAICantPlayCards"));
            String detail = title + "\n" + String.join("\n", cards.stream().map(Object::toString).toList());
            // The Club supplies the practice deck and its controller together.
            if (aiAdvisory && session.game.getRegisteredPlayers().stream()
                    .noneMatch(player -> player.getController() instanceof NativePracticeSeat)) {
                acknowledge("AI deck advisory", detail + "\nYou can continue this game. These cards will remain in the deck.");
            } else {
                session.notice(owner(), detail);
            }
        }
    }
    private void acknowledge(String title, String message) {
        JsonObject in = callbackInput("acknowledge", title);
        in.getAsJsonObject("presentation").addProperty("description", message);
        session.ask(owner(), in, raw -> { requireType(raw, "acknowledged"); return true; });
    }
    private JsonObject promptSource(CardView card, JsonObject input) {
        // Only the card explicitly supplied with this native decision is a
        // disclosure. Do not infer it from labels, the library or setCard calls.
        if (card == null || card.isFaceDown() && !card.canFaceDownBeShownTo(owner().getView())) return null;
        // A face-down casting view can permit its owner without supplying a
        // printed name. Keep the decision usable without optional card context.
        if (Objects.toString(card.getName(), "").isBlank()) return null;
        input.getAsJsonObject("presentation").addProperty("text", card.getText());
        return new NativePromptCard(session, owner()).describe(card);
    }
    private Map<CardView, Integer> assignCombatDamage(CardView attacker, List<CardView> blockers, int amount,
                                                     GameEntityView defender, boolean overrideOrder, boolean maySkip) {
        if (maySkip && !bool("Assign " + attacker.getName() + " combat damage now?", "Assign now", "Assign later")) return null;
        String defenderId = defender == null ? "" : entityId(defender);
        NativeDamageAssignment assignment = new NativeDamageAssignment(attacker, blockers, amount, defender, overrideOrder, defenderId);
        JsonObject in = callbackInput("chooseCombatDamageAssignment", "Assign combat damage");
        in.addProperty("attackerId", "card-" + attacker.getId());
        in.addProperty("totalDamage", amount); in.addProperty("attackerHasDeathtouch", assignment.deathtouch);
        in.addProperty("damageAssignmentMode", assignment.mode());
        JsonArray ids = new JsonArray(), cards = new JsonArray(), hints = new JsonArray();
        NativePromptCard presentation = new NativePromptCard(session, owner());
        for (CardView blocker : blockers) {
            String id = "card-" + blocker.getId();
            ids.add(id); cards.add(presentation.describe(blocker));
            JsonObject hint = object("id", id);
            hint.addProperty("lethalDamage", assignment.lethalDamage(blocker));
            hints.add(hint);
        }
        in.add("blockerIds", ids); in.add("blockerCards", cards);
        in.add("blockerDamageHints", hints);
        if (!assignment.defenderId.isEmpty()) in.addProperty("defenderId", assignment.defenderId);
        return session.ask(owner(), in, raw -> {
            requireType(raw, "combatDamageAssignmentDecision");
            Map<String, Integer> values = new LinkedHashMap<>();
            for (JsonElement element : raw.getAsJsonArray("assignments")) {
                JsonObject value = element.getAsJsonObject();
                String id = text(value, "assigneeId", "");
                if (values.put(id, value.get("damage").getAsInt()) != null) throw new IllegalArgumentException("Duplicate damage assignee");
            }
            return assignment.validate(values);
        });
    }
    private Map<Object, Integer> assignGenericAmount(Map<Object, Integer> targets, int amount, boolean atLeastOne, String label) {
        if (targets.size() > 512 || amount < 0 || amount > 100000) throw new IllegalArgumentException("Invalid native allocation bounds");
        List<Map.Entry<Object, Integer>> entries = new ArrayList<>(targets.entrySet());
        int minimum = atLeastOne ? 1 : 0;
        long capacity = 0;
        for (Map.Entry<Object, Integer> entry : entries) {
            int maximum = entry.getValue() == null ? amount : entry.getValue();
            if (maximum < minimum) throw new IllegalArgumentException("Native target cannot receive its minimum allocation");
            capacity += maximum;
        }
        if (amount < (long) minimum * entries.size() || amount > capacity) throw new IllegalArgumentException("Native allocation cannot satisfy its bounds");
        Map<Object, Integer> result = new LinkedHashMap<>();
        int remaining = amount;
        for (int index = 0; index < entries.size(); index++) {
            Map.Entry<Object, Integer> entry = entries.get(index);
            int maximum = entry.getValue() == null ? amount : entry.getValue();
            capacity -= maximum;
            int low = (int) Math.max(minimum, remaining - capacity);
            int high = Math.min(maximum, remaining - minimum * (entries.size() - index - 1));
            int chosen = number("Assign " + label + " to " + label(entry.getKey()), low, high, entry.getKey());
            result.put(entry.getKey(), chosen); remaining -= chosen;
        }
        if (remaining != 0) throw new IllegalStateException("Native allocation total changed");
        return result;
    }
    private String entityId(GameEntityView entity) {
        if (entity instanceof CardView card) return "card-" + card.getId();
        if (entity instanceof PlayerView player) {
            return session.game.getRegisteredPlayers().stream().filter(p -> p.getView().equals(player))
                    .map(session::playerId).findFirst().orElseThrow(() -> new IllegalArgumentException("Unknown native player"));
        }
        throw new IllegalArgumentException("Unknown native entity");
    }
    private static void requireType(JsonObject response, String expected) {
        if (!text(response, "type", "").equals(expected)) throw new IllegalArgumentException("Unexpected response type");
    }
}
