// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"reflect"
	"testing"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/rulesengine/forge"
)

func TestNativeForcedSelectionRequiresCompleteTypedProof(t *testing.T) {
	prompt := protocol.RulesPrompt{Supported: true, Kind: "chooseBoardTargets", Minimum: 2, Maximum: 2, UnorderedSelection: true,
		Targets: []protocol.RulesPromptTarget{{ResponseID: "target:0"}, {ResponseID: "target:1"}}}
	view := forge.PromptView{ForcedSelection: "objects"}
	want := &protocol.RulesForcedResponse{ResponseID: "$submit", TargetIDs: []string{"target:0", "target:1"}}
	if got := forcedRulesDecision(prompt, view, nil); !reflect.DeepEqual(got, want) {
		t.Fatalf("forced group = %+v", got)
	}
	for _, mutate := range []func(*protocol.RulesPrompt){
		func(p *protocol.RulesPrompt) { p.UnorderedSelection = false },
		func(p *protocol.RulesPrompt) { p.Minimum = 1 },
		func(p *protocol.RulesPrompt) { p.Targets = p.Targets[:1] },
		func(p *protocol.RulesPrompt) { p.RevealChoice = true },
		func(p *protocol.RulesPrompt) { p.Cancellable = true },
		func(p *protocol.RulesPrompt) { p.IncludesOtherZones = true },
		func(p *protocol.RulesPrompt) { p.GraveyardOrExile = true },
		func(p *protocol.RulesPrompt) { p.Options = []protocol.RulesPromptOption{{ResponseID: "$other"}} },
	} {
		alternate := prompt
		mutate(&alternate)
		if got := forcedRulesDecision(alternate, view, nil); got != nil {
			t.Fatalf("incomplete or optional group marked forced: %+v", alternate)
		}
	}
	prompt.Targets = prompt.Targets[:1]
	prompt.Minimum, prompt.Maximum, prompt.Cancellable = 1, 1, true
	view.ForcedSelection, view.ForcedCastID = "target", "casting-7"
	snapshot := &forge.GameView{PendingCast: &forge.PendingCastView{ID: "casting-8"}}
	if got := forcedRulesDecision(prompt, view, snapshot); got != nil {
		t.Fatal("different announced cast matched")
	}
	snapshot.PendingCast.ID = "casting-7"
	if got := forcedRulesDecision(prompt, view, snapshot); got == nil {
		t.Fatal("missing current cast target")
	}
}
