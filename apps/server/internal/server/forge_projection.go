// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"hexproof/server/internal/forgehost"
	"hexproof/server/internal/protocol"
	"hexproof/server/internal/room"
	"hexproof/server/internal/rulesengine/forge"
)

const forgeSnapshotTimeout = 5 * time.Second

func (h *Handler) forgeGame(roomID string) (forgeRoomGame, bool) {
	h.forge.mu.Lock()
	defer h.forge.mu.Unlock()
	game, ok := h.forgeGames[roomID]
	return game, ok
}

func (h *Handler) rulesProjections(r *room.Room) (map[string]protocol.Envelope, error) {
	return h.rulesProjectionsWithStack(r, nil)
}

func (h *Handler) rulesProjectionsWithStack(r *room.Room, history *delegatedStackHistory) (map[string]protocol.Envelope, error) {
	game, ok := h.forgeGame(r.ID)
	if !ok {
		return nil, errors.New("Forge game session is unavailable")
	}
	targets, seq, err := h.hub.RulesProjectionTargets(r)
	if err != nil {
		return nil, err
	}
	viewers := []int{-1}
	seenViewer := map[int]bool{-1: true}
	addViewer := func(viewer int) {
		if !seenViewer[viewer] {
			seenViewer[viewer] = true
			viewers = append(viewers, viewer)
		}
	}
	for _, seat := range targets {
		if seat < 0 {
			continue
		}
		viewer, exists := game.seatToPlayer[seat]
		if !exists {
			return nil, fmt.Errorf("seat %d has no Forge player", seat)
		}
		addViewer(viewer)
	}
	if r.SpectatorsSeeHands {
		for _, player := range game.seatToPlayer {
			addViewer(player)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), runtimeTimeout(game.client, forgeSnapshotTimeout))
	batched, batchErr := forgeSnapshotBatch(ctx, r.ID, h, game, viewers)
	cancel()
	if batchErr != nil {
		return nil, batchErr
	}
	publicView, ok := batched[-1]
	if !ok {
		return nil, errors.New("Forge spectator projection is unavailable")
	}
	publicSnapshot, err := normalizeForgeSnapshot(r.ID, game, publicView)
	if err != nil {
		return nil, err
	}
	var declarations []room.RulesDeclaration
	for _, choice := range publicView.PublicChoices {
		player, err := forge.PlayerIndexFromID(choice.PlayerID)
		if err != nil {
			continue
		}
		seat, exists := game.playerToSeat[player]
		if exists {
			declarations = append(declarations, room.RulesDeclaration{ID: choice.ID, Seat: seat,
				Kind: choice.Kind, Source: choice.Source, Value: choice.Value})
		}
	}
	h.hub.UpdateRulesPublicLog(r, publicSnapshot, declarations...)
	game.diagnostics.observe(publicSnapshot, seq)
	h.collectForgeReplay(r, game)
	h.hub.RecordRulesStartingSeat(r, game, publicView)
	projections := make(map[string]protocol.Envelope, len(targets))
	ownerSnapshots := make(map[int]protocol.RulesGameSnapshot, len(game.seatToPlayer))
	for connectionID, seat := range targets {
		if seat < 0 {
			continue
		}
		viewer, exists := game.seatToPlayer[seat]
		if !exists {
			return nil, fmt.Errorf("seat %d has no Forge player", seat)
		}
		view, exists := batched[viewer]
		if !exists {
			return nil, fmt.Errorf("Forge projection for seat %d is unavailable", seat)
		}
		snapshot, err := normalizeForgeSnapshotForSeat(r.ID, game, view, seat)
		if err != nil {
			return nil, err
		}
		ownerSnapshots[seat] = snapshot
		snapshot.TransientStack = history.departed(viewer, snapshot)
		envelope, err := protocol.NewEnvelope(protocol.TypeRulesSnapshot, snapshot)
		if err != nil {
			return nil, err
		}
		projections[connectionID] = envelope.WithSeq(seq)
	}
	if r.SpectatorsSeeHands {
		for seat, player := range game.seatToPlayer {
			if _, present := ownerSnapshots[seat]; present {
				continue
			}
			view, exists := batched[player]
			if !exists {
				return nil, fmt.Errorf("Forge projection for seat %d is unavailable", seat)
			}
			snapshot, err := normalizeForgeSnapshotForSeat(r.ID, game, view, seat)
			if err != nil {
				return nil, err
			}
			ownerSnapshots[seat] = snapshot
		}
	}
	spectatorSnapshot := rulesSpectatorSnapshot(publicSnapshot, ownerSnapshots, r.SpectatorsSeeHands)
	if h.config.ClubMode && r.ClubLiveDuel() {
		spectatorSnapshot.Players = liveSpectatorPlayers(spectatorSnapshot.Players, publicView.Players, game)
	}
	spectatorSnapshot.TransientStack = history.departed(-1, spectatorSnapshot)
	publicEnvelope, err := protocol.NewEnvelope(protocol.TypeRulesSnapshot, spectatorSnapshot)
	if err != nil {
		return nil, err
	}
	for connectionID, seat := range targets {
		if seat < 0 {
			projections[connectionID] = publicEnvelope.WithSeq(seq)
		}
	}
	return projections, nil
}

