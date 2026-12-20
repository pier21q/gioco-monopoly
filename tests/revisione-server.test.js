'use strict';

/**
 * tests/revisione-server.test.js
 *
 * Correzioni lato server della revisione e la rivincita:
 *   S1  la chiusura ordinata (con salvataggio) vale anche per SIGHUP;
 *   S2  `avvio` nello stato: dopo un riavvio del server lo stato ripristinato
 *       viene accettato dal client anche con una versione più bassa;
 *   S3  negli aggiornamenti viaggiano solo gli eventi di cronaca nuovi, senza
 *       che il client ne perda;
 *   S6  il salvataggio periodico serializza solo se qualcosa è cambiato;
 *   S7  `riconnetti` ripetuto sullo stesso socket: stato con la coda, non la
 *       cronaca completa;
 *   S8  chi entra o rientra riceve lo stato una volta sola;
 *   R   rivincita: da fine partita si torna in sala d'attesa.
 *
 * I socket sono finti ma passano dai gestori veri di server/index.js
 * (`collegaSocket`); il lato client è il vero gestore del messaggio `stato` di
 * client/js/app.js (ritagliato dal sorgente) con il suo vero `unisciLog`: non
 * c'è il browser, quindi la resa a schermo non è coperta. Solo S1 avvia un
 * processo vero, su 127.0.0.1 e con il salvataggio in una cartella temporanea.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

const P = require('../server/protocollo');
const motore = require('../server/gioco/motore');
const stanze = require('../server/stanze');
const salvataggio = require('../server/salvataggio');
const indice = require('../server/index');
const H = require('./aiuti');
const C = require('./aiuti-client');

let WS = null;
try { ({ WebSocket: WS } = require('ws')); } catch { WS = null; }

const SALTA_CLIENT = C.disponibile ? false : 'serve Node 22.15 o successivo (module.registerHooks)';
const SECONDO = 1000;
const T = stanze.TEMPI;
const REGOLE_DI_PROVA = { denaroIniziale: 2000, parcheggio: true };

// ---------------------------------------------------------------------------
// Strumenti
// ---------------------------------------------------------------------------

function cartellaTemporanea() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'monopoly-revisione-'));
}

/** Socket finto per `collegaSocket`: raccoglie ciò che il server invia. */
class SocketFinto extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.ricevuti = [];
    this.testi = [];
    this.ascolta = null;
  }

  send(testo) {
    this.testi.push(testo);
    const messaggio = JSON.parse(testo);
    this.ricevuti.push(messaggio);
    if (this.ascolta) this.ascolta(messaggio);
  }

  close(codice) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.codiceChiusura = codice;
    this.emit('close', codice);
  }

  /** Il client manda un messaggio al server. */
  manda(oggetto) { this.emit('message', Buffer.from(JSON.stringify(oggetto)), false); }

  ultimo(tipo) { return this.ricevuti.findLast((m) => m.tipo === tipo) || null; }

  /** Messaggi ricevuti da `da` in poi, come elenco di tipi. */
  tipiDa(da) { return this.ricevuti.slice(da).map((m) => m.tipo); }
}

/** Orologio che avanza da solo a ogni lettura: ogni evento ha il suo istante. */
function orologioCheCammina() {
  let adesso = H.ORA_FISSA();
  return () => { adesso += 137; return adesso; };
}

/** Orologio finto di node:test: `ora()` per il server, `avanti(ms)` per far passare il tempo. */
function orologio(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let adesso = H.ORA_FISSA();
  return {
    ora: () => adesso,
    avanti(ms) {
      for (let resto = ms; resto > 0;) {
        const passo = Math.min(resto, SECONDO);
        adesso += passo;
        t.mock.timers.tick(passo);
        resto -= passo;
      }
    },
  };
}

/** Collega un socket finto ai gestori veri del server. */
function collega({ ora, random }) {
  const socket = new SocketFinto();
  indice.collegaSocket(socket, { publicUrl: 'http://localhost:3000', random, ora });
  return socket;
}

/**
 * Stanza creata ed eventualmente avviata passando dai messaggi del protocollo.
 * Ritorna { stanza, socket, ids, token, contesto } (stesso ordine dei nomi).
 */
function stanzaConSocket(nomi, { ora = orologioCheCammina(), avviata = true, regole = REGOLE_DI_PROVA } = {}) {
  stanze.azzera();
  const contesto = { ora, random: H.rngDeterministico(11) };
  const socket = nomi.map(() => collega(contesto));
  socket[0].manda({ tipo: 'creaStanza' });
  const { codice } = socket[0].ultimo('stanzaCreata');
  const ids = [];
  const token = [];
  nomi.forEach((nome, i) => {
    socket[i].manda({ tipo: 'entraStanza', codice, nome });
    const entrato = socket[i].ultimo('entrato');
    assert.ok(entrato, `${nome} deve riuscire a entrare`);
    ids.push(entrato.giocatoreId);
    token.push(entrato.token);
  });
  const stanza = stanze.trova(codice);
  if (avviata) {
    socket[0].manda({ tipo: 'avviaPartita', regole });
    assert.equal(stanza.stato.fase, 'ordine');
    for (let i = 0; stanza.stato.fase === 'ordine'; i += 1) {
      assert.ok(i < 200, 'il lancio iniziale non finisce mai');
      azione(stanza, stanza.stato.turno.giocatoreId, { tipo: 'lanciaDadi' }, contesto);
    }
  }
  return { stanza, socket, ids, token, contesto, codice };
}

/** Quello che fa il gestore `azione` di index.js: applica e diffonde. */
function azione(stanza, id, az, { ora, random }) {
  const esito = stanze.applica(stanza, id, az, { ora, random });
  assert.equal(esito.errore, undefined, esito.errore && `${az.tipo}: ${esito.errore.messaggio}`);
  stanze.diffondiAggiornamento(stanza, esito.eventi);
  return esito;
}

/** Fa giocare la partita a caso (mosse valide) per `passi` azioni o finché finisce. */
function giocaACaso(stanza, passi, contesto, seme = 5) {
  const rnd = H.rngDeterministico(seme);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  let fatte = 0;
  for (let giro = 0; giro < passi * 20 && fatte < passi && stanza.stato.fase !== 'finePartita'; giro += 1) {
    const s = stanza.stato;
    const vivi = s.giocatori.filter((g) => !g.fallito).map((g) => g.id);
    const id = pick(vivi);
    const tipi = motore.azioniDisponibili(s, id)
      .filter((x) => ['lanciaDadi', 'compra', 'finisciTurno', 'offertaAsta', 'passaAsta', 'pagaCauzione'].includes(x));
    if (!tipi.length) continue;
    const az = { tipo: pick(tipi) };
    if (az.tipo === 'offertaAsta') az.importo = s.asta.offertaMassima + 1 + Math.floor(rnd() * 20);
    const esito = stanze.applica(stanza, id, az, { ora: contesto.ora, random: rnd });
    if (esito.errore) continue;
    stanze.diffondiAggiornamento(stanza, esito.eventi);
    fatte += 1;
  }
  return fatte;
}

