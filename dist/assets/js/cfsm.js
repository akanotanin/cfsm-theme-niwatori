// CF-Server-Monitor 适配层：站点配置 / 鉴权与 Turnstile / WebSocket 实时 / 字段映射。
//
// 这个主题只面向 CF-Server-Monitor（CFSM）的第三方主题接口：
//   GET  /api/config          （整页只请求一次）
//   GET  /api/servers         （首页首次一次）
//   GET  /api/server?id=      （详情页 / 深链）
//   GET  /api/history/all?id=&hours= （详情页图表，切范围时请求）
//   WS   /api/ws?subscribe=all|<uuid>
//   POST /api/theme_options   （站长保存主题设置）
// 其余路径一概不走；实时数据只走 WebSocket，不做 REST 轮询。

export const PROBE_KINDS = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];
export const ALLOWED_HOURS = [0.167, 0.5, 1, 6, 12, 24, 48, 96, 168];

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;
const ONLINE_WINDOW_MS = 5 * 60 * 1000;
const JWT_KEY = 'jwt_token';
const TURNSTILE_TOKEN_KEY = 'turnstile_token';
const TURNSTILE_VERIFIED_KEY = 'turnstile_verified';
const TURNSTILE_RELOAD_KEY = 'cfsm_turnstile_reload_at';

const readStorage = (key) => {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
};
const writeStorage = (key, value) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* 隐私模式：记不住就算了 */ }
};
export const storedJwt = () => readStorage(JWT_KEY);
export const storedTurnstileToken = () => readStorage(TURNSTILE_TOKEN_KEY);
export const storedTurnstileVerified = () => readStorage(TURNSTILE_VERIFIED_KEY);

/** 运行时 API 根：Worker 会在送主题 HTML 时注入 `<meta name="apiBase">`。 */
export function apiBase() {
  let fromMeta = '';
  try {
    fromMeta = (document.querySelector('meta[name="apiBase"]')?.content || '').trim();
  } catch { fromMeta = ''; }
  const parts = String(fromMeta || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length > 1 && !apiBaseWarned) {
    apiBaseWarned = true;
    console.warn(`[niwatori] meta apiBase 配置了 ${parts.length} 个地址：本主题目前只支持单个后端，使用第一个 ${parts[0]}`);
  }
  const base = (parts[0] || (typeof location !== 'undefined' ? location.origin : ''));
  return String(base).replace(/\/+$/, '');
}
let apiBaseWarned = false;
export function wsBase() { return apiBase().replace(/^http/i, 'ws'); }
export function isSameOriginApi() {
  try { return new URL(apiBase()).origin === location.origin; } catch { return true; }
}
/** 后台登录地址（主题不实现登录页，所有「去登录」都跳这里）。 */
export function adminUrl() { return `${apiBase()}/admin#/admin`; }

/** 国旗：CFSM 的静态目录 `/flags/<小写>.svg`（TW 沿用官方映射落到 cn.svg）。 */
export function flagSrc(code) {
  const lower = String(code || '').trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(lower)) return '';
  const file = lower === 'tw' ? 'cn' : lower;
  return `${apiBase()}/flags/${file}.svg`;
}

export function authHeaders(extra = {}) {
  const headers = { ...extra };
  const jwt = storedJwt();
  if (jwt) headers.Authorization = `Bearer ${jwt}`;
  const verified = storedTurnstileVerified();
  if (verified) headers['X-Turnstile-Verified'] = verified;
  const token = storedTurnstileToken();
  if (token) headers['X-Turnstile-Token'] = token;
  return headers;
}

/** 浏览器时钟 - 服务器时钟（秒），从响应 Date 头估计（给窗口样本的新鲜度判定用）。 */
let clockSkew = null;
export function serverSkew() { return clockSkew; }

let redirecting = false;
function redirectToAdmin() {
  if (redirecting || typeof location === 'undefined') return;
  redirecting = true;
  if (location.pathname.startsWith('/admin')) return;
  location.assign(adminUrl());
}

