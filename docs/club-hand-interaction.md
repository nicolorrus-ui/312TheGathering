# Club hand interaction

## Card objects and permissions

Forge's native snapshot collects external play permissions for the recipient
from the engine's alternative costs, zone and activator restrictions, and
play permissions granted by effects. The Go hub joins these records to the
same recipient's zone cards. Each entry identifies the zone incarnation,
actual card, permission seat and permitted operation types. The browser
intersects a current entry with the live Forge input for that card. A player
can therefore see a permission even when another player has priority. Some
Forge inputs allow a player to begin announcing a spell before completing
payment. The normal target and payment decisions still apply.

Prepared spells use Forge's actual copy in exile and reference the permanent
that prepared it. Each copy has its own display and action identity. The
surface first requests the spell's own art. If that art is unavailable, it
renders the spell's name, mana cost, type and rules text. Private projections
stay with the authorized seat, including when another player controls a turn.

## Hand order and layout

`useHandOrder.ts` reconciles the current hand with locally saved object IDs
and its last seen movement. New cards join the right edge. A fresh move into
the hand starts a new position, even when Forge reuses the physical card ID.
The storage key includes the room, game and seat. A gap beyond retained
movement history falls back to the current snapshot.

`CardArcLayout.tsx`, `handArcGeometry.ts` and `handArcMotion.ts` position both
groups using one radius. When both groups are present, the layout skips one
ordinary position between them. The two cards across the boundary are two
normal center-to-center steps apart, so the spacing follows the overlap in
the fan. The empty slot has no card or controls. On narrow screens the hand
occupies a full row. Crowded rows scroll horizontally and can scroll while
a player drags near a hand edge.
New external entries start at the left edge. During a reorder the other cards
move to the insertion preview. Hysteresis at the resting slot midpoints keeps
the insertion stable.
Committing that order only updates this browser. The original zone viewer
still offers card inspection and participates in Forge targets and costs.

## Grip, material and movement

`CardSurface.tsx` and `card-surface.css` draw a clipped front texture, a back,
paper edges and a moving reflection. Source labels and a purple-grey coating
travel with external cards. `cardGrip.ts` reconstructs the displayed plane
from its four projected corners at pointer-down. `useCardDrag.ts` keeps that
point at the pointer and uses the actual pointer-up coordinates for hit tests.

| Parameter | Default |
| --- | --- |
| Drag threshold | 5 px mouse, 8 px touch |
| Spring mass, stiffness and damping | 1, 320, 28 |
| Integration | Up to 50 ms per frame in steps of at most 1/240 s |
| Perspective | 680 px |
| Hover | 26 px lift, 1.12× size and 11 px of neighbor clearance |
| Drag | 1.09× size, up to 12° tilt and 5° in-plane rotation |
| Group spacing | One empty position at the current fan spacing |
| Flight staggering | 35 ms entering, 30 ms exiting |

The motion settings live in `cardPhysics.ts`. Animation frames write local
transforms and stop when the springs settle. Reduced motion removes inertia
and nonessential flights.

`boardMotion.ts` keeps the released surface at the actual drop pose while the
rules input is in flight. `CardMovements.tsx` takes that anchor when Forge
shows a pending spell, places it on the stack, or publishes its actual move.
A cancellation can return the card to its current slot. A revoked permission
exits left with its controls disabled. The first snapshot on reconnect
establishes the scene without replaying older flights.

## Verification

Run the following from `apps/web` with a matching local Go server, web bundle
and Forge overlay. Set `CLUB_TEST_URL` to its loopback address.

```sh
npm run build
node tests/hand-drag.mjs
node tests/card-movements.mjs
node tests/battlefield-choices.mjs
node tests/live-physical-hand.mjs
CLUB_TEST_MATCH=bo3 node tests/live-duel.mjs
```

The physical-hand live suite uses two genuine browser seats and the packaged
Forge engine for prepared copies, flashback, a timed exile grant, playing a
land from exile and activating a graveyard ability. The native snapshot and
turn-control regressions cover additional permission providers and changes
of recipient. The browser fixtures exercise pointer geometry, interrupted
animations and reduced motion with repeatable snapshot timing.
