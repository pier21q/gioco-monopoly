# INTERFACCE — contratti condivisi del Monopoly online

Questo documento è la fonte di verità per tutto ciò che attraversa un confine
tra moduli: forma dello stato, API del motore, protocollo WebSocket, moduli del
client e dati statici. Chi modifica un contratto aggiorna prima questo file.

Indice

0. Convenzioni generali (moduli, denaro, codici stanza, identificatori)
1. Stato di partita (`StatoPartita`) in JSON
2. API del motore (`server/gioco/motore.js`, `scambi.js`, `bancarotta.js`)
3. Protocollo WebSocket e rotte HTTP (`server/index.js`, `stanze.js`, `protocollo.js`)
4. Moduli del client (`client/`)
5. Dati statici condivisi (`tabellone.js`, `carte.js`)
6. Eventi di gioco
7. Codici di errore
8. Regole implementate e semplificazioni dichiarate

---

## 0. Convenzioni generali

### 0.1 Tecnologie e sistema di moduli

| Ambito | Scelta |
|---|---|
| Runtime server | Node.js **>= 20**, nessun transpiler, nessun bundler |
| Moduli server | **CommonJS** (`'use strict'`, `require`, `module.exports`). In `package.json` **non** c'è `"type": "module"`. |
| Dipendenze | **una sola**: `ws` (WebSocket). File statici serviti con il modulo nativo `http`. |
| Client | HTML + CSS + JavaScript puro, **ES module nel browser** (`<script type="module">`), nessun build step |
| Test | `node:test` + `node:assert/strict`, file `tests/*.test.js`, comando `npm test` (= `node --test`, che li trova da solo) |
| Avvio | `npm start` (= `node server/index.js`) |

Variabili d'ambiente lette dal server (nessuna è un segreto; non serve `.env`; il file di `SALVATAGGIO` invece contiene i token di sessione ed è escluso da git):

| Variabile | Default | Significato |
|---|---|---|
| `PORT` | `3000` | porta HTTP/WebSocket |
| `HOST` | `0.0.0.0` | interfaccia di ascolto |
| `PUBLIC_URL` | l'host con cui il browser ha raggiunto il server | base del link condiviso (es. dietro un tunnel/proxy) |
| `ORIGINE_LIBERA` | non impostata | con `1` disattiva il controllo dell'`Origin` sul WebSocket (§3.5), utile solo dietro proxy che riscrivono l'host |
| `PROXY_FIDATO` | `1` su Render (variabile `RENDER`), altrimenti spenta | con `1` il server crede a `X-Forwarded-For`/`-Host`/`-Proto`; `0` la spegne anche su Render |
| `PROXY_INTESTAZIONE_IP` | `cf-connecting-ip` su Render, altrimenti non impostata | intestazione in cui il proxy scrive l'indirizzo vero del client (`index.intestazioneIp`); se manca vale l'ultimo indirizzo di `X-Forwarded-For` |
| `ADMIN_CHIAVE` | su Render generata (`generateValue`); in locale `.partite/chiave-admin`, creata al primo avvio | chiave del link da admin `/#admin=CHIAVE` (§3.7); è un segreto |
| `SALVATAGGIO` | `.partite/partite.json` (`0` in `render.yaml`) | file del salvataggio delle partite (`server/salvataggio.js`); `0` lo disattiva. Un file illeggibile non viene sovrascritto: `salvataggio.caricaSenzaPerdere` lo rinomina in `<file>.illeggibile-<data>` |

Se in futuro servissero segreti vanno in `.env` (già in `.gitignore`) e nel
repository entra solo `.env.example` con valori finti.

### 0.2 Struttura delle cartelle

```
package.json
INTERFACCE.md
server/
  index.js            avvio: http statico + WebSocket, smista i messaggi
  stanze.js           stanze (lobby, giocatori, token, stato di partita)
  protocollo.js       costanti, tipi di messaggio, validazione, codici errore
  gioco/
    motore.js         creaPartita / applicaAzione: regole del gioco, funzione pura
    scambi.js         proposta/accettazione scambi (usato dal motore)
    bancarotta.js     liquidazione e trasferimento beni (usato dal motore)
    tabellone.js      [claude-2] CASELLE, GRUPPI e costanti (dati puri)
    carte.js          [claude-2] PROBABILITA, IMPREVISTI (dati puri)
client/               [claude-2] web root servito su /
  index.html
  css/…
  js/app.js (entry + creaStore)  rete.js  lobby.js  tabellone.js  pannelli.js  dialoghi.js  racconto.js
tests/
```

### 0.3 Denaro

* Tutti gli importi sono **numeri interi in euro** (`Number`, mai stringhe, mai
  decimali, mai simboli). Esempio: `1500`, non `"1.500 €"` né `1500.0`.
* Il server non arrotonda mai a metà: ogni valore di regolamento è già intero
  (ipoteca = prezzo/2 è intero per tutte le caselle; interesse di disipoteca =
  ipoteca + 10% arrotondato per eccesso con `Math.ceil`).
* Un importo negativo in un **effetto carta** (`denaro`) significa "paga".
  In ogni altro punto (stato, azioni, eventi) gli importi sono sempre >= 0 e la
  direzione è data dai campi `daId`/`aId`.
* La formattazione (`1.500 €`) è compito esclusivo del client.

### 0.4 Codici stanza

* **6 caratteri maiuscoli**, generati dall'alfabeto
  `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (senza `I`, `O`, `0`, `1` per evitare
  ambiguità a voce). Esempio: `K7PQ2M`.
* Validazione in ingresso: regex `^[A-Z0-9]{6}$` dopo `trim()` e
  `toUpperCase()`; il server normalizza, il client può accettare minuscole.
* Il link condiviso è `PUBLIC_URL + '/?stanza=' + codice`, es.
  `http://localhost:3000/?stanza=K7PQ2M`.

### 0.5 Identificatori, tempi, colori, nomi

| Cosa | Formato | Esempio |
|---|---|---|
| `giocatoreId` | 8 caratteri `[a-z0-9]`, generato dal server, pubblico | `"a7k2x9pq"` |
| `token` | 32 caratteri hex, generato dal server, **segreto** del singolo client, mai nello stato | `"3f1a…"` |
| `scambio.id` | `"s" + contatore` per partita | `"s3"` |
| Timestamp | millisecondi Unix (`Date.now()`) | `1763204073000` |
| Indice casella | intero 0–39, Via = 0, senso orario | `11` |
| `colore` | stringa `#rrggbb` minuscola | `"#d62828"` |
| `nome` | 1–16 caratteri dopo `trim()`, unico nella stanza (case-insensitive) | `"Anna"` |

Palette consigliata per i giocatori (il server accetta qualunque `#rrggbb`
ma rifiuta un colore già preso nella stanza; se il colore manca ne assegna uno
libero da questa lista in ordine):

```
#d62828 rosso · #1d4ed8 blu · #1e8e3e verde · #f28c28 arancione
#7c3aed viola · #0891b2 azzurro · #db2777 rosa · #a16207 ocra
```

Esportata da `server/protocollo.js` come `COLORI_GIOCATORE`.

---

## 1. Stato di partita (`StatoPartita`)

Un unico oggetto JSON-serializzabile descrive **tutto** ciò che il client deve
sapere. Lo stesso shape è usato in lobby (campi di gioco a valori neutri) e in
partita. Il server invia sempre lo stato completo (non diff); il client
sostituisce il proprio.

```json
{
  "versione": 42,
  "codice": "K7PQ2M",
  "hostId": "a7k2x9pq",
  "fase": "mossa",
  "creataIl": 1763204073000,
  "aggiornataIl": 1763204099000,

  "giocatori": [
    {
      "id": "a7k2x9pq",
      "nome": "Anna",
      "colore": "#d62828",
      "denaro": 1340,
      "posizione": 11,
      "inPrigione": false,
      "turniInPrigione": 0,
      "cartePrigione": 1,
      "connesso": true,
      "fallito": false
    },
    {
      "id": "b3m8w1zt",
      "nome": "Bruno",
      "colore": "#1d4ed8",
      "denaro": 1500,
      "posizione": 0,
      "inPrigione": false,
      "turniInPrigione": 0,
      "cartePrigione": 0,
      "connesso": false,
      "fallito": false
    }
  ],

  "turno": {
    "giocatoreId": "a7k2x9pq",
    "numero": 7,
    "doppiConsecutivi": 0
  },
  "dadi": [5, 6],

  "proprieta": {
    "1":  { "proprietario": "a7k2x9pq", "caseCostruite": 2, "ipotecata": false },
    "3":  { "proprietario": "a7k2x9pq", "caseCostruite": 2, "ipotecata": false },
    "5":  { "proprietario": null,       "caseCostruite": 0, "ipotecata": false },
    "6":  { "proprietario": "b3m8w1zt", "caseCostruite": 0, "ipotecata": true  },
    "…":  "una voce per ciascuna delle 28 caselle acquistabili"
  },
  "caseDisponibili": 28,
  "alberghiDisponibili": 12,

  "asta": null,
  "scambio": null,
  "debito": null,

  "mazzi": { "probabilita": ["P03", "P11", "P01"], "imprevisti": ["I07", "I02"] },

  "log": [
    {
      "t": 1763204099000,
      "tipo": "affitto",
      "giocatoreId": "a7k2x9pq",
      "testo": "Anna paga 50 € a Bruno per Via Accademia",
      "dati": { "daId": "a7k2x9pq", "aId": "b3m8w1zt", "casella": 11, "importo": 50 }
    }
  ],
  "vincitoreId": null
}
```

### 1.1 Campi di testa

| Campo | Tipo | Note |
|---|---|---|
| `versione` | intero | parte da 0, +1 a ogni `applicaAzione` riuscita e a ogni cambio in lobby. Il client ignora stati con versione < quella corrente. |
| `codice` | stringa | codice stanza (§0.4) |
| `hostId` | `giocatoreId` | chi può avviare la partita. Se l'host esce in lobby, passa al primo giocatore rimasto. |
| `fase` | enum | vedi §1.2 |
| `creataIl`, `aggiornataIl` | timestamp | |
| `vincitoreId` | `giocatoreId` \| `null` | valorizzato solo in `finePartita` |

### 1.2 Fasi

| `fase` | Significato | Azioni ammesse (chi) |
|---|---|---|
| `lobby` | partita non iniziata; `turno.giocatoreId` è `null`, `dadi` è `null`, denaro 0 | nessuna azione di gioco; messaggi `entraStanza`, `impostaRegole`, `avviaPartita`, `esciStanza` |
| `ordine` | lancio iniziale per decidere chi comincia (§1.9 ter); `turno.giocatoreId` è chi deve lanciare, `turno.numero` 0 | `lanciaDadi` (chi è di turno) · `abbandona` (tutti); ogni altra azione → `FASE_ERRATA` |
| `daLanciare` | il giocatore di turno deve lanciare (o, se in prigione, scegliere come uscire) | `lanciaDadi`, `pagaCauzione`, `usaCartaPrigione` (turno) · gestione (§2.4) |
| `mossa` | lancio fatto e casella risolta; il giocatore può gestire proprietà e poi chiudere il turno | `finisciTurno` (turno) · gestione |
| `daDecidereAcquisto` | il giocatore di turno è su una casella libera | `compra`, `rifiutaAcquisto` (turno) · gestione |
| `lancioAffitto` | la carta "società più vicina" ha portato il giocatore di turno su una società altrui: deve lanciare i dadi per l'affitto (`lancioAffitto: { giocatoreId, casella, creditoreId, moltiplicatore }`, `null` nelle altre fasi) | `lanciaDadi` (turno): i dadi finiscono in `stato.dadi`, il doppio non conta, la pedina non si muove, si paga `moltiplicatore × totale` al proprietario di adesso; poi `mossa` o `daLanciare` · niente gestione finché non lancia |
| `asta` | asta in corso per `asta.casella` | `offertaAsta`, `passaAsta` (ogni partecipante) · `vendiCasa`, `ipoteca` (ogni partecipante) |
| `debito` | `debito.giocatoreId` deve pagare `debito.importo` e non ha liquidità | `vendiCasa`, `ipoteca`, `dichiaraBancarotta` (debitore) · `proponiScambio` (chiunque: anche il creditore può offrire uno scambio al debitore) · `accettaScambio`/`rifiutaScambio` (destinatario) |
| `finePartita` | resta un solo giocatore non fallito | nessuna |

In ogni fase di gioco (non in `lobby` né in `finePartita`) ogni giocatore non
fallito può inoltre inviare `abbandona` (§2.4).

Con un **doppio** (e senza finire in prigione) la fase torna a `daLanciare`
per lo stesso giocatore, con `turno.doppiConsecutivi` incrementato; al terzo
doppio consecutivo il giocatore va in prigione e la fase è `mossa`.

### 1.3 Giocatori

Array **nell'ordine di turno** (fissato all'avvio; con `opzioni.ordineCasuale`
viene mescolato). Il turno passa al prossimo giocatore con `fallito: false`.

| Campo | Tipo | Note |
|---|---|---|
| `id` | `giocatoreId` | |
| `nome` | stringa | |
| `colore` | `#rrggbb` | |
| `denaro` | intero >= 0 | può scendere a 0 ma mai sotto: se manca liquidità si entra in `debito` |
| `posizione` | 0–39 | in prigione è sempre `10` |
| `inPrigione` | bool | |
| `turniInPrigione` | 0–3 | tentativi di lancio falliti in prigione; al terzo si paga 50 e si esce |
| `cartePrigione` | 0–2 | carte "Uscite gratis di prigione" possedute (una per mazzo) |
| `connesso` | bool | socket attivo; chi è disconnesso resta in partita e può riconnettersi col token |
| `fallito` | bool | eliminato; non ha più beni né turni |
| `bot` | `true` | solo sui giocatori guidati dal computer (`server/gioco/bot.js`); sulle persone il campo non c'è. Per il server sono sempre `connesso`, senza socket |

