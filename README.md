# redys-cli

**English** · [简体中文](README.zh-CN.md)

Inspect standalone Redis keys, values, expiry and streams from a shell or script. The executable coexists with the official redis-cli and connects directly through ioredis. Requires Node.js 22+.

## Install

On macOS and Linux, install with [Homebrew](https://github.com/cognelis/homebrew-tools) to include Bash, Zsh and Fish completions. Homebrew installs Node.js and the `redys-cli` command, which can coexist with the official `redis-cli`.

```sh
brew install cognelis/tools/redys-cli
redys-cli --version
```

Alternatively, install with npm using Node.js 22 or later.

```sh
npm install --global @cognelis/redys-cli
redys-cli --version
```

To use a local checkout instead, run these commands from the repository root.

```sh
npm ci
npm link
redys-cli --version
```

Before connecting, you can [generate an offline request plan](#offline-preview-and-file-output) without a profile or credentials.

With your Redis URL ready, initialize the profile and run the first scan.

```sh
redys-cli init
redys-cli doctor
redys-cli keys scan --pattern 'order:*' --count 50 --output json
```

In a terminal, choose a new or existing profile and enter your URL at the masked prompt. The prompt shows examples for connections with no password, a password only, or a username and password. Omitting the database number selects database 0. Select access (read-only by default) and Skill installation (both Codex and Claude Code by default). Confirm the redacted target. The wizard authenticates, selects the database, and runs PING before saving and activating the profile. On failure you can retry, edit, or cancel. A new shell can then run `redys-cli doctor` directly.

## Connections and profiles

```sh
redys-cli profile list
redys-cli profile show
redys-cli profile add staging --description "Staging instance"
redys-cli --profile staging auth login
redys-cli profile use staging
redys-cli --profile staging auth check
redys-cli profile update staging --access read-write
```

Rotate credentials with masked `auth login` or pipe the URL to `redys-cli --profile staging auth login --uri-stdin`. Use `--no-verify` only for intentional offline storage. Increasing access on an existing profile requires terminal confirmation. Use `auth logout` to clear credentials, `profile remove NAME` to remove a profile and its credential, and `config show` or `config path` to inspect local configuration.

URLs with passwords or ACL usernames go in the OS keychain by default. The profile contains a redacted target and credential reference. Credential-free endpoints are saved directly in config. Use `redis://` or `rediss://` and percent-encode special characters in credentials. Select a backend for new logins with `config set credential-store keychain|security|file`, and add `--migrate` to move saved entries. On macOS, `redys-cli config set credential-store security --migrate` selects `/usr/bin/security`. Switching between `keychain` and `security` keeps the existing Keychain entries and reports zero copies. The first read may require approval. For URLs that exceed its command buffer, the CLI writes directly to the same Keychain through the native API. macOS may ask you to approve access. Selecting owner-only plaintext files requires interactive confirmation. `REDIS_CLI_CREDENTIAL_STORE` overrides the destination for new logins; existing entries retain their recorded backend.

Connection precedence is explicit `--profile`, then `REDIS_URL`, then the active profile. Environment connections default to read-only; `REDIS_CLI_ACCESS=read-write` enables writes. The 0.1 executable `redis-agent-cli` and environment-backed profiles still work. Log in once to convert a legacy profile to stored credentials. `REDIS_CLI_CONFIG_DIR` continues to select the existing config directory.

Set `--disabled-tools` and `--confirmation-required-tools` on profile add/update to restrict comma-separated command names or categories (`read`, `write`, `delete`, `redis`). Removing a rule requires interactive confirmation. Environment connections accept `REDIS_CLI_DISABLED_TOOLS` and `REDIS_CLI_CONFIRMATION_REQUIRED_TOOLS`.

### Connection diagnostics

Select a configuration with `--config-file PATH`. Run `redys-cli doctor --json` to read `.data.healthy` and `.data.checks`. With `--out-file report.json`, a failed connection check returns nonzero and still replaces the previous file with the new diagnostic report. Stdout stays empty.

## Multiple databases on one connection

Save the instance URL once, for example `redis://localhost:6379`. Use `--db N` to select a logical database for one command. Without the flag, the URL database is used, defaulting to 0. Reuse the same index when continuing a scan.

```sh
redys-cli databases list
redys-cli --db 1 keys scan
redys-cli --db 2 string get order:123
```

`databases list` uses `CONFIG GET databases` to report the first index, last index, and count, including empty databases. Using a known index does not require permission to read the server configuration.

## Commands

| Task | Example arguments |
| --- | --- |
| Inspect keys | `keys scan --cursor 0 --pattern 'order:*'`, `keys type KEY`, `keys ttl KEY` |
| Strings | `string get KEY`, `string set KEY VALUE --ttl 60` |
| Hashes and sets | `hash get KEY FIELD`, `hash scan KEY`, `set scan KEY` |
| Lists and sorted sets | `list range KEY --offset 0 --count 10`, `zset range KEY --offset 0 --count 10` |
| Streams | `stream range KEY --count 10`, `stream add KEY FIELD VALUE` |
| Delete one key | `keys delete KEY --yes` |

Use `redys-cli keys scan --pattern 'order:*' --type hash --all` on Redis 6+ to filter every page on the server. Keep the same type when resuming a cursor. Use `redys-cli string mget order:1 order:2 --json` to read 1–1000 strings in one request. Results follow the input order, including duplicate keys. A missing or non-string key returns `null`. Restrictions on `string.get` also apply to `string.mget`.

Scans return one page. Pass each non-null `data.nextCursor` to `--cursor`, even after empty pages. SCAN can return duplicates and COUNT is a hint. HSCAN returns alternating fields and values. ZRANGE returns alternating members and scores. Continue a stream range with `--start '(LAST-ID'` on Redis 6.2+. The default count is 50 and the accepted range is 1–1000.

String set overwrites the value and clears its existing expiry unless you pass `--ttl`. Verify writes after timeouts before retrying. Use `--` before positional arguments that begin with a dash.

### Scripting quick reference

| Command | Result to read |
| --- | --- |
| `redys-cli --version` | Bare package version. |
| `redys-cli version --json` | Package version in `.data.version`. |
| `redys-cli profile list --json`, `redys-cli config show --json` | An empty configuration returns `.data.current` as `null` and `.data.profiles` as `[]`. |
| `redys-cli skills status --json` | Read `.data[].status` for each installation. A `missing` entry can accompany exit code 0 when inspection succeeds. |

## Shell completion

To keep zsh completion across sessions, save the generated function in a user-owned directory:

```zsh
mkdir -p ~/.zsh/completions && redys-cli completion zsh --out-file ~/.zsh/completions/_redys-cli
```

If this directory is new to your `fpath`, add this line to `${ZDOTDIR:-$HOME}/.zshrc` before the existing `compinit` call or the framework that runs it:

```zsh
fpath=(~/.zsh/completions $fpath)
```

If your startup file does not initialize completion yet, add `autoload -Uz compinit && compinit` immediately after that line. Open a new zsh, type `redys-cli keys sc` and press Tab to complete `scan`. If a cached setup misses the new function, run `autoload -Uz compinit && compinit` once in that shell. Regenerate the file after upgrading the CLI.

For the current zsh session only, run `autoload -Uz compinit && compinit`, then `source <(redys-cli completion zsh)`. The CLI also generates completion for bash, fish, powershell and elvish.

Completion descriptions default to English. Choose English or Chinese during `redys-cli init`, or run `redys-cli config set language zh` later. Use `en` to switch back and `redys-cli config show` to see the setting. The language applies to all profiles in this CLI.

For Bash use `eval "$(redys-cli completion bash)"`. For fish use `redys-cli completion fish | source`. Tab completes commands, options, enum values and local profile names offline.

## Output and verification

Terminals default to text and pipes to JSON. Success envelopes contain `schemaVersion`, `command`, `data` and `meta`. Missing strings return null and non-UTF-8 bytes return `{"base64":"…"}`. Positional keys and input values are text. Errors go to stderr. Exit codes are 2 for invalid arguments, 3 for a missing profile, invalid saved configuration or denied access, 4 for connection failures or timeout, and 5 for server errors or a scan reaching its page limit.

Run `npm test` with redis-server on PATH to exercise the CLI against an isolated password-protected loopback instance.

## Agent Skill

The default installs to the shared `~/.agents/skills/` directory and Claude Code’s `~/.claude/skills/`. Both `all` and `both` select just these two destinations. Set `CLAUDE_CONFIG_DIR` to use its `skills/` subdirectory for Claude. The `skill` alias also works.

```sh
redys-cli skills targets
redys-cli skills install --target agents --dry-run
redys-cli skills install --target agents
redys-cli skills install --target trae-cn
redys-cli skills install --dir "$PWD/.agents/skills"
redys-cli skills status --dir "$PWD/.agents/skills" --check --json
```

Use `--check` in CI. It exits 0 when every selected Skill is `current`, or 1 with the full report if any is missing, different or unreadable. Without this flag, a completed inspection still exits 0. Save status, install and preview reports separately from managed files.

- `agents`, `codex`, `cursor`, `gemini`, `copilot`, `opencode`, `kimi` and `qwen` share a directory. Other local agents that read this directory can see the same files. `skills targets` lists names and resolved roots without probing for installed clients.
- `claude`, `antigravity`, `trae`, `trae-cn`, `codebuddy`, `hermes`, `qoder` and `windsurf` use dedicated directories. Select them individually when needed to avoid duplicate discovery.
- `--dir ROOT` writes only to `<skill-name>/` under that root. Relative paths work. Omit `--target` and pass the same root again to check or refresh it.
- `skills install --dry-run` compares files without installing them. Its JSON command is `skills.plan`. Review differences before dropping `--dry-run`. Installation replaces edited managed files and preserves extra files. Reload the agent afterward. `current` means the files match the bundle.

The bundle records its CLI version in `metadata.cli-version`. Older copies with a top-level `version` remain readable.

Read the bundled agent instructions with `redys-cli skills show --output text`. Use `skills install` or `skills status` with `--target NAME`.

The bundled Skill includes a [credential migration guide](skills/redys-cli/references/credentials.md). Use `skills status --target all` to inspect both agents. An explicit installation restores managed files, including local edits; additional files are preserved. If the old credential store is locked during cleanup, restore access and repeat the migration. Old credential references remain usable after upgrading.

To install the Skill as a plugin from this checkout, run `codex plugin marketplace add "$PWD"` then `codex plugin add redys-cli@redys-cli`, or `claude plugin marketplace add "$PWD"` then `claude plugin install redys-cli@redys-cli`. The plugin and direct Skill installer use the same source. The CLI must be on PATH.

## Offline preview and file output

Use `--out-file` with a regular file outside managed credential storage. Keep it separate from the configuration and its lock. An explicit `--output table` or `--output text` now writes readable output to files. Use `--output json` for scripts. Automatic file output still uses JSON.

A scan saves one page including its continuation cursor. Use the same database for the next page, or add `--all` to traverse every page. The default ceiling is 100 pages; set `--max-pages N` to change it. If the cursor is still open at `--max-pages`, the command exits 5 (`page_limit`), emits no partial scan and preserves the previous output file.

Preview the request offline.

```sh
redys-cli --dry-run keys scan --db 3 --count 20 --out-file plan.json
```

With a configured connection, run the query and save its result.

```sh
redys-cli keys scan --db 3 --count 20 --out-file result.json
```

For Tab completion, see [Shell completion](#shell-completion).

With no selected target, the CLI exits 3. For a local server, save `redis://localhost:6379` with `init`. New profiles become active with `profile use NAME`. Use `--timeout-seconds N` for connections and commands (default 5).

Every command supports `--out-file PATH`: the CLI creates missing parent directories, atomically replaces the file on success, and leaves stdout empty. Completion and Skill exports contain shell code and Markdown. Run `npm run test:package` to check an installed tarball.

For scripts, use `--raw` for the JSON payload or `--output json` for the envelope. `auth status` reports the configured credential source. `config use NAME` selects a profile. Both `skills show` and `skill show` print Markdown.

## License

The project's original code and documentation are available under the [MIT License](LICENSE). Upstream code and third-party components retain their original licenses and copyright notices.
