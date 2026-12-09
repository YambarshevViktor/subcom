/* SubCompare · report: timeline rendering + runCompare + article */
"use strict";
// Вид панели отрезка при двух дорожках: false — колонки рядом, true — строки друг под другом.
let TL_ROWS2 = false;
/* ---------- таймлайн раздела 5 ---------- */
function fmtClock(ms) {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  const p = (n) => String(n).padStart(2, "0");
  return h > 0 ? h + ":" + p(m) + ":" + p(s % 60) : m + ":" + p(s % 60);
}
/* Сдвиг релиза для показа: файл в сравнении стоит уже выровненным,
   подпись — на сколько секунд (знак как везде: t + shift). */
function fmtShift(ms) {
  const s = (Number(ms) || 0) / 1000;
  if (!s) return "0" + (S.lang === "en" ? " s" : " с");
  return (s > 0 ? "+" : "") + s.toFixed(1) + (S.lang === "en" ? " s" : " с");
}
function shiftListHtml(rows, shifts) {
  const parts = [];
  for (const r of rows) {
    const sh = (shifts && shifts[r.f.id]) || 0;
    if (sh) parts.push("«" + r.f.fileName + "» " + fmtShift(sh));
  }
  return parts.join("; ");
}
function groupAt(groups, mid) {
  let lo = 0, hi = groups.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1, g = groups[m];
    if (mid < g.startMs) hi = m - 1;
    else if (mid > g.endMs) lo = m + 1;
    else return g;
  }
  return null;
}
// сила расхождения переводов в группе: 0 — совпадают, 1 — полностью разные / пропуски
function divergenceOf(group, rows) {
  const norm2 = (t) => String(t || "").toLowerCase().replace(/ё/g, "е")
    .replace(/[.,!?;:«»"“”‘’'()—–-]/g, "").replace(/\s+/g, " ").trim();
  const texts = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) texts[i] = norm2(textOf(group, rows[i].f.id));
  const full = [];
  for (let i = 0; i < texts.length; i++) if (texts[i]) full.push(texts[i]);
  if (!full.length) return 0;                    // все пропустили — расхождения нет
  if (full.length < texts.length) return 1;      // кто-то пропустил, остальные нет
  if (new Set(full).size === 1) return 0;
  const sets = full.map((t) => new Set(t.split(" ").filter(Boolean)));
  let sum = 0, n = 0;
  for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) {
    const a = sets[i], b = sets[j];
    let inter = 0;
    a.forEach((w) => { if (b.has(w)) inter++; });
    const uni = a.size + b.size - inter;
    sum += uni ? 1 - inter / uni : 0;
    n++;
  }
  return n ? sum / n : 0;
}
/* --- решающие отрезки победителя: где он сильнее всего оторвался ---
   Считаем в тех же терминах, что и общий балл: покрытие (пропуски у
   конкурентов), грязь текста и синхрон. Зелёным красим только строку
   победителя и только топ отрезков по вкладу. */
