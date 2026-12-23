'use strict';

/**
 * server/gioco/bot.js
 *
 * Il cervello degli avversari guidati dal computer. Solo regole scritte qui:
 * nessun servizio esterno e nessun costo. È una funzione pura dello stato:
 * `decidi` dice qual è la prossima mossa di UN giocatore del computer (una
 * sola, come un clic), `prossima` sceglie quale di loro deve muoversi adesso.
 * I tempi (quanto «ci pensa») e l'esecuzione stanno in server/stanze.js.
 *
 * Le regole del gioco non sono ricopiate: le mosse con dei parametri (costruire,
 * vendere, ipotecare, scambiare) si provano sul motore, che le accetta o no.
 * Il computer non bara: non guarda i mazzi né i dadi che verranno, e valuta
 * solo quello che vedono tutti.
 */

const motore = require('./motore');
const N = require('./nucleo');

const { casella, trova, voceDi } = N;

/** Nomi dei giocatori del computer, nell'ordine in cui vengono proposti. */
const NOMI = Object.freeze(['Ada', 'Bice', 'Cosimo', 'Delia', 'Ettore', 'Fosca', 'Gino', 'Ines', 'Livio', 'Norma', 'Olmo', 'Tea']);

/** Dopo un rifiuto la stessa casella non si richiede per questi turni. */
const TURNI_PRIMA_DI_RICHIEDERE = 10;
/** Probabilità di proporre uno scambio utile in un turno (al massimo uno per turno). */
const PROBABILITA_SCAMBIO = 0.5;
/** Quanto pesa, in uno scambio, il vantaggio che si regala all'altro. */
const PESO_VANTAGGIO_ALTRUI = 0.6;
/** Guadagno minimo (in euro di valore stimato) per accettare uno scambio. */
const GUADAGNO_MINIMO = 15;

/** Le caselle su cui ci si ferma più spesso (uscendo di prigione, o per le carte). */
const FREQUENZA = Object.freeze({ arancione: 1.25, rosso: 1.2, giallo: 1.05, rosa: 1.05 });

// ---------------------------------------------------------------------------
// Valutazioni
// ---------------------------------------------------------------------------

/** Ogni giocatore del computer è un po' più prudente o più deciso: 0,92–1,12, sempre uguale per lo stesso id. */
function carattere(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 997;
  return 0.92 + (h % 21) / 100;
}

/** Chi possiede le caselle di un gruppo: { id: quante }, senza quelle della banca. */
function possessori(stato, gruppo) {
  const conto = {};
  for (const i of N.indiciGruppo(gruppo)) {
    const p = voceDi(stato, i).proprietario;
    if (p) conto[p] = (conto[p] || 0) + 1;
  }
  return conto;
}

/** Valore del possesso di `n` caselle di un gruppo, oltre al prezzo delle singole. */
function premioGruppo(gruppo, n) {
  const caselle = N.indiciGruppo(gruppo);
  if (gruppo === 'stazione') return [0, 0, 60, 170, 380][n];
  if (gruppo === 'societa') return [0, 0, 70][n];
  const listino = caselle.reduce((s, i) => s + casella(i).prezzo, 0);
  // Il colore completo vale molto (affitto doppio e case); averne «quasi» tutto, un po'.
  if (n === caselle.length) return Math.round(listino * 0.9 * (FREQUENZA[gruppo] || 1));
  if (n === caselle.length - 1 && n > 0) return Math.round(listino * 0.12);
  return 0;
}

/** Stima in euro di tutto quello che `id` possiede (denaro compreso). */
function valoreBeni(stato, id) {
  const g = trova(stato, id);
  if (!g) return 0;
  let totale = g.denaro + g.cartePrigione * 40;
  const perGruppo = {};
  for (const i of N.proprietaDi(stato, id)) {
    const c = casella(i);
    const v = voceDi(stato, i);
    totale += v.ipotecata ? c.prezzo - N.costoDisipoteca(i) : c.prezzo;
    if (c.costoCasa) totale += v.caseCostruite * c.costoCasa;
    perGruppo[c.gruppo] = (perGruppo[c.gruppo] || 0) + 1;
  }
  for (const [gruppo, n] of Object.entries(perGruppo)) totale += premioGruppo(gruppo, n);
  return totale;
}

