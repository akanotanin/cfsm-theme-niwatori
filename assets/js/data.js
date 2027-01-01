// 探针数据层（CF-Server-Monitor 版）：把 CFSM 的服务器列表 / WebSocket 实时 / 历史查询
// 整理成农场里的「探针鸡 / 网站鸡」数据。
//
// 数据流（遵守 CFSM 主题规范，全部走白名单接口）：
//   · 首次启动：GET /api/servers 一次 → 节点 + 8 条探测线路窗口（零额外请求）
//   · 实时：WS /api/ws?subscribe=all，建连后发 {type:"subscribe",scope:"all",ids:[…]}
//     收到 batchUpdate 增量合并，渲染节流到 ≤1 次/秒；断线指数退避重连；断线不补 REST
//   · 详情页：#/server/<uuid> 走 GET /api/server?id= + WS subscribe=<uuid>，
//     图表走 GET /api/history/all?id=&hours=（切时间范围才发）
//   · 页面隐藏关 WS（保留最后数据），回前台先补一次 REST 再重连
// 不再有 setInterval 轮询 REST。
import * as Cfsm from './cfsm.js?v=1.0.3';

// 站点玩法选项（window.CP_OPTIONS 由 theme-boot 写入；没有就用下面这套默认值）
const OPT = (typeof window !== 'undefined' && window.CP_OPTIONS) || {};
const num = (v, d) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : d);

export const CONF = {
  source: 'cfsm',
  hotCpu: num(OPT.hotCpu, 55),      // CPU% 超过它就变「暴躁鸡」
  hotMem: num(OPT.hotMem, 85),      // 内存% 超过它也变暴躁
  hotMax: num(OPT.hotMax, 0),       // 最多几只暴躁鸡（0 = 不限）
  showWeb: OPT.showWeb !== false,   // 是否出现「网站鸡」
  // 卡面延迟来自 servers[].ping 窗口（2 小时 / 20 点，约 6 分钟一格）：样本最多落后约 12 分钟，
  // 新鲜度阈值要跟着放到 15 分钟，否则窗口里的「当前值」会被当过期。
  maxPingAge: 900,
  netHistMax: 240,      // 每台节点保留多少个平均延迟采样点（网络榜曲线用）
  worstMinGap: 90,      // 网络最差榜易主的最小播报间隔（秒）
  fallbackHistoryDays: 1,
};

const now = () => Date.now() / 1000;

export function fmtBytes(v, digits = 1, base = 1024) {
  if (v == null || !isFinite(v)) return '—';
  const b = Number(base) > 0 ? Number(base) : 1024;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, x = Math.abs(v);
  while (x >= b && i < u.length - 1) { x /= b; i++; }
  return `${i === 0 ? Math.round(x) : x.toFixed(digits)} ${u[i]}`;
}
export function fmtRate(v) { return `${fmtBytes(v, 1)}/s`; }
export function fmtPct(v) {
  const n = Number(v);
  if (v == null || v === '' || !Number.isFinite(n)) return '—';
  return `${n.toFixed(n >= 10 ? 0 : 1)}%`;
}
export function fmtUptime(s) {
  s = Math.max(0, Math.round(s || 0));
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  if (d) return `${d}天${h}小时`;
  if (h) return `${h}小时${m}分`;
  return `${m}分`;
}
export function fmtAgo(ts) {
  const d = Math.max(0, now() - ts);
  if (d < 60) return `${Math.round(d)}秒前`;
  if (d < 3600) return `${Math.round(d / 60)}分前`;
  if (d < 86400) return `${(d / 3600).toFixed(1)}小时前`;
  return `${Math.round(d / 86400)}天前`;
}
export function fmtAgoSec(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (s < 60) return `${s}秒前`;
  if (s < 3600) return `${Math.round(s / 60)}分前`;
  if (s < 86400) return `${(s / 3600).toFixed(1)}小时前`;
  return `${Math.round(s / 86400)}天前`;
}
export function seenAgo(n) {
  if (!n) return null;
  const v = Number(n.last_seen_ago);
  if (n.last_seen_ago !== null && n.last_seen_ago !== undefined && isFinite(v) && v >= 0) return v;
  if (n.last_seen) return Math.max(0, now() - n.last_seen);
  return null;
}
export function shortCpu(name) {
  if (!name) return '';
  return String(name)
    .replace(/\(R\)|\(TM\)|CPU|Processor|@.*$/gi, '')
    .replace(/\s+/g, ' ').trim();
}

/** 切后台时被打断的请求会抛 AbortError —— 那不是数据错误，别显示成「探针数据读取失败」。 */
const isAbort = (e) => !!e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));

