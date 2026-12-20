'use strict';

/**
 * tests/revisione-lobby.test.js
 *
 * Revisione di estetica e usabilità di schermata iniziale, sala d'attesa e
 * barra superiore (voci L1…L11). Due tipi di controlli:
 *
 *   - client/js/lobby.js viene caricato in Node (tests/aiuti-client.js) e
 *     disegnato dentro un DOM finto, scritto qui sotto: basta per vedere quali
 *     nodi crea `render`, in che ordine e con quali testi;
 *   - le regole di client/css/base.css e tema.css vengono lette dal file e
 *     controllate (misure, animazioni, contrasti calcolati sui colori scritti).
 *
 * Quello che questi test non vedono è la resa a schermo (dove cade davvero il
 * pulsante a 375×812, se una riga va a capo): quella va guardata nel browser,
 * e in parte la copre tests/browser.test.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./aiuti-client');

const SALTA = C.disponibile ? false : 'serve Node 22.15 o successivo (module.registerHooks)';
const CLIENT = path.join(__dirname, '..', 'client');

// ---------------------------------------------------------------------------
// Un DOM finto, piccolo: solo quello che usa lobby.js
// ---------------------------------------------------------------------------

const inCamel = (nome) => nome.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class Nodo {
  constructor() { this.parentNode = null; }

  get nextSibling() {
    const fratelli = this.parentNode ? this.parentNode.childNodes : [];
    return fratelli[fratelli.indexOf(this) + 1] || null;
  }

  remove() {
    if (!this.parentNode) return;
    const fratelli = this.parentNode.childNodes;
    fratelli.splice(fratelli.indexOf(this), 1);
    this.parentNode = null;
  }
}

class Testo extends Nodo {
  constructor(testo) { super(); this.data = String(testo); }

  get textContent() { return this.data; }
}

/** Un selettore composto ("button[type="submit"]:checked") diviso nei suoi pezzi. */
function pezziDelSelettore(composto) {
  const pezzi = [];
  const re = /^(?:([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:(checked))/;
  let resto = composto;
  while (resto) {
    const m = re.exec(resto);
    if (!m) throw new Error(`selettore non previsto dal DOM finto: ${composto}`);
    if (m[1]) pezzi.push((e) => e.tagName === m[1].toUpperCase());
    else if (m[2]) pezzi.push((e) => e.id === m[2]);
    else if (m[3]) pezzi.push((e) => e.classList.contains(m[3]));
    else if (m[4]) pezzi.push((e) => (m[5] === undefined ? e.hasAttribute(m[4]) : e.getAttribute(m[4]) === m[5]));
    else pezzi.push((e) => e.checked === true);
    resto = resto.slice(m[0].length);
  }
  return (e) => pezzi.every((p) => p(e));
}

class Elemento extends Nodo {
  constructor(tag, documento) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = documento;
    this.childNodes = [];
    this.attributi = new Map();
    this.dataset = {};
    this.style = {};
    this.ascolti = {};
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.open = false;
    this.offsetWidth = 0;
  }

  setAttribute(nome, valore) {
    const v = String(valore);
    if (nome.startsWith('data-')) { this.dataset[inCamel(nome.slice(5))] = v; return; }
    this.attributi.set(nome, v);
    if (nome === 'value') this.value = v;
    if (nome === 'checked') this.checked = true;
    if (nome === 'disabled') this.disabled = true;
  }

  getAttribute(nome) {
    if (nome.startsWith('data-')) {
      const v = this.dataset[inCamel(nome.slice(5))];
      return v === undefined ? null : v;
    }
    return this.attributi.has(nome) ? this.attributi.get(nome) : null;
  }

  hasAttribute(nome) { return this.getAttribute(nome) !== null; }

  removeAttribute(nome) {
    if (nome.startsWith('data-')) delete this.dataset[inCamel(nome.slice(5))];
    else this.attributi.delete(nome);
  }

  get id() { return this.getAttribute('id') || ''; }

  get name() { return this.getAttribute('name') || ''; }

  get className() { return this.getAttribute('class') || ''; }

  set className(v) { this.attributi.set('class', String(v)); }

  get hidden() { return this.attributi.has('hidden'); }

  set hidden(v) { if (v) this.attributi.set('hidden', ''); else this.attributi.delete('hidden'); }

  get classList() {
    const nodo = this;
    const elenco = () => nodo.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c) => elenco().includes(c),
      add: (...cs) => { nodo.className = [...new Set([...elenco(), ...cs])].join(' '); },
      remove: (...cs) => { nodo.className = elenco().filter((c) => !cs.includes(c)).join(' '); },
      toggle(c, forza) {
        const metti = forza === undefined ? !this.contains(c) : Boolean(forza);
        if (metti) this.add(c); else this.remove(c);
        return metti;
      },
    };
  }

  get children() { return this.childNodes.filter((n) => n instanceof Elemento); }

  get firstChild() { return this.childNodes[0] || null; }

  get firstElementChild() { return this.children[0] || null; }

  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }

  set textContent(v) {
    for (const n of this.childNodes) n.parentNode = null;
    this.childNodes = [];
    if (v !== '' && v !== null && v !== undefined) this.append(new Testo(v));
  }

  append(...nodi) { for (const n of nodi) this.insertBefore(n, null); }

  replaceChildren(...nodi) {
    for (const n of this.childNodes) n.parentNode = null;
    this.childNodes = [];
    this.append(...nodi);
  }

  insertBefore(nodo, riferimento) {
    const n = nodo instanceof Nodo ? nodo : new Testo(nodo);
    n.remove();
    const posto = riferimento ? this.childNodes.indexOf(riferimento) : -1;
    if (posto < 0) this.childNodes.push(n); else this.childNodes.splice(posto, 0, n);
    n.parentNode = this;
    this.ownerDocument.inserimenti.push(n);
    return n;
  }

  contains(nodo) {
    for (let n = nodo; n; n = n.parentNode) if (n === this) return true;
    return false;
  }

  addEventListener(tipo, f) { (this.ascolti[tipo] ||= []).push(f); }

  /** Chiama i gestori di `tipo` su questo nodo e sui suoi antenati (come un evento che risale). */
  manda(tipo, evento = {}) {
    const e = { target: this, preventDefault() {}, ...evento };
    for (let n = this; n; n = n.parentNode) for (const f of n.ascolti[tipo] || []) f(e);
  }

  focus() { this.ownerDocument.activeElement = this; }

  select() {}

  matches(selettore) {
    const composti = selettore.trim().split(/\s+/).map(pezziDelSelettore);
    if (!composti.pop()(this)) return false;
    let antenato = this.parentNode;
    while (composti.length) {
      const prova = composti.pop();
      while (antenato && !prova(antenato)) antenato = antenato.parentNode;
      if (!antenato) return false;
      antenato = antenato.parentNode;
    }
    return true;
  }

  closest(selettore) {
    for (let n = this; n; n = n.parentNode) if (n instanceof Elemento && n.matches(selettore)) return n;
    return null;
  }

  querySelectorAll(selettore) {
    const trovati = [];
    const visita = (n) => {
      for (const f of n.children) {
        if (f.matches(selettore)) trovati.push(f);
        visita(f);
      }
    };
    visita(this);
    return trovati;
  }

  querySelector(selettore) { return this.querySelectorAll(selettore)[0] || null; }
}

