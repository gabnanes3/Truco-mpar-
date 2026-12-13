// Health check for a match state. The simulation tests run it after every step and the host runs it on
// snapshots read back from storage, so it is deliberately strict and never trusts its input.

import { isCard, manilhaRank } from './cards.js';
import { activeTeams, aliveTeams } from './queries.js';
import {
  HAND_SIZE, LADDER, MAX_PLAYERS, MIN_PLAYERS, MIN_TEAMS, TARGET_OPTIONS, decideHand, nextValue, roundWinner,
} from './rules.js';

/** @typedef {import('./types.js').MatchState} MatchState */
/** @typedef {import('./types.js').HandState} HandState */
/** @typedef {import('./types.js').RaiseState} RaiseState */
/** @typedef {import('./types.js').OpenRound} OpenRound */

const DECK_SIZE = 40;
const STATE_KEYS = ['targetScore', 'players', 'teams', 'phase', 'dealer', 'handNumber', 'hand', 'lastHand', 'result'];
const PLAYER_KEYS = ['id', 'name', 'score', 'removed'];
const HAND_KEYS = [
  'number', 'vira', 'manilha', 'value', 'lastRaiser', 'dealtIn', 'alive', 'cards', 'rounds', 'current', 'turn',
  'raise', 'discards', 'stock',
];
const PHASES = ['deal', 'play', 'truco', 'over'];
const HAND_REASONS = ['rounds', 'allRan', 'lastStanding', 'allTied'];
const MATCH_REASONS = ['score', 'abandon'];

/**
 * @param {unknown} state anything; a value that is not a match state is reported, not thrown
 * @returns {string[]} human-readable violations; empty when the state is healthy
 */
export function checkInvariants(state) {
  try {
    const malformed = shapeProblems(state);
    if (malformed.length > 0) return malformed;
    return ruleProblems(/** @type {MatchState} */ (state));
  } catch (error) {
    return [`state: could not be checked (${String(error)})`];
  }
}

// ---------------------------------------------------------------------------------------------- shape
// First pass: plain JSON of exactly the documented shape, with every seat in range and every card a real
// card. The second pass relies on this to index freely.

/**
 * @param {unknown} value
 * @param {readonly string[]} keys
 * @returns {Record<string, unknown> | null} the value when it is a plain object with exactly these keys
 */
