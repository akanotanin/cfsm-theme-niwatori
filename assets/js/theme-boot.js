// 主题引导（CF-Server-Monitor 版）：先读 /api/config（含 Turnstile 验证流程与登录态判断），
// 把站点设置写进 window.CP_OPTIONS / window.CP_THEME，再加载农场主模块。
//
// 顺序很重要：js/data.js 在模块求值时就读 window.CP_OPTIONS（暴躁鸡阈值），
// 静态 import 会提前求值，所以这里用「await 设置 → 再 dynamic import」。
//
// CFSM 规范要点：
//   · /api/config 整页只请求一次（Turnstile 验证那一次带 token 再问一遍是文档标准流程）
//   · 站点不公开（is_public=false）且未登录 → 只给登录入口，跳 /admin#/admin
//   · 主题设置存 theme_options.niwatori；标题 / 图标由 Worker 注入，主题拿到 site_title 时只保持一致
import { loadConfig, getConfig, adminUrl, verifyTurnstile } from './cfsm.js?v=1.0.2';

/* ------------------------------------------------------------------ *
 * 载入动画（js/loading.js）先起：纯 canvas、零依赖，必须早于 three 的模块图。
 * 进度：0.08 起步 → 0.30 站点配置回来 → 0.30..0.86 由 41 个 GLB 逐个到位推进 → 1.0 首帧
 * ------------------------------------------------------------------ */
let load = null;
if (typeof document !== 'undefined') {
  try {
    const mod = await import('./loading.js?v=1.0.2');
    load = mod.mount();
  } catch (err) {
    console.warn('[niwatori] 载入动画未启动', err);
  }
}
const step = (v) => { try { load?.set(v); } catch { /* 装饰不参与主线 */ } };
const finish = (cb) => { try { load ? load.done(cb) : cb?.(); } catch { cb?.(); } };

/** 手动收幕布：只在「没有 showWorld 来揭幕」的异常路径上用（锁屏 / 主模块加载失败）。 */
const dropCurtain = () => {
  const b = document.getElementById('boot');
  if (!b) return;
  try { window.__NIWATORI_LOAD__?.dispose?.(); } catch { /* 没挂上 */ }
  b.classList.add('done');
  setTimeout(() => b.remove(), 420);
};

step(0.08);
setTimeout(() => { try { document.body.classList.add('ld-ready'); } catch { /* 纯装饰 */ } }, 700);

export const DEFAULTS = {
  showWeb: true,
  geese: 2,
  dogs: 1,
  hotCpu: 55,
  hotMem: 85,
  hotMax: 0,
  season: 'auto',
  xmas: 'auto',
  sky: 'auto',
  sound: true,
};

const $ = (id) => document.getElementById(id);

function asBool(v, d) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['1', 'true', 'on', 'yes'].includes(s)) return true;
    if (['0', 'false', 'off', 'no', ''].includes(s)) return false;
  }
  return d;
}
function asNum(v, d, min, max) {
  if (v == null || v === '' || typeof v === 'boolean') return d;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** theme_options.niwatori 的自由 JSON → 本主题认识的设置（缺项 / 类型不对都回到默认值）。 */
export function pickSettings(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const SKY = { auto: 'auto', day: 'day', dusk: 'dusk', 自动: 'auto', 白天: 'day', 黄昏: 'dusk' };
  const SEASON = {
    auto: 'auto', spring: 'spring', summer: 'summer', autumn: 'autumn', winter: 'winter',
    自动: 'auto', 春: 'spring', 夏: 'summer', 秋: 'autumn', 冬: 'winter',
  };
  const XMAS = { auto: 'auto', on: 'on', off: 'off', 自动: 'auto', 开: 'on', 关: 'off' };
  const pick = (map, v, d) => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(map, v) ? map[v] : d);
  return {
    showWeb: asBool(s.showWeb, DEFAULTS.showWeb),
    geese: asNum(s.geese, DEFAULTS.geese, 0, 8),
    dogs: asNum(s.dogs, DEFAULTS.dogs, 0, 3),
    hotCpu: asNum(s.hotCpu, DEFAULTS.hotCpu, 1, 100),
    hotMem: asNum(s.hotMem, DEFAULTS.hotMem, 1, 100),
    hotMax: asNum(s.hotMax, DEFAULTS.hotMax, 0, 64),
    season: pick(SEASON, s.season, DEFAULTS.season),
    xmas: pick(XMAS, s.xmas, DEFAULTS.xmas),
    sky: pick(SKY, s.sky, DEFAULTS.sky),
    sound: asBool(s.sound, DEFAULTS.sound),
  };
}

