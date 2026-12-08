# Prova 1: scheda del paper con citazioni verificabili

Scelta di Francesco (8/12): il file da leggere è il paper stesso (arXiv 2510.26585 v2).

## Preparazione (sul PC, nessuna GPU)

1. Cartella del progetto della prova, per esempio C:\agenti\p1\proj, con la sottocartella corpus.
2. `node prepare-arxiv.mjs 2510.26585v2 C:\agenti\p1\proj\corpus\paper.md`
   (dal cloud arxiv.org è rifiutato dal proxy: va fatto sul PC).
3. Copiare verify-citations.mjs e lib\ nella cartella del progetto, così pi può verificarsi da solo.
4. Cartella del compito C:\agenti\p1\task con task.md (questo file: prove\p1-paper\task.md).

## Esecuzione (serve la GPU: solo quando il coordinatore la assegna)

A. Con delega: il master (Claude Code) avvia `run-pi.mjs`, segue il prompt del README, verifica con verify-citations.
B. Senza delega: lo stesso master, in una sessione nuova, scrive lui la scheda leggendo corpus\paper.md.

## Misure

| Misura | Fonte |
| --- | --- |
| Token del master (ingresso, uscita, cache) in A e in B | file della sessione di Claude Code (campo usage dei messaggi) |
| Citazioni verificate, A e B | `verify-citations.mjs --json` |
| Domande H*, risposte, correzioni, cicli, errori | events.jsonl, status.json |
| Tempo totale e tempo GPU | events.jsonl (primo e ultimo evento), rpc-events.jsonl |
| Contesto di pi a fine compito | delivery.json (contextTokens) |

Una sola esecuzione per variante è una prova di funzionamento, non una misura statistica: va scritto così nel report.
