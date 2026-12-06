/**
 * 极简 JSON 文件存储。
 *
 * 数据量小（账号、API Key、统计），不值得上数据库。
 * 写入用「临时文件 + rename」保证原子性，读用内存缓存。
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, ensureDataDir } from "../config.js";

const cache = new Map();

function fileOf(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

export function readStore(name, fallback) {
  if (cache.has(name)) return cache.get(name);
  ensureDataDir();
  try {
    const raw = fs.readFileSync(fileOf(name), "utf8");
    const parsed = JSON.parse(raw);
    cache.set(name, parsed);
    return parsed;
  } catch {
    const init = typeof fallback === "function" ? fallback() : fallback;
    cache.set(name, init);
    return init;
  }
}

export function writeStore(name, value) {
  ensureDataDir();
  cache.set(name, value);
  const target = fileOf(name);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, target);
  return value;
}

export function mutateStore(name, fallback, fn) {
  const cur = readStore(name, fallback);
  const next = fn(cur);
  return writeStore(name, next === undefined ? cur : next);
}

/** 仅供测试清理内存缓存 */
export function clearStoreCache() {
  cache.clear();
}
