# Migrate stored credentials

Run `redys-cli config path` to identify the configuration, `redys-cli config show --output json` to see its default store, and `redys-cli profile show NAME` to see a profile's `credentialSource`. These commands omit passwords. If using `--config-file PATH`, pass the same path at every step.

| Command | Effect |
|---|---|
| `redys-cli config set credential-store keychain` | Save new or rotated credentials in the system keychain. Existing connection URLs continue to use their original stores. |
| `redys-cli config set credential-store security --migrate` | On macOS, use `/usr/bin/security` for new and existing logins. Switching between the two Keychain access methods keeps the same items and reports zero copies. The first read may require approval. |
| `redys-cli config set credential-store keychain --migrate` | Move the connection URLs managed by this configuration into the keychain. The response field `data.migrated` counts credentials moved. Repeating a completed migration returns zero. |
| `redys-cli config set credential-store file --migrate` | After the user confirms plaintext storage in an interactive terminal, move credentials into owner-only files. Keep them out of shared directories and version control. |

If automation sets `REDIS_CLI_CREDENTIAL_STORE`, check its value before saving credentials. Migration uses the destination named in the command. Environment references set with `--url-env`, passwordless URLs, and process-provided `REDIS_URL` retain their existing sources. macOS also supports the `security` backend. Long URLs may require Keychain approval when the CLI uses the native API to write the entry.

Migration writes and reads back each new credential before switching the configuration. If writing or verification fails, restore access to the destination and retry. If the configuration was saved but cleanup failed, restore access to the original store and repeat the same migration to finish cleanup.

Check the source with `redys-cli --profile NAME auth status` and verify the connection with `redys-cli --profile NAME doctor`. When reporting problems, include only the profile, backend, error code and redacted address.
