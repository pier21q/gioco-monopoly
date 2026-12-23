/**
 * client/js/racconto.js
 *
 * Il racconto della partita nella finestra finale: il grafico dei patrimoni,
 * l'affare migliore e l'affitto più caro. I dati li raccoglie il server durante
 * la partita (server/gioco/storia.js) e arrivano in `partita.racconto` solo a
 * partita finita; se mancano (partita salvata da una versione precedente) la
 * finestra mostra la classifica come prima.
 *
 * Il grafico sta su un foglio avorio: i colori delle pedine sul feltro verde
 * scuro non si leggerebbero. Siccome li scelgono i giocatori, e blu e viola si
 * somigliano, ogni linea finisce con la sigla della pedina, come sul tabellone.
 */

import { CASELLE } from '/dati/tabellone.js';
import { aChi, el, euro, giocatoreDa, sigleGiocatori, testoSu } from '/js/dialoghi.js';

// Due disegni, non uno rimpicciolito: sul telefono le scritte resterebbero illeggibili.
const MISURE = { largo: [560, 270], stretto: [336, 230] };
const MARGINI = { sopra: 16, destra: 20, sotto: 26, sinistra: 50 };
const RAGGIO = 10;
const NS = 'http://www.w3.org/2000/svg';

/** Il passo "tondo" (1, 2, 2,5 o 5 per una potenza di dieci) che divide `massimo` in 3–5 parti. */
export function passoTondo(massimo) {
  const grezzo = Math.max(1, massimo) / 5;
  const base = 10 ** Math.floor(Math.log10(grezzo));
  return [1, 2, 2.5, 5, 10].map((k) => k * base).find((p) => p >= grezzo) || grezzo;
}

/**
 * Dai punti del server alle linee da disegnare: una per giocatore, fino al
 * turno in cui esce (il primo patrimonio a zero, che si disegna).
 * @returns {{ linee: {id: string, punti: {turno: number, valore: number}[]}[], turni: number[], massimo: number, passo: number }}
 */
export function lineePatrimoni(racconto, giocatori) {
  const punti = (racconto && racconto.punti) || [];
  const falliti = new Set((giocatori || []).filter((g) => g.fallito).map((g) => g.id));
  const linee = (giocatori || []).map((g) => {
    const suoi = [];
    for (const p of punti) {
      const valore = p.valori[g.id];
      if (!Number.isFinite(valore)) continue;
      suoi.push({ turno: p.turno, valore });
      if (valore === 0 && falliti.has(g.id)) break;
    }
    return { id: g.id, punti: suoi };
  }).filter((l) => l.punti.length > 0);
  const alto = Math.max(1, ...linee.flatMap((l) => l.punti.map((p) => p.valore)));
  const passo = passoTondo(alto);
  return { linee, turni: punti.map((p) => p.turno), massimo: Math.ceil(alto / passo) * passo, passo };
}

/** I patrimoni al punto `k` del grafico, dal più ricco: { id, valore } (null per chi era già fuori). */
export function patrimoniAl(racconto, giocatori, k) {
  const punti = racconto.punti;
  const falliti = new Set(giocatori.filter((g) => g.fallito).map((g) => g.id));
  return giocatori.map((g) => {
    const valore = punti[k].valori[g.id] || 0;
    return { id: g.id, valore: valore === 0 && falliti.has(g.id) ? null : valore };
  }).sort((a, b) => (b.valore ?? -1) - (a.valore ?? -1));
}

