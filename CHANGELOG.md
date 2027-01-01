# Changelog

## Unreleased

## 1.4.3 — 2027-01-01

### Fixed

- On macOS, switching between `keychain` and `security` with `--migrate` now keeps the original Keychain entries and reports zero copies. Switching no longer requests access to read and rewrite the same credentials.
- Describe the `security` choice in English and Chinese shell completion menus.

## 1.4.2 — 2027-01-01

### Fixed

- Save long Redis URLs through the macOS `security` backend. A trailing LF or CRLF no longer counts against the 65,536-character limit for `--uri-stdin`.

## 1.4.1 — 2026-12-22

### Fixed

- Show the key alongside each value in `string mget` table output, preserving duplicate keys, missing values and the order requested. JSON and raw output are unchanged.

### Documentation

- Document `brew install cognelis/tools/redys-cli` in both the English and Simplified Chinese READMEs.

## 1.4.0 — 2026-12-22

### Added

- Use `keys scan --type` to apply a server-side type filter on each page with Redis 6 or later.
- Read up to 1,000 strings in one ordered `string mget` request. Existing `string.get` access rules also cover bulk reads.

## 1.3.0 — 2026-12-22

### Added

- Run `skills status --check` in CI. It keeps the full report and exits 1 if any selected Skill is missing, different or unreadable. Plain `skills status` keeps its existing exit behavior.

### Fixed

- Reject status, preview and installation reports that would overwrite managed Skill files. The check runs before writing to any selected target.

## 1.2.3 — 2026-12-16

### Fixed

- Check export destinations before running commands. Reject directories, special files and paths that conflict with configuration, locks or managed credentials. For pipes, redirect standard output instead of passing a FIFO as an output file.

## 1.2.2 — 2026-12-15

### Fixed

- Reject exports to the active configuration file before changing any settings.
- Honor explicit table and text formats for file output. For JSON files, use the default or `--output json`.

## 1.2.1 — 2026-12-11

### Changed

- Add the MIT license to the repository, npm package, plugins and bundled Skill. Dependencies retain their original licenses.

## 1.2.0 — 2026-12-11

- List local Skill roots with `skills targets`. Use `skills install` or `skills status` with `--target agents`, a named client, or `--dir ROOT`. Preview installation with `--dry-run`. Existing `codex`, `claude` and default two-destination calls remain supported. `all` and `both` select only those two destinations. The bundled Skill now records the CLI version in `metadata.cli-version`. Older top-level `version` fields remain readable.

## 1.1.2 — 2026-12-10

- Publish the tested npm tarball from GitHub Actions using Trusted Publishing with provenance, and attach the same tarball to the GitHub Release.

## 1.1.1 — 2026-11-30

- Ship the agent Skill in English for both Codex and Claude. The completion language setting continues to control shell descriptions.

## 1.1.0 — 2026-11-30

- Verify migrated credentials before switching profiles. If old entries cannot be removed, retain only their references so the next configuration update can retry cleanup. New credentials are scoped to their configuration file; old references remain readable.
- Align English and Chinese zsh descriptions for shared commands, options and settings, including enum values.
- Install the credential migration reference alongside the Skill. Status identifies missing, modified and unreadable files. Installation checks all selected targets before updating managed files and preserves user notes.
- Interactive setup saves its verified connection before installing optional Skills. An installation failure reports how to retry using that saved profile.
- Add local Codex and Claude marketplace manifests for the bundled Skill and an installation check for the npm tarball.

## 1.0.0

- Add an explicit `--config-file PATH` override for commands and completions. On failed connection checks, `doctor` writes its diagnostic report to stdout and exits nonzero.

- All commands accept atomic `--out-file` exports. Success leaves stdout empty. Completion and Skill files contain native shell code and Markdown.
- Add `--timeout-seconds` (default 5), `--json`, `--output raw`, `-v`, `profile` as a list alias and `config set default-profile NAME`. Report versions and file differences in Skill status.
- Migration: configure a local server explicitly with `init` or `REDIS_URL=redis://localhost:6379`. Missing connections and unreadable profile configuration now exit 3. Scripts reading an export receipt should use the exit status. `skills show --output json` now prints Markdown. Language changes return `key` and `value`. Existing profile names keep working; new names start with a letter or digit and may include dots, hyphens and underscores (64 characters total).

## 0.8.1

- Show each saved profile on its own row in the terminal output of `config show` and `profile list`, including the access mode, target and credential source.

## 0.8.0

### Added

- Choose English (default) or Chinese completion descriptions during `init`, or change them with `config set language en|zh`.

## 0.7.1

- Show each zsh completion candidate on its own line, including enum values and saved profiles. Expand the bundled Skill with examples for selecting a target, reading data, pagination, export, and troubleshooting.

## 0.7.0

- Add offline Redis request plans, atomic JSON exports and bounded multi-page scans with --all, scoped help, raw and table output, auth status and config use. Show descriptions in zsh and add PowerShell and Elvish scripts. Both skill show spellings now print Markdown by default; scripts consuming the previous JSON envelope should specify --output json.

## 0.6.0

- Added offline zsh, Bash and fish tab completion for commands, options, enum values and saved profile names.

## 0.5.0

- Select a logical database per command with `--db N` and discover the configured range with `databases list`. A single profile works across databases.

## 0.4.1

- Show connection string examples for all three authentication formats before the masked input in interactive setup.

## 0.4.0

- Renamed the command and bundled Skill from `redis-ops` to `redys-cli`, and the npm package to `@cognelis/redys-cli`. Update scripts to call `redys-cli`. Existing profiles and keychain credentials work without migration.

## 0.3.0

- Renamed the executable and bundled Skill to `redis-ops` and the npm package to `@cognelis/redis-ops`. Run `redis-ops init` for setup or `redis-ops doctor` for a saved profile. Existing profiles, credentials, and the `redis-agent-cli` alias remain available.

## 0.2.0

- Added interactive verified onboarding, persistent keychain credentials, profile management, credential migration and Skill installation.
- Existing `redis-agent-cli` scripts and environment-backed profiles remain supported. Use `auth login` once to switch a saved profile to the keychain.

## 0.1.0

- Added profile-based Redis inspection, guarded writes, cursor pagination, versioned JSON output and a bundled Agent Skill.
