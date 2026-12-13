# Truco Ímpar — teams (1x1 and 2x2) · spec addendum

Extends `docs/especificacao-tecnica.md`. Where the two disagree, this file wins.

Today the game is individual only: every player scores for themselves. This adds the two classic formats —
**1x1** (two players) and **2x2 em duplas** (four players, two pairs) — without a second rules engine: the
current individual mode becomes the special case where every player is a team of one.

Nothing below changes how an individual match plays. Any behaviour change in `'todos'` mode is a bug.

## 1. The team model

A match carries `teams: number[]`, indexed by seat, giving each seat its team id. Team ids are contiguous
from 0, every team has at least one seat, and there are at least two teams.

| Room mode  | Players | `teams`     | Pairs                |
|------------|---------|-------------|----------------------|
| `todos`    | 3 to 7  | `[0,1,2,…]` | each player alone    |
| `1x1`      | exactly 2 | `[0,1]`   | each player alone    |
| `duplas`   | exactly 4 | `[0,1,0,1]` | seats 0+2 vs 1+3   |

Seats keep alternating teams, so play order already alternates sides in `duplas`.

`1x1` is `[0,1]`, which is exactly what two players in `todos` produce today. It is a separate room mode only
so the lobby can state the format and enforce the player count; the engine sees no difference.

## 2. Engine changes (`app/js/engine/`)

### 2.1 State and creation

`createMatch(players, { dealerIndex?, targetScore?, teams? })`. `teams` defaults to `players.map((_, i) => i)`
(individual). It is rejected with a `RangeError` unless it is an array of integers, one per player, whose
distinct values are exactly `0 … k-1` for some `k >= 2`.

`state.teams` is stored and never changes during a match.

**Scores stay on `players[seat].score`**, and every member of a team always holds the same number: a team
scoring adds the value to each of its seats. This keeps the scoreboard, `raise-at-match-point` and the view's
per-player scores working untouched. `checkInvariants` must assert that teammates' scores are equal.

### 2.2 New queries

In `queries.js`: `teamOf(state, seat)`, `seatsOfTeam(state, team)`, `activeTeams(state)` (team ids with at
least one seat not `removed`, ascending), `aliveTeams(state, hand)` (team ids with at least one seat in
`hand.alive`).

### 2.3 Winning a round

`roundWinner(plays, manilha, teams)` returns the **seat** of the strongest counting card, because the player
who played it leads the next round. The tie rule becomes team-aware:

- top strength held by cards of two or more different teams → `null` (a tie, as today);
- top strength shared only by cards of the **same** team → that team wins; the seat returned is the first of
  those cards in play order.

In individual mode every tie is cross-team, so the behaviour is unchanged.

### 2.4 Winning a hand

`decideHand(aliveTeamIds, roundWinnerTeams)` takes and returns **team ids**: `roundWinnerTeams[i]` is the team
of round `i`'s winner, or `null` when that round tied. The rest of spec 2.1 is unchanged, including "a round
won by a team that has since left the hand counts as a round without a winner".

`hand.rounds[i].winner` keeps storing the winning **seat** (or `null`); the team is derived.

### 2.5 Leaving the hand

A team leaves the hand as a unit: whenever a seat leaves by running, every other alive seat of that team
leaves with it, same reason, each with its own `playerLeftHand` event. `hand.alive` therefore never holds a
partial team.

### 2.6 Raises

- Responders are the alive seats whose team differs from the caller's team **and whose team has not answered
  yet**. The first member of a team to answer binds the team; their partner stops being pending at once.
- `resolveRaise` works on teams: the teams that accepted, and the teams that ran (every alive seat of a team
  that ran leaves the hand). When no team accepts, the caller's team takes the hand at the value before the
  raise (`allRan`).
- `hand.lastRaiser` still stores a seat; `raiseOffer` refuses `raise-twice` when the seat's team is the team
  of `lastRaiser`.
- `raise-at-match-point` keeps comparing `players[seat].score` (the team score) to `targetScore - 1`.

### 2.7 Removal and the end of a match

- **A removal forfeits the whole team** when that team has more than one seat: every other seat of the team is
  marked `removed` too, each with its own `playerRemoved` event, and the team leaves the hand as in 2.5. In a
  `duplas` match this ends the match for the other team by `abandon`. (With one-seat teams nothing extra
  happens, so individual mode is unchanged.)
