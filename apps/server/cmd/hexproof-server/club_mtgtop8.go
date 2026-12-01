// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/html"
)

const top8Origin = "https://www.mtgtop8.com/"

var top8Formats = map[string]string{
	"standard": "ST", "pioneer": "PI", "modern": "MO",
	"legacy": "LE", "vintage": "VI", "pauper": "PAU",
}

var top8ID = regexp.MustCompile(`^[1-9][0-9]{0,9}$`)
var top8CardLine = regexp.MustCompile(`^[1-9][0-9]{0,2}[ \t]+[^<>\x00-\x1f]+$`)

type top8Event struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Date string `json:"date"`
}

type top8Deck struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Player string `json:"player"`
	Rank   string `json:"rank"`
}

type top8Page struct {
	Events   []top8Event `json:"events,omitempty"`
	Decks    []top8Deck  `json:"decks,omitempty"`
	Decklist string      `json:"decklist,omitempty"`
}

type top8CacheEntry struct {
	page    top8Page
	expires time.Time
}

type top8Request struct {
	done chan struct{}
	page top8Page
	err  error
}

type clubMTGTop8 struct {
	client   *http.Client
	mu       sync.Mutex
	cache    map[string]top8CacheEntry
	fetching map[string]*top8Request
}

func newClubMTGTop8() *clubMTGTop8 {
	return &clubMTGTop8{
		client: &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		cache:  make(map[string]top8CacheEntry), fetching: make(map[string]*top8Request),
	}
}

func (c *clubMTGTop8) register(mux *http.ServeMux) {
	mux.HandleFunc("GET /club-mtgtop8/{format}/events", c.serve)
	mux.HandleFunc("GET /club-mtgtop8/{format}/events/{event}", c.serve)
	mux.HandleFunc("GET /club-mtgtop8/{format}/events/{event}/decks/{deck}", c.serve)
}

func (c *clubMTGTop8) serve(w http.ResponseWriter, r *http.Request) {
	format, event, deck := top8Formats[r.PathValue("format")], r.PathValue("event"), r.PathValue("deck")
	if format == "" || (event != "" && !top8ID.MatchString(event)) || (deck != "" && !top8ID.MatchString(deck)) {
		http.Error(w, "Unsupported MTGTop8 format or ID.", http.StatusBadRequest)
		return
	}

	// Follow only IDs listed by MTGTop8 for this format and event. In particular,
	// the upstream export endpoint accepts a deck ID without checking its format.
	page, err := c.load(r.Context(), "format?f="+format, format, "", false)
	if err == nil && event != "" {
		if !slices.ContainsFunc(page.Events, func(e top8Event) bool { return e.ID == event }) {
			http.NotFound(w, r)
			return
		}
		page, err = c.load(r.Context(), "event?e="+event+"&f="+format, format, event, false)
	}
	if err == nil && deck != "" {
		if !slices.ContainsFunc(page.Decks, func(d top8Deck) bool { return d.ID == deck }) {
			http.NotFound(w, r)
			return
		}
		page, err = c.load(r.Context(), "mtgo?d="+deck, format, event, true)
	}
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "MTGTop8 deck data is unavailable. Please try again.", http.StatusBadGateway)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(page)
}

func (c *clubMTGTop8) load(ctx context.Context, path, format, event string, export bool) (top8Page, error) {
	c.mu.Lock()
	if entry, ok := c.cache[path]; ok && time.Now().Before(entry.expires) {
		c.mu.Unlock()
		return entry.page, nil
	}
	if pending := c.fetching[path]; pending != nil {
		c.mu.Unlock()
		select {
		case <-pending.done:
			return pending.page, pending.err
		case <-ctx.Done():
			return top8Page{}, ctx.Err()
		}
	}
	if len(c.fetching) >= 8 {
		c.mu.Unlock()
		return top8Page{}, errors.New("too many MTGTop8 requests")
	}
	pending := &top8Request{done: make(chan struct{})}
	c.fetching[path] = pending
	c.mu.Unlock()

	page, err := c.fetch(ctx, path, format, event, export)
	c.mu.Lock()
	if err == nil {
		if len(c.cache) >= 256 {
			var oldest string
			for k, entry := range c.cache {
				if oldest == "" || entry.expires.Before(c.cache[oldest].expires) {
					oldest = k
				}
			}
			delete(c.cache, oldest)
		}
		c.cache[path] = top8CacheEntry{page, time.Now().Add(10 * time.Minute)}
	}
	delete(c.fetching, path)
	pending.page, pending.err = page, err
	close(pending.done)
	c.mu.Unlock()
	return page, err
}