func forgeSnapshotBatch(ctx context.Context, roomID string, h *Handler, game forgeRoomGame, viewers []int) (map[int]forge.GameView, error) {
	if remote, ok := game.client.(*forgehost.Runtime); ok && h.playerHostMigrating(roomID) {
		views := make(map[int]forge.GameView, len(viewers))
		for _, viewer := range viewers {
			view, err := remote.LastSnapshotView(viewer)
			if err != nil {
				return nil, err
			}
			views[viewer] = view
		}
		return views, nil
	}
	if batch, ok := game.client.(forge.SnapshotBatch); ok {
		raws, err := batch.Snapshots(ctx, game.sessionID, viewers)
		if err != nil {
			return nil, err
		}
		views := make(map[int]forge.GameView, len(viewers))
		for index, viewer := range viewers {
			view, err := forge.DecodeSnapshotView(raws[index])
			if err != nil {
				return nil, err
			}
			views[viewer] = view
		}
		return views, nil
	}
	views := make(map[int]forge.GameView, len(viewers))
	for _, viewer := range viewers {
		view, err := game.client.SnapshotView(ctx, game.sessionID, viewer)
		if err != nil {
			return nil, err
		}
		views[viewer] = view
	}
	return views, nil
}

// Join the seat-sorted projection to Forge's registered players without changing the public log baseline.
func liveSpectatorPlayers(public []protocol.RulesPlayerState, source []forge.PlayerView, game forgeRoomGame) []protocol.RulesPlayerState {
	result := append([]protocol.RulesPlayerState(nil), public...)
	for i, player := range result {
		index, mapped := game.seatToPlayer[player.Seat]
		if !mapped {
			continue
		}
		if native, found := forgePlayerByID(source, fmt.Sprintf("player-%d", index)); found {
			result[i].LiveLibraryCounts = native.LiveLibraryCounts
		}
	}
	return result
}

// The hand opt-in permits copying current hand zones. The unmodified public base feeds the log.
func rulesSpectatorSnapshot(public protocol.RulesGameSnapshot,
	owners map[int]protocol.RulesGameSnapshot, showHands bool) protocol.RulesGameSnapshot {
	if !showHands {
		return public
	}
	result := public
	result.Zones = append([]protocol.RulesZoneState(nil), public.Zones...)
	for index, zone := range result.Zones {
		if zone.Zone != "hand" {
			continue
		}
		owner, found := owners[zone.OwnerSeat]
		if !found || owner.GameID != public.GameID || owner.RoomID != public.RoomID {
			continue
		}
		for _, privateZone := range owner.Zones {
			if privateZone.Zone == "hand" && privateZone.OwnerSeat == zone.OwnerSeat {
				result.Zones[index].Cards = append([]protocol.RulesCardState{}, privateZone.Cards...)
				break
			}
		}
	}
	return result
}

func normalizeForgeSnapshot(roomID string, game forgeRoomGame,
	view forge.GameView) (protocol.RulesGameSnapshot, error) {
	return normalizeForgeSnapshotForSeat(roomID, game, view, -1)
}

func (game forgeRoomGame) seatForPlayerID(playerID string) (int, error) {
	playerIndex, err := forge.PlayerIndexFromID(playerID)
	if err != nil {
		return 0, err
	}
	seat, ok := game.playerToSeat[playerIndex]
	if !ok {
		return 0, fmt.Errorf("Forge player %d has no room seat", playerIndex)
	}
	return seat, nil
}

