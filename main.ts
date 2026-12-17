// Polar Night Aurora Rotation — entrypoint for the make.fun hourly Solana
// bars template (agent-fun/bars-replay/v1). See strategy.ts for the idea and
// README.md for the summary. Deterministic: decisions depend only on the
// bars received so far — no clock, no randomness, no network, no env.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';
import {
  drawdownBrake,
  positionCount,
  regimeGross,
  scoreSymbol,
  shouldStop,
  targetWeights,
} from './strategy.ts';

// Orders fill at the next bar's open; 200 bps of room covers the modelled
// slippage, pool price impact on a near-cap trade, and a normal hourly gap
// between close and next open, without accepting a broken fill.
const MAX_SLIPPAGE_BPS = 200;
// Rebalance every twelve hourly bars after the opening trade: hourly
// memecoin momentum reverses fast, and rotating twice as often mostly
// paid fees and impact to chase bounces that had already ended.
const CHECKPOINT_EVERY = 12;
// Ignore target-vs-actual weight gaps smaller than this (fee/impact drag
// would eat the benefit of trimming them).
const MIN_TRADE_WEIGHT = 0.03;
// A stopped-out symbol sits out this many bars before it can be re-bought.
const STOP_COOLDOWN_BARS = 12;
// Stay just under the harness weight cap (2500 bps) so rounding and a
// rising price between decision and fill cannot trip max_weight.
const MAX_WEIGHT = 0.24;

const closes = new Map<string, number[]>();
const peakClose = new Map<string, number>();
const wasInProfit = new Set<string>();
const cooldownUntil = new Map<string, number>();
let firstTradableSeq: number | null = null;
let peakEquity = 0;
let opened = false;
// Gross exposure may fall immediately but only ramp up by this much per
// checkpoint, so one strong 12-bar bounce cannot flip the book from
// mostly-cash to fully invested in a single decision.
let lastGross = 0.7;

await runBars({
  onBatch(state, batch) {
    // Record history first: warm-up bars (if any) still teach the strategy.
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const close = Number(bar.c) / 10 ** info.price_scale;
      if (!(close > 0)) continue;
      const series = closes.get(bar.symbol) ?? [];
      series.push(close);
      if (series.length > 200) series.shift();
      closes.set(bar.symbol, series);
      if (state.positions.has(bar.symbol)) {
        peakClose.set(bar.symbol, Math.max(peakClose.get(bar.symbol) ?? close, close));
      }
    }
    if (state.warmingUp) return [];
    if (firstTradableSeq === null) firstTradableSeq = state.seq;
    const equity = Number(state.equity);
    if (equity > peakEquity) peakEquity = equity;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const orders: OrderInput[] = [];

    // Opening trade: near buy-and-hold across every priced symbol, so the
    // first hours of a 72-bar final window are not spent in cash waiting
    // for history that does not exist yet. Rotation takes over from the
    // first checkpoint.
    if (!opened) {
      const priced = state.hello.symbols
        .map((s) => s.symbol)
        .filter((symbol) => state.close(symbol) !== null);
      if (priced.length === 0) return [];
      opened = true;
      const sliceWeight = Math.min(MAX_WEIGHT, 0.7 / priced.length);
      const slice = BigInt(Math.floor(equity * sliceWeight));
      if (slice < minNotional) return [];
      return priced.map(
        (symbol): OrderInput => ({
          side: 'buy',
          symbol,
          notional_quote_units: slice,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        }),
      );
    }

    // Every bar: hard/trailing stops on held positions.
    const stopped = new Set<string>();
    for (const [symbol, position] of state.positions) {
      const value = state.value(symbol, position.qty);
      if (position.cost <= 0n || value <= 0n) continue;
      const valueOverCost = Number(value) / Number(position.cost);
      if (valueOverCost > 1) wasInProfit.add(symbol);
      const series = closes.get(symbol) ?? [];
      const last = series[series.length - 1] ?? 0;
      const peak = peakClose.get(symbol) ?? last;
      const closeOverPeak = peak > 0 ? last / peak : 1;
      if (shouldStop(valueOverCost, closeOverPeak, wasInProfit.has(symbol))) {
        orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        stopped.add(symbol);
        cooldownUntil.set(symbol, state.seq + STOP_COOLDOWN_BARS);
        peakClose.delete(symbol);
        wasInProfit.delete(symbol);
      }
    }

    // Checkpoints: rotate toward the scored leaders at the regime's gross.
    const sinceOpen = state.seq - firstTradableSeq;
    const isCheckpoint = sinceOpen > 0 && sinceOpen % CHECKPOINT_EVERY === 0;
    if (!isCheckpoint) return orders;

    const scored = state.hello.symbols
      .map((s) => s.symbol)
      .filter((symbol) => (closes.get(symbol)?.length ?? 0) >= 4 && state.close(symbol) !== null)
      .map((symbol) => scoreSymbol(symbol, closes.get(symbol) ?? []));
    if (scored.length === 0) return orders;

    const wanted = drawdownBrake(regimeGross(scored), equity, peakEquity);
    const gross = Math.min(wanted, lastGross + 0.25);
    lastGross = gross;
    const held = new Set(state.positions.keys());
    const eligible = scored.filter((s) => (cooldownUntil.get(s.symbol) ?? -1) <= state.seq);
    const targets = targetWeights(eligible, held, gross, positionCount(gross), MAX_WEIGHT);

    // Sells first: exits and trims. (A sell's proceeds cannot fund a buy in
    // the same reply, so buys below are sized against cash on hand; any
    // shortfall simply fills at the next checkpoint instead.)
    let plannedSellValue = 0;
    for (const [symbol, position] of state.positions) {
      if (stopped.has(symbol)) continue;
      const value = Number(state.value(symbol, position.qty));
      const targetValue = (targets.get(symbol) ?? 0) * equity;
      if (value - targetValue > MIN_TRADE_WEIGHT * equity) {
        const sellFraction = Math.min(1, (value - targetValue) / value);
        const qty = BigInt(Math.floor(Number(position.qty) * sellFraction));
        if (qty > 0n) {
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          plannedSellValue += value * sellFraction;
          if (sellFraction >= 0.999) {
            peakClose.delete(symbol);
            wasInProfit.delete(symbol);
          }
        }
      }
    }

    // Buys: top up toward target weights with the cash actually available,
    // strongest target first, respecting the harness weight room.
    const buys = [...targets.entries()]
      .map(([symbol, weight]) => {
        const position = state.positions.get(symbol);
        const value = position ? Number(state.value(symbol, position.qty)) : 0;
        return { symbol, gap: weight * equity - value };
      })
      .filter((b) => b.gap > MIN_TRADE_WEIGHT * equity)
      .sort((a, b) => b.gap - a.gap || (a.symbol < b.symbol ? -1 : 1));
    let cashLeft = Number(state.cash);
    for (const buy of buys) {
      if (orders.length >= state.hello.caps.max_orders_per_bar) break;
      const room = Number(state.weightRoom(buy.symbol));
      const amount = Math.floor(Math.min(buy.gap, cashLeft, room));
      if (amount <= 0 || BigInt(amount) < minNotional) continue;
      orders.push({
        side: 'buy',
        symbol: buy.symbol,
        notional_quote_units: BigInt(amount),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      cashLeft -= amount;
      const series = closes.get(buy.symbol) ?? [];
      const last = series[series.length - 1];
      if (last) peakClose.set(buy.symbol, Math.max(peakClose.get(buy.symbol) ?? last, last));
    }
    void plannedSellValue;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