### 1.3 bis Admin

`statoPerClient` aggiunge `adminId`: l'id del giocatore admin presente nella
stanza, o `null`. Messaggi e regole in §3.7.

### 1.4 Turno e dadi

```json
"turno": { "giocatoreId": "a7k2x9pq", "numero": 7, "doppiConsecutivi": 0, "soste": ["marrone"] },
"dadi": [5, 6]
```

* `turno.soste` elenca i gruppi colore delle caselle `proprieta` su cui la
  pedina di turno si è fermata in questo turno (anche prima di un doppio).
  Riparte vuoto a ogni cambio di turno; serve alla regola `'sosta'` (§2.4).
* `turno.costruite` (`{ indiceCasella: n }`, assente finché non si costruisce)
  conta le costruzioni fatte in questo turno su ogni terreno; sparisce a ogni
  cambio di turno e a ogni doppio, e serve alla variante `limiteCostruzioni`
  (§2.4).

* `turno.numero` parte da 1 e cresce a ogni `finisciTurno` (o fine turno
  automatica dopo prigione / bancarotta).
* `dadi` è l'ultimo lancio `[d1, d2]` (ciascuno 1–6) o `null` prima del primo
  lancio della partita. Non viene azzerato a fine turno: il client lo usa per
  mostrare l'ultimo lancio.

### 1.5 Proprietà

Oggetto indicizzato per **indice di casella come stringa** (JSON non ha chiavi
numeriche). Contiene **sempre tutte e 28** le caselle acquistabili (22
proprietà, 4 stazioni, 2 società), anche quando nessuno le possiede: il client
non deve gestire voci mancanti.

| Campo | Tipo | Note |
|---|---|---|
| `proprietario` | `giocatoreId` \| `null` | `null` = banca |
| `caseCostruite` | 0–5 | **5 = albergo**. Coincide con l'indice di `CASELLE[i].affitti`. Sempre 0 per stazioni e società. |
| `ipotecata` | bool | se vera non si incassa affitto e non si costruisce nel gruppo |

`caseDisponibili` (max 32) e `alberghiDisponibili` (max 12) sono le scorte
della banca.

### 1.6 Asta

`null` fuori dalla fase `asta`.

```json
"asta": {
  "casella": 39,
  "offertaMassima": 120,
  "migliorOfferenteId": "b3m8w1zt",
  "partecipanti": ["a7k2x9pq", "b3m8w1zt", "c9r4n2vd"],
  "passati": ["c9r4n2vd"],
  "esclusoId": "d5t1q8ke",
  "incrementoMinimo": 1,
  "iniziataIl": 1763204080000
}
```

* Asta all'inglese libera: chiunque in `partecipanti` e non in `passati` può
  offrire un importo `>= offertaMassima + incrementoMinimo` e `<=` del proprio
  denaro. Il miglior offerente non può passare.
* Partecipano tutti i giocatori non falliti **tranne chi ha rinunciato
  all'acquisto** (`esclusoId`: anche per tempo scaduto o disconnessione): chi
  non ha voluto pagare il prezzo di listino non può riprendersela all'asta, e
  non è in `partecipanti`. Nelle aste della banca (beni di chi fallisce o
  abbandona) `esclusoId` è `null` e partecipano tutti. `partecipanti` è
  nell'ordine dei giocatori.
* L'asta ha un **timer di 20 secondi** (`INATTIVITA_ASTA_MS`, §3.4) che
  riparte a ogni offerta, non quando qualcuno passa (`stanze.soloPassiInAsta`:
  la chiave del timer è `progresso - tempoFermo`), e che i client mostrano nella finestra
  (`stato.scadenza`, §1.9 quater): allo scadere chi non ha passato passa.
* Termina quando tutti tranne il miglior offerente hanno passato (la proprietà
  va a lui per `offertaMassima`), oppure quando tutti hanno passato senza
  offerte (resta alla banca). Poi la fase torna a `mossa` del giocatore di
  turno.

### 1.7 Scambio

`null` se nessuna proposta è pendente. **Al massimo uno** alla volta per partita.

```json
"scambio": {
  "id": "s3",
  "daId": "a7k2x9pq",
  "aId": "b3m8w1zt",
  "offre":  { "denaro": 100, "proprieta": [1, 3], "cartePrigione": 0 },
  "chiede": { "denaro": 0,   "proprieta": [6],    "cartePrigione": 1 },
  "propostoIl": 1763204090000
}
```

* `proprieta` sono indici di casella (numeri). Si possono scambiare solo
  caselle **senza costruzioni** (`caseCostruite === 0`). Le ipotecate sì: chi
  le riceve paga subito alla banca il 10% del valore d'ipoteca (interesse).
* Almeno una delle due parti deve offrire qualcosa; non si può scambiare con
  sé stessi né con un fallito.

### 1.8 Debito

`null` fuori dalla fase `debito`.

```json
"debito": {
  "giocatoreId": "a7k2x9pq",
  "creditoreId": "b3m8w1zt",
  "importo": 350,
  "motivo": "affitto",
  "faseDopo": "mossa"
}
```

* `creditoreId` `null` = banca (tasse, carte, cauzione).
* `motivo` ∈ `affitto` · `tassa` · `carta` · `cauzione` · `pagaATutti` ·
  `interesseScambio` · `interesseBancarotta` (10% sulle ipotecate ricevute
  dal creditore di una bancarotta). Con `motivo: 'affitto'`/`'tassa'` c'è
  anche `casella`.
* Se nasce un debito mentre un altro è già aperto (es. "ricevete 10 € da ogni
  giocatore" con più giocatori senza liquidità) finisce in
  `stato.debitiInAttesa` (stesso shape, senza `faseDopo`) e diventa il
  `debito` corrente quando il precedente si chiude. Un giocatore con un
  debito aperto o in coda paga i nuovi addebiti solo dopo (ordine garantito).
* Dopo **ogni** azione in fase `debito`, se `denaro >= importo` il motore salda
  automaticamente il debito (evento `debitoSaldato`) e passa a `faseDopo`.
* `dichiaraBancarotta` è ammessa solo in questa fase: i beni vanno al
  creditore (o alla banca), il giocatore diventa `fallito`.

### 1.9 Mazzi (solo server)

`mazzi.probabilita` e `mazzi.imprevisti` sono array di `id` carta nell'ordine
di pesca (si pesca in testa, si rimette in coda). Le carte `esciGratis`
escono dal mazzo finché il giocatore non le usa. **Il server rimuove `mazzi`
dallo stato inviato ai client** (`motore.statoPubblico`): il client non deve
dipendere da questo campo. In compenso `statoPubblico` aggiunge `azioni`:
`{ giocatoreId: [tipi] }` con il risultato di `azioniDisponibili` per ogni
giocatore, che il client usa per accendere i pulsanti senza ricopiare le
regole.

Anche `storia` (i dati del racconto, `server/gioco/storia.js`) resta sul server.
Solo in `finePartita` lo stato pubblico ha invece `racconto`:

| Campo | Tipo | Note |
|---|---|---|
| `punti` | `[{ turno, valori: { [giocatoreId]: euro } }]` | patrimoni a fine turno, calcolati come nella classifica (0 per chi è fuori); al massimo 161, diradati nelle partite lunghe |
| `affitto` | `{ importo, daId, aId, casella, turno, fatale } \| null` | l'affitto più caro chiesto; `fatale` se ha portato alla bancarotta |
| `affare` | `{ casella, giocatoreId, speso, incassato, volte } \| null` | il possesso con la differenza migliore fra affitti incassati e spesa (acquisto e case) |

`racconto` manca nelle partite salvate da una versione precedente.

### 1.9 bis Campi aggiuntivi (fase 2)

| Campo | Tipo | Note |
|---|---|---|
| `debitiInAttesa` | `Debito[]` | coda dei debiti successivi (§1.8); di solito `[]` |
| `asteInAttesa` | `number[]` | caselle da mettere all'asta dopo una bancarotta verso la banca |
| `cartePrigioneDi` | `{ [idCarta]: giocatoreId }` | chi possiede le carte `esciGratis` (`P05`, `I08`): serve a rimetterle nel mazzo giusto |
| `asta.faseDopo` | fase | fase a cui si torna quando l'asta si chiude |

Il client può ignorarli; `statoPubblico` li lascia (non sono segreti).

### 1.9 quater Tempi che restano (solo nello stato inviato ai client)

`stanze.statoPerClient` aggiunge, quando ci sono:

| Campo | Tipo | Note |
|---|---|---|
| `scadenza` | `{ traMs, durataMs, giocatori }` | il timer d'inattività in corso (§3.4): fra quanti millisecondi **dall'invio** scade, quanto dura in tutto e chi deve agire. Assente in `lobby`, a partita finita e quando il timer è fermo. Il client lo usa per il conto alla rovescia dell'asta e per quello della fine del turno (fase `mossa`, nel pannello) |
| `scadenzaScambio` | `{ traMs, durataMs, massimoMs, prorogaMs }` | solo con una proposta di scambio in attesa: fra quanto scade, quanto dura in tutto finora (90 s più i «prendi tempo»), il massimo (150 s) e quanto aggiunge ogni «prendi tempo» (30 s) (§3.4) |
| `chiusuraTraMs` | `number` | solo in `finePartita`: fra quanti millisecondi la stanza si chiude da sola (§3.4). Dopo una `rivincita` lo stato è di `lobby` e il campo non c'è più |
| `avvio` | `string` (8 caratteri) | la «vita» della stanza nella memoria del server: resta uguale per tutta la partita, cambia quando il server riparte e ricarica la stanza dal salvataggio (`stanze.importa`) e a ogni `rivincita`. Non viene salvato su file. Vedi sotto |
| `logSoloNuovi` | `true` | solo negli `stato` di aggiornamento: `log` contiene soltanto gli eventi nuovi dall'aggiornamento precedente (§1.10) |

Sono durate e non orari perché l'orologio del browser non è quello del server:
il client le somma al proprio `Date.now()` quando riceve lo stato.

**`avvio` e versioni.** Il client scarta uno `stato` con `versione` più bassa
di quella che ha già solo se `avvio` è lo stesso. Se `avvio` è cambiato lo
stato va preso così com'è, senza confronto di versione, e la sua cronaca
sostituisce quella in memoria: dopo un riavvio del server lo stato ripristinato
dal file può avere una versione più bassa di quella vista dal client (il
salvataggio è ogni 5 secondi), e dopo una rivincita la cronaca ricomincia.

### 1.9 ter Regole, lancio iniziale e piatto

| Campo | Tipo | Note |
|---|---|---|
| `regole` | oggetto | le regole della partita (catalogo in `server/gioco/regole.js`): `denaroIniziale` (1000/1500/2000/2500), `proprietaIniziali` (0–3 a testa), `costruzione` (`'libera'`/`'sosta'`), `limiteCostruzioni` (0 = senza limite, oppure 1/2/3 costruzioni a turno su ogni terreno), `scorteIllimitate` (bool: la banca non finisce mai case e alberghi), `aste` (bool), `parcheggio` (bool), `viaDoppio` (bool), `affittoInPrigione` (bool). Gli stati salvati senza una chiave usano il predefinito (`regole.valore`). |
| `regoleImpostate` | bool | in `lobby`: true quando host o admin hanno compilato la finestra delle regole (`impostaRegole` o `avviaPartita` con `regole`). Senza, `avviaPartita` è rifiutato con `REGOLE_DA_IMPOSTARE`. |
| `ordine` | oggetto \| null | solo in fase `ordine`: `{ giro, gruppi, lanci, storico }`. `gruppi` sono le posizioni ancora da decidere dalla più alta (`[[A], [B, C], [D]]` = A primo, B e C da spareggiare per 2° e 3°); `lanci` i dadi del giro in corso; `storico` i giri chiusi. |
| `piatto` | intero | piatto del Parcheggio gratuito (variante `parcheggio`): ci finiscono tasse, carte da pagare alla banca e cauzioni; chi si ferma sulla casella 20 lo incassa (evento `piatto`). |

Lancio iniziale (`server/gioco/ordine.js`): lanciano uno alla volta tutti i
giocatori, nell'ordine della sala d'attesa. A fine giro ogni gruppo si ordina
per totale; chi pareggia forma un nuovo gruppo che rilancia al giro dopo, solo
per i propri posti. Quando ogni gruppo ha un solo giocatore `giocatori` viene
riordinato, la fase diventa `daLanciare`, `turno.numero` 1, `dadi` null, e si
emettono `ordineDeciso` e `turno`. Inattività (60 s) e disconnessione (45 s)
fanno lanciare il gioco al posto di chi tocca (`motore.gestisciInattivita` /
`gestisciDisconnessione`). Chi abbandona esce dall'ordine (va in fondo, già
fallito); le sue proprietà tornano alla banca senza aste.

### 1.10 Log

`log` contiene gli ultimi **200** eventi (§6) in ordine cronologico, stesso
shape dei messaggi `evento`. Serve a chi si riconnette per ricostruire la
cronaca. Nello `stato` inviato ai client (`stanze.statoPerClient`) viaggia in
tre forme:

