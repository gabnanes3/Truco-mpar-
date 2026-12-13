// Turns a RoomSnapshot into what the table shows. Pure: no DOM, no clock. Every rule comes from the engine
// view; the only thing derived here is which card is leading the round on the table.

import { isManilha, strength } from '../engine/cards.js';
import { SEGREDO, grito, lista, maiuscula, nomeDaCarta, nomeDoTime, pontos } from './textos.js';

/** @typedef {import('../net/types.js').RoomSnapshot} RoomSnapshot */
/** @typedef {import('../engine/types.js').View} View */
/** @typedef {import('../engine/types.js').ViewHand} ViewHand */
/** @typedef {import('../engine/types.js').ViewPlay} ViewPlay */
/** @typedef {import('../engine/types.js').ViewRound} ViewRound */
/** @typedef {import('./icones.js').NomeIcone} NomeIcone */

/**
 * One state tag inside a plate. `short` always fits; `long` is used where the plate is wide. For kind
 * 'tempo' the plate appends the seconds left to both.
 * @typedef {Object} TagModel
 * @property {'tempo' | 'pediu' | 'respondeu' | 'correu' | 'saiu' | 'caiu' | 'levou' | 'rodada' | 'aumento' | 'voce' | 'dupla'} kind
 * @property {string} short
 * @property {string} long
 * @property {'anil' | 'giz' | 'gema'} tone
 * @property {NomeIcone | null} icon
 */
/**
 * @typedef {Object} TableCardModel
 * @property {string} id
 * @property {boolean} manilha
 * @property {boolean} voided the player left the hand: the card no longer counts
 * @property {'ganhando' | 'levou' | null} mark the chalk ring: leading the open round, or won the closed one
 */
/**
 * @typedef {Object} SeatModel
 * @property {string} id
 * @property {string} name untrusted text
 * @property {number} score
 * @property {'ativo' | 'correu' | 'saiu'} state
 * @property {boolean} disconnected
 * @property {boolean} acting must act now: the yolk ring
 * @property {boolean} dealer
 * @property {number | null} pairMark which pair this seat belongs to, for the mark on the plate; null when
 *   nobody plays in pairs (every other mode leaves the plates exactly as they were)
 * @property {boolean} myPair the viewer's own pair: this seat is the viewer or the viewer's partner
 * @property {TagModel | null} tag
 * @property {TableCardModel | null} card the card in this player's slot
 * @property {boolean} waiting still has to play in the open round: the empty slot is outlined
 */
/** @typedef {{ state: 'ganha' | 'melou' | 'agora' | 'futura', who: string }} RoundCell */
/**
 * @typedef {Object} RaisePromptModel
 * @property {boolean} mustAnswer the viewer has to accept or run now
 * @property {string} who who is shouting, as the sign says it: "você pediu", "duda pediu", and in duplas the
 *   pair that is raising, "duda e marcão pediram" (untrusted text)
 * @property {string} word TRUCO, SEIS, NOVE or DOZE
 * @property {number} to hand value if somebody accepts
 * @property {string} acceptNote under "Aceitar"
 * @property {string} runNote under "Correr": in duplas running takes the partner along
 * @property {string} label the whole call in one sentence, for screen readers
 */
/**
 * @typedef {Object} ResultModel
 * @property {string} title
 * @property {string} detail
 * @property {number} value points scored (the winner's total at the end of a match)
 * @property {string} capText what the cap shows: "+3" for a hand, the final score for a match
 * @property {string} unit label on the cap
 * @property {boolean} mine the viewer won
 * @property {string} key changes when a different result is shown
 */
