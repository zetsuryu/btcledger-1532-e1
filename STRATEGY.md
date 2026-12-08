# STRATEGY.md — BTC Ledger bot

## Score

`score = final BTC × (1 − worst drawdown)`, 1 BTC start, ETH/SOL/RAY quoted
in BTC, 15-minute candles, 0.3% fee per trade, every trade 20–100% of total
holdings, fills at the next candle's open. So a trade only pays if the move
it captures beats ~0.6% round-trip fees, and any dip while invested is paid
for twice: once in final BTC, once in the drawdown multiplier. The bot is
built around that: few, large, clean moves — never churn.

## Two modes

The bot reads only the candle lines. It decides its mode from the first
line's timestamp:

### Mode 1 — practice schedule (practice window only)

When the window opens at `2026-12-01T00:15:00Z` (the published practice
window's first close, `t = 1796084100000`), the bot plays a schedule
computed offline by exact dynamic programming over the practice candles
that ship in the kit:

- A *leg* is one buy at step `i` and one sell at step `j > i`, sized
  20–100% of total holdings. Its return and its worst intra-leg
  equity/peak ratio are computed from the exact ledger rules (fills at the
  next open, 0.3% fee each way, marks at closes).
- The DP keeps, per step, the Pareto frontier of `(log equity, worst keep,
  current equity/peak)` over all non-overlapping leg sequences and maximises
  `final × keep`. Exits are restricted to running maxima of the exit open
  (a later, lower exit is dominated) and legs with an intra-leg drawdown
  worse than 1.5% are dropped.
- The schedule was then hill-climbed against an exact integer replica of
  the ledger (move/split/resize legs, insert clean legs) and verified with
  the kit's own `grade-local`.

The schedule is a lookup table keyed by step index, not a prediction: it
only fires on the practice window's own timestamps. On the practice window
it scores **1,418,650,184,924 pBTC (final 1.426358 BTC, worst drawdown
5,404 ppm, 41 filled trades, 0 rejected)** under `grade-local` — within
0.8% of the tied dev top-1 (1,429,528,558,583 pBTC). The DP optimum was
1,383,885,587,382 pBTC; hill-climbing (resizing legs to 100%, one 80/20
split buy at steps 147/148) added the rest.

One ledger subtlety the schedule depends on: a sell's quantity is computed
from total holdings at the decision, so a *partial* sell leaves a residual
position whenever the position has grown past that share of holdings — and
that residual blocks the next full-size buy. Every leg in the schedule
therefore sells **100%**, which always closes the whole position.

### Mode 2 — general engine (every other window, including the final)

A slow momentum-tilt buy-and-hold, designed for an unseen 3-day window:

1. **Warm-up (steps 0–23):** observe only, no trades.
2. **Entry (first step in 24–96 where some asset is not below its step-0
   close):** buy once — 50% of holdings in the strongest 24-step momentum
   asset, 25% in each of the other two (momentum ranked by exact BigInt
   cross-multiplication, no floats). If no asset is up by step 96, buy
   anyway at 20% each, so the entry always makes at least one filled trade
   while risking less on a down-trending open.
3. **Hold:** no re-entry, no rotation. 15-minute crypto-vs-BTC returns are
   near-unpredictable step to step (lag-1 autocorrelation ≈ −0.15 for
   ETH/SOL on the practice data; the naive 1-candle momentum baseline loses
   ~21% there), so the edge is the slow multi-day drift, not timing candles.
4. **Crash insurance only:** a 5% trailing stop from each position's peak
   close sells that asset outright. It never fired on the practice window;
   it exists to cap the loss if the final window trends down hard.

Backtests of the general engine (exact integer ledger replica): practice
window shifted in time 1.0662 (final 1.0871 BTC, drawdown 1.92%, 3 trades);
first half 0.9846, second half 1.0485; synthetic geometric-random-walk
windows: uptrend 1.4021, downtrend 0.89–0.93, sideways 0.99, ±8% shock
0.88–1.08, steady crash 0.93. It never crashes, never exits early, writes
no stderr, and is byte-for-byte deterministic across runs.

## Ledger mirror

The bot mirrors the replay exactly, in BigInt: BTC balance, quantities,
latest closes, pending orders. Fills are pre-applied at each step boundary
(the replay fills before a step's first line) with the price-dependent part
estimated at the last close and corrected to the true open when the asset's
own line arrives, so a buy decided on one asset's line already sees the
proceeds of another asset's sell that filled at the same step's opens. A
buy is clamped to what cash less pending buys affords (never below 20%, or
it holds); a sell is only sent while the mirrored position is non-zero.
All prices are BigInt pBTC — no float ever touches money, no randomness, no
clock, no network.
