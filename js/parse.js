/* SubCompare · parse: decoding + SRT/VTT/ASS parsing + author + foreign/wrong-movie flags */
"use strict";
/* ---------- декодирование и парсинг ---------- */
function decodeBytes(buf) {
  const u8 = new Uint8Array(buf);
  let off = 0, enc = "UTF-8";
  if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) off = 3;
  if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe)
    return { text: new TextDecoder("utf-16le").decode(u8.subarray(2)), enc: "UTF-16 LE" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(u8.subarray(off)), enc: "UTF-8" };
  } catch (e) {
    try { return { text: new TextDecoder("windows-1251").decode(u8), enc: t("encAuto") }; }
    catch (e2) { return { text: new TextDecoder("utf-8").decode(u8), enc: t("encLossy") }; }
  }
}

function detectFormat(t) {
  const head = t.slice(0, 2000);
  if (/^\uFEFF?WEBVTT/m.test(head)) return "vtt";
  if (/\[Script Info\]/i.test(head) && /Dialogue:/i.test(t)) return "ass";
  if (/\[Events\]/i.test(head) && /Dialogue:/i.test(t)) return "ass";
  if (/(^|\n)\d+\s*\n\d{2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{1,3}/.test(t)) return "srt";
  return "unknown";
}

const toMs = (h, m, s, ms) => h * 3600000 + m * 60000 + s * 1000 + ms;
function pSrt(s) {
  const m = String(s).trim().match(/(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return null;
  const f = m[4].length === 1 ? +m[4] * 100 : m[4].length === 2 ? +m[4] * 10 : +m[4];
  return toMs(+m[1], +m[2], +m[3], f);
}
function cleanS(t) {
  return t.replace(/<\s*\/?\s*(b|i|u|font)[^>]*>/gi, "").replace(/\{[^}]*\}/g, "")
    .replace(/[ \t]+/g, " ").split("\n").map((l) => l.trimEnd()).join("\n").trim();
}
function parseSRT(t) {
  const cues = [], warns = [];
  const blocks = t.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "").split(/\n{2,}/);
  let n = 0;
  for (const b of blocks) {
    const L = b.split("\n").map((l) => l.trimEnd());
    if (L.every((l) => !l.trim())) continue;
    let li = 0;
    if (/^\d+$/.test(L[0].trim())) li = 1;
    if (li >= L.length) continue;
    const parts = L[li].split(/-->/);
    if (parts.length !== 2) { warns.push(t("warnNoTc")); continue; }
    const s = pSrt(parts[0]), e = pSrt(parts[1].trim().split(/\s+/)[0]);
    if (s == null || e == null) { warns.push(t("warnBadTc", { ex: L[li].slice(0, 60) })); continue; }
    n++;
    const raw = L.slice(li + 1).join("\n");
    cues.push({ index: n, startMs: s, endMs: e, text: cleanS(raw), italic: /<\s*i[\s>]/i.test(raw), posTop: /\\an[789](?!\d)/i.test(raw) });
  }
  return { cues, warns };
}
function pVtt(s) {
  const m = String(s).trim().match(/(?:(\d{1,3}):)?(\d{2}):(\d{2})\.(\d{3})/);
  if (!m) return null;
  return toMs(m[1] ? +m[1] : 0, +m[2], +m[3], +m[4]);
}
function parseVTT(t) {
  const cues = [], warns = [];
  const lines = t.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "").split("\n");
  let i = lines[0] && lines[0].includes("WEBVTT") ? 1 : 0, n = 0, buf = [];
  const flush = () => {
    if (!buf.length) return;
    let li = 0;
    if (!buf[0].includes("-->")) li = 1;
    if (li >= buf.length || !buf[li].includes("-->")) { buf = []; return; }
    const p = buf[li].split(/-->/);
    const s = pVtt(p[0]), e = pVtt(p[1].trim().split(/\s+/)[0]);
    if (s == null || e == null) { warns.push(t("warnBadTcVtt")); buf = []; return; }
    n++;
    const rawV = buf.slice(li + 1).join("\n");
    cues.push({ index: n, startMs: s, endMs: e, text: cleanS(rawV.replace(/<[^>]*>/g, "")), italic: /<\s*i[\s>]/i.test(rawV), posTop: /\\an[789](?!\d)/i.test(rawV) });
    buf = [];
  };
  for (; i <= lines.length; i++) {
    const ln = lines[i] === undefined ? "" : lines[i];
    if (!ln.trim()) flush(); else buf.push(ln);
  }
  return { cues, warns };
}
function pAss(s) {
  const m = String(s).trim().match(/(\d{1,3}):(\d{2}):(\d{2})[.:](\d{2,3})/);
  if (!m) return null;
  return toMs(+m[1], +m[2], +m[3], m[4].length === 2 ? +m[4] * 10 : +m[4]);
}
function parseASS(t) {
  const cues = [], warns = [];
  const ev = (t.replace(/\r\n?/g, "\n").split(/\[Events\]/i)[1] || "");
  let fmt = null, n = 0;
  for (const ln of ev.split("\n")) {
    const tr = ln.trim();
    if (/^Format:/i.test(tr)) { fmt = tr.replace(/^Format:/i, "").split(",").map((s) => s.trim().toLowerCase()); continue; }
    if (!/^Dialogue:/i.test(tr)) continue;
    const parts = tr.replace(/^Dialogue:/i, "").split(",");
    if (!fmt || parts.length < 3) { warns.push(t("warnBadDlg")); continue; }
    const get = (nm) => {
      const fi = fmt.indexOf(nm);
      if (fi < 0) return "";
      return nm === "text" ? parts.slice(fi).join(",") : (parts[fi] || "").trim();
    };
    const s = pAss(get("start")), e = pAss(get("end"));
    if (s == null || e == null) { warns.push(t("warnBadTcAss")); continue; }
    n++;
    const rawA = get("text");
    cues.push({ index: n, startMs: s, endMs: e, text: cleanS(rawA.replace(/\\N/g, "\n").replace(/\\n/g, "\n")), italic: /<\s*i[\s>]/i.test(rawA) || /\\i1/i.test(rawA), posTop: /\\an[789](?!\d)/i.test(rawA) });
  }
  return { cues, warns };
}

