'use strict';

/**
 * tests/computer-racconto.test.js
 *
 * Gli avversari guidati dal computer e il racconto di fine partita:
 *   C1  partite intere fra soli computer: finiscono, senza mosse rifiutate;
 *   C2  scelte: comprare, asta con un tetto, debiti, scambi buoni e cattivi;
 *   C3  sala d'attesa: chi può aggiungerli, posti, nomi e colori, toglierli;
 *   C4  in partita giocano da soli, si fermano se non c'è nessuno a guardare,
 *       non comandano la stanza e non la tengono aperta;
 *   C5  salvataggio, riavvio e rivincita;
 *   C6  i tempi d'attesa seguono quelli del tabellone del client;
 *   S1  il racconto: affitto più caro (anche pagato con un debito), affare
 *       migliore, patrimoni; arriva ai client solo a partita finita;
 *   S2  le funzioni pure del grafico e le frasi (client/js/racconto.js).
 *
 * I socket sono finti e l'orologio è quello di node:test: la resa a schermo
 * non è coperta qui.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../server/protocollo');
const motore = require('../server/gioco/motore');
const bot = require('../server/gioco/bot');
const storia = require('../server/gioco/storia');
const stanze = require('../server/stanze');
const H = require('./aiuti');
const C = require('./aiuti-client');

const { A, B, C: CC } = H.ID;
const SALTA_CLIENT = C.disponibile ? false : 'serve Node 22.15 o successivo (module.registerHooks)';

/** Una partita intera fra `n` computer; ritorna lo stato finale. */
function partitaFraComputer(n, seme, opzioni = {}) {
  const random = H.rngDeterministico(seme);
  let t = 0;
  const ora = () => { t += 1; return t; };
  let s = H.nuovaPartita(n, opzioni);
  const ids = s.giocatori.map((g) => g.id);
  const memoria = new Map();
  for (let mosse = 0; s.fase !== 'finePartita'; mosse += 1) {
    assert.ok(mosse < 20000, `la partita ${seme} non finisce mai (turno ${s.turno.numero})`);
    const m = bot.prossima(s, ids, { random, memoria });
    assert.ok(m, `nessun computer sa cosa fare in fase ${s.fase}`);
    const r = motore.applicaAzione(s, m.giocatoreId, m.azione, { random, ora });
    assert.equal(r.errore, undefined, r.errore && `${m.azione.tipo} rifiutata: ${r.errore.messaggio}`);
    s = r.stato;
  }
  return s;
}

/** Orologio finto: `avanti(ms)` fa passare il tempo un secondo alla volta. */
function orologio(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let adesso = H.ORA_FISSA();
  return {
    ora: () => adesso,
    avanti(ms) {
      for (let resto = ms; resto > 0; resto -= 1000) {
        adesso += Math.min(resto, 1000);
        t.mock.timers.tick(Math.min(resto, 1000));
      }
    },
  };
}

const socketFinto = () => ({ readyState: 1, inviati: [], send(x) { this.inviati.push(JSON.parse(x)); }, close() { this.readyState = 3; } });

/** Stanza con una persona e `n` computer. */
function stanzaConComputer(n, { ora, random = H.rngDeterministico(3) }) {
  stanze.azzera();
  const stanza = stanze.crea({ ora, random });
  const socket = socketFinto();
  const { giocatore } = stanze.entra(stanza, { nome: 'Pier', socket }, { ora, random });
  const computer = [];
  for (let i = 0; i < n; i += 1) {
    const r = stanze.aggiungiBot(stanza, giocatore.id, { ora });
    assert.equal(r.errore, undefined);
    computer.push(r.giocatoreId);
  }
  return { stanza, socket, io: giocatore.id, token: giocatore.token, computer };
}

// ---------------------------------------------------------------------------
// C1–C2  Il cervello
// ---------------------------------------------------------------------------

test('C1 partite fra soli computer: finiscono, senza mosse rifiutate', () => {
  for (const [n, seme] of [[2, 1], [3, 2], [4, 3], [6, 4]]) {
    const s = partitaFraComputer(n, seme);
    assert.equal(s.giocatori.filter((g) => !g.fallito).length, 1);
  }
});

test('C1 finiscono anche con le varianti: senza aste, costruzione alla sosta, proprietà distribuite', () => {
  partitaFraComputer(3, 7, { aste: false, parcheggio: true });
  partitaFraComputer(3, 8, { costruzione: 'sosta', proprietaIniziali: 2 });
});