/** Installa il DOM finto nei globali che lobby.js usa (document, Node). */
function installaDom() {
  const documento = {
    inserimenti: [],
    activeElement: null,
    createElement: (tag) => new Elemento(tag, documento),
    createTextNode: (testo) => new Testo(testo),
    contains: (n) => documento.body.contains(n),
  };
  documento.body = new Elemento('body', documento);
  documento.activeElement = documento.body;
  globalThis.document = documento;
  globalThis.Node = Nodo;
  return documento;
}

// ---------------------------------------------------------------------------
// Aiuti: stati di prova e lettura delle regole CSS
// ---------------------------------------------------------------------------

const CODICE = 'K7PQ2M';
const NOMI = ['Pier', 'Bruno', 'Carla', 'Dario', 'Elena', 'Fabio'];
const TINTE = ['#d62828', '#1d4ed8', '#1e8e3e', '#f28c28', '#7c3aed', '#0891b2'];

/** Stato della schermata d'ingresso, con o senza codice arrivato dal link. */
function statoIngresso(codiceUrl = '') {
  return { partita: null, io: null, lobby: { codiceUrl, inAttesa: false, ripresa: false }, preferenze: {}, errore: null, connessione: 'connesso' };
}

/** Stato della sala d'attesa con `quanti` giocatori; il primo guida la stanza. */
function statoSala(quanti, io = 'g1', opzioni = {}) {
  const giocatori = NOMI.slice(0, quanti).map((nome, i) => ({
    id: `g${i + 1}`, nome, colore: TINTE[i], connesso: !(opzioni.disconnessi || []).includes(`g${i + 1}`),
  }));
  return {
    partita: { fase: 'lobby', codice: CODICE, hostId: 'g1', adminId: null, giocatori, regole: {}, regoleImpostate: false },
    io: { giocatoreId: io, codice: CODICE },
    lobby: { codiceUrl: '', inAttesa: false, ripresa: false, link: opzioni.link || `https://gioco.example/?stanza=${CODICE}` },
    preferenze: {},
    errore: null,
    connessione: 'connesso',
  };
}

/** Disegna la lobby in una radice nuova e ritorna radice, azioni emesse e documento. */
async function monta(stato) {
  const documento = installaDom();
  const lobby = await C.carica('lobby.js');
  const radice = documento.createElement('section');
  radice.setAttribute('id', 'lobby');
  documento.body.append(radice);
  const azioni = [];
  const dispatch = (a) => azioni.push(a);
  lobby.render(radice, stato, dispatch);
  return { lobby, radice, azioni, documento, ridisegna: (s) => lobby.render(radice, s, dispatch) };
}

