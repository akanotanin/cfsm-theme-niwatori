// 无 3D 降级：主程序（three + 农场）起不来时，仍然把监控数据做成一份能用的列表。
//
// 触发路径：theme-boot.js 的 import('./main.js') 失败 —— 没有 WebGL2、显卡驱动异常、
// three 模块被裁掉/缓存损坏。这时候访客来这个站的目的（这台服务器在不在、负载多少）
// 并不需要 3D：数据层（data.js）与 HUD（hud.js）都不依赖 three，直接复用。
//
// 地址栏同样遵循 #/（列表）与 #/server/<uuid>（详情）的约定：
//   · 深链直开详情只调 /api/server?id= + 单台 WS，不拉 /api/servers；
//   · 回列表才补一次 /api/servers（首页首次），并恢复 subscribe=all；
//   · 节点不存在时回列表拉全量并提示，不留在「还没有节点」的空列表上。
// Tab / Esc / 🖥 仍然照常用。
import { Farm } from './data.js?v=1.0.2';
import { Hud } from './hud.js?v=1.0.2';

const $ = (id) => document.getElementById(id);

/**
 * @param {string} reason 失败原因（会写进说明卡，方便用户反馈）
 * @returns {Promise<{farm: import('./data.js').Farm, hud: any}>}
 */
