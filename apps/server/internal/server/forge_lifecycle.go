// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log"
	"math/big"
	"strings"
	"time"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/room"
	"hexproof/server/internal/rulesengine/forge"
)

const (
	forgeGameStartTimeout = 45 * time.Second
	forgeCleanupTimeout   = 5 * time.Second
)

// forgeRoomGame holds private lifecycle metadata. The rewind journal retains
// its original start inputs; reconnect always obtains fresh engine views.
type forgeRoomGame struct {
	rewind       *forgeRewindJournal
	diagnostics  *forgeGameDiagnostics
	nativeAI     bool
	client       forge.Runtime
	sessionID    string
	gameID       string
	seatToPlayer map[int]int
	playerToSeat map[int]int
	promptState  *forgePromptState
}

type forgeStartState struct {
	projections       map[string]protocol.Envelope
	prompts           map[string]protocol.Envelope
	gameOver          bool
	resultBroadcast   []protocol.Envelope
	sideboardDeadline time.Time
}

func (h *Handler) startForgeRuntime(ctx context.Context, roomID string, dedicated ...bool) (*forge.Client, error) {
	return h.forge.start(ctx, roomID, len(dedicated) > 0 && dedicated[0], h.watchForgeRuntime)
}

// startForgeGame starts one authoritative engine session and prepares the
// first role-specific projection before match.started is published. Failure
// therefore leaves the handler free to roll the room back to waiting.
func (h *Handler) startForgeGame(r *room.Room) (forgeStartState, error) {
	started := time.Now()
	defer h.refreshPlayerHostStatus(r)
	players, err := h.hub.RulesStartPlayers(r)
	if err != nil {
		return forgeStartState{}, err
	}
	request, seatOrder, err := forgeStartRequest(r, players, h.config.ClubMode)
	if err != nil {
		return forgeStartState{}, err
	}
	if h.config.ClubMode && h.config.RetentionDir == "" {
		request.SkipReplay = true
	}
	startTimeout := forgeGameStartTimeout
	if runtime := h.config.ForgeRuntime; h.config.ClubMode && runtime != nil && runtime.StartTimeout > forgeGameStartTimeout {
		// The room must allow time for both starting a new JVM and setting up the game.
		startTimeout += runtime.StartTimeout
	}
	if r.HostingMode == "player" {
		startTimeout += h.config.ReconnectWindow
	}
	ctx, cancel := context.WithTimeout(context.Background(), startTimeout)
	defer cancel()
	client, err := h.startRoomForgeRuntime(ctx, r)
	if err != nil {
		h.forge.mu.Lock()
		h.forge.releaseReservationLocked(r.ID)
		h.forge.mu.Unlock()
		return forgeStartState{}, err
	}
	workerReady := time.Now()
	handle, err := client.StartGame(ctx, request)
	if err != nil {
		_ = client.Close()
		return forgeStartState{}, &roomForgeStartFailure{cause: err, seats: seatOrder}
	}
	gameCreated := time.Now()
	game, err := forgeRoomGameFromHandle(client, request.GameID, seatOrder, handle)
	if err != nil {
		h.abortUntrackedForgeGame(client, handle.SessionID)
		return forgeStartState{}, err
	}

	h.forge.mu.Lock()
	if !h.forge.acceptsGameLocked(client) {
		h.forge.mu.Unlock()
		h.abortUntrackedForgeGame(client, handle.SessionID)
		return forgeStartState{}, errors.New("Forge rules runtime is shutting down")
	}
	if _, exists := h.forgeGames[r.ID]; exists {
		h.forge.mu.Unlock()
		h.abortUntrackedForgeGame(client, handle.SessionID)
		return forgeStartState{}, errors.New("Forge game already exists for room")
	}
	game.nativeAI = request.HasAI()
	if r.HostingMode != protocol.HostingModePlayer && len(players) == 2 && players[0].Controller == "" && players[1].Controller == "" {
		game.rewind = newForgeRewindJournal(request, seatOrder)
	}
	h.forgeGames[r.ID] = game
	h.forge.mu.Unlock()
	h.pauseModelWorker(r.ID, "", false)

	if err := waitForInitialForgePrompt(game); err != nil {
		h.abortForgeGame(r.ID)
		return forgeStartState{}, fmt.Errorf("wait for initial Forge prompt: %w", err)
	}
	firstPrompt := time.Now()
	state, err := h.prepareForgePublication(r, game, false)
	if err != nil {
		h.abortForgeGame(r.ID)
		return forgeStartState{}, fmt.Errorf("prepare Forge table: %w", err)
	}
	if h.config.ClubMode {
		log.Printf("club room %s: Forge ready total=%s worker=%s create=%s first_prompt=%s layout=%s",
			r.ID, elapsedMillis(time.Since(started)), elapsedMillis(workerReady.Sub(started)),
			elapsedMillis(gameCreated.Sub(workerReady)), elapsedMillis(firstPrompt.Sub(gameCreated)),
			elapsedMillis(time.Since(firstPrompt)))
	}
	return state, nil
}

