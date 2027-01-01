// CFSM 最小模拟后端（开发 / 本地预览 / 验收脚本共用）：静态伺服 dist/ + 白名单 API + 最小 WebSocket。
//
// 用法：
//   node scripts/mock-cfsm.mjs [port=18099]      # 起一个本地模拟站，浏览器打开打印的地址
//   CFSM_FLAGS_DIR=<cf-server-monitor/public/flags> node scripts/mock-cfsm.mjs
//
// 也可以作为模块 import：startMockServer({ port }) 返回 { server, state, log, sockets, broadcastBatch, close }。
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolvePath(fileURLToPath(new URL('..', import.meta.url)));
const DIST = resolvePath(join(ROOT, 'dist'));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export const ID_A = '11111111-1111-4111-8111-111111111111';
export const ID_B = '22222222-2222-4222-8222-222222222222';
export const ID_C = '33333333-3333-4333-8333-333333333333';

export function makeServers(now = Date.now()) {
  const step = Math.round((2 * 3600_000) / 20);
  const winTs = Array.from({ length: 20 }, (_, i) => now - (19 - i) * step);
  const base = (over) => ({
    tags: '',
    auto_renewal: '0',
    is_hidden: '0',
    load_avg: '0.10 0.20 0.30',
    swap_total: 1024, swap_used: 64,
    processes: 180, tcp_conn: 24, udp_conn: 6,
    ping_ct: 43, ping_cu: 52, ping_cm: 61, ping_bd: 88,
    ping_node_1: 31, ping_node_2: 0,
    loss_ct: 0, loss_cu: 0, loss_cm: 0, loss_bd: 0,
    loss_node_1: 0, loss_node_2: 0,
    cpu_cores: 2, cpu_info: 'Intel Xeon E5', arch: 'x86_64',
    os: 'Debian GNU/Linux 12 (bookworm)', kernel_version: '6.8.0-57-generic',
    agent_version: '1.3.1', traffic_calc_type: 'total', reset_day: 1, report_interval: 60,
    ping: winTs.map((ts, i) => ({ ts, ct: 41 + i, cu: 52 + i, cm: 61 + i, bd: 88 + i, node_1: 30 + (i % 4) })),
    loss: winTs.map((ts, i) => ({ ts, ct: 0, cu: i === 0 ? 0 : 33, cm: 0, bd: 0, node_1: 0 })),
    ...over,
  });
  return [
    base({
      id: ID_A, name: '东京一', server_group: '日本', region: 'JP', sort_order: 1,
      price: '30.00', currency: '¥', billing_cycle: 'month', expire_date: '2027-01-15', traffic_limit: '1024',
      cpu: 23.4, ram_total: 2048, ram_used: 1024, disk_total: 40960, disk_used: 10240,
      net_in_speed: 524288, net_out_speed: 131072,
      net_rx: 1099511627776, net_tx: 274877906944,
      net_rx_monthly: 322122547200, net_tx_monthly: 107374182400,
      boot_time: String(now - 400000 * 1000),
      last_updated: now - 10_000, timestamp: now - 10_000,
    }),
    base({
      id: ID_B, name: '大阪二', server_group: '日本', region: 'JP', sort_order: 2,
      price: '12.5', currency: '$', billing_cycle: 'year', expire_date: '2026-06-30', traffic_limit: '2048',
      cpu: 8.2, ram_total: 1024, ram_used: 512, disk_total: 20480, disk_used: 5120,
      net_in_speed: 262144, net_out_speed: 65536,
      net_rx: 549755813888, net_tx: 137438953472,
      net_rx_monthly: 107374182400, net_tx_monthly: 53687091200,
      boot_time: String(now - 200000 * 1000),
      last_updated: now - 20_000, timestamp: now - 20_000,
      ping: winTs.map((ts) => ({ ts, ct: 48, cu: 57, cm: 66, bd: 93 })),
      loss: winTs.map((ts) => ({ ts, ct: 0, cu: 0, cm: 0, bd: 0 })),
    }),
    base({
      id: ID_C, name: '法兰克福三', server_group: '德国', region: 'DE', sort_order: 3,
      price: '0', currency: '¥', billing_cycle: 'month', expire_date: '', traffic_limit: '0',
      cpu: 55.5, ram_total: 4096, ram_used: 3072, disk_total: 81920, disk_used: 61440,
      net_in_speed: 0, net_out_speed: 0,
      net_rx: 1048576, net_tx: 1048576,
      net_rx_monthly: 1048576, net_tx_monthly: 1048576,
      boot_time: String(now - 300000 * 1000),
      last_updated: now - 3 * 3600_000, timestamp: now - 3 * 3600_000,
      ping: [], loss: [],
    }),
  ];
}

