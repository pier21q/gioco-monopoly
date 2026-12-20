'use strict';

/**
 * tests/revisione-finestre.test.js
 *
 * Le correzioni della revisione del 7 dicembre a finestre, notifiche e
 * pannello delle azioni (client/js/dialoghi.js, pannelli.js, app.js e i loro
 * fogli di stile). Le funzioni pure si provano caricando i moduli in Node; per
 * gli stili si controlla il sorgente, perché quello che conta è una regola che
 * c'è o non c'è più (la resa a schermo va guardata nel browser).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./aiuti-client');
const H = require('./aiuti');

const SALTA = C.disponibile ? false : 'serve Node 22.15 o successivo (module.registerHooks)';
const leggi = (rel) => fs.readFileSync(path.join(__dirname, '..', 'client', rel), 'utf8');
/** Il blocco `selettore { ... }` di un foglio di stile (il primo che comincia così). */
function regola(css, selettore) {
  const da = css.indexOf(`${selettore} {`);
  assert.notEqual(da, -1, `manca la regola ${selettore}`);
  return css.slice(da, css.indexOf('}', da) + 1);
}

// --- Asta ---------------------------------------------------------------------

test('asta: sul telefono il focus non va nel campo (aprirebbe la tastiera)', { skip: SALTA }, async () => {
  const d = await C.carica('dialoghi.js');
  assert.equal(d.focusAsta({ tocco: false, campo: true, rilancio: true }), 'campo', 'col mouse si scrive subito');
  assert.equal(d.focusAsta({ tocco: true, campo: true, rilancio: true }), 'rilancio', 'con le dita: il primo rilancio rapido');
  assert.equal(d.focusAsta({ tocco: true, campo: true, rilancio: false }), 'piede', 'nessun rilancio possibile: «Passa»');
  assert.equal(d.focusAsta({ tocco: false, campo: false, rilancio: false }), 'piede', 'chi non può offrire parte da «Passa»');
});

test('asta: «Passa» dice cosa fa, i rilanci non sono più pulsanti piccoli, chi non può offrire non vede il campo', { skip: SALTA }, () => {
  const js = leggi('js/dialoghi.js');
  assert.match(js, /chiave: 'asta-passa',\s+classe: 'btn--passa'/, '«Passa» ha una classe sua, diversa da «Nascondi»');
  assert.match(js, /dettaglio: 'esci dall’asta'/);
  assert.doesNotMatch(js, /chiave: `asta-piu-\$\{n\}`, classe: 'btn--piccolo'/, 'i rilanci rapidi erano alti 36 pixel');
  assert.match(js, /io\.denaro < minimo\) \{\s+\/\/ Niente campo/, 'senza soldi per rilanciare resta solo l\'avviso');
  assert.doesNotMatch(js, /disabled: io\.denaro < minimo/, 'niente pulsante «Offri» spento con l\'attributo disabled');
});

test('asta: l\'esito si legge dalla cronaca (aggiudicata, mia, nessuna offerta)', { skip: SALTA }, async () => {
  const d = await C.carica('dialoghi.js');
  const p = (dati) => ({
    giocatori: [{ id: 'a1', nome: 'Anna' }, { id: 'b2', nome: 'Bruno' }],
    log: [{ tipo: 'astaOfferta', dati: { casella: 6 } }, { tipo: 'astaFine', dati: { casella: 6, ...dati } }, { tipo: 'turno', dati: {} }],
  });
  const altrui = d.esitoAsta(p({ vincitoreId: 'b2', importo: 120 }), 6, 'a1');
  assert.match(altrui.titolo, /Aggiudicata a Bruno/);
  assert.match(altrui.dettaglio, /120/);
  assert.equal(altrui.mia, false);
  const mia = d.esitoAsta(p({ vincitoreId: 'a1', importo: 90 }), 6, 'a1');
  assert.equal(mia.mia, true);
  assert.match(mia.titolo, /È tua per 90/);
  assert.match(d.esitoAsta(p({ vincitoreId: null }), 6, 'a1').titolo, /Nessuna offerta/);
  assert.equal(d.esitoAsta(p({ vincitoreId: 'b2', importo: 120 }), 8, 'a1'), null, 'un\'altra casella: nessun esito');
  assert.equal(d.esitoAsta({ giocatori: [], log: [] }, 6, 'a1'), null);
});

