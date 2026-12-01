// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package room

import (
	"embed"
	"fmt"
	"strconv"
	"strings"

	"hexproof/server/internal/protocol"
)

//go:embed practice/*.txt
var practiceLists embed.FS

var practiceDeckNames = map[string]string{
	protocol.DeckFormatStandard: "Red Deck Wins by optivial",
	protocol.DeckFormatPioneer:  "The Rock by tchuco",
	protocol.DeckFormatModern:   "UrzaTron by MagicDevil666",
	protocol.DeckFormatLegacy:   "Doomsday by m_himukai",
	protocol.DeckFormatVintage:  "Oath of Druids by Liz_Lynn",
	protocol.DeckFormatPauper:   "Pauper Goblins",
}

func (r *Room) practiceFormat() string {
	if r.DeckFormat == protocol.DeckFormatCustom {
		return protocol.DeckFormatStandard
	}
	return r.DeckFormat
}

// PracticeAIProfile selects the native controller for the server-owned practice seat.
func (r *Room) PracticeAIProfile() string {
	if r.practiceFormat() == protocol.DeckFormatPauper {
		return protocol.AIDifficultyNormal
	}
	return "practice-" + r.practiceFormat()
}

func (r *Room) AddPracticeOpponent() error {
	format := r.practiceFormat()
	name, ok := practiceDeckNames[format]
	if !ok || !r.ClubDuel {
		return newError(protocol.ErrInvalidMessage)
	}
	list, err := practiceLists.ReadFile("practice/" + format + ".txt")
	if err != nil {
		return err
	}
	deck := protocol.DeckSelect{Name: name, Format: r.Format, DeckFormat: r.DeckFormat}
	board := &deck.Mainboard
	for line := range strings.SplitSeq(strings.TrimSpace(string(list)), "\n") {
		line = strings.TrimSpace(line)
		if line == "Sideboard" {
			board = &deck.Sideboard
			continue
		}
		quantity, card, _ := strings.Cut(line, " ")
		count, err := strconv.Atoi(quantity)
		if err != nil || count < 1 || card == "" {
			return fmt.Errorf("invalid %s practice deck entry %q", format, line)
		}
		// The supplied MTGO lists join split and Room faces with a single slash.
		if front, back, split := strings.Cut(card, "/"); split {
			card = strings.TrimSpace(front) + " // " + strings.TrimLeft(back, "/ ")
		}
		*board = append(*board, protocol.DeckCard{Name: card, Count: count})
	}
	if err := r.validateDeck(deck); err != nil {
		return err
	}
	if err := r.AddForgeAI(protocol.AIDifficultyNormal); err != nil {
		return err
	}
	r.Practice = true
	seat := &r.Seats[1]
	title, _, _ := strings.Cut(name, " by ")
	seat.DisplayName = "Practice opponent · " + title
	active := cloneDeck(deck)
	seat.RegisteredDeck, seat.Deck, seat.Ready = &deck, &active, true
	return nil
}
