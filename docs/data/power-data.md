# Power data (Step A): what each file holds and where it comes from

Retrieved 2026-12-01. Design: `docs/superpowers/specs/2026-12-01-power-credit-startups-design.md` §5.1.

## `data/manual/sites.csv` → `data/build/sites.json`

One row per **version** of a data-centre site as known at `as_known_at` (several rows per site over time; the engine
uses the latest known at its as-of date). Columns: `site_id, owner, region, mw, connection (firm | non-firm | onsite),
expected_energised (blank = not stated), energised_mw, as_known_at, source_url, source_title, retrieved, status`.
Owners are entity ids (`config/entities.json`); regions are `config/power-regions.json` ids.

- Campuses from the deal database with a MW/GW figure (sources copied from the deal; the row title says what was
  assumed, e.g. "lower bound used", "dates not stated").
- `coreweave-portfolio`: CoreWeave's total contracted and active power from each quarterly results release (8-K
  ex.99.1, SEC), all sites as one portfolio.
- Most announcements state no energisation date. Blank dates are deliberate: the engine applies the region's
  connection delay from the date the site became known, rather than an invented date.

## `data/manual/power.csv` (series format, built into `data/build/series.json`)

- `power-active-coreweave`, `power-contracted-coreweave` (MW): CoreWeave 10-K FY2025 (2023–2025 year-ends) and
  quarterly results releases (Q3 2025 – Q3 2026). Status `primary-filing`.
- `power-contracted-nebius` (MW): Nebius Q3 2026 shareholder letter (6-K). Nebius does not state active MW.
- `adequacy-margin-<region>-<year>` (percentage points) and `peak-demand-<region>-<year>` (MW): NERC 2025 Long-Term
  Reliability Assessment (January 2026), each area's "Demand, Resources, and Reserve Margins" table — anticipated
  reserve margin minus reference margin level, and net internal demand, for 2026–2035. The forecast year is in the
  series id because the series format forbids a point dated after it was known. Winter-peaking areas
  (WECC-Northwest) use the winter season starting that year. Canadian and Mexican areas are left out.
- `interconnection-duration-us` (quarters): lower bounds of the grid-upgrade timelines in the two arXiv reviews
  (5 years, Chen et al.; 7 years, Mughees et al.), status `secondary`. Used where a region's margin is below
  its reference level (upgrades needed).

## Not available from this environment

- LBNL "Queued Up" (emp.lbl.gov) refuses automated requests (Cloudflare 403), so there is no region-by-region
  interconnection-queue duration. The base delay where no upgrade is needed is calibrated to CoreWeave's
  contracted-to-active ramp (Step A Task 9).
- Region-level data-centre load: the LBNL 2024 US report gives national totals only.