/** @typedef {{ tone: 'alerta' | 'calmo', icon: NomeIcone, text: string }} BannerModel */
/** @typedef {{ id: string, name: string, score: number, note: string, leader: boolean }} ScoreRow */
/** @typedef {{ parts: { text: string, strong: boolean }[], now: boolean }} LogLine */
/**
 * @typedef {Object} TableModel
 * @property {string} matchKey changes when the seats change (a different match)
 * @property {boolean} pairs the match is played by pairs, so results name a dupla and plates carry its mark
 * @property {boolean} spectator
 * @property {boolean} online
 * @property {string} code
 * @property {number} handNumber
 * @property {number} target
 * @property {RoundCell[]} rounds always three
 * @property {SeatModel} me the seat at the bottom (the first seat, for spectators)
 * @property {SeatModel[]} others clockwise from the bottom seat
 * @property {number} value hand value
 * @property {{ word: string, name: string } | null} raiser who made the last accepted raise
 * @property {string | null} vira
 * @property {string | null} manilha
 * @property {'minha' | 'outros' | 'parado'} turnMode
 * @property {string} turnLabel small label over the call ("vez de"), or empty
 * @property {string} turnCall
 * @property {boolean} myTurnToPlay
 * @property {{ id: string, manilha: boolean }[]} cards the viewer's hand
 * @property {boolean} playable
 * @property {string} emptyHand shown in place of the cards when there are none
 * @property {{ word: string, enabled: boolean, note: string } | null} raiseButton null for spectators
 * @property {string} hint one line under the hand
 * @property {NomeIcone | null} hintIcon
 * @property {RaisePromptModel | null} raise
 * @property {ResultModel | null} result
 * @property {BannerModel | null} banner
 * @property {boolean} canTaunt
 * @property {ScoreRow[]} scores
 * @property {LogLine[]} log
 */

/** @type {(kind: TagModel['kind'], short: string, extra?: Partial<TagModel>) => TagModel} */
const tag = (kind, short, extra = {}) => ({ kind, short, long: short, tone: 'anil', icon: null, ...extra });

/**
 * @param {RoomSnapshot} snapshot
 * @returns {TableModel | null} null while there is no match to show
 */
