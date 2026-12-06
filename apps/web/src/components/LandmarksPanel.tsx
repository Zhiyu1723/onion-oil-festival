import { useMemo, useState } from "react";
import {
  createAdminLandmark,
  deleteAdminLandmark,
  updateAdminLandmark
} from "../admin-api";
import type { AdminLandmark, AdminLandmarkInput } from "../admin-types";

/**
 * 校园地点字典的编辑面板。
 *
 * ## 这个面板为什么存在
 *
 * 地点字典原先只是 `apps/api/src/landmarks.ts` 里的一份常量数组。
 * 线上发现某个地点坐标偏了、或者漏了一栋楼，只能改源码 → 重新打包 →
 * 上传云托管。而校园地点本身是**运营数据**（新楼启用、旧楼改名、
 * 食堂换招牌），它不该等程序员发版。
 *
 * 现在它落在 `landmarks` 表里，这个面板就是它的编辑界面。
 * 改完立刻生效，活过重新部署，不需要重启服务。
 *
 * ## 坐标为什么要手填
 *
 * 本来想做「在地图上点一下」，但浏览器里没有免费的地图可用：
 * `wx.chooseLocation` 是小程序 API；腾讯/高德的地图 JS API 都要 Key 与配额。
 * 所以这里用两个数字输入框，配一条**可点击复制**的坐标文本 ——
 * 管理员从高德网页上查到坐标后粘进来，是最省事也最不容易出错的路径。
 */

/** 坐标输入的合法性检查。与服务端的校园包围盒保持一致。 */
const CAMPUS_BOUNDS = {
  minLatitude: 39.9,
  maxLatitude: 40.1,
  minLongitude: 116.2,
  maxLongitude: 116.5
};

interface FormState {
  /** 编辑中的既有地点 id；为空表示新增。 */
  id: string | null;
  name: string;
  zone: string;
  latitude: string;
  longitude: string;
  /** 逗号分隔；中文逗号也接受，管理员很可能用中文输入法。 */
  aliases: string;
}

const EMPTY_FORM: FormState = {
  id: null,
  name: "",
  zone: "教学区",
  latitude: "",
  longitude: "",
  aliases: ""
};

/**
 * 常见区域。
 *
 * 用 datalist 而不是下拉框：既给出一致的建议（避免「校门区」「校门」
 * 这种同义不同字的写法把分区搞乱），又允许管理员填一个新区域 ——
 * 校园在变，硬编码的封闭集合迟早会挡路。
 */
const ZONE_SUGGESTIONS = [
  "教学区",
  "生活区",
  "图书馆区",
  "体育区",
  "校门区",
  "老区"
];

function toForm(landmark: AdminLandmark): FormState {
  return {
    id: landmark.id,
    name: landmark.name,
    zone: landmark.zone,
    latitude: String(landmark.latitude),
    longitude: String(landmark.longitude),
    aliases: landmark.aliases.join("，")
  };
}

