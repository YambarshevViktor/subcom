/* SubCompare · quality: metrics, sync, meaning heuristics, scoring */
"use strict";
/* ---------- метрики ---------- */
function cpsOf(c) {
  const d = (c.endMs - c.startMs) / 1000;
  if (d <= 0) return 999;
  return c.text.replace(/\s+/g, " ").trim().length / d;
}
function analyzeTech(cues) {
  const t = {
    cueCount: cues.length, totalChars: 0, totalWords: 0,
    durationMs: 0, firstStartMs: 0, lastEndMs: 0,
    avgCps: 0, maxCps: 0, avgLen: 0,
    emptyCount: 0, overlapCount: 0, highCpsCount: 0,
    longLineCount: 0, tooShortCount: 0, tooLongCount: 0, topCount: 0,
    avgDurMs: 0, short12Count: 0, shortCharsCount: 0,
    short12Pct: 0, shortCharsPct: 0, wpm: 0,
  };
  if (!cues.length) return t;
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  t.firstStartMs = sorted[0].startMs;
  t.lastEndMs = Math.max(...sorted.map((c) => c.endMs));
  t.durationMs = t.lastEndMs - t.firstStartMs;
  let cpsSum = 0;
  let durSum = 0;
  sorted.forEach((c, i) => {
    const plain = c.text.replace(/\s+/g, " ").trim();
    if (c.posTop) t.topCount++;
    t.totalChars += plain.length;
    t.totalWords += plain ? plain.split(/\s+/).length : 0;
    if (!plain) t.emptyCount++;
    const v = Math.min(cpsOf(c), 999);
    cpsSum += v; t.maxCps = Math.max(t.maxCps, v);
    if (v > MAX_CPS) t.highCpsCount++;
    if (c.text.split("\n").some((l) => l.trim().length > MAX_LINE)) t.longLineCount++;
    const dur = c.endMs - c.startMs;
    durSum += dur;
    if (dur < MIN_DUR) t.tooShortCount++;
    if (dur > MAX_DUR) t.tooLongCount++;
    if (dur < FLICK_SHORT_MS) t.short12Count++;
    if (plain.length < FLICK_CHARS) t.shortCharsCount++;
    const p = sorted[i - 1];
    // верхние титры ({\an8}) поверх нижних реплик висят в разных рядах экрана —
    // это не визуальный нахлёст, так и задумано
    if (p && c.startMs < p.endMs - 1 && !!c.posTop === !!p.posTop) t.overlapCount++;
  });
  t.avgCps = cpsSum / sorted.length;
  t.avgLen = t.totalChars / sorted.length;
  t.avgDurMs = durSum / sorted.length;
  t.short12Pct = t.short12Count / sorted.length;
  t.shortCharsPct = t.shortCharsCount / sorted.length;
  t.wpm = t.durationMs > 0 ? t.totalWords / (t.durationMs / 60000) : 0;
  return t;
}

/* ---------- сопоставление по времени (со сдвигом релиза) ---------- */
// shifts: {fileId: ms} — глобальный сдвиг каждого перевода, подобранный до
// группировки. Группируем по сдвинутому времени, а показываем оригинальные
// тайминги (it.c.* не трогаем) — сдвиг это релиз, а не качество.
function matchGroups(files, original, shifts) {
  const all = original ? files.concat([original]) : files;
  const shOf = (fid) => (shifts && shifts[fid]) || 0;
  const ev = [];
  for (const f of all) for (const c of f.cues) {
    const sh = f.id === (original && original.id) ? 0 : shOf(f.id);
    const s = Math.min(c.startMs, c.endMs) + sh, e = Math.max(c.startMs, c.endMs) + sh;
    ev.push({ t: s, k: "s", f: f.id, c, s, e });
    ev.push({ t: e, k: "e", f: f.id, c, s, e });
  }
  ev.sort((a, b) => a.t - b.t || (a.k === "s" ? -1 : 1));
  const groups = [];
  let open = 0, cur = null;
  const flush = () => {
    if (cur && cur.items.length) groups.push(cur);
    cur = null;
  };
  for (const e of ev) {
    if (open === 0 && e.k === "s") {
      if (cur && cur.items.length && e.t - cur.endMs > EPS_MS) flush();
      if (!cur) cur = { startMs: e.t, endMs: e.t, items: [] };
    }
    if (e.k === "s") {
      open++;
      cur.items.push({ f: e.f, c: e.c });
      cur.endMs = Math.max(cur.endMs, e.e);
    } else {
      open = Math.max(0, open - 1);
      if (open === 0 && cur) cur.endMs = Math.max(cur.endMs, e.t);
    }
  }
  flush();
  // гибрид: цепочка по перекрытию может тянуться минутами (файлы перекрывают
  // паузы друг друга) — такие разрезаем на куски по SEG_MAX_MS по середине реплики,
  // чтобы в панели не было монстров на 15+ строк. Короткие отрезки не трогаем.
  const cut = [];
  for (const g of groups) {
    if (g.endMs - g.startMs <= SEG_MAX_MS) { cut.push(g); continue; }
    const n = Math.ceil((g.endMs - g.startMs) / SEG_MAX_MS);
    const buckets = Array.from({ length: n }, (_, k) => ({
      startMs: g.startMs + k * SEG_MAX_MS,
      endMs: Math.min(g.startMs + (k + 1) * SEG_MAX_MS, g.endMs),
      items: [],
    }));
    for (const it of g.items) {
      const ish = shOf(it.f);
      const s = Math.min(it.c.startMs, it.c.endMs) + ish, e = Math.max(it.c.startMs, it.c.endMs) + ish;
      const mid = (s + e) / 2;
      let k = Math.floor((mid - g.startMs) / SEG_MAX_MS);
      if (k < 0) k = 0;
      if (k >= n) k = n - 1;
      buckets[k].items.push(it);
    }
    for (const b of buckets) if (b.items.length) cut.push(b);
  }
  cut.sort((a, b) => a.startMs - b.startMs);
  cut.forEach((g, i) => { g.id = i + 1; });
  return cut.filter((g) => g.endMs - g.startMs >= 100 || g.items.some((it) => it.c.text.trim()));
}

/* ---------- фликер: штрафуем мельтешение так же, как простыни ---------- */
// Мельтешение из оценки УБРАНО (показ средней реплики в §4 оставлен):
// короткая реплика с коротким текстом читается отлично, нечитаемое уже
// штрафует CPS, а отдельного вреда «короткой длительности» доказать нечем —
// лучший файл тестовой выборки сам нарушал этот порог. Не возвращать без
// валидации на нескольких фильмах.

/* ---------- оценка техники 0–10: только читаемость, без покрытия ---------- */
// Полнота (покрытие словами) живёт в смысле; здесь CPS, длинные строки,
// перекрытия, пустые, затянутые. Нарезка на мелкие куски технику не накручивает.
function scoreFile(f) {
  const t = f.tech, n = Math.max(1, t.cueCount);
  let s = 10;
  s -= Math.min(2.5, (t.highCpsCount / n) * 100 * 0.08);      // слишком быстрый текст
  s -= Math.min(1.5, (t.longLineCount / n) * 100 * 0.05);     // длинные строки
  s -= Math.min(1.5, (t.overlapCount / n) * 100 * 0.15);      // перекрытия
  s -= Math.min(1, (t.emptyCount / n) * 100 * 0.2);           // пустые
  s -= Math.min(1, (t.tooLongCount / n) * 100 * 0.05);        // зависшие реплики >8 с
  return Math.max(0, Math.min(10, Math.round(s * 10) / 10));
}

/* ---------- «к просмотру»: зрительский итог + вето нечитаемого ---------- */
function viewerOf(tech, sense) {
  const raw = tech * VIEWER_W_TECH + sense * VIEWER_W_SENSE;
  const capped = Math.min(raw, tech + VIEWER_TECH_CAP);
  return Math.max(0, Math.min(10, Math.round(capped * 10) / 10));
}

/* ---------- глобальный сдвиг релиза: сначала выровнять, потом мерить ---------- */
// Для каждого перевода ищем сдвиг −MAX_SHIFT_MS…+MAX_SHIFT_MS с лучшим
// совпадением: перебор кандидатов по голосованию реплик (стиль RANSAC).
// Знак: итог прибавляется к таймингам файла (как везде: t + shift), т.е.
// сдвиг = время опоры − время файла. Опора — оригинал, если есть, иначе
// файл с медианным числом реплик. Сдвиг — это релиз, а не качество.
function estimateShifts(pool, original) {
  const shifts = {};
  if (!pool.length) return shifts;
  let refCues, refId = null;
  if (original && original.cues.length) {
    refCues = original.cues; refId = original.id;
  } else {
    const byN = [...pool].sort((a, b) => a.cues.length - b.cues.length);
    const r = byN[byN.length >> 1];
    refCues = r.cues; refId = r.id;
  }
  const midOf = (c) => (Math.min(c.startMs, c.endMs) + Math.max(c.startMs, c.endMs)) / 2;
  const refMids = refCues.map(midOf).sort((a, b) => a - b);
  const nearest = (x) => {
    let lo = 0, hi = refMids.length - 1;
    if (!refMids.length) return 0;
    if (x <= refMids[0]) return refMids[0];
    if (x >= refMids[hi]) return refMids[hi];
    while (lo < hi) { const m = (lo + hi) >> 1; if (refMids[m] < x) lo = m + 1; else hi = m; }
    const a = refMids[lo], b = refMids[Math.max(0, lo - 1)];
    return Math.abs(a - x) <= Math.abs(b - x) ? a : b;
  };
  const INL_MS = 750; // голос «за»: сдвинутая середина легла в ±0,75 с от опоры
  const madOf = (d) => {
    if (!d.length) return Infinity;
    const m = MED(d);
    return MED(d.map((v) => Math.abs(v - m)));
  };
  for (const f of pool) {
    if (f.id === refId) { shifts[f.id] = 0; continue; }
    const mids = f.cues.map(midOf).sort((a, b) => a - b);
    if (!mids.length || !refMids.length) { shifts[f.id] = 0; continue; }
    // кандидаты: сдвиг к ближайшей опоре для пробы реплик + явный 0
    const step = Math.max(1, Math.floor(mids.length / 40));
    const cands = new Set([0]);
    for (let i = 0; i < mids.length; i += step) cands.add(nearest(mids[i]) - mids[i]);
    const inliers = (cand) => {
      const diffs = [];
      for (const m of mids) {
        const r = nearest(m + cand);
        if (Math.abs(m + cand - r) <= INL_MS) diffs.push(r - m);
      }
      return diffs;
    };
    let best = 0, bestN = -1, bestMad = Infinity;
    for (const c0 of cands) {
      const cand = Math.max(-MAX_SHIFT_MS, Math.min(MAX_SHIFT_MS, c0));
      const d = inliers(cand);
      const mad = madOf(d);
      if (d.length > bestN || (d.length === bestN && mad < bestMad)) { best = cand; bestN = d.length; bestMad = mad; }
    }
    // уточнение: медиана смещений поддержавших реплик
    const ind = inliers(best);
    let med = ind.length ? MED(ind) : best;
    if (!isFinite(med)) med = best;
    med = Math.max(-MAX_SHIFT_MS, Math.min(MAX_SHIFT_MS, med));
    shifts[f.id] = Math.round(med / 100) * 100;
  }
  return shifts;
}

