#!/usr/bin/env tsx
/**
 * EVERY RECORD AUTOMATION HAS EVER CREATED IN AN APPLICATION, as a table.
 *
 * `pnpm ledger --app ecom [--all]`
 *
 * ## Two tables, because the rows call for different people
 *
 * A single list headed "writes" would be useless to everybody who reads it, the
 * same way merging `failed` and `refused` made the triage list useless to all
 * three of its audiences. So:
 *
 * - **RECORDS** — `created`, `unverified` and `provisional`. These may exist in
 *   the application right now. This is the cleanup list, and the only one.
 * - **REFUSED** — the application rejected the create, so nothing was stored.
 *   These are open findings about the application, and putting them in the first
 *   table would hand a cleanup a code for a record that does not exist.
 *
 * ## Why this collapses and the file does not
 *
 * The ledger is append-only: a correction is a new line, never an edit. So one
 * record legitimately has several lines — a `provisional` written when the POST
 * returned, a `created` written once reconciliation found it in the grid, and
 * possibly a later line annotating the same attempt. The file keeping all of them
 * is the point; showing all of them would present three rows for one record and
 * make the table a worse answer than the file.
 *
 * Collapsing is therefore the READER's job, done here, and the line count is
 * printed beside the row count so the collapsing is visible rather than silent.
 *
 * ## The key it collapses on, and why it is not `ledgerKey`
 *
 * `ledgerKey` includes the stored code, and Units of Measure STRIPS THE HYPHENS
 * from a code while every other module keeps them. So that module's provisional
 * line (`AUTO-20261201-de0388`, the code typed) and its confirmed line
 * (`AUTO20261201de0388`, the code stored) have different keys and would show as
 * two records where there is one. The run tag survives both — it is the tail, and
 * it survives truncation too — so a record collapses on `entity:tag`, and only a
 * row with no tag at all (a refusal: nothing was stored) falls back to the key.
 *
 * ## Three states, never two
 *
 * No file, an empty file, and a file that would not parse are three different
 * answers calling for three different next actions, and a `catch` returning an
 * empty list turns the third into a confident "nothing was ever created".
 */
import path from 'node:path';
import { requireApplicationArg } from '@aitp/execution-engine';
import {
  LedgerSource,
  MAY_EXIST_OUTCOMES,
  WriteOutcome,
  collapseForReading,
  findRepoRoot,
  readWriteLedger,
  type WriteLedgerEntry,
} from '@aitp/shared';

const ROOT = findRepoRoot();

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

function table(rows: readonly WriteLedgerEntry[], columns: readonly string[]): string[] {
  const cells = rows.map((entry) => [
    entry.module,
    entry.code ?? '(not known)',
    entry.runTag ?? '—',
    entry.outcome,
    entry.runId,
    entry.source === LedgerSource.Backfilled ? 'backfilled' : 'run',
  ]);
  const widths = columns.map((heading, index) =>
    Math.max(heading.length, ...cells.map((row) => row[index]!.length)),
  );
  const line = (row: readonly string[]): string =>
    row.map((cell, index) => pad(cell, widths[index]!)).join('  ');

  const out = [line(columns), widths.map((width) => '-'.repeat(width)).join('  ')];
  for (const [index, row] of cells.entries()) {
    out.push(line(row));
    const entry = rows[index]!;
    // The message and the note go UNDER the row rather than in a column: they are
    // sentences, and squeezing them into a cell is how a table stops being
    // readable at the exact moment it has something to say.
    if (entry.message !== null) out.push(`    said:  ${entry.message}`);
    if (entry.note !== null) out.push(`    how:   ${entry.note}`);
    if (entry.verdict !== null) out.push(`    checked: ${entry.verdict}`);
  }
  return out;
}