test('C2 compra se gli conviene, rinuncia se resterebbe senza riserva', () => {
  const base = H.modifica(H.nuovaPartita(3), (s) => { s.fase = 'daDecidereAcquisto'; s.giocatori[0].posizione = 1; });
  assert.equal(bot.decidi(base, A).tipo, 'compra');
  const povero = H.modifica(base, (s) => { s.giocatori[0].denaro = 65; });
  assert.equal(bot.decidi(povero, A).tipo, 'rifiutaAcquisto');
  // La casella che completa il colore si compra anche restando a secco.
  const completa = H.modifica(H.assegna(povero, A, 3), () => {});
  assert.equal(bot.decidi(completa, A).tipo, 'compra');
});

test('C2 all’asta rilancia fino al suo tetto, mai oltre il denaro che ha, poi passa', () => {
  const asta = (offerta, denaro) => H.modifica(H.nuovaPartita(2), (s) => {
    s.fase = 'asta';
    s.giocatori[1].denaro = denaro;
    s.asta = { casella: 39, offertaMassima: offerta, offerenteId: offerta ? A : null, partecipanti: [A, B], passati: [], incrementoMinimo: 1, iniziataIl: 1, scadeIl: null };
  });
  const prima = bot.decidi(asta(0, 1500), B);
  assert.equal(prima.tipo, 'offertaAsta');
  assert.ok(prima.importo > 0 && prima.importo <= bot.valorePer(asta(0, 1500), B, 39));
  assert.equal(bot.decidi(asta(900, 1500), B).tipo, 'passaAsta');
  const pochi = bot.decidi(asta(0, 60), B);
  assert.ok(pochi.tipo === 'passaAsta' || pochi.importo <= 60);
});

test('C2 con un debito raccoglie denaro finché basta; se non può bastare fallisce', () => {
  const debito = (importo) => H.modifica(H.assegna(H.nuovaPartita(3), A, 5, 39), (s) => {
    s.fase = 'debito';
    s.giocatori[0].denaro = 0;
    s.debito = { giocatoreId: A, creditoreId: B, importo, motivo: 'affitto', casella: 24, altri: [], ripresa: 'mossa' };
  });
  const r = bot.decidi(debito(100), A);
  assert.deepEqual(r, { tipo: 'ipoteca', casella: 5 }, 'prima la casella che vale meno');
  assert.equal(bot.decidi(debito(5000), A).tipo, 'dichiaraBancarotta');
});

test('C2 scambi: accetta un affare, rifiuta di regalare un colore completo', () => {
  const s = H.assegna(H.assegna(H.nuovaPartita(3), A, 1), B, 3, 39);
  const mezzo = (x) => ({ denaro: 0, proprieta: [], cartePrigione: 0, ...x });
  const proposta = (offre, chiede) => ({ id: 'x', daId: A, aId: B, offre: mezzo(offre), chiede: mezzo(chiede) });
  assert.equal(bot.conviene(s, proposta({ denaro: 60 }, { proprieta: [3] }), B), false, 'a prezzo di listino completerebbe il colore ad A');
  assert.equal(bot.conviene(s, proposta({ denaro: 400 }, { proprieta: [3] }), B), true, 'a un prezzo molto alto sì');
  assert.equal(bot.conviene(s, proposta({}, { proprieta: [39] }), B), false, 'non regala niente');
});

test('C2 una richiesta di scambio non si ripete a ogni turno', () => {
  const s = H.modifica(H.assegna(H.assegna(H.nuovaPartita(2), A, 26, 27, 5), B, 29, 15), (x) => { x.fase = 'mossa'; x.turno.haLanciato = true; });
  const memoria = new Map();
  const random = () => 0;
  assert.equal(bot.decidi(s, A, { random, memoria }).tipo, 'proponiScambio');
  const dopo = H.modifica(s, (x) => { x.turno.numero += 2; });
  assert.notEqual(bot.decidi(dopo, A, { random, memoria }).tipo, 'proponiScambio');
});

// ---------------------------------------------------------------------------
// C3–C5  Le stanze
// ---------------------------------------------------------------------------

