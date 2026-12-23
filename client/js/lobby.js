/**
 * client/js/lobby.js
 *
 * Schermata iniziale montata in #lobby (INTERFACCE.md §4.7). Tre viste:
 *
 *   - "ripresa"  : è in corso la riconnessione con il token salvato;
 *   - "ingresso" : nessuna stanza → in cima una scheda sola con il nome e
 *                  l'azione principale ("Crea una stanza", oppure "Entra nella
 *                  stanza" se l'URL ha ?stanza=CODICE); sotto il colore della
 *                  pedina e l'altra possibilità (entrare con un codice, o
 *                  creare una stanza nuova);
 *   - "sala"     : stanza in fase `lobby` → in cima lo stato in chiaro (chi si
 *                  aspetta, quanti siete), poi codice e link (grandi per chi
 *                  guida la stanza e deve invitare, su una riga per gli altri
 *                  e a stanza piena), elenco dei giocatori, regole, "Scegli le
 *                  regole e avvia" (solo chi guida la stanza, con almeno 2
 *                  giocatori connessi) ed "Esci".
 *
 * Il modulo non tiene stato di gioco: riceve lo StatoClient dallo store e
 * comunica le intenzioni dell'utente con `dispatch`. `render` è idempotente:
 * la struttura di una vista viene costruita una sola volta e poi solo
 * aggiornata, così i campi non perdono testo, focus o selezione.
 *
 * Campi dello StatoClient usati (oltre a §4.2):
 *   stato.lobby = { codiceUrl, inAttesa, ripresa, link }
 *   stato.preferenze = { nome, colore }
 *   stato.errore = { codice, messaggio, campo? }
 *
 * Azioni emesse:
 *   { tipo: 'creaStanza', nome, colore }   (app.js crea e poi entra)
 *   { tipo: 'entraStanza', codice, nome, colore }
 *   { tipo: 'ui:apriDialogo', dialogo: 'regole', dati: { avvia } } (la finestra
 *     delle regole manda poi impostaRegole o avviaPartita con le regole)
 *   { tipo: 'esciStanza' }
 *   { tipo: 'ui:abbandonaSessione' } · { tipo: 'ui:toast', testo, livello }
 *   { tipo: 'ui:errore', errore } · { tipo: 'ui:pulisciErrore' }
 */

import { REGOLE } from '/dati/regole.js';
import { suoni } from '/js/suoni.js';

/** Palette dei giocatori, uguale a COLORI_GIOCATORE di server/protocollo.js. */
export const COLORI = Object.freeze([
  { valore: '#d62828', nome: 'Rosso' },
  { valore: '#1d4ed8', nome: 'Blu' },
  { valore: '#1e8e3e', nome: 'Verde' },
  { valore: '#f28c28', nome: 'Arancione' },
  { valore: '#7c3aed', nome: 'Viola' },
  { valore: '#0891b2', nome: 'Azzurro' },
  { valore: '#db2777', nome: 'Rosa' },
  { valore: '#a16207', nome: 'Ocra' },
]);

const MAX_GIOCATORI = 6;
const MIN_GIOCATORI = 2;
/** Etichetta accanto a chi guida la stanza (chi l'ha creata): niente parole da sviluppatore. */
export const ETICHETTA_GUIDA = 'guida la stanza';
const NOME_MAX = 16;
const REGEX_CODICE = /^[A-Z0-9]{6}$/;

/** Quale campo evidenziare per ciascun codice di errore del server. */
const CAMPO_PER_ERRORE = {
  STANZA_INESISTENTE: 'codice',
  STANZA_PIENA: 'codice',
  PARTITA_INIZIATA: 'codice',
  NOME_NON_VALIDO: 'nome',
  NOME_OCCUPATO: 'nome',
  COLORE_NON_VALIDO: 'colore',
  COLORE_OCCUPATO: 'colore',
};

/** Messaggi più chiari (con suggerimento) per gli errori più comuni. */
const MESSAGGI_CHIARI = {
  STANZA_PIENA: 'La stanza è piena: ci sono già 6 giocatori. Chiedi a chi ti ha invitato di crearne un\'altra.',
  NOME_OCCUPATO: 'Questo nome è già usato da un altro giocatore nella stanza: scegline uno diverso.',
  COLORE_OCCUPATO: 'Questo colore è già stato scelto da un altro giocatore: prova con un altro.',
  STANZA_INESISTENTE: 'Non esiste una stanza con questo codice. Controlla di averlo scritto bene (6 caratteri).',
  PARTITA_INIZIATA: 'In questa stanza la partita è già cominciata: non si possono più aggiungere giocatori.',
};

/** Normalizza un codice stanza come fa il server ('k7pq2m ' → 'K7PQ2M'). */
export function normalizzaCodice(valore) {
  const codice = String(valore ?? '').trim().toUpperCase();
  return REGEX_CODICE.test(codice) ? codice : null;
}

/** Caratteri invisibili tolti dai nomi: stessa regola di server/protocollo.js. */
const REGEX_INVISIBILI = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu;

/** Normalizza un nome come fa il server (niente invisibili, spazi compressi, 1–16 caratteri). */
export function normalizzaNome(valore) {
  const nome = String(valore ?? '').normalize('NFC').replace(REGEX_INVISIBILI, '').replace(/[\s\p{Zs}]+/gu, ' ').trim();
  return nome.length >= 1 && nome.length <= NOME_MAX ? nome : null;
}

/** Testo d'errore da mostrare: prima quello chiaro locale, poi quello del server. */
export function testoErrore(errore) {
  if (!errore) return '';
  return MESSAGGI_CHIARI[errore.codice] || errore.messaggio || 'Si è verificato un errore.';
}

