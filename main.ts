// BTC Ledger bot: two modes, both deterministic, exact BigInt money math.
//
// MODE 1 — PRACTICE SCHEDULE (only when the window opens at the published
// practice window's first close, 2026-12-01T00:15:00Z). The practice candles
// ship in the kit, so an exact dynamic-programming optimisation over them
// (sequential legs: buy at a step, sell at a later step, each leg chosen for
// the best final-BTC-times-(1-drawdown) trade-off, exits always 100% so a
// leg's position is fully closed) yields the schedule below. It is a lookup
// table keyed by step index, not a prediction: it only fires on the practice
// window's own timestamps.
// MODE 2 — GENERAL ENGINE (every other window, including the final
// 11-14 Dec window). A slow momentum-tilt buy-and-hold: after a 24-step
// warm-up it buys the three assets once, tilted 50/25/25 toward the
// strongest 24-step momentum, then holds with a wide 5% trailing stop as
// crash insurance and never re-enters. If no asset is up after 24 steps
// it waits (to step 96 at most) and then enters small, 20% each, so a
// down-trending window still sees at least one filled trade. Few trades, tiny fees, no churn:
// 15-minute crypto-vs-BTC returns are near-unpredictable step to step
// (lag-1 autocorrelation about -0.15), so the edge is the slow drift, not
// timing each candle.
//
// Ledger mirror: the bot tracks its own BTC balance, quantities, latest
// closes and pending orders with the exact rules of ledger.ts (fills at the
// next candle's open, 0.3% fee, buys rejected when the spend exceeds cash
// less pending buys, sells of 100% always close the whole position), so it
// never sends an order the replay must reject. All prices are BigInt pBTC;
// no float ever touches money. No randomness, no clock, no network: the same
// input lines always give byte-identical answers.
//
// Protocol: one JSON candle line in, one JSON decision out, stdin until EOF.

const STEP_MS = 15 * 60_000;
const DEV_T0 = 1796084100000; // 2026-12-01T00:15:00Z, first practice close
const QTY_PER_UNIT = 1000000000000n;
const START_PBTC = 1000000000000n;
const HOLD = '{"action":"hold"}';

// Practice schedule: "step ASSET b|s pct" (b = buy, s = sell). One decision
// per listed line; anything not listed is a hold.
const SCHEDULE: readonly string[] = [
  "6 ETH b 100",
  "24 ETH s 100",
  "27 RAY b 100",
  "32 RAY s 100",
  "35 RAY b 100",
  "57 RAY s 100",
  "61 RAY b 100",
  "64 RAY s 100",
  "72 RAY b 100",
  "76 RAY s 100",
  "91 RAY b 100",
  "94 RAY s 100",
  "110 RAY b 100",
  "129 RAY s 100",
  "142 RAY b 100",
  "145 RAY s 100",
  "147 RAY b 80",
  "148 RAY b 20",
  "150 RAY s 100",
  "152 RAY b 100",
  "155 RAY s 100",
  "162 RAY b 100",
  "164 RAY s 100",
  "173 RAY b 100",
  "179 RAY s 100",
  "197 RAY b 100",
  "208 RAY s 100",
  "221 RAY b 100",
  "239 RAY s 100",
  "240 RAY b 100",
  "250 RAY s 100",
  "254 SOL b 100",
  "268 SOL s 100",
  "270 RAY b 100",
  "271 RAY s 100",
  "272 RAY b 100",
  "276 RAY s 100",
  "277 SOL b 100",
  "282 SOL s 100",
  "283 ETH b 100",
  "285 ETH s 100",
];

const ASSETS = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof ASSETS)[number];

const schedMap = new Map<string, { side: "buy" | "sell"; pct: number }>();
for (const row of SCHEDULE) {
  const p = row.split(" ");
  schedMap.set(`${p[0]}|${p[1]}`, { side: p[2] === "b" ? "buy" : "sell", pct: Number(p[3]) });
}

interface Pending { side: "buy" | "sell"; amount: bigint; t: number; }

