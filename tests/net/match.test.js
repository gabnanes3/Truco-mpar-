// Whole matches over the (in-memory) network. The Table's message scan runs on every message sent, so each
// of these also proves that no guest is ever sent another player's hidden card or anybody's secret.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Table, actAtRandom, identityOf, seededRandom } from './support.js';

/** @typedef {import('../../app/js/net/types.js').RoomSnapshot} RoomSnapshot */

const GUESTS = ['Bia', 'Caio', 'Duda', 'Edu', 'Fabi', 'Gil'];

/**
 * The room may never be in a state where a match is running and nothing will ever wake it up.
 * @param {Table} table
 */
function assertAlive(table) {
  const { room } = table;
  if (room.phase !== 'match') return;
  assert.notEqual(room.deadline, null, 'a running match has a deadline');
  assert.notEqual(room.deadlineTimer, null, 'a running match has its timer armed');
}

/**
 * What playing in pairs must look like from the outside, at every step of a duplas match.
 * @param {Table} table
 * @param {string[][]} pairs team id → the ids of its players
 */
function assertPairs(table, pairs) {
  const game = table.snap('Ana').game;
  if (game === null || game === undefined) return;
  assert.deepEqual(game.teams, pairs);
  /** @param {string} id */
  const teamOf = (id) => pairs.findIndex((team) => team.includes(id));
  for (const team of pairs) {
    /** @type {(number | undefined)[]} */
    const scores = team.map((id) => game.players.find((player) => player.id === id)?.score);
    assert.equal(new Set(scores).size, 1, `the pair ${team.join(' + ')} must share one score`);
  }
  const raise = game.hand?.raise ?? null;
  if (raise !== null) {
    assert.deepEqual(raise.waiting.filter((id) => teamOf(id) === raise.callerTeam), [], 'the caller pair never answers');
    // The clock runs for exactly whoever still owes an answer: either of the two partners may give it.
    const timed = table.snap('Ana').timer?.players ?? [];
    assert.deepEqual([...timed].sort(), [...raise.waiting].sort());
  }
}