// ---------------------------------------------------------------------------
// Piccoli aiuti per costruire il DOM senza innerHTML con dati utente
// ---------------------------------------------------------------------------

/**
 * Crea un elemento. `attributi` accetta anche `testo`, `classe`, `dataset`
 * e gestori `on<evento>`.
 */
function el(tag, attributi = {}, ...figli) {
  const nodo = document.createElement(tag);
  for (const [chiave, valore] of Object.entries(attributi)) {
    if (valore === undefined || valore === null || valore === false) continue;
    if (chiave === 'testo') nodo.textContent = valore;
    else if (chiave === 'classe') nodo.className = valore;
    else if (chiave === 'dataset') Object.assign(nodo.dataset, valore);
    else if (chiave === 'stile') nodo.setAttribute('style', valore);
    else if (chiave.startsWith('on') && typeof valore === 'function') {
      nodo.addEventListener(chiave.slice(2), valore);
    } else if (valore === true) nodo.setAttribute(chiave, '');
    else nodo.setAttribute(chiave, String(valore));
  }
  for (const figlio of figli.flat()) {
    if (figlio === null || figlio === undefined || figlio === false) continue;
    nodo.append(figlio instanceof Node ? figlio : document.createTextNode(String(figlio)));
  }
  return nodo;
}

/** Sposta il focus sul titolo della vista solo se l'utente non sta scrivendo altrove. */
function focusSeLibero(radice, bersaglio) {
  const attivo = document.activeElement;
  const libero = !attivo || attivo === document.body || radice.contains(attivo)
    || !document.contains(attivo);
  if (libero && bersaglio) bersaglio.focus({ preventScroll: false });
}

// ---------------------------------------------------------------------------
// Render principale
// ---------------------------------------------------------------------------

/**
 * Disegna (o aggiorna) la lobby.
 *
 * @param {HTMLElement} radice  Contenitore #lobby.
 * @param {object} stato        StatoClient (§4.2 + campi lobby/preferenze).
 * @param {(azione: object) => void} dispatch
 */
export function render(radice, stato, dispatch) {
  if (!radice) return;
  const partita = stato.partita;
  let vista;
  if (partita && partita.fase === 'lobby') vista = 'sala';
  else if (stato.lobby && stato.lobby.ripresa) vista = 'ripresa';
  else vista = 'ingresso';

  if (radice.dataset.vista !== vista) {
    // Al primo disegno della pagina il focus resta dov'è: così il primo Tab
    // porta a "Salta al contenuto principale". Nei cambi di vista successivi
    // va sul titolo nuovo, che gli screen reader annunciano.
    const primoDisegno = !radice.dataset.vista;
    radice.dataset.vista = vista;
    // Dal secondo disegno in poi il contenuto nuovo entra con una dissolvenza
    // breve (base.css, `.lobby--entra > *`): il passaggio dall'ingresso alla
    // sala d'attesa non è più uno scatto. Al primo disegno niente animazione.
    if (!primoDisegno) radice.classList.add('lobby--entra');
    radice.replaceChildren();
    if (vista === 'ripresa') costruisciRipresa(radice, dispatch);
    else if (vista === 'ingresso') costruisciIngresso(radice, stato, dispatch);
    else costruisciSala(radice, dispatch);
    if (!primoDisegno) focusSeLibero(radice, radice.querySelector('[data-titolo-vista]'));
  }

  if (vista === 'ingresso') aggiornaIngresso(radice, stato);
  else if (vista === 'sala') aggiornaSala(radice, stato, dispatch);
}

// ---------------------------------------------------------------------------
// Vista "ripresa"
// ---------------------------------------------------------------------------

function costruisciRipresa(radice, dispatch) {
  radice.append(
    el('div', { classe: 'lobby__intestazione' },
      el('h1', { id: 'lobby-titolo', classe: 'lobby__titolo', tabindex: '-1', 'data-titolo-vista': true },
        'Bentornato!'),
      el('p', { classe: 'lobby__sottotitolo', role: 'status' },
        'Sto riprendendo la tua partita…'),
    ),
    el('p', { classe: 'lobby__caricamento' },
      el('button', {
        type: 'button',
        classe: 'pulsante pulsante--secondario',
        onclick: () => dispatch({ tipo: 'ui:abbandonaSessione' }),
      }, 'Annulla e torna all\'inizio'),
    ),
  );
}

// ---------------------------------------------------------------------------
// Vista "ingresso": nome, colore, crea / entra
// ---------------------------------------------------------------------------