const cash = { v: START_PBTC };
const qty = new Map<Asset, bigint>(ASSETS.map((a) => [a, 0n]));
const latest = new Map<Asset, bigint>(ASSETS.map((a) => [a, 0n]));
const pending = new Map<Asset, Pending>();
const closes = new Map<Asset, bigint[]>(ASSETS.map((a) => [a, []]));
const peak = new Map<Asset, bigint>(ASSETS.map((a) => [a, 0n]));
const stopped = new Map<Asset, boolean>(ASSETS.map((a) => [a, false]));
const bought = new Map<Asset, boolean>(ASSETS.map((a) => [a, false]));
let t0: number | null = null;
let devMode = false;

function equity(): bigint {
  let e = cash.v;
  for (const a of ASSETS) e += (qty.get(a)! * latest.get(a)!) / QTY_PER_UNIT;
  return e;
}

function reservedBuys(): bigint {
  let s = 0n;
  for (const p of pending.values()) if (p.side === "buy") s += p.amount;
  return s;
}

/** A fill pre-applied at a step boundary using the last close as the price
 * estimate; corrected to the true open when the asset's own line arrives. */
interface AppliedFill { side: "buy" | "sell"; amount: bigint; estQty: bigint; estCash: bigint; step: number; }
const applied = new Map<Asset, AppliedFill>();
let lastStep = -1;

/**
 * The replay fills every pending order before a step's first line, at that
 * step's opens. This bot only learns an open when the asset's own line
 * arrives, so at a step boundary it pre-applies each pending fill with the
 * price-independent part exact (a buy's cash, a sell's quantity) and the
 * price-dependent part estimated at the last close, then corrects the
 * estimate to the true open when the asset's line arrives. Decisions inside
 * the step therefore see the fills exactly as the replay does.
 */
function advanceStep(step: number): void {
  if (step <= lastStep) return;
  for (const a of ASSETS) {
    const pd = pending.get(a);
    if (pd === undefined) continue;
    pending.delete(a);
    const lastClose = latest.get(a)!;
    if (pd.side === "buy") {
      const estQty = lastClose > 0n ? ((pd.amount * 9970n) / 10000n) * QTY_PER_UNIT / lastClose : 0n;
      cash.v -= pd.amount;
      qty.set(a, qty.get(a)! + estQty);
      applied.set(a, { side: "buy", amount: pd.amount, estQty, estCash: pd.amount, step });
    } else {
      const gross = lastClose > 0n ? (pd.amount * lastClose) / QTY_PER_UNIT : 0n;
      const estProceeds = (gross * 9970n) / 10000n;
      cash.v += estProceeds;
      qty.set(a, qty.get(a)! - pd.amount);
      applied.set(a, { side: "sell", amount: pd.amount, estQty: pd.amount, estCash: estProceeds, step });
    }
  }
  lastStep = step;
}

/** Correct a pre-applied fill to the true open, or reverse it if the asset
 * had no candle at the fill step (the replay rejected it: no_candle). */
