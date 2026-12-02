// SPDX-License-Identifier: GPL-3.0-or-later

export const protocol = "hexproof.v3";
export const formats = ["standard", "pioneer", "modern", "legacy", "vintage", "pauper", "custom"] as const;
export type DeckFormat = typeof formats[number];
export const formatLabel = (format: string) => format === "custom" ? "Custom" : format[0].toUpperCase() + format.slice(1);

export type Identity = { name: string; setCode: string; collectorNumber: string; token?: boolean };
export type DeckCard = Identity & { count: number };
export type Deck = { id: string; name: string; text: string; mainboard: DeckCard[]; sideboard: DeckCard[] };
export type Card = {
  id: string; visible: boolean; identity?: Identity; ownerSeat: number; controllerSeat: number;
  copy?: boolean; summoningSick?: boolean; tapped?: boolean; faceDown?: boolean; attacking?: boolean; blocking?: string[];
  power?: string; toughness?: string; damage?: number; counters?: Counter[];
  typeLine?: string; oracle?: string; land?: boolean; creature?: boolean; manaSource?: boolean; attachedTo?: string;
  annotations?: { kind: string; value: string }[];
};
export type Counter = { name: string; value: number };
export type Player = { liveLibraryCounts?: Record<string, number>; seat: number; controllingSeat?: number; name: string; life: number; manaPool: Counter[]; status: string };
export type Zone = { zone: string; ownerSeat: number; count: number; cards: Card[] };
export type ExternalPlayable = {
  id: string; objectId: string; zone: string; permissionSeat: number; card: Card;
  operations: ("cast" | "playLand" | "activateAbility")[]; manaCost?: string; preparedSourceId?: string;
};
export type MoveEndpoint = { zone: string; seat: number; objectId?: string };
export type CardMove = { id: number; castId?: string; from: MoveEndpoint; to: MoveEndpoint };
export type PendingCast = { id: string; controllerSeat: number; from: MoveEndpoint; identity: Identity };
export type StackTarget = { kind: "player"; seat: number; label?: string } | { kind: "card" | "spell"; objectId: string; label?: string };
export type StackObject = {
  id: string; copy?: boolean; castId?: string; sourceId?: string; identity: Identity; text: string; controllerSeat: number;
  targets?: StackTarget[]; affected?: StackTarget[];
};
export type Snapshot = {
  roomId: string; gameId: string; turn: number; step: string; activeSeat: number; prioritySeat: number;
  rawStep?: string; stepId?: number; phaseId?: number; phase?: string;
  players: Player[]; zones: Zone[]; stack: StackObject[]; gameOver: boolean; winnerSeat?: number;
  promptFollows?: boolean; cardMoves?: CardMove[]; pendingCast?: PendingCast;
  externalPlayables?: ExternalPlayable[]; transientStack?: StackObject[];
  viewerNotices?: { id: number; turn: number; text: string }[];
};
export type Option = { responseId: string; kind: string; label: string; cardId?: string; manaAbility?: boolean };
export type Target = Option & Partial<Identity> & { objectId?: string; seat?: number; selected?: boolean };
export type Choice = { responseId: string; label: string; weight: number; canRepeat: boolean; manaSymbols?: string[]; card?: Identity; actionLabel?: string };
export type PromptCard = Identity & { id: string; selected?: boolean; readOnly?: boolean; typeLine?: string; colors?: string[]; manaValue?: number };
export type Prompt = {
  afterOwnStackAction?: boolean; priorityActions?: "none" | "manaOnly" | "other" | "unknown";
  forcedResponse?: Response; forcedCastId?: string;
  orderKind?: "triggers" | "zone" | "replacement" | "generic";
  orderControllerSeat?: number; orderContext?: string; orderProfileContext?: string; orderInterchangeable?: boolean;
  replacementOrder?: boolean;
  revealChoice?: boolean;
  roomId: string; gameId: string; pending: boolean; promptId: number; kind: string; supported: boolean;
  legalNames?: string[]; searchKind?: "name" | "type";
  actionSourceId?: string; unorderedSelection?: boolean; manaSourceId?: string; includesOtherZones?: boolean; graveyardOrExileChoice?: boolean;
  title: string; detail: string; options: Option[]; contextText: string; contextCards: PromptCard[]; contextTargets?: Target[];
  targets: Target[]; choices: Choice[]; cards: PromptCard[]; cancellable: boolean;
  minSelections: number; maxSelections: number; minCardSelections: number; maxCardSelections: number;
  minChoiceTotal: number; maxChoiceTotal: number; minNumber: number; maxNumber: number;
  scryDestinations: string[]; orderItems: (Identity & { responseId: string; oracle?: string; abilityText?: string; sourceId?: string; triggerKey?: string })[];
  combatSources: (Identity & { responseId: string; objectId: string; validTargetIds: string[]; label: string; maxAssignments?: number })[];
  combatTargets: (Target & { maxAssignments?: number; minAssignments?: number; mustReceiveIfAble?: boolean })[]; damageSource?: Partial<Identity> & { label: string; objectId?: string }; damageTargets: (Target & { lethalDamage: number })[];
  totalDamage: number; damageAssignmentMode?: string;
};
export type RulesPriority = { roomId: string; fullControl?: boolean; hold: boolean; stops: string[] };

