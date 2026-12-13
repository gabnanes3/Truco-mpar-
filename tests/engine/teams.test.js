// Teams: the match is played by teams and the individual mode is the case where every player is a team of
// one (spec addendum, sections 2 and 5). Every hand here uses the vira 7o, so Q is the manilha and the order
// is 4 5 6 7 J K A 2 3 < Qo Qe Qc Qp.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fullDeck } from '../../app/js/engine/cards.js';
import { apply, canRaise, checkInvariants, createMatch, defaultAction, pendingPlayers } from '../../app/js/engine/game.js';
import { activeTeams, aliveTeams, seatsOfTeam, teamOf } from '../../app/js/engine/queries.js';
import { Table, prng, shuffledDeck } from './helpers.js';

/** @typedef {import('../../app/js/engine/types.js').PlayerInfo} PlayerInfo */

/** Four players in two pairs: a and c against b and d, which is the `duplas` mode. */
const DUPLAS = [0, 1, 0, 1];
/** Six players in three pairs: a and d, b and e, c and f. */
const TRIOS = [0, 1, 2, 0, 1, 2];

/** a and c hold the two strongest cards of the first round, b and d take the two others. */
const PAIRED = { a: '3o 4c 4p', b: '4o 5c 5p', c: '3e 6c 6p', d: '5o 7c 7p' };
/** Six hands where a is the strongest of the first round and the highest copas decide the second. */
const SIX = {
  a: '3o 4c 4p', b: '4o 5c 5p', c: '5o 6c 6p', d: '6o Jc Jp', e: 'Ao Kc Kp', f: '2o Ac Ap',
};

/**
 * @param {number} count
 * @returns {PlayerInfo[]}
 */
function somePlayers(count) {
  return Array.from({ length: count }, (_, seat) => ({ id: `p${seat}`, name: `Jogador ${seat + 1}` }));
}

describe('createMatch with teams', () => {
  it('gives every player a team of their own by default', () => {
    assert.deepEqual(createMatch(somePlayers(2)).teams, [0, 1]);
    assert.deepEqual(createMatch(somePlayers(5)).teams, [0, 1, 2, 3, 4]);
    assert.deepEqual(createMatch(somePlayers(7), { targetScore: 6 }).teams, [0, 1, 2, 3, 4, 5, 6]);
  });

  it('takes the teams from the options and keeps no reference to them', () => {
    const teams = [0, 1, 0, 1];
    const state = createMatch(somePlayers(4), { teams });
    assert.deepEqual(state.teams, [0, 1, 0, 1]);
    teams[0] = 1;
    assert.deepEqual(state.teams, [0, 1, 0, 1]);
    assert.deepEqual(checkInvariants(state), []);
  });

  it('accepts any grouping whose ids are 0 to k-1', () => {
    for (const teams of [[0, 1], [1, 0], [0, 1, 0, 1], [0, 0, 1], [0, 1, 1], [2, 1, 0], [0, 1, 2, 0, 1, 2]]) {
      const state = createMatch(somePlayers(teams.length), { teams });
      assert.deepEqual(state.teams, teams);
      assert.deepEqual(checkInvariants(state), [], JSON.stringify(teams));
    }
  });

  it('refuses teams that are not one id per player, numbered from 0, for at least two teams', () => {
    const bad = [
      [0, 0], [0, 0, 0], [0], [0, 1, 2], [0, 1, 2, 3, 4], [0, 2], [1, 2], [0, 1, 3], [0, -1], [0, 1.5],
      [0, NaN], ['0', '1'], [0, '1'], [0, null], [0, undefined], [], 'ab', 4, {}, { 0: 0, 1: 1 },
    ];
    for (const teams of bad) {
      assert.throws(() => createMatch(somePlayers(2), { teams: /** @type {any} */ (teams) }), RangeError, JSON.stringify(teams));
    }
    // The length is checked against the players, not against some fixed size.
    assert.throws(() => createMatch(somePlayers(4), { teams: [0, 1] }), RangeError);
    assert.throws(() => createMatch(somePlayers(4), { teams: [0, 1, 0, 1, 0] }), RangeError);
    // Like every other option, a missing one falls back to the default.
    assert.deepEqual(createMatch(somePlayers(3), { teams: undefined }).teams, [0, 1, 2]);
    assert.deepEqual(createMatch(somePlayers(3), { teams: /** @type {any} */ (null) }).teams, [0, 1, 2]);
  });

  it('never changes the teams during a match', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    for (let hand = 0; hand < 4; hand += 1) {
      table.quickHand();
      assert.deepEqual(table.state.teams, DUPLAS);
    }
    table.remove('a');
    assert.deepEqual(table.state.teams, DUPLAS);
  });
});

