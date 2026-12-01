// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"errors"

	"hexproof/server/internal/forgehost"
	"hexproof/server/internal/protocol"
	"hexproof/server/internal/room"
)

func (h *Handler) sendRewindStatus(sess *Session, id string, status protocol.RulesRewindStatus) {
	env, _ := protocol.NewEnvelope(protocol.TypeRulesRewindStatus, status)
	env.ID = id
	h.send(sess, env)
}

func (h *Handler) broadcastRewindStatus(r *room.Room, status protocol.RulesRewindStatus, caller *Session, commandID string) {
	if caller != nil {
		h.sendRewindStatus(caller, commandID, status)
	}
	targets, _ := h.hub.RulesPlayerTargets(r)
	for id := range targets {
		if player := h.sessionByConn(id); player != nil && player != caller {
			h.sendRewindStatus(player, "", status)
		}
	}
}

func (h *Handler) finishRewindRequest(r *room.Room, journal *forgeRewindJournal, status string, caller *Session, commandID string) {
	result := *journal.pending
	result.Status = status
	journal.pending = nil
	h.broadcastRewindStatus(r, result, caller, commandID)
}

func (h *Handler) handleRulesRewind(sess *Session, env protocol.Envelope) error {
	var request protocol.RulesRewind
	if err := env.DecodePayload(&request); err != nil || request.GameID == "" || len(request.GameID) > 256 {
		h.sendError(sess, env.ID, protocol.ErrInvalidMessage, "Invalid rewind request")
		return nil
	}
	r := sess.Room()
	if r == nil {
		h.sendError(sess, env.ID, protocol.ErrNotInRoom, "Not in a room")
		return nil
	}
	operation, err := h.hub.lockRoomOperation(r.ID)
	if err != nil {
		h.sendError(sess, env.ID, protocol.ErrRoomNotFound, "Room closed")
		return nil
	}
	defer operation.opMu.Unlock()
	seat, err := h.hub.RulesActorSeat(r, sess.ConnectionID)
	if err != nil {
		code, _ := ErrCode(err)
		h.sendError(sess, env.ID, code, err.Error())
		return nil
	}
	game, ok := h.forgeGame(r.ID)
	if !ok || request.GameID != game.gameID || game.rewind == nil || game.rewind.point == "" {
		h.sendError(sess, env.ID, protocol.ErrRulesActionRejected, "Rewind is unavailable in this game")
		return nil
	}
	j := game.rewind
	if request.Action == "request" {
		point := request.PointID
		if request.Operation != 0 {
			if point != j.point || request.Operation < 1 || request.Operation > len(j.actions) {
				h.sendError(sess, env.ID, protocol.ErrRulesActionRejected, "Select an earlier operation on the current branch")
				return nil
			}
			point = j.actions[request.Operation-1].point
		}
		target := j.target(point)
		if request.RequestID != "" || target < 0 || j.pending != nil {
			h.sendError(sess, env.ID, protocol.ErrRulesActionRejected, "Select an earlier decision on the current timeline with no request pending")
			return nil
		}
		j.pending = &protocol.RulesRewindStatus{RoomID: r.ID, GameID: game.gameID, Status: "pending",
			PointID: point, Operation: target + 1, RequestID: forgehost.NewID(), RequesterSeat: seat}
		h.broadcastRewindStatus(r, *j.pending, sess, env.ID)
		return nil
	}
	p := j.pending
	if p == nil || p.RequestID != request.RequestID || request.PointID != "" && request.PointID != p.PointID {
		h.sendError(sess, env.ID, protocol.ErrRulesActionRejected, "This rewind request is stale")
		return nil
	}
	switch {
	case request.Action == "decline" && seat != p.RequesterSeat:
		h.finishRewindRequest(r, j, "declined", sess, env.ID)
	case request.Action == "cancel" && seat == p.RequesterSeat:
		h.finishRewindRequest(r, j, "cancelled", sess, env.ID)
	case request.Action == "accept" && seat != p.RequesterSeat:
		target := j.target(p.PointID)
		if target < 0 || !h.pauseActionClockLocked(r) {
			h.finishRewindRequest(r, j, "expired", sess, env.ID)
			return nil
		}
		err := h.restoreForgeDecision(r, game, target)
		if err != nil {
			h.finishRewindRequest(r, j, "failed", nil, "")
			h.refreshForgeActionClock(r)
			message := "Could not verify the earlier decision; the original game continues"
			if errors.Is(err, errForgeCapacity) {
				message = "Rewind needs one free Forge worker; the original game continues"
			}
			h.sendError(sess, env.ID, protocol.ErrRulesActionRejected, message)
			return nil
		}
		h.finishRewindRequest(r, j, "restored", sess, env.ID)
		h.fanoutRulesTable(r)
		h.fanoutRulesMetadata(r)
	default:
		h.sendError(sess, env.ID, protocol.ErrRulesActionRejected, "Only the other seat can accept or decline a rewind")
	}
	return nil
}
