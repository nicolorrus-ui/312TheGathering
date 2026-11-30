// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.ai.ComputerUtilAbility;
import forge.ai.ComputerUtilMana;
import forge.ai.PlayerControllerAi;
import forge.card.CardType;
import forge.game.GameActionUtil;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.cost.CostTap;
import forge.game.keyword.Keyword;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.staticability.StaticAbilityLayer;
import forge.game.staticability.StaticAbilityMode;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/** A conservative priority hint, using the same native candidates as card selection. */
final class NativePriority {
    private static final Set<String> STACK_KINDS = Set.of("Spell", "Ability", "Activated", "Triggered", "SpellAbility");
    private static final Set<String> KEYWORD_GRANT_PARAMS = Set.of(
            "Mode", "Affected", "AffectedZone", "EffectZone", "Description", "AddKeyword");
    private static final Set<String> PAYMENT_KEYWORDS = Set.of(
            Keyword.IMPROVISE.toString(), Keyword.CONVOKE.toString(), Keyword.DELVE.toString());
    private NativePriority() { }

    static boolean hasPossibleTargets(SpellAbility ability) {
        if (!ability.isSpell()) return true;
        try {
            if (ability.getApi() == ApiType.Charm && ability.hasParam("Choices")
                    && "1".equals(ability.getParamOrDefault("CharmNum", "1"))
                    && "1".equals(ability.getParamOrDefault("MinCharmNum", "1"))) {
                // Exactly one mode is required. Each mode can independently
                // supply it, including a mode with no targets.
                var modes = ability.getAdditionalAbilityList("Choices");
                if (modes != null && !modes.isEmpty())
                    return modes.stream().anyMatch(mode -> canChooseTargets(ability, mode));
            }
            return canChooseTargets(ability, ability);
        } catch (RuntimeException uncertain) {
            return true;
        }
    }

    private static boolean canChooseTargets(SpellAbility spell, SpellAbility ability) {
        // A linked target can depend on preceding choices. Check only the
        // first target clause of the spell (or the single mode under review).
        if (!ability.usesTargeting() || ability.isDividedAsYouChoose() || !ability.getTargets().isEmpty())
            return true;
        var restrictions = ability.getTargetRestrictions();
        // Nonliteral minimums may change when costs or values are announced.
        int minimum = Math.min(Integer.parseInt(restrictions.getMinTargets()), ability.getMinTargets());
        if (minimum <= 0) return true;
        var zones = restrictions.getZone();
        var host = spell.getHostCard();
        var game = host.getGame();
        boolean stackOnly = zones.equals(List.of(ZoneType.Stack));
        // The spell being cast cannot itself supply one of its targets.
        if (stackOnly && game.getStack().size() < minimum) return false;
        if (stackOnly && ability.hasParam("TargetType")) {
            String[] kinds = ability.getParam("TargetType").split(",");
            if (Arrays.stream(kinds).allMatch(STACK_KINDS::contains)) {
                int matching = 0;
                for (var instance : game.getStack()) {
                    var object = instance.getSpellAbility();
                    if (object instanceof WrappedAbility wrapped) object = wrapped.getWrappedAbility();
                    if (object.isValid(kinds, ability.getActivatingPlayer(), host, ability)) matching++;
                }
                // Changing a card's characteristics cannot turn an existing
                // activated/triggered ability into a spell on the stack.
                if (matching < minimum) return false;
            }
        }
        if (spell.hasParam("Announce") || spell.hasParam("AnnounceType")
                || ability.hasParam("TargetingPlayer") || ability.hasParam("TargetingPlayerControls")
                || (spell.getPayCosts() != null && spell.getPayCosts().hasXInAnyCostPart())
                || host.isFaceDown() || host.getZone() == null
                || (host.getZone().getZoneType().isHidden() && !host.isInZone(ZoneType.Hand))
                || spell.isBestow() || spell.isCastFaceDown()
                || (spell.getCardStateName() != null && spell.getCardStateName() != host.getCurrentStateName()))
            return true;
        if (stackOnly) {
            // TargetSelection uses stack instances, including activated/triggered
            // abilities. Whether a counter effect will succeed is immaterial.
            int available = 0;
            for (var instance : game.getStack())
                if (ability.canTargetSpellAbility(instance.getSpellAbility()) && ++available >= minimum) return true;
            // More elaborate stack predicates can depend on the source's zone or
            // the contents of its controller's hand/graveyard during casting.
            if (!simpleStackTypes(ability)) return true;
        } else {
            if (zones.stream().anyMatch(ZoneType::isHidden)
                    || (zones.contains(ZoneType.Stack) && !game.getStack().isEmpty())
                    || (zones.contains(ZoneType.Exile) && game.getCardsIn(ZoneType.Exile).stream()
                            .anyMatch(Card::isFaceDown))) return true;
            if (restrictions.getAllCandidates(ability).size() >= minimum) return true;
            // Widen each Forge restriction to its object type. Power, protection,
            // hand size and other properties may change as the spell leaves its
            // zone. A Reprisal can target Gathan Raiders once its caster is hellbent.
            if (Arrays.stream(restrictions.getValidTgts()).anyMatch(type -> type.startsWith("!") && type.contains(".")))
                return true;
            String[] types = Arrays.stream(restrictions.getValidTgts()).map(type -> {
                int property = type.indexOf('.');
                return property < 0 || negatedCardType(type, property) ? type : type.substring(0, property);
            }).toArray(String[]::new);
            var player = ability.getActivatingPlayer();
            int possible = 0;
            for (var candidate : game.getPlayers())
                if (candidate.isValid(types, player, host, ability) && ++possible >= minimum) return true;
            for (var candidate : game.getCardsIn(zones))
                if (candidate.isValid(types, player, host, ability) && ++possible >= minimum) return true;
        }
        // A conditional continuous effect can become active during the move to
        // the stack. Inspect its potential zones without testing today's condition.
        if (mayChangeTargetTypes(host, zones, true)) return true;
        for (var source : game.getCardsIn(ZoneType.STATIC_ABILITIES_SOURCE_ZONES))
            if (source != host && mayChangeTargetTypes(source, zones, false)) return true;
        return false;
    }

