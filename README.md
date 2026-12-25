# soutu-jm

以图搜本 → 禁漫查 jm 号 → 有人喊下再下，一条龙的命令行小工具。

- `search`：用 [soutubot.moe](https://soutubot.moe) 以图搜本，拿到 nhentai 等站点的作品本名。
- `jm` / `resolve`：拿本名去 **18comic.vip（禁漫）** 查有没有这本、对应的 `jm` 号是多少。
- `download`：只有你明确要求时才下。支持发 `jm<号>` 触发 Yunzai 的 **TomyJan(tj) 插件**，也支持直接调用本机 `jmcomic` CLI。

> **18+ 提示**：这个工具面向成年人，用于查找/下载成人漫画。请确认你所在地区允许此类内容，并遵守目标站点的条款；不要用来传播未成年人相关内容或侵犯版权。仓库本身不包含任何成人内容、站点账号或 Cookie。

## 它解决什么

以前三步是散的：

1. 截图发出去搜本，搜到的是 nhentai 的标题；
2. 要去 18comic 搜这个标题，看看有没有、对应 jm 号是多少；
3. 确定要下，再把 `jm号` 交给群里的 tj 插件，或者本机 `jmcomic`。

`soutu-jm` 把 1→2 串起来了；第 3 步单独放在 `download`，**查号不会顺手下载**。只有命令里明确带 `download` 或 `--download` 才会触发下载。

## 要求

- **Node.js >= 22**（用内置 `fetch` / `WebSocket`，没有 npm 依赖）
- Windows 上默认自动找 **Microsoft Edge**（也支持 Chrome；其他系统用 `--browser` 或 `SOUTU_JM_BROWSER` 指路径）
- 想用 `--via local`：本机装好 [`jmcomic`](https://pypi.org/project/jmcomic/)（`pip install jmcomic`）
- 想用 `--via tj`：有一个连在 OneBot 11 上的 Yunzai，并启用了 TomyJan 插件的 JM 下载

不需要 `npm install`。想全局用可以 `npm link`，或者直接 `node bin/soutu-jm.mjs`。

## 快速开始

```bash
node bin/soutu-jm.mjs search ./screenshot.png
# 拿到本名后查号
node bin/soutu-jm.mjs jm "作品本名或关键词"

# 或者一步到位：图片 → 本名 → jm 号（只查不下）
node bin/soutu-jm.mjs resolve ./screenshot.png
```

首次运行会弹出一个真实的 Edge 窗口过 Cloudflare。等它自己跳转就行；如果站点要求点一下验证，手动点一下，之后同资料目录下会记住通过状态。18comic 的 Cloudflare 拦截的是直接 HTTP，所以这里用的是真实浏览器窗口，不是 headless 抓取。

### 查到号了，有人喊下再下

```bash
# 方式一：发 jm<号> 到群里，让 Yunzai tj 插件下载并转 PDF/发文件
node bin/soutu-jm.mjs download 1498814 --via tj --group 123456789 --onebot ws://127.0.0.1:3001

# 方式二：直接跑本机 jmcomic，下图片到指定目录（不转 PDF、不发群）
node bin/soutu-jm.mjs download 1498814 --via local --out ./downloads

# 方式三：只打印要发给 tj 的命令，不发送、不下载
node bin/soutu-jm.mjs download 1498814 --via print
```

也可以把下载接在 `resolve` 后面（只有命中才下）：

```bash
node bin/soutu-jm.mjs resolve ./screenshot.png --download --via print
```

`download` 的默认 `--via auto` 规则：配了 `ONEBOT_WS_URL` + `ONEBOT_GROUP_ID`（或传了 `--onebot` + `--group`）就走 **tj**，否则走本机 **jmcomic**。如果只想查号，不传 `download` 就不会下。

## 关于 tj 模式

tj 插件的 JM 下载规则是收到 `jm<数字>` 就下载，所以 `--via tj` 做的事情就是通过 OneBot 往指定群发一条 `jm<号>`（可用 `JM_COMMAND_PREFIX` 改前缀，默认 `jm`）。

**注意**：如果发消息的 QQ 账号就是 Yunzai 自己，并且 NapCat 没开 `reportSelfMessage`，自发消息不会回到 Yunzai 的事件里，tj 不会触发。这种情况有两个办法：

- 用另一个 OneBot 账号/另一个人发 `jm号`；
- 或者用 `--via local` 直接调本机 `jmcomic` 下载。

PDF 密码来自 **tj 插件自己的配置**（`Yunzai-TomyJan-Plugin/config/config.json` 里的 `JMComic.pdfPassword`），不是 `soutu-jm` 写死的；tj 的 `sendPdfPassword` 默认是 `false`，不会主动把密码发出来，需要的话自己看 tj 配置或让对方发。`--via local` 只下图片、不生成加密 PDF。

## 命令参考

### `search <图片> [--top N] [--strict] [--json]`

用 soutubot 以图搜本。`--top` 默认显示 3 条，`resolve` 只用最高分那条。`--strict` 会提高一点匹配严格度。分数低于 50 基本是误配，别当确定出处。

### `jm <关键词...>`

直接搜 18comic，按搜索卡片的顺序列出 `jm号 + 标题`，默认前 10 条。如果查询词是整串日文标题/太长且没字面命中，会自动拆成“去社团标签的主标题 → 去掉码字 → 按 `～`/`~` 等分出的副标题 → 社团名”再试；像“芙莉莲”这种短中文词，站点能搜到日文标题但字面不重合，会直接信任站点结果。

### `resolve <图片> [--strict] [--top N] [--download ...]`

1. `search` 得到最高分本名；
2. 用本名自动调 `jm` 的拆词逻辑，只接受标题重合度够高的结果，避免把“18comic 没搜到时退回的最新 80 本”当成命中；
3. 命中就打印 `jm号`、禁漫标题、链接和候选；没命中明确说没找到，不乱报号；
4. 不带 `--download` 绝不下。

### `download <jm号> [--via auto|tj|local|print]`

- `--via tj`：OneBot 群发 `jm<号>`，环境变量 `ONEBOT_WS_URL`、`ONEBOT_GROUP_ID`、可选 `ONEBOT_ACCESS_TOKEN`（也支持 `--onebot`、`--group`、`--onebot-token`）。
- `--via local`：调本机 `jmcomic`，输出目录由 `--out` 指定，默认 `./downloads/jm<号>/`；`--bin` / `JMCOMIC_BIN` 可指定可执行文件。
- `--via print`：只打印 `jm<号>`。
- `--dry-run`：local 模式只生成配置并打印将要执行的命令，不下载。
- `--json`：所有命令都支持，方便接别的程序。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `SOUTU_JM_BROWSER` | Edge/Chrome 可执行文件，默认自动找 |
| `SOUTU_JM_PROFILE` | 浏览器资料目录，默认 `~/.soutu-jm/browser` |
| `SOUTU_JM_PROXY` | 显式给浏览器设代理；不设时用系统代理 |
| `SOUTU_JM_HOME` | 配置缓存目录，默认 `~/.soutu-jm`；local 模式的 option 文件写这里 |
| `ONEBOT_WS_URL` / `ONEBOT_GROUP_ID` / `ONEBOT_ACCESS_TOKEN` | tj 模式 |
| `JM_COMMAND_PREFIX` | 触发 tj 的前缀，默认 `jm` |
| `JMCOMIC_BIN` | local 模式的 jmcomic 可执行文件 |

## 已验证

在 Windows 11 + Node 22 + Edge 上跑通：

- `search`：图片 → soutubot → 本名、分数、作者/社团
- `jm`：完整标题自动拆词命中禁漫；中文短词直接搜也正常
- `resolve`：同一张图 → 本名 → 禁漫 jm 号全链路
- `download --via print`、`--via local --dry-run`、OneBot 发送失败时的错误处理
- 单元测试：`node --test`

18comic/soutubot 的 Cloudflare 策略、页面结构随时可能变；如果脚本突然搜不到，先看浏览器窗口是不是卡在验证，或更新解析。

## 目录

```
bin/soutu-jm.mjs          CLI 入口
src/browser.mjs           零依赖 Edge/Chrome CDP 封装（真实窗口过 Cloudflare）
src/soutubot.mjs          soutubot 以图搜本 + 结果解析
src/jmcomic-search.mjs    18comic 搜索、本名拆词、标题匹配
src/workflow.mjs          图片 → 本名 → jm 号的整合流程
src/onebot.mjs            OneBot 11 最小客户端（发 jm 命令触发 tj）
src/download.mjs          tj / 本机 jmcomic 下载适配器
test/core.test.mjs        纯函数单元测试
```

## License

MIT