func elapsedMillis(duration time.Duration) time.Duration {
	return duration.Round(time.Millisecond)
}

func forgeStartRequest(r *room.Room, players []room.RulesStartPlayer, clubMode bool) (
	forge.StartGameRequest, []int, error) {
	if r == nil || len(players) < 2 {
		return forge.StartGameRequest{}, nil, errors.New("Forge game requires at least two players")
	}
	seedLimit := new(big.Int).SetUint64(^uint64(0) >> 1)
	seedValue, err := rand.Int(rand.Reader, seedLimit)
	if err != nil {
		return forge.StartGameRequest{}, nil, fmt.Errorf("generate Forge game seed: %w", err)
	}
	variant := "Constructed"
	if r.DeckFormat == protocol.DeckFormatLimited {
		variant = "Limited"
	}
	startingLife := 20
	if protocol.IsCommanderFormat(r.Format) {
		variant = "Commander"
	}
	if r.Format == protocol.FormatEDH {
		startingLife = 40
	}
	request := forge.StartGameRequest{
		GameID:       fmt.Sprintf("%s-%d", r.ID, r.LoadID),
		Variant:      variant,
		StartingLife: startingLife,
		Seed:         seedValue.Int64(),
		Players:      make([]forge.PlayerConfig, 0, len(players)),
	}
	if clubMode {
		request.LiveLibraryCounts = r.ClubLiveDuel()
		// The Limited table validates the deck against its locked draft pool.
		// Forge's deckFormat field selects a constructed format legality check.
		if !r.LimitedDeckLocked || (r.DeckFormat != protocol.DeckFormatLimited && r.DeckFormat != protocol.DeckFormatCommanderLimited) {
			request.DeckFormat = r.DeckFormat
		}
	}
	seatOrder := make([]int, 0, len(players))
	for _, player := range players {
		if r.RulesStartingSeat != nil && player.Seat == *r.RulesStartingSeat {
			index := len(request.Players)
			request.StartingPlayerIndex = &index
		}
		for _, section := range [][]protocol.DeckCard{player.Deck.Mainboard, player.Deck.Sideboard} {
			for _, entry := range section {
				if entry.Count <= 0 {
					return forge.StartGameRequest{}, nil, fmt.Errorf("seat %d has an invalid card quantity", player.Seat)
				}
			}
		}
		difficulty := player.AIDifficulty
		if r.Practice && player.Seat == 1 && player.Controller == protocol.SeatControllerForgeAI {
			difficulty = r.PracticeAIProfile()
		}
		request.Players = append(request.Players, forge.PlayerConfig{
			Name: player.DisplayName,
			AI:   player.Controller == protocol.SeatControllerForgeAI, AIDifficulty: difficulty,
			Deck:           expandDeckCards(player.Deck.Mainboard),
			Sideboard:      expandDeckCards(player.Deck.Sideboard),
			CommanderNames: rulesCommanderNames(player.Deck),
		})
		seatOrder = append(seatOrder, player.Seat)
	}
	return request, seatOrder, nil
}

func expandDeckCards(entries []protocol.DeckCard) []forge.CardIdentity {
	var cards []forge.CardIdentity
	for _, entry := range entries {
		for range entry.Count {
			cards = append(cards, forge.CardIdentity{Name: entry.Name, SetCode: entry.SetCode, CollectorNumber: entry.CollectorNumber})
		}
	}
	return cards
}

