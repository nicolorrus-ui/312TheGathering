// SPDX-License-Identifier: GPL-3.0-or-later

import { useLayoutEffect, useRef, useState } from "react";
import { createYield, ordinaryPass, phases, progressYield, retainedPriorityReason, stepOf, yieldLabel, type PrioritySettings, type Yield, type YieldTarget } from "./priorityPolicy";
import type { Prompt, Response, Snapshot } from "./protocol";

type Latch = { reason: string; promptId?: number };
type Input = {
  game: Snapshot; seat: number; decision?: Prompt; automaticDecision: boolean; online: boolean; locked: boolean; busy: boolean;
  rejected: boolean; hold: boolean; stops: ReadonlySet<string>; temporary: ReadonlySet<string>;
  consume: (key: string) => void; settings: PrioritySettings;
};
const passResponse: Response = { responseId: "$pass" };

export function usePriorityController({ game, seat, decision, automaticDecision, online, locked, busy, rejected, hold, stops, temporary, consume, settings }: Input) {
  const [run, setRun] = useState<Yield & { releasedStop?: number }>();
  const [latch, setLatch] = useState<Latch>();
  const lastAuto = useRef<{ promptId: number; reason: string }>(undefined);
  const active = online && !game.gameOver;
  const paired = active && game.promptFollows && decision?.pending && decision.gameId === game.gameId && decision.roomId === game.roomId;
  const priority = paired && decision.supported && decision.kind === "chooseAction" && decision.options.some(o => o.responseId === "$pass")
    ? decision : undefined;
  const availableId = !locked ? priority?.promptId : undefined;
  const step = stepOf(game);
  const ownTurn = game.activeSeat === seat;
  const key = (ownTurn ? "own:" : "other:") + step;
  const hitTemporary = availableId !== undefined && temporary.has(key);
  const permanentHere = availableId !== undefined && stops.has(key);
  const hitStop = hitTemporary || permanentHere && run?.releasedStop !== availableId;
  const railStop = hitStop ? [permanentHere ? "Phase stop" : "One-time stop", ownTurn ? "My turn" : "Opponent’s turn",
    phases.find(([id]) => id === step)?.[1] ?? step].join(" · ") : undefined;
  const progress = run && active ? progressYield(run, game, seat, settings.stopOnNewStack || settings.retainStackPriority) : undefined;
  // A manual choice returns control at its own prompt. A coinciding turn or stack
  // boundary still owes the player their next actual priority window.
  const manualHandoff = paired && !priority && !automaticDecision && !progress?.stop && !hold && !rejected;
  const latchId = manualHandoff ? decision?.promptId : availableId;
  let yieldStop: string | undefined;
  if (run) {
    if (hold) yieldStop = "Holding priority";
    else if (manualHandoff) yieldStop = "Decision required";
    else yieldStop = railStop ?? progress?.stop;
  }
  const interrupt = rejected ? "Please answer this decision manually" : yieldStop;
  const held = !!latch && (latch.promptId === undefined || latch.promptId === decision?.promptId);
  const ordinary = priority && ordinaryPass(priority, settings);
  const retainStack = settings.retainStackPriority && game.stack.length > 0;
  const reason = (!hold && !busy && !locked && !interrupt && !held && !hitStop && priority &&
    (run ? yieldLabel(run.target) : !retainStack && ordinary)) || undefined;

  useLayoutEffect(() => {
    if (reason && availableId !== undefined) lastAuto.current = { promptId: availableId, reason };
    if (!active) {
      lastAuto.current = undefined;
      if (run) setRun(undefined);
      if (latch) setLatch(undefined);
      return;
    }
    if (hitTemporary) consume(key);
    const stopMessage = yieldStop ?? (hitTemporary ? railStop : undefined);
    if (stopMessage || rejected) {
      if (run) setRun(undefined);
      // The decision channel keeps a rejected answer manual for this prompt. Preserve any
      // separate boundary that still needs to stop at our next priority.
      if (stopMessage && (latch?.reason !== stopMessage || latch.promptId !== latchId)) setLatch({ reason: stopMessage, promptId: latchId });
    } else {
      if (latch && availableId !== undefined) {
        if (latch.promptId === undefined) setLatch({ ...latch, promptId: availableId });
        else if (latch.promptId !== availableId) setLatch(undefined);
      }
      if (run?.target.kind === "target" && (run.observedTurn !== game.turn || run.observedPhaseId !== game.phaseId ||
          run.targetTurn !== progress?.targetTurn))
        setRun({ ...run, observedTurn: game.turn, observedPhaseId: game.phaseId!, targetTurn: progress?.targetTurn });
    }
  }, [active, availableId, consume, game.phaseId, game.turn, hitTemporary, railStop, rejected, yieldStop, key, latch, latchId, progress?.targetTurn, run, reason]);

  function begin(target: YieldTarget) {
    if (!active || hold || rejected || busy || (paired && !priority)) return;
    const next = createYield(target, game, seat);
    if (next) {
      setLatch(undefined);
      // Re-arming at a stop explicitly releases this prompt only. The next priority in the very
      // same step still meets the permanent stop and terminates this new authorization.
      setRun({ ...next, releasedStop: permanentHere ? availableId : undefined });
    }
  }
  function cancel() {
    setRun(undefined);
    setLatch({ reason: "Auto-pass stopped", promptId: availableId });
  }

  const continuing = active && !hold && !interrupt && run;
  const inFlightReason = locked && !rejected && lastAuto.current && lastAuto.current.promptId === priority?.promptId
    ? lastAuto.current.reason : undefined;
  const waitingReason = priority && !hold && !busy && !locked && (retainStack || !ordinary)
    ? retainedPriorityReason(priority, settings, retainStack) : undefined;
  return {
    canBegin: active && !hold && !busy && !rejected && (!paired || !!priority) &&
      Boolean(game.stepId && game.phaseId && game.turn > 0),
    begin, cancel, continuing,
    passing: Boolean(reason || inFlightReason),
    autoResponse: reason ? passResponse : undefined,
    status: interrupt ?? (continuing ? yieldLabel(continuing.target) : held ? latch?.reason : railStop ?? reason ?? inFlightReason ?? waitingReason),
  };
}
