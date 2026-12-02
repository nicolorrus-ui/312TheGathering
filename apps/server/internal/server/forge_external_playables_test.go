// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"encoding/json"
	"reflect"
	"strings"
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

func TestForgeSideboardStaysWithOwnerAcrossProjections(t *testing.T) {
	game := forgeRoomGame{gameID: "g", playerToSeat: map[int]int{0: 2, 1: 0}}
	// Exercise the transport boundary even if a native host sends both lists
	// and tries to link the private objects from a public stack entry.
	view := forge.GameView{GameID: "g", ActivePlayerID: "player-0", PriorityPlayerID: "player-0"}
	grant := func(id, player string) forge.ExternalPlayableView {
		return forge.ExternalPlayableView{ID: id + ":17", PlayerID: player, ObjectID: id, Zone: "sideboard", Operations: []string{"cast"}}
	}
	for _, entry := range []struct{ player, id, name string }{
		{"player-0", "card-71", "Pyroblast"}, {"player-1", "card-82", "Hydroblast"},
	} {
		view.Zones = append(view.Zones, forge.ZoneView{OwnerID: entry.player, Zone: "sideboard", Count: 1, Cards: []forge.CardView{
			{ID: entry.id, Visibility: "visible", Identity: &forge.CardIdentityView{Name: entry.name}},
		}})
		view.ExternalPlayables = append(view.ExternalPlayables, grant(entry.id, entry.player))
	}
	view.ExternalPlayables = append(view.ExternalPlayables, grant("card-82", "player-0"))
	view.Stack = []forge.StackObjectView{{ID: "stack-1", ControllerID: "player-0", Targets: []forge.StackTargetView{
		{Kind: "card", ID: "card-71"}, {Kind: "card", ID: "card-82"},
	}}}
	view.CardMoves = []forge.CardMoveView{{ID: 3, From: forge.MoveEndView{Zone: "hand", PlayerID: "player-1", ObjectID: "card-82"},
		To: forge.MoveEndView{Zone: "sideboard", PlayerID: "player-1", ObjectID: "card-82"}}}
	owners := make(map[int]protocol.RulesGameSnapshot)
	for _, test := range []struct {
		seat, moves           int
		own, other, otherName string
	}{
		{0, 1, "card-82", "card-71", "Pyroblast"}, {2, 0, "card-71", "card-82", "Hydroblast"},
	} {
		owner, err := normalizeForgeSnapshotForSeat("ROOM", game, view, test.seat)
		if err != nil {
			t.Fatal(err)
		}
		if len(owner.Zones) != 1 || owner.Zones[0].OwnerSeat != test.seat || owner.Zones[0].Cards[0].ID != test.own ||
			len(owner.ExternalPlayables) != 1 || owner.ExternalPlayables[0].ObjectID != test.own {
			t.Fatalf("seat %d received the wrong zone or permissions: %+v", test.seat, owner)
		}
		if len(owner.CardMoves) != test.moves {
			t.Fatalf("wrong hidden-to-hidden move projection for seat %d: %+v", test.seat, owner.CardMoves)
		}
		raw, _ := json.Marshal(owner)
		if strings.Contains(string(raw), test.other) || strings.Contains(string(raw), test.otherName) {
			t.Fatalf("another sideboard leaked to seat %d: %s", test.seat, raw)
		}
		owners[test.seat] = owner
	}
	public, err := normalizeForgeSnapshot("ROOM", game, view)
	if err != nil {
		t.Fatal(err)
	}
	for _, showHands := range []bool{false, true} {
		watch := rulesSpectatorSnapshot(public, owners, showHands)
		if len(watch.Zones) != 0 || len(watch.ExternalPlayables) != 0 || len(watch.CardMoves) != 0 || len(watch.Stack[0].Targets) != 0 {
			t.Fatalf("public snapshot included private sideboard data: %+v", watch)
		}
	}
	// A reconnect builds from the current native state. A card leaving the
	// sideboard must disappear even if an older action grant is still present.
	view.Zones[0].Cards, view.Zones[0].Count = nil, 0
	resumed, err := normalizeForgeSnapshotForSeat("ROOM", game, view, 2)
	if err != nil || len(resumed.Zones) != 1 || resumed.Zones[0].Count != 0 || len(resumed.ExternalPlayables) != 0 {
		t.Fatalf("stale sideboard on resume: %+v %v", resumed, err)
	}
}
