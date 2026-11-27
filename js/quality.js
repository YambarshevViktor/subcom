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
  };
  if (!cues.length) return t;
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  t.firstStartMs = sorted[0].startMs;
  t.lastEndMs = Math.max(...sorted.map((c) => c.endMs));
  t.durationMs = t.lastEndMs - t.firstStartMs;
  let cpsSum = 0;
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
    if (dur < MIN_DUR) t.tooShortCount++;
    if (dur > MAX_DUR) t.tooLongCount++;
    const p = sorted[i - 1];
    // верхние титры ({\an8}) поверх нижних реплик висят в разных рядах экрана —
    // это не визуальный нахлёст, так и задумано
    if (p && c.startMs < p.endMs - 1 && !!c.posTop === !!p.posTop) t.overlapCount++;
  });
  t.avgCps = cpsSum / sorted.length;
  t.avgLen = t.totalChars / sorted.length;
  return t;
}

/* ---------- сопоставление по времени ---------- */
function matchGroups(files, original) {
  const all = original ? files.concat([original]) : files;
  const ev = [];
  for (const f of all) for (const c of f.cues) {
    ev.push({ t: Math.min(c.startMs, c.endMs), k: "s", f: f.id, c });
    ev.push({ t: Math.max(c.startMs, c.endMs), k: "e", f: f.id, c });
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
      cur.endMs = Math.max(cur.endMs, Math.max(e.c.startMs, e.c.endMs));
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
      const s = Math.min(it.c.startMs, it.c.endMs), e = Math.max(it.c.startMs, it.c.endMs);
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

/* ---------- оценка 0–10 ---------- */
function scoreFile(f, coverage) {
  const t = f.tech, n = Math.max(1, t.cueCount);
  let s = 10;
  s -= (1 - coverage) * 6;                                   // пропуски — главное
  s -= Math.min(2.5, (t.highCpsCount / n) * 100 * 0.08);      // слишком быстрый текст
  s -= Math.min(1.5, (t.longLineCount / n) * 100 * 0.05);     // длинные строки
  s -= Math.min(1.5, (t.overlapCount / n) * 100 * 0.15);      // перекрытия
  s -= Math.min(1, (t.emptyCount / n) * 100 * 0.2);           // пустые
  return Math.max(0, Math.min(10, Math.round(s * 10) / 10));
}

/* ---------- покрытие относительно оригинала ---------- */
// доля реплик оригинала, у которых есть пересекающаяся по времени реплика перевода
function coverageVsOriginal(files, original) {
  const o = {};
  if (!original || !original.cues.length) {
    for (const f of files) o[f.id] = null;
    return o;
  }
  const oSorted = [...original.cues].sort((a, b) => Math.min(a.startMs, a.endMs) - Math.min(b.startMs, b.endMs));
  for (const f of files) {
    const fSorted = [...f.cues].sort((a, b) => Math.min(a.startMs, a.endMs) - Math.min(b.startMs, b.endMs));
    let p = 0, hit = 0;
    for (const oc of oSorted) {
      const s = Math.min(oc.startMs, oc.endMs) - EPS_MS, e = Math.max(oc.startMs, oc.endMs) + EPS_MS;
      while (p < fSorted.length && Math.max(fSorted[p].startMs, fSorted[p].endMs) < s) p++;
      for (let k = p; k < fSorted.length; k++) {
        const c = fSorted[k];
        if (Math.min(c.startMs, c.endMs) > e) break;
        if (Math.max(c.startMs, c.endMs) >= s) { hit++; break; }
      }
    }
    o[f.id] = hit / oSorted.length;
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
// Мусор транскрипта отдельными репликами: хм / эм / ээ / мм — живой переводчик их чистит
const MT_INTERJ_RE = /^\s*(хм+|эм+|эмм+|ээ+|е+|мм+|мхм|м-м+|а+|э+)\s*[.?!…,~\-_]*\s*$/i;
// Буквальные кальки с английского — почти не встречаются у живых, часто у машины
const MT_PHRASES = [
  { re: /это имеет смысл/i, hint: "«это имеет смысл» → калька it makes sense, живее «это логично / понятно»", hintEn: "“это имеет смысл” → calque of it makes sense, more alive “это логично / понятно”" },
  { re: /о мой бог/i, hint: "«о мой бог» → калька oh my god, обычно «боже мой / господи»", hintEn: "“о мой бог” → calque of oh my god, usually “боже мой / господи”" },
  { re: /в конце дня/i, hint: "«в конце дня» → калька at the end of the day, обычно «в итоге»", hintEn: "“в конце дня” → calque of at the end of the day, usually “в итоге”" },
  { re: /ты (же )?знаешь,/i, compl: /ты (же )?знаешь,\s*(кто|что|как|где|куда|откуда|почему|зачем|сколько|насколько|ли|како|че[йяё]|котор)/i, hint: "«ты знаешь, ...» → мусор you know, живой обычно выкидывает", hintEn: "“ты знаешь, ...” → filler you know, a human usually drops it" },
  { re: /я имею в виду/i, hint: "«я имею в виду» → частое I mean, проверьте — не через каждую реплику ли", hintEn: "“я имею в виду” → frequent I mean, check it is not in every other line" },
  { re: /сделай это/i, hint: "«сделай это» → калька do it, обычно «давай / сделай так»", hintEn: "“сделай это” → calque of do it, usually “давай / сделай так”" },
];
const MT_VY_RE = /\b(вы|вам|вас|вами|ваш|ваша|ваше|ваши|вашего|вашей|вашим|вашими)\b/gi;
const MT_TY_RE = /\b(ты|тебя|тебе|тобой|тобою|твой|твоя|твоё|твои|твоего|твоей|твоим)\b/gi;
function sdhOf(f) {
  let n = 0;
  const ex = [];
  for (const c of f.cues) {
    const t = String(c.text || "");
    const bracket = /\[.+?\]|♪|♫|♬/.test(t) || /^[^:\n]{1,30}:\s*\S/.test(t.replace(/\[.+?\]/g, ""));
    const snd = SDH_SOUND.test(t) && /[(\[].*[)\]]/.test(t);
    if (bracket || snd) { n++; if (ex.length < 2) ex.push({ t, c }); }
  }
  const pct = f.cues.length ? n / f.cues.length : 0;
  return { n, pct, ex, verdict: pct >= 0.08 ? t("sdhYes") : pct >= 0.03 ? t("sdhSome") : t("sdhClean") };
}
// Повтор внутри одной реплики — след расшифровки дубляжа/транскрипта:
// «Тяни! Тяни! Тяни!», «Лицо. Лицо. Лицо.» Живой переводчик так не пишет.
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
function garbageOf(f) {
  let latin = 0, caps = 0;
  const latEx = [], capsEx = [];
  let unclosed = 0;
  const unEx = [];
  let tags = 0;
  for (const c of f.cues) {
    const t = String(c.text || "");
    if (/[A-Za-z]{4,}/.test(t)) { latin++; if (latEx.length < 2) latEx.push({ t, c }); }
    const letters = (t.match(/[А-Яа-яЁёA-Za-z]/g) || []).length;
    const up = (t.match(/[А-ЯЁA-Z]/g) || []).length;
    // короткий крик/вывеска/титры капсом — норма (см. Инфо), мусор — только длинные капс-простыни
    const plainLen = t.replace(/\s+/g, " ").trim().length;
    if (letters >= 12 && up / letters > 0.7 && /[А-ЯЁA-Z]/.test(t) && plainLen > 60) { caps++; if (capsEx.length < 2) capsEx.push({ t, c }); }
    const q1 = (t.match(/«/g) || []).length, q2 = (t.match(/»/g) || []).length;
    const b1 = (t.match(/\(/g) || []).length, b2 = (t.match(/\)/g) || []).length;
    const dq = (t.match(/"/g) || []).length;
    if (q1 !== q2 || b1 !== b2 || dq % 2 === 1) { unclosed++; if (unEx.length < 2) unEx.push({ t, c }); }
    // разрешённое форматирование (<i>/<b>/<u>/<font>) — не мусор, остальное — да
    const noFmt = t.replace(/<\s*\/?\s*(b|i|u|font)[^>]*>/gi, "");
    if (/<[^>]+>/.test(noFmt) || /\\N/.test(t) || /\{[^}]*\\/.test(t)) tags++;
  }
  const rep = repeatOf(f);
  return { latin, latinPct: f.cues.length ? latin / f.cues.length : 0, latEx, caps, capsPct: f.cues.length ? caps / f.cues.length : 0, capsEx, unclosed, unEx, tags, rep };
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
    if (/\b(мой|моя|моё|мои|моего|моей|моим|моими)\b/i.test(t)) mine++;
    for (const p of MT_PHRASES) {
      if (!p.re.test(t) || phraseSeen.has(p.hint)) continue;
      // придаточное-дополнение («ты знаешь, кто я») — содержание, а не мусорный you know
      if (p.compl && p.compl.test(t)) continue;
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
  if (interj / n > 0.03) score += 1;
  else if (interj > 0) score += 0.5;
  if (vyShare > 0.85) score += 1;
  if (phraseHits.length) score += Math.min(2, phraseHits.length * 0.7);
  if (dots / n > 0.1 || ddash / n > 0.1) score += 0.5;
  if (mine / words * 1000 > 25) score += 0.5;
  if (mirror) score += 1;
  score = Math.round(score * 10) / 10;
  const verdict = score >= 3 ? t("mtHigh") : score >= 1.5 ? t("mtMid") : t("mtClean");
  return { score, verdict, isMT: score >= 3, speaker, speakerEx, interj, interjPct: interj / n, vy, ty, vyShare, dots, ddash, phraseHits, mirror };
}
// рассинхрон: медианное смещение стартов файла от медианы отрезка
function syncOf(pool, groups) {
  const offs = {};
  pool.forEach((f) => { offs[f.id] = []; });
  for (const g of groups) {
    if (g.items.length < 2) continue;
    const starts = g.items.map((it) => Math.min(it.c.startMs, it.c.endMs)).sort((a, b) => a - b);
    const med = starts[starts.length >> 1];
    for (const it of g.items) {
      if (offs[it.f]) offs[it.f].push(Math.min(it.c.startMs, it.c.endMs) - med);
    }
  }
  const out = {};
  for (const f of pool) {
    const a = offs[f.id] || [];
    const med = a.length ? MED(a) : 0;
    const mad = a.length ? MED(a.map((v) => Math.abs(v - med))) : 0;
    out[f.id] = { med, mad, n: a.length };
  }
  return out;
}
// длина перевода vs оригинала + кальки по словарю идиом
function accuracyOf(f, original) {
  if (!original || !original.cues.length) return null;
  const oSorted = [...original.cues].sort((a, b) => a.startMs - b.startMs);
  const fSorted = [...f.cues].sort((a, b) => Math.min(a.startMs, a.endMs) - Math.min(b.startMs, b.endMs));
  const ratios = [];
  const extr = [];
  const calques = [];
  let p = 0;
  for (const oc of oSorted) {
    const s = Math.min(oc.startMs, oc.endMs) - EPS_MS, e = Math.max(oc.startMs, oc.endMs) + EPS_MS;
    while (p < fSorted.length && Math.max(fSorted[p].startMs, fSorted[p].endMs) < s) p++;
    const mine = [];
    for (let k = p; k < fSorted.length; k++) {
      const c = fSorted[k];
      if (Math.min(c.startMs, c.endMs) > e) break;
      if (Math.max(c.startMs, c.endMs) >= s) mine.push(c);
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
  [/^(Непереведённые|Капс:|Оборванные|Остатки тегов|Untranslated|Caps:|Unclosed|Leftover tags)/, "trash"],
  [/^(Машинный стиль|Канцелярит:|Тяжёлые реплики|Machine-like style|Officialese:|Heavy lines)/, "nat"],
  [/^(Повторы|Repeats)/, "trash"],
  [/^(Хвост|Tail)/, "sync"],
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
const SLANG_RE = /(^|[^а-яёa-z])(блин|фиг|фигня|черт|чёрт|хрен|капец|пипец|нифига|фига|обалдеть|офигеть|прикольно|круто|клёво|чувак|братан|дружище|точняк|погодь|обожди|эвон|эва|эге|ишь|авось|небось|дескать|короче|ё-моё|ёлки|да ну|ну да|ух ты|вот так|вот-вот|так-то|м-да|вот это да)($|[^а-яёa-z])/i;
// доля реплик с намеренным сленгом (0..1)
function colorOf(f) {
  let n = 0;
  for (const c of f.cues) {
    if (SLANG_RE.test(c.text.replace(/\s+/g, " ").trim())) n++;
  }
  return f.cues.length ? n / f.cues.length : 0;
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
    p += -(q.mt.speaker * 0.3 + q.mt.interj * 0.3 + q.mt.phraseHits.length * 0.2);
    p += -(q.acc ? q.acc.extrShare * 2 : 0);
  }
  return Math.round(p * 100) / 100;
}
function qualityOf(pool, groups, original) {
  const sync = syncOf(pool, groups);
  const medCues = MED(pool.map((f) => f.cues.length)) || 1;
  const medWords = MED(pool.map((f) => f.tech.totalWords)) || 1;
  const minEnd = Math.min(...pool.map((f) => f.tech.lastEndMs));
  const Q = {};
  for (const f of pool) {
    const issues = [];
    let q = 10;
    // 1. полнота
    const rc = f.cues.length / medCues, rw = f.tech.totalWords / medWords;
    let fullNote = t("fullOk");
    if (rc < 0.75 || rw < 0.7) { fullNote = t("fullCut", { p: Math.round(rc * 100) }); q -= 2; issues.push({ l: "bad", t: t("issFullCut", { n: f.cues.length, m: Math.round(medCues) }) }); }
    else if (rc > 1.3 || rw > 1.4) { fullNote = t("fullFat", { p: Math.round(rc * 100) }); q -= 1.5; issues.push({ l: "warn", t: t("issFullFat", { n: f.cues.length, m: Math.round(medCues) }) }); }
    // 2. SDH
    const sdh = sdhOf(f);
    if (sdh.verdict === t("sdhYes")) { q -= 2; issues.push({ l: "bad", t: t("issSdh", { p: Math.round(sdh.pct * 100) }) }); }
    else if (sdh.verdict !== t("sdhClean")) { q -= 1; issues.push({ l: "warn", t: t("issSdhSome", { p: Math.round(sdh.pct * 100) }) }); }
    // 3. синхрон
    const sy = sync[f.id] || { med: 0, mad: 0 };
    let syncNote = t("syncOk");
    if (Math.abs(sy.med) > 2000) { syncNote = t("syncOff", { s: (sy.med / 1000).toFixed(1) }); q -= 3; issues.push({ l: "bad", t: t("issSyncOff", { s: (sy.med / 1000).toFixed(1) }) }); }
    else if (Math.abs(sy.med) > 800) { syncNote = t("syncShift", { s: (sy.med / 1000).toFixed(1) }); q -= 1.5; issues.push({ l: "warn", t: t("issSyncShift", { s: (sy.med / 1000).toFixed(1) }) }); }
    if (sy.mad > 800) { q -= 1; issues.push({ l: "warn", t: t("issSyncMad", { s: (sy.mad / 1000).toFixed(1) }) }); }
    // хвост: файл заканчивается заметно позже остальных — лишний хвост/уплывший синхрон.
    // Симметрию медианного сдвига (при 2 файлах оба «уехали» одинаково) это разрывает:
    // виноват именно тот, кто висит дольше.
    const lateBy = f.tech.lastEndMs - minEnd;
    if (lateBy > 600000) { q -= 2; issues.push({ l: "bad", t: t("issTail", { m: (Math.round(lateBy / 6000) / 10).toString() }) }); }
    else if (lateBy > 180000) { q -= 1; issues.push({ l: "warn", t: t("issTail", { m: (Math.round(lateBy / 6000) / 10).toString() }) }); }
    // 4-5. мусор и естественность
    const g = garbageOf(f);
    if (g.latinPct > 0.03) { q -= Math.min(2, g.latinPct * 40); issues.push({ l: g.latinPct > 0.08 ? "bad" : "warn", t: t("issLatin", { n: g.latin, p: Math.round(g.latinPct * 100), ex: g.latEx[0] ? g.latEx[0].t.slice(0, 60) : "" }) }); }
    if (g.capsPct > 0.05) { q -= 1; issues.push({ l: "warn", t: t("issCaps", { n: g.caps }) }); }
    if (g.unclosed) { q -= Math.min(1.5, (g.unclosed / Math.max(1, f.cues.length)) * 50); issues.push({ l: "warn", t: t("issUnclosed", { n: g.unclosed }) }); }
    if (g.tags) { q -= 0.5; issues.push({ l: "warn", t: t("issTags", { n: g.tags }) }); }
    // повторы дубляжа: «Тяни! Тяни! Тяни!» — живой перевод так не пишет
    const rp = g.rep || { n: 0, pct: 0, ex: [] };
    if (rp.pct > 0.03) { q -= 2; issues.push({ l: "bad", t: t("issRepeat", { n: rp.n, p: Math.round(rp.pct * 100), ex: rp.ex.length ? rp.ex[0].t.slice(0, 60) : "" }) }); }
    else if (rp.pct > 0.01 || rp.n >= 3) { q -= 1; issues.push({ l: "warn", t: t("issRepeat", { n: rp.n, p: Math.round(rp.pct * 100), ex: rp.ex.length ? rp.ex[0].t.slice(0, 60) : "" }) }); }
    const fm = formalOf(f);
    if (fm.per1000 >= 5) { q -= 2; issues.push({ l: "bad", t: t("issFormalBad", { n: fm.hits, ex: fm.ex.map((x) => x.hint).slice(0, 2).join("; ") }) }); }
    else if (fm.per1000 >= 2) { q -= 1; issues.push({ l: "warn", t: t("issFormalWarn", { n: fm.hits, ex: fm.ex.map((x) => x.hint).slice(0, 2).join("; ") }) }); }
    const avgW = f.cues.length ? f.tech.totalWords / f.cues.length : 0;
    if (avgW > 18) { q -= 1; issues.push({ l: "warn", t: t("issHeavy", { a: avgW.toFixed(1) }) }); }
    // 6. точность (если есть оригинал)
    const acc = accuracyOf(f, original);
    if (acc) {
      if (acc.extrShare > 0.15) { q -= Math.min(2, acc.extrShare * 10); issues.push({ l: "bad", t: t("issExtrBad", { p: Math.round(acc.extrShare * 100) }) }); }
      else if (acc.extrShare > 0.07) { q -= 1; issues.push({ l: "warn", t: t("issExtrWarn", { p: Math.round(acc.extrShare * 100) }) }); }
      acc.calques.slice(0, 2).forEach((c) => { q -= 0.7; issues.push({ l: "warn", t: t("issCalque", { label: c.label, m: c.m.slice(0, 80) }) }); });
    }
    // 7. автоперевод — машинный след. Штрафуем сильно, чтобы дословный не обгонял живого.
    const mt = mtOf(f, original, acc);
    if (mt.speaker > 0) { q -= mt.speaker >= 3 ? 2 : 1; issues.push({ l: mt.speaker >= 3 ? "bad" : "warn", t: t("issSpeaker", { n: mt.speaker, ex: mt.speakerEx.length ? t("issSpeakerEx", { ex: mt.speakerEx[0].t.slice(0, 60) }) : "" }) }); }
    if (mt.interj / Math.max(1, f.cues.length) > 0.03) { q -= 1; issues.push({ l: "warn", t: t("issInterjMany", { n: mt.interj }) }); }
    else if (mt.interj > 0) { q -= 0.5; issues.push({ l: "warn", t: t("issInterjFew", { n: mt.interj }) }); }
    if (mt.vyShare > 0.85) { q -= 1; issues.push({ l: "warn", t: t("issVy", { vy: mt.vy, ty: mt.ty }) }); }
    mt.phraseHits.slice(0, 2).forEach((p) => { q -= 0.7; issues.push({ l: "warn", t: t("issPhrase", { hint: p.hint, ex: p.t.slice(0, 70) }) }); });
    if (mt.mirror) { q -= 1; issues.push({ l: "warn", t: t("issMirror") }); }
    if (mt.isMT) { q -= 1.5; issues.push({ l: "bad", t: t("issMt", { s: mt.score, v: mt.verdict }) }); }
    q = Math.max(0, Math.min(10, Math.round(q * 10) / 10));
    issues.forEach((is) => { is.k = keyOfIssue(is.t); });
    Q[f.id] = { q, issues, sdh, sync: sy, syncNote, garbage: g, formal: fm, acc, mt, fullNote, rc, rw };
  }
  return Q;
}
