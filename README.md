# AI-Demand-Model
Modelling AI Demand from the liquidity providers to the chip makers.

## The data, in plain language

This section is for readers who do not write code.

### What the `data/` folder holds

| Folder | What is in it |
| --- | --- |
| `data/raw/` | Files downloaded as-is: company filings data from the SEC (`raw/sec/`) and market series from FRED, the St. Louis Fed's data service (`raw/fred/`). Never edit these by hand. |
| `data/manual/` | Figures typed in by hand from a named source: `financials.csv` (companies that do not file with the SEC, and NVIDIA's revenue by segment) and `series.csv` (credit-default-swap prices, GPU rental prices, forecasts and company guidance). Each row has its source link and status. |
| `data/deals/deals.json` | The deal database: who pays whom, how much, and on what terms. See [Adding a deal](docs/data/adding-a-deal.md). |
| `data/sources/` | Notes captured while researching, kept as the record of where a figure came from. |
| `data/verification/` | The log of figures checked against original filings, and the result of each check. |
| `data/build/` | The cleaned, checked output the model and the explorer page read. It is produced by the build; never edit it by hand. |

Every number carries the date it became public (`asKnownAt`). The model is tested on past dates using only numbers
that were public on that date, so a figure published later never leaks into an earlier test. When a company later
corrects a figure, both versions are kept, each with its own date.

Some things are kept apart on purpose and must never be added together:

- **Deal values.** A deal can have a hard minimum, a ceiling ("up to"), a conditional amount and an estimate. These
  are different kinds of number. There is no total.
- **Data providers.** Prices from different providers (for example ICE and S&P Global for credit-default swaps, or
  different GPU rental indexes) are separate series, even when they measure the same thing.
- **Overlapping segments.** NVIDIA's "Data Center" revenue already includes its two sub-segments ("Data Center -
  Hyperscale" and "Data Center - AI Clouds, Industrial & Enterprise"). Use either the total or the two parts, never
  both.

Nothing is estimated in the data files. A number we do not have is left out and shows up as a gap in the coverage
report (`data/build/coverage.json`); it is never filled with a zero or a guess.

### Verification statuses

Every figure has one of four statuses, from strongest to weakest:

| Status | Meaning |
| --- | --- |
| `primary-filing` | Taken from a regulatory filing (SEC 10-K, 10-Q, 8-K, S-1, 6-K). |
| `primary-company` | Taken from the company's own release or investor document. |
| `secondary` | Reported by a news article, blog or analyst. |
| `unverified` | Could not be traced to a source we can open, or the sources disagree. |

A figure moves to a stronger status only after someone checks it against the stronger source and records the check
in `data/verification/`. The build counts unverified figures in `data/build/manifest.json`.

### Refreshing the data

From the project folder:

```
npm run data:fetch-sec      # company filings data from the SEC
npm run data:fetch-fred     # market series from FRED
npm run data:build          # check everything, rewrite data/build/ and the model's estimates
npm test
```

Then commit `data/raw/` and `data/build/` together. Manual files (`data/manual/`, `data/deals/`) are edited by hand,
followed by `npm run data:build` and `npm test`. The website build on GitHub re-runs the data build and fails if the
committed `data/build/` is out of date. (In the cloud sandbox the downloads go through its proxy as configured.)

To look at the data, run `npm run dev` and open the address it prints.

## Setting up on your computer

The model runs on your own computer. Two parts work together: the simulation and the page you look at are
TypeScript (run by Node.js); the data preparation and all the statistics — estimates, forecast benchmarks, backtest
scores, calibration — are Python (`python/`). You never edit either; you run the commands below.

Install once:

1. **Node.js 22 or newer** — the "LTS" download from nodejs.org.
2. **Git** — git-scm.com.
3. **uv** (installs the right Python and its packages for you):
   - macOS or Linux: `curl -LsSf https://astral.sh/uv/install.sh | sh`
   - Windows (PowerShell): `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`
4. In the project folder: `npm install`, then `uv sync --project python`.

Everyday use: `npm run dev`, then open the address it prints (usually http://localhost:5173).

Refresh data and recalibrate (each takes a few minutes):

```
npm run data:build        # rebuild data/build/ and the model's estimates
npm run engine:ablate     # calibrate, choose theories, run the backtest gate
npm run engine:baseline   # rerun the backtest and the baseline the page shows
```

If a command says "Python tools need uv", install uv (step 3) and run `uv sync --project python`.