function costruisciIngresso(radice, stato, dispatch) {
  const pref = stato.preferenze || {};
  const codiceUrl = (stato.lobby && stato.lobby.codiceUrl) || '';
  // Nessun colore preselezionato se l'utente non ne ha mai scelto uno: in quel
  // caso il server assegna il primo libero (niente COLORE_OCCUPATO a chi entra
  // con il link senza toccare la scelta).
  const coloreIniziale = COLORI.some((c) => c.valore === pref.colore) ? pref.colore : null;

  const campoNome = el('input', {
    id: 'lobby-nome',
    name: 'nome',
    classe: 'campo__input campo__input--nome',
    type: 'text',
    autocomplete: 'off',
    maxlength: String(NOME_MAX),
    required: true,
    spellcheck: 'false',
    'aria-describedby': 'lobby-nome-aiuto',
    value: pref.nome || '',
  });

  const opzioniColore = COLORI.map((c) =>
    el('label', { classe: 'scelta-colore__opzione', stile: `--colore: ${c.valore}`, title: c.nome },
      el('input', {
        type: 'radio',
        name: 'colore',
        value: c.valore,
        checked: c.valore === coloreIniziale,
        'aria-label': c.nome,
      }),
    ));

  const campoCodice = el('input', {
    id: 'lobby-codice',
    name: 'codice',
    classe: 'campo__input campo__input--codice',
    type: 'text',
    inputmode: 'text',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    maxlength: '6',
    pattern: '[A-Za-z0-9]{6}',
    placeholder: 'K7PQ2M',
    'aria-describedby': 'lobby-codice-aiuto',
    value: codiceUrl,
  });

  const zonaErrore = el('div', {
    id: 'lobby-errore',
    classe: 'messaggio messaggio--errore lobby__errore',
    role: 'alert',
  });

  const pulsanteCrea = el('button', {
    type: 'submit',
    classe: `pulsante pulsante--grande ${codiceUrl ? 'pulsante--secondario' : 'pulsante--primario'}`,
    'data-azione': 'crea',
  }, 'Crea una stanza');

  const pulsanteEntra = el('button', {
    type: 'submit',
    classe: `pulsante pulsante--grande ${codiceUrl ? 'pulsante--primario' : 'pulsante--secondario'}`,
    'data-azione': 'entra',
  }, 'Entra nella stanza');

  const campoDelCodice = el('div', { classe: 'campo' },
    el('label', { classe: 'campo__etichetta', for: 'lobby-codice' }, 'Codice della stanza'),
    campoCodice,
    el('p', { id: 'lobby-codice-aiuto', classe: 'campo__aiuto' },
      codiceUrl
        ? 'È quello del link che ti hanno mandato: cambialo solo se è sbagliato.'
        : '6 caratteri, li trovi nel link che ti hanno mandato.'),
  );

  // In cima una scheda sola: il nome e la cosa da fare. Con un link d'invito
  // è "Entra nella stanza" (il codice è già noto: il campo resta a portata di
  // mano in "Hai un altro codice?"); senza invito è "Crea una stanza".
  const riquadroPrincipale = el('section', {
    classe: 'scheda lobby__riquadro lobby__riquadro--principale',
    'aria-labelledby': 'lobby-tu-titolo',
  },
    el('h2', { id: 'lobby-tu-titolo' }, 'Chi sei?'),
    el('div', { classe: 'campo' },
      el('label', { classe: 'campo__etichetta', for: 'lobby-nome' }, 'Il tuo nome'),
      campoNome,
      el('p', { id: 'lobby-nome-aiuto', classe: 'campo__aiuto' },
        `Massimo ${NOME_MAX} caratteri.`),
    ),
    codiceUrl ? pulsanteEntra : pulsanteCrea,
    codiceUrl
      ? el('details', { classe: 'lobby__altro-codice' },
        el('summary', {}, 'Hai un altro codice?'),
        campoDelCodice)
      : el('p', { classe: 'campo__aiuto' }, 'Poi inviti fino a 5 amici con un link.'),
  );

  const riquadroColore = el('div', { classe: 'scheda lobby__riquadro' },
    el('fieldset', { classe: 'scelta-colore', id: 'lobby-colore', 'aria-describedby': 'lobby-colore-aiuto' },
      el('legend', {}, 'Colore della pedina ', el('span', { classe: 'campo__aiuto' }, '(facoltativo)')),
      el('div', { classe: 'scelta-colore__opzioni' }, opzioniColore),
    ),
    el('p', { id: 'lobby-colore-aiuto', classe: 'campo__aiuto' },
      'Se non scegli, o se il colore è già preso, te ne viene assegnato uno libero.'),
  );

  // L'altra possibilità, sotto: creare una stanza propria per chi è arrivato
  // con un invito, entrare con un codice per chi è arrivato senza.
  const riquadroAltro = codiceUrl
    ? el('section', { classe: 'scheda lobby__riquadro', 'aria-labelledby': 'lobby-crea-titolo' },
      el('h2', { id: 'lobby-crea-titolo' }, 'Nuova partita'),
      el('p', {}, 'Preferisci cominciarne una tua? Crea una stanza e invita fino a 5 amici con un link.'),
      pulsanteCrea,
    )
    : el('section', { classe: 'scheda lobby__riquadro', 'aria-labelledby': 'lobby-entra-titolo' },
      el('h2', { id: 'lobby-entra-titolo' }, 'Hai un codice?'),
      campoDelCodice,
      pulsanteEntra,
    );

  const form = el('form', {
    classe: 'lobby__form',
    novalidate: true,
    'aria-describedby': 'lobby-errore',
  },
    riquadroPrincipale,
    zonaErrore,
    el('div', { classe: 'lobby__colonne' }, riquadroColore, riquadroAltro),
  );

  // Invio del form: decide il pulsante premuto; con Invio dentro il nome vale
  // l'azione principale (entra se c'è un invito, altrimenti crea).
  const azionePrincipale = codiceUrl ? 'entra' : 'crea';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    invia((e.submitter && e.submitter.dataset.azione) || azionePrincipale);
  });
  // Invio dentro il codice vuol dire "entra", anche quando il pulsante
  // principale del modulo è "Crea una stanza".
  campoCodice.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    invia('entra');
  });

  // Gli errori di validazione locale passano dallo store come quelli del
  // server, così un render successivo non li cancella.
  function segnaErrore(campo, messaggio) {
    dispatch({ tipo: 'ui:errore', errore: { codice: 'VALIDAZIONE', messaggio, campo } });
  }

  function invia(azione) {
    const nome = normalizzaNome(campoNome.value);
    const coloreScelto = form.querySelector('input[name="colore"]:checked');
    const colore = coloreScelto ? coloreScelto.value : null;
    if (!nome) {
      segnaErrore('nome', `Scrivi un nome da 1 a ${NOME_MAX} caratteri.`);
      return;
    }
    if (azione === 'entra') {
      const codice = normalizzaCodice(campoCodice.value);
      if (!codice) {
        segnaErrore('codice', 'Il codice della stanza è fatto di 6 lettere o cifre, per esempio K7PQ2M.');
        return;
      }
      dispatch({ tipo: 'entraStanza', codice, nome, colore });
    } else {
      dispatch({ tipo: 'creaStanza', nome, colore });
    }
  }

  // Correggendo un campo l'errore che lo riguarda sparisce.
  form.addEventListener('input', (e) => {
    const t = e.target;
    if (t === campoCodice) {
      const pulito = campoCodice.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (pulito !== campoCodice.value) campoCodice.value = pulito;
    }
    if (t.getAttribute('aria-invalid') === 'true' || t.name === 'colore') {
      dispatch({ tipo: 'ui:pulisciErrore' });
      pulisciErrore(radice);
    }
  });

  radice.append(
    el('div', { classe: 'lobby__intestazione' },
      dadiEroe(),
      el('h1', { id: 'lobby-titolo', classe: 'lobby__titolo', tabindex: '-1', 'data-titolo-vista': true },
        'Monopoly online'),
      el('p', { classe: 'lobby__sottotitolo' },
        codiceUrl
          ? `Ti hanno invitato nella stanza ${codiceUrl}: scrivi il tuo nome ed entra.`
          : 'Compra, scambia e costruisci con i tuoi amici, fino a 6 giocatori.'),
    ),
    form,
  );
}

