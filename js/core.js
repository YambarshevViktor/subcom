/* SubCompare · core: helpers, constants, global state (loads first) */
/* Сравнение субтитров · мини-версия. Всё локально, без зависимостей. */
"use strict";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/* Целые числа с группировкой разрядов неразрывным пробелом: 14469 → 14 469.
   ru — пробел-неразрывник (U+00A0), en — запятая. Для процентов/дробей не применять. */
function fmtInt(n) {
  const v = Math.round(Number(n) || 0);
  const neg = v < 0 ? "-" : "";
  const digits = String(Math.abs(v));
  const sep = (typeof S !== "undefined" && S.lang === "en") ? "," : " ";
  return neg + digits.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}
const MAX_FILES = 10;
const MAX_SIZE = 20 * 1024 * 1024;
const EPS_MS = 350;          // допуск при склейке групп по времени
const SEG_MAX_MS = 15000;   // гибрид: длинные цепочки режем на куски по 15 сек
const MAX_CPS = 25, MAX_LINE = 42, MIN_DUR = 800, MAX_DUR = 8000;

const MAX_SHIFT_MS = 30000;  // поиск глобального сдвига релиза ±30 с
const VIEWER_W_TECH = 0.3, VIEWER_W_SENSE = 0.7; // «к просмотру» = техника*0.3 + смысл*0.7
const VIEWER_TECH_CAP = 3;   // вето: viewer не выше tech + 3 (нечитаемое не спасает смысл)
const FLICK_AVG_MS = 2000;   // показ: средняя длительность (в оценку не идёт, см. quality.js)
const FLICK_SHORT_MS = 1200, FLICK_SHORT_PCT = 0.15; // показ: доля реплик короче 1.2 с
const FLICK_CHARS = 30, FLICK_CHARS_PCT = 0.5; // показ: доля реплик короче 30 знаков (фильм >60 мин)
const FLICK_LONG_FILM_MS = 3600000;
const COV_SAT = 0.5;         // насыщение покрытия: слов >= половины медианы = отрезок засчитан

const S = { original: null, files: [], lang: "ru" };
const uid = () => Math.random().toString(36).slice(2, 10);
