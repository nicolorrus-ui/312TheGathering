// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryRequest, LibraryView, ManualGame } from "./manualTable";
import { useReplayLibrary } from "./useReplayLibrary";
import { rememberDecision, updateRewind, type RewindTimeline, type RewindStatus } from "./RewindControls";
import { DecisionChannel } from "./decisionChannel";
import { protocol, type Envelope, type GameMetadata, type LimitedSnapshot, type Prompt, type Response, type Room, type RulesCrashReport, type ServerError, type Snapshot, type Tournament, type Welcome } from "./protocol";

export const identityStorage = "hexproof-club.identity.v1";
const activeRoomStorage = "hexproof-club.active-room.v1";
type Identity = { name: string; resumeToken?: string; roomId?: string };
type Connection = "idle" | "connecting" | "online" | "offline";
type SessionState = { connection: Connection; welcome?: Welcome; seat?: number; room?: Room;
  rewind?: RewindTimeline; resuming?: boolean; pendingReady?: string;
  manual?: ManualGame; libraryView?: LibraryView; libraryRequest?: LibraryRequest; pendingLibrary?: boolean;
  game?: Snapshot; prompt?: Prompt; metadata?: GameMetadata; error?: string; crash?: RulesCrashReport;
  dismissedCrashId?: string; awaiting?: number; rejectedPrompt?: number; tournament?: Tournament; limited?: LimitedSnapshot;
  pendingPick?: string; limitedReply?: { id: string; ok: boolean } };
const initialState: SessionState = { connection: "idle" };
const rotatedIdentity = (identity: Identity, token: string, roomId?: string) => ({ name: identity.name, resumeToken: token, roomId });

function readStoredIdentity(storage: Storage, key: string): Identity | null {
  try {
    const value = JSON.parse(storage.getItem(key) ?? "null") as Identity | null;
    return value?.name ? value : null;
  } catch {
    return null;
  }
}

export function readIdentity(): Identity | null {
  return readStoredIdentity(sessionStorage, identityStorage) ?? readStoredIdentity(localStorage, activeRoomStorage);
}

const eventTokenKey = (name: string, id: string) => `hexproof-club.event-token:${name}:${id}`;
const eventKey = (name: string) => `hexproof-club.active-event:${name}`;