function aggiornaIngresso(radice, stato) {
  // Pulsanti bloccati mentre si attende la risposta del server.
  const occupato = Boolean(stato.lobby && stato.lobby.inAttesa);
  for (const b of radice.querySelectorAll('button[type="submit"]')) {
    b.disabled = occupato;
    b.setAttribute('aria-busy', String(occupato));
  }
  if (stato.errore) mostraErrore(radice, stato.errore);
  else pulisciErrore(radice);
}

/** Mostra un errore nella zona `role="alert"` e marca il campo interessato. */
function mostraErrore(radice, errore) {
  const zona = radice.querySelector('#lobby-errore');
  if (!zona) return;
  const testo = testoErrore(errore);
  const campo = errore.campo || (errore.dettagli && errore.dettagli.campo) || CAMPO_PER_ERRORE[errore.codice];
  const firma = `${errore.codice}|${testo}|${campo}`;
  if (zona.dataset.firma === firma) return; // già mostrato: niente annunci doppi
  zona.dataset.firma = firma;
  zona.textContent = testo;

  for (const n of radice.querySelectorAll('[aria-invalid]')) n.removeAttribute('aria-invalid');
  const bersaglio = campo === 'nome' ? radice.querySelector('#lobby-nome')
    : campo === 'codice' ? radice.querySelector('#lobby-codice')
      : campo === 'colore' ? radice.querySelector('input[name="colore"]:checked')
        : null;
  if (bersaglio) {
    // Con un link d'invito il codice sta dentro "Hai un altro codice?": se
    // l'errore lo riguarda, il riquadro si apre da solo.
    const ripiegato = bersaglio.closest('details');
    if (ripiegato) ripiegato.open = true;
    if (campo !== 'colore') bersaglio.setAttribute('aria-invalid', 'true');
    else radice.querySelector('#lobby-colore')?.setAttribute('aria-invalid', 'true');
    bersaglio.focus();
    if (typeof bersaglio.select === 'function') bersaglio.select();
  }
}

function pulisciErrore(radice) {
  const zona = radice.querySelector('#lobby-errore');
  if (!zona || !zona.dataset.firma) return;
  zona.textContent = '';
  delete zona.dataset.firma;
  for (const n of radice.querySelectorAll('[aria-invalid]')) n.removeAttribute('aria-invalid');
}

// ---------------------------------------------------------------------------
// Vista "sala": stanza in attesa dell'avvio
// ---------------------------------------------------------------------------

