/* SubCompare · ui: theme, info modal, uploads, wiring, startup (loads last) */
"use strict";
/* ---------- тема ---------- */
function initTheme() {
  try {
    const t = localStorage.getItem("submini-theme");
    if (t) document.documentElement.dataset.theme = t;
  } catch (e) {}
  syncThemeBtn();
}
function syncThemeBtn() {
  const dark = document.documentElement.dataset.theme !== "light";
  $("btn-theme").textContent = dark ? t("themeDark") : t("themeLight");
}
$("btn-theme").addEventListener("click", () => {
  const h = document.documentElement;
  h.dataset.theme = h.dataset.theme === "dark" ? "light" : "dark";
  try { localStorage.setItem("submini-theme", h.dataset.theme); } catch (e) {}
  syncThemeBtn();
});

/* ---------- попап «Инфо» ---------- */
function openInfo() { $("info-modal").hidden = false; try { document.body.style.overflow = "hidden"; } catch (e) {} }
function closeInfo() { $("info-modal").hidden = true; try { document.body.style.overflow = ""; } catch (e) {} }
$("btn-info").addEventListener("click", openInfo);
$("btn-info-close").addEventListener("click", closeInfo);
$("btn-info-ok").addEventListener("click", closeInfo);
document.querySelector("#info-modal [data-info-close]").addEventListener("click", closeInfo);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("info-modal").hidden) closeInfo();
});

/* ---------- загрузка файлов ---------- */
function fail(msg) { $("run-err").textContent = msg; }

async function addFiles(list, kind) {
  const arr = Array.from(list || []);
  if (!arr.length) return;
  const before = S.files.length + (S.original ? 1 : 0);
  for (const f of arr) {
    if (!/\.(srt|vtt|ass|ssa)$/i.test(f.name)) { fail(t("skipExt", { name: f.name })); continue; }
    if (kind !== "orig" && S.files.length >= MAX_FILES) { fail(t("limitMax")); break; }
    const dup = S.files.concat(S.original ? [S.original] : []).some((p) => p.fileName === f.name && p.fileSize === f.size);
    if (dup) { fail(t("dupFile", { name: f.name })); continue; }
    try {
      const buf = await f.arrayBuffer();
      const p = parseFile(f.name, f.size, buf);
      if (kind === "orig") S.original = p; else S.files.push(p);
    } catch (err) { fail(err && err.message ? err.message : String(err)); }
  }
  if (S.files.length + (S.original ? 1 : 0) !== before) invalidateReport();
  renderUploads();
}

function entryHtml(f, isOrig) {
  const te = f.tech;
  const verdict = te.overlapCount || te.highCpsCount
    ? '<span class="bad">' + esc(t("entryIssues", { o: fmtInt(te.overlapCount), c: fmtInt(te.highCpsCount) })) + "</span>"
    : '<span class="ok">' + esc(t("entryOk")) + "</span>";
  const author = !f.author
    ? '<span class="author-miss" data-edit-author="' + f.id + '" title="' + esc(t("authorMiss")) + '">' + esc(t("authorMiss")) + "</span>"
    : '<span data-edit-author="' + f.id + '" title="' + esc(t("promptAuthor")) + '">' + esc(t("authorLabel", { a: authorFull(f) })) + "</span>";
  const foreignBadge = (!isOrig && f.foreign)
    ? ' <span class="pill bad" title="' + esc(t("notRussianTitle")) + '">' + esc(t("notRussian")) + "</span>"
    : "";
  const wrongBadge = (!isOrig && !f.foreign && f.wrongMovie)
    ? ' <span class="pill bad" title="' + esc(t("wrongMovieTitle")) + '">' + esc(t("wrongMovie")) + "</span>"
    : "";
  const toOrigBtn = (!isOrig && f.foreign)
    ? '<button class="icobtn" data-toorig="' + f.id + '" title="' + esc(t("toOrigTitle")) + '">&uarr;</button>'
    : "";
  return '<div class="entry' + ((!isOrig && (f.foreign || f.wrongMovie)) ? " foreign" : "") + '"><div class="row"><div style="flex:1">' +
    '<div class="fn mono">' + esc(f.fileName) + "</div>" +
    '<div class="meta mono"><span>' + esc(f.format.toUpperCase()) + "</span><span>" + fmtSize(f.fileSize) + "</span>" +
    "<span>" + fmtInt(te.cueCount) + " " + esc(t("thLines")) + "</span><span>" + fmtDur(te.durationMs) + "</span>" +
    "<span>" + esc(f.encoding) + "</span>" + author + foreignBadge + wrongBadge + verdict + "</div>" +
    "</div>" +
    toOrigBtn + '<button class="icobtn" data-del="' + f.id + '" data-orig="' + (isOrig ? 1 : 0) + '" title="' + esc(t("delTitle")) + '">✕</button>' +
    "</div></div>";
}

