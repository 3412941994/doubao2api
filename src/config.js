import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "..");
export const DATA_DIR = process.env.DOB_DATA_DIR || path.join(ROOT, "data");

function readJson(p, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function parseBool(envVal, fallback) {
  if (envVal === undefined || envVal === null || envVal === "") return Boolean(fallback);
  const s = String(envVal).trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(s)) return false;
  if (["1", "true", "yes", "on"].includes(s)) return true;
  return Boolean(fallback);
}

function parseIntOpt(envVal, fileVal, fallback, { min = 0 } = {}) {
  const raw = envVal !== undefined && envVal !== null && envVal !== "" ? envVal : fileVal;
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.floor(n));
}

const fileCfg = readJson(path.join(DATA_DIR, "config.json"), {}) || {};

const cfg = {
  // 服务监听
  host: process.env.DOB_HOST || fileCfg.host || "127.0.0.1",
  port: Number(process.env.DOB_PORT || fileCfg.port || 8787),

  // 管理台口令（首次启动自动生成并写回 data/config.json）
  adminPassword: process.env.DOB_ADMIN_PASSWORD || fileCfg.adminPassword || null,

  // 上游
  baseUrl: process.env.DOB_BASE_URL || fileCfg.baseUrl || "https://www.doubao.com",
  botId: process.env.DOB_BOT_ID || fileCfg.botId || "7338286299411103781",

  // 默认模型
  defaultModel: process.env.DOB_DEFAULT_MODEL || fileCfg.defaultModel || "person-deepseek-v4-1-flash-261017",
  defaultReasoningEffort: Number(process.env.DOB_REASONING || fileCfg.defaultReasoningEffort || 5),

  // 请求超时
  requestTimeoutMs: Number(process.env.DOB_TIMEOUT_MS || fileCfg.requestTimeoutMs || 300000),

  // cookie 保活：每隔多久探一次登录态（0 = 关闭）
  keepAliveIntervalMs: Number(process.env.DOB_KEEPALIVE_MS ?? fileCfg.keepAliveIntervalMs ?? 30 * 60 * 1000),

  // 对话结束后自动删除豆包侧新建的临时会话，避免污染豆包工作历史记录（默认开启）
  autoDeleteConversation: parseBool(process.env.DOB_AUTO_DELETE_CONVERSATION, fileCfg.autoDeleteConversation ?? true),

  // 单账号最大并发数（默认 1，避免高并发触发风控）
  maxConcurrencyPerAccount: parseIntOpt(process.env.DOB_MAX_CONCURRENCY, fileCfg.maxConcurrencyPerAccount, 1, { min: 1 }),

  // 可重试错误（频控/网络抖动）的最大重试次数（默认 2）
  maxRetries: parseIntOpt(process.env.DOB_MAX_RETRIES, fileCfg.maxRetries, 2, { min: 0 }),

  logLevel: process.env.DOB_LOG_LEVEL || fileCfg.logLevel || "info",

  dataDir: DATA_DIR,
};

export const PATHS = {
  accounts: path.join(DATA_DIR, "accounts.json"),
  apikeys: path.join(DATA_DIR, "apikeys.json"),
  settings: path.join(DATA_DIR, "settings.json"),
  modelsCache: path.join(DATA_DIR, "models.cache.json"),
  config: path.join(DATA_DIR, "config.json"),
  legacyCookies: path.join(DATA_DIR, "cookies.json"),
  legacyIdentity: path.join(DATA_DIR, "identity.json"),
};

export function loadModelCache() {
  return readJson(PATHS.modelsCache, null);
}

export function saveModelCache(models) {
  ensureDir(DATA_DIR);
  fs.writeFileSync(PATHS.modelsCache, JSON.stringify({ savedAt: Date.now(), models }, null, 2));
}

export function ensureDataDir() {
  ensureDir(DATA_DIR);
}

export function loadConfigFile() {
  return readJson(PATHS.config, {}) || {};
}

export function saveConfigFile(patch) {
  ensureDir(DATA_DIR);
  const cur = loadConfigFile();
  const next = { ...cur, ...patch };
  fs.writeFileSync(PATHS.config, JSON.stringify(next, null, 2));
  return next;
}

export const config = cfg;
export { readJson };
