import path from 'node:path';
import { findRepoRoot } from '@aitp/shared';

export type { FormSpec, ProbedField } from '@aitp/shared';

/**
 * The five master modules this write batch covers, and nothing else.
 *
 * A LIST, deliberately, rather than every module the manifest knows: a write run
 * against a shared development environment is scoped by something a reviewer can
 * read in one line, not by whatever a loop happens to iterate.
 */
export const PROBE_MODULES: ReadonlyArray<{ module: string; entity: string }> = [
  { module: 'Departments', entity: 'Department' },
  { module: 'Brands', entity: 'Brand' },
  { module: 'Categories', entity: 'Category' },
  { module: 'Units of Measure', entity: 'UnitOfMeasure' },
  { module: 'Payment Terms', entity: 'PaymentTerms' },
];

export function formSpecPath(entity: string, application = 'ecom'): string {
  return path.join(findRepoRoot(), 'config', 'apps', application, 'forms', `${entity}.json`);
}
