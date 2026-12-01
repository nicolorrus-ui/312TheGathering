// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/room"
)

func rewindCommand(t *testing.T, h *Handler, s *Session, req protocol.RulesRewind) {
	t.Helper()
	env, _ := protocol.NewEnvelope(protocol.TypeRulesRewind, req)
	env.ID = "rewind-command"
	if err := h.handleRulesRewind(s, env); err != nil {
		t.Fatal(err)
	}
}

func advanceRewindTest(t *testing.T, h *Handler, r *room.Room, seats []*Session) (string, int64) {
	t.Helper()
	g, _ := h.forgeGame(r.ID)
	p, err := currentRulesPrompt(t.Context(), g)
	if err != nil || p == nil {
		t.Fatalf("missing decision: %v", err)
	}
	id, err := h.publicForgePromptID(g, p.PromptID)
	if err != nil {
		t.Fatal(err)
	}
	answer := protocol.RulesRespond{PromptID: id, GameID: g.gameID, ResponseID: "$submit"}
	switch p.Kind {
	case "mulligan":
		answer.ResponseID = "$keep"
	case "chooseAction":
		answer.ResponseID = "$pass"
	case "chooseFromSelection", "chooseBoolean":
		answer.ChoiceIDs = []string{p.Choices[0].ResponseID}
	case "acknowledge", "diceRolled", "revealCards":
		answer.ResponseID = "$ack"
	default:
		t.Fatalf("unexpected initial fixture prompt %s", p.Kind)
	}
	before, count := g.rewind.point, len(g.rewind.actions)
	env, _ := protocol.NewEnvelope(protocol.TypeRulesRespond, answer)
	if err := h.handleRulesRespond(seats[g.playerToSeat[p.PlayerIndex]], env); err != nil {
		t.Fatal(err)
	}
	if g.rewind.point == "" || len(g.rewind.actions) != count+1 {
		t.Fatalf("accepted action %s was not verifiably journaled", p.Kind)
	}
	return before, id
}

func TestForgeRewindConsentAndVerifiedBranch(t *testing.T) {
	h, dir := newSupervisedForgeHandler(t, 2)
	if err := os.WriteFile(filepath.Join(dir, "rewind"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	r, members := newSupervisedRoom(t, h, "rewind", protocol.RulesModeForge)
	verifyForgeRewindBranch(t, h, r, members)
}

func verifyForgeRewindBranch(t *testing.T, h *Handler, r *room.Room, members []*Session) {
	t.Helper()
	old, _ := h.forgeGame(r.ID)
	start, _ := advanceRewindTest(t, h, r, members)
	target, priorPrompt := advanceRewindTest(t, h, r, members)
	abandoned, _ := advanceRewindTest(t, h, r, members)
	j := old.rewind
	command := protocol.RulesRewind{GameID: old.gameID, PointID: target, Action: "request"}
	observer := &Session{ConnectionID: "observer", Send: make(chan []byte, 8)}
	observer.setRoom(r)
	rewindCommand(t, h, observer, command)
	if j.pending != nil {
		t.Fatal("spectator requested a rewind")
	}
	rewindCommand(t, h, members[0], command)
	if j.pending == nil {
		t.Fatal("no pending proposal")
	}
	for seat, member := range members {
		matched := false
		for len(member.Send) > 0 {
			var envelope protocol.Envelope
			if err := json.Unmarshal(<-member.Send, &envelope); err != nil {
				t.Fatal(err)
			}
			if envelope.Type == protocol.TypeRulesRewindStatus {
				expected := ""
				if seat == 0 {
					expected = "rewind-command"
				}
				if envelope.ID != expected {
					t.Fatal("rewind acknowledgement routed with the wrong command ID")
				}
				matched = true
			}
		}
		if !matched {
			t.Fatal("missing seated rewind status")
		}
	}
	vote := protocol.RulesRewind{GameID: old.gameID, RequestID: j.pending.RequestID, Action: "accept"}
	rewindCommand(t, h, members[0], vote)
	if j.pending == nil {
		t.Fatal("requester self-approved")
	}
	// A failed private fingerprint must leave the live engine and branch intact.
	originalDigest := j.actions[1].digest
	j.actions[1].digest = "invalid"
	rewindCommand(t, h, members[1], vote)
	live, _ := h.forgeGame(r.ID)
	if live.client != old.client || j.pending != nil || len(j.actions) != 3 || !live.client.Healthy() {
		t.Fatal("verification failure disturbed original")
	}
	j.actions[1].digest = originalDigest
	command.Operation = 2
	rewindCommand(t, h, members[0], command)
	if j.pending != nil {
		t.Fatal("numbered request accepted a stale branch anchor")
	}
	command.PointID = j.point
	rewindCommand(t, h, members[0], command)
	if j.pending == nil || j.pending.PointID != target || j.pending.Operation != 2 {
		t.Fatal("numbered rewind did not select the correct original operation")
	}
	vote.RequestID = j.pending.RequestID
	rewindCommand(t, h, members[1], vote)
	next, ok := h.forgeGame(r.ID)
	if !ok || next.client == old.client || !next.client.Healthy() || next.gameID != old.gameID ||
		j.point != target || j.target(start) != 0 || j.target(abandoned) != -1 || len(j.actions) != 1 || j.pending != nil {
		t.Fatal("replacement did not restore the selected decision and discard the abandoned branch")
	}
	view, err := currentRulesPrompt(t.Context(), next)
	if err != nil || view == nil || next.promptState.matches(priorPrompt, view.PromptID) {
		t.Fatal("restored prompt accepted old public ID")
	}
	projections, err := h.rulesProjections(r)
	if err != nil {
		t.Fatal(err)
	}
	var position protocol.RulesGameSnapshot
	resumed := projections[members[0].ConnectionID]
	if err := resumed.DecodePayload(&position); err != nil || position.RewindOperation != 2 || !position.RewindRequiresInput {
		t.Fatal("a reconnecting player cannot take manual control of the restored operation")
	}
	rewindCommand(t, h, members[1], vote)
	if current, _ := h.forgeGame(r.ID); current.client != next.client {
		t.Fatal("duplicate approval forked a second game")
	}
	command.PointID = start
	command.Operation = 0
	rewindCommand(t, h, members[1], command)
	if j.pending == nil {
		t.Fatal("could not propose after switching branches")
	}
	advanceRewindTest(t, h, r, members)
	if j.pending != nil || j.point == abandoned || j.requiresInput {
		t.Fatal("continuing play retained stale consent or recycled a discarded point")
	}
}