    private static boolean mayChangeTargetTypes(Card source, List<ZoneType> zones, boolean movingToStack) {
        if (source.isFaceDown() && source.isInZone(ZoneType.Exile)) return false;
        for (var ability : source.getStaticAbilities()) {
            if (!ability.getMode().contains(StaticAbilityMode.Continuous)) continue;
            // StaticAbility.zonesCheck defaults to the battlefield and exempts
            // characteristic-defining abilities. Only the caster's spell moves.
            var activeZones = ability.getActiveZone();
            boolean activeHere = activeZones == null ? source.isInPlay()
                    : source.getZone() != null && activeZones.contains(source.getZone().getZoneType());
            if (!ability.isCharacteristicDefining() && !activeHere
                    && !(movingToStack && activeZones != null && activeZones.contains(ZoneType.Stack))) continue;
            var layers = ability.getLayers();
            if (!layers.contains(StaticAbilityLayer.COPY) && !layers.contains(StaticAbilityLayer.TYPE)
                    && !layers.contains(StaticAbilityLayer.TEXT) && !layers.contains(StaticAbilityLayer.ABILITIES))
                continue;
            // A plain grant of a payment keyword (e.g. Inspiring Statuary) cannot
            // change card types or targeting text, whether its recipient gains
            // or loses that payment option while the spell is being cast.
            if (ability.hasParam("AddKeyword") && PAYMENT_KEYWORDS.contains(ability.getParam("AddKeyword"))
                    && KEYWORD_GRANT_PARAMS.containsAll(ability.getMapParams().keySet())) continue;
            var affected = ZoneType.listValueOf(ability.getParamOrDefault("AffectedZone", "Battlefield"));
            if (affected.contains(ZoneType.Stack) || !Collections.disjoint(affected, zones)) return true;
        }
        return false;
    }