function costruisciSala(radice, dispatch) {
  const campoLink = el('input', {
    id: 'sala-link',
    classe: 'campo__input',
    type: 'text',
    readonly: true,
    'aria-label': 'Link da condividere',
    onfocus: (e) => e.target.select(),
  });

  const pulsanteCopia = el('button', {
    type: 'button',
    id: 'sala-copia',
    classe: 'pulsante pulsante--primario',
    onclick: async () => {
      const ok = await copiaTesto(campoLink.value, campoLink);
      const invito = radice.querySelector('#sala-invito');
      if (!ok && invito) {
        // Nella riga compatta il link non si vede: se la copia non riesce si
        // torna al riquadro intero, così lo si può selezionare a mano.
        invito.dataset.aperto = '1';
        mostraInvito(radice, false);
      } else if (document.activeElement === campoLink) {
        // La copia di riserva seleziona il campo: il focus torna sul pulsante.
        pulsanteCopia.focus();
      }
      dispatch({
        tipo: 'ui:toast',
        testo: ok ? 'Link copiato: incollalo nella chat con i tuoi amici.' : 'Non riesco a copiare: seleziona il link e copialo a mano.',
        livello: ok ? 'successo' : 'avviso',
      });
      if (ok) {
        pulsanteCopia.textContent = 'Copiato ✓';
        setTimeout(() => { pulsanteCopia.textContent = 'Copia link'; }, 2500);
      }
    },
  }, 'Copia link');

  // Su telefono il pannello di condivisione nativo è più comodo.
  const pulsanteCondividi = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
    ? el('button', {
      type: 'button',
      classe: 'pulsante pulsante--secondario',
      onclick: () => {
        navigator.share({
          title: 'Monopoly online',
          text: 'Giochiamo a Monopoly! Entra nella mia stanza:',
          url: campoLink.value,
        }).catch(() => { /* condivisione annullata */ });
      },
    }, 'Condividi…')
    : null;

  const pulsanteAvvia = el('button', {
    type: 'button',
    id: 'sala-avvia',
    classe: 'pulsante pulsante--primario pulsante--grande',
    'aria-describedby': 'sala-suggerimento',
    // La partita parte solo dalla finestra delle regole, che va compilata prima.
    onclick: () => dispatch({ tipo: 'ui:apriDialogo', dialogo: 'regole', dati: { avvia: true } }),
  }, 'Scegli le regole e avvia');

  // Regole della partita: le sceglie chi guida la stanza, le vedono tutti.
  const pulsanteRegole = el('button', {
    type: 'button',
    id: 'sala-cambia-regole',
    classe: 'pulsante pulsante--secondario',
    hidden: true,
    onclick: () => dispatch({ tipo: 'ui:apriDialogo', dialogo: 'regole', dati: { avvia: false } }),
  }, 'Scegli le regole');
  const riquadroRegole = el('section', { id: 'sala-regole', classe: 'scheda lobby__riquadro regola', 'aria-labelledby': 'sala-regole-titolo' },
    el('h2', { id: 'sala-regole-titolo' }, 'Regole della partita'),
    el('p', { id: 'sala-regole-stato', classe: 'regola__descrizione' }),
    el('ul', { id: 'sala-regole-elenco', classe: 'regola__elenco', role: 'list' }),
    pulsanteRegole,
  );

  // Avversari guidati dal computer: nome e colore li sceglie il server.
  const pulsanteBot = el('button', {
    type: 'button',
    id: 'sala-aggiungi-bot',
    classe: 'pulsante pulsante--secondario',
    hidden: true,
    onclick: () => dispatch({ tipo: 'aggiungiBot' }),
  }, 'Aggiungi un computer');

  const pulsanteEsci = el('button', {
    type: 'button',
    classe: 'pulsante pulsante--pericolo',
    onclick: () => dispatch({ tipo: 'esciStanza' }),
  }, 'Esci dalla stanza');

  radice.append(
    // In cima lo stato in chiaro: "Sala d'attesa" resta il titolo (piccolo),
    // la riga grande dice chi si aspetta e cosa succede adesso (statoSala).
    el('div', { classe: 'lobby__intestazione lobby__intestazione--sala' },
      el('h1', { id: 'lobby-titolo', classe: 'lobby__titolo', tabindex: '-1', 'data-titolo-vista': true },
        'Sala d\'attesa'),
      el('p', { id: 'sala-stato', classe: 'sala__stato', role: 'status' }),
      el('p', { id: 'sala-stato-dettaglio', classe: 'lobby__sottotitolo' }),
    ),
    el('div', { classe: 'sala' },
      el('section', { id: 'sala-invito', classe: 'scheda sala__codice', 'aria-labelledby': 'sala-codice-titolo' },
        el('h2', { id: 'sala-codice-titolo', classe: 'campo__etichetta' }, 'Codice della stanza'),
        el('p', { id: 'sala-codice', classe: 'sala__codice-valore' }),
        el('div', { classe: 'sala__link' }, campoLink, pulsanteCopia, pulsanteCondividi),
        el('p', { id: 'sala-nota-locale', classe: 'messaggio messaggio--avviso sala__nota', role: 'note', hidden: true },
          NOTA_LINK_LOCALE),
      ),
      el('section', { classe: 'scheda lobby__riquadro', 'aria-labelledby': 'sala-giocatori-titolo' },
        el('h2', { id: 'sala-giocatori-titolo' }, 'Giocatori'),
        el('ul', {
          id: 'sala-giocatori',
          classe: 'sala__giocatori',
          role: 'list',
          'aria-live': 'polite',
          'aria-relevant': 'additions removals',
        }),
        pulsanteBot,
      ),
      riquadroRegole,
      el('div', { classe: 'sala__comandi' },
        el('div', { classe: 'lobby__riquadro' },
          pulsanteAvvia,
          el('p', { id: 'sala-suggerimento', classe: 'sala__suggerimento' }),
        ),
        pulsanteEsci,
      ),
    ),
  );
}

/**
 * Lo stato della sala d'attesa detto in chiaro, per la riga in cima.
 *
 * @param {object} partita  Stato pubblico della stanza (fase `lobby`).
 * @param {string|null} mioId
 * @returns {{ testo: string, dettaglio: string, guido: boolean, piena: boolean, compatta: boolean }}
 *   `testo` è la riga grande, `dettaglio` quella piccola sotto; `guido` dice
 *   se sono io a guidare la stanza; `compatta` se codice e link vanno ridotti
 *   a una riga (non devo invitare nessuno: non guido la stanza, o è piena).
 */