describe('a whole match over the network', () => {
  for (const [players, targetScore, seed] of /** @type {[number, 6 | 9 | 12, number][]} */ ([[3, 6, 11], [5, 9, 12], [7, 12, 13]])) {
    it(`${players} clients playing at random reach the end (target ${targetScore}) and agree on everything public`, () => {
      const table = new Table({ seed, config: { handPauseMs: 300 } });
      const names = GUESTS.slice(0, players - 1);
      table.joinAll(...names);
      table.host.setTargetScore(targetScore);
      table.host.start();
      table.settle();

      const random = seededRandom(seed);
      const everyone = ['Ana', ...names];
      /** @type {Record<string, number>} */
      const eventsSeen = {};
      table.host.subscribe((snapshot) => {
        for (const event of snapshot.events) eventsSeen[event.type] = (eventsSeen[event.type] ?? 0) + 1;
      });
      let steps = 0;
      while (table.snap('Ana').room.phase === 'match') {
        steps += 1;
        assert.ok(steps < 20000, 'the match did not end');
        const acted = everyone.filter((name) => actAtRandom(table.client(name), random)).length;
        table.settle(acted > 0 ? 20 : 100);
        assertAlive(table);
      }

      const final = table.snap('Ana');
      const champions = final.game?.teams[final.game.result?.winnerTeam ?? -1] ?? [];
      const scores = final.game?.players.filter((player) => champions.includes(player.id)) ?? [];
      assert.equal(final.room.phase, 'ended');
      assert.equal(final.game?.result?.reason, 'score');
      assert.ok(scores.length > 0 && scores.every((player) => player.score >= targetScore));
      assert.equal(final.game?.targetScore, targetScore);
      assert.equal(final.timer, null);
      for (const name of names) {
        const theirs = table.snap(name);
        assert.equal(theirs.seq, final.seq);
        assert.deepEqual(theirs.room, final.room);
        assert.deepEqual(theirs.game?.players, final.game?.players);
        assert.deepEqual(theirs.game?.result, final.game?.result);
        assert.equal(theirs.game?.viewer, identityOf(name).playerId);
      }
      for (const type of ['handDealt', 'cardPlayed', 'roundEnded', 'trucoCalled', 'trucoResolved', 'handEnded', 'matchEnded']) {
        assert.ok(eventsSeen[type] > 0, `no ${type} event was broadcast`);
      }
      assert.equal(eventsSeen.matchEnded, 1);

      // Nobody dropped, so every guest saw every broadcast: the numbers have no holes.
      table.assertSequences();
      for (const name of names) {
        const seqs = [...new Set((table.statesTo.get(identityOf(name).playerId) ?? []).map((state) => state.seq))];
        assert.equal(seqs.length, seqs[seqs.length - 1] - seqs[0] + 1, `${name} missed a broadcast`);
        assert.equal(seqs[seqs.length - 1], final.seq);
      }
    });
  }

  it('in duplas: four clients playing at random reach the end as two pairs', () => {
    const table = new Table({ seed: 61, config: { handPauseMs: 300 } });
    const names = ['Bia', 'Caio', 'Duda'];
    table.joinAll(...names);
    table.host.setMode('duplas');
    table.host.setTargetScore(9);
    table.host.start();
    table.settle();
    const everyone = ['Ana', ...names];
    const pairs = [['player-ana', 'player-caio'], ['player-bia', 'player-duda']];
    assert.deepEqual(table.snap('Duda').game?.teams, pairs);
    assert.deepEqual(everyone.map((name) => table.snap(name).game?.yourTeam), [0, 1, 0, 1]);

    const random = seededRandom(61);
    /** @type {Record<string, number>} */
    const eventsSeen = {};
    table.host.subscribe((snapshot) => {
      for (const event of snapshot.events) eventsSeen[event.type] = (eventsSeen[event.type] ?? 0) + 1;
    });
    let steps = 0;
    while (table.snap('Ana').room.phase === 'match') {
      steps += 1;
      assert.ok(steps < 20000, 'the match did not end');
      assertPairs(table, pairs);
      const acted = everyone.filter((name) => actAtRandom(table.client(name), random)).length;
      table.settle(acted > 0 ? 20 : 100);
      assertAlive(table);
    }

    const final = table.snap('Ana');
    const champions = pairs[final.game?.result?.winnerTeam ?? -1] ?? [];
    assert.equal(final.room.phase, 'ended');
    assert.equal(final.game?.result?.reason, 'score');
    assert.equal(champions.length, 2);
    for (const player of final.game?.players ?? []) {
      assert.equal(player.score >= 9, champions.includes(player.id), `${player.id} scored ${player.score}`);
    }
    assert.equal(eventsSeen.matchEnded, 1);
    assert.ok(eventsSeen.trucoResolved > 0 && eventsSeen.handEnded > 0);
    for (const name of names) {
      const theirs = table.snap(name);
      assert.deepEqual([theirs.seq, theirs.room], [final.seq, final.room]);
      assert.deepEqual(theirs.game?.players, final.game?.players);
      assert.deepEqual(theirs.game?.result, final.game?.result);
      assert.deepEqual(theirs.game?.teams, pairs);
    }
    table.assertSequences();
  });

  it('in 1x1: two clients play the same game two players always played', () => {
    const table = new Table({ seed: 62, config: { handPauseMs: 300 } });
    table.join('Bia');
    table.host.setMode('1x1');
    table.host.setTargetScore(6);
    table.host.start();
    table.settle();
    assert.deepEqual(table.snap('Bia').game?.teams, [['player-ana'], ['player-bia']]);

    const random = seededRandom(62);
    for (let steps = 0; table.snap('Ana').room.phase === 'match'; steps += 1) {
      assert.ok(steps < 20000, 'the match did not end');
      const acted = ['Ana', 'Bia'].filter((name) => actAtRandom(table.client(name), random)).length;
      table.settle(acted > 0 ? 20 : 100);
      assertAlive(table);
    }
    const final = table.snap('Bia');
    const winner = final.game?.teams[final.game.result?.winnerTeam ?? -1]?.[0];
    assert.equal(final.game?.result?.reason, 'score');
    assert.ok(final.game?.players.some((player) => player.id === winner && player.score >= 6));
    assert.equal(final.room.settings.mode, '1x1');
  });

  it('finishes by itself when every guest vanished and the host never touches the screen', () => {
    const table = new Table({ seed: 21 });
    table.joinAll('Bia', 'Caio', 'Duda');
    table.host.setTargetScore(6);
    table.host.start();
    table.settle();
    for (const name of ['Bia', 'Caio', 'Duda']) table.net.dropGuest(identityOf(name).playerId, { silent: true });
    for (const name of ['Bia', 'Caio', 'Duda']) table.client(name).close();

    let waited = 0;
    while (table.snap('Ana').room.phase === 'match') {
      table.clock.advance(1000);
      waited += 1000;
      assertAlive(table);
      assert.ok(waited < 3_600_000, 'the match did not end by timeouts alone');
    }
    const final = table.snap('Ana');
    assert.equal(final.game?.result?.reason, 'score');
    assert.deepEqual(final.room.members.map((member) => member.connected), [true, false, false, false]);
  });

  it('goes on to a second match with the same people after "nova partida"', () => {
    const table = new Table({ seed: 5, config: { handPauseMs: 300 } });
    table.joinAll('Bia', 'Caio');
    table.host.setTargetScore(6);
    const random = seededRandom(5);
    for (let match = 1; match <= 2; match += 1) {
      table.host.start();
      table.settle();
      assert.equal(table.snap('Caio').game?.handNumber, 1);
      for (let steps = 0; table.snap('Ana').room.phase === 'match'; steps += 1) {
        assert.ok(steps < 20000);
        const acted = ['Ana', 'Bia', 'Caio'].filter((name) => actAtRandom(table.client(name), random)).length;
        table.settle(acted > 0 ? 20 : 100);
      }
      assert.equal(table.snap('Bia').room.phase, 'ended');
      table.client('Bia').newMatch();
      table.settle();
      assert.equal(table.snap('Bia').room.phase, 'ended');
      table.host.newMatch();
      table.settle();
      assert.deepEqual([table.snap('Bia').room.phase, table.snap('Bia').game], ['lobby', null]);
      assert.deepEqual(table.roster(), ['Ana', 'Bia', 'Caio']);
    }
  });
});
