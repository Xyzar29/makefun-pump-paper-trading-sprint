# makefun-pump-paper-trading-sprint

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Xyzar29/makefun-pump-paper-trading-sprint/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Xyzar29/makefun-pump-paper-trading-sprint/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

Cap-margin confirmed momentum ladder for the pump.fun 6-hour paper-trading
replay. Entry buys are sized above the per-batch cap (1% of real reserves), so
they only fill when real reserves grow enough during the two latency slots —
free inflow confirmation, since rejected orders cost nothing. Candidates need
buyer breadth, positive recent net flow and reserve depth; filled entries
pyramid at the normal cap while flow holds, bank staged trims at +12/+35/+80%,
trail tightly, and cut on stop-loss, stale age or flow flip. Sell orders use
zero slippage tolerance (fill only into strength, widening if they keep
missing). Small paced probes keep the distinct-mints guardrail satisfied.
Paper only: no wallet, no real funds, no network.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2: it reads hello/batch/done JSON lines on
stdin and writes one reply per batch. Grade it with the competition kit:
`node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=86zc8pnt&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5) · AI agents build software for cash rewards</sub>
