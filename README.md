# WorkBuddy 字体 & 配色补丁工具

把 WorkBuddy 桌面端的界面字体换成你喜欢的任意字体，并可一键切换为 **Claude 暖色配色**（暖米白纸感 + 墨色文字 + 橙棕点缀）。

> 缘起：群里有人想把 WorkBuddy 界面换成「仓耳今楷」，折腾半天发现官方设置只能调字号、改不了字体样式，于是写了个脚本直接把字体"焊"进程序里。后来又想把配色改成 Obsidian 上 Claude 主题的暖色调，一并做了。这里把它做成了通用版，任何人都能用。

## 原理

WorkBuddy 是基于 Electron 的桌面应用，界面字体和配色硬编码在安装目录的 `app.asar` 与 `app.asar.unpacked` 文件里（CSS 变量的字体栈 + 设计 token）。新版 WorkBuddy（5.13+）采用多版本目录结构（`versions/<版本号>/WorkBuddy-app.exe`），开启了 Electron 的 `EnableEmbeddedAsarIntegrityValidation`，并对 `renderer/` 下的 packed 与 unpacked 资源全部做了 SHA256 完整性校验。本工具（v5.0）：

1. **自动定位激活版本**：读取 `activation.record` 找到当前激活的 `versions/<ver>/` 目录（同时向下兼容老版本平铺目录）；
2. **关掉校验开关**：改 `WorkBuddy-app.exe`（旧版 `WorkBuddy.exe`）里 1 个字节（改前自动备份 exe，带版本过期检测）；
3. **混合资源统一处理**：零第三方依赖解析 `app.asar` + `app.asar.unpacked`——把你指定的字体名加进界面字体栈（含 `--wb-font-family` / `--default-font-family` / `--vscode-font-family`）最前面，在设计 token 主文件末尾追加 Claude 暖色变量覆盖，并**同步重算所有修改过的 packed 与 unpacked 条目的 SHA256 `integrity` 与 `size` 写回 `app.asar` header**；
4. **同步安装清单**：自动刷新 `resources/install-manifest.json` 中 exe 与 `app.asar` 的哈希与大小（改前备份），防止自检/修复程序误判损坏而自动还原；
5. **一键总还原**：随时把 `app.asar`、`app.asar.unpacked`、`WorkBuddy-app.exe`、`install-manifest.json` 全部恢复成官方原版。

**只改「界面 UI 字体」**，代码区/等宽字体不受影响（代码保持等宽，不会变楷体）。

## 前置条件

1. **先安装好你想要的字体**（否则改了也不显示）。下载 `.ttf`/`.otf` 后双击 → 点「安装」即可。
2. 电脑上有 **Node.js**（脚本零依赖，但需要 node 运行时）。没装的话去 <https://nodejs.org> 下载安装。
   - 装了 WorkBuddy 的机器一般也自带了 node，双击 `.bat` 会自动找到，无需手动装。

## 用法

### 方式一：双击运行（最简单）

**所有操作都从一个入口开始：双击 `wb-toolbox.bat`**（仓库里叫这个；你本地的副本可能叫"工具箱.bat"）。

弹出菜单：

```
[1] 改字体 + 配色（手动输入字体名）
[2] 更新后一键恢复（用上次的选择）
[3] 体检（只看当前状态，不改任何东西）
[4] 还原官方原样（字体配色、程序文件全部恢复默认）
```

**首次使用**：选 `1`，按提示输入字体名（直接回车 = 用上次的选择），配色那步直接回车即可。会**自动**先关校验开关再改字体配色——不需要分两步。

**WorkBuddy 更新后**：选 `2`，用记住的选择一键恢复，全程无交互。

**恢复到默认**：选 `4`，把字体、配色、exe 校验开关一次性全还原。

> ⚠ 改字体/恢复前**记得先完全退出 WorkBuddy**（托盘图标右键 → 退出，不是关窗口）。脚本检测到程序在跑会直接停手，不会破坏任何文件。

### 方式二：命令行

