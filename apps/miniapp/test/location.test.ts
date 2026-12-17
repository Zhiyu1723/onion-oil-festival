import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  getGrantedCurrentLocation,
  openLocationNavigation
} from "../miniprogram/utils/location.js";

const globalWithWx = globalThis as { wx?: unknown };
const originalWx = globalWithWx.wx;

afterEach(() => {
  if (originalWx === undefined) {
    delete globalWithWx.wx;
  } else {
    globalWithWx.wx = originalWx;
  }
});

test("openLocationNavigation 合法坐标会调用 wx.openLocation 打开导航", () => {
  const opened: Array<Record<string, unknown>> = [];
  globalWithWx.wx = {
    openLocation(options: Record<string, unknown>) {
      opened.push(options);
    },
    showToast() {
      // 不应走到失败分支
    }
  };

  const ok = openLocationNavigation({
    latitude: 40.001463,
    longitude: 116.324171,
    name: "一教",
    address: "一教"
  });

  assert.equal(ok, true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0]?.name, "一教");
  assert.equal(opened[0]?.latitude, 40.001463);
  assert.equal(opened[0]?.scale, 18);
});

test("openLocationNavigation 拒绝 (0,0) 与空坐标，不打开导航", () => {
  let openedCount = 0;
  globalWithWx.wx = {
    openLocation() {
      openedCount += 1;
    },
    showToast() {
      // 不应被调用
    }
  };

  assert.equal(
    openLocationNavigation({ latitude: 0, longitude: 0, name: "null-island" }),
    false
  );
  assert.equal(
    openLocationNavigation({ latitude: null, longitude: null, name: "无坐标" }),
    false
  );
  assert.equal(openedCount, 0, "坐标不可用时不应把 (0,0) 当成目的地");
});

test("getGrantedCurrentLocation 未授权时安静返回 null，不触发授权或定位", async () => {
  let getLocationCalled = false;
  globalWithWx.wx = {
    getSetting(options: {
      success: (setting: { authSetting: Record<string, boolean> }) => void;
    }) {
      options.success({ authSetting: {} });
    },
    getLocation() {
      getLocationCalled = true;
    }
  };

  assert.equal(await getGrantedCurrentLocation(), null);
  assert.equal(getLocationCalled, false);
});

test("getGrantedCurrentLocation 已授权时返回当前位置", async () => {
  globalWithWx.wx = {
    getSetting(options: {
      success: (setting: { authSetting: Record<string, boolean> }) => void;
    }) {
      options.success({ authSetting: { "scope.userLocation": true } });
    },
    getLocation(options: {
      success: (result: { latitude: number; longitude: number }) => void;
    }) {
      options.success({ latitude: 40.001463, longitude: 116.324171 });
    }
  };

  const location = await getGrantedCurrentLocation();
  assert.equal(location?.latitude, 40.001463);
  assert.equal(location?.longitude, 116.324171);
});
