// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"slices"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/rulesengine/forge"
)

// Join permissions to the same recipient's already-redacted zone projection.
// A permission never provides a new way to disclose a hidden face or source.
func projectedExternalPlayables(grants []forge.ExternalPlayableView, zones []protocol.RulesZoneState,
	viewerSeat int, seatForID func(string) (int, error)) []protocol.RulesExternalPlayable {
	type locatedCard struct {
		card protocol.RulesCardState
		zone string
	}
	visible := make(map[string]locatedCard)
	for _, zone := range zones {
		for _, card := range zone.Cards {
			if card.ID != "" && card.Visible && card.Identity != nil {
				visible[card.ID] = locatedCard{card, zone.Zone}
			}
		}
	}
	var result []protocol.RulesExternalPlayable
	seen := make(map[string]bool)
	for _, grant := range grants {
		seat, err := seatForID(grant.PlayerID)
		if err != nil || seat != viewerSeat || grant.ID == "" || seen[grant.ObjectID] {
			continue
		}
		object, ok := visible[grant.ObjectID]
		if !ok || object.zone != grant.Zone || object.zone == "hand" || object.zone == "battlefield" || object.zone == "stack" {
			continue
		}
		entry := protocol.RulesExternalPlayable{ID: grant.ID, ObjectID: grant.ObjectID, Zone: object.zone,
			PermissionSeat: seat, Card: object.card, ManaCost: grant.ManaCost}
		if object.zone == "exile" && entry.Card.FaceDown {
			// This private entry shows the face Forge authorized for its viewer.
			// The original zone retains the physical object's face-down state.
			entry.Card.FaceDown = false
			entry.Card.TypeLine = grant.TypeLine
			entry.Card.Oracle = grant.Oracle
		}
		for _, kind := range grant.Operations {
			switch kind {
			case "cast", "playLand", "activateAbility":
				if !slices.Contains(entry.Operations, kind) {
					entry.Operations = append(entry.Operations, kind)
				}
			}
		}
		if len(entry.Operations) == 0 {
			continue
		}
		if source, ok := visible[grant.PreparedSourceID]; ok && source.zone == "battlefield" {
			entry.PreparedSourceID = grant.PreparedSourceID
		}
		seen[grant.ObjectID] = true
		result = append(result, entry)
	}
	return result
}
