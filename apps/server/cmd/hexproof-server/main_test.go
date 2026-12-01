// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package main

import (
	"io"
	"os"
	"reflect"
	"strings"
	"testing"

	"hexproof/server/internal/server"
)

func TestHostedForgeRuntimeDiscardsPrivateDiagnostics(t *testing.T) {
	configured := hostedForgeRuntimeConfig("java", "/runtime/forge-harness.jar", "/runtime/forge-gui")
	if configured.Stderr != io.Discard {
		t.Fatal("hosted Forge must not forward raw engine diagnostics")
	}
	if configured.Command != "java" || !reflect.DeepEqual(configured.Args, []string{
		"-jar", "/runtime/forge-harness.jar", "--interactive-server", "--forge-home", "/runtime/forge-gui",
	}) {
		t.Fatalf("hosted runtime configuration = %+v", configured)
	}
}

func TestForgeRuntimeDefaults(t *testing.T) {
	t.Setenv("HEXPROOF_FORGE_HARNESS", "/srv/forge/forge-harness.jar")
	t.Setenv("HEXPROOF_FORGE_HOME", "/srv/forge/forge-gui")
	t.Setenv("HEXPROOF_FORGE_JAVA", "/usr/lib/jvm/java-21/bin/java")

	harness, home, javaCommand := forgeRuntimeDefaults()
	if harness != "/srv/forge/forge-harness.jar" || home != "/srv/forge/forge-gui" ||
		javaCommand != "/usr/lib/jvm/java-21/bin/java" {
		t.Fatalf("Forge defaults = %q, %q, %q", harness, home, javaCommand)
	}
}

func TestForgeRuntimeDefaultsUseJavaFromPath(t *testing.T) {
	t.Setenv("HEXPROOF_FORGE_HARNESS", "")
	t.Setenv("HEXPROOF_FORGE_HOME", "")
	t.Setenv("HEXPROOF_FORGE_JAVA", "")

	harness, home, javaCommand := forgeRuntimeDefaults()
	if harness != "" || home != "" || javaCommand != "java" {
		t.Fatalf("Forge defaults = %q, %q, %q", harness, home, javaCommand)
	}
}

func TestForgeGameLimit(t *testing.T) {
	for _, value := range []string{"", "0", "-1", "unlimited", "1.5", "99999999999999999999999999"} {
		if _, err := parseForgeGameLimit(value); err == nil {
			t.Errorf("accepted invalid Forge process limit %q", value)
		}
	}
	for _, value := range []string{"1", " 2 ", "16"} {
		if limit, err := parseForgeGameLimit(value); err != nil || limit < 1 {
			t.Errorf("rejected Forge process limit %q: %d, %v", value, limit, err)
		}
	}
	t.Setenv("HEXPROOF_FORGE_MAX_GAMES", "")
	t.Setenv("CLUB_MAX_GAMES", "")
	if _, err := forgeGameLimit(nil, false); err == nil {
		t.Fatal("explicit empty capacity environment silently used a default")
	}
	if err := os.Unsetenv("HEXPROOF_FORGE_MAX_GAMES"); err != nil {
		t.Fatal(err)
	}
	check := func(override *string, club bool, want int) {
		t.Helper()
		if got, err := forgeGameLimit(override, club); err != nil || got != want {
			t.Fatalf("Forge limit in Club mode %t = %d, %v; want %d", club, got, err, want)
		}
	}
	check(nil, true, 10)
	check(nil, false, 1)
	t.Setenv("HEXPROOF_FORGE_MAX_GAMES", "2")
	check(nil, true, 2)
	t.Setenv("CLUB_MAX_GAMES", "4")
	check(nil, true, 4)
	check(nil, false, 2)
	t.Setenv("CLUB_MAX_GAMES", "invalid")
	if _, err := forgeGameLimit(nil, true); err == nil {
		t.Fatal("accepted an invalid Club limit")
	}
	explicit := "3"
	check(&explicit, true, 3)
}

func TestPeerSTUNEnvironmentDefaults(t *testing.T) {
	t.Setenv("HEXPROOF_PEER_STUN_SERVERS", "")
	if got := splitCommaSeparated(peerSTUNServersDefault()); got == nil || len(got) != 0 {
		t.Fatalf("explicit empty environment must disable discovery: %v", got)
	}
	t.Setenv("HEXPROOF_PEER_STUN_SERVERS", "stun:192.0.2.1:3478, stun:192.0.2.2:3478")
	if got := splitCommaSeparated(peerSTUNServersDefault()); !reflect.DeepEqual(got,
		[]string{"stun:192.0.2.1:3478", "stun:192.0.2.2:3478"}) {
		t.Fatalf("environment endpoints = %v", got)
	}
	if err := os.Unsetenv("HEXPROOF_PEER_STUN_SERVERS"); err != nil {
		t.Fatal(err)
	}
	if got := peerSTUNServersDefault(); got != strings.Join(server.DefaultConfig().PeerSTUNServers, ",") {
		t.Fatalf("missing environment must select managed endpoints: %q", got)
	}
}
