// SPDX-License-Identifier: GPL-3.0-or-later
import { useCallback, useRef, useState } from "react";
import type { Envelope } from "./protocol";
import { validGrant, type ReplayGrant, type ReplayPage } from "./replay";

const key = "hexproof-club.private-replays.v1";
function readGrants(): ReplayGrant[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value.filter(validGrant).slice(0, 512) : [];
  } catch { return []; }
}

export function useReplayLibrary(send: (kind: string, payload: object) => string | undefined) {
  const [grants, setGrants] = useState(readGrants);
  const pending = useRef<{ id: string; resolve: (page: ReplayPage) => void; reject: (error: Error) => void }>(undefined);
  const interrupt = useCallback(() => pending.current?.reject(new Error("The replay download was interrupted. Please try again.")), []);
  const receive = useCallback((envelope: Envelope) => {
    if (envelope.type === "replay.forge_grant") {
      const grant = envelope.payload as ReplayGrant;
      if (validGrant(grant)) setGrants((prior) => {
        const stored = readGrants();
        const next = [grant, ...(stored.length ? stored : prior).filter((g) => g.replayId !== grant.replayId)].slice(0, 512);
        try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep this session's grants in memory. */ }
        return next;
      });
      return true;
    }
    const req = pending.current;
    if (!req || req.id !== envelope.id) return false;
    if (envelope.type === "error") req.reject(new Error((envelope.payload as { message?: string }).message || "Replay unavailable."));
    else if (envelope.type === "replay.forge_page") req.resolve(envelope.payload as ReplayPage);
    else return false;
    return true;
  }, []);
  const page = useCallback((grant: ReplayGrant, offset: number, signal: AbortSignal) => new Promise<ReplayPage>((resolve, reject) => {
    if (signal.aborted || pending.current) return reject(new Error("Replay request cancelled."));
    const id = send("replay.forge_get", { replayId: grant.replayId, token: grant.token, offset });
    if (!id) return reject(new Error("Connect to the club to download a replay."));
    const finish = () => {
      clearTimeout(timer);
      pending.current = undefined;
      signal.removeEventListener("abort", abort);
    };
    const abort = () => { finish(); reject(new Error("Replay download cancelled.")); };
    const timer = setTimeout(() => { finish(); reject(new Error("Replay download timed out.")); }, 15_000);
    signal.addEventListener("abort", abort, { once: true });
    pending.current = { id, resolve: (value) => { finish(); resolve(value); }, reject: (error) => { finish(); reject(error); } };
  }), [send]);
  return { grants, receive, interrupt, page };
}
