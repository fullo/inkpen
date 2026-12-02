# Inkpen

*[English](README.md)*

Un'estensione per [pi](https://github.com/badlogic/pi-mono) che lo fa lavorare bene con
[Inkwell](https://github.com/fullo/inkwell), un motore di inferenza locale con cache del prefisso.

L'obiettivo: lavorare su materiale molto più grande di quello che sta comodo nel contesto (un milione di token di
libri, appunti e trascrizioni) senza rallentare la generazione. Ogni token generato legge la cache KV dell'intero
contesto, quindi su una RTX 5060 Ti 16 GB la generazione rallenta così (misure a 32K, 128K e 256K, oltre è una stima):

| contesto | preciso (NVFP4) | veloce (IQ3) |
|---|---|---|
| 32K | 39,5 tok/s | 55,2 tok/s |
| 128K | 26,8 | 37,9 |
| 256K | 18,8 | 26,7 |
| 512K | 11,7 | 16,8 |
| 1M | 7,0 | 10,0 |

Caricare un milione di token nel contesto costa anche più di un'ora di lettura (stima: 837 s già a 256K). Per questo Inkpen tiene il materiale
*raggiungibile* invece che *caricato*: un contesto piccolo e stabile, che il server tiene in cache, le fonti cercate
quando servono, e una compattazione che non butta via la cache.

## Cosa fa

| | |
|---|---|
| **Provider Inkwell** | All'avvio registra i modelli `inkwell/…` leggendo `GET /v1/inkwell/profile`, ognuno con il contesto che il server ha davvero per quella modalità. Non serve la voce in `models.json`. |
| **Compattazione in loco** | La compattazione di pi rimanda la conversazione vecchia come un prompt nuovo (una rilettura completa: minuti a 100K token) e perde l'inizio della conversazione. Inkpen chiede il riassunto come un turno in più della conversazione in cache (l'ultima richiesta identica più un messaggio, così Inkwell legge solo l'istruzione) e tiene l'inizio (il compito e ciò che è stato letto per primo) parola per parola: dopo la compattazione il prompt comincia ancora con lo stesso `[system][inizio]`. |
| **Budget di velocità** | Compatta quando il contesto renderebbe la generazione più lenta di `INKPEN_MIN_DECODE` token/s (25 di default: circa 150K token con i pesi precisi, 290K con quelli veloci), usando le misure del profilo di Inkwell. |
| **`save_rule`** | Uno strumento per le decisioni durature (tono, terminologia, fonti, struttura). Le regole si aggiungono in fondo alla conversazione (nessuna perdita di cache) e restano in un blocco fisso in cima a ogni riassunto. `/rules` le elenca. |
| **`corpus_search`** | Ricerca BM25 in una cartella di file Markdown, di testo e di sottotitoli: restituisce i passaggi con `file:riga`, così il modello legge venti passaggi invece di libri interi. |
| **`web_fetch`** | Una pagina web in Markdown (solo il contenuto principale, con Readability di Firefox), tagliata se serve alle sezioni che contengono le parole cercate. Nessuna chiamata al modello. |
| **Contatore** | Nel piè di pagina: modalità, contesto usato, cache dell'ultima richiesta, velocità di generazione a questo contesto, costo di una rilettura completa. `/inkpen` mostra i dettagli. Avvisa prima dei cambi che costringono Inkwell a rileggere tutto (livello di ragionamento, modalità). |

## Installazione

```bash
pi install git:github.com/fullo/inkpen
pi --model inkwell/inkling-2-mini-precise --thinking low
```

oppure da una copia locale: `pi install /percorso/di/inkpen` (poi `npm install` in quella cartella).
Se avevi aggiunto la voce `inkwell` in `~/.pi/agent/models.json`, toglila: il provider lo registra Inkpen.

| variabile | default | |
|---|---|---|
| `INKWELL_URL` | `http://127.0.0.1:8085` | server Inkwell |
| `INKPEN_MIN_DECODE` | `25` | velocità di generazione da difendere, token/s (`0`: compatta solo vicino al limite del contesto) |
| `INKPEN_HEAD_SHARE` | `0.25` | quota del contesto che l'inizio tenuto parola per parola può occupare |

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

## Limiti

- Dopo una compattazione l'inizio resta in cache solo se Inkwell ha un checkpoint in quel punto. Inkwell salva i
  checkpoint ai confini dei messaggi dei prompt lunghi (ad almeno 4.096 token di distanza, gli ultimi otto di ogni
  prompt), quindi di solito si riusa fino all'ultimo checkpoint dentro l'inizio, non sempre tutto.
- Il riassunto in loco funziona con Inkwell (e con qualunque server compatibile OpenAI). Con altri provider Inkpen
  usa il riassunto di pi, tenendo comunque l'inizio e le regole.
- Il budget di velocità richiede nel profilo almeno due lunghezze di contesto misurate per la modalità in uso.
- I nomi degli strumenti e i messaggi sono in inglese, come quelli di pi.

## Sviluppo

```bash
npm install
npm test          # test di unità
npm run e2e       # pi vero in modalità RPC contro un finto Inkwell (test/mock-inkwell.mjs)
npm run typecheck
```

## Licenza

MIT