/** Fa abbandonare tutti tranne `vincitore`: la partita finisce. */
function finisci(stanza, ids, vincitore, contesto) {
  for (const id of ids) {
    if (id !== vincitore && stanza.stato.fase !== 'finePartita') azione(stanza, id, { tipo: 'abbandona' }, contesto);
  }
  assert.equal(stanza.stato.fase, 'finePartita');
  assert.equal(stanza.stato.vincitoreId, vincitore);
}

/**
 * Il gestore del messaggio `stato` di client/js/app.js, quello vero: il suo
 * codice viene ritagliato dal sorgente (sta dentro `avvia()`, che in Node non
 * gira perché vuole la pagina) e compilato con attorno solo ciò che usa.
 */
let gestoreStatoCompilato = null;
function gestoreStato() {
  if (gestoreStatoCompilato) return gestoreStatoCompilato;
  const sorgente = fs.readFileSync(path.join(__dirname, '..', 'client', 'js', 'app.js'), 'utf8');
  const inizio = sorgente.indexOf("case 'stato': {");
  const fine = sorgente.indexOf("case 'evento': {", inizio);
  assert.ok(inizio > 0 && fine > inizio, 'non trovo il gestore `stato` in client/js/app.js');
  // eslint-disable-next-line no-new-func
  gestoreStatoCompilato = new Function('s', 'msg', 'store', 'unisciLog', 'svuotaToast', 'queueMicrotask',
    `'use strict'; switch (msg.tipo) { ${sorgente.slice(inizio, fine)} }`);
  return gestoreStatoCompilato;
}

/**
 * Client di prova attaccato a un socket finto: ogni `stato` che il server invia
 * passa dal vero gestore di app.js (versione, `avvio`) e dal vero `unisciLog`.
 * `partita` è ciò che il browser avrebbe in memoria, `scartati` gli stati rifiutati.
 */
function clienteModello(app, socket) {
  const entrato = socket.ultimo('entrato');
  const s = { io: entrato ? { codice: entrato.codice, giocatoreId: entrato.giocatoreId } : null, partita: null, lobby: { inAttesa: false, ripresa: false } };
  const store = { setState(parziale) { Object.assign(s, parziale); } };
  const modello = { get partita() { return s.partita; }, scartati: 0 };
  const gestisci = gestoreStato();
  const ricevi = (m) => {
    if (m.tipo !== 'stato') return;
    const prima = s.partita;
    gestisci(s, structuredClone(m), store, app.unisciLog, () => {}, () => {});
    if (s.partita === prima) modello.scartati += 1;
  };
  for (const m of socket.ricevuti) ricevi(m);
  socket.ascolta = ricevi;
  return modello;
}

const testi = (log) => log.map((e) => `${e.t} ${e.tipo} ${e.testo}`);

// ---------------------------------------------------------------------------
// S1: SIGHUP
// ---------------------------------------------------------------------------

function portaLibera() {
  return new Promise((risolvi, rifiuta) => {
    const s = net.createServer();
    s.once('error', rifiuta);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => risolvi(port));
    });
  });
}

const SALTA_SEGNALE = process.platform === 'win32' ? 'su Windows non si può mandare SIGHUP a un processo'
  : (WS ? false : 'dipendenza "ws" non installata (esegui npm install)');

