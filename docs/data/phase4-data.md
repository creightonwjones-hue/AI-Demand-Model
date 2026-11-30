# Phase 4 data: what each file holds and where it comes from

All files use the `data/manual/series.csv` columns (one row per point, each with its own source URL, `as_known_at`
and verification status) and are built into `data/build/series.json` by `npm run data:build`. Retrieved 2026-11-30.

## Hand-entered (edit by hand, one row per case)

- **`deal-realisation.csv`**: what share of an announced deal was realised. Series `realisation-<deal type>`
  (`equity`, `capacity-guarantee`, `compute-lease`); one point per public case, value = realised ÷ announced, dated
  when the outcome became public. Six cases to start, including the NVIDIA–OpenAI letter (up to $100B → $30B equity)
  and the Ohio backstop (~$250B in talks → $105B signed). Expansions count too (ratios above 1), so the
  reference class is not biased toward cancellations. The Amazon–Anthropic $4B case is `unverified` (its URL could not
  be fetched from this environment).
- **`export-policy-events.csv`**: series `export-regime-history`, one point per US rule on AI chips to China since
  2022, from the Federal Register (BIS rules) and NVIDIA's SEC filings (the 2025 H20 licence requirement and the
  August 2025 licences). The value is the regime **after** the rule on the ladder 0 (closed), 0.25, 0.5 (licensed with
  limits), 0.75, 1 (open). **The ladder position is the builder's reading of each rule's text**, stated in the row's
  title; the date and the rule are primary sources. Before October 2022 the regime is taken as 1 (open).
- **`construction-delays.csv`**: series `construction-delay-cases`, public data-centre delays and cancellations.
  **Only one case so far** (the Abilene 600 MW expansion cancellation). The news sites that report delays are not
  reachable from this environment; more cases need a Claude-in-Chrome capture. Used in phase 5.

## Derived from saved snapshots (`npx tsx scripts/data/derive-phase4.ts`, add `--fetch` to refresh the snapshots)

Snapshots live in `data/raw/epoch/`, `data/raw/ramp/` and `data/raw/openrouter/`; the code is `src/data/phase4-derive.ts`.

- **`lab-quality.csv`**: `lab-quality-<lab>` (openai, anthropic, alphabet, spacex for xAI, meta, mistral) and
  `lab-quality-open` (any open-weight model): Epoch AI's Capabilities Index (ECI) for each model, dated at the model's
  release. Epoch computes ECI from public benchmark results, so the score itself was published later than the model;
  benchmark results were mostly public within weeks of release. Status `secondary`.
- **`policy-drivers.csv`**: `policy-ai-gap`, best US model score minus best China model score (ECI) at each quarter end.
- **`lab-prices.csv`**: `lab-price-<lab>`, list API price per million tokens (blended 3 input : 1 output) of each model
  at release: Epoch's recorded prices for models to early 2025, OpenRouter list prices for current models (dated at
  listing; a model whose price was cut since listing shows today's price).
- **`compute-per-task.csv`**: `compute-per-task-frontier` / `-open`, price per million tokens of the dearest model
  listed each quarter by OpenAI, Anthropic and Google vs by open-weight providers (DeepSeek, Qwen, Meta Llama,
  Moonshot, Z.ai). Price is the public proxy for compute per unit of work.
- **`ai-vendor-share.csv`**: `vendor-share-<lab>` (openai, anthropic, spacex for xAI, deepseek, mistral), the share of
  US businesses on Ramp paying each AI vendor, by month since July 2023, from the series embedded in
  ramp.com/data/ai-index. Known 45 days after month end, as for FRED `RAMPAIALL`.

## SEC facts added (`config/sec-metrics.json`)

- **`bookEquity`**: total stockholders' equity (`StockholdersEquity`, then the tag including non-controlling interests).
- **`publicFloat`**: `dei:EntityPublicFloat` from the 10-K cover, the market value of shares held by non-affiliates at
  the end of the second fiscal quarter, once a year. It stands in for market capitalisation (a lower bound) because no
  quarter-end share price source is reachable: stooq.com serves a browser check instead of data.

## Drivers left out (no public source reachable; the theory that needs them gets no data)

- **Lobbying spend (Senate LDA)**: lda.senate.gov returned "Site Under Maintenance" (HTTP 503) on 2026-11-30. Retry
  and add `policy-lobbying-<entity>` when it is back.
- **Congressional letters and hearings on China AI chips**: the congress.gov API has no topic search; counting them
  needs a manual capture.
- **China domestic AI-chip output**: no primary public source; estimates are analyst reports only.
- **US federal election timing** is not a data series: the date is fixed by statute (2 U.S.C. §7, the Tuesday after
  the first Monday in November of even years), so the government player computes months to the next election.
- **Census BTOS AI-use rate**: not added; Ramp's adoption series (FRED `RAMPAIALL`) already covers business adoption.
- **Custom-chip partners for Meta and Microsoft**: only press reports name them (no company or filing source), so no
  deal records were added.
