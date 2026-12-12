# Testo a Fronte

Party game musicale. Il DJ mostra il testo di una canzone, spesso tradotto in un'altra lingua, e i giocatori indovinano artista e titolo dal proprio telefono.

## Avvio
1. La prima volta: `npm install`
2. In VS Code: pannello **Esegui e debug** → **Testo a Fronte** → ▶ (oppure `F5`).
   Da terminale: `npm start`, oppure `npm run dev` per riavviare il server a ogni modifica.
3. Si apre la pagina del DJ con un QR code: i giocatori lo inquadrano con il telefono, che deve essere **sulla stessa rete Wi‑Fi del PC**.

La prima volta Windows può chiedere di consentire Node.js nel firewall: consenti l'accesso alle **reti private**, altrimenti i telefoni non si collegano.

## Come funziona un round
1. Il DJ scrive **artista**, **titolo** e il **testo da mostrare** (anche tradotto in un'altra lingua). Se vuole, prepara già gli indizi.
2. I giocatori scrivono artista e titolo.
3. Il DJ verifica: il gioco propone un esito con una percentuale di somiglianza, ma decide il DJ, che conferma o corregge ogni risposta.
4. Dopo ogni verifica il DJ sceglie se dare a chi ha sbagliato un **nuovo tentativo** o **chiudere il round** e rivelare la canzone. I tentativi in più sono al massimo 2.
   L'indizio scritto è facoltativo: senza, il DJ può darlo a voce o far sentire un pezzo della canzone. Se hanno indovinato tutti, resta solo il pulsante **Mostra i risultati**.
5. Si indovina quando sono giusti sia l'artista sia il titolo; quello che si è già indovinato resta acquisito.
   Punti: **3** al primo colpo, **2** con il primo indizio, **1** con il secondo, altrimenti 0.
6. Chi ha indovinato aspetta su una schermata di attesa. Alla rivelazione il DJ sceglie se passare a una **nuova canzone** o **terminare la partita**.

## Struttura
- `server/index.js`: server (Hono). Serve il frontend e gestisce i WebSocket sulla stessa porta (3000).
- `server/game.js`: regole, fasi del round e punteggi (`POINTS`).
- `server/matcher.js`: riconoscimento delle risposte; la severità si regola con `THRESHOLDS`.
- `server/limits.js`: protezioni contro l'abuso (vedi sotto).
- `server/songs.js`: il vecchio elenco di canzoni. Ora il gioco non lo usa più, perché la canzone la scrive il DJ a ogni round.
- `public/`: il frontend (HTML, CSS e JavaScript semplici).

Le stanze sono tenute in memoria: riavviando il server si perdono.

## Traffico e protezioni
- I messaggi WebSocket sono compressi, e le pagine (HTML, CSS, JS) sono inviate in gzip.
- Gli aggiornamenti ravvicinati partono insieme, e a ogni telefono si manda lo stato solo se è cambiato.
- Limiti, regolabili in `server/limits.js`:
  - messaggi fino a 16 KB;
  - 10 messaggi al secondo per connessione, con raffiche fino a 30;
  - 60 connessioni per IP (un gruppo sulla stessa Wi‑Fi condivide l'IP) e 1000 in tutto;
  - 300 stanze aperte e 15 stanze l'ora per IP.
- Le stanze vuote da 2 ore, o ferme da 12, vengono chiuse.
- Dietro un proxy (hosting, cloudflared) l'IP del client si legge da `X-Forwarded-For` / `CF-Connecting-IP`, ma solo se la connessione arriva da un indirizzo della rete interna.

## Rilascio su Northflank (o un altro hosting con Docker)
Il `Dockerfile` crea un'immagine con Node 22 che contiene solo il necessario: niente `node_modules` locali, `.git` o `songs.js`.

1. Su Northflank crea un servizio **Combined** (build + deploy) collegato al repository GitHub, branch `main`.
2. Come tipo di build scegli **Dockerfile**: percorso `/Dockerfile`, contesto `/`.
3. Porta: **3000**, protocollo **HTTP**, **pubblica**. I WebSocket passano sulla stessa porta.
4. Istanze: **1**. Le stanze sono in memoria: con più istanze i giocatori di una stanza finirebbero su server diversi.
5. Facoltativo: controllo di salute HTTP su `/healthz`.

Non serve impostare variabili d'ambiente. Il QR code usa l'indirizzo con cui il DJ apre il sito, quindi va bene anche un dominio personalizzato. Per fare il DJ si apre l'indirizzo pubblico con `/?dj`.

Ogni nuovo rilascio riavvia il server e chiude le partite in corso: evita di aggiornare durante una serata.

## Variabili d'ambiente
- `PORT`: porta del server (predefinita 3000).
- `PUBLIC_URL`: indirizzo pubblico completo da mettere nel QR code. Di solito non serve, perché il QR usa l'indirizzo con cui il DJ apre la pagina; si usa solo per forzarne uno diverso.
- `PUBLIC_HOST`: indirizzo da mettere nel QR code, se quello trovato in automatico è sbagliato (es. `PUBLIC_HOST=192.168.1.20`).
