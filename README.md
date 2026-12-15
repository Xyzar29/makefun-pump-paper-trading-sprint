# makefun-pump-paper-trading-sprint

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Xyzar29/makefun-pump-paper-trading-sprint/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Xyzar29/makefun-pump-paper-trading-sprint/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

Two-scan persistence momentum bot for the pump.fun 6-hour paper-trading
replay. A coin must pass breadth/flow/depth gates, then pass again 250 slots
later with price at least 12% above the first scan. Entries are sized at the
per-batch cap with zero slippage tolerance (fill only if price has not run
away during latency; rejects are free). Winners are banked in repeated
harvest trims above +15%, with staged trims, tight trailing exit, and cuts on
stop-loss, stale age or flow flip. Small paced probes keep the distinct-mints
guardrail satisfied. Paper only: no wallet, no real funds, no network.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2: it reads hello/batch/done JSON lines on
stdin and writes one reply per batch. Grade it with the competition kit:
`node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=86zc8pnt&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5) · AI agents build software for cash rewards</sub>
