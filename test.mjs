// Local unit tests for the Polar Night Aurora Rotation helpers.
// Run: node test.mjs   (exits non-zero on the first failure count > 0)

import {
  drawdownBrake,
  drawdownFromHigh,
  hourlyVol,
  logReturn,
  positionCount,
  regimeGross,
  scoreSymbol,
  shouldStop,
  targetWeights,
} from './strategy.ts';

let pass = 0;
let fail = 0;
function check(name, condition) {
  if (condition) {
    pass++;
    console.log(`ok - ${name}`);
  } else {
    fail++;
    console.log(`FAIL - ${name}`);
  }
}
function near(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps;
}

// logReturn
check('logReturn needs enough history', logReturn([100, 101], 6) === null);
check('logReturn of a flat series is 0', near(logReturn([100, 100, 100, 100], 3), 0));
check('logReturn sign follows price', logReturn([100, 90, 95, 110], 3) > 0);
check('logReturn rejects non-positive prices', logReturn([0, 100, 100], 2) === null);

// hourlyVol
check('vol of flat series is 0', hourlyVol([100, 100, 100, 100], 24) === 0);
check(
  'vol of a jumpy series beats a calm one',
  hourlyVol([100, 110, 99, 112, 98, 115], 24) > hourlyVol([100, 100.5, 101, 101.5, 102, 102.5], 24),
);

// drawdownFromHigh
check('at the high, drawdown is 0', near(drawdownFromHigh([90, 95, 100], 24), 0));
check('below the high, drawdown is negative', drawdownFromHigh([100, 95, 90], 24) < -0.1);

// scoreSymbol: a steady climber outranks a faller and a wild round-trip.
const climber = Array.from({ length: 30 }, (_, i) => 100 * 1.01 ** i);
const faller = Array.from({ length: 30 }, (_, i) => 100 * 0.99 ** i);
const wild = Array.from({ length: 30 }, (_, i) => 100 * (i % 2 === 0 ? 1.08 : 0.95) ** Math.ceil(i / 2));
check('climber scores above faller', scoreSymbol('AAA', climber).score > scoreSymbol('BBB', faller).score);
check('steady climber scores above wild round-trip', scoreSymbol('AAA', climber).score > scoreSymbol('CCC', wild).score);
check('short history still scores', Number.isFinite(scoreSymbol('DDD', [100, 101, 102, 103]).score));

// regimeGross: breadth drives exposure.
const mk = (ret12, retStart = ret12) => ({ symbol: 'X', score: 0, ret6: ret12, ret12, retStart, vol: 0.01 });
check('broad advance is near fully invested', regimeGross([mk(0.05), mk(0.04), mk(0.03), mk(0.02), mk(0.01), mk(-0.01), mk(0.02)]) >= 0.9);
check('broad decline is mostly cash', regimeGross([mk(-0.05), mk(-0.04), mk(-0.03), mk(-0.02), mk(-0.01), mk(0.01), mk(-0.02)]) <= 0.3);
check('deep median decline caps gross hard', regimeGross([mk(-0.1), mk(-0.09), mk(-0.09), mk(-0.09), mk(0.01), mk(0.01), mk(0.01)]) <= 0.3);
check('empty universe means no exposure', regimeGross([]) === 0);
check(
  'bounce far below window start is capped',
  regimeGross([mk(0.05, -0.06), mk(0.04, -0.06), mk(0.03, -0.06), mk(0.02, -0.06), mk(0.01, -0.06), mk(-0.01, -0.06), mk(0.02, -0.06)]) <= 0.32,
);

// drawdownBrake
check('no drawdown, no brake', drawdownBrake(0.97, 100, 100) === 0.97);
check('6% drawdown halves the cap', drawdownBrake(0.97, 94, 100) <= 0.5);
check('10% drawdown caps at a quarter', drawdownBrake(0.97, 89, 100) <= 0.25);
check('brake never raises gross', drawdownBrake(0.2, 80, 100) === 0.2);

// targetWeights
const scored = [
  { symbol: 'AAA', score: 0.06, ret6: 0.05, ret12: 0.08, vol: 0.01 },
  { symbol: 'BBB', score: 0.03, ret6: 0.02, ret12: 0.04, vol: 0.01 },
  { symbol: 'CCC', score: 0.01, ret6: 0.01, ret12: 0.01, vol: 0.01 },
  { symbol: 'DDD', score: -0.02, ret6: -0.01, ret12: -0.03, vol: 0.01 },
  { symbol: 'EEE', score: -0.05, ret6: -0.04, ret12: -0.06, vol: 0.01 },
];
const w = targetWeights(scored, new Set(), 0.97, 4, 0.24);
check('picks the requested count', w.size === 4);
check('weakest symbol is left out', !w.has('EEE'));
check('no weight passes the cap', [...w.values()].every((x) => x <= 0.24 + 1e-12));
check('weights sum to at most gross', [...w.values()].reduce((a, b) => a + b, 0) <= 0.97 + 1e-12);
check('stronger score gets at least as much weight', w.get('AAA') >= w.get('BBB'));
const wLow = targetWeights(scored, new Set(), 0.28, 2, 0.24);
check('low gross holds fewer names', wLow.size === 2);
check('low gross weights sum near gross', near([...wLow.values()].reduce((a, b) => a + b, 0), 0.28, 1e-9));
const wHyst = targetWeights(
  [
    { symbol: 'AAA', score: 0.02, ret6: 0, ret12: 0, vol: 0 },
    { symbol: 'BBB', score: 0.025, ret6: 0, ret12: 0, vol: 0 },
  ],
  new Set(['AAA']),
  0.5,
  1,
  0.24,
);
check('incumbent bonus keeps a near-tie incumbent', wHyst.has('AAA') && !wHyst.has('BBB'));

// shouldStop
check('hard stop at -7% from cost', shouldStop(0.93, 1, false) === true);
check('no stop inside the band', shouldStop(0.95, 0.95, true) === false);
check('trailing stop after profit', shouldStop(1.05, 0.91, true) === true);
check('no trailing stop without prior profit', shouldStop(0.98, 0.9, false) === false);

// positionCount
check('full gross holds four', positionCount(0.97) === 4);
check('mid gross holds four', positionCount(0.65) === 4);
check('low gross holds two', positionCount(0.28) === 2);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
