// Shared test data: the 30 rows that are actually in the workshop DB
// (identical to db_setup.md), in the raw shape Sequelize returns them,
// with NUMERIC columns as strings.
import type { FinancialYear, RawFinancialRow } from '../services/financialAnalysis';
import type { NewsArticle } from '../services/newsService';

const DB_ROWS: Record<string, Array<[number, number, number]>> = {
  BC_1: [[2021, 1000, 150], [2022, 1150, 170], [2023, 1250, 180]],
  QP_2: [[2021, 920, 60], [2022, 900, 40], [2023, 890, 25]],
  EF_3: [[2021, 1400, 50], [2022, 1520, -30], [2023, 1550, -20]],
  NR_4: [[2021, 500, -100], [2022, 750, -50], [2023, 1200, 20]],
  SSE_5: [[2021, 800, 70], [2022, 810, 75], [2023, 820, 80]],
  BBF_6: [[2021, 1200, 250], [2022, 1100, 150], [2023, 950, -20]],
  ACS_7: [[2021, 300, -50], [2022, 450, -10], [2023, 600, 40]],
  CWAR_8: [[2021, 700, 100], [2022, 650, 20], [2023, 600, -40]],
  HAIL_9: [[2021, 2000, 250], [2022, 2400, 350], [2023, 2800, 500]],
  VRM_10: [[2021, 1000, 100], [2022, 980, 80], [2023, 970, 75]],
};

export const COMPANY_IDS = Object.keys(DB_ROWS);

/** Rows exactly as `findAll({ raw: true })` returns them (strings for NUMERIC). */
export function rawRowsFor(companyId: string): RawFinancialRow[] {
  return DB_ROWS[companyId].map(([year, sales, profit]) => ({
    year,
    sales: String(sales),
    profit: String(profit),
  }));
}

export function yearsFor(companyId: string): FinancialYear[] {
  return DB_ROWS[companyId].map(([year, sales, profit]) => ({
    year,
    sales,
    profit,
  }));
}

export function article(heading: string, content = 'Some content.'): NewsArticle {
  return { heading, content, extraFields: {} };
}