func normalizeForgeSnapshotForSeat(roomID string, game forgeRoomGame, view forge.GameView, viewerSeat int) (protocol.RulesGameSnapshot, error) {
	if view.GameID != game.gameID {
		return protocol.RulesGameSnapshot{}, errors.New("Forge snapshot game id does not match room")
	}
	seatForID := game.seatForPlayerID
	// The sideboard is private even for spectators allowed to see both hands.
	// Filter before resolving any card references (targets, permissions, chosen
	// cards and commanders). Never modify the shared native publication.
	foreignSideboard := func(zone forge.ZoneView) bool {
		if zone.Zone != protocol.ZoneSideboard {
			return false
		}
		owner, err := seatForID(zone.OwnerID)
		return viewerSeat < 0 || err != nil || owner != viewerSeat
	}
	if slices.ContainsFunc(view.Zones, foreignSideboard) {
		view.Zones = slices.DeleteFunc(slices.Clone(view.Zones), foreignSideboard)
	}
	activeSeat, err := seatForID(view.ActivePlayerID)
	if err != nil {
		return protocol.RulesGameSnapshot{}, err
	}
	prioritySeat, err := seatForID(view.PriorityPlayerID)
	if err != nil {
		return protocol.RulesGameSnapshot{}, err
	}
	snapshot := protocol.RulesGameSnapshot{
		RoomID:       roomID,
		GameID:       view.GameID,
		Turn:         view.Turn,
		Step:         normalizedRulesStep(view.Step),
		ActiveSeat:   activeSeat,
		PrioritySeat: prioritySeat,
		Players:      make([]protocol.RulesPlayerState, 0, len(view.Players)),
		Zones:        make([]protocol.RulesZoneState, 0, len(view.Zones)),
		Stack:        make([]protocol.RulesStackObject, 0, len(view.Stack)),
		GameOver:     view.GameOver,
		PendingCast:  projectedPendingCast(view.PendingCast, viewerSeat, seatForID),
		CardMoves:    projectedCardMoves(view.CardMoves, viewerSeat, seatForID),
	}
	if view.StepID > 0 && view.PhaseID > 0 && view.Phase != "" {
		snapshot.RawStep, snapshot.Phase = view.Step, view.Phase
		snapshot.StepID, snapshot.PhaseID = view.StepID, view.PhaseID
	}
	if viewerSeat >= 0 {
		for _, notice := range view.ViewerNotices {
			snapshot.ViewerNotices = append(snapshot.ViewerNotices, protocol.RulesViewerNotice(notice))
		}
	}
	for _, player := range view.Players {
		seat, err := seatForID(player.ID)
		if err != nil {
			return protocol.RulesGameSnapshot{}, err
		}
		var controllingSeat *int
		if player.ControllingPlayerID != "" {
			mapped, err := seatForID(player.ControllingPlayerID)
			if err != nil {
				return protocol.RulesGameSnapshot{}, err
			}
			controllingSeat = &mapped
		}
		snapshot.Players = append(snapshot.Players, protocol.RulesPlayerState{
			ControllingSeat: controllingSeat,
			Seat:            seat, Name: player.Name, Status: player.Status, Life: player.Life,
			Counters:   sortedRulesCounters(player.Counters),
			ManaPool:   sortedRulesCounters(player.ManaPool),
			Commanders: projectedRulesCommanders(player.Commanders, view),
		})
	}
	sort.Slice(snapshot.Players, func(i, j int) bool {
		return snapshot.Players[i].Seat < snapshot.Players[j].Seat
	})
	publicPermanents := make(map[string]bool)
	for _, zone := range view.Zones {
		if zone.Zone == "battlefield" {
			for _, card := range zone.Cards {
				if card.ID != "" {
					publicPermanents[card.ID] = true
				}
			}
		}
	}
	for _, zone := range view.Zones {
		ownerSeat, err := seatForID(zone.OwnerID)
		if err != nil {
			return protocol.RulesGameSnapshot{}, err
		}
		projected := protocol.RulesZoneState{
			Zone: zone.Zone, OwnerSeat: ownerSeat, Count: zone.Count,
			Cards: make([]protocol.RulesCardState, 0, len(zone.Cards)),
		}
		for _, card := range zone.Cards {
			cardOwnerSeat, err := optionalForgeSeat(card.OwnerID, ownerSeat, seatForID)
			if err != nil {
				return protocol.RulesGameSnapshot{}, err
			}
			controllerSeat, err := optionalForgeSeat(card.ControllerID, ownerSeat, seatForID)
			if err != nil {
				return protocol.RulesGameSnapshot{}, err
			}
			visible := card.Visibility == "visible" && card.Identity != nil &&
				strings.TrimSpace(card.Identity.Name) != ""
			projectedCard := protocol.RulesCardState{
				ID: card.ID, Visible: visible, OwnerSeat: cardOwnerSeat,
				ControllerSeat: controllerSeat, Tapped: card.Tapped,
				EnteredThisTurn: zone.Zone == "battlefield" && card.EnteredThisTurn,
				SummoningSick:   zone.Zone == "battlefield" && card.SummoningSick,
				FaceDown:        card.FaceDown, Attacking: card.Attacking,
				Power: card.Power, Toughness: card.Toughness,
				Counters: sortedRulesCounters(card.Counters), Damage: card.Damage,
			}
			if zone.Zone == "battlefield" {
				projectedCard.Creature = card.Creature
				projectedCard.ManaSource = card.ManaSource
				if card.FaceDown && card.Creature != nil {
					// Native public current types come from the face-down object itself.
					projectedCard.TypeLine = card.TypeLine
					projectedCard.Land = card.Land
				}
				// Relationships may expose public face-down objects, never hidden
				// zone references supplied by a runtime or a stale previous state.
				if publicPermanents[card.AttachedTo] && card.AttachedTo != card.ID {
					projectedCard.AttachedTo = card.AttachedTo
				}
				if publicPermanents[card.AttackingTarget] && card.AttackingTarget != card.ID {
					projectedCard.AttackingTarget = card.AttackingTarget
				} else if card.Attacking && card.AttackingPlayer != "" {
					seat, err := seatForID(card.AttackingPlayer)
					if err != nil {
						return protocol.RulesGameSnapshot{}, err
					}
					projectedCard.AttackingPlayer = &seat
				}
				seen := make(map[string]bool)
				for _, id := range card.Blocking {
					if publicPermanents[id] && id != card.ID && !seen[id] {
						projectedCard.Blocking = append(projectedCard.Blocking, id)
						seen[id] = true
					}
				}
			}
			if visible {
				identity := rulesIdentity(*card.Identity)
				projectedCard.Identity = &identity
				if !card.FaceDown {
					projectedCard.TypeLine = card.TypeLine
					projectedCard.Oracle = card.Oracle
					projectedCard.Land = card.Land
					projectedCard.Copy = zone.Zone == "battlefield" && card.Copy
					if zone.Zone == "battlefield" {
						seen := make(map[string]bool)
						for _, id := range card.ChosenCardIDs {
							if seen[id] || id == "" {
								continue
							}
							for _, linkedZone := range view.Zones {
								for _, linked := range linkedZone.Cards {
									if linked.ID == id && linked.Visibility == "visible" && linked.Identity != nil && strings.TrimSpace(linked.Identity.Name) != "" {
										projectedCard.ChosenCardIDs = append(projectedCard.ChosenCardIDs, id)
										seen[id] = true
									}
								}
							}
						}
					}
					for _, annotation := range card.Annotations {
						allowed := false
						switch annotation.Kind {
						case "namedCard", "chosenType", "chosenColor", "chosenNumber", "chosenMode", "classLevel":
							allowed = zone.Zone == "battlefield"
						case "dungeonRoom":
							allowed = zone.Zone == "command"
						}
						if value := strings.TrimSpace(annotation.Value); allowed && value != "" {
							projectedCard.Annotations = append(projectedCard.Annotations,
								protocol.RulesCardAnnotation{Kind: annotation.Kind, Value: value})
						}
					}
				}
			}
			if zone.Zone == "battlefield" && card.ExiledCardCount > 0 {
				projectedCard.ExiledCardCount = card.ExiledCardCount
				seen := make(map[string]bool)
				for _, id := range card.ExiledCardIDs {
					if seen[id] {
						continue
					}
					for _, linkedZone := range view.Zones {
						if linkedZone.Zone != "exile" {
							continue
						}
						for _, linked := range linkedZone.Cards {
							if linked.ID == id && linked.Visibility == "visible" && linked.Identity != nil && linked.Identity.Name != "" {
								projectedCard.ExiledCardIDs = append(projectedCard.ExiledCardIDs, id)
								seen[id] = true
							}
						}
					}
				}
			}
			projected.Cards = append(projected.Cards, projectedCard)
		}
		snapshot.Zones = append(snapshot.Zones, projected)
	}
	if viewerSeat >= 0 && !view.GameOver && len(view.ExternalPlayables) != 0 {
		snapshot.ExternalPlayables = projectedExternalPlayables(view.ExternalPlayables, snapshot.Zones, viewerSeat, seatForID)
	}
	for _, object := range view.Stack {
		projected, err := projectStackObject(game, view, object)
		if err != nil {
			return protocol.RulesGameSnapshot{}, err
		}
		snapshot.Stack = append(snapshot.Stack, projected)
	}
	if view.WinnerID != "" {
		winnerSeat, err := seatForID(view.WinnerID)
		if err != nil {
			return protocol.RulesGameSnapshot{}, err
		}
		snapshot.WinnerSeat = &winnerSeat
	}
	return snapshot, nil
}

