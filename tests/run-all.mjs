import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const tests = ['gate-api.cjs', 'api-source.mjs', 'direct-fetch.mjs', 'api-failover.mjs', 'kstore.mjs', 'derive-ticker.mjs', 'math-indicators.mjs', 'div3.mjs', 'pattern-plan.mjs', 'pattern-backtest.mjs', 'pattern-status.mjs', 'pattern-h1.mjs', 'pattern-alerts.mjs', 'pattern-trend.mjs', 'pattern-now.mjs', 'pattern-log.mjs', 'pattern-loss-pause.mjs', 'pattern-kc.mjs', 'pattern-zb.mjs', 'pattern-tf.mjs', 'pattern-level.mjs', 'pattern-range.mjs', 'pattern-sr.mjs', 'poc.mjs', 'closed-confirm.mjs', 'session-hours.mjs', 'moving-average-mtf.mjs', 'viewport-coordinates.mjs', 'chart-magnify.mjs', 'fib-extension.mjs', 'stack-collapse.mjs', 'stack-draw.mjs', 'quote-mtf.mjs', 'signal-guide.mjs', 'swing-sr.mjs', 'trend-box.mjs', 'hkld-confidence.mjs', 'smc-bias.mjs', 'rw-benchmark.mjs', 'oos-split.mjs'];

tests.push('pattern-calendar.mjs', 'pattern-enhanced.mjs', 'pattern-feeds.mjs');
tests.push('pattern-regime.mjs', 'pattern-news.mjs', 'jin10-news.mjs', 'pattern-news-ai.mjs', 'pattern-quality.mjs');
tests.push('pattern-news-responses.mjs');
tests.push('pattern-comparison.mjs', 'pattern-trend-replay.mjs');
tests.push('pattern-news-schedule.mjs', 'pattern-breakdown.mjs');
tests.push('research-metrics.mjs', 'research-entry.mjs', 'research-exits.mjs', 'research-walk.mjs');
tests.push('research-sources.mjs', 'ai-market.mjs', 'ai-status.mjs', 'ai-day.mjs');

// 基线回归要开 headless Chrome，默认不跑。
// 改动 src/ 之后建议跑一次：WITH_BROWSER=1 node tests/run-all.mjs
if (process.env.WITH_BROWSER) tests.push('chart-wheel-fit.mjs', 'mobile-layout.mjs', 'blocked-domain-browser.mjs', 'pattern-pages.mjs', 'pattern-news-ai-browser.mjs', 'news-panel-browser.mjs', 'ai-panel-browser.mjs', 'research-panel.mjs', '_baseline/verify.mjs');

let failed = 0;
for (let i = 0; i < tests.length; i++) {
  const file = tests[i];
  console.log('\n=== ' + file + ' ===');
  const r = spawnSync(process.execPath, [path.join(dir, file)], {
    stdio: 'inherit',
    env: process.env,
    cwd: path.resolve(dir, '..'),
  });
  if (r.error) {
    console.error(r.error);
    failed = 1;
    continue;
  }
  if (r.status !== 0) failed = 1;
}

if (failed) {
  console.error('\nFAIL tests/run-all');
  process.exit(1);
}
console.log('\nPASS tests/run-all');