/** Le due frasi del racconto: [{ titolo, valore, testo }], senza quelle di cui mancano i dati. */
export function fatti(racconto, giocatori, mio) {
  const chi = (id) => {
    const g = giocatori.find((x) => x.id === id);
    return id === mio ? 'tu' : (g ? g.nome : 'un giocatore');
  };
  const nome = (i) => (CASELLE[i] ? CASELLE[i].nome : 'una casella');
  const out = [];
  const a = racconto && racconto.affare;
  if (a) {
    const netto = a.incassato - a.speso;
    const volte = a.volte === 1 ? 'un affitto' : `${a.volte} affitti`;
    out.push({
      titolo: 'Affare migliore',
      valore: nome(a.casella),
      testo: `${a.giocatoreId === mio ? 'L’hai avuta tu' : `L’ha avuta ${chi(a.giocatoreId)}`}: ${volte} per ${euro(a.incassato)}, con ${euro(a.speso)} spesi tra acquisto e case`
        + `${netto >= 0 ? `. Guadagno: ${euro(netto)}.` : '. Nessuna proprietà ha ripagato la spesa: questa ci è andata più vicino.'}`,
    });
  }
  const f = racconto && racconto.affitto;
  if (f) {
    const pagante = f.daId === mio ? 'Lo dovevi tu' : `Lo doveva ${chi(f.daId)}`;
    const aQuale = f.aId === mio ? 'a te' : aChi(chi(f.aId));
    out.push({
      titolo: 'Affitto più caro',
      valore: euro(f.importo),
      testo: `${pagante} ${aQuale} per ${nome(f.casella)}, al turno ${f.turno}${f.fatale ? ': è costato la bancarotta' : ''}.`,
    });
  }
  return out;
}

function svg(tag, attributi, ...figli) {
  const nodo = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attributi || {})) if (v != null) nodo.setAttribute(k, String(v));
  nodo.append(...figli.filter(Boolean));
  return nodo;
}

/**
 * Il grafico con il suo cursore: trascinandolo (o passando sul grafico, o con
 * le frecce) la legenda mostra i patrimoni di quel turno.
 */
