# 312TheGathering deployment

The club build serves the React client and private 1v1 rooms from one Go
process. A separate headless Forge JVM owns each live game. You can run the
same deployment on Linux x86-64 and ARM64.

Club uses the November 27, 2026 Forge rules and edition files for both play
and the portable card catalog. Star Trek (TRK) includes 311 names and 586
native printings. Decks can also register Gwyndala, the Progeny as TRK
450† through its verified printing alias. The update also includes 557 Star
Trek Commander (TRC) printings, 30 Stardates (SDS) printings, and 38 preview
printings across NAU, NAC, MDD and MDC. Forge lists the 20 Prismatic Pride
(PUNK) cards in its edition data but has no playable scripts for them yet.

## Build

Use Git, Python 3.12 or later, Go 1.26, Node 22.12 or later, and a Java 21 JDK.
Run the following from the source root.

```sh
java -version
javac -version
./deploy/club/build.sh
```

The build checks the pinned Forge base and matching source archives, compiles
the current adapter, builds the browser client and Go binary, and stages a
self-contained application directory under `build/club-deploy/`. Java remains
a system dependency. The first build downloads approximately 458 MiB of Forge
inputs. Later builds reuse the verified archives. Set `CLUB_GOARCH=arm64`
to build an ARM64 bundle on x86-64. Use `CLUB_FORGE_CACHE` to point to a
prepared download cache.