export async function bootListOnly(reason = '') {
  const farm = new Farm();
  const hud = new Hud(farm);

  document.body.classList.add('ready', 'no-3d');
  // 玩法相关的卡片在列表模式下没有意义：访客数 / 血量卡 / 啄倒榜 / 操作提示 / 触屏按钮。
  // 「暴躁鸡」留着 —— 它仍然是数据（CPU / 内存超阈值的机器数）。
  $('visitors')?.closest('.stat')?.classList.add('hidden');
  $('me')?.classList.add('hidden');
  $('board')?.classList.add('hidden');
  $('hint')?.classList.add('hidden');
  $('touch')?.classList.add('hidden');

  // 说明卡：只在列表关着的时候出现，别挡着数据。
  const note = document.createElement('div');
  note.id = 'no3d';
  note.innerHTML = '<b>3D 农场没有启动</b><p></p><button type="button">打开探针列表</button>';
  const why = String(reason || '').slice(0, 160);
  note.querySelector('p').textContent = why
    ? `浏览器没能创建 3D 场景（${why}）。下面这份列表读的是同一套监控数据。`
    : '浏览器没能创建 3D 场景。下面这份列表读的是同一套监控数据。';
  note.querySelector('button').addEventListener('click', () => hud.showProbes());
  document.body.appendChild(note);

  const syncNote = () => note.classList.toggle('hidden', hud.probesOpen);
  const showProbes = hud.showProbes.bind(hud);
  const hideProbes = hud.hideProbes.bind(hud);
  hud.showProbes = (...a) => { showProbes(...a); syncNote(); };
  hud.hideProbes = (...a) => {
    hideProbes(...a);
    // 在详情态点 × / 遮罩关面板：也把地址栏与订阅从 #/server/<uuid> 收回 #/，
    // 否则面板关了但 hash 还停在详情、WS 还订着单台、再打开时又变回列表
    if (currentKey) {
      openGen++;
      currentKey = null;
      try { history.replaceState({}, '', '#/'); } catch { /* noop */ }
      farm.setDetailScope(null);
      farm.clearError?.();
      farm.ensureList();
      setTitle(null);
    }
    syncNote();
  };

  farm.onChange(() => hud.updateCounters());
  hud.updateCounters();
  farm.start();

  const baseTitle = (window.CP_THEME && window.CP_THEME.siteName) || 'CF Server Monitor';
  const setTitle = (n) => {
    document.title = n ? `${n.name} · ${baseTitle}` : `${baseTitle} · 探针列表`;
  };

  // ---------- 最小 hash 同步：#/ ⇄ #/server/<uuid> ----------
  const parseKey = () => {
    const m = String(location.hash || '').match(/^#\/server\/([^/?]+)/);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch { return m[1]; }
  };
  const setHash = (key, replace = true) => {
    const target = key ? `#/server/${encodeURIComponent(key)}` : '#/';
    if ((location.hash || '#/') === target) return;
    try { history[replace ? 'replaceState' : 'pushState']({}, '', target); } catch { /* 老浏览器 */ }
  };
  let currentKey = null;
  let openGen = 0;   // 每次 openKey 自增：await 回来发现已过期就丢弃（避免旧响应把界面盖回去）

  async function openKey(key) {
    const gen = ++openGen;
    if (!key) {
      if (hud.view === 'detail') hud.backToList();     // backToList 会清 key / 补列表 / setDetailScope(null)
      else {
        currentKey = null;
        farm.setDetailScope(null);
        farm.ensureList();                             // 从深链回来：首页首次补一次 /api/servers
        setTitle(null);
      }
      return;
    }
    if (currentKey === key && hud.view === 'detail') return;
    currentKey = key;
    farm.setDetailScope(key);                          // 详情单台订阅
    try {
      const node = farm.nodeByUuid(key) || await farm.ensureServer(key);
      if (gen !== openGen || currentKey !== key) return;   // 已经切走（返回列表 / 换了节点）
      if (!node) throw new Error('node not found');
      await farm.ensureDetailServer(key);              // 深链刚拉过会跳过；从列表/历史切过来补一次
      if (gen !== openGen || currentKey !== key) return;
      hud.showProbes();
      origShowDetail({ kind: 'probe', nodeId: node.id });
      setTitle(node);
    } catch (e) {
      if (gen !== openGen) return;
      // 节点被删了 / 链接写错：回列表并拉全量，别停在空列表或旧详情上
      currentKey = null;
      try { history.replaceState({}, '', '#/'); } catch { /* noop */ }
      farm.setDetailScope(null);
      farm.clearError?.();
      farm.ensureList();
      if (hud.view === 'detail') origBackToList();
      hud.showProbes();
      setTitle(null);
      hud.banner('没有找到这台服务器（可能已被移除）', 3600);
    }
  }

  // 把面板动作接到地址栏（用户的点击 / Esc 回列表）
  const origShowDetail = hud.showDetail.bind(hud);
  const origBackToList = hud.backToList.bind(hud);
  hud.showDetail = function (target, ...rest) {
    if (target && target.kind === 'probe') {
      const n = farm.nodeById(target.nodeId);
      const uuid = n && (n.uuid || n.id);
      if (uuid) {
        currentKey = String(uuid);
        openGen++;
        farm.setDetailScope(currentKey);
        farm.ensureDetailServer(currentKey);
        setHash(currentKey, false);
        setTitle(n);
      }
    }
    return origShowDetail(target, ...rest);
  };
  hud.backToList = function (...args) {
    openGen++;
    currentKey = null;
    try { history.replaceState({}, '', '#/'); } catch { /* noop */ }
    farm.setDetailScope(null);
    farm.clearError?.();
    farm.ensureList();
    setTitle(null);
    return origBackToList(...args);
  };

  // Tab / Esc 语义（main.js 的处理器不在）：Tab 开关列表、详情里 Tab/Esc 回列表
  addEventListener('keydown', (e) => {
    if (document.getElementById('nw-set')) return;
    if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (hud.view === 'detail') hud.backToList();
      else if (hud.probesOpen) {
        hud.hideProbes();
        if (currentKey) { currentKey = null; setHash(null); farm.setDetailScope(null); farm.ensureList(); setTitle(null); }
      } else hud.showProbes();
    } else if (e.key === 'Escape' && hud.probesOpen) {
      hud.escProbes();
    }
  });

  addEventListener('hashchange', () => { openKey(parseKey()); });

  hud.showProbes();
  syncNote();
  hud.banner('没有可用的 WebGL2：已切换到列表模式', 3600);

  // 首次进入：按地址摆好界面（深链 #/server/<uuid> 只走单台）
  openKey(parseKey());

  return { farm, hud };
}
