// 登录后截图（新版：用户名 + 密码）
import fs from "node:fs";

const out = process.argv[2] || "../.tmp/admin.png";
const port = process.argv[3] || "8787";
const hash = process.argv[4] || "";
const vw = Number(process.argv[5] || 1100);
const vh = Number(process.argv[6] || 1100);
const username = process.env.DOB_SHOT_USER || "admin";
const password = process.env.DOB_SHOT_PASS || "";

if (!password) {
  console.error("需要设置 DOB_SHOT_PASS 环境变量");
  process.exit(1);
}

const loginRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username, password }),
});
const setCookie = loginRes.headers.getSetCookie?.() || [];
const loginJson = await loginRes.json().catch(() => ({}));
if (!loginJson.ok) {
  console.error("登录失败:", JSON.stringify(loginJson));
  process.exit(1);
}
const m = setCookie.join(";").match(/dob_session=([^;]+)/);
const token = m ? decodeURIComponent(m[1]) : null;
console.log("logged in as", loginJson.user?.username, "role", loginJson.user?.role);

const ver = await (await fetch("http://127.0.0.1:9222/json/version")).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
function send(method, params = {}, sessionId) {
  const msgId = ++id;
  ws.send(JSON.stringify({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((res, rej) => {
    pending.set(msgId, { res, rej });
    setTimeout(() => { if (pending.has(msgId)) { pending.delete(msgId); rej(new Error("timeout " + method)); } }, 30000);
  });
}
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  }
});
await new Promise((r) => ws.addEventListener("open", r));

const ctx = await send("Target.createBrowserContext", { disposeOnDetach: false });
const t = await send("Target.createTarget", { url: "about:blank", browserContextId: ctx.browserContextId });
const att = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
const sid = att.sessionId;

await send("Page.enable", {}, sid);
await send("Network.enable", {}, sid);
if (token) {
  await send("Network.setCookie", { name: "dob_session", value: token, domain: "127.0.0.1", path: "/", httpOnly: false }, sid);
}
await send("Emulation.setDeviceMetricsOverride", { width: vw, height: vh, deviceScaleFactor: 1, mobile: vw < 600 }, sid);
await send("Page.navigate", { url: `http://127.0.0.1:${port}/${hash}` }, sid);
await new Promise((r) => setTimeout(r, 4500));

const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: vw >= 600 }, sid);
fs.writeFileSync(out, Buffer.from(shot.data, "base64"));
console.log("saved", out);

const st = await send("Runtime.evaluate", {
  expression: "JSON.stringify({body:document.body.innerText.slice(0,300)})",
  returnByValue: true,
}, sid);
console.log(st.result?.value);

await send("Target.closeTarget", { targetId: t.targetId });
await send("Target.disposeBrowserContext", { browserContextId: ctx.browserContextId }).catch(() => {});
ws.close();
