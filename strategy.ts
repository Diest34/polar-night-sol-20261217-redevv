// Polar Night Aurora Rotation — pure strategy helpers.
//
// Idea in one line: start near buy-and-hold so the first hours are not missed,
// then every twelve hourly bars rotate toward the symbols whose recent path is
// strong *and* calm, while total exposure follows market breadth. In a broad
// decline most of the book sits in cash, which is exactly the return an
// equal-weight buy-and-hold cannot earn; in a broad advance the book
// concentrates (four names, near the 25% weight cap) in the leaders, which
// is how it can keep up with — and hopefully pass — buy-and-hold.
//
// Everything here is a pure function of the close history: no clock, no
// randomness, no network, no environment. The same bars always produce the
// same orders, which the harness requires (two runs, byte-identical logs).

export interface Scored {
  symbol: string;
  score: number;
  ret6: number;
  ret12: number;
  /** Log return since the first close seen this window (the buy-and-hold anchor). */
  retStart: number;
  vol: number;
}

/** Log return over the last `bars` closes; null when history is too short. */
export function logReturn(closes: readonly number[], bars: number): number | null {
  if (bars <= 0 || closes.length <= bars) return null;
  const now = closes[closes.length - 1];
  const then = closes[closes.length - 1 - bars];
  if (!(now > 0) || !(then > 0)) return null;
  return Math.log(now / then);
}

/** Standard deviation of hourly log returns over the last `bars` returns. */
export function hourlyVol(closes: readonly number[], bars: number): number {
  const rets: number[] = [];
  for (let i = Math.max(1, closes.length - bars); i < closes.length; i++) {
    if (closes[i] > 0 && closes[i - 1] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) * (r - mean), 0) / rets.length;
  return Math.sqrt(variance);
}

/** Distance below the highest close of the last `bars` bars (<= 0). */
export function drawdownFromHigh(closes: readonly number[], bars: number): number {
  if (closes.length === 0) return 0;
  const window = closes.slice(Math.max(0, closes.length - bars));
  const high = Math.max(...window);
  const now = closes[closes.length - 1];
  if (!(high > 0) || !(now > 0)) return 0;
  return Math.log(now / high);
}

/**
 * Composite rank score for one symbol. Short momentum dominates (the final
 * window is only 72 hourly bars), longer momentum confirms, hourly
 * volatility and distance-from-high are charged against it so a wild spike
 * that is already rolling over does not outrank a steady climb.
 * Horizons that do not exist yet are dropped and the rest re-weighted.
 */
export function scoreSymbol(symbol: string, closes: readonly number[]): Scored {
  const horizons: Array<[number, number]> = [
    [3, 0.3],
    [6, 0.35],
    [12, 0.25],
    [24, 0.1],
  ];
  let weighted = 0;
  let weightSum = 0;
  for (const [bars, weight] of horizons) {
    const r = logReturn(closes, bars);
    if (r !== null) {
      weighted += weight * r;
      weightSum += weight;
    }
  }
  const momentum = weightSum > 0 ? weighted / weightSum : 0;
  const vol = hourlyVol(closes, 24);
  const offHigh = drawdownFromHigh(closes, 24);
  const score = momentum - 1.0 * vol + 0.25 * offHigh;
  return {
    symbol,
    score,
    ret6: logReturn(closes, 6) ?? logReturn(closes, Math.max(1, closes.length - 1)) ?? 0,
    ret12: logReturn(closes, 12) ?? logReturn(closes, Math.max(1, closes.length - 1)) ?? 0,
    retStart:
      closes.length >= 2 && closes[0] > 0
        ? Math.log(closes[closes.length - 1] / closes[0])
        : 0,
    vol,
  };
}

/**
 * Gross exposure (fraction of equity) from market breadth: how many symbols
 * are up over the last 12 bars and how deep the median move is. A polar
 * night (almost everything falling) means mostly cash; a broad advance
 * means fully invested.
 */
