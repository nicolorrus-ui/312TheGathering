// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { parseDeck } from "./decks";
import { formatLabel, type Deck, type DeckFormat } from "./protocol";
import "./mtgtop8.css";

type Event = { id: string; name: string; date: string };
type Entry = { id: string; name: string; player: string; rank: string };
type Selection =
  | { step: "events" }
  | { step: "decks"; event: Event }
  | { step: "import"; event: Event; entry: Entry };
type Results = { events: Event[] } | { decks: Entry[] } | { error: string };

const deckId = (event: Event, entry: Entry) => `mtgtop8:${event.id}:${entry.id}`;

function Browser({ format, close, choose, unavailable }: {
  format: DeckFormat; close: () => void; choose: (deck: Deck) => void; unavailable: string[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, setSelection] = useState<Selection>({ step: "events" });
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Results>();
  const [query, setQuery] = useState("");
  const chooseRef = useRef(choose);
  useEffect(() => { chooseRef.current = choose; }, [choose]);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const event = selection.step !== "events" ? selection.event : undefined;
      const entry = selection.step === "import" ? selection.entry : undefined;
      const path = `/club-mtgtop8/${format}/events${event ? "/" + encodeURIComponent(event.id) : ""}${entry ? "/decks/" + encodeURIComponent(entry.id) : ""}`;
      try {
        const response = await fetch(path, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (selection.step === "import") {
          const { event, entry } = selection;
          chooseRef.current(parseDeck(deckId(event, entry), entry.name, data.decklist));
        } else if (selection.step === "events" && Array.isArray(data.events)) {
          setResult({ events: data.events });
        } else if (selection.step === "decks" && Array.isArray(data.decks)) {
          setResult({ decks: data.decks });
        } else {
          throw new Error();
        }
      } catch {
        if (!controller.signal.aborted) setResult({ error: `Could not load ${selection.step === "import" ? "this decklist" : selection.step} from MTGTop8.` });
      }
    }
    void load();
    return () => controller.abort();
  }, [format, selection, attempt]);

  function navigate(next: Selection) {
    setResult(undefined);
    setQuery("");
    setSelection(next);
  }
  const search = query.trim().toLowerCase();
  const events = result && "events" in result ? result.events.filter((event) => event.name.toLowerCase().includes(search)) : undefined;
  const decks = result && "decks" in result ? result.decks.filter((entry) => `${entry.name} ${entry.player}`.toLowerCase().includes(search)) : undefined;
  return createPortal(<dialog ref={dialog} className="mtgtop8-dialog" aria-label={`${formatLabel(format)} decks on MTGTop8`} onCancel={close}>
    <header><div><small>MTGTop8 · {formatLabel(format)}</small>
      <h2>{selection.step === "events" ? "Recent events" : selection.event.name}</h2></div>
      <button type="button" className="quiet" onClick={close}>Close</button></header>
    {selection.step !== "events" && <button type="button" className="quiet mtgtop8-back"
      onClick={() => navigate(selection.step === "import" ? { step: "decks", event: selection.event } : { step: "events" })}>
      {selection.step === "import" ? "Back to decks" : "Back to events"}</button>}
    {!result && <p role="status">Loading {selection.step === "import" ? selection.entry.name : selection.step}…</p>}
    {result && "error" in result && <div><p role="alert">{result.error}</p>
      <button type="button" onClick={() => { setResult(undefined); setAttempt((value) => value + 1); }}>Retry</button></div>}
    {(events || decks) && <label>Filter {events ? "events" : "decks or players"}
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
    <ul className="mtgtop8-results">
      {events?.map((event) => <li key={event.id}><button type="button" onClick={() => navigate({ step: "decks", event })}>
        <strong>{event.name}</strong><span>{event.date}</span></button></li>)}
      {selection.step === "decks" && decks?.map((entry) => <li key={entry.id}><button type="button"
        disabled={unavailable.includes(deckId(selection.event, entry))}
        onClick={() => navigate({ step: "import", event: selection.event, entry })}>
        <strong>{entry.name}</strong><span>{[entry.rank, entry.player].filter(Boolean).join(" · ")}</span></button></li>)}
    </ul>
    {(events?.length === 0 || decks?.length === 0) && <p role="status">{search ? "No matches." : events ? "No events available." : "No decks available."}</p>}
  </dialog>, document.body);
}

export function MtgTop8Picker({ format, onChoose, unavailable = [] }: {
  format: DeckFormat; onChoose: (deck: Deck) => void; unavailable?: string[];
}) {
  const [open, setOpen] = useState(false);
  if (format === "custom") return null;
  return <>
    <button className="quiet" type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>Browse MTGTop8</button>
    {open && <Browser key={format} format={format} unavailable={unavailable} close={() => setOpen(false)} choose={(deck) => {
      onChoose(deck);
      setOpen(false);
    }} />}
  </>;
}