func (c *clubMTGTop8) fetch(ctx context.Context, path, format, event string, export bool) (top8Page, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, top8Origin+path, nil)
	if err != nil {
		return top8Page{}, err
	}
	req.Header.Set("User-Agent", "312TheGathering/1.0 (MTGTop8 deck picker)")
	resp, err := c.client.Do(req)
	if err != nil {
		return top8Page{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return top8Page{}, fmt.Errorf("MTGTop8 HTTP %d", resp.StatusCode)
	}
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) > limit {
		return top8Page{}, errors.New("could not read complete MTGTop8 response")
	}
	raw := string(data)
	_, params, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if strings.EqualFold(params["charset"], "ISO-8859-1") {
		// Both the event pages and the MTGO download use Latin-1.
		var decoded strings.Builder
		for _, b := range data {
			decoded.WriteRune(rune(b))
		}
		raw = decoded.String()
	}
	if export {
		list := strings.TrimSpace(strings.ReplaceAll(raw, "\r\n", "\n"))
		hasCard, sideboard := false, false
		for line := range strings.SplitSeq(list, "\n") {
			line = strings.TrimSpace(line)
			switch {
			case line == "":
			case line == "Sideboard" && hasCard && !sideboard:
				sideboard = true
			case top8CardLine.MatchString(line):
				hasCard = true
			default:
				return top8Page{}, errors.New("invalid MTGO export")
			}
		}
		if !hasCard {
			return top8Page{}, errors.New("empty MTGO export")
		}
		return top8Page{Decklist: list}, nil
	}
	root, err := html.Parse(strings.NewReader(raw))
	if err != nil {
		return top8Page{}, err
	}
	if event == "" {
		events := top8Events(root, format)
		if len(events) > 0 {
			return top8Page{Events: events}, nil
		}
	} else {
		decks := top8Decks(root, format, event)
		if len(decks) > 0 {
			return top8Page{Decks: decks}, nil
		}
	}
	return top8Page{}, errors.New("no matching MTGTop8 entries")
}

func top8Attribute(n *html.Node, name string) string {
	for _, attr := range n.Attr {
		if attr.Key == name {
			return attr.Val
		}
	}
	return ""
}

func top8Text(n *html.Node) string {
	var s strings.Builder
	for part := range n.Descendants() {
		if part.Type == html.TextNode {
			s.WriteString(part.Data)
		}
	}
	return strings.Join(strings.Fields(s.String()), " ")
}

func top8EventLink(n *html.Node, format string) url.Values {
	u, err := url.Parse(top8Attribute(n, "href"))
	if err != nil || u.IsAbs() || u.Host != "" || (u.Path != "" && u.Path != "event" && u.Path != "/event") {
		return nil
	}
	q := u.Query()
	if q.Get("f") != format || !top8ID.MatchString(q.Get("e")) {
		return nil
	}
	return q
}

func top8Events(root *html.Node, format string) []top8Event {
	var events []top8Event
	seen := make(map[string]bool)
	for row := range root.Descendants() {
		if row.Data != "tr" || top8Attribute(row, "class") != "hover_tr" {
			continue
		}
		var e top8Event
		for node := range row.Descendants() {
			switch node.Data {
			case "a":
				if q := top8EventLink(node, format); e.ID == "" && q.Get("e") != "" && q.Get("d") == "" {
					e.ID, e.Name = q.Get("e"), top8Text(node)
				}
			case "td":
				if top8Attribute(node, "class") == "S12" {
					e.Date = top8Text(node)
				}
			}
		}
		if e.Name != "" && !seen[e.ID] {
			seen[e.ID] = true
			events = append(events, e)
		}
	}
	return events
}

func top8Decks(root *html.Node, format, event string) []top8Deck {
	var decks []top8Deck
	seen := make(map[string]bool)
	for row := range root.Descendants() {
		class := top8Attribute(row, "class")
		if row.Data != "div" || (class != "hover_tr" && class != "chosen_tr") {
			continue
		}
		var d top8Deck
		for node := range row.Descendants() {
			switch node.Data {
			case "div":
				if top8Attribute(node, "class") == "S14" && top8Attribute(node, "align") == "center" {
					d.Rank = top8Text(node)
				}
			case "a":
				if top8Attribute(node, "class") == "player" {
					d.Player = top8Text(node)
				} else if q := top8EventLink(node, format); q.Get("e") == event && top8ID.MatchString(q.Get("d")) {
					if name := top8Text(node); name != "" {
						d.ID, d.Name = q.Get("d"), name
					}
				}
			}
		}
		if d.ID != "" && !seen[d.ID] {
			seen[d.ID] = true
			decks = append(decks, d)
		}
	}
	return decks
}
