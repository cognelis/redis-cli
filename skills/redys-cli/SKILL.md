---
name: redys-cli
description: Use redys-cli to connect to Redis, select a logical database, find keys, read typed values, export scan results, and preview authorized writes.
license: MIT
metadata:
  cli-version: 1.4.1
---

# Query Redis with redys-cli

Run `redys-cli skills targets` for local installation roots. Use `skills install --target agents` for the shared directory, `--target claude` for Claude Code, or `--dir ROOT` for a project or custom skills root. Do not combine `--dir` with `--target`. Preview changes with `skills install --dry-run` using the same selection. Check `skills status` before replacing local edits. The default (`all` or `both`) keeps the Codex and Claude destinations.

For CI, run `redys-cli skills status --check --dir ROOT --json` with the same root used for installation. Exit 0 means every selected Skill is current. Exit 1 with a status report means at least one is missing, different or unreadable. Review the file lists before reinstalling. Save reports outside managed files, including during a dry run.

## Choose the instance and logical database

Run `redys-cli profile list --output json` and match the user's environment to a profile. If more than one matches, confirm the instance first. The commands below use the example profile `staging`, database `3`, and sample keys.

```sh
redys-cli profile show staging
redys-cli --profile staging auth status
redys-cli --profile staging doctor
redys-cli --profile staging databases list
```

`auth status` reports the local credential source. `doctor` checks the connection with PING. `databases list` reads the configured database range, including empty databases. If the account lacks permission to read that setting, try the database number the user specified. Each data command accesses one database. Without `--db`, the CLI uses the database in the URL, or database 0 when the URL has no database path. Include the profile and database number when reporting results.

For first-time setup, run `redys-cli init` in a terminal and paste the connection URL into the hidden prompt. Use `redis://localhost:6379` without a password, `redis://:PASSWORD@localhost:6379` with a password only, or `rediss://USERNAME:PASSWORD@host:6379` for an ACL user over TLS. Percent-encode special characters in credentials. After verification the default store for a URL containing credentials is the system keychain. Reuse the saved profile on subsequent calls. An explicit `--profile` takes precedence over `REDIS_URL`. Rotate credentials with `redys-cli --profile staging auth login`. Have the user enter the real URL in their terminal and use placeholders in chat and shell examples.

## Find and read a key

For an exact key, check its type and TTL. If the user only knows a prefix, scan one page first. Quote patterns so the shell passes the asterisk to Redis.

```sh
redys-cli --profile staging --db 3 keys scan --pattern 'order:42:*' --count 20 --output json
redys-cli --profile staging --db 3 keys type order:42:state
redys-cli --profile staging --db 3 keys ttl order:42:state
```

TTL is in seconds. A TTL of `-1` means the key has no expiry, and `-2` means it no longer exists. A key can expire or change type between a scan and a read. On a type error, check its type again in the same instance and database.

| Redis type | Command on the same profile and database | Reading the result |
|---|---|---|
| `none` / `string` | `string get KEY` | A missing key returns JSON `null`, an empty string returns `""`, and non-UTF-8 bytes return `{"base64":"…"}`. |
| `hash` | `hash get KEY FIELD` or `hash scan KEY --count 20` | Scan pages alternate fields and values. |
| `set` | `set scan KEY --count 20` | Each item is a member. |
| `list` / `zset` | `list range KEY --offset 0 --count 20` or `zset range KEY --offset 0 --count 20` | Read by position. Sorted sets return members and scores. |
| `stream` | `stream range KEY --count 20` | Each entry has a message ID and field/value pairs. Use `--start ID` to specify the start of the range. |

## Page through a scan or export the results

Use `redys-cli keys scan --pattern 'order:*' --type hash --all` on Redis 6+ to filter every page on the server. Keep the same type when resuming a cursor. Use `redys-cli string mget order:1 order:2 --json` to read 1–1000 strings in one request. Results follow the input order, including duplicate keys. A missing or non-string key returns `null`. Restrictions on `string.get` also apply to `string.mget`.

`keys scan`, `hash scan`, and `set scan` return one page by default. Redis treats `--count` as a hint. Even after an empty page, pass each non-null `data.nextCursor` unchanged to `--cursor`. Keep the profile, database, key, and pattern the same until `nextCursor` is `null`. SCAN may return duplicates. Concurrent changes prevent it from providing a snapshot.

```sh
redys-cli --profile staging --db 3 keys scan --pattern 'order:*' --count 50 --dry-run
redys-cli --profile staging --db 3 keys scan --pattern 'order:*' --count 50 --all --max-pages 200 --out-file order-keys.json
```

The preview shows one Redis command and reports `executed: false`. The export replaces the output file after all pages succeed and leaves stdout empty. Check the exit code before reading the file. It contains matching key names. Fetch values by type if needed. Hitting the page limit preserves the old file. For large datasets, consume one page at a time. Use `--output json` for the command and metadata, or `--raw` for the data alone.

## Preview a write and verify the outcome

For an explicitly requested write, confirm the target database and key, read the current type, value and TTL, then preview the same arguments. This example sets a string to `ready` for 60 seconds.

```sh
redys-cli --profile staging --db 3 string set order:42:state ready --ttl 60 --dry-run
```

After verifying the key, value, TTL and user authorization, remove `--dry-run`. The write requires a writable profile and follows its command restrictions and confirmation rules. `string set` overwrites the value and clears an existing expiry if `--ttl` is omitted. To delete one key, use `keys delete KEY --yes`. If a write times out, read the result before retrying. Repeating `stream add` can append a duplicate message.

Use `--out-file` with a regular file outside managed credential storage. Keep it separate from the configuration and its lock. An explicit `--output table` or `--output text` now writes readable output to files. Use `--output json` for scripts. Automatic file output still uses JSON.

## Troubleshoot and maintain the CLI

If the connection succeeds but the key is missing, verify the profile, database and TTL. For exit code 2, check arguments. For 3, check configuration, credentials, ACLs and profile permissions. For 4, check connectivity and timeouts. For 5, inspect the Redis rejection or scan page limit. Scripts can read the error code on stderr. Capture stdout from `doctor` even when the connection check fails. Use `--config-file PATH` to isolate a configuration.

`redys-cli help keys scan` shows options offline. With compinit enabled in zsh, run `source <(redys-cli completion zsh)`, type `redys-cli --output ` with the trailing space, and press Tab. Each format appears on its own line. Completion descriptions default to English. Choose the language in `redys-cli init` or use `redys-cli config set language zh` or `en`. Check the setting with `redys-cli config show`. It applies across profiles.

When switching between file and keychain storage, follow the [credential migration guide](references/credentials.md) to verify the source, migration count and connection. Use `redys-cli skills show` to read this guide offline. Before refreshing an installation, run `redys-cli skills status --target codex` or `--target claude` and back up any customizations listed in `changedFiles`. Run `skills install` for that target to restore managed files, including missing references, then verify the status is `current`.
