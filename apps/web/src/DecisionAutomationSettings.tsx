// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useRef, useState } from "react";
import { dismissOpenDetails } from "./boardMotion";
import { decisionResponse, defaultPreferences, portableMatch, profileBindingKey, profileForOrder, profileMatches,
  type Preferences, type TriggerMode, type TriggerProfile } from "./decisionAutomation";
import type { PendingCast, Prompt } from "./protocol";
import "./decision-automation.css";

const prefix = "hexproof-club.decisions.v1";
export type ProfileScope = "game" | "browser";
const modes: TriggerMode[] = ["manual", "conservative", "always"];

function read(key: string, scope: ProfileScope = "browser"): unknown {
  try { return JSON.parse((scope === "game" ? sessionStorage : localStorage).getItem(key) ?? "null"); }
  catch { return null; }
}

function write(key: string, value: unknown, scope: ProfileScope = "browser") {
  try { (scope === "game" ? sessionStorage : localStorage).setItem(key, JSON.stringify(value)); }
  catch { /* Private browsing can restrict storage. The current board still keeps this preference. */ }
}

function readPreferences(): Preferences {
  const saved = read(prefix) as Partial<Preferences> | null;
  return {
    forced: typeof saved?.forced === "boolean" ? saved.forced : defaultPreferences.forced,
    castFollowup: saved?.castFollowup === true,
    useSaved: saved?.useSaved !== false,
    triggers: saved?.triggers && modes.includes(saved.triggers) ? saved.triggers : defaultPreferences.triggers,
  };
}

function validProfile(profile: Partial<TriggerProfile> | null): profile is TriggerProfile {
  return Boolean(profile && typeof profile.context === "string" && profile.context && Array.isArray(profile.order) &&
    profile.order.length > 1 && profile.order.every(key => typeof key === "string" && key) &&
    new Set(profile.order).size === profile.order.length && Array.isArray(profile.labels) &&
    profile.labels.length === profile.order.length && profile.labels.every(label => typeof label === "string"));
}

function readBindings(gameKey: string): Map<string, string> {
  const saved = read(gameKey + ".bindings", "game");
  return new Map(Array.isArray(saved) ? saved.filter(entry => Array.isArray(entry) && entry.length === 2 &&
    entry.every(value => typeof value === "string")) : []);
}

function readProfiles(key: string, scope: ProfileScope): TriggerProfile[] {
  const saved = read(key, scope);
  return Array.isArray(saved) ? saved.filter(validProfile) : [];
}