/** Un foglio di stile senza commenti. */
function leggiCss(nome) {
  return fs.readFileSync(path.join(CLIENT, 'css', nome), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

function dichiarazioni(corpo) {
  const o = {};
  for (const pezzo of corpo.split(';')) {
    const k = pezzo.indexOf(':');
    if (k < 0) continue;
    o[pezzo.slice(0, k).trim()] = pezzo.slice(k + 1).replace(/\s+/g, ' ').trim();
  }
  return o;
}

/** Regole ({ selettori, dichiarazioni, media }) e @keyframes di un foglio, anche dentro @media. */
function analizza(css, media = '') {
  const regole = [];
  const fotogrammi = {};
  let i = 0;
  while (i < css.length) {
    const aperta = css.indexOf('{', i);
    if (aperta < 0) break;
    const preludio = css.slice(i, aperta).trim();
    let profondita = 1;
    let j = aperta + 1;
    while (j < css.length && profondita) {
      if (css[j] === '{') profondita += 1;
      else if (css[j] === '}') profondita -= 1;
      j += 1;
    }
    const corpo = css.slice(aperta + 1, j - 1);
    if (preludio.startsWith('@media')) {
      const dentro = analizza(corpo, preludio.slice('@media'.length).trim());
      regole.push(...dentro.regole);
      Object.assign(fotogrammi, dentro.fotogrammi);
    } else if (preludio.startsWith('@keyframes')) {
      fotogrammi[preludio.slice('@keyframes'.length).trim()] = analizza(corpo).regole;
    } else if (!preludio.startsWith('@')) {
      regole.push({ selettori: preludio.split(',').map((s) => s.replace(/\s+/g, ' ').trim()), dichiarazioni: dichiarazioni(corpo), media });
    }
    i = j;
  }
  return { regole, fotogrammi };
}

const BASE = analizza(leggiCss('base.css'));
const TEMA = analizza(leggiCss('tema.css'));
const RADICE = BASE.regole.find((r) => r.selettori.includes(':root') && !r.media).dichiarazioni;

/** Le regole con quel selettore; `media` (facoltativo) è un pezzo della condizione @media. */
function regole(foglio, selettore, media) {
  return foglio.regole.filter((r) => r.selettori.includes(selettore)
    && (media === undefined ? true : media === '' ? r.media === '' : r.media.includes(media)));
}

/** La dichiarazione che vince tra le regole con quel selettore (l'ultima scritta). */
function valore(foglio, selettore, proprieta, media) {
  const trovate = regole(foglio, selettore, media).filter((r) => proprieta in r.dichiarazioni);
  return trovate.length ? trovate[trovate.length - 1].dichiarazioni[proprieta] : undefined;
}

/** Sostituisce i var(--x) con i valori di :root (base.css). */
function risolvi(testo) {
  return String(testo).replace(/var\((--[\w-]+)\)/g, (_, nome) => risolvi(RADICE[nome]));
}

/** Un valore in rem ("20rem", "var(--spazio-2)") come numero. */
function inRem(testo) {
  const m = /^(-?[\d.]+)rem$/.exec(risolvi(testo).trim());
  assert.ok(m, `mi aspettavo una misura in rem, trovo ${JSON.stringify(testo)}`);
  return Number(m[1]);
}

/** Le proprietà animate da un @keyframes. */
function proprietaAnimate(foglio, nome) {
  assert.ok(foglio.fotogrammi[nome], `manca @keyframes ${nome}`);
  return [...new Set(foglio.fotogrammi[nome].flatMap((r) => Object.keys(r.dichiarazioni)))].sort();
}

/** Durata in millisecondi scritta in una dichiarazione `animation`. */
function durataAnimazione(testo) {
  const m = /(?:^|\s)([\d.]+)(ms|s)(?:\s|$)/.exec(risolvi(testo));
  assert.ok(m, `non trovo la durata in ${JSON.stringify(testo)}`);
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1);
}

// Colori e contrasto (WCAG 2): [r, g, b] con l'alfa a parte.
function colore(testo) {
  const t = risolvi(testo).trim();
  let m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m) return { rgb: [0, 2, 4].map((k) => parseInt(m[1].slice(k, k + 2), 16)), alfa: 1 };
  m = /^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/.exec(t);
  assert.ok(m, `colore che non so leggere: ${JSON.stringify(testo)}`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alfa: m[4] === undefined ? 1 : Number(m[4]) };
}
const sopra = (c, sfondo) => c.rgb.map((v, k) => v * c.alfa + sfondo[k] * (1 - c.alfa));
function luminanza(rgb) {
  const [r, g, b] = rgb.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrasto(a, b) {
  const [chiaro, scuro] = [luminanza(a), luminanza(b)].sort((x, y) => y - x);
  return (chiaro + 0.05) / (scuro + 0.05);
}

// ---------------------------------------------------------------------------
// L1 · Nome e azione principale nella prima schermata
// ---------------------------------------------------------------------------

test('L1: con un link d\'invito la prima scheda è nome + «Entra nella stanza», colore e «Nuova partita» sotto', { skip: SALTA }, async () => {
  const { radice, azioni } = await monta(statoIngresso(CODICE));
  const schede = radice.querySelectorAll('form .scheda');
  const prima = schede[0];
  assert.ok(prima.classList.contains('lobby__riquadro--principale'), 'la prima scheda del modulo è quella principale');
  assert.ok(prima.querySelector('#lobby-nome'), 'il nome è nella prima scheda');
  const entra = prima.querySelector('button[data-azione="entra"]');
  assert.ok(entra, 'il pulsante «Entra nella stanza» è nella prima scheda');
  assert.equal(entra.textContent, 'Entra nella stanza');
  assert.ok(entra.classList.contains('pulsante--primario'), '«Entra nella stanza» è il pulsante principale');
  assert.equal(prima.querySelector('button[data-azione="crea"]'), null, '«Crea una stanza» non è nella prima scheda');
  assert.equal(prima.querySelector('#lobby-colore'), null, 'il colore non è nella prima scheda');

  // Il codice è già noto: il campo c'è (precompilato) ma ripiegato sotto il pulsante.
  const codice = radice.querySelector('#lobby-codice');
  assert.equal(codice.value, CODICE);
  assert.equal(codice.closest('details').open, false, 'il campo del codice sta in un riquadro ripiegato');
  assert.ok(prima.contains(codice));

  // Sotto: colore, poi «Nuova partita» con «Crea una stanza» come azione secondaria.
  assert.ok(schede[1].querySelector('#lobby-colore'), 'la seconda scheda è il colore della pedina');
  assert.equal(schede[2].querySelector('h2').textContent, 'Nuova partita');
  assert.ok(schede[2].querySelector('button[data-azione="crea"]').classList.contains('pulsante--secondario'));
  assert.match(radice.querySelector('.lobby__sottotitolo').textContent, new RegExp(`invitato nella stanza ${CODICE}`));

  // Invio dentro il nome: si entra nella stanza del link.
  radice.querySelector('#lobby-nome').value = 'Bruno';
  radice.querySelector('form').manda('submit', { submitter: null });
  assert.deepEqual(azioni.pop(), { tipo: 'entraStanza', codice: CODICE, nome: 'Bruno', colore: null });
});

test('L1: un errore sul codice apre «Hai un altro codice?» e porta lì il focus', { skip: SALTA }, async () => {
  const { radice, documento, ridisegna } = await monta(statoIngresso(CODICE));
  ridisegna({ ...statoIngresso(CODICE), errore: { codice: 'STANZA_INESISTENTE', messaggio: 'x' } });
  const codice = radice.querySelector('#lobby-codice');
  assert.equal(codice.closest('details').open, true);
  assert.equal(documento.activeElement, codice);
  assert.equal(codice.getAttribute('aria-invalid'), 'true');
  assert.match(radice.querySelector('#lobby-errore').textContent, /Non esiste una stanza/);
});

test('L1: senza invito la prima scheda è nome + «Crea una stanza»; Invio nel codice entra', { skip: SALTA }, async () => {
  const { radice, azioni } = await monta(statoIngresso(''));
  const schede = radice.querySelectorAll('form .scheda');
  const prima = schede[0];
  assert.ok(prima.querySelector('#lobby-nome'));
  const crea = prima.querySelector('button[data-azione="crea"]');
  assert.ok(crea && crea.classList.contains('pulsante--primario'), '«Crea una stanza» è il pulsante principale, nella prima scheda');
  assert.equal(prima.querySelector('#lobby-codice'), null, 'senza invito il codice sta nella scheda «Hai un codice?»');
  assert.equal(schede[2].querySelector('h2').textContent, 'Hai un codice?');
  assert.ok(schede[2].querySelector('button[data-azione="entra"]').classList.contains('pulsante--secondario'));

  radice.querySelector('#lobby-nome').value = 'Anna';
  radice.querySelector('form').manda('submit', { submitter: null });
  assert.deepEqual(azioni.pop(), { tipo: 'creaStanza', nome: 'Anna', colore: null }, 'Invio nel nome crea la stanza');

  // Invio dentro il codice vuol dire "entra", anche se il pulsante principale è "crea".
  const codice = radice.querySelector('#lobby-codice');
  codice.value = 'abc123';
  let fermato = false;
  codice.manda('keydown', { key: 'Enter', preventDefault() { fermato = true; } });
  assert.equal(fermato, true, 'l\'Invio nel codice non fa partire l\'azione principale del modulo');
  assert.deepEqual(azioni.pop(), { tipo: 'entraStanza', codice: 'ABC123', nome: 'Anna', colore: null });
});

test('L1: intestazione compatta (dadi piccoli, più piccoli sul telefono, margini bassi)', () => {
  // Prima: dadi con --u 4.25rem in un riquadro alto 7rem, margini da 2rem sopra e sotto.
  const u = inRem(valore(TEMA, '.eroe-dadi', '--u', ''));
  const uTelefono = inRem(valore(TEMA, '.eroe-dadi', '--u', 'max-width: 40rem'));
  assert.ok(u <= 3.5, `dadi sul computer: --u ${u}rem`);
  assert.ok(uTelefono <= 3 && uTelefono < u, `dadi sul telefono: --u ${uTelefono}rem`);
  // Il riquadro dei dadi segue --u: niente altezze fisse che restano grandi.
  for (const p of ['height', 'gap', 'padding', 'perspective']) {
    assert.match(valore(TEMA, '.eroe-dadi', p, ''), /var\(--u\)/, `.eroe-dadi ${p} è un multiplo di --u`);
  }
  assert.ok(u * Number(/var\(--u\) \* ([\d.]+)/.exec(valore(TEMA, '.eroe-dadi', 'height', ''))[1]) <= 5.5, 'riquadro dei dadi alto al massimo 5,5rem');

  // Margini dell'intestazione: tema.css non li rialza più, base.css li tiene bassi.
  assert.equal(valore(TEMA, '.lobby__intestazione', 'padding'), undefined, 'tema.css non ridefinisce i margini dell\'intestazione');
  const margini = (media) => {
    const [su, , giu] = valore(BASE, '.lobby__intestazione', 'padding', media).split(' ');
    return [inRem(su), inRem(giu)];
  };
  const [sopraTel, sottoTel] = margini('');
  assert.ok(sopraTel <= 0.5 && sottoTel <= 1, `telefono: ${sopraTel}rem sopra, ${sottoTel}rem sotto`);
  const [sopraPc, sottoPc] = margini('min-width: 40rem');
  assert.ok(sopraPc <= 1 && sottoPc <= 1.5, `computer: ${sopraPc}rem sopra, ${sottoPc}rem sotto`);
  assert.ok(inRem(valore(TEMA, '.eroe', 'margin-bottom')) <= 0.5);
  assert.ok(inRem(valore(TEMA, '.lobby__intestazione::after', 'margin').split(' ')[0]) <= 1, 'la striscia dei colori sta vicina al sottotitolo');

  // Titolo: al massimo 3rem (prima arrivava a 4rem), 2rem sul telefono.
  const m = /^clamp\(([\d.]+)rem, .+, ([\d.]+)rem\)$/.exec(valore(BASE, '.lobby__titolo', 'font-size', ''));
  assert.ok(m && Number(m[1]) <= 2 && Number(m[2]) <= 3, 'titolo tra 2rem e 3rem');
});

// ---------------------------------------------------------------------------
// L2 · Campo del nome e scheda a misura
// ---------------------------------------------------------------------------

test('L2: il campo del nome è largo al massimo circa 20rem e la scheda è stretta', { skip: SALTA }, async () => {
  const { radice } = await monta(statoIngresso(''));
  assert.ok(radice.querySelector('#lobby-nome').classList.contains('campo__input--nome'));
  const larghezza = inRem(valore(BASE, '.campo__input--nome', 'max-width'));
  assert.ok(larghezza >= 18 && larghezza <= 22, `campo del nome: ${larghezza}rem`);
  assert.ok(inRem(valore(BASE, '.campo__input--codice', 'max-width')) <= 14, 'il codice (6 caratteri) ha un campo corto');
  const scheda = inRem(valore(BASE, '.lobby__riquadro--principale', 'max-width'));
  assert.ok(scheda >= larghezza && scheda <= 26, `scheda principale: ${scheda}rem`);
  assert.ok(inRem(valore(BASE, '#lobby', 'max-width')) <= 48, 'la lobby non è più larga 60rem');
  // Sul telefono il campo riempie comunque la scheda.
  assert.equal(valore(BASE, '.campo__input', 'width'), '100%');
});

// ---------------------------------------------------------------------------
// L3 · Sala d'attesa: stato in chiaro in cima, invito compatto per chi non invita
// ---------------------------------------------------------------------------

test('L3: statoSala dice in chiaro chi si aspetta', { skip: SALTA }, async () => {
  const { statoSala: stato } = await C.carica('lobby.js');
  const p = (quanti, opzioni) => statoSala(quanti, 'g1', opzioni).partita;

  // Invitato.
  let s = stato(p(3), 'g2');
  assert.equal(s.testo, 'Aspettiamo altri giocatori: 3 di 6');
  assert.match(s.dettaglio, /quando Pier la avvia/);
  assert.deepEqual([s.guido, s.piena, s.compatta], [false, false, true]);
  s = stato(p(6), 'g2');
  assert.equal(s.testo, 'Ci siamo tutti: aspettiamo Pier');
  assert.deepEqual([s.guido, s.piena, s.compatta], [false, true, true]);

  // Chi guida la stanza.
  s = stato(p(1), 'g1');
  assert.match(s.testo, /Servono almeno 2 giocatori/);
  assert.match(s.dettaglio, /Manda il link/);
  assert.deepEqual([s.guido, s.compatta], [true, false]);
  s = stato(p(3), 'g1');
  assert.equal(s.testo, 'Siete in 3: puoi avviare la partita');
  assert.match(s.dettaglio, /Scegli le regole e avvia/);
  assert.equal(s.compatta, false, 'chi guida una stanza non piena deve ancora poter invitare');
  s = stato(p(6), 'g1');
  assert.equal(s.testo, 'Ci siamo tutti: tocca a te avviare');
  assert.equal(s.compatta, true, 'a stanza piena non c\'è più nessuno da invitare');

  // L'admin guida la stanza anche se non l'ha creata; senza chi la guida il testo resta sensato.
  assert.equal(stato({ ...p(3), adminId: 'g3' }, 'g3').guido, true);
  assert.equal(stato({ ...p(6), hostId: 'nessuno' }, 'g2').testo, 'Ci siamo tutti: aspettiamo chi guida la stanza');
  // Stanza piena ma con gli altri scollegati: non si può avviare, e non c'è da invitare.
  s = stato(p(6, { disconnessi: ['g2', 'g3', 'g4', 'g5', 'g6'] }), 'g1');
  assert.match(s.testo, /Servono almeno 2 giocatori/);
  assert.match(s.dettaglio, /si ricolleghino/);
});

test('L3: in sala lo stato è la prima cosa, e per un invitato codice e link sono una riga', { skip: SALTA }, async () => {
  const { radice, ridisegna } = await monta(statoSala(3, 'g2'));
  const intestazione = radice.firstElementChild;
  assert.ok(intestazione.classList.contains('lobby__intestazione'));
  const stato = intestazione.querySelector('#sala-stato');
  assert.equal(stato.textContent, 'Aspettiamo altri giocatori: 3 di 6');
  assert.equal(stato.getAttribute('role'), 'status');
  assert.equal(radice.querySelector('#sala-stato-dettaglio').textContent, 'La partita comincia quando Pier la avvia.');
  assert.equal(radice.querySelector('[data-titolo-vista]').textContent, 'Sala d\'attesa', 'il titolo della vista resta (riceve il focus)');

  const invito = radice.querySelector('#sala-invito');
  assert.ok(invito.classList.contains('sala__codice--compatta'), 'invitato: riga compatta');
  assert.equal(radice.querySelector('#sala-codice').textContent, CODICE, 'il codice resta leggibile');
  assert.equal(radice.querySelector('#sala-codice-titolo').textContent, 'Stanza');
  assert.equal(radice.querySelector('#sala-link').getAttribute('tabindex'), '-1', 'il campo nascosto del link non prende il Tab');
  assert.ok(radice.querySelector('#sala-copia').classList.contains('pulsante--secondario'));
  // Il vecchio stato in fondo («In attesa che…») non c'è più: resta solo, per chi guida, il motivo del pulsante spento.
  assert.equal(radice.querySelector('#sala-suggerimento').hidden, true);
  assert.equal(radice.querySelector('#sala-avvia').hidden, true);

  ridisegna(statoSala(6, 'g2'));
  assert.equal(stato.textContent, 'Ci siamo tutti: aspettiamo Pier');
});

test('L3: chi guida la stanza vede codice e link grandi finché c\'è posto, compatti a stanza piena', { skip: SALTA }, async () => {
  const { radice, ridisegna } = await monta(statoSala(1, 'g1'));
  const invito = radice.querySelector('#sala-invito');
  assert.equal(invito.classList.contains('sala__codice--compatta'), false);
  assert.equal(radice.querySelector('#sala-codice-titolo').textContent, 'Codice della stanza');
  assert.equal(radice.querySelector('#sala-link').getAttribute('tabindex'), null);
  assert.ok(radice.querySelector('#sala-copia').classList.contains('pulsante--primario'));
  assert.match(radice.querySelector('#sala-stato').textContent, /Servono almeno 2 giocatori/);
  assert.equal(radice.querySelector('#sala-avvia').disabled, true);
  assert.match(radice.querySelector('#sala-suggerimento').textContent, /almeno 2 giocatori connessi/);

  ridisegna(statoSala(2, 'g1'));
  assert.equal(radice.querySelector('#sala-stato').textContent, 'Siete in 2: puoi avviare la partita');
  assert.equal(radice.querySelector('#sala-avvia').disabled, false);
  assert.equal(radice.querySelector('#sala-suggerimento').hidden, true);
  assert.equal(invito.classList.contains('sala__codice--compatta'), false);

  ridisegna(statoSala(6, 'g1'));
  assert.equal(radice.querySelector('#sala-stato').textContent, 'Ci siamo tutti: tocca a te avviare');
  assert.ok(invito.classList.contains('sala__codice--compatta'), 'a stanza piena anche chi guida vede la riga compatta');

  // Se uno esce si torna a invitare: il riquadro grande ritorna.
  ridisegna(statoSala(5, 'g1'));
  assert.equal(invito.classList.contains('sala__codice--compatta'), false);
  assert.ok(radice.querySelector('#sala-copia').classList.contains('pulsante--primario'));
});

test('L3: la riga compatta è una riga sola, con il codice piccolo e il link nascosto ma copiabile', () => {
  assert.equal(valore(BASE, '.sala__codice--compatta', 'display', ''), 'flex');
  assert.equal(valore(BASE, '.sala__codice--compatta', 'align-items', ''), 'center');
  // Il codice non è più gigante (testo-xxl) e perde l'ombra da cartellino.
  assert.equal(valore(BASE, '.sala__codice--compatta .sala__codice-valore', 'font-size', ''), 'var(--testo-l)');
  assert.equal(valore(BASE, '.sala__codice-valore', 'font-size', ''), 'var(--testo-xxl)');
  // Il campo del link sparisce alla vista ma resta nella pagina (serve alla copia di riserva).
  const campo = regole(BASE, '.sala__codice--compatta .sala__link .campo__input', '')[0].dichiarazioni;
  assert.equal(campo.width, '1px');
  assert.match(campo.clip, /rect\(0 0 0 0\)/);
  assert.notEqual(campo.display, 'none');
  // Lo stato in cima è la riga grande; «Sala d'attesa» diventa un titoletto.
  assert.equal(valore(BASE, '.sala__stato', 'font-size'), 'var(--testo-xl)');
  assert.equal(valore(BASE, '.lobby__intestazione--sala .lobby__titolo', 'font-size'), 'var(--testo-s)');
  assert.equal(valore(BASE, '.sala__suggerimento', 'font-size'), 'var(--testo-s)');
});

// ---------------------------------------------------------------------------
// L4 · Chi entra in sala non compare di scatto
// ---------------------------------------------------------------------------

test('L4: solo la riga di chi è appena entrato ha l\'animazione d\'ingresso; le altre restano gli stessi nodi', { skip: SALTA }, async () => {
  const { radice, documento, ridisegna } = await monta(statoSala(2, 'g1'));
  const righe = () => radice.querySelectorAll('#sala-giocatori .sala__giocatore');
  const nuove = () => righe().filter((r) => r.classList.contains('sala__giocatore--nuovo')).map((r) => r.querySelector('.sala__nome').textContent);
  assert.equal(righe().length, 2);
  assert.deepEqual(nuove(), [], 'al primo disegno della sala nessuna riga è "nuova" (entra tutta la vista)');
  const [pier, bruno] = righe();
  const liberiPrima = radice.querySelectorAll('#sala-giocatori .sala__posto-libero');
  assert.equal(liberiPrima.length, 4);

  // Entra Carla.
  documento.inserimenti.length = 0;
  ridisegna(statoSala(3, 'g1'));
  assert.deepEqual(nuove(), ['Carla']);
  assert.equal(righe()[0], pier, 'la riga di Pier è lo stesso nodo');
  assert.equal(righe()[1], bruno, 'la riga di Bruno è lo stesso nodo');
  const lista = radice.querySelector('#sala-giocatori');
  const inseritiInLista = documento.inserimenti.filter((n) => n.parentNode === lista);
  assert.deepEqual(inseritiInLista, [righe()[2]], 'nell\'elenco aria-live viene inserita solo la riga di Carla');
  assert.equal(radice.querySelectorAll('#sala-giocatori .sala__posto-libero').length, 3);
  assert.equal(lista.children.length, 6);
  assert.equal(radice.querySelector('#sala-giocatori-titolo').textContent, 'Giocatori (3 di 6)');
  assert.equal(lista.getAttribute('aria-live'), 'polite');

  // Bruno perde la connessione: la sua riga cambia, ma non è un ingresso.
  ridisegna(statoSala(3, 'g1', { disconnessi: ['g2'] }));
  assert.notEqual(righe()[1], bruno);
  assert.ok(righe()[1].classList.contains('sala__giocatore--disconnesso'));
  assert.equal(righe()[1].classList.contains('sala__giocatore--nuovo'), false);

  // Bruno esce: restano Pier e Carla, nell'ordine, con 4 posti liberi.
  const carla = righe()[2];
  const senzaBruno = statoSala(3, 'g1');
  senzaBruno.partita.giocatori.splice(1, 1);
  documento.inserimenti.length = 0;
  ridisegna(senzaBruno);
  assert.deepEqual(righe().map((r) => r.querySelector('.sala__nome').textContent), ['Pier', 'Carla']);
  assert.equal(righe()[0], pier);
  assert.equal(righe()[1], carla);
  assert.deepEqual(documento.inserimenti.filter((n) => n.parentNode === lista).map((n) => n.className), ['sala__posto-libero'],
    'chi resta non viene reinserito (sarebbe annunciato come un ingresso): si aggiunge solo il posto libero');
  assert.deepEqual(lista.children.map((n) => n.classList.contains('sala__posto-libero')), [false, false, true, true, true, true]);
});

test('L4: l\'ingresso della riga anima solo opacità e transform, e si spegne con il movimento ridotto', () => {
  const animazione = valore(BASE, '.sala__giocatore--nuovo', 'animation', '');
  assert.match(animazione, /^sala-entra /);
  const durata = durataAnimazione(animazione);
  assert.ok(durata >= 150 && durata <= 300, `durata ${durata} ms`);
  assert.deepEqual(proprietaAnimate(BASE, 'sala-entra'), ['opacity', 'transform']);
  assert.equal(valore(BASE, '.sala__giocatore--nuovo', 'animation', 'prefers-reduced-motion: reduce'), 'none');
});

// ---------------------------------------------------------------------------
// L5 · Dall'ingresso alla sala d'attesa con una dissolvenza
// ---------------------------------------------------------------------------

test('L5: il cambio di vista mette la dissolvenza d\'ingresso, il primo disegno no', { skip: SALTA }, async () => {
  const { radice, documento, ridisegna } = await monta(statoIngresso(''));
  assert.equal(radice.dataset.vista, 'ingresso');
  assert.equal(radice.classList.contains('lobby--entra'), false, 'la prima schermata compare subito');
  assert.equal(documento.activeElement, documento.body, 'al primo disegno il focus resta sulla pagina');

  ridisegna(statoSala(1, 'g1'));
  assert.equal(radice.dataset.vista, 'sala');
  assert.ok(radice.classList.contains('lobby--entra'), 'il contenuto della sala entra con la dissolvenza');
  assert.equal(documento.activeElement, radice.querySelector('[data-titolo-vista]'), 'il focus va sul titolo della vista nuova');

  // Dalla ripresa di una partita salvata alla schermata d'ingresso: stessa cosa.
  const ripresa = await monta({ ...statoIngresso(''), lobby: { codiceUrl: '', ripresa: true } });
  assert.equal(ripresa.radice.classList.contains('lobby--entra'), false);
  ripresa.ridisegna(statoIngresso(''));
  assert.ok(ripresa.radice.classList.contains('lobby--entra'));
});

test('L5: la dissolvenza dura 150–250 ms e anima solo opacità e transform', () => {
  const animazione = valore(BASE, '.lobby--entra > *', 'animation', '');
  assert.match(animazione, /^lobby-entra /);
  const durata = durataAnimazione(animazione);
  assert.ok(durata >= 150 && durata <= 250, `durata ${durata} ms`);
  assert.deepEqual(proprietaAnimate(BASE, 'lobby-entra'), ['opacity', 'transform']);
  assert.equal(valore(BASE, '.lobby--entra > *', 'animation', 'prefers-reduced-motion: reduce'), 'none');
});

// ---------------------------------------------------------------------------
// L6 · Niente parole da sviluppatore
// ---------------------------------------------------------------------------

test('L6: accanto a chi ha creato la stanza c\'è «guida la stanza», e «host» non compare in nessun testo', { skip: SALTA }, async () => {
  const viste = [
    await monta(statoSala(3, 'g2')),
    await monta(statoSala(3, 'g1')),
    await monta({ ...statoSala(3, 'g2'), partita: { ...statoSala(3, 'g2').partita, hostId: 'nessuno' } }),
    await monta({ ...statoSala(3, 'g2'), partita: { ...statoSala(3, 'g2').partita, hostId: 'nessuno', regoleImpostate: true } }),
  ];
  const { lobby, radice } = viste[0];
  assert.equal(lobby.ETICHETTA_GUIDA, 'guida la stanza');
  const etichetta = radice.querySelector('#sala-giocatori .etichetta--host');
  assert.equal(etichetta.textContent, 'guida la stanza');
  assert.equal(etichetta.closest('li').querySelector('.sala__nome').textContent, 'Pier');
  assert.equal(radice.querySelectorAll('#sala-giocatori .etichetta--host').length, 1);
  for (const v of viste) {
    assert.doesNotMatch(v.radice.textContent, /\bhost\b/i, 'nessun testo della sala dice «host»');
  }
  assert.match(viste[2].radice.querySelector('#sala-regole-stato').textContent, /^Chi guida la stanza non le ha ancora scelte/);
  assert.match(viste[3].radice.querySelector('#sala-regole-stato').textContent, /^Le ha scelte chi guida la stanza/);
});

test('L6: l\'avviso sul link che funziona solo su questo computer è in due frasi semplici', { skip: SALTA }, async () => {
  const locale = `http://localhost:3000/?stanza=${CODICE}`;
  const { lobby, radice } = await monta(statoSala(1, 'g1', { link: locale }));
  const nota = radice.querySelector('#sala-nota-locale');
  assert.equal(nota.hidden, false, 'chi sta invitando con un link locale vede l\'avviso');
  assert.equal(nota.textContent, lobby.NOTA_LINK_LOCALE);
  assert.doesNotMatch(nota.textContent, /tunnel|PUBLIC_URL|README|localhost|server|variabil/i);
  const frasi = nota.textContent.replace(/https?:\/\/[\d.:]+/g, 'INDIRIZZO').split(/[.!?](?:\s|$)/).filter((f) => f.trim());
  assert.equal(frasi.length, 2, `due frasi, non ${frasi.length}`);
  assert.match(nota.textContent, /solo su questo computer/);
  assert.match(nota.textContent, /indirizzo di rete/);

  // Con un link vero l'avviso non c'è; e non c'è per chi non sta invitando.
  assert.equal((await monta(statoSala(1, 'g1'))).radice.querySelector('#sala-nota-locale').hidden, true);
  assert.equal((await monta(statoSala(2, 'g2', { link: locale }))).radice.querySelector('#sala-nota-locale').hidden, true);
});

// ---------------------------------------------------------------------------
// L7 · Contrasto dei campi
// ---------------------------------------------------------------------------

test('L7: segnaposto ad almeno 4,5:1 e bordo dei campi ad almeno 3:1, anche nel punto più chiaro del feltro', () => {
  const avorio = colore(RADICE['--avorio']).rgb;
  const bordo = colore(valore(TEMA, '.campo__input', 'border-color'));
  const interno = colore(valore(TEMA, '.campo__input', 'background'));
  const segnaposto = colore(valore(TEMA, '.campo__input::placeholder', 'color'));
  assert.equal(valore(TEMA, '.campo__input::placeholder', 'opacity'), '1', 'Firefox non deve schiarire il segnaposto');
  // La scheda è avorio trasparente sul feltro: le due opacità della sfumatura scritta in tema.css.
  const veli = [...valore(TEMA, '.scheda', 'background').matchAll(/rgb\([^)]+\)/g)].map((m) => colore(m[0]));
  assert.equal(veli.length, 2);
  assert.deepEqual(veli[0].rgb, avorio);
  let peggioSegnaposto = Infinity;
  let peggioBordo = Infinity;
  // Il feltro va dal verde scuro al verde più chiaro in alto (la luce del tavolo).
  for (const feltro of [colore(RADICE['--feltro']).rgb, colore(RADICE['--feltro-chiaro']).rgb]) {
    for (const velo of veli) {
      const scheda = sopra(velo, feltro);
      const campo = sopra(interno, scheda);
      peggioSegnaposto = Math.min(peggioSegnaposto, contrasto(sopra(segnaposto, campo), campo));
      const lineaBordo = sopra(bordo, scheda);
      peggioBordo = Math.min(peggioBordo, contrasto(lineaBordo, scheda), contrasto(lineaBordo, campo));
    }
  }
  assert.ok(peggioSegnaposto >= 4.5, `segnaposto: ${peggioSegnaposto.toFixed(2)}:1`);
  assert.ok(peggioBordo >= 3, `bordo del campo: ${peggioBordo.toFixed(2)}:1`);
});