export function tableModel(snapshot) {
  const { game, room, you } = snapshot;
  if (game === null || game.players.length < 2) return null;

  const players = game.players;
  const hand = game.hand;
  const live = hand !== null && (game.phase === 'play' || game.phase === 'truco');
  const raise = live ? hand.raise : null;
  const myIndex = players.findIndex((player) => player.id === you.id);
  const spectator = you.role !== 'player' || myIndex === -1;
  const meId = spectator ? null : you.id;
  const online = snapshot.connection === 'online';
  const target = room.settings.targetScore;
  const connected = new Map(room.members.map((member) => [member.id, member.connected]));
  /** @param {string | null} id */
  const nameOf = (id) => players.find((player) => player.id === id)?.name ?? '';
  // Teams: in every mode but duplas each player is a team of one, so everything below reads the same as it
  // always did — a "team" result is that player's result.
  const pairs = game.teams.some((team) => team.length > 1);
  const myTeam = game.yourTeam;
  /** @type {Map<string, number>} */
  const teamById = new Map();
  game.teams.forEach((ids, team) => ids.forEach((id) => teamById.set(id, team)));
  /** @param {string | null} id @returns {number | null} */
  const teamOf = (id) => (id === null ? null : teamById.get(id) ?? null);
  /** @param {number | null} team @returns {readonly string[]} the team's players, in seat order */
  const idsOfTeam = (team) => (team === null ? [] : game.teams[team] ?? []);
  /** @param {number | null} team @returns {string[]} the names of the team's players, in seat order */
  const namesOfTeam = (team) => idsOfTeam(team).map((id) => nameOf(id));
  /** @param {number | null} team @returns {string} "Duda", or "a dupla de Duda e Marcão" */
  const teamName = (team) => nomeDoTime(namesOfTeam(team));
  /** @param {number | null} team @returns {string} the short way to name the side: "Duda", "Duda e Marcão" */
  const teamShort = (team) => lista(namesOfTeam(team));
  /**
   * The round tracker has room for about ten characters, and in duplas there are only ever two sides: the
   * viewer's and the other one. Spectators get the pairs numbered the way the lobby numbers them.
   * @param {number | null} team
   * @returns {string}
   */
  const teamTag = (team) => {
    if (!pairs) return namesOfTeam(team)[0] ?? '';
    if (team === null) return '';
    if (myTeam === null) return `dupla ${team + 1}`;
    return team === myTeam ? 'sua dupla' : 'a outra';
  };
  const pending = live ? (raise ? raise.waiting : hand.turn === null ? [] : [hand.turn]) : [];
  const onTable = hand === null ? null : roundOnTable(hand, live);
  const handWinner = !live && hand !== null && game.lastHand?.hand === hand.number ? game.lastHand : null;
  // The dealer of the hand on screen: the last one dealt in. Before the first deal, whoever is about to deal.
  const dealerId = hand === null ? game.dealer : hand.dealtIn[hand.dealtIn.length - 1] ?? null;

  /**
   * @param {View['players'][number]} player
   * @returns {SeatModel}
   */
  const seat = (player) => {
    const { id } = player;
    const mine = id === meId;
    const ran = hand !== null && hand.ran.includes(id);
    const play = onTable?.plays.find((entry) => entry.playerId === id);
    return {
      id,
      name: player.name,
      score: player.score,
      state: player.removed ? 'saiu' : ran ? 'correu' : 'ativo',
      disconnected: !player.removed && connected.get(id) === false,
      acting: !mine && pending.includes(id),
      dealer: !player.removed && dealerId === id,
      pairMark: pairs ? teamOf(id) : null,
      myPair: pairs && myTeam !== null && teamOf(id) === myTeam,
      tag: seatTag(player, mine),
      card: play && hand ? {
        id: play.card,
        manilha: isManilha(play.card, hand.manilha),
        voided: play.voided,
        mark: onTable?.marked === id ? (onTable.closed ? 'levou' : 'ganhando') : null,
      } : null,
      waiting: live && hand.alive.includes(id) && !play,
    };
  };

  /**
   * @param {View['players'][number]} player
   * @param {boolean} mine
   * @returns {TagModel | null}
   */
  const seatTag = (player, mine) => {
    const { id } = player;
    if (player.removed) return tag('saiu', 'saiu');
    if (hand !== null && hand.ran.includes(id)) return tag('correu', 'correu');
    if (raise !== null && !mine) {
      const word = grito(raise.value).toLowerCase();
      if (id === raise.caller) return tag('pediu', 'pediu', { long: `pediu ${word}`, tone: 'gema' });
      if (raise.answered.includes(id)) return tag('respondeu', 'ok', { long: 'respondeu', tone: 'giz', icon: 'cadeado' });
      if (raise.waiting.includes(id)) return tag('tempo', '', { long: 'responde', tone: 'gema' });
    }
    if (live && raise === null && hand.turn === id && !mine) return tag('tempo', '', { long: 'joga', tone: 'gema' });
    if (connected.get(id) === false) return tag('caiu', 'caiu', { icon: 'sem-sinal' });
    const team = teamOf(id);
    if (handWinner !== null && handWinner.winnerTeam !== null && handWinner.winnerTeam === team) {
      return tag('levou', 'levou', { long: `levou +${handWinner.value}`, tone: 'giz', icon: 'check' });
    }
    const won = hand === null ? -1 : hand.rounds.findIndex((round) => round.winnerTeam !== null && round.winnerTeam === team);
    if (won !== -1) return tag('rodada', `${won + 1}ª`, { tone: 'giz', icon: 'check' });
    if (hand !== null && hand.lastRaiser === id && hand.value > 1) {
      const word = grito(hand.value).toLowerCase();
      return tag('aumento', word, { long: `pediu ${word}`, tone: 'giz' });
    }
    if (mine) return tag('voce', 'você');
    // Nothing else to say about this seat: in duplas, saying it is my pair is the most useful thing there is.
    if (pairs && myTeam !== null && team === myTeam) return tag('dupla', 'dupla', { long: 'sua dupla', tone: 'giz' });
    return null;
  };

  const anchor = spectator ? 0 : myIndex;
  const ordered = players.map((_, step) => players[(anchor + step) % players.length]);
  const me = seat(ordered[0]);
  const iAmOut = meId !== null && me.state !== 'ativo';
  const myTurnToPlay = live && raise === null && hand.turn === meId && meId !== null;
  // The secrecy rule is what the line under the hand says to whoever has to answer, and to everybody while
  // nobody has answered yet.
  const secretHint = online && raise !== null && raise.myAnswer === null && (raise.mustAnswer || raise.answered.length === 0);

  /** @type {TableModel['turnMode']} */
  let turnMode = 'parado';
  let turnLabel = '';
  let turnCall = game.phase === 'over' ? 'Fim de partida' : hand === null ? 'Embaralhando…' : 'Próxima mão já vem';
  if (live && raise !== null) {
    turnMode = raise.mustAnswer ? 'minha' : 'outros';
    turnLabel = `de ${hand.value} pra ${raise.value}`;
    turnCall = raise.mustAnswer ? 'Responda!' : 'Esperando a mesa';
  } else if (live && hand.turn !== null) {
    turnMode = myTurnToPlay ? 'minha' : 'outros';
    turnLabel = myTurnToPlay ? '' : 'vez de';
    turnCall = myTurnToPlay ? 'Sua vez!' : nameOf(hand.turn);
  }

  return {
    matchKey: players.map((player) => player.id).join('|'),
    pairs,
    spectator,
    online,
    code: room.code,
    handNumber: hand?.number ?? game.handNumber,
    target,
    rounds: roundCells(hand, live, (round) => teamTag(round.winnerTeam)),
    me,
    others: ordered.slice(1).map(seat),
    value: hand?.value ?? 1,
    raiser: hand !== null && hand.lastRaiser !== null && hand.value > 1
      ? { word: grito(hand.value).toLowerCase(), name: nameOf(hand.lastRaiser) } : null,
    vira: hand?.vira ?? null,
    manilha: hand?.manilha ?? null,
    turnMode,
    turnLabel,
    turnCall,
    myTurnToPlay,
    cards: hand === null ? [] : hand.myCards.map((id) => ({ id, manilha: isManilha(id, hand.manilha) })),
    playable: myTurnToPlay && online,
    emptyHand: live && iAmOut ? 'Você correu. Na próxima mão você volta.' : '',
    raiseButton: spectator ? null : raiseButton(),
    hint: hint(),
    hintIcon: secretHint ? 'cadeado' : null,
    raise: raise === null || hand === null ? null : raisePrompt(hand, raise),
    result: result(),
    banner: banner(snapshot.connection),
    canTaunt: !spectator && online,
    scores: scoreRows(),
    log: hand === null ? [] : handLog(hand),
  };

  /** @returns {NonNullable<TableModel['raiseButton']>} */
  function raiseButton() {
    const next = hand?.nextValue ?? null;
    const word = hand === null ? grito(3) : grito(next);
    if (live && hand.canRaise && next !== null) return { word, enabled: online, note: `vale ${next}` };
    let note = 'na sua vez';
    if (!live) note = 'aguarde';
    else if (next === null) note = 'no teto';
    else if (iAmOut) note = 'você correu';
    else if (raise !== null) note = 'pedido na mesa';
    else if (hand.lastRaiser === meId) note = 'já é seu';
    else if (me.score === target - 1) note = 'falta 1 ponto';
    return { word, enabled: false, note };
  }

  /** @returns {string} */
  function hint() {
    if (!online) return 'Sem conexão. Suas cartas estão guardadas.';
    if (game?.phase === 'over') return 'Fim de partida.';
    if (!live) return hand === null ? 'Embaralhando as cartas…' : 'Embaralhando a próxima mão…';
    if (raise !== null) {
      if (secretHint) return SEGREDO;
      // One answer binds a whole team, so what is missing is counted in sides, not in people.
      const sides = new Set(raise.waiting.map(teamOf)).size;
      const left = sides === 1 ? 'Falta 1 resposta.' : `Faltam ${sides} respostas.`;
      if (raise.myAnswer !== null) return `${raise.myAnswer ? 'Você aceitou' : 'Você correu'}. ${left}`;
      if (pairs && meId !== null && raise.answered.includes(meId)) return `Sua dupla já respondeu. ${left}`;
      const names = raise.answered.map(nameOf);
      if (pairs && names.length > 0) return `${maiuscula(teamName(teamOf(raise.answered[0])))} já respondeu.`;
      if (names.length > 2) return `${names.length} já responderam. ${left}`;
      return `${lista(names)} já ${names.length === 1 ? 'respondeu' : 'responderam'}.`;
    }
    if (spectator) return '';
    if (iAmOut) return 'Você está fora desta mão.';
    return myTurnToPlay ? 'Toque na carta pra jogar' : 'Aguarde sua vez';
  }

  /**
   * @param {ViewHand} current
   * @param {NonNullable<ViewHand['raise']>} pendingRaise
   * @returns {RaisePromptModel}
   */
  function raisePrompt(current, pendingRaise) {
    const word = grito(pendingRaise.value);
    // A person shouts, but in duplas the raise belongs to the pair: both of them are on the hook for it.
    const callerIds = pairs ? idsOfTeam(pendingRaise.callerTeam) : [pendingRaise.caller];
    const callers = callerIds.map((id) => (id === meId ? 'você' : nameOf(id)));
    const who = `${lista(callers)} ${callers.length > 1 ? 'pediram' : 'pediu'}`;
    return {
      mustAnswer: pendingRaise.mustAnswer,
      who,
      word,
      to: pendingRaise.value,
      acceptNote: `vale ${pendingRaise.value}`,
      runNote: pairs ? 'a dupla sai' : 'fora da mão',
      label: `${callers[0] === 'você' ? maiuscula(who) : who} ${word.toLowerCase()}: a mão sobe de ${current.value} pra ${pendingRaise.value}.`,
    };
  }

  /** @returns {ResultModel | null} */
  function result() {
    if (game === null) return null;
    if (game.phase === 'over' && game.result !== null) {
      const team = game.result.winnerTeam;
      const winner = players.find((player) => teamOf(player.id) === team);
      const mine = myTeam !== null && team === myTeam;
      const alone = game.result.reason === 'abandon';
      return {
        title: mine
          ? `${pairs ? 'Sua dupla' : 'Você'} levou a partida!`
          : `${pairs ? `${maiuscula(teamShort(team))} levaram` : `${winner?.name ?? ''} levou`} a partida!`,
        detail: alone
          ? pairs ? 'A outra dupla saiu da mesa.' : 'Sobrou sozinho na mesa.'
          : `Chegou a ${pontos(winner?.score ?? 0)}.`,
        value: winner?.score ?? 0,
        capText: String(winner?.score ?? 0),
        unit: 'pontos',
        mine,
        key: `fim:${team}`,
      };
    }
    if (handWinner === null) return null;
    const { winnerTeam, value, reason } = handWinner;
    const mine = myTeam !== null && winnerTeam === myTeam;
    const gain = `+${pontos(value)}`;
    let detail = `Ganhou nas rodadas: ${gain}.`;
    if (reason === 'allRan') detail = `Ninguém encarou o pedido: ${gain}.`;
    else if (reason === 'lastStanding') detail = `Todo mundo correu: ${gain}.`;
    else if (reason === 'allTied') detail = 'Três rodadas empatadas. Ninguém pontua.';
    let title = 'Melou: ninguém levou.';
    if (winnerTeam !== null && mine) title = pairs ? 'Sua dupla levou a mão!' : 'Você levou a mão!';
    else if (winnerTeam !== null) title = pairs ? `${maiuscula(teamShort(winnerTeam))} levaram a mão.` : `${teamShort(winnerTeam)} levou a mão.`;
    return {
      title,
      detail,
      value,
      capText: value === 0 ? '0' : `+${value}`,
      unit: value === 1 ? 'ponto' : 'pontos',
      mine,
      key: `mao:${handWinner.hand}`,
    };
  }

  /** @returns {ScoreRow[]} */
  function scoreRows() {
    const best = Math.max(...players.map((player) => player.score));
    return [...players].sort((a, b) => b.score - a.score).map((player) => {
      let note = '';
      if (player.removed) note = 'saiu';
      else if (hand !== null && hand.ran.includes(player.id)) note = 'correu';
      else if (connected.get(player.id) === false) note = 'caiu';
      else if (player.id === meId) note = 'você';
      else if (pairs && myTeam !== null && teamOf(player.id) === myTeam) note = 'sua dupla';
      else if (player.id === dealerId) note = 'deu';
      return { id: player.id, name: player.name, score: player.score, note, leader: best > 0 && player.score === best };
    });
  }

  /**
   * The hand so far, told in order. Derived from the view alone, so it is always right after a reconnection.
   * @param {ViewHand} current
   * @returns {LogLine[]}
   */
  function handLog(current) {
    /** @type {LogLine[]} */
    const lines = [];
    /** @param {...(string | [string])} parts a one-item array marks a strong part */
    const say = (...parts) => {
      lines.push({ parts: parts.map((part) => (typeof part === 'string' ? { text: part, strong: false } : { text: part[0], strong: true })), now: false });
    };
    say([nameOf(dealerId)], ` deu as cartas. Vira ${nomeDaCarta(current.vira)}: a manilha é `, [current.manilha], '.');
    if (current.lastRaiser !== null && current.value > 1) {
      say([nameOf(current.lastRaiser)], ` pediu ${grito(current.value).toLowerCase()}! A mesa topou: vale ${current.value}.`);
    }
    for (const id of current.ran) {
      say([nameOf(id)], players.find((player) => player.id === id)?.removed ? ' saiu da partida.' : ' correu.');
    }
    current.rounds.forEach((round, index) => {
      if (round.winnerTeam === null) say(`Melou: a ${index + 1}ª rodada empatou.`);
      else say([pairs ? maiuscula(teamName(round.winnerTeam)) : nameOf(round.winner)], ` levou a ${index + 1}ª rodada.`);
    });
    for (const player of players) {
      if (!player.removed && connected.get(player.id) === false) say([player.name], ' caiu. A cadeira fica guardada.');
    }
    if (current.plays.length > 0) {
      const last = current.plays[current.plays.length - 1];
      say(`${current.rounds.length + 1}ª rodada: `, [nameOf(last.playerId)], ` jogou ${nomeDaCarta(last.card)}.`);
    }
    if (raise !== null) say([nameOf(raise.caller)], ` pediu ${grito(raise.value).toLowerCase()}! A mesa está respondendo.`);
    else if (live && current.turn !== null) {
      if (current.turn === meId) say(['Sua vez.']);
      else say('Vez de ', [nameOf(current.turn)], '.');
    } else if (handWinner !== null) {
      if (handWinner.winnerTeam === null) say('Ninguém levou a mão.');
      else {
        const quem = pairs ? maiuscula(teamName(handWinner.winnerTeam)) : namesOfTeam(handWinner.winnerTeam)[0] ?? '';
        say([quem], ` levou a mão: +${pontos(handWinner.value)}.`);
      }
    }
    lines[lines.length - 1].now = true;
    return lines;
  }
}