| Forma | Quando | Cosa fa il client |
|---|---|---|
| solo gli eventi nuovi, con `logSoloNuovi: true` | ogni `stato` di aggiornamento (`stanze.diffondiAggiornamento`): gli eventi aggiunti alla cronaca dall'aggiornamento precedente, cioè di norma gli stessi appena arrivati come `evento`; `[]` se non è successo niente di nuovo | li accoda a quelli che ha |
| cronaca completa (fino a 200 eventi), senza `logSoloNuovi` | lo `stato` per chi entra (`entraStanza`) o rientra (`riconnetti`) | la ricuce con quella che ha (o la prende così com'è se non ne ha) |
| coda: gli ultimi **30** eventi (`LIMITI.LOG_BREVE`), senza `logSoloNuovi` | `riconnetti` ripetuto su un socket già nella stanza (§3.2) | la ricuce ritrovando il suo ultimo evento |

Il server ricorda fin dove è arrivato con `stanza.logDiffuso` (la cronaca
all'ultima diffusione) e ricava gli eventi nuovi allineando le due cronache
(`eventiNuovi` in `stanze.js`): se non combaciano più (non dovrebbe succedere)
ripiega sulla coda. Il client usa `unisciLog(precedente, nuovo, soloNuovi)` in
`app.js`, quindi `StatoClient.partita.log` è sempre la cronaca intera. Un
socket riceve la cronaca completa prima di qualunque aggiornamento, e poi tutti
gli aggiornamenti in ordine: per questo accodare basta.

---

## 2. API del motore

Il motore è una **funzione pura**: non ha stato interno, non muta gli input,
non fa I/O, non usa `Math.random` o `Date.now()` direttamente (vengono
iniettati). Questo lo rende testabile in modo deterministico.

```js
const motore = require('./server/gioco/motore');
```

### 2.1 `creaPartita(opzioni) → StatoPartita`

```js
const stato = motore.creaPartita({
  codice: 'K7PQ2M',                 // obbligatorio
  hostId: 'a7k2x9pq',               // obbligatorio
  giocatori: [                      // 2..6, nell'ordine di ingresso in stanza
    { id: 'a7k2x9pq', nome: 'Anna',  colore: '#d62828', connesso: true },
    { id: 'b3m8w1zt', nome: 'Bruno', colore: '#1d4ed8', connesso: true },
  ],
  random: Math.random,              // () => [0,1): mescola mazzi e ordine; default Math.random
  ora: Date.now,                    // () => timestamp; default Date.now
  opzioni: {
    denaroIniziale: 1500,           // default 1500
    ordineCasuale: true,            // default true: mescola l'ordine di turno (ignorato con lancioIniziale)
    lancioIniziale: false,          // true: si parte in fase 'ordine' (il server lo usa sempre)
    // e le altre regole di §1.9 ter: proprietaIniziali, costruzione, limiteCostruzioni, scorteIllimitate, aste, parcheggio, viaDoppio, affittoInPrigione
  },
});
```

Ritorna uno stato in fase `daLanciare` (o `ordine` con `lancioIniziale`),
`versione: 0`, `turno.numero: 1` (0 in `ordine`), mazzi mescolati, un evento
`partitaIniziata` in `log`. Con `proprietaIniziali` > 0 ogni giocatore riceve
gratis quel numero di proprietà estratte a caso, mai un gruppo completo
(evento `proprietaIniziali` per ciascuno). Lancia `TypeError` se le opzioni sono malformate (meno di 2 o più di
6 giocatori, id duplicati).

### 2.2 `creaStatoLobby({ codice, hostId, giocatori, ora }) → StatoPartita`

Stesso shape di §1 ma `fase: 'lobby'`, `turno.giocatoreId: null`, `dadi:
null`, denaro 0, `proprieta` tutte alla banca, `log` con gli ingressi. Usato
da `stanze.js` finché la partita non è avviata.

### 2.3 `applicaAzione(stato, giocatoreId, azione, contesto?) → Risultato`

```js
const ris = motore.applicaAzione(stato, 'a7k2x9pq', { tipo: 'lanciaDadi' }, {
  random: Math.random,   // default Math.random
  ora: Date.now,         // default Date.now
});

if (ris.errore) {
  // { errore: { codice: 'NON_IL_TUO_TURNO', messaggio: 'Non è il tuo turno', dettagli?: {...} } }
} else {
  // { stato: StatoPartita, eventi: Evento[] }  — stato è un NUOVO oggetto, versione+1
}
```

Garanzie:

* `stato` in ingresso non viene mai mutato (clone profondo con
  `structuredClone`).
* In caso di errore non viene emesso alcun evento e lo stato non cambia.
* Ogni evento ritornato è anche appeso a `stato.log`.
* Le conseguenze automatiche (affitto, carta, prigione, passaggio di turno dopo
  prigione, saldo automatico del debito, fine partita) sono applicate nella
  stessa chiamata e producono eventi propri.
* `azione.tipo` deve essere uno dei valori di `motore.AZIONI` (sotto), altrimenti
  errore `AZIONE_NON_VALIDA`. Parametri in eccesso sono ignorati; parametri
  mancanti o del tipo sbagliato danno `PARAMETRI_NON_VALIDI`.

### 2.4 Elenco completo delle azioni

Legenda "chi": **T** = solo giocatore di turno · **D** = solo debitore ·
**P** = ogni partecipante all'asta · **X** = ogni giocatore non fallito.
"Gestione" = `costruisci`, `vendiCasa`, `ipoteca`, `disipoteca`,
`proponiScambio`; sono ammesse al giocatore di turno nelle fasi
`daLanciare`, `mossa`, `daDecidereAcquisto`, con le eccezioni indicate.

| `tipo` | Parametri | Chi | Fasi | Effetto | Errori tipici |
|---|---|---|---|---|---|
| `lanciaDadi` | — | T | `daLanciare`, `ordine`, `lancioAffitto` | In fase `ordine` è il lancio iniziale (§1.9 ter): nessun movimento. In fase `lancioAffitto` è il lancio per l'affitto della società (§1.2): nessun movimento, il doppio non conta. Altrimenti tira due dadi (`contesto.random`). Se libero: avanza, +200 se passa dal Via, risolve la casella (§8). Se in prigione: col doppio esce e avanza (senza secondo lancio); altrimenti `turniInPrigione+1`; al terzo fallimento paga 50 (o `debito`) e avanza. Doppio → `daLanciare` di nuovo; terzo doppio → prigione, fase `mossa`. | `FASE_ERRATA`, `NON_IL_TUO_TURNO` |
| `compra` | — | T | `daDecidereAcquisto` | Paga il prezzo di listino, diventa proprietario. Fase → `mossa` (o `daLanciare` se il lancio era doppio). | `FONDI_INSUFFICIENTI` |
| `rifiutaAcquisto` | — | T | `daDecidereAcquisto` | Avvia l'asta fra gli altri (`asta` valorizzata con `esclusoId` = chi rinuncia, fase `asta`); con la variante `aste: false` la casella resta alla banca (evento `acquistoRifiutato`, fase `mossa`). Se è l'unico giocatore non fallito la casella resta alla banca. | |
| `offertaAsta` | `importo` intero | P | `asta` | Offerta `>= offertaMassima + incrementoMinimo` e `<= denaro`. | `OFFERTA_BASSA`, `FONDI_INSUFFICIENTI`, `GIA_PASSATO` |
| `passaAsta` | — | P | `asta` | Esce dall'asta. Il miglior offerente non può passare. Chiude l'asta quando resta uno solo. | `MIGLIOR_OFFERENTE`, `GIA_PASSATO` |
| `costruisci` | `casella` | T | gestione | Costruisce una casa (o l'albergo se a 4 case) su `casella`. Richiede gruppo completo, nessuna ipoteca nel gruppo, costruzione uniforme (differenza max 1 nel gruppo), scorte in banca, denaro. Con `stato.regole.costruzione === 'sosta'` serve anche che la pedina si sia fermata in questo turno su una casella del gruppo: il gruppo è in `turno.soste`, oppure la pedina è sul gruppo e la fase è diversa da `daLanciare` (o `doppiConsecutivi > 0`). Con `stato.regole.limiteCostruzioni` a 1, 2 o 3 su ogni casella si costruisce al massimo quel numero di volte per turno (l'albergo conta uno; l'uniformità resta): il conto è in `turno.costruite` (`{ indiceCasella: n }`, assente finché non si costruisce), si azzera a `passaTurno` e a ogni doppio lanciato per muoversi (`lanciaDadi`), e vendere non lo riduce. Con `stato.regole.scorteIllimitate === true` non valgono `CASE_ESAURITE` e `ALBERGHI_ESAURITI` (i contatori `caseDisponibili`/`alberghiDisponibili` continuano a muoversi, anche sotto zero, ma non contano) e `vendiCasa` su un albergo torna sempre a 4 case. | `GRUPPO_INCOMPLETO`, `NON_SULLA_CASELLA`, `LIMITE_COSTRUZIONI`, `COSTRUZIONE_NON_UNIFORME`, `CASE_ESAURITE`, `ALBERGHI_ESAURITI`, `IPOTECATA`, `FONDI_INSUFFICIENTI`, `NON_EDIFICABILE` |
| `vendiCasa` | `casella` | T, D, P | gestione + `debito` + `asta` | Vende una casa alla banca a **metà** del `costoCasa`, rispettando l'uniformità. Un albergo torna a 4 case se la banca ne ha 4; altrimenti si vendono insieme **tutte le costruzioni del gruppo** (ogni terreno a `caseCostruite` 0, un evento `vendita` per terreno con `gruppoIntero: true`, ricavo metà del costo di ciò che c'era), così il gruppo resta uniforme. | `NESSUNA_COSTRUZIONE`, `COSTRUZIONE_NON_UNIFORME` |
| `ipoteca` | `casella` | T, D, P | gestione + `debito` + `asta` | Incassa `CASELLE[i].ipoteca`; richiede `caseCostruite === 0` su **tutto il gruppo**. | `HA_COSTRUZIONI`, `GIA_IPOTECATA` |
| `disipoteca` | `casella` | T | gestione | Paga `ipoteca + ceil(10%)`, toglie l'ipoteca. | `NON_IPOTECATA`, `FONDI_INSUFFICIENTI` |
| `proponiScambio` | `aId`, `offre: {denaro, proprieta[], cartePrigione}`, `chiede: {…}` | X | tutte tranne `lobby`, `asta`, `finePartita` | Crea `stato.scambio`. Campi mancanti valgono 0 / `[]`. Il proponente deve possedere ciò che offre; il destinatario ciò che gli viene chiesto. | `SCAMBIO_IN_CORSO`, `PROPRIETA_NON_TUA`, `HA_COSTRUZIONI`, `SCAMBIO_VUOTO`, `GIOCATORE_NON_VALIDO` |
| `accettaScambio` | `scambioId` | destinatario | come sopra | Verifica di nuovo denaro e possessi, trasferisce tutto, applica l'interesse del 10% sulle ipotecate ricevute (se non pagabile → `debito` con `motivo: 'interesseScambio'`). `scambio` → `null`. | `SCAMBIO_NON_TROVATO`, `NON_DESTINATARIO`, `FONDI_INSUFFICIENTI` |
| `rifiutaScambio` | `scambioId` | destinatario **o** proponente (ritiro) | come sopra | `scambio` → `null`. | `SCAMBIO_NON_TROVATO`, `NON_COINVOLTO` |
| `pagaCauzione` | — | T | `daLanciare` (in prigione) | Paga 50, esce; resta in `daLanciare` per lanciare normalmente. | `NON_IN_PRIGIONE`, `FONDI_INSUFFICIENTI` |
| `usaCartaPrigione` | — | T | `daLanciare` (in prigione) | `cartePrigione-1`, la carta torna in coda al suo mazzo, esce; resta in `daLanciare`. | `NON_IN_PRIGIONE`, `NESSUNA_CARTA_PRIGIONE` |
| `finisciTurno` | — | T | `mossa` | Passa al prossimo giocatore non fallito, `turno.numero+1`, `doppiConsecutivi: 0`, fase `daLanciare`. Uno `scambio` pendente non blocca il cambio di turno (resta pendente). | `FASE_ERRATA` |
| `dichiaraBancarotta` | — | D | `debito` | Vede `server/gioco/bancarotta.js`: case vendute alla banca a metà prezzo, denaro e proprietà al creditore (o alla banca, che le libera dall'ipoteca e le rimette in vendita), carte prigione al creditore. `fallito: true`. Se resta un solo giocatore → `finePartita`. Se il fallito era di turno → passa il turno. | `FASE_ERRATA`, `NON_DEBITORE` |
| `abbandona` | — | X | tutte tranne `lobby`, `finePartita` | Uscita volontaria (e bancarotta d'ufficio di un debitore assente, §3.4). Stessa liquidazione di `dichiaraBancarotta`: verso il creditore se chi abbandona ha il debito aperto, altrimenti verso la banca (proprietà all'asta). Se partecipa a un'asta ne esce; se era il miglior offerente l'offerta viene azzerata. Evento `abbandono` seguito da `bancarotta`. | `GIOCATORE_FALLITO`, `FASE_ERRATA` |

Esempi di oggetto `azione`:

```json
{ "tipo": "lanciaDadi" }
{ "tipo": "offertaAsta", "importo": 150 }
{ "tipo": "costruisci", "casella": 1 }
{ "tipo": "proponiScambio", "aId": "b3m8w1zt",
  "offre":  { "denaro": 100, "proprieta": [1, 3], "cartePrigione": 0 },
  "chiede": { "denaro": 0, "proprieta": [6], "cartePrigione": 0 } }
{ "tipo": "accettaScambio", "scambioId": "s3" }
```

**Stato di avanzamento.** Tutte le 17 azioni (le 16 originali più
`abbandona`, aggiunta in fase di integrazione) sono implementate;
`NON_IMPLEMENTATO` non viene più restituito. Precisazioni:

* L'ordine dei controlli è: tipo → giocatore esistente → non fallito → fase
  `lobby`/`finePartita` → permesso (turno, fase, ruolo) → parametri → regola.
  Quindi `pagaCauzione` fuori di prigione dà `NON_IN_PRIGIONE`, un'azione di
  turno fatta da altri dà `NON_IL_TUO_TURNO`. I messaggi sono specifici
  (es. "Vicolo Corto costa 60 €, ma hai solo 40 €").
* `vendiCasa`/`ipoteca` da chi non è il debitore in fase `debito` →
  `NON_DEBITORE`; da chi non partecipa all'asta → `GIOCATORE_NON_VALIDO`.
* `rifiutaScambio` (rifiuto o ritiro) è ammesso anche durante un'asta.
* Negli scambi non si può cedere una casella se nel **suo gruppo** ci sono
  costruzioni (`HA_COSTRUZIONI`); carte prigione oltre quelle possedute →
  `NESSUNA_CARTA_PRIGIONE`; denaro oltre quello posseduto →
  `FONDI_INSUFFICIENTI`. I possessi si riverificano all'accettazione.
* Asta: l'offerta deve **superare** quella corrente, quindi i pareggi sono
  impossibili (vale l'offerta arrivata prima). Il miglior offerente può
  rilanciare su sé stesso. I giocatori disconnessi all'avvio dell'asta
  partono già in `passati`. Chi ha rinunciato all'acquisto non è fra i
  partecipanti: le sue `offertaAsta`/`passaAsta` e, durante l'asta, anche
  `vendiCasa`/`ipoteca` danno `GIOCATORE_NON_VALIDO`.

### 2.5 Altri export di `motore.js`

| Export | Descrizione |
|---|---|
| `AZIONI` | array frozen dei 17 `tipo` ammessi (nell'ordine della tabella §2.4) |
| `FASI` | array frozen delle 9 fasi |
| `azioniDisponibili(stato, giocatoreId) → string[]` | i `tipo` che `giocatoreId` può eseguire adesso (per abilitare i pulsanti del client). Non valuta i parametri. |
| `statoPubblico(stato) → StatoPartita` | copia senza `mazzi`, con `azioni` per giocatore (quella che va ai client) |
| `prossimoGiocatore(stato) → giocatoreId` | prossimo non fallito **e connesso** dopo il giocatore di turno (se nessun altro è connesso: il prossimo non fallito) |
| `gestisciDisconnessione(stato, giocatoreId, {random, ora}) → { stato, eventi }` | chiamata da `stanze.js` quando un disconnesso blocca la partita, dopo la tolleranza di §3.4: annulla il suo scambio pendente, lo fa passare all'asta (se non è il miglior offerente), se è di turno in `daDecidereAcquisto` apre l'asta, in `daLanciare`/`mossa` passa il turno. Un debito resta in attesa. Se non c'è nulla da fare ritorna lo stesso `stato` ed `eventi: []` (versione invariata). |
| `gestisciInattivita(stato, giocatoreId, {random, ora}) → { stato, eventi }` | come `gestisciDisconnessione`, per un giocatore collegato che non agisce in tempo (§3.4): **non** annulla gli scambi pendenti; in `daDecidereAcquisto` e `daLanciare`/`mossa` emette `turnoSaltato` con `motivo: 'inattivo'` (in `mossa` il testo dice che il turno passa, non che viene saltato). |
| `scadeScambio(stato, scambioId, {ora, secondi}) → { stato, eventi }` | lo scambio in attesa `scambioId` decade senza risposta (§3.4): `stato.scambio` torna `null`, evento `scambioRifiutato` con `daId: null` e `motivo: 'scaduto'`. Se quello scambio non è più in attesa: stesso `stato`, `eventi: []`. |
| `chiDeveAgire(stato) → string[]` | chi tiene ferma la partita adesso: il debitore, i partecipanti all'asta che non hanno passato (escluso il miglior offerente) o il giocatore di turno. |
| `calcolaAffitto(stato, casella, opz?) → { importo, moltiplicatore? }` | affitto corrente di una casella posseduta (società: usa `stato.dadi`) |
| `patrimonioLiquidabile(stato, giocatoreId)` | come in `bancarotta.js` |

Moduli interni aggiunti in `server/gioco/`: `nucleo.js` (pagamenti, debiti,
aste, turno: primitive mutanti usate su copie), `errori.js` (codici e
messaggi del motore, così il motore non dipende da `protocollo.js`). Test:
`tests/motore-regole.test.js`, eseguito da `npm test` insieme agli altri test di `tests/`.

### 2.6 `server/gioco/scambi.js`

Usato dal motore; esportato per i test.

| Funzione | Ritorna |
|---|---|
| `validaProposta(stato, daId, proposta) → { ok: true, scambio } \| { errore }` | normalizza `offre`/`chiede` e verifica possessi |
| `applicaScambio(stato, scambio, ora) → { stato, eventi }` | trasferisce denaro, proprietà, carte; gestisce l'interesse del 10% |

### 2.7 `server/gioco/bancarotta.js`

| Funzione | Ritorna |
|---|---|
| `liquida(stato, giocatoreId, creditoreId \| null, ora) → { stato, eventi }` | vende costruzioni, trasferisce beni, marca `fallito`, verifica fine partita |
| `patrimonioLiquidabile(stato, giocatoreId) → intero` | denaro + metà costruzioni + ipoteche ottenibili: usato per decidere se un debito è saldabile senza bancarotta |

---

## 3. Protocollo WebSocket e rotte HTTP

### 3.1 Trasporto

* Endpoint WebSocket: `ws://host:porta/ws` (`wss://` dietro HTTPS). Il client
  lo ricava da `location`: `(location.protocol === 'https:' ? 'wss' : 'ws') +
  '://' + location.host + '/ws'`.
* Ogni frame è **testo JSON** con un oggetto che ha sempre il campo `tipo`
  (stringa). Frame non JSON o senza `tipo` → `errore MESSAGGIO_NON_VALIDO`.
* Dimensione massima di un messaggio: 16 KiB (`LIMITI.MESSAGGIO_MAX_BYTE`);
  oltre, il server risponde `errore MESSAGGIO_NON_VALIDO`. Un frame oltre
  64 KiB (`LIMITI.FRAME_MAX_BYTE`) viene rifiutato dalla libreria, che chiude
  la connessione con codice 1009. Il server chiude la connessione (1008) dopo
  3 messaggi non validi consecutivi o dopo un flusso eccessivo di messaggi
  (più di 30 al secondo vengono scartati con `TROPPI_MESSAGGI`).
* All'handshake il server verifica l'intestazione `Origin` (§3.5).
* Il client può includere un campo opzionale `rif` (stringa, max 32) in
  qualunque messaggio: il server lo riporta uguale nell'eventuale `errore`.
* Il server invia nell'ordine: prima gli `evento` (uno per evento), poi lo
  `stato` che li riassume. Entrambi portano `versione`.

### 3.2 Messaggi client → server

| `tipo` | Campi | Risposta | Note |
|---|---|---|---|
| `creaStanza` | — | `stanzaCreata` al mittente | Non entra nella stanza: va seguito da `entraStanza`. `TROPPE_STANZE` oltre 5 stanze create dalla stessa connessione, 10 aperte dallo stesso indirizzo IP, o 200 aperte sul server tutte con giocatori dentro (se ce n'è una senza giocatori, la più vecchia viene chiusa per fare posto). |
| `entraStanza` | `codice`, `nome`, `colore?` | `entrato` al mittente, poi `evento giocatoreEntrato` + `stato` a tutti (al mittente con il log **completo** della sala, §1.10) | Solo in fase `lobby`, max 6 giocatori. |
| `impostaRegole` | `regole` | `evento regoleImpostate` + `stato` a tutti | Solo in `lobby`, solo host o admin (`NON_ADMIN`). `regole` anche parziale: le chiavi mancanti prendono il predefinito, chiavi o valori sconosciuti → `MESSAGGIO_NON_VALIDO` (§1.9 ter). Restano in `stato.regole` anche se entra o esce qualcuno. |
| `avviaPartita` | `regole?` | `evento partitaIniziata` (+ `proprietaIniziali`) + `stato` a tutti | Solo host o admin, almeno 2 giocatori connessi. Usa `regole` se ci sono, altrimenti quelle di `impostaRegole`; senza nessuna delle due → `REGOLE_DA_IMPOSTARE`. La partita parte in fase `ordine` (lancio iniziale). |
| `azione` | `azione: { tipo, … }` (§2.4) | a tutti `evento`* + `stato`; al mittente `errore` se rifiutata | Il server ricava `giocatoreId` dal socket, mai dal messaggio. |
| `riconnetti` | `codice`, `token` | `entrato` + `stato` (con il log **completo**) al mittente; poi `evento connessione` a tutti e `stato` agli altri (il mittente ha già quello completo, con la stessa versione: non lo riceve due volte) | Riassocia il socket al giocatore. Funziona anche in lobby. L'eventuale socket precedente dello stesso giocatore viene chiuso con codice `4001`. Ripetuto su un socket già in quella stanza con quel token: solo al mittente `entrato` + `stato` con la coda della cronaca (ultimi 30 eventi, §1.10), niente agli altri. |
| `esciStanza` | — | `evento giocatoreUscito` + `stato` a tutti | Solo in `lobby`. In partita si esce con l'azione `abbandona` (§2.4); la semplice disconnessione lascia il giocatore in partita (`connesso: false`). |
| `rivincita` | — | `evento rivincita` + `stato` (di `lobby`) a tutti; al mittente `errore` se rifiutata | Solo in `finePartita`, da qualunque giocatore della stanza ancora collegato (anche chi ha fatto bancarotta): la stanza non si chiude e torna in sala d'attesa (§3.4, punto 3). Errori: `FASE_ERRATA` fuori da `finePartita` (`dettagli: { fase }`, messaggio «La rivincita si può chiedere solo a partita finita»), `NON_IN_STANZA` se il socket non è in una stanza (anche perché nel frattempo è stata chiusa). |
| `aggiungiBot` | — | `evento giocatoreEntrato` (con `bot: true`) + `stato` a tutti | Solo in `lobby` (`SOLO_IN_LOBBY`), solo host o admin (`NON_ADMIN`), con un posto libero (`STANZA_PIENA`). Nome e colore li sceglie il server. Si toglie con `cacciaGiocatore`. |
| `ping` | — | `pong` | opzionale, keep-alive dal browser ogni 25 s |

Gli altri messaggi (admin, regole, tempi) sono nella tabella di §3.7 Admin.

Esempi:

```json
{ "tipo": "creaStanza" }
{ "tipo": "entraStanza", "codice": "K7PQ2M", "nome": "Anna", "colore": "#d62828" }
{ "tipo": "avviaPartita" }
{ "tipo": "azione", "rif": "a1", "azione": { "tipo": "lanciaDadi" } }
{ "tipo": "azione", "azione": { "tipo": "costruisci", "casella": 1 } }
{ "tipo": "riconnetti", "codice": "K7PQ2M", "token": "3f1a9c0e7b2d4f6a8c1e3b5d7f9a0c2e" }
{ "tipo": "rivincita" }
```

### 3.3 Messaggi server → client

| `tipo` | Campi | Destinatari |
|---|---|---|
| `stanzaCreata` | `codice`, `link` | mittente di `creaStanza` |
| `entrato` | `giocatoreId`, `token`, `codice`, `link`, `hostId` | mittente di `entraStanza`/`riconnetti` |
| `stato` | `stato: StatoPartita` (senza `mazzi`), `versione` | tutti i giocatori della stanza |
| `evento` | `evento: Evento` (§6), `versione` | tutti i giocatori della stanza |
| `errore` | `codice` (§7), `messaggio`, `rif?`, `dettagli?` | solo il mittente |
| `pong` | — | mittente di `ping` |

Esempi:

```json
{ "tipo": "stanzaCreata", "codice": "K7PQ2M", "link": "http://localhost:3000/?stanza=K7PQ2M" }

{ "tipo": "entrato", "giocatoreId": "a7k2x9pq",
  "token": "3f1a9c0e7b2d4f6a8c1e3b5d7f9a0c2e",
  "codice": "K7PQ2M", "link": "http://localhost:3000/?stanza=K7PQ2M", "hostId": "a7k2x9pq" }

{ "tipo": "evento", "versione": 43,
  "evento": { "t": 1763204099000, "tipo": "dadi", "giocatoreId": "a7k2x9pq",
              "testo": "Anna lancia 5 e 6", "dati": { "dadi": [5, 6], "doppio": false } } }

{ "tipo": "stato", "versione": 43, "stato": { "versione": 43, "codice": "K7PQ2M", "…": "…" } }

{ "tipo": "errore", "codice": "NON_IL_TUO_TURNO", "messaggio": "Non è il tuo turno", "rif": "a1" }
```

### 3.4 Ciclo di vita della connessione

1. Il client apre `/ws`. Se in `sessionStorage` c'è una sessione
   (`{codice, giocatoreId, token}`) invia subito `riconnetti`; altrimenti
   mostra la lobby (con il codice precompilato se l'URL ha `?stanza=`).
   La sessione sta **solo** in `sessionStorage`: sopravvive al refresh ma non
   è condivisa fra schede, quindi ogni scheda è un giocatore distinto. Una
   copia dell'ultima sessione sta in `localStorage` (chiave
   `monopoly.ripresa`) ma non viene mai usata in automatico: se la scheda è
   stata chiusa, riaprendo il link compare il pulsante «Riprendi la partita»,
   che invia `riconnetti` solo su richiesta dell'utente. Prima di offrirlo la
   pagina chiede alle altre schede dello stesso browser (`BroadcastChannel`
   `monopoly.schede`, messaggi `chi-gioca` / `gioco-io`) se quel giocatore è
   già collegato da lì: in quel caso il pulsante non compare.
2. Alla chiusura del socket il server marca il giocatore `connesso: false` e
   manda `evento connessione` + `stato` agli altri. In **lobby** il giocatore
   viene rimosso dopo 60 s senza riconnessione (timer per giocatore), ma solo
   se nella stanza c'è qualcun altro collegato (`stanze.rimuoviAssenteLobby`):
   una sala con tutti scollegati resta com'è fino a `STANZA_VUOTA_MS`. In
   **partita** resta e può rientrare col token; se però tiene ferma la
   partita (`stanze.TEMPI`):
   * dopo **45 s** (`TOLLERANZA_DISCONNESSIONE_MS`) il server chiama
     `motore.gestisciDisconnessione`: il suo turno passa, all'asta passa, il
     suo scambio pendente è annullato;
   * se è il **debitore** in fase `debito`, dopo **3 minuti**
     (`BANCAROTTA_DISCONNESSO_MS`) il server esegue per lui `abbandona`
     (bancarotta d'ufficio, evento `abbandono` con `motivo: 'debito'`);
   * in ogni caso dopo **5 minuti** di fila (`ABBANDONO_DISCONNESSO_MS`) il
     server esegue per lui `abbandona` (evento `abbandono` con
     `motivo: 'assente'`): il conto parte solo se almeno un altro giocatore
     in gara è collegato e riparte da capo quando rientra qualcuno;
   * se è l'**host** e non è l'admin, dopo **45 s** il ruolo passa al primo
     giocatore collegato, meglio se ancora in gara (`stanze.passaHostAssente`,
     evento `host` con `dati: { giocatoreId, precedenteId }`).

   I timer partono quando il giocatore diventa "bloccante" (anche dopo la
   disconnessione: `stanze.sorvegliaDisconnessi` è richiamata a ogni cambio di
   stato), si annullano alla riconnessione e non scattano se nessun giocatore
   in gara è collegato (la partita aspetta).

   **Inattività dei collegati.** C'è anche un timer per stanza
   (`stanze.programmaInattivita`) per chi è collegato ma non agisce
   (`motore.chiDeveAgire`): 3 minuti per il turno
   (`INATTIVITA_TURNO_MS`), 15 s in fase `mossa` per finire il turno
   (`INATTIVITA_FINE_TURNO_MS`), che diventano 60 s
   (`INATTIVITA_DECISIONE_MS`) se in quel turno chi gioca sta decidendo:
   ha mandato `prendoTempo` (il client lo manda aprendo gestione, dettaglio
   di una casella o una nuova proposta di scambio; `stanze.prendoTempo`) o ha
   fatto `costruisci`, `vendiCasa`, `ipoteca`, `disipoteca` o un'azione di
   scambio (`stanza.decisione` = `numeroTurno|giocatoreId`). Il timer riparte
   anche quando cambia solo la durata, a parità di progresso; un secondo
   `prendoTempo` non cambia niente. Le proposte di scambio non allungano il
   turno di nessuno. 20 s in asta (`INATTIVITA_ASTA_MS`; un «Passa» che
   lascia aperta l'asta con la stessa offerta non fa ripartire il timer,
   aggiorna solo chi si aspetta), 60 s per i
   dadi del lancio iniziale o dell'affitto di una società
   (`INATTIVITA_ORDINE_MS`), 5 minuti per un debito (`INATTIVITA_DEBITO_MS`).
   Il tempo che resta viaggia nello stato (`scadenza`, §1.9 quater). 30 s
   prima arriva a tutti un `evento` `avvisoInattivita`
   (`dati: { giocatori, secondi, debito }`, non entra nel log), tranne che in
   asta e in `mossa`, dove il conto alla rovescia si vede già. Allo scadere: debito → `abbandona` per il debitore (`motivo: 'debito'`); altrimenti
   `motore.gestisciInattivita` per ognuno. Il timer riparte solo quando la
   partita va avanti (`stanza.progresso`), non a connessioni e riconnessioni;
   si ferma se nessuno in gara è collegato o dopo due giri interi di turni
   saltati senza azioni (`stanza.saltiInattivita`).

   **Scambio in attesa.** Una proposta senza risposta decade dopo **90 s**
   (`SCAMBIO_MS`, `stanze.sorvegliaScambio` → `motore.scadeScambio`): finché
   è in attesa nessun altro può proporne, ma la partita va avanti (il turno
   può passare e la proposta resta). Il destinatario può mandare
   `{ tipo: 'tempoScambio', scambioId }` (`stanze.prendiTempoScambio`): +30 s
   (`SCAMBIO_PROROGA_MS`) ogni volta, fino a 150 s in tutto dalla proposta
   (`SCAMBIO_MASSIMO_MS`), poi errore `TEMPO_ESAURITO`; solo il destinatario
   (`NON_DESTINATARIO`), solo sulla proposta in attesa (`SCAMBIO_NON_TROVATO`).
   A tutti va un `evento` `tempoScambio` (`dati: { scambioId }`, non entra nel
   log) e lo stato con la nuova `scadenzaScambio`. Nel client la proposta è
   una scheda nel pannello del turno, non più una finestra che si apre da sola.
3. Una stanza viene eliminata (`stanze.pulisci`) quando nessuno ci è mai
   entrato da 2 minuti, ha tutti i giocatori scollegati da 10 minuti
   (`STANZA_VUOTA_MS`), è una sala d'attesa con un solo giocatore ferma da 30
   minuti (`LOBBY_SOLITARIA_MS`), è inattiva da 2 ore,
   o quando la partita è in `finePartita` da 30 secondi (`FINE_PARTITA_MS`).
   A partita finita di norma ci pensa prima `stanze.sorvegliaFine`: un timer
   chiude la stanza 30 secondi dopo la fine, oppure subito se non è più
   collegato nessuno; il messaggio dell'errore dice chi ha vinto («La partita
   è finita: ha vinto Anna. La stanza è stata chiusa.»). Le stanze ripristinate
   dal salvataggio (`stanze.importa`) partono senza `vuotaDal`: aspettano le 2
   ore, e i 10 minuti valgono solo dopo che qualcuno è rientrato e uscito. Ai socket ancora
   collegati arriva `errore STANZA_INESISTENTE` (senza `rif`) e poi la
   chiusura con codice `4002`; il client torna alla schermata iniziale.

   **Rivincita.** In quei 30 secondi un giocatore collegato può mandare
   `{ "tipo": "rivincita" }` (`stanze.rivincita`): il timer di chiusura viene
   annullato e la stanza torna in sala d'attesa con lo stesso codice e lo
   stesso link. Restano i giocatori **collegati in quel momento** (anche chi
   aveva fatto bancarotta), con nome, colore, `id` e token di prima; chi è
   scollegato esce dalla stanza e il suo token non vale più (`riconnetti` →
   `TOKEN_NON_VALIDO`; può rientrare come giocatore nuovo con `entraStanza`).
   L'host resta quello di fine partita se è collegato, altrimenti passa
   all'admin o al primo giocatore rimasto. Attenzione: in partita il ruolo
   lascia l'host che fa bancarotta (`stanze.aggiornaHost`), quindi a fine
   partita l'host è di norma chi ha vinto, salvo che ci sia un admin. Le
   regole scelte restano (`regole`, `regoleImpostate: true`: l'host può
   avviare subito con `avviaPartita`, o cambiarle con `impostaRegole`).
   Lo stato che arriva a tutti, dopo l'`evento` `rivincita` («Anna propone la
   rivincita: si torna in sala d'attesa», `dati: { giocatoreId }`), è quello
   di una stanza appena creata con quei giocatori: `fase: 'lobby'`,
   `versione` + 1, denaro 0, nessuna proprietà, `vincitoreId: null`, mazzi
   vuoti (si rimescolano all'avvio), `log` con il solo evento `rivincita`,
   nessun `chiusuraTraMs` e un `avvio` nuovo (§1.9 quater): il client butta
   la cronaca della partita finita e mostra la sala d'attesa. Da lì vale
   tutto ciò che vale in `lobby` (ingressi, uscite, i 60 s degli scollegati,
   `LOBBY_SOLITARIA_MS`), e la partita successiva, quando finisce, fa
   ripartire i 30 secondi.
4. Un socket appartiene al massimo a una stanza. `creaStanza`/`entraStanza` da
   un socket già in stanza → `errore GIA_IN_STANZA`.
5. Codici di chiusura WebSocket dedicati (`protocollo.CHIUSURE`):

   | Codice | Significato | Comportamento del client |
   |---|---|---|
   | `4001` `SOSTITUITO` | lo stesso giocatore (stesso token) si è collegato da un altro socket | **non** si riconnette da solo; mostra «Usa questa scheda» che richiama `conn.riprovaOra()` e reinvia `riconnetti` |
   | `4002` `STANZA_CHIUSA` | la stanza è stata eliminata | dimentica la sessione, torna al form, riapre una connessione pulita |
   | `1008`, `1009` | troppi messaggi non validi / frame troppo grande | non si riconnette da solo; pulsante «Riconnetti» |
   | `4000` | usato **dal client** per chiudere il proprio socket quando il browser va offline | riconnessione automatica normale |

### 3.5 Rotte HTTP (`server/index.js`)

| Metodo e percorso | Risposta |
|---|---|
| `GET /` | `client/index.html` |
| `GET /<file>` | file statico sotto `client/` (MIME per `.html .css .js .mjs .json .svg .png .jpg .webp .woff2 .ico`); percorsi con `..` → 403; non trovato → 404. Cache: sempre `Cache-Control: no-cache` con `ETag` (il browser richiede ogni volta ma riscarica solo ciò che è cambiato: vedi la riga sui file statici più sotto). |
| `GET /dati/tabellone.js` | ES module **generato** dal CommonJS `server/gioco/tabellone.js`: una riga `export const NOME = <JSON>;` per ogni export JSON-serializzabile (funzioni escluse). Il client fa `import { CASELLE, GRUPPI } from '/dati/tabellone.js'`. |
| `GET /dati/carte.js` | idem per `server/gioco/carte.js`: `import { PROBABILITA, IMPREVISTI } from '/dati/carte.js'`. |
| `GET /dati/regole.js` | idem per `server/gioco/regole.js`: `import { REGOLE, PREDEFINITE } from '/dati/regole.js'` (finestra delle regole e riepilogo in sala d'attesa). |
| `GET /salute` | `{ "ok": true, "gioco": "monopoly", "avviatoIl": 1794859637877, "stanze": 3, "versione": "0.1.0", "websocket": true }`. `gioco` e `avviatoIl` (millisecondi, avvio del processo) servono al lanciatore `Avvia Monopoly.command` per riconoscere il gioco e accorgersi di un server più vecchio dei file. |
| `GET` di un file statico | `ETag` debole e `Cache-Control: no-cache`: con `If-None-Match` uguale la risposta è `304` senza corpo; con `Accept-Encoding: gzip` i file di testo sopra 1 KB arrivano compressi (`Vary: Accept-Encoding`). I percorsi con un segmento che inizia con un punto (`.DS_Store`, `.git/…`) danno sempre `404`. |
| `GET /ws` con Upgrade | WebSocket. L'handshake è accettato solo se manca `Origin` (client non browser) o se il suo host coincide con `Host`, `PUBLIC_URL` o, dietro un proxy fidato (`PROXY_FIDATO=1`, oppure su Render), `X-Forwarded-Host` (`index.origineAmmessa`). Oltre 20 connessioni contemporanee dallo stesso indirizzo (`index.ipDi`: dietro un proxy fidato l'intestazione di `PROXY_INTESTAZIONE_IP` oppure l'**ultimo** indirizzo di `X-Forwarded-For`, altrimenti l'indirizzo del socket) l'handshake è rifiutato con 429; oltre 600 connessioni in tutto (`MAX_CONNESSIONI`) con 503; un'origine non ammessa con 403; `ORIGINE_LIBERA=1` disattiva il controllo. |

Ogni risposta HTTP porta `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: same-origin` e una
`Content-Security-Policy` che ammette solo risorse della stessa origine
(`script-src 'self'`; `style-src 'self' 'unsafe-inline'` per gli attributi
`style` impostati dal client; `img-src 'self' data:`; `connect-src 'self' ws:
wss:`; `frame-ancestors 'none'`). Il client quindi **non può** usare script
inline né risorse esterne.

### 3.6 `server/stanze.js`

Registro in memoria delle stanze. La persistenza è di `server/salvataggio.js`:
ogni 5 secondi guarda le stanze esportate (`stanze.esporta`) e, solo se
qualcosa è cambiato dall'ultima scrittura riuscita, le serializza e le scrive
nel file di `SALVATAGGIO` (§0.1) con una scrittura atomica; all'avvio le
ricarica con `stanze.importa`. Per capire se qualcosa è cambiato non serializza
niente: confronta per identità lo `stato` di ogni stanza (le stanze non lo
modificano mai sul posto, ne creano uno nuovo a ogni cambiamento) e una
stringa con i campi piccoli (host, admin, giocatori con i token, versione).
`salvaOra({ comunque: true })` scrive in ogni caso: lo usa la chiusura
ordinata del server, che scatta con `SIGINT` (Ctrl+C), `SIGTERM` e `SIGHUP`
(finestra del Terminale chiusa) e salva prima di ogni altra cosa.

```js
const stanze = require('./stanze');
stanze.crea({ ora }) → Stanza                              // genera codice unico
stanze.trova(codice) → Stanza | undefined                  // codice normalizzato
stanze.entra(stanza, { nome, colore, socket, ora }) → { giocatore, token } | { errore }
stanze.aggiungiBot(stanza, chiId, { ora }) → { giocatoreId, eventi } | { errore }   // un giocatore del computer, solo in lobby
stanze.riconnetti(codice, token, socket) → { stanza, giocatore } | { errore }
stanze.esci(stanza, giocatoreId) → void                    // solo in lobby
stanze.disconnetti(stanza, giocatoreId, { ora, random }) → { eventi }   // connesso=false + timer di §3.4
stanze.avvia(stanza, giocatoreId, { random, ora }) → { eventi } | { errore }
stanze.applica(stanza, giocatoreId, azione, { random, ora }) → { eventi } | { errore }
stanze.rivincita(stanza, giocatoreId, { ora }) → { eventi } | { errore }   // da finePartita alla sala d'attesa (§3.4)
stanze.statoPerClient(stanza, { completo?, coda? }) → StatoPartita   // senza mazzi, con `avvio`; log: solo eventi nuovi (logSoloNuovi), tutto con completo: true, ultimi 30 con coda: true (§1.10)
stanze.broadcast(stanza, messaggio, tranne?) → void        // a tutti i socket connessi, meno quelli dell'elenco `tranne`
stanze.diffondiAggiornamento(stanza, eventi, { completoPer?, giaAggiornato? }) → void
                                                           // prima gli `evento`, poi lo `stato` con i soli eventi nuovi;
                                                           // al socket `completoPer` lo stato va con il log completo (chi entra),
                                                           // al socket `giaAggiornato` vanno solo gli eventi (chi rientra ha già lo stato completo)
stanze.sorvegliaDisconnessi(stanza, { ora, random }) → void   // programma i timer dei disconnessi bloccanti
                                                           // e la prossima mossa dei giocatori del computer (una alla volta,
                                                           // dopo bot.attesa; fermi se non è collegata nessuna persona)
stanze.sbloccaDisconnesso(stanza, giocatoreId, { ora, random }) → void     // ciò che fa il timer dei 45 s
stanze.bancarottaDisconnesso(stanza, giocatoreId, { ora, random }) → void  // ciò che fa il timer dei 3 minuti
stanze.programmaInattivita(stanza, { ora, random }) → void   // timer d'inattività dei collegati (§3.4)
stanze.preavvisaInattivita(stanza, chiave, { ora }) → void   // evento avvisoInattivita, 30 s prima
stanze.scadutaInattivita(stanza, chiave, { ora, random }) → void   // ciò che fa il timer allo scadere
stanze.aperteDa(ip) → numero stanze aperte create da quell'indirizzo
stanze.liberaPosto() → boolean                             // chiude la stanza senza giocatori più vecchia
stanze.esporta() → object[]  /  stanze.importa(elenco, { ora }) → numero   // salvataggio su file (server/salvataggio.js)
stanze.pulisci({ ora }) → numero stanze rimosse            // chiamata da un timer in index.js
stanze.rimuovi(codice) → boolean                           // chiude la stanza (errore + chiusura 4002)
stanze.azzera() → void                                     // svuota il registro e annulla i timer (test)
stanze.generaCodice(random) → 'K7PQ2M'
stanze.tutte() → Stanza[]
stanze.TEMPI                                               // durate di §3.4 in millisecondi
```

`Stanza = { codice, hostId, creataIl, aggiornataIl, stato: StatoPartita,
giocatori: Map<giocatoreId, { id, nome, colore, token, connesso, socket }>,
timer: Map<'giocatoreId|nome', Timeout>, avvio, logDiffuso }` (`avvio`:
§1.9 quater; `logDiffuso`: la cronaca all'ultima diffusione, §1.10; nessuno
dei due viene salvato su file).
I `token` e i `socket` **non** finiscono mai nello stato. I nomi sono unici
nella stanza ignorando maiuscole e segni diacritici (`protocollo.chiaveNome`).

### 3.7 `server/protocollo.js`

```js
const P = require('./protocollo');
P.MESSAGGI_CLIENT      // ['creaStanza','entraStanza','avviaPartita','azione','riconnetti','esciStanza','ping',
                       //  'autenticaAdmin','chiudiStanza','cacciaGiocatore','cediAdmin','lasciaAdmin','impostaRegole',
                       //  'prendoTempo','tempoScambio','rivincita','aggiungiBot']
P.MESSAGGI_SERVER      // ['stanzaCreata','entrato','stato','evento','errore','pong']
P.ERRORI               // { NON_IL_TUO_TURNO: 'Non è il tuo turno', ... } (§7)
P.COLORI_GIOCATORE     // palette §0.5
P.LIMITI               // { MAX_GIOCATORI: 6, MIN_GIOCATORI: 2, NOME_MAX: 16, MESSAGGIO_MAX_BYTE: 16384, FRAME_MAX_BYTE: 65536,
                       //   LOG_MAX: 200, LOG_BREVE: 30, MAX_STANZE: 200, MAX_STANZE_PER_SOCKET: 5, MAX_STANZE_PER_IP: 10, MAX_CONNESSIONI_PER_IP: 20, MAX_CONNESSIONI: 600, MESSAGGI_AL_SECONDO_MAX: 30, … }
P.CHIUSURE             // { SOSTITUITO: 4001, STANZA_CHIUSA: 4002 } (§3.4)
P.chiaveNome(str) → 'anna'   // chiave di confronto dei nomi: minuscolo, senza diacritici
P.REGEX_CODICE         // /^[A-Z0-9]{6}$/
P.REGEX_COLORE         // /^#[0-9a-f]{6}$/
P.analizza(testo) → { ok: true, messaggio } | { ok: false, errore }   // JSON.parse + validazione shape per tipo
P.errore(codice, extra?) → { tipo: 'errore', codice, messaggio, ...extra }
P.normalizzaCodice(str) → 'K7PQ2M' | null
P.normalizzaNome(str) → 'Anna' | null   // NFC, senza caratteri invisibili (Cc, Cf, Co, Cn), spazi compressi
P.normalizzaColore(str) → '#d62828' | null
```

---

## 4. Moduli del client (`client/`, di claude-2)

Tutti ES module. Nessun framework. Ogni funzione `render` è **idempotente**:
può essere richiamata a ogni nuovo stato e aggiorna il DOM esistente senza
perdere focus o selezione quando possibile.

### 4.1 `index.html` — contenitori

```html
<body>
  <main id="app">
    <section id="lobby"     aria-labelledby="lobby-titolo"></section>
    <section id="tabellone" aria-label="Tabellone" hidden></section>
    <aside   id="pannelli"  aria-label="Giocatori e azioni" hidden></aside>
  </main>
  <div id="dialoghi"></div>                       <!-- contiene <dialog> nativi -->
  <div id="toast" role="status" aria-live="polite" aria-atomic="false"></div>
  <script type="module" src="/js/app.js"></script>
</body>
```

| Id | Contenuto | Visibile quando |
|---|---|---|
| `#lobby` | form crea/entra, elenco giocatori, scelta colore, pulsante avvia (host), copia link | nessuna stanza oppure `fase === 'lobby'` |
| `#tabellone` | le 40 caselle, pedine, segnaposti proprietà, case/alberghi, dadi | `fase !== 'lobby'` |
| `#pannelli` | giocatori (denaro, posizione, stato), le mie proprietà, pulsanti azione, cronaca eventi | `fase !== 'lobby'` |
| `#dialoghi` | finestre modali (`<dialog>`) aperte da `dialoghi.apri` | a richiesta |
| `#toast` | notifiche brevi non modali | a richiesta |

Gli asset usano percorsi **assoluti** (`/js/app.js`, `/css/base.css`) perché
l'URL può contenere `?stanza=…`.

### 4.2 `app.js` — `creaStore(iniziale?, gestori?)`

Lo store vive in `app.js` (esportato per i test e per gli altri moduli).
`gestori` collega lo store a rete e interfaccia (`invia`, `protocollo`,
`apriDialogo`, `chiudiDialogo`, `toast`, `altro`): sono iniettati, così lo
store resta utilizzabile da solo.

```js
import { creaStore } from '/js/app.js';
const store = creaStore();
store.getState()                      // → StatoClient
store.setState(parziale)              // merge superficiale + notifica
store.subscribe(fn) → annulla         // fn(stato, precedente) a ogni cambio
store.dispatch(azione)                // vedi sotto
```

`StatoClient`:

```json
{
  "connessione": "disconnesso | connessione | connesso | riconnessione",
  "io": { "giocatoreId": "a7k2x9pq", "token": "…", "codice": "K7PQ2M" },
  "partita": null,
  "eventi": [],
  "errore": null,
  "selezione": null,
  "dialogo": null,
  "lobby": { "codiceUrl": "K7PQ2M", "inAttesa": false, "ripresa": false, "link": "http://…/?stanza=K7PQ2M" },
  "preferenze": { "nome": "Anna", "colore": null }
}
```

* `io` è `null` finché non si riceve `entrato`; viene salvato **solo** in
  `sessionStorage` con chiave `monopoly.sessione` per la riconnessione dopo
  un refresh. La copia in `localStorage` (`monopoly.ripresa`) serve solo alla
  ripresa esplicita di §3.4: due schede non devono condividere la sessione.
* `partita` è l'ultimo `StatoPartita` ricevuto (o `null`), con il `log`
  ricucito a quello già noto (§1.10).
* `lobby` serve a `lobby.js`: codice letto da `?stanza=`, richiesta in corso,
  ripresa della sessione in corso, link ricevuto dal server.
* `preferenze` (nome e colore dell'ultima volta) sta in `localStorage` con
  chiave `monopoly.preferenze`. `colore: null` = nessuna scelta: il server
  assegna un colore libero.
* `eventi` sono gli ultimi 100 `Evento` ricevuti (per toast e cronaca).
* `selezione` è l'indice della casella evidenziata nel tabellone o `null`.

`dispatch(azione)` smista per `azione.tipo`:

| `azione.tipo` | Comportamento |
|---|---|
| uno dei 17 tipi di §2.4 | invia `{ tipo: 'azione', azione, rif }` al server. **Mai in coda**: se si è offline l'azione non parte e compare un avviso. |
| `creaStanza` `{ nome, colore }` | invia `creaStanza` e, ricevuto `stanzaCreata`, `entraStanza` con nome e colore |
| `entraStanza` `{ codice, nome, colore }` | invia `entraStanza` (senza `colore` se `null`); su `COLORE_OCCUPATO` riprova una volta senza colore |
| `avviaPartita`, `riconnetti`, `esciStanza` | invia il messaggio di protocollo corrispondente |
| `ui:seleziona` `{ indice }` | `selezione = indice` |
| `ui:apriDialogo` `{ dialogo, dati }` | `dialoghi.apri(dialogo, dati, dispatch)` |
| `ui:chiudiDialogo` | chiude il dialogo corrente |
| `ui:toast` `{ testo, livello }` | mostra un toast |
| `ui:errore` `{ errore }` / `ui:pulisciErrore` | imposta o azzera `errore` (validazione del form d'ingresso) |
| `ui:abbandonaSessione`, `ui:nuovaPartita` | dimentica la sessione e torna alla schermata iniziale |

Il `dispatch` passato ai moduli di rendering è sempre `store.dispatch`.

### 4.3 `rete.js` — `connetti(url, callbacks)`

```js
import * as rete from '/js/rete.js';
const conn = rete.connetti(url, {
  onApertura()            {},   // socket aperto (anche dopo una riconnessione)
  onMessaggio(msg)        {},   // oggetto già JSON.parse-ato (§3.3)
  onChiusura(evento)      {},   // CloseEvent
  onErrore(err)           {},
  onRiconnessione(n, ms)  {},   // tentativo n, prossimo tra ms
});
conn.invia(messaggio, { accoda? })  // JSON.stringify + send → true se inviato; se chiuso accoda (max 20, scadenza 2 min)
                                    // e invia alla riapertura, salvo accoda: false
conn.chiudi()              // chiusura volontaria, niente riconnessione
conn.stato()               // 'connessione' | 'connesso' | 'riconnessione' | 'chiuso'
conn.riprovaOra()          // riapre subito, anche dopo una chiusura definitiva
conn.inCoda()              // messaggi in attesa
```

Altri callback: `onStato(stato, { tentativo, prossimoTra, coda })`. Esporta
anche `CHIUSURE` (`{ SOSTITUITO: 4001, STANZA_CHIUSA: 4002 }`) e
`aggiornaIndicatore(elemento, stato, dettagli)`.

Riconnessione automatica con backoff esponenziale 1 s → 30 s (×2, con jitter
±20%), **tranne** dopo le chiusure definitive di §3.4 (1008, 1009, 4001,
4002): lì si riparte solo con `riprovaOra()`. Dopo la riapertura, `app.js`
reinvia `riconnetti` con il token salvato.
`rete.urlPredefinito()` ritorna l'URL del §3.1 a partire da `location`.

### 4.4 `tabellone.js` — `render(radice, stato, opzioni)` e `aggiorna(stato)`

```js
import * as tabellone from '/js/tabellone.js';
tabellone.render(document.getElementById('tabellone'), stato, {
  caselle: CASELLE,        // da /dati/tabellone.js
  gruppi: GRUPPI,
  mioId: 'a7k2x9pq',       // per evidenziare la mia pedina
  animazioni: true,        // false con prefers-reduced-motion
});
tabellone.aggiorna(stato); // aggiornamento incrementale: pedine, proprietari, case, ipoteche, dadi, turno
```

* `render` costruisce il DOM una sola volta (40 caselle in griglia 11×11,
  area centrale con dadi e mazzi). Chiamarlo di nuovo ricostruisce tutto.
* `aggiorna` muove le pedine da `posizione` precedente a quella nuova
  (percorrendo le caselle intermedie se `animazioni`), aggiorna il bordo colore
  del proprietario, il numero di case/albergo, la fascia "ipotecata" e la
  pedina evidenziata del giocatore di turno.
* Ogni casella è un `<button class="casella" data-indice="N">` con
  `aria-label` = nome + proprietario + affitto corrente, navigabile con
  Tab/freccette.
* **Evento DOM personalizzato** `casella-selezionata`: emesso sulla `radice`
  (con `bubbles: true`) al click/Enter/Space su una casella.

```js
radice.addEventListener('casella-selezionata', (e) => {
  e.detail.indice;   // numero 0–39
  e.detail.casella;  // l'oggetto CASELLE[indice] (comodità)
});
```

### 4.5 `pannelli.js` — `render(radice, stato, dispatch)`

Disegna in `#pannelli`: elenco giocatori (colore, nome, denaro, posizione,
prigione, connesso, fallito, evidenza del turno), le proprietà di ciascun
giocatore raggruppate per colore, i pulsanti azione **abilitati solo se
ammessi** (riproducendo lato client la tabella §2.4; il server resta
l'autorità), i dadi dell'ultimo lancio, la cronaca (`stato.log`) con
`aria-live="polite"`. I pulsanti chiamano `dispatch({ tipo: 'lanciaDadi' })`
ecc. Per le azioni con parametri aprono un dialogo (`ui:apriDialogo`).

### 4.6 `dialoghi.js` — `apri(tipo, dati, dispatch)`

```js
import * as dialoghi from '/js/dialoghi.js';
const d = dialoghi.apri('acquisto', {}, dispatch);
d.chiudi();
dialoghi.chiudiTutti();
dialoghi.toast('Anna compra Via Accademia', { livello: 'info', durata: 4000 });  // livello: info | successo | avviso | errore
```

I dialoghi leggono lo stato di gioco dall'ultimo `StatoClient` passato a
`dialoghi.aggiorna(statoClient, dispatch)` (lo fa `pannelli.render` a ogni
cambio): `dati` contiene quindi solo ciò che lo stato non dice. I dialoghi
"vivi" si ridisegnano a ogni nuovo stato e si chiudono da soli quando non
hanno più senso (asta finita, debito saldato, scambio risolto).

| `tipo` | `dati` | Azioni emesse |
|---|---|---|
| `acquisto` | `{}` | `compra` / `rifiutaAcquisto` |
| `asta` | `{}` | `offertaAsta {importo}` / `passaAsta`. Mostra il conto alla rovescia (`stato.scadenza`), denaro e proprietà di ogni giocatore colore per colore, e i rilanci rapidi «+10 / +50 / +100» che offrono subito l'offerta più alta più quella cifra (`dialoghi.rilancioRapido`; spenti per chi è già in testa) |
| `scambio` | `{}` (mostra la proposta pendente) oppure `{ nuovo: true, aId? }` (nuova proposta) | `proponiScambio` / `accettaScambio` / `rifiutaScambio` |
| `gestione` | `{ modalita: 'costruisci' \| 'vendi' \| 'ipoteca' \| 'disipoteca' }` | `costruisci` / `vendiCasa` / `ipoteca` / `disipoteca`. Per costruire servono due passi: il primo clic mostra il conto (`dialoghi.riepilogoCostruzione`: cosa si costruisce, quanto costa, quanto resta), «Conferma» invia l'azione |
| `costruzioni`, `ipoteca` | `{ indice?, modalita? }`: alias di `gestione` con la casella evidenziata | come `gestione` |
| `prigione` | `{}` | `lanciaDadi` / `pagaCauzione` / `usaCartaPrigione` |
| `debito` | `{}` | `vendiCasa` / `ipoteca` / `proponiScambio` / apre `bancarotta` |
| `bancarotta` | `{}` (conferma) | `dichiaraBancarotta` |
| `carta` | `{ mazzo, carta, chi? }` (sola lettura) | — |
| `dettaglioCasella` | `{ indice }` | eventuali azioni di gestione tramite `gestione` |
| `finePartita` | `{}` | — |
| `conferma` | `{ titolo, testo, conferma, annulla, pericolo?, azione? }` + `onConferma()` | `azione`, se presente (usato per `abbandona`) |

`toast(testo, { livello, durata, silenzioso })`: con `silenzioso: true` la
notifica è solo visiva (`aria-hidden`), per gli eventi che gli screen reader
sentono già dalla cronaca. Altri export usati da `pannelli.js`: `aperto()`,
`aggiorna()`, le utilità `euro`, `el`, `pulsante`, `motivoAzione`, …

Usa `<dialog>` nativo con `showModal()`, focus trap del browser, chiusura con
Esc, `aria-labelledby`. Un solo dialogo modale alla volta; aprirne un altro
chiude il precedente.

### 4.7 `lobby.js` — `render(radice, stato, dispatch)`

Disegna in `#lobby`: se `stato.partita` è `null` → due form ("Crea una
stanza" / "Entra con codice" con `codice` precompilato da `?stanza=`), nome e
colore; se in `lobby` → codice grande, pulsante "Copia link", elenco
giocatori con colori, "Avvia partita" (solo host, abilitato con >= 2
giocatori), "Esci". Emette `creaStanza`, `entraStanza {codice, nome, colore}`,
`avviaPartita`, `esciStanza`.

### 4.8 `app.js` — orchestrazione

Legge `?stanza=`, crea lo store, apre la rete, smista i messaggi in ingresso
(`entrato` → salva `io`; `stato` → `partita`; `evento` → `eventi` + toast
quando rilevante; `errore` → toast di errore), mostra/nasconde `#lobby`,
`#tabellone`, `#pannelli` in base a `fase`, e chiama i `render`.

---

## 5. Dati statici condivisi (di claude-2)

Entrambi i moduli sono **CommonJS puri**: nessuna dipendenza, nessuno stato,
oggetti congelati. Il server li rende disponibili al browser come ES module
generati (§3.5), quindi tutto ciò che deve arrivare al client deve essere
**JSON-serializzabile** (le funzioni di utilità restano solo lato server).

### 5.1 `server/gioco/tabellone.js`

```js
module.exports = {
  CASELLE,                    // array di 40 Casella, indice = posizione
  GRUPPI,                     // { marrone: { nome, colore, caselle: 2 }, celeste, rosa, arancione, rosso, giallo, verde, blu, stazione, societa }
  STIPENDIO_VIA,              // 200
  INDICE_VIA,                 // 0
  INDICE_PRIGIONE,            // 10
  INDICE_VAI_IN_PRIGIONE,     // 30
  CAUZIONE_PRIGIONE,          // 50
  AFFITTI_STAZIONE,           // [25, 50, 100, 200]
  MOLTIPLICATORI_SOCIETA,     // [4, 10]
  casella(indice),            // CASELLE[indice mod 40]
  indiciGruppo(gruppo),       // indici delle caselle del gruppo
  acquistabile(indice),       // tipo ∈ proprieta | stazione | societa
  prossimaCasellaDiTipo(daIndice, tipo),  // per le carte "più vicina"
};
```

`Casella` (tutti i campi sempre presenti, `null` dove non applicabile):

| Campo | Tipo | Note |
|---|---|---|
| `indice` | 0–39 | |
| `tipo` | `via` · `proprieta` · `stazione` · `societa` · `tassa` · `probabilita` · `imprevisti` · `prigione` · `parcheggio` · `vaiInPrigione` | |
| `nome` | stringa | nome italiano ufficiale |
| `gruppo` | chiave di `GRUPPI` \| `null` | stazioni → `'stazione'`, società → `'societa'` |
| `prezzo` | intero \| `null` | prezzo d'acquisto dalla banca |
| `affitti` | array \| `null` | `proprieta`: 6 valori `[0 case, 1, 2, 3, 4, albergo]` (indice = `caseCostruite`); `stazione`: 4 valori per 1–4 stazioni possedute; `societa`: `[4, 10]` moltiplicatori del tiro per 1–2 società |
| `costoCasa` | intero \| `null` | costo di una casa; l'albergo costa `costoCasa` in più delle 4 case |
| `importoTassa` | intero \| `null` | solo `tassa` (200 patrimoniale, 100 lusso) |
| `ipoteca` | intero \| `null` | valore d'ipoteca = `prezzo / 2` |

Esempi:

```json
{ "indice": 1,  "tipo": "proprieta", "nome": "Vicolo Corto", "gruppo": "marrone", "prezzo": 60,
  "affitti": [2, 10, 30, 90, 160, 250], "costoCasa": 50, "importoTassa": null, "ipoteca": 30 }
{ "indice": 5,  "tipo": "stazione",  "nome": "Stazione Sud", "gruppo": "stazione", "prezzo": 200,
  "affitti": [25, 50, 100, 200], "costoCasa": null, "importoTassa": null, "ipoteca": 100 }
{ "indice": 12, "tipo": "societa",   "nome": "Società Elettrica", "gruppo": "societa", "prezzo": 150,
  "affitti": [4, 10], "costoCasa": null, "importoTassa": null, "ipoteca": 75 }
{ "indice": 4,  "tipo": "tassa",     "nome": "Tassa patrimoniale", "gruppo": null, "prezzo": null,
  "affitti": null, "costoCasa": null, "importoTassa": 200, "ipoteca": null }
{ "indice": 30, "tipo": "vaiInPrigione", "nome": "In prigione!", "gruppo": null, "prezzo": null,
  "affitti": null, "costoCasa": null, "importoTassa": null, "ipoteca": null }
```

### 5.2 `server/gioco/carte.js`

```js
module.exports = {
  PROBABILITA,    // array di 16 Carta
  IMPREVISTI,     // array di 16 Carta
  TIPI_EFFETTO,   // array dei 10 valori ammessi per effetto.tipo
};
```

`Carta = { id, mazzo, testo, effetto }` con `id` `'P01'…'P16'` (Probabilità)
e `'I01'…'I16'` (Imprevisti), `mazzo` `'probabilita' | 'imprevisti'`, `testo`
la frase mostrata al giocatore, `effetto` un oggetto con `tipo` obbligatorio e
i parametri qui sotto. Ogni mazzo ha **esattamente una** carta `esciGratis`.

| `effetto.tipo` | Parametri | Semantica nel motore |
|---|---|---|
| `denaro` | `importo` intero (positivo riscuoti dalla banca, negativo paga alla banca) | `{ "tipo": "denaro", "importo": -50 }` |
| `vaiA` | `casella` 0–39, `incassaVia` bool | avanza **sempre in avanti** fino a `casella`; se `incassaVia` è vero **e** passa (o arriva) dal Via riscuote 200; poi risolve la casella (affitto/acquisto) |
| `vaiInPrigione` | — | posizione 10, `inPrigione: true`, niente 200, fine della mossa |
| `esciGratis` | — | `cartePrigione + 1`; la carta esce dal mazzo finché non viene usata |
| `indietro` | `passi` intero > 0 | arretra di `passi` senza passare dal Via; poi risolve la casella |
| `pagaPerCasa` | `perCasa`, `perAlbergo` interi | paga `perCasa × case + perAlbergo × alberghi` alla banca |
| `riscuotiDaTutti` | `importo` | ogni altro giocatore non fallito paga `importo` al pescante (chi non può → `debito` verso di lui) |
| `pagaATutti` | `importo` | il pescante paga `importo` a ogni altro giocatore non fallito |
| `vaiAllaStazionePiuVicina` | `moltiplicatoreAffitto` (2) | avanza alla prossima stazione (200 se passa dal Via); se posseduta paga l'affitto × moltiplicatore, se libera può comprarla |
| `vaiAllaSocietaPiuVicina` | `moltiplicatoreDadi` (10) | avanza alla prossima società; se posseduta tira i dadi e paga dadi × moltiplicatore, se libera può comprarla |

Esempi:

```json
{ "id": "P01", "mazzo": "probabilita", "testo": "Andate al Via!",
  "effetto": { "tipo": "vaiA", "casella": 0, "incassaVia": true } }
{ "id": "P05", "mazzo": "probabilita", "testo": "Uscite gratis di prigione. Potete conservare questa carta.",
  "effetto": { "tipo": "esciGratis" } }
{ "id": "I03", "mazzo": "imprevisti", "testo": "Fate tre passi indietro.",
  "effetto": { "tipo": "indietro", "passi": 3 } }
{ "id": "I07", "mazzo": "imprevisti", "testo": "Riparazioni: pagate 25 € per casa e 100 € per albergo.",
  "effetto": { "tipo": "pagaPerCasa", "perCasa": 25, "perAlbergo": 100 } }
{ "id": "I10", "mazzo": "imprevisti", "testo": "È il vostro compleanno: ogni giocatore vi dà 10 €.",
  "effetto": { "tipo": "riscuotiDaTutti", "importo": 10 } }
```

---

## 6. Eventi di gioco (`Evento`)

```json
{ "t": 1763204099000, "tipo": "affitto", "giocatoreId": "a7k2x9pq",
  "testo": "Anna paga 50 € a Bruno per Via Accademia", "dati": { "…": "…" } }
```

* `t` timestamp, `tipo` tra quelli sotto, `giocatoreId` il protagonista (può
  essere `null` per eventi di sistema), `testo` frase italiana pronta per la
  cronaca (il client può ignorarla e comporre la propria da `dati`).

| `tipo` | `dati` |
|---|---|
| `giocatoreEntrato` | `{ giocatoreId, nome, colore, bot? }` |
| `giocatoreUscito` | `{ giocatoreId }` |
| `connessione` | `{ giocatoreId, connesso }` |
| `partitaIniziata` | `{ ordine: [giocatoreId…], denaroIniziale, costruzione, regole, lancioIniziale }` |
| `regoleImpostate` | `{ regole }` (in `lobby`, da `impostaRegole`) |
| `proprietaIniziali` | `{ caselle: [indici] }` (variante `proprietaIniziali`) |
| `lancioOrdine` | `{ dadi, totale, giro, spareggio, automatico: null \| 'inattivo' \| 'disconnesso' }` |
| `spareggio` | `{ giocatori, totale, da, a, giro }` (`da`–`a` = posti in palio) |
| `ordineDeciso` | `{ ordine: [giocatoreId…] }` (seguito da `turno` 1) |
| `piatto` | `{ importo }` (variante `parcheggio`) |
| `acquistoRifiutato` | `{ casella, motivo: null \| 'inattivo' \| 'disconnesso' }` (variante `aste: false`: la casella resta alla banca) |
| `turno` | `{ giocatoreId, numero }` |
| `turnoSaltato` | `{ giocatoreId, motivo: 'disconnesso' \| 'inattivo' }` |
| `avvisoInattivita` | `{ giocatori: string[], secondi, debito: bool }`: solo come `evento` del server 30 s prima dello scadere del tempo (§3.4), non entra nel log |
| `dadi` | `{ dadi: [d1, d2], doppio, inPrigione, doppiConsecutivi, perAffitto?, motivo? }` (`perAffitto: true` per il lancio della carta "società più vicina", fatto dal giocatore in fase `lancioAffitto`: il `doppio` qui non conta; `motivo: 'disconnesso' \| 'inattivo'` se l'ha lanciato il gioco al posto suo) |
| `affittoDaLanciare` | `{ daId, aId, casella, moltiplicatore }`: la carta chiede a `daId` di lanciare i dadi per l'affitto della società (fase `lancioAffitto`) |
| `movimento` | `{ da, a, passi, passatoDalVia, causa: 'dadi' \| 'carta' }` (`passi` negativo per `indietro`) |
| `passaggioVia` | `{ importo, doppio }` (`doppio: true` con la variante `viaDoppio` fermandosi sul Via: 400 €) |
| `acquisto` | `{ casella, prezzo, tramite: 'banca' \| 'asta' }` |
| `affitto` | `{ daId, aId, casella, importo, moltiplicatore?, dadi? }`; su casella ipotecata l'affitto non è dovuto: `importo: 0` e `ipotecata: true`; con la variante `affittoInPrigione: false` e il proprietario in prigione: `importo: 0` e `inPrigione: true` |
| `abbandono` | `{ creditoreId \| null, motivo? }` (sempre seguito da `bancarotta`). `motivo` c'è solo quando è il server ad agire: `'assente'` (scollegato da 5 minuti) o `'debito'` (debito non saldato in tempo) |
| `host` | `{ giocatoreId, precedenteId }`: il ruolo di host è passato perché l'host di prima è scollegato (§3.4) |
| `tassa` | `{ casella, importo }` |
| `carta` | `{ mazzo: 'probabilita' \| 'imprevisti', carta: { id, testo, effetto } }` |
| `pagamento` | `{ daId, aId \| null, importo, motivo }` (carte, cauzione, interessi, riparazioni) |
| `prigione` | `{ motivo: 'casella' \| 'carta' \| 'treDoppi' }` |
| `uscitaPrigione` | `{ modo: 'cauzione' \| 'carta' \| 'doppio' \| 'terzoTurno' }` |
| `astaInizio` | `{ casella, partecipanti, esclusoId, riparte? }` (`esclusoId`: chi ha rinunciato all'acquisto e non partecipa, `null` nelle aste della banca; `riparte: true` quando il miglior offerente ha abbandonato: offerta azzerata, `asta.iniziataIl` nuovo, chi aveva passato torna in gara tranne falliti e scollegati) |
| `astaOfferta` | `{ casella, importo }` |
| `astaPasso` | `{ casella }` |
| `astaFine` | `{ casella, vincitoreId \| null, importo }` |
| `costruzione` | `{ casella, caseCostruite, costo }` |
| `vendita` | `{ casella, caseCostruite, ricavo, gruppoIntero? }` |
| `ipoteca` | `{ casella, importo }` |
| `disipoteca` | `{ casella, importo }` |
| `scambioProposto` | `{ scambio }` |
| `scambioAccettato` | `{ scambio }` |
| `scambioRifiutato` | `{ scambio, daId, motivo? }` (`daId` = chi ha rifiutato o ritirato; `daId: null` e `motivo: 'scaduto'` se è decaduto dopo 90 s senza risposta) |
| `debito` | `{ creditoreId \| null, importo, motivo, casella? }` |
| `debitoSaldato` | `{ creditoreId \| null, importo, motivo, casella? }` |
| `bancarotta` | `{ creditoreId \| null, proprieta: [indici], denaro }` |
| `finePartita` | `{ vincitoreId }` |
| `rivincita` | `{ giocatoreId }` (chi l'ha chiesta; testo «Anna propone la rivincita: si torna in sala d'attesa»). È il primo e unico evento della cronaca della sala d'attesa che segue (§3.4) |

---

## 7. Codici di errore

Tutti in `protocollo.ERRORI` (codice → messaggio italiano predefinito). Il
motore ritorna `{ errore: { codice, messaggio, dettagli? } }`; il server lo
incapsula in un messaggio `errore`.

Protocollo e stanze:
`MESSAGGIO_NON_VALIDO` · `TIPO_SCONOSCIUTO` · `STANZA_INESISTENTE` ·
`STANZA_PIENA` · `PARTITA_INIZIATA` · `NOME_NON_VALIDO` · `NOME_OCCUPATO` ·
`COLORE_NON_VALIDO` · `COLORE_OCCUPATO` · `GIA_IN_STANZA` · `NON_IN_STANZA` ·
`NON_HOST` · `POCHI_GIOCATORI` · `REGOLE_DA_IMPOSTARE` · `TOKEN_NON_VALIDO` · `SOLO_IN_LOBBY` ·
`ERRORE_INTERNO` (eccezione nel motore o nel server: l'azione non è
applicata) · `TROPPI_MESSAGGI` (anti-flood, più di 30 messaggi al secondo) ·
`TROPPE_STANZE` (5 stanze create dalla stessa connessione, 10 aperte dallo
stesso indirizzo, o 200 aperte sul server tutte con giocatori dentro)

Motore:
`AZIONE_NON_VALIDA` · `PARAMETRI_NON_VALIDI` · `GIOCATORE_NON_VALIDO` ·
`GIOCATORE_FALLITO` · `NON_IL_TUO_TURNO` · `FASE_ERRATA` ·
`FONDI_INSUFFICIENTI` · `CASELLA_NON_VALIDA` · `PROPRIETA_NON_TUA` ·
`NON_EDIFICABILE` · `GRUPPO_INCOMPLETO` · `NON_SULLA_CASELLA` · `COSTRUZIONE_NON_UNIFORME` ·
`CASE_ESAURITE` · `ALBERGHI_ESAURITI` · `NESSUNA_COSTRUZIONE` ·
`HA_COSTRUZIONI` · `IPOTECATA` · `GIA_IPOTECATA` · `NON_IPOTECATA` ·
`OFFERTA_BASSA` · `GIA_PASSATO` · `MIGLIOR_OFFERENTE` · `SCAMBIO_IN_CORSO` ·
`SCAMBIO_NON_TROVATO` · `SCAMBIO_VUOTO` · `NON_DESTINATARIO` · `NON_COINVOLTO` ·
`NON_IN_PRIGIONE` · `NESSUNA_CARTA_PRIGIONE` · `NON_DEBITORE` ·
`NON_IMPLEMENTATO` (riservato: non viene più emesso, tutte le azioni sono
implementate)

---

## 8. Regole implementate e semplificazioni dichiarate

Regolamento ufficiale, con queste scelte esplicite:

1. **Stipendio**: 200 € ogni volta che si passa o si arriva sul Via, anche via
   carta `vaiA`; mai andando in prigione né con `indietro`.
2. **Parcheggio gratuito**: non succede nulla (nessun "piatto" di tasse).
3. **Affitti**: proprietà `affitti[caseCostruite]`; con gruppo completo e
   nessuna costruzione l'affitto base è **raddoppiato** (anche se un'altra
   casella del gruppo è ipotecata); stazioni per numero possedute (le
   ipotecate contano nel numero); società dadi × 4 (una) o × 10 (due). Niente
   affitto su casella ipotecata né al proprietario stesso. L'affitto si paga
   anche se il proprietario è disconnesso o in prigione. Carta "stazione più
   vicina": affitto × 2; "società più vicina": nuovo lancio × 10 (il nuovo
   lancio non cambia `stato.dadi`, è in `dati.dadi` dell'evento `affitto`).
4. **Costruzioni**: solo con gruppo completo e non ipotecato, uniformi
   (differenza max 1 casa tra le caselle del gruppo), limitate dalle scorte
   (32 case, 12 alberghi). Albergo = 4 case + `costoCasa`; costruirlo
   restituisce 4 case alla banca. Vendita a metà prezzo, sempre uniforme; se
   la banca non ha 4 case da restituire, vendere un albergo vende insieme
   tutte le costruzioni del suo gruppo.
   **Semplificazione**: costruire, vendere, ipotecare e riscattare si può
   solo nel proprio turno (oltre che durante un proprio debito o un'asta a cui
   si partecipa), non "in qualunque momento" come nel regolamento ufficiale.
5. **Ipoteca**: incassa `ipoteca` (= prezzo/2), richiede nessuna costruzione in
   tutto il gruppo; disipoteca a `ipoteca + ceil(10%)`.
6. **Prigione**: 3 tentativi con i dadi; esce col doppio (muove, nessun
   rilancio); al terzo tentativo fallito paga 50 e muove. Cauzione 50 o carta
   in qualunque momento del proprio `daLanciare`. In prigione si incassano
   affitti e si può gestire il patrimonio.
7. **Tre doppi** consecutivi → prigione.
8. **Asta** all'inglese libera (§1.6), incremento minimo 1 €, senza chi ha
   rinunciato all'acquisto, con 20 secondi di tempo che ripartono a ogni
   offerta (non a ogni passo).
9. **Scambi**: solo caselle senza costruzioni; ipotecate trasferibili con
   interesse immediato del 10% a carico di chi riceve; carte prigione
   scambiabili; una sola proposta pendente per partita.
10. **Debito e bancarotta**: non si va mai in negativo; si entra in `debito` e
    si liquida. Bancarotta verso un giocatore: tutto a lui (costruzioni
    vendute alla banca, incasso al creditore; ipotecate restano ipotecate e
    il creditore paga subito il 10% d'interesse alla banca; carte prigione al
    creditore). Bancarotta verso la banca: le proprietà tornano libere e senza
    ipoteca e vanno **all'asta una dopo l'altra** tra i giocatori rimasti
    (`asteInAttesa`); le carte prigione tornano nei mazzi. "Pagate 50 € a ogni
    giocatore" crea un addebito separato verso ciascuno: in caso di
    bancarotta il creditore è quello del debito aperto. Fine partita quando
    resta un solo giocatore non fallito.
11. **Carte**: `esciGratis` resta al giocatore e torna in coda al **suo** mazzo
    quando usata; le altre tornano in coda subito. I turni hanno un limite di
    tempo solo contro chi non gioca affatto (§3.4: 3 minuti, 20 s in asta,
    5 minuti per un debito). La carta "società più vicina" non lancia i dadi
    da sola: li lancia il giocatore (fase `lancioAffitto`, §1.2).
12. **Disconnessioni e abbandono**: in partita il giocatore resta e può
    riconnettersi col token. Quando il turno passa, i disconnessi vengono
    **saltati** (evento `turnoSaltato`); se il disconnesso è già di turno,
    blocca un'asta o ha uno scambio pendente, dopo 45 s il server chiama
    `motore.gestisciDisconnessione`; un debitore assente da 3 minuti viene
    dichiarato in bancarotta d'ufficio (§3.4). Chi vuole lasciare la partita
    usa `abbandona`: equivale a una bancarotta volontaria.
13. **Prigione al terzo tentativo** senza liquidità: il giocatore esce, si
    muove e la cauzione diventa un `debito` (`motivo: 'cauzione'`) verso la
    banca; gli effetti della casella d'arrivo si applicano dopo.

## 3.7 Admin

Il client che conosce la chiave (`/#admin=CHIAVE`, salvata in
`localStorage['monopoly.admin']`) manda `autenticaAdmin` appena il socket si
apre, prima di `riconnetti`.

| Messaggio | Campi | Risposta | Note |
|---|---|---|---|
| `autenticaAdmin` | `chiave` | `{ tipo: 'admin', ok: true, indirizzo }` (`indirizzo` = quello di `index.ipDi`, per controllare i limiti dietro un proxy) | Confronto a tempo costante con `ADMIN_CHIAVE`; errore `ADMIN_NON_VALIDO`, 5 tentativi sbagliati chiudono la connessione (1008). Il socket admin che entra o rientra in una stanza ne diventa `adminId` e `hostId` (`stanze.rendiAdmin`, evento `admin`), solo se la stanza non ha già un admin ancora dentro: resta il primo. Niente limiti di stanze per connessione o per indirizzo. |
| `chiudiStanza` | — | a tutti `errore STANZA_INESISTENTE` ("chiusa dall'admin" / "dall'host") e chiusura 4002 | Solo l'host o l'admin della stanza (`stanze.puoComandare`, altrimenti `NON_ADMIN`). |
| `cacciaGiocatore` | `giocatoreId` | al giocatore `errore CACCIATO` e chiusura **4003**; agli altri `evento` + `stato` | Solo l'host o l'admin (`NON_ADMIN`); non se stessi (`GIOCATORE_NON_VALIDO`), mai l'admin (`NON_ADMIN`). In lobby: `esci`. In partita: `abbandona` per lui (bancarotta verso la banca), token cambiato, `connesso: false`. |
| `cediAdmin` | `giocatoreId` | a tutti `evento admin` («X cede l'admin a Y») + `stato` con i nuovi `adminId`/`hostId` | Solo l'admin (`NON_ADMIN`); verso un altro giocatore della stanza, ancora in gara se la partita è iniziata (`GIOCATORE_NON_VALIDO`). Chi riceve diventa admin e host (`stanze.cediAdmin`). |
| `lasciaAdmin` | — | al mittente `{ tipo: 'admin', ok: false }`; se era l'admin della stanza, a tutti `evento admin` (`dati: { giocatoreId: null, precedenteId }`) + `stato` con `adminId: null` | «Esci da admin su questo browser»: la connessione non è più admin e la stanza resta senza admin; chi esce resta host (`stanze.lasciaAdmin`). Il client cancella `localStorage['monopoly.admin']`. |
| `prendoTempo` | — | nessuna risposta; se è servito, a tutti `stato` con la nuova `scadenza` | Chi è di turno in fase `mossa` apre una finestra per decidere: i 15 s per finire il turno diventano 60 s, una volta per turno (`stanze.prendoTempo`, §3.4). Negli altri casi viene ignorato. |
| `tempoScambio` | `scambioId` | a tutti `evento tempoScambio` + `stato` con la nuova `scadenzaScambio`; errori `SCAMBIO_NON_TROVATO`, `NON_DESTINATARIO`, `TEMPO_ESAURITO` | «Prendi tempo (+30 s)» sulla proposta ricevuta: fino a 150 s in tutto (`stanze.prendiTempoScambio`, §3.4). |

In partita, se l'host (che non sia l'admin) fa bancarotta o viene tolto, il
ruolo passa al primo giocatore ancora in gara (`stanze.aggiornaHost`, anche in
`stato.hostId`); se perde la connessione per più di 45 s passa al primo
collegato (§3.4).

