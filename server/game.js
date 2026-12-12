// Logica di gioco: stanze in memoria, fasi del round, punteggi e viste per DJ e giocatori.
//
// Fasi: lobby -> prep (il DJ scrive artista, titolo e testo) -> answering <-> review -> reveal -> prep ... -> final
// Dopo ogni verifica il DJ decide se mandare un indizio (massimo 2) o chiudere il round.
// Step di un round: 0 = solo testo, 1 = primo indizio, 2 = secondo indizio.
// Un giocatore "indovina" quando ha sia artista sia titolo giusti; ciò che ha già
// indovinato resta acquisito negli step successivi.
import { randomBytes } from "node:crypto";
import { evaluate } from "./matcher.js";

export const POINTS = [3, 2, 1]; // punti per chi indovina allo step 0, 1, 2
export const STEP_LABELS = ["Testo", "Primo indizio", "Secondo indizio"];
const MAX_STEP = POINTS.length - 1;
const MAX_PLAYERS = 20;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // niente I e O, si confondono

export const config = { joinBase: "" };
export class GameError extends Error {}

const rooms = new Map();
const token = () => randomBytes(16).toString("hex");
const shortId = () => randomBytes(4).toString("hex");
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
// Come clip ma tiene gli a capo (per testi e indizi su più righe).
const clipText = (s, n) => String(s ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ")
  .split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, n);

export function createRoom(maxRooms = Infinity) {
  if (rooms.size >= maxRooms) throw new GameError("Il server è pieno in questo momento, riprova tra poco.");
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join("");
  } while (rooms.has(code));
  const room = new Room(code);
  rooms.set(code, room);
  return room;
}

export function getRoom(code) {
  return rooms.get(String(code ?? "").trim().toUpperCase()) || null;
}

// Elimina le stanze senza nessuno connesso da più di emptyMs,
// e quelle ferme (nessuna azione) da più di idleMs anche se qualcuno ha la pagina aperta.
export function sweepRooms(emptyMs, idleMs) {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const idle = now - room.touched;
    if ((room.conns.size === 0 && idle > emptyMs) || idle > idleMs) {
      for (const c of room.conns) { c.send({ t: "expired", msg: "La stanza è stata chiusa per inattività." }); c.room = null; }
      clearTimeout(room.flushTimer);
      rooms.delete(code);
    }
  }
}

// Ritardo con cui si mandano gli aggiornamenti: più azioni ravvicinate
// (es. tante risposte nello stesso momento) partono come un solo aggiornamento.
const BROADCAST_DELAY_MS = 30;

// Manda lo stato solo se è cambiato rispetto all'ultimo inviato a quella connessione.
function sendState(conn, json) {
  if (conn.lastState === json) return;
  conn.lastState = json;
  conn.sendRaw(json);
}

class Room {
  constructor(code) {
    this.code = code;
    this.djToken = token();
    this.players = new Map(); // id -> { id, token, name, score }
    this.phase = "lobby";
    this.roundIdx = 0;
    this.round = null; // null in lobby e mentre il DJ prepara la canzone
    this.joinBase = ""; // indirizzo del sito visto dal DJ, per il QR code
    this.conns = new Set(); // connessioni WebSocket: { send, role, playerId }
    this.touched = Date.now();
  }

  // ------------------------------------------------------------ connessioni
  attach(conn, role, playerId = null) {
    if (conn.room && conn.room !== this) conn.room.conns.delete(conn);
    conn.room = this;
    conn.role = role;
    conn.playerId = playerId;
    this.conns.add(conn);
    this.touched = Date.now();
  }

  detach(conn) {
    this.conns.delete(conn);
    this.touched = Date.now();
  }

  isOnline(playerId) {
    for (const c of this.conns) if (c.role === "player" && c.playerId === playerId) return true;
    return false;
  }

  djOnline() {
    for (const c of this.conns) if (c.role === "dj") return true;
    return false;
  }

