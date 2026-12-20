'use strict';

/**
 * tests/revisione-tabellone.test.js
 *
 * Le correzioni di estetica, movimento e fluidità del tabellone (voci T1…T17
 * della revisione). Dove la correzione è una funzione pura di
 * client/js/tabellone.js la si prova caricando il modulo in Node con
 * tests/aiuti-client.js; dove è una regola di client/css/tabellone.css, o un
 * collegamento dentro il modulo, si legge il file e si controlla che la regola
 * ci sia (e che quella vecchia non ci sia più).
 *
 * Quello che si vede a schermo (se il movimento è fluido, se le scritte si
 * leggono) non lo prova nessun test: va guardato nel browser.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./aiuti-client');
const TAB = require('../server/gioco/tabellone');

const SALTA = C.disponibile ? false : 'serve Node 22.15 o successivo (module.registerHooks)';
const CSS = fs.readFileSync(path.join(__dirname, '..', 'client', 'css', 'tabellone.css'), 'utf8');
const JS = fs.readFileSync(path.join(__dirname, '..', 'client', 'js', 'tabellone.js'), 'utf8');
/** Il CSS senza i commenti: le regole vecchie citate nei commenti non contano. */
const REGOLE = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
/** Il modulo senza i commenti. */
const CODICE = JS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const modulo = () => C.carica('tabellone.js');

/** I blocchi `{ … }` di tutte le regole con esattamente quel selettore. */
function blocchi(selettore) {
  const trovati = [];
  const protetto = selettore.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cerca = new RegExp(`(^|[},;]|\\{)\\s*${protetto}\\s*\\{([^{}]*)\\}`, 'g');
  let m;
  while ((m = cerca.exec(REGOLE))) trovati.push(m[2]);
  return trovati;
}

/** Il corpo di una funzione del modulo, dal nome alla prossima funzione di primo livello. */
function corpoDi(nome) {
  const inizio = CODICE.search(new RegExp(`^(export )?(async )?function ${nome}\\(`, 'm'));
  assert.ok(inizio >= 0, `nel modulo c'è la funzione ${nome}`);
  const resto = CODICE.slice(inizio + 10);
  const fine = resto.search(/^(export )?(async )?function \w+\(/m);
  return resto.slice(0, fine < 0 ? undefined : fine);
}

/** Quante volte è definita una sequenza di fotogrammi. */
function fotogrammi(nome) {
  return (REGOLE.match(new RegExp(`@keyframes\\s+${nome}\\s*\\{`, 'g')) || []).length;
}

// --- T1 ----------------------------------------------------------------------

test('T1 dadi: un lancio in corso non viene troncato da uno stato che arriva nel frattempo', { skip: SALTA }, async () => {
  const t = await modulo();
  const inVolo = { inLancio: true, inVolo: '3-4' };
  assert.equal(t.lancioDaLasciare({ ...inVolo, daAnimare: false, valori: '3-4' }), true,
    'stessi dadi e nessun lancio nuovo: i cubi finiscono da soli');
  assert.equal(t.lancioDaLasciare({ ...inVolo, daAnimare: true, valori: '3-4' }), false,
    'un lancio nuovo (anche con gli stessi valori) riparte');
  assert.equal(t.lancioDaLasciare({ ...inVolo, daAnimare: false, valori: '5-5' }), false,
    'dadi diversi senza animazione: si mostrano subito');
  assert.equal(t.lancioDaLasciare({ inLancio: false, inVolo: null, daAnimare: false, valori: '3-4' }), false,
    'nessun lancio in corso: si mostrano subito');
  assert.equal(t.lancioDaLasciare({ inLancio: true, inVolo: null, daAnimare: false, valori: '3-4' }), false);

  // In aggiornaDadi la guardia viene prima di toccare il timer e la classe.
  const corpo = corpoDi('aggiornaDadi');
  const guardia = corpo.indexOf('lancioDaLasciare(');
  const timer = corpo.indexOf('clearTimeout(ist.timerDadi);', guardia);
  assert.ok(guardia >= 0 && timer > guardia, 'la guardia sta prima di clearTimeout(ist.timerDadi)');
  assert.match(corpo.slice(guardia, timer), /return false;/, 'con il lancio in corso si esce senza toccare nulla');
  // Pedine e telecamera aspettano il resto del lancio, non partono subito.
  assert.match(corpoDi('applica'), /restoDadi = Math\.max\(0, Math\.round\(ist\.fineDadi - performance\.now\(\)\)\)/);
});

// --- T2 ----------------------------------------------------------------------

test('T2 «Animazioni veloci»: dadi, importo e margine si accorciano dello stesso fattore, nel JS e nel CSS', { skip: SALTA }, async () => {
  const t = await modulo();
  assert.deepEqual(t.tempiScena(false), { fattore: 1, dadi: 720, importo: 1700, margine: 220 }, 'i tempi normali restano quelli di prima');
  const v = t.tempiScena(true);
  assert.ok(v.fattore > 0.2 && v.fattore < 1, `il fattore accorcia davvero (${v.fattore})`);
  assert.equal(v.dadi, Math.round(720 * v.fattore));
  assert.equal(v.importo, Math.round(1700 * v.fattore));
  assert.equal(v.margine, Math.round(220 * v.fattore));

  // Il CSS usa lo stesso fattore, che il modulo gli passa come --veloce.
  assert.match(blocchi('.tab-dadi.in-lancio .dado').join(' '), /dado-lancio calc\(700ms \* var\(--veloce, 1\)\)/, 'lancio dei dadi');
  assert.match(blocchi('.dado__cubo').join(' '), /transition: transform calc\(680ms \* var\(--veloce, 1\)\)/, 'rotolamento dei cubi');
  assert.match(blocchi('.volo__testo').join(' '), /volo-sale calc\(1700ms \* var\(--veloce, 1\)\)/, 'importo che sale');
  assert.match(corpoDi('applicaVeloci'), /setProperty\('--veloce', String\(tempiScena\(si\)\.fattore\)\)/);
  // Niente più durate fisse nei punti segnalati.
  assert.doesNotMatch(CODICE, /DURATA_DADI - 40|lanciati \? DURATA_DADI/, 'i dadi non usano più la durata fissa');
  assert.doesNotMatch(corpoDi('avviaPercorso'), /\+ 220\)/, 'il margine d\'atterraggio non è più fisso');
  // Il margine lo mette `tempiPercorso`, che dà a `avviaPercorso` la fine di tutto il movimento.
  assert.match(corpoDi('tempiPercorso'), /fine: t \+ tempiScena\(veloce\)\.margine/);
  assert.match(corpoDi('avviaPercorso'), /prolungaAttesa\(ist, tempi\.fine\)/);
  assert.match(corpoDi('mostraMovimentiDenaro'), /tempiScena\(veloci\(\)\)\.importo/);
});