const _flagCache = new WeakMap();
function cueFlags(c) {
  let f = _flagCache.get(c);
  if (f) return f;
  const t = String(c.text || "");
  const tt = t.trim();
  // пометы редактора — не грязь: единый определитель из qualityOf,
  // чтобы полоска и смысл считали одинаково
  const isNote = (typeof isNoteCue === "function") && isNoteCue(t);
  const strip = t.replace(/\[.+?\]/g, "");
  const sdh = (!isNote) && (/\[.+?\]/.test(t) ||
    (SDH_SOUND.test(t) && /[(\[].*[)\]]/.test(t))) ? 1 : 0;
  const latin = (!isNote) && /[A-Za-z]{4,}/.test(t) ? 1 : 0;
  const letters = (t.match(/[А-Яа-яЁёA-Za-z]/g) || []).length;
  const up = (t.match(/[А-ЯЁA-Z]/g) || []).length;
  const caps = (letters >= 12 && up / Math.max(1, letters) > 0.7) ? 1 : 0;
  const q1 = (t.match(/«/g) || []).length, q2 = (t.match(/»/g) || []).length;
  const b1 = (t.match(/\(/g) || []).length, b2 = (t.match(/\)/g) || []).length;
  const dq = (t.match(/"/g) || []).length;
  const unclosed = (q1 !== q2 || b1 !== b2 || dq % 2 === 1) ? 1 : 0;
  const tags = (/<[^>]+>/.test(t) || /\\N/.test(t) || /\{[^}]*\\/.test(t)) ? 1 : 0;
  let formal = 0;
  for (const m of FORMAL_RES) { if (m.re.test(t)) { formal = 1; break; } }
  const first = (t.split("\n")[0] || "").trim();
  const speaker = MT_SPEAKER_RE.test(first) ? 1 : 0;
  const interj = MT_INTERJ_RE.test(tt) ? 1 : 0;
  let phrase = 0;
  for (const p of MT_PHRASES) { if (p.re.test(t)) { phrase = 1; break; } }
  const cps = cpsOf(c) > MAX_CPS ? 1 : 0;
  const long = String(c.text || "").split("\n").some((l) => l.trim().length > MAX_LINE) ? 1 : 0;
  const rep = (typeof isRepeatCue === "function" && isRepeatCue(c.text)) ? 1 : 0;
  f = { sdh, latin, caps, unclosed, tags, formal, speaker, interj, phrase, cps, long, rep };
  _flagCache.set(c, f);
  return f;
}
const FLAG_LABEL_RU = {
  sdh: "SDH/спикеры", latin: "латиница", caps: "капс", unclosed: "битые кавычки",
  tags: "остатки тегов", formal: "канцелярит", speaker: "«мужчина:/женщина:»",
  interj: "междометия «хм»", phrase: "дословные кальки", cps: "слишком быстрый CPS", long: "длинные строки",
  rep: "повторы «Тяни! Тяни!»",
};
const FLAG_LABEL_EN = {
  sdh: "SDH/speakers", latin: "latin", caps: "caps", unclosed: "broken quotes",
  tags: "leftover tags", formal: "officialese", speaker: "“man:/woman:”",
  interj: "“hmm” fillers", phrase: "word-for-word calques", cps: "too fast CPS", long: "long lines",
  rep: "repeats",
};
function cueIssueScore(c) {
  const f = cueFlags(c);
  return f.sdh + f.latin + f.caps + f.unclosed + f.tags + f.formal +
    f.speaker * 2 + f.interj + f.phrase * 0.7 + (f.rep || 0) * 1.5 + f.cps + f.long * 0.5;
}
function decisiveOf(groups, rows) {
  const out = new Map();
  if (!rows.length || !groups.length) return out;
  const winId = rows[0].f.id;
  const scored = [];
  for (const g of groups) {
    const wItems = [];
    for (const it of g.items) if (it.f === winId) wItems.push(it);
    if (!wItems.length) continue;
    let wEmpty = true;
    for (const it of wItems) if (String(it.c.text || "").trim()) { wEmpty = false; break; }
    if (wEmpty) continue;
    // отрезок из одних повторов у победителя — не заслуга: остальные правильно его пропустили
    if (typeof isRepeatCue === "function" && wItems.every((it) => isRepeatCue(it.c.text))) continue;
    let s = 0;
    const reasons = [];
    const missing = [];
    for (let i = 1; i < rows.length; i++) {
      if (!textOf(g, rows[i].f.id).trim()) missing.push(rows[i].f.fileName);
    }
    if (missing.length) {
      s += 3;
      reasons.push(missing.length === 1 ? t("decMissing1", { m: missing[0] }) : t("decMissingN", { n: missing.length }));
    }
    let wScore = 0;
    for (const it of wItems) wScore = Math.max(wScore, cueIssueScore(it.c));
    const wF = {};
    for (const it of wItems) {
      const fl = cueFlags(it.c);
      for (const k in fl) if (fl[k]) wF[k] = 1;
    }
    let qAdv = 0;
    const dirtyLabels = new Set();
    for (let i = 1; i < rows.length; i++) {
      const cItems = [];
      for (const it of g.items) if (it.f === rows[i].f.id) cItems.push(it);
      if (!cItems.length) continue;
      let cScore = 0;
      for (const it of cItems) cScore = Math.max(cScore, cueIssueScore(it.c));
      if (cScore > wScore) {
        qAdv += cScore - wScore;
        for (const it of cItems) {
          const fl = cueFlags(it.c);
          for (const k in fl) if (fl[k] && !wF[k] && flagLabel(k)) dirtyLabels.add(flagLabel(k));
        }
      }
    }
    if (qAdv > 0) {
      s += Math.min(4, qAdv);
      reasons.push(t("decCleaner") + (dirtyLabels.size ? t("decCleanerWhy", { list: Array.from(dirtyLabels).slice(0, 3).join(", ") }) : ""));
    }
    const starts = g.items.map((it) => Math.min(it.c.startMs, it.c.endMs)).sort((a, b) => a - b);
    const med = starts[starts.length >> 1];
    let wDist = Infinity;
    for (const it of wItems) wDist = Math.min(wDist, Math.abs(Math.min(it.c.startMs, it.c.endMs) - med));
    let cSum = 0, cN = 0;
    for (const it of g.items) {
      if (it.f === winId) continue;
      cSum += Math.abs(Math.min(it.c.startMs, it.c.endMs) - med);
      cN++;
    }
    if (cN && wDist < 400 && cSum / cN > 900) {
      s += 2;
      reasons.push(t("decSync"));
    }
    if (s > 0) scored.push({ g, s, reasons });
  }
  scored.sort((a, b) => b.s - a.s);
  const take = Math.max(5, Math.min(80, Math.ceil(scored.length * 0.25)));
  for (let i = 0; i < scored.length && i < take; i++) {
    if (scored[i].s < 1) break;
    out.set(scored[i].g.id, scored[i]);
  }
  return out;
}
function timelineHtml(groups, rows, shifts) {
  const shOf = (fid) => (shifts && shifts[fid]) || 0;
  const lanes = (S.original ? [{ f: S.original, name: t("laneOrig") }] : [])
    .concat(rows.map((r) => ({ f: r.f, name: r.f.fileName, win: rows[0] && r.f.id === rows[0].f.id, shift: shOf(r.f.id) })));
  let t0 = Infinity, t1 = -Infinity;
  for (const l of lanes) for (const c of l.f.cues) {
    // Полоса — в общем (выровненном) времени: блоки одного диалога стоят друг под другом.
    const sh = shOf(l.f.id);
    t0 = Math.min(t0, Math.min(c.startMs, c.endMs) + sh);
    t1 = Math.max(t1, Math.max(c.startMs, c.endMs) + sh);
  }
  if (!isFinite(t0)) t0 = 0;
  if (!isFinite(t1) || t1 <= t0) t1 = t0 + 1000;
  const span = t1 - t0;
  // одна сплошная полоса на весь фильм: линейка только с краями, как в референсе.
  // Сами блоки рисуем на одном canvas (без тысяч div — иначе тормозит),
  // клик/наведение — по координате, выбор виден рамкой .tl-sel.
  let h = '<div class="tl-bandwrap"><div class="tl-band">';
  h += '<div class="tl-ruler"><span class="tl-edge" style="left:4px">' + fmtClock(t0) + '</span>' +
    '<span class="tl-edge" style="right:4px">' + fmtClock(t1) + "</span></div>";
  h += '<div class="tl-rows" data-t0="' + Math.round(t0) + '" data-span="' + Math.round(span) + '"' +
    ' tabindex="0" role="slider" aria-label="' + esc(t("tlAria")) + '" aria-valuemin="1" aria-valuemax="' + groups.length + '" aria-valuenow="0">';
  h += '<canvas class="tl-canvas" aria-hidden="true"></canvas>';
  h += '<div class="tl-cross" hidden></div><div class="tl-sel" hidden></div>';
  lanes.forEach((l) => {
    h += '<div class="tl-row"><span class="tl-rowtag' + (l.win ? " win" : "") + '">' + esc(l.name) +
      (l.shift ? ' <span class="tiny mono">(' + esc(fmtShift(l.shift)) + ")</span>" : "") + "</span></div>";
  });
  h += "</div></div></div>";
  return h;
}
/* Отрисовка полосы на canvas: один проход, без тысяч DOM-узлов.
   Зелёным — только строка победителя и только решающие отрезки.
   Красным — отрезки, где формулировки разошлись (ряд «Отличия» в разделе 5),
   на всех строках: их видно сразу, детали — кликом в панель ниже. */
function paintTimeline(rowsEl, groups, rows, divMap, decMap, shifts, redMap) {
  const canvas = rowsEl ? rowsEl.querySelector(".tl-canvas") : null;
  if (!canvas || !groups.length || !rows.length) return;
  const ROW_H = 46;
  const shOf = (fid) => (shifts && shifts[fid]) || 0;
  const lanes = (S.original ? [S.original] : []).concat(rows.map((r) => r.f));
  const winId = rows[0] && rows[0].f.id;
  const t0 = +rowsEl.dataset.t0, span = +rowsEl.dataset.span;
  const W = rowsEl.clientWidth;
  const H = lanes.length * ROW_H;
  if (!W || !H || !span) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(W * dpr));
  canvas.height = Math.max(1, Math.round(H * dpr));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  let base = "#888", green = "#65c995", redC = "#e0b26a", grid = "#333";
  try {
    const cs = getComputedStyle(document.documentElement);
    base = (cs.getPropertyValue("--text2") || base).trim() || base;
    green = (cs.getPropertyValue("--success") || green).trim() || green;
    redC = (cs.getPropertyValue("--warn") || redC).trim() || redC;
    grid = (cs.getPropertyValue("--border") || grid).trim() || grid;
  } catch (e) {}
  for (let li = 0; li < lanes.length; li++) {
    const f = lanes[li];
    const isWin = f.id === winId;
    const sh = shOf(f.id);
    const cues = [...f.cues].sort((a, b) => a.startMs - b.startMs);
    for (const c of cues) {
      const s = Math.min(c.startMs, c.endMs) + sh, e = Math.max(c.startMs, c.endMs) + sh;
      const mid = (s + e) / 2;
      const g = groupAt(groups, mid);
      let op = 0.5;
      if (g) {
        const dv = divMap.get(g.id);
        op = 0.15 + 0.85 * (dv === undefined ? 0.5 : dv);
      }
      const dec = isWin && g && decMap.has(g.id);
      const rs = g && redMap ? redMap.get(g.id) : null;
      const red = rs ? rs.has(f.id) : false;
      const x = ((s - t0) / span) * W;
      const w = Math.max(((Math.max(e - s, 1)) / span) * W, 2);
      ctx.globalAlpha = red ? 0.88 : dec ? 0.92 : op;
      ctx.fillStyle = red ? redC : dec ? green : base;
      ctx.fillRect(x, li * ROW_H, w, ROW_H);
    }
  }
  ctx.globalAlpha = 0.6;
  ctx.fillStyle = grid;
  for (let li = 1; li < lanes.length; li++) ctx.fillRect(0, li * ROW_H - 0.5, W, 1);
  ctx.globalAlpha = 1;
}
/* --- подсветка слов-триггеров в панели отрезка (раздел 6) ---
   Зелёным (hl-dec) — признаки, за которые отрезок стал решающим: грязь,
   которой у верхней строки нет (латиница, капс, битые кавычки, теги,
   канцелярит, спикеры, кальки, SDH-скобки, повторы). Структурное
   (CPS/длина) словами не подсвечиваем — причина видна в бейдже выше.
   Оранжевым (hl-red) — разошедшиеся формулировки: мат, имя, «вы»/«ты». */
function _escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function _freshGlobal(re) {
  const fl = (re.flags || '').indexOf('g') >= 0 ? re.flags : ((re.flags || '') + 'g');
  return new RegExp(re.source, fl);
}
// диапазоны ядра при WB-границах вида (^|[^...])(ядро): ведущий символ не красим
function _wbRanges(t, re) {
  const out = [];
  let m;
  const g = _freshGlobal(re);
  g.lastIndex = 0;
  while ((m = g.exec(t))) {
    if (!m[0]) { g.lastIndex++; continue; }
    let start = m.index, core = m[0];
    if (m.length >= 3 && m[1] !== undefined && m[2] !== undefined) {
      start += (m[1] || '').length;
      core = m[2];
    }
    const end = start + core.length;
    if (end > start) out.push({ s: start, e: end });
    if (m[0].length === 0) g.lastIndex++;
  }
  return out;
}
function _plainRanges(t, re) {
  const out = [];
  let m;
  const g = _freshGlobal(re);
  g.lastIndex = 0;
  while ((m = g.exec(t))) {
    if (!m[0]) { g.lastIndex++; continue; }
    out.push({ s: m.index, e: m.index + m[0].length });
    if (m[0].length === 0) g.lastIndex++;
  }
  return out;
}
function _sdhRanges(t) {
  try {
    if (typeof isNoteCue === 'function' && isNoteCue(t)) return [];
    const s = String(t || '');
    const out = [];
    const re = /\[[^\]]*?\]|\([^()]*?\)/g;
    let m;
    while ((m = re.exec(s))) {
      const frag = m[0];
      if (!frag) continue;
      if (frag[0] === '[') out.push({ s: m.index, e: m.index + frag.length });
      else if (typeof SDH_SOUND !== 'undefined' && SDH_SOUND.test(frag)) out.push({ s: m.index, e: m.index + frag.length });
    }
    return out;
  } catch (e) { return []; }
}
function _repRanges(t) {
  try {
    if (typeof normW !== 'function' || typeof isRepeatCue !== 'function' || !isRepeatCue(t)) return [];
    const words = normW(t).split(' ').filter((w) => w && w.length >= 2);
    if (words.length < 3) return [];
    const cnt = {};
    for (const w of words) cnt[w] = (cnt[w] || 0) + 1;
    let top = '', n = 0;
    for (const k in cnt) if (cnt[k] > n) { n = cnt[k]; top = k; }
    if (n < 3 || n / words.length < 0.5 || !top) return [];
    return _plainRanges(String(t || ''), new RegExp(_escRe(top), 'gi'));
  } catch (e) { return []; }
}
function _tokenRanges(t, token) {
  try {
    const tok = String(token || '');
    if (!tok) return [];
    const re = new RegExp('(^|[^A-Za-zА-Яа-яЁё-])(' + _escRe(tok) + ')(?![A-Za-zА-Яа-яЁё])', 'g');
    return _wbRanges(String(t || ''), re);
  } catch (e) { return []; }
}
// диапазоны одного флага грязи (класс hl-dec); cps/long — структурные, слов нет
function _flagRanges(t, k) {
  try {
    const s = String(t || '');
    if (!s) return [];
    switch (k) {
      case 'sdh': return _sdhRanges(s);
      case 'latin':
        if (typeof isNoteCue === 'function' && isNoteCue(s)) return [];
        return _plainRanges(s, /[A-Za-z]{4,}/g);
      case 'caps': return _plainRanges(s, /[А-ЯЁA-Z]{2,}/g);
      case 'unclosed': return _plainRanges(s, /[«»"“”‘’()]/g);
      case 'tags': return _plainRanges(s, /<[^>]+>|\\N|\{[^}]*\\/g);
      case 'formal': {
        let out = [];
        if (typeof FORMAL_RES !== 'undefined') for (const m of FORMAL_RES) out = out.concat(_plainRanges(s, m.re));
        return out;
      }
      case 'speaker':
        if (typeof MT_SPEAKER_RE === 'undefined') return [];
        { const m = s.match(MT_SPEAKER_RE); return m ? [{ s: m.index, e: m.index + m[0].length }] : []; }
      case 'phrase': {
        let out = [];
        if (typeof MT_PHRASES !== 'undefined') for (const p of MT_PHRASES) out = out.concat(_plainRanges(s, p.re));
        return out;
      }
      case 'interj': {
        const m = s.match(/^\s*\S[\s\S]*?\S\s*$|^\s*\S\s*$/);
        return m && m[0] ? [{ s: s.indexOf(m[0].trim()), e: s.indexOf(m[0].trim()) + m[0].trim().length }] : [];
      }
      case 'rep': return _repRanges(s);
      default: return [];
    }
  } catch (e) { return []; }
}
function _hlRangesForCue(raw, fid, isWin, wScore, wF, redsHere, nameTokens) {
  const ranges = [];
  try {
    if (!isWin && typeof cueIssueScore === 'function' && typeof cueFlags === 'function') {
      // зелёная причина: конкурент грязнее верхней строки — красим его грязь
      const probe = { text: raw };
      let cScore = 0;
      try { cScore = cueIssueScore(probe); } catch (e) { cScore = 0; }
      if (cScore > wScore) {
        let fl = null;
        try { fl = cueFlags(probe); } catch (e) { fl = null; }
        if (fl) for (const k in fl) {
          if (fl[k] && !wF[k] && k !== 'cps' && k !== 'long') {
            for (const r of _flagRanges(raw, k)) ranges.push({ s: r.s, e: r.e, cls: 'hl-dec' });
          }
        }
      }
    }
  } catch (e) {}
  try {
    if (redsHere && redsHere.length) {
      for (const r of redsHere) {
        if (r.kind === 'prof' && typeof PROFANITY_RE !== 'undefined') {
          for (const m of _wbRanges(String(raw || ''), PROFANITY_RE)) ranges.push({ s: m.s, e: m.e, cls: 'hl-red' });
        } else if (r.kind === 'vy' && typeof MT_VY_RE !== 'undefined' && typeof MT_TY_RE !== 'undefined') {
          for (const m of _wbRanges(String(raw || ''), MT_VY_RE)) ranges.push({ s: m.s, e: m.e, cls: 'hl-red' });
          for (const m of _wbRanges(String(raw || ''), MT_TY_RE)) ranges.push({ s: m.s, e: m.e, cls: 'hl-red' });
        } else if (r.kind === 'name' && nameTokens && nameTokens.length) {
          for (const tok of nameTokens) for (const m of _tokenRanges(raw, tok)) ranges.push({ s: m.s, e: m.e, cls: 'hl-red' });
        }
      }
    }
  } catch (e) {}
  return ranges;
}
function _renderHl(raw, ranges) {
  const s = String(raw == null ? '' : raw);
  if (!ranges || !ranges.length) return esc(s).replace(/\n/g, '<br>');
  const rs = [];
  for (const r of ranges) {
    if (!r || !(r.e > r.s)) continue;
    rs.push({ s: Math.max(0, r.s), e: Math.min(s.length, r.e), cls: r.cls === 'hl-red' ? 'hl-red' : 'hl-dec' });
  }
  if (!rs.length) return esc(s).replace(/\n/g, '<br>');
  // красное важнее зелёного при наложении
  rs.sort((a, b) => (a.s - b.s) || (b.e - a.e) || (a.cls === b.cls ? 0 : (a.cls === 'hl-red' ? -1 : 1)));
  const filt = [];
  let last = 0;
  for (const r of rs) {
    if (r.e <= last) continue;
    filt.push({ s: Math.max(r.s, last), e: r.e, cls: r.cls });
    last = r.e;
  }
  let out = '', pos = 0;
  for (const r of filt) {
    out += esc(s.slice(pos, r.s));
    out += '<mark class="' + r.cls + '">' + esc(s.slice(r.s, r.e)) + '</mark>';
    pos = r.e;
  }
  out += esc(s.slice(pos));
  return out.replace(/\n/g, '<br>');
}
// имена-варианты в этом отрезке: какие токены красить у каждого файла
function _nameHlMap(g, rows) {
  const hl = new Map();
  try {
    if (typeof splitNames !== 'function' || typeof similarName !== 'function' || typeof sameStem !== 'function') return hl;
    const present = rows.map((r) => r.f).filter((f) => g.items.some((it) => it.f === f.id && String(it.c.text || '').trim()));
    const toks = {};
    for (const f of present) {
      const txt = g.items.filter((it) => it.f === f.id).map((it) => it.c.text).join('\n');
      const sp = splitNames(txt);
      toks[f.id] = (sp.mid || []).concat(sp.init || []);
    }
    for (let i = 0; i < present.length; i++) for (let j = i + 1; j < present.length; j++) {
      const fa = present[i], fb = present[j];
      for (const a of (toks[fa.id] || [])) for (const b of (toks[fb.id] || [])) {
        let hit = false;
        try { hit = similarName(a, b) && !sameStem(a, b); } catch (e) { hit = false; }
        if (hit) {
          if (!hl.has(fa.id)) hl.set(fa.id, []);
          if (hl.get(fa.id).indexOf(a) < 0) hl.get(fa.id).push(a);
          if (!hl.has(fb.id)) hl.set(fb.id, []);
          if (hl.get(fb.id).indexOf(b) < 0) hl.get(fb.id).push(b);
        }
      }
    }
  } catch (e) {}
  return hl;
}
function tlDetailHtml(g, rows, shifts, dec, reds) {
  // Внутри общего отрезка у каждого файла показываем его собственные
  // № и тайминги как в Subtitle Edit — так удобно сверять с открытым файлом.
  // Общий отрезок нужен, т.к. нарезка у файлов разная и № 1-в-1 не сходятся.
  // Сдвиг релиза уже учтён при нарезке: подпись под именем говорит, на сколько
  // секунд файл подвинут в сравнении (оригинальные тайминги в подписях не трогаем).
  // dec — запись decisiveOf (почему отрезок зелёный), reds — массив
  // {kind, fids} из lexicalContrast (почему оранжевый). Слова-триггеры
  // подсвечиваем прямо в тексте реплик: зелёным — грязь конкурентов,
  // оранжевым — разошедшиеся слова.
  const shOf = (fid) => (shifts && shifts[fid]) || 0;
  const metaOf = (it) => {
    const s = Math.min(it.c.startMs, it.c.endMs), e = Math.max(it.c.startMs, it.c.endMs);
    return "№" + fmtInt(it.c.index) + " · " + fmtTc(s) + " → " + fmtTc(e);
  };
  const winId = rows[0] ? rows[0].f.id : null;
  let wScore = 0;
  const wF = {};
  try {
    if (winId && typeof cueIssueScore === 'function' && typeof cueFlags === 'function') {
      for (const it of g.items) {
        if (it.f !== winId) continue;
        if (!String(it.c.text || '').trim()) continue;
        const sc = cueIssueScore(it.c);
        if (sc > wScore) wScore = sc;
        const fl = cueFlags(it.c);
        for (const k in fl) if (fl[k]) wF[k] = 1;
      }
    }
  } catch (e) {}
  let nameMap = null;
  try {
    if (reds && reds.some((r) => r && r.kind === 'name')) nameMap = _nameHlMap(g, rows);
  } catch (e) { nameMap = null; }
  const redsFor = (fid) => (reds || []).filter((r) => r && r.fids && r.fids.indexOf(fid) >= 0);
  const cueTextHl = (it, fid, isWin) => {
    const raw = it.c.text;
    let ranges = [];
    try {
      const toks = nameMap ? (nameMap.get(fid) || []) : [];
      ranges = _hlRangesForCue(raw, fid, isWin, wScore, wF, redsFor(fid), toks);
    } catch (e) { ranges = []; }
    return _renderHl(raw, ranges);
  };
  const cueTextPlain = (it) => esc(it.c.text).replace(/\n/g, "<br>");
  const cueRowStacked = (text, meta) => '<div class="tl-cue"><div class="tl-cue-text">' +
    text + '</div><div class="tl-cue-meta tiny mono">' + meta + "</div></div>";
  const cuesOf = (fid) => g.items.filter((it) => it.f === fid);
  // Кнопка-переключатель «колонки/строки» — только когда дорожек две, в правом углу шапки.
  const twoLanes = (S.original ? 1 : 0) + rows.length === 2;
  let h = '<div class="tl-seg"><div class="tl-seghead"><span class="tl-segtitle">' + esc(t("segTitle", { id: fmtInt(g.id) })) +
    ' · <span class="mono">' + fmtTc(g.startMs) + " → " + fmtTc(g.endMs) + "</span></span>";
  if (twoLanes) {
    h += '<button type="button" class="tl-viewbtn" data-tlmode="1" title="' +
      esc(t(TL_ROWS2 ? "tlViewColsT" : "tlViewRowsT")) + '">' +
      esc(t(TL_ROWS2 ? "tlViewCols" : "tlViewRows")) + "</button>";
  }
  h += "</div>";
  if (dec && dec.reasons && dec.reasons.length) {
    const why = dec.reasons.join("; ");
    h += '<div class="tl-why tl-why-dec">' + esc(t("tlDecBadge", { why: why.charAt(0).toUpperCase() + why.slice(1) })) + "</div>";
  }
  if (reds && reds.length) {
    const kinds = [];
    for (const r of reds) if (r && r.kind && kinds.indexOf(r.kind) < 0) kinds.push(r.kind);
    const labels = kinds.map((k) => k === "prof" ? t("qSpotProf") : k === "name" ? t("qSpotName") : t("qSpotVy"));
    const kt = labels.join(", ");
    h += '<div class="tl-why tl-why-red">' + esc(t("tlRedBadge", { kinds: kt.charAt(0).toUpperCase() + kt.slice(1) })) + "</div>";
  }
  // Дорожки панели: заголовок + реплики (текст; мета «№ · время» — под ним).
  // Две дорожки (два перевода без оригинала) — рядом, двумя колонками,
  // строка к строке: заголовки, затем пары «текст / мета под ним» — как ряды
  // в карточках, только без линий. У каждой колонки свои №/тайминги (нарезка
  // у файлов разная). При 3+ всё как было — друг под другом.
  const lanes = [];
  if (S.original) {
    const oItems = cuesOf(S.original.id).filter((it) => String(it.c.text || "").trim());
    const ot = textOf(g, S.original.id);
    lanes.push({
      head: '<span class="pill">' + esc(t("laneOrig")) + "</span>",
      cues: ot ? oItems.map((it) => ({ text: cueTextPlain(it), meta: metaOf(it) })) : [],
    });
  }
  rows.forEach((r, i) => {
    const f = r.f;
    const sh = shOf(f.id);
    const items = cuesOf(f.id).filter((it) => String(it.c.text || "").trim());
    lanes.push({
      head: '<span class="pill' + (i === 0 ? " good" : "") + '">' + esc(f.fileName) + " • " + esc(authorFull(f)) +
        (sh ? " · " + esc(fmtShift(sh)) : "") + "</span>",
      cues: items.map((it) => ({ text: cueTextHl(it, f.id, i === 0), meta: metaOf(it) })),
    });
  });
  const skipTxt = '<span class="tiny">' + esc(t("skipped")) + "</span>";
  if (lanes.length === 2 && !TL_ROWS2) {
    const n = Math.max(lanes[0].cues.length, lanes[1].cues.length);
    h += '<div class="tl-cols2">' +
      '<div class="tl-cell tl-head">' + lanes[0].head + "</div>" +
      '<div class="tl-cell tl-head">' + lanes[1].head + "</div>";
    for (let k = 0; k < n; k++) {
      const a = lanes[0].cues[k], b = lanes[1].cues[k];
      h += '<div class="tl-cell tl-text">' + (a ? a.text : skipTxt) + "</div>" +
        '<div class="tl-cell tl-text">' + (b ? b.text : skipTxt) + "</div>" +
        '<div class="tl-cell tl-meta tiny mono">' + (a ? a.meta : "") + "</div>" +
        '<div class="tl-cell tl-meta tiny mono">' + (b ? b.meta : "") + "</div>";
    }
    if (!n) h += '<div class="tl-cell tl-text">' + skipTxt + "</div>" + '<div class="tl-cell tl-text">' + skipTxt + "</div>";
    h += "</div>";
  } else {
    for (const ln of lanes) {
      h += '<div class="tl-segrow">' + ln.head + "<div>" +
        (ln.cues.length ? ln.cues.map((c) => cueRowStacked(c.text, c.meta)).join("") : skipTxt) + "</div></div>";
    }
  }
  return h + "</div>";
}

/* ---------- анализ и статья ---------- */
function runCompare(scroll) {
  fail("");
  try { refreshMovieFlags(); } catch (e) {}
  const pool = S.files.filter((f) => !f.foreign && !f.wrongMovie);
  const skip = S.files.filter((f) => f.foreign);
  const skipWrong = S.files.filter((f) => !f.foreign && f.wrongMovie);
  if (pool.length < 2) {
    if (skipWrong.length >= 2 && pool.length === 0 && S.files.filter((f) => !f.foreign).length === skipWrong.length) {
      fail(t("errDiffMovies"));
    } else if (skipWrong.length) {
      fail(t("errNeedSame", { names: skipWrong.map((f) => f.fileName).join("», «") }));
    } else {
      fail(skip.length
        ? t("errNeedRu", { names: skip.map((f) => f.fileName).join("», «") })
        : t("errNeed2"));
    }
    return;
  }
  // все файлы между собой не похожи — значит, намешаны разные фильмы
  const corrs = pool.map((f) => (typeof f._movieCorr === "number" ? f._movieCorr : 1));
  const srt = [...corrs].sort((a, b) => a - b);
  const medCorr = srt.length % 2 ? srt[srt.length >> 1] : (srt[(srt.length >> 1) - 1] + srt[srt.length >> 1]) / 2;
  if (pool.length >= 2 && medCorr < 0.3) {
    fail(t("errDiffMovies"));
    return;
  }
  // сдвиг релиза: сначала выравниваем файлы друг под друга, потом всё меряем.
  // Сдвиг — это релиз, а не качество: за него не штрафуем.
  const shifts = estimateShifts(pool, S.original);
  const groups = matchGroups(pool, S.original, shifts);
  // Отрезки, где есть только мусорные повторы («Тяни! Тяни! Тяни!») — не содержание:
  // файл, который правильно их выкинул, не должен терять покрытие.
  const hasRep = typeof isRepeatCue === "function" ? isRepeatCue : () => false;
  const contentGroups = groups.filter((g) => !g.items.every((it) => hasRep(it.c.text)));
  // покрытие — по словам: вес отрезка = медиана слов, файл получает min(свои, вес).
  // Нарезку мельче не поощряем: слов от неё больше не становится.
  const cov = coverageWordOf(pool, contentGroups);
  const qmap = qualityOf(pool, groups, S.original, shifts, cov);
  const rows = pool.map((f) => {
    const tech = scoreFile(f);
    const qual = qmap[f.id] ? qmap[f.id].q : tech;
    // два итога: техника (для перфекционистов) и зрительский (для рекомендации).
    // Зрительский = 0.3*техника + 0.7*смысл, но не выше техники + 3:
    // безупречно свёрстанная пустышка не должна обгонять живой перевод.
    const viewer = viewerOf(tech, qual);
    return { f, coverage: cov[f.id] != null ? cov[f.id] : 1, score: tech, qscore: qual, final: viewer, q: qmap[f.id], fine: 0 };
  });
  rows.forEach((r) => { try { r.fine = polishOf(r); } catch (e) { r.fine = 0; } });
  // порядок — по показанной оценке; при равной показанной решает polish
  // (микро-читаемость и аккуратная разметка: курсив, верхние титры),
  // затем имя файла — детерминированно, а не порядком загрузки
  rows.sort((a, b) => (b.final - a.final) || (b.fine - a.fine) ||
    String(a.f.fileName).localeCompare(String(b.f.fileName), S.lang === "en" ? "en" : "ru"));
  // версии одного перевода: топ-2 почти тем же текстом, а итоги в пределах погрешности
  let ver = null;
  if (rows.length >= 2) {
    try {
      const v = versionPair(rows[0].f, rows[1].f, groups);
      if (v && v.isVersions && Math.abs(rows[0].final - rows[1].final) <= 0.5) ver = v;
    } catch (e) {}
  }
  // report показываем ДО renderArticle: скрытому блоку clientWidth = 0 и canvas останется пустым
  $("report").hidden = false;
  renderArticle(groups, rows, ver, shifts);
  $("btn-run").hidden = true; $("btn-reset").hidden = false;
  if (scroll !== false) $("report").scrollIntoView({ behavior: "smooth" });
}

function textOf(group, fid) {
  const parts = group.items.filter((it) => it.f === fid).map((it) => it.c.text).filter(Boolean);
  return parts.join("\n");
}

function renderArticle(groups, rows, ver, shifts) {
  const win = rows[0];
  // Лучшие техника и смысл подсвечиваются отдельно: победитель по технике
  // может проиграть по смыслу и наоборот. При равенстве светятся оба.
  const bestT = Math.max(...rows.map((r) => r.score));
  const bestS = Math.max(...rows.map((r) => r.qscore));
  const hl = (v, on) => (on ? '<span class="best">' + v + "</span>" : v);
  const isBestT = (r) => r.score >= bestT - 1e-9;
  const isBestS = (r) => r.qscore >= bestS - 1e-9;
  // Одинаковые строки во всех карточках приглушаем (.same): глаз видит различия.
  // Сравниваем готовые HTML строк дословно: что выглядит одинаково, то и серое.
  const allSame = (arr) => arr.length > 1 && arr.every((v) => v != null && v === arr[0]);
  const total = groups.length;
  const missingTotal = groups.filter((g) => rows.some((r) => !g.items.some((it) => it.f === r.f.id)) && g.items.length < rows.length + (S.original ? 1 : 0)).length;
  const date = new Date().toLocaleString(S.lang === "en" ? "en-US" : "ru-RU");
  const covOrig = coverageVsOriginal(rows.map((r) => r.f), S.original, shifts);
  const sec = (n) => '<a href="#sec' + n + '">' + esc(t("secWord", { n })) + "</a>";

  let h = "";
  h += '<p class="kicker mono">' + esc(t("repKicker", { date, n: fmtInt(rows.length), orig: S.original ? t("repOrigSuffix") : "", t: fmtInt(total), m: fmtInt(missingTotal) })) + "</p>";
  const skip = S.files.filter((f) => f.foreign);
  if (skip.length) h += '<p class="tiny err">' + esc(t("skipNote", { names: skip.map((f) => f.fileName).join("», «") })) + "</p>";
  const skipW = S.files.filter((f) => !f.foreign && f.wrongMovie);
  if (skipW.length) h += '<p class="tiny err">' + esc(t("skipWrongNote", { names: skipW.map((f) => f.fileName).join("», «") })) + "</p>";

  h += '<div class="winner"><div class="winner-top"><span class="score ' + scoreCls(win.final) + '">' + win.final.toFixed(1) + "</span><b>" + esc(win.f.fileName) + "</b></div>";
  h += '<div class="tiny winner-meta">' + esc(t("authorLabel", { a: authorFull(win.f) })) + " · " + esc(t("techSense", { t: win.score.toFixed(1), s: win.qscore.toFixed(1), v: win.final.toFixed(1) })) + " · " + esc(t("coverageWord", { p: Math.round(win.coverage * 100) })) + "</div>";
  const winBad = (win.q && win.q.issues.filter((x) => x.l === "bad") || []).slice(0, 2).map((x) => esc(x.t)).join(" ");
  h += '<p class="tiny" style="margin-top:6px">' + esc(t("whyFirst")) + (winBad ? esc(t("winAlso", { issues: winBad })) : "") + "</p>";
  if (win.q && win.q.mt && win.q.mt.isMT) {
    const live = rows.find((r) => r.q && r.q.mt && !r.q.mt.isMT);
    h += '<p class="tiny" style="margin-top:6px">' + esc(t("mtWinLead", { v: win.q.mt.verdict, s: win.q.mt.score })) +
      (win.q.mt.speaker ? esc(t("mtWinSpk", { n: fmtInt(win.q.mt.speaker) })) : "") +
      ((win.q.mt.vyShare > 0.85) ? esc(t("mtWinVy", { vy: fmtInt(win.q.mt.vy), ty: fmtInt(win.q.mt.ty) })) : "") +
      (win.q.mt.mirror ? esc(t("mtWinMirror")) : "") +
      esc(t("mtWinTail")) +
      (live ? t("mtWinLive", { name: esc(live.f.fileName), a: esc(authorFull(live.f)) }) : esc(t("mtWinEyes"))) + "</p>";
  }
  h += "</div>";
  if (ver) {
    h += '<div class="verdict"><b>' + esc(t("verDupTitle")) + "</b><br>" + t("verDupBody", {
      a: esc(rows[0].f.fileName), b: esc(rows[1].f.fileName),
      p: Math.round(ver.jacc * 100),
      ident: fmtInt(ver.ident), rephr: fmtInt(ver.rephr), splits: fmtInt(ver.splits),
      onlyA: fmtInt(ver.onlyA), onlyB: fmtInt(ver.onlyB),
      shift: fmtInt(ver.medShiftMs), dur: Math.round(ver.durDiffMs / 100) / 10,
      fa: rows[0].final.toFixed(1), fb: rows[1].final.toFixed(1),
    }) + "</div>";
  }

  /* 1. коротко — карточками как в разделе 5 */
  // двухпроходно: сначала строки, потом флаг same (дословно одинаковые — серые)
  const s1 = rows.map((r) => {
    const o = {};
    o.techSense = t("cardTechSense", { t: hl(r.score.toFixed(1), isBestT(r)), s: hl(r.qscore.toFixed(1), isBestS(r)), v: r.final.toFixed(1) });
    o.author = t("cardAuthor", { a: esc(authorFull(r.f)) });
    o.mt = (r.q && r.q.mt) ? t("cardMt", { v: (r.q.mt.isMT ? "⛔ " : "") + esc(r.q.mt.verdict) + (r.q.mt.isMT ? " (" + t("footprint") + " " + r.q.mt.score + ")" : "") }) : null;
    o.cov = t("cardCov", { p: Math.round(r.coverage * 100), c: r.f.tech.avgCps.toFixed(1), h: fmtInt(r.f.tech.highCpsCount) });
    o.sense = r.q ? t("cardSense", { sdh: esc(r.q.sdh.verdict), sy: esc(r.q.syncNote), fn: esc(r.q.fullNote) }) : null;
    if (S.original && covOrig[r.f.id] != null) {
      const oW = S.original.tech.totalWords, om = oW - Math.round(covOrig[r.f.id] * oW);
      o.orig = t("cardOrig", { m: fmtInt(om), n: fmtInt(oW) });
    } else o.orig = null;
    return o;
  });
  const s1same = {
    techSense: allSame(s1.map((o) => o.techSense)),
    author: allSame(s1.map((o) => o.author)),
    mt: allSame(s1.map((o) => o.mt)),
    cov: allSame(s1.map((o) => o.cov)),
    sense: allSame(s1.map((o) => o.sense)),
    orig: allSame(s1.map((o) => o.orig)),
  };
  h += '<h3 id="sec1">' + esc(t("sec1h")) + '</h3><div class="qgrid">';
  rows.forEach((r, i) => {
    const o = s1[i];
    h += '<div class="qcard' + (i === 0 ? " win" : "") + '"><div class="qcard-top"><span class="score ' + scoreCls(r.final) + '">' + r.final.toFixed(1) + "</span><h4>" + esc(r.f.fileName) + "</h4></div>";
    h += '<div class="qscore' + (s1same.techSense ? " same" : "") + '">' + o.techSense + "</div>";
    h += '<div class="qrow' + (s1same.author ? " same" : "") + '">' + o.author + "</div>";
    // Стиль скрыт до доработки: h += '<div class="qrow">' + t("cardStyle", { s: t(styleOf(r.f, r.q)) }) + "</div>";
    if (o.mt != null) h += '<div class="qrow' + (s1same.mt ? " same" : "") + '">' + o.mt + "</div>";
    h += '<div class="qrow' + (s1same.cov ? " same" : "") + '">' + o.cov + "</div>";
    if (o.sense != null) h += '<div class="qrow' + (s1same.sense ? " same" : "") + '">' + o.sense + "</div>";
    if (o.orig != null) h += '<div class="qrow' + (s1same.orig ? " same" : "") + '">' + o.orig + "</div>";
    h += "</div>";
  });
  h += "</div>";
  h += '<p class="tiny">' + esc(t("sameRowNote")) + "</p>";
  const second = rows[1];
  const gap = second ? t("verdictGap", { s: esc(second.f.fileName), a: esc(authorFull(second.f)), d: (win.final - second.final).toFixed(1) }) : "";
  const tie = second && Math.abs(win.final - second.final) < 0.049;
  h += '<div class="verdict">' + t("verdictTake", { w: esc(win.f.fileName), a: esc(authorFull(win.f)) }) +
    (second ? (tie ? esc(t("verdictTie")) : gap) : "") +
    t("verdictTail", { s5: sec(5), s6: sec(6) }) + "</div>";
  h += '<ul class="inter">';
  h += "<li>" + t("tipFull", { s3: sec(3), p: Math.round(win.coverage * 100), orig: S.original && covOrig[win.f.id] != null ? t("tipFullOrig", { p: Math.round(covOrig[win.f.id] * 100) }) : "" }) + "</li>";
  h += "<li>" + t("tipCps", { s4: sec(4) }) + "</li>";
  h += "<li>" + t("tipSense", { s5: sec(5) }) + "</li>";
  if (!S.original) h += "<li>" + t("tipOrig", { s6: sec(6), s3: sec(3) }) + "</li>";
  h += "</ul>";

  /* 2. сводная таблица */
  h += '<h3 id="sec2">' + esc(t("sec2h")) + "</h3>";
  h += '<div class="scrollx"><table class="rep"><tr><th class="c-idx">№</th><th class="c-file">' + esc(t("thFile")) + "</th><th>" + esc(t("thLines")) + "</th><th>" + esc(t("thWords")) + "</th><th>" + esc(t("thDur")) + "</th><th>" + esc(t("thAvgCps")) + "</th><th>" + esc(t("thTech")) + "</th><th>" + esc(t("thSense")) + "</th><th>" + esc(t("thTotal")) + "</th></tr>";
  rows.forEach((r, i) => {
    const te = r.f.tech;
    h += '<tr class="' + (i === 0 ? "win" : "") + '"><td class="num c-idx">' + (i + 1) + "</td>" +
      '<td class="c-file"><b>' + esc(r.f.fileName) + "</b><br><span class=\"tiny\">" + esc(t("authorLabel", { a: authorFull(r.f) })) + "</span></td>" +
      '<td class="num">' + fmtInt(te.cueCount) + "</td>" +
      '<td class="num">' + fmtInt(te.totalWords) + "</td>" +
      '<td class="num">' + fmtDur(te.durationMs) + "</td>" +
      '<td class="num">' + pill(te.avgCps.toFixed(1), 20, 25) + "</td>" +
      '<td class="num">' + r.score.toFixed(1) + "</td>" +
      '<td class="num">' + r.qscore.toFixed(1) + "</td>" +
      '<td class="num"><b>' + r.final.toFixed(1) + "</b></td></tr>";
  });
  h += "</table></div>";
  h += '<p class="tiny">' + esc(t("note2")) + "</p>";

  /* 3. покрытие */
  h += '<h3 id="sec3">' + esc(t("sec3h")) + "</h3>";
  h += '<div class="scrollx"><table class="rep"><tr><th class="c-idx">№</th><th class="c-file">' + esc(t("thFile")) + "</th><th>" + esc(t("thSegs")) + "</th><th>" + esc(t("thMiss")) + "</th><th>" + esc(t("thCov")) + "</th></tr>";
  rows.forEach((r, i) => {
    const has = groups.filter((g) => g.items.some((it) => it.f === r.f.id)).length, miss = total - has;
    h += '<tr' + (i === 0 ? ' class="win"' : "") + '><td class="num c-idx">' + (i + 1) + '</td><td class="c-file"><b>' + esc(r.f.fileName) + "</b><br><span class=\"tiny\">" + esc(t("authorLabel", { a: authorFull(r.f) })) + "</span></td>" +
      '<td class="num">' + fmtInt(has) + " / " + fmtInt(total) + "</td>" +
      '<td class="num">' + (miss === 0 ? '<span class="pill good">0</span>' : '<span class="pill ' + (miss > total * 0.15 ? "bad" : "warn") + '">' + fmtInt(miss) + "</span>") + "</td>" +
      '<td class="num">' + Math.round(r.coverage * 100) + "%</td></tr>";
  });
  h += "</table></div>";
  h += '<p class="tiny">' + esc(t("note3", { eps: EPS_MS })) + "</p>";

  if (S.original) {
    const oW2 = S.original.tech.totalWords;
    h += "<p>" + t("origGaps", { n: fmtInt(oW2) }) + "</p>";
    h += '<div class="scrollx"><table class="rep"><tr><th class="c-idx">№</th><th class="c-file">' + esc(t("thFile")) + "</th><th>" + esc(t("thOrigCov")) + "</th><th>" + esc(t("thMiss")) + "</th><th>" + esc(t("thOrigCovP")) + "</th></tr>";
    rows.forEach((r, i) => {
      const c = covOrig[r.f.id] || 0;
      const has = Math.round(c * oW2), miss = oW2 - has;
      h += '<tr' + (i === 0 ? ' class="win"' : "") + '><td class="num c-idx">' + (i + 1) + '</td><td class="c-file"><b>' + esc(r.f.fileName) + "</b><br><span class=\"tiny\">" + esc(t("authorLabel", { a: authorFull(r.f) })) + "</span></td>" +
        '<td class="num">' + fmtInt(has) + " / " + fmtInt(oW2) + "</td>" +
        '<td class="num">' + (miss === 0 ? '<span class="pill good">0</span>' : '<span class="pill ' + (miss > oW2 * 0.15 ? "bad" : "warn") + '">' + fmtInt(miss) + "</span>") + "</td>" +
        '<td class="num">' + Math.round(c * 100) + "%</td></tr>";
    });
    h += "</table></div>";
    h += '<p class="tiny">' + esc(t("noteOrig", { eps: EPS_MS })) + "</p>";
  }

  /* 4. техника */
  h += '<h3 id="sec4">' + esc(t("sec4h")) + "</h3>";
  h += '<div class="scrollx"><table class="rep"><tr><th class="c-idx">№</th><th class="c-file">' + esc(t("thFile")) + '</th><th>CPS &gt; 25</th><th>' + t("thLong") + "</th><th>" + esc(t("thOver")) + "</th><th>" + esc(t("thShort")) + "</th><th>" + esc(t("thTooLong")) + "</th><th>" + esc(t("thAvgDur")) + "</th><th>" + esc(t("thTop")) + "</th></tr>";
  rows.forEach((r, i) => {
    const te = r.f.tech;
    h += '<tr' + (i === 0 ? ' class="win"' : "") + '><td class="num c-idx">' + (i + 1) + '</td>' +
      '<td class="c-file"><b>' + esc(r.f.fileName) + "</b><br><span class=\"tiny\">" + esc(t("authorLabel", { a: authorFull(r.f) })) + "</span></td>" +
      '<td class="num">' + fmtInt(te.highCpsCount) + "</td>" +
      '<td class="num">' + fmtInt(te.longLineCount) + "</td>" +
      '<td class="num">' + fmtInt(te.overlapCount) + "</td>" +
      '<td class="num">' + fmtInt(te.tooShortCount) + "</td>" +
      '<td class="num">' + fmtInt(te.tooLongCount) + "</td>" +
      '<td class="num">' + (te.avgDurMs / 1000).toFixed(1) + (S.lang === "en" ? " s" : " с") + "</td>" +
      '<td class="num">' + fmtInt(te.topCount || 0) + "</td></tr>";
  });
  h += "</table></div>";
  h += '<p class="tiny">' + esc(t("note4")) + "</p>";



  /* 5. смысл и язык — таблица, файлы по строкам как в разделах 2–4 */
  h += '<h3 id="sec5">' + esc(t("sec5h")) + "</h3>";
  h += '<p class="tiny">' + esc(t("note5head")) + "</p>";
  /* 5. смысл и язык — карточки, 7 критериев внутри каждой */
  // двухпроходно: сначала все строки карточек, потом same-флаги
  const s5 = rows.map((r) => {
    const q = r.q, f = r.f;
    const w = (k) => (q.issues || []).filter((x) => x.k === k)
      .map((x) => "<br>" + (x.l === "bad" ? "⛔ " : "⚠️ ") + esc(x.t)).join("");
    const o = {};
    o.score = t("qscoreLine", { q: hl(r.qscore.toFixed(1), isBestS(r)), s: hl(r.score.toFixed(1), isBestT(r)), v: r.final.toFixed(1) }) +
      (!q.issues.length ? esc(t("senseClean")) : "");
    o.full = t("qFull", { p: q.cov != null ? Math.round(q.cov * 100) : 100, w: fmtInt(f.tech.totalWords) }) + w("full");
    o.sdh = t("qSdh", { v: esc(q.sdh.verdict), n: fmtInt(q.sdh.n), p: Math.round(q.sdh.pct * 100) }) +
      (q.sdh.ex.length ? t("qSdhEx", { ex: esc(q.sdh.ex[0].t.slice(0, 80)) }) : "") + "." + w("sdh");
    o.notes = q.notes ? (q.notes.total > 0
      ? t("qNotes", { foot: fmtInt(q.notes.foot), song: fmtInt(q.notes.song), it: fmtInt(q.notes.italic) })
      : t("qNotesNone")) : null;
    o.sync = t("qSync", { sh: ((q.sync.shift || 0) / 1000).toFixed(1), med: (q.sync.med / 1000).toFixed(1), mad: (q.sync.mad / 1000).toFixed(1) }) + w("sync");
    if (q.acc) {
      let acc = t("qAcc", { r: q.acc.medR.toFixed(2), p: Math.round(q.acc.extrShare * 100) });
      if (q.acc.calques.length) acc += t("qAccCalq", { list: q.acc.calques.map((c) => esc(c.label)).join("; ") });
      if (q.acc.extr.length) acc += t("qAccEx", { m: esc(q.acc.extr[0].m.slice(0, 70)), o: esc(q.acc.extr[0].o.slice(0, 70)) });
      o.acc = acc + w("acc");
    } else {
      o.acc = t("qAccNo");
    }
    o.nat = t("qNat", { n: fmtInt(q.formal.hits) }) +
      (q.formal.ex.length ? t("qNatEx", { ex: esc(q.formal.ex[0].t.slice(0, 60)), hint: esc(q.formal.ex[0].hint) }) : "") + "." + w("nat");
    const gg = q.garbage;
    o.trash = t("qTrash", { l: fmtInt(gg.latin), c: fmtInt(gg.caps), u: fmtInt(gg.unclosed), g: fmtInt(gg.tags), r: fmtInt(gg.rep ? gg.rep.n : 0) }) + w("trash");
    o.tone = q.tone ? t("qTone", { v: esc(q.tone.label), diff: q.toneDiff ? t("toneDiff") : "" }) : null;
    if (q.foreignDiv) {
      const lats = rows.map((rr) => rr.q.garbage.latin);
      o.foreign = t("qForeign", { mx: fmtInt(Math.max.apply(null, lats)), mn: fmtInt(Math.min.apply(null, lats)) });
    } else {
      o.foreign = t("qForeignSame");
    }
    if (q.craft > 0) {
      o.craft = t("qCraft", { b: q.craft.toFixed(1), it: fmtInt(q.notes.italic), top: fmtInt(f.tech.topCount), n: fmtInt(q.notes.total) });
    } else {
      o.craft = t("qCraftNone");
    }
    if (q.mt) {
      let m = t("qMt", { v: esc(q.mt.verdict), s: q.mt.score, sp: fmtInt(q.mt.speaker), ij: fmtInt(q.mt.interj), vy: fmtInt(q.mt.vy), ty: fmtInt(q.mt.ty), mirror: q.mt.mirror ? t("qMtMirror") : "" });
      if (q.mt.speakerEx.length) m += t("qMtExSpk", { ex: esc(q.mt.speakerEx[0].t.slice(0, 70)) });
      else if (q.mt.phraseHits.length) m += t("qMtExHint", { hint: esc(q.mt.phraseHits[0].hint) });
      o.mt = m + w("mt");
    } else o.mt = null;
    // Отличия формулировок — только показ: мат/мягче/жёстче, имена, «вы/ты», восклицания.
    {
      const d = q.diff;
      const empty = !d || (!d.profN && !d.softN && !d.harshN && !d.nameN && !d.vyN && !d.exclN);
      if (empty) {
        o.diff = t("qDiff", { v: esc(t("qDiffNone")) });
      } else {
        const parts = [];
        if (d.softN > 0 && d.softEx.length) parts.push(t("qDiffSoft", { n: fmtInt(d.softN), mine: esc(d.softEx[0].mine.slice(0, 60)) }));
        if (d.harshN > 0 && d.harshEx.length) parts.push(t("qDiffHarsh", { n: fmtInt(d.harshN), mine: esc(d.harshEx[0].mine.slice(0, 60)) }));
        if (!d.softN && !d.harshN && d.profN > 0) parts.push(t("qDiffProf", { n: fmtInt(d.profN), ex: esc((d.profEx[0] ? d.profEx[0].t : "").slice(0, 60)) }));
        if (d.nameN > 0 && d.nameEx.length) parts.push(t("qDiffNames", { n: fmtInt(d.nameN), mine: esc(d.nameEx[0].mine.slice(0, 40)) }));
        if (d.vyN > 0 && d.vyEx.length) parts.push(t("qDiffVy", { n: fmtInt(d.vyN), mine: esc(d.vyEx[0].mine.slice(0, 60)) }));
        if (d.exclN > 0) parts.push(t("qDiffExcl", { n: fmtInt(d.exclN) }));
        o.diff = t("qDiff", { v: parts.join("; ") });
      }
    }
    o.conf = q.noOrig ? t("qConf", { v: q.lowConf ? t("qConfLow") : t("qConfBase") }) : null;
    return o;
  });
  const s5same = {};
  ["score", "full", "sdh", "notes", "sync", "acc", "nat", "trash", "tone", "foreign", "craft", "mt", "diff", "conf"].forEach((k) => {
    s5same[k] = allSame(s5.map((o) => o[k]));
  });
  h += '<div class="qgrid">';
  rows.forEach((r, i) => {
    const o = s5[i];
    h += '<div class="qcard' + (i === 0 ? " win" : "") + '"><div class="qcard-top"><span class="score ' + scoreCls(r.final) + '">' + r.final.toFixed(1) + "</span><h4>" + esc(r.f.fileName) + "</h4></div>";
    h += '<div class="qscore' + (s5same.score ? " same" : "") + '">' + o.score + "</div>";
    h += '<div class="qrow' + (s5same.full ? " same" : "") + '">' + o.full + "</div>";
    h += '<div class="qrow' + (s5same.sdh ? " same" : "") + '">' + o.sdh + "</div>";
    if (o.notes != null) h += '<div class="qrow' + (s5same.notes ? " same" : "") + '">' + o.notes + "</div>";
    h += '<div class="qrow' + (s5same.sync ? " same" : "") + '">' + o.sync + "</div>";
    h += '<div class="qrow' + (s5same.acc ? " same" : "") + '">' + o.acc + "</div>";
    h += '<div class="qrow' + (s5same.nat ? " same" : "") + '">' + o.nat + "</div>";
    h += '<div class="qrow' + (s5same.trash ? " same" : "") + '">' + o.trash + "</div>";
    if (o.tone != null) h += '<div class="qrow' + (s5same.tone ? " same" : "") + '">' + o.tone + "</div>";
    h += '<div class="qrow' + (s5same.foreign ? " same" : "") + '">' + o.foreign + "</div>";
    h += '<div class="qrow' + (s5same.craft ? " same" : "") + '">' + o.craft + "</div>";
    if (o.mt != null) h += '<div class="qrow' + (s5same.mt ? " same" : "") + '">' + o.mt + "</div>";
    if (o.diff != null) h += '<div class="qrow' + (s5same.diff ? " same" : "") + '">' + o.diff + "</div>";
    if (o.conf != null) h += '<div class="qrow' + (s5same.conf ? " same" : "") + '">' + o.conf + "</div>";
    h += "</div>";
  });
  h += "</div>";
  h += '<p class="tiny">' + esc(t("sameRowNote")) + "</p>";
  h += '<p class="tiny">' + esc(t("note5tail")) + "</p>";
  /* 6. порепличное сравнение последним: заголовок+полоса+панель закрепляются целиком и стоят, пока скроллится пустое место под ними */
  h += '<div class="tl-sticky"><h3 id="sec6">' + esc(t("sec6h")) + "</h3>";
  h += '<p class="tiny">' + t("note6") + "</p>";
  const divMap = new Map();
  for (const g of groups) divMap.set(g.id, divergenceOf(g, rows));
  const decMap = decisiveOf(groups, rows);
  // Красным на полосе — отличающиеся переводы из ряда «Отличия»
  // (мат/смягчение, имена, «вы/ты»). При равенстве сторон (1-на-1) горят
  // оба; при большинстве — только те, кто стоит особняком.
  // Сначала мат, потом имена, потом «вы/ты»; не больше 100 — иначе красным
  // станет всё и искать будет нечего.
  const redMap = new Map();
  const redDetail = new Map();
  try {
    const sp = (rows[0] && rows[0].q && rows[0].q.diffSpots) || [];
    const winId = rows[0] ? rows[0].f.id : null;
    const rank = { prof: 0, name: 1, vy: 2 };
    const top = sp.slice().sort((a, b) => ((rank[a.kind] ?? 9) - (rank[b.kind] ?? 9)) || ((a.t || 0) - (b.t || 0))).slice(0, 100);
    for (const s of top) {
      let fids = s.fids || [];
      const all = (s.quotes || []).map((q) => q.fid);
      // спор всех со всеми (у двух файлов — всегда): смотрим глазами верхней дорожки
      if (winId && fids.length >= 2 && fids.length >= all.length && all.indexOf(winId) >= 0) fids = [winId];
      if (!redMap.has(s.gid)) redMap.set(s.gid, new Set());
      const set = redMap.get(s.gid);
      fids.forEach((fid) => set.add(fid));
      // В панель — исходные fids пятна (кто реально стоит особняком): иначе при
      // сворачивании «глазами верхней дорожки» мат, сидящий в чужом тексте,
      // в чистый текст победителя не подсветится нигде, а плашка «Мат» горит.
      if (!redDetail.has(s.gid)) redDetail.set(s.gid, []);
      redDetail.get(s.gid).push({ kind: s.kind, fids: (s.fids || []).slice() });
    }
  } catch (e) {}
  h += timelineHtml(groups, rows, shifts);
  {
    const list = shiftListHtml(rows, shifts);
    if (list) h += '<p class="tiny">' + esc(t("tlShiftNote", { list })) + "</p>";
  }
  h += '<div id="tl-detail"><p class="tiny">' + esc(t("tlHint")) + "</p></div>";
  h += "</div>";
  h += '<div class="tl-pad"></div>';

  $("article").innerHTML = h;
  // Полоса на canvas: наведение/клик — по координате, выбор виден рамкой .tl-sel,
  // панель кэшируется по отрезку. Узлов в DOM — единицы, а не тысячи.
  const rowsEl = $("article").querySelector(".tl-rows");
  const cross = $("article").querySelector(".tl-cross");
  const sel = $("article").querySelector(".tl-sel");
  const detail = $("tl-detail");
  // Затемнение внизу панели — только пока внизу скрыт текст: иначе панель
  // врёт про «ещё текст» там, где скроллить некуда. innerHTML класс не сносит.
  const updateTlFade = () => {
    try {
      const more = detail.scrollHeight > detail.clientHeight + 4 &&
        detail.scrollTop + detail.clientHeight < detail.scrollHeight - 4;
      detail.classList.toggle("tl-more", more);
    } catch (e) {}
  };
  detail.addEventListener("scroll", updateTlFade, { passive: true });
  // Переключатель «колонки/строки» в шапке панели (только при двух дорожках):
  // чистим кэш панели и перерисовываем текущий отрезок в другом виде.
  detail.addEventListener("click", (e) => {
    const b = e.target && e.target.closest ? e.target.closest("[data-tlmode]") : null;
    if (!b) return;
    TL_ROWS2 = !TL_ROWS2;
    detailCache.clear();
    const g = groups.find((x) => x && x.id === lastGid);
    if (g) showDetail(g);
  });
  const t0 = +rowsEl.dataset.t0, span = +rowsEl.dataset.span;
  const detailCache = new Map();
  let lastGid = -1, pinnedId = null, rafId = 0, lastX = 0;
  const paint = () => { paintTimeline(rowsEl, groups, rows, divMap, decMap, shifts, redMap); updateTlFade(); };
  paint();
  S._tlRepaint = paint;
  let rsRaf = 0;
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => {
      if (rsRaf) return;
      rsRaf = requestAnimationFrame(() => { rsRaf = 0; paint(); });
    });
    ro.observe(rowsEl);
  } else {
    window.addEventListener("resize", paint, { passive: true });
  }
  // показ панели + рамка выбора; pinned — закреплённый кликом отрезок
  const showDetail = (g) => {
    lastGid = g.id;
    let html = detailCache.get(g.id);
    if (html === undefined) {
      html = tlDetailHtml(g, rows, shifts, decMap.get(g.id), redDetail.get(g.id));
      // панель одна на всех — кэш не даём расти бесконечно
      if (detailCache.size > 400) detailCache.clear();
      detailCache.set(g.id, html);
    }
    detail.innerHTML = html;
    detail.scrollTop = 0;
    updateTlFade();
    const pinned = pinnedId === g.id;
    if (pinned) {
      const head = detail.querySelector(".tl-seghead");
      if (head) {
        const pin = ' · <span class="tl-pin">' + esc(t("pinnedNote")) + "</span>";
        const btn = head.querySelector(".tl-viewbtn");
        if (btn) btn.insertAdjacentHTML("beforebegin", pin);
        else head.insertAdjacentHTML("beforeend", pin);
      }
    }
    // рамка выбора на весь отрезок + доступность для скринридера
    const L = ((g.startMs - t0) / span) * 100, Wd = Math.max(((g.endMs - g.startMs) / span) * 100, 0.4);
    sel.style.left = L.toFixed(3) + "%";
    sel.style.width = Wd.toFixed(3) + "%";
    sel.hidden = false;
    sel.classList.toggle("pinned", pinned);
    rowsEl.setAttribute("aria-valuenow", String(g.id));
  };
  // наведение — только предпросмотр, закреплённый отрезок не трогаем
  const hoverGroup = (g) => {
    if (pinnedId !== null || !g || g.id === lastGid) return;
    showDetail(g);
  };
  // клик — закрепить/открепить отрезок
  const togglePin = (g) => {
    if (!g) return;
    if (pinnedId === g.id) {
      pinnedId = null;
      sel.classList.remove("pinned");
      const p = detail.querySelector(".tl-pin");
      if (p) p.remove();
      return;
    }
    pinnedId = g.id;
    showDetail(g);
  };
  const posOf = (clientX) => {
    const r = rowsEl.getBoundingClientRect();
    if (!r.width) return null;
    const x = Math.min(Math.max((clientX - r.left) / r.width, 0), 1);
    return { x, g: groupAt(groups, t0 + x * span) };
  };
  const frame = () => {
    rafId = 0;
    const p = posOf(lastX);
    if (!p) return;
    cross.style.left = (p.x * 100).toFixed(3) + "%";
    cross.hidden = false;
    hoverGroup(p.g);
  };
  const scheduleAt = (clientX) => {
    lastX = clientX;
    if (!rafId) rafId = requestAnimationFrame(frame);
  };
  const clickAt = (clientX) => {
    const p = posOf(clientX);
    if (!p) return;
    lastX = clientX;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    cross.style.left = (p.x * 100).toFixed(3) + "%";
    cross.hidden = false;
    togglePin(p.g);
  };
  rowsEl.addEventListener("pointermove", (e) => scheduleAt(e.clientX), { passive: true });
  rowsEl.addEventListener("pointerleave", () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    cross.hidden = true;
  });
  rowsEl.addEventListener("click", (e) => clickAt(e.clientX)); // клик/тап — закрепить отрезок, переводы сразу ниже
  // клавиатура: стрелки ходят по отрезкам и закрепляют, Esc — открепить
  rowsEl.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (pinnedId !== null) {
        e.preventDefault();
        pinnedId = null;
        sel.classList.remove("pinned");
        const p = detail.querySelector(".tl-pin");
        if (p) p.remove();
      }
      return;
    }
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    let idx = groups.findIndex((g) => g.id === lastGid);
    if (idx < 0) idx = 0;
    else if (e.key === "ArrowRight") idx = Math.min(groups.length - 1, idx + 1);
    else if (e.key === "ArrowLeft") idx = Math.max(0, idx - 1);
    else if (e.key === "Home") idx = 0;
    else idx = groups.length - 1;
    const g = groups[idx];
    if (!g) return;
    const mid = (g.startMs + g.endMs) / 2;
    const r = rowsEl.getBoundingClientRect();
    lastX = r.left + ((mid - t0) / span) * r.width;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    cross.style.left = (((mid - t0) / span) * 100).toFixed(3) + "%";
    cross.hidden = false;
    pinnedId = g.id; // стрелки — осознанная навигация, сразу закрепляем
    showDetail(g);
  });
}
