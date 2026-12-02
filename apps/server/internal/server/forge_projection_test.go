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

func TestForgePermanentRelationshipsArePublicAndCurrent(t *testing.T) {
	game := forgeRoomGame{gameID: "relations", playerToSeat: map[int]int{0: 0, 1: 1}}
	view := forge.GameView{GameID: "relations", ActivePlayerID: "player-0", PriorityPlayerID: "player-1",
		Players: []forge.PlayerView{{ID: "player-0", ManaPool: map[string]int{"C": 3, "G": 1}}, {ID: "player-1"}},
		Zones: []forge.ZoneView{
			{Zone: "battlefield", OwnerID: "player-0", Count: 3, Cards: []forge.CardView{
				{ID: "attacker", Attacking: true, FaceDown: true, AttackingTarget: "hand", AttackingPlayer: "player-1"},
				{ID: "aura", AttachedTo: "attacker"},
				{ID: "walker-attacker", Attacking: true, AttackingTarget: "blocker", AttackingPlayer: "player-0"}}},
			{Zone: "battlefield", OwnerID: "player-1", Count: 2, Cards: []forge.CardView{
				{ID: "blocker", Blocking: []string{"attacker", "attacker", "hand", "missing", "blocker"}},
				{ID: "equipment", AttachedTo: "hand"}}},
			{Zone: "hand", OwnerID: "player-0", Count: 1, Cards: []forge.CardView{
				{ID: "hand", AttachedTo: "attacker", Blocking: []string{"attacker"}}}}}}
	snapshot, err := normalizeForgeSnapshot("ROOM", game, view)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(snapshot.Zones[1].Cards[0].Blocking, []string{"attacker"}) ||
		snapshot.Zones[0].Cards[1].AttachedTo != "attacker" {
		t.Fatal("confirmed blocks or public face-down attachment lost")
	}
	if snapshot.Zones[0].Cards[0].Identity != nil || snapshot.Zones[1].Cards[1].AttachedTo != "" ||
		snapshot.Zones[2].Cards[0].AttachedTo != "" || len(snapshot.Zones[2].Cards[0].Blocking) != 0 {
		t.Fatal("relationship disclosed a private card or escaped its battlefield zone")
	}
	attacker := snapshot.Zones[0].Cards[0]
	if attacker.AttackingTarget != "" || attacker.AttackingPlayer == nil || *attacker.AttackingPlayer != 1 {
		t.Fatal("player attack target lost or a private card was used as the defender")
	}
	walker := snapshot.Zones[0].Cards[2]
	if walker.AttackingTarget != "blocker" || walker.AttackingPlayer != nil {
		t.Fatal("permanent attack target lost or replaced by the player")
	}
	if !reflect.DeepEqual(snapshot.Players[0].ManaPool, []protocol.RulesCounter{{Name: "C", Value: 3}, {Name: "G", Value: 1}}) {
		t.Fatal("colorless mana was lost in the public projection")
	}
	view.Zones[0].Cards = view.Zones[0].Cards[1:]
	snapshot, err = normalizeForgeSnapshot("ROOM", game, view)
	if err != nil || len(snapshot.Zones[1].Cards[0].Blocking) != 0 || snapshot.Zones[0].Cards[0].AttachedTo != "" {
		t.Fatal("departed object retained a relationship")
	}
}

