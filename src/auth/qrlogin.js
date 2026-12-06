/**
 * 豆包扫码登录。
 *
 * 链路（实测）：
 *   1. GET  accounts.doubao.com/passport/web/get_qrcode/
 *      → data.qrcode (base64 png) / data.token / data.expire_time
 *      → 同时下发 passport_csrf_token、odin_tt，必须存进 jar
 *   2. GET  accounts.doubao.com/passport/web/check_qrconnect/?token=xxx
 *      → data.status: new / scanning / scanned / confirmed / expired / canceled
 *      → 每次都会刷新 passport_csrf_token
 *   3. 手机豆包 APP 扫码确认后，status 变 confirmed，响应同时下发登录 cookie
 *
 * 注意：整条链路必须复用同一个 cookie jar，否则 csrf 对不上。
 */
import { randomUUID } from "node:crypto";
import { CookieJar } from "./cookiejar.js";

const ACCOUNTS_BASE = "https://accounts.doubao.com";
const WWW_BASE = "https://www.doubao.com";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

/** 扫码会话内存表：token -> { jar, createdAt, expireAt, deviceId } */
const sessions = new Map();
const SESSION_TTL = 10 * 60 * 1000;

function qs(extra = {}) {
  const p = {
    aid: "1044603",
    app_name: "doubao",
    service: "https://www.doubao.com",
    sdk_version: "2.2.11-doubao.0",
    device_platform: "desktop",
    device_id: extra.device_id || String(Math.floor(Math.random() * 1e15)),
    language: "zh",
    region: "CN",
    sys_region: "CN",
    pkg_type: "release_version",
    version_code: "20800",
    next: "https://www.doubao.com/chat",
    ...extra,
  };
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v != null && v !== "") sp.set(k, String(v));
  return sp.toString();
}

function gcSessions() {
  const now = Date.now();
  for (const [k, v] of sessions) if (now - v.createdAt > SESSION_TTL) sessions.delete(k);
}

/**
 * 创建扫码会话，返回二维码。
 * @returns {{ token, qrcode, expireAt, indexUrl }}
 */
export async function createQrSession({ deviceId } = {}) {
  gcSessions();
  const jar = new CookieJar();
  const devId = deviceId || String(Math.floor(Math.random() * 1e15));

  const res = await fetch(`${ACCOUNTS_BASE}/passport/web/get_qrcode/?${qs({ device_id: devId })}`, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json, text/plain, */*",
      Referer: "https://www.doubao.com/",
      "Accept-Language": "zh-CN,zh;q=0.9",
    },
  });
  jar.absorb(res, ".doubao.com");

  const json = await res.json();
  if (json?.data?.error_code !== 0) {
    throw new Error(`获取二维码失败: ${json?.data?.description || json?.message || "unknown"}`);
  }

  const d = json.data;
  sessions.set(d.token, {
    jar,
    createdAt: Date.now(),
    expireAt: (d.expire_time || 0) * 1000 || Date.now() + 5 * 60 * 1000,
    deviceId: devId,
  });

  return {
    token: d.token,
    qrcode: d.qrcode,
    expireAt: (d.expire_time || 0) * 1000 || Date.now() + 5 * 60 * 1000,
    indexUrl: d.qrcode_index_url,
  };
}

/**
 * 轮询扫码状态。
 * @returns {{ status, cookies?, userInfo?, message }}
 */
export async function pollQrSession(token) {
  const sess = sessions.get(token);
  if (!sess) return { status: "expired", message: "扫码会话不存在或已过期，请刷新二维码" };
  if (Date.now() > sess.expireAt) {
    sessions.delete(token);
    return { status: "expired", message: "二维码已过期，请刷新" };
  }

  // 坑：轮询时若带上 passport_csrf_token，上游会判「非法请求」(error_code 2035)。
  // 实测剔除 csrf 相关 cookie 后一切正常，登录 cookie 依然会通过 Set-Cookie 下发。
  const pollCookie = sess.jar
    .toArray()
    .filter((c) => !c.name.startsWith("passport_csrf"))
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");

  const res = await fetch(
    `${ACCOUNTS_BASE}/passport/web/check_qrconnect/?${qs({ device_id: sess.deviceId, token })}`,
    {
      headers: {
        "User-Agent": UA,
        Accept: "application/json, text/plain, */*",
        Referer: "https://www.doubao.com/",
        ...(pollCookie ? { Cookie: pollCookie } : {}),
      },
    },
  );
  sess.jar.absorb(res, ".doubao.com");

  let json;
  try {
    json = await res.json();
  } catch {
    return { status: "error", message: "上游返回非 JSON" };
  }

  const d = json?.data || {};
  const status = d.status || "unknown";

  if (status === "new" || status === "scanning" || status === "scanned") {
    return { status, message: d.description || "" };
  }

  if (status === "expired") {
    sessions.delete(token);
    return { status: "expired", message: "二维码已过期，请刷新" };
  }

  if (status === "canceled" || status === "refused") {
    sessions.delete(token);
    return { status: "canceled", message: "已取消登录" };
  }

  // 确认登录：捞登录态
  if (status === "confirmed" || status === "success" || d.error_code === 0) {
    // 有些情况下 redirect_url 里才带真正的登录 cookie
    if (d.redirect_url) {
      try {
        const r2 = await fetch(d.redirect_url, {
          headers: { "User-Agent": UA, Cookie: sess.jar.header() },
          redirect: "manual",
        });
        sess.jar.absorb(r2, ".doubao.com");
      } catch {}
    }

    if (!sess.jar.hasSession()) {
      // 再试一次：直接用 jar 访问主站，让服务端补发
      try {
        const r3 = await fetch(`${WWW_BASE}/chat/`, {
          headers: { "User-Agent": UA, Cookie: sess.jar.header() },
          redirect: "manual",
        });
        sess.jar.absorb(r3, ".doubao.com");
      } catch {}
    }

    if (!sess.jar.hasSession()) {
      return {
        status: "confirmed_no_cookie",
        message: "扫码已确认，但没拿到登录态，请重试或改用凭证导入",
      };
    }

    sessions.delete(token);
    return {
      status: "success",
      cookies: sess.jar.toArray(),
      deviceId: sess.deviceId,
    };
  }

  return { status, message: d.description || "" };
}

/** 用 cookie 查账号信息，顺便验证登录态 */
export async function fetchUserInfo(cookies) {
  const jar = new CookieJar(cookies);
  // 同上：csrf cookie 会让上游判定非法请求
  const clean = jar
    .toArray()
    .filter((c) => !c.name.startsWith("passport_csrf"))
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  const res = await fetch(
    `${ACCOUNTS_BASE}/passport/account/info/v2/?${qs({
      account_sdk_source: "web",
      sdk_version: "2.2.11-doubao.0",
    })}`,
    { headers: { "User-Agent": UA, Cookie: clean, Referer: "https://www.doubao.com/" } },
  );
  const json = await res.json().catch(() => null);
  if (!json?.data) return null;
  const d = json.data;
  return {
    uid: d.user_id_str || d.user_id || null,
    name: d.screen_name || d.name || null,
    avatar: d.avatar_url || null,
  };
}