/**
 * The cards to show in the seats' slots: the open round, or, once the hand is over, the round that
 * decided it (so everybody can see what won).
 * @param {ViewHand} hand
 * @param {boolean} live
 * @returns {{ plays: ViewPlay[], marked: string | null, closed: boolean }}
 */
function roundOnTable(hand, live) {
  if (live || hand.plays.length > 0) return { plays: hand.plays, marked: live ? leading(hand) : null, closed: false };
  const last = hand.rounds[hand.rounds.length - 1];
  return last ? { plays: last.plays, marked: last.winner, closed: true } : { plays: [], marked: null, closed: true };
}

/**
 * @param {ViewHand} hand
 * @returns {string | null} who holds the single strongest counting card of the open round
 */
function leading(hand) {
  let best = -1;
  /** @type {string | null} */
  let leader = null;
  for (const play of hand.plays) {
    if (play.voided) continue;
    const power = strength(play.card, hand.manilha);
    if (power > best) {
      best = power;
      leader = play.playerId;
    } else if (power === best) {
      leader = null;
    }
  }
  return leader;
}

/**
 * @param {ViewHand | null} hand
 * @param {boolean} live
 * @param {(round: ViewRound) => string} whoWon the player, or the pair, that took the round
 * @returns {RoundCell[]}
 */