export function useSession() {
  const [identity, setIdentity] = useState(readIdentity);
  const latestIdentity = useRef(identity);
  const [state, setState] = useState(initialState);
  const socket = useRef<WebSocket | null>(null);
  const counter = useRef(0);
  const pickRequest = useRef<{ id: string; accepted: boolean } | undefined>(undefined);
  const deckRequests = useRef(new Set<string>());
  const tournamentRole = useRef<{ id: string; role: string } | undefined>(undefined);
  const enteringEvent = useRef<{ request: string; id: string; credential?: string } | undefined>(undefined);
  const channel = useRef(new DecisionChannel());
  const currentRoom = useRef<string>(undefined);

  const remember = useCallback((value: Identity | null) => {
    const previous = latestIdentity.current;
    latestIdentity.current = value;
    if (value) sessionStorage.setItem(identityStorage, JSON.stringify(value));
    else sessionStorage.removeItem(identityStorage);
    if (value?.roomId && value.resumeToken) {
      localStorage.setItem(activeRoomStorage, JSON.stringify(value));
    } else if (previous?.resumeToken && previous.resumeToken === readStoredIdentity(localStorage, activeRoomStorage)?.resumeToken) {
      localStorage.removeItem(activeRoomStorage);
    }
  }, []);

  const send = useCallback((type: string, payload = {}) => {
    if (socket.current?.readyState !== WebSocket.OPEN || (type === "limited.pick" && pickRequest.current)) return undefined;
    const id = String(++counter.current);
    socket.current.send(JSON.stringify({ type, id, payload }));
    if (type === "limited.pick") {
      pickRequest.current = { id, accepted: false };
      setState((previous) => ({ ...previous, pendingPick: id, error: undefined }));
    }
    if (type === "limited.submit_deck") deckRequests.current.add(id);
    return id;
  }, []);

  const replayLibrary = useReplayLibrary(send);
  const { receive: receiveReplay, interrupt: interruptReplay } = replayLibrary;

  const enterTournament = useCallback((id: string) => {
    const tournamentId = id.trim().toUpperCase();
    const name = latestIdentity.current?.name;
    if (!name || !tournamentId) return;
    const credential = localStorage.getItem(eventTokenKey(name, tournamentId)) ?? undefined;
    const request = send("tournament.enter", { tournamentId, credential });
    if (request) enteringEvent.current = { request, id: tournamentId, credential };
  }, [send]);

  useEffect(() => {
    if (!identity) return;
    let closing = false;
    let retry: ReturnType<typeof setTimeout>;
    let delay = 500;
    let refused = false;
    let activeSocket: WebSocket;
    function connect() {
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      const current = new WebSocket(`${scheme}://${location.host}/ws`);
      activeSocket = current;
      socket.current = current;
      setState((previous) => ({ ...previous, connection: "connecting",
        resuming: Boolean(latestIdentity.current?.roomId) }));
      let hello: string | undefined;
      current.onopen = () => {
        const value = latestIdentity.current ?? identity!;
        hello = send("session.hello", { displayName: value.name, resumeToken: value.resumeToken,
          clientVersion: "club-web/0.1", protocol, rulesCrashReportSchema: 1 });
      };
      current.onmessage = ({ data }) => {
        if (closing || current !== socket.current) return;
        const envelope = JSON.parse(data) as Envelope;
        if (receiveReplay(envelope)) return;
        const payload = envelope.payload;
        switch (envelope.type) {
          case "session.welcome": {
            const welcome = payload as Welcome;
            const value = latestIdentity.current ?? identity!;
            if (value.roomId && !welcome.resumed) {
              // The old WebSocket may still be in the process of being released.
              if (delay < 4000) {
                current.close();
                return;
              }
            }
            delay = 500;
            remember(rotatedIdentity(value, welcome.resumeToken, welcome.roomId));
            if (!welcome.resumed) channel.current.close();
            currentRoom.current = welcome.roomId;
            pickRequest.current = undefined;
            deckRequests.current.clear();
            enteringEvent.current = undefined;
            setState((previous) => ({ connection: "online", welcome, seat: welcome.seat,
              crash: welcome.resumed ? previous.crash : undefined,
              dismissedCrashId: welcome.resumed ? previous.dismissedCrashId : undefined,
              error: value.roomId && !welcome.resumed ? "Your previous seat is no longer available." : undefined }));
            const event = localStorage.getItem(eventKey(value.name));
            const invitedCube = new URLSearchParams(location.search).get("cube")?.trim().toUpperCase();
            if (event && (!invitedCube || invitedCube === event || welcome.roomId)) {
              enterTournament(event);
            }
            break;
          }
          case "tournament.created":
          case "tournament.registered":
          case "tournament.entered": {
            const event = payload as { tournamentId: string; organizerToken?: string; participantToken?: string; role?: string };
            const name = latestIdentity.current!.name;
            const key = eventTokenKey(name, event.tournamentId);
            if (event.organizerToken) localStorage.setItem(key, event.organizerToken);
            if (event.participantToken && !(tournamentRole.current?.id === event.tournamentId && tournamentRole.current.role === "organizer")) {
              localStorage.setItem(key, event.participantToken);
            }
            if (event.role) tournamentRole.current = { id: event.tournamentId, role: event.role };
            if (envelope.id === enteringEvent.current?.request) enteringEvent.current = undefined;
            localStorage.setItem(eventKey(name), event.tournamentId);
            setState((previous) => ({ ...previous, error: undefined }));
            break;
          }
          case "tournament.snapshot": {
            const tournament = payload as Tournament;
            if (tournament.role === "viewer" && tournamentRole.current?.id === tournament.tournamentId && tournamentRole.current.role === "participant") {
              localStorage.removeItem(eventTokenKey(latestIdentity.current!.name, tournament.tournamentId));
            }
            tournamentRole.current = { id: tournament.tournamentId, role: tournament.role };
            setState((previous) => {
              const sameSeat = previous.tournament?.tournamentId === tournament.tournamentId &&
                previous.tournament?.participantId === tournament.participantId && previous.tournament.role === tournament.role;
              return { ...previous, tournament, limited: sameSeat ? previous.limited : undefined };
            });
            break;
          }
          case "limited.snapshot": {
            const limited = payload as LimitedSnapshot;
            if (pickRequest.current?.accepted) pickRequest.current = undefined;
            const pendingPick = pickRequest.current?.id;
            setState((previous) => previous.tournament?.tournamentId === limited.tournamentId
              ? { ...previous, limited, pendingPick } : previous);
            break;
          }
          case "limited.progress": {
            const { tournamentId, participants } = payload as Pick<LimitedSnapshot, "tournamentId" | "participants">;
            setState((previous) => previous.limited?.tournamentId === tournamentId
              ? { ...previous, limited: { ...previous.limited, participants } } : previous);
            break;
          }
          case "limited.picked":
            if (pickRequest.current && pickRequest.current.id === envelope.id) pickRequest.current.accepted = true;
            break;
          case "limited.deck_submitted":
            if (envelope.id && deckRequests.current.delete(envelope.id)) {
              const reply = { id: envelope.id, ok: true };
              setState((previous) => ({ ...previous, limitedReply: reply, error: undefined }));
            }
            break;
          case "tournament.left":
            pickRequest.current = undefined;
            deckRequests.current.clear();
            localStorage.removeItem(eventKey(latestIdentity.current!.name));
            setState((previous) => ({ ...previous, tournament: undefined, limited: undefined, pendingPick: undefined, limitedReply: undefined }));
            break;
          case "room.created":
          case "room.joined": {
            const joined = payload as { roomId: string; hostSeat?: number; seat?: number };
            const value = latestIdentity.current!;
            currentRoom.current = joined.roomId;
            remember({ ...value, roomId: joined.roomId });
            setState((previous) => ({ ...previous, seat: joined.hostSeat ?? joined.seat, error: undefined }));
            break;
          }
          case "room.snapshot": {
            const room = payload as Room;
            currentRoom.current = room.roomId;
            if (room.phase === "waiting") channel.current.close();
            setState((previous) => ({ ...previous, room,
              ...(room.phase === "waiting" ? { game: undefined, prompt: undefined, metadata: undefined, manual: undefined, libraryView: undefined, libraryRequest: undefined, pendingLibrary: false } : {}) }));
            break;
          }
          case "player.ready_changed":
            setState((previous) => previous.pendingReady === envelope.id
              ? { ...previous, pendingReady: undefined } : previous);
            break;
          case "match.started":
            setState((previous) => ({ ...previous, pendingReady: undefined, error: undefined }));
            break;
          case "game.returned_to_room":
            channel.current.close();
            setState((previous) => ({ ...previous, game: undefined, prompt: undefined, metadata: undefined, awaiting: undefined, manual: undefined, libraryView: undefined, libraryRequest: undefined, pendingLibrary: false }));
            break;
          case "room.left":
          case "room.disbanded":
          case "room.kicked":
            currentRoom.current = undefined;
            remember({ ...latestIdentity.current!, roomId: undefined });
            channel.current.close();
            setState((previous) => ({ connection: previous.connection, welcome: previous.welcome, tournament: previous.tournament, limited: previous.limited }));
            break;
          case "rules.rewind_status": {
            const status = payload as RewindStatus;
            if (status.roomId !== currentRoom.current || status.gameId !== channel.current.game?.gameId) break;
            if (status.status === "restored") channel.current.close();
            setState(previous => ({ ...previous, rewind: updateRewind(previous.rewind, status),
              ...(status.status === "restored" ? { prompt: undefined, awaiting: undefined, rejectedPrompt: undefined } : {}) }));
            break;
          }
          case "rules.snapshot": {
            const game = payload as Snapshot;
            if (currentRoom.current !== game.roomId || !channel.current.snapshot(game, envelope.seq)) break;
            setState(previous => {
              const rewind = rememberDecision(previous.rewind, game);
              return rewind === previous.rewind ? previous : { ...previous, rewind };
            });
            const prompt = channel.current.prompt;
            // A paired read-only refresh of the same decision must not unmount
            // its form and discard the player's unsubmitted input.
            setState(previous => game.promptFollows && envelope.seq !== undefined && previous.game?.gameId === game.gameId
              ? previous : { ...previous, game, prompt });
            break;
          }
          case "rules.prompt": {
            const prompt = payload as Prompt;
            const decisions = channel.current;
            if (!decisions.publish(prompt, envelope.seq)) break;
            const update = { game: decisions.game, prompt: decisions.prompt, awaiting: decisions.inFlight?.prompt.promptId,
              rejectedPrompt: decisions.rejected };
            setState((previous) => ({ ...previous, ...update }));
            break;
          }
          case "rules.responded":
            // Keep the gate locked until the next authoritative publication.
            break;
          case "game.snapshot": {
            const game = payload as GameMetadata;
            if (game.roomId !== currentRoom.current) break;
            setState(previous => {
              if (previous.room?.rulesMode !== "manual") return { ...previous, metadata: game };
              const reset = previous.manual?.gameNumber !== game.gameNumber || game.result;
              return { ...previous, metadata: game, manual: game as ManualGame,
                ...(reset ? { libraryView: undefined, libraryRequest: undefined, pendingLibrary: false } : {}) };
            });
            break;
          }
          case "game.zone_dump_pending":
          case "game.zone_dump_requested":
          case "game.zone_dump_responded":
          case "game.zone_dumped":
          case "game.library_view_resolved": {
            const roomId = (payload as { roomId: string }).roomId;
            if (roomId !== currentRoom.current) break;
            setState(previous => {
              if (!previous.manual || previous.manual.result) return previous;
              switch (envelope.type) {
                case "game.zone_dump_requested": return { ...previous, libraryRequest: payload as LibraryRequest };
                case "game.zone_dump_pending": return { ...previous, pendingLibrary: true };
                case "game.zone_dump_responded": return { ...previous, libraryRequest: undefined };
                case "game.zone_dumped": return { ...previous, pendingLibrary: false, libraryView: payload as LibraryView };
                default: return { ...previous, libraryView: undefined };
              }
            });
            break;
          }
          case "error": {
            const error = payload as ServerError;
            const entry = enteringEvent.current;
            if (entry && envelope.id === entry.request) {
              enteringEvent.current = undefined;
              if (entry.credential && error.code === "tournament_forbidden" && error.message === "invalid tournament credential") {
                // A seat can be released while its player is disconnected. Re-enter the public lobby with no seat.
                const key = eventTokenKey(latestIdentity.current!.name, entry.id);
                if (localStorage.getItem(key) === entry.credential) localStorage.removeItem(key);
                enterTournament(entry.id);
                break;
              }
            }
            if (envelope.id === hello && error.code === "club_resume_pending") {
              current.close();
              break;
            }
            refused = envelope.id === hello;
            const failedDecision = channel.current.reject(envelope.id);
            const rejectedPrompt = channel.current.rejected;
            if (pickRequest.current && pickRequest.current.id === envelope.id) {
              pickRequest.current = undefined;
              setState((previous) => ({ ...previous, pendingPick: undefined }));
            }
            if (envelope.id && deckRequests.current.delete(envelope.id)) {
              const reply = { id: envelope.id, ok: false };
              setState((previous) => ({ ...previous, limitedReply: reply }));
            }
            const report = error.rulesCrashReport;
            if (report?.schemaVersion === 1) {
              setState((previous) => {
                if (report.reportId === previous.dismissedCrashId ||
                    (previous.crash && (report.reportId === previous.crash.reportId
                      ? report.revision <= previous.crash.revision
                      : report.occurredAt < previous.crash.occurredAt))) return previous;
                return { ...previous, crash: report };
              });
              break;
            }
            setState((previous) => ({ ...previous, error: describeError(error), pendingLibrary: false,
              pendingReady: envelope.id === previous.pendingReady ? undefined : previous.pendingReady,
              rejectedPrompt, awaiting: failedDecision ? undefined : previous.awaiting }));
            break;
          }
        }
      };
      current.onclose = () => {
        if (closing || socket.current !== current) return;
        interruptReplay();
        channel.current.disconnect();
        setState((previous) => ({ ...previous, connection: "offline", libraryView: undefined, libraryRequest: undefined, pendingLibrary: false, prompt: undefined, awaiting: undefined, rejectedPrompt: undefined }));
        if (refused) return;
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 4000);
      };
    }
    connect();
    return () => {
      closing = true;
      interruptReplay();
      clearTimeout(retry);
      channel.current.close();
      socket.current = null;
      activeSocket?.close();
    };
  }, [identity, remember, send, enterTournament, receiveReplay, interruptReplay]);

  function enter(name: string) {
    const next = { name: name.trim() };
    remember(next);
    setState(initialState);
    setIdentity(next);
  }

  function forget() {
    remember(null);
    setIdentity(null);
    setState(initialState);
  }

  function setReady(ready: boolean) {
    const request = send("player.ready", { ready });
    if (request) setState((previous) => ({ ...previous, pendingReady: request, error: undefined }));
  }

  const answer = useCallback((prompt: Prompt, response: Response, automatic = false) => {
    if (!channel.current.answer(prompt, response, automatic, (payload) => send("rules.respond", payload))) return false;
    setState((previous) => ({ ...previous, awaiting: prompt.promptId, error: undefined }));
    return true;
  }, [send]);

  return { ...state, replayLibrary, identity: identity?.name, enter, forget, send, setReady, answer, enterTournament,
    closeLibrary: () => setState(previous => ({ ...previous, libraryView: undefined })),
    clearCrash: () => setState((previous) => ({ ...previous, crash: undefined, dismissedCrashId: previous.crash?.reportId })),
    clearError: () => setState((previous) => ({ ...previous, error: undefined })) };
}

function describeError(error: ServerError) {
  if (error.rulesStartFailure?.reason === "capacity") {
    return "All Forge match slots are in use. A match can hold its slot while starting, during sideboarding, or while a player reconnects. When a slot opens, press Ready again. Your seats and decks are kept.";
  }
  const issues = error.rulesStartFailure?.issues ?? [];
  const details = issues.map(({ cardName, code }) => {
    if (code === "format_violation") {
      return "Forge rejected your deck for this format. Check the main deck size, sideboard, and card legality.";
    }
    return [cardName, code].filter(Boolean).join(" ");
  });
  return [error.message, ...details].join(" ");
}