describe('the team queries', () => {
  it('answer who plays with whom and who is still in', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    const { state } = table;
    assert.deepEqual([0, 1, 2, 3].map((seat) => teamOf(state, seat)), [0, 1, 0, 1]);
    assert.deepEqual(seatsOfTeam(state, 0), [0, 2]);
    assert.deepEqual(seatsOfTeam(state, 1), [1, 3]);
    assert.deepEqual(activeTeams(state), [0, 1]);

    table.deal(PAIRED);
    assert.deepEqual(aliveTeams(table.state, table.rawHand), [0, 1]);
    table.truco('a');
    table.run('b');
    // The pair of b ran: both of its seats are out of the hand, but both are still in the match.
    assert.deepEqual(aliveTeams(table.state, table.rawHand), [0]);
    assert.deepEqual(activeTeams(table.state), [0, 1]);
    table.remove('b');
    assert.deepEqual(activeTeams(table.state), [0]);
  });

  it('see one team per player in the individual mode', () => {
    const table = new Table(['a', 'b', 'c']);
    assert.deepEqual([0, 1, 2].map((seat) => teamOf(table.state, seat)), [0, 1, 2]);
    assert.deepEqual(seatsOfTeam(table.state, 1), [1]);
    assert.deepEqual(activeTeams(table.state), [0, 1, 2]);
    table.remove('b');
    assert.deepEqual(activeTeams(table.state), [0, 2]);
  });
});

describe('a round in duplas', () => {
  it('goes to the pair when both partners share the top strength, led by the first of them', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    table.deal(PAIRED);
    table.plays('a 3o', 'b 4o', 'c 3e');
    assert.deepEqual(table.play('d', '5o'), [
      { type: 'cardPlayed', playerId: 'd', card: '5o', round: 0 },
      { type: 'roundEnded', round: 0, winner: 'a', winnerTeam: 0 },
    ]);
    assert.deepEqual(table.hand().rounds[0].winner, 'a', 'the first of the two 3s in play order');
    assert.deepEqual(table.hand().rounds[0].winnerTeam, 0);
    assert.equal(table.hand().leader, 'a', 'and that player leads the next round');
    assert.equal(table.hand().turn, 'a');

    // One round each: the hand goes on and the third round decides it for the pair that took two.
    table.plays('a 4c', 'b 5c', 'c 6c', 'd 7c');
    assert.equal(table.event('roundEnded').winnerTeam, 1);
    assert.equal(table.state.phase, 'play');
    table.plays('d 7p', 'a 4p', 'b 5p', 'c 6p');
    assert.deepEqual(table.event('handEnded'), { type: 'handEnded', hand: 1, winnerTeam: 1, value: 1, reason: 'rounds' });
    assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => table.score(id)), [0, 1, 0, 1]);
  });

  it('still ties when the top strength is shared by two teams', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    table.deal({ a: '3o 4c 4p', b: '3e 5c 5p', c: '6c 6p 6e', d: '7c 7p 7e' });
    table.plays('a 3o', 'b 3e', 'c 6c', 'd 7c');
    assert.deepEqual(table.event('roundEnded'), { type: 'roundEnded', round: 0, winner: null, winnerTeam: null });
    assert.equal(table.hand().leader, 'a', 'after a tie the leader of the tied round leads again');
    table.plays('a 4c', 'b 5c', 'c 6p', 'd 7p');
    // First round tied, second taken by the pair of b: rule 3 of 2.1, now on teams.
    assert.deepEqual(table.event('handEnded'), { type: 'handEnded', hand: 1, winnerTeam: 1, value: 1, reason: 'rounds' });
    assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => table.score(id)), [0, 1, 0, 1]);
  });
});