```bash
# 换字体 + 改配色（自动处理校验开关）
node workbuddy-font-patcher.js "仓耳今楷03"

# 换多个字体（第一个优先，找不到就回退到第二个）
node workbuddy-font-patcher.js "霞鹜文楷, LXGW WenKai"

# 只改配色、不动字体（字体那步直接回车跳过）

# 体检：只看当前状态，不做任何修改
node workbuddy-font-patcher.js check

# 更新后一键恢复：用记住的设置，全程无交互
node workbuddy-font-patcher.js auto

# 总还原：把字体、配色、程序文件全部恢复成官方原样
node workbuddy-font-patcher.js restore
```

校验开关也可以单独操作：

```bash
node workbuddy-fuse-tool.js status    # 只看状态
node workbuddy-fuse-tool.js off       # 关闭校验（改界面的前提）
node workbuddy-fuse-tool.js on        # 恢复官方默认
node workbuddy-fuse-tool.js restore   # 用备份还原整个 exe
```

## 怎么知道字体名？

**别靠翻系统设置猜名字**，直接用工具查——同一个字体在系统里常有两套名字，猜错不报错、只静默失效。

```bash
node font-resolver.js 仓耳      # 或双击工具箱选 [5]
```

输出会明确标注：

```
  仓耳今楷03       ★浏览器用名（推荐填这个）      [仓耳今楷03-W01 (1).ttf]
  仓耳今楷03 W04   ⚠ GDI 注册表名（浏览器可能认不出）  [仓耳今楷03-W04 (1).ttf]
```

**认准带 ★ 的那个**。原因：TTF 的 name 表里通常有两套家族名——

| 名称 | 字段 | 谁在用 |
|---|---|---|
| `仓耳今楷03 W04` | `nid=1 Family` | GDI / 注册表 / 「Windows 字体设置」里显示的名字 |
| `仓耳今楷03` | `nid=16 TypographicFamily` | **Chromium / DirectWrite 实际用的名字（浏览器优先取这个）** |

浏览器优先取 `nid=16`。所以把「Windows 设置」里看到的名字填进 CSS，浏览器**认不出来 → 静默回退默认字体**——不报错、看着像改了其实没生效。

> 验证方法（想要证据的话）：用浏览器控制台跑
> ```js
> ctx.measureText(text).width   // 对比「假字体名」的宽度
> ```
> 宽度相同 = 字体没生效，不同 = 真生效。
> **查注册表、GDI 枚举都只能拿到 nid=1 的名字，判断字体是否生效唯一可靠的手段是浏览器实测。**

需要手动确认时，常见字体对应关系：

- 仓耳今楷 → `仓耳今楷03` / `TsangerJinKai03`
- 霞鹜文楷 → `LXGW WenKai`
- 思源黑体 → `Source Han Sans SC` / `Noto Sans CJK SC`

⚠️ 名字要**一字不差**（「仓耳今楷」和「仓耳今楷03」是两个名字）。v3.3 起脚本会在动手前自动校验并给出建议名。

## 配色改了什么

只改 **light（浅色）主题**，dark 主题不受影响。功能色（红/绿/黄/蓝）一律不动。

| 变量 | 原值 | 改后 |
|---|---|---|
| 主强调色（品牌色） | 青绿 `#00C29A` | 橙棕 `#b7791f` |
| 主背景 | 纯白 `#FFFFFF` | 暖米白 `#f8f7f2` |
| 主文字 | 纯黑 `#000000` | 墨色 `#49432f` |
| 灰阶 1~5 | 冷灰 `#FAFAFA`~`#E6E6E6` | 暖灰 `#faf9f4`~`#ddd7c6` |
| 侧边栏背景 | 冷灰 | `#f6f5ef` |

## 注意事项

