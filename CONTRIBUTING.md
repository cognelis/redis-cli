# 维护与发版

发布的 npm 包为 `@cognelis/redys-cli`。在 `main` 上准备下一个版本时，同步更新 `package.json`、`package-lock.json`、两个 `skills/.*-plugin/plugin.json` 和 `skills/redys-cli/SKILL.md` 中的版本，并在 `CHANGELOG.md` 记录改动。

提交并推送版本改动，等 CI 通过后，在对应的提交上执行以下命令。

```sh
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "$tag"
git push origin "refs/tags/$tag"
```

[Release 工作流](.github/workflows/release.yml) 核对标签和包标识，运行 Redis 回归，并在临时项目中安装、验证 npm 压缩包。随后 GitHub Release 附上通过验证的 `.tgz`，npm 作业通过 OIDC 发布同一文件并生成来源证明。可以用 `npm view @cognelis/redys-cli dist-tags.latest` 核对已发布的版本。

npm 包设置中的 GitHub Actions Trusted Publisher 使用组织 `cognelis`、仓库 `redis-cli` 和工作流文件名 `release.yml`。Environment 留空，启用直接执行 `npm publish` 的权限。GitHub 仓库的 Actions 变量 `NPM_TRUSTED_PUBLISHING=true` 启用 npm 作业。新建的信任配置须在两天内完成首次成功发布；若已过期，在下一次发版前重新配置。[npm Trusted Publishing 说明](https://docs.npmjs.com/trusted-publishers/)

## Homebrew

npm 发布成功后，只读的 `homebrew` 任务会核对同一标签，并在 macOS 上试装和测试配方。[Homebrew 仓库](https://github.com/cognelis/homebrew-tools/actions/workflows/sync.yml)每 10 分钟检查一次 npm 并提交验证通过的升级。若只需重试 Homebrew 更新，可在该仓库的 `main` 分支运行 **Sync CLI releases**，无需重新打标签或发布 npm 包。
