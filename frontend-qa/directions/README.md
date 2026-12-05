# UI 方向渲染稿

由 `scripts/ui-directions.mjs` 生成。三个方向不是配色变体：每个都有一套完整
且自洽的设计语言（色彩、字体、圆角、阴影、层级、密度都不同），因为它们回答
的是不同的问题。

## 方向 A · 温润可信

回答的问题：丢东西的人是焦虑的，界面应该先安抚、再引导行动。
代价：亲和力强但不够「权威」，校方背书感弱于 B。

| 令牌 | 值 |
| --- | --- |
| `paper` | `#fdfaf7` |
| `raised` | `#ffffff` |
| `sink` | `#f6efe8` |
| `ink` | `#2a2320` |
| `inkSoft` | `#6b5d55` |
| `inkFaint` | `#9a8b82` |
| `line` | `#ece2d9` |
| `lineStrong` | `#d8c8bb` |
| `accent` | `#c2410c` |
| `accentDeep` | `#9a3412` |
| `accentSoft` | `#fdeee5` |
| `gold` | `#b08048` |
| `success` | `#3f6b52` |
| `successSoft` | `#e8f1ea` |
| `amber` | `#a8641a` |
| `amberSoft` | `#faeeda` |
| `radius` | `18px` |
| `radiusSm` | `12px` |
| `h1` | `30px` |
| `h1Track` | `-0.02em` |
| `body` | `15px` |
| `meta` | `12.5px` |
| `heroInk` | `#2a2320` |
| `heroEdge` | `1px solid #f0e4d8` |
| `shadow` | `0 1px 2px rgba(90,60,40,.05), 0 8px 24px rgba(120,80,50,.06)` |
| `shadowSoft` | `0 1px 2px rgba(90,60,40,.04)` |

## 方向 B · 学院权威

回答的问题：如何让「这是清华官方的」一眼可信。
代价：庄重但偏冷、偏慢，紧急寻物的行动感弱于 C。

| 令牌 | 值 |
| --- | --- |
| `paper` | `#ffffff` |
| `raised` | `#ffffff` |
| `sink` | `#f7f6f9` |
| `ink` | `#16121c` |
| `inkSoft` | `#57506a` |
| `inkFaint` | `#8c86a0` |
| `line` | `#e6e3ec` |
| `lineStrong` | `#c9c4d6` |
| `accent` | `#4c1d95` |
| `accentDeep` | `#3b1274` |
| `accentSoft` | `#f1ecfb` |
| `gold` | `#9a7b3f` |
| `success` | `#2f5d48` |
| `successSoft` | `#e9f1ec` |
| `amber` | `#8a5a12` |
| `amberSoft` | `#f8f0dd` |
| `radius` | `6px` |
| `radiusSm` | `4px` |
| `h1` | `27px` |
| `h1Track` | `0.01em` |
| `body` | `15px` |
| `meta` | `12.5px` |
| `heroInk` | `#16121c` |
| `heroEdge` | `0 0 0 0 transparent` |
| `shadow` | `none` |
| `shadowSoft` | `none` |

## 方向 C · 现代信息

回答的问题：高频查寻场景下，如何让人最快扫到并做出动作。
代价：效率最高，但个性最弱，容易被当成通用工具类小程序。

| 令牌 | 值 |
| --- | --- |
| `paper` | `#f4f6fa` |
| `raised` | `#ffffff` |
| `sink` | `#e9edf5` |
| `ink` | `#0d1522` |
| `inkSoft` | `#5a6577` |
| `inkFaint` | `#8d97a8` |
| `line` | `#e3e8f0` |
| `lineStrong` | `#c2cbd9` |
| `accent` | `#0f766e` |
| `accentDeep` | `#0b5a54` |
| `accentSoft` | `#e3f3f1` |
| `gold` | `#8a6d2f` |
| `success` | `#166534` |
| `successSoft` | `#e6f4ea` |
| `amber` | `#a15c0a` |
| `amberSoft` | `#fdf0dc` |
| `radius` | `16px` |
| `radiusSm` | `10px` |
| `h1` | `29px` |
| `h1Track` | `-0.02em` |
| `body` | `15px` |
| `meta` | `12.5px` |
| `heroInk` | `#ffffff` |
| `heroEdge` | `0 0 0 0 transparent` |
| `shadow` | `0 1px 2px rgba(13,21,34,.06), 0 10px 28px rgba(13,21,34,.08)` |
| `shadowSoft` | `0 1px 3px rgba(13,21,34,.06)` |

## 共同遵守的规则

- 正文 15px（不低于 iOS 正文基准，避免为「显高级」而牺牲可读性）
- 大标题收紧字距（`-0.02em`），正文接近 0 —— 字号越大需要的负字距越多
- 圆角与阴影同一方向内只出现两级，避免「有的地方圆有的地方方」
- 状态色（寻找中/待认领）与类型色（寻物/招领）分开，不共用一个色相
- 触控目标不小于 44px（`padding` 已按此校准）
