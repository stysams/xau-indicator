import { fmtAxis, fmtBarTime, px } from '../core/format.js';
import { rsi } from '../core/math.js';
import { getBollMacd } from '../indicators/boll.js';
import { getBox } from '../indicators/box.js';
import { getDiv3 } from '../indicators/div3.js';
import { fibRatioText, getFib } from '../indicators/fib.js';
import { getHkld } from '../indicators/hkld.js';
import { getHold } from '../indicators/hold.js';
import { getHs, hsNeckAt } from '../indicators/hs.js';
import { getPatSr } from '../indicators/pattern-sr.js';
import { markText, patternWording } from '../indicators/pattern-status.js';
import { getPatternPlan } from '../indicators/pattern.js';
import { getPatternLevels } from '../indicators/pattern-level.js';
import { getOrderRange } from '../indicators/pattern-range.js';
import { getPoc } from '../indicators/poc.js';
import { getPb } from '../indicators/pb.js';
import { getSmc } from '../indicators/smc.js';
import { getManualSr, getSr, manualSrSignature, srTitle } from '../indicators/sr.js';
import { getStack, STACK_TFS, stackMarkIndex } from '../indicators/stack.js';
import { getSuperTrend } from '../indicators/supertrend.js';
import { getTrap } from '../indicators/trap.js';
import { $, H, PAD, W, chartBox, setChartSize, state } from '../state.js';
import { simOpenOrders } from '../trade/sim.js';
import { bollDash, bollSt, syncManualSrUi } from '../ui/indicator-menu.js';
import { averageColor, renderChartLegend } from './legend.js';
import { drawOscPanes, findPane, oscLayout, paneY } from './osc.js';
import { clipSegmentX, drawBox, drawDiv3, drawFib, drawHkld, drawHold, drawOrderRange, drawPatSr, drawPatternLevels, drawPatternPlan, drawPbSetup, drawPoc, drawTrapSetup } from './overlays.js';
import { renderPocStatus } from './panels.js';
import { drawSignalRail } from './signal-rail.js';
import { bollAreaD, lineD, lineSegD, svgEl } from './svg.js';
import { aiOverlaySignature, aiTooltipLineForBar, drawAiOverlay, expandScaleForAi } from './ai-overlay.js';
import { drawFastOverlay, drawSimOverlay, openFastTrade, placeFastTags } from './trade-overlay.js';
import { candleBodyWidth, chartSlice, chartXScale, defaultViewCount, priceLevelsInRange, priceRangeForMagnify, updateZoomLabel } from './viewport.js';

function stackLevelSignature(pack) {
  const layers = (pack && pack.layers) || {};
  return STACK_TFS.map((tf) => {
    const layer = layers[tf.id];
    if (!layer || !layer.ok) return tf.id + ':none';
    return tf.id + ':' + [layer.lastUp, layer.lastMid, layer.lastDn].join(',');
  }).join('|');
}

// 画布跟随容器的实际像素，文字和蜡烛不再被拉伸
function syncChartBox(chart, size) {
  const box = $('chartWrap');
  if (!box || !(size ? setChartSize(size.width, size.height) : setChartSize(box.clientWidth, box.clientHeight))) return;
  chart.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
}