// --- T3 ----------------------------------------------------------------------

test('T3 telecamera: segue la pedina tappa per tappa e gira quando cambia lato', { skip: SALTA }, async () => {
  const t = await modulo();
  // Da Stazione Sud (5) a Piazza Università (14): si resta a sud fino alla prigione, poi si gira una volta.
  let giro = 0;
  const giri = [];
  for (let casella = 6; casella <= 14; casella += 1) {
    giro = t.giroVerso(giro, casella);
    giri.push(giro);
  }
  assert.deepEqual(giri, [0, 0, 0, 0, 0, -90, -90, -90, -90], 'un quarto di giro, alla prima casella del lato nuovo');
  // Un giro quasi completo ("Andate fino al Via" da 12): tre quarti, sempre nello stesso verso della pedina.
  giro = t.giroVerso(0, 12);
  const visti = new Set([giro]);
  for (let passo = 13; passo <= 40; passo += 1) {
    const prima = giro;
    giro = t.giroVerso(giro, passo % 40);
    assert.ok(Math.abs(giro - prima) <= 90, `mai più di un quarto per tappa (casella ${passo % 40})`);
    visti.add(giro);
  }
  assert.deepEqual([...visti], [-90, -180, -270, -360], 'il tabellone gira dietro alla pedina, lato dopo lato');
  // La via più breve vale anche partendo da un angolo lasciato col dito.
  assert.equal(t.giroVerso(350, 3), 360);
  assert.equal(t.latoDi(10), 0, 'la prigione si guarda ancora dal lato sud');
  assert.equal(t.latoDi(11), 1);

  // Il cammino inquadra a ogni tappa e all'arrivo; seguiTurno non salta alla casella d'arrivo.
  const cammino = corpoDi('avviaPercorso');
  assert.match(cammino, /for \(let k = 0; k < tratto\.passi\.length; k \+= 1\) \{[\s\S]*?inquadra\(ist, indice\);[\s\S]*?await attendi\(passo\);/);
  assert.match(cammino, /inquadra\(ist, arrivo\)/);
  assert.match(corpoDi('seguiTurno'), /cammino && !cammino\.annullato && cammino\.arrivo === posizione\) return;/);
  assert.match(corpoDi('inquadra'), /giroVerso\(ist\.camera\.giro, posizione\)[\s\S]*centraSuTurno\(ist, posizione\)/);
});

// --- T4 ----------------------------------------------------------------------

