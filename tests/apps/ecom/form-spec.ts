import path from 'node:path';
import { findRepoRoot } from '@aitp/shared';

export type { FormSpec, ProbedField } from '@aitp/shared';

/**
 * The five master modules this write batch covers, and nothing else.
 *
 * A LIST, deliberately, rather than every module the manifest knows: a write run
 * against a shared development environment is scoped by something a reviewer can
 * read in one line, not by whatever a loop happens to iterate.
 *
 * ## `caseId` — the QA's own row, so a reader can find it in the sheet
 *
 * Every read-only Ecom case is titled with the id `build:ecom-smoke` read out of
 * the workbook, and the write tests had none: their Case ID column was an em dash
 * on five of six rows of a mail about the one thing in the run that changed a
 * customer's data. These are the sheet's CREATE rows for the same five modules.
 *
 * HAND-WRITTEN, which §AE permits only because of what the worst case is: a wrong
 * id here points a reader at the wrong row of their own sheet, and cannot change a
 * verdict, open a gate or drop a row. The generator cannot supply them today —
 * `build-ecom-smoke.ts` takes ONE row per module (the P0, which is the `-001` list
 * case) and the workbook is not in this repo and may not be, so the `-003` cannot
 * be derived without it in hand.
 *
 * What IS checked here, by `tests/unit/write-case-ids.spec.ts`: that each prefix
 * belongs to the module it is attached to, compared against the sheet-derived
 * `config/apps/ecom/smoke.json`. That catches the mistake worth catching — a
 * module wearing another module's id. The `003` itself came from Hashim and has
 * not been read back off the workbook; to confirm it, re-run the generator with
 * the sheet and look for each module's create row.
 */
export const PROBE_MODULES: ReadonlyArray<{ module: string; entity: string; caseId: string }> = [
  { module: 'Departments', entity: 'Department', caseId: 'DEPT-003' },
  { module: 'Brands', entity: 'Brand', caseId: 'BRAND-003' },
  { module: 'Categories', entity: 'Category', caseId: 'CAT-003' },
  { module: 'Units of Measure', entity: 'UnitOfMeasure', caseId: 'UOM-003' },
  { module: 'Payment Terms', entity: 'PaymentTerms', caseId: 'PTERM-003' },
];

export function formSpecPath(entity: string, application = 'ecom'): string {
  return path.join(findRepoRoot(), 'config', 'apps', application, 'forms', `${entity}.json`);
}