export function statoSala(partita, mioId) {
  const giocatori = (partita && partita.giocatori) || [];
  const guida = giocatori.find((g) => g.id === partita.hostId) || null;
  // Guida la stanza chi l'ha creata, oppure l'admin (che quando c'è la guida lui).
  const guido = Boolean(mioId) && (partita.hostId === mioId || partita.adminId === mioId);
  const connessi = giocatori.filter((g) => g.connesso).length;
  const piena = giocatori.length >= MAX_GIOCATORI;
  const nomeGuida = guida ? guida.nome : 'chi guida la stanza';
  let testo;
  let dettaglio;
  if (guido) {
    if (connessi < MIN_GIOCATORI) {
      testo = `Servono almeno ${MIN_GIOCATORI} giocatori`;
      dettaglio = piena
        ? 'Aspetta che gli altri si ricolleghino: poi puoi avviare la partita.'
        : 'Manda il link a un amico, oppure aggiungi un avversario guidato dal computer.';
    } else if (piena) {
      testo = 'Ci siamo tutti: tocca a te avviare';
      dettaglio = 'Scegli le regole e avvia la partita.';
    } else {
      testo = `Siete in ${connessi}: puoi avviare la partita`;
      dettaglio = `Scegli le regole e avvia quando volete, oppure aspettate altri giocatori (fino a ${MAX_GIOCATORI}).`;
    }
  } else if (piena) {
    testo = `Ci siamo tutti: aspettiamo ${nomeGuida}`;
    dettaglio = 'La partita comincia appena la avvia.';
  } else {
    testo = `Aspettiamo altri giocatori: ${giocatori.length} di ${MAX_GIOCATORI}`;
    dettaglio = `La partita comincia quando ${nomeGuida} la avvia.`;
  }
  return { testo, dettaglio, guido, piena, compatta: !guido || piena };
}

/**
 * Avviso sotto il link quando punta a questo stesso computer. Due frasi
 * semplici: i dettagli (rete di casa, gioco via Internet) stanno nel README.
 */
export const NOTA_LINK_LOCALE = 'Questo link funziona solo su questo computer: i tuoi amici non riuscirebbero ad aprirlo. '
  + 'Per invitarli, apri il gioco dall\'indirizzo di rete che compare all\'avvio '
  + '(per esempio http://192.168.1.20:3000) e copia il link da lì.';

/**
 * Riquadro dell'invito intero (codice grande, link, pulsanti) oppure ridotto a
 * una riga: «Stanza K7PQ2M», «Copia link», «Condividi…» (base.css,
 * `.sala__codice--compatta`). Nella riga il campo del link non si vede e non
 * prende il Tab, ma resta nella pagina: serve alla copia di riserva.
 */
function mostraInvito(radice, compatta) {
  const invito = radice.querySelector('#sala-invito');
  if (!invito || invito.classList.contains('sala__codice--compatta') === compatta) return;
  invito.classList.toggle('sala__codice--compatta', compatta);
  radice.querySelector('#sala-codice-titolo').textContent = compatta ? 'Stanza' : 'Codice della stanza';
  const campoLink = radice.querySelector('#sala-link');
  if (compatta) campoLink.setAttribute('tabindex', '-1');
  else campoLink.removeAttribute('tabindex');
  // Chi non deve invitare nessuno non ha bisogno di un pulsante in evidenza.
  const copia = radice.querySelector('#sala-copia');
  copia.classList.toggle('pulsante--primario', !compatta);
  copia.classList.toggle('pulsante--secondario', compatta);
}

/**
 * Mette `voci` dentro `lista` toccando solo i nodi che escono o entrano: prima
 * toglie quelli che non ci sono più, poi inserisce i nuovi al loro posto. Chi
 * resta non viene spostato (uno spostamento sarebbe annunciato come un
 * ingresso e farebbe ripartire le animazioni).
 */
function riordina(lista, voci) {
  const restano = new Set(voci);
  for (const nodo of [...lista.childNodes]) {
    if (!restano.has(nodo)) nodo.remove();
  }
  let cursore = lista.firstChild;
  for (const voce of voci) {
    if (voce === cursore) cursore = cursore.nextSibling;
    else lista.insertBefore(voce, cursore);
  }
}

