# 发布清单

## 还差什么

- [ ] `package.json` 的 `repository` / `homepage` / `bugs`：拿到 GitHub 地址后补。
- [ ] README 里加 1–2 张侧边提问截图（市场会自动从 README 抓图；没有图卡片会比较空）。
- [ ] 确认 npm 包名 `dsh-side-ask` 没被占用：`npm view dsh-side-ask version`。
  被占用就改成带 scope 的名字，并同步改 `client.js` 的 `load({ id })`、`cordis.patch.yml` 的 `name`、`index.js` 的 `export const name`。
- [ ] `npm publish --access public`（需要先 `npm login`）。
- [ ] 到 <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin> 提 PR 加一条目录项。

## 本地检查

```bash
cd /home/hithcat/下载/dsh-side-ask
npm run check
npm pack --dry-run
```

## 远程

```bash
git remote add origin <你的仓库地址>
git branch -M main
git push -u origin main
```

补 `repository` 字段（示例）：

```json
"repository": { "type": "git", "url": "git+https://github.com/<owner>/dsh-side-ask.git" },
"homepage": "https://github.com/<owner>/dsh-side-ask#readme",
"bugs": { "url": "https://github.com/<owner>/dsh-side-ask/issues" }
```
