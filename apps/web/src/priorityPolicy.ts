// SPDX-License-Identifier: GPL-3.0-or-later

import type { Prompt, Snapshot } from "./protocol";

export const phases = [
  ["untap", "Untap", "Untap"], ["upkeep", "Upkeep", "Upkeep"], ["draw", "Draw", "Draw"],
  ["main1", "First main", "Main I"], ["combatBegin", "Beginning of combat", "Combat"],
  ["combatDeclareAttackers", "Declare attackers", "Attack"], ["combatDeclareBlockers", "Declare blockers", "Block"],
  ["combatFirstStrikeDamage", "First strike damage", "First strike"], ["combatDamage", "Combat damage", "Damage"],
  ["combatEnd", "End of combat", "End combat"], ["main2", "Second main", "Main II"],
  ["endOfTurn", "End step", "End"], ["cleanup", "Cleanup", "Cleanup"],
] as const;

const stepAliases: Record<string, string> = {
  end: "endOfTurn", begin_combat: "combatBegin", declare_attackers: "combatDeclareAttackers",
  declare_blockers: "combatDeclareBlockers", combat_damage: "combatDamage",
  firstStrikeDamage: "combatFirstStrikeDamage", first_strike_damage: "combatFirstStrikeDamage", end_combat: "combatEnd",
};
export function phaseControlStep(step: string) { return stepAliases[step] ?? step; }
export function stepOf(game: Snapshot) { return phaseControlStep(game.rawStep ?? game.step); }
function stepIndex(step: string) { return phases.findIndex(([name]) => name === step); }

export type PrioritySettings = {
  mode: "manual" | "conservative" | "smart"; ignoreMana: boolean; afterOwn: boolean;
  stopOnNewStack: boolean; retainStackPriority: boolean;
};
export const defaultPrioritySettings: PrioritySettings = {
  mode: "smart", ignoreMana: true, afterOwn: true, stopOnNewStack: true, retainStackPriority: false,
};
export type YieldTarget = { kind: "step" | "phase" | "turn" } | { kind: "stack"; id: string }
  | { kind: "target"; side: "own" | "other"; step: string; thisTurnOnly?: boolean };

export type Yield = {
  target: YieldTarget; gameId: string; roomId: string; seat: number; turn: number; activeSeat: number; observedTurn: number; observedPhaseId: number;
  stepId: number; phaseId: number; stackIds: Set<string>; targetTurn?: number;
};

export function createYield(target: YieldTarget, game: Snapshot, seat: number): Yield | undefined {
  // Earlier bridges don't identify repeated steps or additional phases. Keep manual control.
  if (!game.stepId || !game.phaseId || game.turn <= 0 || game.gameOver || stepIndex(stepOf(game)) < 0) return;
  if (target.kind === "stack" && !game.stack.some(item => item.id === target.id)) return;
  const startStep = stepOf(game);
  const inThisTurn = target.kind === "target" && (target.thisTurnOnly ||
    (target.step === "main" ? stepIndex(startStep) < stepIndex("main2") : stepIndex(startStep) < stepIndex(target.step)));
  const targetTurn = target.kind === "target" && (target.side === "own") === (game.activeSeat === seat) && inThisTurn ? game.turn : undefined;
  return { target, gameId: game.gameId, roomId: game.roomId, seat, turn: game.turn, activeSeat: game.activeSeat, observedTurn: game.turn, observedPhaseId: game.phaseId, targetTurn,
    stepId: game.stepId, phaseId: game.phaseId, stackIds: new Set([...game.stack, ...(game.transientStack ?? [])].map(item => item.id)) };
}

export function yieldLabel(target: YieldTarget) {
  switch (target.kind) {
    case "step": return "Until next step";
    case "phase": return "Until next phase";
    case "turn": return "Until end of turn";
    case "stack": return "Until selected object leaves the stack";
    case "target": return "Until " + (target.side === "own" ? "your " : "opponent’s ") +
      (target.step === "main" ? "next main phase" : phases.find(([id]) => id === target.step)?.[1].toLowerCase() ?? target.step);
  }
}

