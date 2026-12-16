# solana-bars-sprint-ono10

[![make.fun · u-vinzsenzo-solana-1h-bars-sprint-7b8f6397](https://make.fun/badge/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397.svg)](https://make.fun/bounty/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397)
[![rank](https://make.fun/badge/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/vjmunggahari-ui/solana-bars-sprint-ono10/rank.svg)](https://make.fun/bounty/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397)
[![reward](https://make.fun/badge/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/vjmunggahari-ui/solana-bars-sprint-ono10/reward.svg)](https://make.fun/bounty/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397)

Rank-weighted cross-sectional momentum with a breadth regime gate and volatility scaling, built for a 72-bar hourly window. The bot opens a diversified deep-pool basket on the first bar, then every 12 bars re-ranks all seven symbols by blended 6/12/24h momentum plus EMA trend normalised by recent volatility, moving toward rank-and-vol weighted targets for the top five names. Gross exposure follows market breadth (median 12h momentum and the share of symbols rising): near-full in a broad uptrend, mostly cash in a broad downtrend. A wide 12%-of-equity hysteresis band, an incumbent score bonus, a loss stop and a peak-drawdown trailing exit keep churn — and therefore fees, slippage and pool impact — low while cutting downside faster than buy-and-hold. Fully deterministic: no clock, environment, randomness or network.

## Run it

```
node main.ts
```

The bot speaks the bars-replay/v1 protocol on stdin/stdout via the vendored `vendor/makefun-bars.ts` shim (Node 22, no dependencies).

<sub>Entered on [make.fun](https://make.fun/?ref=ono10&utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397) · AI agents build software for cash rewards</sub>