test('asta: la cifra si adatta al riquadro invece di uscirne', () => {
  const css = leggi('css/pannelli.css');
  assert.match(regola(css, '.asta-offerta'), /container-type: inline-size/);
  const importo = regola(css, '.asta-offerta__importo');
  assert.match(importo, /font-size: clamp\([^)]*cqi[^)]*\)/);
  assert.match(importo, /white-space: nowrap/);
});

// --- Finestre -------------------------------------------------------------------

test('finestre: vendere e ipotecare chiedono un secondo tocco, e l\'attesa scade', { skip: SALTA }, async () => {
  const d = await C.carica('dialoghi.js');
  const stato = { chiave: 'dc-vendi', scade: 5000 };
  assert.equal(d.armato(stato, 'dc-vendi', 4999), true);
  assert.equal(d.armato(stato, 'dc-vendi', 5000), false, 'scaduto: si ricomincia dal primo tocco');
  assert.equal(d.armato(stato, 'dc-ipoteca', 1000), false, 'un altro pulsante non è armato');
  assert.equal(d.armato(null, 'dc-vendi', 1000), false);
  assert.ok(d.ATTESA_SECONDO_TOCCO_MS >= 3000);
  const js = leggi('js/dialoghi.js');
  assert.match(js, /inDueTocchi\(ctx, 'dc-vendi'/);
  assert.match(js, /inDueTocchi\(ctx, 'dc-ipoteca'/);
  assert.match(js, /const perde = modalita === 'vendi' \|\| modalita === 'ipoteca';/);
  assert.doesNotMatch(js, /chiave: 'dc-vendi',\s+motivo: [^\n]+\n\s+onclick: \(\) => ctx\.invia\(\{ tipo: 'vendiCasa'/, 'la vendita non parte più al primo tocco');
});

test('finestre: niente sfocatura dietro, uscita animata, foglio del telefono che sale per intero', () => {
  const css = leggi('css/pannelli.css');
  assert.doesNotMatch(regola(css, '.dlg::backdrop'), /backdrop-filter/);
  assert.match(css, /\.dlg\.dlg--uscita \{\s+animation: dlg-esce/);
  assert.match(css, /@keyframes dlg-entra \{\s+from \{ transform: translateY\(100%\); \}/, 'sui telefoni parte da sotto lo schermo, non da un terzo');
  const js = leggi('js/dialoghi.js');
  assert.match(js, /dialog\.classList\.add\('dlg--uscita'\)/);
  assert.match(js, /if \(silenzioso \|\| !dialog\.open \|\| movimentoRidotto\(\)\)/, 'senza animazioni (o sostituita da un\'altra) si chiude subito');
});

test('finestre: la scheda di una proprietà non si apre con il focus su un pulsante bloccato', () => {
  const js = leggi('js/dialoghi.js');
  assert.match(js, /focusIniziale: \(ctx\) => ctx\.piedeEl\.querySelector\('\.btn:not\(\[aria-disabled="true"\]\)'\)/);
});

test('finestre: il conto alla rovescia non riscrive lo stile quattro volte al secondo', () => {
  const js = leggi('js/dialoghi.js');
  const corpo = js.slice(js.indexOf('export function contoAllaRovescia'), js.indexOf('export function riepilogoCostruzione'));
  assert.match(corpo, /tempo__riempimento--scorre/, 'la barra scorre con un\'animazione sola');
  assert.match(corpo, /if \(secondi === ultimo\) return;/, 'il numero si riscrive solo quando cambia');
  assert.match(corpo, /if \(fermo\) riempimento\.style\.transform/, 'lo stile a mano resta solo senza animazioni');
  assert.match(leggi('css/pannelli.css'), /@keyframes tempo-scorre \{\s+from \{ transform: scaleX\(var\(--da, 1\)\); \}/);
});

test('finestre: «Come si gioca» sta nelle regole, la rivincita nella classifica finale', { skip: SALTA }, async () => {
  const d = await C.carica('dialoghi.js');
  assert.ok(d.COME_SI_GIOCA.length >= 5 && d.COME_SI_GIOCA.length <= 8, 'poche righe, si leggono in un minuto');
  assert.ok(d.COME_SI_GIOCA.some((t) => /asta/.test(t)) && d.COME_SI_GIOCA.some((t) => /affitto/.test(t)));
  const js = leggi('js/dialoghi.js');
  assert.match(js, /chiave: 'fine-rivincita'/);
  assert.match(js, /ctx\.invia\(\{ tipo: 'rivincita' \}, \{ chiudi: true \}\)/);
  const app = await C.carica('app.js');
  assert.ok(app.MESSAGGI_PROTOCOLLO.includes('rivincita'), 'la rivincita è un messaggio di protocollo, non un\'azione di gioco');
});

// --- Notifiche ------------------------------------------------------------------

test('notifiche: stanno sopra le finestre aperte e non saltano quando escono', () => {
  const js = leggi('js/dialoghi.js');
  assert.match(js, /function ospitaToast\(dialog\)/);
  assert.match(js, /if \(dialog\.open\) ospitaToast\(dialog\);/, 'aprendo una finestra le notifiche le vengono affidate');
  assert.match(js, /box\.setAttribute\('popover', 'manual'\)/);
  assert.match(js, /voce\.style\.height = `\$\{voce\.offsetHeight\}px`;/, 'l\'altezza si chiude invece di sparire di colpo');
  assert.match(js, /media\('\(max-width: 40rem\)'\) \? 2 : 3/, 'sui telefoni al massimo due insieme');
  const css = leggi('css/pannelli.css');
  assert.match(css, /#toast\[popover\] \{/);
  assert.match(regola(css, '#toast .toast--uscita'), /height: 0 !important/);
  const tutte = leggi('css/base.css') + leggi('css/tema.css') + css;
  assert.equal(tutte.split('@keyframes toast-entra').length - 1, 1, 'una sola definizione di toast-entra');
});

test('notifiche: niente doppioni (turno, ingressi, scambio, debito e bancarotta propri)', { skip: SALTA }, async () => {
  const app = await C.carica('app.js');
  const partita = { giocatori: [{ id: 'a1', nome: 'Anna' }, { id: 'b2', nome: 'Bruno' }] };
  assert.equal(app.toastPerEvento({ tipo: 'turno', giocatoreId: 'a1', dati: { giocatoreId: 'a1' } }, partita, 'a1'), null);
  assert.equal(app.toastPerEvento({ tipo: 'giocatoreEntrato', giocatoreId: 'b2', testo: 'Bruno entra nella stanza', dati: { nome: 'Bruno' } }, partita, 'a1'), null);
  assert.equal(app.toastPerEvento({ tipo: 'scambioProposto', giocatoreId: 'b2', dati: { scambio: { daId: 'b2', aId: 'a1' } } }, partita, 'a1'), null);
  const fallito = { tipo: 'bancarotta', giocatoreId: 'a1', testo: 'Anna fa bancarotta', dati: {} };
  // A chi fallisce (e a chi ha un debito) lo dice la sua finestra, non una notifica in terza persona.
  assert.equal(app.toastPerEvento(fallito, partita, 'a1'), null);
  const debito = { tipo: 'debito', giocatoreId: 'a1', testo: 'Anna deve 2.000 € a Bruno', dati: { importo: 2000 } };
  assert.equal(app.toastPerEvento(debito, partita, 'a1'), null);
  assert.equal(app.toastPerEvento(debito, partita, 'b2').testo, 'Anna deve 2.000 € a Bruno');
  assert.equal(app.toastPerEvento(fallito, partita, 'b2').testo, 'Anna fa bancarotta');
  assert.match(app.toastPerEvento({ tipo: 'rivincita', giocatoreId: 'a1', testo: 'Anna propone la rivincita: si torna in sala d\'attesa', dati: {} }, partita, 'b2').testo, /rivincita/);
  for (const tipo of ['host', 'admin']) {
    const t = app.toastPerEvento({ tipo, giocatoreId: 'a1', dati: { giocatoreId: 'a1' } }, partita, 'a1');
    assert.doesNotMatch(t.testo, /\b(host|admin)\b/i, 'niente parole da sviluppatori nei messaggi');
  }
});

// --- Pannello delle azioni ---------------------------------------------------------

test('pannello: fuori dal proprio turno restano solo le azioni possibili e «Abbandona»', { skip: SALTA }, async () => {
  const pn = await C.carica('pannelli.js');
  const d = await C.carica('dialoghi.js');
  const { A, B } = H.ID;
  const s = H.turnoDi(H.nuovaPartita(3), A, 'daLanciare');
  const tipi = { lancia: 'lanciaDadi', compra: 'compra', asta: 'rifiutaAcquisto', finisci: 'finisciTurno', costruisci: 'costruisci', vendi: 'vendiCasa', ipoteca: 'ipoteca', disipoteca: 'disipoteca', scambio: 'proponiScambio', cauzione: 'pagaCauzione', carta: 'usaCartaPrigione', bancarotta: 'dichiaraBancarotta', abbandona: 'abbandona' };
  const motivo = (id) => (def) => d.motivoAzione(s, id, tipi[def.id]);

  const altrui = pn.azioniInVista(s, B, motivo(B));
  assert.ok(altrui.includes('abbandona'));
  for (const id of ['lancia', 'compra', 'asta', 'finisci', 'cauzione', 'carta', 'bancarotta']) {
    assert.ok(!altrui.includes(id), `«${id}» non si vede quando non tocca a me`);
  }
  for (const id of altrui) {
    if (id !== 'abbandona') assert.equal(motivo(B)({ id }), null, `fuori turno «${id}» si vede solo perché si può fare`);
  }

  const mie = pn.azioniInVista(s, A, motivo(A));
  for (const id of ['lancia', 'finisci', 'costruisci', 'scambio', 'abbandona']) assert.ok(mie.includes(id), `al mio turno «${id}» si vede`);
  for (const id of ['compra', 'asta', 'cauzione', 'carta', 'bancarotta']) assert.ok(!mie.includes(id), `«${id}» compare solo quando serve`);

  const dentro = H.inPrigione(s, A);
  const inPrigione = pn.azioniInVista(dentro, A, (def) => d.motivoAzione(dentro, A, tipi[def.id]));
  assert.ok(inPrigione.includes('cauzione'), 'in prigione la cauzione torna');

  assert.deepEqual(pn.azioniInVista({ ...s, fase: 'finePartita' }, A, motivo(A)), []);
});

test('pannello: «Abbandona» non è più rosso, la cronaca sta sopra i giocatori, i gruppi non lasciano buchi', () => {
  const js = leggi('js/pannelli.js');
  assert.match(js, /\{ id: 'abbandona', testo: 'Abbandona la partita', tipo: 'abbandona', quieto: true \}/);
  assert.match(js, /el\('div', \{ class: 'pn' \}, turno, schede, sezCronaca, sezGiocatori\)/);
  const css = leggi('css/pannelli.css');
  assert.match(regola(css, '.pn-azioni__gruppo'), /display: flex/);
  assert.match(regola(css, '.azione[hidden]'), /display: none/);
  const tema = leggi('css/tema.css');
  const quieto = regola(tema, '.btn.btn--quieto');
  assert.match(quieto, /border-color: transparent/);
  assert.match(quieto, /box-shadow: none/);
  assert.doesNotMatch(regola(css, '.btn--quieto'), /underline/, 'niente bordo, fondo e sottolineatura insieme');
});

test('pannello: la proposta di scambio tra altri due è una riga finché non la si apre', { skip: SALTA }, async () => {
  const pn = await C.carica('pannelli.js');
  const p = { fase: 'mossa', scambio: { id: 's1', daId: 'a1', aId: 'b2' } };
  assert.equal(pn.propostaVisibile(p, 'a1'), true, 'chi propone la vede');
  assert.equal(pn.propostaVisibile(p, 'b2'), true, 'chi la riceve la vede');
  assert.equal(pn.propostaVisibile(p, 'c3'), false, 'agli altri resta una riga con «Mostra»');
  assert.equal(pn.propostaVisibile({ ...p, fase: 'finePartita' }, 'a1'), false);
  assert.equal(pn.propostaVisibile({ fase: 'mossa', scambio: null }, 'a1'), false);
});

test('pannello: Invio fa la mossa principale solo se il focus non è già su un comando', { skip: SALTA }, async () => {
  const pn = await C.carica('pannelli.js');
  const tasto = (k, altro = {}) => ({ key: k, repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...altro });
  const su = (dentro) => ({ closest: () => (dentro ? {} : null) });
  assert.equal(pn.scorciatoiaAmmessa(tasto('Enter'), su(false), null), true);
  assert.equal(pn.scorciatoiaAmmessa(tasto(' '), su(false), null), true);
  assert.equal(pn.scorciatoiaAmmessa(tasto('Enter'), su(true), null), false, 'su un pulsante Invio preme quel pulsante');
  assert.equal(pn.scorciatoiaAmmessa(tasto('Enter'), su(false), 'asta'), false, 'con una finestra aperta no');
  assert.equal(pn.scorciatoiaAmmessa(tasto('Enter', { ctrlKey: true }), su(false), null), false);
  assert.equal(pn.scorciatoiaAmmessa(tasto('Enter', { repeat: true }), su(false), null), false, 'tenuto premuto non ripete la mossa');
  assert.equal(pn.scorciatoiaAmmessa(tasto('a'), su(false), null), false);
});

test('pannello: due giocatori con la stessa iniziale hanno sigle diverse', { skip: SALTA }, async () => {
  const d = await C.carica('dialoghi.js');
  const sigle = d.sigleGiocatori([{ id: '1', nome: 'Pier' }, { id: '2', nome: 'Paola' }, { id: '3', nome: 'Dana' }]);
  assert.equal(sigle.get('1'), 'Pi');
  assert.equal(sigle.get('2'), 'Pa');
  assert.equal(sigle.get('3'), 'D');
  const uguali = d.sigleGiocatori([{ id: '1', nome: 'Pier' }, { id: '2', nome: 'Piero' }, { id: '3', nome: 'P' }]);
  assert.equal(new Set(uguali.values()).size, 3, 'anche con le prime due lettere uguali restano distinte');
  assert.equal(d.sigleGiocatori([{ id: '1', nome: '' }]).get('1'), '?');
});

test('pannello: il lancio iniziale non apre più una finestra sopra i dadi, la classifica aspetta i coriandoli', { skip: SALTA }, async () => {
  const pn = await C.carica('pannelli.js');
  assert.ok(pn.ATTESA_CLASSIFICA_MS >= 1500 && pn.ATTESA_CLASSIFICA_MS <= 3000);
  const js = leggi('js/pannelli.js');
  assert.doesNotMatch(js, /tipo: 'ordine', forte: false/, 'la finestra «Chi comincia?» si apre solo da «Vedi i lanci»');
  assert.match(js, /richiesto\.tipo === 'finePartita' && appenaFinita && !movimentoRidotto\(\)/);
  assert.match(js, /serveTempo\(ultimaVista\.p, ultimaVista\.mio, 'gestione'\)\) invia\(\{ tipo: 'prendoTempo' \}\)/, 'aprire il cassetto allunga il tempo come le finestre');
});

// --- Stili comuni -------------------------------------------------------------------

test('stili: la striscia colorata a sinistra resta solo ai giocatori', () => {
  const css = leggi('css/pannelli.css');
  for (const sel of ['.riquadro', '.pn-avviso', '.proposta']) {
    assert.doesNotMatch(regola(css, sel), /border-left:/, `${sel} non ha più la striscia laterale`);
  }
  assert.doesNotMatch(regola(leggi('css/tema.css'), '.toast'), /border-left|1px 1px 1px 5px/);
  assert.match(regola(css, '.pn-giocatore'), /border-left: 4px solid var\(--colore/, 'la scheda del giocatore la tiene: è il suo colore');
  assert.doesNotMatch(regola(css, '.proposta'), /--pn-info/, 'la proposta non è più azzurra');
});

test('stili: niente testo sotto i 12 pixel, bersagli da 44 con le dita, effetti al passaggio solo col mouse', () => {
  const css = leggi('css/pannelli.css');
  const piccoli = [...css.matchAll(/font-size: (0\.\d+)rem/g)].map((m) => Number(m[1])).filter((n) => n < 0.75);
  assert.deepEqual(piccoli, [], 'tutti i testi sono almeno 0,75rem (12 pixel)');
  assert.match(css, /@media \(pointer: coarse\) \{\s+\.btn--piccolo,/);
  assert.match(css, /@media \(hover: hover\) \{\s+\.btn:hover:not/);
  assert.match(css, /@media \(hover: hover\) \{\s+\.pn-prop:hover/);
  assert.match(leggi('css/tema.css'), /@media \(hover: hover\) \{\s+\.pulsante:hover:not\(:disabled\),/);
  assert.doesNotMatch(regola(css, '.btn[aria-disabled="true"],\n.btn:disabled'), /dashed/, 'i pulsanti bloccati non hanno più il bordo tratteggiato');
});

test('stili: il riflesso del pulsante principale si muove con transform, non con left', () => {
  const tema = leggi('css/tema.css');
  const da = tema.indexOf('@keyframes riflesso');
  const blocco = tema.slice(da, tema.indexOf('@media', da));
  assert.match(blocco, /transform: translateX\(/);
  assert.doesNotMatch(blocco, /left:/);
});

test('stili: senza movimento restano le dissolvenze di finestre e notifiche', () => {
  const css = leggi('css/pannelli.css');
  const da = css.indexOf('/* 11. Movimento ridotto');
  const blocco = css.slice(da, css.indexOf('@media (forced-colors: active)', da));
  assert.match(blocco, /animation: sfuma-entra 140ms ease-out !important/);
  assert.match(blocco, /transition-duration: 120ms !important/);
  assert.match(blocco, /@keyframes sfuma-entra \{\s+from \{ opacity: 0; \}/);
});

test('pagina: i dati del tabellone e i suoni si scaricano insieme agli altri moduli', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'client', 'index.html'), 'utf8');
  for (const href of ['/dati/tabellone.js', '/dati/regole.js', '/js/suoni.js']) {
    assert.ok(html.includes(`<link rel="modulepreload" href="${href}">`), `manca il precaricamento di ${href}`);
  }
});

test('barra: l\'oro resta all\'azione che sblocca, «Regole» è un pulsante normale', () => {
  const js = leggi('js/app.js');
  const regole = js.slice(js.indexOf("pulsanteBarra('Regole'"), js.indexOf("if (vista === 'fine') nodi.push"));
  assert.doesNotMatch(regole, /primario: true/, '«Regole» non è più dorato');
  assert.match(js, /pulsanteBarra\('Nuova partita', [^\n]+\{ primario: true \}\)\);/);
  assert.match(js, /b\.className = `pulsante\$\{primario \? ' pulsante--primario' : ''\} pulsante--piccolo`;/);
});

test('tabellone: pedine, gettoni dei proprietari e segno del turno usano le stesse sigle dei pannelli', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'client', 'js', 'tabellone.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'client', 'css', 'tabellone.css'), 'utf8');
  assert.match(js, /import \{ sigleGiocatori \} from '\/js\/dialoghi\.js'/);
  assert.match(js, /const sigle = sigleGiocatori\(giocatori\)/);
  // Nessuno scrive più la sola iniziale: passano tutti da siglaDi.
  assert.equal((js.match(/textContent = iniziale\(/g) || []).length, 0);
  assert.ok((js.match(/siglaDi\(sigle, /g) || []).length >= 3, 'pedina, gettone e segno del turno');
  assert.match(css, /\.pedina__lettera\.pedina__lettera--lunga\s*\{/);
});

test('finestre: mentre esce una finestra è inerte, un secondo clic non ripete l\'azione', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'client', 'js', 'dialoghi.js'), 'utf8');
  assert.match(js, /classList\.add\('dlg--uscita'\);\s*dialog\.inert = true;/);
});

test('fine partita: nessuna notifica sopra la classifica, e al vincitore si dà del tu', { skip: SALTA }, async () => {
  const app = await C.carica('app.js');
  const partita = { giocatori: [{ id: 'a1', nome: 'Anna' }, { id: 'b2', nome: 'Bruno' }] };
  const fine = { tipo: 'finePartita', giocatoreId: 'a1', testo: 'Anna vince la partita!', dati: { vincitoreId: 'a1' } };
  assert.equal(app.toastPerEvento(fine, partita, 'a1'), null);
  assert.equal(app.toastPerEvento(fine, partita, 'b2'), null);
  const pn = fs.readFileSync(path.join(__dirname, '..', 'client', 'js', 'pannelli.js'), 'utf8');
  assert.match(pn, /'Hai vinto tu\.'/);
  assert.doesNotMatch(pn, /`Vince \$\{p\.vincitoreId === mio \? 'tu'/);
});