function detectAuthor(text, fn) {
  const all = String(text).replace(/\r\n?/g, "\n").split("\n");
  const norm = (s) => String(s ?? "").replace(/[\u200e\u200f\ufeff\u200b]/g, "");
  const KEY = /(перевод|переведен|адаптац|субтитр|автор|студи|редакц|синхрон|тайминг|оформлен|корректор|translat|subtitl|sync|author|caption)/i;
  const CUE_LIKE = (s) => /^\d+$/.test(s) || /\d{2}:\d{2}:\d{2}/.test(s) || /--?>/.test(s) || /^(Dialogue|Comment|NOTE|WEBVTT)/i.test(s);
  // Ключ вне скобок: «перевод с непальского» внутри […] — глоссарий в реплике, а не кредит.
  const keyHit = (s) => KEY.test(s.replace(/\[[^\]]*\]/g, " ").replace(/\([^)]*\)/g, " "));
  // Кандидат на «автор строкой ниже»: не тайминг, не нумерованный список («1. …»), не реплика («— …»).
  const nxOk = (s) => {
    if (!s) return false;
    const x = s.trim();
    return !!x && !CUE_LIKE(x) && !/^\d+[.)\]]\s/.test(x) && !/^[-–—]\s/.test(x);
  };
  const clean = (v) => v.trim()
    .replace(/[\u200e\u200f\ufeff\u200b]/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/gi, "").replace(/www\.\S+/gi, "")
    .replace(/[a-z0-9-]+\.[a-z]{2,}(?:\/\S*)?/gi, "")
    .replace(/[@#]\S+/g, '')
    .replace(/^(?:\u0441\u0442\u0443\u0434\u0438(\u044f|\u0435\u0439|\u044e|\u0438)|\u043a\u043e\u043c\u0430\u043d\u0434(\u0430|\u043e\u0439|\u0443|\u044b)|\u0433\u0440\u0443\u043f\u043f(\u0430|\u043e\u0439|\u0443|\u044b)|\u043a\u0430\u043d\u0430\u043b(\u0430|\u043e\u043c)?)\s+/i, '')
    .split(/\s*[|]\s*/)[0]
    .replace(/^[*~"'," + "."«\[(\s©ⓒ]+|[*~"'»\])\s©ⓒ]+$/g, '').replace(/[.,:;\s—–-]+$/, '')
    .replace(/\s{2,}/g, " ").slice(0, 120).trim();
  const bad = (v) => v.length < 2 || /^\d+$/.test(v) || /^\d+[.)\]]\s/.test(v) || /^(srt|vtt|ass|ssa|webvtt)$/i.test(v) || /\d{2}:\d{2}:\d{2}/.test(v) || /--?>/.test(v) || /^(\u0441\u0442\u0443\u0434\u0438(\u044f|\u0439|\u044e|\u0438)|\u0441\u0442\u0443\u0434\u0438\u0435\u0439|\u043a\u043e\u043c\u0430\u043d\u0434\u0430|\u043a\u043e\u043c\u0430\u043d\u0434\u043e\u0439|\u0433\u0440\u0443\u043f\u043f\u0430|\u0433\u0440\u0443\u043f\u043f\u043e\u0439|\u043a\u0430\u043d\u0430\u043b|\u043a\u0430\u043d\u0430\u043b\u043e\u043c|\u043a\u0430\u043d\u0430\u043b[а-яё]*|\u0442\u0433-канала?[а-яё]*)$/i.test(v);
  // Смотрим шире: начало + большой хвост, чтобы титры в конце (как cue 1918) точно попали в проверку.
  // Для больших файлов хвост 300 строк ≈ последние ~70-80 реплик.
  const edge = all.slice(0, 80).concat(all.slice(-300));
  for (let i = 0; i < edge.length; i++) {
    const raw = edge[i];
    const cands = [norm(raw)];
    const dm = norm(raw).match(/^(?:Dialogue|Comment):(?:[^,]*,){9}\s*(.*)$/i);
    if (dm) cands.push(dm[1].replace(/\\N/g, " ").replace(/\{[^}]*\}/g, ""));
    const nm = norm(raw).match(/^NOTE\s+(.*)$/i);
    if (nm) cands.push(nm[1]);
    for (const ln of cands) {
      const sm = ln.match(/^\s*(?:переведен[\u043e\u0430\u044b])\s*[\u00ab"'*„“‘‹]\s*([^»"'*“”‘’›\n\r:]{2,120})\s*[»"'*“”‘’›]?\s*:\s*(.*)$/i);
      if (sm) {
        const v1 = clean(sm[1]);
        if (!bad(v1)) return v1;
        const v2 = clean(sm[2]);
        if (!bad(v2)) return v2;
        break;
      }
      const ab = ln.match(/^\s*(?:\u043f\u0435\u0440\u0435\u0432\u0435\u0434\u0435\u043d[\u043e\u0430\u044b])\s*(?!,)[:.]?\s*[«"'*„“‘‹]?\s*([^»"'*“”‘’›:;\n\r]{2,120})\s*[»"'*“”‘’›]?\s*:?\s*$/i) ||
        ln.match(/^\s*(?:\u043f\u0435\u0440\u0435\u0432\u043e\u0434)\s+(?:\u0442\u0433-канала?[а-яё]*|\u0441\u0442\u0443\u0434\u0438[яйюеёией]+|\u043a\u043e\u043c\u0430\u043d\u0434[ауыойех]+|\u0433\u0440\u0443\u043f\u043f[ауыойех]+|\u043a\u0430\u043d\u0430\u043b[а-яё]*)\s*[«"'*„“‘‹]?\s*([^»"'*“”‘’›:;\n\r]{2,120})\s*[»"'*“”‘’›]?\s*:?\s*$/i);
      if (ab) {
        const av = clean(ab[1] || "");
        if (!bad(av) && /[A-Za-zА-Яа-яЁё]/.test(av)) return av;
      }
      // Английское «Subtitled by X» / «Translated by X» — без двоеточия, через colon-логику не ловится.
      const bym = ln.match(/^\s*(?:subtitl\w*|translated|translation|subs?|sync(?:ed|ing)?)\s+by\s*:?\s*(.+?)\s*$/i);
      if (bym) {
        const bv = clean(bym[1]);
        if (!bad(bv)) return bv;
        const nxb = (edge[i + 1] || "").trim();
        if (!bv && nxOk(nxb)) {
          const bv2 = clean(nxb);
          if (!bad(bv2)) return bv2;
        }
        break;
      }
      // Строка-кредит без автора на ней же: «Перевод ТГ-канала» / «Перевод:» — автор строкой ниже.
      if (/^\s*(?:перевод(?:\s+(?:тг-канала?[а-яё]*|студи[яйюеёией]+|команд[ауыойех]+|групп[ауыойех]+|канал[а-яё]*|фильма|сериала))?|переведен[оаяы]|субтитры|автор(?:\s+перевода)?)\s*[:.]?\s*$/i.test(ln) && KEY.test(ln)) {
        const nx0raw = (edge[i + 1] || "").trim();
        if (nxOk(nx0raw)) {
          const dm0 = norm(nx0raw).match(/^(?:Dialogue|Comment):(?:[^,]*,){9}\s*(.*)$/i);
          const nx0 = dm0 ? dm0[1].replace(/\\N/g, " ").replace(/\{[^}]*\}/g, "") : nx0raw;
          const nv0 = clean(nx0);
          if (!bad(nv0)) return nv0;
        }
        break;
      }
      // Разделитель: двоеточие/равно — без пробелов можно; дефис — только с пробелами,
      // иначе «ТГ-канала» рвётся на «Перевод ТГ» + «канала».
      let m = ln.match(/^(.{2,60}?)\s*[:=]\s*(.*)$/);
      if (!m) {
        const dd = ln.match(/^(.{2,60}?)\s+[—–-]\s+(.*)$/);
        if (dd && keyHit(dd[1])) m = dd;
      }
      if (!m || !keyHit(m[1])) continue;
      let v = clean(m[2]);
      if (bad(v)) {
      const pm = m[1].match(/(?:\u043f\u0435\u0440\u0435\u0432\u0435\u0434\u0435\u043d[\u043e\u0430\u044b])\s+([^\n\r:;]{2,120})\s*$/i);
        if (pm) {
          const pv = clean(pm[1]);
          if (!bad(pv)) return pv;
        }
        const nx = (edge[i + 1] || "").trim();
        if (nxOk(nx)) v = clean(nx);
      } else if (/[,;]\s*$/.test(m[2]) || /\bи\s*$/.test(m[2])) {
        // Список авторов разорван переносом строк: «…one inch tall,\nDARK Subs и …» — доклеиваем.
        const nx = (edge[i + 1] || "").trim();
        if (nxOk(nx)) {
          const sep = /,\s*$/.test(m[2]) ? ", " : " ";
          const glued = clean(v + sep + nx);
          if (!bad(glued)) v = glued;
        }
      }
      if (!bad(v)) return v;
      break;
    }
  }
  for (const ln of edge) {
    const cm = norm(ln).match(/^(?:[©ⓒ]|\(c\))\s*(.{2,60})$/i);
    if (cm) {
      const v = clean(cm[1].replace(/^\(c\)\s*/i, ''));
      if (!bad(v)) return v;
    }
  }
  // Раньше запасной поиск шёл только по первым 40 строкам, поэтому автор в КОНЦЕ файла
  // (как «Переведено „Cool Story Blog":» в cue 1918) никогда им не находился.
  // Теперь ищем по всему файлу.
  const hay = norm(all.join("\n"));
  const pats = [
    /переведено\s+(?:студией\s+)?["'«*]?([^\/\n\r*»"']{2,120})/i,
    /перевод\s+(?:тг-канала?[а-яё]*|студи[яйюеёией]+|команд[ауыойех]+|групп[ауыойех]+|канал[а-яё]*)\s+["'«*]?([^\/\n\r*»"']{2,120})/i,
    /(?:translated|translation|subtitl\w*|subs?|synced?|sync)\s+by\s+["'«*]?([^\/\n\r*»"']{2,120})/i,
  ];
  for (const re of pats) {
    const m = hay.match(re);
    if (m && m[1]) {
      const v = clean(m[1]);
      if (!bad(v)) return v;
    }
  }
  const base = String(fn || "").replace(/\.(srt|ass|ssa|vtt)$/i, "");
  const ps = base.split(/[\.\-_\[\]()\s]+/).filter(Boolean);
  if (ps.length >= 2) {
    const c = ps[ps.length - 1];
    if (/^[A-Za-zА-яЁё0-9]{3,24}$/.test(c) &&
      !/^(rus|ru|eng|en|sub|subs|srt|final|v\d+|fhd|hd|sd|\d{3,4}p?|s\d{1,2}e\d{1,2}|\d+x\d+|hevc|x26[45]|bluray|web-?dl|hdrip|dvdrip|bdrip)$/i.test(c) &&
      !/^\d/.test(c)) return c + t("authorFromFile");
  }
  return t("authorUnknown");
}

function isForeign(cues) {
  let cyr = 0, lat = 0;
  for (const c of cues) {
    const t = String(c.text || "").replace(/\{[^}]*\}/g, " ");
    for (const ch of t) {
      if (/[А-Яа-яЁё]/.test(ch)) cyr++;
      else if (/[A-Za-z]/.test(ch)) lat++;
    }
  }
  const n = cyr + lat;
  return n >= 30 && cyr / n < 0.15;
}

/* ---------- чужой фильм: тайминги не совпадают с остальными ---------- */
// Идея: у переводов одного фильма плотность реплик по времени почти одинаковая
// (тихие и болтливые сцены в одних местах), у разных фильмов — независимая.
// Режем общий таймлайн на 90 корзин, считаем число стартов реплик в каждой
// и сравниваем векторы корреляцией Пирсона: свой ≈ 0.7–1, чужой ≈ 0–0.3.
// Пороги консервативные, чтобы не задеть живые переводы с другим монтажом.
function timingVec(f, t0, binSize, nb) {
  const v = new Array(nb).fill(0);
  for (const c of f.cues) {
    const s = Math.min(c.startMs, c.endMs);
    let k = Math.floor((s - t0) / binSize);
    if (k < 0) k = 0;
    if (k >= nb) k = nb - 1;
    v[k]++;
  }
  return v;
}
function pearson(a, b) {
  const n = a.length;
  if (!n || b.length !== n) return 0;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma, db = b[i] - mb;
    sab += da * db; saa += da * da; sbb += db * db;
  }
  if (saa === 0 || sbb === 0) return 0;
  return sab / Math.sqrt(saa * sbb);
}
function refreshMovieFlags() {
  for (const f of S.files) f.wrongMovie = false;
  const pool = S.files.filter((f) => !f.foreign);
  if (pool.length < 2) return;
  let t0 = Infinity, t1 = -Infinity;
  for (const f of pool) {
    if (f.tech.firstStartMs < t0) t0 = f.tech.firstStartMs;
    if (f.tech.lastEndMs > t1) t1 = f.tech.lastEndMs;
  }
  if (!isFinite(t0) || !isFinite(t1) || t1 <= t0) return;
  const NB = 90, binSize = (t1 - t0) / NB;
  const vecs = pool.map((f) => timingVec(f, t0, binSize, NB));
  const n = pool.length;
  const corr = Array.from({ length: n }, () => new Array(n).fill(1));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const c = pearson(vecs[i], vecs[j]);
    corr[i][j] = c; corr[j][i] = c;
  }
  const avg = pool.map((_, i) => {
    let s = 0;
    for (let j = 0; j < n; j++) if (j !== i) s += corr[i][j];
    return s / (n - 1);
  });
  pool.forEach((f, i) => { f._movieCorr = Math.round(avg[i] * 100) / 100; });
  if (n === 2) {
    if (avg[0] < 0.35) { pool[0].wrongMovie = true; pool[1].wrongMovie = true; }
    return;
  }
  // Когерентность пула — по лучшей паре, а не по медиане. В кейсе «2 своих + 1 чужой»
  // с полностью независимым чужим медиана avg встаёт на границу (~0.495) и гасит детект,
  // хотя лучшая пара (~0.99) ясно показывает coherent-ядро. Если даже лучшая пара
  // не похожа — пул намешан, решение примет runCompare.
  let best = -Infinity;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (corr[i][j] > best) best = corr[i][j];
  if (best < 0.5) return; // все между собой не похожи — решение примет runCompare
  const maxAvg = Math.max(...avg);
  const medDur = MED(pool.map((f) => f.tech.durationMs)) || 1;
  pool.forEach((f, i) => {
    const durOff = Math.abs(f.tech.durationMs - medDur) / medDur;
    if (avg[i] < 0.35 && maxAvg - avg[i] > 0.25) f.wrongMovie = true;
    else if (avg[i] < 0.5 && durOff > 0.3) f.wrongMovie = true;
  });
  // защита от сноса большинства: чужих не может быть больше половины
  if (pool.filter((f) => f.wrongMovie).length > Math.floor(pool.length / 2)) {
    for (const f of pool) f.wrongMovie = false;
  }
}

function parseFile(name, size, buf) {
  if (size > MAX_SIZE) throw new Error(t("errTooBig", { name }));
  const d = decodeBytes(buf), text = d.text;
  if (!text || text.trim().length < 10) throw new Error(t("errEmpty", { name }));
  const format = detectFormat(text);
  if (format === "unknown") throw new Error(t("errFormat", { name }));
  const r = format === "srt" ? parseSRT(text) : format === "vtt" ? parseVTT(text) : parseASS(text);
  if (!r.cues.length) throw new Error(t("errNoCues", { name }));
  // автор: имя отдельно, «из имени файла» и «не указан» — только для показа
  let author = detectAuthor(text, name), authorFromFile = false;
  const sufRu = " (из имени файла)", sufEn = " (from file name)";
  if (author.endsWith(sufEn)) { author = author.slice(0, -sufEn.length); authorFromFile = true; }
  else if (author.endsWith(sufRu)) { author = author.slice(0, -sufRu.length); authorFromFile = true; }
  else if (author === I18N.ru.authorUnknown || author === I18N.en.authorUnknown) author = "";
  return {
    id: uid(), fileName: name, fileSize: size, format, encoding: d.enc,
    author, authorFromFile, cues: r.cues, warnings: r.warns.slice(0, 10),
    tech: analyzeTech(r.cues), foreign: isForeign(r.cues), wrongMovie: false,
  };
}
