# agy-deck

[English](./README.md) | 简体中文

[![CI](https://github.com/junwen-lu/agy-deck/actions/workflows/ci.yml/badge.svg)](https://github.com/junwen-lu/agy-deck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/junwen-lu/agy-deck)](https://github.com/junwen-lu/agy-deck/releases)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

面向 **Google Antigravity CLI (`agy`)** 的零依赖、跨平台**中控台与终端体验增强套件**（原名 `agy-solbar`）。纯 Node.js ESM 实现，支持 macOS / Linux / Windows，集成了高密度 4 行自适应状态栏（默认 Solarized Dark + 8 格无缝三色实心方条）、跨终端 `watch` / `cache-ttl` 监控面板、9 套配色主题，以及随插件自动生效的 `/swarm` 留言板语言适配规则。

## 效果预览

![agy-deck 中文预览](./assets/preview-zh.png)

<details>
<summary>纯文本预览</summary>

```text
⏵⏵ bypass permissions on (shift+tab to cycle) · ↑1.2M ↓25k · 128 tok/s
上下文 ■■■■■□□□ 58% · 已用 231k / 400k · 距自动压缩 136k · 上一轮 +13k · ✦ Gemini Neon (极高)
Gemini 5小时 ■▒▒□□□□□ 9%   Gemini 本周 ■■■■■■▒□ 73% 约12小时后用完 · 24小时后重置   Claude 本周 ■■■■■■■□ 89.5% 约17小时后用完 · 24小时后重置
会话 1小时22分 · 22轮对话 · 缓存命中 99% (15:05过期) · 上一轮 1分20秒 · ~$1.45
```

</details>

## 三色时间进度条与内置风格

默认 `gauge` 风格采用 8 格（每格 12.5%）无括号纯前景实心 `■`，严格居中于字高、在任意行距终端零上下超出，一眼就能看清额度消耗相对周期匀速的快慢：

![agy-deck 三色进度语义与内置风格](./assets/pacing-bars.png)

| 颜色 | 含义 |
| :--- | :--- |
| 亮绿 | 实际已消耗额度（正常水位） |
| 暗绿 | 周期已过但尚未用掉的富余量 |
| 中性深灰 | 周期未来剩余时间 |
| 亮红 | 超出周期匀速进度的超前消耗部分 |
| 琥珀黄 | 高水位告警（`>= 75%`） |

## 内置主题

内置 9 套配色（`solarized-dark`、`tokyo-night`、`catppuccin`、`nord`、`dracula`、`gruvbox`、`one-dark`、`solarized-light`，以及无色模式 `mono`）：

![agy-deck 内置主题对比](./assets/themes.png)

## 本地用量账单、交互看板与原生 `/stats` 插件

内置零依赖本地用量、缓存省钱与等值 API 账单分析引擎（Node 22.5+ 只读接入 `conversation_summaries.db` 补全 99%+ 项目与标题归因，自动合并软链接重复路径，增量写入 `stats-cache.json`）：

![agy-deck 交互式用量与账单看板](./assets/stats-zh.png)

### 安装为 Antigravity 插件（解锁 `/stats`、钩子与 `/swarm` 规则）

```bash
# 直接从 GitHub 安装插件
agy plugin install https://github.com/junwen-lu/agy-deck

# 或将本地克隆软链接到插件目录
ln -s /path/to/agy-deck ~/.gemini/config/plugins/agy-deck
```

启用插件后，自动在 `/` 菜单注册 `/stats` 与 `/agy-deck` 命令、加载 `/swarm` 留言板语言适配规则，并按运行端自适应（默认 `hookMode: "auto"`）：
- **Antigravity App / IDE**：纯本地命令（`/stats`、`/stats 今日`、`/stats models 30d`、`/stats projects all`、`/agy-deck doctor`、`/agy-deck hook`、`/agy-deck set ...`）由 `PreInvocation` 钩子以 **0 Token** 内联秒出（`inline`）。
- **Antigravity CLI (`agy`)**：自动切换为零工具预计算注入（`inject`，0 权限弹窗、单轮原样直出）；自然语言追问或 `/stats -i` / `/stats 切换` 则在聊天内弹出交互切换菜单。
- **终端交互看板**：运行 `agy-deck stats -i`（或 `npm run stats:tui`）即可键盘秒切 7 个视图（`←/→` 或 `1–7`）、时间范围（`t`）、来源（`s`）、中英文（`l`）与强制刷新（`r`）。
- **随时切换 Hook 模式**：`/agy-deck hook auto|inline|inject|passthrough` 或终端运行 `agy-deck hook <mode>`。

### 核心能力

- **顶部模式行（联动 Shift + Tab、YOLO、累计 Token 与实时 TPS）**：实时响应 `agy` 的 `cycle_mode`（`auto` / `plan` / `accept-edits` / `default`）与 `--dangerously-skip-permissions` / `always-proceed` 状态，切换显示 `⏵⏵ bypass permissions on`、`⏸ plan mode on`、`⏵⏵ accept edits on`、`⏵⏵ auto mode on`、`▸ default mode`，并在右侧紧跟会话累计输入/输出 Token（`↑入 ↓出`）与上一轮生成速度（`tok/s`，自动剔除工具执行和人工等待耗时；窄屏优先精简提示语，若隐藏模式行则自动回退到第 3 行）。
- **上下文与模型行**：8 格无括号实心方条（采用字体级几何实心块 `■`，无边框、无竖线割裂、在任意行距终端都不顶出，支持自定义格数与 8 套风格）、已用/上限 token、智能距自动压缩提醒（当 `agy` v1.5.30+ 已将分母对齐到自动压缩阈值时，安全水位自动隐藏冗余算式，达到 `>= 75%` 时自动亮起余量告警）、支持识别 `CHECKPOINT` 自动压缩的上一轮增量（压缩轮显示 `压缩后 +xxk`，不再出现跨压缩负数跳变），以及带厂商图标/品牌色与独立高亮推理档位的模型显示（Gemini `✦` 蓝 / Claude `✻` 暖橙 / GPT `◎` 青绿 + `(极高)`/`(高)`/`(中)`/`(低)` 分级着色，英文模式自动显示 `(XHigh)`/`(High)`/`(Medium)`/`(Low)`）。
- **多桶额度与耗尽预测行**：统一按「已用百分比」展示，默认采用 **8 格无缝三色实心方条**（亮绿 `■` = 实际已用，暗绿 `■` = 周期已过未用的富余，中性深灰 `■` = 未来剩余；超速过线时超出部分直接标红 `■`，高水位整体标黄；无色模式自动降级为 `■`/`▒`/`□`，另内置 `gauge`/`shade`/`square`/`parallelogram`/`line`/`capsule`/`block`/`dot` 8 套风格预设）；主额度自带当前模型组前缀（如 `Gemini 5小时`/`Gemini 本周`、`Claude 5小时`/`Claude 本周`），另一组有消耗时动态追加第 3 段；通过本地采样斜率 + 窗口均速兜底预测「约 X 后用完」，仅在预计早于重置耗尽时高亮提示。
- **会话统计行**：基于 `transcript.jsonl`（带 `mtime + size` 缓存）和 `agent_state` 转换，实时统计会话时长、对话轮次、缓存命中率与**绝对过期时刻**（如 `(15:05过期)`，静置多久都不会出现倒计时卡死假信息；事件刷新时若已过期自动标黄提示 `(已过期)`）、上一轮耗时与会话累计等值费用（`~$x.xx`，优先兼容 `agy` 上报的 `cost.total_usd`）。
- **一键安装与卸载向导**：内置 `init` / `uninstall` 子命令，支持 `--dry-run` 预览、写入前自动备份原 `settings.json` 并经确认后更新。
- **跨终端实时观察（零终端绑定）**：内置 `watch`（默认每 30 秒自动刷新并展示动态倒计时）与 `cache-ttl`（支持 `--cwd`、`--json`），可在任意终端分屏或外层状态栏独立定时更新。
- **全终端与跨平台自适应**：
  - 自动检测 `COLORTERM` / `TERM_PROGRAM` / `TERM`，在 macOS 自带 Terminal.app 或未透传真彩色的 SSH / `tmux` 环境中自动降级到 256 色；
  - 支持 `--ascii` / `AGY_DECK_ASCII=1` 纯 ASCII 符号兜底老字体；
  - 根据 `terminal_width` 按优先级逐步精简次要字段，避免状态栏换行错位。
- **插件级体验规则（`rules/AGENTS.md`）**：作为 Antigravity 插件启用时，自动让 `/swarm` 标题、任务说明、留言板汇报与 Overview 计划跟随当前对话语言，并把核心结论置顶以防单行横条截断。
- **主题与字段自定义**：内置 9 套配色（`solarized-dark`、`tokyo-night`、`catppuccin`、`nord`、`dracula`、`gruvbox`、`one-dark`、`solarized-light`、`mono`），支持 `agy-deck set <key> <value>` 一行命令持久化、JSON 配置文件和 `AGY_DECK_*` 环境变量覆盖（自动向后兼容旧 `AGY_SOLBAR_*`）。

## 快速接入 Antigravity CLI（跨平台）

要求 **Node.js >= 20**。

### 方式 1：克隆后使用交互式安装向导（推荐，macOS / Linux / Windows 通用）

```bash
git clone https://github.com/junwen-lu/agy-deck.git
cd agy-deck
node src/index.js init
```

向导会先预览将要写入 `~/.gemini/antigravity-cli/settings.json` 的配置块，经你确认后自动备份原文件（`settings.json.agy-deck.bak`）并写入跨平台的 `node <path>/src/index.js` 命令。

常用选项：
- `node src/index.js init --dry-run` — 仅预览变更，不修改磁盘
- `node src/index.js init --stack` — 保留 `agy` 内置顶栏（写入 `"stack_with_default": true` 与 `"padding": 1`）
- `node src/index.js uninstall` — 从 `settings.json` 安全移除 `statusLine`（写入前自动备份）

### 方式 2：从 GitHub 直接全局安装（免 `git clone`）

```bash
npm install -g github:junwen-lu/agy-deck
agy-deck init --global
```

### 方式 3：手动配置

在 `~/.gemini/antigravity-cli/settings.json` 中手动添加：

```json
{
  "statusLine": {
    "type": "command",
    "command": "node /path/to/agy-deck/src/index.js",
    "enabled": true
  }
}
```

> Unix（macOS / Linux）也兼容使用 POSIX 包装脚本 `"/path/to/agy-deck/bin/statusline.sh"`（优先使用 `PATH` 中的 `node`，并在非交互 shell 下自动回退常见安装路径）。

## 常用命令

```bash
npm run demo                           # 默认示例（满载 4 行 + 耗尽预警）
npm run demo:fresh                     # 新会话冷启动示例（稳态占位）
npm run demo:chill                     # 低消耗示例
npm run demo:crit                      # 高水位告警示例
npm run themes                         # 预览全部 9 套内置主题
npm run styles                         # 在当前终端实时预览 4 种时间进度语义与 8 套进度条风格
npm run doctor                         # 检查运行环境、颜色级别、配置、状态缓存与渲染耗时
npm run verify                         # 运行代码规范守门 + 单元测试

# 一行命令快捷配置（自动写入 ~/.config/agy-deck/config.json）
node src/index.js set theme dracula
node src/index.js set bar-style shade
node src/index.js set bar-width 10
node src/index.js set lang en
node src/index.js set workspace true
node src/index.js unset bar-style
node src/index.js set --reset          # 恢复默认配置

# CLI 预览参数
node src/index.js render --demo --width=140
node src/index.js render --demo --theme=tokyo-night
node src/index.js render --demo --bar-style=shade
node src/index.js render --demo --bar-style=parallelogram
node src/index.js render --demo --en
node src/index.js render --demo --ascii
node src/index.js render --demo --color-level=256
node src/index.js render --demo --yolo
node src/index.js render --demo --compact
node src/index.js render --demo --workspace

# 本地用量、缓存省钱与账单统计（agy 版 ccusage）
npm run stats                          # 最近 7 天每日明细 + 主力模型/项目摘要
npm run stats:today                    # 今日用量汇总
npm run stats:tui                      # 交互式终端看板（←/→ 或 1-7 切视图，t 切范围，s 切来源，l 切中英文）
node src/index.js stats weekly         # 按周统计（近 12 周）
node src/index.js stats monthly        # 按月统计（全部历史）
node src/index.js stats models 30d     # 支持简写组合（如 7d / 14d / 30d / 2w / all）
node src/index.js stats projects all
node src/index.js stats sessions --limit=15
node src/index.js stats --source=all --json   # 合并 CLI + App + IDE 导出 JSON
node src/index.js stats daily 30d --csv       # 导出 CSV 表格
node src/index.js hook [auto|inline|inject|passthrough] # 查看或切换斜杠命令 hook 交付模式

# 实时缓存过期监控与跨终端定时刷新
node src/index.js watch --interval=30          # 任意终端分屏每 30 秒自动刷新完整状态栏
node src/index.js watch --interval=30 --cache-only
node src/index.js cache-ttl --cwd=.            # 单次输出当前目录会话的缓存倒计时
node src/index.js cache-ttl --cwd=. --json     # JSON 输出，方便接入任意外层状态栏 / 脚本
node src/index.js config                       # 导出当前生效的完整 JSON 配置
```

### 关于静置时的缓存有效期显示说明

`agy` 的 `statusLine.command` 采用事件驱动（状态变化、按键或模型输出时触发，单次执行超过 5 秒会被终止，目前无原生定时刷新间隔）。因此 `agy-deck` 在设计上遵循「**不展示会卡死的假倒计时**」原则：

1. **`agy` 主状态栏内**：默认只展示不会过时的**绝对过期时刻**（如 `(15:05过期)` / `(exp 15:05)`），静置多久都能对照系统时间零误差判断是否过期；一旦触发重绘且已超时，则标黄变为 `(已过期)`。
2. **需要定时跳动的倒计时**：可在任意终端（iTerm2 / Ghostty / WezTerm / Kitty / Alacritty / Warp / Windows Terminal / VS Code / SSH）另开分屏运行 `agy-deck watch --interval=30`，或用 `agy-deck cache-ttl --cwd=<dir> [--json]` 接入 `tmux`、`Zellij`、`WezTerm`、`iTerm2 Status Bar`、`SketchyBar`、`Waybar` 等外层状态栏。

<details>
<summary>外层状态栏一键接入示例（tmux / WezTerm / SketchyBar / Zellij）</summary>

**tmux (`~/.tmux.conf`)**
```tmux
set -g status-interval 15
set -g status-right '#(agy-deck cache-ttl --cwd="#{pane_current_path}" --no-color) | %H:%M'
```

**WezTerm (`~/.wezterm.lua`)**
```lua
wezterm.on('update-right-status', function(window, pane)
  local cwd = pane:get_current_working_dir()
  if not cwd then return end
  local ok, stdout = wezterm.run_child_process({
    'agy-deck', 'cache-ttl', '--cwd=' .. cwd.file_path, '--no-color',
  })
  if ok and stdout ~= '' then
    window:set_right_status(stdout:gsub('%s+$', '') .. '  ')
  end
end)
```

**SketchyBar (`sketchybarrc`)**
```sh
sketchybar --add item agy_cache right \
           --set agy_cache update_freq=15 \
                 script='sketchybar --set "$NAME" label="$(agy-deck cache-ttl --no-color)"'
```

**Zellij / 任意终端分屏**
```sh
agy-deck watch --interval=15 --cache-only
```

</details>

## 自定义配置

支持两种方式（环境变量优先级高于配置文件，并自动向后兼容旧 `~/.config/agy-solbar/config.json` 与 `AGY_SOLBAR_*`）：

### 1. 配置文件 `~/.config/agy-deck/config.json`

可用 `node src/index.js config > ~/.config/agy-deck/config.json` 生成模板后按需修改，例如：

```json
{
  "theme": "solarized-dark",
  "lang": "zh",
  "barStyle": "gauge",
  "barWidth": 8,
  "ascii": false,
  "colorLevel": "auto",
  "quotaMode": "dynamic",
  "cacheTtlMode": "clock",
  "stableHeight": true,
  "compact": false,
  "fields": {
    "model": true,
    "compactRemaining": true,
    "lastDelta": true,
    "cacheHit": true,
    "workspace": false,
    "agentStatus": false
  }
}
```

### 2. 环境变量

- `AGY_DECK_THEME`：切换主题（`solarized-dark` / `solarized-light` / `nord` / `catppuccin` / `tokyo-night` / `dracula` / `gruvbox` / `one-dark` / `mono`）
- `AGY_DECK_BAR_STYLE`：切换内置进度条风格（`gauge` 默认无缝三色方条 / `shade` 方括号网点 / `square` 小方块 / `parallelogram` 斜块 / `line` 现代细条 / `capsule` 胶囊半块 / `block` 方块 / `dot` 圆点）
- `AGY_DECK_BAR_WIDTH`：进度条格数（`3`–`20`，默认 `8`）
- `AGY_DECK_COLOR_LEVEL`：色彩输出级别（`auto` 自动检测，默认 / `truecolor` / `256` / `none`）
- `AGY_DECK_ASCII=1`：启用纯 ASCII 符号模式（兼容不支持特殊 Unicode 的终端字体）
- `AGY_DECK_COMPACT=1`：精简模式（隐藏距自动压缩、上一轮增量、缓存命中、上一轮耗时、累计 Token、TPS 与费用）
- `AGY_DECK_QUOTA_MODE`：额度展示策略（`dynamic` 默认动态三段 / `active` 仅当前组 / `all` 始终展示次组）
- `AGY_DECK_STABLE_HEIGHT=0`：关闭冷启动第 3 行占位（默认开启，避免首轮对话前后高度跳变）
- `AGY_DECK_YOLO=1|0`：手动强制开启或关闭 `YOLO` 警示（默认自动检测父进程 `--dangerously-skip-permissions` 与 `toolPermission: "always-proceed"`）
- `AGY_DECK_CACHE_TTL_SECONDS`：提示词缓存滑动 TTL 秒数（默认 `300`，即 5 分钟；Claude 1 小时缓存可设为 `3600`）
- `AGY_DECK_CACHE_TTL_MODE`：主状态栏缓存有效期格式（`clock` 默认绝对时刻 `(15:05过期)` / `countdown` 相对倒计时）
- `AGY_DECK_HOOK_MODE`：斜杠命令 `PreInvocation` 钩子输出模式（`auto` 默认跨端自适应：App/IDE 走 0 Token `inline` 内联渲染，CLI 自动走零工具调用 `inject` 预计算注入以避免空白；也支持显式指定 `inline` / `inject` / `passthrough`）
- `AGY_DECK_HIDE`：逗号分隔隐藏指定字段（如 `mode,model,model_badge,quota_prefix,pacing,yolo,compact_remaining,last_delta,cache_hit,cache_ttl,last_duration,tokens,tps,cost,line3`）
- `AGY_DECK_SHOW_WORKSPACE=1` / `AGY_DECK_SHOW_AGENT_STATUS=1`：在替换默认顶栏时显示目录、Git 分支、模式与子代理状态
- `AGY_DECK_LANG=en`：切换英文标签
- `AGY_DECK_CONFIG` / `AGY_DECK_STATE_DIR`：自定义配置文件或状态缓存路径
- `NO_COLOR=1` / `AGY_DECK_NO_COLOR=1`：关闭 ANSI 颜色

## 目录结构

```text
agy-deck/
├── LICENSE                    # MIT 开源协议
├── CHANGELOG.md               # 版本更新记录
├── CONTRIBUTING.md            # 贡献指南与代码规范
├── plugin.json                # Antigravity 插件清单
├── hooks.json                 # 跨端自适应 PreInvocation 原生 /stats 与 /agy-deck 命令钩子
├── package.json               # Node ESM 项目配置（零依赖）
├── assets/                    # Retina 效果预览、进度语义与主题对比截图
├── bin/
│   └── statusline.sh          # POSIX sh 包装启动器（Unix 可选）
├── rules/
│   └── AGENTS.md              # 附带的插件体验规则（/swarm 留言板跟随对话语言与精炼摘要）
├── skills/
│   ├── agy-deck/              # /agy-deck 插件 Skill
│   └── stats/                 # /stats 原生斜杠命令 Skill
├── scripts/
│   └── check.js               # 零依赖语法、格式卫生与分层守门检查
├── src/
│   ├── index.js               # 极薄 stdin 热路径入口（子命令按需动态加载）
│   ├── commands.js            # 按需加载的子命令分发（init / set / styles / watch / stats / doctor 等）
│   ├── hook.js                # 极薄跨端自适应 PreInvocation 钩子入口（App/IDE 零 Token 内联，CLI 零工具预注入）
│   ├── setup.js               # 安全交互式安装与卸载向导（含自动备份与 --dry-run）
│   ├── fs-utils.js            # 统一 expandHome、JSON 安全读取与原子写入
│   ├── ansi.js                # Truecolor / 256 色自动降级与零分配 CJK 宽度计算
│   ├── format.js              # Token、额度、耗时、时刻与 TPS 纯格式化函数
│   ├── config.js              # 声明式 CONFIG_SCHEMA（统一文件、环境变量与 set/unset 校验）
│   ├── theme.js               # 9 套内置配色表（默认 Solarized Dark）
│   ├── pricing.js             # 各模型按量参考单价表与等值美元估算
│   ├── transcript.js          # 字节偏移增量 transcript.jsonl 解析器（3 轮滚动缓存）
│   ├── state.js               # 本地状态缓存（额度消耗斜率采样、增量游标与轮次计时）
│   ├── quota.js               # 多桶识别、动态三段筛选与耗尽预测
│   ├── parse-core.js          # 热路径 agy stdin JSON 标准化与差分快照持久化
│   ├── demo.js                # 示例数据生成（不进入 stdin 热路径）
│   ├── parse.js               # 兼容层入口（转发 parse-core 与 demo）
│   ├── render.js              # 动态模式行 + 3 行指标排版、8 格无缝三色方条/多风格/ASCII 进度条与窄屏降级
│   ├── live.js                # 跨终端实时会话查询与定时刷新（cache-ttl / watch）
│   └── stats.js               # 本地增量缓存用量、缓存省钱与账单分析引擎（stats）
└── tests/                     # node:test 测试套件（statusline / perf-engine / config-schema / cli-hotpath / stats）
```

## 更新日志与开源协议

完整版本变更见 [CHANGELOG.md](./CHANGELOG.md)，本项目采用 [MIT](./LICENSE) 协议开源。
