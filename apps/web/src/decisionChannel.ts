// SPDX-License-Identifier: GPL-3.0-or-later

import type { Prompt, Response, Snapshot } from "./protocol";

type InFlight = { prompt: Prompt; request: string };

// React may still be displaying an older render when another WebSocket frame
// arrives. Fence at receipt time, and share this gate with every input method.
export class DecisionChannel {
  game?: Snapshot;
  prompt?: Prompt;
  inFlight?: InFlight;
  rejected?: number;
  private sequence?: number;
  private lastPromptId?: number;
  private interrupted?: Pick<Prompt, "roomId" | "gameId" | "promptId">;
  private retired = new Set<string>();

  close() {
    this.game = undefined;
    this.prompt = undefined;
    this.inFlight = undefined;
    this.rejected = undefined;
    this.sequence = undefined;
    this.lastPromptId = undefined;
    this.retired.clear();
    this.interrupted = undefined;
  }

  disconnect() {
    const unresolved = this.inFlight?.prompt ?? (this.game && this.rejected !== undefined
      ? { roomId: this.game.roomId, gameId: this.game.gameId, promptId: this.rejected } : this.interrupted);
    this.close();
    // A lost acknowledgement is ambiguous. Let the player answer manually
    // if Forge offers the same decision after resuming their seat.
    this.interrupted = unresolved;
  }

  snapshot(game: Snapshot, sequence?: number) {
    if (this.retired.has(game.gameId)) return false;
    if (this.game && this.game.gameId !== game.gameId) {
      this.retired.add(this.game.gameId);
      this.prompt = undefined;
      this.sequence = undefined;
      this.lastPromptId = undefined;
      this.inFlight = undefined;
      this.rejected = undefined;
    }
    if (this.sequence !== undefined && (sequence === undefined || sequence < this.sequence)) return false;
    this.game = game;
    this.sequence = sequence;
    if (game.gameOver || game.promptFollows || sequence !== undefined) this.prompt = undefined;
    if (game.gameOver) this.inFlight = undefined;
    return true;
  }

  publish(prompt: Prompt, sequence?: number) {
    if (!this.game || this.game.gameOver || this.game.roomId !== prompt.roomId || this.game.gameId !== prompt.gameId ||
        (this.sequence !== undefined && sequence !== this.sequence)) return false;
    if (prompt.pending && (prompt.promptId <= 0 || prompt.promptId < (this.lastPromptId ?? 0))) return false;
    this.prompt = prompt.pending ? prompt : undefined;
    if (prompt.pending) {
      this.lastPromptId = prompt.promptId;
      if (this.inFlight?.prompt.promptId !== prompt.promptId) this.inFlight = undefined;
      if (this.rejected !== prompt.promptId) this.rejected = undefined;
      if (this.interrupted?.gameId === prompt.gameId && this.interrupted.roomId === prompt.roomId &&
          this.interrupted.promptId === prompt.promptId) this.rejected = prompt.promptId;
      this.interrupted = undefined;
    }
    return true;
  }

  answer(prompt: Prompt, response: Response, automatic: boolean, send: (payload: object) => string | undefined) {
    if (this.prompt !== prompt || !prompt.supported || this.inFlight) return false;
    if (automatic && (this.game?.rewindRequiresInput || this.rejected === prompt.promptId)) return false;
    const request = send({ ...response, gameId: prompt.gameId, promptId: prompt.promptId });
    if (!request) return false;
    this.inFlight = { prompt, request };
    return true;
  }

  reject(request?: string) {
    if (!request || request !== this.inFlight?.request) return false;
    this.rejected = this.inFlight.prompt.promptId;
    this.inFlight = undefined;
    return true;
  }
}
