# redys-cli

[English](README.md) · **简体中文**

在终端或脚本里检查 Redis 单机实例的键、值、过期时间和 Stream。命令入口为 `redys-cli`，可与官方 `redis-cli` 并存。运行需要 Node.js 22+，客户端通过 ioredis 直连 Redis。

## 安装与快速开始

在 macOS 或 Linux 上可通过 [Homebrew](https://github.com/cognelis/homebrew-tools) 安装，包含 Bash、Zsh 和 Fish 补全。Homebrew 会安装 Node.js。命令名为 `redys-cli`，可与 Redis 官方的 `redis-cli` 共存。

```sh
brew install cognelis/tools/redys-cli
redys-cli --version
```

也可以通过 npm 安装，需要 Node.js 22 或更高版本。

```sh
npm install --global @cognelis/redys-cli
redys-cli --version
```

从源码安装时，在项目根目录运行以下命令。

```sh
npm ci
npm link
redys-cli --version
```

连接前可以先[生成离线请求计划](#离线预览与文件导出)，无需配置 profile 或凭据。

准备好 Redis 连接串后，初始化 profile 并执行第一次扫描。

```sh
redys-cli init
redys-cli doctor
redys-cli keys scan --pattern 'order:*' --count 50 --output json
```

运行 `redys-cli init` 后，新建或选择 profile，参照无密码、只有密码或带用户名和密码的示例，在隐藏输入框粘贴连接串。省略末尾的数据库编号即使用数据库 0。选择访问权限（默认只读）和 Skill 安装位置（默认 Codex 和 Claude Code），核对脱敏后的目标并确认。向导连接 Redis、完成 AUTH、选择数据库并执行 PING，成功后保存并激活 profile。验证失败可重试、修改或取消。之后打开新终端，直接运行 `redys-cli doctor` 即可。

## 连接与 profile

```sh
redys-cli profile list
redys-cli profile show
redys-cli profile add staging --description "预发实例"
redys-cli --profile staging auth login
redys-cli profile use staging
redys-cli --profile staging auth check
redys-cli profile update staging --access read-write
```

`auth login` 使用隐藏输入，可轮换已有凭据。自动化可将连接串经管道传给 `redys-cli --profile staging auth login --uri-stdin`；只有明确需要离线保存时才加 `--no-verify`。提升已有 profile 的写权限需要终端确认。`auth logout` 清除连接凭据并保留 profile；`profile remove NAME` 删除该 profile 和凭据。显示当前配置与路径分别用 `config show`、`config path`。

含密码或 ACL 用户名的连接串默认存入系统钥匙串。配置中只保留脱敏目标和凭据引用；无认证信息的地址直接保存在配置中。支持 `redis://` 和 `rediss://`，凭据中的特殊字符需百分号编码。可用 `config set credential-store keychain|security|file` 选择后续登录的存储位置，加 `--migrate` 同时迁移现有凭据。在 macOS 上，运行 `redys-cli config set credential-store security --migrate` 可选用系统工具 `/usr/bin/security`。在 `keychain` 与 `security` 之间切换会保留原条目，复制数量为 0。首次读取可能需要授权。连接串超过工具的命令缓冲区时，CLI 会通过原生接口写入同一钥匙串，macOS 可能提示授权访问。`file` 使用仅本人可读的明文文件，交互切换到文件需要确认。`REDIS_CLI_CREDENTIAL_STORE` 可覆盖新登录的存储位置，读取时使用条目保存的位置。

连接选择顺序为显式 `--profile`、`REDIS_URL`、当前 profile。环境连接默认只读，可用 `REDIS_CLI_ACCESS=read-write` 开启写入。0.1 的 `redis-agent-cli` 入口和引用环境变量的 profile 继续可用；对旧 profile 运行一次 `auth login` 即可改用持久化凭据。`REDIS_CLI_CONFIG_DIR` 仍使用原配置目录。

`profile add/update` 支持 `--disabled-tools` 和 `--confirmation-required-tools`，传入逗号分隔的命令名或类别（`read`、`write`、`delete`、`redis`）即可禁用命令或要求 `--yes`。移除已有规则需要交互确认。环境连接可使用 `REDIS_CLI_DISABLED_TOOLS`、`REDIS_CLI_CONFIRMATION_REQUIRED_TOOLS`。

### 连接诊断

用 `--config-file PATH` 选择配置。运行 `redys-cli doctor --json` 可读取 `.data.healthy` 和 `.data.checks`。指定 `--out-file report.json` 时，连接检查失败返回非零，仍会用本次诊断报告替换原文件，stdout 为空。

## 一个连接访问多个逻辑库

在 `init` 中保存实例 URL 即可，例如 `redis://localhost:6379`。同一个 profile 可以通过 `--db N` 访问该实例允许选择的任一逻辑库，已有 URL 中的 `/N` 仍作为默认库。每条命令只操作一个库；继续扫描时使用相同的库号。

```sh
redys-cli databases list
redys-cli --db 1 keys scan
redys-cli --db 2 string get order:123
```

`databases list` 通过 `CONFIG GET databases` 返回所有已配置库的起止编号和总数，包括空库。已知库号时可以直接传 `--db`，无需查询配置的权限。

## 数据操作

| 用途 | 示例（省略命令前缀） |
| --- | --- |
| 键扫描、类型、剩余秒数 | `keys scan --cursor 0 --pattern 'order:*'`、`keys type KEY`、`keys ttl KEY` |
| 字符串 | `string get KEY`、`string set KEY VALUE --ttl 60` |
| Hash、Set | `hash get KEY FIELD`、`hash scan KEY`、`set scan KEY` |
| List、ZSet | `list range KEY --offset 0 --count 10`、`zset range KEY --offset 0 --count 10` |
| Stream | `stream range KEY --count 10`、`stream add KEY FIELD VALUE` |
| 删除单个键 | `keys delete KEY --yes` |

Redis 6 及以上可用 `redys-cli keys scan --pattern 'order:*' --type hash --all` 在服务端按类型筛选每一页。续扫时保持类型不变。用 `redys-cli string mget order:1 order:2 --json` 一次读取 1–1000 个字符串。结果保留输入顺序和重复键，缺失或非字符串的键返回 `null`。`string.get` 的限制对 `string.mget` 同样生效。

`scan` 每次返回一页。即使 `items` 为空，也要继续传入 `data.nextCursor`，直到它为 `null`。COUNT 是 Redis 的扫描提示，可能返回重复项或超过指定数量。Hash 扫描和 ZSet 范围分别以交替的字段/值、成员/分数返回。Stream 可用 `--start '(上页末尾ID'` 排除上一页最后一条（Redis 6.2+）。读取条数默认 50，`--count` 可设为 1–1000。

`string set` 遵循 Redis SET 语义，会覆盖旧值，省略 `--ttl` 会清除旧过期时间。写入超时后请先读取确认结果。可用 `--` 分隔以短横线开头的位置参数。

### 脚本速查

| 命令 | 脚本读取的结果 |
| --- | --- |
| `redys-cli --version` | 仅包版本号。 |
| `redys-cli version --json` | 包版本号在 `.data.version`。 |
| `redys-cli profile list --json`、`redys-cli config show --json` | 空配置的 `.data.current` 为 `null`，`.data.profiles` 为 `[]`。 |
| `redys-cli skills status --json` | 逐项读取 `.data[].status`。检查成功返回 0，其中仍可有 `missing` 项。 |

## Shell 自动补全

要让新开的 zsh 都能用 Tab 补全，先把脚本保存到自己的补全目录：

```zsh
mkdir -p ~/.zsh/completions && redys-cli completion zsh --out-file ~/.zsh/completions/_redys-cli
```

如果这个目录还没加入 `fpath`，在 `${ZDOTDIR:-$HOME}/.zshrc` 里加入下面这行，放在已有的 `compinit` 或调用它的框架之前：

```zsh
fpath=(~/.zsh/completions $fpath)
```

如果启动文件还没有初始化补全，就在下一行加上 `autoload -Uz compinit && compinit`。新开 zsh，输入 `redys-cli keys sc` 再按 Tab，应补全为 `scan`。如果缓存漏掉了新脚本，在这个终端运行一次 `autoload -Uz compinit && compinit` 即可刷新。升级 CLI 后重新执行生成脚本的命令。

只想在当前 zsh 临时使用时，执行 `autoload -Uz compinit && compinit`，再执行 `source <(redys-cli completion zsh)`。也支持为 bash、fish、powershell 和 elvish 生成脚本。

补全说明默认使用英文。在 `redys-cli init` 中可以选择英文或中文，也可以随时运行 `redys-cli config set language zh` 切换到中文。用 `en` 切回英文，用 `redys-cli config show` 查看当前设置。该设置适用于此 CLI 的所有 profile。

Bash 使用 `eval "$(redys-cli completion bash)"`，fish 使用 `redys-cli completion fish | source`。补全支持子命令、选项、枚举值和本地 profile 名，按 Tab 无需连接 Redis。

## 脚本输出与验证

终端默认输出可读文本，管道默认使用 JSON。成功结果包含 `schemaVersion`、`command`、`data`、`meta`。缺失字符串为 `null`，非 UTF-8 字节返回 `{"base64":"…"}`。键和写入值参数接受文本。错误写入 stderr；退出码 2 表示参数错误，3 表示缺少 profile、已保存的配置无效或访问被拒绝，4 表示连接错误或超时，5 表示服务端拒绝操作或扫描达到页数上限。

`npm test` 需要 PATH 中有 `redis-server`，会在回环地址启动临时带密码的实例。

## Agent Skill

默认安装到共享目录 `~/.agents/skills/` 和 Claude Code 的 `~/.claude/skills/`。`all` 与 `both` 都只选这两处。设置 `CLAUDE_CONFIG_DIR` 后，Claude 副本改用该目录下的 `skills/`。`skill` 和 `skills` 两种命令写法都可用。

```sh
redys-cli skills targets
redys-cli skills install --target agents --dry-run
redys-cli skills install --target agents
redys-cli skills install --target trae-cn
redys-cli skills install --dir "$PWD/.agents/skills"
redys-cli skills status --dir "$PWD/.agents/skills" --check --json
```

在 CI 中加上 `--check`。所有选中的 Skill 都是 `current` 时返回 0。只要有一项缺失、内容不同或不可读，就返回 1 并保留完整报告。省略该选项时，检查完成仍返回 0。状态检查、安装和预览的报告请保存到托管文件之外。

- `agents`、`codex`、`cursor`、`gemini`、`copilot`、`opencode`、`kimi` 和 `qwen` 等名称共用一个目录。其他读取该目录的本地 Agent 也能看到这些文件。`skills targets` 列出每个名称和解析后的根目录，不检测客户端是否已安装。
- `claude`、`antigravity`、`trae`、`trae-cn`、`codebuddy`、`hermes`、`qoder`、`windsurf` 各用专属目录。按需指定，避免在同一客户端中重复加载。
- `--dir ROOT` 只写指定根目录下的 `<Skill 名>/`，可以使用相对路径。不要同时传 `--target`。检查或更新自定义目录时需再次指定该路径。
- `skills install --dry-run` 只比较文件，JSON 命令名为 `skills.plan`。确认差异后，去掉 `--dry-run` 执行安装。安装会替换有改动的托管文件，保留额外文件。`current` 只说明内容匹配，更新后请重新加载 Agent。

随包版本写在 `metadata.cli-version` 中，旧副本的顶层 `version` 仍可读取。

`redys-cli skills show --output text` 输出随包的 Agent Skill。`skills install` 和 `skills status` 支持 `--target NAME`。

随包 Skill 附有[凭据迁移与失败恢复](skills/redys-cli/references/credentials.md)。先用 `skills status --target all` 检查两个 Agent 的安装；显式安装会恢复托管文件（包括本地改过的文件），保留额外添加的文件。若旧后端在清理时不可用，恢复访问后重试迁移。升级后原有的凭据引用仍然有效。

如需从本仓库安装插件，可运行 `codex plugin marketplace add "$PWD"` 后执行 `codex plugin add redys-cli@redys-cli`；Claude Code 对应 `claude plugin marketplace add "$PWD"` 和 `claude plugin install redys-cli@redys-cli`。两种安装方式与直接安装 Skill 共用同一份指南，命令行需已在 PATH 中。

## 离线预览与文件导出

请为 `--out-file` 指定普通文件，避开配置、配置锁和托管凭据目录。显式指定 `--output table` 或 `--output text` 时，文件会按对应的可读格式写入。依赖 JSON 的脚本请使用 `--output json` 或保留默认格式。

扫描默认保存一页。继续时使用同一数据库和返回的游标。加 `--all` 可遍历全部分页，默认上限 100 页，可用 `--max-pages N` 修改。达到 `--max-pages` 时若仍有后续游标，命令退出 5（`page_limit`），不输出部分扫描结果，并保留原文件。

离线生成请求计划。

```sh
redys-cli --dry-run keys scan --db 3 --count 20 --out-file plan.json
```

配置连接后，执行实际查询并保存结果。

```sh
redys-cli keys scan --db 3 --count 20 --out-file result.json
```

Tab 补全配置见[Shell 自动补全](#shell-自动补全)。

没有目标时退出 3。访问本机服务可用 `init` 保存 `redis://localhost:6379`。新增 profile 后用 `profile use NAME` 激活；删除当前项后需要重新选择。使用 `--timeout-seconds N` 设置连接和命令超时，默认 5 秒。

所有命令支持 `--out-file PATH`。成功时自动创建父目录、原子替换文件，stdout 为空。补全文件和 Skill 分别保存为 Shell 脚本和 Markdown。用 `npm run test:package` 验证安装包。

脚本使用 `--raw` 读取 JSON 数据，或用 `--output json` 保留元数据。`auth status` 查看凭据来源，`config use NAME` 切换 profile。`skills show` 和 `skill show` 都直接输出 Markdown。

## 许可证

本项目的原创代码和文档采用 [MIT 许可证](LICENSE)。上游代码及第三方组件保留各自原有的许可和版权声明。