/** 把「秒」或「毫秒」时间戳统一成秒（batchUpdate 的 sample.ts 是毫秒）。 */
const tsToSec = (ts) => {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return now();
  return n > 1e12 ? n / 1000 : n;
};

export class Farm {
  constructor() {
    this.nodes = [];              // 由 /api/servers 与 WS 更新派生出来的节点数组
    this.probes = {};             // task_id -> 名称（CFSM 的 8 条探测线路）
    this.ping = new Map();        // nodeId -> Map(taskId -> {latency, ts})
    this.pingHist = new Map();    // nodeId -> Map(taskId -> [[tsSec, latency|null], …])（servers[].ping 窗口的 2 小时序列）
    this.lossByNode = new Map();  // nodeId -> {taskId: 丢包百分比}
    this.netHist = new Map();     // nodeId -> [{ts, latency}] 节点平均延迟曲线
    this.tasks = new Map();       // taskId -> {id,name,avg,best,worst,n,loss}
    this.netRank = [];            // 网络画像，最差在前
    this.worst = null;            // 当前网络最差的节点画像
    this.worstChange = null;      // {at, from, row} 最近一次易主（由 HUD 消费一次）
    this._lastWorstAt = 0;
    this.lastOk = 0;
    this.error = null;
    this.detailCache = new Map(); // `${nodeId}:${hours}` -> {t, data}
    this._listeners = new Set();
    this._abort = null;
    this._paused = false;
    this._vis = null;
    this._listLoaded = false;     // /api/servers 是否已经拉过（首页首次一次）
    this._nodesBusy = false;
    this._nodesStartedAt = 0;
    this._nodesGen = 0;
    this.me = null;
    this.historyDays = 1;
    // CFSM 专用状态
    this._servers = new Map();    // uuid -> 原始 server 对象（WS 增量样本合并到这里）
    this._uuidIds = new Map();    // uuid -> 数字 id（确定性哈希，碰撞时线性探测）
    this._serverFetched = new Map();   // uuid -> 最近一次 /api/server?id= 的浏览器时刻（避免同一次进入重复请求）
    this._serverInflight = new Map(); // uuid -> 在途的 ensureServer promise
    this._dirty = new Set();      // 待落地的 server uuid（节流合并）
    this._flushTimer = null;
    this._agingTimer = null;
    this._liveAll = null;
    this._liveDetail = null;
    this._liveDetailKey = null;   // 当前 detail socket 实际订阅的 uuid（A→B 切换时要重开）
    this._detailKey = null;       // 当前详情订阅的 uuid（null = 首页 all）
    this._liveConnected = false;
    this._wsGaveUp = false;
    this._refreshConfigLocal();
  }

  get source() { return CONF.source; }

  _refreshConfigLocal() {
    const cfg = Cfsm.getConfig();
    if (!cfg) return;
    // CFSM：匿名只能查 ≤24h；登录后能到 7 天（168h）。详情范围按它生成。
    this.historyDays = cfg.authorization ? 7 : 1;
    this.me = { site_name: cfg.site_title || '', history_days: this.historyDays, authed: cfg.authorization };
  }