/**
 * 最底层 fetch：拼 apiBase、带鉴权头、超时、401/403 处理。
 * 返回解析后的 JSON（CFSM 的响应体就是载荷本身，没有统一外层壳）。
 */
export async function cfsmFetch(path, options = {}) {
  const {
    method = 'GET', body, timeoutMs = 12000, signal = null,
    redirectOn401 = true, raw = false,
  } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const headers = authHeaders(body !== undefined ? { 'Content-Type': 'application/json' } : {});
  let res;
  try {
    res = await fetch(`${apiBase()}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (err) {
    if (signal && signal.aborted) {
      const e = new Error('aborted'); e.name = 'AbortError'; throw e;
    }
    throw Object.assign(new Error('请求超时或网络错误'), { status: 0, cause: err });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }

  const dh = res.headers.get('date');
  if (dh) {
    const srv = Date.parse(dh);
    if (Number.isFinite(srv)) {
      const age = Number(res.headers.get('age') || 0) || 0;
      const sk = (Date.now() - srv) / 1000 - age;
      if (Math.abs(sk) < 86400) clockSkew = sk;
    }
  }

  if (raw) return res;

  let data = null;
  try { data = await res.json(); } catch { data = null; }

  if (res.status === 401) {
    writeStorage(JWT_KEY, '');
    if (redirectOn401) redirectToAdmin();
    throw Object.assign(new Error('需要登录'), { status: 401 });
  }
  if (res.status === 403) {
    writeStorage(TURNSTILE_TOKEN_KEY, '');
    writeStorage(TURNSTILE_VERIFIED_KEY, '');
    // Turnstile 的 X-Turnstile-Verified 约 1 小时过期：清掉缓存后整页重走一次验证门
    // （reload 后 /api/config 回 verified:false → 验证门 → 新凭证；官方前端同款做法）。
    // ★ 保留 snapshot（别把站点配置 / turnstile_site_key / 线路名丢掉）。
    if (snapshot && snapshot.turnstile_enabled && typeof location !== 'undefined' && !redirecting) {
      let last = 0;
      try { last = Number(sessionStorage.getItem(TURNSTILE_RELOAD_KEY) || 0) || 0; } catch { last = 0; }
      if (Date.now() - last > 10000) {         // 10s 内的重复 403 不再刷新，避免死循环
        try { sessionStorage.setItem(TURNSTILE_RELOAD_KEY, String(Date.now())); } catch { /* 隐私模式 */ }
        redirecting = true;
        location.reload();
        await new Promise(() => { /* 等页面卸载 */ });
      }
    }
    throw Object.assign(new Error('人机验证已失效，请刷新页面重新验证'), { status: 403 });
  }
  if (!res.ok) {
    const message = (data && typeof data === 'object' && (data.error || data.message)) || `请求失败（HTTP ${res.status}）`;
    throw Object.assign(new Error(String(message)), { status: res.status });
  }
  if (data && typeof data === 'object' && typeof data.turnstile_verified === 'string') {
    writeStorage(TURNSTILE_VERIFIED_KEY, data.turnstile_verified);
    writeStorage(TURNSTILE_TOKEN_KEY, '');
  }
  return data;
}

/* ------------------------------------------------------------------ 站点配置 */

function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const text = (v, fallback = '') => (typeof v === 'string' ? v : fallback);
  const flag = (v) => v === true || v === 'true' || v === 1;
  const pref = text(r.preferred_theme, 'auto').toLowerCase();
  const numOr = (v, d, min = 0, max = Infinity) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : d;
  };
  return {
    version: text(r.version),
    is_public: flag(r.is_public),
    authorization: flag(r.authorization),
    turnstile_enabled: flag(r.turnstile_enabled),
    turnstile_login_enabled: flag(r.turnstile_login_enabled),
    turnstile_site_key: text(r.turnstile_site_key),
    site_title: text(r.site_title),
    preferred_theme: pref === 'dark' || pref === 'light' ? pref : 'auto',
    theme_options: r.theme_options && typeof r.theme_options === 'object' && !Array.isArray(r.theme_options)
      ? r.theme_options : {},
    custom_ct_name: text(r.custom_ct_name, '电信'),
    custom_cu_name: text(r.custom_cu_name, '联通'),
    custom_cm_name: text(r.custom_cm_name, '移动'),
    custom_bd_name: text(r.custom_bd_name, 'BGP'),
    node_1_name: text(r.node_1_name, 'Node 1'),
    node_2_name: text(r.node_2_name, 'Node 2'),
    node_3_name: text(r.node_3_name, 'Node 3'),
    node_4_name: text(r.node_4_name, 'Node 4'),
    frontend_ws_timeout_minutes: numOr(r.frontend_ws_timeout_minutes, 0, 0, 1440),
    long_history_points: numOr(r.long_history_points, 120, 1, 10000),
    verified: flag(r.verified),
    turnstile_verified: typeof r.turnstile_verified === 'string' ? r.turnstile_verified : null,
  };
}

let snapshot = null;
let inflight = null;

/** 取站点配置（整页只请求一次；失败抛错，调用方按场景回落）。 */
export async function loadConfig(force = false) {
  if (snapshot && !force) return snapshot;
  if (!inflight) {
    inflight = cfsmFetch('/api/config', { redirectOn401: false })
      .then((raw) => normalizeConfig(raw))
      .finally(() => { inflight = null; });
  }
  snapshot = await inflight;
  return snapshot;
}
export function getConfig() { return snapshot; }
export function patchThemeOptions(options) {
  if (!snapshot) return;
  snapshot = { ...snapshot, theme_options: options };
}
/** Turnstile 回调：记下一次性 token，带它再问一次 /api/config 拿加密凭证。 */
export async function verifyTurnstile(token) {
  writeStorage(TURNSTILE_TOKEN_KEY, token);
  try {
    const raw = await cfsmFetch('/api/config', { redirectOn401: false });
    snapshot = normalizeConfig(raw);
    return snapshot.verified === true || Boolean(storedTurnstileVerified());
  } catch {
    writeStorage(TURNSTILE_TOKEN_KEY, '');
    return false;
  }
}
/** 保存主题设置：整对象覆盖，必须与读到的 theme_options 合并（保住内置主题的键）。 */
export async function saveThemeOptions(nextOptions) {
  const data = await cfsmFetch('/api/theme_options', {
    method: 'POST',
    body: { theme_options: nextOptions },
    timeoutMs: 15000,
    redirectOn401: false,
  });
  const saved = data && typeof data === 'object' && data.theme_options && typeof data.theme_options === 'object'
    ? data.theme_options : nextOptions;
  patchThemeOptions(saved);
  return saved;
}

export function probeNames(cfg = snapshot) {
  const c = cfg || {};
  return {
    ct: c.custom_ct_name || '电信',
    cu: c.custom_cu_name || '联通',
    cm: c.custom_cm_name || '移动',
    bd: c.custom_bd_name || 'BGP',
    node_1: c.node_1_name || 'Node 1',
    node_2: c.node_2_name || 'Node 2',
    node_3: c.node_3_name || 'Node 3',
    node_4: c.node_4_name || 'Node 4',
  };
}

/* ------------------------------------------------------------------ 接口封装 */

export async function fetchServers(signal = null) {
  const data = await cfsmFetch('/api/servers', { timeoutMs: 15000, signal });
  return data && typeof data === 'object' ? data : { servers: [] };
}
export async function fetchServer(id, signal = null) {
  const data = await cfsmFetch(`/api/server?id=${encodeURIComponent(id)}`, { timeoutMs: 15000, signal });
  return data && typeof data === 'object' ? data : null;
}
export async function fetchHistory(id, hours, signal = null) {
  const h = ALLOWED_HOURS.includes(Number(hours)) ? Number(hours) : 24;
  const data = await cfsmFetch(`/api/history/all?id=${encodeURIComponent(id)}&hours=${h}`, {
    timeoutMs: 30000, signal, redirectOn401: false,
  });
  return Array.isArray(data) ? data : [];
}

/* ------------------------------------------------------------------ WS 实时 */

/**
 * CFSM 的实时通道：首页 subscribe=all（建连后必须发 subscribe 消息带 uuid 列表），
 * 详情页 subscribe=<uuid>。断线指数退避重连（1s→30s，最多 10 次）；
 * 页面隐藏由调用方负责关闭，回前台先补一次 REST 再重连。
 */
export function createLiveSocket({
  scope = 'all', ids = [], timeoutMinutes = 0, onSample, onStatus, onTimeout,
} = {}) {
  let ws = null;
  let manualClose = false;
  let closedByUser = false;
  let reconnectTimer = null;
  let reconnectDelay = 1000;
  let reconnectAttempts = 0;
  let lifetimeTimer = null;
  let stableTimer = null;
  const MAX_DELAY = 30000;
  const MAX_ATTEMPTS = 10;
  // 连接稳定存活 30s 才把「连续失败次数 / 退避」清零；open 后立刻被服务端关掉（1008 等）
  // 也要累计次数并退避，不能变成固定 1 秒的死循环（铁律 7）。
  const STABLE_MS = 30000;
  const FATAL_CODES = new Set([1008, 4401, 4403, 4404]);

  const clearLifetime = () => {
    if (lifetimeTimer) { clearTimeout(lifetimeTimer); lifetimeTimer = null; }
  };
  const clearStable = () => {
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
  };

  const scheduleReconnect = () => {
    if (manualClose || closedByUser || reconnectTimer) return;
    if (reconnectAttempts >= MAX_ATTEMPTS) {
      onStatus?.(false, 'max reconnect attempts reached');
      return;
    }
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_DELAY);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      reconnectAttempts += 1;
      connect();
    }, delay);
  };

  function connect() {
    manualClose = false;
    let socket;
    try {
      const url = new URL(`${wsBase()}/api/ws`);
      url.searchParams.set('subscribe', scope);
      const jwt = storedJwt();
      if (jwt && !isSameOriginApi()) url.searchParams.set('token', jwt);
      socket = new WebSocket(url.toString());
    } catch (e) {
      onStatus?.(false, 'WebSocket not supported');
      return;
    }
    ws = socket;

    socket.addEventListener('open', () => {
      if (socket !== ws || manualClose) { try { socket.close(); } catch { /* noop */ } return; }
      try {
        socket.send(JSON.stringify({ type: 'subscribe', scope, ids: Array.isArray(ids) ? ids : [] }));
      } catch { /* noop */ }
      onStatus?.(true, 'connected');
      clearStable();
      stableTimer = setTimeout(() => {
        stableTimer = null;
        reconnectDelay = 1000;
        reconnectAttempts = 0;
      }, STABLE_MS);
      clearLifetime();
      if (timeoutMinutes > 0) {
        lifetimeTimer = setTimeout(() => {
          if (socket !== ws) return;
          lifetimeTimer = null;
          manualClose = true;
          try { socket.close(1000, 'connection lifetime exceeded'); } catch { /* noop */ }
          try { socket.close(); } catch { /* noop */ }
          onTimeout?.();
        }, timeoutMinutes * 60 * 1000);
      }
    });

    socket.addEventListener('message', (event) => {
      if (socket !== ws) return;
      let msg = null;
      try { msg = typeof event.data === 'string' ? JSON.parse(event.data) : null; } catch { return; }
      if (!msg || msg.type !== 'batchUpdate') return;
      for (const update of Array.isArray(msg.updates) ? msg.updates : []) {
        if (!update || !update.serverId) continue;
        for (const sample of Array.isArray(update.samples) ? update.samples : []) {
          if (!sample || typeof sample !== 'object') continue;
          const data = sample.data || sample.payload || sample.metrics;
          if (!data || typeof data !== 'object') continue;
          onSample?.({ serverId: String(update.serverId), ts: sample.ts || sample.timestamp || msg.ts, data });
        }
      }
    });

    socket.addEventListener('close', (event) => {
      if (socket !== ws) return;
      ws = null;
      clearLifetime();
      clearStable();
      const code = Number(event && event.code) || 0;
      if (FATAL_CODES.has(code)) {
        // 服务端明确拒绝（订阅无效 / 认证失败 / 服务器数超过订阅上限）：不再重连
        manualClose = true;
        onStatus?.(false, `fatal:${code}`);
        return;
      }
      onStatus?.(false, event.reason || `close:${code}`);
      scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      if (socket !== ws) return;
      onStatus?.(false, 'error');
      try { socket.close(); } catch { /* noop */ }
    });
  }

  const close = () => {
    closedByUser = true;
    manualClose = true;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    clearLifetime();
    clearStable();
    try { ws?.close(1000, 'client closed'); } catch { /* noop */ }
    ws = null;
  };
  const reopen = () => {
    closedByUser = false;
    manualClose = false;
    reconnectDelay = 1000;
    reconnectAttempts = 0;
    clearStable();
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    try { ws?.close(); } catch { /* noop */ }
    ws = null;
    connect();
  };

  connect();
  return { close, reopen, reconnect: reopen };
}

/* ------------------------------------------------------------------ 数据映射 */

const num = (v) => {
  if (v === null || v === undefined || v === '' || v === false) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const str = (v) => (v === null || v === undefined ? '' : String(v));
const optNum = (v) => {
  if (v === null || v === undefined || v === '' || v === false) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 稳定的数字 id（与节点顺序无关；同一 uuid 在任何客户端得到同一个 id）。 */
export function hashNodeId(uuid) {
  const s = String(uuid || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 0x7fffffff || 1;
}

function loadTuple(v) {
  const parts = str(v).trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return [0, 0, 0];
  return parts;
}
function trafficMode(v) {
  switch (str(v).trim().toLowerCase()) {
    case 'dl': return 'down';
    case 'ul': return 'up';
    case 'max': return 'max';
    default: return 'sum';
  }
}
function monthUsage(mode, rx, tx) {
  if (mode === 'down') return rx;
  if (mode === 'up') return tx;
  if (mode === 'max') return Math.max(rx, tx);
  return rx + tx;
}

/** CFSM `Server` → 主题内部统一形状的 Node。 */
export function mapServer(server, id, nowMs = Date.now()) {
  const s = server && typeof server === 'object' ? server : {};
  const lastUpdated = num(s.last_updated) || num(s.timestamp);
  const online = lastUpdated > 0 && nowMs - lastUpdated < ONLINE_WINDOW_MS;
  const bootMs = num(s.boot_time);
  const uptime = bootMs > 0 ? Math.max(0, (nowMs - bootMs) / 1000) : 0;
  const rx = num(s.net_rx);
  const tx = num(s.net_tx);
  const monthRx = num(s.net_rx_monthly);
  const monthTx = num(s.net_tx_monthly);
  const mode = trafficMode(s.traffic_calc_type);
  const monthUsed = monthUsage(mode, monthRx, monthTx);
  const ramTotal = num(s.ram_total);
  const diskTotal = num(s.disk_total);
  const hasMetrics = lastUpdated > 0 || num(s.cpu) > 0 || ramTotal > 0;
  const region = str(s.region).trim().toUpperCase();

  return {
    id,
    uuid: str(s.id),
    name: str(s.name) || '未命名节点',
    sort: num(s.sort_order),
    public: true,
    online,
    country: /^[A-Z]{2}$/.test(region) ? region : '',
    os: str(s.os),
    virt: '',
    arch: str(s.arch),
    kernel: str(s.kernel_version),
    cpu_name: str(s.cpu_info),
    cpu_cores: num(s.cpu_cores),
    mem_total: ramTotal * MB,
    swap_total: num(s.swap_total) * MB,
    disk_total: diskTotal * MB,
    public_remark: '',
    group: str(s.server_group),
    metrics: hasMetrics ? {
      uptime,
      cpu: num(s.cpu),
      load: loadTuple(s.load_avg),
      mem_total: ramTotal * MB,
      mem_used: num(s.ram_used) * MB,
      swap_total: num(s.swap_total) * MB,
      swap_used: num(s.swap_used) * MB,
      disk_total: diskTotal * MB,
      disk_used: num(s.disk_used) * MB,
      net_rx: num(s.net_in_speed),
      net_tx: num(s.net_out_speed),
      net_total_rx: rx,
      net_total_tx: tx,
      tcp: optNum(s.tcp_conn),
      udp: optNum(s.udp_conn),
      procs: optNum(s.processes),
    } : null,
    last_seen: lastUpdated > 0 ? Math.floor(lastUpdated / 1000) : 0,
    last_seen_ago: lastUpdated > 0 ? Math.max(0, Math.floor((nowMs - lastUpdated) / 1000)) : null,
    month_rx: monthRx,
    month_tx: monthTx,
    month_used: monthUsed,
    traffic_limit: Math.max(0, num(s.traffic_limit)) * GB,
    traffic_base: 1024,
    day_rx: null,
    day_tx: null,
  };
}

/** 增量样本里属于站长配置 / 身份的键：不允许被上报样本覆盖。 */
const PROTECTED_KEYS = new Set([
  'id', 'name', 'server_group', 'tags', 'sort_order', 'is_hidden', 'price', 'billing_cycle',
  'auto_renewal', 'currency', 'expire_date', 'traffic_limit', 'traffic_calc_type', 'reset_day',
  'note', 'created_at', 'updated_at',
]);
/** 把一条 batchUpdate 样本合并进服务器记录（增量：缺字段保留旧值）。 */
export function mergeSample(server, sample) {
  const patch = sample && (sample.data || sample.payload || sample.metrics);
  if (patch && typeof patch === 'object') {
    for (const [key, value] of Object.entries(patch)) {
      if (!PROTECTED_KEYS.has(key)) server[key] = value;
    }
  }
  const ts = num(sample && (sample.ts || sample.timestamp));
  if (ts > 0 && ts > num(server.last_updated)) server.last_updated = ts;
}

/** CFSM `/api/history/all` 行 → { metrics, ping, probes, loss }（内部统一口径）。 */
export function mapHistory(rows, names) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  const sorted = list.slice().sort((a, b) => num(a.timestamp) - num(b.timestamp));
  const metrics = sorted.map((row) => ({
    ts: num(row.timestamp) / 1000,
    cpu: num(row.cpu),
    mem_used: num(row.ram_used) * MB,
    disk_used: num(row.disk_used) * MB,
    net_rx: num(row.net_in_speed),
    net_tx: num(row.net_out_speed),
    tcp: optNum(row.tcp_conn),
    udp: optNum(row.udp_conn),
    procs: optNum(row.processes),
  }));
  const ping = [];
  const probes = {};
  const loss = {};
  PROBE_KINDS.forEach((kind, index) => {
    const taskId = index + 1;
    const pingKey = `ping_${kind}`;
    const lossKey = `loss_${kind}`;
    const present = sorted.some((row) => (pingKey in row) && row[pingKey] !== false);
    if (!present) return;
    probes[String(taskId)] = names[kind] || `线路 ${taskId}`;
    let lossSum = 0;
    let lossCount = 0;
    for (const row of sorted) {
      if (!(pingKey in row) || row[pingKey] === false) continue;
      const raw = row[pingKey];
      const latency = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
      const lv = row[lossKey];
      const bucketLoss = typeof lv === 'number' && Number.isFinite(lv) ? lv : undefined;
      // ts 用秒（图表会 ×1000 成毫秒；直接塞毫秒会让横轴跑到几万年后、刻度全 00:00）
      ping.push({
        task_id: taskId,
        ts: num(row.timestamp) / 1000,
        latency,
        ...(bucketLoss !== undefined ? { loss: bucketLoss } : {}),
      });
      if (bucketLoss !== undefined && latency !== undefined) {
        lossSum += bucketLoss;
        lossCount += 1;
      }
    }
    if (lossCount > 0) {
      const avg = Math.round((lossSum / lossCount) * 10) / 10;
      if (avg > 0) loss[String(taskId)] = avg;
    }
  });
  return { metrics, ping, probes, loss };
}
