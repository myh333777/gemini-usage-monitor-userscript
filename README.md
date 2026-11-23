<h1 align="center">Gemini Usage &amp; Quota Monitor</h1>

<p align="center">
  面向 Google Gemini 网页端的多账号额度与重置时间监控油猴脚本，实时展示 5 小时滑动窗口与周度总限额使用率，支持多账号切换、自由拖拽定位、迷你胶囊模式与暗黑模式自适应。
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/myh333777/gemini-usage-monitor-userscript/main/gemini-usage-monitor.user.js"><img src="https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85_Userscript-v1.2.0-2B5B84?style=for-the-badge&amp;logo=tampermonkey&amp;logoColor=white" alt="一键安装 Userscript v1.2.0"></a>
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/myh333777/gemini-usage-monitor-userscript/main/gemini-usage-monitor.user.js"><img src="https://img.shields.io/badge/Version-v1.2.0-3776AB?style=flat-square" alt="Version v1.2.0"></a>
  <img src="https://img.shields.io/badge/Target-gemini.google.com-4B5563?style=flat-square" alt="Target gemini.google.com">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-22C55E?style=flat-square" alt="License: MIT"></a>
</p>

## 核心特性

- **双维度额度监控**：直接解析 Gemini `/usage` 页面的 Relay Preload 数据，同时展示 **5 小时滑动窗口（`GXU_FIVE_HOURLY`）** 与 **周度总限额（`GXU_WEEKLY`）** 的使用百分比、进度条、本地重置时间与剩余倒计时。
- **多账号自动探测与切换**：自动探测当前账号及 `/u/0/`、`/u/1/`、`/u/2/`（可配置扫描上限），检测到多个已登录账号时在面板顶部提供标签页一键切换，并展示对应邮箱与订阅等级。
- **三档颜色预警**：使用率 `< 50%` 显示绿色、`50%–79%` 显示黄色、`≥ 80%` 显示红色高亮，一眼掌握剩余余量。
- **自由拖拽与智能弹出**：默认停靠在页面右上角（不遮挡底部输入框），支持鼠标左键任意拖拽并自动记忆位置；弹窗面板会根据胶囊所在象限自动决定向上/向下、向左/向右展开，窗口缩放时自动防止越界。
- **极简迷你模式与暗黑适配**：支持在普通胶囊（`⚡ 额度 XX% ⏳ 倒计时`）与迷你胶囊（`⚡ XX%`）之间切换并持久化记忆；自动跟随 Gemini 浅色/深色主题，并内置 Trusted Types 安全策略兼容页面 CSP。

## 一键安装

1. 先在浏览器安装用户脚本管理器：[Tampermonkey](https://www.tampermonkey.net/)、[Violentmonkey](https://violentmonkey.github.io/) 或 [ScriptCat](https://docs.scriptcat.org/)。
2. 点击下方安装按钮，扩展会自动弹出脚本安装确认页（后续将通过 `@updateURL` 自动检查更新）：

[![点击一键安装 v1.2.0](https://img.shields.io/badge/%E7%82%B9%E5%87%BB%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-gemini--usage--monitor.user.js-2B5B84?style=for-the-badge)](https://raw.githubusercontent.com/myh333777/gemini-usage-monitor-userscript/main/gemini-usage-monitor.user.js)

3. 手动安装备选：打开 [`gemini-usage-monitor.user.js`](./gemini-usage-monitor.user.js) 点击 **Raw**，或复制代码到脚本管理器中新建保存。

## 快速上手

1. 安装并启用脚本后，打开或刷新 `https://gemini.google.com/`（支持多账号路径 `/u/0/`、`/u/1/` 等）。
2. 页面右上角会出现半透明悬浮胶囊：
   - **单击胶囊**：展开/收起详细额度面板，查看 5 小时窗口、周度限额、多账号切换、手动刷新及官方 `/usage` 详情页入口。
   - **按住拖拽**：自由移动到页面任意位置，刷新后自动恢复。
3. 也可在脚本管理器扩展菜单中使用快捷命令：
   - `🔄 立即刷新 Gemini 额度`
   - `🎯 重置悬浮角标位置`
   - `🗕 切换迷你/普通模式`

## 可选配置

在脚本顶部 `CONFIG` 对象中可按需调整以下参数：

```javascript
const CONFIG = {
  cacheTtlMs: 60 * 1000,               // 本地缓存有效期（默认 1 分钟）
  autoRefreshIntervalMs: 5 * 60 * 1000, // 后台自动刷新间隔（默认 5 分钟）
  maxAccountScan: 3,                   // 默认探测账号数量（/u/0/ ~ /u/2/）
  storageKey: 'gemini_usage_monitor_cache',
  posKey: 'gemini_usage_monitor_pos',
  miniModeKey: 'gemini_usage_monitor_mini_mode'
};
```

- 如果你同时登录了超过 3 个 Google 账号（例如常用 `/u/3/`、`/u/4/`），可将 `maxAccountScan` 调大。

## 许可证

本项目基于 [MIT License](./LICENSE) 开源。