// ---------------------------------------------------------------------------
// L8 · L'ombra dei dadi non si ricalcola a ogni fotogramma
// ---------------------------------------------------------------------------

test('L8: i dadi che girano non hanno più un filtro; l\'ombra è uno pseudo-elemento fermo sotto', () => {
  // Nessuna regola dei dadi d'ingresso usa filter o drop-shadow.
  for (const r of TEMA.regole.filter((x) => x.selettori.some((s) => s.includes('.eroe')))) {
    assert.equal(r.dichiarazioni.filter, undefined, `${r.selettori.join(', ')} non usa filter`);
    assert.doesNotMatch(JSON.stringify(r.dichiarazioni), /drop-shadow/);
  }
  // L'ombra: uno pseudo-elemento del pulsante (non del dado né del cubo che gira), sfumato, senza animazioni.
  const ombra = regole(TEMA, '.eroe-dadi::before');
  assert.equal(ombra.length, 1);
  const d = ombra[0].dichiarazioni;
  assert.equal(d.content, '""');
  assert.equal(d.position, 'absolute');
  assert.match(d.background, /radial-gradient\(.*transparent\)/, 'ombra sfumata verso il trasparente');
  assert.equal((d.background.match(/radial-gradient/g) || []).length, 2, 'una sfumatura sotto ogni dado');
  for (const p of ['animation', 'transition', 'filter', 'transform', 'rotate']) assert.equal(d[p], undefined, `l'ombra non ha ${p}`);
  assert.equal(d['pointer-events'], 'none');
  // Il giro lento resta solo sul cubo, e solo con transform.
  assert.deepEqual(proprietaAnimate(TEMA, 'eroe-gira'), ['transform']);
  assert.match(valore(TEMA, '.eroe-dadi .dado__cubo', 'animation', ''), /^eroe-gira /);
  for (const r of TEMA.regole.filter((x) => /eroe-gira/.test(x.dichiarazioni.animation || ''))) {
    assert.ok(r.selettori.every((s) => s.endsWith('.dado__cubo')), 'eroe-gira si applica solo ai cubi');
  }
  // Con il movimento ridotto i cubi stanno fermi, come prima.
  assert.match(valore(TEMA, '.eroe-dadi .dado__cubo', 'animation', 'prefers-reduced-motion: reduce'), /^none$/);
});

