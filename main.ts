// Solana 1H Bars Sprint bot: rank-weighted cross-sectional momentum with a
// breadth regime gate and volatility scaling.
//
// Idea: over a short 72-bar hourly window the expensive mistakes are (a)
// sitting in cash while the whole complex trends up, (b) holding full size
// while it trends down, and (c) churning — every fill pays fee + slippage +
// pool impact, so rotation must clear a wide hysteresis band. The bot opens
// a diversified, deep-pool basket on the first bar (no history exists yet),
// then every 12 bars re-ranks all symbols by blended 6/12/24h momentum plus
// EMA trend, normalised by recent volatility, and moves toward rank-and-vol
// weighted targets for the top names. Gross exposure is set by market
// breadth (median 12h momentum and how many symbols are rising): near-full
// in a broad uptrend, mostly cash in a broad downtrend. Between rebalances
// a loss stop and a peak-drawdown trailing exit cut positions that break
// down. Incumbents get a small score bonus so near-ties do not rotate.
// Everything is a pure function of the bars received: no clock, no env,
// no randomness, so two runs produce byte-identical orders.

import { runBars } from './vendor/makefun-bars.ts';

// --- tuning constants (variant V3, hybrid) ---
// V1 (defensive, top-4) graded best on the dev window but captured little
// upside in mirrored uptrend tests; V2 (aggressive, top-5) captured the
// upside but gave back too much on the dev downtrend. V3 keeps V2's top-5
// breadth and high uptrend gross, and restores downside defence: lower
// opening/neutral gross, much lower downtrend gross, tighter stops, and
// stricter regime thresholds so full size needs a genuinely broad trend.
const INIT_GROSS = 0.75;      // exposure of the opening basket
const G_STRONG = 0.96;        // broad strong uptrend
const G_UP = 0.92;
const G_NEUTRAL = 0.68;
const G_DOWN = 0.25;
const G_STRONG_DOWN = 0.08;   // broad strong downtrend: mostly cash
const TOP_N = 5;              // names held after a rebalance
const CAP = 0.22;             // per-symbol target cap (harness cap is 0.25)
const DELTA = 0.12;           // hysteresis: ignore target gaps below 12% of equity
const REBALANCE_EVERY = 12;   // bars between rebalances
const FIRST_REBALANCE = 12;   // first bar index that re-ranks
const STOP_LOSS = 0.055;      // exit if down this much from cost and 6h momentum < 0
const TRAIL = 0.065;          // exit if down this much from peak close and below EMA12
const INCUMBENT_BONUS = 0.04; // score bonus for names already held
const MAX_SLIPPAGE_BPS = 600; // bound only; modelled cost is far below this
const MIN_TRADE_USD = 50;

// Opening basket before any history exists: deepest / lowest-vol names first.
const OPENING: Record<string, number> = { WETH: 0.20, SOL: 0.18, JITOSOL: 0.12, RAY: 0.10 };

const closes = new Map<string, number[]>();
const peakClose = new Map<string, number>();
const entryBar = new Map<string, number>();
let firstSeq = -1;

function history(sym: string): number[] {
  let h = closes.get(sym);
  if (h === undefined) { h = []; closes.set(sym, h); }
  return h;
}

function logReturn(h: number[], bars: number): number {
  if (h.length > bars) return Math.log(h[h.length - 1] / h[h.length - 1 - bars]);
  if (h.length > 1) return Math.log(h[h.length - 1] / h[0]);
  return 0;
}

