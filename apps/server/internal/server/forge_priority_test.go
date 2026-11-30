// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/room"
	"hexproof/server/internal/rulesengine/forge"
)

func TestShouldDelegatePriorityPass(t *testing.T) {
	h := &Handler{}
	pass := forge.PromptView{Kind: "chooseAction", Supported: true, AutoPassEligible: true,
		Options: []forge.PromptOption{{ResponseID: "$pass"}}}
	prefs := priorityPreference{stops: map[string]bool{"own:main1": true}}
	snapshot := forge.GameView{Step: "main1", ActivePlayerID: "player-0"}
	if !canDelegatePriority(prefs, true, pass) || h.shouldDelegatePriorityPass(prefs, pass, snapshot) {
		t.Fatal("an owned phase stop was passed")
	}
	snapshot.ActivePlayerID = "player-1"
	if !h.shouldDelegatePriorityPass(prefs, pass, snapshot) {
		t.Fatal("another player's main phase was held by an owned stop")
	}
	for _, pref := range []priorityPreference{{fullControl: true}, {hold: true}} {
		if canDelegatePriority(pref, true, pass) {
			t.Fatal("a manual priority preference delegated the decision")
		}
	}
	if canDelegatePriority(priorityPreference{}, false, pass) {
		t.Fatal("a seat without published preferences was passed")
	}
	for _, view := range []forge.PromptView{
		{Kind: "payManaCost", Supported: true, Options: pass.Options},
		{Kind: "chooseAction", Options: pass.Options},
		{Kind: "chooseAction", Supported: true, Options: []forge.PromptOption{{ResponseID: "$pass-stack"}}},
	} {
		if canDelegatePriority(prefs, true, view) {
			t.Fatal("cannot delegate a nonpriority choice or one without a legal single pass")
		}
	}
}

func TestAdvanceRulesPrioritySkipsEngineWithoutDelegatedSeats(t *testing.T) {
	h := &Handler{}
	r := &room.Room{ID: "ROOM01"}
	h.setPriorityPreference(r.ID, 0, priorityPreference{fullControl: true})
	h.setPriorityPreference(r.ID, 1, priorityPreference{hold: true})
	// With no runtime attached, any attempt at an engine RPC fails.
	if err := h.advanceRulesPriority(r, forgeRoomGame{}, nil); err != nil {
		t.Fatal(err)
	}
	h.setPriorityPreference(r.ID, 1, priorityPreference{})
	if !h.hasDelegatedPriority(r.ID) {
		t.Fatal("a seat that enables smart passing must still be delegated")
	}
}

func TestClubPassesOnlyOnOwnTopStackObject(t *testing.T) {
	h := &Handler{config: Config{ClubMode: true}}
	view := forge.PromptView{Kind: "chooseAction", Supported: true, PlayerIndex: 0,
		Options: []forge.PromptOption{{ResponseID: "$pass"}}}
	prefs := priorityPreference{stops: map[string]bool{"own:main1": true, "other:main1": true}}
	snapshot := forge.GameView{ActivePlayerID: "player-1", PriorityPlayerID: "player-0", Step: "main1",
		Stack: []forge.StackObjectView{{ControllerID: "player-0"}, {ControllerID: "player-1"}}}
	if !h.shouldDelegatePriorityPass(prefs, view, snapshot) {
		t.Fatal("own triggered ability or subsequent priority was held at a phase stop")
	}
	view.AfterOwnStackAction = true
	snapshot.Stack[0], snapshot.Stack[1] = snapshot.Stack[1], snapshot.Stack[0]
	if h.shouldDelegatePriorityPass(prefs, view, snapshot) {
		t.Fatal("an opponent's response above the player's own spell was passed")
	}
	snapshot.PriorityPlayerID = "player-1"
	if !h.shouldDelegatePriorityPass(prefs, view, snapshot) {
		t.Fatal("controlled turn must use the acting player and the deciding seat's preference")
	}
	h.config.ClubMode = false
	if h.shouldDelegatePriorityPass(prefs, view, snapshot) {
		t.Fatal("own-stack passing must be scoped to Club")
	}
	h.config.ClubMode = true
	snapshot.Stack = nil
	if h.shouldDelegatePriorityPass(prefs, view, snapshot) {
		t.Fatal("the fresh empty-stack decision was passed")
	}
}