- The match is over when **fewer than two teams** are active, not fewer than two players. Every
  `remaining.length < MIN_PLAYERS` check becomes a check on `activeTeams(state).length < 2`, and the winner
  is the single remaining team.
- Dealer rotation keeps skipping removed seats, unchanged.

### 2.8 Results and events

Hand and match results name a **team**, so these shapes change (renamed on purpose, so every call site has to
be updated rather than silently reinterpreted):

- `HandResultState` / `HandResult`: `{ hand, winnerTeam: number | null, value, reason }` (`winner` is gone).
- `MatchResultState` / `MatchResult`: `{ winnerTeam: number, reason }`.
- `handEnded`: `{ type, hand, winnerTeam: number | null, value, reason }`.
- `matchEnded`: `{ type, winnerTeam: number, reason }`.
- `roundEnded`: gains `winnerTeam: number | null` beside the existing `winner` (the player id).
- `trucoResolved`: `accepted` and `ran` stay arrays of player ids (now whole teams); gains
  `acceptedTeams: number[]` and `ranTeams: number[]`.

### 2.9 View

`View` gains:

- `teams: string[][]` — team id → its players' ids in seat order;
- `yourTeam: number | null` — the viewer's team, `null` for spectators.

`ViewRaise` gains `callerTeam: number`. `ViewRound` gains `winnerTeam: number | null`.

## 3. Room and protocol (`app/js/net/`)

- `settings.mode: 'todos' | '1x1' | 'duplas'`, default `'todos'`, carried in `RoomInfo.settings` beside
  `targetScore`, persisted in the host snapshot and validated by the protocol.
- Seat caps per mode: `1x1` 2, `duplas` 4, `todos` 7. Joining beyond the cap makes a spectator, as today.
- `setMode(mode)`: host only, lobby only. When the new cap is smaller than the number of seated players, the
  players beyond the cap (latest in join order first) become spectators; when it is larger, spectators are
  promoted in join order, exactly as `newMatch` already does.
- Starting requires the mode's exact count: `1x1` 2, `duplas` 4, `todos` 3 to 7. The snapshot must give the UI
  enough to explain why start is blocked (how many players the mode wants).
- `swapTeams()`: host only, lobby only, `duplas` only. Rotates the last three seats (`[a,b,c,d]` →
  `[a,c,d,b]`), which cycles through the three possible pairings.
- `createMatch` is called with `teams` from the mode: `[0,1,0,1]` for `duplas`, one team per player otherwise.
- `GameClient` gains `setMode(mode)` and `swapTeams()`; both are host-only and ignored elsewhere.

## 4. Interface (`app/js/ui/`)

- **Lobby**: a mode selector (`1x1` · `2x2 duplas` · `Todos contra todos`) for the host, read-only for guests,
  beside the existing target selector. In `duplas` the roster is grouped as two pairs with a "trocar duplas"
  button for the host; the start button explains the missing or extra players.
- **Table**: partners must be recognisable at a glance (a shared mark or accent on the seat plates, and the
  partner's plate identified as "sua dupla"). Scores already read the same on both plates, which is correct.
- **Texts**: the hand result, the match end, the round tracker and the raise prompt name the team in `duplas`
  ("a dupla de Gabriel e Duda") and the player everywhere else. The home tagline "Sem dupla, sem dó." belongs
  to individual mode; in `duplas` the lobby must not contradict it.
- Everything keeps working at 360x640 with four players, and the existing modes look exactly as they do now.

## 5. Tests

Engine: same-team tie wins the round; cross-team tie still ties; hand decided by team including a team that
left; one answer binds a team and the partner stops being pending; a team runs as a unit; teammates' scores
stay equal; the match ends when a team forfeits by removal; `teams` validation; a 1x1 match behaves exactly
like today's two-player match. Add a `duplas` run to the simulation suite (4 players, `[0,1,0,1]`) asserting
invariants every step, and keep the existing individual runs green.

Net: a full `duplas` match to the end; start blocked with the wrong count; `setMode` demoting and promoting;
`swapTeams` cycling the pairings and being refused outside the lobby, outside `duplas` and from a guest.

Browser: one `duplas` match of four players through the real UI to the end screen, and one `1x1` match.