export function regimeGross(scored: readonly Scored[]): number {
  if (scored.length === 0) return 0;
  const up = scored.filter((s) => s.ret12 > 0).length;
  const breadth = up / scored.length;
  const sorted = [...scored].map((s) => s.ret12).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  let gross: number;
  if (breadth >= 0.7 && median > 0) gross = 0.97;
  else if (breadth >= 0.55) gross = 0.8;
  else if (breadth >= 0.4) gross = 0.55;
  else if (breadth >= 0.25) gross = 0.4;
  else gross = 0.25;
  if (median < -0.04) gross = Math.min(gross, 0.3);
  if (median < -0.08) gross = Math.min(gross, 0.18);
  // Anchor to the window start: a 12-bar bounce inside a market that is
  // still well below where buy-and-hold bought is a bear-market rally, not
  // a regime change, so it may only lift exposure part-way.
  const startSorted = [...scored].map((s) => s.retStart).sort((a, b) => a - b);
  const medianStart = startSorted[Math.floor(startSorted.length / 2)];
  if (medianStart < -0.02) gross = Math.min(gross, 0.5);
  if (medianStart < -0.05) gross = Math.min(gross, 0.32);
  return gross;
}

/** Equity drawdown brake: shrink gross exposure as the book bleeds. */
export function drawdownBrake(gross: number, equity: number, peakEquity: number): number {
  if (!(peakEquity > 0) || !(equity > 0)) return gross;
  const dd = 1 - equity / peakEquity;
  if (dd >= 0.1) return Math.min(gross, 0.25);
  if (dd >= 0.06) return Math.min(gross, 0.5);
  if (dd >= 0.035) return Math.min(gross, 0.75);
  return gross;
}

/**
 * Target weights for the top `count` symbols. Weights lean toward the
 * higher scores (softmax over a 4% temperature) but no name may pass
 * `maxWeight`, and leftover from capping is redistributed once to the
 * uncapped names. Incumbents get a small score bonus before ranking
 * (hysteresis) so near-ties do not churn the book every checkpoint.
 */
export function targetWeights(
  scored: readonly Scored[],
  held: ReadonlySet<string>,
  gross: number,
  count: number,
  maxWeight: number,
): Map<string, number> {
  const ranked = [...scored]
    .map((s) => ({ symbol: s.symbol, score: s.score + (held.has(s.symbol) ? 0.008 : 0) }))
    .sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  const picked = ranked.slice(0, Math.max(0, Math.min(count, ranked.length)));
  const weights = new Map<string, number>();
  if (picked.length === 0 || gross <= 0) return weights;
  const temperature = 0.04;
  const raw = picked.map((p) => Math.exp(p.score / temperature));
  const rawSum = raw.reduce((a, b) => a + b, 0);
  let leftover = 0;
  picked.forEach((p, i) => {
    const w = (gross * raw[i]) / rawSum;
    if (w > maxWeight) {
      weights.set(p.symbol, maxWeight);
      leftover += w - maxWeight;
    } else {
      weights.set(p.symbol, w);
    }
  });
  if (leftover > 0) {
    const room = picked
      .map((p) => p.symbol)
      .filter((symbol) => (weights.get(symbol) ?? 0) < maxWeight);
    if (room.length > 0) {
      const share = leftover / room.length;
      for (const symbol of room) {
        weights.set(symbol, Math.min(maxWeight, (weights.get(symbol) ?? 0) + share));
      }
    }
  }
  return weights;
}

/**
 * Per-position exit check, run every bar (not just at checkpoints):
 * a hard stop 7% under cost, or a trailing stop 9% under the best close
 * seen since entry once the position has been in profit.
 */
export function shouldStop(valueOverCost: number, closeOverPeak: number, wasInProfit: boolean): boolean {
  if (valueOverCost <= 0.93) return true;
  if (wasInProfit && closeOverPeak <= 0.91) return true;
  return false;
}

/** How many names to hold at a given gross exposure. */
export function positionCount(gross: number): number {
  if (gross >= 0.8) return 4;
  if (gross >= 0.5) return 4;
  if (gross >= 0.35) return 3;
  return 2;
}