func TestForgeAnnotationsRespectPublicStateZones(t *testing.T) {
	game := forgeRoomGame{gameID: "game", playerToSeat: map[int]int{0: 0, 1: 1}}
	choices := []forge.CardAnnotationView{
		{Kind: "namedCard", Value: " Lightning Bolt "}, {Kind: "chosenType", Value: "Elf"},
		{Kind: "chosenColor", Value: "Blue"}, {Kind: "chosenNumber", Value: "0"},
		{Kind: "chosenMode", Value: "Khans"}, {Kind: "namedCard", Value: "  "},
		{Kind: "classLevel", Value: "2"}, {Kind: "dungeonRoom", Value: "Cave Entrance"},
		{Kind: "secretChoice", Value: "SECRET"},
	}
	card := forge.CardView{ID: "needle", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Pithing Needle"}, Annotations: choices}
	for _, test := range []struct {
		name, zone                  string
		visible, faceDown, expected bool
	}{
		{"public", "battlefield", true, false, true},
		{"hidden", "battlefield", false, false, false},
		{"known-face-down", "battlefield", true, true, false},
		{"hand", "hand", true, false, false},
		{"exile", "exile", true, false, false},
		{"command", "command", true, false, false},
		{"hidden-command", "command", false, false, false},
		{"face-down-command", "command", true, true, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			input := card
			input.FaceDown = test.faceDown
			if !test.visible {
				input.Visibility = "hidden"
			}
			view := forge.GameView{GameID: "game", ActivePlayerID: "player-0", PriorityPlayerID: "player-1",
				Players: []forge.PlayerView{{ID: "player-0"}, {ID: "player-1"}},
				Zones:   []forge.ZoneView{{Zone: test.zone, OwnerID: "player-0", Cards: []forge.CardView{input}}}}
			result, err := normalizeForgeSnapshot("ROOM", game, view)
			if err != nil {
				t.Fatal(err)
			}
			var want []protocol.RulesCardAnnotation
			if test.expected {
				want = []protocol.RulesCardAnnotation{{Kind: "namedCard", Value: "Lightning Bolt"},
					{Kind: "chosenType", Value: "Elf"}, {Kind: "chosenColor", Value: "Blue"},
					{Kind: "chosenNumber", Value: "0"}, {Kind: "chosenMode", Value: "Khans"},
					{Kind: "classLevel", Value: "2"}}
			} else if test.name == "command" {
				want = []protocol.RulesCardAnnotation{{Kind: "dungeonRoom", Value: "Cave Entrance"}}
			}
			if got := result.Zones[0].Cards[0].Annotations; !reflect.DeepEqual(got, want) {
				t.Fatalf("unsafe or missing persistent choices: %+v, want %+v", got, want)
			}
		})
	}
}

func TestForgeControlledSeatAndArrivalProjection(t *testing.T) {
	game := forgeRoomGame{gameID: "game", playerToSeat: map[int]int{0: 1, 1: 0}}
	card := forge.CardView{ID: "top", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Forest"},
		Copy: true, EnteredThisTurn: true, SummoningSick: true}
	view := forge.GameView{GameID: "game", ActivePlayerID: "player-0", PriorityPlayerID: "player-0",
		Players: []forge.PlayerView{{ID: "player-0", ControllingPlayerID: "player-1"}, {ID: "player-1"}},
		Zones: []forge.ZoneView{{Zone: "library", OwnerID: "player-0", Count: 40, Cards: []forge.CardView{card}},
			{Zone: "battlefield", OwnerID: "player-0", Count: 1, Cards: []forge.CardView{card}}}}
	snapshot, err := normalizeForgeSnapshot("ROOM", game, view)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.ActiveSeat != 1 || snapshot.Players[1].ControllingSeat == nil || *snapshot.Players[1].ControllingSeat != 0 {
		t.Fatalf("control mapping lost acting seat or controlling seat zero: %+v", snapshot.Players)
	}
	if snapshot.Players[0].ControllingSeat != nil {
		t.Fatal("ordinary player acquired a controller")
	}
	if snapshot.Zones[0].Count != 40 || len(snapshot.Zones[0].Cards) != 1 || snapshot.Zones[0].Cards[0].Identity.Name != "Forest" {
		t.Fatal("permitted library top or hidden count lost")
	}
	if snapshot.Zones[0].Cards[0].Copy || snapshot.Zones[0].Cards[0].EnteredThisTurn || snapshot.Zones[0].Cards[0].SummoningSick {
		t.Fatal("battlefield markers escaped to a hidden zone")
	}
	if !snapshot.Zones[1].Cards[0].Copy || !snapshot.Zones[1].Cards[0].EnteredThisTurn || !snapshot.Zones[1].Cards[0].SummoningSick {
		t.Fatal("public arrival state lost")
	}
	view.Players[0].ControllingPlayerID = "player-9"
	if _, err := normalizeForgeSnapshot("ROOM", game, view); err == nil {
		t.Fatal("unknown controller accepted")
	}
}

