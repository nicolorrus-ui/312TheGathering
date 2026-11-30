// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"context"
	"errors"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/room"
	"hexproof/server/internal/rulesengine/forge"
)

// This history belongs to one publication. Smart passes can advance past an
// entire stack instance before the next interactive snapshot reaches a player.
type delegatedStackHistory struct {
	seen     map[string]bool
	byViewer map[int][]protocol.RulesStackObject
}

func (history *delegatedStackHistory) capture(h *Handler, r *room.Room, game forgeRoomGame, public forge.GameView) error {
	if history == nil || len(public.Stack) == 0 || !h.config.ClubMode {
		return nil
	}
	if history.seen == nil {
		history.seen = make(map[string]bool)
		history.byViewer = make(map[int][]protocol.RulesStackObject)
	}
	// Physical spells already have an authoritative flight in the movement journal.
	for _, move := range public.CardMoves {
		if move.To.Zone == "stack" {
			history.seen[move.To.ObjectID] = true
		}
	}
	fresh := make(map[string]bool)
	for _, object := range public.Stack {
		if !history.seen[object.ID] && object.ID != "" && object.SourceID != "" && object.CastID == "" {
			fresh[object.ID] = true
		}
		history.seen[object.ID] = true
	}
	if len(fresh) == 0 {
		return nil
	}
	viewers := make([]int, 0, len(game.playerToSeat))
	for player := range game.playerToSeat {
		viewers = append(viewers, player)
	}
	ctx, cancel := context.WithTimeout(context.Background(), runtimeTimeout(game.client, forgeSnapshotTimeout))
	defer cancel()
	views, err := forgeSnapshotBatch(ctx, r.ID, h, game, viewers)
	if err != nil {
		return err
	}
	views[-1] = public
	for viewer, view := range views {
		if view.GameID != game.gameID {
			return errors.New("Forge stack history belongs to a different game")
		}
		// Forge lists the top first. Preserve arrival order when several objects
		// appear at once, independently for each recipient's view.
		for i := len(view.Stack) - 1; i >= 0; i-- {
			object := view.Stack[i]
			if !fresh[object.ID] {
				continue
			}
			entry, err := projectStackObject(game, view, object)
			if err != nil {
				return err
			}
			history.byViewer[viewer] = append(history.byViewer[viewer], entry)
		}
	}
	return nil
}

func (history *delegatedStackHistory) departed(viewer int, final protocol.RulesGameSnapshot) []protocol.RulesStackObject {
	if history == nil || len(history.byViewer[viewer]) == 0 {
		return nil
	}
	accounted := make(map[string]bool, len(final.Stack))
	for _, object := range final.Stack {
		accounted[object.ID] = true
	}
	for _, move := range final.CardMoves {
		if move.To.Zone == "stack" {
			accounted[move.To.ObjectID] = true
		}
	}
	var departed []protocol.RulesStackObject
	for _, object := range history.byViewer[viewer] {
		if !accounted[object.ID] {
			departed = append(departed, object)
		}
	}
	return departed
}