describe('answering a raise as a team', () => {
  it('is for one member of each other team, and the partner stops being pending at once', () => {
    const table = new Table(['a', 'b', 'c', 'd', 'e', 'f'], { teams: TRIOS });
    table.deal(SIX);
    table.plays('a 3o', 'b 4o', 'c 5o', 'd 6o', 'e Ao', 'f 2o');
    assert.equal(table.event('roundEnded').winnerTeam, 0);
    table.play('a', '4c');

    assert.deepEqual(table.truco('b'), [{ type: 'trucoCalled', playerId: 'b', value: 3 }]);
    assert.deepEqual(pendingPlayers(table.state), ['a', 'c', 'd', 'f'], 'everyone but the pair that called');
    table.fail({ type: 'respond', playerId: 'b', accept: true }, 'own-raise');
    // The caller's partner never answers either: it is their own team's raise.
    table.fail({ type: 'respond', playerId: 'e', accept: false }, 'own-raise');

    table.run('a');
    assert.deepEqual(pendingPlayers(table.state), ['c', 'f'], 'the partner of a is settled too');
    table.fail({ type: 'respond', playerId: 'd', accept: true }, 'already-answered');
    table.fail({ type: 'respond', playerId: 'd', accept: false }, 'already-answered');
    table.fail({ type: 'respond', playerId: 'a', accept: true }, 'already-answered');
    assert.deepEqual(table.hand().raise?.waiting, ['c', 'f']);
    assert.deepEqual(table.hand().raise?.answered, ['a', 'd'], 'a answered for the pair, so d is answered too');
    assert.equal(table.hand('d').raise?.mustAnswer, false);
    assert.equal(table.hand('d').raise?.myAnswer, null, 'what the partner answered stays secret');
    assert.equal(table.hand('a').raise?.myAnswer, false);
    assert.equal(table.state.phase, 'truco');

    // The last team to answer closes the raise: two teams accepted it, one ran.
    assert.deepEqual(table.do({ type: 'respond', playerId: 'c', accept: true }), [
      { type: 'trucoAnswered', playerId: 'c' },
      {
        type: 'trucoResolved',
        caller: 'b',
        accepted: ['c', 'f'],
        ran: ['a', 'd'],
        acceptedTeams: [2],
        ranTeams: [0],
        value: 3,
      },
      { type: 'playerLeftHand', playerId: 'a', reason: 'ran' },
      { type: 'playerLeftHand', playerId: 'd', reason: 'ran' },
    ]);
    assert.deepEqual(table.hand().alive, ['b', 'c', 'e', 'f']);
    assert.deepEqual(table.hand().ran, ['a', 'd']);
    assert.equal(table.hand().value, 3);
    assert.equal(table.hand().turn, 'b', 'the caller still has to play');
  });

  it('cannot raise again while the last accepted raise is the own team\'s', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    table.deal(PAIRED);
    table.truco('a');
    table.accept('b');
    assert.equal(table.hand().lastRaiser, 'a');
    assert.equal(table.hand().value, 3);
    table.fail({ type: 'truco', playerId: 'a' }, 'raise-twice');
    table.play('a', '3o');

    assert.equal(canRaise(table.state, 'b'), true, 'the other pair may raise');
    table.play('b', '4o');
    // c is a's partner: the pair already holds the last raise.
    assert.equal(canRaise(table.state, 'c'), false);
    assert.equal(table.hand('c').canRaise, false);
    table.fail({ type: 'truco', playerId: 'c' }, 'raise-twice');
    table.play('c', '3e');
    assert.equal(canRaise(table.state, 'd'), true);
    assert.deepEqual(table.truco('d'), [{ type: 'trucoCalled', playerId: 'd', value: 6 }]);
    table.accept('a');
    assert.equal(table.hand().lastRaiser, 'd');
    assert.equal(table.hand().value, 6);
    table.play('d', '7c');
    assert.equal(table.event('roundEnded').winnerTeam, 0);
    assert.equal(canRaise(table.state, 'a'), true, 'the other pair raised, so the pair of a is free again');
  });

  it('keeps the match-point rule on the team score', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS, targetScore: 6 });
    table.setScores({ a: 5, b: 4 });
    assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => table.score(id)), [5, 4, 5, 4]);
    table.deal(PAIRED);
    table.fail({ type: 'truco', playerId: 'a' }, 'raise-at-match-point');
    table.play('a', '3o');
    assert.equal(canRaise(table.state, 'b'), true);
    table.truco('b');
    table.accept('a');
    assert.equal(table.hand().value, 3);
    table.play('b', '4o');
    // c holds the same score as a: the pair is at match point, so neither of them may raise.
    table.fail({ type: 'truco', playerId: 'c' }, 'raise-at-match-point');
  });
});

