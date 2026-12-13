// The state gallery: mounts the REAL screens with fixture snapshots, one state per URL.
//   galeria.html                      → index of every state
//   galeria.html?estado=7-jogadores   → that state (add &relogio=vivo to let the countdown run, or
//                                       &passo=ultimo to render only the last snapshot of a sequence)
//   galeria.html?estado=sala-duplas   → the lobby instead of the table (every `sala-` state; `final-` ones
//                                       mount the match-end screen the same way)
// When the last snapshot is on screen the page sets data-pronto on <html>, which is what the test waits for.

import { createEnd } from '../../../app/js/ui/fim.js';
import { renderTable } from '../../../app/js/ui/mesa.js';
import { createLobby } from '../../../app/js/ui/sala.js';
import { ESTADOS, montarEstado, telaDoEstado } from './galeria-estados.js';

const params = new URLSearchParams(location.search);
const nome = params.get('estado');
const container = /** @type {HTMLElement} */ (document.getElementById('mesa'));

/** @param {number} ms */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function index() {
  const list = document.createElement('main');
  list.className = 'galeria';
  const title = document.createElement('h1');
  title.textContent = 'Galeria de estados';
  const note = document.createElement('p');
  note.textContent = 'A mesa de verdade, com fotos montadas pelo motor do jogo.';
  list.append(title, note);
  for (const estado of ESTADOS) {
    const link = document.createElement('a');
    link.href = `?estado=${encodeURIComponent(estado)}`;
    link.textContent = estado;
    list.appendChild(link);
  }
  container.replaceWith(list);
}

/**
 * The screens outside the table live in telas.css, which the table itself does not need.
 * @param {string} href
 * @returns {Promise<void>}
 */
function loadStyles(href) {
  return new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.addEventListener('load', () => resolve());
    link.addEventListener('error', () => resolve());
    document.head.appendChild(link);
  });
}

/**
 * The lobby, with its host-only controls wired to the same intent log as the table.
 * @param {string} estado
 */
async function showLobby(estado) {
  const { snapshots } = montarEstado(estado);
  await loadStyles('../../../app/css/telas.css');
  /** @type {unknown[][]} */
  const intents = [];
  Object.assign(window, { intents });
  const lobby = createLobby({
    onLeave: () => intents.push(['leave']),
    onStart: () => intents.push(['start']),
    onKick: (member) => intents.push(['kick', member.id]),
    onTarget: (target) => intents.push(['target', target]),
    onMode: (mode) => intents.push(['mode', mode]),
    onSwapTeams: () => intents.push(['swapTeams']),
    onHowTo: () => intents.push(['howTo']),
    onToggleSound: () => intents.push(['sound']),
  });
  lobby.setSound(true);
  container.replaceChildren(lobby.el);
  for (const snapshot of snapshots) lobby.update(snapshot, false);
  document.title = `${estado} — galeria Truco Ímpar`;
}

/**
 * The end of a match: the final ranking, with the host's buttons wired to the same intent log.
 * @param {string} estado
 */
async function showEnd(estado) {
  const { snapshots } = montarEstado(estado);
  await loadStyles('../../../app/css/telas.css');
  /** @type {unknown[][]} */
  const intents = [];
  Object.assign(window, { intents });
  const end = createEnd({ onNewMatch: () => intents.push(['newMatch']), onLeave: () => intents.push(['leave']) });
  container.replaceChildren(end.el);
  for (const snapshot of snapshots) end.update(snapshot, false);
  document.title = `${estado} — galeria Truco Ímpar`;
}

/** @param {string} estado */
async function show(estado) {
  const { snapshots: all, pauseMs, tauntMs } = montarEstado(estado);
  const snapshots = params.get('passo') === 'ultimo' ? all.slice(-1) : all;
  const frozenAt = snapshots[snapshots.length - 1].receivedAt;
  let soundOn = true;
  /** @type {import('../../../app/js/ui/mesa.js').Table | null} */
  let table = null;
  /** Intents are only logged here; `window.intents` lets a test read them. @type {unknown[][]} */
  const intents = [];
  Object.assign(window, { intents });
  /** @type {import('../../../app/js/ui/mesa.js').TableCallbacks} */
  const callbacks = {
    onPlay: (card) => intents.push(['play', card]),
    onRaise: () => intents.push(['raise']),
    onRespond: (accept) => intents.push(['respond', accept]),
    onTaunt: (tauntId) => intents.push(['taunt', tauntId]),
    onLeave: () => intents.push(['leave']),
    onToggleSound: () => {
      soundOn = !soundOn;
      table?.setSound(soundOn);
      intents.push(['sound', soundOn]);
    },
  };
  const options = { tauntMs, now: params.get('relogio') === 'vivo' ? undefined : () => frozenAt };
  for (const [step, snapshot] of snapshots.entries()) {
    if (step > 0 && pauseMs(step) > 0) await pause(pauseMs(step));
    table = renderTable(container, snapshot, callbacks, options);
  }
  document.title = `${estado} — galeria Truco Ímpar`;
}

const tela = nome === null ? null : telaDoEstado(nome);
if (nome === null) index();
else if (tela === 'sala') await showLobby(nome);
else if (tela === 'fim') await showEnd(nome);
else await show(nome);
document.documentElement.dataset.pronto = '1';