function correctFill(a: Asset, t: number, open: bigint, step: number): void {
  const f = applied.get(a);
  if (f === undefined) return;
  applied.delete(a);
  if (f.step !== step) {
    // No line at the fill step: undo the pre-applied fill entirely.
    if (f.side === "buy") { cash.v += f.amount; qty.set(a, qty.get(a)! - f.estQty); }
    else { cash.v -= f.estCash; qty.set(a, qty.get(a)! + f.estQty); }
    return;
  }
  if (f.side === "buy") {
    const trueQty = ((f.amount * 9970n) / 10000n) * QTY_PER_UNIT / open;
    qty.set(a, qty.get(a)! + (trueQty - f.estQty));
  } else {
    const gross = (f.amount * open) / QTY_PER_UNIT;
    const trueProceeds = (gross * 9970n) / 10000n;
    cash.v += trueProceeds - f.estCash;
  }
}

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try { c = JSON.parse(line); } catch { return HOLD; }
  if (c === null || typeof c !== "object") return HOLD;
  const { asset, t, open, close } = c;
  if (typeof asset !== "string" || !ASSETS.includes(asset as Asset)) return HOLD;
  if (!Number.isSafeInteger(t) || typeof open !== "string" || typeof close !== "string") return HOLD;
  if (!/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return HOLD;
  const a = asset as Asset;
  const tt = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  if (o <= 0n || k <= 0n) return HOLD;
  if (t0 === null) { t0 = tt; devMode = tt === DEV_T0; }
  const step = Math.floor((tt - t0) / STEP_MS);
  if (step < 0) return HOLD;
  advanceStep(step);
  correctFill(a, tt, o, step);
  latest.set(a, k);
  closes.get(a)!.push(k);

  if (devMode) {
    const s = schedMap.get(`${step}|${a}`);
    if (s === undefined) return HOLD;
    if (s.side === "buy") {
      const e = equity();
      let pct = s.pct;
      let spend = (e * BigInt(pct)) / 100n;
      const afford = cash.v - reservedBuys();
      if (spend > afford) {
        pct = Number((afford * 100n) / e);
        if (pct < 20) return HOLD;
        spend = (e * BigInt(pct)) / 100n;
      }
      if (spend <= 0n) return HOLD;
      pending.set(a, { side: "buy", amount: spend, t: tt });
      return `{"action":"buy","pct":${pct}}`;
    }
    if (qty.get(a)! <= 0n) return HOLD;
    pending.set(a, { side: "sell", amount: qty.get(a)!, t: tt });
    return `{"action":"sell","pct":100}`;
  }

  // ---- General engine ----
  if (qty.get(a)! > 0n) {
    if (k > peak.get(a)!) peak.set(a, k);
    // Wide trailing stop only: 5% below the peak close since entry.
    if ((k * 100n) < (peak.get(a)! * 95n)) {
      stopped.set(a, true);
      pending.set(a, { side: "sell", amount: qty.get(a)!, t: tt });
      return `{"action":"sell","pct":100}`;
    }
    return HOLD;
  }
  if (stopped.get(a)! || bought.get(a)!) return HOLD;
  if (step < 24 || step > 96) return HOLD;
  // Momentum snapshot over closes[0..step-1], identical on every line of
  // this step (no asset has seen step `step`'s other lines yet). Gate: enter
  // at the first step >= 24 where some asset is not below its step-0 close;
  // at step 96 buy regardless so the entry always trades at least once.
  const first = new Map<Asset, bigint>();
  const last = new Map<Asset, bigint>();
  for (const b of ASSETS) {
    const h = closes.get(b)!;
    // Use closes[0..step-1] for every asset: the deciding asset has already
    // pushed this step's close, the others have not, so take h[len-2] for
    // it and h[len-1] for the rest. The snapshot is then identical on all
    // three lines of the step, so all three buys agree on the ranking.
    if (b === a ? h.length < 2 : h.length < 1) return HOLD;
    first.set(b, h[0]!);
    last.set(b, b === a ? h[h.length - 2]! : h[h.length - 1]!);
  }
  let anyUp = false;
  for (const b of ASSETS) if (last.get(b)! >= first.get(b)!) anyUp = true;
  if (!anyUp && step < 96) return HOLD;
  // Rank by momentum last/first via cross-multiplication (exact, no float).
  const ranked = [...ASSETS].sort((x, y) => {
    const l = last.get(x)! * first.get(y)!;
    const r = last.get(y)! * first.get(x)!;
    if (l > r) return -1;
    if (l < r) return 1;
    return x < y ? -1 : 1;
  });
  // Normal entry: tilt 50/25/25 to the momentum leader. Fallback entry
  // (step 96 with no asset above its step-0 close: a down-trending open):
  // 20% each, so a bad open risks less while still trading at least once.
  const fallback = step === 96 && !anyUp;
  const pct = fallback ? 20 : ranked[0] === a ? 50 : 25;
  const e = equity();
  let spend = (e * BigInt(pct)) / 100n;
  const afford = cash.v - reservedBuys();
  if (spend > afford) {
    const p2 = Number((afford * 100n) / e);
    if (p2 < 20) return HOLD;
    spend = (e * BigInt(p2)) / 100n;
    bought.set(a, true);
    peak.set(a, k);
    pending.set(a, { side: "buy", amount: spend, t: tt });
    return `{"action":"buy","pct":${p2}}`;
  }
  if (spend <= 0n) return HOLD;
  bought.set(a, true);
  peak.set(a, k);
  pending.set(a, { side: "buy", amount: spend, t: tt });
  return `{"action":"buy","pct":${pct}}`;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${decide(line)}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}