export function useDecisionAutomation(roomId: string, gameId: string, seat: number) {
  const gameKey = `${prefix}.orders:${JSON.stringify([roomId, gameId, seat])}`;
  const browserKey = prefix + ".orders";
  const [preferences, setPreferences] = useState(readPreferences);
  const [browserProfiles, setBrowserProfiles] = useState(() => readProfiles(browserKey, "browser"));
  const [game, setGame] = useState(() => ({ key: gameKey, profiles: readProfiles(gameKey, "game") }));
  // Boards normally remount for a new game. Handle a seat/room change before
  // matching this render's prompt as well.
  if (game.key !== gameKey) setGame({ key: gameKey, profiles: readProfiles(gameKey, "game") });
  const gameProfiles = game.key === gameKey ? game.profiles : [];
  const bindings = useRef<{ key: string; values: Map<string, string> } | null>(null);
  if (bindings.current?.key !== gameKey) bindings.current = { key: gameKey, values: readBindings(gameKey) };

  function bind(profile: TriggerProfile) {
    const values = bindings.current!.values, key = profileBindingKey(profile);
    if (values.get(key) === profile.context) return;
    values.set(key, profile.context);
    write(gameKey + ".bindings", [...values], "game");
  }

  function update(preference: Partial<Preferences>) {
    const next = { ...preferences, ...preference };
    setPreferences(next);
    write(prefix, next);
  }

  function saveProfiles(scope: ProfileScope, profiles: TriggerProfile[]) {
    if (scope === "game") {
      setGame({ key: gameKey, profiles });
      write(gameKey, profiles, scope);
    } else {
      setBrowserProfiles(profiles);
      write(browserKey, profiles, scope);
    }
  }

  function forget(scope: ProfileScope, profile: TriggerProfile) {
    const current = scope === "game" ? gameProfiles : browserProfiles;
    saveProfiles(scope, current.filter(stored => !(scope === "browser" ? portableMatch : profileMatches)(stored, profile)));
  }

  function remember(scope: ProfileScope, prompt: Prompt, ids: string[]) {
    const profile = profileForOrder(prompt, seat, ids);
    if (!profile || prompt.roomId !== roomId || prompt.gameId !== gameId) return;
    if (scope === "browser" && !profile.portableContext) return;
    const current = scope === "game" ? gameProfiles : browserProfiles;
    const matches = scope === "game" ? profileMatches : portableMatch;
    if (scope === "browser") profile.originGame = gameKey;
    if (profile.portableContext) bind(profile);
    saveProfiles(scope, [...current.filter(stored => !matches(stored, profile)), profile]);
    // A saved game override has precedence. Saving a new permanent order from
    // the same game should take effect immediately.
    if (scope === "browser" && gameProfiles.some(stored => profileMatches(stored, profile))) forget("game", profile);
  }

  function matchBrowser(prompt: Prompt) {
    if (!preferences.useSaved || preferences.triggers === "manual" || prompt.kind !== "reorder") return;
    const candidate = profileForOrder(prompt, seat, prompt.orderItems.map(item => item.responseId));
    if (!candidate?.portableContext || gameProfiles.some(profile => profileMatches(profile, candidate))) return;
    const stored = browserProfiles.find(profile => portableMatch(profile, candidate));
    if (!stored) return;
    // A portable profile can bind a proven equivalent group once per game.
    // Replacing or blinking one of those sources requires a fresh decision.
    const pinned = stored.originGame === gameKey ? stored.context : bindings.current!.values.get(profileBindingKey(stored));
    if (pinned !== undefined && pinned !== candidate.context) return;
    return { ...stored, context: candidate.context };
  }

  function pinOrder(prompt: Prompt) {
    const match = matchBrowser(prompt);
    if (match) bind(match);
  }

  function responseFor(prompt?: Prompt, pendingCast?: PendingCast) {
    if (!prompt || prompt.roomId !== roomId || prompt.gameId !== gameId) return;
    const portable = matchBrowser(prompt);
    return decisionResponse(prompt, seat, preferences, portable ? [...gameProfiles, portable] : gameProfiles, pendingCast);
  }

  return { seat, preferences, update, gameProfiles, browserProfiles, profileForOrder: (p: Prompt, ids: string[]) =>
    profileForOrder(p, seat, ids), remember, forget, responseFor, pinOrder };
}

export type DecisionAutomation = ReturnType<typeof useDecisionAutomation>;

export function DecisionAutomationSettings({ automation }: { automation: DecisionAutomation }) {
  const { preferences, update, gameProfiles, browserProfiles, forget } = automation;
  return <details className="log decision-settings">
    <summary onClick={event => dismissOpenDetails(event.currentTarget)}>Decision settings</summary>
    <div className="log-content">
      <label><input type="checkbox" checked={preferences.forced} onChange={event => update({ forced: event.target.checked })} />
        Complete required choices with one legal answer</label>
      <label><input type="checkbox" checked={preferences.castFollowup} onChange={event => update({ castFollowup: event.target.checked })} />
        Choose the only required target when casting, even if I could cancel</label>
      <label>Your simultaneous triggers<select value={preferences.triggers}
        onChange={event => update({ triggers: event.target.value as TriggerMode })}>
        <option value="manual">Always ask</option><option value="conservative">Conservative</option>
        <option value="always">Always order automatically</option>
      </select></label>
      <label><input type="checkbox" checked={preferences.useSaved} onChange={event => update({ useSaved: event.target.checked })} />
        Use remembered trigger orders</label>
      <p>{preferences.triggers === "conservative" ? "Ask about unfamiliar orders. Forge may order interchangeable triggers."
        : preferences.triggers === "always" ? "Use Forge’s displayed order for unfamiliar triggers you control."
        : "Choose the resolution order each time."}</p>
      <button className="quiet" type="button" onClick={() => update(defaultPreferences)}>Restore default settings</button>
      {(["game", "browser"] as const).map(scope => {
        const profiles = scope === "game" ? gameProfiles : browserProfiles;
        if (!profiles.length) return null;
        return <section key={scope} aria-label={scope === "game" ? "Orders for this game" : "Saved trigger orders"}>
          <h3>{scope === "game" ? "Orders for this game" : "Saved trigger orders"}</h3>
          <ul>{profiles.map(profile => <li key={JSON.stringify([profile.context, profile.order])}>
            <ol>{profile.labels.map((label, index) => <li key={index}>{label}</li>)}</ol>
            <button type="button" onClick={() => forget(scope, profile)}>Forget order</button>
          </li>)}</ul>
        </section>;
      })}
    </div>
  </details>;
}