function grafico(p, racconto) {
  const { linee, turni, massimo, passo } = lineePatrimoni(racconto, p.giocatori);
  const sigle = sigleGiocatori(p.giocatori);
  const stretto = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 40rem)').matches;
  const [LARGO, ALTO] = stretto ? MISURE.stretto : MISURE.largo;
  const primo = turni[0];
  const ultimo = turni[turni.length - 1];
  const x = (t) => MARGINI.sinistra + ((t - primo) / Math.max(1, ultimo - primo)) * (LARGO - MARGINI.sinistra - MARGINI.destra);
  const y = (v) => ALTO - MARGINI.sotto - (v / massimo) * (ALTO - MARGINI.sopra - MARGINI.sotto);

  const griglia = svg('g', { class: 'grafico__griglia' });
  for (let v = 0; v <= massimo; v += passo) {
    griglia.append(svg('line', { x1: MARGINI.sinistra, x2: LARGO - MARGINI.destra, y1: y(v), y2: y(v) }));
    const t = svg('text', { x: MARGINI.sinistra - 8, y: y(v) + 4, 'text-anchor': 'end' });
    t.textContent = euro(v).replace(/\s*€$/, '');
    griglia.append(t);
  }
  const meta = Math.round((primo + ultimo) / 2);
  for (const [t, ancora] of [[primo, 'start'], [meta, 'middle'], [ultimo, 'end']]) {
    const nodo = svg('text', { x: x(t), y: ALTO - 6, 'text-anchor': ancora });
    nodo.textContent = t === primo ? 'inizio' : (t === ultimo ? 'fine' : `turno ${t}`);
    griglia.append(nodo);
  }

  const cursore = svg('line', { class: 'grafico__cursore', y1: MARGINI.sopra, y2: ALTO - MARGINI.sotto });
  const tracce = svg('g', { class: 'grafico__linee' });
  const segni = svg('g', { class: 'grafico__segni' });
  const messi = [];
  for (const l of linee) {
    const g = giocatoreDa(p, l.id);
    tracce.append(svg('polyline', { points: l.punti.map((q) => `${x(q.turno).toFixed(1)},${y(q.valore).toFixed(1)}`).join(' '), style: `--colore: ${g.colore}` }));
    const fine = l.punti[l.punti.length - 1];
    const cx = x(fine.turno);
    // Due uscite vicine: il secondo segno sale quanto basta per non coprire il
    // primo, e un filo lo lega al punto vero.
    const vero = y(fine.valore);
    let cy = vero;
    while (messi.some((m) => Math.hypot(m.cx - cx, m.cy - cy) < RAGGIO * 2 + 2) && cy > MARGINI.sopra) cy -= 4;
    messi.push({ cx, cy });
    if (cy !== vero) tracce.append(svg('line', { class: 'grafico__filo', x1: cx, x2: cx, y1: vero, y2: cy }));
    const sigla = svg('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', style: `fill: ${testoSu(g.colore)}` });
    sigla.textContent = sigle.get(l.id) || '?';
    segni.append(svg('circle', { cx, cy, r: RAGGIO, style: `--colore: ${g.colore}` }), sigla);
  }
  const disegno = svg('svg', { class: 'grafico__disegno', viewBox: `0 0 ${LARGO} ${ALTO}`, 'aria-hidden': 'true', focusable: 'false' },
    griglia, cursore, tracce, segni);

  const quando = el('span', { class: 'grafico__quando' });
  const legenda = el('ul', { class: 'grafico__legenda', role: 'list' });
  const barra = el('input', {
    type: 'range', class: 'grafico__barra', min: 0, max: turni.length - 1, step: 1, value: turni.length - 1,
    'aria-label': 'Turno da guardare nel grafico',
  });
  const mostra = (k) => {
    const turno = turni[k];
    cursore.setAttribute('x1', x(turno));
    cursore.setAttribute('x2', x(turno));
    const valori = patrimoniAl(racconto, p.giocatori, k);
    const etichetta = k === turni.length - 1 ? 'Alla fine' : (turno === 0 ? 'All’inizio' : `Turno ${turno}`);
    quando.textContent = etichetta;
    const testi = valori.map((v) => ({ g: giocatoreDa(p, v.id), testo: v.valore === null ? 'fuori' : euro(v.valore) }));
    legenda.replaceChildren(...testi.map(({ g, testo }) => el('li', { class: 'grafico__voce' },
      el('span', { class: 'grafico__sigla', 'aria-hidden': 'true', text: sigle.get(g.id) || '?', style: { '--colore': g.colore, color: testoSu(g.colore) } }),
      el('span', { class: 'grafico__nome', text: g.nome }),
      el('span', { class: 'grafico__valore', text: testo }))));
    barra.setAttribute('aria-valuetext', `${etichetta}: ${testi.map(({ g, testo }) => `${g.nome} ${testo}`).join(', ')}`);
  };
  const vai = (k) => {
    barra.value = String(k);
    mostra(k);
  };
  barra.addEventListener('input', () => mostra(Number(barra.value)));
  // Il puntatore sul grafico sceglie il turno più vicino; con il dito la pagina scorre comunque in verticale.
  const segui = (e) => {
    const r = disegno.getBoundingClientRect();
    if (!r.width) return;
    const t = primo + (((e.clientX - r.left) / r.width) * LARGO - MARGINI.sinistra)
      / (LARGO - MARGINI.sinistra - MARGINI.destra) * (ultimo - primo);
    let k = 0;
    turni.forEach((v, i) => { if (Math.abs(v - t) < Math.abs(turni[k] - t)) k = i; });
    vai(k);
  };
  disegno.addEventListener('pointermove', segui);
  disegno.addEventListener('pointerdown', segui);
  disegno.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') vai(turni.length - 1); });
  mostra(turni.length - 1);

  return el('figure', { class: 'grafico' },
    el('figcaption', { class: 'grafico__titolo' }, el('span', { text: 'Patrimoni in euro' }), quando),
    disegno, barra, legenda);
}

/** I nodi del racconto per la finestra finale; vuoto se il server non lo ha mandato. */
export function racconto(p, mio) {
  const r = p && p.racconto;
  if (!r || !Array.isArray(r.punti) || r.punti.length < 2) return [];
  const voci = fatti(r, p.giocatori, mio);
  return [
    el('h3', { class: 'sottotitolo', text: 'Com’è andata' }),
    grafico(p, r),
    voci.length ? el('dl', { class: 'fatti' }, voci.map((f) => el('div', { class: 'fatti__voce' },
      el('dt', { text: f.titolo }),
      el('dd', { class: 'fatti__valore', text: f.valore }),
      el('dd', { class: 'fatti__testo', text: f.testo })))) : null,
  ];
}
