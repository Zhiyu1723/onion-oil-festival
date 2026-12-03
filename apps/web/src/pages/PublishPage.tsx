import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createItem, uploadImage } from "../api";
import type { ItemType } from "../types";
import { CATEGORIES, compressImage, toDateTimeLocal } from "../utils";

interface PublishForm {
  type: ItemType;
  title: string;
  category: string;
  location: string;
  occurredAt: string;
  description: string;
  contactOwner: string;
}

const EMPTY_FORM: PublishForm = {
  type: "lost",
  title: "",
  category: "",
  location: "",
  occurredAt: toDateTimeLocal(new Date()),
  description: "",
  contactOwner: ""
};

export function PublishPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState<PublishForm>(EMPTY_FORM);
  const [imageDataUrl, setImageDataUrl] = useState("");
  const [imageName, setImageName] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [processingImage, setProcessingImage] = useState(false);

  const update = <K extends keyof PublishForm>(
    key: K,
    value: PublishForm[K]
  ) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const handleImage = async (file: File | undefined) => {
    if (!file) {
      setImageDataUrl("");
      setImageName("");
      return;
    }
    setProcessingImage(true);
    setError("");
    try {
      setImageDataUrl(await compressImage(file));
      setImageName(file.name);
    } catch (imageError) {
      setError(
        imageError instanceof Error ? imageError.message : "图片处理失败"
      );
    } finally {
      setProcessingImage(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      let imageUrl = "";
      if (imageDataUrl) {
        const uploaded = await uploadImage(imageDataUrl);
        imageUrl = uploaded.url;
      }

      const created = await createItem({
        ...form,
        occurredAt: new Date(form.occurredAt).toISOString(),
        imageUrls: imageUrl ? [imageUrl] : []
      });
      navigate(`/items/${created.id}`, { replace: true });
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "信息没有发布成功"
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="shell page-shell publish-page">
      <nav
        className="crumbs"
        aria-label="面包屑"
        data-role="nav"
        data-height-px="24"
        data-single-line="true"
      >
        <Link to="/">信息板</Link>
        <span aria-hidden="true">/</span>
        <span>发布信息</span>
      </nav>

      <div className="page-title">
        <p className="eyebrow">写一张清楚的信息票</p>
        <h1>把关键线索留给下一位看见的人。</h1>
        <p>
          少一点模糊描述，多一点可核对的细节。发布时间和地点会出现在公开信息板上，联系方式不会直接公开。
        </p>
      </div>

      <div className="form-layout">
        <form className="post-form" onSubmit={handleSubmit}>
          <fieldset className="type-choice">
            <legend>这是一条什么信息？</legend>
            <label className={form.type === "lost" ? "is-selected" : ""}>
              <input
                type="radio"
                name="type"
                value="lost"
                checked={form.type === "lost"}
                onChange={() => update("type", "lost")}
              />
              <span className="type-choice-glyph" aria-hidden="true">
                寻
              </span>
              <span>
                <strong>我丢了东西</strong>
                <small>发布寻物信息</small>
              </span>
            </label>
            <label className={form.type === "found" ? "is-selected" : ""}>
              <input
                type="radio"
                name="type"
                value="found"
                checked={form.type === "found"}
                onChange={() => update("type", "found")}
              />
              <span className="type-choice-glyph" aria-hidden="true">
                招
              </span>
              <span>
                <strong>我拾到了东西</strong>
                <small>发布招领信息</small>
              </span>
            </label>
          </fieldset>

          <div className="form-row">
            <label>
              <span>物品名称</span>
              <input
                required
                minLength={2}
                maxLength={80}
                value={form.title}
                onChange={(event) => update("title", event.target.value)}
                placeholder="例如：深绿色卡包"
              />
            </label>
            <label>
              <span>物品类别</span>
              <select
                required
                value={form.category}
                onChange={(event) => update("category", event.target.value)}
              >
                <option value="">请选择</option>
                {CATEGORIES.map((category) => (
                  <option value={category} key={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="form-row">
            <label>
              <span>{form.type === "lost" ? "遗失地点" : "拾获地点"}</span>
              <input
                required
                minLength={2}
                maxLength={100}
                value={form.location}
                onChange={(event) => update("location", event.target.value)}
                placeholder="尽量写清建筑、楼层或区域"
              />
            </label>
            <label>
              <span>{form.type === "lost" ? "遗失时间" : "拾获时间"}</span>
              <input
                required
                type="datetime-local"
                value={form.occurredAt}
                onChange={(event) => update("occurredAt", event.target.value)}
              />
            </label>
          </div>

          <label>
            <span>详细描述</span>
            <textarea
              required
              minLength={8}
              maxLength={1000}
              rows={6}
              value={form.description}
              onChange={(event) => update("description", event.target.value)}
              placeholder="写下颜色、材质、标记、内物等可核对细节。不要公开完整证件号或其他敏感信息。"
            />
            <small>{form.description.length} / 1000</small>
          </label>

          <label>
            <span>接收申请的联系方式</span>
            <input
              required
              minLength={3}
              maxLength={100}
              value={form.contactOwner}
              onChange={(event) => update("contactOwner", event.target.value)}
              placeholder="手机号、微信号或邮箱"
            />
            <small>不会出现在公开列表或详情页，只用于处理认领申请。</small>
          </label>

          <div className="upload-field">
            <label htmlFor="item-image">
              <span>参考图片（可选）</span>
              <span className="upload-control">
                <span>选择图片</span>
                <small>浏览器会先压缩，单张不超过 1.5 MB</small>
              </span>
            </label>
            <input
              className="sr-only"
              id="item-image"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => void handleImage(event.target.files?.[0])}
            />
            {processingImage && <p role="status">正在压缩图片…</p>}
            {imageDataUrl && (
              <div className="upload-preview">
                <img src={imageDataUrl} alt="待上传图片预览" />
                <div>
                  <strong>{imageName}</strong>
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => void handleImage(undefined)}
                  >
                    移除图片
                  </button>
                </div>
              </div>
            )}
          </div>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="submit-row">
            <p>发布即表示你确认信息真实，并愿意自行完成联系与线下交接。</p>
            <button
              className="button button--primary"
              type="submit"
              disabled={submitting || processingImage}
            >
              {submitting ? "正在发布…" : "发布到信息板"}
            </button>
          </div>
        </form>

        <aside className="publish-guide">
          <p className="eyebrow">发布前检查</p>
          <h2>一条容易被回应的信息</h2>
          <ol>
            <li>
              <span>01</span>
              <p>
                <strong>地点具体</strong>
                写到建筑、楼层、区域或附近参照物。
              </p>
            </li>
            <li>
              <span>02</span>
              <p>
                <strong>特征可核对</strong>
                说明磨损、贴纸、挂件等非公开细节。
              </p>
            </li>
            <li>
              <span>03</span>
              <p>
                <strong>隐藏敏感信息</strong>
                不要写完整证件号、住址或银行卡信息。
              </p>
            </li>
          </ol>
          <div className="guide-note">
            “宝贝回家”——沐沐寻物不保管物品，也不判断物品归属。双方需自行完成联系和交接。
          </div>
        </aside>
      </div>
    </div>
  );
}
