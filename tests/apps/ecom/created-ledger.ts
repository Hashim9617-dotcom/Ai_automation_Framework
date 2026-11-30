import { CREATED_RECORD_ANNOTATION } from '@aitp/reporting-engine';
import type { TestInfo } from '@playwright/test';
import type { CreatedRecord } from './auto-data';

export { CREATED_RECORD_ANNOTATION };

/**
 * THE LIST OF WHAT THIS RUN PUT INTO SOMEBODY ELSE'S DATABASE.
 *
 * Nothing in this batch deletes anything, which is a decision and not an
 * omission: a cleanup step that runs automatically is a delete loop pointed at a
 * shared system, and the first time it is wrong it is wrong about records that
 * were not ours. So the run records exactly what it created, and removing them
 * is a separate step somebody approves.
 *
 * That makes this ledger the deliverable rather than a log line. It is written
 * as an ANNOTATION so the reporter collects it the way it collects everything
 * else — a file written here would live in whatever directory the test happened
 * to have, and the reporter is the thing that knows where a run's artifacts go.
 */
export function recordCreated(testInfo: TestInfo, record: CreatedRecord): void {
  testInfo.annotations.push({
    type: CREATED_RECORD_ANNOTATION,
    description: JSON.stringify(record),
  });
}

/**
 * Reads them back from a run's annotations.
 *
 * A malformed entry is SKIPPED and counted rather than throwing: this runs while
 * a report is being written, and a ledger that cannot be parsed must not be the
 * reason a run's whole report is lost. The count of unreadable entries is
 * returned so "no records" and "records that could not be read" stay different
 * answers.
 */
export function readCreatedRecords(
  annotations: ReadonlyArray<{ type: string; description?: string }>,
): { records: CreatedRecord[]; unreadable: number } {
  const records: CreatedRecord[] = [];
  let unreadable = 0;
  for (const note of annotations) {
    if (note.type !== CREATED_RECORD_ANNOTATION) continue;
    if (typeof note.description !== 'string') {
      unreadable += 1;
      continue;
    }
    try {
      records.push(JSON.parse(note.description) as CreatedRecord);
    } catch {
      unreadable += 1;
    }
  }
  return { records, unreadable };
}