func TestForgeChosenCardsJoinOnlyCurrentViewerObjects(t *testing.T) {
	game := forgeRoomGame{gameID: "game", playerToSeat: map[int]int{0: 0}}
	for _, test := range []struct {
		name, zone        string
		visible, faceDown bool
	}{
		{"public", "battlefield", true, false},
		{"hidden", "battlefield", false, false},
		{"face-down", "battlefield", true, true},
		{"hand", "hand", true, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			source := forge.CardView{ID: "bodyguard", Visibility: "visible", FaceDown: test.faceDown,
				Identity:      &forge.CardIdentityView{Name: "Dauntless Bodyguard"},
				ChosenCardIDs: []string{"bear", "secret", "missing", "anonymous", "bear", ""}}
			if !test.visible {
				source.Visibility = "hidden"
			}
			view := forge.GameView{GameID: "game", ActivePlayerID: "player-0", PriorityPlayerID: "player-0",
				Players: []forge.PlayerView{{ID: "player-0"}}, Zones: []forge.ZoneView{
					{Zone: test.zone, OwnerID: "player-0", Cards: []forge.CardView{source}},
					{Zone: "battlefield", OwnerID: "player-0", Cards: []forge.CardView{
						{ID: "bear", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Grizzly Bears"}},
						{ID: "secret", Visibility: "hidden", Identity: &forge.CardIdentityView{Name: "SECRET"}},
						{ID: "anonymous", Visibility: "visible", Identity: &forge.CardIdentityView{}},
					}},
				}}
			snapshot, err := normalizeForgeSnapshot("ROOM", game, view)
			if err != nil {
				t.Fatal(err)
			}
			var want []string
			if test.name == "public" {
				want = []string{"bear"}
			}
			if got := snapshot.Zones[0].Cards[0].ChosenCardIDs; !reflect.DeepEqual(got, want) {
				t.Fatalf("unsafe chosen-card links: %v, want %v", got, want)
			}
		})
	}
}