describe('a team that runs', () => {
  it('leaves the hand in one action, with both cards of the unfinished round voided', () => {
    const table = new Table(['a', 'b', 'c', 'd', 'e', 'f'], { teams: TRIOS });
    table.deal(SIX);
    table.plays('a 3o', 'b 4o', 'c 5o', 'd 6o', 'e Ao', 'f 2o');
    table.plays('a 4c', 'b 5c', 'c 6c', 'd Jc');
    table.truco('e');
    table.run('d');
    assert.deepEqual(pendingPlayers(table.state), ['c', 'f']);
    const events = table.do({ type: 'respond', playerId: 'f', accept: true });

    assert.deepEqual(events.map((event) => event.type),
      ['trucoAnswered', 'trucoResolved', 'playerLeftHand', 'playerLeftHand']);
    assert.deepEqual(table.events.filter((event) => event.type === 'playerLeftHand'), [
      { type: 'playerLeftHand', playerId: 'a', reason: 'ran' },
      { type: 'playerLeftHand', playerId: 'd', reason: 'ran' },
    ]);
    assert.deepEqual(table.hand().plays, [
      { playerId: 'a', card: '4c', voided: true },
      { playerId: 'b', card: '5c', voided: false },
      { playerId: 'c', card: '6c', voided: false },
      { playerId: 'd', card: 'Jc', voided: true },
    ]);
    assert.deepEqual(table.hand().alive, ['b', 'c', 'e', 'f']);
    assert.deepEqual(table.hand().cardCounts, [0, 1, 1, 0, 2, 2]);
    assert.deepEqual([...table.rawHand.discards].sort(), ['4p', 'Jp']);
    assert.equal(table.hand().turn, 'e', 'the caller plays on, the seats of the pair that ran are skipped');

    // The round is settled among the cards that still count, Jc included no longer.
    table.plays('e Kc', 'f Ac');
    assert.deepEqual(table.event('roundEnded'), { type: 'roundEnded', round: 1, winner: 'f', winnerTeam: 2 });
  });

  it('makes the round it had won count as a round without a winner, so the hand is judged again', () => {
    const table = new Table(['a', 'b', 'c', 'd', 'e', 'f'], { teams: TRIOS });
    table.deal(SIX);
    table.plays('a 3o', 'b 4o', 'c 5o', 'd 6o', 'e Ao', 'f 2o');
    assert.equal(table.event('roundEnded').winnerTeam, 0, 'the pair of a took the first round');
    table.play('a', '4c');
    table.truco('b');
    table.run('a');
    table.accept('c');

    // The pair that won the first round is gone: for the two pairs left it is as if that round had tied.
    assert.equal(table.state.phase, 'play');
    assert.deepEqual(table.hand().rounds.map((round) => round.winnerTeam), [0], 'the history is kept');
    assert.deepEqual(aliveTeams(table.state, table.rawHand), [1, 2]);
    table.plays('b 5c', 'c 6c', 'e Kc', 'f Ac');
    assert.equal(table.event('roundEnded').winnerTeam, 2);
    assert.deepEqual(table.event('handEnded'), { type: 'handEnded', hand: 1, winnerTeam: 2, value: 3, reason: 'rounds' });
    assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => table.score(id)), [0, 0, 3, 0, 0, 3]);
  });

  it('gives the hand to the caller\'s team at the value before the raise when no team accepts', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    table.deal(PAIRED);
    table.truco('a');
    assert.deepEqual(pendingPlayers(table.state), ['b', 'd']);
    assert.deepEqual(table.do({ type: 'respond', playerId: 'd', accept: false }), [
      { type: 'trucoAnswered', playerId: 'd' },
      {
        type: 'trucoResolved',
        caller: 'a',
        accepted: [],
        ran: ['b', 'd'],
        acceptedTeams: [],
        ranTeams: [1],
        value: 1,
      },
      { type: 'playerLeftHand', playerId: 'b', reason: 'ran' },
      { type: 'playerLeftHand', playerId: 'd', reason: 'ran' },
      { type: 'handEnded', hand: 1, winnerTeam: 0, value: 1, reason: 'allRan' },
    ]);
    assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => table.score(id)), [1, 0, 1, 0]);
    assert.equal(table.state.phase, 'deal');
    assert.deepEqual(table.view(null).lastHand, { hand: 1, winnerTeam: 0, value: 1, reason: 'allRan' });
  });
});

