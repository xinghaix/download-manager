# AGENTS.md

## Release 发布规范

当执行发布新版本、生成 Release Notes 或打包扩展安装包时，按以下流程与模板执行。

### 发布步骤

1. **确定变更范围与版本号**
   - 对比上一个 GitHub Release tag 到当前 `HEAD`（`git log <prev-version>..HEAD`），总结全部改动并按 SemVer 确定新版本号 `<version>`（纯数字，如 `1.3.2`）。
2. **同步版本号（3 个文件、4 处）**
   - `package.json`：`version`
   - `package-lock.json`：顶层 `version` 与 `packages[""].version`
   - `public/manifest.json`：`version`
3. **发布前校验（全部通过后才可提交与打包）**
   - 校验 `public/_locales/*/messages.json` 所有语言与 `en` 的 key 及 `{}` 占位符数量完全一致
   - 使用 `svelte/compiler` 编译 `src/**/*.svelte` 确保 0 warnings
   - 执行 `npm run lint` 与 `npm run build` 均通过
   - 校验 `dist/manifest.json` 为 `manifest_version: 3`、`version === "<version>"`，且关键构建产物完整
4. **打包扩展安装包**
   - 进入 `dist/` 根目录直接压缩（zip 根目录即为 `manifest.json`，排除 `.DS_Store`），命名为 `download-manager-<version>.zip`；压缩包输出到临时目录以保持仓库干净。
5. **提交、打标签并发布 GitHub Release**
   - 版本提交信息统一为：`feat: 更新版本到<version>`
   - 创建与版本号一致的 tag `<version>`，推送 `master` 与 `<version>`
   - 创建 GitHub Release：`tag` 与 `title` 均为 `<version>`，设为 Latest，上传 `download-manager-<version>.zip` 作为附件，正文严格采用下方双语模板（使用 `--notes-file - <<'EOF'` 避免 shell 转义反引号和 `$`）。

### Release Notes 模板（中英双语，中文在前）

编写规则：
- 仅总结上一个 Release 版本到当前版本之间的真实改动，按 `perf` / `feat` / `fix` / `docs` / `chore` 归类；有外部 PR 时标注 PR 号并 `@author` 致谢。
- 中英文条目一一对应、语义一致。

```markdown
### 更新内容

- **perf / feat / fix**: <中文变更概述>（#<PR号>，感谢 @<贡献者>）
  - <必要时的具体细节条目>
- **chore**: <依赖或工程变更>（#<PR号>）

### 安装包说明

- 可直接下载下方附件 `download-manager-<version>.zip` 解压后在浏览器扩展页开启「开发者模式」加载，或用于商店提交更新。

---

### What's Changed

- **perf / feat / fix**: <English change summary> (#<PR>, thanks @<contributor>)
  - <Optional detailed bullets matching the Chinese section>
- **chore**: <Dependency or maintenance update> (#<PR>)

### Package Notes

- Download the attached `download-manager-<version>.zip`, extract it, and load it unpacked via your browser's Extensions page (Developer Mode), or submit it directly to extension stores.

---

**Full Changelog**: https://github.com/xinghaix/download-manager/compare/<prev-version>...<version>

### 地址 / Store Links

- Chrome Web Store: https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei
- Microsoft Edge Add-ons: https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh
```
