'use strict';

/**
 * server/gioco/storia.js
 *
 * I dati del racconto di fine partita: l'andamento dei patrimoni, l'affitto più
 * caro e quanto ha reso ogni proprietà. Si raccolgono qui, mossa per mossa,
 * perché la cronaca (`stato.log`) tiene solo gli ultimi 200 eventi.
 *
 * `stato.storia` = {
 *   punti:  [{ turno, valori: { id: patrimonio } }],   un punto per turno
 *   passo:  ogni quanti turni si tiene un punto (raddoppia nelle partite lunghe)
 *   affitto: { importo, daId, aId, casella, turno, fatale } | null,
 *   conti:  { casella: { proprietario, speso, incassato, volte } }   possesso in corso
 *   affare: { casella, giocatoreId, speso, incassato, volte } | null  il migliore già chiuso
 * }
 * Resta sul server fino alla fine: ai client va solo il `riassunto`, e solo in
 * fase 'finePartita' (motore.statoPubblico). Le funzioni MUTANO lo stato.
 */

const N = require('./nucleo');

const { casella, trova, voceDi } = N;

/** Oltre questo numero di punti se ne tiene uno sì e uno no: il grafico non ne mostra di più. */
const PUNTI_MAX = 160;

/** Denaro, proprietà a listino (metà se ipotecate) e case al costo: come nella classifica del client. */
function patrimonio(stato, id) {
  const g = trova(stato, id);
  if (!g || g.fallito) return 0;
  let totale = g.denaro;
  for (const i of N.proprietaDi(stato, id)) {
    const c = casella(i);
    const v = voceDi(stato, i);
    totale += v.ipotecata ? c.prezzo - c.ipoteca : c.prezzo;
    if (c.costoCasa) totale += v.caseCostruite * c.costoCasa;
  }
  return totale;
}

/**
 * Copia profonda dello stato, tranne `storia.punti`: sono centinaia di numeri
 * che non cambiano più, e ricopiarli a ogni mossa costerebbe più della mossa.
 * L'elenco è condiviso fra gli stati e non si modifica mai sul posto (vedi
 * segnaPunto: chi aggiunge un punto ne crea uno nuovo).
 */
function copiaStato(stato) {
  if (!stato.storia) return structuredClone(stato);
  const { storia: s, ...resto } = stato;
  const { punti, ...conti } = s;
  return { ...structuredClone(resto), storia: { ...structuredClone(conti), punti } };
}

function segnaPunto(stato, turno, { finale = false } = {}) {
  const s = stato.storia;
  const valori = Object.fromEntries(stato.giocatori.map((g) => [g.id, patrimonio(stato, g.id)]));
  const ultimo = s.punti[s.punti.length - 1];
  if (ultimo && ultimo.turno === turno) {
    s.punti = [...s.punti.slice(0, -1), { turno, valori }];
    return;
  }
  if (!finale && ultimo && turno - ultimo.turno < s.passo) return;
  s.punti = [...s.punti, { turno, valori }];
  if (s.punti.length > PUNTI_MAX) {
    s.punti = s.punti.filter((_, k) => k % 2 === 0);
    s.passo *= 2;
  }
}

const resa = (c) => c.incassato - c.speso;

/** Un possesso finisce (scambio, bancarotta): se è il migliore finora si ricorda. */
function chiudiConto(s, indice) {
  const c = s.conti[indice];
  if (!c) return;
  delete s.conti[indice];
  if (c.volte > 0 && (!s.affare || resa(c) > resa(s.affare))) {
    s.affare = { casella: Number(indice), giocatoreId: c.proprietario, speso: c.speso, incassato: c.incassato, volte: c.volte };
  }
}

/**
 * Riallinea i conti ai proprietari di adesso. Chi compra parte da quanto ha
 * pagato (`prezzi`); una casella arrivata da uno scambio, da una bancarotta o
 * dalla distribuzione iniziale parte dal prezzo di listino.
 */
