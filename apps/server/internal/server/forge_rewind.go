// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"

	"hexproof/server/internal/forgehost"
	"hexproof/server/internal/protocol"
	"hexproof/server/internal/room"
	"hexproof/server/internal/rulesengine/forge"
)

// The room operation lock serializes this private, in-memory journal with all
// game mutations and live projections. Each entry identifies the decision
// immediately BEFORE its action. The unconsumed live point is never a target.
type forgeRewindJournal struct {
	start         forge.StartGameRequest
	seatOrder     []int
	actions       []rewindAction
	bytes         int
	point         string
	requiresInput bool
	pending       *protocol.RulesRewindStatus
}

type rewindAction struct {
	point, digest string
	actor         int
	input         json.RawMessage
}

func newForgeRewindJournal(start forge.StartGameRequest, seatOrder []int) *forgeRewindJournal {
	raw, err := json.Marshal(start)
	if err != nil || len(raw) >= forgehost.MaxCheckpointBytes {
		return nil
	}
	return &forgeRewindJournal{start: start, seatOrder: slices.Clone(seatOrder), bytes: len(raw), point: forgehost.NewID()}
}

func (j *forgeRewindJournal) target(point string) int {
	if j == nil || point == "" || j.point == "" {
		return -1
	}
	return slices.IndexFunc(j.actions, func(a rewindAction) bool { return a.point == point })
}

func (a rewindAction) size() int { return len(a.point) + len(a.digest) + len(a.input) + 32 }

func (j *forgeRewindJournal) record(actor int, input json.RawMessage, digest string) {
	action := rewindAction{point: j.point, digest: digest, actor: actor, input: input}
	if digest == "" || len(j.actions) >= forgehost.MaxReplayActions || j.bytes+action.size() > forgehost.MaxCheckpointBytes {
		*j = forgeRewindJournal{}
		return
	}
	action.input = bytes.Clone(input)
	j.actions = append(j.actions, action)
	j.bytes += action.size()
	j.point = forgehost.NewID()
	j.requiresInput = false
}

func (j *forgeRewindJournal) branch(target int) {
	j.point = j.actions[target].point
	j.requiresInput = true
	for _, a := range j.actions[target:] {
		j.bytes -= a.size()
	}
	clear(j.actions[target:])
	j.actions = j.actions[:target]
}

func rewindDigest(ctx context.Context, game forgeRoomGame, prompt json.RawMessage) (string, error) {
	source, ok := game.client.(forge.SnapshotBatch)
	if !ok {
		return "", forgehost.ErrReplayMismatch
	}
	views, err := source.Snapshots(ctx, game.sessionID, []int{-1, 0, 1})
	if err != nil {
		return "", err
	}
	return forgehost.DecisionDigest(game.gameID, prompt, views)
}

// Record only successful engine inputs, including passes delegated to the hub.
// A position without a deterministic fingerprint still permits ordinary play.
func (h *Handler) submitRewindableAction(ctx context.Context, r *room.Room, game forgeRoomGame, prompt, input json.RawMessage, actor int) error {
	j := game.rewind
	if j == nil || j.point == "" {
		return game.client.SubmitAction(ctx, game.sessionID, input)
	}
	digest, _ := rewindDigest(ctx, game, prompt)
	if err := game.client.SubmitAction(ctx, game.sessionID, input); err != nil {
		return err
	}
	if j.pending != nil {
		h.finishRewindRequest(r, j, "expired", nil, "")
	}
	j.record(actor, input, digest)
	return nil
}

// replayRewindPrefix touches only the candidate engine. Verify each original
// decision as well as the final target before allowing a replacement binding.
func replayRewindPrefix(ctx context.Context, next forgeRoomGame, actions []rewindAction, target int) error {
	var replayCursor int64
	for i := 0; i <= target; i++ {
		a := actions[i]
		prompt, err := next.client.Prompt(ctx, next.sessionID, a.actor)
		if err != nil {
			return err
		}
		digest, err := rewindDigest(ctx, next, prompt)
		if err != nil || digest != a.digest {
			return forgehost.ErrReplayMismatch
		}
		if i == target {
			return nil
		}
		// The native visual recorder is bounded. Drain the reconstructed
		// prefix so that new post-branch frames remain recordable.
		if source, ok := next.client.(forge.ReplaySource); ok {
			batch, err := source.Replay(ctx, next.sessionID, replayCursor)
			if err != nil {
				return err
			}
			if batch != nil {
				replayCursor = batch.LastSequence
			}
		}
		view, err := forge.NormalizePrompt(prompt)
		if err != nil {
			return err
		}
		if err = next.client.SubmitAction(ctx, next.sessionID, a.input); err != nil {
			return err
		}
		if err = waitForForgePromptChangeContext(ctx, next, view.PromptID); err != nil {
			return err
		}
	}
	return forgehost.ErrReplayMismatch
}

func (h *Handler) restoreForgeDecision(r *room.Room, old forgeRoomGame, target int) error {
	ctx, cancel := context.WithTimeout(context.Background(), forgehost.ReplayTimeout)
	defer cancel()
	// Charge the shadow engine to normal capacity until one of the engines
	// is released. Never terminate a healthy original to obtain a slot.
	client, err := h.startForgeRuntime(ctx, "", true)
	if err != nil {
		return err
	}
	adopted := false
	defer func() {
		if !adopted {
			_ = client.Close()
		}
	}()
	j := old.rewind
	handle, err := client.StartGame(ctx, j.start)
	if err != nil {
		return err
	}
	next, err := forgeRoomGameFromHandle(client, old.gameID, j.seatOrder, handle)
	if err != nil {
		return err
	}
	for player, seat := range old.playerToSeat {
		if got, ok := next.playerToSeat[player]; !ok || got != seat {
			return forgehost.ErrReplayMismatch
		}
	}
	if err := waitForForgePromptChangeContext(ctx, next, 0); err != nil {
		return err
	}
	if err := replayRewindPrefix(ctx, next, j.actions, target); err != nil {
		return err
	}
	h.forge.mu.Lock()
	current, ok := h.forgeGames[r.ID]
	if !ok || current.client != old.client || !h.forge.acceptsGameLocked(client) {
		h.forge.mu.Unlock()
		return errors.New("Forge game changed during rewind")
	}
	next.rewind = j
	j.branch(target)
	h.forgeGames[r.ID] = next
	adopted = true
	h.forge.mu.Unlock()
	h.markForgeRewind(r, old, next)
	h.abortUntrackedForgeGame(old.client, old.sessionID)
	if entry := h.hub.roomEntryFor(r.ID); entry != nil {
		entry.mu.Lock()
		r.MarkRulesRewind()
		entry.mu.Unlock()
	}
	return nil
}
