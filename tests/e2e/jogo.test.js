// The whole game through the real interface: Chromium pages (one browser context per device, each with its
// own storage) talking over PeerJS and WebRTC through a local broker. Everything is done the way a person
// would do it: typing a name, opening the invite link, tapping cards and buttons. Nobody is ever timed out
// here, so a lost tap or a lost message stops the match and fails the test instead of being papered over.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startServers } from './support/servidores.js';

/**
 * @typedef {Object} Device one browser context: a device of its own
 * @property {string} name
 * @property {import('playwright').Page} page
 * @property {string[]} errors console errors, uncaught exceptions, failed requests and HTTP errors
 */
/** @typedef {'end' | 'answer' | 'play' | 'play-or-raise' | 'wait'} Move what a device can do right now */
/** @typedef {{ host: Device, guests: Device[], all: Device[], code: string }} Party */
/** @typedef {{ host: Device, link: string, code: string }} Opened a table that is open and waiting for people */

const WAIT_MS = 20000;
const MATCH_MS = 170000;
const STALL_MS = 40000;
const POLL_MS = 40;
const TABLE = '.app--mesa:not([hidden])';
const LOBBY = '.app--sala';
const END = '.app--fim';

/** @type {Awaited<ReturnType<typeof startServers>>} */
let servers;
/** @type {import('playwright').Browser} */
let browser;
/** @type {Device[]} every device opened, to check at the end that none saw an error */
const devices = [];

before(async () => {
  servers = await startServers({ config: { turnMs: 120000 } });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await servers?.close();
});

/** @param {number} seed @returns {() => number} a repeatable source of numbers in [0, 1) */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {string} name
 * @returns {Promise<Device>} a phone-sized page with nothing loaded yet
 */
