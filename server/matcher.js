// Confronto tra la risposta di un giocatore e la risposta salvata.
// Esito: "correct" (accettata in automatico), "doubt" (decide il DJ), "wrong".
// Soglie di similarità (0..1). Modificale per rendere il gioco più o meno severo.
const THRESHOLDS = { accept: 0.85, doubt: 0.6 };

const ARTICLES = new Set([
  "the", "a", "an",
  "il", "lo", "la", "i", "gli", "le", "l", "un", "uno", "una",
  "el", "los", "las", "les", "der", "die", "das",
]);
const CONJUNCTIONS = new Set(["and", "e", "et", "y", "und"]);

function normalize(input) {
  if (!input) return "";
  let t = String(input)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // accenti
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ") // (live), [remastered]...
    .replace(/\b(feat|ft|featuring)\b.*$/, " ") // feat. altri artisti
    .replace(/&/g, " and ")
    .replace(/['’`]/g, " ") // l'amore -> l amore
    .replace(/[^a-z0-9\s]/g, " ");
  const tokens = t
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (CONJUNCTIONS.has(w) ? "&" : w));
  if (tokens.length > 1 && ARTICLES.has(tokens[0])) tokens.shift();
  return tokens.join(" ");
}

// Distanza di Damerau-Levenshtein (variante OSA): conta anche le lettere invertite.
function distance(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const d = [];
  for (let i = 0; i <= m; i++) { d[i] = new Array(n + 1).fill(0); d[i][0] = i; }
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

function ratio(a, b) {
  const len = Math.max(a.length, b.length);
  return len ? 1 - distance(a, b) / len : 1;
}

const sortTokens = (s) => s.split(" ").sort().join(" ");
const compact = (s) => s.replace(/ /g, "");

// Similarità tra due stringhe già normalizzate.
function similarity(ans, target) {
  if (!ans || !target) return 0;
  if (ans === target) return 1;
  let s = Math.max(
    ratio(ans, target),
    ratio(sortTokens(ans), sortTokens(target)), // "modugno domenico"
    ratio(compact(ans), compact(target)) // "nel blu di pinto di blu"
  );
  const ca = compact(ans), ct = compact(target);
  // Una contiene l'altra (es. solo il nome di battesimo): almeno "dubbia".
  if (s < THRESHOLDS.doubt && Math.min(ca.length, ct.length) >= 4 && (ca.includes(ct) || ct.includes(ca))) {
    s = THRESHOLDS.doubt;
  }
  // Risposte molto corte: accettate in automatico solo se identiche.
  if (ct.length <= 3 && s < 1) s = Math.min(s, THRESHOLDS.accept - 0.01);
  return s;
}

function evaluate(answer, canonical, aliases) {
  const ans = normalize(answer);
  if (!ans) return { verdict: "wrong", score: 0, matched: null };
  let best = { score: 0, matched: null };
  for (const option of [canonical, ...(aliases || [])]) {
    const score = similarity(ans, normalize(option));
    if (score > best.score) best = { score, matched: option };
  }
  const verdict =
    best.score >= THRESHOLDS.accept ? "correct" : best.score >= THRESHOLDS.doubt ? "doubt" : "wrong";
  return { verdict, score: best.score, matched: best.matched };
}

export { evaluate, normalize, similarity, THRESHOLDS };
