// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"reflect"
	"testing"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/rulesengine/forge"
)

func TestForgeExternalPermissionsAreJoinedToTheCurrentViewerAndZone(t *testing.T) {
	game := forgeRoomGame{gameID: "g", playerToSeat: map[int]int{0: 2, 1: 0}}
	card := func(id, name string) forge.CardView {
		return forge.CardView{ID: id, Visibility: "visible", Identity: &forge.CardIdentityView{Name: name}}
	}
	view := forge.GameView{GameID: "g", ActivePlayerID: "player-1", PriorityPlayerID: "player-1", Zones: []forge.ZoneView{
		{Zone: "exile", OwnerID: "player-1", Cards: []forge.CardView{
			card("spell-1", "Ancestral Recall"), card("spell-2", "Ancestral Recall"),
			{ID: "face-down", Visibility: "hidden", Identity: &forge.CardIdentityView{Name: "SECRET"}},
		}},
		{Zone: "battlefield", OwnerID: "player-0", Cards: []forge.CardView{card("source-1", "Emeritus of Ideation")}},
		{Zone: "hand", OwnerID: "player-0", Cards: []forge.CardView{card("in-hand", "Island")}},
	}}
	grant := func(object, zone string) forge.ExternalPlayableView {
		return forge.ExternalPlayableView{ID: object + ":19", ObjectID: object, PlayerID: "player-0", Zone: zone,
			Operations: []string{"cast", "activateAbility", "cast", "private-unknown"}, ManaCost: "{U}", PreparedSourceID: "source-1"}
	}
	view.ExternalPlayables = []forge.ExternalPlayableView{grant("spell-1", "exile"), grant("spell-2", "exile"),
		grant("spell-1", "exile"), grant("face-down", "exile"), grant("source-1", "battlefield"), grant("in-hand", "hand"),
		grant("in-hand", "graveyard"), grant("forgotten", "library")}
	view.ExternalPlayables[1].PreparedSourceID = "face-down"
	view.Zones[0].Cards[1].FaceDown = true
	view.ExternalPlayables[1].TypeLine = "Instant"
	view.ExternalPlayables[1].Oracle = "An authorized printed face"

	owner, err := normalizeForgeSnapshotForSeat("ROOM", game, view, 2)
	if err != nil || len(owner.ExternalPlayables) != 2 {
		t.Fatalf("expected two independent usable objects: %+v, %v", owner.ExternalPlayables, err)
	}
	first, second := owner.ExternalPlayables[0], owner.ExternalPlayables[1]
	if first.Card.ID != "spell-1" || first.Card.OwnerSeat != 0 || first.PermissionSeat != 2 || first.ManaCost != "{U}" ||
		first.PreparedSourceID != "source-1" || first.ID == second.ID || second.PreparedSourceID != "" ||
		second.Card.FaceDown || second.Card.TypeLine != "Instant" || second.Card.Oracle != "An authorized printed face" ||
		!owner.Zones[0].Cards[1].FaceDown || owner.Zones[0].Cards[1].Oracle != "" ||
		!reflect.DeepEqual(first.Operations, []string{"cast", "activateAbility"}) {
		t.Fatalf("permission joined the wrong seat, source, object or action: %+v, %+v", first, second)
	}
	for _, seat := range []int{-1, 0} {
		other, err := normalizeForgeSnapshotForSeat("ROOM", game, view, seat)
		if err != nil || len(other.ExternalPlayables) != 0 {
			t.Fatalf("seat %d received private permissions: %+v, %v", seat, other.ExternalPlayables, err)
		}
		if seat < 0 {
			watch := rulesSpectatorSnapshot(other, map[int]protocol.RulesGameSnapshot{2: owner}, true)
			if len(watch.ExternalPlayables) != 0 {
				t.Fatal("the spectator hand opt-in leaked private permissions")
			}
		}
	}
	view.Zones[0].Cards = nil
	fresh, err := normalizeForgeSnapshotForSeat("ROOM", game, view, 2)
	if err != nil || len(fresh.ExternalPlayables) != 0 {
		t.Fatalf("objects that left their origin remained playable: %+v, %v", fresh.ExternalPlayables, err)
	}
}