export function makeHistory(id, now = Date.now()) {
  const rows = [];
  const n = 48;
  const step = (6 * 3600_000) / n;
  for (let i = 0; i < n; i++) {
    const timestamp = Math.floor(now - 6 * 3600_000 + i * step);
    const wave = (base, amp) => Math.round((base + amp * Math.sin(i / 4.2)) * 10) / 10;
    rows.push({
      timestamp,
      cpu: wave(23, 12),
      ram_used: 1024 + Math.round(120 * Math.sin(i / 6)),
      disk_used: 10240 + i * 10,
      net_in_speed: Math.max(0, Math.round(524288 + 200000 * Math.sin(i / 3))),
      net_out_speed: Math.max(0, Math.round(131072 + 60000 * Math.sin(i / 5))),
      tcp_conn: 20 + (i % 9), udp_conn: 4 + (i % 3), processes: 180 + (i % 5),
      ping_ct: i === 30 ? null : 42 + (i % 5),
      ping_cu: 53 + (i % 7),
      ping_cm: 62 + (i % 9),
      ping_bd: 87 + (i % 6),
      loss_ct: i === 30 ? 100 : 0,
      loss_cu: i === 20 ? 50 : 0,
      loss_cm: 0, loss_bd: 0,
      ping_node_1: i % 2 === 0 ? 30 + (i % 4) : false,
      loss_node_1: i % 2 === 0 ? 0 : false,
      ping_node_2: false, loss_node_2: false,
      region: 'JP', kernel_version: '6.8.0-57-generic',
    });
  }
  return id === ID_A ? rows : [];
}

export function makeState(now = Date.now()) {
  return {
    expiryTurnstileMode: false,
    tsCurrent: 'vtok',
    siteConfig: {
      version: '2.8.8',
      is_public: true,
      authorization: false,
      turnstile_enabled: false,
      turnstile_login_enabled: false,
      turnstile_site_key: '',
      site_title: '东京探针站',
      preferred_theme: 'auto',
      theme_options: {},
      custom_ct_name: '电信', custom_cu_name: '联通', custom_cm_name: '移动', custom_bd_name: 'BGP',
      node_1_name: 'Node 1', node_2_name: 'Node 2', node_3_name: 'Node 3', node_4_name: 'Node 4',
      frontend_ws_timeout_minutes: 0,
      long_history_points: 120,
    },
    servers: makeServers(now),
    history: { [ID_A]: makeHistory(ID_A, now), [ID_B]: [], [ID_C]: [] },
  };
}

