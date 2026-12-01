// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"strings"
	"testing"

	"hexproof/server/internal/protocol"
)

func TestClubManualDuelPrivateTable(t *testing.T) {
	srv, handler := newTestServer(t)
	handler.config.ClubMode = true
	alice, bob := dial(t, srv), dial(t, srv)
	defer alice.close()
	defer bob.close()
	alice.hello("Alice")
	bob.hello("Bob")
	create := protocol.RoomCreate{Name: "Table", Format: protocol.FormatModern, DeckFormat: protocol.DeckFormatCustom,
		MatchMode: protocol.MatchBO1, RulesMode: protocol.RulesModeManual, MaxSeats: 2,
		CardLoadMode: protocol.CardLoadBackground, Password: "table-test"}
	sendClubWatchCommand(t, alice, protocol.TypeRoomCreate, create)
	var created protocol.RoomCreated
	if err := alice.recvType(protocol.TypeRoomCreated).DecodePayload(&created); err != nil {
		t.Fatal(err)
	}
	sendClubWatchCommand(t, bob, protocol.TypeRoomJoin, protocol.RoomJoin{RoomID: created.RoomID, Password: create.Password})
	bob.recvType(protocol.TypeRoomJoined)
	for i, player := range []*wsClient{alice, bob} {
		deck := modernTestDeck("My deck")
		deck.Mainboard[0].Name = []string{"Mountain", "Island"}[i]
		deck.Mainboard[0].SetCode, deck.Mainboard[0].CollectorNumber = "", ""
		sendClubWatchCommand(t, player, protocol.TypeDeckSelect, deck)
		player.recvType(protocol.TypeDeckSelected)
		sendClubWatchCommand(t, player, protocol.TypePlayerReady, protocol.PlayerReady{Ready: true})
		player.recvType(protocol.TypePlayerReadyChanged)
	}
	for i, player := range []*wsClient{alice, bob} {
		var load protocol.MatchLoadRequired
		if err := player.recvType(protocol.TypeMatchLoadRequired).DecodePayload(&load); err != nil || len(load.CardKeys) != 0 {
			t.Fatalf("unexpected deck identities in preload manifest: %v, %v", load, err)
		}
		var snapshot protocol.GameSnapshot
		if err := player.recvType(protocol.TypeGameSnapshot).DecodePayload(&snapshot); err != nil {
			t.Fatal(err)
		}
		if len(snapshot.Seats[i].Hand) != 7 || len(snapshot.Seats[1-i].Hand) != 0 {
			t.Fatal("incorrect private hand projection")
		}
	}
	// Reading an opponent's library needs their decision, and the response
	// authorizes the revealed prefix only.
	other := 1
	sendClubWatchCommand(t, alice, protocol.TypeGameDumpZone, protocol.GameDumpZone{Seat: &other, Zone: "library", TopCount: 2})
	alice.recvType(protocol.TypeGameZoneDumpPending)
	var request protocol.GameZoneDumpRequested
	if err := bob.recvType(protocol.TypeGameZoneDumpRequested).DecodePayload(&request); err != nil {
		t.Fatal(err)
	}
	sendClubWatchCommand(t, bob, protocol.TypeGameRespondZoneDump, protocol.GameRespondZoneDump{ApprovalID: request.ApprovalID, Approved: true})
	var view protocol.GameZoneDumped
	if err := alice.recvType(protocol.TypeGameZoneDumped).DecodePayload(&view); err != nil || len(view.Cards) != 2 || view.Cards[0].Name != "Island" {
		t.Fatalf("wrong approved library: %+v, %v", view, err)
	}
	sendClubWatchCommand(t, alice, protocol.TypeGameResolveLibraryView, protocol.GameResolveLibraryView{
		SourceSeat: &other, ApprovalID: view.ApprovalID, RemainderPlacement: "top",
		Assignments: []protocol.LibraryViewAssignment{{CardID: view.Cards[1].ID, ToZone: "library_top"}, {CardID: view.Cards[0].ID, ToZone: "library_bottom"}},
	})
	alice.recvType(protocol.TypeGameLibraryViewResolved)
	sendClubWatchCommand(t, alice, protocol.TypeGameCreateToken, protocol.GameCreateToken{
		Name: "Custom fox", TypeLine: "3/3 blue Fox", Position: &protocol.CardPosition{X: .5, Y: .5},
	})
	var token protocol.GameTokenCreated
	if err := alice.recvType(protocol.TypeGameTokenCreated).DecodePayload(&token); err != nil {
		t.Fatal(err)
	}
	value := 4
	sendClubWatchCommand(t, alice, protocol.TypeGameSetCardCounter, protocol.GameSetCardCounter{
		CardID: token.CardID, Kind: "ability", Label: "Echo", Value: &value,
	})
	alice.recvType(protocol.TypeGameCardCounterSet)
	value = -7
	sendClubWatchCommand(t, alice, protocol.TypeGameSetCounter, protocol.GameSetCounter{Counter: "life", Value: &value})
	alice.recvType(protocol.TypeGameCounterSet)
	final := alice.recvType(protocol.TypeGameSnapshot)
	var snapshot protocol.GameSnapshot
	if err := final.DecodePayload(&snapshot); err != nil {
		t.Fatal(err)
	}
	if snapshot.Seats[0].Life != -7 || snapshot.Seats[0].Battlefield[0].Counters[0].Label != "Echo" ||
		snapshot.Result != nil || strings.Contains(string(final.Payload), "Island") {
		t.Fatal("unexpected life, token, hidden projection, or automatic game result")
	}
	if clubManualCommandAllowed(protocol.RulesModeForge, protocol.TypeGameCreateToken) {
		t.Fatal("manual mutations enabled for Forge")
	}
}
