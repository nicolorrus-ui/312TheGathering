// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

package protocol

// RulesCounter is one normalized player, mana-pool, or permanent counter.
type RulesCounter struct {
	Name  string `json:"name"`
	Value int    `json:"value"`
}

// RulesCardIdentity is the visible paper identity of an engine card.
type RulesCardIdentity struct {
	Name            string `json:"name"`
	SetCode         string `json:"setCode"`
	CollectorNumber string `json:"collectorNumber"`
	Token           bool   `json:"token,omitempty"`
}

type RulesPlayerState struct {
	// Only opted-in Club broadcast spectators receive this unordered count by registered main-deck title.
	LiveLibraryCounts map[string]int        `json:"liveLibraryCounts,omitempty"`
	ControllingSeat   *int                  `json:"controllingSeat,omitempty"`
	Seat              int                   `json:"seat"`
	Name              string                `json:"name"`
	Status            string                `json:"status"`
	Life              int                   `json:"life"`
	Counters          []RulesCounter        `json:"counters"`
	ManaPool          []RulesCounter        `json:"manaPool"`
	Commanders        []RulesCommanderState `json:"commanders"`
}

// RulesCommanderState is read-only designation/history, never a rules action.
// Zone is hidden and ObjectID absent unless the viewer can see the live card.
// Tax is the native command-zone surcharge before other cost adjustments.
type RulesCommanderState struct {
	Name     string `json:"name"`
	Casts    int    `json:"casts"`
	Tax      int    `json:"tax"`
	Zone     string `json:"zone"`
	ObjectID string `json:"objectId,omitempty"`
}

// RulesCardState never includes Identity when Forge redacted the card for the
// requested viewer.
type RulesCardState struct {
	Creature        *bool                 `json:"creature,omitempty"`
	ManaSource      *bool                 `json:"manaSource,omitempty"`
	Copy            bool                  `json:"copy,omitempty"`
	ID              string                `json:"id"`
	Visible         bool                  `json:"visible"`
	Identity        *RulesCardIdentity    `json:"identity,omitempty"`
	OwnerSeat       int                   `json:"ownerSeat"`
	ControllerSeat  int                   `json:"controllerSeat"`
	Tapped          bool                  `json:"tapped,omitempty"`
	EnteredThisTurn bool                  `json:"enteredThisTurn,omitempty"`
	SummoningSick   bool                  `json:"summoningSick,omitempty"`
	FaceDown        bool                  `json:"faceDown,omitempty"`
	Attacking       bool                  `json:"attacking,omitempty"`
	AttackingTarget string                `json:"attackingTarget,omitempty"`
	AttackingPlayer *int                  `json:"attackingPlayer,omitempty"`
	Blocking        []string              `json:"blocking,omitempty"`
	TypeLine        string                `json:"typeLine,omitempty"`
	Oracle          string                `json:"oracle,omitempty"`
	Land            bool                  `json:"land,omitempty"`
	Power           string                `json:"power,omitempty"`
	Toughness       string                `json:"toughness,omitempty"`
	Counters        []RulesCounter        `json:"counters"`
	Damage          int                   `json:"damage,omitempty"`
	AttachedTo      string                `json:"attachedTo,omitempty"`
	ExiledCardCount int                   `json:"exiledCardCount,omitempty"`
	ExiledCardIDs   []string              `json:"exiledCardIds,omitempty"`
	ChosenCardIDs   []string              `json:"chosenCardIds,omitempty"`
	Annotations     []RulesCardAnnotation `json:"annotations,omitempty"`
}

// RulesCardAnnotation is a read-only revealed choice on a visible permanent.
type RulesCardAnnotation struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type RulesZoneState struct {
	Zone      string           `json:"zone"`
	OwnerSeat int              `json:"ownerSeat"`
	Count     int              `json:"count"`
	Cards     []RulesCardState `json:"cards"`
}

// RulesExternalPlayable describes a player's continuing permission to use a visible object.
// ID identifies this stay in its origin zone. ObjectID joins the current prompt's options.
type RulesExternalPlayable struct {
	ID               string         `json:"id"`
	ObjectID         string         `json:"objectId"`
	Zone             string         `json:"zone"`
	PermissionSeat   int            `json:"permissionSeat"`
	Card             RulesCardState `json:"card"`
	Operations       []string       `json:"operations"`
	ManaCost         string         `json:"manaCost,omitempty"`
	PreparedSourceID string         `json:"preparedSourceId,omitempty"`
}

