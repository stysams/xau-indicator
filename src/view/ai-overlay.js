import { px } from '../core/format.js';
import { PAD, W, mkt, state } from '../state.js';
import { svgEl } from './svg.js';

export function activeAiDrawn() {
  const id = mkt().id;
  const pack = state.aiDrawnByMkt && state.aiDrawnByMkt[id];
  if (!pack || !pack.plan) return null;
  const levels = pack.plan.levels || [];
  if (!levels.length) return null;
  return {
    plan: pack.plan,
    drawnAt: pack.drawnAt || 0,
    levels: levels,
  };
}

export function aiOverlaySignature() {
  const active = activeAiDrawn();
  if (!active) return '';
  return active.drawnAt + ':' + active.levels.map((lv) => lv.id + '=' + priceText(lv)).join('|');
}

export function expandScaleForAi(lo, hi, candleLo, candleHi) {
  const active = activeAiDrawn();
  if (!active) return { lo: lo, hi: hi };
  const baseSpan = Math.max((candleHi - candleLo) || 0, (hi - lo) || 0, mkt().atrFloor || 0.5);
  const mid = Number.isFinite(candleHi) && Number.isFinite(candleLo)
    ? (candleHi + candleLo) / 2
    : (hi + lo) / 2;
  // 只纳入近端 2.2 倍振幅内的点位，避免远处价位压扁 K 线
  const cap = Math.max(baseSpan * 2.2, (mkt().atrFloor || 0.5) * 10);

  let nextLo = lo;
  let nextHi = hi;
  active.levels.forEach((lv) => {
    if (!lv || !Number.isFinite(lv.price)) return;
    if (Number.isFinite(mid) && Math.abs(lv.price - mid) > cap) return;
    nextLo = Math.min(nextLo, lv.price);
    nextHi = Math.max(nextHi, lv.price);
    if (lv.zone && Number.isFinite(lv.zone[0]) && Number.isFinite(lv.zone[1])) {
      if (Math.abs(lv.zone[0] - mid) <= cap) nextLo = Math.min(nextLo, lv.zone[0]);
      if (Math.abs(lv.zone[1] - mid) <= cap) nextHi = Math.max(nextHi, lv.zone[1]);
    }
  });
  return { lo: nextLo, hi: nextHi };
}

function levelVisualStyle(lv) {
  if (lv.kind === 'long' || lv.kind === 'short') {
    const color = lv.kind === 'long' ? 'var(--up)' : 'var(--down)';
    return { color: color, badgeBg: color, dash: '7 3', width: '1.55', opacity: '.9', bandOpacity: '0', weight: '750' };
  }
  if (lv.kind === 'res') {
    return {
      color: 'var(--res)',
      badgeBg: 'var(--res)',
      dash: '3 3',
      width: lv.index === 1 ? '1.35' : '1.15',
      opacity: lv.index === 1 ? '.86' : '.72',
      bandOpacity: lv.index === 1 ? '.2' : '.13',
      weight: '700',
    };
  }
  return {
    color: 'var(--accent)',
    badgeBg: 'var(--accent)',
    dash: '3 3',
    width: lv.index === 1 ? '1.35' : '1.15',
    opacity: lv.index === 1 ? '.86' : '.72',
    bandOpacity: lv.index === 1 ? '.2' : '.13',
    weight: '700',
  };
}

const hasZone = (lv) => !!lv.zone && Number.isFinite(lv.zone[0]) && Number.isFinite(lv.zone[1]);
const priceText = (lv) => (hasZone(lv) ? px(lv.zone[0]) + '–' + px(lv.zone[1]) : px(lv.price));

// 标签重叠时，支撑和转空往下让，压力和转多往上让，保持与价位相同的上下顺序
function placeNonOverlappingY(targetY, usedY, minY, maxY, minGap, down) {
  let ly = Math.max(minY, Math.min(maxY, targetY));
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < usedY.length; i++) {
      const uy = usedY[i];
      if (Math.abs(uy - ly) < minGap) {
        const upCand = uy - minGap;
        const dnCand = uy + minGap;
        if (down ? dnCand <= maxY : upCand < minY) ly = Math.min(maxY, dnCand);
        else ly = Math.max(minY, upCand);
      }
    }
  }
  usedY.push(ly);
  return ly;
}

