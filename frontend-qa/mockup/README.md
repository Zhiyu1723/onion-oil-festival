# 按风格稿核验的四页渲染稿（首页 / 发布 / NFC / 我的）
#
# 与 `frontend-qa/location`、`frontend-qa/tsinghua` 等目录同一性质：
# 用真实 WXSS 渲染出来的**快照**，提交进版本库是为了让「当初长什么样」
# 有据可查 —— 后面再改版式时，能直接对比是不是改了不该改的地方。
#
# 重新生成：
#   node scripts/ui-mockup.mjs                  # 生成 HTML
#   py scripts/ui-mockup-shot.py                # 截图 + 拼对比图
#   py scripts/ui-mockup-measure.py             # 量版式几何（重叠 / 遮挡）

## 四个页面
- `01-home.png`    首页 · 检索
- `02-publish.png` 发布
- `03-nfc.png`     NFC 物品管理
- `04-me.png`      我的记录

## 对比图
- `mockup-compare.png` 四页并排（375×2 缩放）

## 量出来的尺寸（375px 视口，见 `scripts/ui-mockup-measure.py` 输出）
- 紫色头部底边 − 白卡顶边：首页 −18px、发布 −24px、NFC −68px、我的 −26px
  （负值 = 白卡没有盖住头部文案；这一版从原来的 −11px 调到了 −24px，
   因为 −11px 只差一个字就会被盖住）
- 滚到底时提交按钮距底部导航还有 154px，不会被压住。

`py` 而不是 `python`：这台机器 PATH 上的 `python.exe` 是 Microsoft Store 的
占位符，一跑就提示去商店安装；真实解释器要用 `py` 启动器启动。