type RulesCardMove struct {
	CastID string       `json:"castId,omitempty"`
	ID     int64        `json:"id"`
	From   RulesMoveEnd `json:"from"`
	To     RulesMoveEnd `json:"to"`
}

type RulesMoveEnd struct {
	Zone     string `json:"zone"`
	Seat     int    `json:"seat"`
	ObjectID string `json:"objectId,omitempty"`
}

// RulesPendingCast projects an announced physical spell before its stack instance is targetable.
type RulesPendingCast struct {
	ID             string            `json:"id"`
	ControllerSeat int               `json:"controllerSeat"`
	From           RulesMoveEnd      `json:"from"`
	Identity       RulesCardIdentity `json:"identity"`
}

type RulesStackObject struct {
	Copy           bool               `json:"copy,omitempty"`
	CastID         string             `json:"castId,omitempty"`
	ID             string             `json:"id"`
	SourceID       string             `json:"sourceId"`
	ControllerSeat int                `json:"controllerSeat"`
	OwnerSeat      int                `json:"ownerSeat"`
	Identity       RulesCardIdentity  `json:"identity"`
	Text           string             `json:"text"`
	Targets        []RulesStackTarget `json:"targets,omitempty"`
}

// RulesStackTarget is a read-only relationship joined to this viewer's snapshot.
// It is never accepted as a response token or a new visibility grant.
type RulesStackTarget struct {
	Kind     string `json:"kind"`
	Label    string `json:"label"`
	ObjectID string `json:"objectId,omitempty"`
	Seat     *int   `json:"seat,omitempty"`
}

// RulesPromptOption is a stable, opaque response choice. Forge action ids stay
// behind the server boundary and are revalidated against the current prompt.
type RulesPromptOption struct {
	ManaAbility bool   `json:"manaAbility,omitempty"`
	ResponseID  string `json:"responseId"`
	Kind        string `json:"kind"`
	Label       string `json:"label"`
	CardID      string `json:"cardId,omitempty"`
}

// RulesPromptChoice is a countable scalar choice with a prompt-local opaque
// response id. Weight contributes to the prompt's required total.
type RulesPromptChoice struct {
	ResponseID  string             `json:"responseId"`
	Label       string             `json:"label"`
	Card        *RulesCardIdentity `json:"card,omitempty"`
	ActionLabel string             `json:"actionLabel,omitempty"`
	Weight      int                `json:"weight"`
	CanRepeat   bool               `json:"canRepeat"`
	ManaSymbols []string           `json:"manaSymbols,omitempty"`
}

// RulesPromptCard is a private card identity projected only to the authenticated
// player who owns the current selection or disclosure prompt.
type RulesPromptCard struct {
	TypeLine        string    `json:"typeLine,omitempty"`
	Colors          *[]string `json:"colors,omitempty"`
	ManaValue       *int      `json:"manaValue,omitempty"`
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	SetCode         string    `json:"setCode"`
	CollectorNumber string    `json:"collectorNumber"`
	Token           bool      `json:"token,omitempty"`
	Selected        bool      `json:"selected,omitempty"`
	ReadOnly        bool      `json:"readOnly,omitempty"`
}

// RulesPromptOrderItem is one prompt-local sortable card or trigger.
type RulesPromptOrderItem struct {
	SourceID        string `json:"sourceId,omitempty"`
	TriggerKey      string `json:"triggerKey,omitempty"`
	ResponseID      string `json:"responseId"`
	Name            string `json:"name"`
	SetCode         string `json:"setCode,omitempty"`
	CollectorNumber string `json:"collectorNumber,omitempty"`
	Token           bool   `json:"token,omitempty"`
	Oracle          string `json:"oracle,omitempty"`
	AbilityText     string `json:"abilityText,omitempty"`
}

// RulesPromptScryPile is one ordered destination pile in a scry response.
type RulesPromptScryPile struct {
	Destination string   `json:"destination"`
	CardIDs     []string `json:"cardIds"`
}