function parseAliases(text: string): string[] {
  return text
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 校验表单，返回错误文案或 null。
 *
 * 前端校验只是**提前给出可读的提示**，真正的把关在服务端
 * （它会跑同一套校园包围盒校验）。两边都做是有意的：
 * 只有前端 → 绕过页面就能写脏数据；只有服务端 → 管理员要等一次
 * 往返才知道哪里填错了。
 */
function validate(form: FormState): string | null {
  if (form.name.trim().length < 2) return "地点名至少 2 个字";
  if (form.zone.trim().length < 2) return "请填写所属区域";

  const latitude = Number(form.latitude);
  const longitude = Number(form.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return "经纬度都要填数字";
  }
  if (latitude === 0 && longitude === 0) {
    return "（0, 0）是定位失败的值，请填真实坐标";
  }
  if (
    latitude < CAMPUS_BOUNDS.minLatitude ||
    latitude > CAMPUS_BOUNDS.maxLatitude ||
    longitude < CAMPUS_BOUNDS.minLongitude ||
    longitude > CAMPUS_BOUNDS.maxLongitude
  ) {
    return "坐标超出校园范围，请检查是否填成了别的城市";
  }
  return null;
}

function toInput(form: FormState): AdminLandmarkInput {
  return {
    name: form.name.trim(),
    zone: form.zone.trim(),
    aliases: parseAliases(form.aliases),
    latitude: Number(form.latitude),
    longitude: Number(form.longitude)
  };
}

export function LandmarksPanel({
  landmarks,
  run
}: {
  landmarks: AdminLandmark[];
  run: (action: () => Promise<void>, successText: string) => Promise<void>;
}) {
  const [form, setForm] = useState<FormState | null>(null);
  const [keyword, setKeyword] = useState("");
  const [formError, setFormError] = useState("");

  /*
   * 本地即时筛选，不再走一次接口。
   *
   * 字典只有几十到上百条，一次全量读进内存比每次输入都发请求快得多，
   * 也不会因为打字快而把请求打乱。等字典大到几千条时再换服务端搜索。
   */
  const visible = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    if (!needle) return landmarks;
    return landmarks.filter((landmark) => {
      const haystack = [landmark.name, landmark.zone, ...landmark.aliases]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [landmarks, keyword]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;

    const problem = validate(form);
    if (problem) {
      setFormError(problem);
      return;
    }
    setFormError("");

    const input = toInput(form);
    const editingId = form.id;
    await run(
      async () => {
        if (editingId) {
          await updateAdminLandmark(editingId, input);
        } else {
          await createAdminLandmark(input);
        }
      },
      editingId ? "已保存地点修改" : "已新增地点"
    );
    setForm(null);
  }

  return (
    <section className="admin-panel">
      <div className="landmark-toolbar">
        <input
          className="admin-input landmark-search"
          type="search"
          value={keyword}
          placeholder="搜索地点名、别名或区域"
          onChange={(event) => setKeyword(event.target.value)}
        />
        <button
          type="button"
          className="admin-button admin-button--primary"
          onClick={() => {
            setFormError("");
            setForm({ ...EMPTY_FORM });
          }}
        >
          新增地点
        </button>
      </div>

      <p className="admin-field__hint admin-field__hint--standalone">
        这里维护的是「用户填了地名 → 自动匹配坐标」用的字典。改动立刻生效，
        也会活过重新部署。共 {landmarks.length} 个地点
        {keyword.trim() ? `，匹配到 ${visible.length} 个` : ""}。
      </p>

      {form ? (
        <form className="landmark-form" onSubmit={submit}>
          <h3 className="landmark-form__title">
            {form.id ? `编辑「${form.name}」` : "新增地点"}
          </h3>

          <div className="landmark-form__grid">
            <label className="admin-field">
              <span className="admin-field__label">地点名</span>
              <input
                className="admin-input"
                value={form.name}
                placeholder="例如：第六教学楼"
                onChange={(event) =>
                  setForm({ ...form, name: event.target.value })
                }
              />
            </label>

            <label className="admin-field">
              <span className="admin-field__label">所属区域</span>
              <input
                className="admin-input"
                list="landmark-zones"
                value={form.zone}
                onChange={(event) =>
                  setForm({ ...form, zone: event.target.value })
                }
              />
              <datalist id="landmark-zones">
                {ZONE_SUGGESTIONS.map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
            </label>

            <label className="admin-field">
              <span className="admin-field__label">纬度（latitude）</span>
              <input
                className="admin-input"
                inputMode="decimal"
                value={form.latitude}
                placeholder="40.0033"
                onChange={(event) =>
                  setForm({ ...form, latitude: event.target.value })
                }
              />
            </label>

            <label className="admin-field">
              <span className="admin-field__label">经度（longitude）</span>
              <input
                className="admin-input"
                inputMode="decimal"
                value={form.longitude}
                placeholder="116.3264"
                onChange={(event) =>
                  setForm({ ...form, longitude: event.target.value })
                }
              />
            </label>
          </div>

          <label className="admin-field">
            <span className="admin-field__label">别名（可选）</span>
            <input
              className="admin-input"
              value={form.aliases}
              placeholder="用逗号分隔，例如：六教，六号楼"
              onChange={(event) =>
                setForm({ ...form, aliases: event.target.value })
              }
            />
            <span className="admin-field__hint">
              用户可能输入的各种写法。多写几个常见叫法，命中率会明显提高。
            </span>
          </label>

          {formError ? (
            <p className="admin-alert admin-alert--error">{formError}</p>
          ) : null}

          <div className="landmark-form__actions">
            <button
              type="submit"
              className="admin-button admin-button--primary"
            >
              保存
            </button>
            <button
              type="button"
              className="admin-button"
              onClick={() => {
                setForm(null);
                setFormError("");
              }}
            >
              取消
            </button>
          </div>
        </form>
      ) : null}

      {visible.length === 0 ? (
        <p className="admin-muted">
          {landmarks.length === 0
            ? "字典是空的。服务端启动时会自动把内置地点补进来，若一直为空请检查数据库。"
            : "没有匹配的地点。"}
        </p>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>地点名</th>
                <th>区域</th>
                <th>坐标</th>
                <th>别名</th>
                <th>来源</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {visible.map((landmark) => (
                <tr key={landmark.id}>
                  <td>
                    <strong>{landmark.name}</strong>
                    <span className="landmark-id">{landmark.id}</span>
                  </td>
                  <td>{landmark.zone}</td>
                  <td className="landmark-coords">
                    {landmark.latitude.toFixed(4)},{" "}
                    {landmark.longitude.toFixed(4)}
                  </td>
                  <td className="landmark-aliases">
                    {landmark.aliases.length > 0
                      ? landmark.aliases.join("、")
                      : "—"}
                  </td>
                  <td>
                    <span
                      className={`admin-badge admin-badge--${
                        landmark.source === "admin" ? "contacted" : "open"
                      }`}
                    >
                      {landmark.source === "admin" ? "已修改" : "默认"}
                    </span>
                  </td>
                  <td className="landmark-actions">
                    <button
                      type="button"
                      className="admin-button admin-button--sm"
                      onClick={() => {
                        setFormError("");
                        setForm(toForm(landmark));
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="admin-button admin-button--sm admin-button--danger"
                      onClick={() => {
                        /*
                         * 删除做成软删除（服务端写墓碑），所以这里
                         * 不需要「确定要删吗」的二次确认打断操作 ——
                         * 误删可以在数据库层面恢复，重新加一遍也很快。
                         *
                         * 但要让管理员知道它去哪了，避免以为删不掉。
                         */
                        void run(
                          () =>
                            deleteAdminLandmark(landmark.id).then(
                              () => undefined
                            ),
                          `已删除「${landmark.name}」（可在数据库中恢复）`
                        );
                      }}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