describe('removing a player in duplas', () => {
  it('forfeits the whole team and ends the match for the other pair by abandon', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    table.deal(PAIRED);
    table.play('a', '3o');
    assert.deepEqual(table.remove('b'), [
      { type: 'playerRemoved', playerId: 'b' },
      { type: 'playerRemoved', playerId: 'd' },
      { type: 'playerLeftHand', playerId: 'b', reason: 'removed' },
      { type: 'playerLeftHand', playerId: 'd', reason: 'removed' },
      { type: 'handEnded', hand: 1, winnerTeam: 0, value: 1, reason: 'lastStanding' },
      { type: 'matchEnded', winnerTeam: 0, reason: 'abandon' },
    ]);
    assert.equal(table.state.phase, 'over');
    // Two players are still in the match: what ends it is that only one TEAM is left.
    assert.deepEqual(table.view(null).players.map((player) => player.removed), [false, true, false, true]);
    assert.deepEqual(activeTeams(table.state), [0]);
    assert.deepEqual(table.view(null).result, { winnerTeam: 0, reason: 'abandon' });
    assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => table.score(id)), [1, 0, 1, 0]);
    table.fail({ type: 'deal', deck: fullDeck() }, 'match-over');
    table.fail({ type: 'remove', playerId: 'd' }, 'match-over');
  });

  it('forfeits the team between hands too, naming the player asked for first', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    assert.deepEqual(table.remove('c'), [
      { type: 'playerRemoved', playerId: 'c' },
      { type: 'playerRemoved', playerId: 'a' },
      { type: 'matchEnded', winnerTeam: 1, reason: 'abandon' },
    ]);
    assert.deepEqual(table.view(null).result, { winnerTeam: 1, reason: 'abandon' });
    assert.equal(table.view(null).hand, null);
  });

  it('takes the partner out of a pending raise as a runner', () => {
    const table = new Table(['a', 'b', 'c', 'd', 'e', 'f'], { teams: TRIOS });
    table.deal(SIX);
    table.truco('a');
    assert.deepEqual(pendingPlayers(table.state), ['b', 'c', 'e', 'f']);
    // c is removed: its pair runs, which leaves only the pair of b to answer.
    assert.deepEqual(table.remove('c'), [
      { type: 'playerRemoved', playerId: 'c' },
      { type: 'playerRemoved', playerId: 'f' },
      { type: 'playerLeftHand', playerId: 'c', reason: 'removed' },
      { type: 'playerLeftHand', playerId: 'f', reason: 'removed' },
    ]);
    assert.equal(table.state.phase, 'truco');
    assert.deepEqual(pendingPlayers(table.state), ['b', 'e']);
    assert.deepEqual(table.hand().alive, ['a', 'b', 'd', 'e']);

    assert.deepEqual(table.do({ type: 'respond', playerId: 'e', accept: true }), [
      { type: 'trucoAnswered', playerId: 'e' },
      {
        type: 'trucoResolved',
        caller: 'a',
        accepted: ['b', 'e'],
        ran: ['c', 'f'],
        acceptedTeams: [1],
        ranTeams: [2],
        value: 3,
      },
    ]);
    assert.equal(table.hand().value, 3);
    assert.deepEqual(activeTeams(table.state), [0, 1]);
  });

  it('cancels a pending raise when the caller\'s team is the one being removed', () => {
    const table = new Table(['a', 'b', 'c', 'd', 'e', 'f'], { teams: TRIOS });
    table.deal(SIX);
    table.truco('a');
    table.accept('b');
    // d is the caller's partner, so removing d takes the caller out and the raise never happened.
    assert.deepEqual(table.remove('d'), [
      { type: 'playerRemoved', playerId: 'd' },
      { type: 'playerRemoved', playerId: 'a' },
      { type: 'trucoCancelled', caller: 'a' },
      { type: 'playerLeftHand', playerId: 'a', reason: 'removed' },
      { type: 'playerLeftHand', playerId: 'd', reason: 'removed' },
    ]);
    assert.equal(table.state.phase, 'play');
    assert.equal(table.hand().value, 1);
    assert.equal(table.hand().lastRaiser, null);
    assert.equal(table.hand().raise, null);
    assert.deepEqual(table.hand().alive, ['b', 'c', 'e', 'f']);
    assert.equal(table.hand().turn, 'b', 'the turn was the caller\'s: it moves on');
    assert.deepEqual(activeTeams(table.state), [1, 2]);
  });
});