/** Fino a quanto vale la pena pagare la casella libera `indice`. */
function valorePer(stato, id, indice) {
  const c = casella(indice);
  const conto = possessori(stato, c.gruppo);
  const totale = N.indiciGruppo(c.gruppo).length;
  const mie = conto[id] || 0;
  const altri = Object.entries(conto).filter(([chi]) => chi !== id);
  let valore = c.prezzo + premioGruppo(c.gruppo, mie + 1) - premioGruppo(c.gruppo, mie);
  // Se la prende un altro completa il colore: vale la pena fermarlo.
  if (c.tipo === 'proprieta' && altri.some(([, n]) => n === totale - 1)) valore = Math.max(valore, c.prezzo * 1.6);
  // Colore già diviso fra più avversari: difficile completarlo.
  else if (c.tipo === 'proprieta' && altri.length > 1) valore *= 0.8;
  return Math.round(valore * carattere(id));
}

/**
 * Denaro da tenere da parte: l'affitto più caro che si rischia nei prossimi
 * dodici passi (di più se sono caselle probabili), con un minimo.
 */
function riserva(stato, id) {
  const g = trova(stato, id);
  let rischio = 0;
  for (let passi = 2; passi <= 12; passi += 1) {
    const i = (g.posizione + passi) % N.NUMERO_CASELLE;
    const v = voceDi(stato, i);
    if (casella(i).importoTassa) rischio = Math.max(rischio, casella(i).importoTassa);
    if (!v || !v.proprietario || v.proprietario === id || v.ipotecata) continue;
    const { importo } = N.calcolaAffitto(stato, i, { dadi: [3, 4] });
    const probabile = passi >= 5 && passi <= 9 ? 0.75 : 0.5;
    rischio = Math.max(rischio, importo * probabile);
  }
  return Math.round(Math.min(700, Math.max(80, rischio)) * (2 - carattere(id)));
}

/** Il motore accetterebbe questa mossa? (si prova su una copia) */
function ammessa(stato, id, azione) {
  return !motore.applicaAzione(stato, id, azione, { random: () => 0, ora: () => 0 }).errore;
}

// ---------------------------------------------------------------------------
// Raccogliere denaro
// ---------------------------------------------------------------------------

/**
 * Il prossimo passo per raccogliere denaro, dal meno doloroso: ipotecare le
 * caselle sciolte, vendere le case che rendono meno, ipotecare i colori
 * completi. Ritorna un'azione, o null se non resta niente. `tranne` è un
 * gruppo da non toccare (quello che si sta completando).
 */
function raccogli(stato, id, { tranne = null, soloSciolte = false } = {}) {
  const mie = N.proprietaDi(stato, id).filter((i) => casella(i).gruppo !== tranne);
  const completo = (i) => casella(i).tipo === 'proprieta' && N.possiedeGruppo(stato, id, casella(i).gruppo);
  const ipotecabili = mie.filter((i) => !voceDi(stato, i).ipotecata && !N.gruppoHaCostruzioni(stato, i));
  const perValore = (a, b) => valoreSciolto(stato, id, a) - valoreSciolto(stato, id, b);

  const sciolte = ipotecabili.filter((i) => !completo(i)).sort(perValore);
  if (sciolte.length) return { tipo: 'ipoteca', casella: sciolte[0] };
  if (soloSciolte) return null;

  const conCase = mie.filter((i) => voceDi(stato, i).caseCostruite > 0)
    .sort((a, b) => resaUltimaCasa(stato, a) - resaUltimaCasa(stato, b));
  for (const i of conCase) {
    const azione = { tipo: 'vendiCasa', casella: i };
    if (ammessa(stato, id, azione)) return azione;
  }
  const resto = ipotecabili.sort(perValore);
  return resto.length ? { tipo: 'ipoteca', casella: resto[0] } : null;
}