function renderUploads() {
  try { refreshMovieFlags(); } catch (e) {}
  $("orig-zone").innerHTML = S.original
    ? entryHtml(S.original, true)
    : '<button class="drop drop-orig" id="drop-orig" type="button" title="' + esc(t("dropOrig")) + '" aria-label="' + esc(t("dropOrig")) + '"><span class="drop-plus">+</span></button>';
  $("files-zone").innerHTML = S.files.length
    ? S.files.map((f) => entryHtml(f, false)).join("") + '<button class="drop drop-more" id="drop-files" type="button" title="' + esc(t("dropMore")) + '" aria-label="' + esc(t("dropMore")) + '"><span class="drop-plus">+</span></button>'
    : '<button class="drop" id="drop-files" type="button">' + t("dropEmpty") + "</button>";
  $("files-count").textContent = S.files.length;
  const d1 = $("drop-orig"), d2 = $("drop-files");
  if (d1) d1.addEventListener("click", () => $("in-orig").click());
  if (d2) d2.addEventListener("click", () => $("in-files").click());
  document.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.orig === "1") S.original = null;
    else S.files = S.files.filter((f) => f.id !== b.dataset.del);
    invalidateReport();
    renderUploads();
  }));
  document.querySelectorAll("[data-edit-author]").forEach((el) => el.addEventListener("click", () => {
    const all = S.original ? [S.original].concat(S.files) : S.files;
    const f = all.find((x) => x.id === el.dataset.editAuthor);
    if (!f) return;
    const v = prompt(t("promptAuthor"), f.author || "");
    if (v == null) return;
    if (v.trim() !== f.author) {
      f.author = v.trim();
      f.authorFromFile = false;
      invalidateReport();
    }
    renderUploads();
  }));
  document.querySelectorAll("[data-toorig]").forEach((b) => b.addEventListener("click", () => {
    const f = S.files.find((x) => x.id === b.dataset.toorig);
    if (!f) return;
    f.foreign = false;
    S.original = f;
    S.files = S.files.filter((x) => x.id !== f.id);
    invalidateReport();
    renderUploads();
  }));
  $("btn-run").hidden = false; $("btn-reset").hidden = true;
}

function invalidateReport() {
  $("report").hidden = true;
  $("article").innerHTML = "";
  $("btn-run").hidden = false; $("btn-reset").hidden = true;
}

if ($("btn-add")) $("btn-add").addEventListener("click", () => $("in-files").click());
$("in-orig").addEventListener("change", (e) => { addFiles(e.target.files, "orig"); e.target.value = ""; });
$("in-files").addEventListener("change", (e) => { addFiles(e.target.files, "files"); e.target.value = ""; });

/* drag & drop */
let dragDepth = 0;
window.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("overlay").hidden = false; });
window.addEventListener("dragleave", (e) => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $("overlay").hidden = true; } });
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault(); dragDepth = 0; $("overlay").hidden = true;
  if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files, "files");
});

$("btn-run").addEventListener("click", () => runCompare(true));
$("btn-reset").addEventListener("click", () => {
  S.original = null; S.files = [];
  S._tlRepaint = null;
  $("report").hidden = true; $("article").innerHTML = "";
  fail(""); renderUploads();
});
// перекрас полосы при смене темы (canvas читает CSS-переменные)
$("btn-theme").addEventListener("click", () => {
  requestAnimationFrame(() => { if (S._tlRepaint) S._tlRepaint(); });
});

/* ---------- старт ---------- */
initLang();
applyStatic();
syncLangBtn();
initTheme();
renderUploads();
