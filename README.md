<div align="center">
  <img src="preview-cover.png" alt="NIWATORI — CF-Server-Monitor 主题封面" width="920" />
  <h1>NIWATORI</h1>
  <p><strong>CF-Server-Monitor 主题</strong> — 把实时监控数据做成一座可玩的 3D 小鸡农场</p>
  <p>
    <code>纯静态 ES Modules</code> · <code>three.js</code> · <code>WebSocket 实时</code> · <code>MIT</code>
  </p>
</div>

**目录**：[特性](#特性) · [预览](#预览) · [安装](#安装) · [主题设置](#主题设置) · [数据口径与限制](#数据口径与限制) · [本地验收](#本地验收) · [许可](#许可)

## 特性

- **把探针变成一座可玩的农场**：每台在线服务器是一只探针鸡（名牌显示 CPU / 内存 / 速率 / 国旗 / 延迟），每条有数据的探测线路是一只网站鸡；CPU 或内存超阈值的、网络最差的会变成暴躁鸡追着你啄。
- **3D 场景不靠外部资源**：41 件低多边形 GLB 模型（4.6 MB）、程序化天空 / 草叶 / 天气 / 季节（春夏秋冬按访客本地月份）与圣诞装饰（12 月 1 日–1 月 6 日）、昼夜光照（自动档固定按北京时间 18:00–06:00）、WebAudio 合成音效。全部随主题包分发。
- **探针列表与节点详情**：`Tab` 或 🖥 按钮打开列表（在线在前、离线沉底）；点卡片进详情 —— 九格信息（系统 / 架构 / 负载 / CPU / 内存·交换分区 / 硬盘 / TCP·UDP / 本月流量 / 在线时间）+ 「资源」六张走势图 + 「网络延迟」多线路走势图，时间范围 1 小时 / 6 小时 / 24 小时（登录后 7 天）。网站鸡详情直接用 `/api/servers` 的 2 小时延迟窗口画图，不额外查历史。
- **实时数据走 WebSocket**：`/api/ws` 增量 `batchUpdate` 合并（渲染节流 ≤1 次/秒）；详情页订阅单台 WS，打开期间信息格 / 当前各节点延迟条随推送刷新（历史图表按范围查询，不重复拉）。断线 1s → 30s 指数退避、最多 10 次，连接稳定 30 秒后才重置计数；服务端以 1008 / 4401 / 4403 / 4404 明确拒绝时停止并提示；页面隐藏断开、回到前台先按当前页面补一次 REST 再重连；超过站点 `frontend_ws_timeout_minutes` 主动断开并询问是否继续（选「关闭」后本次会话不再静默重连；弹窗可用 Tab / Enter / Esc 操作）。
- **8 条探测线路**：三网 + BGP + 4 条自定义线路的卡面延迟直接取 `/api/servers` 的 `ping / loss` 窗口（零额外请求）；详情页的延迟历史来自 `/api/history/all`。
- **私有站与 Turnstile**：不公开的站点先显示登录入口（跳 `/admin#/admin`）；站点开启 Turnstile 时先完成人机验证再进农场（凭证过期后自动重新走验证门）。
- **没 WebGL2 也能看**：自动降级到纯列表模式（同一套数据层与列表 / 详情、同样的 `#/server/<uuid>` 路由，设置齿轮也照常可用）。
- **站长设置**：登录后的站长在顶栏看到 ⚙ 齿轮，弹窗里改 10 项玩法与画面设置，保存到 CFSM 的 `theme_options.niwatori`；空值 / 越界数字会被拦下并提示，不会静默落库。
- **窄屏可用**：390px 手机视口无横向溢出，触屏摇杆与按钮。

## 预览

<table>
  <tr>
    <td colspan="2" align="center"><img src="preview.png" alt="NIWATORI 首页（3D 农场）" width="920" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center">首页 · 3D 农场</td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="preview-list.png" alt="探针列表" width="920" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center">探针列表</td>
  </tr>
  <tr>
    <td width="68%" align="center"><img src="preview-detail.png" alt="节点详情" /></td>
    <td width="32%" align="center"><img src="preview-mobile.png" alt="手机视口" /></td>
  </tr>
  <tr>
    <td align="center">节点详情</td>
    <td align="center">手机视口（390px）</td>
  </tr>
</table>

## 安装

主题产物只有 `index.html` + `assets/`（`dist/` 目录）；发布用的 `build` 分支另带 `LICENSE` 与 `THIRD-PARTY-NOTICES.md`。

### 方式一：官方主题商店

1. 进入后台 → **主题商店**，找到 **NIWATORI**（主题 id `niwatori`）。
2. 点「预览」确认效果，再点「应用」。

主题商店跟进仓库 `build` 分支的更新（按 commit 锁定版本）。

### 方式二：自定义主题 URL

1. 后台 → **主题商店** → 底部展开「自定义主题 URL」。
2. 填入：

   ```text
   https://github.com/akanotanin/cfsm-theme-niwatori/tree/build
   ```

3. 点「预览」，没问题再点「应用自定义主题」。想固定版本可把 `build` 换成 `build` 上的具体 commit。

### 方式三：纯静态托管

把 `dist/` 整个目录放到任意静态空间（GitHub Pages / Netlify / 自己的服务器），在 `index.html` 的 `<head>` 里加一行 `<meta name="apiBase" content="https://<你的 Worker 域名>">`（或交给构建注入）。跨域部署时把静态站 origin 加进 Worker 的 `CORS_ALLOWED_ORIGINS`；站点设置里「静态资源白名单 / API 白名单」按需放行。国旗等静态资源从 `apiBase` 取。

> `meta[name=apiBase]` 支持逗号分隔多个地址（CFSM 规范），但本主题当前**只连第一个地址**（其余会被忽略并在控制台告警）——多后端聚合暂不支持，纯静态部署请填单个 Worker 地址。
>
> 跨域纯静态部署时登录 Cookie 不会随请求发送，站点的登录态拿不到：这种部署只保证**公开站的只读浏览**；站长设置齿轮与私有站需要同源部署（由 CF-Server-Monitor Worker 伺服主题）才能使用。

## 主题设置

只有**已登录的站长**能看到顶栏的 ⚙ 齿轮；访客看不到设置入口。设置保存在 `theme_options.niwatori`（`POST /api/theme_options`，登录态才可写；保存时会和已有 `theme_options` 合并，不会动内置主题的键）。保存后整页刷新一次生效。

| 分组 | 设置项 | 默认 | 范围 / 选项 | 说明 |
| --- | --- | --- | --- | --- |
| 玩法 | 网站鸡 | 开 | 开 / 关 | 每条探测线路对应一只网站鸡（显示平均延迟 / 丢包）。关掉之后场上只有探针鸡。 |
| | 大白鹅数量 | 2 | 0–8 | 场上巡场的大白鹅：走进领地会被追着啄。 |
| | 看门狗数量 | 1 | 0–3 | 鸡舍门口的看门狗：只咬暴躁鸡和大白鹅，不咬玩家。 |
| | 暴躁鸡 · CPU 阈值（%） | 55 | 1–100 | CPU 占用超过它的探针鸡会变暴躁。 |
| | 暴躁鸡 · 内存阈值（%） | 85 | 1–100 | 内存占用超过它的探针鸡也会变暴躁。 |
| | 最多暴躁鸡（0 = 不限） | 0 | 0–64 | 机群很大时限制数量（按 CPU / 内存压力取前 N 只）。 |
| 画面与声音 | 季节 | 自动 | 自动（本地月份）/ 春 / 夏 / 秋 / 冬 | 「自动」按访客本地月份切换季节。 |
| | 圣诞装饰 | 自动 | 自动（12/1–1/6）/ 开 / 关 | 「自动」冬季 12 月 1 日–1 月 6 日开启。 |
| | 光照 | 自动 | 自动（北京时间）/ 白天 / 黄昏 | 「自动」按北京时间 18:00–06:00 切黄昏；访客按 `L` 可切。 |
| | 音效 | 开 | 开 / 关 | WebAudio 合成音效；访客按 `M` 可静音。 |

数字项留空或越界时保存会被拦下并提示（`aria-invalid` + 聚焦到该项），不会把空值夹成最小值落库。机群很小时也可以直接在后台外观设置的 `theme_options` JSON 里手写 `"niwatori": { "geese": 3 }` 片段，效果与弹窗一致。

## 数据口径与限制

- **只调用 CF-Server-Monitor 的公开接口**：`/api/config`、`/api/servers`、`/api/server?id=`、`/api/history/all?id=&hours=`、`/api/ws`、`POST /api/theme_options`（`scripts/check.mjs` 静态白名单强制校验）。
- **请求节奏**：首次加载 `/api/config`、`/api/servers` 各一次；`/api/servers` 之后不再发任何首页 REST 查询（网站鸡详情也只用窗口数据画图）。站点开启 Turnstile 时 `/api/config` 通常最多请求两次（无 token 一次 + 提交 token 后一次）；若本地残留已过期的 `X-Turnstile-Verified`，首次请求会 403，重试后再提交 token，单次加载最多 3 次。页面重新可见时按当前页面补一次 REST —— 首页 `/api/servers`、详情页 `/api/server?id=` —— 然后重连 WS。详情页进入时调一次 `/api/server?id=`（60 秒内复用，同一节点的在途请求也会共用，切时间范围不会重复请求），每次切换时间范围只多一次 `/api/history/all`。深链 `#/server/<uuid>` 只调 `/api/server?id=` + `/api/history/all` 并订阅单台 WS，不请求 `/api/servers`。
- **在线判定**：距上次上报 5 分钟内为在线（与 CF-Server-Monitor 口径一致）。
- **窗口口径**：`servers[].ping / loss` 窗口是 2 小时、最多 20 点（约 6 分钟一格）。最新桶为 `null`（本轮无样本）时当前值回退到最近一个有效数字，不会把超时显示成 0% 丢包或覆盖掉上一个有效延迟；窗口合并按时间戳取较新者，不会用旧桶盖掉 WS 实时值。
- **没有「今日流量」与备注**：CFSM 不提供今日流量；卡片 / 详情显示「本月流量」（`net_rx_monthly / net_tx_monthly` 按 `traffic_calc_type` 计算，上限来自 `traffic_limit`，1 GB = 1024³）。服务器备注不在公开接口里，所以不展示。
- **网站鸡 = 探测线路**：CFSM 的延迟每台服务器 8 条线路；这里把有窗口数据的线路聚合成网站鸡（最多 8 只）。详情的曲线用各在线节点的 2 小时窗口序列（只画最差 8 台），不做 24h / 7d 历史。站点关掉三网详情（`show_three_net_details=false`）或没有任何线路窗口时不会生成网站鸡，顶栏的网站鸡统计格会自动收起；列表卡片的线路格只显示这台节点有新鲜样本的线路（不足 3 格就少显示，不让「—」占位；自定义线路名各自成格）。
- **历史曲线抽稀**：`/api/history/all` 的点数受站点 `long_history_points` 控制（默认 120）。超过 24 小时的历史需要登录（访客的时间范围只到 24 小时）。
- **丢包 ≠ 断线**：某线路部分丢包时仍有延迟值，图上继续连线；只有该点延迟为 `null`（全丢/超时）才断开。
- **实时连接上限**：单条 WS 订阅最多 500 台服务器（后端限制），超过 500 台的站点只推送前 500 台的实时更新；服务端以 1008 / 4401 / 4403 / 4404 关闭时不再自动重试并给出提示；普通断线最多自动重试 10 次（1s → 30s 退避），仍失败需刷新或切后台恢复。
- **Turnstile 凭证过期**：`X-Turnstile-Verified` 约 1 小时过期，后续请求收到 403 时清掉本地凭证并在 10 秒守卫期内自动重载页面重走验证门（不会死循环）。
- **旗帜**：走 Worker 的 `/flags/<小写>.svg`（TW 映射到 cn），不随主题打包；图片加载失败退回两字母。
- **主题不实现登录 / 管理页**：所有「登录 / 后台」都跳 `${apiBase}/admin#/admin`；页脚带 `Powered by CF-Server-Monitor`。
- **运行时资源**：引擎、模型、字体（系统字体）、音效（WebAudio 合成）都在本地；唯一的第三方外部请求是站点开启 Turnstile 时动态加载的 Cloudflare 官方验证脚本（`challenges.cloudflare.com`），以及从 `apiBase` 的 `/flags/` 取国旗。

## 本地验收

需要 Node 22+，无 npm 依赖。

```bash
npm run check      # 静态自检：产物结构 / README 图片 / 版本单源 / 模块闭包 / 语法 / 模型清单 / 接口白名单 / 脱敏 / 设置项同步
npm test           # 纯 Node 单元检查（11 条：映射 / 合并 / 403 重验 / WS 退避与致命关闭）
npm run mock       # 起本地模拟站（http://127.0.0.1:18099/），浏览器直接预览
npm run verify     # 端到端验收（82 条断言；自带最小 CFSM 桩 + 无头 Chrome，需要 WebGL2 环境）
```

`verify` 覆盖：首页请求计数与 WS 订阅、`batchUpdate` 增量合并、断线重连不补 REST、列表 → 详情 → 返回列表（← 与浏览器后退）、详情态点 × 关闭后地址栏与订阅回收、详情时间范围切换与 A→B 单台订阅切换、详情信息格随 WS 实时刷新、失效详情链接回落且只查一次、网站鸡详情零额外请求与自定义线路优先显示、深链直开、设置弹窗（校验 / 焦点陷阱 / 键盘隔离 / 合并写回 / 刷新生效 / 匿名无齿轮）、私有站锁屏、公开与私有站 + Turnstile、凭证过期自动重验、页面隐藏与回前台补 REST、WS 时限弹窗的键盘操作与继续/关闭、390px 手机视口与触屏摇杆、全程零 `console.error`。可选环境变量：`CFSM_SHOT_DIR` 截图目录、`CFSM_FLAGS_DIR` 真国旗目录、`CFSM_DPR` 像素比、`VERIFY_WATCHDOG_MS` 看门狗毫秒数、`CHROME_PATH` 浏览器路径。`check` 的脱敏词表来自本机 `.leaklist`（不入库）或环境变量 `LEAK_WORDS`（换行/逗号分隔，`/…/` 或 `re:` 开头按正则）。

CI：`main` 的 push / PR 跑 `npm run check` 与 `npm test`；`publish-build.yml` 在推 `build` 分支前也会先跑一遍 `npm run check` 与 `npm test`，构建提交沿用源 commit 说明并以上一次 build 的提交为父提交（不 force-push）。

## 目录结构

```text
├─ dist/                       主题产物（也是源码）
│  ├─ index.html
│  └─ assets/
│     ├─ js/                   主题模块（cfsm.js = 适配层，data.js = 数据层，settings.js = 站长设置，list-only.js = 无 WebGL2 降级）
│     ├─ vendor/               three.js r169 + 41 件 GLB 模型
│     ├─ style.css             HUD 与面板样式
│     └─ theme.css             主题层样式（页脚 / 锁屏 / 设置弹窗 / 滚动条）
├─ scripts/                    check.mjs（自检）、mock-cfsm.mjs（最小 CFSM 模拟后端）、test-cfsm.mjs（单元检查）
├─ tools/                      verify_cfsm.mjs（端到端验收）、ld-preview.html（加载画面预览）
├─ .github/workflows/          ci.yml（npm run check）、publish-build.yml（build 分支发布）
├─ preview*.png                预览图与封面（README 引用）
├─ THIRD-PARTY-NOTICES.md
└─ LICENSE
```

## 许可

[MIT](LICENSE) · 3D 模型为 CC BY 4.0（署名见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)）· three.js 为 MIT。
