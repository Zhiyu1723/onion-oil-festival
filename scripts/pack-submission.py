"""
生成提交包。

## 这个脚本解决什么问题

提交要求「源代码 + 编译后软件（如存在）+ 运行说明 + 必要数据文件」，
并且「确保成果可以完整复现」。难点不在压缩，而在**判断哪些东西该进包**：

- `.devtools/`（7.9 万个文件、含本机数据库）—— 由 `npm run db:setup` 重新
  生成，进包只会让压缩包膨胀百倍；
- `node_modules/` —— 由 `package-lock.json` 锁定版本重装；
- `dist-cloudrun/*.zip` —— 云托管代码包的历史快照（16 个同名 zip），
  而且云托管本来就在容器里现场构建；**一个都不该进包**，
  否则评审员分不清哪个是准的；
- `preview-qr*` —— 含体验版入口的二维码，`.gitignore` 明确不入库；
- `config.local.ts` —— 含本机局域网 IP / 云托管环境 ID，由脚本生成。

反过来，**必须**进包的是一份「让人能真跑起来」的最小集合：
源码、锁定文件、构建配置、默认数据（地点字典常量）、以及验收证据。

## 用白名单而不是黑名单

目录里随时可能新增本机产物（数据库、缓存、截图）。黑名单是「我已知哪些该排除」，
白名单是「我确认哪些该包含」—— 前者会在新增产物时静默把不该给的东西打进去。
所以这里只列该包含的，其余一律不进。

用法：
    python scripts/pack-submission.py [输出目录]
"""
import hashlib
import pathlib
import shutil
import sys
import zipfile

repo = pathlib.Path(__file__).resolve().parent.parent

# 进包的顶层项（目录或文件）。不在这个列表里的一律不进包。
INCLUDE = [
    "apps",
    "scripts",
    "docs",
    "frontend-qa/mockup",      # 四页风格稿预览 + 对比图
    "frontend-qa/concept-home.jpg",
    "frontend-qa/mascot-source.jpg",
    "Dockerfile",
    ".dockerignore",
    "package.json",
    "package-lock.json",
    "project.config.json",
    "README.md",
    ".env.example",
]

# 即使位于 INCLUDE 目录内也要排除的（本机产物 / 生成物）。
#
# `config.local.ts` 被排除，但 `config.local.example.ts` **必须进包** ——
# 前者是 gitignore 的本机配置，后者是它的模板，`postinstall` 会用模板补一份出来。
EXCLUDE_DIRS = {"node_modules", "dist", "__pycache__", ".git", ".devtools"}
EXCLUDE_RELPATHS = {
    "apps/api/data",
    "apps/api/uploads",
}
EXCLUDE_SUFFIX = {".log", ".pyc", ".tsbuildinfo"}
EXCLUDE_NAMES = {"config.local.ts", "project.private.config.json"}

# 二进制证据文件的上限，防止误把大文件塞进来。
MAX_FILE_BYTES = 3 * 1024 * 1024


def should_take(path: pathlib.Path) -> bool:
    if any(part in EXCLUDE_DIRS for part in path.parts):
        return False
    if path.name in EXCLUDE_NAMES:
        return False
    if path.suffix in EXCLUDE_SUFFIX:
        return False
    posix = path.as_posix()
    if any(posix == rel or posix.startswith(rel + "/") for rel in EXCLUDE_RELPATHS):
        return False
    return True


def collect() -> list[pathlib.Path]:
    files: list[pathlib.Path] = []
    for entry in INCLUDE:
        target = repo / entry
        if not target.exists():
            continue
        if target.is_file():
            files.append(target)
            continue
        for item in sorted(target.rglob("*")):
            if item.is_file() and should_take(item.relative_to(repo)):
                files.append(item)
    # 去重 + 相对路径排序，保证同样的源码打出同样的清单
    return sorted(set(files), key=lambda p: str(p.relative_to(repo)))


def main() -> int:
    out_dir = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else repo / "submission"
    out_dir.mkdir(parents=True, exist_ok=True)

    files = collect()
    total = sum(f.stat().st_size for f in files)

    print(f"  将打包 {len(files)} 个文件，未压缩 {total / 1024 / 1024:.1f} MB")
    print("  === 按顶层目录分布 ===")
    by_top: dict[str, list[int]] = {}
    for f in files:
        top = f.relative_to(repo).parts[0]
        slot = by_top.setdefault(top, [0, 0])
        slot[0] += 1
        slot[1] += f.stat().st_size
    for top in sorted(by_top, key=lambda t: -by_top[t][1]):
        n, sz = by_top[top]
        print(f"    {top:<22} {n:>4} 个   {sz / 1024:>9.1f} KB")

    # 清单文件：评审员可以先看清单，不必解压就知道包里有什么。
    manifest = out_dir / "MANIFEST.txt"
    lines = [
        "宝贝回家 · 沐沐寻物 —— 提交包文件清单",
        f"共 {len(files)} 个文件，未压缩 {total / 1024 / 1024:.2f} MB",
        "",
        "每行格式：SHA256前12位  字节数  相对路径",
        "",
    ]
    for f in files:
        data = f.read_bytes()
        digest = hashlib.sha256(data).hexdigest()[:12]
        lines.append(f"{digest}  {len(data):>9}  {f.relative_to(repo)}")
    manifest.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\n  清单：{manifest.relative_to(repo)}")

    zip_path = out_dir / "guixun-submission-source.zip"
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for f in files:
            zf.write(f, arcname=str(pathlib.Path("guixun") / f.relative_to(repo)))
        zf.write(manifest, arcname="guixun/MANIFEST.txt")
    size = zip_path.stat().st_size
    print(f"  压缩包：{zip_path.relative_to(repo)}  {size / 1024 / 1024:.1f} MB")

    # 解压后自检：确认关键文件真的在包里，而不是「以为在」。
    must_have = [
        "guixun/README.md",
        "guixun/package.json",
        "guixun/package-lock.json",
        "guixun/Dockerfile",
        "guixun/project.config.json",
        "guixun/apps/miniapp/miniprogram/app.json",
        "guixun/apps/miniapp/miniprogram/app.wxss",
        "guixun/apps/api/src/server.ts",
        "guixun/apps/api/src/landmarks.ts",
        "guixun/apps/web/src/main.tsx",
        "guixun/docs/landmarks.md",
        "guixun/MANIFEST.txt",
    ]
    with zipfile.ZipFile(zip_path) as zf:
        names = set(zf.namelist())
    missing = [m for m in must_have if m not in names]
    print("\n  === 关键文件自检 ===")
    if missing:
        for m in missing:
            print(f"    ★ 缺失：{m}")
        return 1
    print(f"    ✓ {len(must_have)} 项关键文件全部在包内")

    # 反向自检：不该出现的东西不能出现。
    forbidden = ["node_modules/", ".devtools/", "config.local.ts", "dist-cloudrun/",
                 "preview-qr", "apps/api/uploads/", "apps/api/data/"]
    leaked = sorted({pat for pat in forbidden if any(pat in n for n in names)})
    if leaked:
        for pat in leaked:
            print(f"    ★ 不该进包的路径出现在包里：{pat}")
        return 1
    print("    ✓ 本机产物（node_modules / 数据库 / 上传图片 / 云托管旧包 / 二维码）均未进包")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