// Check on every authoritative snapshot, including publications where only the other seat can act.
// A stop observed before our actual priority is latched by the controller.
export function progressYield(run: Yield, game: Snapshot, seat: number, settings: PrioritySettings): {
  stop?: string; targetTurn?: number;
} {
  if (run.gameId !== game.gameId || run.roomId !== game.roomId || run.seat !== seat || !game.stepId || !game.phaseId || game.stepId < run.stepId ||
      game.phaseId < run.phaseId || game.turn < run.turn || !game.turn || stepIndex(stepOf(game)) < 0)
    return { stop: "Turn sequence changed" };
  const { target } = run;
  if (target.kind === "stack" && !game.stack.some(item => item.id === target.id)) return { stop: "Stack object left" };
  if (settings.stopOnNewStack || settings.retainStackPriority) {
    // A publication can contain both players' triggers. During a controlled turn
    // the same recipient can decide for either player, so keep the new-object stop.
    const passOwn = settings.afterOwn && settings.mode !== "manual" && !settings.retainStackPriority &&
      !game.players.some(player => player.controllingSeat !== undefined);
    const arrives = [...game.stack, ...(game.transientStack ?? [])].some(item =>
      !run.stackIds.has(item.id) && (!passOwn || item.controllerSeat !== seat));
    if (arrives) return { stop: "New stack object" };
  }
  const sameTurn = game.turn === run.turn && game.activeSeat === run.activeSeat;
  if (target.kind === "step" && (!sameTurn || game.stepId !== run.stepId)) return { stop: "Next step reached" };
  if (target.kind === "phase" && (!sameTurn || game.phaseId !== run.phaseId)) return { stop: "Next phase reached" };
  if (target.kind === "turn" && !sameTurn) return { stop: "Turn ended" };
  if (target.kind !== "target") return {};
  const correctSide = (game.activeSeat === seat) === (target.side === "own");
  const step = stepOf(game);
  // A gap in Forge turn numbers can hide the entire selected turn. Consecutive extra turns
  // that we actually observe remain distinguishable, regardless of who takes them.
  if (game.turn > run.observedTurn + 1) return { stop: "Turn sequence changed" };
  const targetTurn = run.targetTurn ?? (!sameTurn && correctSide ? game.turn : undefined);
  if (targetTurn !== undefined && (game.turn !== targetTurn || !correctSide)) return { stop: "Target step passed" };
  if (target.step === "main") {
    if (correctSide && game.phaseId !== run.phaseId && (step === "main1" || step === "main2"))
      return { stop: "Next main phase reached" };
    if (targetTurn !== undefined && stepIndex(step) > stepIndex("main2")) return { stop: "Target main phase passed" };
    if (correctSide && run.observedTurn === game.turn && game.phaseId > run.observedPhaseId + 1)
      return { stop: "An intervening phase was not observed" };
  } else {
    if (correctSide && step === target.step && game.stepId !== run.stepId) return { stop: "Target step reached" };
    if (targetTurn !== undefined && stepIndex(step) > stepIndex(target.step)) return { stop: "Target step passed" };
  }
  return { targetTurn };
}

export function ordinaryPass(prompt: Prompt, game: Snapshot, settings: PrioritySettings): string | undefined {
  if (prompt.kind !== "chooseAction" || !prompt.supported || !prompt.options.some(o => o.responseId === "$pass")) return;
  if (settings.mode === "manual") return;
  // During a controlled turn the recipient makes this decision for the priority player.
  const top = game.stack[0];
  if (settings.afterOwn && top && top.controllerSeat === game.prioritySeat) return "Your spell or ability is on top";
  if (prompt.priorityActions === "none") return "Only pass available";
  if (settings.mode === "smart" && settings.ignoreMana && prompt.priorityActions === "manaOnly") return "Only mana abilities";
}

// This explains a retained window. Only ordinaryPass and the controller authorize responses.
export function retainedPriorityReason(prompt: Prompt, settings: PrioritySettings, retainStack: boolean) {
  if (settings.mode === "manual") return "Your priority · Manual mode";
  if (retainStack) return "Your priority · Stack response";
  if (prompt.priorityActions === "manaOnly") return "Your priority · Mana abilities";
  if (prompt.priorityActions !== "other") return "Your priority · Actions unclassified";
  const action = prompt.options.find(o => o.kind !== "pass" && !o.manaAbility);
  switch (action?.kind) {
    case "cast": return "Your priority · Forge offers a spell";
    case "playLand": return "Your priority · Play a land";
    case "activateAbility": return "Your priority · Activate an ability";
    case "undoLand":
    case "undoMana": return "Your priority · Undo available";
    default: return "Your priority · Forge offers an action";
  }
}