function aggiornaSala(radice, stato, dispatch) {
  const partita = stato.partita;
  const mioId = stato.io && stato.io.giocatoreId;
  const giocatori = partita.giocatori || [];
  const host = giocatori.find((g) => g.id === partita.hostId);
  const sala = statoSala(partita, mioId);
  const sonoHost = sala.guido;
  const connessi = giocatori.filter((g) => g.connesso).length;

  // Stato in chiaro, in cima.
  const nodoStato = radice.querySelector('#sala-stato');
  if (nodoStato.textContent !== sala.testo) nodoStato.textContent = sala.testo;
  const nodoDettaglio = radice.querySelector('#sala-stato-dettaglio');
  if (nodoDettaglio.textContent !== sala.dettaglio) nodoDettaglio.textContent = sala.dettaglio;

  // Codice e link: grandi solo per chi deve ancora invitare qualcuno.
  const compatta = sala.compatta && !radice.querySelector('#sala-invito').dataset.aperto;
  mostraInvito(radice, compatta);
  const codice = partita.codice || (stato.io && stato.io.codice) || '';
  const nodoCodice = radice.querySelector('#sala-codice');
  if (nodoCodice.textContent !== codice) {
    nodoCodice.textContent = codice;
    nodoCodice.setAttribute('aria-label', `Codice ${codice.split('').join(' ')}`);
  }
  const link = (stato.lobby && stato.lobby.link) || linkStanza(codice);
  const campoLink = radice.querySelector('#sala-link');
  if (campoLink.value !== link) campoLink.value = link;
  const notaLocale = radice.querySelector('#sala-nota-locale');
  // L'avviso sul link che funziona solo qui serve a chi sta invitando.
  if (notaLocale) notaLocale.hidden = compatta || !linkSoloLocale(link);

  // Elenco giocatori (di focalizzabile c'è solo «Togli», accanto ai computer e
  // per chi guida). Le righe che non cambiano restano gli stessi nodi: così l'elenco `aria-live` annuncia solo
  // chi entra o esce, e solo la riga di chi è appena entrato fa l'animazione
  // d'ingresso (base.css, `.sala__giocatore--nuovo`).
  const lista = radice.querySelector('#sala-giocatori');
  let spostaFocus = false;
  const firma = JSON.stringify([giocatori.map((g) => [g.id, g.nome, g.colore, g.connesso, g.bot]), partita.hostId, mioId, sonoHost]);
  if (lista.dataset.firma !== firma) {
    // Al primo disegno entra tutta la vista insieme: nessuna riga è "nuova".
    const giaDisegnata = Boolean(lista.dataset.firma);
    const avevaFocus = lista.contains(document.activeElement);
    lista.dataset.firma = firma;
    const righe = new Map();
    const postiLiberi = [];
    for (const nodo of [...lista.children]) {
      if (nodo.dataset.giocatore) righe.set(nodo.dataset.giocatore, nodo);
      else postiLiberi.push(nodo);
    }
    const voci = giocatori.map((g) => {
      const guida = g.id === partita.hostId;
      const io = g.id === mioId;
      const firmaRiga = JSON.stringify([g.nome, g.colore, g.connesso, guida, io, Boolean(g.bot), sonoHost]);
      const vecchia = righe.get(String(g.id));
      if (vecchia && vecchia.dataset.firma === firmaRiga) return vecchia;
      const etichette = [];
      if (guida) etichette.push(el('span', { classe: 'etichetta etichetta--host' }, ETICHETTA_GUIDA));
      if (io) etichette.push(el('span', { classe: 'etichetta etichetta--io' }, 'tu'));
      if (g.bot) etichette.push(el('span', { classe: 'etichetta' }, 'computer'));
      if (!g.connesso) etichette.push(el('span', { classe: 'etichetta' }, 'disconnesso'));
      if (g.bot && sonoHost) {
        etichette.push(el('button', {
          type: 'button',
          classe: 'sala__togli',
          'aria-label': `Togli ${g.nome}`,
          onclick: () => dispatch({ tipo: 'cacciaGiocatore', giocatoreId: g.id }),
        }, 'Togli'));
      }
      const colore = COLORI.find((c) => c.valore === g.colore);
      return el('li', {
        classe: `sala__giocatore${io ? ' sala__giocatore--io' : ''}${g.connesso ? '' : ' sala__giocatore--disconnesso'}`
          + `${giaDisegnata && !vecchia ? ' sala__giocatore--nuovo' : ''}`,
        stile: `--colore: ${g.colore}`,
        dataset: { giocatore: String(g.id), firma: firmaRiga },
      },
        el('span', { classe: 'pedina-colore', stile: `--colore: ${g.colore}`, 'aria-hidden': 'true' }),
        el('span', { classe: 'sala__nome' }, g.nome),
        el('span', { classe: 'visivamente-nascosto' }, colore ? `, pedina ${colore.nome.toLowerCase()}` : ''),
        el('span', { classe: 'sala__etichette' }, etichette),
      );
    });
    for (let i = giocatori.length; i < MAX_GIOCATORI; i += 1) {
      voci.push(postiLiberi.shift()
        || el('li', { classe: 'sala__posto-libero', 'aria-hidden': 'true' }, 'Posto libero'));
    }
    riordina(lista, voci);
    // Tolto il computer su cui stava il focus: si riparte dal pulsante per aggiungerne.
    if (avevaFocus && !lista.contains(document.activeElement)) spostaFocus = true;
    const titolo = radice.querySelector('#sala-giocatori-titolo');
    titolo.textContent = `Giocatori (${giocatori.length} di ${MAX_GIOCATORI})`;
  }

  const pulsanteBot = radice.querySelector('#sala-aggiungi-bot');
  pulsanteBot.hidden = !sonoHost || giocatori.length >= MAX_GIOCATORI;
  pulsanteBot.disabled = stato.connessione !== 'connesso';
  if (spostaFocus && !pulsanteBot.hidden) pulsanteBot.focus();

  // Avvio: solo chi guida la stanza, con almeno 2 giocatori connessi. Lo stato
  // è già scritto in cima: qui resta soltanto il motivo del pulsante spento.
  const pulsanteAvvia = radice.querySelector('#sala-avvia');
  const suggerimento = radice.querySelector('#sala-suggerimento');
  const occupato = Boolean(stato.lobby && stato.lobby.inAttesa);
  pulsanteAvvia.hidden = !sonoHost;
  aggiornaRegole(radice, partita, sonoHost, host);
  pulsanteAvvia.disabled = !sonoHost || connessi < MIN_GIOCATORI || occupato || stato.connessione !== 'connesso';
  let testo = '';
  if (sonoHost && connessi < MIN_GIOCATORI) {
    testo = `Per avviare servono almeno ${MIN_GIOCATORI} giocatori connessi.`;
  } else if (sonoHost && stato.connessione !== 'connesso') {
    testo = 'Sei offline: potrai avviare appena torna la connessione.';
  }
  if (suggerimento.textContent !== testo) suggerimento.textContent = testo;
  suggerimento.hidden = !testo;
}

// Rotazione del cubo che mostra la faccia n (le stesse facce di tabellone.css).
const GIRO_FACCIA = { 1: [0, 0], 2: [-90, 0], 3: [0, -90], 4: [0, 90], 5: [90, 0], 6: [180, 0] };
const DURATA_LANCIO_EROE = 760;
// Il cubo resta un po' girato: si vedono anche il sopra e un fianco.
const POSA_EROE = 'rotateX(-22deg) rotateY(-26deg)';

/**
 * Due dadi sopra il titolo: girano piano finché non li tocchi, poi si lanciano
 * davvero (un lancio per gioco, non conta per nessuna partita). Sono gli
 * stessi cubi del tabellone (tabellone.css).
 */
