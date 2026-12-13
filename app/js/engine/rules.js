// Rule constants and the pure rule functions that do not need the match state.

import { strength } from './cards.js';

/** @typedef {import('./types.js').Play} Play */
/** @typedef {import('./types.js').HandReason} HandReason */

/** Points that win a match when the host does not choose. */
export const DEFAULT_TARGET = 12;

/** Match targets the host may choose from. */
export const TARGET_OPTIONS = Object.freeze([6, 9, 12]);

/** Hand values: 1, then truco, seis, nove, doze. */
export const LADDER = Object.freeze([1, 3, 6, 9, 12]);

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 7;

/** A match needs two sides: in the individual mode every player is a team of one. */
export const MIN_TEAMS = 2;

/** Cards dealt to each player, hence also the number of rounds a hand can have. */
export const HAND_SIZE = 3;

/**
 * @param {number} value a hand value
 * @returns {number | null} the value a raise would propose; null at the top of the ladder
 */
export function nextValue(value) {
  const step = LADDER.indexOf(value);
  return step >= 0 && step < LADDER.length - 1 ? LADDER[step + 1] : null;
}

/**
 * Playing order: increasing seat index, wrapping around.
 * @param {number} count number of seats
 * @param {number} start seat the order starts from
 * @returns {number[]} every seat exactly once
 */
export function seatOrder(count, start) {
  return Array.from({ length: count }, (_, step) => (start + step) % count);
}

/**
 * The round goes to the strongest counting card. Two cards of the same strength tie the round, unless they
 * belong to the same team: partners at the top take the round for their team.
 * @param {readonly Play[]} plays
 * @param {string} manilha the manilha rank of the hand
 * @param {readonly number[]} teams team of each seat
 * @returns {number | null} seat of the strongest counting card (the first of them in play order when
 *   partners share the top strength), because that player leads the next round; null when the round tied
 */
export function roundWinner(plays, manilha, teams) {
  let best = -1;
  /** @type {number | null} */
  let winner = null;
  let team = -1;
  for (const play of plays) {
    if (play.voided) continue;
    const power = strength(play.card, manilha);
    if (power > best) {
      best = power;
      winner = play.seat;
      team = teams[play.seat];
    } else if (power === best && teams[play.seat] !== team) {
      winner = null;
    }
  }
  return winner;
}

/**
 * Spec 2.1, literally, on teams. To be evaluated after every completed round and after every departure.
 * @param {readonly number[]} alive teams still in the hand
 * @param {readonly (number | null)[]} winners team that won each completed round (null = tie)
 * @returns {{ winnerTeam: number | null, reason: Exclude<HandReason, 'allRan'> } | null} null while the hand
 *   goes on
 */
export function decideHand(alive, winners) {
  if (alive.length === 1) return { winnerTeam: alive[0], reason: 'lastStanding' };

  // A round won by a team that has since left the hand counts as a round without a winner.
  const eff = winners.map((winner) => (winner !== null && alive.includes(winner) ? winner : null));
  const [first, second, third] = eff;

  for (const team of alive) {
    if (eff.filter((winner) => winner === team).length >= 2) return { winnerTeam: team, reason: 'rounds' };
  }
  if (eff.length >= 2) {
    if (first === null && second !== null) return { winnerTeam: second, reason: 'rounds' };
    if (first !== null && second === null) return { winnerTeam: first, reason: 'rounds' };
  }
  if (eff.length >= HAND_SIZE) {
    // Rounds 1 and 2 are either both won (by two different teams) or both without a winner here.
    if (first !== null && second !== null) return { winnerTeam: first, reason: 'rounds' };
    if (third !== null) return { winnerTeam: third, reason: 'rounds' };
    return { winnerTeam: null, reason: 'allTied' };
  }
  return null;
}