export type Response = {
  memorize?: boolean;
  responseId: string; cardIds?: string[]; targetIds?: string[]; choiceIds?: string[];
  orderedIds?: string[]; chosenNumber?: number; name?: string;
  scryPiles?: { destination: string; cardIds: string[] }[];
  assignments?: { sourceId: string; targetId: string }[];
  damageOrderIds?: string[]; damageAssignments?: { targetId: string; damage: number }[];
};
export type LiveDeckList = { seat: number; name: string; mainboard: DeckCard[]; sideboard: DeckCard[] };
export type Room = {
  liveDeckLists?: LiveDeckList[];
  loadId?: number;
  tournamentId?: string;
  aiSource?: string;
  allowSpectators?: boolean;
  spectatorsSeeHands?: boolean;
  roomId: string; name: string; deckFormat: DeckFormat; matchMode: string; phase: string; ownDeckName?: string;
  seats: { occupied: boolean; displayName?: string; ready?: boolean; deckSelected?: boolean; deckLocked?: boolean }[];
};
export type LimitedCard = Identity & { instanceId: string; typeLine?: string };
export type LimitedBasicLand = { name: string; count: number; setCode?: string; collectorNumber?: string };
export type LimitedParticipant = {
  participantId: string; displayName: string; picked: number; packCards: number; queuedPacks: number; deckSubmitted: boolean; withdrawn?: boolean;
};
export type LimitedSnapshot = {
  tournamentId: string; stage: string; packRound: number; direction: number; currentPack: LimitedCard[]; pool: LimitedCard[];
  packsPerPlayer?: number; picksRequired?: number; participants: LimitedParticipant[];
  mainboardInstanceIds: string[]; basicLands: LimitedBasicLand[]; minimumDeckCards?: number;
  deckSubmitted: boolean; allDecksSubmitted: boolean; pickDeadline?: string; buildDeadline?: string;
  rochester?: { activeParticipantId: string; openerId: string; packNumber: number; cards: LimitedCard[];
    picks: { participantId: string; card: LimitedCard }[] };
};
export type Tournament = {
  tournamentId: string; name: string; format: DeckFormat; clubStyle: "swiss" | "conquest" | "cube";
  eventType?: string; maxPlayers: number; registered: number;
  draftSettings?: { mode?: "booster" | "rochester"; packsPerPlayer: number; packsPerBatch: number; cardsPerPack?: number };
  topEight?: boolean; elimination?: boolean; champion?: string; currentRound: number; plannedRounds: number;
  status: string; stage: string; matchMode: string; role: string; participantId?: string; canRegister: boolean;
  checkedIn: number; minimumPlayers: number; roundComplete: boolean;
  ownLineup?: { name: string; locked: boolean }[];
  ownChoice?: number;
  participants: { participantId: string; displayName: string; checkedIn: boolean; online?: boolean }[];
  pairings: { pairingId: string; playerAId: string; playerAName: string; playerBId?: string; playerBName?: string;
    roomId?: string; playerAWins: number; playerBWins: number; drawnGames: number; bye: boolean; status: string }[];
  standings: { rank: number; participantId: string; displayName: string; wins: number;
    losses: number; draws: number; matchPoints: number; oppMatchWin: number; gameWin: number; oppGameWin: number }[];
};
export type GameMetadata = {
  roomId: string; gameNumber: number; score: number[];
  result?: { reason: string; winnerSeat: number; matchFinished: boolean };
  sideboard?: {
    mainboard?: DeckCard[]; sideboard?: DeckCard[]; canChooseStartingPlayer?: boolean; chosenStartingSeat?: number;
    deadlineUnixMs: number; seats: { seat: number; ready: boolean }[];
  };
  log: { id: number; kind: string; text: string }[];
};
export type Welcome = { resumeToken: string; resumed?: boolean; roomId?: string; role?: string; seat?: number; forgeRulesAvailable: boolean };
export type Envelope = { seq?: number; type: string; id?: string; payload: unknown };
export type RulesCrashReport = {
  schemaVersion: number; reportId: string; revision: number; occurredAt: string; collectionState: string;
  fingerprint: string; failure: { code: string; stage: string };
};
export type ServerError = { message: string; code: string; rulesCrashReport?: RulesCrashReport; rulesStartFailure?: {
  reason?: string; issues?: { code: string; cardName?: string }[];
} };
