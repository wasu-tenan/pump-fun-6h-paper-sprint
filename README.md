# Pump.fun 6H Paper Sprint — Launch-Momentum Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/wasu-tenan/pump-fun-6h-paper-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/wasu-tenan/pump-fun-6h-paper-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for the [Pump.fun 6H Paper Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) bounty on make.fun. It trades 10 SOL of paper money on a 6-hour pump.fun bonding-curve replay, ranked by net PnL. Paper money only; no real funds.

## Strategy (from the dev window's own data: 1,222 coins)

- **One decision slot per coin.** The bot decides exactly 6 slots after a coin's CreateEvent — at that age the tape shows real buyers but the price has usually not yet peaked (median peak is ~6 slots in). A slot earlier the signal is too thin; a slot later the move is over.
- **Strict filter.** It buys only ~4% of launches: 2–6 distinct non-creator buyers, net SOL flowing in, creator not sold, creator's own buy ≤ 1 SOL, real SOL ≥ 3, price 1.15x–1.6x its create price and rising.
- **Small first, pyramid the runners.** 0.02 SOL first (the 1%-of-reserve cap usually binds below that anyway), then +0.1 SOL adds while the price is ≥10% above the last buy and flow stays positive, up to 0.3 SOL per coin — so a false start costs little and a runner gets size.
- **No stop-loss, by design.** On this data a tight stop only locks in noise dips: most coins fade and flatten near the entry price, so a −10% stop turns a ~−3% fee bleed into a −10% loss. Positions leave on a trailing stop (arms at +50%, exits on a 15% fall from the peak), a moonshot partial (sell half at 3x), a time limit, a creator sell, or staleness.
- **Guardrail probes.** If fills or coins lag the pace (30 coins / 300 fills over the run), it opens tiny 0.01 SOL probe round trips until back on pace.

## Dev-window result

- Net PnL **+0.002 SOL** on the dev window (10 SOL capital) — essentially breakeven, with a fat tail: 47 coins, 152 trips, 8 wins, max drawdown 2.3%, best single trip +0.134 SOL. For comparison the house pilots on the same window: sniper −0.489 SOL, momentum −9.405 SOL, reversion −3.973 SOL, equal-weight −0.019 SOL (5 coins, not compliant).
- Fully deterministic: no clock, no randomness, no network. Every entry runs twice and the two action logs must match byte for byte.

## Run

The grader runs `node /bot/main.ts` (Node 22.18+, TypeScript as-is, zero dependencies). `main.ts` hands the strategy in `strategy.ts` to the house SDK shim in `vendor/makefun-bot.ts` (vendored byte for byte from the kit's `sdk/ts/makefun-bot.ts`).

Grade locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process
```