func projectStackObject(game forgeRoomGame, view forge.GameView, stackObject forge.StackObjectView) (protocol.RulesStackObject, error) {
	controllerSeat, err := game.seatForPlayerID(stackObject.ControllerID)
	if err != nil {
		return protocol.RulesStackObject{}, err
	}
	ownerSeat := -1
	if stackObject.OwnerID != "" {
		ownerSeat, err = game.seatForPlayerID(stackObject.OwnerID)
		if err != nil {
			return protocol.RulesStackObject{}, err
		}
	}
	var affected []protocol.RulesStackTarget
	if stackObject.Identity.Name != "" {
		affected = projectedStackReferences(stackObject.Affected, view, game.seatForPlayerID, true)
	}
	return protocol.RulesStackObject{
		ID: stackObject.ID, SourceID: stackObject.SourceID, CastID: validatedCastID(stackObject.CastID),
		ControllerSeat: controllerSeat, OwnerSeat: ownerSeat,
		Identity: rulesIdentity(stackObject.Identity), Text: stackObject.Text,
		Copy:     stackObject.Copy && stackObject.Identity.Name != "",
		Targets:  projectedStackReferences(stackObject.Targets, view, game.seatForPlayerID, false),
		Affected: affected,
	}, nil
}

// Project only references that exist in the same viewer's snapshot. An explicit
// target may be in an inspected zone. Untargeted affected objects come from
// public rules information and are limited to players and battlefield objects.
func projectedStackReferences(refs []forge.StackTargetView, view forge.GameView,
	seatForID func(string) (int, error), publicEffects bool) []protocol.RulesStackTarget {
	if len(refs) == 0 {
		return nil
	}
	joined := make(map[forge.StackTargetView]protocol.RulesStackTarget, len(refs))
	for _, ref := range refs {
		if ref.ID != "" {
			joined[ref] = protocol.RulesStackTarget{}
		}
	}
	for _, player := range view.Players {
		key := forge.StackTargetView{Kind: "player", ID: player.ID}
		if _, wanted := joined[key]; wanted {
			if seat, err := seatForID(player.ID); err == nil {
				joined[key] = protocol.RulesStackTarget{Kind: key.Kind, Seat: &seat, Label: player.Name}
			}
		}
	}
	for _, zone := range view.Zones {
		if publicEffects && zone.Zone != protocol.ZoneBattlefield {
			continue
		}
		for _, card := range zone.Cards {
			key := forge.StackTargetView{Kind: "card", ID: card.ID}
			if _, wanted := joined[key]; wanted {
				entry := protocol.RulesStackTarget{Kind: key.Kind, ObjectID: card.ID}
				if card.Visibility == "visible" && card.Identity != nil {
					entry.Label = card.Identity.Name
				}
				joined[key] = entry
			}
		}
	}
	if !publicEffects {
		for _, object := range view.Stack {
			key := forge.StackTargetView{Kind: "spell", ID: object.ID}
			if _, wanted := joined[key]; wanted {
				joined[key] = protocol.RulesStackTarget{Kind: key.Kind, ObjectID: object.ID, Label: object.Identity.Name}
			}
		}
	}
	result := make([]protocol.RulesStackTarget, 0, len(refs))
	for _, ref := range refs {
		if entry, exists := joined[ref]; exists && entry.Kind != "" {
			result = append(result, entry)
			delete(joined, ref)
		}
	}
	return result
}

