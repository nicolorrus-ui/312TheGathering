// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import "testing"

func TestForgeSideboardOperationPreservesFrameSequence(t *testing.T) {
	h, r, game, players := recordingFixture(t)
	h.collectForgeReplay(r, game)
	record := h.forgeReplays.active[r]
	initial := len(record.Frames)
	h.recordSideboardOperation(r, players[0].ConnectionID, "Choose to draw")
	h.recordSideboardOperation(r, players[1].ConnectionID, "Confirm sideboard changes")
	if !record.Grant.Complete || record.Grant.FrameCount != initial+2 {
		t.Fatalf("missing sideboard actions: %+v", record.Grant)
	}
	for i, text := range []string{"Sideboarding — Choose to draw", "Sideboarding — Confirm sideboard changes"} {
		frame := record.Frames[initial+i]
		if frame.Sequence != int64(initial+i+1) || frame.Kind != "Operation" || frame.ActorSeat != i ||
			frame.Text != text || frame.GameNumber != record.GameNumber || frame.Snapshot.GameID != game.gameID {
			t.Fatalf("incorrect sideboard frame: %+v", frame)
		}
	}
	// Reading the same acknowledged native cursor must not duplicate room operations.
	h.collectForgeReplay(r, game)
	if len(record.Frames) != initial+2 {
		t.Fatal("duplicate frames after refresh")
	}
}