/** 自动光照：18:00–06:00 用黄昏，其余白天（与主题设置「自动」一档一致）。 */
export function autoSky(now = new Date()) {
  // 「自动」固定按北京时间（UTC+8）切黄昏，不随访客本地时区
  const h = (now.getUTCHours() + 8) % 24;
  return h >= 18 || h < 6 ? 'dusk' : 'day';
}

function lockScreen({ title, body, loginHref }) {
  const el = document.createElement('div');
  el.id = 'theme-lock';
  el.className = 'theme-lock';
  el.innerHTML = `
    <div class="lock-card" role="dialog" aria-modal="true" aria-labelledby="lock-title">
      <div class="lock-bird" aria-hidden="true">🐔</div>
      <h1 id="lock-title"></h1>
      <p></p>
      ${loginHref ? `<a class="lock-btn" href="${loginHref}">登录 CF-Server-Monitor</a>` : ''}
      <p class="lock-note">Theme: <a href="https://github.com/akanotanin/cfsm-theme-niwatori" target="_blank" rel="noopener">Niwatori</a> · <a href="https://github.com/huilang-me/CF-Server-Monitor/" target="_blank" rel="noopener">Powered by CF-Server-Monitor</a></p>
    </div>`;
  el.querySelector('h1').textContent = title;
  el.querySelector('p').textContent = body;
  document.body.appendChild(el);
  document.body.classList.add('is-locked');
}

/** Turnstile 人机验证门：站点开了全局 Turnstile 且还没验证时，先过这一关再进农场。 */
function turnstileGate(siteKey) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') { resolve(false); return; }
    const el = document.createElement('div');
    el.id = 'turnstile-gate';
    el.className = 'theme-lock';
    el.innerHTML = `
      <div class="lock-card" role="dialog" aria-modal="true" aria-labelledby="ts-title">
        <div class="lock-bird" aria-hidden="true">🐔</div>
        <h1 id="ts-title">人机验证</h1>
        <p>这个站点开启了人机验证，完成验证后就能进入农场。</p>
        <div id="ts-widget"></div>
      </div>`;
    document.body.appendChild(el);
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      el.remove();
      resolve(ok);
    };
    const boot = () => {
      try {
        window.turnstile.render('#ts-widget', {
          sitekey: siteKey,
          callback: async (token) => {
            const ok = await verifyTurnstile(token);
            if (ok) done(true);
            else { try { window.turnstile.reset('#ts-widget'); } catch { /* 重画 */ } }
          },
          'error-callback': () => { /* 等访客重试 */ },
          'expired-callback': () => { try { window.turnstile.reset('#ts-widget'); } catch { /* 重画 */ } },
        });
      } catch { done(false); }
    };
    if (window.turnstile && typeof window.turnstile.render === 'function') boot();
    else {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = boot;
      s.onerror = () => done(false);
      document.head.appendChild(s);
    }
  });
}

