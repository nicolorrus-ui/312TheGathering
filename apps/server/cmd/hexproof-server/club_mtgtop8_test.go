// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestClubMTGTop8Picker(t *testing.T) {
	const formatPage = `<table>
<tr class=hover_tr><td><a href=event?e=42&f=MO>Troph` + "\xe9" + `e &amp; Cup</a> @ <a href=event?e=42&f=MO>Store</a></td><td class=S12>07/02/26</td></tr>
<tr class=hover_tr><td><a href=/event?e=42&f=MO>Duplicate event</a></td></tr>
<tr class=hover_tr><td><a href=event?e=24&f=LE>Another format</a></td></tr>
<tr class=hover_tr><td><a href=https://example.org/event?e=11&f=MO>External</a></td></tr>
</table>`
	const eventPage = `<div class=chosen_tr><div class=S14 align=center>3-4</div>
<a href=?e=42&d=101&f=MO><img src=/thumbnail.jpg></a>
<a href=?e=42&d=101&f=MO>Azorius Control</a><a class=player href=search?player=P>P</a></div>
<div class=hover_tr><a href=?e=24&d=9&f=MO>Wrong event</a></div>`
	const decklist = "4 Solitude\r\n2 Hallowed Fountain\r\nSideboard\r\n1 Dovin's Veto\r\n"
	source := newClubMTGTop8()
	pages := map[string]string{
		"format?f=MO": formatPage, "event?e=42&f=MO": eventPage, "mtgo?d=101": decklist,
	}
	var calls int
	source.client.Transport = cardArtTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		key := strings.TrimPrefix(r.URL.String(), top8Origin)
		body, ok := pages[key]
		if !ok {
			t.Fatalf("unexpected upstream URL %s", r.URL)
		}
		header := make(http.Header)
		header.Set("Content-Type", "text/plain; charset=ISO-8859-1")
		return &http.Response{StatusCode: 200, Header: header, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	mux := http.NewServeMux()
	source.register(mux)
	query := func(path string, status int) top8Page {
		t.Helper()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", "/club-mtgtop8/"+path, nil))
		if rec.Code != status {
			t.Fatalf("%s: %d %s", path, rec.Code, rec.Body)
		}
		var result top8Page
		if status == http.StatusOK {
			if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	const events = "modern/events"
	choices := query(events, 200).Events
	if len(choices) != 1 || choices[0] != (top8Event{"42", "Trophée & Cup", "07/02/26"}) {
		t.Fatalf("events: %+v", choices)
	}
	decks := query(events+"/42", 200).Decks
	if len(decks) != 1 || decks[0] != (top8Deck{"101", "Azorius Control", "P", "3-4"}) {
		t.Fatalf("decks: %+v", decks)
	}
	for range 2 {
		got := query(events+"/42/decks/101", 200).Decklist
		if got != strings.TrimSpace(strings.ReplaceAll(decklist, "\r\n", "\n")) {
			t.Fatalf("decklist: %q", got)
		}
	}
	query("custom/events", 400)
	query(events+"/bad", 400)
	query(events+"/42/decks/1%262", 400)
	query(events+"/11", 404)
	query(events+"/42/decks/2", 404)
	if calls != 3 {
		t.Errorf("got %d upstream requests, want 3", calls)
	}
}

func TestClubMTGTop8RejectsInvalidExportAndCanRetry(t *testing.T) {
	c := newClubMTGTop8()
	body := "<html>Temporary outage</html>"
	c.client.Transport = cardArtTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	for _, invalid := range []string{body, "", "Sideboard\n1 Island"} {
		body = invalid
		if _, err := c.load(t.Context(), "mtgo?d=1", "MO", "42", true); err == nil {
			t.Fatalf("accepted %q", invalid)
		}
	}
	body = "3 Plains"
	if p, err := c.load(t.Context(), "mtgo?d=1", "MO", "42", true); err != nil || p.Decklist != body {
		t.Fatalf("retry returned %+v, %v", p, err)
	}
}

// Opt-in smoke test for the live upstream format, event and MTGO export pages.
func TestClubMTGTop8Live(t *testing.T) {
	if os.Getenv("CLUB_TEST_MTGTOP8_LIVE") != "1" {
		t.Skip("set CLUB_TEST_MTGTOP8_LIVE=1 to query mtgtop8.com")
	}
	mux := http.NewServeMux()
	newClubMTGTop8().register(mux)
	request := func(path string) top8Page {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/club-mtgtop8/"+path, nil))
		if w.Code != 200 {
			t.Fatalf("%s: HTTP %d %s", path, w.Code, w.Body)
		}
		var p top8Page
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	for format := range top8Formats {
		events := request(format + "/events").Events
		if len(events) == 0 {
			t.Fatalf("%s: no events", format)
		}
		event := format + "/events/" + events[0].ID
		decks := request(event).Decks
		if len(decks) == 0 {
			t.Fatalf("%s: no decks", event)
		}
		export := request(event + "/decks/" + decks[0].ID)
		if export.Decklist == "" {
			t.Fatalf("%s: no export", event)
		}
		t.Logf("%s: %s, %s by %s (%d lines)", format, events[0].Name, decks[0].Name, decks[0].Player, strings.Count(export.Decklist, "\n")+1)
	}
}