func rulesCommanderNames(deck protocol.DeckSelect) []string {
	raw := deck.Commanders
	if len(raw) == 0 && strings.TrimSpace(deck.Commander) != "" {
		raw = []string{deck.Commander}
	}
	result := make([]string, 0, len(raw))
	for _, value := range raw {
		name := strings.TrimSpace(value)
		if name == "" {
			continue
		}
		duplicate := false
		for _, existing := range result {
			if strings.EqualFold(existing, name) {
				duplicate = true
				break
			}
		}
		if !duplicate {
			result = append(result, name)
		}
	}
	return result
}

func forgeRoomGameFromHandle(client forge.Runtime, gameID string, seatOrder []int,
	handle forge.SessionHandle) (forgeRoomGame, error) {
	if strings.TrimSpace(handle.SessionID) == "" || len(handle.PlayerIndexes) != len(seatOrder) {
		return forgeRoomGame{}, errors.New("Forge returned an invalid session handle")
	}
	game := forgeRoomGame{
		diagnostics:  &forgeGameDiagnostics{},
		client:       client,
		sessionID:    handle.SessionID,
		gameID:       gameID,
		seatToPlayer: make(map[int]int, len(seatOrder)),
		playerToSeat: make(map[int]int, len(seatOrder)),
		promptState:  &forgePromptState{},
	}
	for index, seat := range seatOrder {
		playerIndex := handle.PlayerIndexes[index]
		if playerIndex < 0 || playerIndex >= 8 {
			return forgeRoomGame{}, errors.New("Forge returned an invalid player index")
		}
		if _, duplicate := game.playerToSeat[playerIndex]; duplicate {
			return forgeRoomGame{}, errors.New("Forge returned duplicate player indexes")
		}
		game.seatToPlayer[seat] = playerIndex
		game.playerToSeat[playerIndex] = seat
	}
	return game, nil
}

func (h *Handler) abortUntrackedForgeGame(client forge.Runtime, sessionID string) {
	if client == nil {
		return
	}
	defer client.Close()
	if strings.TrimSpace(sessionID) == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), forgeCleanupTimeout)
	defer cancel()
	if err := client.AbortGame(ctx, sessionID); err != nil {
		log.Print("abort untracked Forge game failed")
	}
}

func (h *Handler) abortForgeGame(roomID string) {
	h.closeForgeGame(roomID, false)
}

func (h *Handler) closeForgeGame(roomID string, keepSlot bool) {
	if r := h.hub.FindRoom(roomID); r != nil {
		h.pauseActionClockLocked(r)
	}
	if !keepSlot {
		h.forgeReplays.discard(roomID)
	}
	h.pauseModelWorker(roomID, "", false)
	h.cancelPlayerHostMigration(roomID)
	h.forge.mu.Lock()
	game, ok := h.forgeGames[roomID]
	if ok {
		delete(h.forgeGames, roomID)
	}
	if keepSlot && ok {
		h.forge.reserveLocked(roomID, game.client)
	} else if !keepSlot {
		h.forge.releaseReservationLocked(roomID)
	}
	h.forge.mu.Unlock()
	if ok {
		h.abortUntrackedForgeGame(game.client, game.sessionID)
	}
}

func (h *Handler) finishForgeGame(roomID string, game forgeRoomGame, keepSlot bool) {
	h.forge.mu.Lock()
	current, ok := h.forgeGames[roomID]
	if ok && current.sessionID == game.sessionID {
		delete(h.forgeGames, roomID)
		if keepSlot {
			h.forge.reserveLocked(roomID, game.client)
		}
	} else {
		ok = false
	}
	h.forge.mu.Unlock()
	if !ok {
		return
	}
	if r := h.hub.FindRoom(roomID); r != nil {
		h.pauseActionClockLocked(r)
	}
	h.pauseModelWorker(roomID, "", false)
	defer game.client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), forgeCleanupTimeout)
	defer cancel()
	if err := game.client.EndGame(ctx, game.sessionID); err != nil {
		log.Printf("end completed Forge game %s failed", roomID)
	}
}