async function openDevice(name) {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 } });
  await servers.inject(context);
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`exception: ${error.message}`));
  page.on('requestfailed', (request) => {
    // A reload cancels whatever was still on its way: that is not a broken link.
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(`request failed: ${request.url()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  const device = { name, page, errors };
  devices.push(device);
  return device;
}

/**
 * @param {Device} device
 * @returns {Promise<string[]>} the names on the lobby roster, in the order the lobby lists them (in
 *   `duplas` that is pair by pair, and the headings of the pairs are not names)
 */
function roster(device) {
  return device.page.locator('.lista .lista__txt').allTextContents();
}

/** @param {Device} device @returns {Promise<{ name: string | null, cards: (string | undefined)[] }>} */
function seatOf(device) {
  return device.page.evaluate(() => ({
    name: document.querySelector('.placa--eu .placa__nome')?.textContent ?? null,
    cards: Array.from(document.querySelectorAll('.mao__cartas .carta--mao'), (card) => /** @type {HTMLElement} */ (card).dataset.carta),
  }));
}

/**
 * The host types a name and opens a table of their own; nobody else is there yet.
 * @param {string} name
 * @returns {Promise<Opened>}
 */
async function openTable(name) {
  const host = await openDevice(name);
  await host.page.goto(servers.appUrl);
  await host.page.fill('input[name="nome"]', name);
  await host.page.getByRole('button', { name: 'Abrir uma mesa' }).click();
  await host.page.waitForSelector(LOBBY, { timeout: WAIT_MS });
  await host.page.waitForURL(/\?sala=[A-Z2-9]{6}$/, { timeout: WAIT_MS });
  const link = host.page.url();
  const code = new URL(link).searchParams.get('sala') ?? '';
  assert.equal(await host.page.locator('.codigo__chapas').getAttribute('data-codigo'), code, 'a sala mostra o código que está no endereço');
  return { host, link, code };
}

/**
 * Every guest arrives through the invite link, one at a time, and the whole table ends up reading the
 * same roster.
 * @param {Opened} table
 * @param {string[]} names the guests, in the order they arrive
 * @param {string[]} expected the names every device has to show, in the order the lobby lists them
 * @returns {Promise<Party>}
 */
async function joinGuests(table, names, expected) {
  /** @type {Device[]} */
  const guests = [];
  for (const name of names) {
    const guest = await openDevice(name);
    await guest.page.goto(table.link);
    assert.equal(await guest.page.locator('.convite__codigo').textContent(), table.code, 'quem chega pelo link vê pra qual mesa foi chamado');
    await guest.page.fill('input[name="nome"]', name);
    await guest.page.getByRole('button', { name: 'Entrar na mesa' }).click();
    await guest.page.waitForSelector(LOBBY, { timeout: WAIT_MS });
    guests.push(guest);
  }
  const all = [table.host, ...guests];
  for (const device of all) {
    await device.page.waitForFunction((count) => document.querySelectorAll('.lista .lista__txt').length === count, expected.length, { timeout: WAIT_MS });
    assert.deepEqual(await roster(device), expected, `${device.name} vê todo mundo na sala`);
  }
  return { host: table.host, guests, all, code: table.code };
}

/**
 * A table with everybody already seated, in the order they arrived.
 * @param {string[]} names the host first
 * @returns {Promise<Party>}
 */
async function gather(names) {
  return joinGuests(await openTable(names[0]), names.slice(1), names);
}

/**
 * The host picks how many points the match goes to and starts it; everybody lands on the table.
 * @param {Party} party
 * @param {number} target
 */
async function start(party, target) {
  const guest = party.guests[0];
  assert.equal(await guest.page.locator('.alvo__op:not(:disabled)').count(), 0, 'convidado não escolhe os pontos');
  assert.equal(await guest.page.locator('.sala__comecar').isVisible(), false, 'convidado não tem o botão de começar');
  await party.host.page.locator(`.alvo__op[data-alvo="${target}"]`).click();
  for (const device of party.all) {
    await device.page.waitForSelector(`.alvo__op[data-alvo="${target}"][aria-checked="true"]`, { timeout: WAIT_MS });
  }
  await party.host.page.locator('.sala__comecar:not(:disabled)').click();
  for (const device of party.all) {
    await device.page.waitForSelector(TABLE, { timeout: WAIT_MS });
    assert.equal(await device.page.locator('.topo__ate').textContent(), `até ${target}`, 'o cabeçalho mostra até quanto vai a partida');
  }
}

/** @param {Device} device @returns {Promise<Move>} */
function moveOf(device) {
  return device.page.evaluate(() => {
    if (document.querySelector('.app--fim')) return 'end';
    if (document.querySelector('.responder:not([hidden]) .responder__aceitar:not(:disabled)')) return 'answer';
    if (!document.querySelector('.mao:not([hidden]) .carta--mao:not(:disabled)')) return 'wait';
    return document.querySelector('.pedir:not([hidden]):not(:disabled)') ? 'play-or-raise' : 'play';
  });
}

/**
 * One tap on a real control. A control that is gone by the time the tap lands is not a failure: the next
 * look at the page decides what to do.
 * @param {Device} device
 * @param {Move} move
 * @param {() => number} random
 */
async function tap(device, move, random) {
  const { page } = device;
  try {
    if (move === 'answer') {
      await page.locator(random() < 0.6 ? '.responder__aceitar' : '.responder__correr').click({ timeout: 3000 });
    } else if (move === 'play-or-raise' && random() < 0.25) {
      await page.locator('.pedir').click({ timeout: 3000 });
    } else {
      const cards = page.locator('.mao__cartas .carta--mao:not(:disabled)');
      await cards.nth(Math.floor(random() * await cards.count())).click({ timeout: 3000 });
    }
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
  }
}

/**
 * Everybody plays by tapping, with the odd raise, until every device shows the end screen.
 * @param {Device[]} all
 * @param {() => number} random
 * @param {((pending: Device, taps: number) => Promise<void>)} [between] runs before each tap, while the
 *   match is standing still waiting for `pending`
 * @returns {Promise<number>} how many taps it took
 */
async function playToTheEnd(all, random, between) {
  const deadline = Date.now() + MATCH_MS;
  let taps = 0;
  let lastTapAt = Date.now();
  for (;;) {
    let ended = 0;
    for (const device of all) {
      const move = await moveOf(device);
      if (move === 'end') ended += 1;
      if (move === 'end' || move === 'wait') continue;
      if (between) await between(device, taps);
      await tap(device, move, random);
      taps += 1;
      lastTapAt = Date.now();
    }
    if (ended === all.length) return taps;
    assert.ok(Date.now() - lastTapAt < STALL_MS, `a partida parou: ninguém tem o que fazer depois de ${taps} toques`);
    assert.ok(Date.now() < deadline, `a partida não terminou em ${MATCH_MS} ms (${taps} toques)`);
    await delay(POLL_MS);
  }
}

/**
 * A card this guest has just tapped stays on screen until the host's answer arrives, so the seat is read
 * until two readings in a row agree.
 * @param {Device} guest
 */
async function settledSeat(guest) {
  let previous = await seatOf(guest);
  for (;;) {
    await delay(250);
    const current = await seatOf(guest);
    if (JSON.stringify(current) === JSON.stringify(previous)) return current;
    previous = current;
  }
}

/**
 * Reloads a guest's page in the middle of a hand: same seat, same cards, straight back to the table.
 * @param {Device} guest
 * @returns {Promise<boolean>} false when that guest holds no cards right now (nothing to compare)
 */
async function reloadGuest(guest) {
  const seat = await settledSeat(guest);
  if (seat.cards.length === 0) return false;
  await guest.page.reload();
  await guest.page.waitForSelector(TABLE, { timeout: WAIT_MS });
  await guest.page.waitForFunction(() => document.querySelectorAll('.mao__cartas .carta--mao').length > 0, null, { timeout: WAIT_MS });
  assert.deepEqual(await seatOf(guest), seat, `${guest.name} recarregou e voltou pro mesmo lugar, com as mesmas cartas`);
  return true;
}

/**
 * @param {Party} party
 * @param {number} target
 */
async function checkEndScreen(party, target) {
  for (const device of party.all) {
    await device.page.waitForSelector(END, { timeout: WAIT_MS });
    const scores = (await device.page.locator('.final__n').allTextContents()).map(Number);
    assert.equal(scores.length, party.all.length, 'o placar final tem todo mundo');
    assert.ok(scores[0] >= target, `quem levou tem pelo menos ${target} pontos (${scores.join(', ')})`);
    assert.ok(scores.slice(1).every((score) => score < target), 'só um chegou lá');
    assert.equal(await device.page.locator('.final > li[data-campeao]').count(), 1);
  }
  assert.equal(await party.host.page.locator('.fim__nova').isVisible(), true, 'o dono da mesa pode abrir outra partida');
  assert.equal(await party.guests[0].page.locator('.fim__nova').isVisible(), false, 'convidado espera o dono da mesa');
}

/**
 * Every seat plate on this device's table: whose it is, the score it shows, which pair it belongs to and
 * whether it carries the mark of the viewer's own pair (the viewer's own plate carries it too).
 * @param {Device} device
 * @returns {Promise<{ name: string, score: number, pair: string | null, myPair: boolean, me: boolean }[]>}
 */
function platesOf(device) {
  return device.page.evaluate(() => Array.from(document.querySelectorAll('.placa'), (node) => {
    const plate = /** @type {HTMLElement} */ (node);
    return {
      name: plate.querySelector('.placa__nome')?.textContent ?? '',
      score: Number(plate.querySelector('.pontos')?.textContent),
      pair: plate.dataset.dupla ?? null,
      myPair: plate.hasAttribute('data-minha-dupla'),
      me: plate.classList.contains('placa--eu'),
    };
  }));
}

/**
 * The pairs the lobby is showing, read the way a person reads them: the names under each "dupla" heading.
 * @param {Device} device
 * @returns {Promise<string[][]>}
 */
function pairsFromLobby(device) {
  return device.page.evaluate(() => {
    /** @type {string[][]} */
    const pairs = [];
    for (const item of Array.from(document.querySelectorAll('.lista > li'))) {
      if (item.classList.contains('dupla-cab')) pairs.push([]);
      const name = item.querySelector('.lista__txt')?.textContent;
      if (typeof name === 'string' && pairs.length > 0) pairs[pairs.length - 1].push(name);
    }
    return pairs;
  });
}

/** @param {string[][]} pairs @param {string} name @returns {string} who that person plays with */
function partnerIn(pairs, name) {
  return (pairs.find((pair) => pair.includes(name)) ?? []).find((other) => other !== name) ?? '';
}

/**
 * On every device at once: the viewer sees their own plate and their partner's marked as their pair, and
 * the two plates of a pair always show the same score.
 * @param {Party} party
 * @param {string[][]} pairs the pairs as the lobby showed them
 */
async function checkPairMarks(party, pairs) {
  for (const device of party.all) {
    const plates = await platesOf(device);
    const mate = partnerIn(pairs, device.name);
    assert.equal(plates.length, party.all.length, `${device.name} vê a mesa inteira`);
    const mine = plates.filter((plate) => plate.myPair);
    assert.deepEqual(mine.filter((plate) => plate.me).map((plate) => plate.name), [device.name], `${device.name} vê a própria chapa na dupla`);
    assert.deepEqual(mine.filter((plate) => !plate.me).map((plate) => plate.name), [mate], `${device.name} vê ${mate} marcado como sua dupla`);
    for (const pair of ['0', '1']) {
      const side = plates.filter((plate) => plate.pair === pair);
      assert.equal(side.length, 2, `a dupla ${pair} tem duas chapas na tela de ${device.name}`);
      assert.equal(side[0].score, side[1].score, `${side.map((plate) => plate.name).join(' e ')} marcam o mesmo pra ${device.name}`);
    }
  }
}

/**
 * The end of a match played by pairs: the place belongs to the pair, both of its players are champions with
 * the same score, and the headline names the two of them.
 * @param {Party} party
 * @param {number} target
 * @param {string[][]} pairs the pairs as the lobby showed them
 */
async function checkEndScreenPairs(party, target, pairs) {
  for (const device of party.all) {
    await device.page.waitForSelector(END, { timeout: WAIT_MS });
    const rows = await device.page.evaluate(() => Array.from(document.querySelectorAll('.final > li'), (node) => {
      const row = /** @type {HTMLElement} */ (node);
      return {
        place: row.querySelector('.final__pos')?.textContent ?? '',
        name: row.querySelector('.final__nome > span')?.textContent ?? '',
        note: row.querySelector('.final__nome small')?.textContent ?? '',
        score: Number(row.querySelector('.final__n')?.textContent),
        champion: row.hasAttribute('data-campeao'),
      };
    }));
    assert.equal(rows.length, party.all.length, 'o placar final tem todo mundo');
    assert.deepEqual(rows.map((row) => row.place), ['1º', '1º', '2º', '2º'], 'o lugar é da dupla, não da cadeira');
    const champions = rows.filter((row) => row.champion);
    const beaten = rows.filter((row) => !row.champion);
    assert.equal(champions.length, 2, 'a dupla inteira levou a partida');
    assert.ok(champions.every((row) => row.score >= target), `quem levou tem pelo menos ${target} pontos (${champions.map((row) => row.score).join(', ')})`);
    assert.equal(champions[0].score, champions[1].score, 'os dois da dupla campeã marcam o mesmo');
    assert.ok(pairs.some((pair) => pair.every((name) => champions.some((row) => row.name === name))),
      `a dupla campeã é uma das duplas da sala (${champions.map((row) => row.name).join(' e ')})`);
    assert.ok(beaten.every((row) => row.score < target), 'só uma dupla chegou lá');
    assert.equal(beaten[0].score, beaten[1].score, 'os dois da outra dupla também marcam o mesmo');

    const mate = partnerIn(pairs, device.name);
    assert.deepEqual(rows.filter((row) => row.note === 'você').map((row) => row.name), [device.name], `${device.name} se acha no placar`);
    assert.deepEqual(rows.filter((row) => row.note === 'sua dupla').map((row) => row.name), [mate], `${device.name} vê quem era sua dupla`);
    const headline = await device.page.locator('.fim__titulo > span').allTextContents();
    assert.equal(headline[1], 'levaram!', 'quem levou foi uma dupla, no plural');
    const said = champions.some((row) => row.name === device.name) ? ['Você', mate] : champions.map((row) => row.name);
    assert.deepEqual(headline[0].split(' e ').sort(), said.sort(), `${device.name} lê quem levou a partida`);
  }
  assert.equal(await party.host.page.locator('.fim__nova .btn__sub').textContent(), 'mesma mesa, as mesmas duplas');
}

test('três jogadores pela interface: convite, até 6, provocação, recarga no meio da mão, fim e nova partida', { timeout: 300000 }, async () => {
  const names = ['Ana', 'Bia', 'Caio'];
  const party = await gather(names);
  await start(party, 6);
  const [bia, caio] = party.guests;

  // A taunt from one player shows up as a speech bubble for the others, and the sender has to wait.
  await bia.page.getByRole('button', { name: 'Provocar a mesa' }).click();
  await bia.page.locator('.provocar__op', { hasText: 'Tá com medo?' }).click();
  for (const device of [party.host, caio]) {
    await device.page.locator('.lugar .balao', { hasText: 'Tá com medo?' }).waitFor({ timeout: WAIT_MS });
  }
  await bia.page.locator('.placa--eu .balao', { hasText: 'Tá com medo?' }).waitFor({ timeout: WAIT_MS });
  assert.equal(await bia.page.getByRole('button', { name: 'Provocar a mesa' }).isDisabled(), true, 'provocar fica em espera depois de mandar uma');

  let reloaded = false;
  const taps = await playToTheEnd(party.all, seeded(3), async (pending, count) => {
    if (reloaded || count < 4 || pending === caio) return;
    reloaded = await reloadGuest(caio);
  });
  assert.ok(reloaded, 'um convidado recarregou a página no meio de uma mão');
  assert.ok(taps >= 6, 'a partida foi jogada toque a toque');
  await checkEndScreen(party, 6);

  await party.host.page.locator('.fim__nova').click();
  for (const device of party.all) {
    await device.page.waitForSelector(LOBBY, { timeout: WAIT_MS });
    assert.deepEqual(await roster(device), names, 'nova partida: todo mundo de volta na sala');
    assert.equal(new URL(device.page.url()).searchParams.get('sala'), party.code);
  }
});

test('cinco jogadores até o fim: um convidado e depois o dono da mesa recarregam no meio da mão e o jogo segue', { timeout: 300000 }, async () => {
  const party = await gather(['Ana', 'Bia', 'Caio', 'Duda', 'Enzo']);
  await start(party, 6);
  const duda = party.guests[2];

  let guestReloaded = false;
  let hostReloaded = false;
  await playToTheEnd(party.all, seeded(11), async (pending, count) => {
    if (!guestReloaded && count >= 3 && pending !== duda) {
      guestReloaded = await reloadGuest(duda);
    } else if (guestReloaded && !hostReloaded && count >= 9 && pending !== party.host) {
      // The host's device is the server: the room comes back from its storage with the same code, and
      // everybody else finds it again without doing anything.
      await party.host.page.reload();
      await party.host.page.waitForSelector(TABLE, { timeout: WAIT_MS });
      assert.equal(new URL(party.host.page.url()).searchParams.get('sala'), party.code, 'a mesa volta com o mesmo código');
      hostReloaded = true;
    }
  });
  assert.ok(guestReloaded && hostReloaded, 'as duas recargas aconteceram durante a partida');
  await checkEndScreen(party, 6);
});

test('quatro jogadores em duplas pela interface: o dono escolhe o 2x2, troca as duplas, e a partida vai até a dupla campeã', { timeout: 300000 }, async () => {
  const table = await openTable('Ana');
  // The format is picked before anybody arrives: from then on the table seats four and the start button
  // says how many are still missing.
  await table.host.page.getByRole('radio', { name: '2x2 em duplas, 4 na mesa' }).click();
  await table.host.page.waitForSelector('.modo__op[data-modo="duplas"][aria-checked="true"]', { timeout: WAIT_MS });
  assert.equal(await table.host.page.locator('.cadeiras .rot').textContent(), '1 de 4 cadeiras');
  assert.equal(await table.host.page.locator('.sala__comecar').isDisabled(), true, 'sozinho não dá pra começar um 2x2');
  assert.equal(await table.host.page.locator('.sala__comecar .btn__sub').textContent(), 'o 2x2 em duplas é com 4: faltam três');

  // Seats alternate sides, so the lobby reads pair by pair: Ana with Caio, Bia with Duda.
  const party = await joinGuests(table, ['Bia', 'Caio', 'Duda'], ['Ana', 'Caio', 'Bia', 'Duda']);
  for (const device of party.all) {
    await device.page.waitForSelector('.modo__op[data-modo="duplas"][aria-checked="true"]', { timeout: WAIT_MS });
    assert.equal(await device.page.locator('.cadeiras .rot').textContent(), '4 de 4 cadeiras', `${device.name} vê a mesa cheia`);
    assert.deepEqual(await device.page.locator('.dupla-cab .rot').allTextContents(), ['dupla 1', 'dupla 2'], `${device.name} vê a sala dividida em duas duplas`);
  }
  const guest = party.guests[0];
  assert.equal(await guest.page.locator('.modo__op:not(:disabled)').count(), 0, 'convidado não escolhe o formato');
  assert.equal(await guest.page.locator('.trocar').isVisible(), false, 'convidado não troca as duplas');

  // One press rotates the three seats after the host's, so the three pairings can be cycled through.
  await party.host.page.getByRole('button', { name: 'Trocar as duplas' }).click();
  for (const device of party.all) {
    await device.page.waitForFunction(
      (names) => Array.from(document.querySelectorAll('.lista .lista__txt'), (name) => name.textContent).join('|') === names,
      'Ana|Duda|Caio|Bia',
      { timeout: WAIT_MS },
    );
  }
  const pairs = await pairsFromLobby(party.host);
  assert.deepEqual(pairs, [['Ana', 'Duda'], ['Caio', 'Bia']], 'as duplas trocaram na mesa inteira');
  assert.equal(await party.host.page.locator('.sala__comecar .btn__txt').textContent(), 'Começar 2 contra 2');
  assert.equal(await party.host.page.locator('.aviso-impar').textContent(), '4 na mesa: 2 contra 2. Você joga com quem senta na sua frente.');

  await start(party, 6);
  await checkPairMarks(party, pairs);

  let checks = 0;
  const taps = await playToTheEnd(party.all, seeded(7), async (_pending, count) => {
    // The marks and the shared score hold up while the match runs, not only at the first deal.
    if (count < (checks + 1) * 8) return;
    checks += 1;
    await checkPairMarks(party, pairs);
  });
  assert.ok(checks >= 1, 'as duplas foram conferidas no meio da partida');
  assert.ok(taps >= 8, 'a partida foi jogada toque a toque');
  await checkEndScreenPairs(party, 6, pairs);
});

test('1x1 pela interface: dois jogadores, mano a mano, até o fim', { timeout: 300000 }, async () => {
  const table = await openTable('Lara');
  await table.host.page.getByRole('radio', { name: '1x1, 2 na mesa' }).click();
  await table.host.page.waitForSelector('.modo__op[data-modo="1x1"][aria-checked="true"]', { timeout: WAIT_MS });
  assert.equal(await table.host.page.locator('.sala__comecar .btn__sub').textContent(), 'o 1x1 é com 2: falta um');

  const party = await joinGuests(table, ['Nina'], ['Lara', 'Nina']);
  for (const device of party.all) {
    await device.page.waitForSelector('.modo__op[data-modo="1x1"][aria-checked="true"]', { timeout: WAIT_MS });
    assert.equal(await device.page.locator('.cadeiras .rot').textContent(), '2 de 2 cadeiras', `${device.name} vê a mesa de dois`);
    assert.equal(await device.page.locator('.dupla-cab').count(), 0, 'no 1x1 a lista não tem duplas');
  }
  assert.equal(await party.host.page.locator('.trocar').isVisible(), false, 'não tem dupla pra trocar no 1x1');
  assert.equal(await party.host.page.locator('.sala__comecar .btn__txt').textContent(), 'Começar 1 contra 1');
  assert.equal(await party.host.page.locator('.aviso-impar').textContent(), '2 na mesa: mano a mano. Sem dupla, sem dó: um contra o outro.');

  await start(party, 6);
  for (const device of party.all) {
    const plates = await platesOf(device);
    assert.equal(plates.length, 2, `${device.name} vê as duas chapas`);
    assert.deepEqual(plates.filter((plate) => plate.myPair), [], 'no 1x1 cada um joga por si: sem marca de dupla');
    assert.deepEqual(plates.map((plate) => plate.pair), [null, null], 'nenhuma chapa tem faixa de dupla');
  }

  const taps = await playToTheEnd(party.all, seeded(29));
  assert.ok(taps >= 6, 'a partida foi jogada toque a toque');
  await checkEndScreen(party, 6);
});

test('um código que não existe leva à tela "não achei essa mesa", com caminho de volta', { timeout: 60000 }, async () => {
  const device = await openDevice('Zeca');
  await device.page.goto(servers.appUrl);
  await device.page.fill('input[name="nome"]', 'Zeca');
  await device.page.fill('input[name="codigo"]', 'zz zz99');
  await device.page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await device.page.waitForSelector('.app--aviso[data-erro="not-found"]', { timeout: WAIT_MS });
  assert.equal(await device.page.locator('.aviso__titulo').textContent(), 'Não achei essa mesa');
  await device.page.getByRole('button', { name: 'Voltar pro início' }).click();
  await device.page.waitForSelector('.app--inicio', { timeout: WAIT_MS });
  assert.equal(await device.page.inputValue('input[name="nome"]'), 'Zeca', 'o nome fica guardado');
  assert.equal(new URL(device.page.url()).search, '', 'o endereço não aponta mais pra mesa que não existe');
});

test('o som desligado continua desligado depois de recarregar, e fechar a mesa leva de volta ao início', { timeout: 60000 }, async () => {
  const device = await openDevice('Lia');
  await device.page.goto(servers.appUrl);
  await device.page.fill('input[name="nome"]', 'Lia');
  await device.page.getByRole('button', { name: 'Abrir uma mesa' }).click();
  await device.page.waitForSelector(LOBBY, { timeout: WAIT_MS });
  await device.page.waitForURL(/\?sala=[A-Z2-9]{6}$/, { timeout: WAIT_MS });
  const address = device.page.url();
  const sound = device.page.locator('.barra .icone-btn[aria-pressed]');
  assert.equal(await sound.getAttribute('aria-pressed'), 'true', 'o som começa ligado');
  await sound.click();
  assert.equal(await sound.getAttribute('aria-pressed'), 'false');

  await device.page.reload();
  await device.page.waitForSelector(LOBBY, { timeout: WAIT_MS });
  assert.equal(device.page.url(), address, 'quem abriu a mesa volta pra mesma mesa');
  assert.deepEqual(await roster(device), ['Lia']);
  assert.equal(await sound.getAttribute('aria-pressed'), 'false', 'a escolha do som fica guardada');

  await device.page.getByRole('button', { name: 'Sair da mesa' }).click();
  await device.page.getByRole('button', { name: 'Fechar a mesa' }).click();
  await device.page.waitForSelector('.app--inicio', { timeout: WAIT_MS });
  assert.equal(new URL(device.page.url()).search, '', 'o endereço deixa de apontar pra mesa fechada');
});

test('nenhuma página registrou erro no console, exceção, requisição falha ou 404', () => {
  assert.ok(devices.length >= 10);
  for (const device of devices) assert.deepEqual(device.errors, [], `erros na página de ${device.name}`);
});
