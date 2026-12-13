// The waiting room: the room code on enamel plates, the invite (copy the link, or send it straight to the
// group), the format the table plays, who has arrived, how many points the match goes to, and the button
// that starts it. The host's controls (format, points, pairs, removing somebody, starting) are shown
// read-only or not at all to everybody else.

import { TARGET_OPTIONS } from '../engine/game.js';
import { DEFAULT_MODE, ROOM_MODES, canStart, modeRule, playersMissing } from '../net/modes.js';
import { append, button, el, setAttr, setText, svg, syncKeyed } from './dom.js';
import { connectionText } from './avisos.js';
import { estrela, icone } from './icones.js';

/** @typedef {import('../net/types.js').RoomSnapshot} RoomSnapshot */
/** @typedef {import('../net/types.js').Member} Member */
/** @typedef {import('../net/types.js').TargetScore} TargetScore */
/** @typedef {import('../net/types.js').RoomMode} RoomMode */
/** @typedef {import('../net/modes.js').ModeRule} ModeRule */
/**
 * One line of the roster: a pair's heading, somebody at the table, or a chair nobody has taken yet.
 * @typedef {{ kind: 'dupla', pair: number } | { kind: 'quem', member: Member, seat: number }
 *   | { kind: 'vaga', slot: number, free: number }} RosterRow
 */

/**
 * @typedef {Object} LobbyCallbacks
 * @property {() => void} onLeave the owner confirms and leaves
 * @property {() => void} onStart
 * @property {(member: Member) => void} onKick the owner confirms and removes
 * @property {(target: TargetScore) => void} onTarget
 * @property {(mode: RoomMode) => void} onMode
 * @property {() => void} onSwapTeams rotates the pairs of a `duplas` table
 * @property {() => void} onHowTo
 * @property {() => void} onToggleSound
 */
/**
 * @typedef {Object} Lobby
 * @property {HTMLElement} el
 * @property {(snapshot: RoomSnapshot, busy: boolean) => void} update `busy`: an intent of mine is in flight
 * @property {(on: boolean) => void} setSound
 * @property {() => void} destroy
 */

const COPIED_MS = 2200;
/** What goes in the invite message: each format is a different night out. */
const INVITE_TEXT = /** @type {Readonly<Record<RoomMode, string>>} */ ({
  todos: 'Bora de truco? Aqui é cada um por si, sem dupla. Entra na mesa:',
  '1x1': 'Bora de truco? Mano a mano, só nós dois. Entra na mesa:',
  duplas: 'Bora de truco? 2 contra 2, em duplas. Entra na mesa:',
});
/** What the chips of the format selector shout. The small line under them is counted from `MODE_RULES`. */
const MODE_WORDS = /** @type {Readonly<Record<RoomMode, string>>} */ ({ '1x1': '1x1', duplas: '2x2', todos: 'todos' });
const COUNT_WORDS = ['Nenhuma', 'Uma', 'Duas', 'Três', 'Quatro', 'Cinco', 'Seis'];
const MISSING_WORDS = ['ninguém', 'um', 'dois', 'três', 'quatro', 'cinco'];

/** @param {ModeRule} rule @returns {string} how many players this format wants, in a chip-sized line */
function seatsNote(rule) {
  return rule.minPlayers === rule.maxPlayers ? `${rule.minPlayers} na mesa` : `de ${rule.minPlayers} a ${rule.maxPlayers}`;
}

/** @param {string} code @returns {string} the link that brings somebody to this room */
export function inviteUrl(code) {
  const url = new URL(location.href);
  url.search = `?sala=${code}`;
  url.hash = '';
  return url.href;
}

/** @param {string} text @returns {Promise<boolean>} */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard permission (or no secure context): the old way still works in most browsers.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

/** The system share sheet where there is one; a WhatsApp link everywhere else.
 * @param {string} code @param {RoomMode} mode */