function aggiornaPossessi(stato, prezzi = {}) {
  const s = stato.storia;
  for (const i of N.INDICI_ACQUISTABILI) {
    const p = voceDi(stato, i).proprietario;
    const c = s.conti[i];
    if ((c ? c.proprietario : null) === p) continue;
    chiudiConto(s, i);
    if (p) s.conti[i] = { proprietario: p, speso: prezzi[i] ?? casella(i).prezzo, incassato: 0, volte: 0 };
  }
}

function affittoIncassato(s, d, daId, turno) {
  const c = s.conti[d.casella];
  if (c && c.proprietario === d.aId) {
    c.incassato += d.importo;
    c.volte += 1;
  }
  affittoChiesto(s, d, daId, turno);
}

function affittoChiesto(s, d, daId, turno) {
  if (s.affitto && s.affitto.importo >= d.importo) return;
  s.affitto = { importo: d.importo, daId, aId: d.aId, casella: d.casella, turno, fatale: false };
}

/** Una partita appena creata: primo punto e conti delle proprietà distribuite. */
function inizia(stato) {
  stato.storia = { punti: [], passo: 1, affitto: null, conti: {}, affare: null };
  aggiornaPossessi(stato);
  segnaPunto(stato, 0);
}

/**
 * Dopo ogni mossa: `prima` è lo stato di partenza (serve per il debito che si è
 * appena chiuso), `eventi` quelli prodotti. Le partite salvate da una versione
 * senza racconto non hanno `storia`: si lasciano come sono.
 */
function aggiorna(prima, stato, eventi) {
  const s = stato.storia;
  if (!s) return;
  const turno = (prima.turno && prima.turno.numero) || 0;
  const prezzi = {};
  let cambi = false;
  for (const e of eventi) {
    const d = e.dati || {};
    switch (e.tipo) {
      case 'acquisto':
        prezzi[d.casella] = d.prezzo;
        cambi = true;
        break;
      case 'scambioAccettato':
        cambi = true;
        break;
      case 'costruzione':
        if (s.conti[d.casella]) s.conti[d.casella].speso += d.costo;
        break;
      case 'vendita':
        if (s.conti[d.casella]) s.conti[d.casella].speso -= d.ricavo;
        break;
      case 'affitto':
        affittoIncassato(s, d, d.daId, turno);
        break;
      case 'debito':
        if (d.motivo === 'affitto') affittoChiesto(s, { importo: d.importo, aId: d.creditoreId, casella: d.casella }, e.giocatoreId, turno);
        break;
      case 'debitoSaldato':
        if (d.motivo === 'affitto') affittoIncassato(s, { importo: d.importo, aId: d.creditoreId, casella: d.casella }, e.giocatoreId, turno);
        break;
      case 'bancarotta': {
        cambi = true;
        const debito = prima.debito;
        if (debito && debito.motivo === 'affitto' && debito.giocatoreId === e.giocatoreId && s.affitto
          && s.affitto.daId === e.giocatoreId && s.affitto.casella === debito.casella && s.affitto.importo === debito.importo) {
          s.affitto.fatale = true;
        }
        break;
      }
      default:
    }
  }
  if (cambi) aggiornaPossessi(stato, prezzi);
  if (stato.fase === 'finePartita') segnaPunto(stato, turno + 1, { finale: true });
  else if (stato.turno && stato.turno.numero > turno) segnaPunto(stato, stato.turno.numero - 1);
}

/** Quello che serve alla finestra finale: { punti, affitto, affare } (senza i conti interni). */
function riassunto(stato) {
  const s = stato.storia;
  if (!s || s.punti.length < 2) return null;
  // L'affare migliore è fra i possessi già chiusi e quelli ancora aperti.
  let affare = s.affare;
  for (const [i, c] of Object.entries(s.conti)) {
    if (c.volte > 0 && (!affare || resa(c) > resa(affare))) {
      affare = { casella: Number(i), giocatoreId: c.proprietario, speso: c.speso, incassato: c.incassato, volte: c.volte };
    }
  }
  return structuredClone({ punti: s.punti, affitto: s.affitto, affare });
}

module.exports = { PUNTI_MAX, copiaStato, patrimonio, inizia, aggiorna, riassunto };