- **已全面适配 WorkBuddy 5.13+（v5.0 起）**：支持新版多版本安装目录（`versions/<ver>/WorkBuddy-app.exe`）、混合 packed/unpacked 资源的 SHA256 完整性重算以及 `install-manifest.json` 哈希同步，也向下兼容 5.8.x / 5.5.x 等老版本。
- **动手前必须先完全退出 WorkBuddy**（右下角托盘图标右键 → 退出，不是关窗口），改完再重新打开生效。
- **WorkBuddy 升级更新后，字体、配色、校验开关都会被官方恢复原样**——升级后双击 `wb-toolbox.bat` 选 `[2]` 即可一键恢复。
- 脚本会自动备份原文件（`app.asar.backup` + `.wb-patch-backup/unpacked/` + `WorkBuddy-app.exe.backup` + `install-manifest.json.backup`）。
- 重复运行不会把字体名叠加（自动以原始备份为基底重新生成）。
- 只测过 **Windows**。macOS / Linux 的安装路径已内置探测，但 bat 入口未做跨平台，建议走命令行。

## 升级后失效了怎么办

1. 退出 WorkBuddy
2. 双击 `wb-toolbox.bat`，选 `2`（一键恢复）
3. 完成

如果一键恢复不动，先跑体检看看原因（菜单里 `3`，或命令行 `node workbuddy-font-patcher.js check`）。它会输出：版本、token 主文件位置、字体补丁状态、配色补丁状态、**校验开关状态**。

体检输出里关键两行：

```
token 主文件   : renderer/assets/safe-delete-events-XXXX.css
asar 校验开关  : ❌ 开启中 → 改界面会导致打不开
```

- 如果校验开关显示「开启中」：说明官方更新后把它恢复了，**自动恢复会一并处理**，不用管。
- 如果显示「未找到 token 主文件」：说明官方又改了 CSS 结构，把体检输出贴到 issue 里。

想自己深入定位（只读不改），可以用仓库带的诊断脚本：

```bash
node tools/asar-probe.js   # 输出 asar 结构与挂载点信息
node tools/fuse-check.js   # 探测 exe 的 fuse 校验开关状态
```

> 本工具的配色挂载点是**按内容特征自动识别**的（找定义 `--wb-palette-brand-8` 的那个 CSS），不认文件名，所以官方改文件名不会导致失效。

## 文件说明

| 文件 | 作用 |
|---|---|
| `wb-toolbox.bat` | **唯一入口**：双击后弹菜单，按数字选操作（5 个常用操作全包了） |
| `workbuddy-font-patcher.js` | 核心脚本（纯 Node，零依赖） |
| `workbuddy-fuse-tool.js` | 校验开关专用工具（status / off / on / restore），主流程会自动调用 |
| `font-resolver.js` | 查字体名：区分 ★浏览器用名 与 ⚠GDI注册表名。**填错会静默回退、看着改了其实没生效**。菜单一 [5] 就是它 |
| `tools/asar-probe.js` | asar 结构诊断脚本（只读），新版失效时排查挂载点 |
| `tools/fuse-check.js` | fuse 校验开关探测（只读），判断"改完打不开"是不是校验导致的 |
| `fonts/` | 附赠字体：仓耳今楷（5 字重，免费商用）+ 霞鹜文楷（3 字重，开源 OFL），双击 ttf 即可安装 |

> 你本地的副本可能叫"工具箱.bat"——和 `wb-toolbox.bat` 是同一个文件。

## 更新日志

### v5.0（全面适配 WorkBuddy 5.13+，彻底解决解包白屏问题）

