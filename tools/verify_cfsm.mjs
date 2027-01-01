// CFSM 版端到端验收：本地起「最小 CFSM Worker」桩（scripts/mock-cfsm.mjs），
// 伺服 dist/（index.html + assets/），再用无头 Chrome 逐项断言
// 数据层 / WS 实时 / 路由 / 设置 / 鉴权 / Turnstile / 可见性 / 手机视口。
//
// 用法：node tools/verify_cfsm.mjs [port=5402]     （需要本机有 Chrome，且无头模式支持 WebGL2）
// 环境变量：CFSM_SHOT_DIR 截图目录 / CFSM_FLAGS_DIR 国旗 SVG 目录 / CFSM_DPR 像素比 /
//           VERIFY_WATCHDOG_MS 看门狗（默认 420000）/ CHROME_PATH 指定浏览器
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startMockServer, ID_A, ID_B, ID_C } from '../scripts/mock-cfsm.mjs';

const PORT = Number(process.argv[2] || 5402);
const CDP_PORT = PORT + 4100;
const SHOT_DIR = process.env.CFSM_SHOT_DIR || '';
const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const PROFILE_DIR = join(tmpdir(), `cfsm-niwatori-verify-${CDP_PORT}-${Date.now()}`);

/** 杀 Chrome 并等进程真正退出：Windows 上不等待就删 user-data-dir 会 EBUSY 留下整份 65MB 目录。 */
function stopChrome(chrome, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => {
      try { if (chrome.exitCode === null) chrome.kill('SIGKILL'); } catch { /* noop */ }
      setTimeout(finish, 200);
    }, timeoutMs);
    if (!chrome || chrome.exitCode !== null || chrome.signalCode) return finish();
    chrome.once('exit', finish);
    try { chrome.kill(); } catch { finish(); }
  });
}

/** 删掉本次运行的临时 Chrome 配置目录（先重试，实在删不掉也只是留个临时目录，不让验收失败）。 */
function removeProfileDir() {
  // Chrome 主进程退出后，子进程（GPU/网络）可能还短暂占着文件；Windows 上多等一会儿再重试
  for (let k = 0; k < 3; k++) {
    try {
      rmSync(PROFILE_DIR, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
      return;
    } catch { /* 再试一轮 */ }
  }
}

/** 失败路径（startBrowser 内部）共用：先等 Chrome 退出，再删临时目录。 */
async function abortBrowser(chrome) {
  await stopChrome(chrome);
  removeProfileDir();
}

const ALLOWED_API = new Set(['/api/config', '/api/servers', '/api/server', '/api/history/all', '/api/theme_options']);

const results = [];
function assert(name, cond, detail = '') {
  results.push({ name, ok: Boolean(cond), detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function findChrome() {
  return [
    process.env.CHROME_PATH || '',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find((p) => p && existsSync(p)) || 'chrome';
}

async function startBrowser() {
  mkdirSync(PROFILE_DIR, { recursive: true });
  const chrome = spawn(findChrome(), [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    '--remote-allow-origins=*',
    '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars',
    '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--no-proxy-server',
    `--user-data-dir=${PROFILE_DIR}`,
    '--no-sandbox',
    'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    } catch { /* 等 Chrome 起来 */ }
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) { await abortBrowser(chrome); throw new Error('Chrome 调试端口没起来'); }

  const ws = new WebSocket(wsUrl);
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('CDP WebSocket 连接失败')); }, { once: true });
    });
  } catch (e) {
    try { ws.close(); } catch { /* noop */ }
    await abortBrowser(chrome);
    throw e;
  }
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  ws.addEventListener('close', () => {
    for (const res of pending.values()) res({ error: { message: 'CDP closed' } });
    pending.clear();
  });
  const send = (method, params = {}) => new Promise((res) => {
    const i = ++id;
    let done = false;
    const finish = (m) => { if (done) return; done = true; pending.delete(i); res(m); };
    pending.set(i, finish);
    setTimeout(() => finish({ error: { message: `CDP timeout: ${method}` } }), 12000);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evalJS = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.error) return { __error: r.error.message };
    if (r.result?.exceptionDetails) {
      return { __error: `${r.result.exceptionDetails.text} ${r.result.exceptionDetails.exception?.description || ''}` };
    }
    return r.result?.result?.value;
  };
  const waitFor = async (expr, timeoutMs = 12000, every = 150) => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const v = await evalJS(expr);
      if (v && !v.__error) return v;
      if (Date.now() > until) return null;
      await sleep(every);
    }
  };
  const pressKey = async (code, key, vk, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    }
  };
  const kill = async () => {
    try { ws.close(); } catch { /* noop */ }
    await stopChrome(chrome);
  };
  return { chrome, send, evalJS, waitFor, pressKey, kill };
}