test('C3 in sala d’attesa li aggiunge solo chi guida, fino a sei, con nomi e colori diversi', () => {
  const ora = H.ORA_FISSA;
  const { stanza, io, computer } = stanzaConComputer(4, { ora });
  const amico = stanze.entra(stanza, { nome: 'Bruno', socket: socketFinto() }, { ora }).giocatore;
  assert.equal(stanze.aggiungiBot(stanza, amico.id, { ora }).errore.codice, 'NON_ADMIN');
  assert.equal(stanze.aggiungiBot(stanza, io, { ora }).errore.codice, 'STANZA_PIENA');
  const g = stanza.stato.giocatori;
  assert.equal(new Set(g.map((x) => P.chiaveNome(x.nome))).size, 6);
  assert.equal(new Set(g.map((x) => x.colore)).size, 6);
  assert.deepEqual(g.filter((x) => x.bot).map((x) => x.id), computer);
  assert.equal(g.find((x) => x.id === io).bot, undefined, 'le persone non hanno il campo');
  assert.ok(!JSON.stringify(stanze.statoPerClient(stanza)).includes(stanza.giocatori.get(computer[0]).token), 'il token non esce');

  assert.equal(stanze.caccia(stanza, io, computer[0], { ora }).errore, undefined);
  assert.equal(stanza.giocatori.has(computer[0]), false);
});

test('C3 il messaggio aggiungiBot è nel protocollo; a partita iniziata è rifiutato', (t) => {
  assert.ok(P.MESSAGGI_CLIENT.includes('aggiungiBot'));
  const o = orologio(t);
  const { stanza, io } = stanzaConComputer(1, o);
  assert.equal(stanze.avvia(stanza, io, { ora: o.ora, random: H.rngDeterministico(1), regole: {} }).errore, undefined);
  assert.equal(stanze.aggiungiBot(stanza, io, o).errore.codice, 'SOLO_IN_LOBBY');
  stanze.azzera();
});

test('C3 se esce l’ultima persona la stanza chiude, e chi guida non è mai un computer', () => {
  const ora = H.ORA_FISSA;
  const { stanza, io } = stanzaConComputer(2, { ora });
  const amico = stanze.entra(stanza, { nome: 'Bruno', socket: socketFinto() }, { ora }).giocatore;
  stanze.esci(stanza, io, { ora });
  assert.equal(stanza.hostId, amico.id);
  stanze.esci(stanza, amico.id, { ora });
  assert.equal(stanze.trova(stanza.codice), undefined);
});

test('C4 giocano da soli, si fermano quando non c’è più nessuno e ripartono al rientro', (t) => {
  const o = orologio(t);
  const random = H.rngDeterministico(5);
  const { stanza, io, token, computer } = stanzaConComputer(2, { ora: o.ora, random });
  assert.equal(stanze.avvia(stanza, io, { ora: o.ora, random, regole: {} }).errore, undefined);
  stanze.sorvegliaDisconnessi(stanza, { ora: o.ora, random });
  // La persona fa la sua parte appena tocca a lei; i computer li muove il server.
  for (let i = 0; i < 240 && stanza.stato.fase !== 'finePartita'; i += 1) {
    const mia = bot.prossima(stanza.stato, [io], { random });
    if (mia) stanze.applica(stanza, io, mia.azione, { ora: o.ora, random });
    o.avanti(1000);
  }
  const autori = new Set(stanza.stato.log.filter((e) => e.tipo === 'dadi').map((e) => e.giocatoreId));
  for (const id of computer) assert.ok(autori.has(id), 'ogni computer ha tirato i dadi');

  stanze.disconnetti(stanza, io, { ora: o.ora, random });
  const ferma = stanza.stato.versione;
  o.avanti(20 * 1000);
  assert.equal(stanza.stato.versione, ferma, 'senza nessuno collegato la partita aspetta');
  assert.equal(stanza.stato.giocatori.find((g) => g.id === io).fallito, false);

  assert.equal(stanze.riconnetti(stanza.codice, token, socketFinto(), { ora: o.ora }).errore, undefined);
  stanze.sorvegliaDisconnessi(stanza, { ora: o.ora, random });
  o.avanti(60 * 1000);
  assert.ok(stanza.stato.versione > ferma, 'al rientro si riparte');
  stanze.azzera();
});

test('C4 una persona non può cedere il comando a un computer', () => {
  const ora = H.ORA_FISSA;
  const { stanza, io, computer } = stanzaConComputer(1, { ora });
  stanza.adminId = io;
  assert.ok(stanze.cediAdmin(stanza, io, computer[0], { ora }).errore);
  assert.equal(stanza.adminId, io);
  stanze.azzera();
});

test('C5 dopo un riavvio i computer restano computer e aspettano una persona', () => {
  const ora = H.ORA_FISSA;
  const { stanza, io, computer } = stanzaConComputer(2, { ora });
  assert.equal(stanze.avvia(stanza, io, { ora, random: H.rngDeterministico(1), regole: {} }).errore, undefined);
  const copia = JSON.parse(JSON.stringify(stanze.esporta()));
  stanze.azzera();
  assert.equal(stanze.importa(copia, { ora }), 1);
  const nuova = stanze.trova(stanza.codice);
  assert.deepEqual([...nuova.giocatori.values()].filter((g) => g.bot).map((g) => g.id), computer);
  assert.equal(nuova.giocatori.get(computer[0]).connesso, true);
  assert.equal(nuova.giocatori.get(io).connesso, false);
  assert.ok(nuova.stato.storia, 'anche i dati del racconto sopravvivono');
  stanze.azzera();
});