// RulesPromptTarget is a short-lived target choice. ResponseID is opaque;
// ObjectID is present only when the same card or stack object already exists in
// the deciding player's normalized snapshot. Identity fields remain omitted
// when that object is hidden from the deciding player. Seat maps a player target
// to the public room seat; older projections may omit it.
type RulesPromptTarget struct {
	ResponseID      string `json:"responseId"`
	Kind            string `json:"kind"`
	Label           string `json:"label"`
	ObjectID        string `json:"objectId,omitempty"`
	Seat            *int   `json:"seat,omitempty"`
	Name            string `json:"name,omitempty"`
	SetCode         string `json:"setCode,omitempty"`
	CollectorNumber string `json:"collectorNumber,omitempty"`
	Token           bool   `json:"token,omitempty"`
	// Selected is an existing native reservation, not a new client selection.
	Selected bool `json:"selected,omitempty"`
}

// RulesPromptCombatSource is one attacking or blocking permanent. Its legal
// targets use prompt-local ids; ObjectID is the card id from the deciding
// player's already-authorized snapshot, never a response token accepted by the
// server.
type RulesPromptCombatSource struct {
	ResponseID       string   `json:"responseId"`
	ObjectID         string   `json:"objectId"`
	Label            string   `json:"label"`
	Name             string   `json:"name"`
	SetCode          string   `json:"setCode"`
	CollectorNumber  string   `json:"collectorNumber"`
	Token            bool     `json:"token,omitempty"`
	ValidTargetIDs   []string `json:"validTargetIds"`
	Maximum          *int     `json:"maxAssignments,omitempty"`
	MustAssignIfAble bool     `json:"mustAssignIfAble"`
}

// RulesPromptCombatTarget is one defender or attacker plus its unambiguous
// per-target cardinality constraints and conditional requirement hint.
type RulesPromptCombatTarget struct {
	ResponseID        string `json:"responseId"`
	Kind              string `json:"kind"`
	Label             string `json:"label"`
	ObjectID          string `json:"objectId,omitempty"`
	Name              string `json:"name,omitempty"`
	SetCode           string `json:"setCode,omitempty"`
	CollectorNumber   string `json:"collectorNumber,omitempty"`
	Token             bool   `json:"token,omitempty"`
	Minimum           int    `json:"minAssignments"`
	Maximum           int    `json:"maxAssignments"`
	MustReceiveIfAble bool   `json:"mustReceiveIfAble"`
	Seat              *int   `json:"seat,omitempty"`
}

// RulesPromptAssignment is one source-to-target combat declaration using only
// ids from the current authenticated prompt.
type RulesPromptAssignment struct {
	SourceID string `json:"sourceId"`
	TargetID string `json:"targetId"`
}

// RulesPromptDamageSource is the visible identity of the permanent assigning
// combat damage.
type RulesPromptDamageSource struct {
	ObjectID        string `json:"objectId"`
	Label           string `json:"label"`
	Name            string `json:"name"`
	SetCode         string `json:"setCode"`
	CollectorNumber string `json:"collectorNumber"`
	Token           bool   `json:"token,omitempty"`
}

// RulesPromptDamageTarget is one assignee in the engine-required order.
// LethalDamage is -1 for the final defending player or permanent, which does
// not gate later assignees.
type RulesPromptDamageTarget struct {
	ResponseID      string `json:"responseId"`
	Kind            string `json:"kind"`
	Label           string `json:"label"`
	ObjectID        string `json:"objectId,omitempty"`
	Name            string `json:"name,omitempty"`
	SetCode         string `json:"setCode,omitempty"`
	CollectorNumber string `json:"collectorNumber,omitempty"`
	Token           bool   `json:"token,omitempty"`
	LethalDamage    int    `json:"lethalDamage"`
}

// RulesPromptDamageAssignment assigns an exact amount to one current opaque
// damage target.
type RulesPromptDamageAssignment struct {
	TargetID string `json:"targetId"`
	Damage   int    `json:"damage"`
}

