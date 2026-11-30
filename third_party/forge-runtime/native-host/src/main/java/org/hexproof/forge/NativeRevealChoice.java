// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors
package org.hexproof.forge;

import forge.game.ability.ApiType;
import forge.game.spellability.SpellAbility;

/** The rules instruction, rather than the current number of candidates, determines
 * whether a card disclosure belongs to a selection. A reveal sent to another
 * seat during that instruction retains the same semantics and its own audience. */
final class NativeRevealChoice {
    private NativeRevealChoice() {}

    static boolean includesSelection(SpellAbility source) {
        if (source == null || source.getApi() == null) return false;
        return switch (source.getApi()) {
            case Dig -> selectsDugCards(source) || followsWithCardChoice(source);
            case Discard -> {
                String mode = source.getParamOrDefault("Mode", "");
                yield (mode.startsWith("Reveal") || mode.startsWith("Look")) && mode.endsWith("Choose");
            }
            case Reveal -> !source.hasParam("Random") && !source.hasParam("RevealDefined") && !source.hasParam("RevealAllValid")
                    || followsWithCardChoice(source);
            case PeekAndReveal, RevealHand -> followsWithCardChoice(source);
            case DigUntil -> source.hasParam("OptionalFoundMove") || followsWithCardChoice(source);
            case DigMultiple, ChooseCard -> true;
            case TwoPiles, MultiplePiles -> source.hasParam("DefinedCards") || source.hasParam("DefinedPiles");
            case NameCard -> source.hasParam("ChooseFromDefinedCards");
            case ChangeZone -> !source.hasParam("Defined") && !source.hasParam("Random")
                    && (source.hasParam("Chooser") || source.getParamOrDefault("Origin", "").contains("Library"));
            default -> false;
        };
    }

    private static boolean selectsDugCards(SpellAbility dig) {
        String change = dig.getParamOrDefault("ChangeNum", "1");
        if (dig.hasParam("RandomChange") || change.equalsIgnoreCase("All") || change.equals("0")) return false;
        if (change.equalsIgnoreCase("Any") || dig.hasParam("Optional") || dig.hasParam("WithTotalCMC")
                || dig.hasParam("ForEachColorPair") || dig.hasParam("WithDifferentPowers")) return true;
        // Fixed instructions can automatically move every matching card (e.g.
        // "reveal the top card and put it back"), even without ChangeNum$ All.
        // Compare the script counts, never the size of today's legal candidate list.
        try {
            return Integer.parseInt(change) < Integer.parseInt(dig.getParamOrDefault("DigNum", "1"));
        } catch (NumberFormatException variableCount) {
            return true;
        }
    }

    // A search or an ordinary public-zone selection can itself reveal a result
    // without making *every* earlier board-object choice a reveal dialog.
    static boolean selectingDisclosedCards(SpellAbility source) {
        if (source == null || source.getApi() == null) return false;
        return switch (source.getApi()) {
            case Dig, DigMultiple, Reveal -> includesSelection(source);
            case TwoPiles, MultiplePiles -> source.hasParam("DefinedCards") && fromDisclosure(source);
            case ChooseCard -> source.hasParam("Reveal") || source.hasParam("Choices") && source.getParam("Choices").contains("IsImprinted")
                    || fromDisclosure(source);
            case ChangeZone -> source.hasParam("Reveal") || fromDisclosure(source);
            default -> false;
        };
    }

    private static boolean fromDisclosure(SpellAbility source) {
        for (SpellAbility parent = source.getParent(); parent != null; parent = parent.getParent()) {
            ApiType api = parent.getApi();
            if (api == ApiType.RevealHand || api == ApiType.PeekAndReveal || api == ApiType.Dig
                    || api == ApiType.ChangeZone && parent.hasParam("Reveal")) return true;
        }
        return false;
    }

    private static boolean followsWithCardChoice(SpellAbility reveal) {
        for (SpellAbility step = reveal.getSubAbility(); step != null; step = step.getSubAbility()) {
            if ((step.getApi() == ApiType.TwoPiles || step.getApi() == ApiType.MultiplePiles) && includesSelection(step)) return true;
            if (step.getApi() == ApiType.ChooseCard || step.getApi() == ApiType.NameCard && step.hasParam("ChooseFromDefinedCards"))
                return true;
            if (step.getApi() == ApiType.ChangeZone && !step.hasParam("Defined") && step.hasParam("Chooser"))
                return true;
            if (step.getApi() == ApiType.RepeatEach || step.getApi() == ApiType.Repeat) {
                SpellAbility repeated = step.getAdditionalAbility("RepeatSubAbility");
                if (repeated != null && includesSelection(repeated)) return true;
            }
        }
        return false;
    }
}