// ---------------------------------------------------------------------------
// L9 · Barra superiore su una riga sul telefono
// ---------------------------------------------------------------------------

test('L9: sul telefono, in una stanza o in partita, del marchio resta solo il logo', () => {
  const telefono = BASE.regole.filter((r) => r.media.includes('max-width: 40rem')
    && r.selettori.some((s) => s.endsWith('.barra__marchio span')));
  assert.equal(telefono.length, 1);
  const { selettori, dichiarazioni: d } = telefono[0];
  assert.ok(selettori.some((s) => s.includes('#barra-stanza:not([hidden])')), 'vale quando la barra mostra la stanza');
  assert.ok(selettori.some((s) => s.includes('#app:not([data-vista="lobby"])')), 'vale quando la vista non è la lobby');
  // Nascosta alla vista, non agli screen reader: in partita il marchio è il titolo della pagina.
  assert.notEqual(d.display, 'none');
  assert.equal(d.width, '1px');
  assert.match(d.clip, /rect\(0 0 0 0\)/);
  assert.equal(d.position, 'absolute');
  // Fuori dal telefono, e nella schermata iniziale, la scritta resta.
  assert.equal(BASE.regole.some((r) => !r.media && r.selettori.some((s) => s.endsWith('.barra__marchio span'))), false);

  // Gli agganci usati dai selettori esistono nella pagina (index.html non è stato toccato).
  const pagina = fs.readFileSync(path.join(CLIENT, 'index.html'), 'utf8');
  assert.match(pagina, /<p id="barra-stanza" class="barra__stanza" hidden>/);
  assert.match(pagina, /<main id="app"[^>]*data-vista="lobby"/);
  assert.match(pagina, /<p class="barra__marchio">\s*<svg class="barra__logo"[\s\S]*?<\/svg>\s*<span>Monopoly online<\/span>/);
  assert.ok(pagina.indexOf('class="barra"') < pagina.indexOf('id="app"'), 'la barra viene prima di #app (selettore ~)');
});

