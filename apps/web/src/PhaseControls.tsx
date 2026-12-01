// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useId, useState, useSyncExternalStore } from "react";
import type { RulesPriority, Snapshot } from "./protocol";

import { defaultPrioritySettings, phases, stepOf, type PrioritySettings, type YieldTarget } from "./priorityPolicy";
import "./priority-controls.css";

const sides = [["own", "My turn", "Me"], ["other", "Opponent's turn", "Opp."]] as const;
const stopKeys = phases.flatMap(([phase]) => sides.map(([side]) => `${side}:${phase}`));
// Earlier clients wrote these 20 stops even when the player never touched the rail.
const previousDefaultStops = [
  "upkeep", "main1", "combatBegin", "combatDeclareAttackers", "combatDeclareBlockers",
  "combatFirstStrikeDamage", "combatDamage", "combatEnd", "main2", "endOfTurn",
].flatMap(phase => sides.map(([side]) => `${side}:${phase}`));
const legacyStorageKey = "hexproof-club.priority.v1";
const stopsStorageKey = "hexproof-club.priority.v2";
const settingsKey = "312TheGathering.prioritySettings";

function readSettings(): PrioritySettings {
  const settings = { ...defaultPrioritySettings };
  try {
    const raw = JSON.parse(localStorage.getItem(settingsKey) ?? "{}");
    if (["manual", "conservative", "smart"].includes(raw.mode)) settings.mode = raw.mode;
    for (const key of ["ignoreMana", "afterOwn", "stopOnNewStack", "retainStackPriority"] as const)
      if (typeof raw[key] === "boolean") settings[key] = raw[key];
  } catch { /* Use defaults if storage is unavailable. */ }
  return settings;
}

function validStops(saved: unknown) {
  return new Set(Array.isArray(saved) ? stopKeys.filter(key => saved.includes(key)) : []);
}

function readStopPreferences() {
  try {
    const current = localStorage.getItem(stopsStorageKey);
    if (current !== null) {
      const saved = JSON.parse(current);
      return { stops: validStops(saved?.stops), canRestorePrevious: saved?.canRestorePrevious === true };
    }
    const legacy: unknown = JSON.parse(localStorage.getItem(legacyStorageKey) ?? "null");
    const stops = validStops(legacy);
    const matchesPreset = Array.isArray(legacy) && legacy.length === previousDefaultStops.length &&
      previousDefaultStops.every(key => stops.has(key));
    return { stops: matchesPreset ? new Set<string>() : stops, canRestorePrevious: matchesPreset };
  } catch {
    // A browser can block storage. Use in-memory preferences in that case.
  }
  return { stops: new Set<string>(), canRestorePrevious: false };
}