async function shot(b, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  const r = await b.send('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) writeFileSync(join(SHOT_DIR, name), Buffer.from(r.result.data, 'base64'));
}

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('缺少 dist/index.html');
  const mock = startMockServer({ port: PORT, dist: DIST });
  await mock.listen(PORT);
  const { log, state, sockets } = mock;
  const base = `http://127.0.0.1:${PORT}`;
  const countPath = (p) => log.requests.filter((r) => r.pathname === p).length;
  const countWS = (sub) => log.wsConnections.filter((w) => w.subscribe === sub).length;
  const lastReq = (p) => [...log.requests].reverse().find((r) => r.pathname === p);

  let b = null;
  let lastStage = '启动';
  const WATCHDOG_MS = Number(process.env.VERIFY_WATCHDOG_MS || 420000);
  const watchdog = setTimeout(async () => {
    console.error(`\n⏱ 验收超过 ${Math.round(WATCHDOG_MS / 1000)}s（最后阶段：${lastStage}），中止`);
    try { await b?.kill?.(); } catch { /* noop */ }
    try { await mock.close(); } catch { /* noop */ }
    removeProfileDir();
    process.exit(2);
  }, WATCHDOG_MS);
  watchdog.unref?.();

  const summary = () => {
    const fail = results.filter((r) => !r.ok).length;
    const pass = results.length - fail;
    console.log(`\n${pass} PASS / ${fail} FAIL（共 ${results.length} 条）`);
    return fail;
  };

  try {
    b = await startBrowser();
    await b.send('Runtime.enable');
    await b.send('Page.enable');
    await b.send('Network.enable');

    // 页面 console.error / 未捕获异常收集：每次导航前注入一个新的 hook，旧 hook 先移除
    const errorHook = `window.__verifyErrors = [];
      addEventListener('error', (e) => { try { window.__verifyErrors.push(String(e.message || e.error || e)); } catch {} });
      addEventListener('unhandledrejection', (e) => { try { window.__verifyErrors.push('unhandledrejection: ' + String(e.reason)); } catch {} });
      (function(){ const ce = console.error; console.error = function(...a){ try { window.__verifyErrors.push(a.map(String).join(' ')); } catch {} return ce.apply(this, a); }; })();`;
    let pageScriptId = null;
    const clearScripts = async () => {
      if (!pageScriptId) return;
      await b.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: pageScriptId }).catch(() => {});
      pageScriptId = null;
    };

    const gotoFresh = async (url, { cookie = false, mobile = null, headScript = '' } = {}) => {
      // 先清当前页的 sessionStorage（Turnstile 403 重载守卫会留在里面）再离页
      await b.evalJS(`try { sessionStorage.clear(); } catch (e) {}`).catch(() => {});
      await b.send('Page.navigate', { url: 'about:blank' });
      await sleep(150);
      await b.send('Network.clearBrowserCookies');
      await b.send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'local_storage,session_storage' });
      if (cookie) await b.send('Network.setCookie', { name: 'cfsm_auth', value: 'ok', url: `${base}/` });
      await clearScripts();
      const src = [errorHook, headScript].filter(Boolean).join('\n');
      const r = await b.send('Page.addScriptToEvaluateOnNewDocument', { source: src });
      if (r.result?.identifier) pageScriptId = r.result.identifier;
      if (mobile) {
        await b.send('Emulation.setDeviceMetricsOverride', { width: mobile.w, height: mobile.h, deviceScaleFactor: mobile.dpr || 2, mobile: true });
        await b.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      } else {
        await b.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: Number(process.env.CFSM_DPR || 1), mobile: false });
        await b.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      }
      mock.resetLog();
      await b.send('Page.navigate', { url });
      await sleep(200);
    };
    const waitFarm = async (timeoutMs = 35000) => {
      const ok = await b.waitFor(
        `!!(document.body && ((window.__probeTheme && window.__probeTheme.farm && window.__probeTheme.farm.nodes.length >= 3)` +
        ` || document.body.classList.contains('no-3d')))`, timeoutMs, 200);
      if (await b.evalJS(`!!document.querySelector && document.body && document.body.classList.contains('no-3d')`)) {
        throw new Error('无头浏览器没有可用的 WebGL2：verify 需要 WebGL2（请在带 GPU / WebGL2 的本机 Chrome 运行）');
      }
      return ok;
    };
    const waitReady = () => b.waitFor(`document.body.classList.contains('ready') && !document.getElementById('boot')`, 20000, 200);
    const pageErrors = async () => (await b.evalJS(`window.__verifyErrors || []`)) || [];

    /* ============================================================ ① 匿名公开站 */
    lastStage = '① 匿名公开站'; console.log('▶ ' + lastStage);
    await gotoFresh(`${base}/#/`);
    assert('① 页面启动并拿到 3 台节点（3D 农场）', Boolean(await waitFarm(35000)));
    await waitReady();
    await sleep(400);
    // 加载页（#boot 像素幕布）期间右下角不显示署名，进入游戏（body.ready）后才出现
    const footVis = await b.evalJS(`(() => { const f = document.getElementById('theme-footer'); document.body.classList.remove('ready'); const loading = getComputedStyle(f).visibility; document.body.classList.add('ready'); const shown = getComputedStyle(f).visibility; return { loading, shown }; })()`);
    assert('① 加载中隐藏右下角页脚，进入游戏（body.ready）后才显示', footVis.loading === 'hidden' && footVis.shown === 'visible', JSON.stringify(footVis));
    // 太阳光晕 / 季节粒子等软贴图改为 DataTexture（Safari 画布防指纹加噪会在 canvas 贴图上产生彩色斑点）
    const texProbe = await b.evalJS(`(() => { const out = { sun: false, weather: false }; window.__probeTheme.scene.traverse((o) => { const m = o.material; if (!m || !m.map) return; if (o.isSprite && o.renderOrder === -1 && m.map.isDataTexture) out.sun = true; if (o.isPoints && m.map.isDataTexture) out.weather = true; }); return out; })()`);
    assert('① 太阳光晕与季节粒子贴图改用 DataTexture（避开 Safari 画布加噪彩斑）', texProbe.sun && texProbe.weather, JSON.stringify(texProbe));
    // 视角防跳：右键拖拽正常位移照常转；跨窗大跳被丢弃；松开右键后移动不再转
    const yawExpr = `(() => { const p = window.__probeTheme.player.pos, c = window.__probeTheme.camera.position; return Math.atan2(-(c.x - p.x), -(c.z - p.z)); })()`;
    const yaw0 = await b.evalJS(yawExpr);
    await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 700, y: 450, button: 'right', buttons: 2, clickCount: 1 });
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 760, y: 450, button: 'none', buttons: 2 });
    await sleep(140);
    const yaw1 = await b.evalJS(yawExpr);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1400, y: 450, button: 'none', buttons: 2 });
    await sleep(140);
    const yaw2 = await b.evalJS(yawExpr);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1400, y: 450, button: 'right', buttons: 0, clickCount: 1 });
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 450, button: 'none', buttons: 0 });
    await sleep(140);
    const yaw3 = await b.evalJS(yawExpr);
    const wrapA = (x) => Math.atan2(Math.sin(x), Math.cos(x));
    const dYaw = [wrapA(yaw1 - yaw0), wrapA(yaw2 - yaw1), wrapA(yaw3 - yaw2)].map((v) => +v.toFixed(3));
    assert('① 右键拖拽正常转视角，单个异常大位移不会把镜头甩走，松开右键后不再转', Math.abs(dYaw[0] + 0.3) < 0.16 && Math.abs(dYaw[1]) < 0.05 && Math.abs(dYaw[2]) < 0.03, JSON.stringify(dYaw));
    assert('① /api/config 只请求 1 次', countPath('/api/config') === 1, `实际 ${countPath('/api/config')}`);
    assert('① /api/servers 只请求 1 次', countPath('/api/servers') === 1, `实际 ${countPath('/api/servers')}`);
    assert('① 首页没有 /api/server、/api/history/all', countPath('/api/server') === 0 && countPath('/api/history/all') === 0);
    const badApi = log.requests.filter((r) => r.pathname.startsWith('/api/') && !ALLOWED_API.has(r.pathname));
    assert('① 所有 /api 请求都在白名单里', badApi.length === 0, JSON.stringify([...new Set(badApi.map((r) => r.pathname))]));
    assert('① WS 只建连一次且 subscribe=all', log.wsConnections.length === 1 && countWS('all') === 1, JSON.stringify(log.wsConnections));
    const subMsg = log.wsClientMessages.find((m) => m.msg?.type === 'subscribe');
    assert('① 建连后发 subscribe 且 ids 含全部服务器', Boolean(subMsg) && subMsg.msg.scope === 'all' && [ID_A, ID_B, ID_C].every((x) => subMsg.msg.ids?.includes(x)), JSON.stringify(subMsg?.msg));

    const farmState = await b.evalJS(`(() => {
      const f = window.__probeTheme?.farm; if (!f) return null;
      return { nodes: f.nodes.length, online: f.onlineCount, tasks: f.tasks.size, probeKeys: Object.keys(f.probes), dp: f.nodes.map(n=>n.country), day: f.nodes.map(n=>n.day_rx), month: f.nodes.map(n=>n.month_rx) };
    })()`);
    assert('① 节点 3 台 / 在线 2 台', farmState && farmState.nodes === 3 && farmState.online === 2, JSON.stringify(farmState));
    assert('① 8 条探测线路里，有窗口数据的 5 条成为网站鸡任务', farmState && farmState.tasks === 5 && farmState.probeKeys.length === 8, `tasks=${farmState?.tasks} probeKeys=${farmState?.probeKeys?.length}`);
    assert('① 国家码 / 今日流量空 / 本月流量有值', farmState && farmState.dp.includes('JP') && farmState.day.every((v) => v === null) && farmState.month.some((v) => v > 0));

    const hud = await b.evalJS(`({ online: document.getElementById('online')?.textContent, total: document.getElementById('online-total')?.textContent, web: document.getElementById('web-online')?.textContent, webTotal: document.getElementById('web-total')?.textContent, footer: document.getElementById('theme-footer')?.innerText || '', footerTitle: document.querySelector('#theme-footer a.powered-by')?.title || '', adminHref: document.getElementById('plist-admin')?.getAttribute('href') || '', topAdminHref: document.getElementById('btn-admin')?.getAttribute('href') || '', topAdminTitle: document.getElementById('btn-admin')?.title || '' })`);
    assert('① HUD 探针鸡 2 / 3', hud.online === '2' && hud.total === '3', JSON.stringify(hud));
    assert('① 页脚 Powered by CF-Server-Monitor 且带版本 title', /Powered by CF-Server-Monitor/.test(hud.footer) && /2\.8\.8/.test(hud.footerTitle), JSON.stringify(hud));
    assert('① 后台链接指向 /admin#/admin（列表 + 左上角 🛠 入口）', /\/admin#\/admin$/.test(hud.adminHref) && hud.topAdminHref && /\/admin#\/admin$/.test(hud.topAdminHref), JSON.stringify({ list: hud.adminHref, top: hud.topAdminHref }));

    // 用真实 Tab 键打开列表：焦点应落在面板容器（.sheet），不自动选中关闭按钮「×」
    await b.pressKey('Tab', 'Tab', 9);
    await b.waitFor(`window.__probeTheme.hud.probesOpen && document.querySelectorAll('.pcard').length >= 3`, 5000);
    await sleep(200);
    const focusAfterTab = await b.evalJS(`({ sheet: !!document.activeElement?.classList?.contains('sheet'), close: document.activeElement?.id === 'plist-close', active: document.activeElement?.className || document.activeElement?.id || '' })`);
    assert('① Tab 打开列表：焦点落在面板容器，不自动选中 × 关闭按钮', focusAfterTab.sheet && !focusAfterTab.close, JSON.stringify(focusAfterTab));
    const credits = await b.evalJS(`(() => { const pick=(sel)=>{const a=document.querySelector(sel); return a ? { t: a.textContent, h: a.getAttribute('href') } : null;}; return { footer: pick('#theme-footer a:not(.powered-by)'), credit: pick('#theme-credit a:not(.powered-by)') }; })()`);
    assert('① 右下角页脚与探针悬浮层署名都是整体链接「Niwatori / CFSM」并指向主题仓库', [credits.footer, credits.credit].every((x) => x && x.t === 'Niwatori / CFSM' && x.h === 'https://github.com/akanotanin/cfsm-theme-niwatori'), JSON.stringify(credits));
    const cards = await b.evalJS(`[...document.querySelectorAll('.pcard')].map(c => ({ text: c.innerText, id: c.dataset.id, flag: c.querySelector('img.fl')?.getAttribute('src') || '' }))`);
    assert('① 列表卡片 3 张，离线节点沉底', cards.length === 3 && /法兰克福三/.test(cards[2].text), JSON.stringify(cards.map((c) => c.text.slice(0, 24))));
    assert('① 卡片含 CPU 23% 与 本月流量', /23%/.test(cards[0].text) && /本月/.test(cards[0].text) && !/今日/.test(cards[0].text), cards[0].text.replace(/\n/g, ' | '));
    assert('① 国旗走 /flags/<小写>.svg', cards.some((c) => /\/flags\/jp\.svg$/.test(c.flag)), JSON.stringify(cards.map((c) => c.flag)));
    const flagsLoaded = Boolean(await b.waitFor(`(() => { const a = [...document.querySelectorAll('.pcard img.fl')]; return a.length > 0 && a.every(i => i.complete && i.naturalWidth > 0); })()`, 5000));
    assert('① 国旗图片加载成功（SVG 可用）', flagsLoaded, String(flagsLoaded));
    const badReq = log.requests.filter((r) => !(r.pathname === '/' || r.pathname.startsWith('/api/') || r.pathname.startsWith('/assets/') || r.pathname.startsWith('/flags/') || r.pathname.startsWith('/admin')));
    assert('① 没有白名单外请求', badReq.length === 0, JSON.stringify(badReq.map((r) => r.pathname).slice(0, 6)));
    await shot(b, 'cfsm-home-list.png');

    // 网站鸡详情：只用 2 小时窗口画图，不发任何历史 / 单台请求
    const restCount = (fn) => log.requests.filter(fn).length;
    const isRestApi = (r) => ['/api/history/all', '/api/server', '/api/servers', '/api/config'].includes(r.pathname);
    const reqBeforeTask = restCount(isRestApi);
    await b.evalJS(`window.__probeTheme.hud.showDetail({ kind: 'web', taskId: 1 }); true`);
    const taskOpen = await b.waitFor(`document.querySelector('#legend .chip')`, 5000);
    await sleep(200);
    const taskInfo = await b.evalJS(`({ title: document.getElementById('plist-title')?.textContent || '', legend: [...document.querySelectorAll('#legend .chip')].map(x=>x.textContent.trim()), facts: document.getElementById('plist-detail')?.innerText || '', canvas: !!document.querySelector('#c1') })`);
    const reqAfterTask = restCount(isRestApi);
    assert('① 网站鸡详情能打开且为窗口序列（无「探测间隔」空字段）', Boolean(taskOpen) && taskInfo.canvas && taskInfo.legend.length >= 1 && !/探测间隔/.test(taskInfo.facts), JSON.stringify({ open: Boolean(taskOpen), title: taskInfo.title, legend: taskInfo.legend, canv: taskInfo.canvas, facts: taskInfo.facts.slice(0, 80) }));
    assert('① 网站鸡详情不额外发历史/单台请求（窗口零请求）', reqAfterTask === reqBeforeTask, `rest=${reqBeforeTask}->${reqAfterTask}`);
    // 返回列表
    await b.evalJS(`document.getElementById('plist-back')?.click(); true`);
    await b.waitFor(`window.__probeTheme.hud.view === 'list' && !document.getElementById('plist').classList.contains('hidden')`, 4000);

    // 列表 → 详情（点卡片）→ 返回列表（Esc / ←）：面板应回到列表而不是整个关掉
    const srv0 = countPath('/api/server');
    const hist0 = countPath('/api/history/all');
    await b.evalJS(`document.querySelector('.pcard')?.click(); true`);
    const detailFromList = await b.waitFor(`window.__probeTheme.hud.view === 'detail' && document.querySelector('.pgrid') && document.querySelector('#dcharts .cpanel')`, 10000);
    assert('① 列表点卡片进详情（渲染 + 单台 WS）', Boolean(detailFromList) && countPath('/api/server') === srv0 + 1 && countPath('/api/history/all') === hist0 + 1, `server=${countPath('/api/server')} history=${countPath('/api/history/all')}`);
    assert('① 详情 hash 为 #/server/<uuid> 且标题带节点名', await b.evalJS(`location.hash === '#/server/${ID_A}' && document.title.includes('东京一')`), await b.evalJS(`location.hash + ' | ' + document.title`));
    await b.evalJS(`document.getElementById('plist-back')?.click(); true`);
    await sleep(700);
    const backInfo = await b.evalJS(`({ view: window.__probeTheme.hud.view, open: window.__probeTheme.hud.probesOpen, hidden: document.getElementById('plist')?.classList.contains('hidden'), hash: location.hash, isDetail: document.getElementById('plist')?.classList.contains('is-detail') })`);
    assert('① 详情按 ← 返回列表（面板保持打开，不直接回农场）', backInfo.view === 'list' && backInfo.open && !backInfo.hidden && backInfo.hash === '#/' && !backInfo.isDetail, JSON.stringify(backInfo));
    // 再点一次卡片进详情，然后按浏览器「后退」：也应回到列表而不是关掉面板
    await b.evalJS(`document.querySelectorAll('.pcard')[0]?.click(); true`);
    await b.waitFor(`window.__probeTheme.hud.view === 'detail' && document.querySelector('.pgrid')`, 10000);
    await b.evalJS(`history.back(); true`);
    await sleep(800);
    const backBrowser = await b.evalJS(`({ view: window.__probeTheme.hud.view, open: window.__probeTheme.hud.probesOpen, hidden: document.getElementById('plist')?.classList.contains('hidden'), hash: location.hash })`);
    assert('① 浏览器后退回 #/ 仍保留列表（与 ← / Esc 一致）', backBrowser.view === 'list' && backBrowser.open && !backBrowser.hidden && backBrowser.hash === '#/', JSON.stringify(backBrowser));
    // 详情态点 × 关面板：hash 回 #/、面板关闭、单台订阅切回 all
    await b.evalJS(`document.querySelectorAll('.pcard')[0]?.click(); true`);
    await b.waitFor(`window.__probeTheme.hud.view === 'detail' && window.__probeTheme.farm._liveDetail`, 10000);
    await b.evalJS(`document.getElementById('plist-close')?.click(); true`);
    await b.waitFor(`!window.__probeTheme.hud.probesOpen && !window.__probeTheme.farm._liveDetail && window.__probeTheme.farm._liveAll`, 5000);
    const afterCloseX = await b.evalJS(`({ hash: location.hash, open: window.__probeTheme.hud.probesOpen, all: !!window.__probeTheme.farm._liveAll })`);
    assert('① 详情态点 ×：hash 回 #/、面板关闭、单台订阅切回 all', afterCloseX.hash === '#/' && !afterCloseX.open && afterCloseX.all, JSON.stringify(afterCloseX));
    await b.waitFor(`document.body.classList.contains('ready') && !document.getElementById('boot')`, 5000, 200);
    await sleep(1000);
    await shot(b, 'cfsm-home-farm.png');

    /* ============================================================ ② WS 增量 + 重连 */
    lastStage = '② WS 增量与重连'; console.log('▶ ' + lastStage);
    const serverReqAt2 = countPath('/api/server');
    const rec = state.servers[0];
    rec.cpu = 71.9; rec.net_in_speed = 1048576; rec.last_updated = Date.now();
    mock.broadcastBatch([{ serverId: ID_A, samples: [{ ts: Date.now(), data: { cpu: 71.9, net_in_speed: 1048576, net_out_speed: 131072, ping_ct: 99, loss_ct: 0 } }] }]);
    const merged = await b.waitFor(`window.__probeTheme?.farm.nodes.find(n=>n.name==='东京一')?.metrics?.cpu >= 71.8`, 5000);
    assert('② batchUpdate 增量合并进数据层（CPU 71.9）', merged);
    await sleep(1300);
    assert('② WS 正常时不产生额外 REST', countPath('/api/servers') === 1 && countPath('/api/config') === 1 && countPath('/api/server') === serverReqAt2, `servers=${countPath('/api/servers')} config=${countPath('/api/config')} serverDelta=${countPath('/api/server') - serverReqAt2}`);

    const wsAllBefore = countWS('all');
    const msgBefore = log.wsClientMessages.length;
    for (const c of [...sockets]) {
      if (!c.closed && c.subscribe === 'all') { c.closed = true; try { c.socket.destroy(); } catch { /* noop */ } }
    }
    let reconnected = false;
    const dl = Date.now() + 6000;
    while (Date.now() < dl) {
      if (countWS('all') > wsAllBefore) { reconnected = true; break; }
      await sleep(120);
    }
    assert('② WS 断开后自动重连', reconnected, `conns=${log.wsConnections.length}`);
    await sleep(400);
    const resub = log.wsClientMessages.slice(msgBefore).find((m) => m.msg?.type === 'subscribe');
    assert('② 重连后重发 subscribe 且 ids 齐全', Boolean(resub) && [ID_A, ID_B, ID_C].every((x) => resub.msg.ids?.includes(x)), JSON.stringify(resub?.msg));
    assert('② 重连不补 REST', countPath('/api/servers') === 1 && countPath('/api/config') === 1);

    /* ============================================================ ③ 详情：范围切换 / A→B / 回农场 */
    lastStage = '③ 详情与单台订阅'; console.log('▶ ' + lastStage);
    const srvBefore = countPath('/api/server');
    const histBefore = countPath('/api/history/all');
    const wsAllBeforeDetail = countWS('all');
    await b.evalJS(`location.hash = '#/server/${ID_A}'; true`);
    const detailReady = await b.waitFor(`document.getElementById('plist')?.classList.contains('is-detail') && document.querySelector('.pgrid') && document.querySelector('#dcharts .cpanel')`, 12000);
    assert('③ 详情渲染出来（信息格 + 图表）', Boolean(detailReady));
    await sleep(400);
    assert('③ 进入详情不重复查单台（60s 内已拿过）', countPath('/api/server') === srvBefore, `before=${srvBefore} now=${countPath('/api/server')}`);
    assert('③ 详情请求 /api/history/all 一次（默认 24h）', countPath('/api/history/all') === histBefore + 1 && /hours=24/.test(lastReq('/api/history/all')?.search || ''), lastReq('/api/history/all')?.search);
    assert('③ 详情切到单台 WS subscribe=uuid', countWS(ID_A) >= 1);
    const detailInfo = await b.evalJS(`({ title: document.title, grid: document.querySelector('.pgrid')?.innerText || '', canvases: document.querySelectorAll('#dcharts canvas').length, tabs: [...document.querySelectorAll('#dtabs .tab')].map(x=>x.textContent) })`);
    assert('③ 标题带节点名、信息格有本月流量与在线时间', /东京一/.test(detailInfo.title) && /本月流量/.test(detailInfo.grid) && /在线时间/.test(detailInfo.grid), JSON.stringify(detailInfo).slice(0, 160));
    assert('③ 资源页 6 张图 + 两个页签', detailInfo.canvases === 6 && detailInfo.tabs.join('/') === '资源/网络延迟', `canvases=${detailInfo.canvases} tabs=${detailInfo.tabs}`);
    await shot(b, 'cfsm-detail-res.png');
    // 详情信息格随单台 WS 实时刷新（不是停在打开瞬间）
    mock.broadcastBatch([{ serverId: ID_A, samples: [{ ts: Date.now(), data: { cpu: 88.8, tcp_conn: 777, udp_conn: 888, processes: 999, load_avg: '9.99 8.88 7.77' } }] }]);
    const liveGrid = await b.waitFor(`(() => { const g = document.querySelector('.pgrid'); if (!g) return false; const t = g.innerText; return t.includes('9.99') && t.includes('777 / 888') && t.includes('999 进程'); })()`, 5000);
    assert('③ 详情信息格随单台 WS 实时刷新（负载 / 连接 / 进程）', Boolean(liveGrid), String(await b.evalJS(`document.querySelector('.pgrid')?.innerText?.slice(0, 140)`)));
    // 切时间范围：只多一次 /api/history/all，不再打 /api/server
    const srvBeforeRange = countPath('/api/server');
    const histBeforeRange = countPath('/api/history/all');
    await b.evalJS(`document.querySelector('#ranges .rng[data-i="1"]')?.click(); true`);
    const rangeOk = await b.waitFor(`document.querySelectorAll('#ranges .rng').length >= 2 && (window.__probeTheme.farm.detailCache.size >= 2)`, 8000);
    await sleep(300);
    assert('③ 切到 6 小时：多一次 history(6h)，不再请求 /api/server', Boolean(rangeOk) && countPath('/api/history/all') === histBeforeRange + 1 && /hours=6/.test(lastReq('/api/history/all')?.search || '') && countPath('/api/server') === srvBeforeRange, `history=${countPath('/api/history/all')} server=${countPath('/api/server')} ${lastReq('/api/history/all')?.search}`);
    // 延迟页签
    await b.evalJS(`document.querySelector('#dtabs .tab[data-tab="lat"]')?.click(); true`);
    await b.waitFor(`document.querySelector('#legend .chip')`, 8000);
    const lat = await b.evalJS(`({ chips: [...document.querySelectorAll('#legend .chip')].map(x=>x.textContent.trim()), canvas: !!document.querySelector('#ch-lat') })`);
    assert('③ 延迟页签图例 5 条线路（含自定义 node_1）', lat.canvas && lat.chips.length === 5 && lat.chips.some((x) => /Node 1/.test(x)), JSON.stringify(lat.chips));
    await shot(b, 'cfsm-detail.png');

    // 详情 A → 详情 B（改 hash）：单台 WS 必须换成 B 的订阅
    const wsBeforeB = countWS(ID_B);
    await b.evalJS(`location.hash = '#/server/${ID_B}'; true`);
    const bReady = await b.waitFor(`document.title.includes('大阪二') && window.__probeTheme.farm._liveDetailKey === '${ID_B}'`, 10000);
    await b.waitFor(`document.querySelector('#plist')?.classList.contains('is-detail') && document.getElementById('plist-title')?.textContent.includes('大阪二')`, 8000);
    const activeA = [...sockets].filter((c) => !c.closed && c.subscribe === ID_A).length;
    assert('③ #/server/A → #/server/B：单台 WS 换成 B、旧 A 连接关闭', Boolean(bReady) && countWS(ID_B) > wsBeforeB && activeA === 0 && (lastReq('/api/server')?.search || '').includes(ID_B), `wsB=${countWS(ID_B)} activeA=${activeA} server=${countPath('/api/server')} ${lastReq('/api/server')?.search}`);

    // 回农场：恢复 all 订阅，不重拉 /api/servers
    const srvCountBeforeBack = countPath('/api/servers');
    await b.evalJS(`location.hash = '#/'; true`);
    await b.waitFor(`window.__probeTheme?.farm._liveAll && !window.__probeTheme?.farm._liveDetail`, 6000);
    await sleep(300);
    assert('③ 回农场恢复 all 订阅且不重拉 /api/servers', countWS('all') > wsAllBeforeDetail && countPath('/api/servers') === srvCountBeforeBack, `servers=${countPath('/api/servers')} wsAll=${countWS('all')}`);

    // 失效详情链接（首页已加载）：只请求一次 /api/server、回落列表、不残留错误条
    const badId = '00000000-0000-4000-8000-000000000000';
    await b.evalJS(`location.hash = '#/server/${badId}'; true`);
    const fallbackOk = await b.waitFor(`location.hash === '#/' && window.__probeTheme.hud.probesOpen && document.querySelectorAll('.pcard').length >= 3`, 8000);
    await sleep(300);
    const badReqs = log.requests.filter((r) => r.pathname === '/api/server' && r.search.includes(badId)).length;
    const errClear = await b.evalJS(`(!document.getElementById('errbar') || document.getElementById('errbar').classList.contains('hidden')) && !window.__probeTheme.farm.error && window.__probeTheme.hud.view === 'list'`);
    assert('③ 失效详情链接：仅 1 次 /api/server、回落列表、无残留错误条', Boolean(fallbackOk) && badReqs === 1 && errClear, `reqs=${badReqs} err=${await b.evalJS('window.__probeTheme.farm.error')} view=${await b.evalJS('window.__probeTheme.hud.view')}`);

    /* ============================================================ ④ 深链直开详情 */
    lastStage = '④ 深链直开详情'; console.log('▶ ' + lastStage);
    await gotoFresh(`${base}/#/server/${ID_A}`);
    const deepOk = await b.waitFor(`document.getElementById('plist')?.classList.contains('is-detail') && document.querySelector('.pgrid') && document.querySelector('#dcharts .cpanel')`, 30000);
    assert('④ 深链直开详情渲染出来', Boolean(deepOk));
    await sleep(500);
    assert('④ 深链不请求 /api/servers', countPath('/api/servers') === 0, `servers=${countPath('/api/servers')}`);
    assert('④ 深链 /api/server?id= 一次', countPath('/api/server') === 1, `server=${countPath('/api/server')}`);
    assert('④ 深链 /api/history/all 一次', countPath('/api/history/all') === 1, `history=${countPath('/api/history/all')}`);
    assert('④ 深链 WS 只订阅单台', log.wsConnections.length === 1 && log.wsConnections[0].subscribe === ID_A, JSON.stringify(log.wsConnections));
    assert('④ 深链只加载 1 台节点', (await b.evalJS(`window.__probeTheme?.farm.nodes.length`)) === 1);

    /* ============================================================ ⑤ 站长设置弹窗 */
    lastStage = '⑤ 设置弹窗'; console.log('▶ ' + lastStage);
    state.siteConfig.authorization = true;
    state.siteConfig.theme_options = { otherTheme: { color_preset: 'blue' }, niwatori: { geese: 2 } };
    state.siteConfig.is_public = true;
    await gotoFresh(`${base}/#/`, { cookie: true });
    await waitFarm(35000);
    await waitReady();
    assert('⑤ 登录态显示设置齿轮', Boolean(await b.waitFor(`document.getElementById('btn-settings')`, 4000)));
    await b.evalJS(`document.getElementById('btn-settings')?.click(); true`);
    await b.waitFor(`document.querySelector('.nw-set')`, 3000);
    const dlg = await b.evalJS(`(() => { const o=document.querySelector('.nw-set'); if(!o) return null; return { rows: o.querySelectorAll('.nw-row').length, groups: [...o.querySelectorAll('.nw-group')].map(x=>x.textContent), footerBtns: [...o.querySelectorAll('footer button')].map(b=>b.textContent) } })()`);
    assert('⑤ 弹窗 10 个设置项 + 2 组 + 底部 3 个按钮', dlg && dlg.rows === 10 && dlg.groups.join('/') === '玩法/画面与声音' && dlg.footerBtns.length === 3 && dlg.footerBtns.includes('恢复默认') && dlg.footerBtns.includes('取消') && dlg.footerBtns.includes('保存并刷新'), JSON.stringify(dlg));
    const dlgInView = await b.evalJS(`(() => { const f=document.querySelector('.nw-set footer'); if(!f) return null; const r=f.getBoundingClientRect(); const b=[...f.querySelectorAll('button')].map(x=>{const q=x.getBoundingClientRect(); return q.bottom<=innerHeight && q.top>=0}); return { ok: b.every(Boolean), bottom: Math.round(r.bottom), ih: innerHeight } })()`);
    assert('⑤ 底部按钮完整可见（不用滚动）', dlgInView && dlgInView.ok, JSON.stringify(dlgInView));
    await shot(b, 'cfsm-settings.png');

    // 5w. 在设置弹窗上滚动滚轮：不缩放 3D 相机，设置内容照常滚
    const wheelProbe = await b.evalJS(`(() => { const set=document.querySelector('.nw-set'); const form=document.querySelector('.nw-form'); const r=set.getBoundingClientRect(); const cam=window.__probeTheme.camera.position; return { cx: Math.round(r.left+r.width/2), cy: Math.round(r.top+r.height/2), cam: [cam.x,cam.y,cam.z].map(n=>+n.toFixed(4)), formTop: form.scrollTop, canScroll: form.scrollHeight > form.clientHeight }; })()`);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheelProbe.cx, y: wheelProbe.cy, deltaX: 0, deltaY: 260 });
    await sleep(250);
    const wheelAfter = await b.evalJS(`(() => { const cam=window.__probeTheme.camera.position; const form=document.querySelector('.nw-form'); return { cam: [cam.x,cam.y,cam.z].map(n=>+n.toFixed(4)), formTop: form.scrollTop }; })()`);
    assert('⑤ 在设置弹窗上滚轮不缩放 3D 相机（设置内容照常滚）', JSON.stringify(wheelProbe.cam) === JSON.stringify(wheelAfter.cam) && (!wheelProbe.canScroll || wheelAfter.formTop > wheelProbe.formTop), JSON.stringify({ before: wheelProbe, after: wheelAfter }));

    // 5a. 数字校验：清空 CPU 阈值 → 保存被拦截、不发 POST
    const postsBefore = log.requests.filter((r) => r.pathname === '/api/theme_options').length;
    await b.evalJS(`(() => { const f=document.querySelector('.nw-form'); f.elements.hotCpu.value=''; document.querySelector('.nw-save').click(); return true })()`);
    await sleep(250);
    const invalid = await b.evalJS(`({ msg: document.querySelector('.nw-msg')?.textContent || '', invalid: document.querySelector('#nw-hotCpu')?.getAttribute('aria-invalid'), focus: document.activeElement?.id || '' })`);
    assert('⑤ 空数字被拦下并提示/聚焦，不发 POST', /需要填 1–100 的整数/.test(invalid.msg) && invalid.invalid === 'true' && invalid.focus === 'nw-hotCpu' && log.requests.filter((r) => r.pathname === '/api/theme_options').length === postsBefore, JSON.stringify(invalid));
    await b.evalJS(`(() => { const f=document.querySelector('.nw-form'); f.elements.hotCpu.value='55'; f.elements.hotCpu.removeAttribute('aria-invalid'); return true })()`);

    // 5b. 焦点陷阱：弹窗里按 Tab 不逃出、不开探针列表；按 D 不移动角色
    await b.evalJS(`document.getElementById('nw-geese').focus(); true`);
    await b.pressKey('Tab', 'Tab', 9);
    await sleep(120);
    const trap = await b.evalJS(`({ inside: document.querySelector('.nw-set')?.contains(document.activeElement) || false, active: document.activeElement?.id || document.activeElement?.className || '', probes: window.__probeTheme.hud.probesOpen })`);
    assert('⑤ 设置弹窗 Tab 焦点留在弹窗内，不打开探针列表', trap.inside && !trap.probes, JSON.stringify(trap));
    await b.evalJS(`document.getElementById('nw-geese').focus(); true`);
    const posBefore = await b.evalJS(`JSON.stringify([window.__probeTheme.player.pos.x, window.__probeTheme.player.pos.z])`);
    await b.pressKey('KeyD', 'd', 68);
    await sleep(200);
    const posAfter = await b.evalJS(`JSON.stringify([window.__probeTheme.player.pos.x, window.__probeTheme.player.pos.z])`);
    assert('⑤ 弹窗打开时字母键不会驱动角色', posBefore === posAfter && await b.evalJS(`!!document.querySelector('.nw-set')`), `${posBefore} -> ${posAfter}`);

    // 改 geese=3、关 showWeb，保存
    await b.evalJS(`(() => { const f=document.querySelector('.nw-form'); f.elements.geese.value='3'; f.elements.showWeb.checked=false; document.querySelector('.nw-save').click(); return true })()`);
    let post = null;
    for (let i = 0; i < 40 && !post; i++) {
      post = log.requests.find((r) => r.pathname === '/api/theme_options' && r.method === 'POST');
      if (!post) await sleep(100);
    }
    assert('⑤ 点击保存发出 POST /api/theme_options', Boolean(post), JSON.stringify(post?.body));
    assert('⑤ 写回与既有 theme_options 合并（保住 otherTheme；niwatori.geese=3）', Boolean(post) && post.body?.theme_options?.otherTheme?.color_preset === 'blue' && post.body?.theme_options?.niwatori?.geese === 3 && post.body?.theme_options?.niwatori?.showWeb === false, JSON.stringify(post?.body));
    const reloaded = await b.waitFor(`window.CP_THEME?.geese === 3 && window.CP_OPTIONS?.showWeb === false && window.__probeTheme?.farm?.nodes?.length >= 3`, 35000, 250);
    assert('⑤ 保存后刷新，新设置生效（geese=3 / showWeb=false）', Boolean(reloaded));
    await b.evalJS(`document.getElementById('btn-probes')?.click(); true`);
    await b.waitFor(`document.querySelectorAll('.pcard').length >= 3`, 5000);
    assert('⑤ showWeb=false 后网站鸡统计隐藏', await b.evalJS(`document.getElementById('web-online')?.closest('.stat')?.classList.contains('hidden')`));

    // 匿名：没有齿轮
    state.siteConfig.authorization = false;
    await gotoFresh(`${base}/#/`);
    await waitFarm(35000);
    await sleep(500);
    assert('⑤ 匿名访客看不到设置齿轮', !(await b.evalJS(`!!document.getElementById('btn-settings')`)));
    state.siteConfig.theme_options = {};

    /* ============================================================ ⑥ 私有站 */
    lastStage = '⑥ 私有站'; console.log('▶ ' + lastStage);
    state.siteConfig.is_public = false; state.siteConfig.authorization = false;
    await gotoFresh(`${base}/#/`);
    const locked = await b.waitFor(`document.getElementById('theme-lock')`, 15000);
    const lockInfo = await b.evalJS(`({ text: document.getElementById('theme-lock')?.innerText || '', href: document.querySelector('#theme-lock .lock-btn')?.getAttribute('href') || '' })`);
    assert('⑥ 私有站未登录显示锁屏与登录入口', Boolean(locked) && /需要登录/.test(lockInfo.text) && /\/admin#\/admin$/.test(lockInfo.href), JSON.stringify(lockInfo).slice(0, 140));
    assert('⑥ 锁屏后不请求 /api/servers、不连 WS', countPath('/api/servers') === 0 && log.wsConnections.length === 0, `servers=${countPath('/api/servers')} ws=${log.wsConnections.length}`);
    state.siteConfig.is_public = true;

    /* ============================================================ ⑦ Turnstile（公开站） */
    lastStage = '⑦ Turnstile'; console.log('▶ ' + lastStage);
    const tsStub = `window.turnstile = { render(sel, opts) { window.__tsCalls = (window.__tsCalls||0)+1; setTimeout(() => opts.callback && opts.callback('good-token'), 900); }, reset(){} };`;
    state.siteConfig.turnstile_enabled = true;
    state.siteConfig.turnstile_site_key = '0x4AAAAAAAtestkey';
    await gotoFresh(`${base}/#/`, { headScript: tsStub });
    const gate = await b.waitFor(`document.getElementById('turnstile-gate')`, 8000);
    assert('⑦ 开启 Turnstile 先出现验证门', Boolean(gate));
    assert('⑦ 验证通过后进入农场', Boolean(await b.waitFor(`window.__probeTheme?.farm?.nodes?.length >= 3 && !document.getElementById('turnstile-gate')`, 35000)));
    const cfgReqs = log.requests.filter((r) => r.pathname === '/api/config');
    assert('⑦ 第一次 /api/config 无 token，随后带 X-Turnstile-Token 再问一次', cfgReqs.length >= 2 && !cfgReqs[0].hdrs.tsToken && cfgReqs.some((r) => r.hdrs.tsToken === 'good-token'), JSON.stringify(cfgReqs.map((r) => r.hdrs)));
    const srvReq = lastReq('/api/servers');
    assert('⑦ 后续接口带 X-Turnstile-Verified', Boolean(srvReq) && srvReq.hdrs.tsVerified === 'vtok', JSON.stringify(srvReq?.hdrs));

    /* ============================================================ ⑦b 私有站 + Turnstile */
    lastStage = '⑦b 私有站 + Turnstile'; console.log('▶ ' + lastStage);
    state.siteConfig.is_public = false;
    const jwtStub = `try { localStorage.setItem('jwt_token','test-jwt'); } catch (e) {}`;
    await gotoFresh(`${base}/#/`, { cookie: true, headScript: tsStub + '\n' + jwtStub });
    const gate2 = await b.waitFor(`document.getElementById('turnstile-gate')`, 10000);
    const passed2 = await b.waitFor(`window.__probeTheme?.farm?.nodes?.length >= 3 && !document.getElementById('turnstile-gate')`, 40000);
    assert('⑦b 私有站 + Turnstile：验证门 → 登录态 + 验证后进入农场', Boolean(gate2) && Boolean(passed2));
    const srvReq2 = lastReq('/api/servers');
    assert('⑦b 数据请求同时带 JWT 与 X-Turnstile-Verified', Boolean(srvReq2) && srvReq2.hdrs.auth === 'Bearer test-jwt' && srvReq2.hdrs.tsVerified === 'vtok', JSON.stringify(srvReq2?.hdrs));
    const cfg2 = log.requests.filter((r) => r.pathname === '/api/config');
    assert('⑦b /api/config 无刷新循环（≤2 次）', cfg2.length >= 1 && cfg2.length <= 2, String(cfg2.length));
    state.siteConfig.turnstile_enabled = false; state.siteConfig.turnstile_site_key = '';
    state.siteConfig.is_public = true;
    state.siteConfig.authorization = false;
    await clearScripts();

    /* ============================================================ ⑦c 页面隐藏 / 回到前台 */
    lastStage = '⑦c visibilitychange'; console.log('▶ ' + lastStage);
    const visStub = `window.__h = false;
try { Object.defineProperty(document, 'hidden', { get: () => window.__h, configurable: true }); Object.defineProperty(document, 'visibilityState', { get: () => window.__h ? 'hidden' : 'visible', configurable: true }); } catch (e) {}
window.__setHidden = (v) => { window.__h = !!v; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); };`;
    await gotoFresh(`${base}/#/`, { headScript: visStub });
    await waitFarm(35000);
    await sleep(400);
    const srvBeforeVis = countPath('/api/servers');
    const wsBeforeVis = log.wsConnections.length;
    await b.evalJS(`window.__setHidden(true); true`);
    await sleep(500);
    const hiddenState = await b.evalJS(`({ liveAll: !!window.__probeTheme?.farm?._liveAll, liveDetail: !!window.__probeTheme?.farm?._liveDetail })`);
    assert('⑦c 隐藏页面关闭 WS', !hiddenState.liveAll && !hiddenState.liveDetail, JSON.stringify(hiddenState));
    await b.evalJS(`window.__setHidden(false); true`);
    const backOk = await b.waitFor(`window.__probeTheme?.farm?._liveAll && window.__probeTheme?.farm?._liveConnected`, 8000);
    await sleep(300);
    assert('⑦c 回到前台：先补一次 /api/servers 再重连 WS', Boolean(backOk) && countPath('/api/servers') === srvBeforeVis + 1 && log.wsConnections.length >= wsBeforeVis + 1, `servers=${countPath('/api/servers')} ws=${log.wsConnections.length}`);
    assert('⑦c 回到前台不重复 /api/config', countPath('/api/config') === 1, `config=${countPath('/api/config')}`);
    await clearScripts();

    /* ============================================================ ⑦d WS 时限弹窗（真实计时器，时间压缩 40×） */
    lastStage = '⑦d WS 时限'; console.log('▶ ' + lastStage);
    // 只对 ≥10s 的定时器做压缩（60s 时限 → 1.5s），其余 UI 定时器不动
    const timeScale = `(function(){ const st = window.setTimeout; window.setTimeout = function(fn, ms, ...a) { if (ms >= 10000) ms = Math.max(400, Math.round(ms / 40)); return st.call(this, fn, ms, ...a); }; })();`;
    state.siteConfig.frontend_ws_timeout_minutes = 1;
    await gotoFresh(`${base}/#/`, { headScript: timeScale });
    await waitFarm(35000);
    const timeoutDlg = await b.waitFor(`document.getElementById('ws-timeout')`, 15000, 100);
    const dlgText = await b.evalJS(`document.getElementById('ws-timeout')?.innerText || ''`);
    assert('⑦d 计时到点弹出「继续 / 关闭」提示', Boolean(timeoutDlg) && /实时连接已达到时限并断开/.test(dlgText) && /继续/.test(dlgText) && /关闭/.test(dlgText), dlgText.replace(/\n/g, ' '));
    await sleep(200);
    const focusYes = await b.evalJS(`document.activeElement?.className === 'ws-yes'`);
    await b.pressKey('Tab', 'Tab', 9);
    await sleep(150);
    const dlgKey = await b.evalJS(`({ cls: document.activeElement?.className || '', probes: window.__probeTheme.hud.probesOpen })`);
    assert('⑦d 弹窗默认聚焦「继续」，Tab 在弹窗内切换（不触发探针列表）', focusYes && dlgKey.cls === 'ws-no' && !dlgKey.probes, JSON.stringify({ focusYes, ...dlgKey }));
    const wsAtDismiss = countWS('all');
    // Esc = 关闭（不再静默重连）
    await b.pressKey('Escape', 'Escape', 27);
    await sleep(1600);
    const dismissState = await b.evalJS(`({ gaveUp: window.__probeTheme.farm._wsGaveUp, liveAll: !!window.__probeTheme.farm._liveAll, dlg: !!document.getElementById('ws-timeout') })`);
    assert('⑦d 选「关闭」（Esc）后断开且不静默重连', dismissState.gaveUp && !dismissState.liveAll && !dismissState.dlg && countWS('all') === wsAtDismiss, JSON.stringify(dismissState));
    // 再来一页，选「继续」：重新建连
    await gotoFresh(`${base}/#/`, { headScript: timeScale });
    await waitFarm(35000);
    await b.waitFor(`document.getElementById('ws-timeout')`, 15000, 100);
    const wsBeforeYes = countWS('all');
    await b.evalJS(`document.querySelector('#ws-timeout .ws-yes')?.click(); true`);
    let resumed = false;
    const yesDeadline = Date.now() + 6000;
    while (Date.now() < yesDeadline) { if (countWS('all') > wsBeforeYes) { resumed = true; break; } await sleep(100); }
    assert('⑦d 选「继续」重新建连', resumed, `ws=${countWS('all')} before=${wsBeforeYes}`);
    state.siteConfig.frontend_ws_timeout_minutes = 0;
    await clearScripts();

    /* ============================================================ ⑦e Turnstile 凭证过期 → 403 → 重新验证 */
    lastStage = '⑦e Turnstile 过期'; console.log('▶ ' + lastStage);
    state.siteConfig.turnstile_enabled = true;
    state.siteConfig.turnstile_site_key = '0x4AAAAAAAtestkey';
    await gotoFresh(`${base}/#/`, { headScript: tsStub + '\n' + visStub });
    assert('⑦e 公开站 + Turnstile 验证后进入农场', Boolean(await b.waitFor(`window.__probeTheme?.farm?.nodes?.length >= 3 && window.__probeTheme?.farm?._liveAll && !document.getElementById('turnstile-gate')`, 35000)));
    const cfgBeforeExpire = countPath('/api/config');
    // 模拟 1 小时后 X-Turnstile-Verified 过期：服务端换发新凭证值，旧值一律 403
    state.tsCurrent = 'vtok2';
    await b.evalJS(`window.__setHidden(true); true`);
    await sleep(300);
    await b.evalJS(`window.__setHidden(false); true`);
    // 回前台补 REST → 403 → 清缓存 + reload → 验证门 → 自动拿到新凭证 → 继续
    const expireRecovered = await b.waitFor(`window.__probeTheme?.farm?.nodes?.length >= 3 && window.__probeTheme?.farm?._liveAll && !document.getElementById('turnstile-gate') && window.__probeTheme.farm._liveAll`, 30000, 250);
    await sleep(500);
    const lastSrv = lastReq('/api/servers');
    const cfgAfterExpire = countPath('/api/config');
    assert('⑦e 凭证过期触发 403 → 自动重新验证并恢复（无死循环）', Boolean(expireRecovered) && lastSrv?.hdrs.tsVerified === 'vtok2' && cfgAfterExpire > cfgBeforeExpire && cfgAfterExpire <= cfgBeforeExpire + 3, `configs=${cfgBeforeExpire}->${cfgAfterExpire} verified=${lastSrv?.hdrs.tsVerified}`);
    state.tsCurrent = 'vtok';
    state.siteConfig.turnstile_enabled = false; state.siteConfig.turnstile_site_key = '';
    await clearScripts();

    /* ============================================================ ⑦f 自定义线路的卡面线路格 */
    lastStage = '⑦f 自定义线路'; console.log('▶ ' + lastStage);
    const savedWinA = { ping: JSON.parse(JSON.stringify(state.servers[0].ping)), loss: JSON.parse(JSON.stringify(state.servers[0].loss)) };
    state.servers[0].ping = state.servers[0].ping.map((p) => ({ ts: p.ts, node_1: p.node_1 ?? 30 }));
    state.servers[0].loss = state.servers[0].loss.map((p) => ({ ts: p.ts, node_1: 0 }));
    await gotoFresh(`${base}/#/`);
    await waitFarm(35000);
    await b.evalJS(`document.getElementById('btn-probes')?.click(); true`);
    await b.waitFor(`document.querySelectorAll('.pcard').length >= 3`, 5000);
    await sleep(300);
    const netCellsTxt = await b.evalJS(`[...document.querySelectorAll('.pcard')[0].querySelectorAll('.pnet .net b')].map(x => x.textContent)`);
    assert('⑦f 只有自定义线路有数据时线路格只显示有样本的那条（Node1，不显示空的运营商）', netCellsTxt.length === 1 && /Node1/i.test(netCellsTxt[0]) && !netCellsTxt.some((x) => /电信|联通|移动/.test(x)), JSON.stringify(netCellsTxt));
    state.servers[0].ping = savedWinA.ping; state.servers[0].loss = savedWinA.loss;

    /* ============================================================ ⑧ 手机视口 */
    lastStage = '⑧ 手机视口'; console.log('▶ ' + lastStage);
    await gotoFresh(`${base}/#/`, { mobile: { w: 390, h: 844, dpr: 2 } });
    await waitFarm(35000);
    await waitReady();
    await sleep(1200);
    const mob = await b.evalJS(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
    assert('⑧ 390 宽无横向溢出（农场）', mob.sw <= mob.cw + 1, JSON.stringify(mob));
    const touchUi = await b.evalJS(`({ touch: !document.getElementById('touch')?.classList.contains('hidden'), coarse: matchMedia('(pointer: coarse)').matches })`);
    assert('⑧ 触屏模拟下出现虚拟摇杆 / 按钮', touchUi.touch && touchUi.coarse, JSON.stringify(touchUi));
    await shot(b, 'cfsm-mobile-farm.png');
    await b.evalJS(`document.getElementById('btn-probes')?.click(); true`);
    await b.waitFor(`document.querySelectorAll('.pcard').length >= 3`, 5000);
    const mobList = await b.evalJS(`({ sw: document.getElementById('plist')?.scrollWidth || 0, bodySw: document.getElementById('plist-body')?.scrollWidth, bodyCw: document.getElementById('plist-body')?.clientWidth })`);
    assert('⑧ 390 宽列表无横向溢出', mobList.bodySw <= mobList.bodyCw + 1, JSON.stringify(mobList));

    /* ============================================================ 控制台错误 */
    lastStage = '控制台错误'; console.log('▶ ' + lastStage);
    const realErrors = (await pageErrors()).filter((e) => !/favicon|Failed to load resource.*flags/i.test(e));
    assert('全程无未捕获异常 / console.error', realErrors.length === 0, JSON.stringify(realErrors.slice(0, 4)));
  } catch (e) {
    console.error('\n💥 验收中断：', e);
    results.push({ name: '异常中止', ok: false, detail: String(e) });
  } finally {
    clearTimeout(watchdog);
    try { await b?.kill?.(); } catch { /* noop */ }
    await new Promise((r) => setTimeout(r, 300));     // 等子进程放开 user-data-dir 文件
    try { await mock.close(); } catch { /* noop */ }
    removeProfileDir();
  }
  process.exit(summary() > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); removeProfileDir(); process.exit(1); });