  _idFor(uuid) {
    const key = String(uuid);
    let id = this._uuidIds.get(key);
    if (id) return id;
    id = Cfsm.hashNodeId(key);
    const used = new Set(this._uuidIds.values());
    while (used.has(id)) id = (id % 0x7fffffff) + 1;
    this._uuidIds.set(key, id);
    return id;
  }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }
  _emit() { for (const fn of this._listeners) { try { fn(this); } catch (e) { console.error(e); } } }

  start() {
    this._abort = new AbortController();
    if (typeof document !== 'undefined' && !this._vis) {
      this._vis = () => (document.hidden ? this.pause() : this.resume());
      document.addEventListener('visibilitychange', this._vis);
    }
    if (typeof document !== 'undefined' && document.hidden) { this.pause(); return; }
    this._refreshConfigLocal();
    this._startAging();
    // 深链 #/server/<uuid> 直开详情：不请求 /api/servers，只调 /api/server?id= 并订阅单台
    const deep = typeof location !== 'undefined'
      ? /^#\/server\/([^/?]+)/.exec(location.hash || '') : null;
    if (deep) {
      let uuid = deep[1];
      try { uuid = decodeURIComponent(uuid); } catch { /* 保留原样 */ }
      this._detailKey = uuid;
      this.ensureServer(uuid)
        .then(() => { if (!this._paused) this._ensureLive(); })
        .catch((e) => {
          if (isAbort(e)) return;
          this.error = String(e && e.message || e);
          this._emit();
        });
      return;
    }
    this.refreshNodes();          // GET /api/servers 一次（成功后连 WS）
  }

  /** 首页首次加载（深链进详情后回到列表/农场时补拉一次）。 */
  async ensureList() {
    if (this._listLoaded) { this._ensureLive(); return; }
    await this.refreshNodes();
  }

  pause() {
    if (this._paused) return;
    this._paused = true;
    this._stopAging();
    try { this._abort?.abort(); } catch { /* 忽略 */ }
    this._abort = null;
    this._closeSockets();
  }

  resume() {
    if (!this._paused) return;
    this._paused = false;
    // ★ 不重置 _wsGaveUp：超时弹窗里选了「关闭」之后，切后台再回来也不许静默重连
    this._abort = new AbortController();
    this._refreshConfigLocal();
    this._startAging();
    // 回前台：先按当前页面补一次 REST 再重连 WS（详情页补单台 /api/server?id=，首页补 /api/servers）。
    // 重连不依赖 REST 是否成功：网络抖一下导致 REST 失败也应恢复实时通道。
    this._resumeReconnect();
  }

  async _resumeReconnect() {
    if (this._detailKey) {
      await this.refreshDetailServer(this._detailKey, this._abort?.signal);
    } else {
      await this.refreshNodes();
    }
    if (!this._paused) this._ensureLive();
  }

  stop() {
    this._paused = true;
    this._stopAging();
    if (this._vis && typeof document !== 'undefined') document.removeEventListener('visibilitychange', this._vis);
    this._vis = null;
    this._closeSockets();
    if (this._flushTimer) { clearTimeout(this._flushTimer); this._flushTimer = null; }
    try { this._abort?.abort(); } catch { /* 同上 */ }
    this._abort = null;
  }

  /* ---------------- 首页节点列表 ---------------- */

  async refreshNodes() {
    if (this._paused) return;
    if (this._nodesBusy && now() - (this._nodesStartedAt || 0) < 30) return;
    this._nodesStartedAt = now();
    this._nodesBusy = true;
    const gen = (this._nodesGen = (this._nodesGen || 0) + 1);
    try {
      const data = await Cfsm.fetchServers(this._abort?.signal);
      if (gen !== this._nodesGen) return;
      const servers = Array.isArray(data.servers) ? data.servers.filter((s) => s && s.id) : [];

      this._servers.clear();
      for (const s of servers) this._servers.set(String(s.id), { ...s });
      // /api/servers 带回来的最新上报样本（回放窗口 ~5 分钟）：合并进服务器记录
      for (const upd of Array.isArray(data.latestReportUpdates) ? data.latestReportUpdates : []) {
        const sid = upd && upd.serverId ? String(upd.serverId) : '';
        const srv = this._servers.get(sid);
        if (!srv) continue;
        for (const sample of Array.isArray(upd.samples) ? upd.samples : []) Cfsm.mergeSample(srv, sample);
      }

      this._applyWindows(servers);
      this._rebuildNodes();
      this._pruneNodeState();
      this._aggregate();
      this._listLoaded = true;
      this.lastOk = now();
      this.error = null;
      this._emit();
      this._ensureLive();
    } catch (e) {
      if (isAbort(e)) return;
      this.error = String(e && e.message || e);
      this._emit();
    } finally {
      if (this._nodesGen === gen) this._nodesBusy = false;
    }
  }

  /** 深链 / 详情用：按 uuid 取单台（只调 /api/server?id=，绝不拉 /api/servers）。 */
  async ensureServer(uuid, signal = null) {
    const key = String(uuid || '');
    if (!key) return null;
    const have = this.nodeByUuid(key);
    if (have) return have;
    try {
      await this._fetchDetailShared(key, signal);
    } catch (e) {
      if (isAbort(e)) return null;
      if (!(e && e.status === 404)) {
        this.error = String(e && e.message || e);
        this._emit();
      }
      return null;
    }
    return this.nodeByUuid(key);
  }

  /**
   * 同一个 uuid 的 /api/server?id= 共用一次在途请求（深链的 ensureServer 与详情刷新互不复用
   * 会并发出两份同样请求）。成功时合并进本地记录并通知渲染。
   */
  _fetchDetailShared(key, signal = null) {
    if (!this._serverInflight) this._serverInflight = new Map();
    const existing = this._serverInflight.get(key);
    if (existing) return existing;
    let p = Cfsm.fetchServer(key, signal).then((detail) => {
      if (!detail || !detail.id) return detail || null;
      this._mergeServerDetail(detail);
      this._aggregate();
      this._emit();
      return detail;
    });
    const cleanup = () => { if (this._serverInflight.get(key) === p) this._serverInflight.delete(key); };
    p.then(cleanup, cleanup);
    this._serverInflight.set(key, p);
    return p;
  }

  /** 详情 404 等已被用户看到的列表级错误，回退列表后清掉红色提示条。 */
  clearError() {
    if (!this.error) return;
    this.error = null;
    this._emit();
  }

  /** 把 /api/server?id= 的单台响应合并进本地记录（保住列表里的 ping/loss 窗口）。 */
  _mergeServerDetail(detail) {
    const id = String(detail.id);
    this._serverFetched.set(id, Date.now());
    const cur = this._servers.get(id) || {};
    const merged = { ...cur };
    for (const [k, v] of Object.entries(detail)) merged[k] = v;
    if (!Array.isArray(merged.ping)) merged.ping = cur.ping || [];
    if (!Array.isArray(merged.loss)) merged.loss = cur.loss || [];
    this._servers.set(id, merged);
    this._upsertNode(id);
    return id;
  }

  /** 回前台 / 进入详情时补一次单台 REST（与首页的 /api/servers 分开，深链不拉列表）。 */
  async refreshDetailServer(uuid, signal = null) {
    const key = String(uuid || '');
    if (!key) return false;
    try {
      const detail = await this._fetchDetailShared(key, signal);
      return !!(detail && detail.id);
    } catch (e) {
      if (isAbort(e)) return false;
      // 节点不存在（404）：调用方会回落到列表，不要把它当站点数据读取失败
      if (e && e.status === 404) return false;
      this.error = String(e && e.message || e);
      this._emit();
      return false;
    }
  }

  _upsertNode(uuid) {
    const srv = this._servers.get(String(uuid));
    if (!srv) return null;
    const node = Cfsm.mapServer(srv, this._idFor(uuid), Date.now());
    const at = this.nodes.findIndex((n) => n.uuid === String(uuid));
    if (at >= 0) this.nodes[at] = node; else this.nodes.push(node);
    return node;
  }

  _rebuildNodes() {
    const next = [];
    for (const [uuid, srv] of this._servers) next.push(Cfsm.mapServer(srv, this._idFor(uuid), Date.now()));
    this.nodes = next;
  }

  _pruneNodeState() {
    if (!this.nodes.length) return;
    const ids = new Set(this.nodes.map((n) => n.id));
    for (const k of [...this.ping.keys()]) {
      if (ids.has(k)) continue;
      this.ping.delete(k);
      this.lossByNode.delete(k);
      this.netHist.delete(k);
      this.pingHist.delete(k);
    }
  }

  /**
   * servers[].ping / loss 窗口（≤20 点 / 2 小时）→ 当前值 + 丢包表 + 每节点 2 小时序列（零额外请求）。
   * 三态口径与默认前端一致：false / 缺键 = 未配置，null = 本轮超时；当前值只取最近的「有效数字」
   * （null 不覆盖前一个有效值，丢包 null 不当 0%）。合并时按 ts 取较新者，别用旧窗口盖掉 WS 实时值。
   */
  _applyWindows(servers) {
    const names = Cfsm.probeNames();
    this.probes = {};
    Cfsm.PROBE_KINDS.forEach((kind, i) => { this.probes[String(i + 1)] = names[kind] || `线路 ${i + 1}`; });
    for (const s of servers) {
      if (!s || !s.id) continue;
      const id = this._idFor(String(s.id));
      const pingWin = Array.isArray(s.ping) ? s.ping : [];
      const lossWin = Array.isArray(s.loss) ? s.loss : [];
      const pm = new Map(this.ping.get(id) || []);
      const lossMap = { ...(this.lossByNode.get(id) || {}) };
      const hist = new Map();
      Cfsm.PROBE_KINDS.forEach((kind, i) => {
        const tid = i + 1;
        const latestNum = (win) => {
          let best = null;
          for (const pt of win) {
            if (!pt || typeof pt !== 'object' || !(kind in pt)) continue;
            const raw = pt[kind];
            if (raw === false || raw == null || raw === '') continue;
            const v = Number(raw);
            if (!Number.isFinite(v)) continue;
            const ts = Number(pt.ts);
            if (!Number.isFinite(ts)) continue;
            if (!best || ts > best.ts) best = { ts, v };
          }
          return best;
        };
        // 2 小时序列：保留 null 点（探测超时在图上断开），供「网站鸡详情」直接画（不发历史请求）
        const pts = [];
        let hasNum = false;
        for (const pt of pingWin) {
          if (!pt || typeof pt !== 'object' || !(kind in pt) || pt[kind] === false) continue;
          const ts = Number(pt.ts);
          if (!Number.isFinite(ts)) continue;
          const raw = pt[kind];
          let lat = null;
          if (raw != null && raw !== '') {
            const v = Number(raw);
            if (Number.isFinite(v)) { lat = v; hasNum = true; }
          }
          pts.push([ts / 1000, lat]);
        }
        if (pts.length && hasNum) {
          pts.sort((a, b) => a[0] - b[0]);
          hist.set(tid, pts.slice(-40));
        }
        const p = latestNum(pingWin);
        if (p) {
          const tsSec = p.ts / 1000;
          const cur = pm.get(tid);
          if (!cur || cur.ts <= tsSec) pm.set(tid, { latency: p.v, ts: tsSec });
        }
        const l = latestNum(lossWin);
        if (l) lossMap[tid] = Math.max(0, Math.min(100, l.v));
      });
      if (pm.size) {
        this.ping.set(id, pm);
        this._netHistPush(id, pm);
      }
      if (Object.keys(lossMap).length) this.lossByNode.set(id, lossMap);
      if (hist.size) this.pingHist.set(id, hist);
    }
  }

  /** 把服务器时间戳归一到浏览器时钟（窗口样本的新鲜度判定用）。 */
  _age(ts) {
    const sk = Cfsm.serverSkew();
    return now() - (Number(ts) + (sk != null ? sk : 0));
  }

  _netHistPush(id, m) {
    const lats = [];
    for (const v of m.values()) if (this._age(v.ts) <= CONF.maxPingAge && v.latency != null) lats.push(v.latency);
    if (!lats.length) return;
    const avg = Math.round(lats.reduce((s, x) => s + x, 0) / lats.length);
    const h = this.netHist.get(id) || [];
    h.push({ ts: Math.round(now()), latency: avg });
    while (h.length > CONF.netHistMax) h.shift();
    this.netHist.set(id, h);
  }

  /* ---------------- WebSocket 实时 ---------------- */

  _onLiveStatus(ok, reason) {
    this._liveConnected = !!ok;
    if (!ok && typeof reason === 'string' && reason.startsWith('fatal:')) {
      this.error = reason.includes('1008')
        ? '实时订阅被拒绝（服务器数超过单连接 500 台上限，或订阅无效）'
        : '实时连接被拒绝，请刷新页面重试';
      this._emit();
    }
  }

  _openAllLive() {
    if (this._liveAll || this._paused || this._wsGaveUp) return;
    const cfg = Cfsm.getConfig() || {};
    const all = [...this._servers.keys()];
    // 后端单连接订阅上限 500（MAX_SUBSCRIBE_IDS）：超出会被 1008 拒绝
    const ids = all.slice(0, 500);
    if (all.length > 500 && !this._warnedIdCap) {
      this._warnedIdCap = true;
      console.warn(`[niwatori] 服务器 ${all.length} 台，超过单连接订阅上限 500：只推送前 500 台的实时更新`);
    }
    this._liveAll = Cfsm.createLiveSocket({
      scope: 'all',
      ids,
      timeoutMinutes: cfg.frontend_ws_timeout_minutes || 0,
      onSample: (msg) => this._onLiveSample(msg),
      onStatus: (ok, reason) => this._onLiveStatus(ok, reason),
      onTimeout: () => this._onLiveTimeout(),
    });
  }

  _openDetailLive(uuid) {
    if (this._liveDetail || this._paused || this._wsGaveUp) return;
    const cfg = Cfsm.getConfig() || {};
    this._liveDetailKey = String(uuid);
    this._liveDetail = Cfsm.createLiveSocket({
      scope: String(uuid),
      ids: [],
      timeoutMinutes: cfg.frontend_ws_timeout_minutes || 0,
      onSample: (msg) => this._onLiveSample(msg),
      onStatus: (ok, reason) => this._onLiveStatus(ok, reason),
      onTimeout: () => this._onLiveTimeout(),
    });
  }

  _closeSockets() {
    if (this._liveAll) { this._liveAll.close(); this._liveAll = null; }
    if (this._liveDetail) { this._liveDetail.close(); this._liveDetail = null; }
    this._liveDetailKey = null;
    this._liveConnected = false;
  }

  /** 按当前页面状态开对应的那条 WS：首页 all / 详情单台。 */
  _ensureLive() {
    if (this._paused || this._wsGaveUp) return;
    if (this._detailKey) {
      if (this._liveAll) { this._liveAll.close(); this._liveAll = null; }
      // 详情从 A 直接切到 B（改 hash / 前进后退）：旧单台 socket 必须换成 B 的订阅
      if (this._liveDetail && this._liveDetailKey !== this._detailKey) {
        this._liveDetail.close();
        this._liveDetail = null;
        this._liveDetailKey = null;
      }
      if (!this._liveDetail) this._openDetailLive(this._detailKey);
    } else {
      if (this._liveDetail) { this._liveDetail.close(); this._liveDetail = null; this._liveDetailKey = null; }
      if (this._listLoaded) this._openAllLive();
    }
  }

  /**
   * 详情页订阅：传 uuid 切到单台订阅（规则要求详情页 subscribe=<uuid>，不能 all 再过滤）；
   * 传 null 回首页订阅 all。
   */
  setDetailScope(uuid) {
    const key = uuid ? String(uuid) : null;
    if (this._detailKey === key) return;
    this._detailKey = key;
    this._ensureLive();
  }

  _onLiveSample({ serverId, ts, data }) {
    const uuid = String(serverId);
    const srv = this._servers.get(uuid);
    if (!srv) return;
    const patch = data && typeof data === 'object' ? data : null;
    if (!patch) return;
    Cfsm.mergeSample(srv, { data: patch, ts });
    this._applyLivePing(uuid, patch, ts);
    this._dirty.add(uuid);
    this.lastOk = now();
    this._scheduleFlush();
  }

  /** 上报样本里带的报告级字段 ping_* / loss_* 也用来刷新「当前值」。 */
  _applyLivePing(uuid, patch, ts) {
    const hasPing = Cfsm.PROBE_KINDS.some((k) => (`ping_${k}` in patch));
    const hasLoss = Cfsm.PROBE_KINDS.some((k) => (`loss_${k}` in patch));
    if (!hasPing && !hasLoss) return;
    if (!this._servers.has(String(uuid))) return;
    const nodeId = this._idFor(String(uuid));
    const tsSec = tsToSec(ts);
    if (hasPing) {
      const pm = this.ping.get(nodeId) || new Map();
      const hist = this.pingHist.get(nodeId) || new Map();
      Cfsm.PROBE_KINDS.forEach((kind, i) => {
        if (!(`ping_${kind}` in patch)) return;
        const raw = patch[`ping_${kind}`];
        if (raw === false) return;
        const lat = raw == null || raw === '' ? null : Number(raw);
        const latency = Number.isFinite(lat) ? lat : null;
        const cur = pm.get(i + 1);
        if (!cur || cur.ts <= tsSec) pm.set(i + 1, { latency, ts: tsSec });
        const arr = hist.get(i + 1) || [];
        if (!arr.length || arr[arr.length - 1][0] < tsSec) arr.push([tsSec, latency]);
        while (arr.length > 40) arr.shift();
        hist.set(i + 1, arr);
      });
      if (pm.size) {
        this.ping.set(nodeId, pm);
        this._netHistPush(nodeId, pm);
      }
      if (hist.size) this.pingHist.set(nodeId, hist);
    }
    if (hasLoss) {
      const lm = this.lossByNode.get(nodeId) || {};
      Cfsm.PROBE_KINDS.forEach((kind, i) => {
        if (!(`loss_${kind}` in patch)) return;
        const raw = patch[`loss_${kind}`];
        if (raw === false || raw == null) return;
        const lv = Number(raw);
        if (Number.isFinite(lv)) lm[i + 1] = Math.max(0, Math.min(100, lv));
      });
      this.lossByNode.set(nodeId, lm);
    }
  }

  /** 渲染节流：WS 高频样本合并后最多每 1 秒落地一次（首页渲染 ≤1 次/秒）。 */
  _scheduleFlush() {
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this._flushDirty();
    }, 1000);
  }

  _flushDirty() {
    if (this._paused || !this._dirty.size) return;
    const dirty = [...this._dirty];
    this._dirty.clear();
    for (const uuid of dirty) {
      if (this._servers.has(uuid)) this._upsertNode(uuid);
      else this.nodes = this.nodes.filter((n) => n.uuid !== uuid);
    }
    this._aggregate();
    this._emit();
  }

  _startAging() {
    if (this._agingTimer || typeof setTimeout !== 'function') return;
    const tick = () => {
      this._agingTimer = null;
      if (this._paused) return;
      // 纯本地时钟：让「在线 / 离线多久」随时间走（不发任何网络请求）
      this._rebuildNodes();
      this._aggregate();
      this._emit();
      this._agingTimer = setTimeout(tick, 30000);
    };
    this._agingTimer = setTimeout(tick, 30000);
  }

  _stopAging() {
    if (this._agingTimer) { clearTimeout(this._agingTimer); this._agingTimer = null; }
  }

  _onLiveTimeout() {
    // 站点设置了 frontend_ws_timeout_minutes：到点主动断开并问访客要不要继续
    if (typeof document === 'undefined' || document.getElementById('ws-timeout')) return;
    if (this._wsGaveUp) return;
    const box = document.createElement('div');
    box.id = 'ws-timeout';
    box.className = 'ws-timeout';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '实时连接超时');
    box.innerHTML = '<p>实时连接已达到时限并断开，是否继续接收实时更新？</p>'
      + '<div class="ws-actions"><button type="button" class="ws-yes">继续</button>'
      + '<button type="button" class="ws-no">关闭</button></div>';
    document.body.appendChild(box);
    const yesBtn = box.querySelector('.ws-yes');
    const noBtn = box.querySelector('.ws-no');
    const dismiss = () => {
      box.remove();
      this._wsGaveUp = true;
      this._closeSockets();
    };
    yesBtn.addEventListener('click', () => {
      box.remove();
      if (this._detailKey) this._liveDetail?.reopen(); else this._liveAll?.reopen();
    });
    noBtn.addEventListener('click', dismiss);
    // 键盘可用：默认聚焦「继续」，Tab 在两个按钮间循环，Esc = 关闭（不再静默重连）
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      if (e.key === 'Tab') {
        e.preventDefault(); e.stopPropagation();
        (document.activeElement === yesBtn ? noBtn : yesBtn).focus();
      }
    });
    setTimeout(() => { try { yesBtn.focus({ preventScroll: true }); } catch { /* 老浏览器 */ } }, 0);
  }

  /* ---------------- 聚合 ---------------- */

  _aggregate() {
    const online = this.nodes.filter((n) => n.online);
    const fresh = (v) => v && this._age(v.ts) <= CONF.maxPingAge;
    const tasks = new Map();
    for (const [tid, name] of Object.entries(this.probes)) {
      const id = Number(tid);
      const per = [];
      let freshCount = 0;
      for (const n of online) {
        const v = this.ping.get(n.id)?.get(id);
        if (!fresh(v)) continue;
        freshCount++;
        if (v.latency != null) per.push({ node: n, latency: v.latency });
      }
      per.sort((a, b) => a.latency - b.latency);
      const losses = [];
      for (const n of online) {
        const l = this.lossByNode.get(n.id)?.[tid];
        if (l != null) losses.push(l);
      }
      // 8 条线路的名字固定保留（CFSM 窗口里还没数据的线路不该被当成幽灵删掉）
      if (!freshCount && !losses.length) continue;
      tasks.set(id, {
        id, name, per, n: freshCount,
        avg: per.length ? per.reduce((s, x) => s + x.latency, 0) / per.length : null,
        best: per[0] || null,
        worst: per[per.length - 1] || null,
        loss: losses.length ? losses.reduce((s, x) => s + x, 0) / losses.length : null,
      });
    }
    this.tasks = tasks;
    this._netStats();
  }

  _netStats() {
    const rows = [];
    for (const n of this.nodes) {
      if (!n.online) continue;
      const m = this.ping.get(n.id);
      if (!m) continue;
      const lats = [];
      let freshCount = 0;
      for (const v of m.values()) {
        if (this._age(v.ts) > CONF.maxPingAge) continue;
        freshCount++;
        if (v.latency != null) lats.push(v.latency);
      }
      if (!freshCount) continue;
      const avg = lats.length ? lats.reduce((s, x) => s + x, 0) / lats.length : null;
      const lossMap = this.lossByNode.get(n.id) || {};
      const lv = Object.values(lossMap).filter((x) => x != null);
      const loss = lv.length ? lv.reduce((s, x) => s + x, 0) / lv.length : 0;
      rows.push({
        node: n, name: n.name, avg, loss, n: freshCount,
        hist: this.netHist.get(n.id) || [],
        score: (avg == null ? 9999 : avg) * (1 + loss / 100 * 4),
      });
    }
    rows.sort((a, b) => b.score - a.score);
    rows.forEach((r, i) => { r.rank = i + 1; });
    this.netRank = rows;
    const prev = this.worst;
    this.worst = rows[0] || null;
    this._pickHotTop();
    const at = now();
    if (this.worst && prev && prev.node.id !== this.worst.node.id) {
      if (at - this._lastWorstAt > CONF.worstMinGap || this.worst.score > 250) {
        this._lastWorstAt = at;
        this.worstChange = { at, from: prev.name, row: this.worst };
      }
    }
    return rows;
  }

  /* ---------------- 便利访问器 ---------------- */

  get onlineCount() { return this.nodes.filter((n) => n.online).length; }
  get hotCount() { return this.nodes.filter((n) => this.isAggressive(n)).length; }
  get worstNodeId() { return this.worst?.node?.id ?? null; }

  _pickHotTop() {
    const cap = CONF.hotMax;
    if (!cap) { this._hotTop = null; return; }
    const load = (n) => Math.max(n.metrics?.cpu || 0, this.memPct(n));
    const worstId = this.worst?.node?.id ?? null;
    const cand = this.nodes.filter((n) => n.online && n.metrics && (this.isHot(n) || n.id === worstId));
    cand.sort((a, b) => load(b) - load(a));
    this._hotTop = new Set(cand.slice(0, cap).map((n) => n.id));
  }
  isHot(n) {
    if (!n.online || !n.metrics) return false;
    return (n.metrics.cpu || 0) > CONF.hotCpu || this.memPct(n) > CONF.hotMem;
  }
  isAggressive(n) {
    if (!n.online) return false;
    if (this._hotTop) return this._hotTop.has(n.id);
    return this.isHot(n) || (this.worstNodeId != null && n.id === this.worstNodeId);
  }
  memPct(n) {
    const m = n.metrics; if (!m || !m.mem_total) return 0;
    return m.mem_used / m.mem_total * 100;
  }
  diskPct(n) {
    const m = n.metrics; if (!m || !m.disk_total) return 0;
    return m.disk_used / m.disk_total * 100;
  }
  nodeById(id) { return this.nodes.find((n) => String(n.id) === String(id)) || null; }
  nodeByUuid(uuid) { return this.nodes.find((n) => String(n.uuid) === String(uuid)) || null; }
  netRowById(id) { return this.netRank.find((r) => r.node.id === id) || null; }

  /* ---------------- 时间范围 / 详情 ---------------- */

  /** 详情可选时间范围：CFSM 的 /api/history/all 只认固定档位（1 / 6 / 24 / 168 小时）。 */
  ranges() {
    const maxHours = Math.max(1, Math.round(this.historyDays)) * 24;
    const list = [
      { label: '1 小时', hours: 1, points: 60 },
      { label: '6 小时', hours: 6, points: 120 },
      { label: '24 小时', hours: 24, points: 180 },
      { label: '7 天', hours: 168, points: 168 },
    ];
    const ok = list.filter((r) => r.hours <= maxHours);
    return ok.length ? ok : [{ label: '24 小时', hours: 24, points: 180 }];
  }

  /**
   * 进入详情时刷新单台资料（GET /api/server?id=）：60 秒内已经拿过就跳过。
   * 深链的 ensureServer 已把这个时间戳写好；列表点进详情第一次会补一次；切时间范围不再重复拉。
   */
  async ensureDetailServer(uuid, signal = null) {
    const key = String(uuid || '');
    if (!key) return;
    if ((this._serverFetched.get(key) || 0) && Date.now() - (this._serverFetched.get(key) || 0) < 60000) return;
    await this.refreshDetailServer(key, signal);
  }

  /**
   * 节点详情历史：只查 GET /api/history/all?id=&hours=（按「节点+窗口」缓存 60s）。
   * 当前指标由 WS 实时更新，这里不再顺带 /api/server?id=。
   */
  async nodeDetail(id, { hours = 24, points = 180, force = false, signal = null } = {}) {
    const node = this.nodeById(id);
    if (!node || !node.uuid) throw new Error('节点不在列表里');
    const uuid = String(node.uuid);
    let h = Number(hours);
    if (!Cfsm.ALLOWED_HOURS.includes(h)) h = 24;
    if (h > 24 && this.historyDays < 2) h = 24;     // 未登录只能查 ≤24h
    const key = `${id}:${h}`;
    const c = this.detailCache.get(key);
    if (!force && c && now() - c.t < 60) return c.data;

    const sig = signal || this._abort?.signal || null;
    const rows = await Cfsm.fetchHistory(uuid, h, sig);
    const d = Cfsm.mapHistory(rows, Cfsm.probeNames());
    d.note = '';
    this._cacheDetail(key, d);
    return d;
  }

  /** 某条探测线路在各在线节点上的 2 小时序列（来自 servers[].ping 窗口，不发任何请求）。 */
  taskSeries(taskId) {
    const tid = Number(taskId);
    const out = [];
    for (const n of this.nodes) {
      if (!n.online) continue;
      const hist = this.pingHist.get(n.id)?.get(tid);
      if (!Array.isArray(hist) || !hist.length) continue;
      out.push({ node: n, pts: hist, last: hist[hist.length - 1]?.[1] ?? null });
    }
    const score = (x) => (x.last == null ? 1e9 : x.last);
    out.sort((a, b) => score(b) - score(a));
    return out;
  }

  _cacheDetail(key, data) {
    this.detailCache.set(key, { t: now(), data });
    while (this.detailCache.size > 24) {
      this.detailCache.delete(this.detailCache.keys().next().value);
    }
  }
}
