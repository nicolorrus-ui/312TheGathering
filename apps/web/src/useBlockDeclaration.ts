// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from "react";
import type { Prompt, Response } from "./protocol";
import type { AttackControl } from "./useAttackDeclaration";

type Pair = NonNullable<Response["assignments"]>[number];
export function useBlockDeclaration(prompt?: Prompt) {
  const [draft, setDraft] = useState<{ key: string; pairs: Pair[]; source?: string }>();
  const key = JSON.stringify([prompt?.gameId, prompt?.promptId]);
  const current = draft?.key === key ? draft : undefined;
  const pairs = current?.pairs ?? [];
  const source = prompt?.combatSources.find((s) => s.responseId === current?.source);
  const update = (pairs: Pair[], source?: string) => setDraft({ key, pairs, source });
  function cardControl(id: string): AttackControl | undefined {
    const target = prompt?.combatTargets.find((t) => t.objectId === id);
    if (target && source && source.validTargetIds.includes(target.responseId)) {
      const pair = pairs.find((p) => p.sourceId === source.responseId && p.targetId === target.responseId);
      const sourceCount = pairs.filter((p) => p.sourceId === source.responseId).length;
      const targetCount = pairs.filter((p) => p.targetId === target.responseId).length;
      if (pair || sourceCount < (source.maxAssignments ?? Infinity) && targetCount < (target.maxAssignments ?? Infinity))
        return { state: "target", activate: () => update(pair ? pairs.filter((p) => p !== pair) :
          [...pairs, { sourceId: source.responseId, targetId: target.responseId }]) };
    }
    if (target) return pairs.some((p) => p.targetId === target.responseId) ? { state: "defending" } : undefined;
    const blocker = prompt?.combatSources.find((s) => s.objectId === id);
    if (!blocker?.validTargetIds.length || blocker.maxAssignments === 0) return;
    const assigned = pairs.filter((p) => p.sourceId === blocker.responseId);
    const names = assigned.map((p) => prompt?.combatTargets.find((t) => t.responseId === p.targetId)?.label);
    return { state: source === blocker ? "choosing" : assigned.length ? "blocking" : "eligible",
      label: names.length ? names.join(", ") : undefined, activate: () => update(pairs, source === blocker ? undefined : blocker.responseId) };
  }
  const complete = !source && prompt?.combatTargets.every((t) => {
    const count = pairs.filter((p) => p.targetId === t.responseId).length;
    return count === 0 || count >= (t.minAssignments ?? 0);
  });
  return { source, pairs, cardControl, complete, clear: () => update([]) };
}
