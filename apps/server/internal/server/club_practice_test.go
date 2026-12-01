// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"testing"
	"time"

	"hexproof/server/internal/protocol"
)

func TestClubPracticePresetsReachOnlyTheOpponent(t *testing.T) {
	for _, test := range []struct {
		format, profile, card string
		copies, sideboard     int
	}{
		{"standard", "practice-standard", "Captain James T. Kirk", 4, 15},
		{"pioneer", "practice-pioneer", "Unholy Annex // Ritual Chamber", 4, 15},
		{"modern", "practice-modern", "Urza's Power Plant", 4, 15},
		{"legacy", "practice-legacy", "Doomsday", 4, 15},
		{"vintage", "practice-vintage", "Force of Will", 4, 15},
		{"custom", "practice-standard", "Captain James T. Kirk", 4, 15},
		{"pauper", protocol.AIDifficultyNormal, "Goblin Bushwhacker", 4, 0},
	} {
		t.Run(test.format, func(t *testing.T) {
			hub := NewHub()
			host := &Session{ConnectionID: "host", DisplayName: "Player"}
			r, _, _, entry, err := hub.createRoom(roomCreateOptions{name: "Test", format: protocol.FormatModern, deckFormat: test.format,
				matchMode: protocol.MatchBO1, cardLoadMode: protocol.CardLoadBackground, rulesMode: protocol.RulesModeForge, maxSeats: 2,
				clubDuel: true, practice: true}, host)
			if err != nil {
				t.Fatal(err)
			}
			defer entry.opMu.Unlock()
			deck := protocol.DeckSelect{Name: "Human deck", Format: r.Format, DeckFormat: r.DeckFormat, Mainboard: []protocol.DeckCard{{Name: "Plains", Count: 60}}}
			if _, err := r.SelectDeck(host.ConnectionID, deck); err != nil {
				t.Fatal(err)
			}
			ready, err := r.SetReady(host.ConnectionID, true)
			if err != nil || !ready.StartRulesGame {
				t.Fatalf("practice not ready: %v", err)
			}
			players, err := r.RulesStartPlayers()
			if err != nil {
				t.Fatal(err)
			}
			request, _, err := forgeStartRequest(r, players, true)
			if err != nil {
				t.Fatal(err)
			}
			human, bot := request.Players[0], request.Players[1]
			if human.AI || human.AIDifficulty != "" || !bot.AI || bot.AIDifficulty != test.profile || request.DeckFormat != test.format || bot.Name == human.Name {
				t.Fatalf("wrong controllers or format: %s/%s/%s", human.AIDifficulty, bot.AIDifficulty, request.DeckFormat)
			}
			if len(bot.Deck) != 60 || len(bot.Sideboard) != test.sideboard {
				t.Fatalf("wrong list sizes: %d/%d", len(bot.Deck), len(bot.Sideboard))
			}
			copies := 0
			for _, card := range bot.Deck {
				if card.Name == test.card {
					copies++
				}
			}
			if copies != test.copies {
				t.Fatalf("registered %d × %s, want %d", copies, test.card, test.copies)
			}
			if _, err := r.CompleteRulesGame(0, time.Now()); err != nil {
				t.Fatal(err)
			}
			if _, err := r.ReturnToRoom(host.ConnectionID); err != nil {
				t.Fatal(err)
			}
			if !r.Seats[1].Ready || r.Seats[1].Deck == nil || r.Seats[1].Deck.Name != players[1].Deck.Name {
				t.Fatal("rematch lost its practice deck")
			}
		})
	}
}