async function shareInvite(code, mode) {
  const url = inviteUrl(code);
  const text = INVITE_TEXT[mode];
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: 'Truco Ímpar', text, url });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`, '_blank', 'noopener');
}

/**
 * Chairs around a little table, clockwise from the top: as many as the format seats.
 * @param {number} taken
 * @param {number} total
 * @returns {SVGSVGElement}
 */
function chairs(taken, total) {
  const dots = Array.from({ length: total }, (_, index) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
    const x = (14 + Math.cos(angle) * 10.3).toFixed(1);
    const y = (14 + Math.sin(angle) * 10.3).toFixed(1);
    return index < taken ? `<circle class="cheia" cx="${x}" cy="${y}" r="2.9"/>` : `<circle class="vaga-c" cx="${x}" cy="${y}" r="2.3"/>`;
  }).join('');
  return svg('0 0 28 28', `<circle class="tampo" cx="14" cy="14" r="5"/>${dots}`);
}

/**
 * @param {RoomMode} mode
 * @param {number} count seated players
 * @returns {string} what the start button says when the table is ready
 */
function startWords(mode, count) {
  if (mode === 'duplas') return 'Começar 2 contra 2';
  if (mode === '1x1') return 'Começar 1 contra 1';
  return `Começar com ${count}`;
}

/**
 * Why the start button is off: a format wants an exact number of players, so say which way the table is off.
 * @param {ModeRule} rule
 * @param {number} missing players still needed; negative when there are more than the format takes
 * @returns {string}
 */
function blockedWords(rule, missing) {
  if (rule.mode === 'todos') return `precisa de pelo menos ${rule.minPlayers} na mesa`;
  if (missing > 0) return `o ${rule.label.toLowerCase()} é com ${rule.minPlayers}: falta${missing > 1 ? 'm' : ''} ${MISSING_WORDS[missing] ?? missing}`;
  return `o ${rule.label.toLowerCase()} é com ${rule.maxPlayers}: tem ${MISSING_WORDS[-missing] ?? -missing} a mais`;
}

/**
 * The roster, in the order it is read: in `duplas` grouped under each pair (seats alternate, so the pairs
 * are the even and the odd seats), everywhere else the join order with one line for the free chairs.
 * @param {Member[]} members
 * @param {ModeRule} rule
 * @returns {RosterRow[]}
 */
function rosterRows(members, rule) {
  const players = members.filter((member) => member.role === 'player');
  const others = members.filter((member) => member.role !== 'player');
  if (!rule.pairs) {
    /** @type {RosterRow[]} */
    const rows = members.map((member, seat) => ({ kind: 'quem', member, seat }));
    const free = rule.seats - players.length;
    if (free > 0) rows.push({ kind: 'vaga', slot: 0, free });
    return rows;
  }
  /** @type {RosterRow[]} */
  const rows = [];
  for (const pair of [0, 1]) {
    rows.push({ kind: 'dupla', pair });
    for (let seat = pair; seat < rule.seats; seat += 2) {
      const member = players[seat];
      if (member) rows.push({ kind: 'quem', member, seat });
      else rows.push({ kind: 'vaga', slot: seat, free: 1 });
    }
  }
  // Anybody seated beyond the pairs (a format that just shrank) still has to appear, right after them.
  const left = [...players.slice(rule.seats), ...others];
  return rows.concat(left.map((member) => ({ kind: 'quem', member, seat: members.indexOf(member) })));
}

/**
 * @param {LobbyCallbacks} callbacks
 * @returns {Lobby}
 */
export function createLobby(callbacks) {
  /** @type {RoomSnapshot | null} */
  let last = null;
  let copiedTimer = 0;

  // ---- top bar
  const leave = button('icone-btn', 'Sair da mesa');
  leave.appendChild(icone('voltar'));
  leave.addEventListener('click', callbacks.onLeave);
  const help = button('icone-btn', 'Como se joga');
  help.appendChild(icone('ajuda'));
  help.addEventListener('click', callbacks.onHowTo);
  const sound = button('icone-btn', 'Som');
  sound.addEventListener('click', callbacks.onToggleSound);
  const bar = append(el('header', 'barra'), leave, el('h1', 'barra__titulo', 'Mesa aberta'), help, sound);

  const trouble = el('p', 'faixa');
  trouble.setAttribute('role', 'status');
  trouble.hidden = true;

  // ---- code and invite
  const plates = el('div', 'codigo__chapas');
  plates.setAttribute('role', 'img');
  const code = append(el('section', 'codigo'), el('span', 'rot', 'Código da mesa'), plates);
  code.setAttribute('aria-label', 'Código da mesa');
  const copyLabel = el('span', 'btn__txt', 'Copiar link');
  const copy = button('btn btn--giz btn--linha');
  append(copy, icone('copiar'), copyLabel);
  const share = button('btn btn--anil btn--linha');
  append(share, icone('enviar'), el('span', 'btn__txt', 'Mandar no zap'));
  const said = el('p', 'so-leitor');
  said.setAttribute('aria-live', 'polite');
  copy.addEventListener('click', async () => {
    if (last === null) return;
    const copied = await copyText(inviteUrl(last.room.code));
    setText(copyLabel, copied ? 'Link copiado!' : 'Copie o código');
    setText(said, copied ? 'Link copiado. Agora é só colar no grupo.' : 'Não deu pra copiar o link. Passe o código da mesa.');
    clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => setText(copyLabel, 'Copiar link'), COPIED_MS);
  });
  share.addEventListener('click', () => {
    if (last !== null) shareInvite(last.room.code, last.room.settings.mode ?? DEFAULT_MODE);
  });

  // ---- roster
  const chairsBox = el('span', 'cadeiras');
  const chairsText = el('span', 'rot');
  const list = el('ol', 'lista');

  // ---- what the table plays: 1x1, duplas or everybody for themselves
  const modeOptions = el('div', 'modo__ops');
  modeOptions.setAttribute('role', 'radiogroup');
  modeOptions.setAttribute('aria-label', 'Como vai ser a partida');
  const modeLock = icone('cadeado');
  const modeHead = append(el('div', 'modo__cab'), el('span', 'rot', 'Como vai ser'), modeLock);
  const mode = append(el('div', 'modo'), modeHead, modeOptions);
  for (const value of /** @type {readonly RoomMode[]} */ (ROOM_MODES)) {
    const rule = modeRule(value);
    const option = button('modo__op');
    append(option, el('b', '', MODE_WORDS[value]), el('small', '', seatsNote(rule)));
    option.dataset.modo = value;
    option.setAttribute('role', 'radio');
    option.setAttribute('aria-label', `${rule.label}, ${seatsNote(rule)}`);
    option.addEventListener('click', () => callbacks.onMode(value));
    modeOptions.appendChild(option);
  }

  const swap = button('trocar');
  append(swap, icone('trocar'), el('span', '', 'Trocar as duplas'));
  swap.addEventListener('click', callbacks.onSwapTeams);

  const targetOptions = el('div', 'alvo__ops');
  const targetLock = icone('cadeado');
  const target = append(el('div', 'alvo'), el('span', 'alvo__rot', 'Partida até'), targetOptions, append(el('span', 'alvo__un'), document.createTextNode('pontos'), targetLock));
  targetOptions.setAttribute('role', 'radiogroup');
  targetOptions.setAttribute('aria-label', 'Partida até quantos pontos');
  for (const value of TARGET_OPTIONS) {
    const option = button('alvo__op');
    option.textContent = String(value);
    option.dataset.alvo = String(value);
    option.setAttribute('role', 'radio');
    option.addEventListener('click', () => callbacks.onTarget(/** @type {TargetScore} */ (value)));
    targetOptions.appendChild(option);
  }
  const roster = append(
    el('section', 'lousa'),
    append(el('div', 'lousa__cab lousa__cab--sala'), el('h2', '', 'Na mesa'), append(chairsBox, chairsText)),
    mode,
    target,
    list,
    swap,
  );

  const hintStrong = el('b');
  const hintRest = el('span');
  const hint = append(el('p', 'aviso-impar'), estrela(), append(el('span'), hintStrong, hintRest));
  hint.setAttribute('aria-live', 'polite');

  // ---- start
  const startLabel = el('span', 'btn__txt');
  const startNote = el('span', 'btn__sub');
  const start = button('btn sala__comecar');
  append(start, startLabel, startNote);
  start.addEventListener('click', callbacks.onStart);
  const waiting = el('p', 'sala__espera');
  const foot = append(el('div', 'sala__fim'), start, waiting);

  const main = append(el('main', 'sala'), trouble, code, append(el('div', 'sala__acoes'), copy, share, said), roster, hint, foot);
  const root = append(el('div', 'app app--sala'), el('div', 'luz'), bar, main);

  /** @param {RosterRow} row @returns {HTMLElement} */
  function createRow(row) {
    if (row.kind === 'dupla') {
      const item = append(el('li', 'dupla-cab'), el('span', 'dupla-marca'), el('span', 'rot', `dupla ${row.pair + 1}`));
      item.dataset.dupla = String(row.pair);
      return item;
    }
    if (row.kind === 'vaga') {
      return append(el('li', 'vago'), el('span', 'lista__n'), el('span', 'lista__nome'), el('span', 'pronto', 'esperando…'));
    }
    const { member } = row;
    const name = append(el('span', 'lista__nome'), el('span', 'lista__txt'), el('small'));
    const kick = button('icone-btn lista__tirar');
    kick.appendChild(icone('fechar'));
    kick.addEventListener('click', () => {
      const current = last?.room.members.find((other) => other.id === member.id);
      if (current) callbacks.onKick(current);
    });
    return append(el('li'), el('span', 'lista__n'), name, el('span', 'lista__estado'), kick);
  }

  /** @param {HTMLElement} item @param {RosterRow} row */
  function updateRow(item, row) {
    if (last === null || row.kind === 'dupla') return;
    if (row.kind === 'vaga') {
      const free = row.free;
      setText(/** @type {HTMLElement} */ (item.children[1]), free === 1 ? 'Uma cadeira vaga' : `${COUNT_WORDS[free]} cadeiras vagas`);
      return;
    }
    const { member, seat } = row;
    const [number, name, state, kick] = /** @type {HTMLElement[]} */ (Array.from(item.children));
    const playing = member.role === 'player';
    setText(number, playing ? String(seat + 1) : '·');
    setText(/** @type {HTMLElement} */ (name.firstElementChild), member.name);
    setText(/** @type {HTMLElement} */ (name.lastElementChild), member.id === last.you.id ? 'você' : '');
    const kind = member.isHost ? 'dono' : !member.connected ? 'caiu' : playing ? 'chegou' : 'fila';
    if (state.dataset.tipo !== kind) {
      state.dataset.tipo = kind;
      state.className = kind === 'dono' ? 'lista__estado selo-dono' : 'lista__estado pronto';
      const words = { dono: 'dono da mesa', caiu: 'caiu', chegou: 'chegou', fila: 'na fila' }[kind];
      state.replaceChildren(...(kind === 'chegou' ? [icone('check')] : kind === 'caiu' ? [icone('sem-sinal')] : []), document.createTextNode(words));
    }
    kick.hidden = !last.you.isHost || member.id === last.you.id;
    setAttr(kick, 'aria-label', `Tirar ${member.name} da mesa`);
  }

  return {
    el: root,
    update(snapshot, busy) {
      last = snapshot;
      const { room, you } = snapshot;
      const players = room.members.filter((member) => member.role === 'player');
      const count = players.length;
      const host = room.members.find((member) => member.isHost);
      const targetScore = room.settings.targetScore;
      const roomMode = room.settings.mode ?? DEFAULT_MODE;
      const rule = modeRule(roomMode);
      const ready = canStart(roomMode, count);
      const missing = playersMissing(roomMode, count);
      const online = snapshot.connection === 'online';

      const problem = connectionText(snapshot);
      trouble.hidden = problem === null;
      setText(trouble, problem ?? '');

      if (plates.dataset.codigo !== room.code) {
        plates.dataset.codigo = room.code;
        plates.replaceChildren(...[...room.code].map((letter) => el('span', '', letter)));
        setAttr(plates, 'aria-label', [...room.code].join(' '));
      }

      const seatsKey = `${count}/${rule.seats}`;
      if (chairsBox.dataset.n !== seatsKey) {
        chairsBox.dataset.n = seatsKey;
        chairsBox.querySelector('svg')?.remove();
        chairsBox.prepend(chairs(count, rule.seats));
      }
      setText(chairsText, `${count} de ${rule.seats} cadeiras`);

      syncKeyed(list, rosterRows(room.members, rule),
        (row) => (row.kind === 'quem' ? row.member.id : `_${row.kind}${row.kind === 'dupla' ? row.pair : row.slot}`),
        createRow, updateRow);

      for (const option of Array.from(modeOptions.children)) {
        if (!(option instanceof HTMLButtonElement)) continue;
        const chosen = option.dataset.modo === roomMode;
        setAttr(option, 'aria-checked', chosen ? 'true' : 'false');
        option.disabled = !you.isHost || busy || !online;
      }
      setAttr(mode, 'data-fixo', !you.isHost);
      modeLock.style.display = you.isHost ? 'none' : '';
      setAttr(mode, 'title', you.isHost ? null : 'Quem escolhe é o dono da mesa');

      // Pairs can only be shuffled once there are people to shuffle: the host presses it to cycle them.
      swap.hidden = !you.isHost || !rule.pairs || count < 3;
      swap.disabled = busy || !online;

      for (const option of Array.from(targetOptions.children)) {
        if (!(option instanceof HTMLButtonElement)) continue;
        const chosen = option.dataset.alvo === String(targetScore);
        setAttr(option, 'aria-checked', chosen ? 'true' : 'false');
        option.disabled = !you.isHost || busy || !online;
      }
      setAttr(target, 'data-fixo', !you.isHost);
      targetLock.style.display = you.isHost ? 'none' : '';
      setAttr(target, 'title', you.isHost ? null : 'Quem escolhe é o dono da mesa');

      if (roomMode === 'duplas') {
        const faltam = missing === 1 ? 'falta um' : missing > 1 ? `faltam ${MISSING_WORDS[missing] ?? missing}` : 'tem gente demais';
        setText(hintStrong, ready ? '4 na mesa: 2 contra 2.' : `${count} na mesa: ${faltam}.`);
        setText(hintRest, ready ? ' Você joga com quem senta na sua frente.' : ' Em duplas, você joga com quem senta na sua frente.');
      } else if (roomMode === '1x1') {
        setText(hintStrong, ready ? '2 na mesa: mano a mano.' : 'Falta um pra jogar.');
        setText(hintRest, ready ? ' Sem dupla, sem dó: um contra o outro.' : ' Manda o link e chama quem topa um contra um.');
      } else if (count < 2) {
        setText(hintStrong, 'Sozinho não dá truco.');
        setText(hintRest, ' Manda o link no grupo e espera a turma chegar.');
      } else if (count % 2 === 1) {
        setText(hintStrong, `${count} na mesa: número ímpar, pode começar.`);
        setText(hintRest, ' Aqui não tem dupla: é cada um por si.');
      } else {
        setText(hintStrong, `${count} na mesa: já dá jogo.`);
        setText(hintRest, ' Aqui não tem dupla, nem com número par: é cada um por si.');
      }

      start.hidden = !you.isHost;
      waiting.hidden = you.isHost;
      if (you.isHost) {
        setText(startLabel, ready ? startWords(roomMode, count) : 'Esperando a turma');
        setText(startNote, ready ? `partida até ${targetScore} pontos` : blockedWords(rule, missing));
        start.disabled = !ready || busy || !online;
      } else {
        setText(waiting, you.role === 'spectator'
          ? 'A mesa lotou: você entra assim que vagar uma cadeira.'
          : `Esperando ${host ? host.name : 'o dono da mesa'} começar a partida…`);
      }
    },
    setSound(on) {
      sound.replaceChildren(icone(on ? 'som' : 'mudo'));
      setAttr(sound, 'aria-pressed', on ? 'true' : 'false');
      setAttr(sound, 'aria-label', on ? 'Som ligado: tocar pra desligar' : 'Som desligado: tocar pra ligar');
    },
    destroy() {
      clearTimeout(copiedTimer);
    },
  };
}