function main(): void {
  const application = requireApplicationArg({
    argv: process.argv,
    usage: 'usage: pnpm ledger --app <application> [--all]',
  });
  const showAll = process.argv.includes('--all');

  const { entries, unreadable, file } = readWriteLedger(ROOT, application);
  const relative = path.relative(ROOT, file);
  const out: string[] = [''];

  if (entries === null) {
    // NOT CONFIGURED / NEVER WRITTEN — distinct from empty, and the next action
    // differs: there is nothing to fix here, no write run has happened yet.
    process.stdout.write(
      `\nNo write ledger for "${application}".\n\n` +
        `  ${relative} does not exist, which means no run has recorded a write attempt\n` +
        '  against this application yet. That is NOT the same as "nothing was created" —\n' +
        '  it is "nothing has been recorded", and for runs before 2026-12-02 the two\n' +
        `  differ. Run \`pnpm ledger:backfill --app ${application}\` if records predate the ledger.\n\n`,
    );
    return;
  }

  if (entries.length === 0 && unreadable === 0) {
    // EMPTY — the file is real and says nothing happened. A different sentence
    // from the one above on purpose.
    process.stdout.write(
      `\nThe write ledger for "${application}" is empty.\n\n` +
        `  ${relative} exists and holds 0 line(s). The corpus is real and nothing is in it:\n` +
        '  no run has created or attempted a record against this application.\n\n',
    );
    return;
  }

  const records = collapseForReading(
    entries.filter((entry) => MAY_EXIST_OUTCOMES.includes(entry.outcome)),
  );
  const refused = collapseForReading(
    entries.filter((entry) => entry.outcome === WriteOutcome.Refused),
  );

  const target = entries.find((entry) => entry.baseUrl !== null);
  out.push(
    `Write ledger — ${application}${target ? ` · ${target.environment ?? '?'} · ${target.baseUrl}` : ''}`,
    `${relative} · ${entries.length} line(s) → ${records.length} record(s) + ${refused.length} refusal(s)` +
      (unreadable > 0 ? ` · ${unreadable} LINE(S) WOULD NOT PARSE` : ''),
    '',
  );

  if (unreadable > 0) {
    // A line that will not parse is a record this table cannot show. Said loudly,
    // because the alternative is a table that looks complete.
    out.push(
      `  !! ${unreadable} line(s) in ${relative} could not be parsed. Each one may name a`,
      '  !! record in the application that is therefore MISSING from the table below.',
      '  !! Open the file and read them by hand; do not treat this table as complete.',
      '',
    );
  }

  out.push(
    `RECORDS THAT MAY EXIST IN ${application.toUpperCase()} (${records.length}) — this is the cleanup list`,
    '',
  );
  out.push(...table(records, ['Module', 'Code as stored', 'Tag', 'Status', 'Run', 'Source']));
  out.push(
    '',
    "  Search each module's grid by the TAG, never by the code: Units of Measure strips",
    '  the hyphens and a maxlength can truncate the prefix, but the tag is always the tail.',
    '',
  );

  if (refused.length > 0) {
    out.push(
      `REFUSED — nothing was stored (${refused.length}). Open findings, not a cleanup list`,
      '',
    );
    out.push(...table(refused, ['Module', 'Code as stored', 'Tag', 'Status', 'Run', 'Source']));
    out.push('');
  }

  const testimony = records.filter((entry) => entry.source === LedgerSource.Backfilled);
  if (testimony.length > 0 && !showAll) {
    out.push(
      `${testimony.length} of these ${records.length} record(s) are BACKFILLED — reconstructed after the`,
      'fact, not recorded by the run that made them. The `how:` line under each says from',
      'what. A row whose source is a hand-written note cannot be checked against anything;',
      'a row rebuilt from a run.json can. They are not equal evidence.',
      '',
    );
  }

  out.push(
    'Nothing here has been deleted. Removing a record from a shared development',
    'environment is a separate, approved step — not something a report does.',
    '',
  );

  process.stdout.write(out.join('\n'));
}

main();