// size 只给小窗用：临时按指定尺寸画，画完由调用方再画一次恢复
export function drawChart(klines, ticker, hover, size) {
  const chart = $('chart');
  syncChartBox(chart, size);
  chart.replaceChildren();
  const usidxResizer = $('usidxResizer');
  if (usidxResizer) usidxResizer.hidden = true;
  $('chartEmpty').style.display = klines.length ? 'none' : 'grid';
  if (!klines.length) {
    renderChartLegend(null);
    hideCrosshair();
    placeLastTag(null);
    placeFastTags();
    return;
  }

  const view = chartSlice(klines);
  const vis = view.bars;
  const averageSeries = view.averageSeries || [];
  const smcPack = (state.ind.smc || state.ind.smcSig) ? getSmc(klines) : null;
  const smc = state.ind.smc ? smcPack : null;
  const hs = state.ind.hs ? getHs(klines) : null;
  const sr = state.ind.sr ? getSr(klines) : null;
  const patSr = state.ind.patSr ? getPatSr(klines) : null;
  const srMode = state.srMode || 'normal';
  const swing = (sr && srMode === 'swing') ? sr.swing : null;
  const manualSr = getManualSr(klines, ticker);
  const manualLevels = manualSr.levels;
  syncManualSrUi(klines, ticker);
  const pbPack = (state.ind.bounce || state.ind.pull) ? getPb(klines) : null;
  const bounce = (state.ind.bounce && pbPack) ? pbPack.bounce : null;
  const pull = (state.ind.pull && pbPack) ? pbPack.pull : null;
  const trap = state.ind.trap ? getTrap(klines) : null;
  const hold = state.ind.hold ? getHold(klines) : null;
  const hkld = state.ind.hkld ? getHkld(klines) : null;
  const fib = state.ind.fib ? getFib(klines) : null;
  const stPack = state.ind.st ? getSuperTrend(klines) : null;
  const box = state.ind.box ? getBox(klines) : null;
  const poc = state.ind.poc ? getPoc(klines, view) : null;
  const div3 = state.ind.div3 ? getDiv3(klines) : null;
  const pattern = state.ind.pattern ? getPatternPlan(klines, ticker) : null;
  const rails = pattern && pattern.ok && pattern.rails;
  const patLevels = state.ind.pattern && state.patternLevelsOn ? getPatternLevels(klines) : null;
  let lo = Infinity, hi = -Infinity;
  vis.forEach((k) => { lo = Math.min(lo, k.l); hi = Math.max(hi, k.h); });
  const candleLo = lo, candleHi = hi;
  // 放大后价格轴贴合可见蜡烛；窄屏的默认视窗不算放大，仍要容下布林带和点位
  const fitCandles = view.count < defaultViewCount(klines.length);
  averageSeries.forEach((line) => line.values.forEach((v) => { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }));
  if (state.ind.vwap) {
    view.vwap.forEach((v) => { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
  }
  if (state.ind.boll) {
    const addBand = (up, dn) => {
      up.concat(dn).forEach((v) => {
        if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      });
    };
    if (state.ind.boll2) addBand(view.bollUp, view.bollDn);
    if (state.ind.boll1) addBand(view.boll1Up, view.boll1Dn);
    if (state.ind.boll3) addBand(view.boll3Up, view.boll3Dn);
    view.bollMid.forEach((v) => { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
  }
  const fastTr = openFastTrade();
  if (state.ind.fast && fastTr) {
    [fastTr.entry, fastTr.tp, fastTr.sl].forEach((v) => {
      if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    });
  }
  if (rails) {
    [rails.up1, rails.up2, rails.lo1, rails.lo2].filter(Boolean).forEach((line) => line.slice(view.start, view.end).forEach((v) => {
      if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }));
  }
  if (pattern && pattern.ok) {
    if (pattern.active) {
      const ao = pattern.active;
      [ao.entry, ao.sl, ao.tp1, ao.tp2].forEach((v) => {
        if (v != null && Number.isFinite(v)) {
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
      });
    }
    const patSpan = (hi - lo) || 1;
    const markPad = patSpan * 0.055;
    (pattern.signals || pattern.marks || []).forEach((mk) => {
      if (!mk || mk.i < view.start || mk.i >= view.end) return;
      const bar = klines[mk.i];
      if (!bar) return;
      const below = mk.below != null ? mk.below : mk.dir > 0;
      if (below && Number.isFinite(bar.l)) lo = Math.min(lo, bar.l - markPad);
      if (!below && Number.isFinite(bar.h)) hi = Math.max(hi, bar.h + markPad);
    });
  }
  simOpenOrders().forEach((o) => {
    if (o.entry != null) { lo = Math.min(lo, o.entry); hi = Math.max(hi, o.entry); }
  });
  manualLevels.forEach((lv) => {
    if (lv && Number.isFinite(lv.price)) {
      lo = Math.min(lo, lv.price);
      hi = Math.max(hi, lv.price);
    }
  });
  const aiExpanded = expandScaleForAi(lo, hi, candleLo, candleHi);
  lo = aiExpanded.lo;
  hi = aiExpanded.hi;
  if (hs && hs.patterns) {
    hs.patterns.forEach((p) => {
      [p.ls, p.t1, p.head, p.t2, p.rs].forEach((pt) => {
        if (pt && pt.price != null) { lo = Math.min(lo, pt.price); hi = Math.max(hi, pt.price); }
      });
      if (p.status === 'confirmed' && p.target != null) {
        lo = Math.min(lo, p.target);
        hi = Math.max(hi, p.target);
      }
    });
  }
  if (sr) {
    const lastPx = vis[vis.length - 1] && vis[vis.length - 1].c;
    const span = (hi - lo) || 1;
    const cap = Math.max((sr.atrv || 0) * 1.8, span * 0.16);
    const allow = (p) => p != null && lastPx != null && Math.abs(p - lastPx) <= cap;
    if (sr.nearSup && allow(sr.nearSup.price)) lo = Math.min(lo, sr.nearSup.price);
    if (sr.nearRes && allow(sr.nearRes.price)) hi = Math.max(hi, sr.nearRes.price);
    if (sr.nearTest && allow(sr.nearTest.price)) {
      lo = Math.min(lo, sr.nearTest.price);
      hi = Math.max(hi, sr.nearTest.price);
    }
  }
  if (patSr && patSr.ok) {
    const lastPx = vis[vis.length - 1] && vis[vis.length - 1].c;
    const span = (hi - lo) || 1;
    const cap = Math.max((patSr.atrv || 0) * 2.0, span * 0.18);
    const allow = (p) => p != null && lastPx != null && Math.abs(p - lastPx) <= cap;
    if (patSr.nearSup && allow(patSr.nearSup.price)) lo = Math.min(lo, patSr.nearSup.zoneLo != null ? patSr.nearSup.zoneLo : patSr.nearSup.price);
    if (patSr.nearRes && allow(patSr.nearRes.price)) hi = Math.max(hi, patSr.nearRes.zoneHi != null ? patSr.nearRes.zoneHi : patSr.nearRes.price);
    if (patSr.nearTest && allow(patSr.nearTest.price)) {
      lo = Math.min(lo, patSr.nearTest.zoneLo != null ? patSr.nearTest.zoneLo : patSr.nearTest.price);
      hi = Math.max(hi, patSr.nearTest.zoneHi != null ? patSr.nearTest.zoneHi : patSr.nearTest.price);
    }
  }
  if (patLevels && patLevels.ok) {
    // 只把最近的支撑、压力纳入价格轴，且不超过可见区间的两成，避免压扁 K 线
    const cap = Math.max(patLevels.unit * 2, ((hi - lo) || 1) * 0.2);
    const top = patLevels.res[0];
    const bot = patLevels.sup[0];
    if (top && top.hi - hi <= cap) hi = Math.max(hi, top.hi);
    if (bot && lo - bot.lo <= cap) lo = Math.min(lo, bot.lo);
  }
  function pbExpand(pack) {
    if (!pack || pack.status === 'none') return;
    (pack.points || []).forEach((pt) => {
      if (pt && pt.price != null) { lo = Math.min(lo, pt.price); hi = Math.max(hi, pt.price); }
    });
    if (pack.status === 'trigger' && pack.target != null) {
      lo = Math.min(lo, pack.target);
      hi = Math.max(hi, pack.target);
    }
  }
  pbExpand(bounce);
  pbExpand(pull);
  if (trap && trap.status !== 'none') {
    if (trap.level != null) {
      lo = Math.min(lo, trap.level);
      hi = Math.max(hi, trap.level);
    }
    if (trap.sweepPx != null) {
      lo = Math.min(lo, trap.sweepPx);
      hi = Math.max(hi, trap.sweepPx);
    }
    pbExpand(trap);
  }
  if (hold && hold.ok) {
    (hold.marks || []).forEach((mk) => {
      if (mk.price != null) {
        lo = Math.min(lo, mk.price, mk.tap != null ? mk.tap : mk.price);
        hi = Math.max(hi, mk.price, mk.tap != null ? mk.tap : mk.price);
      }
    });
  }
  if (hkld && hkld.ok) {
    if (hkld.longPx != null) {
      lo = Math.min(lo, hkld.longLo != null ? hkld.longLo : hkld.longPx, hkld.longPx);
      hi = Math.max(hi, hkld.longHi != null ? hkld.longHi : hkld.longPx, hkld.longPx);
    }
    if (hkld.shortPx != null) {
      lo = Math.min(lo, hkld.shortLo != null ? hkld.shortLo : hkld.shortPx, hkld.shortPx);
      hi = Math.max(hi, hkld.shortHi != null ? hkld.shortHi : hkld.shortPx, hkld.shortPx);
    }
    if (hkld.breakLevel != null) {
      lo = Math.min(lo, hkld.breakLevel);
      hi = Math.max(hi, hkld.breakLevel);
    }
  }
  if (fib && fib.ok) {
    const lastVis = vis[vis.length - 1] && vis[vis.length - 1].c;
    const span = (hi - lo) || 1;
    const cap = Math.max((fib.atrv || 0) * 2.2, span * 0.22);
    (fib.levels || []).forEach((lv) => {
      if (lv.ext && state.fibExt) {
        lo = Math.min(lo, lv.price);
        hi = Math.max(hi, lv.price);
        return;
      }
      if (lv.ext) return;
      if (lastVis == null || Math.abs(lv.price - lastVis) > cap) return;
      lo = Math.min(lo, lv.price);
      hi = Math.max(hi, lv.price);
    });
  }
  if (stPack && stPack.ok) {
    const a = Math.max(0, view.start);
    const b = Math.min(klines.length, view.end);
    for (let i = a; i < b; i++) {
      const v = stPack.st[i];
      if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
  }
  if (box && box.ok) {
    lo = Math.min(lo, box.bottom);
    hi = Math.max(hi, box.top);
    if (box.target != null && Number.isFinite(box.target)) {
      lo = Math.min(lo, box.target);
      hi = Math.max(hi, box.target);
    }
    const ext = box.extension;
    if (ext && ext.upper && ext.lower) {
      const plotW0 = W - PAD.l - PAD.r;
      const slots0 = Math.max(1, view.count);
      const slot0 = plotW0 / slots0;
      const rightX0 = W - PAD.r;
      const projected = (line) => {
        const xAt = PAD.l + (line.toI - view.start + 0.5) * slot0;
        const extra = Math.max(0, (rightX0 - xAt) / Math.max(1, slot0));
        return line.intercept + line.slope * (line.toI + extra);
      };
      [ext.upper, ext.lower].forEach((line) => {
        const end = projected(line);
        if (Number.isFinite(end)) {
          lo = Math.min(lo, end);
          hi = Math.max(hi, end);
        }
      });
    }
  }
  if (poc && poc.ok && poc.val != null && poc.vah != null) {
    lo = Math.min(lo, poc.val);
    hi = Math.max(hi, poc.vah);
  }
  const plotW = W - PAD.l - PAD.r;
  const osc = oscLayout();
  const plotH = osc.plotH;
  const plotBottom = osc.plotBottom;
  const nBars = vis.length;
  const lastPx = nBars ? vis[nBars - 1].c : null;
  const stackLevels = [];
  let stackSig = '';
  if (state.ind.stack) {
    const stackPack = getStack();
    stackSig = stackLevelSignature(stackPack);
    const stackLayers = (stackPack && stackPack.layers) || {};
    const stackColors = {
      '1m': 'var(--accent)',
      '5m': 'var(--accent-2)',
      '15m': 'var(--ink-2)',
      '1h': 'var(--ink-1)',
    };
    STACK_TFS.slice().reverse().forEach((tf, tfIndex) => {
      if (state.stackDraw[tf.id] === false) return;
      const layer = stackLayers[tf.id];
      if (!layer || !layer.ok) return;
      [
        { key: 'up', lab: '上轨', price: layer.lastUp, dash: '6 4', width: '1' },
        { key: 'mid', lab: '中轨', price: layer.lastMid, dash: '', width: '1.25' },
        { key: 'dn', lab: '下轨', price: layer.lastDn, dash: '2 3', width: '1' },
      ].forEach((band) => {
        if (band.price == null || !Number.isFinite(band.price)) return;
        stackLevels.push(Object.assign({}, band, {
          tf: tf.id,
          tfName: tf.name,
          labelSlot: tfIndex,
          color: stackColors[tf.id] || 'var(--ink-2)',
          id: 'ck-stack-' + tf.id + '-' + band.key,
        }));
      });
    });
  }
  // 放大时间轴后，价格轴要跟随可见蜡烛的高低点。
  if (fitCandles) {
    lo = candleLo;
    hi = candleHi;
  }
  const padY = (hi - lo) * 0.08 || 1;
  lo -= padY; hi += padY;
  const priceOffset = Number(state.priceOffset) || 0;
  lo += priceOffset;
  hi += priceOffset;
  // The left +/- controls change only the vertical price scale. Unlike a CSS
  // transform this keeps candles, labels and overlays at a stable pixel size.
  const scaledRange = priceRangeForMagnify(lo, hi, state.chartMagnify);
  lo = scaledRange.lo;
  hi = scaledRange.hi;
  // 套轨是当前时点的多周期参考线，不能把历史/放大视窗的价格轴拉回当前价。
  // 仅绘制落在当前轴范围内的轨道，避免固定轨道压缩可见 K 线。
  const visibleStackLevels = priceLevelsInRange(stackLevels, lo, hi);
  const xScale = chartXScale(view, PAD.l, W - PAD.r);
  const slot = xScale.slotW;
  // 留出更明显的槽间距；滚轮放大后 K 线保持细长，不让实体铺满横向空间。
  const bodyW = candleBodyWidth(slot);
  const wickW = bodyW < 1.7
    ? Math.max(0.55, bodyW * 0.9)
    : Math.min(2.1, Math.max(0.85, bodyW * 0.08));
  const bodyStroke = bodyW < 2.2
    ? Math.max(0.35, Math.min(0.95, bodyW * 0.22))
    : Math.min(1.4, Math.max(0.7, bodyW * 0.05));
  const hollowUp = bodyW >= 2.2 && !chartBox.narrow;
  const i0 = Math.max(0, view.start);
  const x = xScale.local;
  const xi = xScale.index;
  const y = (v) => PAD.t + (hi - v) / (hi - lo) * plotH;
  const vx = xScale.clampedIndex;
  const lastY = (state.ind.last && lastPx != null) ? y(lastPx) : null;

  const gGrid = svgEl('g', { opacity: '.55' });
  for (let i = 0; i < 5; i++) {
    const v = lo + (hi - lo) * i / 4;
    const yy = y(v);
    gGrid.appendChild(svgEl('line', {
      x1: PAD.l, x2: W - PAD.r, y1: yy, y2: yy,
      stroke: 'var(--grid)', 'stroke-width': '1',
    }));
    if (lastY != null && Math.abs(yy - lastY) < 13) continue;
    const t = svgEl('text', {
      x: W - PAD.r + 6, y: yy + 4,
      fill: 'var(--ink-3)', 'font-size': '11', 'font-family': 'var(--font-mono)',
    });
    t.textContent = v.toFixed(2);
    gGrid.appendChild(t);
  }
  chart.appendChild(gGrid);

  const priceClip = svgEl('clipPath', { id: 'ck-price-clip' });
  priceClip.appendChild(svgEl('rect', { x: 0, y: PAD.t, width: W, height: plotH }));
  const defs = svgEl('defs', {});
  defs.appendChild(priceClip);
  chart.appendChild(defs);
  const svg = svgEl('g', { 'clip-path': 'url(#ck-price-clip)' });
  chart.appendChild(svg);

  if (state.ind.boll) {
    function polyB(arr, stroke, dash, id, width, op) {
      const d = lineD(arr, x, y);
      if (!d) return;
      const attrs = {
        d: d, fill: 'none', stroke: stroke, 'stroke-width': width || '1.2',
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      };
      if (dash) attrs['stroke-dasharray'] = dash;
      if (op) attrs.opacity = op;
      const path = svgEl('path', attrs);
      path.setAttribute('id', id);
      svg.appendChild(path);
    }
    function fillB(up, dn, color, id) {
      if (!color) return;
      const area = bollAreaD(up, dn, x, y);
      if (!area) return;
      const p = svgEl('path', {
        d: area, fill: color, stroke: 'none', 'fill-opacity': '.16',
      });
      p.setAttribute('id', id);
      svg.appendChild(p);
    }
    const s1 = bollSt(1);
    const s2 = bollSt(2);
    const s3 = bollSt(3);
    if (state.ind.boll3 && s3.fillOn) fillB(view.boll3Up, view.boll3Dn, s3.fill, 'ck-boll3-fill');
    if (state.ind.boll2 && s2.fillOn) fillB(view.bollUp, view.bollDn, s2.fill, 'ck-boll-fill');
    if (state.ind.boll1 && s1.fillOn) fillB(view.boll1Up, view.boll1Dn, s1.fill, 'ck-boll1-fill');
    if (state.ind.boll3) {
      polyB(view.boll3Up, s3.line, bollDash(3), 'ck-boll3-up', '1');
      polyB(view.boll3Dn, s3.line, bollDash(3), 'ck-boll3-dn', '1');
    }
    if (state.ind.boll2) {
      polyB(view.bollUp, s2.line, bollDash(2), 'ck-boll-up', '1.2');
      polyB(view.bollDn, s2.line, bollDash(2), 'ck-boll-dn', '1.2');
    }
    polyB(view.bollMid, s2.line, '', 'ck-boll-mid', '1.4');
    if (state.ind.boll1) {
      polyB(view.boll1Up, s1.line, bollDash(1), 'ck-boll1-up', '1');
      polyB(view.boll1Dn, s1.line, bollDash(1), 'ck-boll1-dn', '1');
    }
  }

  if (visibleStackLevels.length) {
    const usedY = {};
    visibleStackLevels.forEach((level) => {
      const yy = y(level.price);
      const line = svgEl('line', {
        x1: PAD.l, x2: W - PAD.r,
        y1: yy.toFixed(1), y2: yy.toFixed(1),
        stroke: level.color, 'stroke-width': level.width,
        'stroke-dasharray': level.dash, opacity: '.42',
      });
      line.setAttribute('id', level.id);
      const title = svgEl('title', {});
      title.textContent = level.tfName + '布林' + level.lab + ' ' + px(level.price);
      line.appendChild(title);
      svg.appendChild(line);

      const slotY = usedY[level.tf] || [];
      let labY = Math.max(PAD.t + 10, Math.min(plotBottom - 4, yy - 4));
      slotY.forEach((uy) => {
        if (Math.abs(uy - labY) < 12) labY = Math.min(plotBottom - 4, uy + 12);
      });
      slotY.push(labY);
      usedY[level.tf] = slotY;
      const lab = svgEl('text', {
        x: (PAD.l + plotW * (0.2 + level.labelSlot * 0.2)).toFixed(1),
        y: labY.toFixed(1),
        fill: level.color,
        'font-size': '9.5',
        'font-weight': '650',
        'font-family': 'var(--font-mono)',
        'text-anchor': 'middle',
        stroke: 'var(--bg)',
        'stroke-width': '3',
        'paint-order': 'stroke',
        opacity: '.68',
      });
      lab.textContent = level.tfName + ' ' + level.lab + ' ' + px(level.price);
      svg.appendChild(lab);
    });
  }

  if (smc) {
    const gFvg = svgEl('g', { opacity: '.28' });
    smc.fvgs.forEach((g) => {
      const x1 = vx(g.i0);
      const x2 = vx(g.end);
      const top = y(g.top);
      const bot = y(g.bot);
      gFvg.appendChild(svgEl('rect', {
        x: Math.min(x1, x2),
        y: Math.min(top, bot),
        width: Math.max(2, Math.abs(x2 - x1)),
        height: Math.max(1.5, Math.abs(bot - top)),
        fill: g.dir > 0 ? 'var(--up)' : 'var(--down)',
      }));
    });
    svg.appendChild(gFvg);
    const gOb = svgEl('g', { opacity: '.22' });
    smc.obs.forEach((ob) => {
      const x1 = vx(ob.i) - bodyW / 2;
      const x2 = vx(ob.end);
      const top = y(ob.top);
      const bot = y(ob.bot);
      gOb.appendChild(svgEl('rect', {
        x: Math.min(x1, x2),
        y: Math.min(top, bot),
        width: Math.max(2, Math.abs(x2 - x1)),
        height: Math.max(1.5, Math.abs(bot - top)),
        fill: ob.dir > 0 ? 'var(--up)' : 'var(--down)',
        stroke: ob.dir > 0 ? 'var(--up)' : 'var(--down)',
        'stroke-width': '1',
        opacity: '.95',
      }));
    });
    svg.appendChild(gOb);
  }

  if (box && box.ok) {
    drawBox(svg, box, xi, y, W - PAD.r);
  }
  if (poc && poc.ok) {
    drawPoc(svg, poc, xi, y, W - PAD.r, PAD.t, plotBottom, lo, hi);
  }
  if (state.ind.poc) {
    renderPocStatus(klines, view);
  }
  if (div3 && div3.ok) {
    drawDiv3(svg, div3, xi, y, view, W - PAD.r);
  }

  if (state.ind.hl && ticker && ticker.high && ticker.low) {
    [ticker.high, ticker.low].forEach((lv, idx) => {
      if (lv < lo || lv > hi) return;
      svg.appendChild(svgEl('line', {
        x1: PAD.l, x2: W - PAD.r, y1: y(lv), y2: y(lv),
        stroke: idx ? 'var(--down)' : 'var(--up)',
        'stroke-width': '1', 'stroke-dasharray': '3 4', opacity: '.45',
      }));
    });
  }

  if (swing && swing.hi > swing.lo && swing.hi >= lo && swing.lo <= hi) {
    const sx = Math.max(PAD.l, vx(swing.startI));
    const ex = W - PAD.r;
    const top = y(swing.hi);
    const bot = y(swing.lo);
    const gSwing = svgEl('g', { opacity: '.78' });
    gSwing.appendChild(svgEl('rect', {
      x: sx.toFixed(1), y: Math.min(top, bot).toFixed(1),
      width: Math.max(2, ex - sx).toFixed(1), height: Math.max(1.5, Math.abs(bot - top)).toFixed(1),
      fill: 'var(--accent-2)', opacity: '.055',
    }));
    const fromPrice = swing.dir > 0 ? swing.lo : swing.hi;
    const toPrice = swing.dir > 0 ? swing.hi : swing.lo;
    const swSeg = clipSegmentX(xi(swing.startI), y(fromPrice), xi(swing.endI), y(toPrice), PAD.l, W - PAD.r);
    if (swSeg) {
      gSwing.appendChild(svgEl('line', {
        x1: swSeg.x1.toFixed(1), x2: swSeg.x2.toFixed(1),
        y1: swSeg.y1.toFixed(1), y2: swSeg.y2.toFixed(1),
        stroke: 'var(--accent-2)', 'stroke-width': '1.35',
        'stroke-dasharray': swing.status === 'forming' ? '3 4' : '', opacity: '.72',
        'vector-effect': 'non-scaling-stroke',
      }));
    }
    [
      [swing.hi, swing.hiConfirmed ? '波段高（已确认）' : '波段高（进行中）', 'var(--sr-res)', swing.hiConfirmed],
      [swing.lo, swing.loConfirmed ? '波段低（已确认）' : '波段低（进行中）', 'var(--sr-sup)', swing.loConfirmed],
    ].forEach((row) => {
      const yy = y(row[0]);
      gSwing.appendChild(svgEl('line', {
        x1: sx.toFixed(1), x2: ex.toFixed(1), y1: yy.toFixed(1), y2: yy.toFixed(1),
        stroke: row[2], 'stroke-width': '1.15',
        'stroke-dasharray': row[3] ? '3 3' : '2 5', opacity: row[3] ? '.78' : '.58',
        'vector-effect': 'non-scaling-stroke',
      }));
      const lab = svgEl('text', {
        x: (ex - 4).toFixed(1), y: (yy - 4).toFixed(1), fill: row[2],
        'font-size': '10', 'font-weight': '650', 'font-family': 'var(--font)', 'text-anchor': 'end',
        stroke: 'var(--bg)', 'stroke-width': '3', 'paint-order': 'stroke',
      });
      lab.textContent = row[1] + ' ' + px(row[0]);
      gSwing.appendChild(lab);
    });
    svg.appendChild(gSwing);
  }

  const gC = svgEl('g', { id: 'ck-candles' });
  vis.forEach((k, i) => {
    const xc = x(i);
    const up = k.c >= k.o;
    const color = up ? 'var(--up)' : 'var(--down)';
    const isLast = view.follow && i === nBars - 1;
    const wick = svgEl('line', {
      x1: xc, x2: xc, y1: y(k.h), y2: y(k.l),
      stroke: color, 'stroke-width': String(wickW),
    });
    if (isLast) wick.setAttribute('id', 'ck-wick');
    gC.appendChild(wick);
    const top = y(Math.max(k.o, k.c));
    const bot = y(Math.min(k.o, k.c));
    const bh = Math.max(Math.min(1.2, bodyW), bot - top);
    const body = svgEl('rect', {
      x: xc - bodyW / 2, y: top, width: bodyW, height: bh,
      fill: (up && hollowUp) ? 'var(--bg)' : color,
      stroke: color, 'stroke-width': String(bodyStroke),
    });
    if (isLast) body.setAttribute('id', 'ck-body');
    gC.appendChild(body);
  });
  svg.appendChild(gC);

  function poly(arr, stroke, dash, id) {
    const d = lineD(arr, x, y);
    if (!d) return;
    const path = svgEl('path', {
      d: d, fill: 'none', stroke: stroke, 'stroke-width': '1.6',
      'stroke-dasharray': dash || '', 'stroke-linejoin': 'round',
    });
    if (id) path.setAttribute('id', id);
    svg.appendChild(path);
  }
  averageSeries.forEach((line, i) => {
    poly(line.values, averageColor(i), line.kind === 'ema' ? '4 2' : '', 'ck-average-' + line.id);
  });
  if (state.ind.vwap) poly(view.vwap, 'var(--accent-2)', '6 3', 'ck-vwap');

  // KC 档的双通道、指标 1 / 2 / 3 的单通道，只画到最后一根已收盘的 K 线
  if (rails) {
    const kcLine = (key, stroke, width, dash) => {
      const d = lineSegD(rails[key].slice(i0, i0 + nBars), x, y);
      if (d) svg.appendChild(svgEl('path', { id: 'ck-kc-' + key, d: d, fill: 'none', stroke: stroke, 'stroke-width': width, 'stroke-dasharray': dash, opacity: '.75' }));
    };
    if (pattern.signals) {
      // 原码配色：中轨黄色加粗，上轨红，下轨绿
      kcLine('mid', '#d4a200', '2', '');
      kcLine('up1', 'var(--red)', '1.3', '');
      kcLine('lo1', 'var(--green)', '1.3', '');
    } else {
      kcLine('mid', 'var(--ink-3)', '1.4', '');
      ['up1', 'lo1'].forEach((key) => kcLine(key, 'var(--accent)', '1.3', ''));
      ['up2', 'lo2'].forEach((key) => kcLine(key, 'var(--warn)', '1.3', '2 3'));
    }
  }

  if (stPack && stPack.ok) {
    const stUpVis = stPack.up.slice(i0, i0 + nBars);
    const stDnVis = stPack.dn.slice(i0, i0 + nBars);
    function stLine(arr, stroke, id) {
      const d = lineSegD(arr, x, y);
      if (!d) return;
      // 先绘制同色光晕，再叠加清晰主线，使趋势段不与均线混淆。
      const glow = svgEl('path', {
        d: d, fill: 'none', stroke: stroke, 'stroke-width': '7',
        'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity: '.24',
      });
      glow.setAttribute('id', id + '-glow');
      svg.appendChild(glow);
      const path = svgEl('path', {
        d: d, fill: 'none', stroke: stroke, 'stroke-width': '2.1',
        'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity: '1',
      });
      path.setAttribute('id', id);
      svg.appendChild(path);
    }
    stLine(stUpVis, 'var(--st-up)', 'ck-st-up');
    stLine(stDnVis, 'var(--st-down)', 'ck-st-dn');
    (stPack.flips || []).forEach((fl) => {
      if (fl.i < view.start || fl.i > view.end) return;
      const xc = vx(fl.i);
      const yy = y(fl.price);
      const upFlip = fl.dir > 0;
      const color = upFlip ? 'var(--st-up)' : 'var(--st-down)';
      const gFl = svgEl('g', {});
      const tip = svgEl('title', {});
      tip.textContent = (upFlip ? '超级趋势转多 ' : '超级趋势转空 ') + px(fl.price);
      gFl.appendChild(tip);
      gFl.appendChild(svgEl('polygon', {
        points: upFlip
          ? xc.toFixed(1) + ',' + (yy - 8.5).toFixed(1) + ' ' + (xc - 5.5).toFixed(1) + ',' + (yy + 2).toFixed(1) + ' ' + (xc + 5.5).toFixed(1) + ',' + (yy + 2).toFixed(1)
          : xc.toFixed(1) + ',' + (yy + 8.5).toFixed(1) + ' ' + (xc - 5.5).toFixed(1) + ',' + (yy - 2).toFixed(1) + ' ' + (xc + 5.5).toFixed(1) + ',' + (yy - 2).toFixed(1),
        fill: color,
        opacity: '.92',
      }));
      const lab = svgEl('text', {
        x: xc.toFixed(1),
        y: (upFlip ? yy + 14 : yy - 11).toFixed(1),
        fill: color,
        'font-size': '10.5',
        'font-weight': '750',
        'font-family': 'var(--font)',
        'text-anchor': 'middle',
        stroke: 'var(--bg)',
        'stroke-width': '3',
        'paint-order': 'stroke',
        opacity: '.92',
      });
      lab.textContent = upFlip ? '转多' : '转空';
      gFl.appendChild(lab);
      svg.appendChild(gFl);
    });
  }

  if (smc) {
    const gEv = svgEl('g', {});
    smc.events.forEach((ev) => {
      if (ev.i < view.start - 2 || ev.from > view.end) return;
      const yy = y(ev.price);
      gEv.appendChild(svgEl('line', {
        x1: vx(ev.from), x2: vx(ev.i), y1: yy, y2: yy,
        stroke: ev.dir > 0 ? 'var(--up)' : 'var(--down)',
        'stroke-width': '1', 'stroke-dasharray': '4 3', opacity: '.7',
      }));
      const lab = svgEl('text', {
        x: vx(ev.i) + 4, y: yy - 3,
        fill: ev.dir > 0 ? 'var(--up)' : 'var(--down)',
        'font-size': '10', 'font-weight': '700',
        'font-family': 'var(--font)',
      });
      lab.textContent = ev.kind;
      gEv.appendChild(lab);
    });
    svg.appendChild(gEv);
  }
  if (state.ind.smcSig && smcPack) {
    const gSig = svgEl('g', {});
    (smcPack.signals || []).forEach((sig) => {
      if (sig.i < view.start - 1 || sig.i > view.end + 1) return;
      const bar = klines[sig.i];
      if (!bar) return;
      const xc = vx(sig.i);
      const upMk = sig.dir > 0;
      const op = sig.status === 'trigger' ? '.95' : (sig.status === 'watch' ? '.78' : '.42');
      const color = upMk ? 'var(--up)' : 'var(--down)';
      let yy = upMk ? y(bar.l) + 16 : y(bar.h) - 16;
      yy = Math.max(PAD.t + 14, Math.min(plotBottom - 18, yy));
      const gOne = svgEl('g', {});
      const tip = svgEl('title', {});
      tip.textContent = sig.why || sig.title;
      gOne.appendChild(tip);
      gOne.appendChild(svgEl('polygon', {
        points: upMk
          ? xc.toFixed(1) + ',' + (yy - 8).toFixed(1) + ' ' + (xc - 6.5).toFixed(1) + ',' + (yy + 4).toFixed(1) + ' ' + (xc + 6.5).toFixed(1) + ',' + (yy + 4).toFixed(1)
          : xc.toFixed(1) + ',' + (yy + 8).toFixed(1) + ' ' + (xc - 6.5).toFixed(1) + ',' + (yy - 4).toFixed(1) + ' ' + (xc + 6.5).toFixed(1) + ',' + (yy - 4).toFixed(1),
        fill: color,
        opacity: op,
      }));
      const lab = svgEl('text', {
        x: xc.toFixed(1),
        y: (upMk ? yy + 16 : yy - 10).toFixed(1),
        fill: color,
        'font-size': '10.5',
        'font-weight': '750',
        'font-family': 'var(--font)',
        'text-anchor': 'middle',
        stroke: 'var(--bg)',
        'stroke-width': '3',
        'paint-order': 'stroke',
        opacity: op,
      });
      lab.textContent = sig.label || (upMk ? '做多' : '做空');
      gOne.appendChild(lab);
      gSig.appendChild(gOne);
    });
    svg.appendChild(gSig);
  }
  if (state.ind.stack && state.stackDraw.signal !== false) {
    const st = getStack();
    if (st && st.dir && (st.status === 'trigger' || st.status === 'watch')) {
      const ti = stackMarkIndex(klines, st.t);
      if (ti >= view.start - 1 && ti <= view.end + 1 && klines[ti]) {
        const bar = klines[ti];
        const xc = vx(ti) + 8;
        const upMk = st.dir > 0;
        const op = st.status === 'trigger' ? '.95' : '.72';
        const color = upMk ? 'var(--up)' : 'var(--down)';
        let yy = upMk ? y(bar.l) + 28 : y(bar.h) - 28;
        yy = Math.max(PAD.t + 16, Math.min(plotBottom - 20, yy));
        const gSt = svgEl('g', {});
        const tip = svgEl('title', {});
        tip.textContent = st.why || st.title;
        gSt.appendChild(tip);
        gSt.appendChild(svgEl('polygon', {
          points: xc.toFixed(1) + ',' + (yy - 7).toFixed(1) + ' ' +
            (xc + 6).toFixed(1) + ',' + yy.toFixed(1) + ' ' +
            xc.toFixed(1) + ',' + (yy + 7).toFixed(1) + ' ' +
            (xc - 6).toFixed(1) + ',' + yy.toFixed(1),
          fill: st.status === 'watch' ? 'none' : color,
          stroke: color,
          'stroke-width': '1.6',
          opacity: op,
        }));
        const lab = svgEl('text', {
          x: xc.toFixed(1),
          y: (upMk ? yy + 18 : yy - 12).toFixed(1),
          fill: color,
          'font-size': '10.5',
          'font-weight': '750',
          'font-family': 'var(--font)',
          'text-anchor': 'middle',
          stroke: 'var(--bg)',
          'stroke-width': '3',
          'paint-order': 'stroke',
          opacity: op,
        });
        lab.textContent = st.label || '套轨';
        gSt.appendChild(lab);
        svg.appendChild(gSt);
      }
    }
  }
  const smcLab = $('smcLab');
  if (smcLab) {
    if (state.ind.smcSig && smcPack && smcPack.live) smcLab.textContent = smcPack.live.title || '';
    else if (smc) smcLab.textContent = smc.label || '';
    else smcLab.textContent = '';
  }

  const hsLab = $('hsLab');
  if (hs && hs.patterns && hs.patterns.length) {
    if (hsLab) hsLab.textContent = hs.label || '';
    hs.patterns.forEach((p) => {
      const color = p.status === 'failed'
        ? 'var(--ink-3)'
        : (p.kind === 'top' ? 'var(--down)' : 'var(--up)');
      const op = p.status === 'failed' ? '.42' : (p.status === 'forming' ? '.82' : '.95');
      const pts = [p.ls, p.t1, p.head, p.t2, p.rs];
      let d = '';
      for (let idx = 0; idx < pts.length - 1; idx++) {
        const seg = clipSegmentX(
          xi(pts[idx].i), y(pts[idx].price),
          xi(pts[idx + 1].i), y(pts[idx + 1].price),
          PAD.l, W - PAD.r
        );
        if (!seg) continue;
        d += 'M' + seg.x1.toFixed(1) + ',' + seg.y1.toFixed(1) + 'L' + seg.x2.toFixed(1) + ',' + seg.y2.toFixed(1);
      }
      if (d) {
        svg.appendChild(svgEl('path', {
          d: d, fill: 'none', stroke: color,
          'stroke-width': p.status === 'confirmed' ? '1.8' : '1.45',
          'stroke-dasharray': p.status === 'forming' ? '5 4' : '',
          'stroke-linejoin': 'round',
          opacity: op,
        }));
      }
      pts.forEach((pt) => {
        const pxX = xi(pt.i);
        if (pxX < PAD.l - 1 || pxX > W - PAD.r + 1) return;
        svg.appendChild(svgEl('circle', {
          cx: pxX.toFixed(1),
          cy: y(pt.price).toFixed(1),
          r: '3.1',
          fill: color,
          opacity: op,
        }));
      });
      const extI = p.breakI != null
        ? p.breakI
        : Math.max(p.rs.i, view.start + Math.max(0, vis.length - 1), klines.length - 1);
      const neckSeg = clipSegmentX(
        xi(p.t1.i), y(hsNeckAt(p.t1, p.t2, p.t1.i)),
        xi(extI), y(hsNeckAt(p.t1, p.t2, extI)),
        PAD.l, W - PAD.r
      );
      if (neckSeg) {
        svg.appendChild(svgEl('line', {
          x1: neckSeg.x1.toFixed(1), x2: neckSeg.x2.toFixed(1),
          y1: neckSeg.y1.toFixed(1), y2: neckSeg.y2.toFixed(1),
          stroke: color, 'stroke-width': '1.25',
          'stroke-dasharray': '6 4', opacity: String(Math.max(0.5, Number(op))),
        }));
      }
      if (p.status === 'confirmed' && p.target != null) {
        const tgtSeg = clipSegmentX(
          xi(p.breakI != null ? p.breakI : p.rs.i), y(p.target),
          xi(extI), y(p.target),
          PAD.l, W - PAD.r
        );
        if (tgtSeg) {
          svg.appendChild(svgEl('line', {
            x1: tgtSeg.x1.toFixed(1),
            x2: tgtSeg.x2.toFixed(1),
            y1: tgtSeg.y1.toFixed(1),
            y2: tgtSeg.y2.toFixed(1),
            stroke: color, 'stroke-width': '1',
            'stroke-dasharray': '2 3', opacity: '.7',
          }));
        }
      }
      const yOff = (pt, isHead) => {
        const above = p.kind === 'top';
        const extra = isHead ? 12 : 9;
        return above ? -extra : extra + 3;
      };
      function hsText(txt, pt, isHead) {
        const pxX = xi(pt.i);
        if (pxX < PAD.l || pxX > W - PAD.r) return;
        const t = svgEl('text', {
          x: pxX.toFixed(1),
          y: (y(pt.price) + yOff(pt, isHead)).toFixed(1),
          fill: color,
          'font-size': isHead ? '10.5' : '10',
          'font-weight': '700',
          'font-family': 'var(--font)',
          'text-anchor': 'middle',
          stroke: 'var(--bg)',
          'stroke-width': '3',
          'paint-order': 'stroke',
          opacity: op,
        });
        t.textContent = txt;
        svg.appendChild(t);
      }
      hsText('左肩', p.ls, false);
      hsText('头', p.head, true);
      hsText(p.liveRs ? '右肩?' : '右肩', p.rs, false);
      const midI = Math.round((p.t1.i + (p.breakI != null ? p.breakI : p.t2.i)) / 2);
      const midX = xi(midI);
      if (midX >= PAD.l && midX <= W - PAD.r) {
        const neckLab = svgEl('text', {
          x: midX.toFixed(1),
          y: (y(hsNeckAt(p.t1, p.t2, midI)) + (p.kind === 'top' ? 12 : -6)).toFixed(1),
          fill: color,
          'font-size': '10',
          'font-weight': '650',
          'font-family': 'var(--font)',
          'text-anchor': 'middle',
          stroke: 'var(--bg)',
          'stroke-width': '3',
          'paint-order': 'stroke',
          opacity: op,
        });
        neckLab.textContent = p.status === 'confirmed' ? '颈线已破' : '颈线';
        svg.appendChild(neckLab);
      }
      if (p.status === 'confirmed' && p.target != null) {
        const tg = svgEl('text', {
          x: (vx(extI) - 4).toFixed(1),
          y: (y(p.target) - 4).toFixed(1),
          fill: color,
          'font-size': '10',
          'font-weight': '650',
          'font-family': 'var(--font)',
          'text-anchor': 'end',
          stroke: 'var(--bg)',
          'stroke-width': '3',
          'paint-order': 'stroke',
          opacity: '.8',
        });
        tg.textContent = p.targetHit ? '量度已到' : '量度';
        svg.appendChild(tg);
      }
    });
  } else if (hsLab) {
    hsLab.textContent = state.ind.hs ? '头肩未现' : '';
  }

  const srLab = $('srLab');
  const srLevels = srMode === 'pressure'
    ? [sr && sr.nearSup, sr && sr.nearRes].filter(Boolean)
    : (srMode === 'normal' && sr ? sr.levels : []);
  if (sr && srLevels.length) {
    if (srLab) srLab.textContent = sr.label || '';
    const lastPx = vis[nBars - 1] && vis[nBars - 1].c;
    const usedY = [];
    if (lastY != null) usedY.push(lastY - 4);
    srLevels.forEach((lv) => {
      if (lv.price < lo || lv.price > hi) return;
      const asSup = lastPx == null ? lv.role === 'sup' : lastPx >= lv.price;
      const color = lv.role === 'res' || (lv.role === 'test' && !asSup) ? 'var(--sr-res)' : 'var(--sr-sup)';
      const broken = lv.breakI != null;
      const isTest = lv.role === 'test';
      const op = isTest ? '.62' : (broken ? '.32' : (lv.touches >= 3 ? '.5' : '.38'));
      const labOp = isTest ? '.8' : (broken ? '.42' : (lv.touches >= 3 ? '.66' : '.52'));
      const isBoll20 = lv.source === 'boll20' || lv.boll20;
      const dash = broken ? '4 4' : (lv.source === 'round' || lv.session ? '6 4' : (isBoll20 ? '2 3' : ''));
      const width = isTest ? '1.5' : (lv.touches >= 3 ? '1.3' : '1.05');
      const yy = y(lv.price);
      const x1 = vx(lv.firstI);
      const x2 = W - PAD.r;
      if ((lv.source === 'swing' || lv.role === 'test' || isBoll20) && sr.radius) {
        const zone = isBoll20 && lv.spread ? Math.max(sr.radius * 0.7, lv.spread * 0.5) : (lv.zoneHalf || sr.radius);
        const top = y(lv.zoneHi != null ? lv.zoneHi : lv.price + zone);
        const bot = y(lv.zoneLo != null ? lv.zoneLo : lv.price - zone);
        svg.appendChild(svgEl('rect', {
          x: Math.min(x1, x2).toFixed(1),
          y: Math.min(top, bot).toFixed(1),
          width: Math.max(2, Math.abs(x2 - x1)).toFixed(1),
          height: Math.max(1.5, Math.abs(bot - top)).toFixed(1),
          fill: color,
          opacity: isBoll20 ? '.05' : (isTest ? '.07' : '.035'),
        }));
      }
      svg.appendChild(svgEl('line', {
        x1: x1.toFixed(1), x2: x2.toFixed(1),
        y1: yy.toFixed(1), y2: yy.toFixed(1),
        stroke: color, 'stroke-width': width,
        'stroke-dasharray': dash, opacity: op,
      }));
      const weakRound = lv.source === 'round' && lv.touches < 2;
      if (weakRound) return;
      let labY = yy - 4;
      usedY.forEach((uy) => {
        if (Math.abs(uy - labY) < 12) labY = uy - 12;
      });
      usedY.push(labY);
      const lab = svgEl('text', {
        class: 'mini-skip',
        x: (x2 - 4).toFixed(1),
        y: labY.toFixed(1),
        fill: color,
        'font-size': '10',
        'font-weight': '650',
        'font-family': 'var(--font)',
        'text-anchor': 'end',
        stroke: 'var(--bg)',
        'stroke-width': '3',
        'paint-order': 'stroke',
        opacity: labOp,
      });
      const touchTxt = lv.touches >= 2 ? ' · ' + lv.touches + '次' : '';
      const strengthTxt = lv.strength >= 70 ? ' · 强' : (lv.strength >= 50 ? ' · 中' : ' · 弱');
      lab.textContent = srTitle(lv, lastPx) + touchTxt + strengthTxt;
      svg.appendChild(lab);
    });
  } else if (srLab) {
    srLab.textContent = manualLevels.length
      ? manualSr.label
      : (state.ind.sr
        ? (srMode === 'swing' ? (swing ? swing.label : '波段未现') : (srMode === 'manual' ? manualSr.label : '支压未现'))
        : '');
  }

  if (manualLevels.length) {
    const usedManualY = [];
    if (lastY != null) usedManualY.push(lastY - 4);
    manualLevels.forEach((lv) => {
      if (lv.price < lo || lv.price > hi) return;
      const isRes = lv.role === 'res';
      const color = isRes ? 'var(--down)' : 'var(--up)';
      const yy = y(lv.price);
      const x1 = PAD.l;
      const x2 = W - PAD.r;
      const gMan = svgEl('g', {
        class: 'manual-sr-level',
        'data-manual-sr-role': lv.role,
        'data-manual-sr-price': String(lv.price),
      });
      const tip = svgEl('title', {});
      tip.textContent = lv.title;
      gMan.appendChild(tip);
      gMan.appendChild(svgEl('line', {
        x1: x1.toFixed(1), x2: x2.toFixed(1),
        y1: yy.toFixed(1), y2: yy.toFixed(1),
        stroke: color, 'stroke-width': '1.4',
        'stroke-dasharray': '6 3', opacity: '.85',
      }));
      let labY = Math.max(PAD.t + 10, Math.min(plotBottom - 4, yy - 4));
      usedManualY.forEach((uy) => {
        if (Math.abs(uy - labY) < 12) labY = Math.max(PAD.t + 10, uy - 12);
      });
      usedManualY.push(labY);
      const lab = svgEl('text', {
        x: (x2 - 4).toFixed(1),
        y: labY.toFixed(1),
        fill: color,
        'font-size': '10.5',
        'font-weight': '750',
        'font-family': 'var(--font-mono)',
        'text-anchor': 'end',
        stroke: 'var(--bg)',
        'stroke-width': '3',
        'paint-order': 'stroke',
        opacity: '.92',
      });
      lab.textContent = (isRes ? '压力 ' : '支撑 ') + px(lv.price);
      gMan.appendChild(lab);
      svg.appendChild(gMan);
    });
  }

  const bounceLab = $('bounceLab');
  if (bounce && bounce.status !== 'none' && !bounce.hide) {
    if (bounceLab) bounceLab.textContent = bounce.label || '';
    drawPbSetup(svg, bounce, xi, y, W - PAD.r);
  } else if (bounceLab) {
    bounceLab.textContent = state.ind.bounce ? '超跌反弹未现' : '';
  }
  const pullLab = $('pullLab');
  if (pull && pull.status !== 'none' && !pull.hide) {
    if (pullLab) pullLab.textContent = pull.label || '';
    drawPbSetup(svg, pull, xi, y, W - PAD.r);
  } else if (pullLab) {
    pullLab.textContent = state.ind.pull ? '拉升回踩未现' : '';
  }
  const trapLab = $('trapLab');
  if (trap && trap.status !== 'none' && !trap.hide) {
    if (trapLab) trapLab.textContent = trap.label || '';
    drawTrapSetup(svg, trap, xi, y, W - PAD.r);
  } else if (trapLab) {
    trapLab.textContent = state.ind.trap ? '诱空诱多未现' : '';
  }
  if (hold && hold.ok) {
    drawHold(svg, hold, vx, y, W - PAD.r, bodyW);
  }
  if (hkld && hkld.ok) {
    drawHkld(svg, hkld, vx, y, W - PAD.r);
  }
  if (fib && fib.ok) {
    drawFib(svg, fib, xi, y, W - PAD.r, PAD.t, plotBottom);
  }
  if (patSr && patSr.ok) {
    drawPatSr(svg, patSr, xi, y, W - PAD.r, PAD.t, plotBottom, lastPx);
  }
  let planLayout = null;
  if (pattern && pattern.ok) {
    planLayout = drawPatternPlan(svg, pattern, vis, view, x, vx, y, W - PAD.r, PAD.t, plotBottom);
  }
  // 区间只随 K 线收盘和形态单变化，两者都已计入 patternSig
  if (pattern && pattern.ok && state.patternRangeOn) {
    drawOrderRange(svg, getOrderRange(klines, pattern), xi, y, W - PAD.r, PAD.t, plotBottom, planLayout);
  }
  if (patLevels && patLevels.ok) {
    drawPatternLevels(svg, patLevels, xi, y, W - PAD.r, PAD.t, plotBottom, planLayout);
  }

  if (state.ind.macd) {
    const pack = getBollMacd(klines);
    const marks = (pack.sig && pack.sig.marks) || [];
    marks.forEach((mk) => {
      const visI = mk.i - i0;
      if (visI < 0 || visI >= nBars) return;
      const bar = vis[visI];
      const xc = x(visI);
      const upMk = mk.vote > 0;
      const yy = upMk ? y(bar.l) + 8 : y(bar.h) - 8;
      const tri = svgEl('polygon', {
        points: upMk
          ? xc.toFixed(1) + ',' + (yy - 6).toFixed(1) + ' ' + (xc - 5).toFixed(1) + ',' + (yy + 4).toFixed(1) + ' ' + (xc + 5).toFixed(1) + ',' + (yy + 4).toFixed(1)
          : xc.toFixed(1) + ',' + (yy + 6).toFixed(1) + ' ' + (xc - 5).toFixed(1) + ',' + (yy - 4).toFixed(1) + ' ' + (xc + 5).toFixed(1) + ',' + (yy - 4).toFixed(1),
        fill: upMk ? 'var(--up)' : 'var(--down)',
        opacity: '.9',
      });
      svg.appendChild(tri);
    });
  }

  state.chartScale = {
    lo: lo, hi: hi, nBars: nBars, lastT: vis[nBars - 1].t, x: x, y: y,
    start: view.start, follow: view.follow, fullN: klines.length, fitCandles: fitCandles,
    plotTop: PAD.t, plotBottom: plotBottom, lastPx: lastPx,
    panes: osc.panes.map((p) => ({
      key: p.key, top: p.top, h: p.h, lo: p.lo, hi: p.hi, digits: p.digits,
    })),
    bodyW: bodyW, wickW: wickW, bodyStroke: bodyStroke, hollowUp: hollowUp,
    boxSig: box ? box.sig : '', stDir: stPack ? stPack.lastDir : 0,
    div3Sig: div3 ? div3.sig : '',
    patSrSig: patSr ? patSr.sig : '',
    patternSig: pattern ? pattern.sig : '',
    patLevelsSig: patLevels ? patLevels.sig : '',
    stackSig: stackSig,
    manualSrSig: manualSrSignature(klines, ticker),
    aiSig: aiOverlaySignature(),
  };
  positionUsidxResizer();
  drawFastOverlay(svg, vis, view, x, y);
  drawSimOverlay(svg, y);
  drawAiOverlay(chart, svg, y, lo, hi, PAD.t, plotBottom);
  if (state.ind.last && lastPx != null) {
    const lastLine = svgEl('line', {
      x1: PAD.l, x2: W - PAD.r, y1: y(lastPx), y2: y(lastPx),
      stroke: 'var(--ink-1)', 'stroke-width': '1.15', 'stroke-dasharray': '2 3', opacity: '.7',
    });
    lastLine.setAttribute('id', 'ck-last');
    svg.appendChild(lastLine);
  }
  drawOscPanes(chart, view, osc.panes, x, nBars, bodyW);
  // 副图的上下限在绘制时才定下来，回填后最后一根才能只做局部更新
  state.chartScale.panes.forEach((p, i) => { p.lo = osc.panes[i].lo; p.hi = osc.panes[i].hi; });
  renderChartLegend(view, stPack, vis.length ? i0 + nBars - 1 : -1);
  refreshCrosshair();
  placeLastTag(lastPx);
  placeFastTags();

  const tickN = W < 520 ? 4 : 6;
  const step = Math.max(1, Math.round(nBars / tickN));
  for (let i = 0; i < nBars; i += step) {
    const t = svgEl('text', {
      x: Math.max(PAD.l + 17, x(i)), y: H - 8, fill: 'var(--ink-3)', 'font-size': '11',
      'text-anchor': 'middle', 'font-family': 'var(--font-mono)',
    });
    t.textContent = fmtAxis(vis[i].t);
    chart.appendChild(t);
  }

  drawSignalRail(chart, klines, vis, view, xScale.index);

  if (hover >= 0 && hover < nBars) {
    const xc = x(hover);
    chart.appendChild(svgEl('line', {
      x1: xc, x2: xc, y1: PAD.t, y2: H - PAD.b,
      stroke: 'var(--ink-1)', 'stroke-width': '1', opacity: '.25',
    }));
  }
}

export function patchLastCandle(klines) {
  const s = state.chartScale;
  if (!s || !klines.length) return false;
  if (state.hover >= 0 || state.drag) return false;
  if (!s.follow || klines.length !== s.fullN) return false;
  const view = chartSlice(klines);
  const k = view.bars[view.bars.length - 1];
  if (!k || view.bars.length !== s.nBars || k.t !== s.lastT) return false;
  if (k.h > s.hi || k.l < s.lo) return false;
  const wick = document.getElementById('ck-wick');
  const body = document.getElementById('ck-body');
  const lastLine = document.getElementById('ck-last');
  if (!wick || !body) return false;
  if (state.ind.last && !lastLine) return false;
  if (state.ind.boll && !s.fitCandles) {
    const lastB = view.bollUp[view.bollUp.length - 1];
    const lastD = view.bollDn[view.bollDn.length - 1];
    if (state.ind.boll2 && lastB != null && lastB > s.hi) return false;
    if (state.ind.boll2 && lastD != null && lastD < s.lo) return false;
    if (state.ind.boll1) {
      const u1 = view.boll1Up[view.boll1Up.length - 1];
      const d1 = view.boll1Dn[view.boll1Dn.length - 1];
      if (u1 != null && u1 > s.hi) return false;
      if (d1 != null && d1 < s.lo) return false;
    }
    if (state.ind.boll3) {
      const u3 = view.boll3Up[view.boll3Up.length - 1];
      const d3 = view.boll3Dn[view.boll3Dn.length - 1];
      if (u3 != null && u3 > s.hi) return false;
      if (d3 != null && d3 < s.lo) return false;
    }
  }
  const macdPane = findPane(s, 'macd');
  if (state.ind.macd && macdPane) {
    const lastH = view.macdHist[view.macdHist.length - 1];
    if (lastH != null && (lastH > macdPane.hi || lastH < macdPane.lo)) return false;
  }
  const usidxPane = findPane(s, 'usidx');
  if (state.ind.usidx && usidxPane && state.usidxTicker) return false;
  // 箱体破位或超级趋势换向都会改变配色与标签，交回整图重绘
  let stLive = null;
  if (state.ind.box) {
    const bx = getBox(klines);
    if ((bx ? bx.sig : '') !== s.boxSig) return false;
  }
  if (state.ind.div3) {
    const d3 = getDiv3(klines);
    if ((d3 ? d3.sig : '') !== s.div3Sig) return false;
  }
  if (state.ind.patSr) {
    const ps = getPatSr(klines);
    if ((ps ? ps.sig : '') !== s.patSrSig) return false;
  }
  if (state.ind.pattern) {
    const patLive = getPatternPlan(klines, state.ticker);
    if ((patLive ? patLive.sig : '') !== s.patternSig) return false;
    if ((state.patternLevelsOn ? getPatternLevels(klines).sig : '') !== s.patLevelsSig) return false;
  }
  if (state.ind.st) {
    stLive = getSuperTrend(klines);
    if ((stLive ? stLive.lastDir : 0) !== s.stDir) return false;
    if (!s.fitCandles && stLive.last != null && (stLive.last > s.hi || stLive.last < s.lo)) return false;
  }
  if (state.ind.stack && stackLevelSignature(getStack()) !== s.stackSig) return false;
  if (manualSrSignature(klines, state.ticker) !== s.manualSrSig) return false;
  if (aiOverlaySignature() !== s.aiSig) return false;
  const y = s.y, x = s.x;
  const up = k.c >= k.o;
  const color = up ? 'var(--up)' : 'var(--down)';
  wick.setAttribute('y1', String(y(k.h)));
  wick.setAttribute('y2', String(y(k.l)));
  wick.setAttribute('stroke', color);
  if (s.wickW != null) wick.setAttribute('stroke-width', String(s.wickW));
  const top = y(Math.max(k.o, k.c));
  const bot = y(Math.min(k.o, k.c));
  const bw = s.bodyW || 2;
  body.setAttribute('y', String(top));
  body.setAttribute('height', String(Math.max(Math.min(1.2, bw), bot - top)));
  body.setAttribute('stroke', color);
  if (s.bodyStroke != null) body.setAttribute('stroke-width', String(s.bodyStroke));
  body.setAttribute('fill', (up && s.hollowUp !== false) ? 'var(--bg)' : color);
  if (lastLine) {
    lastLine.setAttribute('y1', String(y(k.c)));
    lastLine.setAttribute('y2', String(y(k.c)));
  }
  s.lastPx = k.c;
  placeLastTag(k.c);
  placeFastTags();
  (view.averageSeries || []).forEach((line) => {
    const path = document.getElementById('ck-average-' + line.id);
    if (path) path.setAttribute('d', lineD(line.values, x, y));
  });
  renderChartLegend(view, stLive, Math.max(0, view.start) + view.bars.length - 1);
  if (stLive && stLive.ok) {
    const a = Math.max(0, view.start);
    const b = a + view.bars.length;
    const pStUp = document.getElementById('ck-st-up');
    const pStDn = document.getElementById('ck-st-dn');
    const pStUpGlow = document.getElementById('ck-st-up-glow');
    const pStDnGlow = document.getElementById('ck-st-dn-glow');
    const stUpD = lineSegD(stLive.up.slice(a, b), x, y);
    const stDnD = lineSegD(stLive.dn.slice(a, b), x, y);
    if (pStUp) pStUp.setAttribute('d', stUpD);
    if (pStUpGlow) pStUpGlow.setAttribute('d', stUpD);
    if (pStDn) pStDn.setAttribute('d', stDnD);
    if (pStDnGlow) pStDnGlow.setAttribute('d', stDnD);
  }
  if (state.ind.boll) {
    const pu = document.getElementById('ck-boll-up');
    const pm = document.getElementById('ck-boll-mid');
    const pd = document.getElementById('ck-boll-dn');
    const pf = document.getElementById('ck-boll-fill');
    const p1u = document.getElementById('ck-boll1-up');
    const p1d = document.getElementById('ck-boll1-dn');
    const pf1 = document.getElementById('ck-boll1-fill');
    const p3u = document.getElementById('ck-boll3-up');
    const p3d = document.getElementById('ck-boll3-dn');
    const pf3 = document.getElementById('ck-boll3-fill');
    if (pu) pu.setAttribute('d', lineD(view.bollUp, x, y));
    if (pm) pm.setAttribute('d', lineD(view.bollMid, x, y));
    if (pd) pd.setAttribute('d', lineD(view.bollDn, x, y));
    if (pf) pf.setAttribute('d', bollAreaD(view.bollUp, view.bollDn, x, y));
    if (p1u) p1u.setAttribute('d', lineD(view.boll1Up, x, y));
    if (p1d) p1d.setAttribute('d', lineD(view.boll1Dn, x, y));
    if (pf1) pf1.setAttribute('d', bollAreaD(view.boll1Up, view.boll1Dn, x, y));
    if (p3u) p3u.setAttribute('d', lineD(view.boll3Up, x, y));
    if (p3d) p3d.setAttribute('d', lineD(view.boll3Dn, x, y));
    if (pf3) pf3.setAttribute('d', bollAreaD(view.boll3Up, view.boll3Dn, x, y));
  }
  if (state.ind.macd && macdPane) {
    const yM = (v) => paneY(macdPane, v);
    const pdif = document.getElementById('ck-macd-dif');
    const pdea = document.getElementById('ck-macd-dea');
    const ph = document.getElementById('ck-macd-h');
    const plast = document.getElementById('ck-macd-last');
    if (pdif) pdif.setAttribute('d', lineD(view.macdDif, x, yM));
    if (pdea) pdea.setAttribute('d', lineD(view.macdDea, x, yM));
    const lastH = view.macdHist[view.macdHist.length - 1];
    if (ph && lastH != null) {
      const y1 = yM(lastH), y0 = yM(0);
      ph.setAttribute('y', String(Math.min(y0, y1)));
      ph.setAttribute('height', String(Math.max(1.2, Math.abs(y1 - y0))));
      ph.setAttribute('fill', lastH >= 0 ? 'var(--up)' : 'var(--down)');
    }
    if (plast && lastH != null) {
      plast.setAttribute('y', String(yM(lastH) + 3));
      plast.textContent = lastH.toFixed(2);
    }
  }
  const rsiPane = findPane(s, 'rsi');
  if (state.ind.rsi && rsiPane) {
    const yR = (v) => paneY(rsiPane, v);
    const prsi = document.getElementById('ck-rsi');
    const plab = document.getElementById('ck-rsi-lab');
    const plast = document.getElementById('ck-rsi-last');
    if (prsi) prsi.setAttribute('d', lineD(view.rsi, x, yR));
    const lastR = view.rsi[view.rsi.length - 1];
    if (plab) plab.textContent = 'RSI ' + (state.rsiN || 14) + (lastR == null ? '' : '  ' + lastR.toFixed(1));
    if (plast && lastR != null) {
      plast.setAttribute('y', String(yR(lastR) + 3));
      plast.setAttribute('fill', lastR >= 70 ? 'var(--down)' : lastR <= 30 ? 'var(--up)' : 'var(--ink-3)');
      plast.textContent = lastR.toFixed(1);
    }
  }
  return true;
}

export function paintChart(klines) {
  if (state.barClosed || !patchLastCandle(klines)) drawChart(klines, state.ticker, state.hover);
  updateZoomLabel();
}

export function positionUsidxResizer() {
  const handle = $('usidxResizer');
  const wrap = $('chartWrap');
  const s = state.chartScale;
  if (!handle || !wrap || !s) return;
  const pane = (s.panes || []).find((p) => p.key === 'usidx');
  if (!pane || !wrap.clientHeight) {
    handle.hidden = true;
    return;
  }
  handle.hidden = false;
  handle.style.top = (pane.top / H * wrap.clientHeight - 4) + 'px';
  handle.style.left = (PAD.l / W * 100) + '%';
  handle.style.right = (PAD.r / W * 100) + '%';
  handle.setAttribute('aria-valuenow', String(Math.round(pane.h)));
}

export function hideCrosshair() {
  const el = $('crosshair');
  if (el) el.classList.remove('show');
}

export function placeLastTag(price) {
  const tag = $('lastTag');
  const wrap = $('chartWrap');
  const s = state.chartScale;
  if (!tag || !wrap) return;
  if (!state.ind.last || price == null || !s || !s.y) {
    tag.classList.remove('show');
    return;
  }
  const yy = s.y(price);
  const yPx = yy / H * wrap.clientHeight;
  tag.style.top = Math.min(wrap.clientHeight - 12, Math.max(12, yPx)) + 'px';
  tag.textContent = px(price);
  tag.classList.add('show');
}

export function pointerToSvg(e) {
  const svg = $('chart');
  const r = svg.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return {
    mx: (e.clientX - r.left) / r.width * W,
    my: (e.clientY - r.top) / r.height * H,
  };
}

export function updateCrosshair(mx, my) {
  const layer = $('crosshair');
  const line = $('crossH');
  const tag = $('crossPrice');
  const wrap = $('chartWrap');
  const s = state.chartScale;
  if (!layer || !line || !tag || !wrap || !s) {
    hideCrosshair();
    return false;
  }
  const top = s.plotTop == null ? PAD.t : s.plotTop;
  const bot = s.plotBottom == null ? (H - PAD.b) : s.plotBottom;
  const panes = s.panes || [];
  let paneHit = null;
  if (my < top || my > bot) {
    for (let i = 0; i < panes.length; i++) {
      const p = panes[i];
      if (my >= p.top && my <= p.top + p.h) { paneHit = p; break; }
    }
  }
  if (mx < PAD.l || mx > W - PAD.r || ((my < top || my > bot) && !paneHit)) {
    hideCrosshair();
    return false;
  }
  let text;
  if (paneHit) {
    const t = (my - paneHit.top) / Math.max(1, paneHit.h);
    const val = paneHit.hi - t * (paneHit.hi - paneHit.lo);
    text = paneHit.digits === 1 ? val.toFixed(1) : val.toFixed(3);
  } else {
    const t = (my - top) / Math.max(1, bot - top);
    text = px(s.hi - t * (s.hi - s.lo));
  }
  const yPx = my / H * wrap.clientHeight;
  line.style.left = (PAD.l / W * 100) + '%';
  line.style.right = (PAD.r / W * 100) + '%';
  line.style.top = yPx + 'px';
  tag.style.top = Math.min(wrap.clientHeight - 12, Math.max(12, yPx)) + 'px';
  tag.textContent = text;
  layer.classList.add('show');
  return true;
}

export function refreshCrosshair() {
  if (state.drag || !state.pointer) {
    hideCrosshair();
    return;
  }
  const p = pointerToSvg(state.pointer);
  if (!p) {
    hideCrosshair();
    return;
  }
  updateCrosshair(p.mx, p.my);
}

export function placeTip(e, html) {
  const wrap = $('chartWrap');
  const tip = $('tip');
  tip.innerHTML = html;
  tip.classList.add('show');
  const wr = wrap.getBoundingClientRect();
  let left = e.clientX - wr.left + 12;
  let top = e.clientY - wr.top + 12;
  if (left > wr.width - 180) left -= 190;
  if (top > wr.height - 90) top -= 90;
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

export function showTip(e, klines) {
  const view = chartSlice(klines);
  if (!view.count) return;
  const p = pointerToSvg(e);
  if (!p) return;
  updateCrosshair(p.mx, p.my);
  const plotW = W - PAD.l - PAD.r;
  const slot = plotW / Math.max(1, view.count);
  const slotI = Math.min(view.count - 1, Math.max(0, Math.floor((p.mx - PAD.l) / slot)));
  const i0 = Math.max(0, view.start);
  const i = slotI - (i0 - view.start);
  if (i < 0 || i >= view.bars.length) {
    $('tip').classList.remove('show');
    if (state.hover !== -1) {
      state.hover = -1;
      drawChart(klines, state.ticker, -1);
    }
    return;
  }
  const k = view.bars[i];
  const chg = k.c - k.o;
  let extra = '';
  if (state.ind.boll && view.bollMid[i] != null) {
    extra = '<br>BOLL ' + px(view.bollUp[i]) + ' / ' + px(view.bollMid[i]) + ' / ' + px(view.bollDn[i]);
    if (view.pb[i] != null) extra += '<br>%B ' + view.pb[i].toFixed(2);
    if (view.bw[i] != null) extra += '  带宽 ' + (view.bw[i] * 100).toFixed(2) + '%';
  }
  if (state.ind.vwap && view.vwap[i] != null) {
    extra += '<br>日内均价 ' + px(view.vwap[i]);
  }
  (view.averageSeries || []).forEach((line) => {
    if (line.values[i] != null) extra += '<br>' + line.label + ' ' + px(line.values[i]);
  });
  if (state.ind.macd && view.macdHist[i] != null) {
    extra += '<br>MACD柱 ' + view.macdHist[i].toFixed(3);
    if (view.macdDif[i] != null && view.macdDea[i] != null) {
      extra += '  DIF ' + view.macdDif[i].toFixed(3) + '  DEA ' + view.macdDea[i].toFixed(3);
    }
  }
  if (state.ind.rsi && view.rsi && view.rsi[i] != null) {
    extra += '<br>RSI' + (state.rsiN || 14) + ' ' + view.rsi[i].toFixed(1);
  }
  if (state.ind.st) {
    const pack = getSuperTrend(klines);
    const gi = i + i0;
    if (pack && pack.ok && pack.st[gi] != null) {
      extra += '<br>超级趋势 ' + px(pack.st[gi]) + '  ' + (pack.dir[gi] > 0 ? '多' : '空') +
        '（' + pack.period + '×' + pack.mult + '）';
    } else {
      extra += '<br>' + ((pack && pack.why) || '超级趋势样本不足');
    }
  }
  if (state.ind.box) {
    const pack = getBox(klines);
    extra += '<br>' + (pack && pack.ok
      ? ('箱体 ' + px(pack.bottom) + '–' + px(pack.top) + '  ' + pack.statusLab +
        (pack.pos != null ? '  位置 ' + Math.round(pack.pos * 100) + '%' : '') +
        (pack.extension ? '  ' + pack.extensionLab : '  扩展无足够方向证据') +
        (pack.target != null ? '  量度目标 ' + px(pack.target) + '（结构参考）' : ''))
      : '箱体未现');
  }
  if (state.ind.div3) {
    const pack = getDiv3(klines);
    const giDiv = i + i0;
    const hit = pack && (pack.marks || []).find((mk) => mk.i === giDiv || mk.extremeI === giDiv || mk.anchorI === giDiv);
    const guides = pack && (pack.guides || []).filter((g) => g && (g.i === giDiv || g.extremeI === giDiv || g.anchorI === giDiv));
    extra += '<br>' + (hit ? hit.lab : ((pack && pack.label) || '三维背离未现'));
    (guides || []).forEach((g) => {
      extra += '<br>' + (g.name || g.tag || '分项') + (g.diverged ? ' 分项背离' : ' 分项未齐');
    });
  }
  if (state.ind.hkld) {
    const pack = getHkld(klines);
    extra += '<br>' + (pack && pack.ok
      ? ((pack.label || '高空低多') +
        (pack.kind === 'break' && pack.breakLevel != null ? '  破位 ' + px(pack.breakLevel) : '') +
        (pack.longPx != null ? '  低多 ' + px(pack.longPx) : '') +
        (pack.shortPx != null ? '  高空 ' + px(pack.shortPx) : '') +
        (pack.grav != null ? '  重心 ' + pack.grav.toFixed(1) : ''))
      : (pack && pack.why ? pack.why : '高空低多样本不足'));
  }
  if (state.ind.hs) {
    const pack = getHs(klines);
    const gi = i + i0;
    const hit = (pack.patterns || []).find((p) => gi >= p.ls.i && gi <= Math.max(p.rs.i, p.breakI || p.rs.i) + 8);
    if (hit) extra += '<br>' + hit.title;
  }
  if (state.ind.sr) {
    const pack = getSr(klines);
    const rad = pack.radius || 0;
    const hit = (pack.levels || []).find((lv) =>
      k.h >= (lv.zoneLo != null ? lv.zoneLo : lv.price - rad) &&
      k.l <= (lv.zoneHi != null ? lv.zoneHi : lv.price + rad));
    extra += '<br>' + (hit ? srTitle(hit, k.c) : (pack.label || '支压未现'));
    if (srMode === 'swing' && pack.swing && pack.swing.range > 0 && i === pack.swing.endI) {
      extra += '<br>' + pack.swing.label;
    }
  }
  const manualPack = getManualSr(klines, state.ticker);
  if (manualPack.levels.length) {
    extra += '<br>' + manualPack.label;
  }
  if (state.ind.fib) {
    const pack = getFib(klines);
    if (pack && pack.ok) {
      const rad = pack.radius || 0;
      const hit = (pack.levels || []).find((lv) => k.h >= lv.price - rad && k.l <= lv.price + rad);
      extra += '<br>' + (hit
        ? ('斐波那契 ' + fibRatioText(hit.r) + ' ' + px(hit.price))
        : (pack.label || '斐波那契未现'));
    } else {
      extra += '<br>' + ((pack && pack.why) || '斐波那契未现');
    }
  }
  if (state.ind.bounce || state.ind.pull) {
    const pack = getPb(klines);
    const gi = i + i0;
    function pbHit(s) {
      if (!s || s.status === 'none') return false;
      const a = Math.min(s.fromI, s.extI);
      const b = Math.max(s.extI, s.recI >= 0 ? s.recI : s.pbI >= 0 ? s.pbI : s.extI);
      return gi >= a && gi <= b + 6;
    }
    if (state.ind.bounce && pbHit(pack.bounce)) extra += '<br>' + pack.bounce.title;
    if (state.ind.pull && pbHit(pack.pull)) extra += '<br>' + pack.pull.title;
  }
  if (state.ind.hold) {
    const pack = getHold(klines);
    const gi = i + i0;
    const hit = (pack.marks || []).find((mk) => mk.i === gi);
    extra += '<br>' + (hit ? (hit.lab + ' ' + px(hit.price)) : (pack.label || '企稳未现'));
  }
  if (state.ind.pattern) {
    const pack = getPatternPlan(klines, state.ticker);
    const gi = i + i0;
    const hit = pack && (pack.marks || []).find((mk) => mk.i === gi);
    const texts = pack && pack.signals ? pack.signals.filter((mk) => mk.i === gi).map((mk) => mk.text) : [];
    if (texts.length) {
      extra += '<br>形态仅观察 ' + texts.join('、') + '（参考 ' + px(k.c) + '）';
    } else if (hit && hit.kind) {
      extra += '<br>' + (pack.observeOnly ? '形态仅观察 ' : '形态开单 ') + markText(hit);
    } else if (hit) {
      extra += '<br>' + (pack.observeOnly ? '形态仅观察 ' : '形态开单 ') +
        patternWording(hit.dir > 0 ? '做多' : '做空', pack.observeOnly) + ' · ' + hit.pattern.name +
        (pack.observeOnly ? '（参考 ' : '（开 ') + px(hit.entry) + ' / 损 ' + px(hit.sl) + ' / TP1 ' + px(hit.tp1) + ' / TP2 ' + px(hit.tp2) + '）' + (hit.overCost ? ' · 成本超限' : '');
    } else if (pack && pack.ok) {
      extra += '<br>' + (pack.observeOnly ? '形态仅观察 ' : '形态开单 ') + patternWording(pack.label, pack.observeOnly);
    }
  }
  const aiHit = aiTooltipLineForBar(k);
  if (aiHit) extra += '<br>' + aiHit;
  const html =
    fmtBarTime(k.t) + '<br>开 ' + px(k.o) + '  高 ' + px(k.h) +
    '<br>低 ' + px(k.l) + '  收 ' + px(k.c) +
    '<br>' + (chg >= 0 ? '+' : '') + px(chg) + extra;
  placeTip(e, html);
  if (state.hover === i) return;
  state.hover = i;
  drawChart(klines, state.ticker, i);
}

export const wrap = $('chartWrap');