    private static boolean negatedCardType(String type, int property) {
        return type.startsWith(".non", property) && CardType.CoreType.isValidEnum(type.substring(property + 4));
    }

    private static boolean simpleStackTypes(SpellAbility ability) {
        if (ability.hasParam("TargetsWithControllerProperty") || ability.hasParam("TargetValidTargeting")
                || ability.getParamOrDefault("TargetType", "").contains(".")) return false;
        return Arrays.stream(ability.getTargetRestrictions().getValidTgts()).allMatch(type ->
                type.equals("Card") || type.equals("Emblem") || CardType.CoreType.isValidEnum(type)
                || (type.startsWith("Card.") && negatedCardType(type, 4)));
    }

    static boolean autoPassEligible(Player player, List<SpellAbility> abilities) {
        // Floating mana is an intentional resource decision, even without a payable spell.
        if (!player.getManaPool().isEmpty()) return false;
        long deadline = System.nanoTime() + 150_000_000L;
        AtomicBoolean eligible = new AtomicBoolean(false);
        try {
            // Forge's AvailableActions uses this controller scope too: cost-adjustment
            // prediction must not open a human payment/amount choice.
            player.runWithController(() -> eligible.set(noAvailableAction(player, abilities, deadline)),
                    new PlayerControllerAi(player.getGame(), player, player.getOriginalLobbyPlayer()));
        } catch (RuntimeException error) {
            // An uncertain predictive check must keep the player's priority window.
            return false;
        }
        return eligible.get() && System.nanoTime() < deadline;
    }

    private static boolean noAvailableAction(Player player, List<SpellAbility> abilities, long deadline) {
        boolean uncertainManaSources = abilities.stream().filter(SpellAbility::isManaAbility)
                .anyMatch(ability -> !ability.getHostCard().getType().isBasicLand()
                        || ability.getHostCard().isCreature() || ability.getHostCard().isEnchanted()
                        || ability.getSubAbility() != null || !ability.getHostCard().getTriggers().isEmpty()
                        || ability.getPayCosts() == null
                        || ability.getPayCosts().getCostParts().stream().anyMatch(cost -> !(cost instanceof CostTap)));
        for (SpellAbility ability : abilities) {
            if (System.nanoTime() >= deadline) return false;
            if (ability.isManaAbility()) continue;
            // Native selection also admits optional/alternative payments. A base-cost
            // estimate cannot rule these out before those choices have been made.
            if (ability.isOffering() || ability.isEmerge() || ability.hasParam("AlternateCost")
                    || !GameActionUtil.getOptionalCostValues(ability).isEmpty()) return false;
            // The upstream AI payment predictor can refuse sacrifices, filter sources,
            // life payments, and additional resource choices for strategic reasons.
            // Only use its negative result for ordinary payments from basic lands.
            // A positive estimate still preserves priority with any kind of source.
            boolean uncertainCost = ability.hasParam("TapCreaturesForMana")
                    || ability.getMaxWaterbend() != null || ability.hasParam("AIPhyrexianPayment")
                    || ability.getHostCard().hasKeyword(Keyword.CONVOKE)
                    || ability.getHostCard().hasKeyword(Keyword.IMPROVISE)
                    || ability.getHostCard().hasKeyword(Keyword.DELVE)
                    || ability.getHostCard().hasKeyword(Keyword.ASSIST)
                    || (ability.getPayCosts() != null && ability.getPayCosts().getTotalMana().hasPhyrexian())
                    || player.hasKeyword("PayLifeInsteadOf:B");
            if (uncertainCost) return false;
            // Targets on a later sub-ability can depend on an earlier effect resolving.
            for (SpellAbility sub = ability.getSubAbility(); sub != null; sub = sub.getSubAbility())
                if (sub.usesTargeting()) return false;
            if ((ability.isSpell() || ComputerUtilAbility.isFullyTargetable(ability))
                    && (ability.getPayCosts() == null || !ability.getPayCosts().hasManaCost()
                        || ComputerUtilMana.canPayManaCost(ability, player, 0, false))) return false;
            if (uncertainManaSources) return false;
        }
        return true;
    }
}