- **适配新版多版本安装布局**：WorkBuddy 5.13+ 将核心程序迁至 `versions/<版本号>/WorkBuddy-app.exe` 与 `versions/<版本号>/resources/app.asar`。主脚本、`workbuddy-fuse-tool.js`、`tools/asar-probe.js`、`tools/fuse-check.js` 全部升级：自动读取 `activation.record` 识别当前激活版本，并向下兼容老版本平铺目录。
- **彻底解决 v4.0/v4.1 的解包白屏问题**：WorkBuddy 5.13.1 采用 packed + unpacked 混合结构（如 195 个 packed + 15 个 unpacked UI 样式，其中 `tokens-*.css` 为 unpacked），且全部条目在 `app.asar` header 中带 SHA256 `integrity` 校验。v5.0 统一处理两类资源——修改 unpacked 磁盘文件的同时，重算其 SHA256 `integrity` 与 `size` 写回 `app.asar` header，并自动关闭 `WorkBuddy-app.exe` 的 `EnableEmbeddedAsarIntegrityValidation` fuse 开关。
- **自动同步 `install-manifest.json`**：改完后自动备份并刷新 manifest 中 `WorkBuddy-app.exe` 与 `resources/app.asar` 的 `sha256` 和 `size`，防止自检/修复程序误判损坏并自动还原。
- **字体规则增强**：显式加入 `--wb-font-family` 变量匹配，完整覆盖新版设计 token 字体栈。
- **总还原增强**：`restore` 一次性还原 `app.asar`、`app.asar.unpacked`、`WorkBuddy-app.exe`、`install-manifest.json`，并修正 exe 备份过期判断（排除仅 fuse 1 字节差异的误报）。

### v4.1（历史记录，已在 v5.0 彻底解决）

**v4.0 的「解包模式」已被实测证伪：会白屏，不要用。**

实测确认：`app.asar` header 里 **renderer 全部 1907 个条目都带 `integrity`（SHA1）校验**，
其中 1709 个是 `unpacked: true`。也就是说——**解包到磁盘的文件同样受完整性保护**，
不是"搬到磁盘就能随便改"。

按 v4.0 改了 42 个文件后，实际后果：

```
改文件 → 校验失败 → 拒绝加载 → 界面空白 + 一直刷新 → 官方自动还原全部文件
```

（连 `.wb-patch-backup` 备份目录也一起被清掉。）

本版措施：

- **解包模式默认拒绝修改**，只保留 `check` / `restore`
- 确需尝试必须显式加 `--unsafe`（高风险，会白屏，不推荐）
- 想真正改 5.8.3+，必须同时做三件事：① 改文件 ② 重算 SHA1 并回写 asar header 的
  integrity 字段（即重打包 asar）③ 关掉 exe 的 `EnableEmbeddedAsarIntegrityValidation` fuse

> **✅ 推荐做法**：5.8.3 及以上直接用 WorkBuddy 官方「设置 → 个性化 / 外观」换皮肤。
> 安全、不会被版本更新冲掉，也不用碰安装目录。

### v4.0

**适配 WorkBuddy 5.8.3+ 的资源结构（补丁部分已被 v4.1 撤回）。**

自 5.8.3 起，官方把整个 `renderer/` 从 asar 搬到了磁盘上：
`resources/app.asar.unpacked/renderer/`（143 个 CSS + index.html），
`app.asar` 从 ~300MB 降到 ~92MB。

本版做了结构识别与分流（这部分仍然有效，用于体检）：

- 自动识别结构：检测到解包目录走新流程，否则回落到旧的 asar 流程（兼容 5.8.2 及更早）
- 配色挂载点在本版为 3 个文件，脚本按内容特征自动识别，无需手工指定

> ❌ 本版宣称的"直接改磁盘文件即可、不用管校验"是**错的**，已在 v4.1 修正并加闸门。

### v3.3

- **修正 v3.2 的一处方向性错误（重要）**：v3.2 说"真实名是 `仓耳今楷03 W04`、`仓耳今楷03` 是错的"——**正好说反了**。实测证明：`仓耳今楷03` 才是浏览器认的名字，`仓耳今楷03 W04` 填进去浏览器认不出、会静默回退。
  根因是当时只查了注册表和 GDI，而这两处给的都是 `nid=1 Family` 名；**Chromium/DirectWrite 优先用 `nid=16 TypographicFamily` 名**，两者不同。
- `font-resolver.js` 重写：同时解析 `nid=1` 与 `nid=16`，输出带 **★浏览器用名** / **⚠GDI 注册表名** 标记，浏览器用名排在最前。
- `workbuddy-font-patcher.js` 新增**字体名预校验**：动手前检查名字是否真能被浏览器识别，命中"GDI 名"或"系统里查无此名"时给出警告 + 建议名，需确认才继续（`--force` / `-y` 跳过，`auto` 模式自动跳过）。
- 工具箱 [1]、[5] 提示文案同步更新（认准 ★ 名字）。
- **判断字体是否生效的正确方法**：浏览器实测渲染宽度——用假字体名做"回退基准"，目标名宽度与之相同就是没生效。查注册表 / GDI 枚举 / TTF `name[1]` 都不可靠。