describe('the score of a pair', () => {
  it('is the same number on both seats, action after action, to the end of the match', () => {
    // A whole match of four players in two pairs, everybody always playing their weakest card.
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS, targetScore: 6 });
    const random = prng(2026);
    let steps = 0;
    while (table.state.phase !== 'over') {
      steps += 1;
      assert.ok(steps < 500, 'the match should end');
      if (table.state.phase === 'deal') {
        table.do({ type: 'deal', deck: shuffledDeck(random) });
      } else {
        const action = defaultAction(table.state, pendingPlayers(table.state)[0]);
        assert.ok(action !== null);
        table.do(action);
      }
      // Table.do already ran checkInvariants, which says the same; this is the plain reading of it.
      assert.equal(table.score('a'), table.score('c'), 'a and c always hold the same score');
      assert.equal(table.score('b'), table.score('d'), 'b and d always hold the same score');
    }
    const result = table.view(null).result;
    assert.ok(result !== null);
    assert.equal(result.reason, 'score');
    const champions = result.winnerTeam === 0 ? ['a', 'c'] : ['b', 'd'];
    for (const id of champions) assert.ok(table.score(id) >= 6, `${id} reached the target`);
    assert.equal(table.event('matchEnded').winnerTeam, result.winnerTeam);
  });

  it('cannot drift apart without checkInvariants saying so', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    table.quickHand();
    assert.deepEqual([table.score('a'), table.score('c')], [1, 1]);
    const drifted = { ...table.state, players: table.state.players.map((player, seat) => (seat === 2 ? { ...player, score: 0 } : player)) };
    assert.deepEqual(checkInvariants(drifted), ['players[2]: every player of a team holds the team score']);
  });
});