func TestForgeLinkedExileUsesOnlyVisibleExileObjects(t *testing.T) {
	game := forgeRoomGame{gameID: "game", playerToSeat: map[int]int{0: 0, 1: 1}}
	view := forge.GameView{GameID: "game", ActivePlayerID: "player-0", PriorityPlayerID: "player-1",
		Players: []forge.PlayerView{{ID: "player-0"}, {ID: "player-1"}},
		Zones: []forge.ZoneView{
			{Zone: "battlefield", OwnerID: "player-0", Cards: []forge.CardView{
				{ID: "labyrinth-a", ExiledCardCount: 2, ExiledCardIDs: []string{"visible", "hidden", "hand", "departed", "visible"}},
				{ID: "labyrinth-b"},
			}},
			{Zone: "exile", OwnerID: "player-0", Cards: []forge.CardView{
				{ID: "visible", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Devourer of Destiny"}},
				{ID: "hidden", Visibility: "hidden", Identity: &forge.CardIdentityView{Name: "SECRET"}},
			}},
			{Zone: "hand", OwnerID: "player-0", Cards: []forge.CardView{
				{ID: "hand", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Returned card"}},
			}},
		}}
	snapshot, err := normalizeForgeSnapshot("ROOM", game, view)
	if err != nil {
		t.Fatal(err)
	}
	a, b := snapshot.Zones[0].Cards[0], snapshot.Zones[0].Cards[1]
	if a.ExiledCardCount != 2 || !reflect.DeepEqual(a.ExiledCardIDs, []string{"visible"}) ||
		b.ExiledCardCount != 0 || len(b.ExiledCardIDs) != 0 {
		t.Fatalf("unsafe or misattributed linked exile: %+v / %+v", a, b)
	}
}

func TestForgeStackTargetsJoinOnlyViewerObjects(t *testing.T) {
	game := forgeRoomGame{gameID: "game", playerToSeat: map[int]int{0: 1, 1: 0}}
	view := forge.GameView{GameID: "game", ActivePlayerID: "player-0", PriorityPlayerID: "player-1",
		Players: []forge.PlayerView{{ID: "player-0", Name: "Alice"}, {ID: "player-1", Name: "Bob"}},
		Zones: []forge.ZoneView{{Zone: "battlefield", OwnerID: "player-0", Cards: []forge.CardView{
			{ID: "same-name-1", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Bear"}},
			{ID: "same-name-2", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Bear"}},
			{ID: "face-down", Visibility: "hidden", Identity: &forge.CardIdentityView{Name: "PRIVATE"}},
		}}},
		Stack: []forge.StackObjectView{
			{ID: "counter", Copy: true, ControllerID: "player-1", Identity: forge.CardIdentityView{Name: "Counterspell"}, Targets: []forge.StackTargetView{
				{Kind: "spell", ID: "spell"}, {Kind: "card", ID: "same-name-2"}, {Kind: "player", ID: "player-0"},
				{Kind: "card", ID: "face-down"}, {Kind: "card", ID: "private-hand"}, {Kind: "spell", ID: "departed-spell"},
				{Kind: "card", ID: "same-name-2"}, {Kind: "player", ID: "player-9"}, {Kind: "unknown", ID: "same-name-1"},
			}},
			{ID: "spell", Copy: true, ControllerID: "player-0"},
		}}
	snapshot, err := normalizeForgeSnapshot("ROOM", game, view)
	if err != nil {
		t.Fatal(err)
	}
	seat := 1
	want := []protocol.RulesStackTarget{{Kind: "spell", ObjectID: "spell"}, {Kind: "card", ObjectID: "same-name-2", Label: "Bear"},
		{Kind: "player", Seat: &seat, Label: "Alice"}, {Kind: "card", ObjectID: "face-down"}}
	if !reflect.DeepEqual(snapshot.Stack[0].Targets, want) {
		t.Fatalf("unsafe or incorrect stack relationships: %#v", snapshot.Stack[0].Targets)
	}
	if !snapshot.Stack[0].Copy || snapshot.Stack[1].Copy {
		t.Fatal("visible copy marker lost or anonymous stack identity disclosed")
	}
	if snapshot.Stack[0].ID != "counter" || snapshot.Stack[1].ID != "spell" {
		t.Fatal("projection reordered the native top-first stack")
	}
	data, _ := json.Marshal(snapshot.Stack)
	for _, secret := range []string{"PRIVATE", "private-hand", "departed-spell", "player-0", "player-9"} {
		if strings.Contains(string(data), secret) {
			t.Fatalf("stack relationship leaked %q", secret)
		}
	}
}

func TestForgeAffectedObjectsArePublicAndIndependentOfTargets(t *testing.T) {
	game := forgeRoomGame{gameID: "game", playerToSeat: map[int]int{0: 1, 1: 0}}
	affected := []forge.StackTargetView{
		{Kind: "card", ID: "token"}, {Kind: "card", ID: "face-down"}, {Kind: "card", ID: "token"},
		{Kind: "player", ID: "player-0"}, {Kind: "card", ID: "private"}, {Kind: "spell", ID: "ability"},
		{Kind: "card", ID: "departed"},
	}
	view := forge.GameView{GameID: "game", ActivePlayerID: "player-0", PriorityPlayerID: "player-0",
		Players: []forge.PlayerView{{ID: "player-0", Name: "Alice"}},
		Zones: []forge.ZoneView{
			{Zone: "battlefield", OwnerID: "player-0", Cards: []forge.CardView{
				{ID: "token", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Soldier"}},
				{ID: "face-down", Visibility: "hidden", Identity: &forge.CardIdentityView{Name: "PRIVATE"}},
			}},
			{Zone: "hand", OwnerID: "player-0", Cards: []forge.CardView{
				{ID: "private", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Secret"}},
			}},
		},
		Stack: []forge.StackObjectView{
			{ID: "ability", ControllerID: "player-0", Identity: forge.CardIdentityView{Name: "Public effect"}, Affected: affected},
			{ID: "anonymous", ControllerID: "player-0", Affected: affected},
		}}
	snapshot, err := normalizeForgeSnapshotForSeat("ROOM", game, view, 1)
	if err != nil {
		t.Fatal(err)
	}
	seat := 1
	want := []protocol.RulesStackTarget{
		{Kind: "card", ObjectID: "token", Label: "Soldier"}, {Kind: "card", ObjectID: "face-down"},
		{Kind: "player", Seat: &seat, Label: "Alice"},
	}
	if !reflect.DeepEqual(snapshot.Stack[0].Affected, want) || len(snapshot.Stack[0].Targets) != 0 ||
		len(snapshot.Stack[1].Affected) != 0 {
		t.Fatalf("incorrect public effect projection: %+v", snapshot.Stack)
	}
}

func TestForgeViewerNoticesStayWithRecipient(t *testing.T) {
	game := forgeRoomGame{gameID: "game", playerToSeat: map[int]int{0: 1, 1: 0}}
	view := forge.GameView{GameID: "game", ActivePlayerID: "player-0", PriorityPlayerID: "player-1",
		ViewerNotices: []forge.ViewerNoticeView{{ID: 2, Turn: 1, Text: "Crumbling Vestige picked {W}"}}}
	recipient, err := normalizeForgeSnapshotForSeat("ROOM", game, view, 1)
	if err != nil || len(recipient.ViewerNotices) != 1 || recipient.ViewerNotices[0] != protocol.RulesViewerNotice(view.ViewerNotices[0]) {
		t.Fatalf("recipient missing Forge notice: %+v, %v", recipient.ViewerNotices, err)
	}
	public, err := normalizeForgeSnapshot("ROOM", game, view)
	if err != nil || len(public.ViewerNotices) != 0 {
		t.Fatalf("private text in public journal/replay base: %+v, %v", public.ViewerNotices, err)
	}
	for _, showHands := range []bool{false, true} {
		watch := rulesSpectatorSnapshot(public, map[int]protocol.RulesGameSnapshot{1: recipient}, showHands)
		if len(watch.ViewerNotices) != 0 {
			t.Fatalf("spectator saw another seat's notices (showHands=%v)", showHands)
		}
	}
}

func TestForgeSpectatorHandPermissionDoesNotExtendOtherPrivateZones(t *testing.T) {
	card := func(name string) protocol.RulesCardState {
		return protocol.RulesCardState{ID: name, Visible: true, Identity: &protocol.RulesCardIdentity{Name: name}}
	}
	public := protocol.RulesGameSnapshot{RoomID: "ROOM", GameID: "game-1",
		Zones: []protocol.RulesZoneState{
			{Zone: "hand", OwnerSeat: 0, Count: 2, Cards: []protocol.RulesCardState{card("Publicly revealed hand card")}},
			{Zone: "library", OwnerSeat: 0, Count: 53, Cards: []protocol.RulesCardState{}},
			{Zone: "battlefield", OwnerSeat: 0, Count: 1, Cards: []protocol.RulesCardState{{ID: "face-down", FaceDown: true}}},
		}}
	owner := protocol.RulesGameSnapshot{RoomID: "ROOM", GameID: "game-1",
		Zones: []protocol.RulesZoneState{
			{Zone: "hand", OwnerSeat: 0, Count: 2, Cards: []protocol.RulesCardState{card("Publicly revealed hand card"), card("Authorized hand")}},
			{Zone: "library", OwnerSeat: 0, Count: 53, Cards: []protocol.RulesCardState{card("SECRET LIBRARY")}},
			{Zone: "sideboard", OwnerSeat: 0, Count: 15, Cards: []protocol.RulesCardState{card("SECRET SIDEBOARD")}},
			{Zone: "battlefield", OwnerSeat: 0, Count: 1, Cards: []protocol.RulesCardState{card("SECRET FACE")}},
		}}
	for _, enabled := range []bool{false, true} {
		result := rulesSpectatorSnapshot(public, map[int]protocol.RulesGameSnapshot{0: owner}, enabled)
		data, _ := json.Marshal(result)
		if !strings.Contains(string(data), "Publicly revealed hand card") || strings.Contains(string(data), "SECRET") || strings.Contains(string(data), "Authorized hand") != enabled {
			t.Fatalf("spectator permission=%v leaked/omitted identity: %s", enabled, data)
		}
	}
	if len(public.Zones[0].Cards) != 1 || public.Zones[0].Cards[0].ID != "Publicly revealed hand card" || public.Zones[2].Cards[0].Identity != nil {
		t.Fatal("hand-visible projection mutated the public journal/replay base")
	}
	owner.GameID = "previous-game"
	result := rulesSpectatorSnapshot(public, map[int]protocol.RulesGameSnapshot{0: owner}, true)
	if !reflect.DeepEqual(result.Zones[0].Cards, public.Zones[0].Cards) {
		t.Fatal("hand permission copied an old game's identity")
	}
}

func TestLiveLibraryCountsFollowSeatsAndStayOutOfThePublicProjection(t *testing.T) {
	game := forgeRoomGame{gameID: "live", playerToSeat: map[int]int{0: 3, 1: 1}, seatToPlayer: map[int]int{3: 0, 1: 1}}
	input := forge.GameView{GameID: "live", ActivePlayerID: "player-1", PriorityPlayerID: "player-0",
		Players: []forge.PlayerView{
			{ID: "player-0", LiveLibraryCounts: map[string]int{"Forest": 5}},
			{ID: "player-1", LiveLibraryCounts: map[string]int{"Island": 0}},
		}}
	public, err := normalizeForgeSnapshot("ROOM", game, input)
	if err != nil {
		t.Fatal(err)
	}
	live := liveSpectatorPlayers(public.Players, input.Players, game)
	if live[0].Seat != 1 || !reflect.DeepEqual(live[0].LiveLibraryCounts, input.Players[1].LiveLibraryCounts) ||
		live[1].Seat != 3 || !reflect.DeepEqual(live[1].LiveLibraryCounts, input.Players[0].LiveLibraryCounts) {
		t.Fatalf("library counts assigned to incorrect seat: %+v", live)
	}
	for _, viewer := range []int{-1, 1, 3} {
		projection := public
		if viewer >= 0 {
			projection, err = normalizeForgeSnapshotForSeat("ROOM", game, input, viewer)
			if err != nil {
				t.Fatal(err)
			}
		}
		for _, player := range projection.Players {
			if player.LiveLibraryCounts != nil {
				t.Fatalf("viewer %d received seat %d's library counts", viewer, player.Seat)
			}
		}
	}
}

func TestForgeSnapshotUsesRulesTablePhaseKeys(t *testing.T) {
	// Every step emitted by the pinned InteractiveSnapshotExtractor, including
	// both combat damage boundaries and the unchanged main1/main2 wire keys.
	for _, test := range []struct{ upstream, expected string }{
		{"untap", "untap"},
		{"upkeep", "upkeep"},
		{"draw", "draw"},
		{"main1", "main1"},
		{"combatBegin", "begin_combat"},
		{"combatDeclareAttackers", "declare_attackers"},
		{"combatDeclareBlockers", "declare_blockers"},
		{"combatFirstStrikeDamage", "combat_damage"},
		{"combatDamage", "combat_damage"},
		{"combatEnd", "end_combat"},
		{"main2", "main2"},
		{"endOfTurn", "end"},
		{"cleanup", "cleanup"},
	} {
		t.Run(test.upstream, func(t *testing.T) {
			game := forgeRoomGame{gameID: "game-1", playerToSeat: map[int]int{0: 0, 1: 1}}
			view := forge.GameView{
				GameID: game.gameID, Turn: 3, Step: test.upstream,
				ActivePlayerID: "player-0", PriorityPlayerID: "player-1",
				Players: []forge.PlayerView{
					{ID: "player-0", Name: "Alice", Status: "playing", Life: 20},
					{ID: "player-1", Name: "Bob", Status: "playing", Life: 17},
				},
			}
			snapshot, err := normalizeForgeSnapshot("ROOM", game, view)
			if err != nil {
				t.Fatal(err)
			}
			if snapshot.Step != test.expected || snapshot.Turn != 3 || snapshot.ActiveSeat != 0 || snapshot.PrioritySeat != 1 {
				t.Fatalf("projected phase = %q (turn %d, active %d, priority %d), want %q",
					snapshot.Step, snapshot.Turn, snapshot.ActiveSeat, snapshot.PrioritySeat, test.expected)
			}
			if normalizedRulesStep(snapshot.Step) != snapshot.Step {
				t.Fatal("phase normalization changes an already normalized display key")
			}
			envelope, err := protocol.NewEnvelope(protocol.TypeRulesSnapshot, snapshot)
			if err != nil {
				t.Fatal(err)
			}
			assertNormalizedRulesWireArrays(t, envelope)
		})
	}
}

func TestForgeCommanderHistoryCannotRevealHiddenObject(t *testing.T) {
	view := forge.GameView{Zones: []forge.ZoneView{{Zone: "command", Cards: []forge.CardView{
		{ID: "visible", Visibility: "visible", Identity: &forge.CardIdentityView{Name: "Commander"}},
		{ID: "anonymous", Visibility: "visible", Identity: &forge.CardIdentityView{}},
	}}}}
	for _, test := range []struct{ id, zone, expected string }{
		{"visible", "command", "visible"}, {"anonymous", "command", ""},
		{"private", "library", ""}, {"visible", "hand", ""},
	} {
		input := []forge.CommanderView{{Name: "Commander", Casts: 2, Tax: 4, Zone: test.zone, ObjectID: test.id},
			{Name: "Partner", Casts: 0, Tax: 0, Zone: "hidden"}}
		result := projectedRulesCommanders(input, view)
		if len(result) != 2 || result[0].Casts != 2 || result[0].Tax != 4 || result[1].Tax != 0 || result[0].ObjectID != test.expected {
			t.Fatalf("commander projection = %+v", result)
		}
		if test.expected == "" && result[0].Zone != "hidden" {
			t.Fatal("hidden object location leaked")
		}
	}
	view.Stack = []forge.StackObjectView{{SourceID: "spell", Identity: forge.CardIdentityView{Name: "Commander"}}}
	result := projectedRulesCommanders([]forge.CommanderView{{Name: "Commander", Casts: 3, Tax: 6, Zone: "stack", ObjectID: "spell"}}, view)
	if result[0].Zone != "stack" || result[0].ObjectID != "spell" {
		t.Fatal("public stack commander link lost")
	}
}