// ---------------------------------------------------------------------------
// L10 · Indicatore di connessione: solo il pallino quando va tutto bene
// ---------------------------------------------------------------------------

test('L10: sul telefono «connesso» è un pallino senza pillola; i problemi restano una pillola con il testo', () => {
  const sel = '.indicatore-connessione[data-stato="connesso"]';
  assert.equal(valore(BASE, sel, 'padding', 'max-width: 40rem'), '0');
  assert.equal(valore(BASE, sel, 'background', 'max-width: 40rem'), 'transparent');
  assert.equal(valore(BASE, sel, 'border-color', 'max-width: 40rem'), 'transparent');
  assert.equal(regole(BASE, sel, '').length, 0, 'sugli schermi larghi «Connesso» resta una pillola con il testo');
  // Il testo sparisce alla vista solo per «connesso» (resta per gli screen reader e nel title).
  const testo = regole(BASE, `${sel} .indicatore-connessione__testo`, 'max-width: 40rem');
  assert.equal(testo.length, 1);
  assert.equal(testo[0].dichiarazioni.width, '1px');
  // Nessuna regola da telefono tocca gli stati di problema: pillola, bordo e testo restano.
  const altri = BASE.regole.filter((r) => r.media.includes('max-width')
    && r.selettori.some((s) => s.includes('.indicatore-connessione') && !s.includes('[data-stato="connesso"]')));
  assert.deepEqual(altri, []);
  assert.equal(valore(BASE, '.indicatore-connessione[data-stato="riconnessione"]', 'background', ''), 'var(--colore-avviso-tenue)');
  assert.match(valore(BASE, '.indicatore-connessione', 'padding', ''), /var\(--spazio-1\) var\(--spazio-3\)/);
  // Il pallino verde resta.
  assert.equal(valore(BASE, `${sel} .indicatore-connessione__punto`, 'background', ''), 'var(--colore-successo)');
});