// RulesPrompt is addressed only to its deciding player. Unsupported prompt
// families remain visible as a non-interactive soft error instead of exposing
// raw backend JSON or making the Qt client guess its shape.
type RulesPrompt struct {
	OrderProfileContext  string                    `json:"orderProfileContext,omitempty"`
	AfterOwnStackAction  bool                      `json:"afterOwnStackAction,omitempty"`
	PriorityActions      string                    `json:"priorityActions,omitempty"`
	ForcedResponse       *RulesForcedResponse      `json:"forcedResponse,omitempty"`
	ForcedCastID         string                    `json:"forcedCastId,omitempty"`
	OrderKind            string                    `json:"orderKind,omitempty"`
	OrderControllerSeat  *int                      `json:"orderControllerSeat,omitempty"`
	OrderContext         string                    `json:"orderContext,omitempty"`
	OrderInterchangeable bool                      `json:"orderInterchangeable,omitempty"`
	ActionSourceID       string                    `json:"actionSourceId,omitempty"`
	UnorderedSelection   bool                      `json:"unorderedSelection,omitempty"`
	LegalNames           []string                  `json:"legalNames,omitempty"`
	SearchKind           string                    `json:"searchKind,omitempty"`
	RoomID               string                    `json:"roomId"`
	GameID               string                    `json:"gameId"`
	Pending              bool                      `json:"pending"`
	PromptID             int64                     `json:"promptId"`
	Kind                 string                    `json:"kind"`
	Supported            bool                      `json:"supported"`
	AutoPassEligible     bool                      `json:"autoPassEligible,omitempty"`
	PaymentID            string                    `json:"paymentId,omitempty"`
	ManaSourceID         string                    `json:"manaSourceId,omitempty"`
	Title                string                    `json:"title"`
	Detail               string                    `json:"detail"`
	Options              []RulesPromptOption       `json:"options"`
	Choices              []RulesPromptChoice       `json:"choices"`
	Cards                []RulesPromptCard         `json:"cards"`
	ScryDestinations     []string                  `json:"scryDestinations"`
	IncludesOtherZones   bool                      `json:"includesOtherZones,omitempty"`
	GraveyardOrExile     bool                      `json:"graveyardOrExileChoice,omitempty"`
	ReplacementOrder     bool                      `json:"replacementOrder,omitempty"`
	RevealChoice         bool                      `json:"revealChoice,omitempty"`
	OrderItems           []RulesPromptOrderItem    `json:"orderItems"`
	ContextCards         []RulesPromptCard         `json:"contextCards"`
	ContextTargets       []RulesPromptTarget       `json:"contextTargets"`
	ContextText          string                    `json:"contextText"`
	Required             int                       `json:"requiredSelections"`
	CardMinimum          int                       `json:"minCardSelections"`
	CardMaximum          int                       `json:"maxCardSelections"`
	Targets              []RulesPromptTarget       `json:"targets"`
	CombatSources        []RulesPromptCombatSource `json:"combatSources"`
	CombatTargets        []RulesPromptCombatTarget `json:"combatTargets"`
	DamageSource         *RulesPromptDamageSource  `json:"damageSource,omitempty"`
	DamageTargets        []RulesPromptDamageTarget `json:"damageTargets"`
	TotalDamage          int                       `json:"totalDamage"`
	DamageDeathtouch     bool                      `json:"damageDeathtouch"`
	DamageAssignmentMode string                    `json:"damageAssignmentMode,omitempty"`
	Minimum              int                       `json:"minSelections"`
	Maximum              int                       `json:"maxSelections"`
	Cancellable          bool                      `json:"cancellable"`
	ChoiceMinimum        int                       `json:"minChoiceTotal"`
	ChoiceMaximum        int                       `json:"maxChoiceTotal"`
	NumberMinimum        int                       `json:"minNumber"`
	NumberMaximum        int                       `json:"maxNumber"`
}

// RulesForcedResponse contains the unique complete selection for this prompt.
type RulesForcedResponse struct {
	ResponseID string   `json:"responseId"`
	CardIDs    []string `json:"cardIds,omitempty"`
	TargetIDs  []string `json:"targetIds,omitempty"`
	ChoiceIDs  []string `json:"choiceIds,omitempty"`
}

