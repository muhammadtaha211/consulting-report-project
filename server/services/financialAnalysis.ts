// Pure functions that turn raw `salesforce_data` rows into clean numbers and
// pre-computed metrics. The arithmetic happens here, in code, instead of in the
// LLM: the figures stay exact and the recommendations stay consistent.

/** One fiscal year of a company's financials, with numbers already parsed. */
export interface FinancialYear {
  year: number;
  sales: number;
  profit: number;
}

/**
 * A row as Sequelize returns it. Postgres NUMERIC columns arrive as strings
 * ("1250"), even though the model types them as numbers, so nothing is trusted.
 */
export interface RawFinancialRow {
  year: unknown;
  sales: unknown;
  profit: unknown;
}

export interface NormalizedFinancials {
  years: FinancialYear[];
  /** Data-quality problems found while cleaning, worded for the report. */
  issues: string[];
}

export type Trend = 'rising' | 'falling' | 'flat' | 'mixed' | 'single year';
export type FinancialRating = 'Strong' | 'Improving' | 'Mixed' | 'Weak';

export interface YearMetrics extends FinancialYear {
  /** Profit as a % of sales (null when sales is 0). */
  marginPct: number | null;
  /** Sales change vs. the previous year shown, in % (null for the first year). */
  salesChangePct: number | null;
  /** Absolute profit change vs. the previous year shown (null for the first year). */
  profitChange: number | null;
}

export interface FinancialAnalysis {
  years: YearMetrics[];
  first: YearMetrics;
  latest: YearMetrics;
  salesTrend: Trend;
  profitTrend: Trend;
  /** Sales change from the first to the latest year, in %. */
  totalSalesChangePct: number | null;
  profitableYears: number;
  rating: FinancialRating;
  ratingReason: string;
}

const toNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/**
 * Parses raw rows into numbers, drops unreadable rows, keeps one row per year
 * (the last one given, so pass rows ordered by id) and notes any gaps.
 */
export function normalizeFinancialRows(
  rows: RawFinancialRow[]
): NormalizedFinancials {
  const issues: string[] = [];
  const byYear = new Map<number, FinancialYear>();

  for (const row of rows) {
    const year = toNumber(row.year);
    const sales = toNumber(row.sales);
    const profit = toNumber(row.profit);
    if (
      year === null ||
      !Number.isInteger(year) ||
      sales === null ||
      profit === null
    ) {
      issues.push(
        `A database row with unreadable values was skipped (year: ${String(row.year)}, sales: ${String(row.sales)}, profit: ${String(row.profit)}).`
      );
      continue;
    }
    if (byYear.has(year)) {
      issues.push(
        `FY${year} appears more than once in the database; the latest entry was used.`
      );
    }
    byYear.set(year, { year, sales, profit });
  }

  const years = [...byYear.values()].sort((a, b) => a.year - b.year);
  for (let i = 1; i < years.length; i++) {
    for (let gap = years[i - 1].year + 1; gap < years[i].year; gap++) {
      issues.push(`The database has no figures for FY${gap}.`);
    }
  }

  return { years, issues };
}

export function trendOf(values: number[]): Trend {
  if (values.length < 2) return 'single year';
  const changes = values.slice(1).map((value, i) => value - values[i]);
  if (changes.every((change) => change > 0)) return 'rising';
  if (changes.every((change) => change < 0)) return 'falling';
  if (changes.every((change) => change === 0)) return 'flat';
  return 'mixed';
}

export function describeTrend(trend: Trend): string {
  switch (trend) {
    case 'rising':
      return 'rose every year';
    case 'falling':
      return 'fell every year';
    case 'flat':
      return 'was flat';
    case 'mixed':
      return 'moved up and down';
    case 'single year':
      return 'has only one year of data';
  }
}

const percentChange = (from: number, to: number): number | null =>
  from === 0 ? null : ((to - from) / Math.abs(from)) * 100;

/**
 * Computes per-year metrics, trends and a rule-based rating.
 * Returns null when there are no years to analyse.
 */
export function analyzeFinancials(
  years: FinancialYear[]
): FinancialAnalysis | null {
  if (years.length === 0) return null;

  const metrics: YearMetrics[] = years.map((current, i) => {
    const previous = i > 0 ? years[i - 1] : null;
    return {
      ...current,
      marginPct:
        current.sales === 0 ? null : (current.profit / current.sales) * 100,
      salesChangePct: previous
        ? percentChange(previous.sales, current.sales)
        : null,
      profitChange: previous ? current.profit - previous.profit : null,
    };
  });

  const first = metrics[0];
  const latest = metrics[metrics.length - 1];
  const salesTrend = trendOf(years.map((y) => y.sales));
  const profitTrend = trendOf(years.map((y) => y.profit));
  const { rating, reason } = rateFinancials(years, salesTrend, profitTrend);

  return {
    years: metrics,
    first,
    latest,
    salesTrend,
    profitTrend,
    totalSalesChangePct:
      years.length > 1 ? percentChange(first.sales, latest.sales) : null,
    profitableYears: years.filter((y) => y.profit > 0).length,
    rating,
    ratingReason: reason,
  };
}

/**
 * A deliberately simple, explainable rule set:
 * - Strong:    profitable every year, and neither sales nor profit fell in the latest year.
 * - Improving: had losses, but sales and profit rose every year.
 * - Weak:      sales and profit both fell in the latest year, or profit fell into / deeper into a loss.
 * - Mixed:     anything else (the signals point in different directions).
 */
export function rateFinancials(
  years: FinancialYear[],
  salesTrend: Trend,
  profitTrend: Trend
): { rating: FinancialRating; reason: string } {
  const latest = years[years.length - 1];
  const fy = `FY${latest.year}`;
  if (years.length < 2) {
    return {
      rating: 'Mixed',
      reason: `only ${fy} is available, so there is no trend to assess`,
    };
  }

  const previous = years[years.length - 2];
  const alwaysProfitable = years.every((y) => y.profit > 0);
  const salesFell = latest.sales < previous.sales;
  const profitFell = latest.profit < previous.profit;

  if (alwaysProfitable && !salesFell && !profitFell) {
    return {
      rating: 'Strong',
      reason: `profitable in every year shown, and neither sales nor profit fell in ${fy}`,
    };
  }
  if (
    !alwaysProfitable &&
    salesTrend === 'rising' &&
    profitTrend === 'rising'
  ) {
    return {
      rating: 'Improving',
      reason:
        latest.profit > 0
          ? `sales and profit rose every year, moving from losses to a profit by ${fy}`
          : `sales rose and losses narrowed every year, but it was still loss-making in ${fy}`,
    };
  }
  if (salesFell && profitFell) {
    return {
      rating: 'Weak',
      reason: `both sales and profit fell in ${fy}${latest.profit < 0 ? ', ending in a loss' : ''}`,
    };
  }
  if (latest.profit < 0 && profitFell) {
    return {
      rating: 'Weak',
      reason:
        previous.profit >= 0
          ? `profit swung to a loss in ${fy}`
          : `losses deepened in ${fy}`,
    };
  }

  const profitability =
    latest.profit > 0
      ? 'profitable'
      : latest.profit < 0
        ? 'loss-making'
        : 'at break-even';
  return {
    rating: 'Mixed',
    reason: `the signals conflict: sales ${describeTrend(salesTrend)}, profit ${describeTrend(profitTrend)}, and it was ${profitability} in ${fy}`,
  };
}
