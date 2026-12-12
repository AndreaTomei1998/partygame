// Protezioni contro l'abuso: limiti su connessioni, messaggi e stanze.
// I valori sono pensati per stare larghi con l'uso normale (fino a 20 giocatori
// sulla stessa rete Wi-Fi, quindi con lo stesso IP pubblico) e bloccare gli script.

export const LIMITS = {
  maxPayload: 16 * 1024,      // byte massimi di un messaggio dal client
  maxConnections: 1000,       // connessioni WebSocket totali sul server
  maxConnectionsPerIp: 60,    // per IP: un gruppo di amici sulla stessa rete ci sta largo
  msgRate: 10,                // messaggi al secondo per connessione (in media)
  msgBurst: 30,               // raffica massima di messaggi consecutivi
  maxDroppedMessages: 50,     // oltre questi messaggi scartati la connessione viene chiusa
  maxRooms: 300,              // stanze aperte in contemporanea
  roomsPerIpPerHour: 15,      // stanze create da uno stesso IP in un'ora
  heartbeatMs: 30_000,        // ping per tenere vive le connessioni e chiudere quelle morte
};

const PRIVATE_IP = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80:)/i;

// IP del client. Se la connessione arriva da un proxy della rete interna
// (il proxy di un hosting o il tunnel di cloudflared) si usa l'ultimo indirizzo
// di X-Forwarded-For, cioè quello aggiunto dal proxy stesso e non falsificabile dal client.
export function clientIp(req) {
  const peer = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  if (!PRIVATE_IP.test(peer)) return peer;
  const cf = req.headers["cf-connecting-ip"];
  if (cf && peer.startsWith("127.")) return String(cf).trim();
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1].replace(/^::ffff:/, "") : peer;
}

// Conta le connessioni aperte per IP.
export class ConnectionCounter {
  constructor() { this.byIp = new Map(); this.total = 0; }
  tryAdd(ip) {
    const n = this.byIp.get(ip) || 0;
    if (this.total >= LIMITS.maxConnections || n >= LIMITS.maxConnectionsPerIp) return false;
    this.byIp.set(ip, n + 1);
    this.total++;
    return true;
  }
  remove(ip) {
    const n = (this.byIp.get(ip) || 1) - 1;
    if (n <= 0) this.byIp.delete(ip); else this.byIp.set(ip, n);
    this.total--;
  }
}

// Token bucket: ogni connessione ha "gettoni" che si ricaricano nel tempo.
export class RateLimiter {
  constructor() { this.tokens = LIMITS.msgBurst; this.last = Date.now(); this.dropped = 0; }
  allow() {
    const now = Date.now();
    this.tokens = Math.min(LIMITS.msgBurst, this.tokens + ((now - this.last) / 1000) * LIMITS.msgRate);
    this.last = now;
    if (this.tokens >= 1) { this.tokens--; return true; }
    this.dropped++;
    return false;
  }
}

// Quante stanze ha creato un IP nell'ultima ora.
const roomCreations = new Map(); // ip -> [timestamp, ...]
export function allowRoomCreation(ip) {
  const now = Date.now();
  const recent = (roomCreations.get(ip) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= LIMITS.roomsPerIpPerHour) { roomCreations.set(ip, recent); return false; }
  recent.push(now);
  roomCreations.set(ip, recent);
  return true;
}
export function sweepRoomCreations() {
  const now = Date.now();
  for (const [ip, list] of roomCreations) {
    const recent = list.filter((t) => now - t < 3600_000);
    if (recent.length) roomCreations.set(ip, recent); else roomCreations.delete(ip);
  }
}
