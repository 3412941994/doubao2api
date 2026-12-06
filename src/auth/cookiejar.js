/**
 * 极简 cookie jar。
 *
 * 扫码登录整条链路依赖 cookie 连续：get_qrcode 下发 csrf_token/odin_tt，
 * 后续轮询必须带上，否则永远拿不到登录态。
 */

export class CookieJar {
  constructor(init = []) {
    /** @type {Map<string, {name,value,domain,path,expires,httpOnly,secure}>} */
    this.map = new Map();
    for (const c of init) this.set(c);
  }

  key(c) {
    return `${c.domain || ""}|${c.path || "/"}|${c.name}`;
  }

  set(c) {
    if (!c?.name) return;
    // domain/path 必须有默认值，否则 key() 算出来的和 parseSetCookie 的不一致，删不掉
    this.map.set(this.key({ ...c, domain: c.domain || ".doubao.com", path: c.path || "/" }), {
      name: c.name,
      value: c.value ?? "",
      domain: c.domain || ".doubao.com",
      path: c.path || "/",
      expires: c.expires ?? null,
      httpOnly: !!c.httpOnly,
      secure: !!c.secure,
    });
  }

  /** 从 fetch 响应的 set-cookie 头批量吸收 */
  absorb(res, domainHint = ".doubao.com") {
    const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const line of raw) {
      const parsed = parseSetCookie(line, domainHint);
      if (!parsed) continue;
      // Max-Age=0 视为删除
      if (parsed.expires === 0) {
        this.map.delete(this.key(parsed));
        continue;
      }
      this.set(parsed);
    }
    return this;
  }

  get(name) {
    for (const c of this.map.values()) if (c.name === name) return c.value;
    return undefined;
  }

  has(name) {
    return this.get(name) !== undefined;
  }

  header() {
    return [...this.map.values()].map((c) => `${c.name}=${c.value}`).join("; ");
  }

  toArray() {
    return [...this.map.values()].map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      expires: c.expires,
      httpOnly: c.httpOnly,
      secure: c.secure,
    }));
  }

  /** 登录态关键 cookie 是否齐了 */
  hasSession() {
    return this.has("sessionid") || this.has("sessionid_ss") || this.has("sid_tt");
  }
}

/** 解析单条 Set-Cookie，返回 null 表示无效 */
export function parseSetCookie(line, domainHint = ".doubao.com") {
  if (!line || typeof line !== "string") return null;
  const parts = line.split(";").map((s) => s.trim());
  const first = parts.shift();
  const eq = first.indexOf("=");
  if (eq <= 0) return null;

  const cookie = {
    name: first.slice(0, eq).trim(),
    value: first.slice(eq + 1).trim(),
    domain: domainHint,
    path: "/",
    expires: null,
    httpOnly: false,
    secure: false,
  };

  for (const p of parts) {
    const [k, ...rest] = p.split("=");
    const key = k.toLowerCase().trim();
    const val = rest.join("=").trim();
    if (key === "domain") cookie.domain = val;
    else if (key === "path") cookie.path = val;
    else if (key === "max-age") {
      const n = Number(val);
      cookie.expires = Number.isFinite(n) ? (n <= 0 ? 0 : Date.now() + n * 1000) : null;
    } else if (key === "expires" && cookie.expires === null) {
      const t = Date.parse(val);
      cookie.expires = Number.isFinite(t) ? t : null;
    } else if (key === "httponly") cookie.httpOnly = true;
    else if (key === "secure") cookie.secure = true;
  }
  return cookie;
}