// The opponent has no available response to each of several triggers; the
// two players receive ordinary priority in turn before each one resolves.
type triggerChainRuntime struct {
	*modelTestRuntime
	onSnapshot func()
}

func (f *triggerChainRuntime) Prompt(_ context.Context, _ string, viewer int) (json.RawMessage, error) {
	player := f.submitted % 2
	if player != viewer {
		return nil, nil
	}
	return json.RawMessage(fmt.Sprintf(`{"promptId":%d,"decidingPlayerId":"player-%d","input":{"type":"chooseAction","autoPassEligible":%t,"actions":[]}}`,
		f.submitted+1, player, player == 1)), nil
}

func (f *triggerChainRuntime) SnapshotView(ctx context.Context, id string, viewer int) (forge.GameView, error) {
	snapshot, err := f.modelTestRuntime.SnapshotView(ctx, id, viewer)
	snapshot.PriorityPlayerID = fmt.Sprintf("player-%d", f.submitted%2)
	snapshot.Stack = []forge.StackObjectView{{ID: fmt.Sprintf("trigger-%d", f.submitted/2), ControllerID: "player-0"}}
	if f.onSnapshot != nil {
		f.onSnapshot()
	}
	return snapshot, err
}

func TestClubDelegatedStackPassesKeepTheirPublicationBound(t *testing.T) {
	h, r, _, _, prior := modelTestRoom(t)
	h.config.ClubMode = true
	runtime := &triggerChainRuntime{modelTestRuntime: prior}
	game := h.forgeGames[r.ID]
	game.client = runtime
	h.setPriorityPreference(r.ID, 0, priorityPreference{})
	h.setPriorityPreference(r.ID, 1, priorityPreference{})
	view, err := currentRulesPrompt(t.Context(), game)
	if err != nil {
		t.Fatal(err)
	}
	next, err := h.delegatePriorityPasses(r, game, view, nil)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.submitted != 8 || next == nil || next.PlayerIndex != 0 || next.PromptID != 9 || next.Kind != "chooseAction" {
		t.Fatalf("large trigger batch dropped the current owned pass: passes=%d next=%+v", runtime.submitted, next)
	}
	// A preference change can arrive after deciding which native prompt to
	// inspect but before its snapshot or the final pass submission returns.
	runtime.onSnapshot = func() { h.setPriorityPreference(r.ID, 0, priorityPreference{hold: true}) }
	next, err = h.delegatePriorityPasses(r, game, next, nil)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.submitted != 8 || next == nil || next.PromptID != 9 {
		t.Fatalf("Hold enabled during snapshot lost the current priority: passes=%d next=%+v", runtime.submitted, next)
	}
}

func TestPairRulesPrompts(t *testing.T) {
	snapshot, err := protocol.NewEnvelope(protocol.TypeRulesSnapshot, protocol.RulesGameSnapshot{
		RoomID: "ROOM01", GameID: "game", Step: "main1", Players: []protocol.RulesPlayerState{},
		Zones: []protocol.RulesZoneState{}, Stack: []protocol.RulesStackObject{},
	})
	if err != nil {
		t.Fatal(err)
	}
	snapshot = snapshot.WithSeq(4)
	prompt, err := protocol.NewEnvelope(protocol.TypeRulesPrompt, protocol.RulesPrompt{
		RoomID: "ROOM01", GameID: "game", Pending: true, PromptID: 3, Kind: "chooseAction", Supported: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	projections := map[string]protocol.Envelope{"c1": snapshot}
	prompts := map[string]protocol.Envelope{"c1": prompt}
	pairRulesPrompts(projections, prompts)
	assertRulesSnapshotPromptPair(t, projections["c1"], prompts["c1"])
	var decoded protocol.RulesGameSnapshot
	if err := projections["c1"].DecodePayload(&decoded); err != nil || !decoded.PromptFollows || projections["c1"].SeqValue() != 4 {
		t.Fatalf("snapshot = %+v seq %d err %v", decoded, projections["c1"].SeqValue(), err)
	}
}