test('T4 trascinare e pizzicare: una scrittura per fotogramma, e solo di quello che cambia', { skip: SALTA }, async () => {
  const t = await modulo();
  // Molte richieste, un solo ridisegno al fotogramma successivo.
  const inCoda = [];
  let disegni = 0;
  const ridisegna = t.unaPerFotogramma(() => { disegni += 1; }, (f) => inCoda.push(f));
  for (let k = 0; k < 7; k += 1) ridisegna();
  assert.equal(inCoda.length, 1, 'sette pointermove chiedono un fotogramma solo');
  assert.equal(disegni, 0, 'niente scritture prima del fotogramma');
  inCoda.shift()();
  assert.equal(disegni, 1);
  ridisegna();
  assert.equal(inCoda.length, 1, 'dopo il fotogramma si può chiedere di nuovo');

  // Solo le voci cambiate.
  const camera = { vista: '3d', giro: 0, pan: 0, panY: 0, segui: true };
  const misure = { lato: 400, larghezza: 375, scenaAlta: 380, zoom: 1.75 };
  const prima = t.valoriCamera(camera, misure);
  assert.deepEqual(Object.keys(t.soloCambiati({}, prima.scritti)).sort(),
    ['--giro', '--pan', '--pan-y', '--tilt', '--zoom', 'segui', 'vicino', 'vista'], 'la prima volta si scrive tutto');
  const dopo = t.valoriCamera({ ...camera, giro: 12.5 }, misure);
  assert.deepEqual(t.soloCambiati(prima.scritti, dopo.scritti), { '--giro': '12.5deg' }, 'girando si scrive solo il giro');
  assert.deepEqual(t.soloCambiati(dopo.scritti, t.valoriCamera({ ...camera, giro: 12.5 }, misure).scritti), {}, 'niente di nuovo, niente scritture');
  // Lo scorrimento resta entro i limiti, come prima.
  const oltre = t.valoriCamera({ ...camera, pan: 9999, panY: -9999 }, misure);
  assert.equal(oltre.pan, (400 * 1.75 * 1.2 - 375) / 2);
  assert.equal(oltre.panY, -(400 * 1.75 * 0.86 - 380) / 2);
  assert.equal(t.valoriCamera({ ...camera, vista: 'alto', giro: 90 }, misure).scritti['--giro'], '0deg', 'dall\'alto il tabellone è dritto');

  // I pointermove passano dal ridisegno raggruppato, non scrivono direttamente.
  const gesti = corpoDi('trascinamento');
  const muovi = gesti.slice(gesti.indexOf("'pointermove'"), gesti.indexOf('const fine ='));
  assert.ok(muovi.length > 100, 'trovato il gestore di pointermove');
  assert.doesNotMatch(muovi, /applicaCamera\(/, 'pointermove non chiama applicaCamera a ogni evento');
  assert.equal((muovi.match(/ridisegna\(\);/g) || []).length, 2, 'giro e pizzico usano il ridisegno per fotogramma');
  assert.match(corpoDi('applicaCamera'), /soloCambiati\(ist\.cameraScritta, v\.scritti\)/);
});

// --- T5 ----------------------------------------------------------------------

test('T5 pedine e contratti si spostano con translate, nello stesso punto di prima', { skip: SALTA }, async () => {
  const t = await modulo();
  assert.match(blocchi('.pedina').join(' '), /transition: translate var\(--durata, 180ms\) linear;/);
  assert.match(blocchi('.tab-atto').join(' '), /transition: translate var\(--volo, 560ms\)/);
  assert.doesNotMatch(REGOLE, /transition:[^;]*\b(left|top)\b/, 'nessuna transizione su left o top');
  const comune = blocchi('.pedina,\n.tab-atto,\n.volo,\n.tab-onda').join(' ');
  assert.match(comune, /translate: calc\(var\(--px, 0\) \* var\(--u\)\) calc\(var\(--py, 0\) \* var\(--u\)\);/);
  assert.match(blocchi('.tab--rimisura .pedina,\n.tab--rimisura .tab-atto').join(' '), /transition: none/,
    'quando cambia la misura i pezzi non scivolano');
  assert.match(corpoDi('misura'), /classList\.add\('tab--rimisura'\)[\s\S]*void tab\.offsetWidth;[\s\S]*classList\.remove\('tab--rimisura'\)/);

  // Nel modulo nessuna pedina, contratto, importo o onda viene più messo con left/top.
  for (const nome of ['posiziona', 'volaAtto', 'mostraMovimentiDenaro']) {
    assert.doesNotMatch(corpoDi(nome), /style\.(left|top)/, `${nome} non usa left/top`);
  }
  assert.match(corpoDi('posiziona'), /mettiSulPiano\(pedina, punto\)/);
  assert.match(corpoDi('volaAtto'), /copiaPunto\(atto, onda\)/);
  assert.match(corpoDi('mostraMovimentiDenaro'), /copiaPunto\(pedina, volo\)/);

  // Il punto è quello di prima: x unità per --u (= lato / 12,2) contro x / 12,2 del lato.
  const UNITA = 2 * 1.6 + 9;
  for (const lato of [260, 375, 488, 731]) {
    const u = Number((lato / UNITA).toFixed(3));
    for (const x of [0.8, 1.6 + 9 + 0.8, 6.1, 10.6 + 0.12 + 0.21]) {
      const prima = (x / UNITA) * lato;
      const adesso = Number(t.puntoCss(x)) * u;
      assert.ok(Math.abs(prima - adesso) < 0.01, `lato ${lato}, x ${x}: ${prima} contro ${adesso}`);
    }
  }
  assert.equal(t.puntoCss(11.399999999999999), '11.4');
  assert.equal(t.puntoCss(undefined), '0');
});

// --- T6 ----------------------------------------------------------------------

test('T6 ingresso del tabellone: una volta per stanza, non a ogni ricarica, e dentro attesa()', { skip: SALTA }, async () => {
  const t = await modulo();
  const dati = new Map();
  const archivio = { getItem: (k) => (dati.has(k) ? dati.get(k) : null), setItem: (k, v) => dati.set(k, String(v)) };
  assert.equal(t.introDaMostrare('K7PQ2M', archivio), true, 'la prima volta si vede');
  assert.equal(t.introDaMostrare('K7PQ2M', archivio), false, 'ricaricando la pagina no');
  assert.equal(t.introDaMostrare('ALTRA1', archivio), true, 'in un\'altra stanza sì');
  const rotto = { getItem() { throw new Error('vietato'); }, setItem() { throw new Error('vietato'); } };
  assert.equal(t.introDaMostrare('K7PQ2M', rotto), true, 'senza archivio si vede comunque');

  const corpo = corpoDi('costruisci');
  assert.match(corpo, /document\.visibilityState === 'visible' && introDaMostrare\(ist\.codice\)/);
  assert.match(corpo, /prolungaAttesa\(ist, 40 \+ pedine\)/, 'chi aspetta le animazioni aspetta anche l\'ingresso');
  assert.match(corpoDi('render'), /codice: \(partita && partita\.codice\) \|\| ''/);
});

// --- T7 ----------------------------------------------------------------------

test('T7 giocatore in luce: un solo velo in opacità, nessun filtro animato sulle caselle', () => {
  for (const blocco of blocchi('.casella__faccia')) {
    assert.doesNotMatch(blocco, /transition:[^;]*filter/, 'la faccia della casella non anima più un filtro');
  }
  assert.doesNotMatch(REGOLE, /\.tab--luce \.casella:not\(\.in-luce\)/, 'niente più filtro sulle caselle non in luce');
  const velo = blocchi('.tab__griglia::before').join(' ');
  assert.match(velo, /opacity: 0;/);
  assert.match(velo, /transition: opacity 200ms;/);
  assert.match(velo, /border: calc\(var\(--u\) \* 1\.6\) solid rgba\(/, 'il velo copre l\'anello delle caselle, non il centro');
  assert.match(velo, /transform: translateZ\(1px\);/);
  assert.match(velo, /pointer-events: none;/);
  assert.match(blocchi('.tab--luce .tab__griglia::before').join(' '), /opacity: 1;/);
  // Le caselle in luce stanno più in alto del velo.
  assert.match(blocchi('.tab--luce .casella.in-luce .casella__faccia').join(' '), /translateZ\(calc\(var\(--u\) \* 0\.14\)\)/);
});

// --- T8 ----------------------------------------------------------------------

test('T8 comandi della vista: niente backdrop-filter, sfondo più coprente', () => {
  assert.doesNotMatch(REGOLE, /backdrop-filter/, 'nessuna sfocatura dello sfondo nel tabellone');
  const base = blocchi('.tab__comando').join(' ');
  const alfa = /background: rgba\(8, 32, 26, ([\d.]+)\);/.exec(base);
  assert.ok(alfa, 'lo sfondo dei comandi è il verde scuro del tavolo');
  assert.ok(Number(alfa[1]) >= 0.85, `sfondo più coprente di prima (era 0.72, ora ${alfa[1]})`);
});

// --- T9 ----------------------------------------------------------------------

test('T9 coriandoli: una quarantina sugli schermi stretti, novanta sugli altri', { skip: SALTA }, async () => {
  const t = await modulo();
  assert.equal(t.quantiCoriandoli(false), 90);
  assert.ok(t.quantiCoriandoli(true) >= 35 && t.quantiCoriandoli(true) <= 45, `sotto i 40rem circa 40 (${t.quantiCoriandoli(true)})`);
  const corpo = corpoDi('festeggia');
  assert.match(corpo, /quantiCoriandoli\(schermoStretto\(\)\)/);
  assert.doesNotMatch(corpo, /k < 90/);
  assert.match(corpoDi('schermoStretto'), /\(max-width: 40rem\)/);
});

// --- T10 ---------------------------------------------------------------------

test('T10 barra dei comandi: 44 px col dito, sul telefono due comandi più «Altro» con le etichette, acceso in avorio', () => {
  // Nessuna regola porta più i pulsanti sotto i 2,75rem (44 px).
  for (const blocco of blocchi('.tab__comando')) {
    for (const [, lato, valore] of blocco.matchAll(/\b(width|height): ([\d.]+)rem/g)) {
      assert.ok(Number(valore) >= 2.75, `${lato} dei comandi almeno 2.75rem (trovato ${valore}rem)`);
    }
  }
  assert.match(REGOLE, /@media \(pointer: coarse\) \{\s*\.tab__comando \{ min-width: max\(2\.75rem, 44px\); min-height: max\(2\.75rem, 44px\); \}/);

  // Schermi larghi: tutti visibili, senza testo e senza "Altro".
  assert.match(blocchi('.tab__comandi-altri').join(' '), /display: contents;/);
  assert.match(blocchi('.tab__comando--altro').join(' '), /display: none;/);
  assert.match(blocchi('.tab__comando-testo').join(' '), /display: none;/);
  // Telefono: "Altro" si vede, gli altri stanno in una colonna che si apre, col testo accanto all'icona.
  const telefono = REGOLE.slice(REGOLE.indexOf('@media (max-width: 40rem)'));
  assert.match(telefono, /\.tab__comando--altro,\s*\.tab__comandi-altri \.tab__comando \{[^}]*display: flex;/);
  assert.match(telefono, /\.tab__comando--altro \.tab__comando-testo,\s*\.tab__comandi-altri \.tab__comando-testo \{[^}]*display: inline;/);
  assert.match(telefono, /\.tab__comandi-altri \{[^}]*display: none;/);
  assert.match(telefono, /\.tab__comandi\.aperta \.tab__comandi-altri \{ display: flex; \}/);

  // Acceso: avorio pieno, non l'oro dell'azione principale.
  const acceso = blocchi('.tab__comando[aria-pressed="true"]').join(' ');
  assert.match(acceso, /background: #f7f0dc;/);
  assert.doesNotMatch(acceso, /colore-primario|#e9b949/);

  // Nel modulo: Vista dall'alto e Suoni restano nella barra, poi "Altro", poi gli altri cinque nel gruppo.
  const corpo = corpoDi('creaComandiCamera');
  const ordine = [...corpo.matchAll(/pulsante\('(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(ordine, ['alto', 'suono', 'altro', 'sinistra', 'destra', 'zoom', 'segui', 'veloce']);
  for (const chiave of ['sinistra', 'destra', 'zoom', 'segui', 'veloce']) {
    const da = corpo.indexOf(`pulsante('${chiave}'`);
    const fino = corpo.indexOf('pulsante(', da + 10);
    assert.match(corpo.slice(da, fino < 0 ? undefined : fino), /, altri\);/, `${chiave} sta nel gruppo che si apre con "Altro"`);
  }
  assert.match(corpo, /el\('span', 'tab__comando-testo', etichetta\)/, 'ogni comando porta la sua etichetta scritta');
  assert.match(corpo, /setAttribute\('aria-expanded', String\(si\)\)/);
  assert.match(corpo, /setAttribute\('aria-controls', altri\.id\)/);
  assert.match(corpo, /e\.key !== 'Escape'/, 'Esc richiude');
});

// --- T11 ---------------------------------------------------------------------

test('T11 vista dall\'alto: il lato nord e i due angoli lontani si leggono dritti', () => {
  assert.match(blocchi('.tab[data-vista="alto"] .lato-nord').join(' '), /--verso: 0deg;/, 'il lato nord non è più capovolto');
  assert.match(blocchi('.tab[data-vista="alto"] .lato-nord .casella__faccia').join(' '), /flex-direction: column-reverse;/,
    'la fascia colore resta verso il centro');
  const linguetta = blocchi('.tab[data-vista="alto"] .lato-nord .casella__proprietario').join(' ');
  assert.match(linguetta, /top: 0;/);
  assert.match(linguetta, /bottom: auto;/);
  assert.match(blocchi('.tab[data-vista="alto"] .angolo--parcheggio .casella__testo').join(' '), /rotate\(-45deg\)/);
  assert.match(blocchi('.tab[data-vista="alto"] .angolo--vaiInPrigione .casella__testo').join(' '), /rotate\(45deg\)/);
  // In vista inclinata resta tutto com'era.
  assert.match(blocchi('.lato-nord').join(' '), /--verso: 180deg;/);
  assert.match(blocchi('.angolo--parcheggio .casella__testo').join(' '), /rotate\(135deg\)/);
  // Le frecce della tastiera seguono quello che si vede: dall'alto il tabellone è dritto.
  assert.match(corpoDi('tastiera'), /giroVisto = ist\.camera\.vista === 'alto' \? 0 : ist\.camera\.giro/);
});

// --- T12 ---------------------------------------------------------------------

test('T12 vista di partenza: dall\'alto sugli schermi larghi, ma chi ha già scelto tiene la sua', { skip: SALTA }, async () => {
  const t = await modulo();
  assert.equal(t.vistaIniziale(null, true), 'alto', 'schermo largo, nessuna preferenza');
  assert.equal(t.vistaIniziale(null, false), '3d', 'telefono, nessuna preferenza');
  assert.equal(t.vistaIniziale({ vista: '3d', zoom: null, segui: true }, true), '3d', 'chi aveva la vista inclinata la tiene');
  assert.equal(t.vistaIniziale({ vista: 'alto' }, false), 'alto', 'chi aveva scelto dall\'alto la tiene anche sul telefono');
  assert.equal(t.vistaIniziale({ zoom: true }, true), 'alto', 'una preferenza senza vista non è una scelta');
  assert.equal(t.vistaIniziale('rotta', false), '3d');
  assert.match(corpoDi('leggiCamera'), /base\.vista = vistaIniziale\(salvata, schermoLargo\(\)\)/);
  assert.match(corpoDi('schermoLargo'), /\(min-width: 64rem\)/);
});

// --- T13 ---------------------------------------------------------------------

test('T13 riga della fase: in vista inclinata sta più lontana dai dadi', () => {
  const regola = blocchi('.tab:not([data-vista="alto"]) .tab-turno').join(' ');
  const m = /margin-bottom: calc\(var\(--u\) \* ([\d.]+)\);/.exec(regola);
  assert.ok(m, 'c\'è il distacco in più fra il turno e i dadi');
  // I dadi (0,78 unità, inclinazione 54°) coprono circa 1,15 unità di piano dietro di sé, più 0,3 quando "respirano".
  const distacco = 0.9 + Number(m[1]);
  assert.ok(distacco >= 1.45, `distacco totale di almeno 1,45 unità (ora ${distacco})`);
});

// --- T14 ---------------------------------------------------------------------

test('T14 nomi delle caselle: a capo solo fra le parole, il corpo si stringe dove serve', { skip: SALTA }, async () => {
  const t = await modulo();
  const nome = blocchi('.casella__nome').join(' ');
  assert.doesNotMatch(nome, /hyphens: auto/, 'niente sillabazione automatica');
  assert.doesNotMatch(nome, /overflow-wrap: anywhere/);
  assert.match(nome, /hyphens: manual;/);
  assert.match(nome, /font-size: min\(calc\(var\(--u\) \* 0\.165\), calc\(var\(--u\) \* 1\.485 \/ var\(--lettere, 9\)\)\);/);
  assert.equal(Math.round(0.165 * 9 * 1000) / 1000, 1.485, 'la costante del CSS è corpo × lettere per riga');
  assert.match(blocchi('.tab--piccolo .casella__nome').join(' '), /min\(calc\(var\(--u\) \* 0\.2\), calc\(var\(--u\) \* 1\.485 \/ var\(--lettere-breve, 7\)\)\)/);
  assert.match(corpoDi('creaCasella'), /setProperty\('--lettere', String\(Math\.max\(1, lettereNome\(c\.nome\)\)\)\)/);

  // I nomi segnalati: "Giulio Cesare" e "Acqua Potabile" ci stanno a corpo pieno, "patrimoniale" si stringe.
  assert.equal(t.corpoNome('Piazza Giulio Cesare'), 0.165);
  assert.equal(t.corpoNome('Società Acqua Potabile'), 0.165);
  assert.ok(t.corpoNome('Tassa patrimoniale') < 0.15, 'PATRIMONIALE non sta su una riga a corpo pieno');
  assert.ok(t.lettereNome('Imprevisti') < t.lettereNome('Monterosa'), 'le I contano meno delle altre lettere');
  // Per ogni casella vera la parola più larga sta nella riga (9 lettere medie a corpo pieno).
  for (const c of TAB.CASELLE) {
    const larghezza = t.lettereNome(c.nome) * t.corpoNome(c.nome);
    assert.ok(larghezza <= 0.165 * 9 + 1e-9, `${c.nome}: la parola più larga sta su una riga`);
    assert.ok(t.corpoNome(c.nome) >= 0.165 * 0.75, `${c.nome}: il corpo non scende sotto i tre quarti`);
  }
});

// --- T15 ---------------------------------------------------------------------

test('T15 caratteri: ripieghi stretti per Android e Windows prima dei generici', () => {
  const m = /--tab-font-nome: ([^;]+);/.exec(REGOLE);
  assert.ok(m, 'c\'è la pila dei caratteri dei nomi');
  const pila = m[1].split(',').map((s) => s.trim().replace(/"/g, ''));
  const posto = (nome) => pila.indexOf(nome);
  for (const nome of ['Roboto Condensed', 'sans-serif-condensed', 'Bahnschrift']) {
    assert.ok(posto(nome) >= 0, `${nome} è nella pila`);
    assert.ok(posto(nome) < posto('Arial') && posto(nome) < posto('sans-serif'), `${nome} viene prima dei generici`);
  }
  assert.equal(pila[0], 'Avenir Next Condensed', 'su Apple non cambia nulla');
  assert.match(blocchi('.casella__faccia').join(' '), /font-stretch: condensed;/, 'Bahnschrift si stringe con font-stretch');
  // I titoli (Futura) non devono stringersi di riflesso.
  for (const sel of ['.glifo', '.casella__proprietario', '.angolo__titolo']) {
    assert.match(blocchi(sel).join(' '), /font-stretch: normal;/, `${sel} resta a larghezza normale`);
  }
});

// --- T16 ---------------------------------------------------------------------

test('T16 riscontri: la carta esce, il timbro dell\'ipoteca batte e sfuma, la pedina di chi fallisce esce di scena', () => {
  // Carta pescata.
  assert.equal(fotogrammi('carta-via'), 1);
  assert.match(blocchi('.tab-carta.in-uscita').join(' '), /animation: carta-via 200ms/);
  const nascondi = corpoDi('nascondiCarta');
  assert.match(nascondi, /if \(animata && animazioniAttive\(ist\)\)/, 'col movimento ridotto la carta sparisce e basta');
  assert.match(nascondi, /classList\.add\('in-uscita'\)[\s\S]*setTimeout\(\(\) => \{\s*carta\.hidden = true;/);
  const carta = corpoDi('aggiornaCarta');
  assert.match(carta, /ist\.cartaRiposta = chiave;\s*nascondiCarta\(ist, true\);/, 'messa via con un clic o a tempo: con l\'uscita');
  assert.doesNotMatch(carta, /carta\.hidden = true/, 'la carta non viene più nascosta di colpo');

  // Ipoteca.
  assert.equal(fotogrammi('timbro-batte'), 1);
  assert.equal(fotogrammi('timbro-via'), 1);
  assert.match(blocchi('.casella.timbro-entra .casella__timbro').join(' '), /animation: timbro-batte/);
  assert.match(blocchi('.casella.timbro-esce .casella__timbro').join(' '), /animation: timbro-via 200ms/);
  assert.match(blocchi('.casella__faccia::before').join(' '), /transition: opacity 240ms;/, 'il tratteggio compare in dissolvenza');
  assert.match(blocchi('.casella.ipotecata .casella__faccia::before').join(' '), /opacity: 1;/);
  assert.match(blocchi('.casella__banda').join(' '), /transition: filter 240ms;/);
  const ipoteca = corpoDi('cambiaIpoteca');
  assert.match(ipoteca, /const anima = Boolean\(ist\.prec\) && animazioniAttive\(ist\);/, 'mai al primo disegno né col movimento ridotto');
  assert.match(ipoteca, /classList\.add\('timbro-esce'\)[\s\S]*timbro\.hidden = true;[\s\S]*USCITA_TIMBRO/);

  // Bancarotta.
  assert.equal(fotogrammi('pedina-esce'), 1);
  assert.match(blocchi('.pedina.esce .pedina__figura').join(' '), /animation: pedina-esce 420ms/);
  const pedine = corpoDi('aggiornaPedine');
  assert.match(pedine, /if \(anima\) \{[\s\S]*?classList\.add\('esce'\);\s*setTimeout\(\(\) => pedina\.remove\(\), USCITA_PEDINA\);\s*\} else \{\s*pedina\.remove\(\);/);
  assert.match(JS, /const USCITA_PEDINA = 420;/);
  assert.match(JS, /const USCITA_CARTA = 200;/);
  assert.match(JS, /const USCITA_TIMBRO = 200;/);
});

// --- T17 ---------------------------------------------------------------------

test('T17 pulizia: i fotogrammi doppi sono definiti una volta sola (quella che valeva), rimbalzi attenuati sul testo', () => {
  for (const nome of ['dado-lancio', 'pedina-salto', 'carta-pescata']) {
    assert.equal(fotogrammi(nome), 1, `${nome} è definito una volta sola`);
  }
  // È rimasta la definizione che vinceva (la seconda), non quella morta.
  assert.match(REGOLE, /@keyframes dado-lancio \{\s*0%\s*\{ translate: calc\(var\(--u\) \* -3\.2\) calc\(var\(--u\) \* 2\.6\) calc\(var\(--u\) \* 2\.2\); \}/);
  assert.match(REGOLE, /@keyframes pedina-salto \{\s*0%\s*\{ transform: scale\(1\.08, 0\.9\); \}/);
  assert.match(REGOLE, /@keyframes carta-pescata \{\s*0%\s*\{ opacity: 0; transform: translateZ\(0\) rotateX\(0deg\) rotateY\(180deg\) scale\(0\.35\); \}/);
  // Nessun'altra sequenza è definita due volte.
  const nomi = [...REGOLE.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
  assert.deepEqual(nomi.filter((n, k) => nomi.indexOf(n) !== k), [], 'nessun @keyframes doppio');
  // Le regole che li usano ci sono ancora.
  assert.match(blocchi('.tab-dadi.in-lancio .dado').join(' '), /animation: dado-lancio/);
  assert.match(blocchi('.pedina__corpo.salto .pedina__figura').join(' '), /animation: pedina-salto/);
  assert.match(blocchi('.tab-carta.pescata').join(' '), /animation: carta-pescata/);

  // Totale dei dadi e nome del turno sono testo: il rimbalzo c'è, ma lieve.
  for (const [sel, nome] of [['.tab-dadi__totale', 'totale-entra'], ['.tab-turno.cambio', 'turno-cambia']]) {
    const m = new RegExp(`animation: ${nome} \\d+ms cubic-bezier\\(([\\d.]+), ([\\d.]+), ([\\d.]+), ([\\d.]+)\\)`).exec(blocchi(sel).join(' '));
    assert.ok(m, `${sel} ha la sua curva`);
    assert.ok(Number(m[2]) > 1 && Number(m[2]) <= 1.25, `${sel}: rimbalzo attenuato (${m[2]}, era 1.5 o più)`);
  }
});

// --- T18: la carta si legge prima che la pedina riparte ----------------------------

test('T18 carta che sposta la pedina: prima si gira la carta, dopo qualche secondo la pedina va alla casella', { skip: SALTA }, async () => {
  const t = await modulo();
  const H = require('./aiuti');
  const CARTE = require('../server/gioco/carte');
  const { A } = H.ID;
  const libero = { inPrigione: false };
  const g = { id: A, inPrigione: false };
  const inCima = (stato, mazzo, tipo) => {
    const carta = CARTE[mazzo === 'imprevisti' ? 'IMPREVISTI' : 'PROBABILITA'].find((c) => c.effetto.tipo === tipo);
    return H.modifica(stato, (x) => { x.mazzi[mazzo] = [carta.id, ...x.mazzi[mazzo].filter((id) => id !== carta.id)]; });
  };

  // Lancio 3+2 da 2 su Imprevisti (7) con in cima una carta "Andate fino a…": due tratti.
  const r = H.arrivaSu(inCima(H.nuovaPartita(2), 'imprevisti', 'vaiA'), A, 7, 3, 2);
  const arrivo = r.stato.giocatori.find((x) => x.id === A).posizione;
  assert.notEqual(arrivo, 7, 'la carta ha spostato la pedina');
  const tratti = t.trattiPercorso(2, arrivo, libero, g, r.stato.log);
  assert.equal(tratti.length, 2);
  assert.deepEqual(tratti[0], { passi: [3, 4, 5, 6, 7], carta: false }, 'il lancio porta fin sulla casella della carta');
  assert.equal(tratti[1].carta, true, 'il secondo tratto lo vuole la carta');
  assert.equal(tratti[1].passi.at(-1), arrivo);

  // Gli orari: la carta si gira all'arrivo sulla sua casella, la pedina riparte dopo la pausa.
  const tempi = t.tempiPercorso(tratti, { ritardo: 700 });
  const arrivoSullaCarta = 700 + tratti[0].passi.length * tempi.passi[0];
  assert.deepEqual(tempi.carte, [arrivoSullaCarta]);
  assert.equal(tempi.inizio[1], arrivoSullaCarta + tempi.pausa, 'la pedina resta ferma per tutta la pausa');
  assert.ok(tempi.pausa >= 2500 && tempi.pausa <= 4000, 'qualche secondo per leggere la carta');
  assert.ok(tempi.fine > tempi.inizio[1] + tratti[1].passi.length * tempi.passi[1], 'finestre e importi aspettano la fine di tutto');
  // Ogni tratto ha il suo ritmo: il giro lungo della carta non accelera i passi del lancio.
  assert.equal(tempi.passi[0], t.tempiPercorso([tratti[0]]).passi[0]);
  // Con "Animazioni veloci" la pausa si accorcia, ma resta il tempo di leggere.
  assert.ok(t.pausaCarta(true) < t.pausaCarta(false) && t.pausaCarta(true) >= 1500);

  // Un lancio senza carta: un tratto solo, nessuna pausa, come prima.
  const semplice = t.trattiPercorso(3, 8, libero, g, [{ tipo: 'movimento', giocatoreId: A, dati: { da: 3, a: 8, passi: 5, causa: 'dadi' } }]);
  assert.deepEqual(semplice, [{ passi: [4, 5, 6, 7, 8], carta: false }]);
  assert.deepEqual(t.tempiPercorso(semplice, { ritardo: 700 }).carte, []);

  // "Andate in prigione" pescata da una carta: si arriva sulla casella, si legge, poi il salto.
  const p = H.arrivaSu(inCima(H.nuovaPartita(2), 'imprevisti', 'vaiInPrigione'), A, 7, 3, 2);
  const inCella = p.stato.giocatori.find((x) => x.id === A);
  assert.equal(inCella.inPrigione, true);
  assert.deepEqual(t.trattiPercorso(2, 10, libero, inCella, p.stato.log),
    [{ passi: [3, 4, 5, 6, 7], carta: false }, { passi: [10], carta: true }]);
  // In prigione per la casella o per tre doppi: un salto solo, senza pausa.
  assert.deepEqual(t.trattiPercorso(25, 10, libero, { id: A, inPrigione: true }, []), [{ passi: [10], carta: false }]);

  // "Tre passi indietro" da 36 porta su Probabilità (33), che può spostare ancora: due pause.
  const mov = (da, a, passi, causa) => ({ tipo: 'movimento', giocatoreId: A, dati: { da, a, passi, causa } });
  const catena = t.trattiPercorso(31, 0, libero, g, [mov(31, 36, 5, 'dadi'), mov(36, 33, -3, 'carta'), mov(33, 0, 7, 'carta')]);
  assert.deepEqual(catena.map((x) => x.carta), [false, true, true]);
  assert.equal(t.tempiPercorso(catena).carte.length, 2);

  // La carta si gira all'orario dato dal percorso, non alla fine del movimento.
  const carta = corpoDi('aggiornaCarta');
  assert.match(carta, /ist\.carteAlle/);
  assert.match(corpoDi('aggiornaPedine'), /ist\.carteAlle = tempi\.carte\.map/);
  // Da vicino (telefono) la vista va sulla carta quando si gira: prima restava tagliata sul bordo.
  assert.match(carta, /carta\.hidden = false;\s*centraSuCarta\(ist\);/);
  assert.match(corpoDi('centraSuCarta'), /ist\.camera\.pan = 0;\s*applicaCamera\(ist\);/);
});
