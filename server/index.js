// Server unico: serve il frontend (cartella public) e gestisce il gioco via WebSocket.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { WebSocketServer } from "ws";
import QRCode from "qrcode";
import { config, createRoom, getRoom, sweepRooms, GameError } from "./game.js";
import { LIMITS, clientIp, ConnectionCounter, RateLimiter, allowRoomCreation, sweepRoomCreations } from "./limits.js";

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.PUBLIC_HOST || lanAddress();
const PUBLIC_URL = (process.env.PUBLIC_URL || "").replace(/\/+$/, "");
const LAN_BASE = `http://${HOST}:${PORT}`;
config.joinBase = PUBLIC_URL || LAN_BASE;

// Indirizzo da mettere nel QR code per una stanza: quello con cui il DJ ha aperto la pagina
// (es. https://gioco.example.com dietro un hosting o un tunnel). Se il DJ usa localhost,
// i telefoni non potrebbero raggiungerlo: si usa l'IP del PC nella rete locale.
// PUBLIC_URL, se impostata, vince su tutto.
function joinBaseFor(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const first = (v) => String(v || "").split(",")[0].trim();
  const host = first(req.headers["x-forwarded-host"]) || first(req.headers.host);
  if (!host || !/^[a-z0-9.\-:[\]]+$/i.test(host) || /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(host)) return LAN_BASE;
  const proto = first(req.headers["x-forwarded-proto"]) === "https" || req.socket.encrypted ? "https" : "http";
  return `${proto}://${host}`;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.relative(process.cwd(), path.join(here, "..", "public")).replace(/\\/g, "/") || ".";

// Indirizzo IP del PC nella rete locale: i telefoni lo usano per collegarsi.
function lanAddress() {
  const virtual = /(vethernet|virtualbox|vmware|wsl|docker|hyper-v|loopback|tailscale|zerotier)/i;
  const candidates = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family !== "IPv4" || i.internal) continue;
      let score = i.address.startsWith("192.168.") ? 3 : i.address.startsWith("10.") ? 2 : i.address.startsWith("172.") ? 1 : 0;
      if (virtual.test(name)) score -= 10;
      candidates.push({ address: i.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address || "localhost";
}

// ------------------------------------------------------------------ HTTP
const app = new Hono();
app.use("*", compress()); // gzip/deflate per HTML, CSS, JS e SVG

// QR code per entrare nella stanza (SVG).
app.get("/api/qr", async (c) => {
  const room = getRoom(c.req.query("room"));
  if (!room) return c.notFound();
  const svg = await QRCode.toString(room.joinUrl(), {
    type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0b0918ff", light: "#ffffffff" },
  });
  return c.body(svg, 200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
});

// Per i controlli di salute dell'hosting.
app.get("/healthz", (c) => c.text("ok"));

app.use("/*", serveStatic({ root: PUBLIC_DIR }));

const server = serve({ fetch: app.fetch, port: PORT, hostname: "0.0.0.0" }, () => {
  console.log("");
  console.log("  Testo a Fronte è pronto");
  console.log("");
  if (process.env.NODE_ENV === "production" && !PUBLIC_URL) {
    // Su un hosting l'indirizzo pubblico lo conosce solo il proxy: il QR lo ricava dalla pagina del DJ.
    console.log(`  In ascolto sulla porta ${PORT}. Apri l'indirizzo pubblico del servizio con /?dj per fare il DJ.`);
    console.log("");
    return;
  }
  console.log(`  DJ:        http://localhost:${PORT}/?dj`);
  console.log(`  Giocatori: ${config.joinBase}`);
  console.log("");
  if (!PUBLIC_URL) console.log("  I telefoni devono essere sulla stessa rete Wi-Fi di questo PC.");
  console.log("");
});
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`\n  La porta ${PORT} è già occupata: il gioco è già avviato? Chiudilo o usa PORT=3001.\n`);
    process.exit(1);
  }
  throw err;
});

// ------------------------------------------------------------------ WebSocket
const counter = new ConnectionCounter();
const wss = new WebSocketServer({
  server,
  path: "/ws",
  maxPayload: LIMITS.maxPayload,
  // Compressione dei messaggi: lo stato del gioco è JSON molto ripetitivo e si riduce di circa 5 volte.
  perMessageDeflate: {
    threshold: 256,                         // i messaggi piccoli non vale la pena comprimerli
    zlibDeflateOptions: { level: 6, memLevel: 7 },
    clientNoContextTakeover: true,          // i messaggi dai telefoni sono minuscoli
  },
  verifyClient: ({ req }, done) => {
    const ip = clientIp(req);
    if (!counter.tryAdd(ip)) return done(false, 503, "Troppe connessioni");
    req.clientIp = ip;
    done(true);
  },
});

