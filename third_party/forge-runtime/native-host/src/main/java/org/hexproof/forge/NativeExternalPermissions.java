// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.card.CardStateName;
import forge.game.Game;
import forge.game.GameActionUtil;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.card.CardCopyService;
import forge.game.card.CardPlayOption;
import forge.game.card.CardState;
import forge.game.player.Player;
import forge.game.spellability.AbilityStatic;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityRestriction;
import forge.game.staticability.StaticAbility;
import forge.game.staticability.StaticAbilityAlternativeCost;
import forge.game.staticability.StaticAbilityContinuous;
import forge.game.staticability.StaticAbilityMode;
import forge.game.zone.PlayerZone;
import forge.game.zone.ZoneType;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Set;

/** Observe the materialized continuous effects and native zone/activator restrictions.
 * The ordinary casting planner may simulate state changes (e.g. timestamp a prototype).
 * Never run it, enumerate optional costs or set an activating player during projection. */
final class NativeExternalPermissions {
    private final EnumMap<ZoneType, List<StaticAbility>> costs = new EnumMap<>(ZoneType.class);
    private final EnumMap<ZoneType, List<StaticAbility>> alternateFaceGrants = new EnumMap<>(ZoneType.class);

    NativeExternalPermissions(Game game) {
        for (Card source : game.getCardsIn(ZoneType.STATIC_ABILITIES_SOURCE_ZONES)) {
            for (StaticAbility ability : source.getStaticAbilities()) {
                if (ability.checkMode(StaticAbilityMode.AlternativeCost) && !source.isImmutable()) {
                    Set<ZoneType> zones = ability.getActiveZone();
                    if (zones != null && zones.size() == 1)
                        costs.computeIfAbsent(zones.iterator().next(), k -> new ArrayList<>()).add(ability);
                }
                if (ability.hasParam("MayPlay") && ability.checkMode(StaticAbilityMode.Continuous)
                        && !ability.hasParam("MayPlayDontGrantZonePermissions")) {
                    // When only the reverse face matches a grant, Forge checks that face at cast
                    // time. Index by origin so a library permission never probes a graveyard.
                    Iterable<ZoneType> zones = ability.hasParam("AffectedZone") ? ZoneType.listValueOf(ability.getParam("AffectedZone"))
                            : ability.hasParam("AffectedDefined") ? List.of(ZoneType.Graveyard, ZoneType.Exile, ZoneType.Library, ZoneType.Command, ZoneType.Sideboard)
                            : List.of();
                    for (ZoneType zone : zones) alternateFaceGrants.computeIfAbsent(zone, k -> new ArrayList<>()).add(ability);
                }
            }
        }
    }

    void collect(Card card, ZoneType zone, Player player, Set<String> operations) {
        boolean ownerMayPlay = SpellAbilityRestriction.allowsZoneOwner(card, player, zone);
        boolean inherentCast = ownerMayPlay && PlayerZone.hasAlternativeZonePlay(card, zone, false);
        boolean inherentLand = ownerMayPlay && PlayerZone.hasAlternativeZonePlay(card, zone, true);
        List<CardPlayOption> permissions = card.mayPlay(player);
        List<StaticAbility> alternatives = costs.getOrDefault(zone, List.of());
        List<StaticAbility> faceGrants = alternateFaceGrants.getOrDefault(zone, List.of());
        CardState current = card.getCurrentState();
        collectFace(card, current, zone, player, inherentCast, inherentLand, permissions, alternatives, faceGrants, operations);
        if (card.isFaceDown() && zone == ZoneType.Exile)
            collectFace(card, card.getState(CardStateName.Original), zone, player, inherentCast, inherentLand, permissions, alternatives, faceGrants, operations);
        if (card.isModal() && card.hasState(CardStateName.Backside))
            collectFace(card, card.getState(CardStateName.Backside), zone, player, inherentCast, inherentLand, permissions, alternatives, faceGrants, operations);
        if (card.getCurrentStateName() == CardStateName.Original && card.hasState(CardStateName.Secondary))
            collectFace(card, card.getState(CardStateName.Secondary), zone, player, inherentCast, inherentLand, permissions, alternatives, faceGrants, operations);
    }

