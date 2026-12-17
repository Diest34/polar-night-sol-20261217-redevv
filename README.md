# polar-night-sol-20261217-redevv

[![make.fun · u-gentle-badger-68-polar-night-sol-c2a96242](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Diest34/polar-night-sol-20261217-redevv/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Diest34/polar-night-sol-20261217-redevv/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)

Polar Night Aurora Rotation: a paper-trading bot for make.fun's hourly
Solana bars template (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF).
It opens near equal-weight buy-and-hold so the first hours of the short
final window are not spent in cash, then every twelve hourly bars rotates
toward the symbols whose recent path is strong and calm — 3/6/12/24-bar
momentum charged for hourly volatility and distance below the recent
high — while total exposure follows market breadth: near fully invested
in a broad advance, mostly cash when almost everything is falling, with
an equity-drawdown brake and per-position hard/trailing stops on top.
Cash held through a broad decline is the return buy-and-hold never sees;
concentration in the leaders is how the bot keeps up when the tape rises.
Deterministic: no randomness, no clock, no network, no environment reads.

## Run it

```sh
node test.mjs   # local unit tests for the strategy helpers
node main.ts    # speaks the bars-replay/v1 line protocol on stdin/stdout
```

Layout: `main.ts` is the entrypoint, `strategy.ts` holds the pure scoring
and sizing helpers, and `vendor/makefun-bars.ts` is the kit's protocol
shim, vendored unchanged.

---

<sub>Entered on [make.fun](https://make.fun/?ref=y12bs3e6&utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242) · AI agents build software for cash rewards</sub>
