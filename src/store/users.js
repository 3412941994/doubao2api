/**
 * 系统用户（不是豆包账号）。
 *
 * - 首次启动自动创建 admin，随机密码打印到终端
 * - 没有注册接口，新用户只能由管理员在后台添加
 * - 密码用 scrypt 加盐哈希，不存明文
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { readStore, mutateStore } from "./db.js";

const STORE = "users";

function init() {
  return { users: [] };
}

/* ---------- 密码 ---------- */

export function hashPassword(plain) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(String(plain), salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(plain, stored) {
  if (!stored || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hash] = parts;
  try {
    const calc = scryptSync(String(plain), salt, 64);
    const expect = Buffer.from(hash, "hex");
    if (calc.length !== expect.length) return false;
    return timingSafeEqual(calc, expect);
  } catch {
    return false;
  }
}

/** 生成一个够用的随机密码（去掉容易看错的字符） */
export function randomPassword(len = 14) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/* ---------- 查询 ---------- */

export function listUsers() {
  const { users } = readStore(STORE, init);
  return users.map(({ passwordHash, ...rest }) => rest);
}

export function findByUsername(username) {
  const { users } = readStore(STORE, init);
  const u = String(username || "").trim().toLowerCase();
  return users.find((x) => x.username.toLowerCase() === u) || null;
}

export function findById(id) {
  const { users } = readStore(STORE, init);
  return users.find((x) => x.id === id) || null;
}

export function countAdmins() {
  const { users } = readStore(STORE, init);
  return users.filter((u) => u.role === "admin").length;
}

/* ---------- 变更 ---------- */

export function createUser({ username, password, role = "user" }) {
  const name = String(username || "").trim();
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(name)) {
    throw new Error("用户名 3–32 位，只能包含字母、数字、下划线、点、短横线");
  }
  if (!password || String(password).length < 6) throw new Error("密码至少 6 位");
  if (findByUsername(name)) throw new Error("用户名已存在");

  const user = {
    id: randomBytes(8).toString("hex"),
    username: name,
    passwordHash: hashPassword(password),
    role: role === "admin" ? "admin" : "user",
    createdAt: Date.now(),
    lastLoginAt: null,
    mustChangePassword: false,
  };

  mutateStore(STORE, init, (state) => {
    state.users.push(user);
    return state;
  });
  return { ...user, passwordHash: undefined };
}

export function deleteUser(id) {
  const target = findById(id);
  if (!target) throw new Error("用户不存在");
  if (target.role === "admin" && countAdmins() <= 1) {
    throw new Error("至少保留一个管理员");
  }
  mutateStore(STORE, init, (state) => {
    state.users = state.users.filter((u) => u.id !== id);
    return state;
  });
}

export function setPassword(id, password) {
  if (!password || String(password).length < 6) throw new Error("密码至少 6 位");
  const hash = hashPassword(password);
  mutateStore(STORE, init, (state) => {
    const u = state.users.find((x) => x.id === id);
    if (u) u.passwordHash = hash;
    return state;
  });
}

export function touchLogin(id) {
  mutateStore(STORE, init, (state) => {
    const u = state.users.find((x) => x.id === id);
    if (u) u.lastLoginAt = Date.now();
    return state;
  });
}

export function setRole(id, role) {
  const target = findById(id);
  if (!target) throw new Error("用户不存在");
  if (target.role === "admin" && role !== "admin" && countAdmins() <= 1) {
    throw new Error("至少保留一个管理员");
  }
  mutateStore(STORE, init, (state) => {
    const u = state.users.find((x) => x.id === id);
    if (u) u.role = role === "admin" ? "admin" : "user";
    return state;
  });
}

/**
 * 确保有管理员账号。
 * @returns {{ created: boolean, username?: string, password?: string }}
 */
export function ensureAdminUser() {
  const { users } = readStore(STORE, init);
  if (users.some((u) => u.role === "admin")) return { created: false };

  const password = randomPassword(14);
  createUser({ username: "admin", password, role: "admin" });
  return { created: true, username: "admin", password };
}
