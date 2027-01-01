// 主题路由层（CF-Server-Monitor 版）：hash 路由
//
//   #/                  农场（3D 场景，默认页）；探针列表是农场上的悬浮层（Tab / 🖥 开关）
//   #/server/<uuid>     节点详情（同一块悬浮层放宽到 1160px；图表、时间范围、页签都在）
//
// CFSM 约定：主题由 Worker 反代或静态托管，没有服务端路由可依赖，只能用 hash；
// 深链直开详情时不请求 /api/servers，只调 /api/server?id= 并在详情页订阅单台 WS。

const api = window.__probeTheme;
if (api) start();

function start() {
  const hud = api.hud;
  const farm = api.farm;
  const baseTitle = document.title;
  const $ = (id) => document.getElementById(id);

  let applying = false;
  let route = { view: 'farm' };

  /** 3D 渲染是否暂停：详情页或探针列表打开时暂停（与旧版 /nodes 路由一致）。 */
  function syncPaused() {
    api.setPaused(route.view !== 'farm' || !!hud.probesOpen);
  }

  // ---------- 地址解析（hash）----------
  function parse() {
    const raw = String(location.hash || '').replace(/^#/, '');
    const cut = raw.indexOf('?');
    const path = (cut >= 0 ? raw.slice(0, cut) : raw) || '/';
    const m = path.match(/^\/server\/([^/]+)\/?$/);
    if (m) {
      try { return { view: 'detail', key: decodeURIComponent(m[1]) }; } catch { return { view: 'farm' }; }
    }
    return { view: 'farm' };
  }
  const hashOf = (next) => (next.view === 'detail' ? `#/server/${encodeURIComponent(next.key)}` : '#/');

  // 自维护的地址栈：识别「replace 之后会和上一条重复」的情况（见 push）
  let trail = [location.hash || '#/'];
  function push(next, replace = false) {
    const target = hashOf(next);
    if ((location.hash || '#/') === target) return;
    if (replace && trail.length >= 2 && trail[trail.length - 2] === target) {
      trail.pop();
      try { history.back(); } catch { /* 没有 History API */ }
      return;
    }
    try {
      if (replace) {
        history.replaceState({}, '', target);
        trail[trail.length - 1] = target;
      } else {
        history.pushState({}, '', target);
        trail.push(target);
      }
    } catch { /* 极老的浏览器没有 History API */ }
  }

  // ---------- 节点解析（详情深链按 uuid 取，必要时单台查询）----------
  async function resolveNode(key) {
    const have = farm.nodeByUuid(key);
    if (have) return have;
    try {
      return await farm.ensureServer(key);
    } catch (e) {
      console.warn('[theme] 读取节点失败', e);
      return null;
    }
  }

  // ---------- 路由 → 界面 ----------
  let applyGen = 0;
  async function apply(next, { ui = true } = {}) {
    const gen = ++applyGen;
    route = next;
    applying = true;
    try {
      document.body.classList.toggle('route-farm', next.view === 'farm');

      if (next.view === 'farm') {
        farm.setDetailScope(null);
        farm.ensureList();                 // 首页首次（或深链后回落）补一次 /api/servers
        // 从详情按 Esc / ← / Tab / 浏览器后退回到 #/：留在列表视图，别把面板整个关掉
        if (ui && hud.probesOpen && hud.view !== 'list') orig.backToList();
        syncPaused();
        document.title = baseTitle;
        return;
      }

      syncPaused();
      if (ui && !hud.probesOpen) hud.showProbes();
      farm.setDetailScope(next.key);       // 详情页订阅单台 WS（subscribe=<uuid>）
      farm.ensureDetailServer(next.key);   // 进入详情补一次 /api/server?id=（60s 内已拉过则跳过）

      const node = await resolveNode(next.key);
      if (gen !== applyGen) return;
      if (!node) {
        // 节点被删了 / 深链写错了：退回列表，别停在空白详情上，也别留下 404 的红色错误条
        try { history.replaceState({}, '', '#/'); } catch { /* noop */ }
        route = { view: 'farm' };
        farm.setDetailScope(null);
        farm.clearError?.();
        farm.ensureList();
        if (ui && hud.probesOpen && hud.view !== 'list') orig.backToList();
        else if (ui && !hud.probesOpen) hud.showProbes();
        syncPaused();
        document.title = baseTitle;
        return;
      }
      document.title = `${node.name} · ${baseTitle}`;
      if (ui) {
        if (!hud.probesOpen) hud.showProbes();
        hud.showDetail({ kind: 'probe', nodeId: node.id });
      }
    } finally {
      if (gen === applyGen) applying = false;
    }
  }

  // 用户操作已经改过界面时，只同步「地址栏 + 暂停状态 + body class」
  function follow(next) {
    if (applying) {
      applyGen++;
      applying = false;
    }
    const sameView = route.view === next.view && (next.view !== 'detail' || route.key === next.key);
    if (sameView) return;
    route = next;
    document.body.classList.toggle('route-farm', next.view === 'farm');
    api.setPaused(next.view !== 'farm' || !!hud.probesOpen);
    if (next.view === 'farm') {
      farm.setDetailScope(null);
      farm.ensureList();
      document.title = baseTitle;
    } else {
      farm.setDetailScope(next.key);
      farm.ensureDetailServer(next.key);   // 列表点进详情：补一次 /api/server?id=
      const n = farm.nodeByUuid(next.key) || farm.nodeById(next.key);
      document.title = n ? `${n.name} · ${baseTitle}` : '探针详情 · ' + baseTitle;
    }
  }

  // ---------- 把 hud 的动作接到地址栏 ----------
  const orig = {
    showProbes: hud.showProbes.bind(hud),
    hideProbes: hud.hideProbes.bind(hud),
    backToList: hud.backToList.bind(hud),
    showDetail: hud.showDetail.bind(hud),
  };

  hud.showProbes = function (...args) {
    orig.showProbes(...args);
    if (applying) return;
    // 列表是首页（#/）上的悬浮层，不换路由；若刚才在详情里，回到列表=回首页
    if (route.view === 'detail') {
      push({ view: 'farm' }, true);
      follow({ view: 'farm' });
    }
    syncPaused();
  };
  hud.hideProbes = function (...args) {
    orig.hideProbes(...args);
    if (applying) return;
    if (route.view === 'detail') {
      push({ view: 'farm' }, true);
      follow({ view: 'farm' });
    }
    syncPaused();
  };
  hud.backToList = function (...args) {
    orig.backToList(...args);
    if (applying) return;
    if (route.view === 'detail') {
      push({ view: 'farm' }, true);
      follow({ view: 'farm' });
    }
    syncPaused();
  };
  hud.showDetail = function (target, ...rest) {
    const p = orig.showDetail(target, ...rest);
    if (!applying && target && target.kind === 'probe') {
      const n = farm.nodeById(target.nodeId);
      const uuid = n && (n.uuid || n.id);
      if (uuid) {
        const next = { view: 'detail', key: String(uuid) };
        push(next);
        follow(next);
      }
    }
    return p;
  };

  // ---------- 键盘：Tab 在农场 ⇄ 列表之间走 ----------
  addEventListener('keydown', (e) => {
    if (e.code !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
    // 设置弹窗 / WS 时限弹窗打开时：Tab 归弹窗自己的焦点循环
    if (document.getElementById('nw-set') || document.getElementById('ws-timeout')) return;
    if (e.target && e.target.closest && e.target.closest('input,select,textarea,[contenteditable]')) return;
    if (hud.view === 'detail' && hud.probesOpen) {
      e.preventDefault();
      e.stopPropagation();
      orig.backToList();
      push({ view: 'farm' }, true);
      follow({ view: 'farm' });
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (route.view === 'farm' && !hud.probesOpen) {
      orig.showProbes();
      syncPaused();
    } else {
      orig.hideProbes();
      if (route.view === 'detail') {
        push({ view: 'farm' }, true);
        follow({ view: 'farm' });
      }
      syncPaused();
    }
  }, true);

  // ---------- 农场顶栏的站名 ----------
  const topbar = document.getElementById('topbar');
  if (topbar) {
    const brand = document.createElement('a');
    brand.className = 'theme-brand';
    brand.href = '#/';
    brand.title = '回到农场';
    const bird = document.createElement('span');
    bird.textContent = '🐔';
    const name = document.createElement('b');
    name.textContent = (window.CP_THEME && window.CP_THEME.siteName) || '探针农场';
    brand.append(bird, name);
    topbar.insertBefore(brand, topbar.firstChild);
  }
  const credit = $('theme-credit');
  if (credit) credit.classList.remove('hidden');

  // ---------- 浏览器前进 / 后退（hashchange 覆盖 pushState 与手动改 hash）----------
  addEventListener('hashchange', () => {
    const cur = location.hash || '#/';
    const at = trail.lastIndexOf(cur);
    if (at >= 0) trail = trail.slice(0, at + 1);
    else if (trail[trail.length - 1] !== cur) trail.push(cur);
    apply(parse());
  });

  // 首次进入：把地址对应的界面摆好
  apply(parse());
}