type RulesRespond struct {
	GameID            string                        `json:"gameId,omitempty"`
	PeerBinding       string                        `json:"peerBinding,omitempty"`
	PromptID          int64                         `json:"promptId"`
	ResponseID        string                        `json:"responseId"`
	CardIDs           []string                      `json:"cardIds,omitempty"`
	TargetIDs         []string                      `json:"targetIds,omitempty"`
	Assignments       []RulesPromptAssignment       `json:"assignments,omitempty"`
	ChoiceIDs         []string                      `json:"choiceIds,omitempty"`
	Memorize          bool                          `json:"memorize,omitempty"`
	OrderedIDs        []string                      `json:"orderedIds,omitempty"`
	ScryPiles         []RulesPromptScryPile         `json:"scryPiles,omitempty"`
	DamageOrderIDs    []string                      `json:"damageOrderIds,omitempty"`
	DamageAssignments []RulesPromptDamageAssignment `json:"damageAssignments,omitempty"`
	ChosenNumber      *int                          `json:"chosenNumber,omitempty"`
	Name              string                        `json:"name,omitempty"`
}

// Older clients omit gameId and use the process-wide, non-repeating public prompt ID.
func (r RulesRespond) MatchesGame(gameID string) bool {
	return r.GameID == "" || r.GameID == gameID
}

type RulesResponded struct {
	RoomID   string `json:"roomId"`
	PromptID int64  `json:"promptId"`
}

// RulesPriority is one seat's smart-pass choice. Stops use the rules table's
// "own:" and "other:" step keys.
type RulesPriority struct {
	RoomID      string   `json:"roomId"`
	FullControl bool     `json:"fullControl"`
	Hold        bool     `json:"hold,omitempty"`
	Stops       []string `json:"stops,omitempty"`
}

// RulesViewerNotice is delivered only to the seat Forge originally addressed.
type RulesViewerNotice struct {
	ID   int64  `json:"id"`
	Turn int    `json:"turn"`
	Text string `json:"text"`
}

// RulesRewind identifies a decision point on the current game branch.
type RulesRewind struct {
	GameID    string `json:"gameId"`
	Action    string `json:"action"`
	PointID   string `json:"pointId,omitempty"`
	Operation int    `json:"operation,omitempty"` // 1-based target, anchored to the current point
	RequestID string `json:"requestId,omitempty"`
}

type RulesRewindStatus struct {
	RoomID        string `json:"roomId"`
	GameID        string `json:"gameId"`
	RequestID     string `json:"requestId"`
	PointID       string `json:"pointId"`
	Operation     int    `json:"operation,omitempty"`
	Status        string `json:"status"`
	RequesterSeat int    `json:"requesterSeat"`
}

// RulesGameSnapshot is a viewer-specific normalized projection. Raw Forge
// payloads never cross the public protocol boundary.
type RulesGameSnapshot struct {
	RewindPointID       string              `json:"rewindPointId,omitempty"`
	RewindOperation     int                 `json:"rewindOperation,omitempty"`
	RewindRequiresInput bool                `json:"rewindRequiresInput,omitempty"`
	Phase               string              `json:"phase,omitempty"`
	StepID              int64               `json:"stepId,omitempty"`
	PhaseID             int64               `json:"phaseId,omitempty"`
	RawStep             string              `json:"rawStep,omitempty"`
	RoomID              string              `json:"roomId"`
	GameID              string              `json:"gameId"`
	Turn                int                 `json:"turn"`
	Step                string              `json:"step"`
	ActiveSeat          int                 `json:"activeSeat"`
	PrioritySeat        int                 `json:"prioritySeat"`
	Players             []RulesPlayerState  `json:"players"`
	Zones               []RulesZoneState    `json:"zones"`
	Stack               []RulesStackObject  `json:"stack"`
	PendingCast         *RulesPendingCast   `json:"pendingCast,omitempty"`
	CardMoves           []RulesCardMove     `json:"cardMoves,omitempty"`
	ViewerNotices       []RulesViewerNotice `json:"viewerNotices,omitempty"`
	GameOver            bool                `json:"gameOver"`
	WinnerSeat          *int                `json:"winnerSeat,omitempty"`
	PromptFollows       bool                `json:"promptFollows,omitempty"`

	ExternalPlayables []RulesExternalPlayable `json:"externalPlayables,omitempty"`
	// Entries that left the stack during delegated passes in this publication.
	TransientStack []RulesStackObject `json:"transientStack,omitempty"`
}
