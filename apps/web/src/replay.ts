// SPDX-License-Identifier: GPL-3.0-or-later
import type { Snapshot } from "./protocol";

export type ReplayMetadata = {
  replayId: string; roomName: string; players: string[]; finished: boolean; complete: boolean;
  format?: string; matchMode?: string; frameCount?: number; expiresAt?: string;
};
export type ReplayGrant = ReplayMetadata & { token: string };
type Relation = { kind: string; sourceId: string; targetId?: string; targetSeat?: number };
export type ReplayFrame = {
  sequence: number; elapsedMs: number; gameNumber: number; kind: string; text: string;
  actorSeat: number; snapshot: Snapshot; combat?: Relation[];
};
export type ReplayDocument = { schemaVersion: 1; metadata: ReplayMetadata; frames: ReplayFrame[] };
export type ReplayPage = { replayId: string; schemaVersion: number; offset: number; total: number; complete: boolean; frames: ReplayFrame[] };
const maxFrames = 20_000;
const maxBytes = 128 * 1024 * 1024;
const encoder = new TextEncoder();
const magic = encoder.encode("HEXPROOF-REPLAY-1\n");
const hexId = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const validGrant = (grant: ReplayGrant) => !!grant && hexId(grant.replayId) && hexId(grant.token);

// Copy only portable fields. The grant is private even after its frames become downloadable.
function portable(input: ReplayMetadata): ReplayMetadata {
  const { replayId, roomName, players, finished, complete, format, matchMode, frameCount, expiresAt } = input;
  return { replayId, roomName, players, finished, complete, format, matchMode, frameCount, expiresAt };
}

function validate(doc: ReplayDocument): ReplayDocument {
  if (doc?.schemaVersion !== 1 || doc.metadata?.finished !== true || !hexId(doc.metadata.replayId)
      || !Array.isArray(doc.frames) || !doc.frames.length || doc.frames.length > maxFrames)
    throw new Error("Unsupported or unfinished Forge replay.");
  for (const [index, frame] of doc.frames.entries()) {
    const s = frame?.snapshot;
    if (frame?.sequence !== index + 1 || typeof s?.gameId !== "string" || !s.gameId
        || typeof s.roomId !== "string" || !s.roomId || !Array.isArray(s.zones) || !Array.isArray(s.stack)
        || !Array.isArray(s.players) || s.players.length !== 2 || !s.players.every((p) => p && typeof p === "object")
        || !s.zones.every((z) => Array.isArray(z?.cards) && z.cards.every((c) => typeof c?.id === "string"
          && (c.identity === undefined || typeof c.identity?.name === "string")))
        || (frame.combat != null && (!Array.isArray(frame.combat) || !frame.combat.every((r) => r && typeof r.sourceId === "string"))))
      throw new Error("The replay contains an invalid frame.");
    // Early desktop v1 files omit display-only fields that Qt defaults on read.
    frame.kind ??= "Event";
    frame.text ??= frame.kind;
    frame.gameNumber ??= 1;
    s.turn ??= 0;
    s.step ??= "";
    for (const [seat, player] of s.players.entries()) {
      player.seat ??= seat;
      player.name ??= `Player ${player.seat + 1}`;
      player.manaPool ??= [];
      if (![0, 1].includes(player.seat) || typeof player.name !== "string" || !Array.isArray(player.manaPool))
        throw new Error("The replay contains invalid player data.");
    }
    if (s.players[0].seat === s.players[1].seat || typeof frame.kind !== "string" || typeof frame.text !== "string"
        || !Number.isInteger(frame.gameNumber) || !Number.isInteger(s.turn) || typeof s.step !== "string")
      throw new Error("The replay contains invalid event data.");
  }
  doc.metadata.roomName ??= "Forge match";
  doc.metadata.players ??= doc.frames[0].snapshot.players.map((player) => player.name);
  if (typeof doc.metadata.roomName !== "string" || !Array.isArray(doc.metadata.players)
      || !doc.metadata.players.every((name) => typeof name === "string"))
    throw new Error("The replay contains invalid match information.");
  return { schemaVersion: 1, metadata: portable(doc.metadata), frames: doc.frames };
}

export async function importReplay(file: Blob): Promise<ReplayDocument> {
  const headerSize = magic.length + 4;
  if (file.size <= headerSize || file.size > maxBytes) throw new Error("Invalid replay file size.");
  const header = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
  if (!magic.every((byte, i) => header[i] === byte)) throw new Error("Unsupported replay file header.");
  const size = new DataView(header.buffer).getUint32(magic.length);
  if (!size || size > maxBytes) throw new Error("Invalid replay size.");
  const reader = file.slice(headerSize).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const raw = new Uint8Array(size);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > size) throw new Error("Replay exceeds its declared size.");
      raw.set(value, length);
      length += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (length !== size) throw new Error("Incomplete replay file.");
  return validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
}

export async function exportReplay(replay: ReplayDocument): Promise<Blob> {
  const raw = encoder.encode(JSON.stringify({ ...replay, metadata: portable(replay.metadata) }));
  if (raw.length > maxBytes) throw new Error("Replay exceeds the file limit.");
  const size = new ArrayBuffer(4);
  new DataView(size).setUint32(0, raw.length);
  const compressed = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).blob();
  const file = new Blob([magic, size, compressed], { type: "application/octet-stream" });
  if (file.size > maxBytes) throw new Error("Replay exceeds the file limit.");
  return file;
}

export async function downloadReplay(grant: ReplayGrant, readPage: (offset: number) => Promise<ReplayPage>,
  progress: (received: number, total: number) => void): Promise<ReplayDocument> {
  const frames: ReplayFrame[] = [];
  let total: number | undefined;
  let receivedBytes = 0;
  for (;;) {
    const page = await readPage(frames.length);
    if (page.schemaVersion !== 1 || page.replayId !== grant.replayId || page.offset !== frames.length
        || !Number.isInteger(page.total) || page.total < 1 || page.total > maxFrames
        || (total !== undefined && page.total !== total) || !Array.isArray(page.frames)
        || !page.frames.length || page.frames.length > 64 || frames.length + page.frames.length > page.total)
      throw new Error("The server returned an invalid replay page.");
    receivedBytes += encoder.encode(JSON.stringify(page.frames)).length;
    if (receivedBytes > maxBytes) throw new Error("Replay exceeds the download limit.");
    frames.push(...page.frames);
    total = page.total;
    progress(frames.length, total);
    if (frames.length === total)
      return validate({ schemaVersion: 1, metadata: { ...grant, finished: true, complete: page.complete, frameCount: total }, frames });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