/* ---------- слова реплики (едино с analyzeTech: делим по пробелам) ---------- */
function cueWords(t) {
  const s = String(t || "").replace(/\s+/g, " ").trim();
  return s ? s.split(" ").length : 0;
}

/* ---------- покрытие диалога по словам: нарезкой не накрутить ---------- */
// Вес отрезка — медианное число слов в нём; файл получает min(свои слова, вес).
// Разбей один текст на вдвое больше кусков — слов столько же, покрытие то же.
function coverageWordOf(pool, contentGroups) {
  const num = {}, denTotal = {};
  for (const f of pool) { num[f.id] = 0; }
  let den = 0;
  // дословные повторы соседних реплик слов не добавляют — исключаем заранее
  const dupCache = new Map();
  for (const f of pool) {
    try { dupCache.set(f.id, dupMarks(f).marks); }
    catch (e) { dupCache.set(f.id, new Set()); }
  }
  for (const g of contentGroups) {
    const per = [];
    const wmap = {};
    for (const it of g.items) {
      const dm = dupCache.get(it.f);
      if (dm && dm.has(it.c)) continue;
      const w = cueWords(it.c.text);
      wmap[it.f] = (wmap[it.f] || 0) + w;
    }
    for (const fid in wmap) if (wmap[fid] > 0) per.push(wmap[fid]);
    if (!per.length) continue;
    const wMed = MED(per) || 1;
    den += wMed;
    for (const f of pool) {
      const w = wmap[f.id] || 0;
      // насыщение: слов >= COV_SAT от медианы — отрезок засчитан целиком.
      // Краткий перевод не дырявый: пропуски ловятся нулём, а не налогом
      // на лаконичность. Нарезку мельче это не поощряет: слов от неё не больше.
      num[f.id] += Math.min(wMed, w / COV_SAT);
    }
  }
  const o = {};
  for (const f of pool) o[f.id] = den ? num[f.id] / den : 1;
  return o;
}

/* ---------- покрытие относительно оригинала — по словам, со сдвигом ---------- */
// Доля слов оригинала, у которых в тот же момент (с учётом сдвига релиза)
// есть реплика перевода. Слова подделать нарезкой нельзя.
function coverageVsOriginal(files, original, shifts) {
  const o = {};
  if (!original || !original.cues.length) {
    for (const f of files) o[f.id] = null;
    return o;
  }
  const oCues = [...original.cues].sort((a, b) => Math.min(a.startMs, a.endMs) - Math.min(b.startMs, b.endMs));
  const oWords = oCues.map((c) => cueWords(c.text));
  const oTotal = oWords.reduce((a, b) => a + b, 0) || 1;
  for (const f of files) {
    const sh = (shifts && shifts[f.id]) || 0;
    const fSorted = [...f.cues].sort((a, b) => (Math.min(a.startMs, a.endMs) + sh) - (Math.min(b.startMs, b.endMs) + sh));
    let p = 0, hitW = 0;
    for (let i = 0; i < oCues.length; i++) {
      const oc = oCues[i];
      const s = Math.min(oc.startMs, oc.endMs) - EPS_MS, e = Math.max(oc.startMs, oc.endMs) + EPS_MS;
      while (p < fSorted.length && Math.max(fSorted[p].startMs, fSorted[p].endMs) + sh < s) p++;
      let hit = false;
      for (let k = p; k < fSorted.length; k++) {
        const c = fSorted[k];
        if (Math.min(c.startMs, c.endMs) + sh > e) break;
        if (Math.max(c.startMs, c.endMs) + sh >= s) { hit = true; break; }
      }
      if (hit) hitW += oWords[i];
    }
    o[f.id] = hitW / oTotal;
  }
  return o;
}

/* ---------- форматирование ---------- */
function fmtSize(b) {
  if (S.lang === "en") {
    if (b < 1024) return b + " B";
    if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
    return (b / 1048576).toFixed(2) + " MB";
  }
  if (b < 1024) return b + " Б";
  if (b < 1048576) return (b / 1024).toFixed(1) + " КБ";
  return (b / 1048576).toFixed(2) + " МБ";
}
function fmtDur(ms) {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  const u = S.lang === "en" ? ["h", "m", "s"] : ["ч", "м", "с"];
  if (h > 0) return h + u[0] + " " + m + u[1];
  if (m > 0) return m + u[1] + " " + (s % 60) + u[2];
  return s + " " + u[2];
}
function fmtTc(ms) {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const p = (n) => String(n).padStart(2, "0");
  return p(Math.floor(ms / 3600000)) + ":" + p(Math.floor((ms % 3600000) / 60000)) + ":" +
    p(Math.floor((ms % 60000) / 1000)) + "," + String(Math.floor(ms % 1000)).padStart(3, "0");
}
function pill(v, good, bad) {
  const cls = v <= good ? "good" : v >= bad ? "bad" : "warn";
  return '<span class="pill ' + cls + '">' + v + "</span>";
}
function scoreCls(v) {
  return v >= 7 ? "good" : v >= 5 ? "warn" : "bad";
}

