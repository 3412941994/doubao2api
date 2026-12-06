/**
 * 豆包工作 Web 端通用 query 参数。
 *
 * 这些参数几乎每个 www.doubao.com 的接口都要带，缺失会报 invalid param。
 * 其中 device_id / web_id / web_tab_id 是设备与会话标识，登录时从客户端导出。
 */

export const FIXED = {
  version_code: "20800",
  language: "zh",
  device_platform: "web",
  doubao_device_platform: "desktop",
  aid: "1044603",
  real_aid: "1044603",
  pkg_type: "release_version",
  pc_version: "2.36.11",
  doubao_pc_version: "2.36.11",
  region: "CN",
  sys_region: "CN",
  samantha_web: "1",
  web_platform: "desktop",
  "use-olympus-account": "1",
  runtime: "web",
  runtime_version: "3.45.3",
  client_platform: "pc_client",
  chromium_version: "147.0.7727.149",
  channel: "win",
  tz_name: "Asia/Shanghai",
};

/**
 * @param {object} identity  { deviceId, webId, webTabId }
 * @param {object} extra     额外参数（如 msToken）
 */
export function buildQuery(identity, extra = {}) {
  const params = {
    ...FIXED,
    device_id: identity.deviceId,
    fp: `verify_${identity.deviceId}`,
    web_id: identity.webId,
    tea_uuid: identity.deviceId,
    web_tab_id: identity.webTabId,
    ...extra,
  };
  // 去掉 undefined / null，避免拼出 "key=undefined"
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  return sp.toString();
}
