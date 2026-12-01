// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"encoding/hex"
	"hexproof/server/internal/protocol"
	"hexproof/server/internal/rulesengine/forge"
)

// Native code identifies a particular mandatory callback. Verify its complete,
// projected response shape again before providing any current response IDs.
func forcedRulesDecision(prompt protocol.RulesPrompt, view forge.PromptView, snapshot *forge.GameView) *protocol.RulesForcedResponse {
	if !prompt.Supported || prompt.RevealChoice || prompt.SearchKind != "" || prompt.IncludesOtherZones || prompt.GraveyardOrExile || len(prompt.Options) != 0 {
		return nil
	}
	if prompt.Cancellable {
		if view.ForcedSelection != "target" || view.ForcedCastID == "" || snapshot == nil ||
			snapshot.PendingCast == nil || snapshot.PendingCast.ID != view.ForcedCastID {
			return nil
		}
	} else if view.ForcedCastID != "" {
		return nil
	}
	answer := &protocol.RulesForcedResponse{ResponseID: "$submit"}
	switch {
	case prompt.Kind == "chooseBoardTargets" && (view.ForcedSelection == "target" || view.ForcedSelection == "objects"):
		if prompt.Minimum < 1 || prompt.Maximum != prompt.Minimum || len(prompt.Targets) != prompt.Maximum ||
			view.ForcedSelection == "target" && prompt.Maximum != 1 ||
			view.ForcedSelection == "objects" && !prompt.UnorderedSelection {
			return nil
		}
		for _, target := range prompt.Targets {
			if target.Selected {
				return nil
			}
			answer.TargetIDs = append(answer.TargetIDs, target.ResponseID)
		}
	case prompt.Kind == "chooseCards" && view.ForcedSelection == "objects":
		if !prompt.UnorderedSelection || prompt.CardMinimum < 1 || prompt.CardMinimum != prompt.CardMaximum || len(prompt.Cards) != prompt.CardMaximum {
			return nil
		}
		for _, card := range prompt.Cards {
			if card.ReadOnly || card.Selected {
				return nil
			}
			answer.CardIDs = append(answer.CardIDs, card.ID)
		}
	case prompt.Kind == "chooseFromSelection" && view.ForcedSelection == "scalar":
		if len(prompt.Choices) != 1 || prompt.Choices[0].CanRepeat || prompt.Choices[0].Weight != 1 || prompt.ChoiceMinimum != 1 || prompt.ChoiceMaximum != 1 {
			return nil
		}
		answer.ChoiceIDs = []string{prompt.Choices[0].ResponseID}
	default:
		return nil
	}
	return answer
}

// Source IDs may only name actual visible permanents in the recipient's game
// projection. Missing source or ability evidence keeps the order manual.
func projectTriggerEvidence(prompt *protocol.RulesPrompt, view forge.PromptView, game forgeRoomGame, snapshot forge.GameView) {
	index, err := forge.PlayerIndexFromID(view.OrderOwnerID)
	seat, mapped := game.playerToSeat[index]
	if _, present := forgePlayerByID(snapshot.Players, view.OrderOwnerID); !present || err != nil || !mapped {
		return
	}
	prompt.OrderControllerSeat = &seat
	complete := len(view.OrderItems) > 1
	sourceKeys := make(map[string]bool)
	semanticKeys := make(map[string]bool)
	for i, item := range view.OrderItems {
		source := false
		for _, zone := range snapshot.Zones {
			if zone.Zone != "battlefield" {
				continue
			}
			for _, card := range zone.Cards {
				if item.SourceID != "" && card.ID == item.SourceID && card.ControllerID == view.OrderOwnerID &&
					card.Visibility == "visible" && !card.FaceDown && card.Identity != nil && card.Identity.Name == item.Name {
					prompt.OrderItems[i].SourceID = item.SourceID
					source = true
					break
				}
			}
		}
		if source && validTriggerDigest(item.TriggerKey) {
			prompt.OrderItems[i].TriggerKey = item.TriggerKey
			semanticKeys[item.TriggerKey] = true
			sourceKeys[item.SourceID] = true
		} else {
			complete = false
		}
	}
	if complete && validTriggerDigest(view.OrderContext) {
		prompt.OrderContext = view.OrderContext
		prompt.OrderInterchangeable = view.OrderInterchangeable && len(sourceKeys) == 1 && len(semanticKeys) == 1
		if len(semanticKeys) == len(view.OrderItems) && validTriggerDigest(view.OrderProfileContext) {
			prompt.OrderProfileContext = view.OrderProfileContext
		}
	}
}

func validTriggerDigest(value string) bool {
	if len(value) != 64 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}
