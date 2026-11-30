// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"context"
	"encoding/json"
	"testing"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/rulesengine/forge"
)

type transientStackRuntime struct {
	*modelTestRuntime
	privateReadsBeforePass [2]int
}

func (f *transientStackRuntime) Prompt(ctx context.Context, session string, viewer int) (json.RawMessage, error) {
	if f.submitted >= 2 {
		return f.modelTestRuntime.Prompt(ctx, session, viewer)
	}
	player := []string{"player-0", "player-1"}[f.submitted]
	return json.Marshal(map[string]any{"promptId": f.serial, "decidingPlayerId": player,
		"input": map[string]any{"type": "chooseAction", "actions": []any{}, "autoPassEligible": true}})
}

func (f *transientStackRuntime) SnapshotView(ctx context.Context, session string, viewer int) (forge.GameView, error) {
	view, err := f.modelTestRuntime.SnapshotView(ctx, session, viewer)
	if err != nil {
		return view, err
	}
	live := forge.StackObjectView{ID: "stack-1", SourceID: "card-31", ControllerID: "player-1", Text: "Still on the stack"}
	view.Stack = []forge.StackObjectView{live}
	if f.submitted >= 2 {
		return view, nil
	}
	if viewer >= 0 {
		f.privateReadsBeforePass[viewer]++
	}
	if f.submitted == 1 {
		view.PriorityPlayerID = "player-1"
	}
	hidden := forge.StackObjectView{ID: "stack-3", SourceID: "card-33", ControllerID: "player-0", Text: "Ability"}
	if viewer == 0 {
		hidden.Identity.Name, hidden.Text = "Private source", "Private ability text"
	}
	trigger := forge.StackObjectView{ID: "stack-4", SourceID: "card-34", ControllerID: "player-0", Text: "ETB"}
	spell := forge.StackObjectView{ID: "stack-2", SourceID: "card-32", CastID: "casting-2", ControllerID: "player-0"}
	view.Stack = []forge.StackObjectView{trigger, hidden, spell, live}
	return view, nil
}

func TestBriefStackDuringDelegatedPassesUsesRecipientView(t *testing.T) {
	h, r, player, _, prior := modelTestRoom(t)
	h.config.ClubMode = true
	spectator := &Session{ConnectionID: "observer", Send: make(chan []byte, 16)}
	entry, err := h.hub.beginJoin(r.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	defer entry.opMu.Unlock()
	if _, _, err = h.hub.joinRoom(entry, spectator, true); err != nil {
		t.Fatal(err)
	}
	f := &transientStackRuntime{modelTestRuntime: prior}
	game := h.forgeGames[r.ID]
	game.client = f
	h.forgeGames[r.ID] = game
	h.setPriorityPreference(r.ID, 0, priorityPreference{})
	h.setPriorityPreference(r.ID, 1, priorityPreference{})
	state, err := h.prepareForgePublication(r, game, false)
	if err != nil {
		t.Fatal(err)
	}
	if f.submitted != 2 || f.privateReadsBeforePass != [2]int{1, 1} {
		t.Fatalf("passes=%d private snapshots on the same stack=%v", f.submitted, f.privateReadsBeforePass)
	}
	for _, recipient := range []*Session{player, spectator} {
		var final protocol.RulesGameSnapshot
		if err := state.projections[recipient.ConnectionID].DecodePayload(&final); err != nil {
			t.Fatal(err)
		}
		got := final.TransientStack
		if len(final.Stack) != 1 || final.Stack[0].ID != "stack-1" || len(got) != 2 ||
			got[0].ID != "stack-3" || got[1].ID != "stack-4" || got[1].SourceID != "card-34" {
			t.Fatalf("unexpected live and transient stack for %s: %+v, %+v", recipient.ConnectionID, final.Stack, got)
		}
		if recipient == spectator && (got[0].Identity.Name != "" || got[0].Text != "Ability") ||
			recipient == player && (got[0].Identity.Name != "Private source" || got[0].Text != "Private ability text") {
			t.Fatalf("wrong recipient face for %s: %+v", recipient.ConnectionID, got[0])
		}
	}
	fresh, err := h.rulesProjections(r)
	if err != nil {
		t.Fatal(err)
	}
	for _, envelope := range fresh {
		var reconnected protocol.RulesGameSnapshot
		if err := envelope.DecodePayload(&reconnected); err != nil || len(reconnected.TransientStack) != 0 {
			t.Fatalf("reconnect replayed a completed flight: %+v, %v", reconnected.TransientStack, err)
		}
	}
}