export function drawAiOverlay(chartRoot, plotSvg, y, lo, hi, plotTop, plotBottom) {
  const active = activeAiDrawn();
  if (!active || !plotSvg || !chartRoot) return;

  const topBound = Number.isFinite(plotTop) ? plotTop : PAD.t;
  const botBound = Number.isFinite(plotBottom) ? plotBottom : 374;
  const x1 = PAD.l;
  const x2 = W - PAD.r;

  const visible = active.levels.filter((lv) => lv && Number.isFinite(lv.price) &&
    (hasZone(lv) ? lv.zone[1] >= lo && lv.zone[0] <= hi : lv.price >= lo && lv.price <= hi));
  if (!visible.length) return;

  // 先排多空转折标签，再排支撑压力，保证转折价贴近原线
  const priority = { long: 1, short: 2, res: 3, sup: 4 };
  const ordered = visible.slice().sort((a, b) => (priority[a.kind] || 9) - (priority[b.kind] || 9));

  const gPlot = svgEl('g', {
    class: 'ai-price-overlay',
  });
  const gAxis = svgEl('g', {
    class: 'ai-axis-badges',
    'pointer-events': 'none',
  });

  const usedPlotLabelY = [];
  const usedAxisBadgeY = [];

  ordered.forEach((lv) => {
    const st = levelVisualStyle(lv);
    // 只露出一部分的区间，标签贴在可见的边上
    const yy = Math.max(topBound, Math.min(botBound, y(lv.price)));
    if (!Number.isFinite(yy)) return;

    const gItem = svgEl('g', {
      class: 'ai-price-level',
      'data-ai-level-id': lv.id,
      'data-ai-level-kind': lv.kind,
      'data-ai-level-price': String(lv.price),
    });

    const tip = svgEl('title', {});
    const tipParts = [lv.label + ' ' + priceText(lv)];
    if (lv.strength) tipParts.push('强度: ' + lv.strength);
    if (lv.note) tipParts.push(lv.note);
    tip.textContent = tipParts.join(' · ');
    gItem.appendChild(tip);

    // 支撑压力画成有上下沿的区间；以前保存的结果可能没有区间，仍画窄带和价格线
    const zoned = hasZone(lv);
    if (zoned) {
      const zTop = Math.max(topBound, Math.min(botBound, y(Math.max(lv.zone[0], lv.zone[1]))));
      const zBot = Math.max(topBound, Math.min(botBound, y(Math.min(lv.zone[0], lv.zone[1]))));
      // 缩得很小时也留 3 像素，避免看不见
      const zH = Math.max(3, zBot - zTop);
      const top = (zTop + zBot) / 2 - zH / 2;
      gItem.appendChild(svgEl('rect', {
        class: 'ai-zone',
        x: x1.toFixed(1),
        y: top.toFixed(1),
        width: (x2 - x1).toFixed(1),
        height: zH.toFixed(1),
        fill: st.color,
        opacity: st.bandOpacity,
      }));
      [top, top + zH].forEach((edge) => gItem.appendChild(svgEl('line', {
        x1: x1.toFixed(1), x2: x2.toFixed(1), y1: edge.toFixed(1), y2: edge.toFixed(1),
        stroke: st.color, 'stroke-width': '0.9', opacity: st.opacity,
      })));
    } else if ((lv.kind === 'res' || lv.kind === 'sup') && Number(st.bandOpacity) > 0) {
      gItem.appendChild(svgEl('rect', {
        x: x1.toFixed(1),
        y: (yy - 1.8).toFixed(1),
        width: (x2 - x1).toFixed(1),
        height: '3.6',
        fill: st.color,
        opacity: st.bandOpacity,
      }));
    }

    // 主水平价格线
    const lineAttrs = {
      x1: x1.toFixed(1),
      x2: x2.toFixed(1),
      y1: yy.toFixed(1),
      y2: yy.toFixed(1),
      stroke: st.color,
      'stroke-width': st.width,
      opacity: st.opacity,
    };
    if (st.dash) lineAttrs['stroke-dasharray'] = st.dash;
    if (!zoned) gItem.appendChild(svgEl('line', lineAttrs));

    // 左侧锚点小菱形/圆点标记，直观区分 AI 线与常规指标线
    gItem.appendChild(svgEl('circle', {
      cx: (x1 + 5).toFixed(1),
      cy: yy.toFixed(1),
      r: '2.2',
      fill: st.color,
      opacity: st.opacity,
    }));

    // 图内右对齐防重叠文字标签
    const down = lv.kind === 'sup' || lv.kind === 'short';
    const labY = placeNonOverlappingY(yy - 4.5, usedPlotLabelY, topBound + 11, botBound - 4, 12.5, down);
    if (Math.abs(labY - (yy - 4.5)) > 4) {
      gItem.appendChild(svgEl('line', {
        x1: (x2 - 3).toFixed(1),
        y1: yy.toFixed(1),
        x2: (x2 - 7).toFixed(1),
        y2: (labY - 2).toFixed(1),
        stroke: st.color,
        'stroke-width': '0.9',
        'stroke-dasharray': '2 2',
        opacity: '.65',
      }));
    }

    const strengthSuffix = lv.strength ? ('·' + lv.strength) : '';
    const textEl = svgEl('text', {
      x: (x2 - 8).toFixed(1),
      y: labY.toFixed(1),
      fill: st.color,
      'font-size': '10.2',
      'font-weight': st.weight,
      'font-family': 'var(--font-mono)',
      'text-anchor': 'end',
      stroke: 'var(--bg)',
      'stroke-width': '3.2',
      'paint-order': 'stroke',
      opacity: '.96',
    });
    textEl.textContent = lv.label + strengthSuffix + ' ' + priceText(lv);
    gItem.appendChild(textEl);
    gPlot.appendChild(gItem);

    // 右侧价格轴胶囊标签（核心价位与近端支压）
    const badgeY = placeNonOverlappingY(yy, usedAxisBadgeY, topBound + 8, botBound - 8, 15.5, down);
    const badgeW = PAD.r - 4;
    const badgeH = 14.5;
    const badgeX = x2 + 2;
    const gBadge = svgEl('g', {
      class: 'ai-axis-pill',
      'data-ai-pill': lv.id,
    });
    if (Math.abs(badgeY - yy) > 2) {
      gBadge.appendChild(svgEl('line', {
        x1: x2.toFixed(1),
        y1: yy.toFixed(1),
        x2: badgeX.toFixed(1),
        y2: badgeY.toFixed(1),
        stroke: st.badgeBg,
        'stroke-width': '1',
        opacity: '.75',
      }));
    }
    gBadge.appendChild(svgEl('rect', {
      x: badgeX.toFixed(1),
      y: (badgeY - badgeH / 2).toFixed(1),
      width: badgeW.toFixed(1),
      height: badgeH.toFixed(1),
      rx: '3.5',
      fill: st.badgeBg,
      opacity: lv.primary ? '.94' : '.82',
    }));
    const badgeText = svgEl('text', {
      x: (badgeX + badgeW / 2).toFixed(1),
      y: (badgeY + 0.5).toFixed(1),
      fill: 'var(--on-fill)',
      'font-size': '9.8',
      'font-weight': '750',
      'font-family': 'var(--font-mono)',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
    });
    badgeText.textContent = px(lv.price);
    gBadge.appendChild(badgeText);
    gAxis.appendChild(gBadge);
  });

  plotSvg.appendChild(gPlot);
  chartRoot.appendChild(gAxis);
}

export function aiTooltipLineForBar(bar) {
  const active = activeAiDrawn();
  if (!active || !bar) return '';
  const tol = Math.max((bar.h - bar.l) * 0.35, mkt().tick * 5);
  const hit = active.levels.find((lv) => (hasZone(lv) ? bar.h >= lv.zone[0] && bar.l <= lv.zone[1] :
    bar.h + tol >= lv.price && bar.l - tol <= lv.price));
  if (!hit) return '';
  return hit.label + ' ' + priceText(hit) + (hit.note ? ('（' + hit.note + '）') : '');
}