function toggleKey(stops: Set<string>, key: string) {
  const next = new Set(stops);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function usePriorityStops(roomId: string, online: boolean, sendPriority: (preference: RulesPriority) => void,
  enabled: boolean) {
  const [{ stops, canRestorePrevious }, setStopPreferences] = useState(readStopPreferences);
  const [temporary, setTemporary] = useState(new Set<string>());
  const [oneShot, setOneShot] = useState(false);
  const [settings, setSettings] = useState(readSettings);
  useEffect(() => {
    if (enabled) try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch { /* Storage can be disabled. */ }
  }, [settings, enabled]);
  useEffect(() => { if (!online) setTemporary(new Set()); }, [online]);
  const holdKey = `${legacyStorageKey}.hold:${roomId}`;
  const [hold, setHold] = useState(() => {
    try { return sessionStorage.getItem(holdKey) !== "false"; } catch { return true; }
  });

  useEffect(() => {
    if (!enabled) return;
    try {
      localStorage.setItem(stopsStorageKey, JSON.stringify({ stops: [...stops], canRestorePrevious }));
    } catch { /* Storage can be disabled. */ }
  }, [enabled, stops, canRestorePrevious]);
  useEffect(() => {
    if (!enabled) return;
    try { sessionStorage.setItem(holdKey, String(hold)); } catch { /* Storage can be disabled. */ }
  }, [enabled, holdKey, hold]);
  useEffect(() => {
    if (!enabled || !online) return;
    const published = new Set([...stops].map((key) => key.replace(/:endOfTurn$/, ":end")));
    sendPriority({ roomId, hold, stops: [...published], fullControl: true });
  }, [enabled, roomId, online, hold, stops, sendPriority]);

  function toggleStop(key: string) {
    if (oneShot) setTemporary(old => toggleKey(old, key));
    else setStopPreferences(old => ({ ...old, stops: toggleKey(old.stops, key) }));
  }

  function finishStopMigration(choice: "restore" | "keep") {
    setStopPreferences(old => ({
      stops: choice === "restore" ? new Set([...old.stops, ...previousDefaultStops]) : old.stops,
      canRestorePrevious: false,
    }));
  }

  function clearPermanentStops() {
    setStopPreferences(old => ({ ...old, stops: new Set() }));
  }

  const consume = useCallback((key: string) => {
    setTemporary(old => { const next = new Set(old); next.delete(key); return next; });
  }, []);
  return { stops, canRestorePrevious, finishStopMigration, clearPermanentStops, hold, toggleStop, setHold,
    temporary, consume, oneShot, setOneShot, settings, setSettings };
}

type RailSettings = ReturnType<typeof usePriorityStops>;
const compactPhases = window.matchMedia("(max-width: 570px), (max-height: 690px)");
function subscribeToRailSize(update: () => void) {
  compactPhases.addEventListener("change", update);
  return () => compactPhases.removeEventListener("change", update);
}
export function PhaseControls({ game, turnLabel, myTurn, online, stops, hold, toggleStop, setHold,
  temporary, oneShot, setOneShot, settings, setSettings, canRestorePrevious, finishStopMigration, clearPermanentStops,
  spectatorNames }: RailSettings & {
  game: Snapshot; turnLabel: string; myTurn: boolean; online: boolean; spectatorNames?: [string, string];
}) {
  const step = stepOf(game);
  const compact = useSyncExternalStore(subscribeToRailSize, () => compactPhases.matches);
  const panelId = useId();
  return <aside className="phase-rail" aria-label="Turn phases">
    {compact
      ? <button type="button" className="phase-picker-toggle quiet" popoverTarget={panelId} aria-label="Show turn phases"
          aria-description={turnLabel}>Turn {game.turn || "—"} · {phases.find(([id]) => id === step)?.[2] ?? "Phases"} ▾</button>
      : <header className="turn-widget"><strong>Turn {game.turn || "—"}</strong><small>{turnLabel}</small></header>}
    <div id={panelId} className="phase-picker" popover={compact ? "auto" : undefined}>
      {compact && <strong className="phase-turn-label">{turnLabel}</strong>}
      <div className="phase-sides" aria-hidden="true">{sides.map(([side, , short], index) =>
        <span key={side} title={spectatorNames?.[index]}>{spectatorNames?.[index] ?? short}</span>)}</div>
      <ol className="phase-track">{phases.map(([id, label, short]) => <li key={id} data-phase={id}
        aria-current={step === id && !game.gameOver ? "step" : undefined}>
        {sides.map(([side, description], index) => {
          const key = `${side}:${id}`;
          const name = spectatorNames ? `${spectatorNames[index]} · ${label}` : `${description} · ${label} stop`;
          return <button key={side} type="button" className="phase-stop" aria-label={name} title={name}
            data-side={side} data-active={!game.gameOver && step === id && (side === "own") === myTurn}
            data-once={temporary.has(key) || undefined} aria-description={temporary.has(key) ? "Stop once" : undefined}
            aria-pressed={spectatorNames ? undefined : stops.has(key) || temporary.has(key)} disabled={Boolean(spectatorNames)}
            onClick={() => toggleStop(key)} />;
        })}
        <span className="phase-label">{short}</span>
      </li>)}</ol>
    </div>
    <button type="button" role="switch" aria-checked={!spectatorNames && hold} className="priority-hold"
      aria-keyshortcuts="Control" title="Toggle hold priority (Ctrl)" disabled={Boolean(spectatorNames) || !online || game.gameOver}
      onClick={() => setHold(!hold)}>Hold priority</button>
    {!spectatorNames && !hold && <small className="priority-mode">{settings.mode === "manual" ? "Manual priority" : settings.mode === "smart" ? "Smart auto-pass" : "Conservative auto-pass"}</small>}
    {!spectatorNames && <details className="priority-settings"><summary>
      <span>Priority settings</span>
      {canRestorePrevious && <small>Old phase stops cleared</small>}
    </summary><section>
      {canRestorePrevious && <>
        <small>Your previous settings matched the old preset of 20 phase stops. Restore it to add those stops to your current selection.</small>
        <button type="button" onClick={() => finishStopMigration("restore")}>Restore previous phase stops</button>
        <button type="button" onClick={() => finishStopMigration("keep")}>Keep current stops</button>
      </>}
      <label>Auto-pass mode<select value={settings.mode} onChange={event => setSettings({ ...settings, mode: event.target.value as PrioritySettings["mode"] })}>
        <option value="manual">Manual</option><option value="conservative">Conservative</option><option value="smart">Smart</option>
      </select></label>
      <small>Manual keeps ordinary priority. Conservative passes when passing is the only action. Smart can also pass with only mana abilities. Both automatic modes can pass on your own spells and abilities, including new ones during a yield.</small>
      {([["ignoreMana", "Pass with only mana abilities"], ["afterOwn", "Pass when your spell or ability is on top"],
        ["stopOnNewStack", "Stop yielding for new stack objects"], ["retainStackPriority", "Keep priority to respond to stack objects"]] as const)
        .map(([key, label]) => <label key={key}><input type="checkbox" checked={settings[key]}
          onChange={event => setSettings({ ...settings, [key]: event.target.checked })} />{label}</label>)}
      <label>Phase rail clicks set<select value={oneShot ? "once" : "permanent"} onChange={event => setOneShot(event.target.value === "once")}>
        <option value="permanent">Permanent stops</option><option value="once">One-time stops</option>
      </select></label>
      <button type="button" disabled={stops.size === 0} onClick={clearPermanentStops}>Clear permanent stops</button>
    </section></details>}
  </aside>;
}


export function YieldMenu({ game, seat, disabled, begin }: {
  game: Snapshot; seat: number; disabled: boolean; begin: (target: YieldTarget) => void;
}) {
  const [side, setSide] = useState<"own" | "other">("other");
  const [step, setStep] = useState<string>("upkeep");
  const current = stepOf(game);
  const untilEnd = current === "endOfTurn" || current === "cleanup";
  return <details className="auto-pass"><summary>Auto-pass</summary><div className="choices">
    {([["step", "Until next step", "S"], ["phase", "Until next phase", "P"], ["turn", "Until end of turn", "T"]] as const)
      .map(([kind, label, key]) => <button key={kind} type="button" disabled={disabled} aria-keyshortcuts={key}
        title={label + " (" + key + ")"} onClick={() => begin({ kind })}>{label}</button>)}
    <button type="button" aria-keyshortcuts="E" title="Until end step (E)" disabled={disabled || untilEnd}
      onClick={() => begin({ kind: "target", side: game.activeSeat === seat ? "own" : "other", step: "endOfTurn", thisTurnOnly: true })}>Until end step</button>
    <label>Target turn<select value={side} onChange={event => setSide(event.target.value as typeof side)}>
      <option value="own">My turn</option><option value="other">Opponent’s turn</option>
    </select></label>
    <label>Target step<select value={step} onChange={event => setStep(event.target.value)}>
      <option value="main">Next main phase</option>
      {phases.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <button type="button" disabled={disabled} onClick={() => begin({ kind: "target", side, step })}>Until selected step</button>
    {game.stack.map((object, index) => <button key={object.id} type="button" disabled={disabled}
      onClick={() => begin({ kind: "stack", id: object.id })}>Yield until {object.identity?.name || object.text} resolves
      <small>{index === 0 ? "Top of stack" : "Stack position " + (index + 1)} · {game.players.find(p => p.seat === object.controllerSeat)?.name}</small>
    </button>)}
  </div></details>;
}