/* ---------- качество: критерии смысла, всё локально ---------- */
const MED = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const SDH_SOUND = /(смех|музык|дыш|дыхан|вздох|кашель|шаги|дверь|выстрел|шум|аплодисмент|кудах|стон|крик|шепот|ш[ёе]пот|пыхт|рыда|плач|хихик|хохот|хлопа|скрип|гуд|звон|гром|шорох)/i;
// известные идиомы: если в оригинале есть EN, а в переводе — дословный маркер, это калька
const IDIOMS = [
  { en: /in for a penny/i, ru: ["пенни"], label: "in for a penny → дословно «пенни»", labelEn: "in for a penny → literally “пенни”" },
  { en: /break a leg/i, ru: ["сломай ногу", "ломай ногу"], label: "break a leg → дословно «сломай ногу»", labelEn: "break a leg → literally “сломай ногу”" },
  { en: /piece of cake/i, ru: ["кусок торта", "кусок пирога"], label: "piece of cake → дословно «кусок торта»", labelEn: "piece of cake → literally “кусок торта”" },
  { en: /raining cats and dogs/i, ru: ["кошки", "собаки"], label: "raining cats and dogs → дословно про кошек/собак", labelEn: "raining cats and dogs → literally about cats/dogs" },
  { en: /second opinion/i, ru: ["второе мнение", "втором мнении"], label: "second opinion → калька «второе мнение»", labelEn: "second opinion → calque “второе мнение”" },
];
const FORMAL_RES = [
  { re: /нуждаюсь|нуждается|нуждаются/i, hint: "«нуждаюсь» → живее «мне нужно»", hintEn: "“нуждаюсь” → more alive “мне нужно”" },
  { re: /является|являются/i, hint: "«является» → канцелярит", hintEn: "“является” → officialese" },
  { re: /осуществл|производство|предоставл/i, hint: "канцелярит (осуществлять/предоставить)", hintEn: "officialese (осуществлять/предоставить)" },
  { re: /ты должен|вы должны/i, hint: "«ты должен» → часто звучит грубо, мягче «давай / не забудь»", hintEn: "“ты должен” → often sounds rude, softer “давай / не забудь”" },
  { re: /данный|таковой/i, hint: "«данный» → канцелярит, обычно «этот»", hintEn: "“данный” → officialese, usually “этот”" },
];
// --- Детектор автоперевода: дословный машинный след, а не смысл ---
// Спикеры как в транскрипте: «мужчина: хм...», «woman: ...»
const MT_SPEAKER_RE = /^\s*(мужчина|женщина|парень|девушка|мужской голос|женский голос|голос|диктор|рассказчик|муж|жен|man|woman|male|female|speaker|narrator)\s*[:：]/i;
// Реплики из одного междометия («Хм…», «Э…») — голос персонажа, а не машинный
// след: отличить «машина оставила» от «герой так говорит» эвристикой нельзя,
// поэтому только считаем для показа в строке МТ, в оценку не идёт.
const MT_INTERJ_RE = /^\s*(хм+|эм+|эмм+|ээ+|е+|мм+|мхм|м-м+|а+|э+)\s*[.?!…,~\-_]*\s*$/i;
// Буквальные кальки с английского — почти не встречаются у живых, часто у машины
const MT_PHRASES = [
  { re: /это имеет смысл/i, hint: "«это имеет смысл» → калька it makes sense, живее «это логично / понятно»", hintEn: "“это имеет смысл” → calque of it makes sense, more alive “это логично / понятно”" },
  { re: /о мой бог/i, hint: "«о мой бог» → калька oh my god, обычно «боже мой / господи»", hintEn: "“о мой бог” → calque of oh my god, usually “боже мой / господи”" },
  { re: /в конце дня/i, hint: "«в конце дня» → калька at the end of the day, обычно «в итоге»", hintEn: "“в конце дня” → calque of at the end of the day, usually “в итоге”" },
  { re: /я имею в виду/i, hint: "«я имею в виду» → частое I mean, проверьте — не через каждую реплику ли", hintEn: "“я имею в виду” → frequent I mean, check it is not in every other line" },
  // «сделай это» убрано: обычное русское повеление («просто сделай это»),
  // а не калька — в отличие от «это имеет смысл» / «о мой бог».
  { re: /,[ \u00a0]*Я(?![А-Яа-яЁёA-Za-z])|[а-яё]\s+Я(?![А-Яа-яЁёA-Za-z])/, hint: "«Я» с заглавной посреди фразы → машинный след (живой пишет «я»)", hintEn: "capital “Я” mid-sentence → machine footprint (a live translator writes “я”)" },
];
// \b не работает с кириллицей (для него она «не-слово», границы нет):
// свои границы в стиле SLANG_RE — ведущий символ едим, хвост — lookahead,
// чтобы подряд идущие совпадения при подсчёте через match не терялись.
const WB_LEAD = "(^|[^А-Яа-яЁёA-Za-z])", WB_TAIL = "(?![А-Яа-яЁёA-Za-z])";
const MT_VY_RE = new RegExp(WB_LEAD + "(вы|вам|вас|вами|ваш|ваша|ваше|ваши|вашего|вашей|вашим|вашими)" + WB_TAIL, "gi");
const MT_TY_RE = new RegExp(WB_LEAD + "(ты|тебя|тебе|тобой|тобою|твой|твоя|твоё|твои|твоего|твоей|твоим)" + WB_TAIL, "gi");
const MINE_RE = new RegExp(WB_LEAD + "(мой|моя|моё|мои|моего|моей|моим|моими)" + WB_TAIL, "i");
function sdhOf(f) {
  return sdhSoundsOf(f);
}
// Редакторские пометы — не SDH и не мусор: сноска [*...], помета песни
// [Artist - Title], строка с ♪. Считаем отдельно, без штрафа.
function isNoteCue(t) {
  const s = String(t || "");
  if (/[♪♫♬]/.test(s)) return true;
  const m = s.match(/\[([^\]]*)\]/);
  if (m) {
    const inner = m[1];
    if (inner.includes("*")) return true;
    if (/[-—]/.test(inner)) return true;
  }
  // голая помета «Исполнитель - Название» без скобок: латиница с разделителем
  // и без знака конца предложения (у живой реплики он обычно есть)
  if (!/[А-Яа-яЁё]/.test(s) && /[A-Za-z]/.test(s) && / - | – | — /.test(s) && !/[.!?…]+$/.test(s.trim())) return true;
  return false;
}
function notesOf(f) {
  let foot = 0, song = 0, music = 0, italic = 0;
  for (const c of f.cues) {
    if (c.italic) italic++;
    const t = String(c.text || "");
    if (/[♪♫♬]/.test(t)) { music++; continue; }
    const m = t.match(/\[([^\]]*)\]/);
    if (!m) continue;
    if (m[1].includes("*")) foot++;
    else if (/[-—]/.test(m[1])) song++;
  }
  return { foot, song, music, italic, total: foot + song + music };
}
// SDH-звуки: описания звуков в скобках ([смех], [музыка], (вздох)).
// Подписи спикеров («мужчина:», «ДЖОН:») — не SDH, это признак транскрипта:
// они целиком уехали в детектор автоперевода (mtOf). Пометы редактора
// (isNoteCue) — тоже не SDH.
function sdhSoundsOf(f) {
  let n = 0;
  const ex = [];
  for (const c of f.cues) {
    const t = String(c.text || "");
    if (isNoteCue(t)) continue;
    const bracket = /\[.+?\]/.test(t);
    const snd = SDH_SOUND.test(t) && /[(\[].*[)\]]/.test(t);
    if (bracket || snd) { n++; if (ex.length < 2) ex.push({ t, c }); }
  }
  const pct = f.cues.length ? n / f.cues.length : 0;
  return { n, pct, ex, verdict: pct >= 0.08 ? t("sdhYes") : pct >= 0.03 ? t("sdhSome") : t("sdhClean") };
}
// Повтор внутри одной реплики («Тяни! Тяни! Тяни!», «Да-да-да!») — голос
// персонажа, а не дефект перевода: только считаем для показа и исключаем
// такие отрезки из знаменателя покрытия (сжавший повторы покрытие не теряет).
function isRepeatCue(t) {
  const s = String(t || "").trim();
  if (!s) return false;
  // одинаковые короткие предложения подряд
  const segs = s.split(/[!?…]+\s*|\.\s+/).map((x) => normW(x)).filter(Boolean);
  if (segs.length >= 2 && new Set(segs).size === 1 && segs[0].split(" ").filter(Boolean).length <= 3) return true;
  // одно слово доминирует в реплике
  const words = normW(s).split(" ").filter((w) => w && w.length >= 2);
  if (words.length < 3) return false;
  const cnt = {};
  for (const w of words) cnt[w] = (cnt[w] || 0) + 1;
  const top = Math.max(...Object.values(cnt));
  return top >= 3 && top / words.length >= 0.5;
}
function repeatOf(f) {
  let n = 0;
  const ex = [];
  for (const c of f.cues) {
    if (isRepeatCue(c.text)) { n++; if (ex.length < 2) ex.push({ t: String(c.text || ""), c }); }
  }
  return { n, pct: f.cues.length ? n / f.cues.length : 0, ex };
}
// Кавычка/скобка, разорванная переносом на соседнюю реплику («... / ...» на стыке
// катов, в песнях — норма), — это перенос, а не обрыв: пару с соседним разрывом
// прощаем. Одиночный разрыв посреди текста — по-прежнему мусор.
function splitForgiven(f) {
  const sorted = [...f.cues].sort((a, b) => a.startMs - b.startMs);
  const bad = sorted.map((c) => {
    const t = String(c.text || "");
    const q1 = (t.match(/«/g) || []).length, q2 = (t.match(/»/g) || []).length;
    const b1 = (t.match(/\(/g) || []).length, b2 = (t.match(/\)/g) || []).length;
    const dq = (t.match(/"/g) || []).length;
    return (q1 !== q2 || b1 !== b2 || dq % 2 === 1);
  });
  const forgiven = new Set();
  for (let i = 0; i < sorted.length; i++) {
    if (!bad[i]) continue;
    if ((i > 0 && bad[i - 1]) || (i + 1 < sorted.length && bad[i + 1])) forgiven.add(sorted[i]);
  }
  return forgiven;
}
// Дословный повтор соседней реплики того же файла («Привет» → «Привет»).
// Ловим только явный глюк склейки: тексты совпадают дословно И реплики
// налезают друг на друга или идут встык без паузы. Живой диалог
// («— Да. — Да.», «Чё? — Чё?») так не висит: там между репликами пауза.
// Штраф копеечный, главное — показать в разборе.
function dupMarks(f) {
  const sorted = [...f.cues].sort((a, b) => a.startMs - b.startMs);
  const marks = new Set();
  const ex = [];
  let n = 0;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    const na = normW(a.text), nb = normW(b.text);
    if (!na || na !== nb) continue;
    const gap = Math.min(b.startMs, b.endMs) - Math.max(a.startMs, a.endMs);
    if (gap <= 0) {
      n++;
      marks.add(b);
      if (ex.length < 2) ex.push({ t: String(b.text || ""), c: b });
    }
  }
  return { n, ex, marks };
}
// Тон речи — только для показа, на балл не влияет: суховатый (канцелярит),
// экспрессивный (много восклицаний) или нейтральный. Без словарей грубость
// не измеряем: если тон у переводов разный — смотрите раздел 6 глазами.
function toneOf(f, fm) {
  let excl = 0;
  for (const c of f.cues) if (/!/.test(String(c.text || ""))) excl++;
  const exclShare = f.cues.length ? excl / f.cues.length : 0;
  let label;
  if (fm && fm.per1000 >= 4) label = t("toneBook");
  else if (exclShare >= 0.12) label = t("toneHot");
  else label = t("toneNeutral");
  return { label, excl, exclShare };
}
// Плюс за проверяемое мастерство — видно и без оригинала: разметка закадра
// курсивом, верхние титры, примечания редактора. Только если это меньшинство
// (курсив <30%, титры <20% реплик) — заливку всего файла не награждаем.
// Потолок +0.5: это ремесло, а не смысл.
function craftOf(f, notes) {
  const n = Math.max(1, f.cues.length);
  let itN = 0, topN = 0;
  for (const c of f.cues) { if (c.italic) itN++; if (c.posTop) topN++; }
  let b = 0;
  if (itN > 0 && itN / n <= 0.30) b += Math.min(0.3, itN * 0.01);
  if (topN > 0 && topN / n <= 0.20) b += Math.min(0.2, topN * 0.02);
  if (notes && notes.total > 0) b += Math.min(0.2, notes.total * 0.02);
  return Math.round(Math.min(0.5, b) * 100) / 100;
}
function garbageOf(f) {
  let latin = 0, caps = 0;
  const latEx = [], capsEx = [];
  let unclosed = 0;
  const unEx = [];
  let untr = 0;
  const untrEx = [];
  let tags = 0;
  // смесь кириллицы и латиницы внутри одного слова (Cпэйсмэйкер) — опечатка
  let mixed = 0;
  const mixedEx = [];
  const forg = splitForgiven(f);
  for (const c of f.cues) {
    const t = String(c.text || "");
    if (/[А-Яа-яЁё][A-Za-z]|[A-Za-z][А-Яа-яЁё]/.test(t)) { mixed++; if (mixedEx.length < 2) mixedEx.push({ t, c }); }
    // редакторские пометы (сноска [*...], песня [Artist - Title], ♪) — не мусор
    if (isNoteCue(t)) continue;
    // реплика почти без кириллицы — не переведена вовсе (считаем отдельно
    // и строже, чем вкрапления: бренд в русском тексте ≠ неперевод)
    const lets = (t.match(/[А-Яа-яЁёA-Za-z]/g) || []).length;
    const cyr = (t.match(/[А-Яа-яЁё]/g) || []).length;
    if (lets >= 4 && cyr / lets < 0.3) { untr++; if (untrEx.length < 2) untrEx.push({ t, c }); continue; }
    if (/[A-Za-z]{4,}/.test(t)) { latin++; if (latEx.length < 2) latEx.push({ t, c }); }
    const letters = (t.match(/[А-Яа-яЁёA-Za-z]/g) || []).length;
    const up = (t.match(/[А-ЯЁA-Z]/g) || []).length;
    // короткий крик/вывеска/титры капсом — норма (см. Инфо), мусор — только длинные капс-простыни
    const plainLen = t.replace(/\s+/g, " ").trim().length;
    if (letters >= 12 && up / letters > 0.7 && /[А-ЯЁA-Z]/.test(t) && plainLen > 60) { caps++; if (capsEx.length < 2) capsEx.push({ t, c }); }
    const q1 = (t.match(/«/g) || []).length, q2 = (t.match(/»/g) || []).length;
    const b1 = (t.match(/\(/g) || []).length, b2 = (t.match(/\)/g) || []).length;
    const dq = (t.match(/"/g) || []).length;
    // разрыв, закрытый соседней репликой, — перенос, а не обрыв (см. splitForgiven)
    if (!forg.has(c) && (q1 !== q2 || b1 !== b2 || dq % 2 === 1)) { unclosed++; if (unEx.length < 2) unEx.push({ t, c }); }
    // разрешённое форматирование (<i>/<b>/<u>/<font>) — не мусор, остальное — да
    const noFmt = t.replace(/<\s*\/?\s*(b|i|u|font)[^>]*>/gi, "");
    if (/<[^>]+>/.test(noFmt) || /\\N/.test(t) || /\{[^}]*\\/.test(t)) tags++;
  }
  const rep = repeatOf(f);
  const w1 = Math.max(1, f.tech.totalWords), c1 = Math.max(1, f.cues.length);
  return { latin, latinPct: f.cues.length ? latin / f.cues.length : 0, latinPer1000: (latin / w1) * 1000, latEx,
    untr, untrPer1000: (untr / c1) * 1000, untrEx,
    caps, capsPct: f.cues.length ? caps / f.cues.length : 0, capsEx,
    unclosed, unclosedPer1000: (unclosed / c1) * 1000, unEx, tags, tagsPer1000: (tags / c1) * 1000,
    mixed, mixedPer1000: (mixed / c1) * 1000, mixedEx, rep };
}
function formalOf(f) {
  let hits = 0;
  const ex = [];
  const seen = new Set();
  for (const c of f.cues) {
    const t = String(c.text || "");
    for (const m of FORMAL_RES) {
      if (m.re.test(t) && !seen.has(m.hint + "|" + t.slice(0, 40))) { hits++; if (ex.length < 3) ex.push({ t, c, hint: pick({ ru: m.hint, en: m.hintEn }) }); break; }
    }
  }
  const per1000 = f.tech.totalWords ? (hits / f.tech.totalWords) * 1000 : 0;
  return { hits, per1000, ex };
}
// Автоперевод: ищем машинный след. Возвращает очки 0..~7 и флаг isMT.
// Междометия («хм») и повторы речи персонажа сюда не входят: это голос героя,
// а не след машины, — они только считаются для показа, в очки не идут.
function mtOf(f, original, acc) {
  const n = Math.max(1, f.cues.length);
  let speaker = 0; const speakerEx = [];
  let interj = 0; const interjEx = [];
  let vy = 0, ty = 0;
  let dots = 0, ddash = 0, mine = 0;
  const phraseHits = []; const phraseSeen = new Set();
  for (const c of f.cues) {
    const t = String(c.text || "");
    if (!t.trim()) continue;
    const first = t.split("\n")[0] || "";
    if (MT_SPEAKER_RE.test(first.trim())) { speaker++; if (speakerEx.length < 2) speakerEx.push({ t, c }); }
    if (MT_INTERJ_RE.test(t.trim())) { interj++; if (interjEx.length < 2) interjEx.push({ t, c }); }
    const vyM = t.match(MT_VY_RE); if (vyM) vy += vyM.length;
    const tyM = t.match(MT_TY_RE); if (tyM) ty += tyM.length;
    if (/\.\.\./.test(t)) dots++;
    if (/(^|\s)--(\s|$)/.test(t)) ddash++;
    if (MINE_RE.test(t)) mine++;
    for (const p of MT_PHRASES) {
      if (!p.re.test(t) || phraseSeen.has(p.hint)) continue;
      phraseSeen.add(p.hint);
      if (phraseHits.length < 3) phraseHits.push({ t, c, hint: pick({ ru: p.hint, en: p.hintEn }) });
    }
  }
  const words = Math.max(1, f.tech.totalWords);
  const vyShare = (vy + ty) >= 10 ? vy / (vy + ty) : 0;
  // зеркало оригинала: та же нарезка и та же длина — живой так не делает
  let mirror = false;
  if (original && original.cues.length && acc) {
    const cntSame = Math.abs(f.cues.length - original.cues.length) / original.cues.length < 0.03;
    const lenFlat = acc.medR >= 0.85 && acc.medR <= 1.2 && acc.extrShare < 0.08;
    mirror = cntSame && lenFlat;
  }
  let score = 0;
  if (speaker > 0) score += speaker >= 3 ? 2 : 1;
  if (vyShare > 0.85) score += 1;
  if (phraseHits.length) score += Math.min(2, phraseHits.length * 0.7);
  if (dots / n > 0.1 || ddash / n > 0.1) score += 0.5;
  if (mine / words * 1000 > 25) score += 0.5;
  if (mirror) score += 1;
  score = Math.round(score * 10) / 10;
  const verdict = score >= 3 ? t("mtHigh") : score >= 1.5 ? t("mtMid") : t("mtClean");
  return { score, verdict, isMT: score >= 3, speaker, speakerEx, interj, interjPct: interj / n, vy, ty, vyShare, dots, ddash, phraseHits, mirror };
}
// рассинхрон после компенсации сдвига: медиана остатка + разброс (MAD).
// Группы уже в сдвинутом времени; здесь меряем, что осталось после выравнивания.
// Сдвиг релиза (shifts) — не штрафуем, показываем отдельно как информацию.
function syncOf(pool, groups, shifts) {
  const offs = {};
  pool.forEach((f) => { offs[f.id] = []; });
  const shOf = (fid) => (shifts && shifts[fid]) || 0;
  for (const g of groups) {
    if (g.items.length < 2) continue;
    const starts = g.items.map((it) => {
      const sh = shOf(it.f);
      return { t: Math.min(it.c.startMs, it.c.endMs) + sh, f: it.f };
    }).sort((a, b) => a.t - b.t);
    const med = starts[starts.length >> 1].t;
    for (const s of starts) {
      if (offs[s.f]) offs[s.f].push(s.t - med);
    }
  }
  const out = {};
  for (const f of pool) {
    const a = offs[f.id] || [];
    const med = a.length ? MED(a) : 0;
    const mad = a.length ? MED(a.map((v) => Math.abs(v - med))) : 0;
    out[f.id] = { med, mad, n: a.length, shift: shOf(f.id) };
  }
  return out;
}
// длина перевода vs оригинала + кальки по словарю идиом (со сдвигом релиза)
function accuracyOf(f, original, shift) {
  if (!original || !original.cues.length) return null;
  const sh = shift || 0;
  const oSorted = [...original.cues].sort((a, b) => a.startMs - b.startMs);
  const fSorted = [...f.cues].sort((a, b) => (Math.min(a.startMs, a.endMs) + sh) - (Math.min(b.startMs, b.endMs) + sh));
  const ratios = [];
  const extr = [];
  const calques = [];
  let p = 0;
  for (const oc of oSorted) {
    const s = Math.min(oc.startMs, oc.endMs) - EPS_MS, e = Math.max(oc.startMs, oc.endMs) + EPS_MS;
    while (p < fSorted.length && Math.max(fSorted[p].startMs, fSorted[p].endMs) + sh < s) p++;
    const mine = [];
    for (let k = p; k < fSorted.length; k++) {
      const c = fSorted[k];
      if (Math.min(c.startMs, c.endMs) + sh > e) break;
      if (Math.max(c.startMs, c.endMs) + sh >= s) mine.push(c);
    }
    if (!mine.length) continue;
    const ot = String(oc.text || "").replace(/\s+/g, " ").trim();
    const mt = mine.map((c) => String(c.text || "").replace(/\s+/g, " ").trim()).join(" ");
    if (!ot || !mt) continue;
    const r = mt.length / Math.max(1, ot.length);
    ratios.push(r);
    if ((r < 0.4 || r > 2.5) && extr.length < 3) extr.push({ r, o: ot.slice(0, 160), m: mt.slice(0, 160), c: oc });
    for (const id of IDIOMS) {
      if (id.en.test(ot)) {
        const low = mt.toLowerCase();
        if (id.ru.some((w) => low.includes(w))) {
          if (!calques.some((x) => x.idiom === id)) calques.push({ idiom: id, label: S.lang === "en" ? id.labelEn : id.label, o: ot.slice(0, 160), m: mt.slice(0, 160), c: oc });
        }
      }
    }
  }
  const medR = ratios.length ? MED(ratios) : 1;
  const extrShare = ratios.length ? ratios.filter((r) => r < 0.4 || r > 2.5).length / ratios.length : 0;
  return { medR, extrShare, extr, calques };
}
// привязка предупреждений к 6 критериям разбора, чтобы класть их в нужную строку карточки
const ISSUE_KEY = [
  [/^(Полнота:|Completeness:)/, "full"],
  [/^(SDH-версия|Примесь SDH|SDH version|Traces of SDH)/, "sdh"],
  [/^(Синхрон|Sync)/, "sync"],
  [/^(Непереведённые|Капс:|Оборванные|Остатки тегов|Числа:|Имена:|Untranslated|Caps:|Unclosed|Leftover tags|Numbers:|Names:)/, "trash"],
  [/^(Машинный стиль|Канцелярит:|Тяжёлые реплики|Machine-like style|Officialese:|Heavy lines)/, "nat"],
  [/^(Повторы|Repeats)/, "trash"],
  [/^(Хвост|Tail)/, "sync"],
  [/^(Смешанные буквы|Mixed-script)/, "trash"],
  [/^(Дубли соседних|Neighbor duplicates)/, "trash"],
  [/^(Сдвиг релиза|Release shift)/, "sync"],
  [/^(Заканчивается|Ends)/, "full"],
  [/^(Потери\/отсебятина|Подозрительно короткие|Калька:|Losses\/added text|Suspiciously short|Calque:)/, "acc"],
  [/^(Автоперевод|Дословный|Все на «вы»|Спикеры:|Междометия-мусор|Зеркало оригинала|Auto-translation|Word-for-word|Everyone addressed|Speaker labels|Filler junk|Literal footprint|Mirror of the original)/, "mt"],
];
function keyOfIssue(t) {
  for (const [re, k] of ISSUE_KEY) if (re.test(t)) return k;
  return "misc";
}
/* ---------- версии одного перевода + микро-читаемость (тай-брейк) ---------- */
// Нормализация для сравнения версий: регистр, ё, пунктуация и пробелы не важны.
function normW(t) {
  return String(t || "").toLowerCase().replace(/ё/g, "е")
    .replace(/[.,!?;:«»""''()—–-]/g, " ").replace(/\s+/g, " ").trim();
}
function gtextOf(g, fid) {
  const parts = [];
  for (const it of g.items) if (it.f === fid) parts.push(it.c.text);
  return parts.filter(Boolean).join("\n");
}
function wordsOf(t) {
  const n = normW(t);
  return n ? n.split(" ").filter(Boolean) : [];
}
// Сравнение пары файлов: насколько это «две версии одного перевода».
// Возвращает счётчики отличий + isVersions (тексты почти те же, правки точечные).
function versionPair(fa, fb, groups) {
  const setA = new Set(), setB = new Set();
  for (const c of fa.cues) for (const w of wordsOf(c.text)) setA.add(w);
  for (const c of fb.cues) for (const w of wordsOf(c.text)) setB.add(w);
  let inter = 0;
  setA.forEach((w) => { if (setB.has(w)) inter++; });
  const uni = setA.size + setB.size - inter;
  const jacc = uni ? inter / uni : 0;
  let ident = 0, rephr = 0, diff = 0, onlyA = 0, onlyB = 0, splits = 0, both = 0;
  const shifts = [];
  for (const g of groups) {
    const ta = gtextOf(g, fa.id), tb = gtextOf(g, fb.id);
    const hasA = normW(ta) !== "", hasB = normW(tb) !== "";
    if (hasA && !hasB) { onlyA++; continue; }
    if (!hasA && hasB) { onlyB++; continue; }
    if (!hasA && !hasB) continue;
    both++;
    // сдвиг стартов в этом отрезке
    let sA = Infinity, sB = Infinity;
    for (const it of g.items) {
      const s = Math.min(it.c.startMs, it.c.endMs);
      if (it.f === fa.id && s < sA) sA = s;
      if (it.f === fb.id && s < sB) sB = s;
    }
    if (isFinite(sA) && isFinite(sB)) shifts.push(sB - sA);
    // разная нарезка в одном месте = разбивка/склейка
    let nA = 0, nB = 0;
    for (const it of g.items) {
      if (it.f === fa.id && String(it.c.text || "").trim()) nA++;
      if (it.f === fb.id && String(it.c.text || "").trim()) nB++;
    }
    if (nA !== nB && nA > 0 && nB > 0) splits++;
    const na = normW(ta), nb = normW(tb);
    if (na === nb) { ident++; continue; }
    const sa = new Set(na.split(" ").filter(Boolean)), sb = new Set(nb.split(" ").filter(Boolean));
    let ii = 0;
    sa.forEach((w) => { if (sb.has(w)) ii++; });
    const u = sa.size + sb.size - ii;
    const j = u ? ii / u : 0;
    if (j >= 0.4) rephr++; else diff++;
  }
  const withBoth = ident + rephr + diff;
  const identShare = withBoth ? ident / withBoth : 0;
  const cueRatio = Math.min(fa.cues.length, fb.cues.length) / Math.max(1, fa.cues.length, fb.cues.length);
  const isVersions = jacc >= 0.8 && identShare >= 0.5 && cueRatio >= 0.9 && both >= 20;
  const medShift = shifts.length ? MED(shifts) : 0;
  return {
    jacc: Math.round(jacc * 1000) / 1000, ident, rephr, diff, onlyA, onlyB, splits, both,
    identShare: Math.round(identShare * 1000) / 1000, cueRatio: Math.round(cueRatio * 1000) / 1000,
    isVersions, medShiftMs: Math.round(medShift),
    durDiffMs: (fb.tech.durationMs || 0) - (fa.tech.durationMs || 0),
  };
}
// Микро-счёт читаемости для тай-брейка при равных итогах.
// Шкала мелкая: влияет только на порядок при одинаковом финале, формулу не меняет.
// лексическое разнообразие 0..1: живой литературный перевод варьирует словарь,
// расшифровка дубляжа топчется на тех же словах
function ttrOf(f) {
  let uniq = 0, tot = 0;
  try {
    const seen = new Set();
    for (const c of f.cues) for (const w of wordsOf(c.text)) { tot++; seen.add(w); }
    uniq = seen.size;
  } catch (e) {}
  return tot ? uniq / tot : 0;
}
// Намеренный сленг — окраска художественного перевода. Сюда НЕ входят
// междометия транскрипта (э/ну/ага/угу/типа) — это признак разговорного
// дубляжного стиля, а не украшательства; нейтрально-частых «давай/ладно»
// тоже нет. Восклицания сами по себе стиль не определяют.
const SLANG_RE = /(^|[^а-яёa-z])(блин|фиг|фигня|черт|чёрт|хрен|капец|пипец|нифига|фига|обалдеть|офигеть|прикольно|круто|клёво|чувак|братан|дружище|точняк|погодь|обожди|эвон|эва|эге|ишь|авось|небось|дескать|короче|ё-моё|ёлки|да ну|ну да|ух ты|вот так|вот-вот|так-то|м-да|вот это да|фингал|бланш)($|[^а-яёa-z])/i;
// доля реплик с намеренным сленгом (0..1)
function colorOf(f) {
  let n = 0;
  for (const c of f.cues) {
    if (SLANG_RE.test(c.text.replace(/\s+/g, " ").trim())) n++;
  }
  return f.cues.length ? n / f.cues.length : 0;
}
// Отличия формулировок — только показ, на балл не влияют (раздел 5, ряд «Отличия»).
// Мат против смягчения («блядь» vs чисто), варианты имён («Нура» vs «Нора»),
// «вы» vs «ты» и восклицания в одном и том же отрезке. Машина не решает,
// кто прав: она лишь подсвечивает, где переводы разошлись, чтобы не искать
// по зелёным отрезкам в разделе 6.
const PROFANITY_RE = new RegExp(WB_LEAD + "(бля|ху[йяеёию]|нахуй|похуй|пизд|еб|ёб|сук[аиуы]|суч[ььяеию]|сучк|сучон|мудак|мудил|за[её]б|у[её]б|долбо|шлюх|ублюд|говн|жоп|сран|трах|дроч|падл|дерьм|твар|сволоч|пидор|пидар|педик(?!юр)|гандон|ссать|ссал|ссыт|ссут|ссанин|ссышь|ссы(?![лп])|сиськ|перд|залуп|нахер|похер|херн|хером|херу|задниц|стерв|скотин|подонок|подонк|вырод|манда(?!рин)|мудозвон|ушлеп|ушлёп|мраз|гнид|шалава|шаболд|курв|елда|срак|срач|оху|отъеб|съеб|выбляд|заср[ауё]|обоср[ауё]|проср[ауё]|наср[ауё]|поср[ауё]|гомик|педера|педрил|нигг|чурк|хач(?!апури)|пиндос|хохол(?!ок)|хохл|жид(?!к)|твою мать|скот(?!ч)|чмо(?!к)|чмыр)", "i");
function hasProfanity(t) {
  return PROFANITY_RE.test(String(t || ""));
}
function splitNames(t) {
  // Как namesOfText в numbersNamesOf: заглавная в начале строки/реплики
  // («Пойдёмте», «Идёмте») или после . ! ? … — позиция, а не имя.
  // Возвращаем обе кучи: mid — надёжные, init — только кандидаты
  // (их берём, лишь если слово известно как имя по середине фраз).
  const mid = [], init = [];
  const SRC = "[А-ЯЁA-Z][а-яёa-z]{2,}(?:-[А-ЯЁA-Z][а-яёa-z]{2,})?";
  for (const line of String(t || "").split("\n")) {
    const re = new RegExp(SRC, "g");
    let m;
    while ((m = re.exec(line))) {
      const w = m[0];
      const before = line.slice(0, m.index);
      if (/^[^A-Za-zА-Яа-яЁё]*$/.test(before) || /[.!?…]["»)'\s]*$/.test(before)) init.push(w);
      else mid.push(w);
    }
  }
  return { mid, init };
}
function lev(a, b) {
  a = String(a); b = String(b);
  if (a === b) return 0;
  const n = a.length, m = b.length;
  if (!n) return m;
  if (!m) return n;
  if (n > 24 || m > 24) return 99;
  let prev = new Array(m + 1), cur = new Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return prev[m];
}
function normLow(s) {
  return String(s || "").toLowerCase().replace(/ё/g, "е");
}
// Один и тот же корень, разные окончания («койку»/«койка», «мама»/«маму»,
// «анна»/«анну») — одно слово в разных падежах, а не варианты написания.
// Настоящие разночтения («нура»/«нора») меняют корень.
function sameStem(a, b) {
  const x = normLow(a), y = normLow(b);
  const sx = x.slice(0, Math.max(1, x.length - 2));
  const sy = y.slice(0, Math.max(1, y.length - 2));
  if (sx === sy) return true;
  return (sx.indexOf(sy) === 0 || sy.indexOf(sx) === 0) && Math.abs(sx.length - sy.length) <= 1;
}
function similarName(a, b) {
  const x = normLow(a), y = normLow(b);
  if (!x || !y || x === y) return false;
  if (x.length < 3 || y.length < 3) return false;
  if ((x.indexOf(y) === 0 || y.indexOf(x) === 0) && Math.abs(x.length - y.length) <= 2) return false;
  const d = lev(x, y);
  const mx = Math.max(x.length, y.length);
  if (mx <= 4) return d === 1;
  if (mx <= 7) return d <= 2;
  return d <= 3;
}
function shortSnippet(t) {
  return String(t || "").replace(/\s+/g, " ").trim().slice(0, 70);
}
// Контраст по отрезкам: где один файл сказал жёстче/иначе, а другой — мягче.
// Считаем только на содержательных отрезках (повторы «Тяни! Тяни!» исключены
// вызывающим кодом через contentGroups).
function lexicalContrast(pool, groups) {
  const R = {};
  for (const f of pool) {
    R[f.id] = { profN: 0, profEx: [], softN: 0, softEx: [], harshN: 0, harshEx: [], nameN: 0, nameEx: [], vyN: 0, vyEx: [], exclN: 0, exclEx: [] };
  }
  for (const f of pool) {
    const r = R[f.id];
    for (const c of f.cues) {
      const t = String(c.text || "");
      if (!t.trim()) continue;
      if (hasProfanity(t)) { r.profN++; if (r.profEx.length < 2) r.profEx.push({ t: shortSnippet(t) }); }
    }
  }
  const cg = (groups || []).filter((g) => g && g.items && g.items.length);
  // Словарь имён: заглавные в середине фраз по всем репликам пула.
  // Начальное «Нура, иди сюда!» засчитываем, только если «нур-» уже видел
  // в середине фраз (склонение прощаем); начальные глаголы «Пойдёмте»/
  // «Идёмте» в словарь не попадают и пар не образуют.
  // Индекс по первой букве + мемоизация: иначе на большом фильме
  // (тысячи отрезков × сотни имён) сравнение заметно тормозит «Сравнить».
  const vocabByCh = new Map();
  {
    const seen = new Set();
    for (const f of pool) {
      for (const c of f.cues) {
        for (const w of splitNames(String(c.text || "")).mid) {
          const low = normLow(w);
          if (seen.has(low)) continue;
          seen.add(low);
          const k = low[0] || "";
          if (!vocabByCh.has(k)) vocabByCh.set(k, []);
          vocabByCh.get(k).push(low);
        }
      }
    }
  }
  const vocabMemo = new Map();
  const vocabHas = (low) => {
    const hit = vocabMemo.get(low);
    if (hit !== undefined) return hit;
    let ok = false;
    const cand = vocabByCh.get(low[0] || "") || [];
    for (const v of cand) {
      if (v === low) { ok = true; break; }
      if ((v.indexOf(low) === 0 || low.indexOf(v) === 0) && Math.abs(v.length - low.length) <= 2) { ok = true; break; }
      if (Math.abs(v.length - low.length) <= 3 && similarName(v, low)) { ok = true; break; }
    }
    vocabMemo.set(low, ok);
    if (vocabMemo.size > 5000) vocabMemo.clear();
    return ok;
  };
  // Строчные формы по всему пулу: «койку» в середине фраз пишется маленькой,
  // а имя («нура») — никогда. Кандидат, чья строчная форма реально
  // встречается маленькой, — нарицательное слово, а не имя.
  const lowsLower = new Set();
  for (const f of pool) {
    for (const c of f.cues) {
      const re = /[А-Яа-яЁёA-Za-z]+/g;
      let m;
      const s = String(c.text || "");
      while ((m = re.exec(s))) {
        const w = m[0];
        if (w.length >= 3 && /^[а-яёa-z]/.test(w)) lowsLower.add(normLow(w));
      }
    }
  }
  // Сводка «Где разошлись» (абзац под карточками раздела 5): до 400 точек,
  // отчёт покажет первые 12 — сначала мат, потом имена, потом «вы/ты».
  const spots = [];
  const mkQuotes = (present, info) => present.map((f) => ({ fid: f.id, text: shortSnippet(info[f.id].txt) }));
  for (const g of cg) {
    const info = {};
    for (const f of pool) {
      const txt = g.items.filter((it) => it.f === f.id).map((it) => it.c.text).join("\n");
      const hasText = normW(txt) !== "";
      info[f.id] = { txt, hasText, prof: hasText && hasProfanity(txt) };
    }
    const present = pool.filter((f) => info[f.id].hasText);
    if (present.length < 2) continue;
    // мат врозь: у одних мат, у других в том же месте чисто
    const profFiles = present.filter((f) => info[f.id].prof);
    const cleanFiles = present.filter((f) => !info[f.id].prof);
    if (profFiles.length && cleanFiles.length) {
      if (spots.length < 400) {
        // красным — отличающийся: при равенстве сторон (1-на-1) горят оба
        const out = profFiles.length === cleanFiles.length ? present : (profFiles.length < cleanFiles.length ? profFiles : cleanFiles);
        spots.push({ gid: g.id, t: g.startMs || 0, kind: "prof", fids: out.map((f) => f.id), quotes: mkQuotes(present, info) });
      }
      for (const f of profFiles) {
        const r = R[f.id];
        r.harshN++;
        if (r.harshEx.length < 2) {
          const o = cleanFiles[0];
          r.harshEx.push({ mine: shortSnippet(info[f.id].txt), other: shortSnippet(info[o.id].txt) });
        }
      }
      for (const f of cleanFiles) {
        const r = R[f.id];
        r.softN++;
        if (r.softEx.length < 2) {
          const o = profFiles[0];
          r.softEx.push({ mine: shortSnippet(info[f.id].txt), other: shortSnippet(info[o.id].txt) });
        }
      }
    }
    // имена врозь: похожие, но разные слова с заглавной в одном отрезке
    const toks = {};
    for (const f of present) {
      const s = splitNames(info[f.id].txt);
      const extra = s.init.filter((w) => vocabHas(normLow(w)));
      toks[f.id] = s.mid.concat(extra).filter((w) => !lowsLower.has(normLow(w)));
    }
    const withToks = present.filter((f) => toks[f.id].length);
    if (withToks.length >= 2) {
      const pairs = [];
      for (let i = 0; i < withToks.length; i++) for (let j = i + 1; j < withToks.length; j++) {
        const fa = withToks[i], fb = withToks[j];
        let found = null;
        for (const a of toks[fa.id]) {
          for (const b of toks[fb.id]) {
            if (similarName(a, b) && !sameStem(a, b)) { found = { a, b }; break; }
          }
          if (found) break;
        }
        if (found) pairs.push({ fa, fb, found });
      }
      if (pairs.length) {
        const touched = new Set();
        for (const p of pairs) { touched.add(p.fa.id); touched.add(p.fb.id); }
        if (spots.length < 400) spots.push({ gid: g.id, t: g.startMs || 0, kind: "name", fids: [...touched], quotes: mkQuotes(present, info) });
        for (const fid of touched) R[fid].nameN++;
        for (const fid of touched) {
          const r = R[fid];
          if (r.nameEx.length >= 2) continue;
          const p = pairs.find((pp) => pp.fa.id === fid || pp.fb.id === fid);
          if (!p) continue;
          const mine = p.fa.id === fid ? p.found.a : p.found.b;
          const other = p.fa.id === fid ? p.found.b : p.found.a;
          r.nameEx.push({ mine, other });
        }
      }
    }
    // «вы» vs «ты» в одном отрезке
    const vyOnly = [], tyOnly = [];
    for (const f of present) {
      const t = info[f.id].txt;
      let vy = 0, ty = 0;
      try { const m = t.match(MT_VY_RE); if (m) vy = m.length; } catch (e) {}
      try { const m = t.match(MT_TY_RE); if (m) ty = m.length; } catch (e) {}
      if (vy && !ty) vyOnly.push(f);
      else if (ty && !vy) tyOnly.push(f);
    }
    if (vyOnly.length && tyOnly.length) {
      if (spots.length < 400) {
        const out = vyOnly.length === tyOnly.length ? present : (vyOnly.length < tyOnly.length ? vyOnly : tyOnly);
        spots.push({ gid: g.id, t: g.startMs || 0, kind: "vy", fids: out.map((f) => f.id), quotes: mkQuotes(present, info) });
      }
      for (const f of vyOnly) {
        const r = R[f.id];
        r.vyN++;
        if (r.vyEx.length < 2) {
          const o = tyOnly[0];
          r.vyEx.push({ mine: shortSnippet(info[f.id].txt), other: shortSnippet(info[o.id].txt) });
        }
      }
      for (const f of tyOnly) {
        const r = R[f.id];
        r.vyN++;
        if (r.vyEx.length < 2) {
          const o = vyOnly[0];
          r.vyEx.push({ mine: shortSnippet(info[f.id].txt), other: shortSnippet(info[o.id].txt) });
        }
      }
    }
    // восклицание врозь: одни кричат (!), другие в том же месте спокойны
    const excl = present.filter((f) => /!/.test(info[f.id].txt));
    const calm = present.filter((f) => !/!/.test(info[f.id].txt));
    if (excl.length && calm.length) {
      for (const f of excl) {
        const r = R[f.id];
        r.exclN++;
        if (r.exclEx.length < 2) {
          const o = calm[0];
          r.exclEx.push({ mine: shortSnippet(info[f.id].txt), other: shortSnippet(info[o.id].txt) });
        }
      }
      for (const f of calm) {
        const r = R[f.id];
        r.exclN++;
        if (r.exclEx.length < 2) {
          const o = excl[0];
          r.exclEx.push({ mine: shortSnippet(info[f.id].txt), other: shortSnippet(info[o.id].txt) });
        }
      }
    }
  }
  return { perFile: R, spots };
}
// ярлык стиля для карточки раздела 1: только показ, формулу не меняет.
// Калибровка по живым файлам «Одиссеи» (по ~1900 реплик):
// 801-дуб: 4.40 сл/реп, CPS 11.3; 870-нейтр: 4.55 сл/реп, CPS 14.1;
// 947-расшир: 5.22 сл/реп, TTR 0.362 против ~0.30.
// Вывод: длина у всех короткая, смотрят связки — длинные И разнообразные
// фразы (расширенный), короткие И спокойные (под озвучку).
function styleOf(f, q) {
  const te = f.tech;
  const avgW = te.cueCount ? te.totalWords / te.cueCount : 99;
  const formal = q ? q.formal.per1000 : 0;
  const extr = q && q.acc ? q.acc.extrShare : -1;
  if (formal >= 4) return "styleBook";
  // расширенный: длинные фразы И разнообразный словарь (поодиночке — не показатель)
  if ((avgW >= 5.0 && ttrOf(f) >= 0.32) || extr >= 0.25 || colorOf(f) >= 0.06) return "styleRich";
  // разговорный под озвучку: короткие фразы в спокойном темпе
  if (avgW < 4.7 && te.avgCps < 13) return "styleDub";
  if (extr >= 0 && extr <= 0.12) return "styleNeutralOrig";
  return "styleNeutral";
}
function polishOf(r) {
  const f = r.f, q = r.q, te = f.tech;
  const avgW = te.cueCount ? te.totalWords / te.cueCount : 99;
  let p = 0;
  // поштучно, а не через экстремумы: один рваный кусок не должен карать весь файл
  // сильнее, чем все аккуратные титры вместе взятые
  p += -te.highCpsCount * 0.1;
  p += -te.longLineCount * 0.15;
  p += -te.overlapCount * 0.2;
  p += -te.tooShortCount * 0.05 - te.tooLongCount * 0.1;
  p += -avgW * 0.05;
  // Только тай-брейк, формулу не меняет.
  p += Math.min(1.2, ttrOf(f) * 3);
  // размеченный курсивом закадр и верхние титры — аккуратная поштучная работа,
  // каждый такой кусок чинит реальную проблему чтения
  let itN = 0;
  for (const c of f.cues) if (c.italic) itN++;
  p += Math.min(0.8, itN * 0.05);
  let topN = 0;
  for (const c of f.cues) if (c.posTop) topN++;
  // каждый верхний титр — один исправленный «титры поверх диалога»,
  // вес как у убранного нахлёста
  p += Math.min(1.0, topN * 0.2);
  if (q) {
    p += -(q.garbage.latin + q.garbage.caps + q.garbage.unclosed) * 0.2 - q.garbage.tags * 0.15;
    p += -q.formal.hits * 0.15;
    p += -(q.mt.speaker * 0.3 + q.mt.phraseHits.length * 0.2);
    p += -(q.acc ? q.acc.extrShare * 2 : 0);
  }
  return Math.round(p * 100) / 100;
}
/* ---------- числительные словами → цифры (иначе «четырнадцать» = потеря «14») ---------- */
// Писать числа словом («Пациент номер четырнадцать») — часто лучший стиль,
// а не пропуск. Поэтому перед сравнением сводим цифры и слова к значениям.
// Составные («сто двадцать три» = 143) разбираем сложением, «тысяча» — множитель.
const NUMW_RU = {
  ноль: 0, один: 1, одна: 1, одно: 1, одного: 1, одной: 1, одному: 1, одним: 1,
  два: 2, две: 2, двух: 2, три: 3, трех: 3, четыре: 4, четырех: 4,
  пять: 5, пяти: 5, шесть: 6, шести: 6, семь: 7, семи: 7, восемь: 8, восьми: 8,
  девять: 9, девяти: 9, десять: 10, десяти: 10, одиннадцать: 11, двенадцать: 12,
  тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16,
  семнадцать: 17, восемнадцать: 18, девятнадцать: 19, двадцать: 20, двадцати: 20,
  тридцать: 30, тридцати: 30, сорок: 40, сорока: 40, пятьдесят: 50, пятидесяти: 50,
  шестьдесят: 60, шестидесяти: 60, семьдесят: 70, семидесяти: 70,
  восемьдесят: 80, восьмидесяти: 80, девяносто: 90,
  сто: 100, ста: 100, двести: 200, двухсот: 200, триста: 300, трехсот: 300,
  четыреста: 400, четырехсот: 400, пятьсот: 500, пятисот: 500, шестьсот: 600,
  шестисот: 600, семьсот: 700, семисот: 700, восемьсот: 800, восьмисот: 800,
  девятьсот: 900, девятисот: 900,
  тысяча: 1000, тысячи: 1000, тысяч: 1000, миллион: 1000000, миллиона: 1000000, миллионов: 1000000,
};
const NUMW_EN = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, thousand: 1000, million: 1000000,
};
function wordNumsOf(txt) {
  const out = new Set();
  let total = 0, cur = 0, inRun = false;
  const flush = () => { if (inRun) { out.add(String(total + cur)); total = 0; cur = 0; inRun = false; } };
  for (const tok of String(txt || "").toLowerCase().replace(/ё/g, "е").split(/[^а-яa-z]+/)) {
    if (!tok) continue;
    const v = Object.prototype.hasOwnProperty.call(NUMW_RU, tok) ? NUMW_RU[tok]
      : Object.prototype.hasOwnProperty.call(NUMW_EN, tok) ? NUMW_EN[tok] : undefined;
    if (v === undefined) { flush(); continue; }
    inRun = true;
    if (v >= 1000) { cur = (cur || 1) * v; total += cur; cur = 0; }
    else cur += v;
  }
  flush();
  return out;
}
// все числа текста как значения-строки: цифры («14», «14.5») + слова («четырнадцать» → «14»)
function numsOfText(txt) {
  const out = wordNumsOf(txt);
  for (const m of String(txt || "").match(/-?\d+(?:[.,]\d+)?/g) || []) out.add(String(parseFloat(m.replace(/,/g, "."))));
  return out;
}
/* ---------- числа и имена: потерялись или нет (пул-относительно) ---------- */
// Без оригинала прямо не проверить, поэтому честный прокси: в каждом отрезке
// собираем числа и имена, которые есть у большинства файлов. Кто потерял то,
// что есть у остальных, — тому минус. Числа с оригиналом сверяем напрямую
// (цифры универсальны), имена — только между переводами (транслитерация разная).
// Первое слово реплики из имён исключаем (заглавная по позиции, не по смыслу).
function numbersNamesOf(pool, contentGroups, original, shifts, dupPairs) {
  const NAME_RE = /[А-ЯЁA-Z][а-яёa-z]{2,}(?:-[А-ЯЁA-Z][а-яёa-z]{2,})?/g;
  const namesOfText = (txt) => {
    const out = [];
    for (const line of String(txt || "").split("\n")) {
      const re = new RegExp(NAME_RE.source, "g");
      let m;
      while ((m = re.exec(line))) {
        const w = m[0];
        const before = line.slice(0, m.index);
        // заглавная по позиции, не имя: начало строки/реплики (в т.ч. после
        // тире «— Нет, ...») или начало предложения (после . ! ? …).
        if (/^[^A-Za-zА-Яа-яЁё]*$/.test(before)) continue;
        if (/[.!?…]["»)'\s]*$/.test(before)) continue;
        out.push(w);
      }
    }
    return out;
  };
  const R = {};
  for (const f of pool) R[f.id] = { numMiss: 0, numTotal: 0, nameMiss: 0, nameTotal: 0, numEx: "", nameEx: "" };
  // канонические голоса: дубли сливаются в один (файлы уже смёрджены по id)
  const canon = {};
  for (const f of pool) canon[f.id] = f.id;
  for (const [a, b] of dupPairs || []) {
    if (!(a in canon) || !(b in canon)) continue;
    const c = canon[a] < canon[b] ? canon[a] : canon[b];
    for (const k in canon) if (canon[k] === canon[a] || canon[k] === canon[b]) canon[k] = c;
  }
  // карта оригинала: числа по отрезкам (если есть)
  const origNumsByGroup = new Map();
  if (original && original.cues.length) {
    for (const g of contentGroups) {
      const set = new Set();
      for (const it of g.items) {
        if (it.f !== original.id) continue;
        for (const x of numsOfText(it.c.text)) set.add(x);
      }
      if (set.size) origNumsByGroup.set(g.id, set);
    }
  }
  for (const g of contentGroups) {
    const present = pool.filter((f) => g.items.some((it) => it.f === f.id));
    if (present.length < 2) continue;
    // один перевод = один голос: версии-дубли (VTT-вычистка из того же SDH)
    // голосуют объединённым множеством, иначе сдвоенный текст сам решает
    // большинство (3 голоса из 5 при двух одинаковых — не большинство).
    const vSeen = new Set(), voters = [], members = {};
    for (const f of present) {
      const c = canon[f.id];
      if (!vSeen.has(c)) { vSeen.add(c); voters.push(c); members[c] = []; }
      members[c].push(f);
    }
    const numCount = {}, nameCount = {};
    const perVoter = {};
    for (const c of voters) {
      const nums = new Set(), names = new Set();
      for (const f of members[c]) {
        const txt = g.items.filter((it) => it.f === f.id).map((it) => it.c.text).join("\n");
        numsOfText(txt).forEach((x) => nums.add(x));
        namesOfText(txt).forEach((x) => names.add(x));
      }
      perVoter[c] = { nums, names };
      nums.forEach((x) => { numCount[x] = (numCount[x] || 0) + 1; });
      names.forEach((x) => { nameCount[x] = (nameCount[x] || 0) + 1; });
    }
    const need = Math.floor(voters.length / 2) + 1;
    const majNums = Object.keys(numCount).filter((x) => numCount[x] >= need);
    // имена — то же большинство: разнобой (транслитерация «Витабикс»/Weetabix,
    // морфология «Дугласа»/«дугласова пихта») просто не входит в счёт —
    // наказываем только потерю общепризнанного, а не выбор написания.
    // Шум давят исключения позиции (начало строки/предложения), порог
    // выборки (≥3) и порог доли (>0.25), а не подгонка кворума.
    const majNames = Object.keys(nameCount).filter((x) => nameCount[x] >= need);
    const oNums = origNumsByGroup.get(g.id);
    for (const c of voters) {
      const pf = perVoter[c];
      const checkNums = oNums && oNums.size ? [...oNums] : majNums;
      const missN = checkNums.filter((x) => !pf.nums.has(x));
      const missNa = majNames.filter((x) => !pf.names.has(x));
      for (const f of members[c]) {
        const r = R[f.id];
        r.numTotal += checkNums.length; r.numMiss += missN.length;
        r.nameTotal += majNames.length; r.nameMiss += missNa.length;
        if (missN.length && !r.numEx) r.numEx = missN[0];
        if (missNa.length && !r.nameEx) r.nameEx = missNa[0];
      }
    }
  }
  for (const f of pool) {
    const r = R[f.id];
    r.numRate = r.numTotal ? r.numMiss / r.numTotal : 0;
    r.nameRate = r.nameTotal ? r.nameMiss / r.nameTotal : 0;
  }
  return R;
}
function qualityOf(pool, groups, original, shifts, covW) {
  const sync = syncOf(pool, groups, shifts);
  const medWords = MED(pool.map((f) => f.tech.totalWords)) || 1;
  const shOf = (fid) => (shifts && shifts[fid]) || 0;
  // хвост — от медианного конца: один короткий файл не должен наказывать полные.
  const endsSorted = pool.map((f) => f.tech.lastEndMs + shOf(f.id)).sort((a, b) => a - b);
  const medEnd = MED(endsSorted) || 0;
  // разброс остатка: штрафуем только выброса — файл заметно хуже самого
  // ровного в пуле. Если весь пул «плывёт» одинаково, виноватых нет:
  // сравнивать не с чем (цифры всё равно видны в строке).
  const madPool = pool.map((x) => (sync[x.id] || { mad: 0 }).mad).filter((m) => m > 0);
  const madMin = madPool.length ? Math.min(...madPool) : 0;
  const contentGroups = groups.filter((g) => !g.items.every((it) => (typeof isRepeatCue === "function" ? isRepeatCue(it.c.text) : false)));
  // дубли одного перевода: большинство реплик совпадает (jacc ≥ 0.5)
  // И пара резко выше фона пула (>1.5× медианы всех пар) — иначе любым
  // двум похожим переводам приписали бы общее авторство.
  // Один перевод = один голос в числах/именах, иначе дубль сам решает большинство.
  const pairJ = [];
  for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
    try { const v = versionPair(pool[i], pool[j], groups); if (v && v.jacc > 0) pairJ.push({ a: pool[i].id, b: pool[j].id, j: v.jacc }); } catch (e) {}
  }
  const medJ = MED(pairJ.map((p) => p.j).sort((x, y) => x - y)) || 0;
  const dupPairs = pairJ.filter((p) => p.j >= 0.5 && p.j > 1.5 * medJ).map((p) => [p.a, p.b]);
  const nn = numbersNamesOf(pool, contentGroups.length ? contentGroups : groups, original, shifts, dupPairs);
  // Отличия формулировок — только показ (ряд «Отличия» в разделе 5, на балл не влияют).
  let lexDiff = {}, lexSpots = [];
  try { const lex = lexicalContrast(pool, contentGroups.length ? contentGroups : groups); lexDiff = lex.perFile || {}; lexSpots = lex.spots || []; } catch (e) { lexDiff = {}; lexSpots = []; }
  // уверенность без оригинала: насколько сильно переводы расходятся между собой.
  // Среднее попарное расхождение (Жаккар по словам) по отрезкам: кто прав,
  // машина без оригинала решить не может — при сильном расхождении потолок 9.
  let avgDiv = 0;
  {
    let sum = 0, cnt = 0;
    const cg = contentGroups.length ? contentGroups : groups;
    for (const g of cg) {
      const sets = [];
      for (const f of pool) {
        const jt = g.items.filter((it) => it.f === f.id).map((it) => it.c.text).join("\n");
        const w = wordsOf(jt);
        if (w.length) sets.push(new Set(w));
      }
      if (sets.length < 2) continue;
      for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) {
        let inter = 0;
        sets[i].forEach((w) => { if (sets[j].has(w)) inter++; });
        const uni = sets[i].size + sets[j].size - inter;
        sum += uni ? 1 - inter / uni : 0;
        cnt++;
      }
    }
    avgDiv = cnt ? sum / cnt : 0;
  }
  const lowConfCap = !original && avgDiv > 0.6;
  const Q = {};
  for (const f of pool) {
    const issues = [];
    let q = 10;
    // 1. полнота — по словам: покрытие диалога + объём против медианы.
    // Число реплик (rc) в формуле больше не участвует: нарезку не поощряем.
    const rw = f.tech.totalWords / medWords;
    const cov = covW && covW[f.id] != null ? covW[f.id] : 1;
    let fullNote = t("fullOk");
    if (cov < 0.85) { fullNote = t("fullCutW", { p: Math.round(cov * 100) }); q -= Math.min(6, (1 - cov) * 6 + (cov < 0.5 ? 1 : 0)); issues.push({ l: cov < 0.6 ? "bad" : "warn", t: t("issFullCutW", { p: Math.round(cov * 100) }) }); }
    else if (cov < 0.95) { fullNote = t("fullCutW", { p: Math.round(cov * 100) }); q -= (1 - cov) * 6; issues.push({ l: "warn", t: t("issFullCutW", { p: Math.round(cov * 100) }) }); }
    else if (rw > 1.4) { fullNote = t("fullFat", { p: Math.round(rw * 100) }); q -= 1.5; issues.push({ l: "warn", t: t("issFullFat", { n: fmtInt(f.tech.totalWords), m: fmtInt(Math.round(medWords)) }) }); }
    // 2. SDH
    const sdh = sdhOf(f);
    if (sdh.verdict === t("sdhYes")) { q -= 2; issues.push({ l: "bad", t: t("issSdh", { p: Math.round(sdh.pct * 100) }) }); }
    else if (sdh.verdict !== t("sdhClean")) { q -= 1; issues.push({ l: "warn", t: t("issSdhSome", { p: Math.round(sdh.pct * 100) }) }); }
    // 3. синхрон: группы уже выровнены сдвигом релиза; med — остаток после
    // выравнивания, mad — разброс. Сам сдвиг — информация, а не штраф.
    const sy = sync[f.id] || { med: 0, mad: 0, shift: 0 };
    let syncNote = t("syncOk");
    const shiftS = sy.shift ? (sy.shift / 1000).toFixed(1) : null;
    if (Math.abs(sy.med) > 2000) { syncNote = t("syncOff", { s: (sy.med / 1000).toFixed(1) }); q -= 3; issues.push({ l: "bad", t: t("issSyncOff", { s: (sy.med / 1000).toFixed(1) }) }); }
    else if (Math.abs(sy.med) > 800) { syncNote = t("syncShift", { s: (sy.med / 1000).toFixed(1) }); q -= 1.5; issues.push({ l: "warn", t: t("issSyncShift", { s: (sy.med / 1000).toFixed(1) }) }); }
    const madOut = sy.mad > 800 && sy.mad > 1.5 * madMin && sy.mad > madMin + 800;
    if (madOut) { q -= 1; issues.push({ l: "warn", t: t("issSyncMad", { s: (sy.mad / 1000).toFixed(1) }) }); }
    else if (sy.mad > 800) issues.push({ l: "warn", t: t("issSyncPack", { s: (sy.mad / 1000).toFixed(1) }) });
    if (shiftS) issues.push({ l: "warn", t: t("issShiftInfo", { s: shiftS }) });
    // хвост считаем от медианы в выровненном времени: виноват именно тот,
    // кто висит дольше остальных. Ранний конец — инфо без штрафа (слова уже в покрытии).
    const lateBy = (f.tech.lastEndMs + shOf(f.id)) - medEnd;
    if (lateBy > 600000) { q -= 2; issues.push({ l: "bad", t: t("issTail", { m: (Math.round(lateBy / 6000) / 10).toString() }) }); }
    else if (lateBy > 180000) { q -= 1; issues.push({ l: "warn", t: t("issTail", { m: (Math.round(lateBy / 6000) / 10).toString() }) }); }
    const earlyBy = medEnd - (f.tech.lastEndMs + shOf(f.id));
    if (earlyBy > 180000) issues.push({ l: "warn", t: t("issEarlyEnd", { m: (Math.round(earlyBy / 6000) / 10).toString() }) });
    // 4-5. мусор и естественность — честные прокси на 1000 (слов/реплик),
    // а не штуки: размер файла на норму не влияет.
    const g = garbageOf(f);
    if (g.latinPer1000 > 8) { q -= Math.min(2, g.latinPer1000 / 20); issues.push({ l: g.latinPer1000 > 20 ? "bad" : "warn", t: t("issLatin", { n: fmtInt(g.latin), p: Math.round(g.latinPct * 100), ex: g.latEx[0] ? g.latEx[0].t.slice(0, 60) : "" }) }); }
    if (g.untrPer1000 > 2) { q -= Math.min(2, g.untrPer1000 / 12); issues.push({ l: g.untrPer1000 > 10 ? "bad" : "warn", t: t("issUntr", { n: fmtInt(g.untr), ex: g.untrEx[0] ? g.untrEx[0].t.slice(0, 60) : "" }) }); }
    if (g.capsPct > 0.05) { q -= 1; issues.push({ l: "warn", t: t("issCaps", { n: fmtInt(g.caps) }) }); }
    if (g.unclosedPer1000 > 2) { q -= Math.min(1.5, g.unclosedPer1000 / 10); issues.push({ l: g.unclosedPer1000 > 8 ? "bad" : "warn", t: t("issUnclosed", { n: fmtInt(g.unclosed), ex: g.unEx[0] ? g.unEx[0].t.slice(0, 60) : "" }) }); }
    if (g.tagsPer1000 > 2) { q -= 0.5; issues.push({ l: "warn", t: t("issTags", { n: fmtInt(g.tags) }) }); }
    // смесь кириллицы и латиницы в одном слове (Cпэйсмэйкер) — опечатка
    if (g.mixedPer1000 > 2) { q -= 0.5; issues.push({ l: "warn", t: t("issMixed", { n: fmtInt(g.mixed), ex: g.mixedEx[0] ? g.mixedEx[0].t.slice(0, 60) : "" }) }); }
    // дословный повтор соседней реплики с налезом/паузой <0.4 с — глюк склейки
    // (обычный диалог с нормальными паузами не трогаем, см. dupMarks)
    const dup = dupMarks(f);
    if (dup.n > 0) { q -= Math.min(0.25, dup.n * 0.25); issues.push({ l: "warn", t: t("issDup", { n: fmtInt(dup.n), ex: dup.ex[0] ? dup.ex[0].t.slice(0, 60) : "" }) }); }
    // повторы речи («Тяни! Тяни!», «Да-да-да!») — голос персонажа: считаем для
    // показа в строке мусора, но не штрафуем (см. Инфо).
    const fm = formalOf(f);
    if (fm.per1000 >= 5) { q -= 2; issues.push({ l: "bad", t: t("issFormalBad", { n: fmtInt(fm.hits), ex: fm.ex.map((x) => x.hint).slice(0, 2).join("; ") }) }); }
    else if (fm.per1000 >= 2) { q -= 1; issues.push({ l: "warn", t: t("issFormalWarn", { n: fmtInt(fm.hits), ex: fm.ex.map((x) => x.hint).slice(0, 2).join("; ") }) }); }
    const avgW = f.cues.length ? f.tech.totalWords / f.cues.length : 0;
    if (avgW > 18) { q -= 1; issues.push({ l: "warn", t: t("issHeavy", { a: avgW.toFixed(1) }) }); }
    // числа и имена: потерял то, что есть у остальных, — минус
    const rnn = nn[f.id];
    if (rnn && rnn.numTotal >= 3 && rnn.numRate > 0.2) { const pen = Math.min(1.5, rnn.numRate * 3); q -= pen; issues.push({ l: rnn.numRate > 0.5 ? "bad" : "warn", t: t("issNumbers", { p: Math.round(rnn.numRate * 100), ex: rnn.numEx }) }); }
    if (rnn && rnn.nameTotal >= 3 && rnn.nameRate > 0.25) { const pen = Math.min(1.5, rnn.nameRate * 2); q -= pen; issues.push({ l: rnn.nameRate > 0.5 ? "bad" : "warn", t: t("issNames", { p: Math.round(rnn.nameRate * 100), ex: rnn.nameEx }) }); }
    // 6. точность (если есть оригинал; сдвиг релиза уже вычтен)
    const acc = accuracyOf(f, original, shOf(f.id));
    if (acc) {
      if (acc.extrShare > 0.15) { q -= Math.min(2, acc.extrShare * 10); issues.push({ l: "bad", t: t("issExtrBad", { p: Math.round(acc.extrShare * 100) }) }); }
      else if (acc.extrShare > 0.07) { q -= 1; issues.push({ l: "warn", t: t("issExtrWarn", { p: Math.round(acc.extrShare * 100) }) }); }
      acc.calques.slice(0, 2).forEach((c) => { q -= 0.7; issues.push({ l: "warn", t: t("issCalque", { label: c.label, m: c.m.slice(0, 80) }) }); });
    }
    // 7. автоперевод — машинный след. Штрафуем сильно, чтобы дословный не обгонял живого.
    const mt = mtOf(f, original, acc);
    if (mt.speaker > 0) { q -= mt.speaker >= 3 ? 2 : 1; issues.push({ l: mt.speaker >= 3 ? "bad" : "warn", t: t("issSpeaker", { n: fmtInt(mt.speaker), ex: mt.speakerEx.length ? t("issSpeakerEx", { ex: mt.speakerEx[0].t.slice(0, 60) }) : "" }) }); }
    if (mt.vyShare > 0.85) { q -= 1; issues.push({ l: "warn", t: t("issVy", { vy: fmtInt(mt.vy), ty: fmtInt(mt.ty) }) }); }
    mt.phraseHits.slice(0, 2).forEach((p) => { q -= 0.7; issues.push({ l: "warn", t: t("issPhrase", { hint: p.hint, ex: p.t.slice(0, 70) }) }); });
    if (mt.mirror) { q -= 1; issues.push({ l: "warn", t: t("issMirror") }); }
    if (mt.isMT) { q -= 1.5; issues.push({ l: "bad", t: t("issMt", { s: mt.score, v: mt.verdict }) }); }
    q = Math.max(0, Math.min(10, Math.round(q * 10) / 10));
    issues.forEach((is) => { is.k = keyOfIssue(is.t); });
    Q[f.id] = { q, issues, sdh, sync: sy, syncNote, garbage: g, formal: fm, acc, mt, fullNote, rw, cov, nn: rnn,
      notes: notesOf(f), tone: toneOf(f, fm), dup, noOrig: !original, lowConf: false, toneDiff: false, foreignDiv: false, craft: 0,
      diff: (lexDiff && lexDiff[f.id]) || { profN: 0, profEx: [], softN: 0, softEx: [], harshN: 0, harshEx: [], nameN: 0, nameEx: [], vyN: 0, vyEx: [], exclN: 0, exclEx: [] },
      diffSpots: lexSpots };
  }
  // второй проход по пулу: расхождение тона и чужих вкраплений видно только в сравнении.
  // Тон и чужой слой — только показ, на балл не влияют.
  const toneLabels = new Set(pool.map((f) => Q[f.id].tone.label));
  const latCounts = pool.map((f) => Q[f.id].garbage.latin);
  const latMax = Math.max.apply(null, latCounts.concat([0]));
  const latMin = Math.min.apply(null, latCounts.concat([0]));
  const foreignDiv = latMax >= 3 && latMax > 2 * latMin + 1;
  for (const f of pool) {
    Q[f.id].toneDiff = toneLabels.size > 1;
    Q[f.id].foreignDiv = foreignDiv;
    if (lowConfCap) {
      Q[f.id].q = Math.max(0, Math.min(9, Math.round(Q[f.id].q * 10) / 10));
      Q[f.id].lowConf = true;
    }
    // плюс за проверяемое мастерство — поверх колпака: разметку видно и без оригинала
    const cr = craftOf(f, Q[f.id].notes);
    if (cr > 0) {
      Q[f.id].craft = cr;
      Q[f.id].q = Math.round(Math.min(10, Q[f.id].q + cr) * 10) / 10;
    }
  }
  return Q;
}
