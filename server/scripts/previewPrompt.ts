// Prints the exact request the LLM would receive for a company, built from the
// live DB and news API, without calling the LLM (costs no tokens).
//
// Usage, from the repo root:
//   npm run preview-prompt -w server -- BC_1 detailed
//   npm run preview-prompt -w server -- NR_4 high-level

import sequelize from '../config/database';
import { previewReportRequest } from '../services/reportService';

const [companyId = 'BC_1', reportType = 'detailed'] = process.argv.slice(2);

try {
  const { request } = await previewReportRequest(companyId, reportType);
  console.log('===== SYSTEM INSTRUCTION =====');
  console.log(request.systemInstruction);
  console.log('\n===== USER PROMPT =====');
  console.log(request.prompt);
} finally {
  await sequelize.close();
}
