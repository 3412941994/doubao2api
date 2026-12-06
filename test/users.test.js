import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dob-users-"));
process.env.DOB_DATA_DIR = tmpDir;

const {
  hashPassword,
  verifyPassword,
  randomPassword,
  createUser,
  listUsers,
  findByUsername,
  deleteUser,
  setPassword,
  setRole,
  countAdmins,
  ensureAdminUser,
} = await import("../src/store/users.js");

// ---------- 密码 ----------

test("hashPassword: 不存明文，验证通过", () => {
  const h = hashPassword("secret123");
  assert.match(h, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.equal(h.includes("secret123"), false);
  assert.equal(verifyPassword("secret123", h), true);
});

test("verifyPassword: 错误密码失败", () => {
  const h = hashPassword("secret123");
  assert.equal(verifyPassword("secret124", h), false);
  assert.equal(verifyPassword("", h), false);
});

test("verifyPassword: 空/畸形哈希失败", () => {
  assert.equal(verifyPassword("x", null), false);
  assert.equal(verifyPassword("x", ""), false);
  assert.equal(verifyPassword("x", "plain$text"), false);
  assert.equal(verifyPassword("x", "scrypt$abc"), false);
});

test("hashPassword: 同一密码两次哈希不同（有盐）", () => {
  assert.notEqual(hashPassword("same"), hashPassword("same"));
});

test("randomPassword: 长度与字符集", () => {
  const p = randomPassword(14);
  assert.equal(p.length, 14);
  assert.match(p, /^[A-Za-z2-9]+$/);
  assert.notEqual(randomPassword(14), randomPassword(14));
});

// ---------- 用户 ----------

test("createUser: 创建后可查到", () => {
  const u = createUser({ username: "tester", password: "pass123", role: "user" });
  assert.equal(u.username, "tester");
  assert.equal(u.role, "user");
  assert.equal(u.passwordHash, undefined);
  assert.ok(findByUsername("tester"));
});

test("createUser: 用户名大小写不敏感去重", () => {
  assert.throws(() => createUser({ username: "TESTER", password: "pass123" }), /已存在/);
});

test("createUser: 用户名格式校验", () => {
  assert.throws(() => createUser({ username: "ab", password: "pass123" }), /用户名/);
  assert.throws(() => createUser({ username: "中文名", password: "pass123" }), /用户名/);
  assert.throws(() => createUser({ username: "a".repeat(33), password: "pass123" }), /用户名/);
});

test("createUser: 密码长度校验", () => {
  assert.throws(() => createUser({ username: "shortpwd", password: "123" }), /至少 6 位/);
});

test("listUsers: 不含密码哈希", () => {
  const users = listUsers();
  assert.ok(users.length > 0);
  for (const u of users) assert.equal(u.passwordHash, undefined);
});

test("setPassword: 改完旧密码失效", () => {
  const u = createUser({ username: "pwchange", password: "old12345" });
  setPassword(u.id, "new12345");
  const fresh = findByUsername("pwchange");
  assert.equal(verifyPassword("old12345", fresh.passwordHash), false);
  assert.equal(verifyPassword("new12345", fresh.passwordHash), true);
});

test("setRole: 提升为管理员", () => {
  const u = createUser({ username: "promote", password: "pass123" });
  setRole(u.id, "admin");
  assert.equal(findByUsername("promote").role, "admin");
});

test("deleteUser: 至少保留一个管理员", () => {
  const before = countAdmins();
  assert.ok(before >= 1);
  const admins = listUsers().filter((u) => u.role === "admin");
  // 只留一个管理员时再删应该报错
  while (countAdmins() > 1) {
    deleteUser(listUsers().filter((u) => u.role === "admin").at(-1).id);
  }
  assert.throws(() => deleteUser(admins[0].id), /至少保留一个管理员/);
});

// ---------- 首次部署 ----------

test("ensureAdminUser: 已有管理员时不再创建", () => {
  const r = ensureAdminUser();
  assert.equal(r.created, false);
});
