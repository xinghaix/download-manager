<div align="center">

<img src="docs/img/logo.svg" width="84" height="84" alt="download-manager logo" />

<h1>download-manager</h1>

<p>
  <strong>适用于 Chromium 内核浏览器（Chrome / Microsoft Edge）的开源下载管理器扩展</strong><br />
  <sub>Manifest V3 · Svelte 5 · 零运行时依赖 · 零遥测 · 支持 13 种外部下载器</sub>
</p>

<p>
  <a href="https://github.com/xinghaix/download-manager/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/xinghaix/download-manager/ci.yml?branch=master&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/xinghaix/download-manager/releases"><img src="https://img.shields.io/github/v/release/xinghaix/download-manager.svg?include_prereleases&style=flat-square" alt="Release" /></a>
  <img src="https://img.shields.io/badge/Svelte-5-ff3e00.svg?style=flat-square" alt="Svelte 5" />
  <a href="https://github.com/xinghaix/download-manager/blob/master/LICENSE"><img src="https://img.shields.io/github/license/xinghaix/download-manager?style=flat-square" alt="License" /></a>
</p>

<p>
  <a href="https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei?hl=zh-CN"><img src="https://img.shields.io/chrome-web-store/v/ofpglhlcdbjdhlacgbljnildhajfmlei.svg?style=flat-square&label=Chrome%20Web%20Store" alt="Chrome Web Store Version" /></a>
  <a href="https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei?hl=zh-CN"><img src="https://img.shields.io/chrome-web-store/users/ofpglhlcdbjdhlacgbljnildhajfmlei.svg?style=flat-square&label=Users" alt="Chrome Web Store Users" /></a>
  <a href="https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei?hl=zh-CN"><img src="https://img.shields.io/chrome-web-store/rating/ofpglhlcdbjdhlacgbljnildhajfmlei.svg?style=flat-square&label=Rating" alt="Chrome Web Store Rating" /></a>
</p>

<p>
  <a href="https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh"><img src="https://img.shields.io/badge/dynamic/json?style=flat-square&color=blue&label=Microsoft%20Edge%20Add-ons&query=$.version&prefix=v&url=https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/dppelgknofnkccigopomkbdedbkkcbgh" alt="Microsoft Edge Version" /></a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh"><img src="https://img.shields.io/badge/dynamic/json?style=flat-square&color=brightgreen&label=Users&query=$.activeInstallCount&url=https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/dppelgknofnkccigopomkbdedbkkcbgh" alt="Microsoft Edge Users" /></a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh"><img src="https://img.shields.io/badge/dynamic/json?style=flat-square&color=green&label=Rating&query=$.averageRating&suffix=%2F5&url=https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/dppelgknofnkccigopomkbdedbkkcbgh" alt="Microsoft Edge Rating" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="docs/README_EN.md">English</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#安装方式">安装方式</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#核心功能">核心功能</a> ·
  <a href="#外部下载器">外部下载器</a> ·
  <a href="docs/Privacy.md">隐私政策</a>
</p>

</div>

点击浏览器工具栏图标即可集中管理全部下载任务，替代浏览器原生下载提示气泡与底部下载栏；现已支持接入 **Aria2、Motrix、Gopeed、群晖 NAS、qBittorrent、Transmission** 等 13 种外部下载器，在一个清爽面板内统一掌控本地与外部下载。

## 安装方式