func projectedRulesCommanders(commanders []forge.CommanderView, view forge.GameView) []protocol.RulesCommanderState {
	result := make([]protocol.RulesCommanderState, 0, len(commanders))
	for _, commander := range commanders {
		if strings.TrimSpace(commander.Name) == "" || commander.Casts < 0 || commander.Tax < 0 {
			continue
		}
		entry := protocol.RulesCommanderState{Name: commander.Name, Casts: commander.Casts, Tax: commander.Tax, Zone: "hidden"}
		for _, zone := range view.Zones {
			for _, card := range zone.Cards {
				if commander.ObjectID != "" && card.ID == commander.ObjectID && card.Visibility == "visible" && card.Identity != nil && strings.TrimSpace(card.Identity.Name) != "" && zone.Zone == commander.Zone {
					entry.ObjectID, entry.Zone = card.ID, zone.Zone
				}
			}
		}
		for _, object := range view.Stack {
			if commander.Zone == "stack" && commander.ObjectID != "" && object.SourceID == commander.ObjectID && strings.TrimSpace(object.Identity.Name) != "" {
				entry.ObjectID, entry.Zone = object.SourceID, "stack"
			}
		}
		result = append(result, entry)
	}
	return result
}

// normalizedRulesStep adapts the pinned harness names to the existing rules
// table's display keys. Both damage steps highlight the same rail category;
// Forge still owns and resolves the distinct first-strike and normal steps.
func normalizedRulesStep(step string) string {
	switch step {
	case "combatBegin":
		return protocol.GamePhaseBeginningCombat
	case "combatDeclareAttackers":
		return protocol.GamePhaseDeclareAttackers
	case "combatDeclareBlockers":
		return protocol.GamePhaseDeclareBlockers
	case "combatFirstStrikeDamage", "combatDamage":
		return protocol.GamePhaseCombatDamage
	case "combatEnd":
		return protocol.GamePhaseEndCombat
	case "endOfTurn":
		return protocol.GamePhaseEnd
	default:
		// Untap, upkeep, draw, main1, main2, and cleanup already match the
		// rules UI. Its main-phase keys intentionally differ from manual DTOs.
		return step
	}
}

