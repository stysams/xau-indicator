# 分钟台 · XAUUSD

本地盯盘页，读取 Gate.io 公共行情，用来对照黄金 CFD、ETH 永续和 BTC 永续的价格结构。

页面会给出均线、布林、多周期和形态对照，也会给出纸面开单信号与模拟成交记录。这些内容只描述结构，不是下单指令，也不构成投资建议。本仓库不会向交易所发单。

仓库地址：<https://github.com/stysams/xau-indicator>

## 最新更新

### 2026-12-22

形态开单全周期统一为 TP1 与止损严格 1:1，且不再将 1 分、5 分与 1 小时信号绑定。非 1 小时周期改为统一顺本周期 EMA20/50/100 趋势：黄金 1 分采用紧凑 2 ATR 止损 / 2R TP2，其中经典档结合大区间支撑压力位（60/120 分区间高低点、前 15 分/1 小时高低点、确认波段支压）与 EMA20 回踩给信号，提升 180 根内信号密度；防追顶与稳健档做贴近 EMA20 的顺势回踩反转；黄金 3 / 5 / 15 分采用 4 ATR 止损 / 2.3R TP2；黄金 1 小时顺日线趋势并采用反转 2.5 ATR、突破 2.8 ATR。

在 1:1 前提下，40 个组合中有 5 个通过离线回测：黄金 1 小时经典档（测试段胜率 59.8%，+0.259R）、黄金 1 小时稳健档（65.1%，+0.373R）、黄金 15 分经典档（55.6%，+0.109R）、黄金 15 分稳健档（56.2%，+0.118R）和黄金 1 分防追顶档（53.0%，+0.024R）。黄金 5 分三档在训练段与测试段均转为正期望（测试段胜率 51.0%–53.7%，+0.013R 至 +0.059R）。

没有通过离线回测的组合改标「仅观察」，不再显示成多头 / 空头订单。黄金 1 分、5 分面板仍会附带显示当前 1 小时信号供参考（不限制本周期开单），「近端胜率」旁同时标出回测的长期胜率。面板新增「形态分析」按钮，用图上已加载的 K 线说明当前涨跌趋势，不请求接口。详见[发布说明](docs/releases/release-notes.md)。

### 2026-12-01

形态开单浮窗改为显示扣成本后的每笔期望（R）、95% 区间和样本数，新增「回测检验」一行，读取离线回测的样本外结论。新增 `tools/pattern-backtest/` 离线回测工具。成交按更保守的口径计算：跳空越过止损按开盘价成交，触达 TP1 后同一根回落到保本也算离场。详见[发布说明](docs/releases/release-notes.md)。

## 快速开始