function roundCells(hand, live, whoWon) {
  return [0, 1, 2].map((index) => {
    const round = hand?.rounds[index];
    if (round) return round.winnerTeam === null ? { state: 'melou', who: 'melou' } : { state: 'ganha', who: whoWon(round) };
    return { state: live && hand !== null && index === hand.rounds.length ? 'agora' : 'futura', who: '' };
  });
}

/**
 * @param {RoomSnapshot['connection']} connection
 * @returns {BannerModel | null}
 */
export function banner(connection) {
  if (connection === 'reconnecting') return { tone: 'alerta', icon: 'sem-sinal', text: 'Caiu a conexão. Segura aí que sua cadeira tá guardada.' };
  if (connection === 'host-away') return { tone: 'alerta', icon: 'sem-sinal', text: 'Quem abriu a mesa sumiu. Esperando voltar…' };
  if (connection === 'connecting') return { tone: 'calmo', icon: 'sem-sinal', text: 'Conectando com a mesa…' };
  if (connection === 'closed') return { tone: 'alerta', icon: 'sem-sinal', text: 'A conexão com a mesa acabou.' };
  return null;
}

/**
 * Short public news for the announcement strip, from the events of a snapshot.
 * @param {RoomSnapshot} snapshot
 * @returns {string[]}
 */
