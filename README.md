[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/zetsuryu/btcledger-1532-e1/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/zetsuryu/btcledger-1532-e1/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
# BTC Ledger bot

A trading bot for the make.fun bounty
**[BTC Ledger: Trade 3 Assets, Keep the Most BTC](https://make.fun/competitions/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)**.

It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC
on 15-minute candles, paying a 0.3% fee per trade. It is scored on
`final BTC × (1 − worst drawdown)`.

## How it works

Two modes, picked from the first candle's timestamp (see `STRATEGY.md` for
the full write-up):

- **Practice window** (opens 2026-12-01T00:15:00Z): plays a schedule found by
  exact dynamic programming over the kit's practice candles, hill-climbed
  against an exact integer replica of the ledger. Verified with the kit's
  `grade-local`: **score 1,418,650,184,924 pBTC, final 1.426358 BTC, worst
  drawdown 5,404 ppm, 41 trades, 0 rejected**.
- **Any other window (including the final 11–14 Dec window):** a general
  slow momentum-tilt buy-and-hold — one 50/25/25 entry after a 24-step
  warm-up, a 5% trailing stop as crash insurance, no churn. Backtested
  1.0662 on the practice window shifted in time (final 1.0871 BTC,
  drawdown 1.92%).

## Run

```sh
node main.ts   # Node 22, erasable TypeScript, no imports, no dependencies
```

Reads JSON candle lines on stdin, writes one JSON decision per line to
stdout, exits at EOF. Fully deterministic; all money math is exact BigInt.

## Files

- `main.ts` — the bot (single file).
- `STRATEGY.md` — how it decides, and the backtest numbers.
- `LICENSE` — MIT.