需要本机已安装 [Node.js](https://nodejs.org/)（建议 18 或更高）。没有额外依赖，不必执行 `npm install`。

在仓库根目录启动本地服务：

```bash
node serve.js
```

浏览器打开 <http://127.0.0.1:8787>。

服务只监听 `127.0.0.1:8787`。默认首页是 `gold-minute.html`。不要用 `file://` 直接打开页面：浏览器没有 CORS，无法直连 Gate.io REST。

可用环境变量改监听地址与端口（多机访问时可设 `HOST=0.0.0.0`）：

```bash
set HOST=0.0.0.0
set PORT=8787
node serve.js
```

## 仓库里有什么

| 路径 | 作用 |
| --- | --- |
| `gold-minute.html` | 页面骨架：DOM 结构，引用 `src/style.css` 与 `src/main.js` |
| `src/` | 页面源码，按层拆开的原生 ES 模块，无构建步骤 |
| `serve.js` | 本地静态服务，并转发 TradFi / 永续 REST 与 WebSocket |
| `server.js` | Gate.io CFD 公共行情 MCP，走标准输入输出，给其它工具查询用 |
| `tests/` | 指标数学、随机漫步基准、样本外种子对照与基线回归；根目录执行 `node tests/run-all.mjs` |
| `tools/pattern-backtest/` | 形态开单离线回测：拉取 Gate 历史 K 线，与随机入场基线做样本外对照，结论写入 `src/indicators/pattern-validation.js` |
| `docs/optimization-backlog.md` | 2026-08-27 审查清单与落地状态 |
| `memory/*.png` | README 引用的界面截图。日记 Markdown 与临时校验脚本不入库 |

页面行情不经过 `server.js`。MCP 是另一条查询通道。

### 源码结构

`src/` 分层组织，依赖自上而下：

| 目录 | 职责 | 能否脱离浏览器运行 |
| --- | --- | --- |
| `src/state.js` | 全局状态、品种定义、尺寸常量 | 能 |
| `src/core/` | 数学指标、格式化、K 线时间、交易时段 | 能 |
| `src/indicators/` | BOLL、SMC、头肩、支压、斐波那契、企稳、回踩、诱空诱多、高空低多、套轨、超级趋势、箱体震荡、三维背离 | 能 |
| `src/judge/` | 因子分族、各因子投票、`judge` 聚合 | 能 |
| `src/trade/` | 快单信号、纸面成交、模拟订单 | 否（牵连渲染） |
| `src/net/` `src/view/` `src/ui/` | REST/WS、绘图、交互绑定 | 否 |
| `src/main.js` | 事件绑定与启动序列，挂 `window.__goldTest` | 否 |

前四层可以直接 `import` 进 Node 做单元测试，`tests/` 和 `tools/pattern-backtest/` 都是这么用的。`trade/` 及以下会间接引入 DOM，只能经浏览器测。

`src/view/` 与 `src/trade/` 之间存在循环引用——业务逻辑直接调渲染函数是原有设计，拆分时按原样保留。ES 模块对函数声明的循环引用是安全的。

### 改动源码后怎么验证

```bash
node tests/run-all.mjs                  # 数学口径 + 噪声基准 + 样本外对照
WITH_BROWSER=1 node tests/run-all.mjs   # 追加基线回归（需要本机 Chrome）
```

改动形态开单的识别条件、过滤阈值或止损止盈后，还要跑离线回测：

```bash
node tools/pattern-backtest/fetch.mjs          # 拉取或增量更新 K 线缓存（存在 tools/pattern-backtest/data/，不入库）
node tools/pattern-backtest/run.mjs            # 各品种 × 周期 × 档位的训练段、测试段与随机基线
node tools/pattern-backtest/run.mjs --write    # 同时更新浮窗「回测检验」读取的结论文件
```

黄金 1 小时回测需要 1 小时历史，默认拉取集合已包含；缺少时跳过该周期。

回测直接调用页面上的 `computePatternPlan`，按时间先后逐根推进。数据前 60% 为训练段，后 40% 为测试段。每笔盈亏按 R 计（R 为初始止损距离），TP1 平半仓，再扣除 `MARKETS.patternCost` 的往返成本。随机基线使用相同的止损止盈和成本，只把开仓时点和方向换成随机。某个组合判为通过，需要同时满足：两段的每笔净 R 都大于 0，都高于同段随机基线，测试段至少 100 笔，且测试段优势超过 2 个标准误。改动参数后，至少两个组合通过才算有效，此前已通过的组合也不能变差。没有通过检验的组合（未通过、样本不足、未检验）在页面上只标「仅观察」：浮窗、主图、悬停提示和信号线都用偏多 / 偏空描述方向，不显示成订单。浮窗里的「近端胜率」只统计当前加载的 180–480 根，通常只有十几笔，不能用来比较参数好坏。

`tests/_baseline/snapshot.json` 锁定了 33 个场景下全部 `compute*` 与 `judge` 的输出。确实要改变行为时，用 `node tests/_baseline/record.mjs` 重录并 review 差异。基线走 `window.__goldTest`，与内部结构无关，重构时不必改动。Chrome 路径可用 `CHROME_PATH` 覆盖。

## 分钟台能做什么

### 品种

- 黄金：Gate.io CFD / TradFi，代码 `XAUUSD`
- ETH：Gate.io USDT 永续，代码 `ETH_USDT`
- BTC：Gate.io USDT 永续，代码 `BTC_USDT`

### 主图

- 周期：10 秒、1 分、5 分、15 分、1 小时、4 小时、1 日
- 根数：180、360、480，默认 180
- 滚轮对准鼠标位置缩放，拖动平移，双击或「复位」回到盯盘视窗
- 盯盘时最新一根默认放在画面中间偏左，右侧留空，可贴右沿跟随实时最后一根
- 时间信号线：主图底部色点汇总近期触发事件；悬停时以竖线连接对应 K 线，「信号线」按钮可开关
- 右上角多周期提示：1 分、15 分、1 小时、1 日的多空状态
- 布局预设：顶栏「布局」一键切换盯盘界面密度与常用指标组合

第一次打开时，主图指标默认全部关闭。本机已经记住过开关的，仍按上次。

### 指标

主条固定 8 项：BOLL、SMC、头肩、支压、现价、RSI、MACD、开单。其余收进右侧下拉。

| 指标 | 做什么 |
| --- | --- |
| BOLL | 默认 20 周期、2 倍标准差。可叠加 1σ / 主轨 / 3σ，可改周期、倍数、实线或虚线、线条颜色和背景 |
| SMC | 近端结构突破、订单区块、未回补缺口。做多做空箭头由「SMC多空」单独开关 |
| 头肩 | 摆动点找左肩、头、右肩和颈线。收盘穿过颈线才算完成 |
| 支压 | 确认摆动点按 ATR 容差聚成价格区域，连续接触合并计数；整数位、今开和昨收作为补充，BOLL20 只作动态参照；收盘越过整个区域和缓冲后才确认破位，并支持支撑与压力连续互换 |
| RSI | Wilder 平滑，默认 14，可改 6 或 9。70 / 30 是超买超卖带，超买超卖不加方向票 |
| MACD | 12 / 26 / 9。可与布林组成复合信号，只描述近端结构是否对齐 |
| 开单 | 1 分和 5 分定方向，10 秒回踩或触轨收回后给出开多或开空。正在走的那根只预备，收盘才记纸面仓 |
| DXY 对照 | 左侧因子比较黄金与 USIDX DXY 的近端方向；仅在黄金与 DXY 反向运行时给宏观方向票，同向时标记传统相关性暂时失效，不加票 |
| 日内均价 | 有成交量时按典型价格加权计算 VWAP；黄金没有统一现货成交量时退化为日内典型价格均值。只作日内成本位置参考 |
| ATR | 衡量当前波动；用于超级趋势、结构容差和模拟止损距离，不单独判断方向 |

| 超级趋势 | 在指标下拉。ATR 包络趋势跟踪：多头段线在价格下方，空头段线在价格上方，收盘穿越才换向并标转多 / 转空。周期 7 / 10 / 14，倍数 2 / 2.5 / 3 |
| 三维背离 | 在指标下拉。MACD 12/26/9、KDJ 9/3/3、RSI 短长配对（6/12、9/18、14/24）各自比较相邻两段。底背离是后段价格更低而指标没有更低，顶背离相反；三项在 5 根内同时完成才标记。主图用青、赭、砖三色虚线画出三项最近一段比较，左上角 M / K / R 标出是否背离，用来确认指标在计算。正在走的那根只标预备。左侧因子单独勾选，近 8 根内的已收盘共振才给方向票 |
| 箱体震荡 | 在指标下拉。摆动高低点按 ATR 容差聚类成横向箱体，上下沿各需两次以上触碰。画上下沿、中轴与触碰点，收盘越过边缘一定幅度才记上破或下破。回看 60 / 120 / 180 根 |
| POC筹码 | 在指标下拉。统计区间价格分桶的权重最大位 POC（控制点）与 70% 价值区间 VAH / VAL，在主图右侧绘制贴边横向分布柱、POC 实线与价值带。永续按真实成交量加权（Volume POC），黄金无成交量时自动退化为时间停留轮廓（TPO POC）；可选可视视窗、日内（含未回测昨 POC）或 60 / 120 / 180 根，分档 24 / 48 |
| 高低 / 反弹 / 回踩 / 诱空诱多 / 企稳 / 套轨 / 高空低多 / 箱体震荡 / 斐波那契 / 超级趋势 / 三维背离 / EMA9 / EMA21 / MA100 / EMA100 | 在指标下拉里单独开关；套轨开启后可分别开关 1 分、5 分、15 分、1 小时轨道及信号标记；MA100 为 100 根收盘价简单移动平均，EMA100 为 100 根指数移动平均；斐波那契可选自动、低点到高点、高点到低点，并可开关 1.272 / 1.618 扩展 |

判断栏左侧的因子勾选和主图开关是分开的：可以只画不计入判断，也可以只判断不画。

### 界面截图

截图文件都在仓库的 `memory/` 目录。README 用根目录相对路径引用，GitHub 会直接显示。本机跑起 `serve.js` 后，同一文件对应 `/memory/<文件名>`，例如 <http://127.0.0.1:8787/memory/_bars-180.png>。

| 截图 | 仓库路径 | 本机地址 |
| --- | --- | --- |
| 桌面 180 根 | `memory/_bars-180.png` | `/memory/_bars-180.png` |
| 桌面 360 根 | `memory/_bars-360.png` | `/memory/_bars-360.png` |
| 桌面 480 根 | `memory/_bars-480.png` | `/memory/_bars-480.png` |
| 手机 180 根 | `memory/_bars-mobile.png` | `/memory/_bars-mobile.png` |
| 企稳开关 | `memory/_hold-menu.png` | `/memory/_hold-menu.png` |
| 1 分企稳受阻 | `memory/_hold-live.png` | `/memory/_hold-live.png` |
| 5 分企稳受阻 | `memory/_hold-live-5m.png` | `/memory/_hold-live-5m.png` |
| 合成样本标注 | `memory/_hold-synth.png` | `/memory/_hold-synth.png` |
| 真实行情超级趋势 | `memory/_trend-live-st.png` | `/memory/_trend-live-st.png` |
| 合成箱体 + 超级趋势 | `memory/_trend-box-synth.png` | `/memory/_trend-box-synth.png` |

**根数：180 / 360 / 480**

![360 根](memory/_bars-360.png)

![480 根](memory/_bars-480.png)

**手机**

![手机宽度 180 根](memory/_bars-mobile.png)

**企稳 / 受阻**

开关在指标下拉。影线探到支撑、均线或前低后收盘守在这一侧标企稳；碰到压力或前高后收盘仍在下方标受阻。正在走的那根只标预备。

![指标下拉中的企稳开关](memory/_hold-menu.png)

![1 分钟真实行情上的企稳与受阻](memory/_hold-live.png)

![5 分钟真实行情上的企稳与受阻](memory/_hold-live-5m.png)

![合成样本上的企稳与受阻标注](memory/_hold-synth.png)

**超级趋势 / 箱体震荡**

超级趋势开在指标下拉，设置栏可调周期与倍数，右侧读数给出当前方向、翻转位、距现价距离和本段已走根数。

![真实行情上的超级趋势](memory/_trend-live-st.png)

箱体震荡需要上下沿各有两次以上触碰才画；下图是合成的横向震荡样本，同时开了超级趋势。

![合成箱体样本上的箱体震荡与超级趋势](memory/_trend-box-synth.png)

### 其它界面

- 红涨绿跌 / 红跌绿涨，写入本机
- 黄金显示各交易所开盘时段（状态条，不弹提醒）
- 模拟交易：多笔订单，按品种分 key 存在本机，按点击时的最新价开平，不向交易所发单
- 快单窗口可拖动，触发后会把开仓价、平仓价和盈亏价差记入模拟订单

## 数据从哪来

全部是 Gate.io 公共接口。

| 品种 | REST | WebSocket |
| --- | --- | --- |
| 黄金 | `/api/v4/tradfi` | `wss://fx-ws.gateio.ws/v4/ws/tradfi` |
| ETH / BTC | `/api/v4/futures/usdt` | `wss://fx-ws.gateio.ws/v4/ws/usdt` |

`serve.js` 把浏览器请求转到这些地址：

- `/api/v4/tradfi/*`、`/api/v4/futures/*` → `api.gateio.ws`
- `/ws/tradfi` → `fx-ws.gateio.ws/v4/ws/tradfi`
- `/ws/futures` → `fx-ws.gateio.ws/v4/ws/usdt`

本地服务和 MCP 均支持通过 `GATE_API_HOST` 切换 REST 域名，默认 `api.gateio.ws`。例如使用国内备用网站域名：

```bash
GATE_API_HOST=www.gatenode.cash node serve.js
```

页面顶部的「K线域名」可选择服务默认、`api.gateio.ws` 或 `www.gatenode.cash`。选择按浏览器保存在本地，不影响其他用户或 MCP；切换后页面重新加载，历史 K 线、REST 报价和其他 REST 行情统一使用该域名，实时 WebSocket 推送地址不变。「服务默认」使用服务端 `GATE_API_HOST`。请求仍由本地服务转发，因此可用性取决于运行该服务的网络。备用域名若返回网站验证页，页面会明确报错，可手动切回默认地址。

该变量只接受主机名，不包含 `https://`、端口或路径；请求固定使用 HTTPS。修改后需重启服务，不会自动切换域名，也不改变 WebSocket 地址。实测 `www.gatenode.cash` 的 API 路径返回网站验证脚本，尚未确认能提供有效行情 JSON 或在中国网络可用；遇到此情况会报告非 JSON 错误，可取消该变量恢复默认域名。

1 分、5 分、15 分、1 小时、4 小时、1 日的 K 线和报价走实时推送，大约 250 毫秒更新一次，历史根用 REST 补齐。黄金 10 秒线有 REST 历史，但 TradFi 推送通道不更新 10 秒，正在走的那根用报价按 10 秒归桶。永续 10 秒线推送通道会更新。

黄金 K 线没有成交量。永续 K 线有量，主图仍按价格结构画，没有另开量能副图。

页面优先直连 Gate.io WebSocket；连不上时再走本机 `/ws/tradfi` 或 `/ws/futures` 转发（5 分钟后重连会自动再尝试直连）。

### 多台不同公网 IP 电脑访问

- **ETH / BTC 永续 REST**：浏览器原生直连 `https://api.gateio.ws/api/v4/futures/*`（走每台电脑自己的公网 IP，不经过服务器；异常时自动回退服务端代理）。
- **黄金 / USIDX（TradFi）REST**：Gate.io 未给 TradFi 接口返回 CORS 头，提供两种可选的客户端免 CORS 桥接，装好后同样 100% 走访问者自己的公网 IP（页面顶栏悬停状态与价格下方会显示 `本机IP`）：
  1. **油猴脚本**：安装 Tampermonkey / Violentmonkey 后，直接访问 `http://<服务地址>/tools/gate-direct.user.js` 导入。
  2. **Chrome / Edge 扩展**：打开扩展管理页开启「开发者模式」，点击「加载已解压的扩展程序」选择仓库内 `tools/gate-direct-ext/` 目录。
- **未装插件兜底**：`serve.js` 内置同请求并发合并（Singleflight）、分周期内存缓存（`10s` 5s / `1m` 15s / `3m–15m` 30s / `1h–1d` 60s）与全局上游并发队列（上限 3 并发），并原样透传 429 限流，多机同时访问也不会打满 6 并发。

## MCP 服务器

`server.js` 用标准输入输出提供 Gate.io CFD 公共查询，无需 API 密钥。工具名：

- `gate_cfd_list_categories`：品种类别
- `gate_cfd_list_symbols`：品种列表，可按类别过滤
- `gate_cfd_get_ticker`：单品种实时行情
- `gate_cfd_get_klines`：K 线，周期 `1m` / `5m` / `15m` / `30m` / `1h` / `4h` / `1d`

示例配置（把路径换成你的本机目录）：

```json
{
  "mcpServers": {
    "gate-cfd": {
      "command": "node",
      "args": ["D:/project/ai/xauusd/server.js"],
      "env": { "GATE_API_HOST": "www.gatenode.cash" }
    }
  }
}
```

MCP 只覆盖 CFD / TradFi。ETH、BTC 永续请用分钟台或 `serve.js` 的 futures 转发。

上述 `env` 用于选择备用域名；删除它即可使用默认域名。也可直接运行 `GATE_API_HOST=www.gatenode.cash node server.js`。

## 本机记住什么

开关、配色、模拟订单、左侧栏宽度、快单窗口位置等写在浏览器 `localStorage`，键名以 `gold-minute-` 开头，按品种分开存放。清站点数据就会丢掉这些记录。

## 免责声明

这是结构对照工具，不预测涨跌，不构成投资建议，也不会代你下单。点差过大时纸面开单会暂停。更细的口径、节假日和形态规则写在页面底部「数据说明与免责声明」。