test('S1 chiusura ordinata: con SIGHUP (finestra del Terminale chiusa) le ultime mosse vengono salvate', { skip: SALTA_SEGNALE }, async () => {
  const cartella = cartellaTemporanea();
  const file = path.join(cartella, 'partite.json');
  const porta = await portaLibera();
  const ambiente = { ...process.env, PORT: String(porta), HOST: '127.0.0.1', SALVATAGGIO: file };
  delete ambiente.PUBLIC_URL;
  delete ambiente.RENDER;
  delete ambiente.NODE_TEST_CONTEXT;
  const figlio = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env: ambiente, stdio: ['ignore', 'pipe', 'pipe'] });
  let uscita = '';
  figlio.stdout.on('data', (d) => { uscita += d; });
  figlio.stderr.on('data', (d) => { uscita += d; });
  const finito = new Promise((risolvi) => figlio.once('exit', (codice, segnale) => risolvi({ codice, segnale })));
  try {
    // Aspetta che sia in ascolto.
    for (let i = 0; !/in ascolto sulla porta/.test(uscita); i += 1) {
      assert.ok(i < 200 && figlio.exitCode === null, `il server non è partito:\n${uscita}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    // Una stanza creata adesso: il salvataggio periodico (ogni 5 s) non l'ha ancora vista.
    const ws = new WS(`ws://127.0.0.1:${porta}/ws`);
    ws.on('error', () => {});
    const codice = await new Promise((risolvi, rifiuta) => {
      const scadenza = setTimeout(() => rifiuta(new Error('nessuna risposta a creaStanza')), 4000);
      ws.once('open', () => ws.send(JSON.stringify({ tipo: 'creaStanza' })));
      ws.on('message', (dati) => {
        const m = JSON.parse(dati.toString('utf8'));
        if (m.tipo === 'stanzaCreata') { clearTimeout(scadenza); risolvi(m.codice); }
      });
      ws.once('error', rifiuta);
    });

    figlio.kill('SIGHUP');
    const esito = await finito;
    assert.deepEqual(esito, { codice: 0, segnale: null }, `SIGHUP deve chiudere il server in modo ordinato:\n${uscita}`);
    assert.match(uscita, /SIGHUP: chiusura del server/);
    const salvato = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(salvato.stanze.map((s) => s.codice), [codice], 'la stanza appena creata è nel file');
    ws.terminate();
  } finally {
    if (figlio.exitCode === null && figlio.signalCode === null) figlio.kill('SIGKILL');
    await finito;
    fs.rmSync(cartella, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// S2: riavvio del server e versione più bassa
// ---------------------------------------------------------------------------

test('S2 avvio: resta uguale durante la partita, cambia quando la stanza è ricaricata dal salvataggio', () => {
  const cartella = cartellaTemporanea();
  const file = path.join(cartella, 'partite.json');
  try {
    const { stanza, contesto, codice } = stanzaConSocket(['Anna', 'Bruno']);
    const prima = stanze.statoPerClient(stanza).avvio;
    assert.match(prima, /^[a-z0-9]{8}$/);
    giocaACaso(stanza, 5, contesto);
    assert.equal(stanze.statoPerClient(stanza).avvio, prima, 'le mosse non lo cambiano');
    assert.equal(stanze.statoPerClient(stanza, { completo: true }).avvio, prima);

    const attivo = salvataggio.avvia(file, stanze, { intervallo: 60000 });
    attivo.salvaOra();
    attivo.ferma();
    assert.equal(fs.readFileSync(file, 'utf8').includes(prima), false, '`avvio` non finisce nel file: è della vita in memoria');
    stanze.azzera();
    assert.equal(salvataggio.carica(file, stanze), 1);
    const dopo = stanze.statoPerClient(stanze.trova(codice)).avvio;
    assert.match(dopo, /^[a-z0-9]{8}$/);
    assert.notEqual(dopo, prima, 'dopo il riavvio è un altro');
  } finally {
    stanze.azzera();
    fs.rmSync(cartella, { recursive: true, force: true });
  }
});

test('S2 riavvio: lo stato ripristinato, con una versione più bassa, sostituisce quello che il client aveva', { skip: SALTA_CLIENT }, async () => {
  const app = await C.carica('app.js');
  const cartella = cartellaTemporanea();
  const file = path.join(cartella, 'partite.json');
  try {
    const { stanza, socket, token, contesto, codice } = stanzaConSocket(['Anna', 'Bruno']);
    const anna = clienteModello(app, socket[0]);
    giocaACaso(stanza, 10, contesto, 21);

    // Salvataggio; poi altre mosse che il file non vede; poi il server cade.
    const attivo = salvataggio.avvia(file, stanze, { intervallo: 60000 });
    assert.equal(attivo.salvaOra(), true);
    attivo.ferma();
    const versioneSalvata = stanza.stato.versione;
    giocaACaso(stanza, 12, contesto, 22);
    const versioneVista = anna.partita.versione;
    assert.ok(versioneVista > versioneSalvata + 1, 'il client ha visto mosse più avanti del salvataggio');
    assert.deepEqual(testi(anna.partita.log), testi(stanza.stato.log));

    stanze.azzera(); // il processo muore: registro perso
    assert.equal(salvataggio.carica(file, stanze, { ora: contesto.ora }), 1);
    const ripresa = stanze.trova(codice);

    // Il browser di Anna si ricollega al server nuovo con il suo token.
    const nuovo = collega(contesto);
    nuovo.ascolta = socket[0].ascolta; // stesso client, connessione nuova
    nuovo.manda({ tipo: 'riconnetti', codice, token: token[0] });
    assert.ok(nuovo.ultimo('entrato'), 'il token salvato vale ancora');
    const ricevuto = nuovo.ultimo('stato').stato;
    assert.ok(ricevuto.versione < versioneVista, 'la versione ripristinata è più bassa di quella che il client aveva');
    assert.equal(anna.scartati, 0, 'lo stato NON viene scartato');
    assert.equal(anna.partita.versione, ripresa.stato.versione, 'il client è allineato al server ripartito');
    assert.deepEqual(testi(anna.partita.log), testi(ripresa.stato.log), 'la cronaca è quella del server: niente mosse perse nel riavvio, niente doppioni');

    // E da lì in poi gli aggiornamenti continuano a valere.
    giocaACaso(ripresa, 3, contesto, 23);
    assert.equal(anna.partita.versione, ripresa.stato.versione);
    assert.deepEqual(testi(anna.partita.log), testi(ripresa.stato.log));
  } finally {
    stanze.azzera();
    fs.rmSync(cartella, { recursive: true, force: true });
  }
});

test('S2 client: il gestore `stato` di app.js scarta le versioni vecchie solo nella stessa vita della stanza', { skip: SALTA_CLIENT }, async () => {
  const app = await C.carica('app.js');
  const socket = new SocketFinto();
  socket.send(JSON.stringify({ tipo: 'entrato', codice: 'K7PQ2M', giocatoreId: 'aaaaaaa1' }));
  const cliente = clienteModello(app, socket);
  const ev = (t) => ({ t, tipo: 'turno', giocatoreId: null, testo: `evento ${t}`, dati: {} });
  const stato = (versione, avvio, log, extra = {}) => socket.send(JSON.stringify({ tipo: 'stato', versione, stato: { codice: 'K7PQ2M', versione, avvio, fase: 'mossa', log, ...extra } }));

  stato(10, 'vita0001', [ev(1), ev(2)]);
  stato(11, 'vita0001', [ev(3)], { logSoloNuovi: true });
  assert.deepEqual(cliente.partita.log.map((e) => e.t), [1, 2, 3]);
  stato(9, 'vita0001', [ev(1)]);
  assert.equal(cliente.scartati, 1, 'stessa vita, versione più bassa: stato vecchio, si scarta');
  assert.equal(cliente.partita.versione, 11);

  // Il server è ripartito dal salvataggio: versione più bassa, ma è lo stato che vale.
  stato(7, 'vita0002', [ev(1), ev(2)]);
  assert.equal(cliente.scartati, 1);
  assert.equal(cliente.partita.versione, 7);
  assert.equal(cliente.partita.avvio, 'vita0002');
  assert.deepEqual(cliente.partita.log.map((e) => e.t), [1, 2], 'la cronaca è quella del server ripartito');
  stato(8, 'vita0002', [ev(4)], { logSoloNuovi: true });
  assert.deepEqual(cliente.partita.log.map((e) => e.t), [1, 2, 4]);

  // Un'altra stanza non c'entra niente.
  socket.send(JSON.stringify({ tipo: 'stato', versione: 99, stato: { codice: 'ZZZZZZ', versione: 99, avvio: 'vita0003', log: [] } }));
  assert.equal(cliente.partita.codice, 'K7PQ2M');
});

// ---------------------------------------------------------------------------
// S3: cronaca negli aggiornamenti
// ---------------------------------------------------------------------------

test('S3 stato breve: con la cronaca piena pesa meno della metà di prima', () => {
  try {
    const { stanza, socket, contesto } = stanzaConSocket(['Anna', 'Bruno', 'Carla']);
    giocaACaso(stanza, 400, contesto, 31);
    assert.equal(stanza.stato.log.length, P.LIMITI.LOG_MAX, 'la cronaca è piena');
    assert.notEqual(stanza.stato.fase, 'finePartita');

    const pesi = [];
    for (let i = 0; i < 20 && stanza.stato.fase !== 'finePartita'; i += 1) {
      const da = socket[0].testi.length;
      if (giocaACaso(stanza, 1, contesto, 100 + i) === 0) continue;
      const messaggi = socket[0].testi.slice(da).filter((x) => x.startsWith('{"tipo":"stato"'));
      assert.equal(messaggi.length, 1, 'uno stato per azione');
      const inviato = JSON.parse(messaggi[0]);
      assert.equal(inviato.stato.logSoloNuovi, true);
      const eventi = socket[0].ricevuti.slice(da).filter((m) => m.tipo === 'evento').map((m) => m.evento);
      assert.deepEqual(inviato.stato.log, eventi, 'nello stato ci sono solo gli eventi di questa azione');
      // Com'era prima: lo stesso stato con gli ultimi 30 eventi di cronaca.
      const vecchio = structuredClone(inviato);
      delete vecchio.stato.logSoloNuovi;
      vecchio.stato.log = stanze.statoPerClient(stanza, { completo: true }).log.slice(-30);
      pesi.push({ prima: Buffer.byteLength(JSON.stringify(vecchio)), dopo: Buffer.byteLength(messaggi[0]) });
    }
    assert.ok(pesi.length >= 10);
    const media = (chiave) => Math.round(pesi.reduce((a, p) => a + p[chiave], 0) / pesi.length);
    const prima = media('prima');
    const dopo = media('dopo');
    console.log(`# S3 peso medio del messaggio di stato: prima ${prima} byte, dopo ${dopo} byte (${Math.round((1 - dopo / prima) * 100)}% in meno)`);
    assert.ok(dopo < prima * 0.6, `atteso meno del 60% di prima: ${dopo} contro ${prima}`);
  } finally {
    stanze.azzera();
  }
});

test('S3 nessun evento perso: la cronaca del client resta uguale a quella del server per tutta la partita', { skip: SALTA_CLIENT }, async () => {
  const app = await C.carica('app.js');
  try {
    const { stanza, socket, ids, token, contesto, codice } = stanzaConSocket(['Anna', 'Bruno', 'Carla'], { avviata: false });
    const clienti = socket.map((s) => clienteModello(app, s));
    const uguali = (quando) => {
      for (const [i, c] of clienti.entries()) {
        assert.deepEqual(testi(c.partita.log), testi(stanza.stato.log), `${quando}: cronaca del client ${i} diversa da quella del server`);
        assert.equal(c.partita.versione, stanza.stato.versione);
        assert.equal(c.scartati, 0);
      }
    };
    uguali('in sala d\'attesa (chi entra dopo vede anche chi era entrato prima)');

    socket[0].manda({ tipo: 'impostaRegole', regole: REGOLE_DI_PROVA });
    socket[0].manda({ tipo: 'avviaPartita' });
    uguali('all\'avvio');
    for (let i = 0; stanza.stato.fase === 'ordine' && i < 200; i += 1) {
      azione(stanza, stanza.stato.turno.giocatoreId, { tipo: 'lanciaDadi' }, contesto);
    }
    for (let blocco = 0; blocco < 12 && stanza.stato.fase !== 'finePartita'; blocco += 1) {
      giocaACaso(stanza, 40, contesto, 40 + blocco);
      uguali(`dopo il blocco ${blocco}`);
      if (blocco === 3) {
        // Carla perde la connessione e rientra con un socket nuovo a cronaca già lunga.
        socket[2].close(1006);
        giocaACaso(stanza, 5, contesto, 77);
        const nuovo = collega(contesto);
        nuovo.ascolta = socket[2].ascolta;
        nuovo.manda({ tipo: 'riconnetti', codice, token: token[2] });
        socket[2] = nuovo;
        uguali('dopo il rientro di Carla');
      }
      if (blocco === 5) {
        // Anna ripete riconnetti sullo stesso socket: la coda si ricuce senza doppioni.
        socket[0].manda({ tipo: 'riconnetti', codice, token: token[0] });
        uguali('dopo il riconnetti ripetuto di Anna');
      }
    }
    assert.equal(stanza.stato.log.length, P.LIMITI.LOG_MAX, 'la partita ha riempito la cronaca');
    assert.ok(ids.length === 3);
  } finally {
    stanze.azzera();
  }
});

test('S3 due eventi identici nello stesso millisecondo restano due, anche a cronaca piena', { skip: SALTA_CLIENT }, async () => {
  const app = await C.carica('app.js');
  try {
    const { stanza, socket } = stanzaConSocket(['Anna', 'Bruno']);
    const anna = clienteModello(app, socket[0]);
    const gemello = () => ({ t: 1763204099000, tipo: 'costruzione', giocatoreId: 'aaaaaaa1', testo: 'Anna costruisce una casa', dati: {} });
    const accoda = (...eventi) => {
      stanza.stato = H.modifica(stanza.stato, (s) => {
        s.versione += 1;
        s.log = [...s.log, ...eventi].slice(-P.LIMITI.LOG_MAX);
      });
      stanze.diffondiAggiornamento(stanza, eventi);
    };
    accoda(gemello());
    accoda(gemello());
    assert.equal(anna.partita.log.filter((e) => e.testo === 'Anna costruisce una casa').length, 2);
    assert.deepEqual(testi(anna.partita.log), testi(stanza.stato.log));

    // Cronaca piena: a ogni evento nuovo ne esce uno vecchio.
    const riempi = Array.from({ length: P.LIMITI.LOG_MAX }, (_, i) => ({ t: 1763204100000 + i, tipo: 'turno', giocatoreId: null, testo: `evento ${i}`, dati: {} }));
    for (let i = 0; i < riempi.length; i += 40) accoda(...riempi.slice(i, i + 40));
    assert.equal(stanza.stato.log.length, P.LIMITI.LOG_MAX);
    assert.deepEqual(testi(anna.partita.log), testi(stanza.stato.log));
    accoda(gemello());
    accoda(gemello());
    accoda(gemello(), gemello());
    assert.equal(socket[0].ultimo('stato').stato.log.length, 2, 'nell\'ultimo stato solo i due eventi nuovi');
    assert.equal(anna.partita.log.filter((e) => e.testo === 'Anna costruisce una casa').length, 4);
    assert.deepEqual(testi(anna.partita.log), testi(stanza.stato.log));
  } finally {
    stanze.azzera();
  }
});

test('S3 cronaca che non combacia più con quella diffusa: si ripiega sulla coda, che il client ricuce', { skip: SALTA_CLIENT }, async () => {
  const app = await C.carica('app.js');
  try {
    const { stanza, socket, contesto } = stanzaConSocket(['Anna', 'Bruno']);
    const anna = clienteModello(app, socket[0]);
    giocaACaso(stanza, 30, contesto, 51);
    // Un evento già diffuso sparisce dal mezzo (non dovrebbe succedere mai).
    const tolto = stanza.stato.log.length - 4;
    stanza.stato = H.modifica(stanza.stato, (s) => {
      s.versione += 1;
      s.log.splice(tolto, 1);
      s.log.push({ t: contesto.ora(), tipo: 'turno', giocatoreId: null, testo: 'evento dopo il buco', dati: {} });
    });
    const breve = stanze.statoPerClient(stanza);
    assert.equal(breve.logSoloNuovi, undefined, 'niente «solo nuovi» se non si sa quali sono');
    assert.equal(breve.log.length, Math.min(P.LIMITI.LOG_BREVE, stanza.stato.log.length));
    const prima = anna.partita.log.length;
    stanze.diffondiAggiornamento(stanza, []);
    assert.equal(anna.partita.log.length, prima + 1, 'il client accoda solo l\'evento nuovo, senza doppioni');
    assert.equal(anna.partita.log.at(-1).testo, 'evento dopo il buco');
    // Dalla diffusione dopo si torna ai soli eventi nuovi.
    giocaACaso(stanza, 1, contesto, 52);
    assert.equal(socket[0].ultimo('stato').stato.logSoloNuovi, true);
  } finally {
    stanze.azzera();
  }
});

// ---------------------------------------------------------------------------
// S6: salvataggio solo se qualcosa è cambiato
// ---------------------------------------------------------------------------

test('S6 salvataggio periodico: senza cambiamenti non serializza le stanze', () => {
  const cartella = cartellaTemporanea();
  const file = path.join(cartella, 'partite.json');
  try {
    // Stanze finte: lo stato conta quante volte viene serializzato.
    let serializzazioni = 0;
    const nuovoStato = (versione) => ({ versione, fase: 'lobby', aggiornataIl: 1, giocatori: [], toJSON() { serializzazioni += 1; return { versione, fase: 'lobby', giocatori: [] }; } });
    const stanza = (codice) => ({ codice, hostId: null, creataIl: 1, aggiornataIl: 1, creataDa: null, maiUsata: false, adminId: null, giocatori: [{ id: 'aaaaaaa1', nome: 'Anna', colore: '#d62828', token: 'a'.repeat(32) }], stato: nuovoStato(1) });
    const registro = [stanza('AAAAAA'), stanza('BBBBBB')];
    let esportazioni = 0;
    const finte = { esporta: () => { esportazioni += 1; return registro.map((s) => ({ ...s, giocatori: s.giocatori.map((g) => ({ ...g })) })); } };

    const attivo = salvataggio.avvia(file, finte, { intervallo: 60000 });
    assert.equal(attivo.salvaOra(), true, 'il primo giro scrive');
    assert.equal(serializzazioni, 2);
    for (let i = 0; i < 5; i += 1) assert.equal(attivo.salvaOra(), false, 'niente è cambiato');
    assert.equal(serializzazioni, 2, 'cinque giri a vuoto: nessuna serializzazione');
    assert.equal(esportazioni, 6, 'l\'elenco leggero delle stanze si guarda a ogni giro');

    registro[1].stato = nuovoStato(2); // una mossa nella seconda stanza
    assert.equal(attivo.salvaOra(), true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).stanze[1].stato.versione, 2);
    assert.equal(attivo.salvaOra(), false);

    registro[0].giocatori[0].token = 'b'.repeat(32); // token cambiato (giocatore tolto)
    assert.equal(attivo.salvaOra(), true, 'anche ciò che sta fuori dallo stato conta');
    registro[0].hostId = 'aaaaaaa1';
    assert.equal(attivo.salvaOra(), true);
    registro.pop(); // una stanza chiusa
    assert.equal(attivo.salvaOra(), true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).stanze.length, 1);
    assert.equal(attivo.salvaOra(), false);

    const prima = serializzazioni;
    assert.equal(attivo.salvaOra({ comunque: true }), true, 'alla chiusura del server si scrive in ogni caso');
    assert.equal(serializzazioni, prima + 1);
    attivo.ferma();
  } finally {
    fs.rmSync(cartella, { recursive: true, force: true });
  }
});

test('S6 salvataggio periodico: con le stanze vere ogni cambiamento arriva nel file; una scrittura fallita si riprova', () => {
  const cartella = cartellaTemporanea();
  const file = path.join(cartella, 'partite.json');
  const errori = console.error;
  try {
    const { stanza, socket, ids, contesto } = stanzaConSocket(['Anna', 'Bruno', 'Carla']);
    const attivo = salvataggio.avvia(file, stanze, { intervallo: 60000 });
    const nelFile = () => JSON.parse(fs.readFileSync(file, 'utf8')).stanze[0];
    assert.equal(attivo.salvaOra(), true);
    assert.equal(attivo.salvaOra(), false);

    giocaACaso(stanza, 1, contesto, 61);
    assert.equal(attivo.salvaOra(), true, 'una mossa');
    assert.equal(nelFile().stato.versione, stanza.stato.versione);

    socket[2].close(1006);
    assert.equal(attivo.salvaOra(), true, 'una disconnessione');
    assert.equal(attivo.salvaOra(), false);

    const tokenPrima = stanza.giocatori.get(ids[1]).token;
    const host = stanza.hostId;
    const altro = ids.find((id) => id !== host && id !== ids[2]);
    assert.equal(stanze.caccia(stanza, host, altro, contesto).errore, undefined);
    assert.equal(attivo.salvaOra(), true, 'un giocatore tolto (token cambiato)');
    assert.equal(nelFile().giocatori.some((g) => g.token === tokenPrima && g.id === altro), false);
    assert.deepEqual(nelFile(), JSON.parse(JSON.stringify(stanze.esporta()[0])), 'il file è uguale a ciò che c\'è in memoria');

    // Scrittura impossibile: il cambiamento resta da salvare e passa al giro dopo.
    console.error = () => {};
    const occupato = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(occupato);
    stanze.rimuovi(stanza.codice);
    assert.equal(attivo.salvaOra(), false, 'scrittura fallita');
    fs.rmdirSync(occupato);
    assert.equal(attivo.salvaOra(), true, 'riprovata e riuscita');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).stanze.length, 0);
    attivo.ferma();
  } finally {
    console.error = errori;
    stanze.azzera();
    fs.rmSync(cartella, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// S7 e S8: stato a chi entra, a chi rientra e a chi ripete riconnetti
// ---------------------------------------------------------------------------

test('S7 riconnetti ripetuto sullo stesso socket: entrato + stato con la coda, non la cronaca completa', () => {
  try {
    const { stanza, socket, token, contesto, codice } = stanzaConSocket(['Anna', 'Bruno']);
    giocaACaso(stanza, 300, contesto, 71);
    assert.equal(stanza.stato.log.length, P.LIMITI.LOG_MAX);
    const completo = Buffer.byteLength(JSON.stringify({ tipo: 'stato', versione: 0, stato: stanze.statoPerClient(stanza, { completo: true }) }));

    for (let giro = 0; giro < 3; giro += 1) {
      const da = socket[0].ricevuti.length;
      const altri = socket[1].ricevuti.length;
      const versione = stanza.stato.versione;
      socket[0].manda({ tipo: 'riconnetti', codice, token: token[0] });
      assert.deepEqual(socket[0].tipiDa(da), ['entrato', 'stato']);
      const stato = socket[0].ultimo('stato').stato;
      assert.equal(stato.log.length, P.LIMITI.LOG_BREVE);
      assert.equal(stato.logSoloNuovi, undefined, 'è una coda da ricucire, non un elenco di eventi nuovi');
      assert.deepEqual(testi(stato.log), testi(stanza.stato.log.slice(-P.LIMITI.LOG_BREVE)));
      const peso = Buffer.byteLength(socket[0].testi.at(-1));
      assert.ok(peso < completo / 3, `stato ripetuto ${peso} byte contro i ${completo} della cronaca completa`);
      assert.equal(stanza.stato.versione, versione, 'non è una riconnessione vera: lo stato non cambia');
      assert.equal(socket[1].ricevuti.length, altri, 'gli altri non ricevono niente');
      if (giro === 0) console.log(`# S7 riconnetti ripetuto: ${peso} byte invece di ${completo}`);
    }
    // Un codice o un token diversi restano un errore.
    socket[0].manda({ tipo: 'riconnetti', codice, token: token[1] });
    assert.equal(socket[0].ricevuti.at(-1).codice, 'GIA_IN_STANZA');
  } finally {
    stanze.azzera();
  }
});

test('S8 chi rientra riceve lo stato una volta sola (completo); gli altri l\'aggiornamento con il solo evento nuovo', () => {
  try {
    const { stanza, socket, token, contesto, codice } = stanzaConSocket(['Anna', 'Bruno', 'Carla']);
    giocaACaso(stanza, 60, contesto, 81);
    socket[1].close(1006);
    const daAnna = socket[0].ricevuti.length;
    const daCarla = socket[2].ricevuti.length;

    const nuovo = collega(contesto);
    nuovo.manda({ tipo: 'riconnetti', codice, token: token[1] });
    assert.deepEqual(nuovo.tipiDa(0), ['entrato', 'stato', 'evento'], 'un solo stato a chi rientra');
    const suo = nuovo.ultimo('stato');
    assert.equal(suo.stato.logSoloNuovi, undefined);
    assert.deepEqual(testi(suo.stato.log), testi(stanza.stato.log), 'con la cronaca completa');
    assert.equal(suo.versione, stanza.stato.versione, 'già aggiornato al rientro');
    assert.equal(nuovo.ultimo('evento').evento.tipo, 'connessione');

    for (const [s, da] of [[socket[0], daAnna], [socket[2], daCarla]]) {
      assert.deepEqual(s.tipiDa(da), ['evento', 'stato'], 'agli altri evento + stato, come sempre');
      const stato = s.ultimo('stato');
      assert.equal(stato.versione, stanza.stato.versione);
      assert.equal(stato.stato.logSoloNuovi, true);
      assert.deepEqual(stato.stato.log.map((e) => e.tipo), ['connessione']);
      assert.equal(stato.stato.giocatori.find((g) => g.nome === 'Bruno').connesso, true);
    }
  } finally {
    stanze.azzera();
  }
});

test('S8 chi entra in sala d\'attesa riceve un solo stato, con tutta la cronaca della sala', () => {
  try {
    const { stanza, socket, contesto, codice } = stanzaConSocket(['Anna', 'Bruno'], { avviata: false });
    socket[0].manda({ tipo: 'impostaRegole', regole: REGOLE_DI_PROVA });
    const daAnna = socket[0].ricevuti.length;
    const carla = collega(contesto);
    carla.manda({ tipo: 'entraStanza', codice, nome: 'Carla' });
    assert.deepEqual(carla.tipiDa(0), ['entrato', 'evento', 'stato']);
    const suo = carla.ultimo('stato').stato;
    assert.equal(suo.logSoloNuovi, undefined);
    assert.deepEqual(suo.log.map((e) => e.tipo), ['giocatoreEntrato', 'giocatoreEntrato', 'regoleImpostate', 'giocatoreEntrato']);
    assert.deepEqual(testi(suo.log), testi(stanza.stato.log));

    assert.deepEqual(socket[0].tipiDa(daAnna), ['evento', 'stato']);
    const diAnna = socket[0].ultimo('stato').stato;
    assert.equal(diAnna.logSoloNuovi, true);
    assert.deepEqual(diAnna.log.map((e) => e.testo), ['Carla entra nella stanza']);
    assert.equal(diAnna.giocatori.length, 3);
  } finally {
    stanze.azzera();
  }
});

// ---------------------------------------------------------------------------
// R: rivincita
// ---------------------------------------------------------------------------

test('rivincita: il messaggio fa parte del protocollo e non ha altri campi', () => {
  assert.ok(P.MESSAGGI_CLIENT.includes('rivincita'));
  assert.deepEqual(P.analizza('{"tipo":"rivincita","rif":"r1","altro":123}'), { ok: true, messaggio: { tipo: 'rivincita', rif: 'r1' } });
  assert.equal(typeof stanze.rivincita, 'function');
});

test('rivincita: da fine partita si torna in sala d\'attesa con gli stessi giocatori, e la stanza non si chiude più', (t) => {
  const { ora, avanti } = orologio(t);
  try {
    const { stanza, socket, ids, token, contesto, codice } = stanzaConSocket(['Anna', 'Bruno', 'Carla'], { ora });
    const [anna, bruno, carla] = ids;
    const host = stanza.hostId;
    const giocatoriPrima = [...stanza.giocatori.values()].map((g) => ({ id: g.id, nome: g.nome, colore: g.colore, token: g.token }));
    const regolePrima = structuredClone(stanza.stato.regole);
    const avvioPrima = stanze.statoPerClient(stanza, { ora }).avvio;
    assert.equal(regolePrima.denaroIniziale, 2000);
    assert.equal(regolePrima.parcheggio, true);
    giocaACaso(stanza, 30, contesto, 91);
    finisci(stanza, ids, anna, contesto);
    assert.equal(stanze.statoPerClient(stanza, { ora }).chiusuraTraMs, 30 * SECONDO);
    const versione = stanza.stato.versione;

    avanti(20 * SECONDO);
    const da = socket.map((s) => s.ricevuti.length);
    // La chiede Bruno, che ha fatto bancarotta ma è ancora collegato.
    socket[1].manda({ tipo: 'rivincita', rif: 'r1' });

    const s = stanza.stato;
    assert.equal(s.fase, 'lobby');
    assert.equal(s.codice, codice);
    assert.equal(s.versione, versione + 1);
    assert.equal(s.vincitoreId, null);
    assert.equal(stanza.hostId, host, 'l\'host è lo stesso');
    assert.equal(s.hostId, host);
    assert.deepEqual([...stanza.giocatori.values()].map((g) => ({ id: g.id, nome: g.nome, colore: g.colore, token: g.token })), giocatoriPrima,
      'stessi nomi, colori, id e token');
    assert.deepEqual(s.giocatori.map((g) => g.id), [anna, bruno, carla]);
    assert.ok(s.giocatori.every((g) => g.connesso && !g.fallito && g.denaro === 0 && g.posizione === 0 && !g.inPrigione && g.cartePrigione === 0));
    assert.deepEqual(s.regole, regolePrima, 'le regole scelte restano');
    assert.equal(s.regoleImpostate, true);

    // Tutto il resto è quello di una stanza appena creata.
    const nuova = motore.creaStatoLobby({ codice, hostId: host, giocatori: [], ora });
    for (const chiave of ['proprieta', 'caseDisponibili', 'alberghiDisponibili', 'asta', 'scambio', 'debito', 'debitiInAttesa', 'asteInAttesa', 'cartePrigioneDi', 'mazzi', 'turno', 'dadi', 'piatto']) {
      assert.deepEqual(s[chiave], nuova[chiave], `${chiave} torna come in una stanza nuova`);
    }
    assert.deepEqual(s.log.map((e) => e.tipo), ['rivincita'], 'la cronaca riparte dalla rivincita');

    // A tutti: l'evento, poi lo stato di sala d'attesa.
    socket.forEach((sock, i) => {
      assert.deepEqual(sock.tipiDa(da[i]), ['evento', 'stato'], `messaggi al giocatore ${i}`);
      const ev = sock.ricevuti[da[i]].evento;
      assert.equal(ev.tipo, 'rivincita');
      assert.equal(ev.testo, 'Bruno propone la rivincita: si torna in sala d\'attesa');
      assert.equal(ev.giocatoreId, bruno);
      assert.deepEqual(ev.dati, { giocatoreId: bruno });
      const stato = sock.ultimo('stato').stato;
      assert.equal(stato.fase, 'lobby');
      assert.equal('chiusuraTraMs' in stato, false, 'niente più conto alla rovescia della chiusura');
      assert.equal('scadenza' in stato, false);
      assert.notEqual(stato.avvio, avvioPrima, 'è una vita nuova della stanza: il client butta la cronaca vecchia');
      assert.deepEqual(stato.log.map((e) => e.tipo), ['rivincita']);
      assert.equal(JSON.stringify(stato).includes(token[i]), false);
    });

    // I 30 secondi passano (e molti altri): la stanza resta aperta.
    avanti(5 * 60 * SECONDO);
    assert.equal(stanze.trova(codice), stanza);
    assert.equal(stanza.chiusa, undefined);
    assert.ok(socket.every((sock) => sock.readyState === 1), 'nessun socket chiuso');
    assert.equal(stanze.pulisci({ ora }), 0, 'nemmeno la pulizia periodica la tocca');
  } finally {
    stanze.azzera();
  }
});

test('rivincita: rifiutata fuori da fine partita, da chi non è nella stanza e a stanza chiusa', (t) => {
  const { ora, avanti } = orologio(t);
  try {
    const { stanza, socket, ids, contesto } = stanzaConSocket(['Anna', 'Bruno'], { ora, avviata: false });
    const errore = (sock) => sock.ricevuti.at(-1);

    // In sala d'attesa.
    socket[0].manda({ tipo: 'rivincita', rif: 'r1' });
    assert.deepEqual({ tipo: errore(socket[0]).tipo, codice: errore(socket[0]).codice, rif: errore(socket[0]).rif }, { tipo: 'errore', codice: 'FASE_ERRATA', rif: 'r1' });
    assert.equal(errore(socket[0]).messaggio, 'La rivincita si può chiedere solo a partita finita');
    assert.equal(stanza.stato.fase, 'lobby');

    // A partita in corso.
    socket[0].manda({ tipo: 'avviaPartita', regole: REGOLE_DI_PROVA });
    const versione = stanza.stato.versione;
    socket[1].manda({ tipo: 'rivincita' });
    assert.equal(errore(socket[1]).codice, 'FASE_ERRATA');
    assert.deepEqual(errore(socket[1]).dettagli, { fase: 'ordine' });
    assert.equal(stanza.stato.versione, versione, 'lo stato non cambia');
    assert.equal(socket[0].ricevuti.at(-1).tipo, 'stato', 'agli altri non arriva niente');

    // Da un socket che non è in nessuna stanza.
    const estraneo = collega(contesto);
    estraneo.manda({ tipo: 'rivincita' });
    assert.equal(errore(estraneo).codice, 'NON_IN_STANZA');
    assert.equal(stanze.rivincita(stanza, 'zzzzzzz9', { ora }).errore.codice, 'NON_IN_STANZA');

    // A stanza chiusa (i 30 secondi sono passati).
    while (stanza.stato.fase === 'ordine') azione(stanza, stanza.stato.turno.giocatoreId, { tipo: 'lanciaDadi' }, contesto);
    finisci(stanza, ids, ids[0], contesto);
    avanti(T.FINE_PARTITA_MS);
    assert.equal(stanza.chiusa, true);
    assert.equal(stanze.rivincita(stanza, ids[0], { ora }).errore.codice, 'STANZA_INESISTENTE');
    assert.equal(stanza.stato.fase, 'finePartita', 'una stanza chiusa non riparte');
  } finally {
    stanze.azzera();
  }
});

test('rivincita: chi è scollegato esce dalla stanza e non rientra; se manca l\'host il ruolo passa', (t) => {
  const { ora, avanti } = orologio(t);
  try {
    const { stanza, socket, ids, token, contesto, codice } = stanzaConSocket(['Anna', 'Bruno', 'Carla'], { ora });
    const [anna, bruno, carla] = ids;
    assert.equal(stanza.hostId, anna);
    finisci(stanza, ids, carla, contesto);
    // In partita il ruolo di host lascia chi fa bancarotta: a fine partita è di chi ha vinto.
    assert.equal(stanza.hostId, carla);
    // Carla (che ha vinto ed è host) chiude la scheda a partita finita.
    socket[2].close(1001);
    assert.equal(stanza.giocatori.get(carla).connesso, false);
    // Chi è scollegato non può chiederla (la funzione, senza passare dal socket).
    assert.equal(stanze.rivincita(stanza, carla, { ora }).errore.codice, 'NON_IN_STANZA');
    assert.equal(stanza.stato.fase, 'finePartita');

    avanti(10 * SECONDO);
    socket[1].manda({ tipo: 'rivincita' });
    assert.equal(stanza.stato.fase, 'lobby');
    assert.deepEqual([...stanza.giocatori.keys()], [anna, bruno], 'Carla non c\'è più');
    assert.deepEqual(stanza.stato.giocatori.map((g) => g.nome), ['Anna', 'Bruno']);
    assert.equal(stanza.hostId, anna, 'host il primo rimasto');
    assert.equal(stanza.stato.hostId, anna);
    assert.equal(socket[1].ultimo('stato').stato.hostId, anna);

    // Il token di Carla non vale più: non rientra nella sala.
    const tardi = collega(contesto);
    tardi.manda({ tipo: 'riconnetti', codice, token: token[2], rif: 'riconnetti' });
    assert.equal(tardi.ricevuti.at(-1).codice, 'TOKEN_NON_VALIDO');
    assert.equal(stanza.giocatori.size, 2);
    // Ma la sala è una sala d'attesa normale: può entrare di nuovo come giocatrice nuova.
    tardi.manda({ tipo: 'entraStanza', codice, nome: 'Carla' });
    assert.equal(tardi.ultimo('entrato').codice, codice);
    assert.notEqual(tardi.ultimo('entrato').giocatoreId, carla);
    assert.equal(stanza.giocatori.size, 3);
  } finally {
    stanze.azzera();
  }
});

test('rivincita: poi l\'host avvia una partita nuova, che a sua volta finisce e chiude la stanza dopo 30 secondi', (t) => {
  const { ora, avanti } = orologio(t);
  try {
    const { stanza, socket, ids, contesto, codice } = stanzaConSocket(['Anna', 'Bruno'], { ora });
    const [anna, bruno] = ids;
    giocaACaso(stanza, 20, contesto, 95);
    finisci(stanza, ids, bruno, contesto);
    avanti(29 * SECONDO);
    socket[0].manda({ tipo: 'rivincita' });
    assert.equal(stanza.stato.fase, 'lobby');
    assert.equal(stanza.hostId, bruno, 'host resta chi lo era a fine partita (chi ha vinto)');
    avanti(60 * SECONDO);

    // Chi non è host non avvia; l'host sì, senza riscrivere le regole.
    socket[0].manda({ tipo: 'avviaPartita' });
    assert.equal(socket[0].ricevuti.at(-1).codice, 'NON_HOST');
    assert.equal(stanza.stato.fase, 'lobby');
    socket[1].manda({ tipo: 'avviaPartita' });
    assert.equal(stanza.stato.fase, 'ordine', 'la nuova partita comincia dal lancio iniziale');
    assert.deepEqual(stanza.stato.giocatori.map((g) => g.id).sort(), [anna, bruno].sort());
    assert.ok(stanza.stato.giocatori.every((g) => g.denaro === 2000 && !g.fallito), 'denaro iniziale delle regole scelte la prima volta');
    assert.ok(Object.values(stanza.stato.proprieta).every((p) => p.proprietario === null && p.caseCostruite === 0 && !p.ipotecata));
    assert.equal(stanza.stato.mazzi.probabilita.length > 0 && stanza.stato.mazzi.imprevisti.length > 0, true, 'mazzi nuovi');
    assert.deepEqual(stanza.stato.log.map((e) => e.tipo).slice(0, 2), ['rivincita', 'partitaIniziata']);
    assert.equal(socket[1].ultimo('stato').stato.fase, 'ordine');

    while (stanza.stato.fase === 'ordine') azione(stanza, stanza.stato.turno.giocatoreId, { tipo: 'lanciaDadi' }, contesto);
    giocaACaso(stanza, 10, contesto, 96);
    assert.ok(stanze.statoPerClient(stanza, { ora }).scadenza, 'il timer d\'inattività della partita nuova gira');

    // La seconda partita finisce: i 30 secondi ripartono da capo.
    finisci(stanza, ids, anna, contesto);
    assert.equal(stanze.statoPerClient(stanza, { ora }).chiusuraTraMs, 30 * SECONDO);
    avanti(29 * SECONDO);
    assert.equal(stanze.trova(codice), stanza);
    avanti(SECONDO);
    assert.equal(stanze.trova(codice) ?? null, null, 'senza rivincita la stanza si chiude');
    assert.match(JSON.stringify(socket[0].ricevuti.at(-1)), /La partita è finita: ha vinto Anna/);
  } finally {
    stanze.azzera();
  }
});

test('rivincita: sul client la cronaca della partita finita sparisce e resta solo quella nuova', { skip: SALTA_CLIENT }, async (t) => {
  const app = await C.carica('app.js');
  const { ora, avanti } = orologio(t);
  try {
    const { stanza, socket, ids, contesto } = stanzaConSocket(['Anna', 'Bruno'], { ora });
    const clienti = socket.map((s) => clienteModello(app, s));
    giocaACaso(stanza, 40, contesto, 97);
    finisci(stanza, ids, ids[0], contesto);
    assert.ok(clienti[1].partita.log.length > 20);
    avanti(5 * SECONDO);
    socket[1].manda({ tipo: 'rivincita' });
    for (const c of clienti) {
      assert.equal(c.partita.fase, 'lobby');
      assert.deepEqual(c.partita.log.map((e) => e.tipo), ['rivincita']);
      assert.equal(c.scartati, 0);
    }
    socket[0].manda({ tipo: 'avviaPartita' });
    for (const c of clienti) assert.deepEqual(testi(c.partita.log), testi(stanza.stato.log));
  } finally {
    stanze.azzera();
  }
});