  broadcast() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(); }, BROADCAST_DELAY_MS);
  }

  flush() {
    let djJson = null;
    for (const c of [...this.conns]) {
      if (c.role === "dj") {
        djJson ??= JSON.stringify({ t: "state", view: this.viewForDj() });
        sendState(c, djJson);
        continue;
      }
      const view = this.viewForPlayer(c.playerId);
      if (view) {
        sendState(c, JSON.stringify({ t: "state", view }));
      } else {
        c.send({ t: "expired", msg: "Il DJ ti ha rimosso dalla stanza." });
        this.detach(c);
        c.room = null;
      }
    }
  }

  joinUrl() {
    return `${this.joinBase || config.joinBase}/?room=${this.code}`;
  }

  // ------------------------------------------------------------ giocatori
  addPlayer(rawName) {
    const name = clip(rawName, 20);
    if (!name) throw new GameError("Scrivi il tuo nome.");
    if (this.players.size >= MAX_PLAYERS) throw new GameError("La stanza è piena.");
    if ([...this.players.values()].some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      throw new GameError(`C'è già qualcuno che si chiama ${name}.`);
    }
    const player = { id: shortId(), token: token(), name, score: 0 };
    this.players.set(player.id, player);
    return player;
  }

  playerByToken(t) {
    for (const p of this.players.values()) if (p.token === t) return p;
    return null;
  }

  kick(playerId) {
    this.expect("lobby", "prep", "final");
    this.players.delete(playerId);
  }

  // ------------------------------------------------------------ partita
  expect(...phases) {
    if (!phases.includes(this.phase)) throw new GameError("Azione non disponibile in questo momento.");
  }

  start() {
    this.expect("lobby", "final");
    if (!this.players.size) throw new GameError("Serve almeno un giocatore.");
    for (const p of this.players.values()) p.score = 0;
    this.roundIdx = 0;
    this.round = null;
    this.phase = "prep";
  }

  // Il DJ ha scritto la canzone: parte il round.
  startRound({ artist, title, lyric, label, hints } = {}) {
    this.expect("prep");
    const song = {
      artist: clip(artist, 80),
      title: clip(title, 120),
      lyric: clipText(lyric, 800),
      label: clip(label, 30),
    };
    if (!song.artist) throw new GameError("Scrivi l'artista.");
    if (!song.title) throw new GameError("Scrivi il titolo.");
    if (!song.lyric) throw new GameError("Scrivi il testo da mostrare.");
    const planned = Array.from({ length: MAX_STEP }, (_, i) => clipText(Array.isArray(hints) ? hints[i] : "", 400));
    this.round = { song, planned, hints: [], step: 0, entries: new Map() };
    this.phase = "answering";
  }

  entry(playerId) {
    let e = this.round.entries.get(playerId);
    if (!e) {
      e = { artistOk: false, titleOk: false, solvedStep: null, gain: 0, answer: null, lastResult: null };
      this.round.entries.set(playerId, e);
    }
    return e;
  }

  activeIds() {
    return [...this.players.keys()].filter((id) => this.entry(id).solvedStep === null);
  }

  buildAnswer(e, artist, title) {
    const s = this.round.song;
    const judge = (alreadyOk, value, canonical) =>
      alreadyOk ? { verdict: "correct", score: 1, locked: true } : evaluate(value, canonical, []);
    const auto = {
      artist: judge(e.artistOk, artist, s.artist),
      title: judge(e.titleOk, title, s.title),
    };
    const initial = (v) => (v.verdict === "doubt" ? null : v.verdict); // null = deve decidere il DJ
    return {
      artist: e.artistOk ? "" : artist,
      title: e.titleOk ? "" : title,
      auto,
      final: { artist: initial(auto.artist), title: initial(auto.title) },
    };
  }

  submitAnswer(playerId, artist, title) {
    this.expect("answering");
    const e = this.entry(playerId);
    if (e.solvedStep !== null) throw new GameError("Hai già indovinato!");
    if (e.answer) throw new GameError("Hai già risposto.");
    e.answer = this.buildAnswer(e, clip(artist, 80), clip(title, 120));
    // Quando hanno risposto tutti si passa da soli alla verifica.
    if (this.activeIds().every((id) => this.entry(id).answer)) this.phase = "review";
  }

  closeAnswers() {
    this.expect("answering");
    for (const id of this.activeIds()) {
      const e = this.entry(id);
      if (!e.answer) e.answer = this.buildAnswer(e, "", "");
    }
    this.phase = "review";
  }

  toggle(playerId, field) {
    this.expect("review");
    if (field !== "artist" && field !== "title") return;
    const a = this.round.entries.get(playerId)?.answer;
    if (!a || a.auto[field].locked || !a[field]) return;
    a.final[field] = a.final[field] === "correct" ? "wrong" : "correct";
  }

  pendingCount() {
    let n = 0;
    for (const id of this.activeIds()) {
      const a = this.entry(id).answer;
      if (!a) continue;
      if (a.final.artist === null) n++;
      if (a.final.title === null) n++;
    }
    return n;
  }

  // Il DJ conferma la verifica e decide: nuovo tentativo per chi ha sbagliato, con un indizio
  // scritto (facoltativo: può anche darlo a voce o far sentire la canzone), oppure chiude il round.
  // Se hanno indovinato tutti si passa comunque alla rivelazione.
  confirmReview({ hint, end } = {}) {
    this.expect("review");
    if (this.pendingCount()) throw new GameError("Ci sono ancora risposte da verificare.");
    const step = this.round.step;
    const hintText = clipText(hint, 400);
    const wantsHint = !end && step < MAX_STEP;
    for (const id of this.activeIds()) {
      const e = this.entry(id);
      const a = e.answer;
      e.answer = null;
      if (a?.final.artist === "correct") e.artistOk = true;
      if (a?.final.title === "correct") e.titleOk = true;
      e.lastResult = { artist: e.artistOk, title: e.titleOk };
      if (e.artistOk && e.titleOk) {
        e.solvedStep = step;
        e.gain = POINTS[step];
        this.players.get(id).score += e.gain;
      }
    }
    if (!wantsHint || !this.activeIds().length) {
      this.phase = "reveal";
    } else {
      this.round.hints.push(hintText);
      this.round.step++;
      this.phase = "answering";
    }
  }

  next() {
    this.expect("reveal");
    this.roundIdx++;
    this.round = null;
    this.phase = "prep";
  }

  endGame() {
    this.expect("reveal", "prep");
    this.phase = "final";
  }

  backToLobby() {
    this.expect("final");
    this.phase = "lobby";
    this.round = null;
    for (const p of this.players.values()) p.score = 0;
  }

  clues() {
    const { song, hints } = this.round;
    return [
      { kind: "lyric", label: song.label ? `Testo · ${song.label}` : "Testo", text: song.lyric },
      // Gli indizi vuoti (nuovo tentativo senza indizio scritto) non si mostrano.
      ...hints.map((text, i) => ({ kind: "text", label: STEP_LABELS[i + 1], text, step: i + 1 })).filter((c) => c.text),
    ];
  }

  // ------------------------------------------------------------ viste
  ranking() {
    const sorted = [...this.players.values()].sort((a, b) => b.score - a.score);
    let pos = 0, prev = null;
    return sorted.map((p, i) => {
      if (p.score !== prev) { pos = i + 1; prev = p.score; }
      return { id: p.id, name: p.name, score: p.score, pos };
    });
  }

  results() {
    return [...this.players.values()].map((p) => {
      const e = this.entry(p.id);
      return { id: p.id, name: p.name, solvedStep: e.solvedStep, gain: e.gain, artistOk: e.artistOk, titleOk: e.titleOk };
    });
  }

  songPublic() {
    const s = this.round.song;
    return { title: s.title, artist: s.artist, lyric: s.lyric, label: s.label };
  }

  baseView() {
    const v = {
      room: this.code,
      phase: this.phase,
      points: POINTS,
      stepLabels: STEP_LABELS,
      djOnline: this.djOnline(),
      players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, score: p.score, online: this.isOnline(p.id) })),
      ranking: this.ranking(),
    };
    if (this.phase !== "lobby") v.roundIdx = this.roundIdx;
    if (this.round) {
      v.step = this.round.step;
      const solved = [...this.players.keys()].filter((id) => this.entry(id).solvedStep !== null).length;
      v.progress = { solved, total: this.players.size };
    }
    return v;
  }

  viewForDj() {
    const v = { ...this.baseView(), role: "dj", joinUrl: this.joinUrl() };
    if (this.round) {
      const r = this.round;
      v.song = this.songPublic();
      v.planned = r.planned;
      v.clues = this.clues();
      v.pending = this.pendingCount();
      v.results = this.results();
      v.entries = [...this.players.values()].map((p) => {
        const e = this.entry(p.id);
        return {
          id: p.id, name: p.name, online: this.isOnline(p.id),
          solvedStep: e.solvedStep, gain: e.gain, artistOk: e.artistOk, titleOk: e.titleOk, answer: e.answer,
        };
      });
    }
    return v;
  }

  viewForPlayer(playerId) {
    const p = this.players.get(playerId);
    if (!p) return null;
    const v = { ...this.baseView(), role: "player", me: { id: p.id, name: p.name, score: p.score } };
    if (this.round) {
      const e = this.entry(playerId);
      v.my = {
        solvedStep: e.solvedStep, gain: e.gain, artistOk: e.artistOk, titleOk: e.titleOk,
        answered: !!e.answer, lastResult: e.lastResult,
      };
      // Testo e indizi solo a chi deve ancora indovinare; la soluzione solo alla rivelazione.
      if ((this.phase === "answering" || this.phase === "review") && e.solvedStep === null) v.clues = this.clues();
      if (this.phase === "reveal") {
        v.song = this.songPublic();
        v.results = this.results();
      }
    }
    return v;
  }
}
