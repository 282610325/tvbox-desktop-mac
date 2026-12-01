# TVBox Desktop for macOS

纯白极简的 macOS 影视聚合客户端。沿用安卓 TVBox 的配置订阅格式，用桌面端更好用的交互方式呈现。

> **来源**：本项目基于 [hgtuj5688/tvbox-desktop](https://github.com/hgtuj5688/tvbox-desktop) **v0.1.0**（MIT）改造。
> 上游是 Windows 桌面端；本仓库保留它的功能范围、配置格式和界面，在此基础上做 macOS 适配，
> 并增加了下面列出的内容。

## 这个项目和原项目是什么关系

### 原项目已有的（本仓库基本原样保留）

- Electron + React 19 + TypeScript + Vite + zustand 的工程骨架与三层进程隔离
- 配置源 / 影视源管理，A / B 两种 TVBox 配置方言解析
- 聚合搜索、分类浏览、详情选集、收藏与观看历史
- ArtPlayer + hls.js 播放、网页线路解析、电视直播、AI 剧情总结
- 端到端自检脚本（177 项断言）

### 本仓库新增的

| 改动 | 说明 |
|---|---|
| 饭太硬导航内置源 | 从 `xn--sss604efuw.net` 拆出 2 路直播源（首启自动添加） |
| 网络连接设置 | 渲染进程默认直连，绕过会把视频 CDN 拦成 403 的系统代理；设置页和播放页 / 直播页工具栏都能切换 |
| 播放自动换线 | 网页分享线路解析失败时，自动切到**同一集**有直链的线路（如 `feifan` → `ffm3u8`） |
| 影视源页提示 | 直播源不混在点播站点里，明确提示去「电视直播」页查看 |
| Spider 识别 | `csp_*` 站点正确标记为「桌面端不支持」，不再当成 CMS 去请求 |
| 打包脚本 | 零依赖生成 `icon.icns`；`make-dmg.mjs` 用 hdiutil 生成 dmg |

### 为 macOS 适配的

- **数据目录**：改为 `~/Library/Application Support/TVBox Desktop/`（原版写在 exe 同级 `data\`）
- **原生菜单**：补上 appMenu / editMenu / windowMenu，Cmd+C / Cmd+V / Cmd+Q 可用
- **外部播放器**：注册表 + `.exe` 扫描改为 `.app` / Homebrew 探测，优先 IINA / VLC / mpv，`.app` 走 `open -a`
- **字体与文案**：SF Pro / 苹方字体栈，界面文案改为 macOS
- **Electron 版本**：锁定 43.x（Electron 44 起要求 macOS 13+，Monterey 跑不起来）
- **打包**：electron-builder 产出 zip + dmg（x64 / arm64）；无签名，首次打开需手动放行
- **自检脚本**：修正 macOS 下的路径处理（`fileURLToPath`）与播放器路径断言

### 没有做的事

- 没有实现 Android TVBox 的 Spider（jar/dex）运行时，所以 `csp_*` 点播源在桌面端仍然不可用
- 没有修改上游的配置格式、数据结构与大部分业务逻辑

## 概览

| | |
|---|---|
| **技术栈** | Electron 43 + React 19 + TypeScript 7 + Vite 7 + zustand，ArtPlayer + hls.js |
| **系统要求** | macOS 12 (Monterey) 及以上，Intel / Apple Silicon 均可 |
| **形态** | 数据放 `~/Library/Application Support/TVBox Desktop/`，不写应用包内部 |
| **验证** | `npm run selftest` 端到端 **177 项断言**全绿；`npm run typecheck` / `npm run build` 干净 |

## 功能

- **配置源管理**：支持 A / B 两种 JSON 方言，订阅地址与本地文件都能加，可单条或全部同步。
- **影视源管理**：多配置源按顺序去重，筛选、排序、启用/禁用、逐条或批量测连通性；测试失败的源按 host 自动进黑名单，可手动移出或清空。
- **聚合搜索**：并发池 + 流式进度，同名影片跨站合并，默认过滤「XX解说 / 一口气看完」。
- **分类浏览**：拉各站分类树，沿祖先链归并出大类 / 子分类，滚动到底自动加载下一页。
- **详情与选集**：CMS 与网页规则两条解析路径，多线路切换。
- **内嵌播放**：ArtPlayer + hls.js，支持 m3u8 直播 / 点播与网页线路自动换出真实地址。
- **独立播放器窗口**：播放放在单独的唯一窗口里，主窗口可以继续搜索 / 浏览；点新视频只切换播放器内容，不会开第二个窗口。
- **外部播放器**：自动探测 IINA / VLC / mpv / sPlayer / nPlayer / Infuse / VidHub / QuickTime 等，点按钮弹出列表由用户自己选，不再默认 QuickTime。
- **电视直播**：m3u / txt 两套语法，跨源同名频道合并成一卡多线路，带线路体检。
- **收藏与观看历史**：本地落盘，历史按归一化片名跨源合并；点「继续观看」精确回到上次看到的那一秒。
- **首页内容位**：读配置里的 `tvboxDesktop.home.sections`，没配时按可用源给「最近更新」。
- **AI 剧情总结**：可选，Key 只存在本机；支持抽帧看画面后总结。

## 内置源（首启自动添加）

| 订阅 | 内容 |
|---|---|
| 公开可用源（苹果CMS 采集站） | 40 个采集接口 + 1 条公开直播源 |
| 饭太硬导航 · 直播源 | 2 条直播源（实测约 19 个分组 / 450+ 频道） |

40 个采集接口是 2026-12-01 从 6 个公开仓库汇总的，集成时没有逐个实测；
用起来连不上的源会自动进黑名单，也可以在「影视源」页手动测试后拉黑 / 移出。

> 预设内容更新后，应用启动时会自动重写内置订阅快照并重新同步，无需手动删掉再加回来
> （只更新仍指向内置快照的那一条，自己删掉的不会被加回来）。

### 关于按演员搜索

公开苹果 CMS 接口的 `wd` 只匹配片名。实测全部内置源 + 16 个候选源，
`?ac=detail&wd=张译` 全部返回 0 条；`actor` / `vod_actor` 等参数会被服务端忽略。
客户端兜底需要扫描各站全量列表，实测 60 页/站仍需数分钟且找不到较早作品，因此没有内置。

## 快速开始

需要 Node.js 20+（推荐 22）。

```bash
npm install      # 首次安装会自动补下载 Electron 二进制（走 npmmirror）
npm run dev      # 启动开发窗口
```

国内网络下如果 Electron 二进制下载失败，手动执行：

```bash
export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
node node_modules/electron/install.js
```

## 打包

```bash
npm run build:mac
```

产物在 `release/`：

- `TVBox Desktop-0.1.0-x64.dmg` / `TVBox Desktop-0.1.0-arm64.dmg`：安装镜像
- `TVBox Desktop-0.1.0-x64.zip` / `TVBox Desktop-0.1.0-arm64.zip`：免安装包

只想打当前架构（例如本机是 Intel）：

```bash
npx electron-vite build && npx electron-builder --mac --x64
```

### 首次打开被 Gatekeeper 拦下

安装包**没有 Apple 开发者签名**，首次打开会提示「无法验证开发者」。任选一种方式放行：

1. 在「访达」里右键应用 → **打开** → 再点「打开」；
2. 或执行：

```bash
xattr -dr com.apple.quarantine "/Applications/TVBox Desktop.app"
```

## 数据目录

```
~/Library/Application Support/TVBox Desktop/
  settings.json          设置（含外部播放器、AI Key）
  sources.json           配置源
  sites.json             影视源覆盖（启用状态、排序等）
  favorites.json         收藏
  history.json           观看历史
  session/               Chromium 缓存与登录态
```

卸载应用不会删除这个目录；彻底清理时手动删掉即可。

## 外部播放器

设置页的「外部播放器」留空时会自动探测，优先级：

**IINA → VLC → mpv → Infuse → Movist Pro → Elmedia Player → QuickTime Player**

扫描 `/Applications`、`~/Applications`、`/System/Applications` 与 Homebrew 的
`/opt/homebrew/bin`、`/usr/local/bin`。也可以直接填 `.app` 包路径或命令行播放器：

```text
/Applications/IINA.app
/opt/homebrew/bin/mpv
```

参数模板里 `{url}` 代表播放地址，例如 `--fullscreen {url}`（仅命令行播放器生效）。

## npm 脚本

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动开发窗口（渲染进程热更新） |
| `npm run dev:debug` | 同上，另开 CDP 调试端口 9222 |
| `npm run typecheck` | 主进程 / 渲染进程双工程类型检查 |
| `npm run build` | 产出 `out/`（主进程 / preload / 渲染进程） |
| `npm run build:mac` | 打包 macOS dmg + zip（x64 / arm64） |
| `npm run selftest` | 端到端自检，需要先跑着 `npm run dev:debug` |
| `node scripts/make-icon.mjs` | 重新生成 `build/icon.png`、`icon.ico`、`icon.icns` |

## 目录结构

```
src/
  shared/            主进程与渲染进程共用（类型、IPC 通道、站点类型标签）
  main/
    index.ts          窗口、生命周期、菜单、IPC 注册
    services/         配置源 / 影视源 / 搜索 / 分类 / 详情 / 播放 / 直播 / 解析 / 收藏…
  preload/           contextBridge 暴露的 window.api
  renderer/          React 界面（Home / Search / Detail / Player / Live / Library / Sites / Settings）
scripts/
  make-icon.mjs      零依赖生成 png / ico / icns
  make-dmg.mjs       用 hdiutil 从 .app 生成 dmg（绕过 electron-builder 的 Finder 自动化）
  selftest.mjs       CDP 驱动的端到端自检
  shot.mjs           按路由截图
samples/             自检与示例配置
```

## 上游关系

- 上游：[hgtuj5688/tvbox-desktop](https://github.com/hgtuj5688/tvbox-desktop)（v0.1.0，MIT）
- 本仓库：在其基础上做 macOS 移植，并加上内置直播源与播放链路的小改动
- 每一轮改动的原因与验证记录见 [CHANGELOG.md](CHANGELOG.md)

## 版本更新记录

### v0.1.21 — 修复按演员姓名搜索（2026-12-02）

- 豆瓣的 `movie.douban.com/j/subject_suggest` 接口已失效（任何名字都返回空数组），
  演员作品墙因此拿不到影人 ID，退化成普通搜索。
- 改用 rexxar 搜索（`layout=person`）→ 影人页换出 `celebrity_id` → 作品列表接口。
- 实测张译、刘德华、胡歌、周星驰、王宝强均可命中；「展开全部」分页正常。

### v0.1.20 — 点播源扩充 + 失效源黑名单 + 续播定位（2026-12-01）

- 内置公开点播订阅从 10 站扩到 **40 站**（汇总 6 个仓库 2026-11 之后的更新，未逐个实测）。
- 删除「王二小（在线订阅）」预设：100 个站点全部无法解析。
- 新增**失效源黑名单**：测试失败的源按 host 拉黑，加载时跳过；重测通过自动解封。
  「影视源」页可查看失败原因与时间、单条移出、全部清空。
- 观看历史「继续观看」**精确到秒**：播放地址带 `?t=`，播放器就绪后跳转并提示
  「已从 xx:xx 继续播放」；快看完（剩不到 15 秒）时从头开始。

### v0.1.19 — 台湾直播源整组重测（2026-11-26）

- 「台湾 · 需代理」整组都是 `nosignal_h264` 占位流，15 个频道全部剔除。
- 清掉分片停更 / 循环旧录像 / 连不上的线路；补入中视、华视新闻、东森美洲新闻三台（抓帧确认）。
- 删除「台湾 · 需代理」分组，台湾 20 部全部直连，无需代理。

### v0.1.18 — 港澳台分组 + 演员作品墙（2026-11-26）

- 港澳台按地区拆成五组：香港 / 香港 · 需代理 / 澳门 · 需代理 / 台湾 / 台湾 · 需代理。
- 搜索框输入演员名直接展示作品墙，支持「展开全部」翻页；无关结果默认收起。
- 修复影人海报因缺少 Referer 全部加载失败的问题。

### v0.1.17 — 直播画面自适应（2026-11-25）

- 直播区域改为占满标题栏与线路条之间的剩余高度，画面按比例居中；
  窗口放大后不再把底部控制条挤出可视区。

### v0.1.16 — 修复点播打不开（2026-11-25）

- 修复关闭播放器窗口后再点视频停在空白页的问题：新建窗口时始终加载播放页，
  不再误判成「复用已有窗口」。
- 直播 / 点播在同一播放器窗口里反复切换已实测正常。

### v0.1.15 — 内置港澳台 / 海外直播 + 独立播放器窗口（2026-11-25）

- 内置频道扩到四个分组：港澳台 11、港澳台 · 需代理 25、海外 23、海外 · 需代理 16，
  全部逐条实测（清单 → 分片 → 实际拉流）。
- 直播与点播共用唯一的播放器窗口，主窗口继续选频道，播放器只换内容。
- 「需代理」分组首次打开自动切系统代理并重试，每个频道只自动切一次。

> v0.1.8 – v0.1.14 为直播频道实测阶段的内部构建，未对外发布。

### v0.1.7 — 自动连播 + 选集排序（2026-11-24）

- 播放条新增「连播开 / 连播关」，默认开启，本集播完自动跳下一集。
- 选集区新增排序按钮：默认顺序 → 集数正序 → 集数倒序，按集名自然排序。

### v0.1.6 — 移除桃花资源（2026-11-23）

- 内置公开源移除桃花资源，站点数变为 10 个。
- 预设快照启动时自动跟随版本刷新，已添加订阅的用户重启即可生效。

### v0.1.5 — 扩充公开源（2026-11-23）

- 验证 LibreTV 讨论区 53 个采集接口，加入金鹰、百度、最大 3 个可用源。
- 复测原 12 个内置站，移除量子、电影天堂、光速、素博 4 条超时线路。
- 内置订阅快照改为启动时自动刷新，增删站点不用手动删掉再加回来。

### v0.1.4 — 播放页快速切换网络（2026-11-21）

- 播放页和直播页工具栏新增「直连 / 代理」切换，播放失败不用跳回设置页。
- 该开关仍是全局设置，与设置页同步变化。

### v0.1.3 — 独立播放器窗口 + 自选外部播放器（2026-11-20）

- 播放改为唯一的独立窗口，主窗口可继续搜索 / 浏览；点新视频只换播放器内容。
- 「外部播放器」按钮弹出本机检测到的播放器列表，由用户点选；
  探测范围新增 sPlayer / nPlayer / VidHub。

### v0.1.2 — 扩充公开 CMS 源（2026-11-20）

- 从 100 份公开配置提取 384 个苹果 CMS 接口，验证后新增 7 个可用源
  （红牛、豪华、无尽、魔都、360、电影天堂（新）、桃花）。
- 内置「公开可用源」从 5 站扩到 12 站 + 1 条直播源。

### v0.1.1 — 影视源列表去噪（2026-11-20）

- 影视源页默认隐藏桌面端跑不了的 `csp_*` Spider 站点，标题栏给出可用 / 不支持数量，
  右侧提供「显示不支持的」开关。
- 类型筛选与计数只统计可用站点。

### v0.1.0 — macOS 移植首个版本（2026-11-20）

- 基于上游 v0.1.0 完成 macOS 适配：数据目录、原生菜单与 Cmd 快捷键、
  `.app` 外部播放器探测、SF Pro / 苹方字体、Electron 43、x64 / arm64 打包。
- 新增网络直连设置、播放自动换线、`csp_*` Spider 识别、icns / dmg 打包脚本。
- `npm run selftest` 177 项断言全绿。

## 已知限制


- 没有代码签名与公证，首次打开需要手动放行。
- 解析接口只做 HTTP 解析（type=1/2），`type=0` 的浏览器嗅探未实现。
- 公开采集站随时可能失效，失效后在「影视源」页点「测试」即可看出来。
- 播放进度取决于源：只给分享页地址的源拿不到真实进度。
- AI 总结没有音轨，只根据抽帧画面与资料推断。

## 声明

软件本身不提供任何影视内容，只负责解析用户自行添加的配置订阅。
请仅用于学习与个人用途，内容版权归各站点与版权方所有。

## License

MIT，见 [LICENSE](LICENSE)。原项目版权归 [hgtuj5688/tvbox-desktop](https://github.com/hgtuj5688/tvbox-desktop) 作者所有。
