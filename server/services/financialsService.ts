import SalesforceData from '../models/SalesforceData';
import { normalizeFinancialRows, type FinancialYear } from './financialAnalysis';

export interface CompanyFinancials {
  /** The company name as stored in the database (null when no rows). */
  companyName: string | null;
  /** Every fiscal year on record, oldest first. */
  years: FinancialYear[];
  /** Data-quality notes found while cleaning the rows. */
  issues: string[];
}

/**
 * Loads all fiscal years on record for one company.
 *
 * The brief asks for "last year's" figures, but the table only goes up to
 * FY2023, so a `year = currentYear - 1` filter would return nothing. Loading
 * the whole history gives the latest available year plus the trend leading to it.
 */
export async function getCompanyFinancials(
  companyId: string
): Promise<CompanyFinancials> {
  const rows = await SalesforceData.findAll({
    where: { companyId },
    attributes: ['id', 'companyName', 'year', 'sales', 'profit'],
    order: [
      ['year', 'ASC'],
      ['id', 'ASC'],
    ],
    raw: true,
  });

  const { years, issues } = normalizeFinancialRows(rows);
  return {
    companyName: rows.length > 0 ? rows[rows.length - 1].companyName : null,
    years,
    issues,
  };
}
