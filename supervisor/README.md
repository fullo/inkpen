# Supervisione master + pi (prova, 8/12/2026)

Strumenti per far lavorare un agente locale (pi + Inkpen + Inkwell) sotto un agente master (per esempio Claude Code),
secondo le regole del paper arXiv 2510.26585 e lo script di supervisione proposto da Francesco.
Stato: provati a vuoto in cloud con un modello finto (nessuna GPU). Non ancora provati con Inkwell vero.

## Come funziona

Tutto passa da una cartella del compito, leggibile da tutti gli harness:

| File | Chi lo scrive | Cosa contiene |
| --- | --- | --- |
| task.md | master | il compito, con criteri di completamento |
| events.jsonl | estensione in pi | una riga per evento utile: domanda, ciclo, errore di uno strumento, fine del turno, consegna |
| status.json | estensione in pi | stato corrente (in corso / fermo, turni, errori, cicli, domanda in sospeso) |
| help/Hn.md | pi (strumento `ask_supervisor`) | domanda al master; scritta in .tmp e poi rinominata |
| replies/Rn.md, replies/Mn.md | master (`reply.mjs`) | risposta a Hn, oppure un messaggio; pi la riceve come `REPLY Hn` |
| delivery.json | pi (strumento `deliver`) | rapporto finale in formato fisso: esito, sintesi, file, come verificare, dubbi |

Regole senza modello (come il filtro del paper): l'estensione scrive in events.jsonl solo domande, cicli (stessa
chiamata tre volte di fila), errori degli strumenti, fine del turno e consegna. Il master non controlla a intervalli:
lancia `wait.mjs`, che resta fermo senza consumare token e restituisce solo le righe nuove utili.

## File

- `../src/supervisor.ts`: estensione per pi (strumenti `ask_supervisor` e `deliver`, registro eventi, inserimento delle risposte).
  Funziona sia con pi in modo RPC sia con pi aperto nel terminale: basta la variabile `INKPEN_SUPERVISOR_DIR`.
  Sta nel ramo di prova di Inkpen, non ancora caricata di default (va passata con `-e`).
- `run-pi.mjs`: avvia pi in modo RPC per un compito (il master avvia pi).
- `wait.mjs`: attesa senza modello per il master. Uscita 0 = c'è qualcosa da guardare, 3 = scaduto il tempo.
- `reply.mjs`: risposta del master (`H3 "testo"`) o messaggio (`msg "testo"`).
- `verify-citations.mjs`: verifica le schede (citazione esatta presente nel file indicato).
- `verify-change.mjs`: verifica una modifica al codice (file ammessi + test).
- `verify-web.mjs`: verifica le citazioni dal web (riscarica la pagina e cerca la frase).
- `test/dry-run.mjs`, `test/mock-model.mjs`: prova a vuoto, senza GPU.

## Uso dal master (Claude Code)

```
# 1. compito
mkdir C:\agenti\t1 ; scrivere C:\agenti\t1\task.md
# 2. avvio (in background)
node run-pi.mjs C:\agenti\t1 F:\GitHub\the-right-way --inkpen F:\GitHub\inkpen --model inkwell/inkling-2-mini-precise
# 3. ciclo del master
node wait.mjs C:\agenti\t1 --timeout-s 600     # ripetere finché esce con 0
node reply.mjs C:\agenti\t1 H1 "risposta"       # se c'è una domanda
# 4. fine: verificare delivery.json con lo script di verifica, poi
type nul > C:\agenti\t1\stop
```

Con pi già aperto da Francesco: impostare `INKPEN_SUPERVISOR_DIR=C:\agenti\t1` prima di avviare pi con
`-e <percorso>\supervisor.ts`; il resto è uguale.

## Formati di consegna per le prove

Schede (scenario 1) e web (scenario 3): un file .jsonl, una riga per affermazione.

```
{"claim": "...", "file": "libri/capitolo1.md", "quote": "frase esatta del file"}
{"claim": "...", "url": "https://...", "quote": "frase esatta della pagina"}
```

Una citazione deve avere almeno 20 caratteri. Il confronto ignora maiuscole, spazi, virgolette tipografiche, trattini
e enfasi Markdown. I file devono essere testo: PDF ed EPUB vanno convertiti prima.

## Prompt per il master (adattato dallo script di Francesco)

Differenze rispetto all'originale: "Codex" sostituito dal master; la casella di aiuto la gestisce l'estensione
(niente heredoc da copiare); `wait.mjs` invece del controllo ogni 20-30 s; consegna in formato fisso.

> Supervise the pi session working in task folder TASK. Let pi do the operational work. Do not read its full output:
> run `node wait.mjs TASK --timeout-s 600` and act only on what it prints (help, loop, tool_error, settled, delivered).
> Answer a help request with `node reply.mjs TASK Hn "..."`: observed problem → next action → verification.
> On a loop or a repeated error, send one bounded next step with `node reply.mjs TASK msg "..."`.
> After two ineffective corrections on the same blocker, change approach (diagnose, narrow the task, or solve its
> smallest hard part yourself after telling pi what to pause). Never more than one pi session per GPU.
> When delivery.json arrives, verify it with the verification script named in task.md; pi's claim does not replace
> the check. Then write `stop` in TASK and report result, checks and open limits.

Nota: Inkpen ha già `src/loops.ts` (RepeatedCalls: stessa chiamata ripetuta, avviso e poi azione). Qui il ciclo viene
solo registrato per il master; se la prova va bene, conviene riusare RepeatedCalls invece di un secondo contatore.

## Modo issue (prova 2, repository fullo/annepro2-configurator)

Il dialogo passa dalle issue di GitHub (regole in PROTOCOL.md di quel repository).

- pi: avviare con `INKPEN_SUPERVISOR_DIR=<cartella>` e `INKPEN_SUPERVISOR_ISSUE=fullo/annepro2-configurator#<n>`.
  `ask_supervisor` e `deliver` scrivono anche un commento (`HELP Hn`, `DELIVERY`); ogni 20 s l'estensione legge i
  commenti nuovi che iniziano con `REPLY Hn` o `MASTER` e li inserisce nella sessione. Serve `gh` autenticato.
- master: `node wait-gh.mjs fullo/annepro2-configurator <n> --task <cartella>` resta fermo senza modello e si
  sveglia solo per HELP, DELIVERY, una pull request nuova che chiude l'issue, la fine della CI su quella pull request,
  o eventi locali (ciclo, errore, fine turno). Risposta: `gh issue comment <n> --body "REPLY H1 ..."`.
