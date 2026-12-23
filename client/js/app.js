/**
 * client/js/app.js
 *
 * Punto d'ingresso del client (INTERFACCE.md §4.2 e §4.8).
 *
 * - `creaStore()`: stato locale dell'interfaccia (StatoClient) con
 *   getState / setState / subscribe / dispatch. Lo stato di partita
 *   autorevole arriva dal server e sostituisce quello locale.
 * - Collega la rete (rete.js): instrada le azioni `dispatch` verso il server,
 *   riprende la sessione salvata (token) dopo un refresh o una caduta di rete,
 *   smista i messaggi in arrivo.
 * - Orchestra l'interfaccia: lobby.js finché la partita non parte, poi
 *   tabellone.js e pannelli.js; dialoghi.js per le finestre modali e i toast.
 * - Gestisce le transizioni lobby → partita → fine partita.
 *
 * Confini concordati con gli altri moduli:
 *   tabellone.render(#tabellone, partita, { caselle, gruppi, mioId, animazioni })
 *     una volta all'ingresso in partita, poi tabellone.aggiorna(partita);
 *   pannelli.render(#pannelli, statoClient, dispatch) a ogni cambio di stato
 *     (pannelli apre da sé i dialoghi automatici: acquisto, asta, debito…);
 *   dialoghi.apri / chiudiTutti / toast per ui:apriDialogo, ui:chiudiDialogo,
 *     ui:toast.
 */

/** I 17 tipi di azione di gioco (§2.4): vanno al server come `{ tipo: 'azione', azione }`. */
export const AZIONI_GIOCO = Object.freeze([
  'lanciaDadi', 'compra', 'rifiutaAcquisto', 'offertaAsta', 'passaAsta',
  'costruisci', 'vendiCasa', 'ipoteca', 'disipoteca', 'proponiScambio',
  'accettaScambio', 'rifiutaScambio', 'pagaCauzione', 'usaCartaPrigione',
  'finisciTurno', 'dichiaraBancarotta', 'abbandona',
]);

/** Messaggi di protocollo inviati così come sono (§3.2). */
export const MESSAGGI_PROTOCOLLO = Object.freeze([
  'creaStanza', 'entraStanza', 'avviaPartita', 'riconnetti', 'esciStanza',
  'chiudiStanza', 'cacciaGiocatore', 'cediAdmin', 'lasciaAdmin', 'impostaRegole', 'prendoTempo',
  'tempoScambio', 'rivincita', 'aggiungiBot',
]);

/** Dove il browser ricorda la chiave del link da admin. */
const CHIAVE_ADMIN = 'monopoly.admin';

/**
 * Legge la chiave admin da un frammento come `#admin=CHIAVE` (il frammento non
 * viene mai inviato al server nelle richieste HTTP). Ritorna null se manca.
 */
export function chiaveAdminDaFrammento(frammento) {
  const m = /^#?admin=([^&]+)/.exec(String(frammento || ''));
  if (!m) return null;
  let chiave;
  try { chiave = decodeURIComponent(m[1]); } catch { return null; }
  return /^[A-Za-z0-9+/=_-]{16,128}$/.test(chiave) ? chiave : null;
}

function leggiChiaveAdmin() {
  const dalLink = chiaveAdminDaFrammento(globalThis.location?.hash);
  if (dalLink) {
    try { globalThis.localStorage?.setItem(CHIAVE_ADMIN, dalLink); } catch { /* si usa solo per questa pagina */ }
    // Via la chiave dalla barra degli indirizzi: non deve finire in uno screenshot o in un link copiato.
    history.replaceState(null, '', location.pathname + location.search);
    return dalLink;
  }
  try { return chiaveAdminDaFrammento(`admin=${globalThis.localStorage?.getItem(CHIAVE_ADMIN) || ''}`); } catch { return null; }
}

function dimenticaChiaveAdmin() {
  try { globalThis.localStorage?.removeItem(CHIAVE_ADMIN); } catch { /* ignora */ }
}

/** Quanti eventi tenere nello store (per toast e cronaca). */
export const MAX_EVENTI = 100;

/** Quanti eventi di cronaca tenere in `partita.log` (come LOG_MAX del server). */
export const MAX_LOG = 200;

function chiaveLog(ev) {
  return `${ev.t}|${ev.tipo}|${ev.giocatoreId || ''}|${ev.testo || ''}`;
}

/**
 * Unisce la cronaca già nota con quella di un nuovo `stato`. Negli
 * aggiornamenti il server manda solo gli eventi nuovi (`logSoloNuovi`): si
 * accodano così come sono. La cronaca completa (ingresso e riconnessione) o la
 * sua coda (`riconnetti` ripetuto) si ricuciono invece ritrovando il punto di
 * contatto, senza doppioni. Così la cronaca e la classifica finale vedono
 * tutta la partita.
 *
 * @param {object[]|undefined} precedente  log dello stato che avevamo
 * @param {object[]|undefined} nuovo       log dello stato appena ricevuto
 * @param {boolean} [soloNuovi]            `nuovo` contiene solo eventi mai ricevuti (`stato.logSoloNuovi`)
 * @returns {object[]}
 */
export function unisciLog(precedente, nuovo, soloNuovi = false) {
  const prima = Array.isArray(precedente) ? precedente : [];
  const dopo = Array.isArray(nuovo) ? nuovo : [];
  if (prima.length === 0) return dopo;
  if (dopo.length === 0) return prima;
  if (soloNuovi) return [...prima, ...dopo].slice(-MAX_LOG);
  const ultima = chiaveLog(prima[prima.length - 1]);
  let contatto = -1;
  for (let i = dopo.length - 1; i >= 0; i -= 1) {
    if (chiaveLog(dopo[i]) === ultima) {
      contatto = i;
      break;
    }
  }
  return [...prima, ...dopo.slice(contatto + 1)].slice(-MAX_LOG);
}

/** Chiavi di salvataggio nel browser. */
export const CHIAVE_SESSIONE = 'monopoly.sessione';
export const CHIAVE_PREFERENZE = 'monopoly.preferenze';

