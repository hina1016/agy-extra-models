# Antigravity · extra models

简体中文 | [English](README.en.md)

> **开发中。** 核心代码来自 [magpie-agy-native](https://github.com/hina1016/magpie-agy-native)，在那边已经实际运行。独立版自己的部分（配置向导、开机自启、兼容性检查）都已写好，并对着一个模拟网关跑通了：key 存进钥匙串、看护进程由 launchd 拉起、换 key 和升级时端点无缝交接、卸载后不留东西。2026-11-30 又在真实网关（AxonHub）上配合 agy 跑通了一遍。桌面 App 还没验收，也还没发布到 npm。标了“规划中”的部分还不能用。

`agy-extra-models` 把你自备端点上的模型追加进 Antigravity 自带的模型列表，桌面 App 和终端里的 `agy` 都适用。它是 magpie-agy-native 的独立版，不需要 magpie。

- Antigravity 保持 Google 登录，Google 的模型一个不少。
- 你的模型排在 Google 模型后面，可以在模型选择器里直接选，也能担任 Orchestrator 的编排模型和执行模型。
- 不修改 App，也不重签名；关掉就恢复原样。

## 需要自备什么

一个 Gemini 格式的端点（`/v1beta/models/<模型>:streamGenerateContent`）和它的 key。本项目只负责 Antigravity 这一侧：不做协议转换，也不担保具体网关。

除了 Google 自己，几乎没有服务商直接提供 Gemini 格式，所以要用其他家的模型，一般要经过一个能把请求转成各家格式的网关。想同时用好几家的模型，选一个统一网关最省事：一个地址、一个 key 就能接多家。只要网关能接收 Gemini 格式的请求，并通过添加模型时的检查，就能用。

**验证过的例子**

- [magpie](https://github.com/yetone/magpie)（0.1.5070）。用 magpie 的话，直接装 [magpie-agy-native](https://github.com/hina1016/magpie-agy-native) 更省事，不用填端点。
- [AxonHub](https://github.com/looplj/axonhub)（v1.0.0-beta12，2026-11-29）：端点地址填 `/v1beta` 或 `/gemini/v1beta` 前面那部分。DeepSeek 六项检查全过，GPT 过五项（GPT 本来就不返回思考）；当时它的 Claude 渠道被上游限流，没测成。2026-11-30 用 `setup` 加了 grok-4.7，再用 agy 跑通：模型列表、读文件的工具调用、档位，以及同一个会话里切回 Gemini。

你用的网关通过了检查？欢迎把检查结果贴到 issue 里，我们会补进这份列表。

## 适合谁

- 你在用 Antigravity，想在里面用 Google 以外的模型，又不想丢掉 Google 登录和 Google 自己的模型。
- 你有一个能接收 Gemini 格式的网关，或者愿意架一个。
- 你希望长对话按模型真实的上下文窗口压缩，而不是被卡在 256K。

目前只支持 macOS：Linux 还没验收，Windows 暂不支持，原因见[需要注意什么](#需要注意什么)。

如果你介意 Google 能看出你的客户端和原版不同，就不适合用它，具体差异也在[需要注意什么](#需要注意什么)里。

## 如何快速开始

前提：macOS，Node.js 20 或更新的版本，已安装 Antigravity，并有一个 Gemini 格式的端点。

1. 安装 `agy-extra-models`。还没发布到 npm，现在先从仓库装：克隆下来，在目录里运行 `npm install -g .`。
2. 运行 `agy-extra-models setup`：填端点地址和 key，再从端点的模型列表里选要加的模型。key 存进 macOS 钥匙串，不写进文件。
3. 端点没报的数值（窗口、最大输出、档位）会问你，并给出 [models.dev](https://models.dev) 的公开数据，回车即采用。
4. 每个模型先检查一遍（见[兼容性检查](#兼容性检查)），通过了才加进去。然后向导写好配置，装好开机自启的看护进程，等本地端点起来。
5. 重启 Antigravity；用 `agy` 的话，新开一个终端。打开模型选择器，Google 模型后面就是你的模型。在终端里，可以用 `agy models` 查看列表。

| 命令 | 做什么 |
| --- | --- |
| `agy-extra-models setup` | 填端点和 key，选模型；再运行一次可以换 key |
| `agy-extra-models add` | 再加几个模型 |
| `agy-extra-models remove <模型 id>` | 删掉模型 |
| `agy-extra-models on`、`off` | 打开、关掉。关掉后开机不再启动，shell 配置里的那段代码也会删掉 |
| `agy-extra-models status` | 看配置、key、看护进程、本地端点和 shell 配置现在的状态，以及最近的问题 |
| `agy-extra-models doctor` | 只检查，不改配置 |
| `agy-extra-models uninstall` | 关掉，删掉钥匙串里的 key，再问你要不要删数据目录 |

## 配置

配置在 `~/.config/agy-extra-models/config.json`，`setup`、`add`、`remove` 都改的是它。也可以直接编辑，保存后看护进程会自己读取；改了模型要重启 Antigravity 才生效。key 不在这个文件里，在钥匙串里名为 `agy-extra-models` 的项目中。

| 字段 | 说明 |
| --- | --- |
| `endpoint` | 端点地址，`/v1beta` 前面那部分 |
| `models` | 模型列表。每个模型有 `id`、`name`、`context`（窗口）、`output`（最大输出）、`levels`（档位）、`images`（是否接受图片）；`from` 记着每个数值的来源（`endpoint`、`models.dev`、`you`），`checked` 是检查通过的时间 |
| `on` | 开关 |
| `port` | 本地端点的端口，默认 47390 |
| `shell` | 写进哪些 shell：`all`（默认，终端里的 agy 也生效）、`app`（只给 Antigravity 的 App）、`off`（不写，自己设置 `CLOUD_CODE_URL`） |
| `orchestrator` | 你的模型担任哪些 Orchestrator 角色：`both`（默认）、`executors`（只当执行模型）、`off` |

一般用不到的还有这几个：

- `upstream`：Google Cloud Code 的地址。
- `proxy`：连接 Google 时用的 HTTP 代理；不设的话，用运行 `setup` 或 `on` 时 shell 里的 `HTTPS_PROXY`。
- `maxEntries`：最多追加多少个条目，每个档位算一个。
- `apiProvider`：追加的条目声明的 apiProvider；改成 Google 系的值，会重新受 256K 上限约束。
- `sessionHeader`：一个请求头的名字。设了以后，发给端点的请求会带上它，值是会话 id，网关可以据此把同一个会话留在同一个账号上，缓存更容易命中。

## 功能

- **追加，不替换**：Google 下发的模型条目原样保留，你的模型排在后面。有推理档位的模型，和 Gemini 一样带档位子菜单。
- **模型信息自动补齐**：窗口、最大输出、档位优先用端点自己报的；端点没给，先问你，并预填 [models.dev](https://models.dev) 的公开数据，回车即采用。代码里不内置任何模型的默认值。
- **按真实窗口压缩上下文**：压缩点跟着模型自己的上下文窗口走，不受 Antigravity 给 Google 系模型设的 256K 上限。压缩点是窗口减去条目声明的最大输出（不足 4 万按 4 万算）。声明值取模型自己的最大输出，但最多 64K、不超过窗口一半，所以窗口 1M 的模型在约 93 万到 96 万之间压缩。这个声明值也是每一轮最多能输出的量（思考也算在内）。
- **Orchestrator**：你的模型可以选作编排模型，也可以选作执行模型；也能和 Google 模型混搭，比如 Gemini 规划、你的模型执行。
- **终端里的 `agy` 同样生效**。
- **不改 App**：不修改、不重签 Antigravity，它照常自动更新。关掉后，Antigravity 就回到直连 Google。
- **说清楚哪里不兼容**：添加模型时先检查端点，不符合要求就说明是哪一项；出错时注明是端点还是本项目的问题。

### 兼容性检查

`agy-extra-models doctor` 给端点发几个很小的请求，看它的模型能不能加进 Antigravity，会花一点额度。请求的写法和本地端点实际发出去的一样，每个档位各试一次。`setup` 和 `add` 添加模型时会自动跑一遍；运行中也按同样几条检查回包（规划中）。

```sh
agy-extra-models doctor --endpoint <地址> --model <模型> --key-file <只存着 key 的文件>
```

`--endpoint` 是 `/v1beta` 前面那部分地址。key 也可以放在环境变量 `AGY_EXTRA_MODELS_KEY` 里。输出语言跟随 `LANG`。

| 检查项 | 不通过时 |
| --- | --- |
| Gemini 格式 | 不能添加：这个地址只认 OpenAI 格式，需要在前面加一个网关 |
| 用量回报 | 不能添加：长对话不会按时压缩，最后会超窗报错 |
| 工具调用 | 不能添加：Antigravity 读写文件全靠工具 |
| 工具结果回传 | 不能添加：工具结果按本地端点转发时的写法送回后，端点要能接着回答，否则每次调用工具之后都会出错。本地端点会把工具结果放进 user 回合，并给每个调用换回模型自己的签名 |
| 调用 id | 提示：一轮里有多个调用时，结果可能对应错 |
| 档位 | 被拒的档位不放进选择器；不起作用就只给一个条目 |
| 思考内容 | 提示：看不到思考过程，缓存效果可能变差 |

## 需要注意什么

- **平台**：核心部分只在 macOS（Apple Silicon）上验证过。Linux 走的是同一条路径，但还没验收。Windows 暂不支持：本项目通过 shell 配置文件把 `CLOUD_CODE_URL` 交给 Antigravity，而 Windows 上的 Antigravity 不从 shell 读取环境。
- **依赖未公开的机制**：改道靠的是 Antigravity 语言服务认的环境变量 `CLOUD_CODE_URL`。Google 没有公开这个变量，新版本可能会去掉。去掉之后，本项目只是不再生效，Antigravity 本身照常可用。
- **不能和 magpie-agy-native 同时开**：两者用同一个本地端口，二选一。
- **会改 shell 配置**：
  - 打开时会在登录 shell 的配置文件（zsh 是 `~/.zshrc`）里写入一段带标记的代码。这段代码只在本地端点在线、并且回复表明自己是本项目的端点时，才导出 `CLOUD_CODE_URL`。端口上换成了别的程序（包括 magpie-agy-native 的端点），它什么也不做，Antigravity 照常直连 Google，你的 Google 令牌不会发给那个程序。
  - 第一次修改前，原文件会备份到 `~/.config/agy-extra-models/backups/`。
  - 关掉时（`off` 或 `uninstall`），这段代码会被删掉，文件恢复成写入前的样子。配置文件如果是本项目新建的，删完变空后整个文件也会删掉。
  - 如果没运行 `uninstall` 就删掉了本项目，请手动删掉 `# >>> agy-extra-models >>>` 到 `# <<< agy-extra-models <<<` 这两行及其之间的内容，它可能在 `~/.zshrc`、`~/.bash_profile`、`~/.bash_login`、`~/.profile` 或 `~/.config/fish/config.fish` 里。删掉之前，只要端口上没有本项目的端点，这段代码就不会生效。
  - 不想让它改 shell 配置，就把 `shell` 设为 `off`，自己设置 `CLOUD_CODE_URL`。
- **改动要重启才生效**：开关、调整模型之后，都要重启 Antigravity；`agy` 要新开终端。
- **开机自启的看护进程**：`setup` 在 `~/Library/LaunchAgents` 里装一个 LaunchAgent，登录时启动看护进程，由它拉起本地端点。macOS 会把它列在“系统设置 > 通用 > 登录项与扩展”的后台项目里；在那里关掉的话，它就不会随登录启动。换 key 或升级本项目之后，本地端点会交接给新的一个，正在进行的请求不会被打断。
- **本地端点承载 Antigravity 的全部 Google 流量**：所有请求都经过 `127.0.0.1:47390`。端点退出后，看护进程会把它重新拉起；端点不在的那段时间，已经开着的 Antigravity 连不上 Google，重启 Antigravity 就能恢复直连。
- **Orchestrator 的取舍**：为了让你的模型留在 Orchestrator 的候选名单里，本项目把实验开关 `use-aicode-mendel` 改为 false，让开关刷新继续走 Cloud Code。Google 能看到这个差异。
- **账号风险**：
  - 端点把 Antigravity 的请求转给 Google 时，是用它自己的 HTTP 客户端（Node 的 `fetch`）重新发出的，不是语言服务自己的 Go 客户端。请求体和 Antigravity 带的请求头照原样转发，但连接本身不一样：TLS 库是 Node 的 OpenSSL 而不是 Go 的，走 HTTP/1.1，请求头名是小写、顺序也不同，还多了语言服务不发的 `Accept: */*`、`Accept-Language: *`、`Sec-Fetch-Mode: cors` 和 `Connection: keep-alive`。你账号的每一个请求都是这样，不只是上一条的开关。
  - 在同一个会话里混用模型时，Google 还会看到不是它的模型生成的回合（见[隐私](#隐私)）。
  - 所以 Google 能分辨出这套组合和原版客户端，不能保证不被识别或限制。是否使用、是否符合服务条款，请自行判断。

## 隐私

**你的模型的请求**：只发给你自备的端点，不经过 Google，也不带你的 Google 令牌。

**Google 模型的请求**：经本地端点转发给 Google，请求体不做改动（连接上的差异见[需要注意什么](#需要注意什么)里的账号风险），端点不记录内容。

**仍会发给 Google 的内容**：下面两种情况来自 Antigravity 自身，和本项目无关。

- 同一个会话里切回 Google 模型时，整段历史（包括你的模型的回合）都会发给 Google。
- Antigravity 的安全检查（Gemini Flash Lite）会发送最近几步操作的摘录；长会话的检查点摘要也由它生成。

**本地保存的东西**：key 只在 macOS 钥匙串里，看护进程启动时读出来，经环境变量交给本地端点，不经过任何文件。配置、端点日志（不记请求内容和令牌；拒绝某个请求时，记下是因为哪个请求头）、占位编号、推理签名、models.dev 数据的缓存、shell 配置的备份，以及哪些配置文件是本项目新建的，都放在 `~/.config/agy-extra-models/` 里。

**只在本机**：端点只监听 `127.0.0.1`，也只接受本机 Antigravity 和 agy 的请求：
- Host 必须是 `127.0.0.1:端口` 或 `localhost:端口`；
- 带 `Origin` 或任何 `Sec-Fetch-*` 请求头的请求（浏览器发出的）会被拒绝；
- 生成请求还必须是 `Content-Type: application/json`。

所以网页没法借它调用你端点上的模型，也没法经它访问 Google。管理接口还需要本地令牌。

## 和 magpie-agy-native 的关系

- 本项目从 magpie-agy-native 的核心（本地端点、看护进程和它们的测试）起步，放在 `core/`，并在这里独立发展：独立版需要的改动直接改 `core/`，不回头改父项目。那边由 magpie 的插件宿主运行看护进程，这里由 launchd 运行（`src/runner.mjs`）。
- 父项目之后的更新用 `npm run sync-core` 合并进来。`core/SOURCE.json` 记着上次合并到父项目的哪个 commit，以它为基线三方合并：只有一边改过的文件取那一边，两边都改过的用 `git merge-file` 合并；有冲突时文件里会留下 git 的冲突标记，解决之后才能再同步。
- 只读父项目已经提交的内容，所以先在父项目提交，再同步。

```sh
npm run sync-core     # 把 magpie-agy-native 的更新合并进 core/
npm run check-core    # 只看同步会做什么，不改文件
npm test              # 跑核心和独立版自己的测试
```

## 许可证

[MIT](LICENSE)。

- 核心代码来自 [magpie-agy-native](https://github.com/hina1016/magpie-agy-native)（MIT）。
- 灵感来自 [AGY Lab](https://github.com/Fanch-hui/agy-lab)：在语言服务和 Google 之间放一个本地端点，在模型目录里追加条目，再接管这些条目的生成请求。本项目没有使用 AGY Lab 的代码，两者的做法也不同，详见 [NOTICE.md](NOTICE.md)。
- Antigravity、agy 和 Google Cloud Code 是 Google 的产品。本项目与 Google、magpie 的作者以及 AGY Lab 均无关联。
