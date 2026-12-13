// The three formats a room can be played in. Each one says how many players it seats, how many it takes to
// start, and which teams the match is created with — the engine itself only ever sees `teams`.
//
// `todos` (every player for themselves) is the format this site started with and the one being played right
// now, so its numbers are the engine's own limits: two to seven players, exactly as before. `1x1` and
// `duplas` are fixed-size formats, and a match of theirs starts only with the table full.

import { MAX_PLAYERS, MIN_PLAYERS } from '../engine/rules.js';

/** @typedef {import('./types.js').RoomMode} RoomMode */

/** The formats, in the order the lobby offers them. */
export const ROOM_MODES = Object.freeze(['1x1', 'duplas', 'todos']);

/** What a room is in until the host says otherwise. */
export const DEFAULT_MODE = /** @type {RoomMode} */ ('todos');

/**
 * @typedef {Object} ModeRule
 * @property {RoomMode} mode
 * @property {string} label the format's name, as the lobby shows it
 * @property {number} seats players the format seats; whoever joins beyond it watches, as always
 * @property {number} minPlayers fewest seated players a match of this format can start with
 * @property {number} maxPlayers most seated players it can start with (never more than `seats`)
 * @property {boolean} pairs whether the seats play two by two: the team of a seat is then `seat % 2`, so
 *   neighbours are always opponents and the pairing is the seat order itself
 */

/** @type {Readonly<Record<RoomMode, Readonly<ModeRule>>>} */
export const MODE_RULES = Object.freeze({
  '1x1': Object.freeze({ mode: '1x1', label: '1x1', seats: 2, minPlayers: 2, maxPlayers: 2, pairs: false }),
  duplas: Object.freeze({ mode: 'duplas', label: '2x2 em duplas', seats: 4, minPlayers: 4, maxPlayers: 4, pairs: true }),
  todos: Object.freeze({
    mode: 'todos',
    label: 'Todos contra todos',
    seats: MAX_PLAYERS,
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    pairs: false,
  }),
});

/**
 * @param {unknown} value
 * @returns {value is RoomMode}
 */
export function isRoomMode(value) {
  return typeof value === 'string' && Object.hasOwn(MODE_RULES, value);
}

/**
 * @param {RoomMode} mode
 * @returns {Readonly<ModeRule>} what that format seats, takes and pairs
 */
export function modeRule(mode) {
  return MODE_RULES[mode];
}

/**
 * How far the table is from a match of this format, so the lobby can say what is missing.
 * @param {RoomMode} mode
 * @param {number} seated how many players hold a seat
 * @returns {number} players still missing; 0 when the match can start; a negative number when there are more
 *   players than the format takes (the seat cap normally prevents that)
 */
export function playersMissing(mode, seated) {
  const { minPlayers, maxPlayers } = MODE_RULES[mode];
  if (seated < minPlayers) return minPlayers - seated;
  return seated > maxPlayers ? maxPlayers - seated : 0;
}

/**
 * @param {RoomMode} mode
 * @param {number} seated
 * @returns {boolean} whether a match of this format can start with that many players
 */
export function canStart(mode, seated) {
  return playersMissing(mode, seated) === 0;
}

/**
 * @param {RoomMode} mode
 * @param {number} seats how many players the match is created with
 * @returns {number[] | undefined} the team of each seat, or undefined when every player is a team of their
 *   own — which is what `createMatch` does when it is given no teams at all
 */
export function teamsForMode(mode, seats) {
  return MODE_RULES[mode].pairs ? Array.from({ length: seats }, (_, seat) => seat % 2) : undefined;
}