/** StatoClient iniziale (§4.2, più i campi `lobby` e `preferenze` usati da lobby.js). */
export function statoIniziale() {
  return {
    connessione: 'connessione',
    io: null,
    partita: null,
    eventi: [],
    errore: null,
    selezione: null,
    dialogo: null,
    lobby: { codiceUrl: null, inAttesa: false, ripresa: false, link: null },
    preferenze: { nome: '', colore: null },
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * Crea lo store dell'applicazione.
 *
 * @param {object} [iniziale]  Campi che sovrascrivono lo stato iniziale.
 * @param {{
 *   invia?: (messaggio: object) => void,          // azioni di gioco già incapsulate
 *   protocollo?: (messaggio: object) => void,     // creaStanza, entraStanza, …
 *   apriDialogo?: (tipo: string, dati: object, dispatch: Function) => unknown,
 *   chiudiDialogo?: () => void,
 *   toast?: (testo: string, opzioni: { livello?: string, durata?: number }) => void,
 *   altro?: (azione: object) => boolean,          // azioni ui:* aggiuntive
 * }} [gestori]  Collegamenti verso rete e interfaccia (iniettati, così lo
 *   store resta testabile da solo).
 * @returns {{
 *   getState: () => object,
 *   setState: (parziale: object) => void,
 *   subscribe: (fn: (stato: object, precedente: object) => void) => () => void,
 *   dispatch: (azione: { tipo: string }) => void,
 * }}
 */
export function creaStore(iniziale = {}, gestori = {}) {
  let stato = { ...statoIniziale(), ...iniziale };
  const ascoltatori = new Set();

  function getState() {
    return stato;
  }

  /** Merge superficiale + notifica a tutti gli ascoltatori. */
  function setState(parziale) {
    if (!parziale || typeof parziale !== 'object') return;
    const precedente = stato;
    stato = { ...stato, ...parziale };
    for (const fn of [...ascoltatori]) {
      try {
        fn(stato, precedente);
      } catch (err) {
        console.error('[store] errore in un ascoltatore:', err);
      }
    }
  }

  function subscribe(fn) {
    ascoltatori.add(fn);
    return () => ascoltatori.delete(fn);
  }

  function dispatch(azione) {
    if (!azione || typeof azione.tipo !== 'string') {
      console.warn('[store] azione non valida:', azione);
      return;
    }
    const { tipo } = azione;

    if (AZIONI_GIOCO.includes(tipo)) {
      gestori.invia?.({ tipo: 'azione', azione });
      return;
    }
    if (MESSAGGI_PROTOCOLLO.includes(tipo)) {
      (gestori.protocollo || gestori.invia)?.(azione);
      return;
    }

    switch (tipo) {
      case 'ui:seleziona':
        setState({ selezione: Number.isInteger(azione.indice) ? azione.indice : null });
        return;
      case 'ui:apriDialogo':
        gestori.apriDialogo?.(azione.dialogo, azione.dati || {}, dispatch);
        setState({ dialogo: azione.dialogo || null });
        return;
      case 'ui:chiudiDialogo':
        gestori.chiudiDialogo?.();
        setState({ dialogo: null });
        return;
      case 'ui:toast':
        gestori.toast?.(azione.testo, { livello: azione.livello || 'info', durata: azione.durata });
        return;
      case 'ui:errore':
        setState({ errore: azione.errore || null });
        return;
      case 'ui:pulisciErrore':
        if (stato.errore) setState({ errore: null });
        return;
      default:
        if (!gestori.altro || !gestori.altro(azione)) {
          console.warn('[store] azione sconosciuta:', tipo);
        }
    }
  }

  return {
    getState,
    setState,
    subscribe,
    dispatch,
  };
}

// ---------------------------------------------------------------------------
// Sessione e preferenze salvate nel browser
// ---------------------------------------------------------------------------

/**
 * La sessione `{ codice, giocatoreId, token }` sta in sessionStorage:
 * sopravvive al refresh della scheda ma non è condivisa con le altre schede,
 * così ogni scheda dello stesso browser è un giocatore distinto (e due schede
 * non si rubano il posto a vicenda). Chiudendo la scheda questa sessione si
 * perde; resta la copia di ripresa in localStorage (vedi CHIAVE_RIPRESA), che
 * si usa solo premendo «Riprendi la partita».
 */
export function leggiSessione() {
  for (const archivio of archivi()) {
    try {
      const s = JSON.parse(archivio.getItem(CHIAVE_SESSIONE) || 'null');
      if (s && typeof s.codice === 'string' && typeof s.token === 'string' && typeof s.giocatoreId === 'string') {
        return { codice: s.codice, giocatoreId: s.giocatoreId, token: s.token };
      }
    } catch {
      /* dato corrotto o archivio non accessibile */
    }
  }
  return null;
}

export function salvaSessione(io) {
  const testo = JSON.stringify({ codice: io.codice, giocatoreId: io.giocatoreId, token: io.token });
  for (const archivio of archivi()) {
    try {
      archivio.setItem(CHIAVE_SESSIONE, testo);
    } catch {
      /* navigazione privata o quota piena: si gioca lo stesso, senza ripresa */
    }
  }
}

export function cancellaSessione() {
  for (const archivio of archivi()) {
    try {
      archivio.removeItem(CHIAVE_SESSIONE);
    } catch {
      /* ignora */
    }
  }
}

/**
 * Nel browser resta solo il colore della pedina. Il nome no: su un computer
 * condiviso il campo si apriva già compilato con il nome di chi aveva giocato
 * prima. Un nome salvato dalle versioni precedenti viene cancellato.
 */
function leggiPreferenze() {
  try {
    const p = JSON.parse(globalThis.localStorage?.getItem(CHIAVE_PREFERENZE) || 'null');
    if (p && typeof p === 'object') {
      const colore = typeof p.colore === 'string' ? p.colore : null;
      if ('nome' in p) salvaPreferenze({ colore });
      return { nome: '', colore };
    }
  } catch {
    /* ignora */
  }
  return { nome: '', colore: null };
}

function salvaPreferenze(preferenze) {
  try {
    globalThis.localStorage?.setItem(CHIAVE_PREFERENZE, JSON.stringify({ colore: preferenze.colore ?? null }));
  } catch {
    /* ignora */
  }
}

/** L'archivio della sessione (solo sessionStorage), o nessuno se è bloccato. */
function archivi() {
  const lista = [];
  try { if (globalThis.sessionStorage) lista.push(globalThis.sessionStorage); } catch { /* bloccato */ }
  return lista;
}

/** Le versioni precedenti salvavano la sessione anche in localStorage: via. */
function rimuoviSessioneCondivisa() {
  try { globalThis.localStorage?.removeItem(CHIAVE_SESSIONE); } catch { /* bloccato */ }
}

/**
 * Copia dell'ultima sessione in localStorage, usata SOLO su richiesta
 * esplicita dell'utente ("Riprendi la partita") quando la scheda è stata
 * chiusa per sbaglio: non viene mai ripresa in automatico, quindi due schede
 * non si contendono lo stesso giocatore.
 */
export const CHIAVE_RIPRESA = 'monopoly.ripresa';

export function leggiRipresa() {
  try {
    const s = JSON.parse(globalThis.localStorage?.getItem(CHIAVE_RIPRESA) || 'null');
    if (s && typeof s.codice === 'string' && typeof s.token === 'string' && typeof s.giocatoreId === 'string') {
      return { codice: s.codice, giocatoreId: s.giocatoreId, token: s.token };
    }
  } catch {
    /* dato corrotto o archivio non accessibile */
  }
  return null;
}

function salvaRipresa(io) {
  try {
    globalThis.localStorage?.setItem(CHIAVE_RIPRESA,
      JSON.stringify({ codice: io.codice, giocatoreId: io.giocatoreId, token: io.token }));
  } catch {
    /* ignora */
  }
}

/**
 * Canale fra le schede dello stesso browser. Serve a una cosa sola: prima di
 * offrire «Riprendi la partita» si chiede se quel giocatore è già collegato in
 * un'altra scheda, perché riprenderlo qui butterebbe fuori quella.
 */
export const CANALE_SCHEDE = 'monopoly.schede';

/**
 * Questa scheda sta giocando, collegata, con il giocatore della `domanda`
 * (`{ codice, giocatoreId }`)? `fermata` è lo stato della connessione fermata
 * dal server (scheda sostituita o chiusa): in quel caso qui non si gioca più.
 */
export function giocaQui(stato, fermata, domanda) {
  const io = stato && stato.io;
  return Boolean(io && domanda && io.codice === domanda.codice && io.giocatoreId === domanda.giocatoreId
    && !fermata && stato.connessione === 'connesso');
}

/** Cancella la copia di ripresa, ma solo se è quella del token indicato. */
function dimenticaRipresa(token) {
  const salvata = leggiRipresa();
  if (!salvata || (token && salvata.token !== token)) return;
  try { globalThis.localStorage?.removeItem(CHIAVE_RIPRESA); } catch { /* ignora */ }
}

// ---------------------------------------------------------------------------
// Utilità
// ---------------------------------------------------------------------------

/**
 * Formatta un importo intero in euro: 1500 → "1.500 €". Stessa regola di
 * `euro` in dialoghi.js e tabellone.js e del server (punto delle migliaia
 * anche sotto i 10.000, cosa che `toLocaleString('it-IT')` non garantisce).
 */
export function formattaEuro(importo) {
  const v = Math.round(Number(importo) || 0);
  const cifre = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0 ? '−' : ''}${cifre} €`;
}

/** Importa un modulo senza far cadere l'app se manca o ha un errore. */
async function caricaModulo(percorso) {
  try {
    return await import(percorso);
  } catch (err) {
    console.error(`[app] impossibile caricare ${percorso}:`, err);
    return null;
  }
}

/** Fase → vista dell'app. */
export function vistaPer(partita) {
  if (!partita || partita.fase === 'lobby') return 'lobby';
  return partita.fase === 'finePartita' ? 'fine' : 'partita';
}

/** Codici di errore che riguardano la lobby (mostrati nel form, non come toast). */
const ERRORI_LOBBY = new Set([
  'STANZA_INESISTENTE', 'STANZA_PIENA', 'PARTITA_INIZIATA', 'NOME_NON_VALIDO',
  'NOME_OCCUPATO', 'COLORE_NON_VALIDO', 'COLORE_OCCUPATO', 'GIA_IN_STANZA',
]);

/**
 * Decide se e come notificare un evento con un toast. La cronaca completa è
 * già in #pannelli (role="log", regione viva): qui solo ciò che merita
 * attenzione. Per non far leggere tutto due volte agli screen reader, in
 * partita chi chiama mostra questi toast come `silenzioso` (solo visivi).
 *
 * @returns {{ testo: string, livello: string, durata?: number } | null}
 */
export function toastPerEvento(evento, partita, mioId) {
  if (!evento || typeof evento.tipo !== 'string') return null;
  const d = evento.dati || {};
  const nome = (id) => partita?.giocatori?.find((g) => g.id === id)?.nome || 'Un giocatore';
  const testo = evento.testo || '';
  const suDiMe = evento.giocatoreId === mioId;

  switch (evento.tipo) {
    case 'partitaIniziata':
      return d.lancioIniziale
        ? { testo: 'La partita è iniziata! Prima tutti lanciano i dadi: chi fa di più comincia.', livello: 'successo', durata: 6000 }
        : { testo: 'La partita è iniziata! Buon divertimento.', livello: 'successo' };
    case 'spareggio':
      return Array.isArray(d.giocatori) && d.giocatori.includes(mioId)
        ? { testo: `Pareggio a ${d.totale}: rilanci per ${d.da === 1 ? 'decidere chi comincia' : `il ${d.da}° posto`}`, livello: 'avviso', durata: 6000 }
        : { testo, livello: 'info' };
    case 'regoleImpostate':
      return suDiMe ? { testo: 'Regole salvate: gli altri le vedono nella sala d\'attesa', livello: 'successo' } : { testo, livello: 'info' };
    case 'proprietaIniziali':
      return suDiMe ? { testo: `Parti con: ${testo.replace(/^.*? riceve /, '')}`, livello: 'successo', durata: 7000 } : null;
    case 'piatto':
      return { testo, livello: suDiMe ? 'successo' : 'info', durata: 6000 };
    case 'ordineDeciso':
      return { testo: suDiMe ? 'Hai fatto il punteggio più alto: cominci tu!' : testo, livello: 'successo', durata: 7000 };
    case 'turno':
      // «Tocca a te» lo dicono già tabellone, pannello, titolo della scheda e
      // suono: il messaggio a comparsa era la quinta volta.
      return null;
    case 'giocatoreEntrato':
      // Chi entra compare nell'elenco della sala d'attesa (che lo annuncia
      // anche agli screen reader): il messaggio copriva il titolo della sala.
      return null;
    case 'rivincita':
      return { testo: testo || 'Rivincita: si torna in sala d’attesa', livello: 'successo', durata: 6000 };
    case 'giocatoreUscito':
      return { testo: testo || `${nome(d.giocatoreId)} è uscito dalla stanza`, livello: 'info' };
    case 'connessione':
      if (d.giocatoreId === mioId) return null;
      return {
        testo: testo || `${nome(d.giocatoreId)} ${d.connesso ? 'è di nuovo connesso' : 'si è disconnesso'}`,
        livello: d.connesso ? 'info' : 'avviso',
      };
    case 'affitto': {
      const livello = d.daId === mioId ? 'avviso' : d.aId === mioId ? 'successo' : 'info';
      return { testo, livello };
    }
    case 'acquisto':
      // All'asta lo dice già "Asta chiusa: … va a …".
      return d.tramite === 'asta' ? null : { testo, livello: 'info' };
    case 'astaInizio': {
      // A chi partecipa si apre la finestra dell'asta, che dice già tutto.
      const io = partita?.giocatori?.find((g) => g.id === mioId);
      return io && !io.fallito && d.esclusoId !== mioId ? null : { testo, livello: 'info' };
    }
    case 'astaFine':
    case 'scambioAccettato':
      return { testo, livello: 'info' };
    case 'affittoDaLanciare':
      return suDiMe
        ? { testo: `Lancia i dadi: pagherai ${d.moltiplicatore || 10} volte il risultato ${d.aId ? `a ${nome(d.aId)}` : ''}`.trim(), livello: 'avviso', durata: 7000 }
        : null;
    case 'carta':
      // La carta compare grande sul tabellone e nella cronaca (letta dagli
      // screen reader): il messaggio a comparsa la ripeteva soltanto.
      return null;
    case 'tassa':
      return suDiMe ? { testo, livello: 'avviso' } : null;
    case 'passaggioVia':
      return suDiMe ? { testo: testo || `Passi dal Via: ritiri ${formattaEuro(d.importo)}`, livello: 'successo' } : null;
    case 'prigione':
      return { testo, livello: suDiMe ? 'avviso' : 'info' };
    case 'avvisoInattivita':
      // Solo a chi deve agire: gli altri lo vedono già nel turno che non avanza.
      if (!Array.isArray(d.giocatori) || !d.giocatori.includes(mioId)) return null;
      return {
        testo: d.debito
          ? `Hai ancora ${d.secondi || 30} secondi per saldare il debito, poi scatta la bancarotta.`
          : `Hai ancora ${d.secondi || 30} secondi per giocare, poi la partita va avanti senza aspettarti.`,
        livello: 'errore',
        durata: 8000,
      };
    case 'turnoSaltato':
      return suDiMe && d.motivo === 'inattivo' ? { testo, livello: 'avviso', durata: 6000 } : null;
    case 'admin':
      return suDiMe ? { testo: 'Ora amministri tu questa stanza', livello: 'successo' } : null;
    case 'host':
      // Chi guidava la stanza è scollegato da 45 secondi: il ruolo è passato.
      return suDiMe
        ? { testo: 'Ora la stanza la guidi tu: puoi togliere un giocatore o chiuderla da «Gestisci la stanza».', livello: 'successo', durata: 7000 }
        : null;
    case 'abbandono':
      // L'abbandono voluto lo dice già il messaggio sui beni; quello d'ufficio
      // (assente da troppo, debito non saldato in tempo) va spiegato.
      return d.motivo === 'assente' || d.motivo === 'debito' ? { testo, livello: 'avviso', durata: 6000 } : null;
    case 'scambioProposto':
      // A chi la riceve la proposta compare già, per intero, nel pannello del turno.
      return null;
    case 'tempoScambio':
      // Lo vede chi ha fatto la proposta: il conto alla rovescia si è allungato.
      return partita && partita.scambio && partita.scambio.daId === mioId && d.scambioId === partita.scambio.id
        ? { testo: `${nome(evento.giocatoreId)} prende altri 30 secondi per rispondere`, livello: 'info' }
        : null;
    case 'scambioRifiutato':
      return d.scambio && (d.scambio.daId === mioId || d.scambio.aId === mioId) ? { testo, livello: 'info' } : null;
    case 'debito':
      // A chi deve pagare si apre la finestra «Devi saldare un debito», che
      // dice già tutto: una notifica sopra ne coprirebbe il titolo.
      return suDiMe ? null : { testo, livello: 'avviso' };
    case 'bancarotta':
      // A chi fallisce lo dice la finestra «Sei in bancarotta», in seconda
      // persona; agli altri la notifica.
      return suDiMe ? null : { testo, livello: 'errore', durata: 7000 };
    case 'finePartita':
      // Lo dicono già il centro del tabellone, i coriandoli e la classifica
      // che si apre subito dopo: una notifica ne coprirebbe il titolo.
      return null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Avvio dell'applicazione nel browser
// ---------------------------------------------------------------------------

async function avvia() {
  const el = {
    app: document.getElementById('app'),
    lobby: document.getElementById('lobby'),
    tabellone: document.getElementById('tabellone'),
    pannelli: document.getElementById('pannelli'),
    dialoghi: document.getElementById('dialoghi'),
    toast: document.getElementById('toast'),
    connessione: document.getElementById('connessione'),
    marchio: document.querySelector('.barra__marchio'),
    barraStanza: document.getElementById('barra-stanza'),
    barraAzioni: document.getElementById('barra-azioni'),
  };

  // Moduli caricati in parallelo; se uno manca il resto funziona comunque.
  const [rete, lobby, tabellone, pannelli, dialoghi, dati] = await Promise.all([
    caricaModulo('/js/rete.js'),
    caricaModulo('/js/lobby.js'),
    caricaModulo('/js/tabellone.js'),
    caricaModulo('/js/pannelli.js'),
    caricaModulo('/js/dialoghi.js'),
    caricaModulo('/dati/tabellone.js'),
  ]);

  if (!rete || !lobby) {
    el.lobby.replaceChildren(Object.assign(document.createElement('p'), {
      className: 'messaggio messaggio--errore',
      textContent: 'Non riesco a caricare il gioco. Ricarica la pagina; se il problema continua, il server potrebbe essere irraggiungibile.',
    }));
    return;
  }

  const CASELLE = dati?.CASELLE || [];
  const GRUPPI = dati?.GRUPPI || {};
  /** Senza dati o senza i moduli di gioco la partita non si può disegnare. */
  const giocoCaricato = CASELLE.length > 0 && Boolean(tabellone) && Boolean(pannelli);

  // ----- Parametri iniziali: ?stanza= e sessione salvata ------------------
  const parametri = new URLSearchParams(location.search);
  let chiaveAdmin = leggiChiaveAdmin();
  // Il link da admin aperto in una scheda che è già sul gioco cambia solo il
  // frammento, senza ricaricare la pagina: lo si fa qui, così la chiave vale.
  globalThis.addEventListener?.('hashchange', () => {
    if (chiaveAdminDaFrammento(location.hash)) location.reload();
  });

  // La barra va su due righe quando ha più pulsanti (Admin, Regole…): i
  // messaggi a comparsa partono sotto la sua altezza vera, non sopra i pulsanti.
  const barraEl = document.querySelector('.barra');
  if (barraEl && typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--altezza-barra-viva', `${barraEl.offsetHeight}px`);
    }).observe(barraEl);
  }
  const codiceUrl = lobby.normalizzaCodice(parametri.get('stanza'));
  rimuoviSessioneCondivisa();
  const salvata = leggiSessione();
  // Si riprende la sessione salvata solo se il link non punta a un'altra stanza.
  let daRiprendere = salvata && (!codiceUrl || codiceUrl === salvata.codice) ? salvata : null;
  // Scheda chiusa per sbaglio: la partita si può riprendere, ma solo premendo
  // il pulsante nella barra (mai in automatico).
  const copiaRipresa = salvata ? null : leggiRipresa();
  let ripresaPossibile = copiaRipresa && (!codiceUrl || codiceUrl === copiaRipresa.codice) ? copiaRipresa : null;
  // Prima di offrirla si chiede alle altre schede se quel giocatore è già
  // collegato da lì (vedi in fondo): nel frattempo il pulsante non compare.
  let canaleSchede = null;
  try {
    if (typeof BroadcastChannel === 'function') canaleSchede = new BroadcastChannel(CANALE_SCHEDE);
  } catch { /* canale non disponibile: si offre la ripresa come prima */ }
  let ripresaInVerifica = Boolean(ripresaPossibile) && Boolean(canaleSchede);

  /** @type {ReturnType<typeof rete.connetti>|null} */
  let conn = null;
  /** Nome e colore in attesa del codice dopo `creaStanza`. */
  let creazioneInAttesa = null;
  /** Ultimo `entraStanza` inviato: serve a riprovare se il colore è già preso. */
  let ingressoInCorso = null;
  let contatoreRif = 0;
  let eraCaduta = false;
  /**
   * Connessione fermata dal server: 'sostituita' (partita aperta in un'altra
   * scheda), 'definitiva' (chiusa per errori) oppure null. Decide il pulsante
   * mostrato nella barra ("Usa questa scheda" / "Riconnetti").
   */
  let fermata = null;

  const movimentoRidotto = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

  // ----- Toast -------------------------------------------------------------
  // I messaggi sugli eventi di gioco arrivano dal server prima del nuovo stato:
  // li teniamo da parte e li mostriamo quando dadi e pedina si sono fermati,
  // così "paga l'affitto" non compare mentre la pedina sta ancora camminando.
  let toastInCoda = [];
  let timerToast = null;
  function accodaToast(t) {
    toastInCoda.push(t);
    clearTimeout(timerToast);
    timerToast = setTimeout(svuotaToast, 250); // nessuno stato in arrivo: mostrali comunque
  }
  function svuotaToast() {
    clearTimeout(timerToast);
    const coda = toastInCoda;
    toastInCoda = [];
    if (!coda.length) return;
    const attesa = typeof tabellone?.attesa === 'function' ? tabellone.attesa() : 0;
    setTimeout(() => coda.forEach((t) => mostraToast(t.testo, { ...t, silenzioso: true })), attesa);
  }

  function mostraToast(testo, opzioni = {}) {
    if (!testo) return;
    if (typeof dialoghi?.toast === 'function') {
      try {
        dialoghi.toast(testo, {
          livello: opzioni.livello || 'info',
          durata: opzioni.durata || 4000,
          silenzioso: Boolean(opzioni.silenzioso),
        });
        return;
      } catch (err) {
        console.error('[app] dialoghi.toast:', err);
      }
    }
    toastDiRiserva(el.toast, testo, opzioni);
  }

  // ----- Invio verso il server --------------------------------------------
  /** Messaggi di protocollo: se la connessione non è ancora pronta restano in coda. */
  function invia(messaggio) {
    if (!conn) return false;
    const inviato = conn.invia(messaggio);
    // Durante la prima connessione l'attesa è normale: niente avviso.
    if (!inviato && conn.stato() !== 'connessione') {
      mostraToast('Sei offline: invierò la richiesta appena torna la connessione.', { livello: 'avviso' });
    }
    return inviato;
  }

  /**
   * Azioni di gioco: mai in coda. Eseguite in ritardo, a contesto cambiato,
   * verrebbero solo rifiutate dal server con una pioggia di errori.
   */
  function inviaAzione(messaggio) {
    if (!conn) return false;
    const inviato = conn.invia(messaggio, { accoda: false });
    if (!inviato) {
      mostraToast('Sei offline: l\'azione non è stata inviata. Riprova appena torna la connessione.', { livello: 'avviso' });
    }
    return inviato;
  }

  function aggiornaLobby(parziale) {
    store.setState({ lobby: { ...store.getState().lobby, ...parziale } });
  }

  /** Gestione dei messaggi di protocollo emessi da lobby.js. */
  function gestisciProtocollo(azione) {
    switch (azione.tipo) {
      case 'creaStanza':
        salvaPreferenze({ nome: azione.nome, colore: azione.colore });
        creazioneInAttesa = { nome: azione.nome, colore: azione.colore };
        store.setState({ errore: null, preferenze: { nome: azione.nome, colore: azione.colore } });
        aggiornaLobby({ inAttesa: true });
        invia({ tipo: 'creaStanza', rif: 'crea' });
        return;
      case 'entraStanza':
        salvaPreferenze({ nome: azione.nome, colore: azione.colore });
        store.setState({ errore: null, preferenze: { nome: azione.nome, colore: azione.colore } });
        aggiornaLobby({ inAttesa: true });
        entra(azione.codice, azione.nome, azione.colore);
        return;
      case 'avviaPartita':
        aggiornaLobby({ inAttesa: true });
        invia({ tipo: 'avviaPartita', rif: 'avvia', regole: azione.regole || undefined });
        return;
      case 'esciStanza':
        invia({ tipo: 'esciStanza', rif: 'esci' });
        tornaAllInizio({ mantieniConnessione: true });
        return;
      case 'riconnetti':
        invia({ ...azione, rif: 'riconnetti' });
        return;
      default:
        invia(azione);
    }
  }

  /**
   * Invia `entraStanza`. Senza colore scelto il server ne assegna uno libero;
   * se quello scelto è già preso si riprova una volta senza (vedi gestisciErrore).
   */
  function entra(codice, nome, colore, { ritentato = false } = {}) {
    ingressoInCorso = { codice, nome, colore: colore || null, ritentato };
    invia({ tipo: 'entraStanza', codice, nome, colore: colore || undefined, rif: 'entra' });
  }

  /** La stanza non c'è più (chiusa dal server): si torna al form con un avviso. */
  function stanzaPersa(messaggio) {
    if (!store.getState().io && !daRiprendere) return;
    tornaAllInizio({ mantieniConnessione: true });
    // A partita finita la stanza si chiude da sola: non è un problema, è il saluto.
    const finita = /^La partita è finita/.test(messaggio || '');
    mostraToast(messaggio || 'La stanza è stata chiusa.', { livello: finita ? 'successo' : 'avviso', durata: finita ? 10000 : 7000 });
  }

  /** Dimentica stanza e sessione e torna al form iniziale. */
  function tornaAllInizio({ mantieniConnessione = false } = {}) {
    const corrente = store.getState().io || daRiprendere;
    if (corrente) dimenticaRipresa(corrente.token);
    ripresaPossibile = null;
    cancellaSessione();
    daRiprendere = null;
    creazioneInAttesa = null;
    ingressoInCorso = null;
    history.replaceState(null, '', location.pathname);
    if (!mantieniConnessione) {
      // Un socket già associato a una stanza non può crearne un'altra
      // (GIA_IN_STANZA): si riparte da una pagina pulita.
      location.replace(location.pathname);
      return;
    }
    store.setState({
      io: null,
      partita: null,
      eventi: [],
      errore: null,
      selezione: null,
      lobby: { codiceUrl: null, inAttesa: false, ripresa: false, link: null },
    });
  }

  // ----- Store ---------------------------------------------------------------
  const store = creaStore(
    {
      lobby: { codiceUrl, inAttesa: false, ripresa: Boolean(daRiprendere), link: null },
      preferenze: leggiPreferenze(),
    },
    {
      invia: (messaggio) => {
        contatoreRif += 1;
        inviaAzione({ ...messaggio, rif: `a${contatoreRif}` });
      },
      protocollo: gestisciProtocollo,
      apriDialogo: (tipo, datiDialogo, dispatch) => {
        if (typeof dialoghi?.apri === 'function') return dialoghi.apri(tipo, datiDialogo, dispatch);
        return null;
      },
      chiudiDialogo: () => dialoghi?.chiudiTutti?.(),
      toast: mostraToast,
      altro: (azione) => {
        if (azione.tipo === 'ui:abbandonaSessione' || azione.tipo === 'ui:nuovaPartita') {
          tornaAllInizio();
          return true;
        }
        if (azione.tipo === 'ui:esciAdmin') {
          // Il browser dimentica la chiave e il server toglie il ruolo a questa connessione.
          chiaveAdmin = null;
          dimenticaChiaveAdmin();
          store.setState({ admin: false, indirizzoVisto: null });
          invia({ tipo: 'lasciaAdmin', rif: 'lascia-admin' });
          mostraToast('Questo browser non è più admin. Per tornarlo riapri il tuo link da admin.', { livello: 'info', durata: 7000 });
          return true;
        }
        return false;
      },
    },
  );
  const { dispatch } = store;

  // ----- Messaggi dal server --------------------------------------------------
  function gestisciMessaggio(msg) {
    const s = store.getState();
    switch (msg.tipo) {
      case 'stanzaCreata': {
        aggiornaLobby({ link: msg.link || null });
        const dati = creazioneInAttesa;
        creazioneInAttesa = null;
        if (dati) {
          entra(msg.codice, dati.nome, dati.colore);
        } else {
          aggiornaLobby({ inAttesa: false });
        }
        return;
      }

      case 'entrato': {
        const io = { giocatoreId: msg.giocatoreId, token: msg.token, codice: msg.codice };
        salvaSessione(io);
        salvaRipresa(io);
        daRiprendere = io;
        ripresaPossibile = null;
        ingressoInCorso = null;
        const cambioStanza = !s.io || s.io.codice !== io.codice;
        const senzaPartita = cambioStanza || !s.partita;
        store.setState({
          io,
          errore: null,
          ...(cambioStanza ? { partita: null, eventi: [] } : {}),
          // Finché non arriva lo `stato` (subito dopo) la vista resta quella di
          // attesa: niente lampo del modulo d'ingresso dopo un refresh.
          lobby: {
            ...s.lobby,
            inAttesa: senzaPartita ? true : s.lobby.inAttesa,
            link: msg.link || s.lobby.link,
            codiceUrl: io.codice,
          },
        });
        // L'URL diventa il link della stanza: un refresh o un copia-incolla
        // dalla barra degli indirizzi portano allo stesso posto.
        const url = `${location.pathname}?stanza=${encodeURIComponent(io.codice)}`;
        if (location.pathname + location.search !== url) history.replaceState(null, '', url);
        return;
      }

      case 'stato': {
        const nuova = msg.stato;
        if (!nuova || !s.io) return; // non siamo (più) in una stanza
        if (nuova.codice && nuova.codice !== s.io.codice) return;
        // `avvio` è la «vita» della stanza sul server: cambia quando il server
        // riparte dal salvataggio (lo stato può tornare a una versione più
        // bassa di quella che abbiamo) e a ogni rivincita. Se è cambiato lo
        // stato si prende così com'è: niente confronto di versione, e la
        // cronaca è quella nuova.
        const stessa = Boolean(s.partita) && s.partita.codice === nuova.codice && s.partita.avvio === nuova.avvio;
        if (stessa && nuova.versione < s.partita.versione) return;
        // I tempi arrivano come "millisecondi da adesso": qui diventano un'ora
        // di questo browser, che le finestre usano per il conto alla rovescia.
        const adesso = Date.now();
        if (nuova.scadenza && Number.isFinite(nuova.scadenza.traMs)) nuova.scadenza.alle = adesso + nuova.scadenza.traMs;
        if (nuova.scadenzaScambio && Number.isFinite(nuova.scadenzaScambio.traMs)) nuova.scadenzaScambio.alle = adesso + nuova.scadenzaScambio.traMs;
        if (Number.isFinite(nuova.chiusuraTraMs)) {
          nuova.chiusuraAlle = adesso + nuova.chiusuraTraMs;
          nuova.chiusuraDurataMs = Math.max(nuova.chiusuraTraMs, s.partita?.chiusuraDurataMs || 0);
        }
        // Negli aggiornamenti il log porta solo gli eventi nuovi: si accodano a quelli noti.
        const partita = stessa ? { ...nuova, log: unisciLog(s.partita.log, nuova.log, nuova.logSoloNuovi === true) } : nuova;
        const parziale = { partita };
        if (s.lobby.inAttesa || s.lobby.ripresa) parziale.lobby = { ...s.lobby, inAttesa: false, ripresa: false };
        store.setState(parziale);
        queueMicrotask(svuotaToast); // dopo il ridisegno, che fa partire le animazioni
        return;
      }

      case 'evento': {
        const evento = msg.evento;
        if (!evento) return;
        const eventi = [...s.eventi, evento].slice(-MAX_EVENTI);
        store.setState({ eventi });
        const t = toastPerEvento(evento, s.partita, s.io?.giocatoreId);
        // Tutti gli eventi finiscono anche in una regione viva (cronaca in
        // partita, elenco giocatori in sala): il toast è solo visivo.
        if (t) accodaToast(t);
        return;
      }

      case 'admin':
        // `ok: false` è la conferma di lasciaAdmin; se nel frattempo non è stata
        // tolta la chiave (es. altra scheda) questa connessione resta comunque non admin.
        store.setState(msg.ok && chiaveAdmin
          ? { admin: true, indirizzoVisto: typeof msg.indirizzo === 'string' ? msg.indirizzo : null }
          : { admin: false, indirizzoVisto: null });
        return;

      case 'errore':
        gestisciErrore(msg);
        return;

      default:
        // `pong` è gestito da rete.js; tipi futuri sono ignorati.
    }
  }

  function gestisciErrore(msg) {
    const s = store.getState();
    if (msg.codice === 'ADMIN_NON_VALIDO') {
      chiaveAdmin = null;
      dimenticaChiaveAdmin();
      store.setState({ admin: false });
      mostraToast('Il link da admin non è valido: questo browser non è più admin.', { livello: 'errore', durata: 8000 });
      return;
    }
    if (msg.codice === 'CACCIATO') return; // ci pensa onChiusura (codice 4003)
    const errore = {
      codice: msg.codice,
      messaggio: msg.messaggio || 'Errore',
      campo: msg.dettagli?.campo,
      dettagli: msg.dettagli,
    };

    // Ripresa fallita: la stanza non c'è più o il token è scaduto.
    if (msg.rif === 'riconnetti' || msg.codice === 'TOKEN_NON_VALIDO') {
      const eraInPartita = Boolean(s.partita);
      const fallita = s.io || daRiprendere;
      if (fallita) dimenticaRipresa(fallita.token);
      cancellaSessione();
      daRiprendere = null;
      store.setState({
        io: null,
        partita: null,
        eventi: [],
        lobby: { ...s.lobby, ripresa: false, inAttesa: false },
      });
      mostraToast(
        eraInPartita || s.lobby.ripresa
          ? 'La partita salvata non è più disponibile: puoi crearne una nuova o entrare con un codice.'
          : errore.messaggio,
        { livello: 'avviso', durata: 6000 },
      );
      return;
    }

    // Il colore scelto è già di un altro giocatore: invece di fermare l'ingresso
    // si riprova una volta lasciando che il server ne assegni uno libero.
    if (msg.codice === 'COLORE_OCCUPATO' && msg.rif === 'entra' && ingressoInCorso && !ingressoInCorso.ritentato) {
      const { codice, nome } = ingressoInCorso;
      entra(codice, nome, null, { ritentato: true });
      mostraToast('Il colore che avevi scelto è già preso: te ne è stato assegnato un altro.', { livello: 'info', durata: 6000 });
      return;
    }

    // La stanza in cui eravamo non esiste più (chiusa per inattività) o il
    // server non ci riconosce più al suo interno: si torna al form iniziale.
    if (s.io && !msg.rif && msg.codice === 'STANZA_INESISTENTE') {
      stanzaPersa(errore.messaggio);
      return;
    }
    if (s.io && msg.codice === 'NON_IN_STANZA') {
      stanzaPersa('Non sei più in questa stanza: puoi crearne una nuova o rientrare con il codice.');
      return;
    }

    // Errori del form d'ingresso: mostrati accanto ai campi (role="alert").
    if (msg.rif === 'crea' || msg.rif === 'entra' || (ERRORI_LOBBY.has(msg.codice) && !s.io)) {
      creazioneInAttesa = null;
      ingressoInCorso = null;
      store.setState({ errore, lobby: { ...s.lobby, inAttesa: false } });
      return;
    }

    // Tutti gli altri (avvio, azioni di gioco): toast d'errore.
    if (s.lobby.inAttesa) aggiornaLobby({ inAttesa: false });
    mostraToast(errore.messaggio, { livello: 'errore', durata: 5000 });
  }

  // ----- Rendering -------------------------------------------------------------
  let vistaCorrente = null;
  let tabelloneDi = null; // codice della stanza per cui il tabellone è montato
  let pianificato = false;

  function pianificaRender() {
    if (pianificato) return;
    pianificato = true;
    queueMicrotask(() => {
      pianificato = false;
      disegna();
    });
  }

  let precedente = null;
  let timerPannelli = null;
  function disegna() {
    const stato = store.getState();
    const prima = precedente;
    precedente = stato;
    const partita = stato.partita;
    const vista = vistaPer(partita);
    const mioId = stato.io?.giocatoreId || null;

    // Transizione di vista: mostra/nasconde i contenitori.
    if (vista !== vistaCorrente) {
      const daLobby = vistaCorrente === 'lobby' || vistaCorrente === null;
      vistaCorrente = vista;
      el.app.dataset.vista = vista;
      el.lobby.hidden = vista !== 'lobby';
      el.tabellone.hidden = vista === 'lobby';
      el.pannelli.hidden = vista === 'lobby';
      // In partita la lobby (con il suo <h1>) è nascosta: il titolo della
      // pagina diventa il marchio nella barra, così la gerarchia parte da 1.
      if (el.marchio) {
        if (vista === 'lobby') {
          el.marchio.removeAttribute('role');
          el.marchio.removeAttribute('aria-level');
        } else {
          el.marchio.setAttribute('role', 'heading');
          el.marchio.setAttribute('aria-level', '1');
        }
      }
      if (vista === 'lobby') {
        tabelloneDi = null;
        // La stanza chiusa a partita finita non porta via la classifica che si sta leggendo.
        const finita = prima?.partita?.fase === 'finePartita' && !stato.partita;
        if (!finita || !dialoghi?.tieniFinale?.()) dialoghi?.chiudiTutti?.();
      } else if (daLobby && prima && prima.partita) {
        // Si arriva in partita dalla sala d'attesa: focus sul contenuto.
        el.app.focus({ preventScroll: true });
      }
    }

    if (vista === 'lobby') {
      lobby.render(el.lobby, stato, dispatch);
      // In sala d'attesa i pannelli non girano: le finestre (admin, conferme)
      // ricevono qui lo stato nuovo, non quello di una partita precedente.
      if (typeof dialoghi?.aggiorna === 'function') chiama(() => dialoghi.aggiorna(stato, dispatch), 'dialoghi.aggiorna');
    } else if (!giocoCaricato) {
      mostraErroreCaricamento();
    } else {
      // Tabellone: costruito una volta per stanza, poi aggiornato.
      let primoDisegno = false;
      if (tabellone && tabelloneDi !== partita.codice) {
        tabelloneDi = partita.codice;
        primoDisegno = true;
        chiama(() => tabellone.render(el.tabellone, partita, {
          caselle: CASELLE,
          gruppi: GRUPPI,
          mioId,
          animazioni: !movimentoRidotto?.matches,
        }), 'tabellone.render');
      } else if (tabellone && (!prima || prima.partita !== partita)) {
        chiama(() => tabellone.aggiorna(partita), 'tabellone.aggiorna');
      }
      // Evidenzia la casella scelta (ui:seleziona) se tabellone.js lo supporta.
      if (typeof tabellone?.seleziona === 'function' && (!prima || prima.selezione !== stato.selezione)) {
        chiama(() => tabellone.seleziona(stato.selezione), 'tabellone.seleziona');
      }
      if (pannelli) {
        // Pannelli e finestre (acquisto, affitto, denaro) aspettano che dadi e
        // pedina si fermino: mostrano sempre lo stato più recente.
        const attesa = typeof tabellone?.attesa === 'function' ? tabellone.attesa() : 0;
        clearTimeout(timerPannelli);
        if (attesa > 40) {
          el.pannelli.classList.add('pn-attesa');
          segnaDadiPronti(null);
          // Tabellone appena costruito (es. consegna delle proprietà iniziali):
          // i pannelli si vedono subito, senza finestre e con i comandi fermi.
          if (primoDisegno) {
            chiama(() => pannelli.render(el.pannelli, stato, dispatch, { finestre: false }), 'pannelli.render');
          }
          timerPannelli = setTimeout(() => {
            el.pannelli.classList.remove('pn-attesa');
            const ora = store.getState();
            if (vistaCorrente !== 'lobby' && ora.partita) {
              chiama(() => pannelli.render(el.pannelli, ora, dispatch), 'pannelli.render');
              segnaDadiPronti(ora);
            }
          }, attesa);
        } else {
          el.pannelli.classList.remove('pn-attesa');
          chiama(() => pannelli.render(el.pannelli, stato, dispatch), 'pannelli.render');
          segnaDadiPronti(stato);
        }
      }
    }

    disegnaBarra(stato, vista);
    aggiornaTitolo(stato, vista);
  }

  /**
   * I dadi al centro del tabellone si possono toccare quando tocca a me
   * lanciare (`null`: mai, per esempio mentre la pedina si muove).
   */
  function segnaDadiPronti(stato) {
    let pronti = false;
    if (stato && typeof pannelli?.puoLanciare === 'function') {
      try { pronti = pannelli.puoLanciare(stato); } catch { pronti = false; }
    }
    el.tabellone.classList.toggle('tab--dadi-pronti', pronti);
  }

  /** Dati o moduli di gioco non caricati: messaggio visibile con "Ricarica". */
  function mostraErroreCaricamento() {
    if (el.tabellone.dataset.errore === 'caricamento') return;
    el.tabellone.dataset.errore = 'caricamento';
    const testo = document.createElement('p');
    testo.className = 'messaggio messaggio--errore';
    testo.setAttribute('role', 'alert');
    testo.textContent = 'Non riesco a caricare il tabellone: controlla la connessione e ricarica la pagina. La partita continua e ritroverai il tuo posto.';
    const ricarica = document.createElement('button');
    ricarica.type = 'button';
    ricarica.className = 'pulsante pulsante--primario';
    ricarica.textContent = 'Ricarica la pagina';
    ricarica.addEventListener('click', () => location.reload());
    el.tabellone.replaceChildren(testo, ricarica);
  }

  /** Esegue un render di un altro modulo isolando eventuali eccezioni. */
  function chiama(fn, nome) {
    try {
      fn();
    } catch (err) {
      console.error(`[app] errore in ${nome}:`, err);
    }
  }

  /** Barra superiore: codice stanza, turno, pulsante "Nuova partita" a fine gioco. */
  function disegnaBarra(stato, vista) {
    const partita = stato.partita;
    const codice = partita?.codice || stato.io?.codice;
    if (codice && stato.io) {
      el.barraStanza.hidden = false;
      const turno = vista === 'partita' && partita.turno?.numero ? ` · turno ${partita.turno.numero}` : '';
      const firma = `${codice}${turno}`;
      if (el.barraStanza.dataset.firma !== firma) {
        el.barraStanza.dataset.firma = firma;
        const forte = document.createElement('strong');
        forte.textContent = codice;
        el.barraStanza.replaceChildren('Stanza ', forte, turno);
      }
    } else {
      el.barraStanza.hidden = true;
      delete el.barraStanza.dataset.firma;
    }

    // Pulsanti della barra: prima la connessione fermata dal server, poi la
    // "Nuova partita" a fine gioco.
    const offriRipresa = Boolean(ripresaPossibile) && !ripresaInVerifica && !stato.io && !stato.lobby.ripresa;
    // Host e admin comandano la stanza: togliere giocatori e chiuderla.
    const mioId = stato.io?.giocatoreId;
    const comando = Boolean(mioId && partita && (partita.hostId === mioId || partita.adminId === mioId));
    const sonoAdmin = Boolean(mioId && partita && partita.adminId === mioId);
    const regole = vista === 'partita' || vista === 'fine';
    const voluto = [fermata || '', vista === 'fine' ? 'fine' : '', offriRipresa ? 'ripresa' : '', comando ? (sonoAdmin ? 'admin' : 'host') : '', regole ? 'regole' : ''].join('|');
    if (el.barraAzioni.dataset.contenuto !== voluto) {
      el.barraAzioni.dataset.contenuto = voluto;
      // L'oro è dell'azione principale del turno: nella barra lo prendono solo
      // i pulsanti che sbloccano qualcosa (riconnettersi, nuova partita).
      const pulsanteBarra = (testo, onclick, { primario = false } = {}) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `pulsante${primario ? ' pulsante--primario' : ''} pulsante--piccolo`;
        b.textContent = testo;
        b.addEventListener('click', onclick);
        return b;
      };
      const nodi = [];
      if (fermata) {
        nodi.push(pulsanteBarra(fermata === 'sostituita' ? 'Usa questa scheda' : 'Riconnetti', () => {
          fermata = null;
          conn?.riprovaOra();
          pianificaRender();
        }, { primario: true }));
      }
      if (comando) {
        nodi.push(pulsanteBarra(sonoAdmin ? 'Admin' : 'Gestisci la stanza', () => {
          const ora = store.getState();
          if (typeof dialoghi?.apri === 'function') dialoghi.apri('admin', { stato: ora, mioId: ora.io?.giocatoreId }, dispatch);
        }));
      }
      // Le regole scelte prima di cominciare restano consultabili da tutti.
      if (regole) {
        nodi.push(pulsanteBarra('Regole', () => {
          const ora = store.getState();
          if (typeof dialoghi?.apri === 'function') dialoghi.apri('regole', { stato: ora, mioId: ora.io?.giocatoreId }, dispatch);
        }));
      }
      if (vista === 'fine') nodi.push(pulsanteBarra('Nuova partita', () => dispatch({ tipo: 'ui:nuovaPartita' }), { primario: true }));
      if (offriRipresa) {
        nodi.push(pulsanteBarra(`Riprendi la partita ${ripresaPossibile.codice}`, () => {
          const io = ripresaPossibile;
          if (!io) return;
          ripresaPossibile = null;
          daRiprendere = io;
          aggiornaLobby({ ripresa: true });
          invia({ tipo: 'riconnetti', codice: io.codice, token: io.token, rif: 'riconnetti' });
        }, { primario: true }));
      }
      el.barraAzioni.replaceChildren(...nodi);
    }
  }

  /** Il titolo della scheda avvisa quando tocca a me (utile con la scheda in secondo piano). */
  function aggiornaTitolo(stato, vista) {
    const base = 'Monopoly online';
    const p = stato.partita;
    const mio = stato.io?.giocatoreId;
    let titolo = `${base} · gioca con gli amici`;
    if (vista === 'lobby' && p) titolo = `Stanza ${p.codice} · ${base}`;
    if (vista === 'partita') {
      const tocca = p.turno?.giocatoreId === mio
        || (p.fase === 'debito' && p.debito?.giocatoreId === mio)
        || (p.fase === 'asta' && p.asta?.partecipanti?.includes(mio) && !p.asta?.passati?.includes(mio));
      titolo = tocca ? `● Tocca a te · ${base}` : `Partita ${p.codice} · ${base}`;
    }
    if (vista === 'fine') titolo = `Partita finita · ${base}`;
    if (document.title !== titolo) document.title = titolo;
  }

  store.subscribe(pianificaRender);

  // Selezione di una casella sul tabellone (il dettaglio lo apre pannelli.js).
  el.tabellone.addEventListener('casella-selezionata', (e) => {
    if (e.detail && Number.isInteger(e.detail.indice)) dispatch({ tipo: 'ui:seleziona', indice: e.detail.indice });
  });

  // Un tocco sui dadi del tabellone vale come "Lancia i dadi".
  el.tabellone.addEventListener('dadi-toccati', () => {
    if (!el.tabellone.classList.contains('tab--dadi-pronti')) return;
    if (typeof pannelli?.lancia === 'function') chiama(() => pannelli.lancia(), 'pannelli.lancia');
  });

  // Passando su un giocatore nel pannello, il tabellone ne illumina le caselle.
  el.pannelli.addEventListener('giocatore-in-luce', (e) => {
    if (typeof tabellone?.evidenzia === 'function') {
      chiama(() => tabellone.evidenzia(e.detail ? e.detail.id : null), 'tabellone.evidenzia');
    }
  });

  // Se l'utente cambia la preferenza sul movimento, il tabellone si ricostruisce.
  movimentoRidotto?.addEventListener?.('change', () => {
    tabelloneDi = null;
    pianificaRender();
  });

  // ----- Connessione -----------------------------------------------------------
  conn = rete.connetti(rete.urlPredefinito(), {
    onApertura() {
      // Prima ci si fa riconoscere come admin (se questo browser lo è), così
      // rientrando nella stanza si torna subito admin e host.
      if (chiaveAdmin) invia({ tipo: 'autenticaAdmin', chiave: chiaveAdmin, rif: 'admin' });
      // Dopo un refresh o una caduta di rete riprendiamo il nostro giocatore.
      const io = store.getState().io || daRiprendere;
      if (io) invia({ tipo: 'riconnetti', codice: io.codice, token: io.token, rif: 'riconnetti' });
      if (eraCaduta) {
        eraCaduta = false;
        mostraToast('Connessione ripristinata', { livello: 'successo', durata: 2500 });
      }
    },
    onMessaggio: gestisciMessaggio,
    onErrore() {
      // Gli errori di rete sono già mostrati dall'indicatore di connessione e
      // seguiti dalla riconnessione automatica: niente rumore in console.
    },
    onChiusura(evento) {
      const codice = evento && evento.code;
      if (codice === rete.CHIUSURE.SOSTITUITO) {
        // Lo stesso giocatore è stato aperto altrove: questa scheda si ferma
        // (niente riconnessione automatica, altrimenti le due si ruberebbero
        // il posto all'infinito) e offre di riprendersi la partita.
        fermata = 'sostituita';
        mostraToast('Questa partita è stata aperta in un\'altra scheda o finestra. Per continuare qui premi «Usa questa scheda».',
          { livello: 'avviso', durata: 10000 });
        pianificaRender();
      } else if (codice === rete.CHIUSURE.STANZA_CHIUSA) {
        stanzaPersa('La stanza è stata chiusa.');
        conn?.riprovaOra();
      } else if (codice === rete.CHIUSURE.CACCIATO) {
        stanzaPersa('Sei stato tolto dalla stanza.');
        conn?.riprovaOra();
      } else if (codice === 1008 || codice === 1009) {
        fermata = 'definitiva';
        mostraToast('Il server ha chiuso la connessione. Premi «Riconnetti» per riprovare.', { livello: 'errore', durata: 8000 });
        pianificaRender();
      }
    },
    onRiconnessione(tentativo) {
      if (tentativo === 1 && store.getState().io) {
        eraCaduta = true;
        mostraToast('Connessione persa: provo a riconnettermi…', { livello: 'avviso' });
      }
    },
    onStato(statoRete, dettagli) {
      rete.aggiornaIndicatore(el.connessione, statoRete, dettagli);
      const connessione = statoRete === 'chiuso' ? 'disconnesso' : statoRete;
      if (store.getState().connessione !== connessione) store.setState({ connessione });
    },
  });

  // Primo disegno (la lobby o la schermata di ripresa).
  disegna();

  // Le altre schede di questo browser: rispondono se stanno giocando con il
  // giocatore che questa vorrebbe riprendere, e in quel caso qui non lo si offre.
  let timerVerifica = null;
  const offriRipresa = () => {
    clearTimeout(timerVerifica);
    ripresaInVerifica = false;
    if (!ripresaPossibile) return;
    pianificaRender();
    mostraToast(`Avevi una partita in corso nella stanza ${ripresaPossibile.codice}: per rientrare al tuo posto premi «Riprendi la partita» in alto.`,
      { livello: 'info', durata: 10000 });
  };
  if (canaleSchede) {
    canaleSchede.onmessage = (e) => {
      const m = e && e.data;
      if (!m || typeof m !== 'object') return;
      if (m.tipo === 'chi-gioca') {
        if (giocaQui(store.getState(), fermata, m)) {
          canaleSchede.postMessage({ tipo: 'gioco-io', codice: m.codice, giocatoreId: m.giocatoreId });
        }
      } else if (m.tipo === 'gioco-io' && ripresaPossibile
        && m.codice === ripresaPossibile.codice && m.giocatoreId === ripresaPossibile.giocatoreId) {
        const { codice } = ripresaPossibile;
        clearTimeout(timerVerifica);
        ripresaPossibile = null;
        ripresaInVerifica = false;
        pianificaRender();
        mostraToast(`La partita della stanza ${codice} è già aperta in un'altra scheda di questo browser: continua da lì.`,
          { livello: 'info', durata: 8000 });
      }
    };
  }
  if (ripresaPossibile && canaleSchede) {
    canaleSchede.postMessage({ tipo: 'chi-gioca', codice: ripresaPossibile.codice, giocatoreId: ripresaPossibile.giocatoreId });
    // Una scheda aperta risponde in pochi millisecondi: oltre, non c'è nessuno.
    timerVerifica = setTimeout(offriRipresa, 400);
  } else if (ripresaPossibile) {
    offriRipresa();
  }

  // Accesso dalla console per il debug: solo in locale o con ?debug nell'URL.
  if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || parametri.has('debug')) {
    globalThis.monopoly = { store, conn };
  }
}

/**
 * Toast minimale usato solo se dialoghi.js non è disponibile.
 */
function toastDiRiserva(contenitore, testo, { livello = 'info', durata = 4000 } = {}) {
  if (!contenitore) return;
  const nodo = document.createElement('div');
  nodo.className = `toast toast--${livello}`;
  // Il contenitore #toast è già una regione live: basta aggiungere il testo.
  nodo.textContent = testo;
  contenitore.append(nodo);
  while (contenitore.children.length > 4) contenitore.firstElementChild.remove();
  setTimeout(() => {
    nodo.classList.add('toast--uscita');
    setTimeout(() => nodo.remove(), 300);
  }, durata);
}

// Nel browser si avvia da solo; importato altrove (test, altri moduli) no.
if (typeof document !== 'undefined' && document.getElementById('app')) {
  avvia().catch((err) => console.error('[app] avvio fallito:', err));
  // Su un hosting gratuito il server si addormenta se non riceve richieste:
  // finché una pagina è aperta lo teniamo sveglio con una richiesta leggera.
  setInterval(() => {
    if (document.visibilityState === 'visible') fetch('/salute', { cache: 'no-store' }).catch(() => {});
  }, 4 * 60 * 1000);
}
