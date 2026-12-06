import { config } from "./config.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const cur = LEVELS[config.logLevel] ?? 20;

function ts() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function fmt(args) {
  return args
    .map((a) => (typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()))
    .join(" ");
}

export const log = {
  debug: (...a) => cur <= 10 && console.debug(`[${ts()}] DBG`, fmt(a)),
  info: (...a) => cur <= 20 && console.log(`[${ts()}] INF`, fmt(a)),
  warn: (...a) => cur <= 30 && console.warn(`[${ts()}] WRN`, fmt(a)),
  error: (...a) => cur <= 40 && console.error(`[${ts()}] ERR`, fmt(a)),
};
