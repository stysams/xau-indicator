// 形态开单样本外回测与准入检验。
//   node tools/pattern-backtest/fetch.mjs     # 先拉取 / 更新历史 K 线缓存
//   node tools/pattern-backtest/run.mjs       # 打印各品种 × 周期 × 档位的训练段、测试段与随机基线
//   node tools/pattern-backtest/run.mjs --write   # 同时把结论写入 src/indicators/pattern-validation.js（浮窗「回测检验」读取）
// 参数改动的准入：至少两个品种或周期组合在测试段判为「通过」，且改动前已通过的组合不得退化。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATTERN_STATS_MIN_N } from '../../src/indicators/pattern.js';
import { MARKETS } from '../../src/state.js';
import { PASS_SIGMA, SPLIT_FRAC, evaluate, loadBars } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(HERE, 'data');
const OUT = path.join(HERE, '..', '..', 'src', 'indicators', 'pattern-validation.js');
const MKTS = ['xau', 'eth', 'btc'];
const TFS = ['1m', '3m', '5m', '15m'];
// 1h 只有黄金有专属规则，也只有黄金默认拉取了足够长的 1h 历史
const EXTRA_TFS = { xau: ['1h'] };
const MODES = ['classic', 'safe', 'strict'];
const LABEL = { pass: '通过', fail: '未通过', insufficient: '样本不足' };

const write = process.argv.includes('--write');
const f3 = (v) => (v == null || !Number.isFinite(v) ? '   -  ' : (v >= 0 ? '+' : '') + v.toFixed(3));
const day = (t) => new Date(t * 1000).toISOString().slice(0, 10);

const results = {};
let ran = 0;
console.log(`训练段 = 前 ${SPLIT_FRAC * 100}%，测试段 = 后 ${100 - SPLIT_FRAC * 100}%；每笔净 R 已扣 MARKETS.patternCost；随机基线按段分别抽样。`);
console.log('品种 周期 档位     | 训练段 笔数  净R/笔      随机   | 测试段 笔数  净R/笔      胜率    随机   | 结论');
for (const m of MKTS) {
  // 经典档 1m / 5m 受 1 小时开关约束，缺 1h 历史时直接报错，不能悄悄按无开关的结果写入结论
  const h1 = MARKETS[m].patternH1 ? loadBars(DATA_DIR, m, '1h') : null;
  if (MARKETS[m].patternH1 && !h1) {
    console.error(`${m} 缺少 1h 历史，先执行 node tools/pattern-backtest/fetch.mjs`);
    process.exit(1);
  }
  for (const tf of TFS.concat(EXTRA_TFS[m] || [])) {
    const bars = loadBars(DATA_DIR, m, tf);
    if (!bars || bars.length < 500) continue;
    const modes = m === 'xau' && tf === '1m' ? MODES.concat('xaudz') : MODES;
    for (const mode of modes) {
      const r = evaluate(bars, m, tf, mode, { h1 });
      if (!r.ok) continue;
      ran++;
      const { train, test, base, baseTrain } = r;
      console.log(
        `${m.padEnd(4)} ${tf.padEnd(4)} ${mode.padEnd(8)} | ${String(train.total).padStart(9)}  ${f3(train.avgR)}±${(train.rSe || 0).toFixed(3)} ${f3(baseTrain.avgR)} | ` +
        `${String(test.total).padStart(9)}  ${f3(test.avgR)}±${(test.rSe || 0).toFixed(3)}  ${test.winRate == null ? '  -  ' : (test.winRate * 100).toFixed(1).padStart(5) + '%'} ${f3(base.avgR)} | ` +
        `${LABEL[r.verdict]}`
      );
      results[`${m}:${tf}:${mode}`] = {
        verdict: r.verdict,
        n: test.total,
        avgR: Number((test.avgR || 0).toFixed(3)),
        se: Number((test.rSe || 0).toFixed(3)),
        winRate: test.winRate == null ? null : Number(test.winRate.toFixed(3)),
        baseR: base.avgR == null ? null : Number(base.avgR.toFixed(3)),
        trainN: train.total,
        trainR: train.avgR == null ? null : Number(train.avgR.toFixed(3)),
        trainBaseR: baseTrain.avgR == null ? null : Number(baseTrain.avgR.toFixed(3)),
        from: day(r.from),
        to: day(r.to),
      };
    }
  }
}

if (!ran) {
  console.error('没有可用的 K 线缓存，先执行 node tools/pattern-backtest/fetch.mjs');
  process.exit(1);
}

const passed = Object.keys(results).filter((k) => results[k].verdict === 'pass');
console.log(`\n合格门槛：两段净 R/笔都 > 0 且都高于同段随机基线；测试段 ≥ ${PATTERN_STATS_MIN_N} 笔，优势超过 ${PASS_SIGMA} 个合并标准误。`);
console.log(`通过 ${passed.length} / ${ran} 个组合${passed.length ? '：' + passed.join('、') : ''}`);
console.log(passed.length >= 2 ? '准入：满足「至少两个组合通过」。' : '准入：不满足「至少两个组合通过」，当前参数不应视为已验证。');

if (write) {
  const body = {
    generatedAt: new Date().toISOString().slice(0, 10),
    rule: `训练段（前 ${SPLIT_FRAC * 100}%）与测试段（后 ${100 - SPLIT_FRAC * 100}%）扣成本后每笔净 R 都 > 0 且都高于同段随机入场基线；测试段 ≥ ${PATTERN_STATS_MIN_N} 笔，优势超过 ${PASS_SIGMA} 个标准误`,
    results,
  };
  const src = '// 由 tools/pattern-backtest/run.mjs --write 生成，勿手改；重新回测后覆盖。\n' +
    '// 浮窗「回测检验」按 品种:周期:档位 读取；没有记录的组合显示「未检验」。\n' +
    'export const PATTERN_VALIDATION = ' + JSON.stringify(body, null, 2) + ';\n\n' +
    'export function patternValidationFor(mktId, tf, mode) {\n' +
    "  return PATTERN_VALIDATION.results[mktId + ':' + tf + ':' + mode] || null;\n" +
    '}\n';
  fs.writeFileSync(OUT, src);
  console.log('已写入 ' + path.relative(process.cwd(), OUT));
}