function record(value, keys) {
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const own = Object.keys(value);
  if (own.length !== keys.length || !keys.every((key) => own.includes(key))) return null;
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isCount(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * @param {unknown} value
 * @param {number} seats
 * @returns {value is number}
 */
function isSeat(value, seats) {
  return isCount(value) && value < seats;
}

/**
 * @param {unknown} value
 * @param {number} seats
 * @returns {boolean}
 */
function isSeatOrNull(value, seats) {
  return value === null || isSeat(value, seats);
}

/**
 * @param {unknown} value
 * @param {number} seats
 * @returns {boolean}
 */
function isSeatList(value, seats) {
  return Array.isArray(value) && value.every((seat) => isSeat(seat, seats));
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isCardList(value) {
  return Array.isArray(value) && value.every(isCard);
}

/**
 * @param {unknown} value
 * @param {readonly string[]} options
 * @returns {boolean}
 */
function isOneOf(value, options) {
  return typeof value === 'string' && options.includes(value);
}

/**
 * @param {unknown} value
 * @param {number} seats
 * @returns {boolean}
 */
function isPlayList(value, seats) {
  return Array.isArray(value) && value.every((item) => {
    const play = record(item, ['seat', 'card', 'voided']);
    return play !== null && isSeat(play.seat, seats) && isCard(play.card) && typeof play.voided === 'boolean';
  });
}

/**
 * @param {unknown} state
 * @returns {string[]}
 */
function shapeProblems(state) {
  const top = record(state, STATE_KEYS);
  if (top === null) return [`state: expected a plain object with exactly the keys ${STATE_KEYS.join(', ')}`];
  const { players } = top;
  const playersOk = Array.isArray(players) && players.every((item) => {
    const player = record(item, PLAYER_KEYS);
    return player !== null && typeof player.id === 'string' && typeof player.name === 'string'
      && isCount(player.score) && typeof player.removed === 'boolean';
  });
  if (!Array.isArray(players) || !playersOk) return ['players: expected a list of { id, name, score, removed }'];
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    return [`players: a match has ${MIN_PLAYERS} to ${MAX_PLAYERS} seats`];
  }
  const seats = players.length;
  // Checked before anything else about the teams: the rest of this module indexes `teams` by seat freely.
  if (!isTeamList(top.teams, seats)) {
    return [`teams: expected one team id per seat, the ids being exactly 0 to k-1 for at least ${MIN_TEAMS} teams`];
  }

  /** @type {string[]} */
  const problems = [];
  if (typeof top.targetScore !== 'number' || !TARGET_OPTIONS.includes(top.targetScore)) {
    return [`targetScore: expected one of ${TARGET_OPTIONS.join(', ')}`];
  }
  if (!isOneOf(top.phase, PHASES)) problems.push('phase: unknown phase');
  if (!isSeat(top.dealer, seats)) problems.push('dealer: expected a seat');
  if (!isCount(top.handNumber)) problems.push('handNumber: expected a non-negative integer');
  if (top.hand !== null) problems.push(...handShapeProblems(top.hand, seats));

  const teamCount = new Set(top.teams).size;
  const lastHand = top.lastHand === null ? null : record(top.lastHand, ['hand', 'winnerTeam', 'value', 'reason']);
  if (top.lastHand !== null && (lastHand === null || !isCount(lastHand.hand)
    || !isSeatOrNull(lastHand.winnerTeam, teamCount)
    || !isCount(lastHand.value) || !isOneOf(lastHand.reason, HAND_REASONS))) {
    problems.push('lastHand: expected null or { hand, winnerTeam, value, reason }');
  }
  const result = top.result === null ? null : record(top.result, ['winnerTeam', 'reason']);
  if (top.result !== null && (result === null || !isSeat(result.winnerTeam, teamCount) || !isOneOf(result.reason, MATCH_REASONS))) {
    problems.push('result: expected null or { winnerTeam, reason }');
  }
  return problems;
}

/**
 * @param {unknown} teams
 * @param {number} seats
 * @returns {teams is number[]} whether it gives each seat a team, ids exactly 0 … k-1 for at least two teams
 */
function isTeamList(teams, seats) {
  if (!Array.isArray(teams) || teams.length !== seats) return false;
  const distinct = new Set(teams).size;
  return distinct >= MIN_TEAMS && teams.every((team) => isSeat(team, distinct));
}

/**
 * @param {unknown} value
 * @param {number} seats
 * @returns {string[]}
 */
function handShapeProblems(value, seats) {
  const hand = record(value, HAND_KEYS);
  if (hand === null) return [`hand: expected null or a plain object with exactly the keys ${HAND_KEYS.join(', ')}`];

  /** @type {string[]} */
  const problems = [];
  if (!isCount(hand.number)) problems.push('hand.number: expected a non-negative integer');
  if (!isCard(hand.vira)) problems.push('hand.vira: expected a card');
  if (typeof hand.manilha !== 'string') problems.push('hand.manilha: expected a rank');
  if (typeof hand.value !== 'number') problems.push('hand.value: expected a number');
  if (!isSeatOrNull(hand.lastRaiser, seats)) problems.push('hand.lastRaiser: expected a seat or null');
  if (!isSeatList(hand.dealtIn, seats)) problems.push('hand.dealtIn: expected a list of seats');
  if (!isSeatList(hand.alive, seats)) problems.push('hand.alive: expected a list of seats');
  if (!Array.isArray(hand.cards) || hand.cards.length !== seats || !hand.cards.every(isCardList)) {
    problems.push('hand.cards: expected one list of cards per seat');
  }
  const roundsOk = Array.isArray(hand.rounds) && hand.rounds.every((item) => {
    const round = record(item, ['leader', 'plays', 'winner']);
    return round !== null && isSeat(round.leader, seats) && isPlayList(round.plays, seats)
      && isSeatOrNull(round.winner, seats);
  });
  if (!roundsOk) problems.push('hand.rounds: expected a list of { leader, plays, winner }');
  const current = hand.current === null ? null : record(hand.current, ['leader', 'plays']);
  if (hand.current !== null && (current === null || !isSeat(current.leader, seats) || !isPlayList(current.plays, seats))) {
    problems.push('hand.current: expected null or { leader, plays }');
  }
  if (!isSeatOrNull(hand.turn, seats)) problems.push('hand.turn: expected a seat or null');
  const raise = hand.raise === null ? null : record(hand.raise, ['caller', 'value', 'answers']);
  const answersOk = raise !== null && Array.isArray(raise.answers) && raise.answers.every((item) => {
    const answer = record(item, ['seat', 'accept']);
    return answer !== null && isSeat(answer.seat, seats) && typeof answer.accept === 'boolean';
  });
  if (hand.raise !== null && (raise === null || !isSeat(raise.caller, seats) || typeof raise.value !== 'number' || !answersOk)) {
    problems.push('hand.raise: expected null or { caller, value, answers }');
  }
  if (!isCardList(hand.discards)) problems.push('hand.discards: expected a list of cards');
  if (!isCardList(hand.stock)) problems.push('hand.stock: expected a list of cards');
  return problems;
}

// ---------------------------------------------------------------------------------------------- rules

/**
 * @param {MatchState} state
 * @returns {string[]}
 */
function ruleProblems(state) {
  const problems = matchProblems(state);
  const { hand, phase } = state;
  if (hand === null) return problems;
  problems.push(...handProblems(state, hand));
  if (phase === 'play' || phase === 'truco') problems.push(...liveHandProblems(state, hand));
  else problems.push(...finishedHandProblems(state, hand));
  return problems;
}

/**
 * Players, scores, phase, results and the hand counter.
 * @param {MatchState} state
 * @returns {string[]}
 */
function matchProblems(state) {
  /** @type {string[]} */
  const problems = [];
  const { players, phase, hand, lastHand, result, targetScore } = state;
  // The highest reachable score: one point short of the target, then a hand at the top of the ladder.
  const maxScore = targetScore - 1 + LADDER[LADDER.length - 1];
  const active = activeTeams(state);
  const playing = phase === 'play' || phase === 'truco';

  if (players.some((player) => player.id === '') || new Set(players.map((player) => player.id)).size !== players.length) {
    problems.push('players: ids must be non-empty and distinct');
  }
  if (players.some((player) => player.score > maxScore)) problems.push(`players: no score can exceed ${maxScore}`);
  // Scores live on the seats but belong to the team, and a team is forfeited as a whole (2.7).
  players.forEach((player, seat) => {
    const first = players[state.teams.indexOf(state.teams[seat])];
    if (player.score !== first.score) problems.push(`players[${seat}]: every player of a team holds the team score`);
    if (player.removed !== first.removed) problems.push(`players[${seat}]: a team is removed as a whole`);
  });

  if ((phase === 'over') !== (result !== null)) {
    problems.push('result: must be set exactly when the match is over');
  } else if (result === null) {
    if (active.length < MIN_TEAMS) problems.push('teams: a running match needs two teams that were not removed');
    if (players.some((player) => player.score >= targetScore)) {
      problems.push('players: a running match cannot have a score at the target');
    }
  } else if (result.reason === 'abandon') {
    if (active.length !== 1 || active[0] !== result.winnerTeam) {
      problems.push('result: an abandoned match is won by the only team left');
    }
  } else {
    if (active.length < MIN_TEAMS) problems.push('result: with a single team left the reason must be abandon');
    if (players.some((player, seat) => (player.score >= targetScore) !== (state.teams[seat] === result.winnerTeam))) {
      problems.push('result: the winner, and nobody else, must have reached the target score');
    }
    if (lastHand === null || lastHand.winnerTeam !== result.winnerTeam) {
      problems.push('result: a match won by score ends with a hand won by the match winner');
    }
  }

  if (phase === 'deal' && players[state.dealer].removed) problems.push('dealer: a removed player cannot deal');
  if (hand === null ? state.handNumber !== 0 || playing : hand.number !== state.handNumber) {
    problems.push('hand: must be the hand counted by handNumber, and present while playing');
  }

  const finishedHands = playing ? state.handNumber - 1 : state.handNumber;
  if (finishedHands <= 0 ? lastHand !== null : lastHand === null || lastHand.hand !== finishedHands) {
    problems.push('lastHand: must describe the most recently finished hand');
  }
  if (lastHand !== null) {
    const scored = lastHand.winnerTeam !== null;
    const valueOk = scored ? LADDER.includes(lastHand.value) : lastHand.value === 0;
    if (scored === (lastHand.reason === 'allTied') || !valueOk) {
      problems.push('lastHand: winner, value and reason disagree');
    }
  }
  return problems;
}

/**
 * What holds for any hand, in progress or finished: seating, rounds and the 40 cards.
 * @param {MatchState} state
 * @param {HandState} hand
 * @returns {string[]}
 */
function handProblems(state, hand) {
  /** @type {string[]} */
  const problems = [];
  const seats = state.players.length;
  const { dealtIn, alive, rounds, current } = hand;
  /**
   * Whether `list` follows the playing order that starts at `start`, without repeats.
   * @param {readonly number[]} list
   * @param {number} start
   */
  const inPlayingOrder = (list, start) => list.every((seat, index) => index === 0
    || (list[index - 1] - start + seats) % seats < (seat - start + seats) % seats);

  if (hand.manilha !== manilhaRank(hand.vira)) problems.push('hand.manilha: must follow the vira');
  if (!LADDER.includes(hand.value)) problems.push('hand.value: must be a step of the ladder');
  if ((hand.lastRaiser === null) !== (hand.value === LADDER[0])) {
    problems.push('hand.lastRaiser: must be set exactly when the hand was raised');
  }
  if (hand.lastRaiser !== null && !dealtIn.includes(hand.lastRaiser)) {
    problems.push('hand.lastRaiser: must have been dealt in');
  }
  if (dealtIn.length < MIN_PLAYERS || !inPlayingOrder(dealtIn, dealtIn[0])) {
    problems.push('hand.dealtIn: expected at least 2 distinct seats in playing order');
    return problems;
  }
  if (!alive.every((seat) => dealtIn.includes(seat)) || !inPlayingOrder(alive, dealtIn[0])) {
    problems.push('hand.alive: expected dealt-in seats, in deal order, without repeats');
  }
  if (rounds.length > HAND_SIZE || (current !== null && rounds.length >= HAND_SIZE)) {
    problems.push(`hand.rounds: a hand has at most ${HAND_SIZE} rounds`);
  }

  // Walk the rounds in order. `eligible` are the seats that were in the hand when the round started (those
  // with a counting card in the previous round) and `leader` is who had to open it.
  let eligible = dealtIn;
  let leader = dealtIn[0];
  /**
   * @param {string} label
   * @param {OpenRound} round
   */
  const checkRound = (label, round) => {
    if (round.leader !== leader) problems.push(`${label}.leader: expected seat ${leader}`);
    const played = round.plays.map((play) => play.seat);
    if (!played.every((seat) => eligible.includes(seat)) || !inPlayingOrder(played, round.leader)) {
      problems.push(`${label}.plays: expected one card per player in the hand, in playing order`);
    }
  };
  rounds.forEach((round, index) => {
    const label = `hand.rounds[${index}]`;
    checkRound(label, round);
    const counting = round.plays.filter((play) => !play.voided).map((play) => play.seat);
    if (counting.length < MIN_PLAYERS) problems.push(`${label}.plays: a closed round has at least 2 counting cards`);
    if (!alive.every((seat) => counting.includes(seat))) {
      problems.push(`${label}.plays: everyone still in the hand must have a counting card`);
    }
    if (round.winner !== roundWinner(round.plays, hand.manilha, state.teams)) {
      problems.push(`${label}.winner: does not match the cards played`);
    }
    eligible = counting;
    // Counting plays are in playing order from the old leader, so the first one is who leads after a tie.
    leader = round.winner ?? counting[0];
  });
  if (current !== null) {
    checkRound('hand.current', current);
    if (current.plays.some((play) => play.voided === alive.includes(play.seat))) {
      problems.push('hand.current.plays: a card is voided exactly when its player left the hand');
    }
  }

  hand.cards.forEach((held, seat) => {
    const playedNow = current !== null && current.plays.some((play) => play.seat === seat);
    const expected = alive.includes(seat) ? HAND_SIZE - rounds.length - (playedNow ? 1 : 0) : 0;
    if (held.length !== expected) problems.push(`hand.cards[${seat}]: expected ${expected} cards, found ${held.length}`);
  });
  const table = [...rounds, ...(current === null ? [] : [current])].flatMap((round) => round.plays);
  const everyCard = [hand.vira, ...hand.cards.flat(), ...table.map((play) => play.card), ...hand.discards, ...hand.stock];
  if (everyCard.length !== DECK_SIZE || new Set(everyCard).size !== DECK_SIZE) {
    problems.push('hand: each of the 40 cards must be in exactly one place (vira, hands, table, discards, stock)');
  }
  if (hand.stock.length !== DECK_SIZE - 1 - HAND_SIZE * dealtIn.length) {
    problems.push('hand.stock: must hold every card that was not dealt');
  }
  return problems;
}

/**
 * What holds while the hand is being played (phases 'play' and 'truco').
 * @param {MatchState} state
 * @param {HandState} hand
 * @returns {string[]}
 */
function liveHandProblems(state, hand) {
  /** @type {string[]} */
  const problems = [];
  const seats = state.players.length;
  const { dealtIn, alive, current, raise } = hand;
  const winners = winnerTeams(state, hand);

  if (aliveTeams(state, hand).length < MIN_TEAMS) problems.push('hand.alive: a hand in progress has at least two teams');
  if (alive.some((seat) => state.players[seat].removed)) problems.push('hand.alive: removed players cannot be in the hand');
  if (dealtIn[dealtIn.length - 1] !== state.dealer) problems.push('dealer: must be the last seat dealt in');

  if (current === null) {
    problems.push('hand.current: a hand in progress has a round in progress');
  } else {
    const waiting = alive
      .filter((seat) => !current.plays.some((play) => play.seat === seat))
      .sort((a, b) => (a - current.leader + seats) % seats - (b - current.leader + seats) % seats);
    if (waiting.length === 0) problems.push('hand.current: everyone played but the round was not closed');
    else if (hand.turn !== waiting[0]) problems.push(`hand.turn: expected seat ${waiting[0]}`);
  }

  if (state.phase === 'play') {
    if (raise !== null) problems.push('hand.raise: a raise can only be pending in the truco phase');
    if (decideHand(aliveTeams(state, hand), winners) !== null) problems.push('hand: already decided but still being played');
  } else if (raise === null) {
    problems.push('hand.raise: the truco phase needs a pending raise');
  } else {
    problems.push(...raiseProblems(state, hand, raise));
  }
  return problems;
}

/**
 * @param {MatchState} state
 * @param {HandState} hand
 * @param {RaiseState} raise
 * @returns {string[]}
 */
function raiseProblems(state, hand, raise) {
  /** @type {string[]} */
  const problems = [];
  const { alive, dealtIn } = hand;
  const { teams } = state;
  const answered = raise.answers.map((answer) => answer.seat);
  const callerTeam = teams[raise.caller];
  // Responders removed from the match while the raise is pending: out of the hand, counted as runners. Their
  // team can hold one answer per seat; the teams still in the hand answer exactly once (2.6).
  const departed = raise.answers.filter((answer) => !alive.includes(answer.seat));
  const standing = answered.filter((seat) => alive.includes(seat));
  const settled = new Set(answered.map((seat) => teams[seat]));

  if (raise.caller !== hand.turn) problems.push('hand.raise.caller: must be the player whose turn it is');
  if (raise.value !== nextValue(hand.value)) problems.push('hand.raise.value: must be the next step of the ladder');
  if (hand.lastRaiser !== null && teams[hand.lastRaiser] === callerTeam) {
    problems.push('hand.raise.caller: nobody raises twice in a row');
  }
  if (state.players[raise.caller].score === state.targetScore - 1) {
    problems.push('hand.raise.caller: nobody raises one point short of the target');
  }
  if (new Set(answered).size !== answered.length || answered.some((seat) => teams[seat] === callerTeam)
    || !answered.every((seat) => dealtIn.includes(seat))
    || new Set(standing.map((seat) => teams[seat])).size !== standing.length) {
    problems.push('hand.raise.answers: expected at most one answer per responder');
  }
  if (departed.some((answer) => answer.accept || !state.players[answer.seat].removed)) {
    problems.push('hand.raise.answers: only removed players answer from outside the hand, and they run');
  }
  if (alive.every((seat) => teams[seat] === callerTeam || settled.has(teams[seat]))) {
    problems.push('hand.raise: every answer is in but the raise was not resolved');
  }
  const teamsAtCall = [...new Set([...aliveTeams(state, hand), ...departed.map((answer) => teams[answer.seat])])];
  if (decideHand(teamsAtCall, winnerTeams(state, hand)) !== null) {
    problems.push('hand: was already decided when the raise was called');
  }
  return problems;
}

/**
 * @param {MatchState} state
 * @param {HandState} hand
 * @returns {(number | null)[]} the team that won each completed round, null for a round that tied
 */
function winnerTeams(state, hand) {
  return hand.rounds.map((round) => (round.winner === null ? null : state.teams[round.winner]));
}

/**
 * What holds for the hand kept on display between hands and after the match.
 * @param {MatchState} state
 * @param {HandState} hand
 * @returns {string[]}
 */
function finishedHandProblems(state, hand) {
  /** @type {string[]} */
  const problems = [];
  const { lastHand } = state;
  if (hand.turn !== null || hand.raise !== null) problems.push('hand: a finished hand has no turn and no pending raise');
  // A missing or mismatched lastHand was already reported by the match checks.
  if (lastHand === null || lastHand.hand !== hand.number) return problems;

  if (lastHand.winnerTeam !== null && lastHand.value !== hand.value) {
    problems.push('lastHand.value: must be the value the hand ended with');
  }
  const verdict = decideHand(aliveTeams(state, hand), winnerTeams(state, hand));
  const expectedReason = lastHand.reason === 'allRan' ? 'lastStanding' : lastHand.reason;
  if (verdict === null || verdict.winnerTeam !== lastHand.winnerTeam || verdict.reason !== expectedReason) {
    problems.push('lastHand: does not match how the hand ended');
  }
  return problems;
}
