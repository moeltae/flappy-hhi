/**
 * Headless comparison harness.
 *
 *   npm run bench                    standard conditions, 5 seeds, 60 s each
 *   npm run bench -- --seeds 12 --duration 30
 *   npm run bench -- --csv out.csv
 *
 * Runs the same `ExperimentSession`, `StimulationController`, and simulated
 * participant the browser uses, on a virtual clock. A 60-second trial takes a
 * few tens of milliseconds.
 */
import { writeFileSync } from 'node:fs';
import {
  resultsToCSV,
  standardConditions,
  summariesToCSV,
  TrialRunner,
  type ConditionSummary,
} from '../src/experiments/TrialRunner.ts';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const seedCount = Number(arg('seeds', '8'));
const durationSec = Number(arg('duration', '60'));
const csvPath = arg('csv', '');

const seeds = Array.from({ length: seedCount }, (_, i) => i + 1);
const conditions = standardConditions();

console.log(
  `flappy-hhi bench: ${conditions.length} conditions x ${seeds.length} seeds x ${durationSec}s\n`,
);

const t0 = performance.now();
const runner = new TrialRunner();
const { results, summaries } = await runner.run(conditions, {
  seeds,
  durationSec,
  yieldBetweenTrials: false,
});
const elapsed = (performance.now() - t0) / 1000;

const columns: [string, (s: ConditionSummary) => string][] = [
  ['condition', (s) => s.label],
  ['mean score', (s) => s.meanScore.toFixed(1)],
  ['max', (s) => String(s.maxScore)],
  ['survival', (s) => `${(s.meanSurvivalMs / 1000).toFixed(1)}s`],
  ['deaths', (s) => `${s.deaths}/${s.trials}`],
  ['flaps/s', (s) => (Number.isFinite(s.flapsPerSec) ? s.flapsPerSec.toFixed(2) : '-')],
  ['stim/s', (s) => (Number.isFinite(s.stimPerSec) ? s.stimPerSec.toFixed(2) : '-')],
  ['success', (s) => (Number.isFinite(s.commandSuccessRate) ? `${(s.commandSuccessRate * 100).toFixed(1)}%` : '-')],
  ['missed', (s) => (Number.isFinite(s.meanMissed) ? s.meanMissed.toFixed(1) : '-')],
  ['latency', (s) => (Number.isFinite(s.latencyMedianMs) ? `${s.latencyMedianMs.toFixed(0)}ms` : '-')],
  ['jitter', (s) => (Number.isFinite(s.latencyJitterMs) ? `${s.latencyJitterMs.toFixed(0)}ms` : '-')],
];

const widths = columns.map(([head, get]) =>
  Math.max(head.length, ...summaries.map((s) => get(s).length)),
);
const line = (cells: string[]) =>
  cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');

console.log(line(columns.map(([h]) => h)));
console.log(widths.map((w) => '-'.repeat(w)).join('  '));
for (const s of summaries) console.log(line(columns.map(([, get]) => get(s))));

console.log(`\n${results.length} trials in ${elapsed.toFixed(1)}s`);

if (csvPath) {
  writeFileSync(csvPath, summariesToCSV(summaries));
  writeFileSync(csvPath.replace(/\.csv$/, '') + '.trials.csv', resultsToCSV(results));
  console.log(`wrote ${csvPath} and ${csvPath.replace(/\.csv$/, '')}.trials.csv`);
}
