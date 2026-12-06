// 用 CDP 打开本地页面并截图
import fs from "node:fs";

const url = process.argv[2] || "http://127.0.0.1:8787/";
const out = process.argv[3] || ".tmp/shot.png";
const waitMs = Number(process.argv[4] || 3000);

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
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
});
await new Promise((r) => ws.addEventListener("open", r));

const ctx = await send("Target.createBrowserContext", { disposeOnDetach: false });
const t = await send("Target.createTarget", { url: "about:blank", browserContextId: ctx.browserContextId });
const att = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
const sid = att.sessionId;

await send("Page.enable", {}, sid);
await send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 950, deviceScaleFactor: 1, mobile: false }, sid);
await send("Page.navigate", { url }, sid);
await new Promise((r) => setTimeout(r, waitMs));

const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sid);
fs.writeFileSync(out, Buffer.from(shot.data, "base64"));
console.log("saved", out);

// 顺手把控制台错误打出来
const st = await send("Runtime.evaluate", { expression: "JSON.stringify({title:document.title, body:document.body.innerText.slice(0,200)})", returnByValue: true }, sid);
console.log(st.result?.value);

await send("Target.closeTarget", { targetId: t.targetId });
await send("Target.disposeBrowserContext", { browserContextId: ctx.browserContextId }).catch(() => {});
ws.close();
