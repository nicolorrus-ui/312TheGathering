//go:build engineintegration

// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package server

import (
	"os"
	"path/filepath"
	"testing"

	"hexproof/server/internal/protocol"
	"hexproof/server/internal/rulesengine/forge"
)

// Run the same consent, failure, successful replacement, stale-id and continued
// play assertions against independent actual Java engines and private decks.
func TestLiveForgeRewindVerifiedBranch(t *testing.T) {
	root, overlay := os.Getenv("HEXPROOF_REAL_FORGE_ROOT"), os.Getenv("HEXPROOF_TEST_FORGE_OVERLAY")
	if root == "" || overlay == "" {
		t.Fatal("pinned Forge runtime and overlay paths are required")
	}
	config := DefaultConfig()
	config.ClubMode = true
	config.MaxForgeGames = 2
	config.RetentionDir = t.TempDir()
	runtime := forge.JavaOverlayProcessConfig(os.Getenv("HEXPROOF_FORGE_JAVA"), filepath.Join(root, "forge-harness.jar"), filepath.Join(root, "forge-gui"), overlay)
	runtime.Args = append([]string{"-Xmx768m", "-XX:+UseSerialGC", "-XX:ActiveProcessorCount=2", "-Djava.awt.headless=true"}, runtime.Args...)
	config.ForgeRuntime = &runtime
	h, err := NewHandlerWithConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = h.Close() })
	r, members := newWaitingSupervisedRoom(t, h, "real-rewind", protocol.RulesModeForge, 60)
	for _, m := range members {
		deck := protocol.DeckSelect{Name: "Fixture", Format: protocol.FormatModern, DeckFormat: protocol.DeckFormatCustom, Mainboard: []protocol.DeckCard{
			{Name: "Mountain", SetCode: "M11", CollectorNumber: "242", Count: 24},
			{Name: "Lightning Bolt", SetCode: "M11", CollectorNumber: "149", Count: 36},
		}}
		if _, err := h.hub.SelectDeck(m.ConnectionID, deck, r); err != nil {
			t.Fatal(err)
		}
	}
	startSupervisedRoom(t, h, r, members)
	verifyForgeRewindBranch(t, h, r, members)
}