describe('a 1x1 match', () => {
  it('is exactly what two players produce today, action by action, event by event', () => {
    const solo = new Table(['a', 'b']);
    const duel = new Table(['a', 'b'], { teams: [0, 1] });
    assert.deepEqual(duel.state, solo.state, 'the default teams of two players are already [0, 1]');

    /** @type {import('../../app/js/engine/types.js').Action[]} */
    const script = [
      { type: 'deal', deck: fullDeck() },
      { type: 'truco', playerId: 'a' },
      { type: 'respond', playerId: 'b', accept: true },
      { type: 'play', playerId: 'a', card: fullDeck()[0] },
      { type: 'truco', playerId: 'b' },
      { type: 'respond', playerId: 'a', accept: false },
      { type: 'deal', deck: fullDeck() },
      { type: 'play', playerId: 'b', card: fullDeck()[0] },
      { type: 'remove', playerId: 'a' },
    ];
    for (const action of script) {
      const one = apply(solo.state, action);
      const other = apply(duel.state, action);
      assert.equal(one.ok, other.ok, JSON.stringify(action));
      assert.ok(one.ok && other.ok);
      assert.deepEqual(other.state, one.state);
      assert.deepEqual(other.events, one.events);
      solo.do(action);
      duel.do(action);
    }
    assert.equal(solo.state.phase, 'over');
    assert.deepEqual(duel.view('b'), solo.view('b'));
  });
});

describe('the view of a duplas match', () => {
  it('names the teams, the viewer\'s own team and the team of every winner', () => {
    const table = new Table(['a', 'b', 'c', 'd'], { teams: DUPLAS });
    table.deal(PAIRED);
    for (const [id, team] of Object.entries({ a: 0, b: 1, c: 0, d: 1 })) {
      const view = table.view(id);
      assert.deepEqual(view.teams, [['a', 'c'], ['b', 'd']]);
      assert.equal(view.yourTeam, team);
    }
    const spectator = table.view(null);
    assert.deepEqual(spectator.teams, [['a', 'c'], ['b', 'd']]);
    assert.equal(spectator.yourTeam, null);

    table.play('a', '3o');
    table.truco('b');
    assert.deepEqual(table.hand('a').raise, {
      caller: 'b',
      callerTeam: 1,
      value: 3,
      waiting: ['a', 'c'],
      answered: [],
      mustAnswer: true,
      myAnswer: null,
    });
    assert.equal(table.hand('d').raise?.mustAnswer, false, 'the caller\'s partner does not answer');
    table.accept('c');
    assert.deepEqual(table.hand('a').raise, null);

    table.plays('b 4o', 'c 3e', 'd 5o');
    assert.deepEqual(table.hand().rounds[0], {
      leader: 'a',
      winner: 'a',
      winnerTeam: 0,
      plays: [
        { playerId: 'a', card: '3o', voided: false },
        { playerId: 'b', card: '4o', voided: false },
        { playerId: 'c', card: '3e', voided: false },
        { playerId: 'd', card: '5o', voided: false },
      ],
    });
    assert.equal(table.hand().leader, 'a', 'the first of the two 3s in play order leads');
  });

  it('shows the teams of a match where every player plays alone', () => {
    const table = new Table(['a', 'b', 'c']);
    assert.deepEqual(table.view('b').teams, [['a'], ['b'], ['c']]);
    assert.equal(table.view('b').yourTeam, 1);
    assert.equal(table.view(null).yourTeam, null);
    assert.equal(table.view('stranger').yourTeam, null);
  });
});