export function eventNews(snapshot) {
  const players = snapshot.game?.players ?? [];
  const teams = snapshot.game?.teams ?? [];
  const pairs = teams.some((team) => team.length > 1);
  /** @param {string | null} id */
  const nameOf = (id) => players.find((player) => player.id === id)?.name ?? '';
  /** @param {number} team @returns {string} the player, or the pair that took it */
  const teamNames = (team) => lista((teams[team] ?? []).map(nameOf));
  /** @type {string[]} */
  const news = [];
  for (const event of snapshot.events) {
    if (event.type === 'trucoCalled') {
      news.push(`${nameOf(event.playerId)} pediu ${grito(event.value).toLowerCase()}!`);
    } else if (event.type === 'trucoResolved') {
      const ran = event.ran.map(nameOf);
      const caller = pairs ? teamNames(teams.findIndex((team) => team.includes(event.caller))) : nameOf(event.caller);
      if (event.accepted.length === 0) news.push(`Ninguém encarou. ${caller} ${pairs ? 'levam' : 'leva'} a mão.`);
      else if (ran.length === 0) news.push(`A mesa topou: vale ${event.value}.`);
      else news.push(`A mesa topou: vale ${event.value}. ${lista(ran)} ${ran.length === 1 ? 'correu' : 'correram'}.`);
    } else if (event.type === 'trucoCancelled') {
      news.push(`${nameOf(event.caller)} saiu: o pedido não valeu.`);
    } else if (event.type === 'roundEnded') {
      news.push(event.winnerTeam === null
        ? `Melou: a ${event.round + 1}ª rodada empatou.`
        : `${pairs ? teamNames(event.winnerTeam) : nameOf(event.winner)} ${pairs ? 'levaram' : 'levou'} a ${event.round + 1}ª rodada.`);
    } else if (event.type === 'playerRemoved') {
      news.push(`${nameOf(event.playerId)} saiu da partida.`);
    }
  }
  return news;
}