// ---------------------------------------------------------------------------
// L11 · Barra senza sfocatura dello sfondo
// ---------------------------------------------------------------------------

test('L11: la barra superiore non sfoca più lo sfondo ed è quasi opaca', () => {
  for (const [nome, foglio] of [['base.css', BASE], ['tema.css', TEMA]]) {
    for (const r of foglio.regole.filter((x) => x.selettori.includes('.barra'))) {
      assert.equal(r.dichiarazioni['backdrop-filter'], undefined, `${nome}: .barra senza backdrop-filter`);
      assert.equal(r.dichiarazioni['-webkit-backdrop-filter'], undefined);
    }
    const sfondo = valore(foglio, '.barra', 'background', '');
    const m = /^color-mix\(in srgb, .+ ([\d.]+)%, transparent\)$/.exec(sfondo);
    assert.ok(m, `${nome}: sfondo della barra ${sfondo}`);
    assert.ok(Number(m[1]) >= 94, `${nome}: opacità ${m[1]}% (prima 82–88%)`);
  }
  assert.equal(valore(BASE, '.barra', 'position', ''), 'sticky');
});

// ---------------------------------------------------------------------------
// Accessibilità che deve restare com'era
// ---------------------------------------------------------------------------

test('accessibilità: etichette, descrizioni e zone annunciate della lobby ci sono ancora', { skip: SALTA }, async () => {
  for (const codice of ['', CODICE]) {
    const { radice } = await monta(statoIngresso(codice));
    for (const id of ['lobby-nome', 'lobby-codice']) {
      const campo = radice.querySelector(`#${id}`);
      assert.ok(radice.querySelector(`label[for="${id}"]`), `etichetta di #${id}`);
      assert.ok(radice.querySelector(`#${campo.getAttribute('aria-describedby')}`), `descrizione di #${id}`);
    }
    assert.equal(radice.querySelector('#lobby-errore').getAttribute('role'), 'alert');
    assert.equal(radice.querySelector('form').getAttribute('aria-describedby'), 'lobby-errore');
    const colore = radice.querySelector('#lobby-colore');
    assert.equal(colore.tagName, 'FIELDSET');
    assert.match(colore.querySelector('legend').textContent, /^Colore della pedina/);
    assert.ok(radice.querySelector(`#${colore.getAttribute('aria-describedby')}`));
    assert.equal(colore.querySelectorAll('input[type="radio"]').length, 8);
    assert.ok(colore.querySelectorAll('input[type="radio"]').every((i) => i.getAttribute('aria-label')));
    assert.equal(radice.querySelector('.eroe-dadi').getAttribute('aria-label'), 'Lancia i dadi, solo per gioco');
    assert.equal(radice.querySelector('.eroe__esito').getAttribute('role'), 'status');
    assert.equal(radice.querySelector('[data-titolo-vista]').getAttribute('tabindex'), '-1');
  }
  const { radice } = await monta(statoSala(2, 'g1'));
  assert.equal(radice.querySelector('#sala-link').getAttribute('aria-label'), 'Link da condividere');
  assert.equal(radice.querySelector('#sala-avvia').getAttribute('aria-describedby'), 'sala-suggerimento');
  assert.equal(radice.querySelector('#sala-codice').getAttribute('aria-label'), 'Codice K 7 P Q 2 M');
  assert.match(radice.querySelector('#sala-giocatori .sala__giocatore').textContent, /Pier, pedina rosso/);

  // Focus visibile, link «salta al contenuto» e movimento ridotto restano in base.css.
  assert.match(valore(BASE, ':focus-visible', 'outline'), /3px solid/);
  assert.equal(valore(BASE, '.salta-contenuto:focus', 'transform'), 'translateY(0)');
  assert.ok(BASE.regole.some((r) => r.media.includes('prefers-reduced-motion: reduce') && r.selettori.includes('*')));
  assert.match(valore(TEMA, '.eroe-dadi:focus-visible', 'outline'), /3px solid/);
});
