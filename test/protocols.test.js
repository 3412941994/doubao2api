import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

// 用临时数据目录，避免污染真实 data/
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dob-test-"));
process.env.DOB_DATA_DIR = tmpDir;

const { responsesToMessages, anthropicToMessages } = await import("../src/protocols/core.js");
const { CookieJar, parseSetCookie } = await import("../src/auth/cookiejar.js");
const { createKey, verifyKey, listKeys, deleteKey, recordUsage } = await import("../src/store/apikeys.js");

// ---------- OpenAI Responses 输入转换 ----------

test("responsesToMessages: 纯字符串", () => {
  const m = responsesToMessages({ input: "你好" });
  assert.deepEqual(m, [{ role: "user", content: "你好" }]);
});

test("responsesToMessages: instructions 变 system", () => {
  const m = responsesToMessages({ instructions: "你是助手", input: "hi" });
  assert.equal(m[0].role, "system");
  assert.equal(m[0].content, "你是助手");
});

test("responsesToMessages: 数组输入", () => {
  const m = responsesToMessages({
    input: [
      { role: "user", content: "第一轮" },
      { role: "assistant", content: "回复" },
      { role: "user", content: [{ type: "input_text", text: "第二轮" }] },
    ],
  });
  assert.equal(m.length, 3);
  assert.equal(m[2].content, "第二轮");
});

// ---------- Anthropic 输入转换 ----------

test("anthropicToMessages: system 字符串", () => {
  const m = anthropicToMessages({ system: "规则", messages: [{ role: "user", content: "你好" }] });
  assert.equal(m[0].role, "system");
  assert.equal(m[0].content, "规则");
  assert.equal(m[1].content, "你好");
});

test("anthropicToMessages: content 数组", () => {
  const m = anthropicToMessages({
    messages: [{ role: "user", content: [{ type: "text", text: "看这个" }, { type: "image", source: {} }] }],
  });
  assert.match(m[0].content, /看这个/);
  assert.match(m[0].content, /\[图片\]/);
});

test("anthropicToMessages: system 数组", () => {
  const m = anthropicToMessages({
    system: [{ type: "text", text: "A" }, { type: "text", text: "B" }],
    messages: [{ role: "user", content: "x" }],
  });
  assert.equal(m[0].content, "A\nB");
});

// ---------- cookie jar ----------

test("parseSetCookie: 基本属性", () => {
  const c = parseSetCookie("sessionid=abc123; Path=/; Domain=.doubao.com; HttpOnly; Secure; Max-Age=3600");
  assert.equal(c.name, "sessionid");
  assert.equal(c.value, "abc123");
  assert.equal(c.domain, ".doubao.com");
  assert.equal(c.httpOnly, true);
  assert.equal(c.secure, true);
  assert.ok(c.expires > Date.now());
});

test("parseSetCookie: Max-Age=0 表示删除", () => {
  const c = parseSetCookie("reg-store-region=; Path=/; Max-Age=0");
  assert.equal(c.expires, 0);
});

test("CookieJar: set/get/header", () => {
  const jar = new CookieJar();
  jar.set({ name: "a", value: "1" });
  jar.set({ name: "b", value: "2" });
  assert.equal(jar.get("a"), "1");
  assert.equal(jar.header(), "a=1; b=2");
});

test("CookieJar: hasSession 判定", () => {
  const jar = new CookieJar();
  assert.equal(jar.hasSession(), false);
  jar.set({ name: "sessionid", value: "x" });
  assert.equal(jar.hasSession(), true);
});

test("CookieJar: 吸收 Set-Cookie 数组", () => {
  const jar = new CookieJar();
  const fakeRes = {
    headers: {
      getSetCookie: () => ["x=1; Path=/", "y=2; Path=/"],
    },
  };
  jar.absorb(fakeRes);
  assert.equal(jar.get("x"), "1");
  assert.equal(jar.get("y"), "2");
});

test("CookieJar: 删除标记会移除 cookie", () => {
  const jar = new CookieJar();
  jar.set({ name: "x", value: "1" });
  jar.absorb({ headers: { getSetCookie: () => ["x=; Max-Age=0"] } });
  assert.equal(jar.get("x"), undefined);
});

// ---------- API Key ----------

test("API Key: 生成后可校验", () => {
  const k = createKey({ name: "t1" });
  assert.match(k.key, /^sk-dob-/);
  const v = verifyKey(k.key);
  assert.equal(v.ok, true);
  assert.equal(v.record.name, "t1");
});

test("API Key: 错误 key 校验失败", () => {
  assert.equal(verifyKey("sk-dob-wrong").ok, false);
  assert.equal(verifyKey("").ok, false);
});

test("API Key: 列表不含明文与哈希", () => {
  const keys = listKeys();
  assert.ok(keys.length > 0);
  for (const k of keys) {
    assert.equal(k.key, undefined);
    assert.equal(k.keyHash, undefined);
    assert.ok(k.masked);
  }
});

test("API Key: 使用计数", () => {
  const k = createKey({ name: "t2" });
  recordUsage(k.id);
  recordUsage(k.id);
  const found = listKeys().find((x) => x.id === k.id);
  assert.equal(found.usageCount, 2);
});

test("API Key: 删除后失效", () => {
  const k = createKey({ name: "t3" });
  deleteKey(k.id);
  assert.equal(verifyKey(k.key).ok, false);
});

test("API Key: 每日额度超限", () => {
  const k = createKey({ name: "t4", quotaPerDay: 2 });
  assert.equal(recordUsage(k.id).over, false);
  assert.equal(recordUsage(k.id).over, false);
  assert.equal(recordUsage(k.id).over, true);
});
