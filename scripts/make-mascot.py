"""
把新水母图做成小程序可用的吉祥物贴图。

## 为什么要处理，不能直接换文件

原图是 JPEG，贴图外面是**不透明的浅灰底** `#f5f3f6`。而它要压在紫色头部上，
直接放上去就是一块浅灰方块 —— 明显穿帮。

## 为什么用「连通填充」而不是「按颜色抠图」

按颜色全局抠（把所有接近 `#f5f3f6` 的像素都变透明）会把角色**内部**的浅色
也抠掉：裙子、脸颊高光、贴纸白边都接近这个灰度，结果身上出现一片片空洞。

正确做法是从图像**四边**出发做连通填充：只有与画布边缘相连通的浅灰才算背景。
角色被贴纸白边包着，白边与浅灰不同色，所以填充会在白边处停下，
角色内部完全不受影响。

## 步骤

1. 从四条边做 flood fill，标记出连通的背景；
2. 把标记区域设为透明；
3. 在边界上做一次「半透明羽化」，避免边缘留下锯齿状的硬边
   （原图有 JPEG 压缩噪声，硬切边会看到脏边）。
"""
from collections import deque
from pathlib import Path
import sys

from PIL import Image, ImageFilter
import numpy as np

REPO = Path(__file__).resolve().parent.parent
# 原图（用户给的插画，带不透明浅灰底）
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else REPO / "frontend-qa" / "mascot-source.jpg"
# 输出：小程序直接引用的资源
DST = Path(sys.argv[2]) if len(sys.argv) > 2 else (
    REPO / "apps" / "miniapp" / "miniprogram" / "assets" / "mascot-mumu.png"
)
# 底色（取四边众数得到）
BG = (245, 243, 246)
# 容差：JPEG 噪声大约在这个范围
TOL = 16
# 输出长边。
#
# 小程序里按 230rpx ≈ 115px 显示，360 已经接近 3 倍图；
# 再大只会让包变大，肉眼看不出差别。
OUT_SIZE = 360
# 内容外是否再留透明边距。
#
# 这里**刻意留 0**：圆片（.hero__mascot）自己已经有 padding，
# 图片再留一圈透明边等于把留白翻倍 —— 表现就是贴图看着比圆片小一圈。
# 让图片紧贴内容，尺寸全部交给 CSS 控制。
PAD = 0

if not SRC.exists():
    sys.exit(f"找不到原图：{SRC}")

im = Image.open(SRC).convert("RGB")
w, h = im.size
px = np.asarray(im).astype(np.int16)

# ---- 1. 找出「与边缘连通的背景」 ----
# 逐像素与底色比较，得到候选背景掩码
diff = np.abs(px - np.array(BG, dtype=np.int16)).max(axis=2)
candidate = diff <= TOL

bg_mask = np.zeros((h, w), dtype=bool)
# 从四边所有候选像素出发做 BFS
queue = deque()
for x in range(w):
    for y in (0, h - 1):
        if candidate[y, x] and not bg_mask[y, x]:
            bg_mask[y, x] = True
            queue.append((x, y))
for y in range(h):
    for x in (0, w - 1):
        if candidate[y, x] and not bg_mask[y, x]:
            bg_mask[y, x] = True
            queue.append((x, y))

while queue:
    x, y = queue.popleft()
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        nx, ny = x + dx, y + dy
        if 0 <= nx < w and 0 <= ny < h and candidate[ny, nx] and not bg_mask[ny, nx]:
            bg_mask[ny, nx] = True
            queue.append((nx, ny))

print(f"  背景占比: {bg_mask.mean() * 100:.1f}%")

# ---- 2. 生成 alpha ----
alpha = np.where(bg_mask, 0, 255).astype(np.uint8)
rgba = np.dstack([np.asarray(im).astype(np.uint8), alpha])
out = Image.fromarray(rgba, "RGBA")

# ---- 3. 边界羽化 ----
# 只在 alpha 的边界上做一次极小的模糊，再与原 alpha 取较亮者，
# 这样抗锯齿自然、又不会把角色边缘整体磨虚。
blurred = out.getchannel("A").filter(ImageFilter.GaussianBlur(1.2))
a = np.asarray(out.getchannel("A")).astype(np.int16)
b = np.asarray(blurred).astype(np.int16)
merged = np.maximum(a, b).astype(np.uint8)
out.putalpha(Image.fromarray(merged))

# ---- 4. 裁掉透明边并缩放到目标尺寸 ----
# 用 alpha 的包围盒裁掉外面的大片透明，再按比例缩到 OUT_SIZE
bbox = out.getchannel("A").getbbox()
print(f"  内容包围盒: {bbox}")
out = out.crop(bbox)

# 等比缩放到最长边 OUT_SIZE
scale = OUT_SIZE / max(out.size)
new_size = (max(1, round(out.width * scale)), max(1, round(out.height * scale)))
out = out.resize(new_size, Image.LANCZOS)
print(f"  缩放后: {out.size}")

# 加透明内边距（PAD 为 0 时这一步等于原样输出）
canvas = Image.new("RGBA", (out.width + PAD * 2, out.height + PAD * 2), (0, 0, 0, 0))
canvas.paste(out, (PAD, PAD))
# `optimize=True` 会重排 PNG 并压缩调色板，这里能省掉约一半体积
canvas.save(DST, optimize=True)
print(f"  写出: {DST.relative_to(REPO)}  {canvas.size}  {DST.stat().st_size // 1024} KB")
