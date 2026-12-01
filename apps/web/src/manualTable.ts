// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import type { GameMetadata } from "./protocol";

export type ManualCard = {
  id: string; name?: string; setCode?: string; collectorNumber?: string; ownerSeat: number;
  token?: boolean; faceDown?: boolean; tapped?: boolean; typeLine?: string;
  counters?: { id: string; kind: string; label?: string; value: number }[];
};
export type ManualSeat = {
  seat: number; displayName: string; life: number; libraryCount: number; handCount: number;
  counters?: { key: string; label: string; value: number }[];
  hand?: ManualCard[]; battlefield: ManualCard[]; graveyard: ManualCard[]; exile: ManualCard[];
};
export type ManualGame = GameMetadata & {
  activeSeat: number; currentPhase: string; seats: ManualSeat[]; stack: ManualCard[]; revealed: ManualCard[];
};
export type LibraryView = { roomId: string; sourceSeat: number; cards: ManualCard[]; approvalId?: string };
export type LibraryRequest = { roomId: string; approvalId: string; requesterName: string; topCount?: number };
export type TableSend = (kind: string, payload?: object) => string | undefined;
