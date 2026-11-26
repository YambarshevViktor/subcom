/* SubCompare · core: helpers, constants, global state (loads first) */
/* Сравнение субтитров · мини-версия. Всё локально, без зависимостей. */
"use strict";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MAX_FILES = 10;
const MAX_SIZE = 20 * 1024 * 1024;
const EPS_MS = 350;          // допуск при склейке групп по времени
const SEG_MAX_MS = 15000;   // гибрид: длинные цепочки режем на куски по 15 сек
const MAX_CPS = 25, MAX_LINE = 42, MIN_DUR = 800, MAX_DUR = 8000;

const S = { original: null, files: [], lang: "ru" };
const uid = () => Math.random().toString(36).slice(2, 10);
