// SPDX-License-Identifier: GPL-3.0-or-later

import { useLayoutEffect, useRef, useState } from "react";
import { createYield, ordinaryPass, progressYield, stepOf, yieldLabel, type PrioritySettings, type Yield, type YieldTarget } from "./priorityPolicy";
import type { Prompt, Response, Snapshot } from "./protocol";

type Latch = { reason: string; promptId?: number };
type Input = {
  game: Snapshot; seat: number; decision?: Prompt; online: boolean; locked: boolean; busy: boolean;
  rejected: boolean; hold: boolean; stops: ReadonlySet<string>; temporary: ReadonlySet<string>;
  consume: (key: string) => void; settings: PrioritySettings;
};
const passResponse: Response = { responseId: "$pass" };

export function usePriorityController({ game, seat, decision, online, locked, busy, rejected, hold, stops, temporary, consume, settings }: Input) {
  const [run, setRun] = useState<Yield & { releasedStop?: number }>();
  const [latch, setLatch] = useState<Latch>();
  const lastAuto = useRef<{ promptId: number; reason: string }>(undefined);
  const active = online && !game.gameOver;
  const paired = active && game.promptFollows && decision?.pending && decision.gameId === game.gameId && decision.roomId === game.roomId;
  const priority = paired && decision.supported && decision.kind === "chooseAction" && decision.options.some(o => o.responseId === "$pass")
    ? decision : undefined;
  const availableId = !locked ? priority?.promptId : undefined;
  const latchId = rejected ? decision?.promptId : availableId;
  const key = (game.activeSeat === seat ? "own:" : "other:") + stepOf(game);
  const hitTemporary = availableId !== undefined && temporary.has(key);
  const permanentHere = availableId !== undefined && stops.has(key);
  const hitStop = hitTemporary || permanentHere && run?.releasedStop !== availableId;
  const progress = run && active ? progressYield(run, game, seat, settings.stopOnNewStack || settings.retainStackPriority) : undefined;
  let interrupt: string | undefined;
  if (rejected) interrupt = "Please answer this decision manually";
  else if (run) {
    if (hold) interrupt = "Holding priority";
    else if (paired && !priority) interrupt = "Decision required";
    else if (hitStop) interrupt = "Phase stop";
    else interrupt = progress?.stop;
  }
  const held = !!latch && (latch.promptId === undefined || latch.promptId === priority?.promptId);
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
    if (interrupt || hitTemporary) {
      const reason = interrupt ?? "Temporary phase stop";
      if (run) setRun(undefined);
      if (latch?.reason !== reason || latch.promptId !== latchId) setLatch({ reason, promptId: latchId });
    } else {
      if (latch && availableId !== undefined) {
        if (latch.promptId === undefined) setLatch({ ...latch, promptId: availableId });
        else if (latch.promptId !== availableId) setLatch(undefined);
      }
      if (run?.target.kind === "target" && (run.observedTurn !== game.turn || run.observedPhaseId !== game.phaseId ||
          run.targetTurn !== progress?.targetTurn))
        setRun({ ...run, observedTurn: game.turn, observedPhaseId: game.phaseId!, targetTurn: progress?.targetTurn });
    }
  }, [active, availableId, consume, game.phaseId, game.turn, hitTemporary, interrupt, key, latch, latchId, progress?.targetTurn, run, reason]);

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
  return {
    canBegin: active && !hold && !busy && !rejected && (!paired || !!priority) &&
      Boolean(game.stepId && game.phaseId && game.turn > 0),
    begin, cancel, continuing,
    passing: Boolean(reason || inFlightReason),
    autoResponse: reason ? passResponse : undefined,
    status: interrupt ?? (continuing ? yieldLabel(continuing.target) : held ? latch?.reason : hitStop ? "Phase stop" : reason ?? inFlightReason),
  };
}
