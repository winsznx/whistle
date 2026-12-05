# Odds model

Whistle's heartbeats carry fair Match Odds (Home, Draw, Away) for every live match. The model is small, published and
deterministic: the same inputs always give the same odds. Code: `services/publisher/src/odds/model.ts`. Tests:
`services/publisher/test/odds.test.ts`.

The UI labels these odds `Odds model: published assumptions`. They are a reasonable fair price for a testnet demo, not
a trading model.

## 1. Pre-match: closing odds to goal rates

Input: closing 1X2 decimal odds `o_H, o_D, o_A` from football-data.co.uk. For the Premier League 2015/16 replay set
these are Pinnacle closing odds (`PSCH`, `PSCD`, `PSCA`; see `data/README.md`).

**Proportional de-margining.** The bookmaker margin is removed in proportion to each implied probability:

```
q_i = 1 / o_i
p_i = q_i / (q_H + q_D + q_A)        for i in {H, D, A}
```

**Goal rates.** Home and away goals are modelled as independent Poisson variables with rates `lambda_h` and
`lambda_a` over 90 minutes. The model probabilities `P_H, P_D, P_A` come from the joint distribution with each team's
goals truncated at 10 and renormalised (section 3). The rates are the least-squares solution

```
(lambda_h, lambda_a) = argmin  (P_H - p_H)^2 + (P_D - p_D)^2 + (P_A - p_A)^2
```

solved by Nelder-Mead in log space from the fixed start (1.4, 1.1), bounded to [0.05, 8], at most 500 iterations.
For all ten replay matches the residual is below 1e-21, so the fitted model reproduces the de-margined odds.

## 2. In play: remaining goal rates

At match minute `m` (StatsBomb convention: the second half starts at minute 45):

```
t_rem = max(0, 90 + stoppage - m)
stoppage = 2 while the first half is played, 4 from half-time on
lambda_h_rem = lambda_h * (t_rem / 90) * own^(red_h) * opp^(red_a)
lambda_a_rem = lambda_a * (t_rem / 90) * own^(red_a) * opp^(red_h)
```

- Before kick-off `t_rem = 90`; after full time or abandonment `t_rem = 0`.
- At half-time the second-half stoppage applies, since no first-half time is left.
- `red_h`, `red_a` are red cards shown so far (a second yellow counts as a red). Each card applies the factors again.
- `own` (`redCardOwnFactor`) = 0.67 and `opp` (`redCardOppFactor`) = 1.25.

**The red-card factors are assumptions, not calibrated.** They are round numbers picked for the demo and have not been
fitted to any data. The stoppage allowances are assumptions too.

## 3. Outcome probabilities and fair odds

With current score `(g_h, g_a)` and remaining goals `X ~ Poisson(lambda_h_rem)`, `Y ~ Poisson(lambda_a_rem)`, each
truncated to 0..10:

```
P_H = sum over x, y of P(X = x) P(Y = y) [g_h + x > g_a + y]  / Z
P_D = ...                                [g_h + x = g_a + y]  / Z
P_A = ...                                [g_h + x < g_a + y]  / Z
Z   = total mass of the truncated joint distribution
```

so `P_H + P_D + P_A = 1` to floating-point precision (tests assert within 1e-9).

Fair odds are `1 / P`, clamped to [1.01, 1000], then written on-chain as decimal odds x 10,000 rounded to the nearest
unit (2.35 is 23,500). The feed contract rejects odds outside [10,100, 10,000,000], matching the clamp.

The pre-match odds sent with `listMatch` are the model's own minute-0 odds (step 3 with `t_rem = 90`, score 0-0), so
the listing and the first heartbeat agree.

## 4. Properties the tests check (F-08 AC4)

- Probabilities sum to 1 within 1e-9 over every status, minute, score and red-card combination tested.
- A home goal never lowers P(home), at any minute and score.
- A red card for a team lowers its win probability and raises the opponent's.
- The fit recovers known rates (1.7, 1.1) to three decimals, and the whole pipeline is deterministic.

## 5. Defaults

| Parameter | Default | Status |
|---|---|---|
| Goal truncation per team | 10 | Modelling choice |
| De-margining | Proportional | PRD F-08 |
| First-half stoppage in `t_rem` | 2 min | Assumption |
| Second-half stoppage in `t_rem` | 4 min | Assumption |
| `redCardOwnFactor` | 0.67 | Assumption, not calibrated |
| `redCardOppFactor` | 1.25 | Assumption, not calibrated |
| Odds clamp | [1.01, 1000] | PRD F-08 |

## 6. Known limits

- Goals are independent Poisson with constant rates; there is no draw inflation, no score effects and no time-varying
  intensity beyond the linear `t_rem / 90` scaling.
- The guided run starts at the minute before a real goal with the real score at that moment, but it does not replay
  red cards shown earlier in that match, so its odds ignore them.
- The live adapter uses provider odds when the football-data.org odds add-on is present, else rates of 1.5 (home) and
  1.2 (away), labelled `football-data.org (prior odds)` in the match source.