wss.on("connection", (ws, req) => {
  const ip = req.clientIp;
  const limiter = new RateLimiter();
  const conn = {
    room: null, role: null, playerId: null, ip, lastState: null, joinBase: joinBaseFor(req),
    sendRaw(json) { if (ws.readyState === 1) ws.send(json); },
    send(msg) { this.sendRaw(JSON.stringify(msg)); },
  };
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    if (!limiter.allow()) {
      if (limiter.dropped === 1) conn.send({ t: "error", msg: "Stai andando troppo veloce, rallenta un attimo." });
      if (limiter.dropped > LIMITS.maxDroppedMessages) ws.close(1008, "Troppi messaggi");
      return;
    }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg.t !== "string") return;
    try {
      handle(conn, msg);
    } catch (err) {
      if (err instanceof GameError) conn.send({ t: "error", msg: err.message });
      else { console.error(err); conn.send({ t: "error", msg: "Errore imprevisto sul server." }); }
    }
  });

  ws.on("close", () => {
    counter.remove(ip);
    const room = conn.room;
    if (room) { room.detach(conn); room.broadcast(); }
  });
  ws.on("error", () => {}); // es. messaggio oltre maxPayload: ws chiude da solo la connessione
});

// Ping periodico: tiene aperte le connessioni dietro i proxy e chiude quelle morte.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, LIMITS.heartbeatMs).unref();

function handle(conn, msg) {
  // --- messaggi per entrare in una stanza
  if (msg.t === "create") {
    if (!allowRoomCreation(conn.ip)) throw new GameError("Hai creato troppe stanze, riprova più tardi.");
    const room = createRoom(LIMITS.maxRooms);
    room.joinBase = conn.joinBase;
    room.attach(conn, "dj");
    conn.send({ t: "session", role: "dj", room: room.code, token: room.djToken });
    room.broadcast();
    return;
  }
  if (msg.t === "join") {
    const room = getRoom(msg.room);
    if (!room) throw new GameError("Stanza non trovata: controlla il codice.");
    const player = room.addPlayer(msg.name);
    room.attach(conn, "player", player.id);
    conn.send({ t: "session", role: "player", room: room.code, token: player.token });
    room.broadcast();
    return;
  }
  if (msg.t === "resume") {
    const room = getRoom(msg.room);
    const player = room && msg.token !== room.djToken ? room.playerByToken(msg.token) : null;
    if (!room || (msg.token !== room.djToken && !player)) {
      conn.send({ t: "expired", msg: "La stanza non esiste più." });
      return;
    }
    if (player) room.attach(conn, "player", player.id);
    else room.attach(conn, "dj");
    room.broadcast();
    return;
  }

  // --- azioni di gioco
  const room = conn.room;
  if (!room) throw new GameError("Non sei in nessuna stanza.");
  room.touched = Date.now();

  if (conn.role === "dj") {
    // startRound legge solo i campi che conosce, quindi passare msg intero è sicuro.
    switch (msg.t) {
      case "start": room.start(); break;
      case "round": room.startRound(msg); break;
      case "closeAnswers": room.closeAnswers(); break;
      case "toggle": room.toggle(msg.playerId, msg.field); break;
      case "confirmReview": room.confirmReview({ hint: msg.hint, end: !!msg.end }); break;
      case "next": room.next(); break;
      case "end": room.endGame(); break;
      case "lobby": room.backToLobby(); break;
      case "kick": room.kick(msg.playerId); break;
      default: return;
    }
  } else if (msg.t === "answer") {
    room.submitAnswer(conn.playerId, msg.artist, msg.title);
  } else {
    return;
  }
  room.broadcast();
}

// Chiusura pulita quando l'hosting ferma il container (SIGTERM) o si preme Ctrl+C.
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    for (const ws of wss.clients) ws.close(1012, "Server in riavvio");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

// Pulizia: stanze vuote da 2 ore o ferme da 12 ore.
setInterval(() => {
  sweepRooms(2 * 60 * 60 * 1000, 12 * 60 * 60 * 1000);
  sweepRoomCreations();
}, 10 * 60 * 1000).unref();
