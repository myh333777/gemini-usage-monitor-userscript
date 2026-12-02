// ==UserScript==
// @name         Gemini Usage & Quota Monitor (多账号额度与重置时间监控)
// @namespace    https://github.com/myh333777/gemini-usage-monitor-userscript
// @version      1.3.1
// @description  实时获取并展示 Google Gemini 当前账户及多账户（自动动态探测全部已登录账号，不限于 3 个）的额度使用率、5小时滑动窗口与周度重置倒计时；支持跨标签共享缓存、前台智能刷新、任意拖拽、记忆位置与极简微型模式
// @author       myh333777
// @match        https://gemini.google.com/*
// @homepageURL  https://github.com/myh333777/gemini-usage-monitor-userscript
// @supportURL   https://github.com/myh333777/gemini-usage-monitor-userscript/issues
// @updateURL    https://raw.githubusercontent.com/myh333777/gemini-usage-monitor-userscript/main/gemini-usage-monitor.user.js
// @downloadURL  https://raw.githubusercontent.com/myh333777/gemini-usage-monitor-userscript/main/gemini-usage-monitor.user.js
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

(function() {
  'use strict';

  // =================== Trusted Types 安全适配 ===================
  let ttPolicy = null;
  function getSafeHTML(htmlString) {
    if (!ttPolicy && window.trustedTypes && window.trustedTypes.createPolicy) {
      try {
        ttPolicy = window.trustedTypes.createPolicy('geminiUsagePolicy', {
          createHTML: s => s
        });
      } catch (e) {
        try {
          ttPolicy = window.trustedTypes.getPolicy ? window.trustedTypes.getPolicy('geminiUsagePolicy') : null;
        } catch (e2) {}
      }
    }
    return ttPolicy ? ttPolicy.createHTML(htmlString) : htmlString;
  }

  function setInnerSafeHTML(element, htmlString) {
    if (!element) return;
    try {
      element.innerHTML = getSafeHTML(htmlString);
    } catch (e) {
      element.textContent = '';
      const parser = document.createElement('div');
      try {
        parser.innerHTML = getSafeHTML(htmlString);
        while (parser.firstChild) {
          element.appendChild(parser.firstChild);
        }
      } catch (e2) {}
    }
  }

  // =================== 配置与状态 ===================
  const CONFIG = {
    cacheTtlMs: 2 * 60 * 1000,      // 跨标签共享缓存 2 分钟
    autoRefreshIntervalMs: 3 * 60 * 1000, // 前台标签每 3 分钟自动刷新
    maxAccountScan: 10,             // 动态探测 /u/0/ ~ /u/9/（连续 2 个未登录自动早停）
    storageKey: 'gemini_usage_monitor_cache',
    posKey: 'gemini_usage_monitor_pos',
    miniModeKey: 'gemini_usage_monitor_mini_mode'
  };

  let accountsData = {};
  let activeAccountIndex = getUrlAccountIndex();
  let isPanelOpen = false;
  let isMiniMode = localStorage.getItem(CONFIG.miniModeKey) === 'true';
  let refreshTimer = null;
  let countdownTimer = null;

  function getUrlAccountIndex() {
    const match = window.location.pathname.match(/\/u\/(\d+)/);
    return match ? match[1] : '0';
  }

  // =================== 核心数据解析层 ===================
  async function fetchAccountUsage(accountIndex) {
    const targetUrl = accountIndex === '0' ? '/usage' : `/u/${accountIndex}/usage`;
    try {
      const res = await fetch(targetUrl, { credentials: 'include' });
      if (!res.ok) {
        return { error: `HTTP ${res.status}` };
      }
      const finalUrl = res.url;
      if (accountIndex !== '0') {
        const redirectedMatch = finalUrl.match(/\/u\/(\d+)/);
        const finalIndex = redirectedMatch ? redirectedMatch[1] : '0';
        if (finalIndex !== accountIndex) {
          return { notLoggedIn: true };
        }
      }

      const html = await res.text();

      // 提取账号邮箱
      let email = null;
      const wizMatch = html.match(/"oPEP7c"\s*:\s*"([^"]+@google[^"]*|[^"]+@gmail\.com|[^"]+@[^"]+)"/i);
      if (wizMatch && wizMatch[1]) {
        email = wizMatch[1];
      } else {
        const metaMatch = html.match(/og-profile-acct[^>]*content=["']([^"']+)["']/i) ||
                          html.match(/content=["']([^"']+)["'][^>]*og-profile-acct/i);
        if (metaMatch && metaMatch[1]) {
          email = metaMatch[1];
        } else if (accountIndex === getUrlAccountIndex()) {
          email = document.querySelector('meta[name="og-profile-acct"]')?.content || `Account #${accountIndex}`;
        } else {
          email = `Account #${accountIndex}`;
        }
      }

      // 提取并拼接 Relay Preload Chunks
      const scriptRegex = /<script[^>]*data-bg3-relay-preload[^>]*>([\s\S]*?)<\/script>/g;
      let m;
      const chunkMap = {};
      while ((m = scriptRegex.exec(html)) !== null) {
        try {
          const data = JSON.parse(m[1]);
          for (const evt of data.events || []) {
            if (evt.chunk) {
              chunkMap[evt.id] = (chunkMap[evt.id] || '') + evt.chunk;
            }
          }
        } catch (e) {}
      }

      const findUsageInfo = (node) => {
        if (!node || typeof node !== 'object') return null;
        if (node.getUsageInfo && Array.isArray(node.getUsageInfo.pools)) return node.getUsageInfo;
        if (Array.isArray(node.pools) && node.pools.some(p => p && typeof p.percentageUsed === 'number')) return node;
        if (Array.isArray(node)) {
          for (const item of node) { const r = findUsageInfo(item); if (r) return r; }
          return null;
        }
        for (const k of Object.keys(node)) {
          const r = findUsageInfo(node[k]);
          if (r) return r;
        }
        return null;
      };
      let info = null;
      for (const ck of Object.values(chunkMap)) {
        try { info = findUsageInfo(JSON.parse(ck)); if (info) break; } catch (_) {}
      }
      if (!info) {
        return { email, error: '无额度数据' };
      }

      const pools = (info.pools || []).map(p => {
        const resetDate = p.gxu?.windowRefreshesAt ? new Date(p.gxu.windowRefreshesAt) : null;
        return {
          poolType: p.poolType, // GXU_FIVE_HOURLY 或 GXU_WEEKLY
          rawPercent: p.percentageUsed || 0,
          displayPercent: Math.round((p.percentageUsed || 0) * 100),
          resetTime: resetDate ? resetDate.getTime() : null
        };
      });

      return {
        email,
        tier: info.subscriptionTier || 'Standard',
        pools,
        lastUpdated: Date.now()
      };
    } catch (err) {
      console.error(`[GeminiUsage] 抓取账号 ${accountIndex} 额度失败:`, err);
      return { error: err.message };
    }
  }

  async function loadAllAccounts(force = false) {
    const now = Date.now();
    if (!force) {
      try {
        const cached = JSON.parse(localStorage.getItem(CONFIG.storageKey) || '{}');
        if (cached && cached._timestamp && (now - cached._timestamp < CONFIG.cacheTtlMs)) {
          accountsData = cached.data || {};
          renderWidget();
          return;
        }
      } catch (e) {}
    }

    const currentIdx = getUrlAccountIndex();
    const currentRes = await fetchAccountUsage(currentIdx);
    if (!currentRes.notLoggedIn && !currentRes.error) {
      accountsData[currentIdx] = currentRes;
    }

    // 动态顺序探测：保证至少扫描 0..max(4, currentIdx+1)，之后连续遇到 2 个未登录即早停，完整覆盖 4+ 账号且不浪费请求
    const minScanEnd = Math.max(4, Number(currentIdx) + 2);
    let consecutiveMisses = 0;
    const seenEmails = new Set();
    if (accountsData[currentIdx]?.email && !accountsData[currentIdx].email.startsWith('Account #')) {
      seenEmails.add(accountsData[currentIdx].email.toLowerCase());
    }

    for (let i = 0; i < CONFIG.maxAccountScan; i++) {
      const idxStr = String(i);
      if (idxStr === currentIdx) {
        consecutiveMisses = 0;
        continue;
      }
      const res = await fetchAccountUsage(idxStr);
      if (!res.notLoggedIn && !res.error && res.pools) {
        const emailKey = res.email && !res.email.startsWith('Account #') ? res.email.toLowerCase() : '';
        if (emailKey && seenEmails.has(emailKey)) {
          delete accountsData[idxStr];
          consecutiveMisses += 1;
        } else {
          if (emailKey) seenEmails.add(emailKey);
          accountsData[idxStr] = res;
          consecutiveMisses = 0;
        }
      } else if (res.notLoggedIn) {
        delete accountsData[idxStr];
        consecutiveMisses += 1;
      }
      if (i + 1 >= minScanEnd && consecutiveMisses >= 2) {
        break;
      }
    }

    try {
      localStorage.setItem(CONFIG.storageKey, JSON.stringify({
        _timestamp: Date.now(),
        data: accountsData
      }));
    } catch (e) {}

    renderWidget();
  }

  // =================== 样式注入 ===================
  const STYLES = `
    #gemini-usage-widget {
      position: fixed;
      z-index: 999999;
      font-family: 'Google Sans', Roboto, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      user-select: none;
      -webkit-font-smoothing: antialiased;
      touch-action: none;
    }

    /* 胶囊按钮：默认更小更精致，半透明轻盈感 */
    .guw-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 10px;
      height: 30px;
      box-sizing: border-box;
      background: var(--guw-bg, #ffffff);
      color: var(--guw-text, #1f1f1f);
      border: 1px solid var(--guw-border, #dadce0);
      border-radius: 16px;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
      cursor: grab;
      font-size: 12px;
      font-weight: 500;
      opacity: 0.85;
      backdrop-filter: blur(8px);
      transition: opacity 0.2s, box-shadow 0.2s, transform 0.15s;
    }
    .guw-pill:active {
      cursor: grabbing;
      transform: scale(0.98);
    }
    .guw-pill:hover {
      opacity: 1;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
    }

    /* 极简模式形态 */
    .guw-pill.mini {
      padding: 4px 8px;
      gap: 4px;
    }

    .guw-pill-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 1px 6px;
      border-radius: 8px;
      font-size: 11px;
      font-weight: 700;
      line-height: 14px;
    }

    .guw-pill-badge.normal { background: #e6f4ea; color: #137333; }
    .guw-pill-badge.warn { background: #fef7e0; color: #b06000; }
    .guw-pill-badge.danger { background: #fce8e6; color: #c5221f; }

    .guw-pill-time {
      font-size: 11px;
      opacity: 0.75;
      white-space: nowrap;
    }

    /* 弹出的详细面板 */
    .guw-panel {
      position: absolute;
      width: 300px;
      background: var(--guw-bg, #ffffff);
      color: var(--guw-text, #1f1f1f);
      border: 1px solid var(--guw-border, #dadce0);
      border-radius: 14px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.2);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      animation: guw-fade-in 0.18s cubic-bezier(0.2, 0, 0, 1);
      z-index: 1000000;
    }

    /* 智能朝向 */
    .guw-panel.pos-bottom {
      bottom: calc(100% + 8px);
    }
    .guw-panel.pos-top {
      top: calc(100% + 8px);
    }
    .guw-panel.pos-right {
      right: 0;
    }
    .guw-panel.pos-left {
      left: 0;
    }

    @keyframes guw-fade-in {
      from { opacity: 0; transform: scale(0.96); }
      to { opacity: 1; transform: scale(1); }
    }

    .guw-header {
      padding: 12px 14px 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--guw-border, #eef0f2);
    }

    .guw-header-title {
      font-size: 13px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .guw-header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .guw-btn-icon {
      background: transparent;
      border: none;
      color: var(--guw-subtext, #5f6368);
      cursor: pointer;
      padding: 4px 6px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      transition: background 0.15s;
    }
    .guw-btn-icon:hover {
      background: var(--guw-hover, #f1f3f4);
      color: var(--guw-text, #1f1f1f);
    }

    /* 多账号选项卡 */
    .guw-tabs {
      display: flex;
      gap: 4px;
      padding: 6px 12px;
      background: var(--guw-tab-bg, #f8f9fa);
      border-bottom: 1px solid var(--guw-border, #eef0f2);
      overflow-x: auto;
    }
    .guw-tab {
      padding: 3px 8px;
      border-radius: 10px;
      font-size: 11px;
      font-weight: 500;
      background: transparent;
      border: none;
      color: var(--guw-subtext, #5f6368);
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s;
    }
    .guw-tab.active {
      background: var(--guw-bg, #ffffff);
      color: var(--guw-accent, #1a73e8);
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
      font-weight: 600;
    }

    .guw-body {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .guw-account-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--guw-subtext, #5f6368);
    }
    .guw-account-email {
      font-weight: 500;
      color: var(--guw-text, #1f1f1f);
      max-width: 190px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .guw-tier-tag {
      padding: 1px 5px;
      background: var(--guw-accent-light, #e8f0fe);
      color: var(--guw-accent, #1a73e8);
      border-radius: 4px;
      font-size: 10px;
      font-weight: 600;
    }

    .guw-metric-card {
      background: var(--guw-card-bg, #f8f9fa);
      border-radius: 10px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .guw-metric-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
    }

    .guw-metric-used {
      font-size: 12px;
      font-weight: 700;
    }

    .guw-progress-bar {
      height: 6px;
      background: var(--guw-bar-bg, #e0e0e0);
      border-radius: 3px;
      overflow: hidden;
    }

    .guw-progress-fill {
      height: 100%;
      border-radius: 3px;
      transition: width 0.3s ease;
    }

    .guw-progress-fill.normal { background: #34a853; }
    .guw-progress-fill.warn { background: #fbbc04; }
    .guw-progress-fill.danger { background: #ea4335; }

    .guw-metric-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10px;
      color: var(--guw-subtext, #5f6368);
    }

    .guw-footer {
      padding: 8px 14px;
      background: var(--guw-card-bg, #f8f9fa);
      border-top: 1px solid var(--guw-border, #eef0f2);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10px;
      color: var(--guw-subtext, #5f6368);
    }
    .guw-link {
      color: var(--guw-accent, #1a73e8);
      text-decoration: none;
      font-weight: 500;
    }
    .guw-link:hover {
      text-decoration: underline;
    }

    /* 暗黑模式自适应 */
    body.dark-mode #gemini-usage-widget,
    body[data-theme='dark'] #gemini-usage-widget,
    html[data-color-mode='dark'] #gemini-usage-widget,
    body.dark-theme #gemini-usage-widget {
      --guw-bg: #282a2c;
      --guw-text: #e3e3e3;
      --guw-subtext: #9aa0a6;
      --guw-border: #3c4043;
      --guw-hover: #3c4043;
      --guw-card-bg: #1e1f20;
      --guw-tab-bg: #1e1f20;
      --guw-bar-bg: #3c4043;
      --guw-accent: #8ab4f8;
      --guw-accent-light: #172b4d;
    }
  `;

  // =================== 格式化辅助函数 ===================
  function formatCountdown(targetMs) {
    if (!targetMs) return '--';
    const diff = targetMs - Date.now();
    if (diff <= 0) return '已重置';
    const mins = Math.floor(diff / 60000);
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hours > 24) {
      const days = Math.floor(hours / 24);
      return `${days}天${hours % 24}h`;
    }
    if (hours > 0) {
      return `${hours}h ${remMins}m`;
    }
    return `${remMins}m`;
  }

  function formatLocalTime(targetMs) {
    if (!targetMs) return '--';
    const d = new Date(targetMs);
    const month = d.getMonth() + 1;
    const date = d.getDate();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${month}月${date}日 ${hours}:${minutes}`;
  }

  function getStatusClass(percent) {
    if (percent >= 80) return 'danger';
    if (percent >= 50) return 'warn';
    return 'normal';
  }

  // =================== 拖拽与吸附定位 ===================
  function applyPosition(container) {
    let pos = null;
    try {
      pos = JSON.parse(localStorage.getItem(CONFIG.posKey));
    } catch(e) {}

    if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
      // 边界保护
      const maxX = window.innerWidth - 60;
      const maxY = window.innerHeight - 40;
      const x = Math.max(8, Math.min(maxX, pos.left));
      const y = Math.max(8, Math.min(maxY, pos.top));
      container.style.left = `${x}px`;
      container.style.top = `${y}px`;
      container.style.right = 'auto';
      container.style.bottom = 'auto';
    } else {
      // 默认位置：右上角靠边，完全不遮挡下方输入框
      container.style.top = '16px';
      container.style.right = '90px';
      container.style.left = 'auto';
      container.style.bottom = 'auto';
    }
  }

  let dragContext = {
    isDragging: false,
    hasMoved: false,
    startX: 0,
    startY: 0,
    origLeft: 0,
    origTop: 0
  };

  function setupDraggable(container, dragHandle) {
    dragHandle.addEventListener('mousedown', (e) => {
      // 仅左键可拖拽，点击子按钮不触发拖拽
      if (e.button !== 0 || e.target.closest('button')) return;

      const rect = container.getBoundingClientRect();
      dragContext.isDragging = true;
      dragContext.hasMoved = false;
      dragContext.startX = e.clientX;
      dragContext.startY = e.clientY;
      dragContext.origLeft = rect.left;
      dragContext.origTop = rect.top;

      const onMouseMove = (ev) => {
        if (!dragContext.isDragging) return;
        const dx = ev.clientX - dragContext.startX;
        const dy = ev.clientY - dragContext.startY;

        if (Math.hypot(dx, dy) > 4) {
          dragContext.hasMoved = true;
        }

        const newLeft = Math.max(6, Math.min(window.innerWidth - container.offsetWidth - 6, dragContext.origLeft + dx));
        const newTop = Math.max(6, Math.min(window.innerHeight - container.offsetHeight - 6, dragContext.origTop + dy));

        container.style.left = `${newLeft}px`;
        container.style.top = `${newTop}px`;
        container.style.right = 'auto';
        container.style.bottom = 'auto';
      };

      const onMouseUp = () => {
        if (!dragContext.isDragging) return;
        dragContext.isDragging = false;
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);

        if (dragContext.hasMoved) {
          const rectFinal = container.getBoundingClientRect();
          localStorage.setItem(CONFIG.posKey, JSON.stringify({
            left: Math.round(rectFinal.left),
            top: Math.round(rectFinal.top)
          }));
        }
      };

      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  // =================== UI 渲染引擎 ===================
  function renderWidget() {
    let container = document.getElementById('gemini-usage-widget');
    if (!container) {
      container = document.createElement('div');
      container.id = 'gemini-usage-widget';
      document.body.appendChild(container);
      applyPosition(container);
    }

    const currentUrlIdx = getUrlAccountIndex();
    const accountKeys = Object.keys(accountsData);
    if (!accountsData[activeAccountIndex] && accountKeys.length > 0) {
      activeAccountIndex = accountKeys.includes(currentUrlIdx) ? currentUrlIdx : accountKeys[0];
    }
    const curAcc = accountsData[activeAccountIndex] || accountsData[currentUrlIdx];

    const fiveHourPool = curAcc?.pools?.find(p => p.poolType === 'GXU_FIVE_HOURLY');
    const weeklyPool = curAcc?.pools?.find(p => p.poolType === 'GXU_WEEKLY');
    const badgePercent = fiveHourPool ? fiveHourPool.displayPercent : 0;
    const badgeStatus = getStatusClass(badgePercent);
    const countdownText = fiveHourPool ? formatCountdown(fiveHourPool.resetTime) : '--';

    // 智能计算弹窗朝向
    const rect = container.getBoundingClientRect();
    const isTopHalf = rect.top < (window.innerHeight / 2);
    const isLeftHalf = rect.left < (window.innerWidth / 2);
    const verticalClass = isTopHalf ? 'pos-top' : 'pos-bottom';
    const horizontalClass = isLeftHalf ? 'pos-left' : 'pos-right';

    // 胶囊内部内容 (极简模式 vs 完整紧凑模式)
    const pillContent = isMiniMode ? `
      <span>⚡</span>
      <span class="guw-pill-badge ${badgeStatus}">${badgePercent}%</span>
    ` : `
      <span>⚡ 额度</span>
      <span class="guw-pill-badge ${badgeStatus}">${badgePercent}%</span>
      <span class="guw-pill-time">⏳ ${countdownText}</span>
    `;

    const markup = `
      <div class="guw-pill ${isMiniMode ? 'mini' : ''}" id="guw-toggle-btn" title="单击查看详情 | 按住可自由拖拽">
        ${pillContent}
      </div>

      ${isPanelOpen ? `
        <div class="guw-panel ${verticalClass} ${horizontalClass}" id="guw-panel">
          <div class="guw-header">
            <div class="guw-header-title">
              <span>Gemini 额度</span>
            </div>
            <div class="guw-header-actions">
              <button class="guw-btn-icon" id="guw-toggle-mini-btn" title="${isMiniMode ? '切换为普通尺寸' : '折叠为迷你胶囊'}">
                ${isMiniMode ? '🗖' : '🗕'}
              </button>
              <button class="guw-btn-icon" id="guw-refresh-btn" title="立即刷新">🔄</button>
              <button class="guw-btn-icon" id="guw-close-btn" title="关闭面板">✕</button>
            </div>
          </div>

          ${accountKeys.length > 1 ? `
            <div class="guw-tabs">
              ${accountKeys.map(k => `
                <button class="guw-tab ${k === activeAccountIndex ? 'active' : ''}" data-acc="${k}">
                  ${accountsData[k]?.email ? accountsData[k].email.split('@')[0] : '账号 ' + k}
                </button>
              `).join('')}
            </div>
          ` : ''}

          <div class="guw-body">
            <div class="guw-account-meta">
              <span class="guw-account-email" title="${curAcc?.email || ''}">${curAcc?.email || '当前账号'}</span>
              <span class="guw-tier-tag">${curAcc?.tier || 'Pro'}</span>
            </div>

            <!-- 5小时滑动窗口额度 -->
            <div class="guw-metric-card">
              <div class="guw-metric-header">
                <span>5小时滑动窗口</span>
                <span class="guw-metric-used" style="color: ${fiveHourPool?.displayPercent >= 80 ? '#c5221f' : 'inherit'};">
                  ${fiveHourPool ? fiveHourPool.displayPercent : 0}%
                </span>
              </div>
              <div class="guw-progress-bar">
                <div class="guw-progress-fill ${badgeStatus}" style="width: ${badgePercent}%;"></div>
              </div>
              <div class="guw-metric-footer">
                <span>重置: ${fiveHourPool ? formatLocalTime(fiveHourPool.resetTime) : '--'}</span>
                <span>剩余: ${fiveHourPool ? formatCountdown(fiveHourPool.resetTime) : '--'}</span>
              </div>
            </div>

            <!-- 周度限额 -->
            <div class="guw-metric-card">
              <div class="guw-metric-header">
                <span>周度总限额</span>
                <span class="guw-metric-used">
                  ${weeklyPool ? weeklyPool.displayPercent : 0}%
                </span>
              </div>
              <div class="guw-progress-bar">
                <div class="guw-progress-fill ${getStatusClass(weeklyPool?.displayPercent || 0)}" style="width: ${weeklyPool ? weeklyPool.displayPercent : 0}%;"></div>
              </div>
              <div class="guw-metric-footer">
                <span>重置: ${weeklyPool ? formatLocalTime(weeklyPool.resetTime) : '--'}</span>
                <span>剩余: ${weeklyPool ? formatCountdown(weeklyPool.resetTime) : '--'}</span>
              </div>
            </div>
          </div>

          <div class="guw-footer">
            <span>更新于: ${curAcc?.lastUpdated ? new Date(curAcc.lastUpdated).toLocaleTimeString() : '--'}</span>
            <a class="guw-link" href="${activeAccountIndex === '0' ? '/usage' : `/u/${activeAccountIndex}/usage`}" target="_blank">详情 ↗</a>
          </div>
        </div>
      ` : ''}
    `;

    setInnerSafeHTML(container, markup);

    // 绑定拖拽
    const toggleBtn = document.getElementById('guw-toggle-btn');
    if (toggleBtn) {
      setupDraggable(container, toggleBtn);

      toggleBtn.onclick = (e) => {
        // 如果刚刚发生过拖拽位移，则不触发面板切换
        if (dragContext.hasMoved) return;
        isPanelOpen = !isPanelOpen;
        renderWidget();
      };
    }

    const closeBtn = document.getElementById('guw-close-btn');
    if (closeBtn) {
      closeBtn.onclick = (e) => {
        e.stopPropagation();
        isPanelOpen = false;
        renderWidget();
      };
    }

    // 极简迷你模式切换
    const toggleMiniBtn = document.getElementById('guw-toggle-mini-btn');
    if (toggleMiniBtn) {
      toggleMiniBtn.onclick = (e) => {
        e.stopPropagation();
        isMiniMode = !isMiniMode;
        localStorage.setItem(CONFIG.miniModeKey, String(isMiniMode));
        renderWidget();
      };
    }

    const refreshBtn = document.getElementById('guw-refresh-btn');
    if (refreshBtn) {
      refreshBtn.onclick = async (e) => {
        e.stopPropagation();
        refreshBtn.innerText = '⏳';
        await loadAllAccounts(true);
      };
    }

    const tabBtns = container.querySelectorAll('.guw-tab');
    tabBtns.forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        activeAccountIndex = btn.getAttribute('data-acc');
        renderWidget();
      };
    });
  }

  // =================== 初始化 ===================
  function init() {
    if (typeof GM_addStyle !== 'undefined') {
      GM_addStyle(STYLES);
    } else {
      const styleEl = document.createElement('style');
      styleEl.textContent = STYLES;
      document.head.appendChild(styleEl);
    }

    if (typeof GM_registerMenuCommand !== 'undefined') {
      GM_registerMenuCommand('🔄 立即刷新 Gemini 额度', () => loadAllAccounts(true));
      GM_registerMenuCommand('🎯 重置悬浮角标位置', () => {
        localStorage.removeItem(CONFIG.posKey);
        const container = document.getElementById('gemini-usage-widget');
        if (container) applyPosition(container);
      });
      GM_registerMenuCommand('🗕 切换迷你/普通模式', () => {
        isMiniMode = !isMiniMode;
        localStorage.setItem(CONFIG.miniModeKey, String(isMiniMode));
        renderWidget();
      });
    }

    loadAllAccounts(false);

    countdownTimer = setInterval(() => {
      renderWidget();
    }, 30 * 1000);

    refreshTimer = setInterval(() => {
      if (!document.hidden) {
        loadAllAccounts(false);
      }
    }, CONFIG.autoRefreshIntervalMs);

    // 跨标签页共享缓存实时同步（避免多开标签重复拉取）
    window.addEventListener('storage', (e) => {
      if (e.key === CONFIG.storageKey && e.newValue) {
        try {
          const cached = JSON.parse(e.newValue);
          if (cached && cached.data) {
            accountsData = cached.data;
            renderWidget();
          }
        } catch (_) {}
      }
    });

    // 窗口尺寸变化时防止胶囊掉出视口
    window.addEventListener('resize', () => {
      const container = document.getElementById('gemini-usage-widget');
      if (container) applyPosition(container);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
