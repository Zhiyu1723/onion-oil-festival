#!/usr/bin/env python
"""生成地图标记的图钉资源（水滴形）。

## 为什么要自带图钉，而不是用 <map> 默认的红色气泡

`<map>` 不给 `iconPath` 时用微信默认的红色水滴。有两处不适合：

1. 默认红色跟本项目的清华紫主色冲突，也跟「寻物/招领」的类型色撞车；
2. 更实际的是，我们需要**一眼看出坐标可不可信**。

第 2 点是主要目的。坐标有两种来源：
  - `user`：发布者在地图上亲手选的点，准；
  - `dictionary`：服务端拿地名从校园字典里查出来的估算值，误差可达百米。

两者画成同一个样子，用户会以为所有点一样准，然后照着估算点去找东西 ——
这正是整个「坐标来源」机制要避免的事。

## 为什么用**形状**区分而不是只用颜色

浅紫与深紫在小图钉上区分度很低，色觉障碍用户也分不出来。
所以用实心 / 空心（描边）作主要区别，颜色只作加强。

## 走过的弯路（记下来，别再重走）

第 1 版：圆 + 梯形，衔接处对不齐，像圆下面挂了个小三角。

第 2、3 版：想用「圆的两条切线交于尖端」画标准水滴。这条思路**本身走不通**：
设圆心到尖端距离 d、半径 R，切点相对圆心的纵坐标是 `R²/d`，恒在 `(0, R)` ——
切点永远落在圆的**下半部**，画出来是「球在下、V 朝上」，跟地图图钉正好相反。
不是参数没调好，是几何上限。

第 4 版：圆头 + 二次贝塞尔收尖。控制点落在圆内，轮廓自交，填充出个「A」字形。
**教训：给 PIL 一条可能自交的路径让它自己填，是在赌运气。**

第 5 版（现在）：只用不可能自交的基本图形 —— 圆 + 三角 —— 拼出实心水滴；
空心版的描边环用**腐蚀**从同一个形状导出，保证轮廓与填充严格同形。

## 为什么要超采样

直接在目标分辨率（22×28 逻辑像素 ×3 = 66×84）上做腐蚀会失败：
圆头**顶部**附近圆的宽度不到 5 像素，`MinFilter(5)` 会把那一整段直接腐蚀掉，
描边环在顶部出现缺口（渲染出来就是「圈是断的」）。

所以先在 `SUPERSAMPLE` 倍的画布上画（那里顶部有十几像素宽，腐蚀不会吃穿），
再降采样回目标尺寸。降采样顺带把边缘抗锯齿也解决了。
"""

from PIL import Image, ImageDraw, ImageFont

# 逻辑像素 → 实际像素。@3x 保证高密度屏不糊。
SCALE = 3
# 超采样倍数：腐蚀与抗锯齿都在这个分辨率上做。
SUPERSAMPLE = 4

WIDTH = 22
HEIGHT = 28
MARGIN = 4

# 与 app.wxss 的清华紫 token 保持一致。
ACCENT = (102, 8, 116, 255)         # --accent  #660874
ACCENT_DEEP = (72, 5, 84, 255)      # --accent-deep  #480554
ACCENT_SOFT = (242, 232, 247, 255)  # --accent-soft  #f2e8f7
WHITE = (255, 255, 255, 255)


def build_mask(w: int, h: int) -> Image.Image:
    """水滴的实心掩膜（'L' 模式）。

    圆头 + 三角收尖。两者同色填充，重叠处不影响结果，
    而且都是基本图形，不可能自交。
    """
    mask = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(mask)

    d = w  # 圆头直径
    cx = w / 2
    cy = d / 2

    # 圆头
    draw.ellipse([cx - d / 2, cy - d / 2, cx + d / 2, cy + d / 2], fill=255)

    # 收尖三角：顶点在底部中心，两个上角落在圆头下部两侧。
    # 上角取圆头宽度的 0.86 并向内收，避免在圆头侧面鼓出直角。
    spread = d / 2 * 0.86
    shoulder_y = cy + d * 0.18
    draw.polygon(
        [(cx - spread, shoulder_y), (cx + spread, shoulder_y), (cx, h * 0.97)],
        fill=255,
    )

    return mask


def draw_pin(*, filled: bool, color: tuple) -> Image.Image:
    """实心（用户选点）或带内芯（地名估算）的水滴图钉。

    ## 为什么「估算」不是描边空心，而是实心 + 内芯圆

    描边版试过好几轮，最后放弃，原因是尺寸：水滴的外轮廓在**两端**本来就极窄
    （圆头正上方那一行只有几个像素宽，尖端同理）。任何等宽的描边到了那里
    都会细到看不见 —— 实测超采样掩膜顶部 23px、降到目标分辨率不足 1px，
    渲染出来就是「圈是断的」。这不是参数问题，是这个尺寸下的必然结果。

    改成实心 + 内芯：整块实心没有细结构，内芯是**小实心圆**，同样没有细结构，
    两处都不会丢。视觉上「实心 = 准 / 带芯 = 估算」同样一眼可辨。
    """
    w = WIDTH * SCALE * SUPERSAMPLE
    h = HEIGHT * SCALE * SUPERSAMPLE

    mask = build_mask(w, h)

    # 整块按实心色铺底
    shape = Image.new("RGBA", (w, h), color)

    if not filled:
        # 内芯用浅紫（--accent-soft）：地图底色本来就浅，用纯白会糊在一起。
        draw = ImageDraw.Draw(shape)
        cx = w / 2
        cy = w / 2
        r = w * 0.27
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=ACCENT_SOFT)

        # 圆心再点一个实心点，让「有芯」这件事在小尺寸下也看得出来。
        r2 = w * 0.10
        draw.ellipse([cx - r2, cy - r2, cx + r2, cy + r2], fill=color)

    # 用掩膜裁掉形状以外的部分
    shape.putalpha(mask)

    # 降采样到目标尺寸（顺带抗锯齿）
    target = (WIDTH * SCALE, HEIGHT * SCALE)
    shape = shape.resize(target, Image.LANCZOS)

    canvas = Image.new(
        "RGBA",
        (target[0] + MARGIN * 2, target[1] + MARGIN * 2),
        (0, 0, 0, 0),
    )
    canvas.alpha_composite(shape, (MARGIN, MARGIN))
    return canvas


