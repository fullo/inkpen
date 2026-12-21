# Inkpen

*[English](README.md)*

Un'estensione per [pi](https://github.com/badlogic/pi-mono) che lo fa lavorare bene con
[Inkwell](https://github.com/fullo/inkwell), un motore di inferenza locale con cache del prefisso.

**Pensato per Inkwell 0.7 e successivi** (provato con la 0.9); i numeri di questa pagina vengono da Inkwell 0.7.4. Con i server più vecchi funziona lo stesso:
Inkpen legge le velocità dal profilo di ciascun server, e `/inkpen` mostra che cosa ha ottenuto il motore caricato solo
con Inkwell 0.7 o successivo.

L'obiettivo: lavorare su materiale molto più grande di quello che sta comodo nel contesto (un milione di token di
libri, appunti e trascrizioni) senza rallentare la generazione. Ogni token generato legge la cache KV dell'intero
contesto, quindi su una RTX 5060 Ti 16 GB con Inkwell 0.7.4 e la KV mista predefinita la generazione rallenta così (la
retta 1/velocità = a + b·n ricavata dalle misure a 32K e 128K per i pesi precisi e a 32K, 128K e 256K per quelli
veloci; le altre righe sono una stima; misure nelle [misure di release](https://github.com/fullo/inkwell/blob/v0.7.4/docs/measurements/2026-12-12_v0.7.4-release/results.md)):

| contesto | preciso (NVFP4) | veloce (IQ3) |
|---|---|---|
| 32K | 62,2 tok/s | 70,1 tok/s |
| 128K | 49,3 | 59,0 |
| 256K | 38,6 | 48,7 |
| 512K | 26,9 | 36,1 |
| 1M | 16,8 | 23,8 |

Anche caricare un testo grande nel contesto richiede tempo: 280 s già per 256K token con i pesi veloci (misurati 929
token/s). Per questo Inkpen tiene il materiale
*raggiungibile* invece che *caricato*: un contesto piccolo e stabile, che il server tiene in cache, le fonti cercate
quando servono, e una compattazione che non butta via la cache.

## Cosa fa

| | |
|---|---|
| **Provider Inkwell** | All'avvio registra i modelli `inkwell/…` leggendo `GET /v1/inkwell/profile`, ognuno con il contesto che il server ha davvero per quella modalità. Non serve la voce in `models.json`. |
| **Compattazione in loco** | La compattazione di pi rimanda la conversazione vecchia come un prompt nuovo (una rilettura completa: minuti a 100K token) e perde l'inizio della conversazione. Inkpen chiede il riassunto come un turno in più della conversazione in cache (l'ultima richiesta identica più un messaggio, così Inkwell legge solo l'istruzione) e tiene l'inizio (il compito e ciò che è stato letto per primo) parola per parola: dopo la compattazione il prompt comincia ancora con lo stesso `[system][inizio]`. |
| **Punto di compattazione che si adatta** | Inkwell riserva il contesto una volta sola e un contesto riservato non costa velocità, quindi la finestra resta com'è e Inkpen sposta solo il punto in cui pi compatta. Una sessione comincia a compattare all'80% del contesto di Inkwell (`INKPEN_COMPACT_AT`). Dopo ogni compattazione la prima risposta dice da quanti token il contesto riparte davvero (system prompt, inizio, riassunto, messaggi recenti); se prima della compattazione successiva resta meno del margine che serve alla conversazione (`INKPEN_MIN_ROOM`, oppure il doppio della crescita più grande del prompt tra due risposte, per esempio la lettura di un file grande), il punto si alza, al massimo fino a `finestra - reserveTokens`. Se non basta, la compattazione successiva tiene un inizio più corto e meno messaggi recenti, e Inkpen lo dice. I messaggi recenti che una compattazione tiene sono contati in token reali: pi conta circa 4 caratteri per token, che sul codice è circa la metà del conteggio reale. `/inkpen` mostra il punto, il margine e che cosa terrà la prossima compattazione. |
| **Budget di velocità** | Compatta quando il contesto renderebbe la generazione più lenta di `INKPEN_MIN_DECODE` token/s (25 di default: circa 320K token con i pesi precisi e, per stima, 970K con quelli veloci), usando le misure del profilo di Inkwell. |
| **`save_rule`** | Uno strumento per le decisioni durature (tono, terminologia, fonti, struttura). Le regole si aggiungono in fondo alla conversazione (nessuna perdita di cache) e restano in un blocco fisso in cima a ogni riassunto. `/rules` le elenca. |
| **`corpus_search`** | Ricerca BM25 in una cartella di file Markdown, di testo e di sottotitoli: restituisce i passaggi con `file:riga`, così il modello legge venti passaggi invece di libri interi. |
| **`web_fetch`** | Una pagina web in Markdown (solo il contenuto principale, con Readability di Firefox), tagliata se serve alle sezioni che contengono le parole cercate. Nessuna chiamata al modello. |
| **`/btw`** | Una domanda a lato sulla conversazione. La richiesta è la conversazione in cache più la domanda, quindi Inkwell legge solo la domanda; la risposta si vede ma non entra nella storia. |
| **`delegate`** | Uno strumento che fa svolgere un compito di lettura a una sessione pi separata e breve (strumenti di sola lettura) e restituisce solo un resoconto compatto con le fonti `file:riga`. |
| **Sentinella dei loop** | Inkling-2-Mini a volte continua a ripetere lo stesso ragionamento, soprattutto quando fa il debug di codice (lo dice la sua model card). Inkpen legge il ragionamento mentre arriva e cerca una frase di 12 parole che continua a tornare, oppure un ragionamento recente che si comprime troppo bene (un loop che cambia un po' le parole). Anche la risposta viene controllata, con il doppio delle ripetizioni, perché una tabella o un elenco possono ripetersi apposta. La prima volta avvisa e basta. Se dopo l'avviso torna la stessa ripetizione, interrompe la risposta e chiede al modello di rispondere con quello che sa già. Il livello di ragionamento non cambia, così Inkwell tiene la cache. La stessa regola vale per gli strumenti: la terza chiamata identica di fila (stesso strumento, stessi argomenti) riceve un avviso, la successiva viene bloccata. Vengono controllate anche le letture senza modifiche: dopo 30 letture di fila (read, grep, `sed -n`, `cat`...) senza una modifica, una scrittura o un comando che esegue qualcosa, Inkpen avvisa; da 45 blocca le letture successive (il 9/12 una sessione ha fatto 382 `sed -n` leggermente diversi sullo stesso file in 20 minuti). `INKPEN_READS_WARN` / `INKPEN_READS_BLOCK` cambiano i limiti, 0 spegne ciascuno; avvisi e blocchi finiscono in `INKPEN_LOOP_LOG`. `/inkpen loops` mostra i contatori. |
| **Letture che non mostrano niente di nuovo** | Una lettura conta se almeno l'80% delle righe che stampa è già stato mostrato nella sessione. A 15 Inkpen avvisa, e il modello vede l'avviso dopo il testo che ha letto; da 25 blocca le letture successive. Il contatore riparte quando un file del progetto cambia davvero (Inkpen guarda il file, non il comando), quando un comando esegue qualcosa (test, node), dopo una compattazione e a un nuovo messaggio dell'utente. Le letture con righe nuove e le scritture nella cartella temporanea non contano e non azzerano. Le soglie vengono da una simulazione su 65 sessioni registrate dall'8 al 21/12: i tre cicli di letture ricevono l'avviso alle chiamate 28-34 e il blocco alle 44-46 (erano andati avanti per 194-384 chiamate), e nessuna delle 59 sessioni consegnate viene bloccata; una riceve l'avviso, ed era in stallo. I cicli visti sono solo tre, tutti sullo stesso file e con lo stesso modello, e le soglie sono state scelte su queste stesse sessioni. `INKPEN_STALE_WARN` / `INKPEN_STALE_BLOCK` le cambiano, 0 spegne ciascuna. |
| **Chiamate illeggibili** | Dalla prossima versione di Inkwell (fullo/inkwell#37), una chiamata a uno strumento il cui JSON Inkwell non riesce a leggere chiude la richiesta con un errore che contiene il testo grezzo. pi tiene i messaggi di errore fuori dal contesto del modello, e li ritenta solo quando il testo dell'errore contiene per caso le sue parole da errore di rete (nella seconda prova Anne Pro 2, 13 errori su 14 sono stati ritentati solo perché il testo grezzo conteneva `"timeout"`). In tutti e due i casi il modello non vede il suo errore. Inkpen chiude quel messaggio in modo normale e aggiunge una breve nota prima del turno successivo: cosa non andava, il testo grezzo (primi 1000 e ultimi 500 caratteri) e la forma attesa, `{"name": ..., "arguments": {...}}`. Dopo 3 chiamate illeggibili di fila l'errore torna a pi. |
| **Progetti (sessioni di Inkwell)** | Con Inkwell 0.8 ogni richiesta porta l'header `X-Inkwell-Session` con un nome preso dalla cartella del progetto (la sua ultima parte più 6 cifre esadecimali del percorso intero), senza nessun passo da parte dell'utente. Inkwell tiene in VRAM un progetto, lo salva su disco quando un altro progetto prende la GPU e conserva su disco i progetti usati per ultimi: tornando a un progetto lo rilegge dal disco invece di ricominciare da capo. Mentre Inkwell salva un progetto o aspetta un'altra richiesta, il piè di pagina lo dice con i secondi di attesa; quando pi si chiude, Inkpen chiede a Inkwell di salvare il progetto. `INKWELL_SESSION` imposta il nome a mano, `INKWELL_SESSION=off` non manda l'header. Le versioni precedenti di Inkwell ignorano l'header. |
| **Contatore** | Nel piè di pagina: modalità, contesto usato, cache dell'ultima richiesta, velocità di generazione a questo contesto, costo di una rilettura completa. `/inkpen` mostra i dettagli. Avvisa prima dei cambi che costringono Inkwell a rileggere tutto (livello di ragionamento, modalità). |

## `/btw` e `delegate`: quando usarli

Tutti e due tengono piccola la conversazione principale, in modi opposti. `/btw` *vede* tutta la conversazione e non
ci aggiunge niente; `delegate` non ne vede *niente*, legge molto e aggiunge solo un breve resoconto.

### `/btw`

Stai rivedendo il capitolo 6 di *KPI the Right Way* in una sessione già a 120K token, e non ricordi più se la regola
3-5-10 l'avete fissata prima o dopo la discussione sulla North Star.
`/btw dove abbiamo fissato la regola 3-5-10, e perché?` risponde in pochi secondi, perché Inkwell riusa tutta la
conversazione in cache e legge solo la domanda. Fatta come messaggio normale, la domanda e la risposta resterebbero
nel contesto per tutta la sessione e finirebbero in ogni riassunto.

A metà di una lunga riscrittura vuoi controllare lo stato del lavoro senza deviare il modello:
`/btw quanti esempi di Karma Inc. abbiamo usato finora, e in quali capitoli?` Dopo, il modello continua il suo
compito esattamente come prima.

Usalo per domande su ciò che è *già* nella conversazione: orientarsi, ricordare, verificare al volo. Non chiama
strumenti, quindi non può leggere materiale nuovo. Inkwell serve una richiesta alla volta, quindi un `/btw` fatto
mentre il modello sta generando aspetta la fine del turno.

### `delegate`

Per il capitolo 12 al modello servono i punti chiave delle due registrazioni del workshop in `fonti/` (due
trascrizioni, decine di migliaia di token). Lette nella sessione principale, rallenterebbero ogni token successivo e
resterebbero lì fino alla compattazione seguente. Con `delegate("Leggi fonti/*.vtt ed elenca i 10 punti che i
partecipanti hanno trovato più difficili, con file:riga")` le legge una sessione separata, che restituisce una pagina
di risultati; la sessione principale legge solo quella pagina e le righe che decide di citare.

Dopo un giro di correzioni annotate in `stato-libro.md`, vuoi sapere se il glossario è ancora allineato ai capitoli.
`delegate("Confronta appendice-a-glossario-completo.md con i capitoli 1-12: elenca ogni termine definito in modo
diverso, con file:riga per entrambi")` passa tutti i capitoli; la sessione principale riceve l'elenco delle
differenze e fa lei le modifiche.

Usalo quando un compito richiede di leggere molto *una volta sola* e contano solo le conclusioni. Non usarlo per
ricerche piccole (`corpus_search` costa meno) né per modificare file (la sessione delegata è di sola lettura). Con
Inkwell ha un costo: la sessione delegata prende il posto della conversazione principale nella cache della GPU, e il
turno principale successivo la ricarica dalla cache su disco (circa un secondo se c'è un checkpoint, altrimenti una
rilettura completa). Inkwell 0.4 tiene in memoria fino a quattro stati, quindi un compito delegato breve di solito
lascia al suo posto quello principale; uno lungo può ancora toglierlo.

## Installazione

Serve pi 0.85 o successivo (pacchetto `@earendil-works/pi-coding-agent`); provato con 0.85.0 e 1.7.0.

```bash
pi install git:github.com/fullo/inkpen
pi --model inkwell/inkling-2-mini-precise --thinking low
```

oppure da una copia locale: `pi install /percorso/di/inkpen` (poi `npm install` in quella cartella).
Se avevi aggiunto la voce `inkwell` in `~/.pi/agent/models.json`, toglila: il provider lo registra Inkpen.
pi 1.x ignora il `.pi/settings.json` di un progetto finché non dichiari il progetto fidato: metti le impostazioni di
compattazione in `~/.pi/agent/settings.json`. Inkpen spegne il cache warming di pi per Inkwell (la sua cache non
scade, e le richieste di riscaldamento terrebbero solo occupata la GPU).

| variabile | default | |
|---|---|---|
| `INKWELL_URL` | `http://127.0.0.1:8085` | server Inkwell |
| `INKWELL_API_KEY` | nessuna | la chiave di un Inkwell che ascolta in rete (`inkwell serve --host 0.0.0.0 --api-key CHIAVE`, Inkwell 0.8); va in `Authorization: Bearer` a ogni richiesta. Non serve per un Inkwell sulla stessa macchina |
| `INKWELL_SESSION` | dalla cartella del progetto | nome della sessione di Inkwell (1-64 lettere, cifre, `.`, `_`, `-`); `off` non manda l'header |
| `INKPEN_MIN_DECODE` | `25` | velocità di generazione da difendere, token/s (`0`: compatta solo vicino al limite del contesto) |
| `INKPEN_HEAD_SHARE` | `0.25` | quota del contesto che l'inizio tenuto parola per parola può occupare |
| `INKPEN_COMPACT_AT` | `0.8` | dove una sessione comincia a compattare, come quota del contesto di Inkwell (`1`: il punto di pi, `finestra - reserveTokens`) |
| `INKPEN_MIN_ROOM` | `32768` | token di margine voluti tra il contesto dopo una compattazione e la compattazione successiva; un valore di partenza, non ancora regolato sulle misure |
| `INKPEN_RECENT_MIN` | `8192` | messaggi recenti che una compattazione tiene sempre, in token reali, anche quando il margine è poco |
| `INKPEN_LOOP_WATCH` | attiva | `off` spegne la sentinella dei loop e i due controlli sulle letture |
| `INKPEN_STALE_WARN` / `INKPEN_STALE_BLOCK` | `15` / `25` | letture che non mostrano niente di nuovo prima dell'avviso / prima del blocco (0 = spento) |
| `INKPEN_LOOP_WORDS`, `INKPEN_LOOP_REPEATS` | `12`, `5` | una frase di tante parole, vista tante volte, è una ripetizione |
| `INKPEN_LOOP_LOG` | nessuno | file JSONL con una riga per ogni avviso, interruzione, chiamata bloccata e risposta tagliata a `max_tokens` |
| `INKPEN_UNREADABLE_LIMIT` | `3` | chiamate illeggibili di fila che ricevono una nota; `0` le lascia a pi |

## Come costruire il contesto

Inkwell riusa la KV di ogni prompt che comincia come uno precedente, e qualsiasi cambio all'inizio del prompt lo
costringe a rileggere tutto. In pratica:

1. **Prima ciò che è stabile, in fondo ciò che è nuovo.** Prima il prompt di sistema e i file di memoria
   (`AGENTS.md`, `CLAUDE.md`), poi il libro o i documenti della sessione, poi la conversazione. Non modificare a metà
   sessione i file di memoria che pi carica nel prompt di sistema: pi li ricarica solo con `/reload` o in una
   sessione nuova, e lì si rilegge tutto.
2. **Non cambiare livello di ragionamento o modalità a metà sessione.** Inkwell scrive il livello di ragionamento
   prima del primo messaggio, quindi un cambio fa rileggere tutto; cambiare modalità ricarica anche i pesi (15-30 s).
3. **Prima cerca, poi leggi.** `corpus_search` per trovare i passaggi, `read` con `offset`/`limit` per le righe che
   servono. Un libro intero nel contesto rallenta ogni token per il resto della sessione.
4. **Un'unità di lavoro per sessione.** Un capitolo o una giornata di workshop: l'inizio (compito e fonti chiave)
   resta parola per parola attraverso le compattazioni, il resto viene riassunto quando si arriva al budget di velocità.
5. **Le decisioni in `save_rule`.** Ciò che deve valere per tutto il lavoro sopravvive parola per parola a ogni
   compattazione.

## Sandbox per progetto (cartelle ammesse e timeout di bash)

pi non ha una sandbox. La sua pagina sulla sicurezza dice: «The working folder controls resource discovery and the
default location for tools, but it does not prevent commands from accessing other paths available to the Pi
process» (pi `docs/security.md`), e il suo strumento bash non ha un timeout predefinito («no default timeout»).
Il 9/12 una sessione di pi ha cercato su tutto il disco con `find /` per 49 minuti, mentre doveva lavorare in una
sola cartella di progetto.

Inkpen può limitare gli strumenti di pi alle cartelle ammesse per un progetto. L'utente mette nel progetto questo file:

```json
// .pi/inkpen-sandbox.json
{ "allow": [".", "C:/Users/me/AppData/Local/Temp"], "bashTimeout": 120, "bashTimeoutMax": 600 }
```

oppure imposta `INKPEN_SANDBOX_ALLOW=".;C:/Users/me/AppData/Local/Temp"` (e `INKPEN_BASH_TIMEOUT`,
`INKPEN_BASH_TIMEOUT_MAX`). `INKPEN_SANDBOX=off` la spegne. Senza nessuno dei due non cambia nulla.

- `read`, `write`, `edit`, `ls`, `grep`, `find`: un percorso fuori dalle cartelle ammesse viene bloccato, e il
  modello riceve il motivo. I percorsi possono essere scritti come `C:\x`, `C:/x`, `/c/x` di Git Bash, `~` o `$HOME`.
- `bash`: un comando che nomina un percorso fuori dalle cartelle ammesse (assoluto, `~`, `$HOME` o con `..`) viene
  bloccato. Un comando senza timeout riceve `bashTimeout` secondi; uno più lungo viene ridotto a `bashTimeoutMax`.
- Il modello non può modificare `.pi/inkpen-sandbox.json`.

È un parapetto per un agente che sta cercando di fare il suo lavoro, non un confine di sicurezza: uno script, una
variabile o un programma lanciato da bash può ancora raggiungere altri file. Per un confine vero si fa girare pi in
un container o in una macchina virtuale (pi `docs/containerization.md`). Provato con pi 1.7 vero e un modello finto:
`npm run e2e:sandbox`.

## Lavorare sotto un master

Inkpen può far lavorare pi come aiutante di un agente master (per esempio Claude Code), che fa al proprietario le
domande sui punti aperti, scrive un brief e controlla il risultato criterio per criterio. Il protocollo e i risultati
di due prove sono in [docs/verification-loop.md](docs/verification-loop.md) (in inglese); i test di qualità usati per
misurarlo sono in [quality/](quality/README.md).

## Limiti

- Con Inkwell 0.4 o successivo, Inkpen marca la fine dell'inizio con `cache_control`: Inkwell tiene lì uno stato
  ripristinabile e dopo una compattazione il prompt si legge solo da lì in poi. `/btw`, il riassunto in loco e
  `delegate` non tolgono più dalla memoria la conversazione principale (`side_branches`). `/inkpen` mostra se
  Inkwell ha confermato il checkpoint.
- Con le versioni precedenti di Inkwell non ci sono segni: dopo una compattazione l'inizio resta in cache solo se
  Inkwell ha per caso un checkpoint in quel punto, e il turno principale dopo un `/btw` o un riassunto rilegge
  tutto il prompt (misurato: circa 25 s con 5-6 mila token).
- Il riassunto in loco funziona con Inkwell (e con qualunque server compatibile OpenAI). Con altri provider Inkpen
  usa il riassunto di pi, tenendo comunque l'inizio e le regole.
- Il budget di velocità richiede nel profilo almeno due lunghezze di contesto misurate per la modalità in uso.
- Il punto di compattazione si sposta dicendo a pi una finestra più piccola di quella reale (pi compatta oltre
  `contextWindow - reserveTokens`), quindi la riga di stato di pi mostra quella finestra più piccola; la riga di
  stato di Inkpen e `/inkpen` mostrano il contesto reale di Inkwell e il punto di compattazione. Dentro una
  sessione il punto non scende mai.
- `/btw` richiede almeno una risposta di Inkwell nel processo pi in corso (riusa esattamente quella richiesta).
- `delegate` esegue un compito alla volta e la sua sessione è di sola lettura.
- I nomi degli strumenti e i messaggi sono in inglese, come quelli di pi.

## Sviluppo

```bash
npm install
npm test          # test di unità
npm run e2e       # pi vero in modalità RPC contro un finto Inkwell (test/mock-inkwell.mjs)
npm run e2e:loop  # lo stesso, con un finto Inkwell che va in loop: avviso, interruzione, richiesta della risposta
npm run e2e:unreadable  # lo stesso, con un finto Inkwell che non riesce a leggere la prima chiamata: una nota, nessun nuovo tentativo alla cieca
npm run typecheck
```

## Licenza

MIT
