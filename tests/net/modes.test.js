// The three formats a room can be played in: who gets a seat, when a match may start, and how the host
// arranges the pairs of a duplas table.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HostRoom } from '../../app/js/net/host-room.js';
import { MODE_RULES, canStart, playersMissing, teamsForMode } from '../../app/js/net/modes.js';
import { Table } from './support.js';

/**
 * @param {Table} table
 * @returns {string[]} the names of the seated players, in seat order
 */
function seats(table) {
  return table.snap('Bia').room.members.filter((member) => member.role === 'player').map((member) => member.name);
}

describe('room formats', () => {
  it('seats and starts exactly as many players as the format takes', () => {
    assert.deepEqual([MODE_RULES.todos.seats, MODE_RULES['1x1'].seats, MODE_RULES.duplas.seats], [7, 2, 4]);
    // The individual game is the one that is already being played: two to seven, as always.
    assert.deepEqual([canStart('todos', 1), canStart('todos', 2), canStart('todos', 7)], [false, true, true]);
    assert.deepEqual([canStart('1x1', 1), canStart('1x1', 2)], [false, true]);
    assert.deepEqual([canStart('duplas', 3), canStart('duplas', 4)], [false, true]);
    assert.deepEqual([playersMissing('duplas', 1), playersMissing('duplas', 4)], [3, 0]);
    assert.deepEqual([teamsForMode('duplas', 4), teamsForMode('1x1', 2), teamsForMode('todos', 3)], [[0, 1, 0, 1], undefined, undefined]);
  });

  it('starts a room in "todos", and lets only the host change that, only in the lobby', () => {
    const table = new Table();
    const bia = table.join('Bia');
    assert.equal(table.snap('Bia').room.settings.mode, 'todos');

    bia.setMode('duplas');
    table.host.setMode(/** @type {any} */ ('solo'));
    table.host.setMode(/** @type {any} */ (2));
    table.host.setMode(/** @type {any} */ (null));
    table.settle();
    assert.equal(table.snap('Bia').room.settings.mode, 'todos');

    table.host.setMode('1x1');
    table.settle();
    assert.equal(table.snap('Bia').room.settings.mode, '1x1');
    table.host.start();
    table.settle();
    assert.equal(table.snap('Ana').room.phase, 'match');

    // Not while a match is being played, and not on the end screen either.
    table.host.setMode('todos');
    table.settle();
    assert.equal(table.snap('Ana').room.settings.mode, '1x1');
    bia.leave();
    table.settle(500);
    assert.equal(table.snap('Ana').room.phase, 'ended');
    table.host.setMode('todos');
    table.settle();
    assert.equal(table.snap('Ana').room.settings.mode, '1x1');

    // And the choice is kept for the next match, like the target score.
    table.host.newMatch();
    table.settle();
    assert.deepEqual([table.snap('Ana').room.phase, table.snap('Ana').room.settings.mode], ['lobby', '1x1']);
  });

  it('moves players between the seats and the stands when the format changes', () => {
    const table = new Table();
    table.joinAll('Bia', 'Caio', 'Duda', 'Edu');
    assert.deepEqual(table.roster(), ['Ana', 'Bia', 'Caio', 'Duda', 'Edu']);

    table.host.setMode('duplas');
    table.settle();
    assert.deepEqual(table.roster(), ['Ana', 'Bia', 'Caio', 'Duda', '*Edu']);
    assert.deepEqual(table.snap('Edu').you, { id: 'player-edu', role: 'spectator', isHost: false });

    table.host.setMode('1x1');
    table.settle();
    assert.deepEqual(table.roster(), ['Ana', 'Bia', '*Caio', '*Duda', '*Edu']);

    // Growing again seats the very same people, in join order: nobody is sent to the back of the queue.
    table.host.setMode('duplas');
    table.settle();
    assert.deepEqual(table.roster(), ['Ana', 'Bia', 'Caio', 'Duda', '*Edu']);
    table.host.setMode('todos');
    table.settle();
    assert.deepEqual(table.roster(), ['Ana', 'Bia', 'Caio', 'Duda', 'Edu']);
  });

  it('refuses to start until the duplas table holds four players, then pairs them by seat', () => {
    const table = new Table();
    table.host.setMode('duplas');
    table.settle();
    for (const name of [null, 'Bia', 'Caio', 'Duda']) {
      if (name !== null) table.join(name);
      table.host.start();
      table.settle();
      const seated = table.snap('Ana').room.members.filter((member) => member.role === 'player').length;
      assert.equal(table.snap('Ana').room.phase, seated === 4 ? 'match' : 'lobby', `${seated} player(s)`);
    }
    assert.deepEqual(table.snap('Duda').game?.teams, [['player-ana', 'player-caio'], ['player-bia', 'player-duda']]);
    assert.deepEqual(table.room.matchState?.teams, [0, 1, 0, 1]);
    assert.equal(table.hand('Duda').myCards.length, 3);

    // A fifth player arrives: the table is full, so they watch.
    assert.equal(table.join('Edu').getSnapshot().you.role, 'spectator');
  });

  it('refuses to start a 1x1 alone, and seats only two', () => {
    const table = new Table();
    table.host.setMode('1x1');
    table.settle();
    table.host.start();
    table.settle();
    assert.equal(table.snap('Ana').room.phase, 'lobby');

    table.joinAll('Bia', 'Caio');
    assert.deepEqual(table.roster(), ['Ana', 'Bia', '*Caio']);
    table.host.start();
    table.settle();
    assert.equal(table.snap('Ana').room.phase, 'match');
    assert.deepEqual(table.snap('Caio').game?.teams, [['player-ana'], ['player-bia']]);
    assert.deepEqual(table.room.matchState?.teams, [0, 1]);
  });

  it('rotates the duplas pairs on the host\'s command, and nobody else\'s', () => {
    const table = new Table();
    table.joinAll('Bia', 'Caio', 'Duda');
    /** @returns {string[]} who plays with Ana, and who against */
    const pairing = () => {
      const [mine, theirs] = [[0, 2], [1, 3]].map((team) => team.map((seat) => seats(table)[seat]));
      return [mine.join('+'), theirs.join('+')];
    };

    // In "todos" the seat order means nothing, so there is nothing to rotate.
    table.host.swapTeams();
    table.settle();
    assert.deepEqual(seats(table), ['Ana', 'Bia', 'Caio', 'Duda']);

    table.host.setMode('duplas');
    table.settle();
    assert.deepEqual(pairing(), ['Ana+Caio', 'Bia+Duda']);

    // A guest asking for it changes nothing.
    table.client('Duda').swapTeams();
    table.client('Bia').swapTeams();
    table.settle();
    assert.deepEqual(pairing(), ['Ana+Caio', 'Bia+Duda']);

    const seen = [pairing()];
    for (let press = 0; press < 3; press += 1) {
      table.host.swapTeams();
      table.settle();
      seen.push(pairing());
    }
    assert.deepEqual(seen, [
      ['Ana+Caio', 'Bia+Duda'],
      ['Ana+Duda', 'Caio+Bia'],
      ['Ana+Bia', 'Duda+Caio'],
      ['Ana+Caio', 'Bia+Duda'],
    ]);

    // The pairs the lobby shows are the teams the match is created with.
    table.host.swapTeams();
    table.settle();
    assert.deepEqual(pairing(), ['Ana+Duda', 'Caio+Bia']);
    table.host.start();
    table.settle();
    assert.deepEqual(table.snap('Bia').game?.teams, [['player-ana', 'player-duda'], ['player-caio', 'player-bia']]);

    // And the seats stay put once the match is running: they are the engine's own order now.
    const order = table.snap('Ana').room.members.map((member) => member.name);
    table.host.swapTeams();
    table.settle();
    assert.deepEqual(table.snap('Ana').room.members.map((member) => member.name), order);
  });

  it('has no pairs to rotate while the duplas table is not full', () => {
    const table = new Table();
    table.joinAll('Bia', 'Caio');
    table.host.setMode('duplas');
    table.settle();
    const seq = table.snap('Ana').seq;
    table.host.swapTeams();
    table.settle();
    assert.deepEqual([seats(table), table.snap('Ana').seq], [['Ana', 'Bia', 'Caio'], seq]);

    // The fourth player arrives and the rotation works again — on the three seats after the host's.
    table.join('Duda');
    table.host.swapTeams();
    table.settle();
    assert.deepEqual(seats(table), ['Ana', 'Caio', 'Duda', 'Bia']);
  });

  it('ends a duplas match for the whole pair when one of its players walks out', () => {
    const table = new Table({ seed: 65 });
    table.joinAll('Bia', 'Caio', 'Duda');
    table.host.setMode('duplas');
    table.host.start();
    table.settle();
    table.client('Bia').leave();
    table.settle(500);

    const snapshot = table.snap('Caio');
    assert.equal(snapshot.room.phase, 'ended');
    assert.deepEqual(snapshot.game?.result, { winnerTeam: 0, reason: 'abandon' });
    assert.deepEqual(snapshot.game?.players.map((player) => player.removed), [false, true, false, true]);
    assert.deepEqual(table.roster(), ['Ana', 'Caio', 'Duda']);
    assert.equal(snapshot.timer, null);
    // Duda was carried out of the match with the partner, and is still in the room for the next one.
    assert.equal(table.snap('Duda').you.role, 'player');

    table.host.newMatch();
    table.host.start();
    table.settle();
    assert.equal(table.snap('Ana').room.phase, 'lobby', 'three players are not a duplas table');
  });

  it('keeps the format and the pairs through a host reload', () => {
    const table = new Table({ seed: 63 });
    table.joinAll('Bia', 'Caio', 'Duda');
    table.host.setMode('duplas');
    table.host.swapTeams();
    table.host.start();
    table.settle();
    const teams = table.snap('Ana').game?.teams;
    const cards = ['Ana', 'Bia', 'Caio', 'Duda'].map((name) => table.hand(name).myCards);

    assert.notEqual(table.reloadHost(), null);
    table.clock.advance(1500);
    assert.equal(table.snap('Bia').room.settings.mode, 'duplas');
    assert.deepEqual(table.snap('Bia').game?.teams, teams);
    assert.deepEqual(['Ana', 'Bia', 'Caio', 'Duda'].map((name) => table.hand(name).myCards), cards);
  });

  it('does not resume a stored room whose format and teams disagree', () => {
    const table = new Table({ seed: 64 });
    table.joinAll('Bia', 'Caio', 'Duda');
    table.host.setMode('duplas');
    table.host.start();
    table.settle();
    const storage = table.hostStorage;
    if (storage === null) assert.fail('this test needs a storage');
    const stored = storage.getItem('trucoimpar.host') ?? '';
    const { code } = table;
    const transport = table.net.transport('player-ana');
    const env = table.env(storage, 9);
    table.room.close();
    table.settle();

    for (const mode of ['todos', '1x1', 'duplinhas', 7, null]) {
      storage.setItem('trucoimpar.host', JSON.stringify({ ...JSON.parse(stored), mode }));
      assert.equal(HostRoom.resume({ transport, code, env }), null, String(mode));
      assert.equal(storage.getItem('trucoimpar.host'), null, 'an unusable snapshot is deleted');
    }
    storage.setItem('trucoimpar.host', stored);
    assert.notEqual(HostRoom.resume({ transport, code, env }), null);
  });
});