/** Quanto dispiace ipotecare una casella: il prezzo più quello che rende al gruppo. */
function valoreSciolto(stato, id, i) {
  const c = casella(i);
  return c.prezzo + premioGruppo(c.gruppo, N.quanteNelGruppo(stato, id, c.gruppo));
}

/** Affitto che si perde vendendo l'ultima casa, per ogni euro del suo costo. */
function resaUltimaCasa(stato, i) {
  const c = casella(i);
  const n = voceDi(stato, i).caseCostruite;
  return ((c.affitti[n] - c.affitti[n - 1]) / c.costoCasa) * (FREQUENZA[c.gruppo] || 1);
}

// ---------------------------------------------------------------------------
// Mosse del proprio turno
// ---------------------------------------------------------------------------

/** In prigione: all'inizio conviene uscire e comprare, più avanti stare al sicuro. */
function mossaPrigione(stato, g) {
  const libere = N.INDICI_ACQUISTABILI.filter((i) => voceDi(stato, i).proprietario === null).length;
  const pericolo = riserva(stato, g.id) > 250;
  if (libere < 6 && pericolo) return { tipo: 'lanciaDadi' };
  if (g.cartePrigione > 0) return { tipo: 'usaCartaPrigione' };
  if (g.denaro >= N.TAB.CAUZIONE_PRIGIONE + riserva(stato, g.id)) return { tipo: 'pagaCauzione' };
  return { tipo: 'lanciaDadi' };
}

/** Fermo su una casella libera: comprarla, trovare i soldi che mancano, o rinunciare. */
function mossaAcquisto(stato, g) {
  const c = casella(g.posizione);
  const valore = valorePer(stato, g.id, c.indice);
  const importante = valore >= c.prezzo * 1.4;
  if (g.denaro < c.prezzo) {
    // Solo per una casella che conta si ipoteca qualcosa, e solo se poi basta.
    const ipotecabile = N.proprietaDi(stato, g.id)
      .filter((i) => casella(i).gruppo !== c.gruppo && !voceDi(stato, i).ipotecata && !N.gruppoHaCostruzioni(stato, i)
        && !N.possiedeGruppo(stato, g.id, casella(i).gruppo))
      .reduce((s, i) => s + casella(i).ipoteca, 0);
    if (importante && g.denaro + ipotecabile >= c.prezzo) {
      const passo = raccogli(stato, g.id, { tranne: c.gruppo, soloSciolte: true });
      if (passo) return passo;
    }
    return { tipo: 'rifiutaAcquisto' };
  }
  const resta = g.denaro - c.prezzo;
  if (importante || (valore >= c.prezzo * 0.85 && resta >= riserva(stato, g.id) * 0.5)) return { tipo: 'compra' };
  return { tipo: 'rifiutaAcquisto' };
}

/** La costruzione che rende di più fra quelle ammesse, se dopo resta la riserva. */
function mossaCostruzione(stato, g) {
  const daParte = riserva(stato, g.id);
  const candidate = N.proprietaDi(stato, g.id)
    .filter((i) => {
      const c = casella(i);
      return c.tipo === 'proprieta' && voceDi(stato, i).caseCostruite < 5
        && N.possiedeGruppo(stato, g.id, c.gruppo) && g.denaro - c.costoCasa >= daParte;
    })
    .map((i) => {
      const c = casella(i);
      const n = voceDi(stato, i).caseCostruite;
      // Il salto grosso è alla terza casa: si guarda anche il gradino dopo.
      const salto = Math.max(c.affitti[n + 1] - c.affitti[n], n < 4 ? (c.affitti[n + 2] - c.affitti[n]) / 2 : 0);
      return { i, resa: (salto / c.costoCasa) * (FREQUENZA[c.gruppo] || 1) };
    })
    .sort((a, b) => b.resa - a.resa || b.i - a.i);
  for (const { i } of candidate) {
    const azione = { tipo: 'costruisci', casella: i };
    if (ammessa(stato, g.id, azione)) return azione;
  }
  return null;
}