function dadiEroe() {
  const dado = () => {
    const cubo = el('span', { classe: 'dado__cubo' });
    for (let n = 1; n <= 6; n += 1) {
      cubo.append(el('span', { classe: `dado__faccia dado__faccia--${n}` },
        Array.from({ length: n }, () => el('i'))));
    }
    return el('span', { classe: 'dado' }, cubo);
  };
  const dadi = [dado(), dado()];
  const esito = el('p', { classe: 'eroe__esito', role: 'status' }, 'Toccali per lanciarli');
  const lancio = el('button', {
    type: 'button',
    classe: 'eroe-dadi',
    'aria-label': 'Lancia i dadi, solo per gioco',
  }, dadi);

  let giri = 0;
  let timer = null;
  lancio.addEventListener('click', () => {
    const valori = dadi.map(() => 1 + Math.floor(Math.random() * 6));
    giri += 2;
    lancio.classList.remove('eroe-dadi--lancio');
    void lancio.offsetWidth; // riavvia il salto
    const primo = !lancio.classList.contains('eroe-dadi--lanciati');
    lancio.classList.add('eroe-dadi--lanciati', 'eroe-dadi--lancio');
    dadi.forEach((d, k) => {
      const cubo = d.firstElementChild;
      if (primo) {
        // Dal giro lento alla posa di partenza senza transizione: così il
        // primo lancio fa i suoi giri interi come i successivi.
        cubo.style.transition = 'none';
        cubo.style.transform = `${POSA_EROE} rotateX(0deg) rotateY(0deg)`;
        void cubo.offsetWidth;
        cubo.style.transition = '';
      }
      const [x, y] = GIRO_FACCIA[valori[k]];
      cubo.style.transform = `${POSA_EROE} rotateX(${x + giri * 360}deg) rotateY(${y + giri * 360}deg)`;
    });
    suoni.dadi();
    esito.textContent = '\u00a0';
    esito.classList.remove('eroe__esito--doppio');
    clearTimeout(timer);
    timer = setTimeout(() => {
      lancio.classList.remove('eroe-dadi--lancio');
      const doppio = valori[0] === valori[1];
      esito.classList.toggle('eroe__esito--doppio', doppio);
      esito.textContent = doppio
        ? `Doppio ${valori[0]}: in partita rilanceresti`
        : `${valori[0]} e ${valori[1]}: avanzeresti di ${valori[0] + valori[1]}`;
    }, DURATA_LANCIO_EROE);
  });
  return el('div', { classe: 'eroe' }, lancio, esito);
}

/** Riepilogo delle regole nella sala d'attesa: le varianti scelte e chi le decide. */
function aggiornaRegole(radice, partita, sonoHost, host) {
  const impostate = Boolean(partita.regoleImpostate);
  const regole = partita.regole || {};
  const voci = REGOLE.map((def) => {
    const valore = Object.hasOwn(regole, def.chiave) ? regole[def.chiave] : def.predefinito;
    const v = def.valori.find((x) => x.valore === valore) || def.valori[0];
    return { titolo: def.titolo, etichetta: v.etichetta, variante: valore !== def.predefinito };
  });
  const elenco = radice.querySelector('#sala-regole-elenco');
  const firma = JSON.stringify([impostate, voci]);
  if (elenco.dataset.firma !== firma) {
    elenco.dataset.firma = firma;
    elenco.replaceChildren(...voci.map((v) => el('li', { classe: `regola__voce${v.variante ? ' regola__voce--variante' : ''}` },
      el('span', { classe: 'regola__titolo' }, v.titolo),
      el('span', { classe: 'regola__valore' }, v.etichetta))));
  }
  const stato = radice.querySelector('#sala-regole-stato');
  let testo;
  if (impostate) testo = sonoHost ? 'Le hai scelte tu: puoi cambiarle fino all\'avvio.' : `Le ha scelte ${host ? host.nome : 'chi guida la stanza'}.`;
  else testo = sonoHost ? 'Non le hai ancora scelte: si sceglie prima di avviare (sotto ci sono le regole classiche).' : `${host ? host.nome : 'Chi guida la stanza'} non le ha ancora scelte: per ora valgono le regole classiche.`;
  if (stato.textContent !== testo) stato.textContent = testo;
  const pulsante = radice.querySelector('#sala-cambia-regole');
  pulsante.hidden = !sonoHost;
  pulsante.textContent = impostate ? 'Cambia le regole' : 'Scegli le regole';
}

/** Link d'invito ricostruito dalla pagina corrente (se il server non l'ha dato). */
export function linkStanza(codice) {
  if (!codice) return '';
  const base = typeof location !== 'undefined' ? location.origin : '';
  return `${base}/?stanza=${encodeURIComponent(codice)}`;
}

/** Vero se il link punta a questo stesso computer (localhost): gli amici non potrebbero aprirlo. */
export function linkSoloLocale(link) {
  try {
    const host = new URL(link).hostname.toLowerCase();
    return host === 'localhost' || host === '[::1]' || host === '::1' || host.startsWith('127.');
  } catch {
    return false;
  }
}

/**
 * Copia un testo negli appunti. Usa l'API Clipboard e, se non disponibile
 * (es. pagina servita in http su un indirizzo di rete locale), ripiega sulla
 * selezione di un campo + execCommand.
 *
 * @returns {Promise<boolean>}
 */
export async function copiaTesto(testo, campo) {
  try {
    if (navigator.clipboard && globalThis.isSecureContext) {
      await navigator.clipboard.writeText(testo);
      return true;
    }
  } catch {
    /* si prova il metodo alternativo */
  }
  try {
    if (campo) {
      campo.focus();
      campo.select();
      // eslint-disable-next-line deprecation/deprecation
      return document.execCommand('copy');
    }
  } catch {
    /* niente da fare */
  }
  return false;
}
