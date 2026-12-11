# 发布清单 · v1.0.0

## 已完成

- [x] `private` 已移除，版本 `1.0.0`。
- [x] `LICENSE`（MIT，Espresso）、`CHANGELOG.md`、`MARKETING.md`。
- [x] `author` / `keywords` / `engines.dsh` / `scripts.check`。
- [x] 本地 git 仓库（`main`），提交作者 Espresso。
- [x] `npm run check` 通过，`npm pack --dry-run` 检查过内容。
- [x] 本地 tag `v1.0.0`。

## 还差什么

- [x] `package.json` 的 `repository` / `homepage` / `bugs` 已填 `HorrorCat18/dsh-side-ask`。
- [ ] README / MARKETING 里补 1–2 张截图（市场会自动抓取）。
- [ ] 确认 npm 包名 `dsh-side-ask` 没被占用：`npm view dsh-side-ask version`。
  被占用就改成带 scope 的名字，并同步改 `client.js` 的 `load({ id })`、`cordis.patch.yml` 的 `name`、`index.js` 的 `export const name`。
- [ ] `npm publish --access public`（需要先 `npm login`）。
- [ ] 到 <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin> 提 PR 加一条目录项。

## 远程

```bash
git remote add origin https://github.com/HorrorCat18/dsh-side-ask.git
git branch -M main
git push -u origin main
git push origin v1.0.0
```

补 `repository` 字段（示例）：

```json
"repository": { "type": "git", "url": "git+https://github.com/<owner>/dsh-side-ask.git" },
"homepage": "https://github.com/<owner>/dsh-side-ask#readme",
"bugs": { "url": "https://github.com/<owner>/dsh-side-ask/issues" }
```