test('C5 nella rivincita i computer restano al tavolo', () => {
  const ora = H.ORA_FISSA;
  const random = H.rngDeterministico(1);
  const { stanza, io, computer } = stanzaConComputer(1, { ora });
  assert.equal(stanze.avvia(stanza, io, { ora, random, regole: {} }).errore, undefined);
  stanze.applica(stanza, computer[0], { tipo: 'abbandona' }, { ora, random });
  assert.equal(stanza.stato.fase, 'finePartita');
  assert.equal(stanze.rivincita(stanza, io, { ora }).errore, undefined);
  assert.equal(stanza.stato.fase, 'lobby');
  assert.equal(stanza.stato.giocatori.find((g) => g.id === computer[0]).bot, true);
  assert.equal(stanza.hostId, io);
  stanze.azzera();
});

test('C6 il computer aspetta la fine della scena sul tabellone', { skip: SALTA_CLIENT }, async () => {
  const tab = await C.carica('tabellone.js');
  const DADI = 720;
  const lancio = (n) => [{ tipo: 'dadi', dati: {} }, { tipo: 'movimento', dati: { passi: n, causa: 'dadi' } }];
  const passi = (n) => ({ passi: Array.from({ length: n }, (_, i) => i), carta: false });
  assert.ok(bot.durataScena(lancio(7)) >= tab.tempiPercorso([passi(7)], { ritardo: DADI }).fine - 1);
  // Carta che manda lontano: la pausa per leggerla conta.
  const conCarta = [...lancio(7), { tipo: 'carta', dati: {} }, { tipo: 'movimento', dati: { passi: 33, causa: 'carta' } }];
  assert.ok(bot.durataScena(conCarta) >= tab.tempiPercorso([passi(7), { ...passi(33), carta: true }], { ritardo: DADI }).fine - 1);
  assert.equal(bot.durataScena([]), 0);
});

// ---------------------------------------------------------------------------
// S1–S2  Il racconto
// ---------------------------------------------------------------------------

test('S1 l’affitto più caro e l’affare migliore, anche quando si paga con un debito', () => {
  const random = () => 0;
  const ora = H.ORA_FISSA;
  const s0 = H.nuovaPartita(3);
  assert.equal(s0.storia.punti.length, 1);
  const evento = (tipo, giocatoreId, dati) => ({ tipo, giocatoreId, dati });
  const s = H.modifica(H.assegna(s0, B, 39), () => {});
  storia.aggiorna(s0, s, [evento('acquisto', B, { casella: 39, prezzo: 400, tramite: 'banca' })]);
  storia.aggiorna(s, s, [evento('costruzione', B, { casella: 39, costo: 200 })]);
  storia.aggiorna(s, s, [evento('affitto', A, { daId: A, aId: B, casella: 39, importo: 175 })]);
  storia.aggiorna(s, s, [evento('debito', CC, { creditoreId: B, importo: 1500, motivo: 'affitto', casella: 39 })]);
  storia.aggiorna(s, s, [evento('debitoSaldato', CC, { creditoreId: B, importo: 1500, motivo: 'affitto', casella: 39 })]);
  s.storia.punti.push({ turno: 1, valori: {} });
  const r = storia.riassunto(s);
  assert.deepEqual(r.affare, { casella: 39, giocatoreId: B, speso: 600, incassato: 1675, volte: 2 });
  assert.equal(r.affitto.importo, 1500);
  assert.equal(r.affitto.daId, CC);
  assert.equal(r.affitto.fatale, false);
  // Una casella che cambia mano chiude il conto di chi la possedeva.
  const dopo = H.assegna(s, A, 39);
  storia.aggiorna(s, dopo, [evento('scambioAccettato', A, {})]);
  assert.equal(storia.riassunto(dopo).affare.giocatoreId, B);
  assert.equal(motore.applicaAzione(s0, A, { tipo: 'lanciaDadi' }, { random, ora }).stato.storia.punti.length, 1);
});