- **Chrome Web Store**：[前往安装](https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei?hl=zh-CN)
- **Microsoft Edge Add-ons**：[前往安装](https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh)
- **GitHub Releases（离线包）**：前往 [Releases](https://github.com/xinghaix/download-manager/releases) 下载 `download-manager-<version>.zip`，解压后在浏览器扩展管理页开启「开发者模式」→「加载已解压的扩展程序」

> 适用于 Chromium 109 及以上版本；默认全局快捷键为 `Alt+X`（可在浏览器扩展快捷键页自定义）。

## 界面预览

<table>
  <tr>
    <td align="center"><strong>浅色弹窗（合并外部进度 · 完整视图）</strong></td>
    <td align="center"><strong>深色弹窗（隐藏链接紧凑视图）</strong></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/img/Popup_zh_CN.png" width="360" alt="Popup Light Mode with External Downloaders" /></td>
    <td align="center"><img src="docs/img/Popup_dark_zh_CN.png" width="360" alt="Popup Dark Compact Mode" /></td>
  </tr>
  <tr>
    <td align="center" colspan="2"><strong>外部下载器管理中心（6 种进度同步 + 7 种单向转发）</strong></td>
  </tr>
  <tr>
    <td align="center" colspan="2"><img src="docs/img/External_zh_CN.png" width="760" alt="External Downloaders Settings Page" /></td>
  </tr>
  <tr>
    <td align="center"><strong>常规设置页面</strong></td>
    <td align="center"><strong>外观与主题实时预览</strong></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/img/Settings_zh_CN.png" width="440" alt="Settings Page" /></td>
    <td align="center"><img src="docs/img/Theme_zh_CN.png" width="440" alt="Theme Live Preview" /></td>
  </tr>
</table>

## 核心功能

### 下载面板与交互

- **实时进度与速率展示**：工具栏图标动态绘制下载总进度与任务角标；卡片内展示百分比环、已下载大小、实时速率与剩余时间（支持关闭进度轮询以降低大并发 CPU 占用）
- **完整下载控制与批量操作**：单任务支持打开文件、在文件夹中显示、暂停、恢复、取消、删除及重试；顶部支持「全部暂停 / 全部恢复 / 取消全部下载」及分类清理（清空列表、从磁盘删除全部、清除失败/不存在/已完成项）
- **手动新建下载与实时搜索**：支持按文件名实时过滤（带一键清除按钮）及粘贴单个或多个 URL 手动发起下载（回车提交，并可选择投递至外部下载器）
- **紧凑视图与快捷复制链接**：默认展示下载链接（左键打开 / 右键复制）；设置中可关闭链接行切换为 `58px` 紧凑两行视图，并自动在操作栏展示「复制下载链接」按钮（亦可单独开启）
- **海量历史流畅加载**：基于虚拟列表与增量投影同步机制，即使存在大量历史下载记录也能快速打开面板、顺滑滚动

### 智能管理与安全保护

- **外部下载器集成**：支持 13 种主流下载器与协议预设，兼顾实时进度同步与单向任务转发（详见下方「[外部下载器](#外部下载器)」）
- **文件自动分类保存**：按来源域名与文件扩展名规则自动保存到默认下载目录下的指定子文件夹（可调匹配优先级）；默认关闭且按需注册命名监听，避免与其他支持自动重命名的下载扩展发生冲突
- **安全下载与防误删保护**：支持危险下载审核（保留 / 舍弃）、从磁盘删除前确认，以及可选「开始下载前弹窗确认」与「每次下载时选择保存位置（`saveAs`）」
- **网页右键菜单与桌面提醒**：可按链接、图片、音频、视频独立开关网页右键快捷下载；下载开始、完成、警告均支持独立开关桌面通知与本地提示音，可自定义通知停留时长、堆叠数量上限或常驻显示

### 外观定制与隐私安全

- **多主题预设与实时预览**：全局支持跟随系统「自动 / 浅色 / 深色」外观，内置 Basic、GitHub、Claude、Terminal 四组浅深色主题预设与设置页实时预览；支持自定义工具栏图标颜色、弹窗尺寸、顶部快捷按钮显隐与拖拽排序
- **可控云同步与零遥测**：默认使用 `chrome.storage.sync` 同步外观与非敏感偏好，可在设置页随时关闭以仅存本地；不收集、不上传任何个人或下载数据，详见 [隐私政策说明](docs/Privacy.md)

## 外部下载器

设置页内置独立的「外部下载器」管理中心。**未启用时界面与权限保持原生形态，零额外开销**；启用后按协议能力严格区分两类接入模式：

| 接入模式 | 支持预设 | 能力说明 |
| --- | --- | --- |
| **同步至下载面板（6 种）** | `Aria2`、`Motrix`、`Gopeed`、`Synology NAS (Download Station)`、`qBittorrent`、`Transmission` | 展开弹窗时按需轮询（1.5s）并合并展示实时进度，支持来源筛选、暂停 / 继续 / 移除、复制保存路径及快捷打开 WebUI |
| **仅单向转发（7 种）** | `AB Download Manager`、`JDownloader 2`、`Custom Webhook`、`迅雷 (Thunder)`、`Downie`、`Folx`、`Custom Scheme` | 支持 HTTP/REST 单向推送或通过系统 URL Scheme 唤起本地客户端，不占用进度轮询资源 |

- **多入口灵活转发**：支持单任务卡片转发、顶部多选批量转发、手动新建下载指定目标及网页右键菜单一键推送；转发进行中的浏览器任务时可配置原任务「保持 / 暂停 / 取消」
- **单源按需授权与凭证隔离**：基于 `optional_host_permissions` 实现单目标源按需授权，随时可在设置页一键撤销；Token、账号密码、自定义认证头与连接验证状态**仅保存于本机 `chrome.storage.local`，永不参与云同步**
- **连接验证与失效兜底**：仅验证通过的目标才会出现在网页右键菜单；当客户端卸载、改端口/协议、鉴权失败或权限撤销时，自动暂隐失效右键项并弹出兜底通知，支持一键「改用浏览器下载」或跳转「修复配置」

## 支持的语言（19 种）

`English`、`简体中文`、`繁體中文`、`日本語`、`한국어`、`Deutsch`、`Français`、`Español`、`Español (Latinoamérica)`、`Italiano`、`Português (Brasil)`、`Nederlands`、`Polski`、`Русский`、`Українська`、`Türkçe`、`Bahasa Indonesia`、`Tiếng Việt`、`ไทย`

所有多语言文案位于 `public/_locales/*/messages.json`。如果您有更好的翻译建议，欢迎提交 Issue 或 Pull Request 参与改进。

## 编译打包

需要 **Node.js 22+**（构建工具链为 Vite 8 + Svelte 5，零运行时依赖）：

```bash
# 安装依赖
npm ci

# 代码检查
npm run lint

# 编译打包（输出至 dist/）
npm run build
```

## 隐私、安全与反馈

- **隐私政策**：[隐私政策说明](docs/Privacy.md)
- **安全策略**：[SECURITY.md](SECURITY.md)
- **问题与建议**：欢迎前往 [GitHub Issues](https://github.com/xinghaix/download-manager/issues) 提交反馈或功能需求
- **开源协议**：本项目基于 [GPL-3.0](LICENSE) 协议开源