    private static void collectFace(Card card, CardState face, ZoneType zone, Player player, boolean inherentCast, boolean inherentLand,
            List<CardPlayOption> permissions, List<StaticAbility> alternatives, List<StaticAbility> faceGrants,
            Set<String> operations) {
        Card testedFace = null;
        for (SpellAbility route : face.getSpellAbilities()) {
            if (route.isTrigger() || route.isReplacementAbility() || route.isSuppressed() || route.isAdventure() && card.isOnAdventure()) continue;
            // Forge exposes special actions (e.g. taking a companion) through the same
            // priority input as activated abilities; an AbilityStatic doesn't use the stack.
            boolean ability = route.isActivatedAbility() || route instanceof AbilityStatic;
            String operation = route.isLandAbility() ? "playLand" : route.isSpell() ? "cast" : ability ? "activateAbility" : null;
            if (operation == null || operations.contains(operation)) continue;
            boolean primary = face == card.getCurrentState();
            if (!primary && !route.isSpell() && !route.isLandAbility()) continue;
            var limits = route.getRestrictions();
            if (limits.checkZoneRestrictions(card, route, player) && limits.checkActivatorRestrictions(card, route, player)) {
                operations.add(operation);
                continue;
            }
            if (ability && !route.isLandAbility()) continue;
            if (route.isBasicSpell() && (route.isLandAbility() ? inherentLand : inherentCast)) {
                operations.add(operation);
                continue;
            }
            if (route.isBasicSpell() && !alternatives.isEmpty() && SpellAbilityRestriction.allowsZoneOwner(card, player, zone)
                    && alternatives.stream().anyMatch(st -> StaticAbilityAlternativeCost.grantsZone(st, route, card, player, zone))) {
                operations.add(operation);
                continue;
            }
            if (permissions.isEmpty() && (primary || faceGrants.isEmpty())) continue;
            if (testedFace == null) testedFace = primary ? card : detachedFace(card, face);
            if (hasGrant(testedFace, route, player, permissions, primary ? List.of() : faceGrants))
                operations.add(operation);
        }
    }

    private static boolean hasGrant(Card face, SpellAbility route, Player player,
            List<CardPlayOption> permissions, List<StaticAbility> faceGrants) {
        for (CardPlayOption option : permissions) {
            if (!option.grantsZonePermissions()) continue;
            StaticAbility ability = option.getAbility();
            if (GameActionUtil.mayPlayAllowsRoute(route, ability, option.getPayManaCost() == CardPlayOption.PayManaCost.NO)
                    && ability.matchesValidParam("Affected", face) && matchesRoute(ability, route, player)) return true;
        }
        for (StaticAbility grant : faceGrants) {
            if (!grant.checkConditions() || !GameActionUtil.mayPlayAllowsRoute(route, grant, grant.hasParam("MayPlayWithoutManaCost"))
                    || !matchesRoute(grant, route, player)
                    || grant.hasParam("MayPlayLimit") && grant.getMayPlayTurn() >= Integer.parseInt(grant.getParam("MayPlayLimit"))
                    || !StaticAbilityContinuous.mayPlayPlayers(grant, face).contains(player)) continue;
            if (StaticAbilityContinuous.getAffectedCards(grant, new CardCollection(face)).contains(face)) return true;
        }
        return false;
    }

    private static boolean matchesRoute(StaticAbility grant, SpellAbility route, Player player) {
        // A ValidSA expression can inspect the prospective activator. Only explicit restrictions
        // need an LKI view; preserve the live ability, its ID and the game's tracker.
        return !grant.hasParam("ValidSA") || grant.matchesValidParam("ValidSA", route.copy(route.getHostCard(), player, true));
    }

    private static Card detachedFace(Card card, CardState face) {
        Card copy = CardCopyService.getLKICopy(card);
        CardStateName name = face.getStateName();
        if (!copy.hasState(name)) {
            copy.addAlternateState(name, false);
            copy.getState(name).copyFrom(face, true);
        }
        copy.setState(name, false);
        copy.setLKICMC(-1);
        return copy;
    }
}