function wsFrame(text) {
  const data = Buffer.from(text, 'utf8');
  let header;
  if (data.length < 126) header = Buffer.from([0x81, data.length]);
  else if (data.length < 65536) {
    header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  return Buffer.concat([header, data]);
}

export function startMockServer({ port = 18099, dist = DIST, flagsDir = process.env.CFSM_FLAGS_DIR || '' } = {}) {
  const state = makeState();
  // A/B 的 last_updated 每次响应前刷新（离线判定窗口 5 分钟；端到端验收可能跑好几分钟）
  const refreshOnline = (list) => {
    const nowMs = Date.now();
    for (const s of list) {
      if (s.id === ID_C) continue;
      s.last_updated = nowMs - 10_000;
      s.timestamp = s.last_updated;
    }
  };
  const log = { requests: [], wsConnections: [], wsClientMessages: [] };
  const sockets = new Set();
  let currentPort = port;

  const resetLog = () => { log.requests.length = 0; log.wsConnections.length = 0; log.wsClientMessages.length = 0; };

  const wsSend = (socket, text) => {
    if (socket.destroyed) return;
    try { socket.write(wsFrame(text)); } catch { /* 忽略 */ }
  };

  const broadcastBatch = (updates) => {
    for (const conn of sockets) {
      if (conn.closed) continue;
      const targets = updates.filter((u) => conn.subscribe === 'all' || u.serverId === conn.subscribe);
      if (targets.length > 0) wsSend(conn.socket, JSON.stringify({ type: 'batchUpdate', ts: Date.now(), updates: targets }));
    }
  };

  const handleWsFrame = (conn, opcode, payload) => {
    if (opcode === 8) { conn.closed = true; try { conn.socket.end(); } catch { /* 忽略 */ } return; }
    if (opcode === 9) { try { conn.socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); } catch { /* 忽略 */ } return; }
    if (opcode !== 1) return;
    let msg = null;
    try { msg = JSON.parse(payload.toString('utf8')); } catch { return; }
    log.wsClientMessages.push({ subscribe: conn.subscribe, msg });
    if (msg && msg.type === 'subscribe') conn.msgIds = Array.isArray(msg.ids) ? msg.ids : [];
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${currentPort}`);
    const pathname = url.pathname;
    const isAuthed = () => {
      const cookie = req.headers.cookie || '';
      if (/(?:^|;\s*)cfsm_auth=ok(?:;|$)/.test(cookie)) return true;
      return (req.headers.authorization || '') === 'Bearer test-jwt';
    };

    if (pathname.startsWith('/api/')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body = null;
        const rawBody = Buffer.concat(chunks).toString('utf8');
        if (rawBody) { try { body = JSON.parse(rawBody); } catch { body = rawBody; } }
        log.requests.push({
          method: req.method, pathname, search: url.search, body,
          hdrs: {
            tsToken: String(req.headers['x-turnstile-token'] || ''),
            tsVerified: String(req.headers['x-turnstile-verified'] || ''),
            auth: String(req.headers.authorization || ''),
          },
        });
        const json = (status, data) => {
          res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(data));
        };
        const cfg = state.siteConfig;
        const authed = isAuthed();
        const tsOn = cfg.turnstile_enabled === true;
        const tsToken = String(req.headers['x-turnstile-token'] || '');
        const tsVerified = String(req.headers['x-turnstile-verified'] || '');
        if (pathname === '/api/config') {
          if (tsOn && tsToken && tsToken !== 'good-token') return json(403, { error: 'Invalid turnstile token' });
          const issued = tsOn && tsToken === 'good-token';
          const verified = tsOn ? (issued || tsVerified === state.tsCurrent) : false;
          return json(200, {
            ...cfg,
            authorization: authed || (cfg.authorization === true),
            verified,
            ...(issued ? { turnstile_verified: state.tsCurrent } : {}),
          });
        }
        if (tsOn && tsVerified !== state.tsCurrent) return json(403, { error: 'Turnstile verification required' });
        if (pathname === '/api/theme_options' && req.method === 'POST') {
          if (!authed) return json(401, { error: 'Unauthorized' });
          if (!body || typeof body.theme_options !== 'object' || Array.isArray(body.theme_options) || body.theme_options === null) {
            return json(400, { error: 'invalidThemeOptionsFormat' });
          }
          cfg.theme_options = body.theme_options;
          return json(200, { success: true, theme_options: cfg.theme_options, message: 'updateSuccess' });
        }
        if (!cfg.is_public && !authed) return json(401, { error: 'Unauthorized' });
        if (pathname === '/api/servers') {
          refreshOnline(state.servers);
          return json(200, {
            servers: state.servers,
            latestReportUpdates: [],
            stats: { total: state.servers.length, online: 2, offline: 1, globalSpeedIn: 786432, globalSpeedOut: 196608, globalNetTx: 0, globalNetRx: 0 },
            regionStats: { JP: 2, DE: 1 },
            sysConfig: {
              show_price: true, show_expire: true, show_tf: true, show_three_net_details: true,
              custom_ct_name: cfg.custom_ct_name, custom_cu_name: cfg.custom_cu_name, custom_cm_name: cfg.custom_cm_name,
              custom_bd_name: cfg.custom_bd_name, node_1_name: cfg.node_1_name, node_2_name: cfg.node_2_name,
              node_3_name: cfg.node_3_name, node_4_name: cfg.node_4_name, long_history_points: 120,
            },
          });
        }
        if (pathname === '/api/server') {
          const id = url.searchParams.get('id');
          if (!id) return json(400, { error: 'Missing ID' });
          const row = state.servers.find((s) => s.id === id);
          if (!row) return json(404, { error: 'Server not found' });
          refreshOnline([row]);
          const { ping, loss, ...rest } = row;
          return json(200, { ...rest, sysConfig: { long_history_points: 120 } });
        }
        if (pathname === '/api/history/all') {
          const id = url.searchParams.get('id');
          const hours = Number(url.searchParams.get('hours') || '24');
          if (!id) return json(400, { error: 'Missing ID' });
          if (hours > 24 && !authed) return json(401, { error: 'Unauthorized' });
          const cutoff = Date.now() - Math.max(1, hours) * 3600 * 1000;
          const rows = (state.history[id] || []).filter((r) => Number(r.timestamp) >= cutoff);
          return json(200, rows);
        }
        return json(404, { error: 'Not found' });
      });
      return;
    }

    if (pathname === '/admin' || pathname.startsWith('/admin/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><title>admin stub</title><body>admin</body>');
    }
    if (pathname.startsWith('/flags/')) {
      const code = pathname.slice('/flags/'.length);
      const file = /^[a-z0-9-]+\.svg$/.test(code) && flagsDir ? join(flagsDir, code) : '';
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      if (file && existsSync(file)) return res.end(readFileSync(file));
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="18"><rect width="24" height="18" fill="#888"/></svg>');
    }
    if (pathname.startsWith('/assets/')) {
      const full = join(dist, normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
      if (!existsSync(full) || statSync(full).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('Not Found');
      }
      res.writeHead(200, { 'Content-Type': TYPES[extname(full)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      return res.end(readFileSync(full));
    }
    // 首页 / 其它路径：index.html（按 CFSM Worker 的样子注入站名）
    let html = readFileSync(join(dist, 'index.html'), 'utf8');
    html = html.replace(/<title>.*?<\/title>/i, `<title>${state.siteConfig.site_title}</title>`);
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
    res.end(html);
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, `http://127.0.0.1:${currentPort}`);
    if (url.pathname !== '/api/ws') return socket.destroy();
    const key = req.headers['sec-websocket-key'] || '';
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const conn = {
      socket,
      subscribe: url.searchParams.get('subscribe') || 'all',
      token: url.searchParams.get('token') || '',
      msgIds: null,
      closed: false,
    };
    sockets.add(conn);
    log.wsConnections.push({ subscribe: conn.subscribe, token: conn.token });
    wsSend(socket, JSON.stringify({ type: 'hello', ts: Date.now(), subscribed: conn.subscribe }));

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) break;
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        const len0 = buf[1] & 0x7f;
        let offset = 2;
        let len = len0;
        if (len0 === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2); offset = 4;
        } else if (len0 === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2)); offset = 10;
        }
        let mask = null;
        if (masked) {
          if (buf.length < offset + 4) break;
          mask = buf.subarray(offset, offset + 4); offset += 4;
        }
        if (buf.length < offset + len) break;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        buf = buf.subarray(offset + len);
        handleWsFrame(conn, opcode, payload);
      }
    });
    socket.on('close', () => { conn.closed = true; sockets.delete(conn); });
    socket.on('error', () => { conn.closed = true; sockets.delete(conn); });
  });

  const listen = (p = port) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(p, '127.0.0.1', () => { currentPort = server.address().port; resolve(currentPort); });
  });

  const close = () => new Promise((resolve) => {
    for (const c of [...sockets]) { try { c.socket.destroy(); } catch { /* noop */ } }
    sockets.clear();
    try { server.close(() => resolve()); } catch { resolve(); }
  });

  return { server, state, log, sockets, broadcastBatch, close, resetLog, listen, dist };
}

// CLI
if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 18099);
  const mock = startMockServer({ port });
  mock.listen(port).then((p) => {
    console.log(`[mock-cfsm] http://127.0.0.1:${p}/  （dist=${mock.dist}）`);
  }).catch((e) => { console.error(e); process.exit(1); });
}
