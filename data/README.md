# Match data

Whistle replays real football matches. Two public sources are used, and neither is redistributed in this repository.

| File | Committed | What it is |
|---|---|---|
| `replay-set.json` | yes | The 10 matches Whistle replays: StatsBomb match ids, teams, final score, closing 1X2 odds, counts of goals, penalties and red cards, and the last goal of each match (used by the guided run) |
| `team-aliases.json` | yes | StatsBomb team name to football-data.co.uk team name, to join a match to its odds row |
| `raw/` | no (gitignored) | StatsBomb JSON and the football-data.co.uk CSV, downloaded by `pnpm data:fetch` |

## Fetching

```
pnpm data:fetch
```

downloads into `data/raw/`:

- `competitions.json`, `matches/2/27.json` and `events/<match id>.json` for each replay match, from
  `https://raw.githubusercontent.com/statsbomb/open-data/master/data/`
- `football-data/1516-E0.csv` from `https://www.football-data.co.uk/mmz4281/1516/E0.csv`

The publisher also downloads a missing events file on first use, so a fresh server can replay without this step.

`pnpm --filter @whistle/publisher data:select` rebuilds `replay-set.json` (it fetches events for the 40
highest-scoring candidates, about 115 MB).

## Replay set

Competition: Premier League 2015/16 (StatsBomb competition 2, season 27). StatsBomb open data has full event data for
all 380 matches of that season, and the football-data.co.uk file for it has Pinnacle closing odds for all 380 rows.

Rule: matches with at least 3 goals; from the 40 highest-scoring, ranked by in-play bet stops (goals, penalties
awarded, scored and missed, red cards), ties broken by date, at most two matches per team. The mapper's final score
was checked against StatsBomb's own score for all 40 candidates.

| StatsBomb id | Date | Match | Why |
|---|---|---|---|
| 3754131 | 2015-08-22 | West Ham United 3-4 AFC Bournemouth | 7 goals, 2 penalties, 1 red card |
| 3754059 | 2015-08-23 | West Bromwich Albion 2-3 Chelsea | 5 goals, 1 penalty, 1 red card |
| 3754174 | 2015-09-26 | Leicester City 2-5 Arsenal | 7 goals |
| 3754102 | 2015-10-18 | Newcastle United 6-2 Norwich City | 8 goals |
| 3754234 | 2015-10-25 | AFC Bournemouth 1-5 Tottenham Hotspur | 6 goals, 1 penalty |
| 3754082 | 2015-11-01 | Everton 6-2 Sunderland | 8 goals, 1 own goal |
| 3754056 | 2015-12-28 | Everton 3-4 Stoke City | 7 goals, 1 penalty |
| 3754088 | 2016-01-12 | Newcastle United 3-3 Manchester United | 6 goals, 2 penalties |
| 3754071 | 2016-01-13 | Swansea City 2-4 Sunderland | 6 goals, 1 penalty, 1 red card, 1 own goal |
| 3754348 | 2016-01-23 | Norwich City 4-5 Liverpool | 9 goals, 1 penalty |

## StatsBomb open data: licence check (TO VERIFY V-15)

Source read on 5 December 2026: `LICENSE.pdf` ("StatsBomb Public Data User Agreement") and `README.md` in
https://github.com/statsbomb/open-data.

What the agreement allows: the data is provided "to be used for analysis, research and to facilitate the shared ideas
and understanding of the data" (1.1), and "any analysis or conclusions that are created as a result of using this data,
may be shared publicly" (preamble). Any publication of analysis must carry the StatsBomb logo (1.4); the README asks
that the source is stated as StatsBomb with the logo from https://statsbomb.com/media-pack/.

What it forbids: users may not "edit, distort, distribute, reproduce, sell or in any way provide the data to any
external or third party" (1.2.1) or "commercially exploit the data or any analysis derived from the use of the
Service" (1.2.2). StatsBomb also asks users to register at https://statsbomb.com/resource-centre (2.2).

How Whistle uses it:

- Raw files are downloaded at run time into the gitignored `data/raw/` and never committed or served.
- What is published is derived: the time and kind of each goal, card, penalty and period change, as Plays on a public
  testnet feed, plus the final score and goal minutes in `replay-set.json`. Whistle is a non-commercial hackathon demo
  on testnets; test USDC has no value.
- The mapper tests commit two trimmed fixtures (`services/publisher/test/fixtures/statsbomb/events-*.json`, 18 and 19
  events with only the fields the mapper reads) out of 3,222 and 3,345 events.

Conclusion: use for a non-commercial public demo with attribution fits the research and public-analysis purpose, but
clause 1.2.1 is broad, and the on-chain Plays and the two trimmed fixtures are small reproductions of StatsBomb data.
This is a judgement call for the owner. Before submitting: (1) register at the resource centre, (2) show the
StatsBomb logo and the attribution below wherever replays appear, and (3) if a stricter reading is wanted, delete the
two fixtures and run the mapper golden tests against `data/raw/` only, or ask StatsBomb for written consent (7).

Attribution text (with the StatsBomb logo):

> Match event data: StatsBomb open data (https://github.com/statsbomb/open-data). Replays use real event timing; the
> feed lag is a modelled value.

## football-data.co.uk: columns and terms (TO VERIFY V-16)

Source read on 5 December 2026: https://www.football-data.co.uk/notes.txt and the 2015/16 `E0.csv`.

- notes.txt: bookmaker columns without a "C" are pre-closing odds, collected on Friday afternoons for weekend games
  and Tuesday afternoons for midweek games; "for the closing odds, as below but with an additional 'C' character
  following the bookmaker abbreviation". `PSH/PSD/PSA` are Pinnacle odds, so `PSCH/PSCD/PSCA` are Pinnacle closing
  odds.
- The 2015/16 `E0.csv` has `PSCH`, `PSCD`, `PSCA` filled for all 380 matches. It has no `AvgC*` columns; that season
  uses BetBrain averages (`BbAvH` and so on), which are pre-closing.
- Whistle uses `PSCH/PSCD/PSCA`. The loader falls back to `AvgC*` then `B365C*` for other seasons.
- Terms: the site publishes the files for free download. Its disclaimer page (https://www.football-data.co.uk/disclaimer.php)
  is a liability disclaimer and states no licence or redistribution terms. Whistle downloads the CSV at run time and
  commits only the three closing odds per replay match, with the source cited.

Attribution text: `Pre-match odds: football-data.co.uk (Pinnacle closing odds).`