# ---------------------------------------------------------------- 聚合图钉

# 聚合图钉上写数量的上限。超过这个数就写「9+」。
#
# 只生成 2~9 以及 9+ 这几个：
#   - 1 不会用到（1 个点走普通图钉）；
#   - 10 以上写成「9+」而不是真实数字，因为图钉只有 34px 宽，
#     「17」这种两位数在真机上会挤到看不清，而用户也不需要精确数 ——
#     点开就有完整列表。
CLUSTER_COUNTS = [2, 3, 4, 5, 6, 7, 8, 9]
CLUSTER_CAP_TEXT = "9+"
# 聚合图钉比普通图钉大一圈：上面要写字。
CLUSTER_D = 34


def cluster_icon_name(count: int) -> str:
    """数量 → 文件名。超过上限归到 `cluster-9plus`。"""
    return f"cluster-{count}" if count <= 9 else "cluster-9plus"


def draw_cluster(*, count: int) -> Image.Image:
    """聚合图钉：圆形气泡 + 中间的数量文字。

    ## 为什么写数字而不是只放大图钉

    用户要判断的是「这里是不是有东西值得点」，而一张地图上全是同样大小的
    圆点时，他没法区分 2 个点和 12 个点 —— 前者点开只有两条，白点一次。
    数字让「密度」直接可读。

    ## 为什么不用 <map> 自带的 initMarkerCluster

    自带的聚合基础库 2.13.0 就支持，也能用，但它的样式是固定的蓝灰气泡，
    与本项目的清华紫冲突；更关键的是它的样式定制要通过
    `markerClusterCreate` 事件回填 marker，这条链路在本地 typings 里
    没有对应的类型定义（`MapMarker` 也不在里面），等于要在**无法核验**的
    情况下发布。所以这里自己算聚合 —— 纯函数，能测，样式完全可控。

    ## 为什么用圆形而不是水滴

    聚合点代表「一片区域」而不是「一个具体位置」，水滴的尖角在暗示精确位置，
    与「这里有一堆，具体在哪要展开看」矛盾。圆形更准确。
    """
    d = CLUSTER_D * SCALE
    # 留 1px 描边边距
    img = Image.new("RGBA", (d + 4, d + 4), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    cx = (d + 4) / 2
    cy = (d + 4) / 2
    r = d / 2
    # 深紫实心圆 + 白圈，在白底地图上足够跳出来
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=ACCENT, outline=WHITE, width=SCALE)

    text = CLUSTER_CAP_TEXT if count > 9 else str(count)
    font = _cluster_font(size=int(d * 0.5))
    # PIL 画文字要自己算居中位置
    left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
    draw.text(
        (cx - (right - left) / 2 - left, cy - (bottom - top) / 2 - top),
        text,
        font=font,
        fill=WHITE,
    )

    # 降采样抗锯齿
    return img.resize((CLUSTER_D, CLUSTER_D), Image.LANCZOS)


def _cluster_font(size: int):
    """找一个能画出数字的字体。

    优先用系统里的 DejaVuSans；找不到就退回 PIL 的默认位图字体
    （默认字体很小且不可缩放，数字会偏小，但至少不会崩）。
    """
    candidates = [
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/segoeuib.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def main() -> None:
    variants = [
        ("pin-user", True, ACCENT),
        ("pin-user-active", True, ACCENT_DEEP),
        ("pin-estimate", False, ACCENT),
        ("pin-estimate-active", False, ACCENT_DEEP),
    ]

    out_dir = "apps/miniapp/miniprogram/assets"
    for name, filled, color in variants:
        image = draw_pin(filled=filled, color=color)
        path = f"{out_dir}/{name}.png"
        image.save(path)
        print(f"  已生成 {path}  ({image.width}x{image.height})")

    # 聚合图钉（带数量）。
    # 除了 2~9 的准确数字，还要生成「9+」这一张 —— 10 个以上都归到它，
    # 所以它不在 CLUSTER_COUNTS 里，要单独列出来。
    for count in [*CLUSTER_COUNTS, 10]:
        image = draw_cluster(count=count)
        image.save(f"{out_dir}/{cluster_icon_name(count)}.png")
        print(
            f"  已生成 {out_dir}/{cluster_icon_name(count)}.png"
            f"  ({image.width}x{image.height})"
        )


if __name__ == "__main__":
    main()