Run `./run.sh` inside the staged directory and open
[http://127.0.0.1:57320](http://127.0.0.1:57320). Each browser tab keeps its
seat credential in session storage. Use separate browser profiles for local
two-player testing. Room creation requires a password. Share the six-character
room code or invitation link and the password with the other player. Decklists
are stored in that browser's local storage. A displayed user name serves as a
screen name. The server-issued seat credential grants control of a seat.

## Offline debugging

Build the portable packages on Linux with the tools listed above and the
`zip` utility for Windows builds.

```sh
CLUB_OFFLINE_TARGET=windows-amd64 ./deploy/club/build.sh build/club-offline-debug
CLUB_OFFLINE_TARGET=linux-amd64 ./deploy/club/build.sh build/club-offline-debug
```

The build fetches the pinned Forge and Java inputs on first use. Each resulting
archive includes a Java 21 runtime, Forge, the browser client with source maps,
a searchable card and printing catalog, a Modern practice deck, and launch
instructions. A SHA-256 checksum accompanies each archive.

Extract the whole archive to a writable directory. On Windows x64 double-click
`Start-Club.cmd`. On Linux x64 run `./start-club.sh`. The launcher opens
`http://127.0.0.1:57325/` after the server is ready. Search, practice matches,
two-player rooms, and the spectator view run on the same computer while offline.
Use separate browser profiles to control both seats. The local server downloads
missing artwork from Scryfall as cards are viewed and caches successful downloads
under `state/card-art/` for future sessions. In the portable deck builder,
**Download deck art** fetches the distinct main-deck and sideboard printings in
one pass and reports how many are ready for offline use.
Artwork requests identify a printing by set and collector number, or by card
name for entries without a printing. The game and deck catalog stay on loopback.
With no network connection, existing images remain available
and missing images show a local rules-text card face. To use your own compatible
art pack, place its index and images in `web/assets/cards/` and restart.

Inspect the browser's developer tools for client and WebSocket activity.
The server writes `state/club-debug.log`. Set `CLUB_STATE_DIR` to move the
server data, `CLUB_PORT` to change the port, or `CLUB_NO_BROWSER=1` to launch
from a terminal without opening a browser.

Both portable launchers default to 10 concurrent Forge matches. Set
`CLUB_MAX_GAMES` before launch to change the limit. If a start reports
`capacity`, wait for a slot to open, then press **Ready** again in the same room.

## Practice opponents

Choose **Duels → Practice opponent**, select the format, and create the room.
The second seat already has its deck and is ready. Select your own deck and
press **Ready** to play against Forge.

| Format | Opponent | Practice rules |
|---|---|---|
| Standard | Red Deck Wins by optivial | Draw a nonland with fewer than two nonlands in hand. Otherwise draw a nonland if the current mana can pay the combined cost of any two of them, or a land if it cannot. |
| Pioneer | The Rock by tchuco | Uses the Standard draw rule. |
| Modern | UrzaTron by MagicDevil666 | Opens with Urza’s Tower, Mine and Power Plant, and plays them across its first three turns when legal. |
| Legacy | Doomsday by m_himukai | Opens with the seven-card Doomsday line. Uses Daze to protect it and Lion’s Eye Diamond in response to the second Street Wraith cycle to cast Thassa’s Oracle. |
| Vintage | Oath of Druids by Liz_Lynn | Opens with Forbidden Orchard, Mox Ruby, Oath of Druids and four copies of Force of Will. Plays Orchard, Ruby and Oath on its first turn and uses Force to counter opposing spells when legal. |

The draw preference uses cards remaining in the bot’s library. Custom uses the
Standard practice deck. Pauper uses a Goblins deck with Forge’s regular AI.

In a constructed duel or a Swiss match, open **Browse MTGTop8** beside your
deck selector. Choose an event in the room’s format and click a player’s list
to select its main deck and sideboard for that match. In Conquest, choose a
list for each registration slot, then validate and register the lineup.
Browsing MTGTop8 requires internet access.

## Deck builder

Open **Deck builder** in the club lobby, tournament, or waiting room. Choose
**New deck** or select a saved deck. Paste an MTGA or MTGO list under **Import
decklist**, or use **Card search** to add individual cards to either board.
Both views edit the same deck. Click a card image to edit it. **Copies** sets
the total across the main deck and sideboard. Changes in quantity apply to
the section you opened first. Setting the total to zero removes the card.
Selecting a printing applies it to every copy in both sections. An imported
list with several printings of one card uses the first explicit printing
in the list. You can also move a chosen number of copies between sections.
**Export decklist** downloads the current list as an MTGO text file. Each
line contains a quantity and a card name. A blank line starts the sideboard.
Split cards and Rooms use names such as `Fire/Ice`. Transforming, modal
double-faced and Adventure cards use their front name. **Save deck** makes
the deck available for room selection and tournament registration in this browser.

## Duel controls

Your hand fans out along the bottom of the table. Drag a card sideways to
open a space between its neighbors, then release to keep that order. You can
also take it out of the fan and bring it back before releasing. You can sort
while the other player has priority or when a card cannot be cast. Cards you
draw join the right end. This browser remembers your order for this game and
seat across reloads and reconnections.

Forge can give you permission to play a card from another zone. These cards
appear at the left end of the same fan, with a tinted face and a source label.
When both groups are present, the fan leaves one empty card position between
them. That position narrows as the cards overlap more.
They stay in their actual zones. When a permanent prepares a spell, the fan
shows the spell it supplies. For example, Emeritus of Ideation stays on the
battlefield while its Ancestral Recall copy appears in the fan. Permissions
can persist while you wait for priority or mana.

Click a playable card or drag it onto your battlefield to start its current
Forge action. Choose its mode, targets and costs as prompted. Dropping in an
invalid area returns the card to its slot. The original zone viewer still
shows the card and accepts choices for targets and costs. Hover over a visible
card for a larger view. The opponent's hand shows the cards revealed to you
and a card back for each remaining card. Click a player's library when its top
card is visible to you. The preview follows the current top and closes when it
becomes hidden.

The phase track on the right highlights the current Forge step. Priority
controls sit at the bottom right. **Concede game** is in the upper-right
corner of the game page and asks for confirmation.

Press **Space** to use the current confirmation, such as **Pass priority**,
**Confirm**, **Yes**, or **Auto Pay**. After selecting cards or attackers with
the mouse, Space confirms that selection. If you Tab to a different button,
Space activates the focused button. You can type normally in search fields.

**Hold priority** starts on. Tap and release **Ctrl** by itself, or click
the switch in the phase track, to toggle it. The browser remembers your
choice when you reconnect to the same room in that tab.

Press **E** or choose **Until end step** to stop at the end step. Choose
**Until end of turn** or press **T** to stop at your first priority of the
next turn. Both work on either player's turn. A phase stop, a new opposing
stack object with response stops enabled, or a decision that needs your input can end
the yield earlier. For example, declaring blockers returns control to you.
Your usual priority policy resumes after you answer. **Cancel auto-pass**
and **Hold priority** also end the yield.

After dragging a spell onto the battlefield, choose its targets and modes
if prompted. During payment, you can see the spell in the stack at the
right of the battlefield. **Auto Pay** appears in the usual **Pass priority**
position when Forge can cover the cost. You can also click a mana source.
If it offers a choice of outputs, select the symbol or combination above the
source. Each usable type of floating mana has one button. Click a symbol to spend
one mana of that type. After the final mana is paid, use **Confirm payment**
to finish casting or **Undo** to take back the last reversible payment choice.
**Auto Pay** prepares the remaining payment for review. **Undo** clears that
plan and keeps your earlier manual choices. **Cancel** cancels the cast when
Forge allows it.

With **Hold priority** off, Smart and Conservative modes default to **Pass
when your spell or ability is on top**. This covers triggered abilities and
your objects that return to the top after an opponent's response resolves.
You can respond to the opponent's spell or ability when Forge offers an action.
A phase stop, Hold, or **Keep priority to respond to stack objects** can retain
the window for your own response. You still choose targets and pay costs.

Forge checks required targets when offering a cast. For example, Force of
Negation needs a noncreature spell on the stack to be a playable response.
An affordable alternative cost still requires that target. If eligibility
depends on a later choice such as the value of X, Forge checks it during casting.

Auto Pay first tries to leave enough
mana to cast the most spells from your remaining hand together. Ties favor
access to more colors, then sources that cost less life to use later. The
search has a work limit for large boards. Forge checks the payment and handles
mana abilities with costs that depend on other permanents.
Click `>` above the stack to hide it, or `<` at the right edge to show it
again. Once the stack empties, the next spell or ability appears expanded.
Spells and abilities overlap directly on the battlefield at the right-hand edge,
centered vertically. The newest object is on the right and covers the older objects
to its left. Hover over an exposed edge to preview an older object. Scroll
horizontally to reach objects deeper in the stack. When Forge offers an
on-board target, that edge can also be clicked to select it.
An arrow leads from each visible spell or ability to the player, card, or
stack object it targets. A spell with several targets has an arrow for each.
For effects such as Wrath of God, arrows also show the permanents Forge can
already identify as affected. The lines follow moving cards and disappear
when the effect resolves or otherwise leaves the stack.
An ability travels from its source to its stack thumbnail. For example,
when a permanent enters, its triggered ability starts at its battlefield
position and the permanent stays in place.
As a spell leaves the stack, its card moves
to the zone Forge selected. A hidden destination uses a card back. The browser
honors the system's reduced-motion preference.

Simple yes/no decisions use the priority buttons. When a shock land enters,
choose **Pay 2 life** or **Enters tapped**. Optional effects offer **Yes** and
**No** alongside the question.

**Undo land** and **Undo mana** appear in the priority controls when Forge
can reverse the last eligible action of that kind. Undo is available with
an empty stack during the same priority window. When several actions
qualify, select Undo repeatedly to reverse them in order. Forge commits
land plays that also change other game state, such as paying life
while the land enters.

Open **Sideboard** beside your own zones to look through the cards still in
your sideboard during the game, including on your opponent's turn. You can
close the viewer and return to the current decision. An effect such as
Burning Wish opens a choice of eligible cards. An effect such as Wish lets
you play a card directly from the sideboard this turn. Use the card when
Forge offers the action, then choose targets and pay costs as usual. The
viewer follows cards as they leave and shows the updated sideboard after
between-game changes. If an effect lets you look at an opponent's
sideboard, Forge opens a private card picker. Command the Chaff shows the
whole sideboard and lets you cast an eligible spell without paying its mana
cost. Basic lands appear as read-only cards in that picker.

During **Declare attackers**, click a creature on the battlefield. If it has
one legal defender the board assigns it immediately. With multiple defenders,
click the highlighted opposing avatar, planeswalker, or battle. **All Strike**
assigns eligible creatures to the opposing player. **Confirm** submits your
plan, **Cancel** clears it, and **No Attack** submits an empty declaration.
Selected attackers tilt 30 degrees while you edit the plan. After confirmation,
Forge determines which attackers tap, including the exception for vigilance.
Forge enforces attack requirements when you submit the declaration.

During **Declare blockers**, an illegal combination returns you to the blocker
selection with Forge's explanation. For example, Loyal Pegasus needs another
creature to block alongside it. Open **Game log → Your notices** to review
Forge messages addressed to you. When Crumbling Vestige enters, its controller
chooses a mana color and each opponent can read the result there. Play continues
as soon as the controller chooses.

Selection windows show each card as a card image, with available choices
first. Hover or focus a card to inspect the image. With Collected Company, the
eligible creatures appear first among the six cards. With Narset, Parter of
Veils, the eligible noncreature, nonland cards appear first among the cards
you looked at. The remaining visible cards follow in their original order.
When an effect only shows cards, play continues immediately. For example,
Goblin Guide reveals the defending player's top card without pausing combat.
When an effect shows cards and asks you to choose, select the cards and press
**Continue** in the same window. If there are no eligible cards, press
**Continue** with an empty selection. This also applies when Thought-Knot Seer
reveals a hand containing only lands or an empty hand.
For battlefield-only choices, click the highlighted permanents and use the priority
controls to finish. Choosing a card in a graveyard or in exile opens a card
selection window, including when only one card qualifies. If an effect lets
you choose from either the battlefield or one of those zones, the window
shows the eligible cards together. A face-down exiled card appears as a card
back unless you have permission to look at it.
Use **Minimize** and **Expand** to inspect the board during a windowed choice.

To name a card or choose a type, enter part of the name in the search field.
Public choices appear in the game log. A permanent such as Cavern of Souls
also shows its chosen type on the battlefield. Copies carry a **Copy** badge
and creatures with summoning sickness carry a **zzZ** badge.
Each planeswalker shows its current loyalty on its battlefield card. If it
is also a creature, its power and toughness remain visible alongside loyalty.
The two battlefields share space according to their contents. Crowded rows
overlap at the edges. When a side needs more space than the screen can show,
use the arrows at the edge of that battlefield to reach its other cards.
On a phone or a short landscape display, tap the turn and step at the bottom
to open the phase stops.

Cards entering the battlefield together enter in one batch. When several
triggered or replacement effects require an order, drag their source cards
horizontally. The leftmost effect resolves or applies first. With the keyboard,
focus a source and use the left or right arrow key. **OK & Memorize** saves a
replacement order for this game when the same card name and applicable effects
recur. For example, if Lotus Field applies after Spelunking, the land enters
tapped and triggers Amulet of Vigor. If Spelunking applies last, the land
enters untapped.

## Cube

Open **Cube** in the Club lobby and select **Vintage Cube**, **100 Ornithopters**
or **Customed**. The two presets ship with their mainboards, including repeated
cards. **Update list** fetches a new mainboard from the corresponding Cube Cobra list.
Successful updates are saved locally. If a fetch fails or the new list contains a card the bundled Forge cannot play,
the last usable list stays available. When a printing is unavailable, the
preset uses an available printing of the same card.
The custom cube accepts an uploaded TXT or CSV decklist and an editable name. The color
columns show physical card counts, card types and mana costs.

Choose four to eight seats and a draft format, then create the room and share
its invitation. Each player drafts three 15-card boosters. Booster draft passes
packs left, right, then left. Rochester draft opens one pack for the whole
table and takes picks in snake order. Each physical copy can be picked once.
A cube needs at least 45 cards per seat.

Deck construction lasts up to 30 minutes. Click a card in the drafted pool to
add one copy to the main deck. Click its list entry to remove one. Basic lands
from **Basic lands** can be added in batches. **Confirm** adds the quantities
shown, and **Cancel** discards those entries. Removing a supplied basic land
returns it to the land supply. A legal main deck has at least 40 cards.
A missed pick is made automatically after 60 seconds. The player can make the
next pick normally. At the deck-building deadline, the server keeps submitted
decks and completes unfinished decks from the saved selection, drafted pool
and basic lands. When everyone is ready, pairings start immediately. Four players play three
rounds, once against each opponent. Five to eight players play three Swiss
rounds, with a bye for an odd field. Each pairing plays a best-of-three Forge match.

The preset lists are available on Cube Cobra. [Vintage Cube](https://cubecobra.com/cube/list/modovintage)
and [100 Ornithopters](https://cubecobra.com/cube/list/100-ornithopters).

## Live duels

Enable **Live mode** when creating a two-player duel. Spectators can select the
room under **Watch live** or open its shared watch link. They can see
both hands and both registered decklists without a password. Viewers can
switch between players in the decklist panel. Each main-deck row shows the
copies currently in that player's library divided by the copies in their
starting deck for this game. For example, `2/4` means two of the four starting
copies remain in the library. Sideboard rows show the starting quantity for
this game. Both lists reflect the players' submitted decks after sideboarding.
Hover over a visible card on the board or in either list to see the English
card image and current Chinese Oracle text when available from
[MTGCH](https://mtgch.com/api/v1/docs#/).
Library order and private decisions are hidden. Players use the regular invite
and room password to take a seat. Viewers can follow the active phase in the
read-only phase track.

Run `node apps/web/tests/live-interactions.mjs` against the local bundle
to check spectator visibility, reload, and repeated Forge undo in Chromium.

## Card image packs

Deck search and printing selection use the club server’s `/card-search` endpoint.
The server requests matching cards from Scryfall, caches each results page for
ten minutes, and shares its request limit with card-art lookups. Each result
identifies the set and collector number used to display and save that printing.

The club server serves the image pack from its deployed `web/assets/cards/`
directory. To build or extend a pack, save MTGA or MTGO deck exports as UTF-8
text files, then run the importer on your Linux host or in WSL.

```sh
bundle=/path/to/the/running/club-bundle
python3 deploy/club/scryfall-pack.py --output "$bundle/web/assets/cards" \
  ./alice-deck.txt ./bob-deck.txt
```

For the live-duel sample, use `deploy/club/scryfall-demo-deck.txt`. The importer
uses official Scryfall collection metadata and normal-size JPEGs. Explicit
`(SET) collector-number` entries import the requested printing. Name-only
entries use Scryfall's selected printing. The web client prefers an imported
exact printing. When a requested printing is missing from the pack, the client
looks up its artwork before falling back to local art of the same name.
Each import handles up to 150 distinct entries, combines
with the existing pack, and reuses downloaded JPEGs. It reports card entries
that Scryfall cannot resolve.

Missing or unreadable local art falls back to a same-origin lookup at
`/card-art`. The Go service caches Scryfall metadata and rate-limits misses,
then redirects the browser to the approved Scryfall image CDN. The battlefield
and hand request compact images immediately using eager loading, including at
mobile widths. If the CDN cannot be reached or has no image, card text remains
available.

Refresh both pages after an import. Copy the `web/assets/cards/` directory into a new bundle before
switching releases, or place the pack in `apps/web/public/assets/cards/` before
building. To transfer a pack between your own machines, copy the entire
directory, including `index.json` and the corresponding JPEGs.

Card images come from [Scryfall](https://scryfall.com/) and remain the property
of their respective rights holders. 312TheGathering is an unofficial fan
project. Wizards of the Coast does not endorse it. Refer to
[Scryfall API guidance](https://scryfall.com/docs/faqs/i-m-having-trouble-accessing-the-scryfall-api-or-i-m-blocked-17)
and the [Wizards of the Coast Fan Content Policy](https://company.wizards.com/en/legal/fancontentpolicy)
when deciding how to use or distribute card art.

## Run as a service

Install a Java 21 runtime and Caddy on the Linux host. Create a system user
named `hexproof-club` and copy a built directory to
`/opt/hexproof-club/releases/<release>`. Keep this tree readable by the
service account and owned by the deployment user. Point
`/opt/hexproof-club/current` at the selected release.

```sh
sudo useradd --system --user-group --shell /usr/sbin/nologin hexproof-club
sudo install -m 644 deploy/club/club.env.example /etc/hexproof-club.env
sudo install -m 644 deploy/club/hexproof-club.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now hexproof-club
curl -fsS http://127.0.0.1:57320/readyz
```

Use `systemctl stop hexproof-club` to stop and `systemctl start hexproof-club`
to start it. The service runs on loopback. Set `CLUB_HOST` to the site's DNS
name in Caddy's environment, then adopt the supplied
[`Caddyfile`](../deploy/club/Caddyfile). Keep its upstream port aligned with
`CLUB_PORT`. Point DNS at the VM and allow inbound TCP 80 and 443 in the
cloud and host firewalls for public automatic HTTPS. Keep 57320 on loopback.
Caddy proxies WebSocket upgrades over the same public HTTPS origin as the
page. Configure the public hostname and certificates before giving out links.

[Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) ·
[Oracle Cloud Free Tier](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm)

## Operate and update

- Inspect the service with `journalctl -u hexproof-club -f` and check
  `/healthz` and `/readyz` through the reverse proxy. Safe server diagnostics
  report startup or runtime failures. The JVM command inherits the Java runtime
  from `JAVA_HOME` or PATH.
- Club defaults to 10 concurrent Forge matches. For Docker Compose, set
  `CLUB_MAX_GAMES` in the shell or the project's `.env` file before running
  `docker compose up -d --build` to change the limit. Waiting rooms and
  spectators do not use additional slots. Each active match uses one JVM,
  and a BO3 keeps its slot through sideboarding. **Leave room** ends the
  match and frees its slot after the JVM exits. The default maximum Java
  heap per JVM is 512 MiB in Docker and 1536 MiB with the standalone Linux
  or portable launchers. JVM resident memory can exceed the heap cap. Measure
  Go and Java using
  `ps -C hexproof-server,java -o pid,rss,etime,comm`.
- Build the next release as a separate directory. Schedule a maintenance
  window after matches finish, switch the `current` link, restart the unit,
  and recheck readiness. Restore the previous link and restart to roll back.
- Back up the server state directory from `CLUB_STATE_DIR` while the service is
  stopped or through a consistent filesystem snapshot. It may contain private
  retained match data and diagnostics. Restore it with the service down and
  preserve ownership and permissions. Decklists are browser-local. Keep the
  original export text if you need to move a deck to another browser.
- Reconnecting to a running Go server keeps the original Forge match within the
  configured seat-hold window. Restarting the Go process or losing the JVM
  ends that live session. Readiness checks connectivity and configuration.
  A test match exercises full startup, card loading and session release.
- For a real browser regression, install Chromium, start the service on
  loopback, and run `CHROMIUM=/path/to/chromium npm --prefix apps/web run test:live`
  from the source root. The test creates disposable rooms and completes a real
  Forge duel. It also checks that an invalid Modern deck is rejected.
  To test rejection and retry from a second room, start the server with
  `CLUB_MAX_GAMES=1` and run the test with `CLUB_TEST_CAPACITY=1`.
  Run `npm --prefix apps/web run test:club` to check practice, reconnect
  after closing a tab, drag-and-drop, and a three-match Conquest series.
  Against a dedicated Club server, run `node apps/web/tests/practice-presets.mjs`
  for the five constructed practice opponents. Run
  `node apps/web/tests/mtgtop8-picker.mjs` to exercise the deck picker in a
  duel and a tournament.
  Run the same command with `CLUB_TEST_SWISS=1` for an eight-player Swiss
  round and its complete Top 8. Keep the local game cap at one for these tests.

## Browser play

- Every step has a left stop for your turn and a right stop for the opponent's
  turn. Both columns start clear. Earlier clients automatically saved 20 stops
  covering most steps on both turns. On upgrade, an exact match for that preset
  starts clear and can be restored in Priority settings. Other saved selections
  stay active. Stops preserve only priority windows Forge actually offers.
  **Hold priority** pauses automatic priority passing until it is turned off.
- Run `node apps/web/tests/declare-attackers.mjs` against a built Club client
  to check player, planeswalker and battle targeting at desktop and phone widths.
- Run the live test with `CLUB_TEST_LAYOUT=1 CLUB_TEST_MOBILE_IMAGES=1` to verify
  the two stop columns, the stack tray, and a visible card image at mobile
  width with the imported index withheld. The test server and browser need
  Scryfall access.

- Render Logs reports match startup as `Forge ready`. Read `worker` for
  worker acquisition, `create` for deck and game setup, `first_prompt`
  for the first decision, and `layout` for the initial projections.
  Successful decision processing at or above one second produces a
  `slow Forge decision` line with queue, validation, submission,
  next-prompt, and publication timings. `submit` includes Forge applying
  the action, running the game to its next input, and capturing native
  views. These are server timings. Failed actions log the stage and duration.
- If a match shows **Forge stopped**, open **View crash report** and use
  **Copy report**. The corresponding `Forge crash` line in Render Logs
  includes the report ID, failure code, and any observed exit status.
  Use Render Events to check for a service restart or memory-limit event
  at the same time. The report stays limited to shareable diagnostic data.
- The first Forge JVM stays warm after service startup. Use the Render HTTP
  health-check path `/readyz` to publish a new instance after its probe passes.
  An idle worker is used for the next match, and the hub warms its replacement
  when the old process exits. Waiting rooms can submit Ready once a worker is
  available. Between games, a BO3 owns its slot and can wait for a replacement.

- Reopening the same browser profile resumes its held seat, if the server
  still has that match. The browser stores the current room credential
  and replaces it each time the server rotates the token. Leaving the room
  clears the credential. By default the server holds a disconnected seat
  for three minutes.
- Practice is a private BO1. The human plays their own deck against the
  selected format’s practice opponent, which plays lands, casts spells and
  makes combat decisions through Forge.
- Swiss uses Forge results and the existing Swiss points and tiebreakers.
  A Swiss event with Top 8 needs eight checked-in players. The organizer
  advances the completed Swiss rounds, then starts seeded quarterfinals,
  semifinals and a final. Elimination matches are BO3 and do not affect
  the Swiss standings.
- Conquest is a two-player event. Forge validates all three registered
  decks against the selected format. Each player chooses an unlocked
  deck per BO3. The winner's selected deck locks on a confirmed Forge
  match win. The losing deck remains available. Three locked decks win
  the event. The registration lists and selection remain private.
- Events currently live in the running Go service. A service restart ends
  the active Forge matches and clears the in-memory tournament registry.
  On a single-slot host, pairing rooms may wait at the same time. Their
  Forge matches and lineup validation run one at a time.

Keep the base Forge distribution's corresponding source available when
redistributing that runtime. For a distributable modified overlay source
bundle, use `python3 third_party/forge-runtime/build-overlay.py --source-output
build/hexproof-club-forge-source.tar.gz`. The repository retains the original
licenses, third-party notices and matching build recipes.