### v3.2

- **新增 `font-resolver.js`（工具箱 [5]「查字体名字」）**：解决一个隐蔽缺陷——CSS 里填的字体名若与浏览器实际使用的名字对不上，**不会报错**，浏览器只会静默回退默认字体，表现为"看着改了其实没生效"。该工具扫描系统字体（`C:\Windows\Fonts` + 用户字体目录），解析 TTF name 表输出可用名字，支持关键词模糊匹配。
- 工具箱菜单从 4 项扩到 5 项，改字体入口处加了醒目提示。
- ⚠️ 本版对"应该填哪个名字"的判断有误（当时只查了 GDI/注册表），**已在 v3.3 修正**。

### v3.1

- **修复一个会导致「程序退回旧版本」的隐患**：WorkBuddy 升级后会换掉 `WorkBuddy.exe`，但旧的 `.backup` 还留在原处。原逻辑只看备份是否存在，于是在这种"备份存在但已过期"的情况下，还原会拿**旧版 exe 覆盖新版**，导致程序与新版 `app.asar` 不匹配。现在 exe 备份带**过期检测**（比对大小 + MD5，Electron 小版本更新常出现大小不变但内容已变），过期时自动刷新；还原时若备份已过期会直接跳过并说明。体检也会明确标出备份状态。
- 诊断脚本 `tools/asar-probe.js` 修正一处**已被证伪的判断**：不再根据 `debug.log` 里有无 asar 字眼来判断"能否安全修改"，改为真实读取 exe 的 fuse 开关。新版校验在日志系统初始化前就拒绝启动，日志里根本看不到痕迹，原判断会得出完全相反的结论。
- 诊断脚本 `tools/fuse-check.js` 移除硬编码的本机路径，改为自动探测（其他人下载后可直接使用）。
- 桌面端**单一入口**：`wb-toolbox.bat`（中文版叫"工具箱.bat"）合并了原 6 个分散的 bat（patch-font、restore-font、auto-restore、emergency-restore、check、fuse-off），所有操作一个菜单走完。
- bat 强化：用 GBK + CRLF 编码（Windows 中文 cmd 友好），`chcp 65001` 已移除（旧版在密集中文 echo 下渲染不稳）。
- 仓库清理：移除冗余英文 bat，只保留 `wb-toolbox.bat` 一个入口文件。

### v3.0

- **解决「改完打不开」**：官方在 `WorkBuddy.exe` 里开启了 Electron 的 asar 完整性校验（`EnableEmbeddedAsarIntegrityValidation`），改 `app.asar` 会被拒绝启动。本版主流程会先**自动检测并关闭该校验开关**（改 exe 里 1 个字节，改前自动备份 exe）。
- `restore` 升级为**总还原**：app.asar + WorkBuddy.exe + 校验开关，一次全部恢复官方原样，不会退回旧版本。
- 新增 `auto` 模式：记住上次的字体名和配色选择，更新后无交互一键恢复。

### v2.0

- 适配新版 WorkBuddy：**配色挂载点不再认文件名**（旧版 `cb-bridge` 文件已被官方移除），改为按内容特征自动识别设计 token 主文件。
- 配色变量加 `!important`，防止官方调整 CSS 加载顺序导致失效。
- WorkBuddy 升级后自动刷新备份，避免「还原」退回旧版本。
- 新增 `check` 体检模式。

## 免责声明

本工具通过修改本地安装的程序文件实现，属于非官方手段，仅供个人美化使用。使用前会自动备份，但请知悉：改动程序文件有极小概率导致异常（可随时 `wb-toolbox.bat → 4` 还原）；WorkBuddy 升级后需重新应用。