test('S1 una partita vera: i punti seguono i patrimoni e il racconto arriva solo alla fine', () => {
  const s = partitaFraComputer(4, 21);
  const r = motore.statoPubblico(s).racconto;
  assert.ok(r.punti.length > 5 && r.punti.length <= storia.PUNTI_MAX + 1);
  const ultimo = r.punti.at(-1).valori;
  for (const g of s.giocatori) assert.equal(ultimo[g.id], storia.patrimonio(s, g.id));
  assert.ok(r.affitto.importo > 0 && r.affare.volte > 0);
  assert.equal('storia' in motore.statoPubblico(s), false);

  const inCorso = motore.statoPubblico(H.nuovaPartita(2));
  assert.equal('storia' in inCorso, false);
  assert.equal('racconto' in inCorso, false);
});

test('S1 una mossa non modifica i punti dello stato di partenza (sono condivisi)', () => {
  const random = H.rngDeterministico(9);
  let s = H.nuovaPartita(2);
  const ids = s.giocatori.map((g) => g.id);
  for (let i = 0; i < 80 && s.fase !== 'finePartita'; i += 1) {
    const m = bot.prossima(s, ids, { random });
    const prima = JSON.stringify(s);
    const r = motore.applicaAzione(s, m.giocatoreId, m.azione, { random, ora: H.ORA_FISSA });
    assert.equal(JSON.stringify(s), prima);
    s = r.stato;
  }
  assert.ok(s.storia.punti.length > 5);
});

test('S1 nelle partite lunghe i punti si diradano; senza dati (salvataggio vecchio) non si rompe niente', () => {
  const s = H.nuovaPartita(2);
  for (let n = 1; n < 2000; n += 1) {
    const dopo = { ...s, turno: { ...s.turno, numero: n + 1 } };
    storia.aggiorna({ ...s, turno: { ...s.turno, numero: n } }, dopo, []);
  }
  assert.ok(s.storia.punti.length <= storia.PUNTI_MAX);
  assert.ok(s.storia.punti.at(-1).turno > 1900);

  const vecchia = H.modifica(H.nuovaPartita(2), (x) => { delete x.storia; });
  const r = motore.applicaAzione(vecchia, A, { tipo: 'abbandona' }, { random: () => 0, ora: H.ORA_FISSA });
  assert.equal(r.stato.fase, 'finePartita');
  assert.equal('racconto' in motore.statoPubblico(r.stato), false);
});

test('S2 il grafico: la linea di chi fallisce si ferma a zero, la scala è tonda', { skip: SALTA_CLIENT }, async () => {
  const R = await C.carica('racconto.js');
  assert.deepEqual([1500, 9000, 730].map(R.passoTondo), [500, 2000, 200]);
  const giocatori = [{ id: A, nome: 'Pier' }, { id: B, nome: 'Ada', fallito: true }];
  const racconto = { punti: [0, 1, 2, 3].map((t) => ({ turno: t, valori: { [A]: 1500 + t * 100, [B]: [1500, 300, 0, 0][t] } })) };
  const g = R.lineePatrimoni(racconto, giocatori);
  assert.deepEqual(g.linee.map((l) => l.punti.length), [4, 3]);
  assert.ok(g.massimo >= 1800 && g.massimo % g.passo === 0);
  assert.deepEqual(R.patrimoniAl(racconto, giocatori, 3), [{ id: A, valore: 1800 }, { id: B, valore: null }]);
});

test('S2 le frasi: a chi legge si dà del tu, e chi non ha guadagnato non viene spacciato per un affare', { skip: SALTA_CLIENT }, async () => {
  const R = await C.carica('racconto.js');
  const giocatori = [{ id: A, nome: 'Pier' }, { id: B, nome: 'Ada' }];
  const racconto = {
    affare: { casella: 39, giocatoreId: A, speso: 600, incassato: 1675, volte: 2 },
    affitto: { importo: 1500, daId: B, aId: A, casella: 39, turno: 40, fatale: true },
  };
  const [affare, affitto] = R.fatti(racconto, giocatori, A);
  assert.match(affare.testo, /^L’hai avuta tu: 2 affitti per 1\.675\s€/);
  assert.match(affare.testo, /Guadagno: 1\.075\s€/);
  assert.match(affitto.testo, /^Lo doveva Ada a te .*bancarotta\.$/);
  assert.match(R.fatti(racconto, [{ id: A, nome: 'Ada' }, { id: B, nome: 'Pier' }], CC)[1].testo, /^Lo doveva Pier ad Ada /);
  const [magro] = R.fatti({ affare: { ...racconto.affare, incassato: 100 } }, giocatori, B);
  assert.match(magro.testo, /Nessuna proprietà ha ripagato la spesa/);
  assert.deepEqual(R.fatti({ affare: null, affitto: null }, giocatori, A), []);
});