/** Togliere un'ipoteca quando ci sono soldi in abbondanza (prima i colori completi). */
function mossaDisipoteca(stato, g) {
  const daParte = riserva(stato, g.id);
  const ipotecate = N.proprietaDi(stato, g.id).filter((i) => voceDi(stato, i).ipotecata)
    .sort((a, b) => valoreSciolto(stato, g.id, b) - valoreSciolto(stato, g.id, a));
  for (const i of ipotecate) {
    const completo = N.possiedeGruppo(stato, g.id, casella(i).gruppo);
    if (g.denaro - N.costoDisipoteca(i) >= daParte + (completo ? 0 : 200)) return { tipo: 'disipoteca', casella: i };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Aste
// ---------------------------------------------------------------------------

/** Rilancia a gradini finché la casella vale più dell'offerta, poi passa. */
function mossaAsta(stato, g) {
  const a = stato.asta;
  const tetto = Math.min(valorePer(stato, g.id, a.casella), g.denaro - Math.round(riserva(stato, g.id) * 0.3));
  const minimo = a.offertaMassima + a.incrementoMinimo;
  if (minimo > tetto) return { tipo: 'passaAsta' };
  const gradino = a.offertaMassima < tetto * 0.5 ? Math.max(10, Math.round(tetto * 0.2)) : 10;
  // Cifre tonde, come farebbe una persona; mai sotto il minimo né sopra il tetto.
  const tonda = Math.ceil((a.offertaMassima + gradino) / 5) * 5;
  return { tipo: 'offertaAsta', importo: Math.max(minimo, Math.min(tetto, tonda)) };
}

// ---------------------------------------------------------------------------
// Scambi
// ---------------------------------------------------------------------------

/** Lo stato come sarebbe dopo lo scambio (solo possessi e denaro, senza regole). */
function dopoLoScambio(stato, sc) {
  const s = {
    ...stato,
    giocatori: stato.giocatori.map((g) => ({ ...g })),
    proprieta: { ...stato.proprieta },
  };
  const da = trova(s, sc.daId);
  const a = trova(s, sc.aId);
  da.denaro += sc.chiede.denaro - sc.offre.denaro;
  a.denaro += sc.offre.denaro - sc.chiede.denaro;
  da.cartePrigione += sc.chiede.cartePrigione - sc.offre.cartePrigione;
  a.cartePrigione += sc.offre.cartePrigione - sc.chiede.cartePrigione;
  for (const i of sc.offre.proprieta) s.proprieta[String(i)] = { ...voceDi(stato, i), proprietario: a.id };
  for (const i of sc.chiede.proprieta) s.proprieta[String(i)] = { ...voceDi(stato, i), proprietario: da.id };
  return s;
}

/**
 * Lo scambio conviene a `id`? Conta quello che guadagna lui meno una parte di
 * quello che guadagna l'altro: regalare un colore completo costa caro. Serve
 * anche che gli resti in mano un minimo di denaro.
 */
function conviene(stato, sc, id) {
  const altro = sc.daId === id ? sc.aId : sc.daId;
  const dopo = dopoLoScambio(stato, sc);
  const mio = valoreBeni(dopo, id) - valoreBeni(stato, id);
  const suo = valoreBeni(dopo, altro) - valoreBeni(stato, altro);
  const esce = trova(dopo, id).denaro < trova(stato, id).denaro;
  if (esce && trova(dopo, id).denaro < riserva(dopo, id) * 0.5) return false;
  return mio - PESO_VANTAGGIO_ALTRUI * Math.max(0, suo) >= GUADAGNO_MINIMO;
}

function mossaRisposta(stato, id) {
  const sc = stato.scambio;
  const accetta = { tipo: 'accettaScambio', scambioId: sc.id };
  if (conviene(stato, sc, id) && ammessa(stato, id, accetta)) return accetta;
  return { tipo: 'rifiutaScambio', scambioId: sc.id };
}

const chiaveRichiesta = (id, aId, indice) => `${id}|${aId}|${indice}`;

/**
 * Uno scambio che completa un colore a chi lo propone e che conviene (per
 * quanto può stimare) anche all'altro: prima una casella che serve a lui, poi
 * solo denaro. `memoria` ricorda le richieste già fatte, per non insistere.
 */
function mossaProposta(stato, g, memoria) {
  if (stato.scambio) return null;
  const turno = stato.turno.numero;
  const vuoto = () => ({ denaro: 0, proprieta: [], cartePrigione: 0 });
  const disponibile = g.denaro - Math.round(riserva(stato, g.id) * 0.5);
  for (const gruppo of Object.keys(N.TAB.GRUPPI)) {
    if (gruppo === 'stazione' || gruppo === 'societa') continue;
    const mancanti = N.indiciGruppo(gruppo).filter((i) => voceDi(stato, i).proprietario !== g.id);
    if (mancanti.length !== 1) continue;
    const [manca] = mancanti;
    const aId = voceDi(stato, manca).proprietario;
    const altro = aId && trova(stato, aId);
    if (!altro || altro.fallito || altro.connesso === false || N.gruppoHaCostruzioni(stato, manca)) continue;
    const quando = memoria.get(chiaveRichiesta(g.id, aId, manca));
    if (quando !== undefined && turno - quando < TURNI_PRIMA_DI_RICHIEDERE) continue;

    // Cosa mettere sul piatto: una casella che all'altro completa o avvicina un gruppo, o niente.
    const merce = N.proprietaDi(stato, g.id)
      .filter((i) => casella(i).gruppo !== gruppo && !N.gruppoHaCostruzioni(stato, i)
        && !N.possiedeGruppo(stato, g.id, casella(i).gruppo) && (possessori(stato, casella(i).gruppo)[aId] || 0) > 0)
      .sort((a, b) => (possessori(stato, casella(b).gruppo)[aId] || 0) - (possessori(stato, casella(a).gruppo)[aId] || 0));
    for (const proprieta of [...merce.slice(0, 3).map((i) => [i]), []]) {
      for (let denaro = 0; denaro <= Math.max(0, disponibile); denaro += 10) {
        const sc = { daId: g.id, aId, offre: { ...vuoto(), proprieta, denaro }, chiede: { ...vuoto(), proprieta: [manca] } };
        if (!conviene(stato, sc, g.id)) break; // aggiungere altro denaro può solo peggiorare
        if (!conviene(stato, sc, aId)) continue;
        const azione = { tipo: 'proponiScambio', aId, offre: sc.offre, chiede: sc.chiede };
        if (!ammessa(stato, g.id, azione)) break;
        memoria.set(chiaveRichiesta(g.id, aId, manca), turno);
        return azione;
      }
    }
  }
  return null;
}

/** A dadi fermi: scambi, case, ipoteche da togliere; poi si chiude il turno. */
function mossaGestione(stato, g, { random, memoria }) {
  const chiave = `${g.id}|turno`;
  if (memoria.get(chiave) !== stato.turno.numero) {
    memoria.set(chiave, stato.turno.numero); // un tentativo di scambio per turno
    if (random() < PROBABILITA_SCAMBIO) {
      const proposta = mossaProposta(stato, g, memoria);
      if (proposta) return proposta;
    }
  }
  return mossaCostruzione(stato, g) || mossaDisipoteca(stato, g) || { tipo: 'finisciTurno' };
}

/** Un debito aperto: si raccoglie il denaro un passo alla volta, o si fallisce. */
function mossaDebito(stato, g) {
  if (motore.patrimonioLiquidabile(stato, g.id) >= stato.debito.importo) {
    const passo = raccogli(stato, g.id);
    if (passo) return passo;
  }
  return { tipo: 'dichiaraBancarotta' };
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/**
 * La prossima mossa del giocatore del computer `id`, o null se adesso non ha
 * niente da fare. Non muta lo stato; `memoria` (una Map che resta alla stanza)
 * ricorda le richieste di scambio già fatte.
 */
function decidi(stato, id, { random = Math.random, memoria = new Map() } = {}) {
  const g = stato && trova(stato, id);
  if (!g || g.fallito) return null;
  const { fase } = stato;
  if (fase === 'lobby' || fase === 'finePartita') return null;
  if (stato.scambio && stato.scambio.aId === id && fase !== 'asta') return mossaRisposta(stato, id);
  if (!motore.chiDeveAgire(stato).includes(id)) return null;
  switch (fase) {
    case 'ordine':
    case 'lancioAffitto': return { tipo: 'lanciaDadi' };
    case 'daLanciare': return g.inPrigione ? mossaPrigione(stato, g) : { tipo: 'lanciaDadi' };
    case 'daDecidereAcquisto': return mossaAcquisto(stato, g);
    case 'asta': return mossaAsta(stato, g);
    case 'debito': return mossaDebito(stato, g);
    case 'mossa': return mossaGestione(stato, g, { random, memoria });
    default: return null;
  }
}

/** Fra i giocatori del computer `ids`, chi si muove adesso e come: { giocatoreId, azione } o null. */
function prossima(stato, ids, { random = Math.random, memoria = new Map() } = {}) {
  const inAttesa = ids.filter((id) => (stato.scambio && stato.scambio.aId === id && stato.fase !== 'asta')
    || motore.chiDeveAgire(stato).includes(id));
  if (!inAttesa.length) return null;
  // In asta possono essere in tanti: non offre sempre lo stesso per primo.
  const giocatoreId = inAttesa[Math.floor(random() * inAttesa.length)] || inAttesa[0];
  const azione = decidi(stato, giocatoreId, { random, memoria });
  return azione ? { giocatoreId, azione } : null;
}

// ---------------------------------------------------------------------------
// Tempi
// ---------------------------------------------------------------------------

// Gli stessi tempi del tabellone (client/js/tabellone.js, `tempiPercorso`): il
// computer aspetta che la scena di prima sia finita. Un test confronta i due.
const SCENA_DADI = 720;
const PASSO_MIN = 70;
const PASSO_MAX = 230;
const PERCORSO_MAX = 2600;
const PAUSA_CARTA = 2800;
const MARGINE = 220;

/** Quanto dura sul tabellone la scena degli eventi dell'ultima mossa, in ms. */
function durataScena(eventi) {
  let t = 0;
  for (const e of eventi || []) {
    const d = e.dati || {};
    if (e.tipo === 'dadi' || e.tipo === 'lancioOrdine') t += SCENA_DADI;
    if (e.tipo === 'movimento') {
      const passi = Math.max(1, Math.abs(d.passi || 0));
      if (d.causa === 'carta') t += PAUSA_CARTA;
      t += passi * Math.max(PASSO_MIN, Math.min(PASSO_MAX, PERCORSO_MAX / passi));
    }
    if (e.tipo === 'prigione') t += PASSO_MAX + (d.motivo === 'carta' ? PAUSA_CARTA : 0);
    if (e.tipo === 'partitaIniziata') t += 2400;
  }
  // Una carta che non sposta la pedina va comunque letta.
  const carte = (eventi || []).filter((e) => e.tipo === 'carta').length;
  const conSpostamento = (eventi || []).filter((e) => (e.tipo === 'movimento' && e.dati && e.dati.causa === 'carta')
    || (e.tipo === 'prigione' && e.dati && e.dati.motivo === 'carta')).length;
  t += Math.max(0, carte - conSpostamento) * PAUSA_CARTA;
  return t > 0 ? t + MARGINE : 0;
}

/** Quanto ci pensa: poco per un lancio, di più per un'offerta o uno scambio. */
const PENSIERO = Object.freeze({
  lanciaDadi: 900, finisciTurno: 700, passaAsta: 1100, offertaAsta: 1500, compra: 1200, rifiutaAcquisto: 1300,
  accettaScambio: 2600, rifiutaScambio: 2600, proponiScambio: 1400, costruisci: 900, dichiaraBancarotta: 1800,
});

function attesa(azione, eventi, random = Math.random) {
  const base = PENSIERO[azione && azione.tipo] || 1000;
  return Math.round(durataScena(eventi) + base * (0.85 + random() * 0.4));
}

module.exports = {
  NOMI,
  decidi,
  prossima,
  conviene,
  valorePer,
  riserva,
  durataScena,
  attesa,
};