async function start() {
  step(0.12);
  let cfg = null;
  let cfgStatus = 0;
  try {
    cfg = await loadConfig();
  } catch (e) {
    cfgStatus = Number(e && e.status) || 0;
    if (cfgStatus === 403) {
      // Turnstile 验证失效：清过缓存后再问一次会回 verified:false，走验证门
      try { cfg = await loadConfig(true); } catch { cfg = null; }
    }
  }
  step(0.24);

  // 全局 Turnstile：未验证先过验证门
  if (cfg && cfg.turnstile_enabled && !cfg.verified) {
    const ok = await turnstileGate(cfg.turnstile_site_key);
    if (ok) cfg = getConfig() || cfg;
    if (!cfg || !cfg.verified) {
      finish(dropCurtain);
      lockScreen({
        title: '人机验证没有通过',
        body: '请刷新页面重新完成验证；如果一直失败，可能是站点开启了只允许特定网络访问。',
        loginHref: '',
      });
      return;
    }
  }
  step(0.30);

  const settings = pickSettings(cfg && cfg.theme_options ? cfg.theme_options.niwatori : null);
  const siteName = String((cfg && cfg.site_title) || '').trim();
  const isPublic = !cfg || cfg.is_public !== false;
  const authed = !!(cfg && cfg.authorization);

  window.CP_OPTIONS = {
    showWeb: settings.showWeb,
    hotCpu: settings.hotCpu,
    hotMem: settings.hotMem,
    hotMax: settings.hotMax,
  };
  window.CP_THEME = {
    ...settings,
    sky: settings.sky === 'auto' ? autoSky() : settings.sky,
    siteName,
    publicPage: isPublic,
    authed,
    multiplayer: false,
    models: true,
    adminUrl: adminUrl(),
    version: (cfg && cfg.version) || '',
    hasMe: !!cfg,
    meStatus: cfgStatus,
  };

  // 站长后台入口（列表悬浮层 & 左上角工具栏的 🛠）& Powered by 版本提示
  for (const id of ['plist-admin', 'btn-admin']) {
    const a = $(id);
    if (!a) continue;
    a.setAttribute('href', adminUrl());
    if (cfg && cfg.version) a.title = `管理后台（CF-Server-Monitor ${cfg.version}）`;
  }
  if (cfg && cfg.version) {
    document.querySelectorAll('a.powered-by').forEach((a) => { a.title = `CF-Server-Monitor ${cfg.version}`; });
  }

  // 站点不公开且没登录：只给登录入口（CFSM 的私有站接口这时本来就回 401）
  if (!isPublic && !authed) {
    finish(dropCurtain);
    lockScreen({
      title: '需要登录',
      body: '这个站点只对已登录的访客开放，请先登录后查看服务器状态。',
      loginHref: adminUrl(),
    });
    return;
  }
  if (!cfg && cfgStatus === 401) {
    finish(dropCurtain);
    lockScreen({
      title: '需要登录',
      body: '这个站点只对已登录的访客开放，请先登录。',
      loginHref: adminUrl(),
    });
    return;
  }

  // 标题：Worker 已经把站名注入 <title>，这里只在拿到站名时保持一致
  if (siteName) document.title = siteName;

  // 主题模块（升级瞬间可能还没全部就位 / Worker 缓存旧 HTML）：动态 import 重试 3 次
  const V = '1.0.2';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function loadMod(path, tries = 3) {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        return await import(`${path}?v=${V}${i ? `&r=${i}` : ''}`);
      } catch (e) {
        last = e;
        if (i < tries - 1) await sleep(450 * (i + 1));
      }
    }
    throw last;
  }

  // 站长设置弹窗（只有登录态才显示齿轮；无 WebGL2 的列表降级模式同样要能开设置）
  const initSettingsPanel = async () => {
    try {
      const mod = await loadMod('./settings.js');
      mod?.initSettings?.(cfg, settings, pickSettings);
    } catch (e) {
      console.warn('[theme] 设置面板没有加载', e);
    }
  };

  // 3D 起不来（没有 WebGL2 / main.js 崩了）时的统一出口：先试列表降级，再退锁屏。
  const enterListOnly = (noGL, msg) => finish(async () => {
    dropCurtain();
    try {
      const mod = await loadMod('./list-only.js');
      if (typeof mod.bootListOnly === 'function') {
        await mod.bootListOnly(noGL ? 'WebGL2 不可用' : msg);
        await initSettingsPanel();
        return;
      }
    } catch (e2) {
      console.error('[theme] 列表降级没有启动，改用锁屏：', e2);
    }
    lockScreen({
      title: noGL ? '这台浏览器没有可用的 WebGL2' : '农场没有启动',
      body: noGL
        ? '主题的 3D 农场需要 WebGL2。请先开启浏览器的「使用图形加速功能」并重启，更新显卡驱动，或换用最新版 Chrome / Edge；远程桌面或虚拟机请在宿主机启用 GPU。地址栏打开 chrome://gpu（Edge 为 edge://gpu）可查看 WebGL 状态。'
        : `浏览器没能加载 3D 场景。${msg}`,
      loginHref: '',
    });
  });

  const webgl2 = (() => {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      if (!gl) return false;
      try { gl.getExtension('WEBGL_lose_context')?.loseContext?.(); } catch { /* 释放失败不影响判定 */ }
      return true;
    } catch { return false; }
  })();
  if (!webgl2) { enterListOnly(true, 'WebGL2 不可用'); return; }

  try {
    await loadMod('./main.js');
  } catch (e) {
    console.error(e);
    const msg = String((e && e.message) || e);
    const noGL = /webgl/i.test(msg);
    enterListOnly(noGL, msg);
    return;
  }

  try {
    await loadMod('./theme-shell.js');
  } catch (e) {
    console.warn('[theme] theme-shell 加载失败，农场继续运行', e);
    setTimeout(() => {
      try { window.__probeTheme?.hud?.banner?.('列表加载失败，刷新页面重试', 6000); } catch { /* 忽略 */ }
    }, 600);
  }

  // 站长设置弹窗（只有登录态才显示齿轮）
  await initSettingsPanel();
}

if (typeof document !== 'undefined') start();