function volatility(h: number[]): number {
  const tail = h.slice(-25);
  if (tail.length < 4) return 0.008;
  const rets: number[] = [];
  for (let i = 1; i < tail.length; i++) rets.push(Math.log(tail[i] / tail[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varSum = rets.reduce((a, r) => a + (r - mean) * (r - mean), 0);
  return Math.max(Math.sqrt(varSum / rets.length), 0.003);
}

function ema(h: number[], n: number): number {
  const a = 2 / (n + 1);
  let e = h[0];
  for (let i = 1; i < h.length; i++) e = a * h[i] + (1 - a) * e;
  return e;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

await runBars({
  onBatch(state, batch) {
    if (firstSeq < 0) firstSeq = state.seq;
    const symbols = [...state.symbols.keys()].sort();
    for (const bar of batch.bars) {
      const scale = state.symbols.get(bar.symbol)?.price_scale ?? 0;
      history(bar.symbol).push(Number(BigInt(bar.c)) / 10 ** scale);
    }
    if (state.warmingUp) return [];
    const k = state.seq - state.warmupBars - (state.warmupBars > 0 ? 0 : firstSeq);
    const equityUsd = Number(state.equity) / 10 ** state.hello.capital.quote_scale;
    const cashUsd = Number(state.cash) / 10 ** state.hello.capital.quote_scale;
    if (!(equityUsd > 0)) return [];

    const held = (sym: string): boolean => (state.positions.get(sym)?.qty ?? 0n) > 0n;
    const valueUsd = (sym: string): number => {
      const q = state.positions.get(sym)?.qty ?? 0n;
      return Number(state.value(sym, q)) / 10 ** state.hello.capital.quote_scale;
    };
    for (const sym of symbols) {
      const h = history(sym);
      if (held(sym) && h.length > 0) {
        if (!entryBar.has(sym)) { entryBar.set(sym, k); peakClose.set(sym, h[h.length - 1]); }
        peakClose.set(sym, Math.max(peakClose.get(sym) ?? 0, h[h.length - 1]));
      } else if (!held(sym)) {
        entryBar.delete(sym); peakClose.delete(sym);
      }
    }

    const orders: { side: 'buy' | 'sell'; symbol: string; notional_quote_units?: bigint; qty?: bigint; max_slippage_bps: number }[] = [];
    const buy = (sym: string, usd: number): void => {
      const roomUsd = Number(state.weightRoom(sym)) / 10 ** state.hello.capital.quote_scale;
      const spend = Math.min(usd, cashUsd * 0.98, roomUsd * 0.99, CAP * equityUsd);
      if (spend < MIN_TRADE_USD) return;
      orders.push({
        side: 'buy', symbol: sym,
        notional_quote_units: BigInt(Math.floor(spend * 10 ** state.hello.capital.quote_scale)),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    };
    const sellAll = (sym: string): void => {
      const q = state.positions.get(sym)?.qty ?? 0n;
      if (q > 0n) orders.push({ side: 'sell', symbol: sym, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
    };

    // Opening basket on the first tradable bar.
    if (k === 0) {
      const total = Object.values(OPENING).reduce((a, b) => a + b, 0);
      for (const sym of symbols) {
        const w = OPENING[sym];
        if (w !== undefined) buy(sym, (equityUsd * INIT_GROSS * w) / total);
      }
      return orders;
    }

    // Signals.
    const score = new Map<string, number>();
    const mom12 = new Map<string, number>();
    for (const sym of symbols) {
      const h = history(sym);
      mom12.set(sym, logReturn(h, 12));
      const mom = 0.25 * logReturn(h, 6) + 0.45 * logReturn(h, 12) + 0.30 * logReturn(h, 24);
      const trend = h.length >= 6 ? h[h.length - 1] / ema(h, 12) - 1 : 0;
      score.set(sym, k >= 3 ? (mom + 0.5 * trend) / Math.sqrt(volatility(h)) : 0);
    }
    const ranked = [...symbols].sort((a, b) =>
      ((score.get(b) ?? 0) + (held(b) ? INCUMBENT_BONUS : 0)) -
      ((score.get(a) ?? 0) + (held(a) ? INCUMBENT_BONUS : 0)) || (a < b ? -1 : 1));

    // Regime gate from breadth.
    let gross = INIT_GROSS;
    if (k >= 6) {
      const med = median(symbols.map((s) => mom12.get(s) ?? 0));
      const breadth = symbols.filter((s) => (mom12.get(s) ?? 0) > 0).length / symbols.length;
      if (med > 0.006 && breadth >= 0.7) gross = G_STRONG;
      else if (med > 0.0005 && breadth >= 0.55) gross = G_UP;
      else if (med < -0.006 && breadth <= 0.3) gross = G_STRONG_DOWN;
      else if (med < -0.0005) gross = G_DOWN;
      else gross = G_NEUTRAL;
    }

    // Protective exits, checked every bar.
    const sold = new Set<string>();
    for (const sym of symbols) {
      if (!held(sym)) continue;
      const h = history(sym);
      const costUsd = Number(state.positions.get(sym)?.cost ?? 0n) / 10 ** state.hello.capital.quote_scale;
      const pnl = costUsd > 0 ? valueUsd(sym) / costUsd - 1 : 0;
      const peak = peakClose.get(sym) ?? h[h.length - 1];
      const ddPeak = peak > 0 ? h[h.length - 1] / peak - 1 : 0;
      const age = k - (entryBar.get(sym) ?? k);
      if (age >= 3 && ((pnl < -STOP_LOSS && logReturn(h, 6) < 0) ||
          (ddPeak < -TRAIL && h[h.length - 1] < ema(h, 12)))) {
        sellAll(sym);
        sold.add(sym);
      }
    }

    const isRebalance = k >= FIRST_REBALANCE && (k - FIRST_REBALANCE) % REBALANCE_EVERY === 0;
    if (!isRebalance) return orders;

    // Rank-and-vol weighted targets for the top names.
    const top = ranked.slice(0, TOP_N).filter((s) => !sold.has(s));
    const raw = new Map<string, number>();
    top.forEach((sym, idx) => raw.set(sym, (TOP_N - idx) / Math.sqrt(volatility(history(sym)) * 100)));
    const rawTotal = [...raw.values()].reduce((a, b) => a + b, 0) || 1;
    const target = new Map<string, number>();
    for (const sym of top) target.set(sym, Math.min(CAP, (gross * (raw.get(sym) ?? 0)) / rawTotal));
    let excess = gross - [...target.values()].reduce((a, b) => a + b, 0);
    for (const sym of top) {
      const add = Math.min(Math.max(excess, 0), CAP - (target.get(sym) ?? 0));
      target.set(sym, (target.get(sym) ?? 0) + add);
      excess -= add;
    }

    for (const sym of symbols) {
      if (sold.has(sym)) continue;
      const cur = valueUsd(sym) / equityUsd;
      const tgt = target.get(sym) ?? 0;
      if (tgt < 0.02 && cur > 0.02) {
        sellAll(sym);
      } else if (tgt - cur > DELTA) {
        buy(sym, (tgt - cur) * equityUsd);
      } else if (cur - tgt > DELTA && tgt >= 0.02 && cur > 0) {
        const q = state.positions.get(sym)?.qty ?? 0n;
        const sellQty = (q * BigInt(Math.floor(((cur - tgt) / cur) * 1e6))) / 1000000n;
        if (sellQty > 0n) orders.push({ side: 'sell', symbol: sym, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
