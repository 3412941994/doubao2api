import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, test } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dob-models-test-"));
process.env.DOB_DATA_DIR = dataDir;

const { PATHS } = await import("../src/config.js");
const { upsertAccount } = await import("../src/store/accounts.js");
const { BUILTIN_MODELS, listModels } = await import("../src/upstream/models.js");

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
upsertAccount({
  cookies: [{ name: "sessionid", value: "test-session" }],
  identity: { deviceId: "123", userAgent: "test" },
});

test("listModels: 冷启动合并刷新，优先读取内存，刷新失败后可再次尝试", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({
    data: {
      entry_list: [{
        active_switch_conf: { menu_conf: { item_list: [{ model_item_key: "model-test", name: "测试模型", item_id: 5 }] } },
      }],
    },
  }));
  const [regular, forced] = await Promise.all([listModels(), listModels({ force: true })]);
  assert.equal(upstream.mock.callCount(), 1);
  assert.deepEqual(regular, forced);
  assert.ok(regular.some(({ key }) => key === "model-test"));
  assert.ok(fs.existsSync(PATHS.modelsCache));

  fs.unlinkSync(PATHS.modelsCache);
  assert.deepEqual(await listModels(), regular);
  assert.equal(upstream.mock.callCount(), 1);

  upstream.mock.mockImplementationOnce(async () => new Response("测试上游异常", { status: 503 }));
  assert.deepEqual(await listModels({ force: true }), BUILTIN_MODELS);
  assert.deepEqual(await listModels(), regular);
  assert.deepEqual(await listModels({ force: true }), regular);
  assert.equal(upstream.mock.callCount(), 3);
});