func optionalForgeSeat(playerID string, fallback int,
	seatForID func(string) (int, error)) (int, error) {
	if playerID == "" {
		return fallback, nil
	}
	return seatForID(playerID)
}

func rulesIdentity(identity forge.CardIdentityView) protocol.RulesCardIdentity {
	return protocol.RulesCardIdentity{
		Name: identity.Name, SetCode: identity.SetCode,
		CollectorNumber: identity.CardNumber, Token: identity.Token,
	}
}

func sortedRulesCounters(values map[string]int) []protocol.RulesCounter {
	keys := make([]string, 0, len(values))
	for name := range values {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	result := make([]protocol.RulesCounter, 0, len(keys))
	for _, name := range keys {
		result = append(result, protocol.RulesCounter{Name: name, Value: values[name]})
	}
	return result
}

func rulesProjectionResult(projections map[string]protocol.Envelope) (bool, int, error) {
	gameOver := false
	winnerSeat := -1
	initialized := false
	for _, envelope := range projections {
		var snapshot protocol.RulesGameSnapshot
		if err := envelope.DecodePayload(&snapshot); err != nil {
			return false, -1, err
		}
		projectedWinner := -1
		if snapshot.WinnerSeat != nil {
			projectedWinner = *snapshot.WinnerSeat
		}
		if initialized && (snapshot.GameOver != gameOver || projectedWinner != winnerSeat) {
			return false, -1, errors.New("Forge terminal projections disagree")
		}
		gameOver = snapshot.GameOver
		winnerSeat = projectedWinner
		initialized = true
	}
	if !initialized {
		return false, -1, errors.New("Forge produced no room projections")
	}
	return gameOver, winnerSeat, nil
}

func (h *Handler) sendRulesProjections(projections map[string]protocol.Envelope) {
	roomID := ""
	for _, envelope := range projections {
		if roomID == "" {
			var snapshot protocol.RulesGameSnapshot
			if envelope.DecodePayload(&snapshot) == nil {
				roomID = snapshot.RoomID
			}
		}
	}
	h.sendProjectionSet(projections)
	if r := h.hub.FindRoom(roomID); r != nil {
		h.fanoutRulesMetadata(r)
		h.publishForgeReplay(r)
	}
}
