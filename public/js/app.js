// Testo a Fronte: client multi-dispositivo.
// Il server manda lo stato ("view") a ogni cambiamento: il client lo disegna.
// Ogni schermata ha una "key": se la key non cambia la schermata non viene ricreata
// (così chi sta scrivendo non perde il testo), al massimo si aggiorna una sua parte.
(function () {
  "use strict";

  const app = document.getElementById("app");
  const SESSION_KEY = "taf.session";
  const params = new URLSearchParams(location.search);

  let ws = null;
  let view = null;
  let currentKey = null;
  let queued = null;
  let retry = 0;

  // ================================================================ util
  const $ = (sel) => app.querySelector(sel);
  const $$ = (sel) => app.querySelectorAll(sel);
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  const firstLetter = (name) => (Array.from(name || "?")[0] || "?").toUpperCase();
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  const session = {
    get() { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY)); } catch (e) { return null; } },
    set(s) { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); },
    clear() { sessionStorage.removeItem(SESSION_KEY); },
  };

  function toast(text) {
    const el = document.getElementById("toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove("show"), 3200);
  }

  function busy(btn) { btn.disabled = true; btn.dataset.busy = "1"; }
  function unlock() { $$("[data-busy]").forEach((b) => { b.disabled = false; delete b.dataset.busy; }); }

  function show(key, html, bind, animate = true) {
    currentKey = key;
    app.innerHTML = `<section class="screen${animate ? " animate" : ""}">${html}</section>`;
    if (animate) window.scrollTo(0, 0);
    if (bind) bind();
    if (animate) {
      const f = app.querySelector("[autofocus]");
      if (f) f.focus();
    }
  }

  // ================================================================ connessione
  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.addEventListener("open", () => {
      retry = 0;
      setOnline(true);
      const s = session.get();
      if (s) send({ t: "resume", room: s.room, token: s.token });
      else if (queued) { const q = queued; queued = null; send(q); }
    });
    ws.addEventListener("message", (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      onMessage(msg);
    });
    ws.addEventListener("close", () => {
      setOnline(false);
      setTimeout(connect, Math.min(4000, 400 * 2 ** retry++));
    });
  }

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(msg)); return; }
    if (!session.get()) queued = msg; // solo creazione/ingresso possono aspettare la connessione
    else { toast("Connessione assente, riprovo…"); unlock(); }
  }

  function setOnline(online) {
    clearTimeout(setOnline.timer);
    const el = document.getElementById("offline");
    if (online) el.hidden = true;
    else setOnline.timer = setTimeout(() => { el.hidden = false; }, 800);
  }

  function onMessage(msg) {
    switch (msg.t) {
      case "session":
        session.set({ room: msg.room, token: msg.token, role: msg.role });
        history.replaceState(null, "", msg.role === "player" ? `/?room=${msg.room}` : "/");
        break;
      case "state":
        view = msg.view;
        renderView();
        break;
      case "error":
        toast(msg.msg);
        unlock();
        break;
      case "expired":
        session.clear();
        view = null;
        toast(msg.msg || "La stanza non esiste più.");
        history.replaceState(null, "", "/");
        params.delete("room");
        showHome();
        break;
    }
  }

  // ================================================================ pezzi comuni
  const VINYL = `<svg class="vinyl" viewBox="0 0 100 100" aria-hidden="true">
    <defs><linearGradient id="lbl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff4fa3"/><stop offset="1" stop-color="#7c5cff"/></linearGradient></defs>
    <circle cx="50" cy="50" r="48" fill="#121018"/>
    <circle cx="50" cy="50" r="41" fill="none" stroke="#2b2836" stroke-width="1"/>
    <circle cx="50" cy="50" r="34" fill="none" stroke="#2b2836" stroke-width="1"/>
    <circle cx="50" cy="50" r="27" fill="none" stroke="#2b2836" stroke-width="1"/>
    <path d="M16 34 A38 38 0 0 1 36 14" stroke="rgba(255,255,255,.28)" stroke-width="3" fill="none" stroke-linecap="round"/>
    <circle cx="50" cy="50" r="17" fill="url(#lbl)"/>
    <circle cx="50" cy="50" r="2.6" fill="#0b0918"/>
  </svg>`;

  function brand(small) {
    return `<header class="brand${small ? " small" : ""}">
      ${VINYL}
      <h1>Testo <span>a Fronte</span></h1>
      ${small ? "" : '<p class="tagline">Il testo è tradotto. La canzone no.</p>'}
    </header>`;
  }

  function topbar(v) {
    const round = v.roundIdx != null && v.phase !== "lobby" && v.phase !== "final" ? `Round ${v.roundIdx + 1}` : "";
    const right = v.role === "dj"
      ? '<span class="badge-dj">DJ</span>'
      : `<span class="me">${esc(v.me.name)} · ${v.me.score} pt</span>`;
    const djOff = v.role === "player" && !v.djOnline ? '<div class="notice">Il DJ si è disconnesso, aspetta che rientri.</div>' : "";
    return `<div class="topbar"><span>Stanza <b>${esc(v.room)}</b>${round ? ` · ${round}` : ""}</span>${right}</div>${djOff}`;
  }

  function stepper(v) {
    return `<ol class="stepper">${v.stepLabels.map((label, i) => `
      <li class="${i < v.step ? "done" : i === v.step ? "now" : ""}">
        <span>${esc(label)}</span><b>${v.points[i]} pt</b>
      </li>`).join("")}</ol>`;
  }

  function clueCards(clues, { small = false, freshLast = false } = {}) {
    return clues.map((c, i) => {
      const fresh = freshLast && i === clues.length - 1 && i > 0 ? " fresh" : "";
      if (c.kind === "lyric") {
        return `<div class="card clue${fresh}">
          <span class="lang-tag">${esc(c.label)}</span>
          <blockquote class="lyric${small || i > 0 ? " small" : ""}">${esc(c.text)}</blockquote>
        </div>`;
      }
      return `<div class="card clue hint-card${fresh}">
        <span class="lang-tag hint">${esc(c.label)}</span>
        <p class="hint-text">${esc(c.text)}</p>
      </div>`;
    }).join("");
  }

  function rankingHtml(v) {
    const meId = v.me && v.me.id;
    return `<ol class="rows">${v.ranking.map((p) => `
      <li class="row${p.pos === 1 && p.score > 0 ? " first" : ""}${p.id === meId ? " mine" : ""}">
        <span class="pos">${p.pos}</span>
        <span class="who"><span class="name">${esc(p.name)}</span></span>
        <span class="pts">${p.score}</span>
      </li>`).join("")}</ol>`;
  }

  function solvedLabel(v, step) {
    return step === null ? "Non indovinata" : step === 0 ? "Al primo colpo" : `Con ${v.stepLabels[step].toLowerCase()}`;
  }

  function resultsHtml(v) {
    const sorted = v.results.slice().sort((a, b) => b.gain - a.gain);
    return `<ul class="rows">${sorted.map((r) => `
      <li class="row">
        <span class="who">
          <span class="name">${esc(r.name)}</span>
          <span class="marks">
            <span class="mark ${r.solvedStep === null ? "no" : "ok"}">${solvedLabel(v, r.solvedStep)}</span>
            ${r.solvedStep === null && (r.artistOk || r.titleOk) ? `<span class="mark part">Solo ${r.artistOk ? "artista" : "titolo"}</span>` : ""}
          </span>
        </span>
        <span class="gain${r.gain ? "" : " zero"}">+${r.gain}</span>
      </li>`).join("")}</ul>`;
  }

  function solutionCard(song, { reveal = false, dj = false } = {}) {
    return `<div class="card solution${reveal ? " reveal" : ""}${dj ? " dj" : ""}">
      ${reveal ? '<div class="card-title">Era…</div>' : ""}
      <div class="title">${esc(song.title)}</div>
      <div class="artist">${esc(song.artist)}</div>
      ${song.year ? `<div class="meta">${esc(song.year)}</div>` : ""}
    </div>`;
  }

  function waitCard(icon, title, sub) {
    return `<div class="wait">
      <div class="wait-icon">${icon}</div>
      <h2>${title}</h2>
      ${sub ? `<p class="muted">${sub}</p>` : ""}
    </div>`;
  }

  function progressHtml(v) {
    const p = v.progress;
    const pct = p.total ? Math.round((p.solved / p.total) * 100) : 0;
    return `<div class="progress" role="status">
      <div class="progress-bar"><span style="width:${pct}%"></span></div>
      <div class="muted small">${p.solved}/${p.total} hanno indovinato</div>
    </div>`;
  }

  // ================================================================ prima di entrare
  function showLoading(text) {
    show("loading", `${brand(true)}${waitCard(VINYL, esc(text), "")}`);
  }

  function showHome() {
    const code = (params.get("room") || "").toUpperCase();
    if (code) { showJoin(code); return; }
    show("home", `
      ${brand(false)}
      <button class="card choice" id="asPlayer">
        <span class="choice-icon">🎤</span>
        <span><b>Gioca</b><small>Entra con il codice della stanza</small></span>
      </button>
      <button class="card choice" id="asDj">
        <span class="choice-icon">🎧</span>
        <span><b>Fai il DJ</b><small>Crea una stanza e guida la partita</small></span>
      </button>
    `, () => {
      $("#asPlayer").addEventListener("click", () => showJoin(""));
      $("#asDj").addEventListener("click", () => { showLoading("Creo la stanza…"); send({ t: "create" }); });
    });
  }

  function showJoin(code) {
    show("join", `
      ${brand(true)}
      <form class="card stack" id="joinForm" autocomplete="off">
        <div class="field">
          <label for="room">Codice stanza</label>
          <input class="input code-input" id="room" maxlength="4" value="${esc(code)}" placeholder="ABCD"
            autocapitalize="characters" spellcheck="false" ${code ? "" : "autofocus"}>
        </div>
        <div class="field">
          <label for="name">Il tuo nome</label>
          <input class="input" id="name" maxlength="20" placeholder="Come ti chiami?" spellcheck="false" ${code ? "autofocus" : ""}>
        </div>
        <button class="btn btn-primary btn-big" type="submit">Entra</button>
      </form>
      <button class="btn btn-text" id="back">← Indietro</button>
    `, () => {
      const room = $("#room");
      room.addEventListener("input", () => { room.value = room.value.toUpperCase().replace(/[^A-Z]/g, ""); });
      $("#joinForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const name = $("#name").value.trim();
        if (room.value.length !== 4) { toast("Il codice stanza ha 4 lettere."); room.focus(); return; }
        if (!name) { toast("Scrivi il tuo nome."); $("#name").focus(); return; }
        busy(e.submitter || $("#joinForm button"));
        send({ t: "join", room: room.value, name });
      });
      $("#back").addEventListener("click", () => { params.delete("room"); history.replaceState(null, "", "/"); showHome(); });
    });
  }

  // ================================================================ render
  function renderView() {
    if (!view) return;
    const scr = view.role === "dj" ? djScreen(view) : playerScreen(view);
    if (scr.key === currentKey && scr.keep) {
      if (scr.update) scr.update();
      return;
    }
    show(scr.key, scr.html, scr.bind, scr.key !== currentKey);
  }

  // ================================================================ DJ
  function djScreen(v) {
    switch (v.phase) {
      case "lobby": return djLobby(v);
      case "prep": return djPrep(v);
      case "answering": return djAnswering(v);
      case "review": return djReview(v);
      case "reveal": return djReveal(v);
      default: return finalScreen(v);
    }
  }

  function djLobby(v) {
    const playersHtml = () => {
      const chips = v.players.map((p) => `
        <li class="chip${p.online ? "" : " off"}">${esc(p.name)}
          <button type="button" class="chip-x" data-kick="${p.id}" aria-label="Rimuovi ${esc(p.name)}">×</button>
        </li>`).join("");
      return `
        <div class="card-title">Giocatori · ${v.players.length}</div>
        <ul class="chips">${chips || '<li class="muted waiting-dots">In attesa dei giocatori</li>'}</ul>`;
    };
    const bindPlayers = () => {
      $$("[data-kick]").forEach((b) => b.addEventListener("click", () => send({ t: "kick", playerId: b.dataset.kick })));
      $("#start").disabled = !v.players.length;
    };
    return {
      key: "dj-lobby",
      keep: true,
      html: `
        ${topbar(v)}
        <div class="card join-card">
          <img class="qr" src="/api/qr?room=${esc(v.room)}" alt="QR code per entrare nella stanza ${esc(v.room)}" width="168" height="168">
          <div class="join-info">
            <div class="card-title">Inquadra o vai su</div>
            <a class="join-url" href="${esc(v.joinUrl)}" target="_blank" rel="noopener">${esc(v.joinUrl.replace(/^https?:\/\//, "").replace(/\/\?room=.*/, ""))}</a>
            <div class="card-title" style="margin-top:14px">Codice stanza</div>
            <div class="room-code">${esc(v.room)}</div>
          </div>
        </div>
        <div class="card" id="players">${playersHtml()}</div>
        <p class="hint">Ogni round scegli tu la canzone e il testo da mostrare, poi fino a 2 indizi. Chi indovina prende ${v.points.join(" · ")} punti.</p>
        <button class="btn btn-primary btn-big" id="start">Inizia la partita</button>
      `,
      bind() {
        bindPlayers();
        $("#start").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "start" }); });
      },
      update() { $("#players").innerHTML = playersHtml(); bindPlayers(); },
    };
  }

  function djPrep(v) {
    const played = v.roundIdx > 0;
    return {
      key: `dj-prep-${v.roundIdx}`,
      keep: true, // non perdere quello che il DJ sta scrivendo
      html: `
        ${topbar(v)}
        <form id="songForm" class="card stack" autocomplete="off">
          <div class="card-title">La canzone di questo round</div>
          <div class="field">
            <label for="sArtist">Artista</label>
            <input class="input" id="sArtist" maxlength="80" spellcheck="false" autofocus>
          </div>
          <div class="field">
            <label for="sTitle">Titolo</label>
            <input class="input" id="sTitle" maxlength="120" spellcheck="false">
          </div>
          <div class="field">
            <label for="sLyric">Testo da mostrare ai giocatori</label>
            <textarea class="input" id="sLyric" maxlength="800" rows="5" placeholder="Qualche verso, anche tradotto in un'altra lingua"></textarea>
          </div>
          <div class="field">
            <label for="sLabel">Lingua del testo <span class="muted">(facoltativo)</span></label>
            <input class="input" id="sLabel" maxlength="30" placeholder="es. Inglese">
          </div>
          <details class="rules">
            <summary>Indizi già pronti <span class="muted">(facoltativo)</span></summary>
            <p class="hint">Li ritrovi già scritti al momento di mandarli e puoi ancora cambiarli. Puoi anche scriverli dopo.</p>
            <div class="field">
              <label for="sHint1">Primo indizio</label>
              <textarea class="input" id="sHint1" maxlength="400" rows="2"></textarea>
            </div>
            <div class="field">
              <label for="sHint2">Secondo indizio</label>
              <textarea class="input" id="sHint2" maxlength="400" rows="2"></textarea>
            </div>
          </details>
          <button class="btn btn-primary btn-big" type="submit">Mostra il testo ai giocatori</button>
        </form>
        <p class="hint">Fai partire la musica solo alla rivelazione, o la riconosceranno subito.</p>
        ${played ? '<button class="btn btn-ghost btn-big" id="end">Termina la partita</button>' : ""}
      `,
      bind() {
        $("#songForm").addEventListener("submit", (e) => {
          e.preventDefault();
          const val = (id) => $(id).value.trim();
          const missing = [["#sArtist", "l'artista"], ["#sTitle", "il titolo"], ["#sLyric", "il testo da mostrare"]]
            .find(([id]) => !val(id));
          if (missing) { toast(`Scrivi ${missing[1]}.`); $(missing[0]).focus(); return; }
          busy(e.submitter || $("#songForm button"));
          send({
            t: "round",
            artist: val("#sArtist"), title: val("#sTitle"), lyric: val("#sLyric"), label: val("#sLabel"),
            hints: [val("#sHint1"), val("#sHint2")],
          });
        });
        if (played) $("#end").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "end" }); });
      },
    };
  }

  function djStatusList(v) {
    return v.entries.map((e) => {
      let status;
      if (e.solvedStep !== null) status = `<span class="pill ok">✓ Indovinato · +${e.gain}</span>`;
      else if (e.answer) status = '<span class="pill sent">Risposta inviata</span>';
      else status = '<span class="pill typing">Sta pensando…</span>';
      return `<li class="row${e.online ? "" : " off"}">
        <span class="avatar-sm">${esc(firstLetter(e.name))}</span>
        <span class="who"><span class="name">${esc(e.name)}</span></span>
        ${status}
      </li>`;
    }).join("");
  }

  function djAnswering(v) {
    const active = v.entries.filter((e) => e.solvedStep === null);
    const answered = active.filter((e) => e.answer).length;
    return {
      key: `dj-ans-${v.roundIdx}-${v.step}`,
      keep: true,
      html: `
        ${topbar(v)}
        ${stepper(v)}
        <div class="solution-line">🎧 <b>${esc(v.song.title)}</b> · ${esc(v.song.artist)}</div>
        <div class="card">
          <div class="card-title">Risposte</div>
          <ul class="rows" id="status">${djStatusList(v)}</ul>
        </div>
        <button class="btn btn-primary btn-big" id="close">Verifica ora (<span id="count">${answered}/${active.length}</span>)</button>
        <p class="hint">Quando rispondono tutti, la verifica si apre da sola.</p>
        <div class="card-title section">Cosa vedono i giocatori</div>
        ${clueCards(v.clues, { small: true })}
      `,
      bind() {
        $("#close").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "closeAnswers" }); });
      },
      update() {
        $("#status").innerHTML = djStatusList(v);
        $("#count").textContent = `${answered}/${active.length}`;
      },
    };
  }

  function answerButton(e, field, label) {
    const a = e.answer;
    const auto = a.auto[field];
    if (auto.locked) {
      return `<div class="ans correct locked"><span class="lbl">${label}</span><span class="val empty">già indovinato</span><span class="status">✓</span></div>`;
    }
    const status = a.final[field] || "doubt";
    const icon = { correct: "✓", wrong: "✕", doubt: "?" }[status];
    const value = a[field];
    const word = status === "correct" ? "giusta" : status === "wrong" ? "sbagliata" : "da verificare";
    return `
      <button type="button" class="ans ${status}" data-toggle="${e.id}:${field}" ${value ? "" : "disabled"}
        aria-label="${label}: ${value ? esc(value) : "nessuna risposta"}, ${word}">
        <span class="lbl">${label}</span>
        <span class="val${value ? "" : " empty"}">${value ? esc(value) : "nessuna risposta"}</span>
        ${value ? `<span class="auto" title="Somiglianza con la risposta giusta">${Math.round(auto.score * 100)}%</span>` : ""}
        <span class="status">${icon}</span>
      </button>`;
  }

  function djReview(v) {
    const toCheck = v.entries.filter((e) => e.solvedStep === null && e.answer);
    const solved = v.entries.filter((e) => e.solvedStep !== null);
    const canHint = v.step < v.points.length - 1;
    const nextLabel = canHint ? v.stepLabels[v.step + 1] : "";
    const listHtml = () => `
      ${toCheck.map((e) => `
        <div class="card review-player">
          <h3>${esc(e.name)}</h3>
          ${answerButton(e, "artist", "Artista")}
          ${answerButton(e, "title", "Titolo")}
        </div>`).join("")}
      ${solved.length ? `<p class="hint">Hanno già indovinato: ${solved.map((e) => esc(e.name)).join(", ")}</p>` : ""}`;
    const hintText = () => v.pending
      ? `${plural(v.pending, "risposta da verificare", "risposte da verificare")}: toccale per decidere.`
      : "Tutto verificato. Tocca una risposta per cambiarne l'esito.";
    // Con gli esiti attuali, dopo la conferma avranno indovinato tutti?
    const fieldOk = (a, f) => a.auto[f].locked || a.final[f] === "correct";
    const allSolved = toCheck.every((e) => fieldOk(e.answer, "artist") && fieldOk(e.answer, "title"));
    const mode = allSolved ? "all" : canHint ? "hint" : "last";
    const off = v.pending ? "disabled" : "";
    const hintLabel = (text) => (text.trim() ? "Conferma e manda l'indizio" : "Conferma · nuovo tentativo senza indizio");

    const decisionHtml = (hintValue) => {
      if (mode === "all") {
        return `<div class="feedback good"><b>Hanno indovinato tutti!</b></div>
          <button class="btn btn-primary btn-big" id="reveal" ${off}>Conferma e mostra i risultati</button>`;
      }
      if (mode === "last") {
        return `<button class="btn btn-primary btn-big" id="reveal" ${off}>Conferma e rivela la canzone</button>
          <p class="hint">Gli indizi sono finiti: dopo la conferma si rivela la canzone.</p>`;
      }
      return `<div class="card stack">
          <div class="card-title">E adesso?</div>
          <div class="field">
            <label for="hintText">${esc(nextLabel)} per chi ha sbagliato · vale ${plural(v.points[v.step + 1], "punto", "punti")} <span class="muted">(facoltativo)</span></label>
            <textarea class="input" id="hintText" maxlength="400" rows="3" placeholder="es. È uscita negli anni '90">${esc(hintValue)}</textarea>
          </div>
          <p class="hint">Se lo lasci vuoto, chi ha sbagliato riprova senza indizio scritto: puoi darlo a voce o far sentire un pezzo della canzone.</p>
          <button class="btn btn-primary btn-big" id="sendHint" ${off}>${hintLabel(hintValue)}</button>
          <button class="btn btn-ghost btn-big" id="reveal" ${off}>Conferma e rivela la canzone</button>
        </div>`;
    };
    const bindDecision = () => {
      $("#reveal").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "confirmReview", end: true }); });
      const area = $("#hintText");
      if (!area) return;
      area.addEventListener("input", () => { $("#sendHint").textContent = hintLabel(area.value); });
      $("#sendHint").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "confirmReview", hint: area.value.trim() }); });
    };
    // Il testo dell'indizio sopravvive anche se il riquadro viene ridisegnato.
    const currentHint = () => { const a = $("#hintText"); return a ? a.value : (djReview.hintDraft ?? v.planned[v.step] ?? ""); };

    return {
      key: `dj-rev-${v.roundIdx}-${v.step}`,
      keep: true,
      html: `
        ${topbar(v)}
        ${stepper(v)}
        ${solutionCard(v.song, { dj: true })}
        <p class="hint${v.pending ? " warn" : ""}" id="reviewHint">${hintText()}</p>
        <div class="stack" id="reviewList">${listHtml()}</div>
        <div class="stack" id="decision" data-mode="${mode}">${decisionHtml(v.planned[v.step] || "")}</div>
      `,
      bind() {
        djReview.hintDraft = null;
        bindToggles();
        bindDecision();
      },
      update() {
        const focused = document.activeElement && document.activeElement.dataset.toggle;
        $("#reviewList").innerHTML = listHtml();
        const hint = $("#reviewHint");
        hint.className = "hint" + (v.pending ? " warn" : "");
        hint.textContent = hintText();
        const box = $("#decision");
        if (box.dataset.mode !== mode) {
          if ($("#hintText")) djReview.hintDraft = $("#hintText").value;
          box.dataset.mode = mode;
          box.innerHTML = decisionHtml(currentHint());
          bindDecision();
        } else {
          $$("#reveal, #sendHint").forEach((b) => { if (!b.dataset.busy) b.disabled = v.pending > 0; });
        }
        bindToggles();
        if (focused) { const b = app.querySelector(`[data-toggle="${focused}"]`); if (b) b.focus(); }
      },
    };
  }

  function bindToggles() {
    $$("[data-toggle]").forEach((b) => b.addEventListener("click", () => {
      const [playerId, field] = b.dataset.toggle.split(":");
      send({ t: "toggle", playerId, field });
    }));
  }

  function djReveal(v) {
    return {
      key: `dj-rev-final-${v.roundIdx}`,
      html: `
        ${topbar(v)}
        ${solutionCard(v.song, { reveal: true })}
        <p class="hint">Ora puoi far partire la canzone!</p>
        <div class="card"><div class="card-title">Questo round</div>${resultsHtml(v)}</div>
        <div class="card"><div class="card-title">Classifica</div>${rankingHtml(v)}</div>
        <div class="actions">
          <button class="btn btn-ghost btn-big" id="end">Termina la partita</button>
          <button class="btn btn-primary btn-big" id="next">Nuova canzone</button>
        </div>
      `,
      bind() {
        $("#next").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "next" }); });
        $("#end").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "end" }); });
      },
    };
  }

  // ================================================================ giocatore
  function playerScreen(v) {
    switch (v.phase) {
      case "lobby": return pLobby(v);
      case "prep":
        return {
          key: `p-prep-${v.roundIdx}`,
          html: `${topbar(v)}${waitCard(VINYL, "Il DJ sta scegliendo la canzone…", "Tieniti pronto!")}`,
        };
      case "answering":
      case "review":
        if (v.my.solvedStep !== null) return pSolved(v);
        if (v.phase === "answering" && !v.my.answered) return pAnswer(v);
        return pPending(v);
      case "reveal": return pReveal(v);
      default: return finalScreen(v);
    }
  }

  function pLobby(v) {
    const list = () => v.players.map((p) => `<li class="chip${p.id === v.me.id ? " me-chip" : ""}">${esc(p.name)}</li>`).join("");
    return {
      key: "p-lobby",
      keep: true,
      html: `
        ${topbar(v)}
        ${waitCard(VINYL, `Ciao <em>${esc(v.me.name)}</em>!`, "Sei nella stanza. Aspettiamo che il DJ inizi la partita.")}
        <div class="card"><div class="card-title">In stanza</div><ul class="chips" id="list">${list()}</ul></div>
      `,
      update() { $("#list").innerHTML = list(); },
    };
  }

  function pAnswer(v) {
    const my = v.my;
    let feedback = "";
    // C'è un indizio scritto per questo tentativo? (il DJ può anche mandare un nuovo tentativo senza)
    const newHint = v.step > 0 && v.clues.some((c) => c.step === v.step);
    if (v.step > 0 && my.lastResult) {
      const mk = (ok, label) => `<span class="mark ${ok ? "ok" : "no"}">${ok ? "✓" : "✕"} ${label}</span>`;
      const pts = plural(v.points[v.step], "punto", "punti");
      feedback = `<div class="feedback">
        <b>Non ancora!</b> <span class="marks">${mk(my.lastResult.artist, "Artista")}${mk(my.lastResult.title, "Titolo")}</span>
        <div class="muted small">${newHint ? `Ecco un indizio. Ora vale ${pts}.` : `Riprova! Ascolta il DJ, ora vale ${pts}.`}</div>
      </div>`;
    }
    const field = (id, label, ok, max) => ok
      ? `<div class="locked-field">✓ ${label} indovinato</div>`
      : `<div class="field">
          <label for="${id}">${label}</label>
          <input class="input" id="${id}" maxlength="${max}" spellcheck="false" autocomplete="off">
        </div>`;
    return {
      key: `p-ans-${v.roundIdx}-${v.step}`,
      keep: true, // non ridisegnare mentre il giocatore scrive
      html: `
        ${topbar(v)}
        ${stepper(v)}
        ${feedback}
        ${clueCards(v.clues, { freshLast: newHint })}
        <form id="answerForm" class="card stack" autocomplete="off">
          ${field("artist", "Artista", my.artistOk, 80)}
          ${field("title", "Titolo", my.titleOk, 120)}
          <button class="btn btn-primary btn-big" type="submit">Invia · ${plural(v.points[v.step], "punto", "punti")}</button>
          <p class="hint">Un solo tentativo per questo turno. Se non lo sai, lascia vuoto.</p>
        </form>
      `,
      bind() {
        const first = $("#artist") || $("#title");
        if (first && window.matchMedia("(hover: hover)").matches) first.focus();
        $("#answerForm").addEventListener("submit", (e) => {
          e.preventDefault();
          busy(e.submitter || $("#answerForm button"));
          send({
            t: "answer",
            artist: $("#artist") ? $("#artist").value : "",
            title: $("#title") ? $("#title").value : "",
          });
        });
      },
    };
  }

  function pPending(v) {
    const checking = v.phase === "review";
    return {
      key: `p-pend-${v.roundIdx}-${v.step}-${v.phase}`,
      html: `
        ${topbar(v)}
        ${stepper(v)}
        ${checking
          ? waitCard("🎧", "Il DJ sta verificando…", "Tra poco saprai se hai indovinato.")
          : waitCard("📨", "Risposta inviata!", "Aspettiamo le risposte degli altri.")}
        ${progressHtml(v)}
      `,
    };
  }

  function pSolved(v) {
    const my = v.my;
    return {
      key: `p-solved-${v.roundIdx}`,
      keep: true,
      html: `
        ${topbar(v)}
        <div class="wait solved">
          <div class="wait-icon big">🎉</div>
          <h2>Indovinato!</h2>
          <div class="gain-big">+${my.gain}</div>
          <p class="muted">${solvedLabel(v, my.solvedStep)}. Aspetta che finiscano gli altri.</p>
        </div>
        <div id="progress">${progressHtml(v)}</div>
      `,
      update() { $("#progress").innerHTML = progressHtml(v); },
    };
  }

  function pReveal(v) {
    const my = v.my;
    const banner = my.solvedStep !== null
      ? `<div class="feedback good"><b>+${my.gain} punti</b> · ${solvedLabel(v, my.solvedStep).toLowerCase()}</div>`
      : `<div class="feedback"><b>Questa volta no</b>${my.artistOk || my.titleOk ? ` · avevi indovinato solo ${my.artistOk ? "l'artista" : "il titolo"}` : ""}</div>`;
    return {
      key: `p-reveal-${v.roundIdx}`,
      html: `
        ${topbar(v)}
        ${solutionCard(v.song, { reveal: true })}
        ${banner}
        <div class="card"><div class="card-title">Questo round</div>${resultsHtml(v)}</div>
        <div class="card"><div class="card-title">Classifica</div>${rankingHtml(v)}</div>
        <p class="hint">Il DJ sceglierà la prossima canzone.</p>
      `,
    };
  }

  // ================================================================ finale (entrambi)
  function finalScreen(v) {
    const top = v.ranking.length ? v.ranking[0].score : 0;
    const winners = v.ranking.filter((p) => p.score === top);
    let headline, sub;
    if (top === 0) { headline = "Vince il <em>DJ</em>"; sub = "Nessuno ha fatto punti. Serata difficile!"; }
    else if (winners.length === 1) { headline = `Vince <em>${esc(winners[0].name)}</em>`; sub = `con ${plural(top, "punto", "punti")}`; }
    else { headline = "<em>Pareggio!</em>"; sub = `${winners.map((w) => esc(w.name)).join(", ")} a ${top} punti`; }
    const dj = v.role === "dj";
    return {
      key: "final",
      html: `
        <div class="final">
          <div class="trophy">${top === 0 ? "🎧" : "🏆"}</div>
          <h2>${headline}</h2>
          <p class="muted">${sub}</p>
        </div>
        <div class="card"><div class="card-title">Classifica finale</div>${rankingHtml(v)}</div>
        ${dj ? `<div class="actions">
          <button class="btn btn-ghost btn-big" id="lobby">Torna alla lobby</button>
          <button class="btn btn-primary btn-big" id="again">Rigioca</button>
        </div>` : '<p class="hint">Il DJ deciderà se rigiocare.</p>'}
      `,
      bind() {
        if (!dj) return;
        $("#again").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "start" }); });
        $("#lobby").addEventListener("click", (e) => { busy(e.currentTarget); send({ t: "lobby" }); });
      },
    };
  }

  // ================================================================ avvio
  function boot() {
    if (session.get()) showLoading("Riconnessione…");
    else if (params.has("dj")) { showLoading("Creo la stanza…"); queued = { t: "create" }; }
    else showHome();
    connect();
  }

  boot();
})();
