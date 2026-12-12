import assert from "node:assert/strict";
import test from "node:test";
import {
  describeLoginMode,
  probeWechatConfiguration
} from "../src/auth.js";

/**
 * 测试里用的**合成** AppID，不是任何真实小程序的。
 *
 * 这些测试只关心「有没有读到 AppID」以及「日志里是否只露出后四位」，
 * 用真实的 AppID 没有任何额外价值，反而会把一个与账号绑定的标识散落到
 * 测试代码、文档和 `project.config.json` 里 —— 提交或公开仓库时就得逐个清。
 * 所以统一用这个全零的假值（格式与真实的一致：`wx` + 16 位）。
 */
const TEST_APPID = "wx0000000000000000";
/** 上面那个假 AppID 的后四位，日志里应当只露出这一段。 */
const TEST_APPID_SUFFIX = "0000";

test("微信登录配置探测：只填 AppID 时能看出 AppID 已生效", () => {
  // 两者都缺：开发模式，且没有可确认的 AppID。
  const empty = probeWechatConfiguration({});
  assert.equal(empty.configured, false);
  assert.equal(empty.appIdSuffix, null);

  // 只填 AppID：还没切换成微信登录，但要能确认 AppID 已被读到，
  // 否则「填了 AppID 却仍是开发模式」无从排查。
  const appIdOnly = probeWechatConfiguration({
    WX_APPID: TEST_APPID
  });
  assert.equal(appIdOnly.configured, false);
  assert.equal(appIdOnly.appIdSuffix, TEST_APPID_SUFFIX);

  // 只填 AppSecret：没有 AppID 依然不可用。
  const secretOnly = probeWechatConfiguration({ WX_APPSECRET: "secret" });
  assert.equal(secretOnly.configured, false);
  assert.equal(secretOnly.appIdSuffix, null);

  // 两者齐全：切换为真实微信登录。
  const full = probeWechatConfiguration({
    WX_APPID: TEST_APPID,
    WX_APPSECRET: "secret"
  });
  assert.equal(full.configured, true);
  assert.equal(full.appIdSuffix, TEST_APPID_SUFFIX);
});

test("微信登录配置探测：不泄漏 AppSecret，忽略空白字符", () => {
  const probe = probeWechatConfiguration({
    WX_APPID: `  ${TEST_APPID}  `,
    WX_APPSECRET: "  super-secret-value  "
  });
  assert.equal(probe.configured, true);
  assert.equal(probe.appIdSuffix, TEST_APPID_SUFFIX);

  // 返回值只包含这两个字段，绝不能带出密钥。
  assert.deepEqual(Object.keys(probe).sort(), ["appIdSuffix", "configured"]);
  assert.equal(
    JSON.stringify(probe).includes("super-secret-value"),
    false,
    "探测结果不能包含 AppSecret"
  );

  // 全空白等价于未配置。
  const blank = probeWechatConfiguration({
    WX_APPID: "   ",
    WX_APPSECRET: "   "
  });
  assert.equal(blank.configured, false);
  assert.equal(blank.appIdSuffix, null);
});

test("启动日志文案：三种配置状态都有明确说明", () => {
  // 未配置
  assert.match(describeLoginMode({}), /开发模式（未配置 WX_APPID/);

  // 只填 AppID：必须点明缺的是 AppSecret，否则无从排查
  const appIdOnly = describeLoginMode({ WX_APPID: TEST_APPID });
  assert.match(appIdOnly, /开发模式/);
  assert.match(appIdOnly, new RegExp(TEST_APPID_SUFFIX));
  assert.match(appIdOnly, /WX_APPSECRET/);

  // 配置齐全：切换为真实微信登录
  const full = describeLoginMode({
    WX_APPID: TEST_APPID,
    WX_APPSECRET: "secret"
  });
  assert.match(full, /code2Session/);
  assert.match(full, new RegExp(TEST_APPID_SUFFIX));
  assert.equal(full.includes("secret"), false, "日志不能带出 AppSecret");
});
