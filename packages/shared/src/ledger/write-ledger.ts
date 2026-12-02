import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { CreatedRecordEntry, Run, TestResult } from '../types/run';

/**
 * THE APPEND-ONLY RECORD OF EVERYTHING AUTOMATION HAS EVER PUT INTO A CUSTOMER'S
 * DATABASE.
 *
 * ## Why `run.createdRecords` was not enough
 *
 * It lives in `run.json`, and `run.json` does not survive. Measured 2026-12-02,
 * trying to preview the latest real write run:
 *
 * - `tests/support/global-setup.ts` runs `rmSync(artifacts/reports)` at the START
 *   of every invocation, so the current run's `run.json` is deleted by whatever
 *   runs next — including `pnpm test:unit`.
 * - A copy survives in `artifacts/runs/<runId>/` only when
 *   `archiveIfNotClean` fired, which it does only for a run with failures or
 *   flakes. **A write run that worked is never archived at all.**
 * - Those archives are then capped at the newest 10 and aged out at 14 days.
 *
 * So the one artifact naming records that exist in somebody else's system had the
 * shortest life of anything the run produced, and the better the run went the
 * sooner it was gone. Four of the ten AUTO records in Ecom dev were already
 * unaccounted for by the time anybody asked.
 *
 * ## The rules this file exists to hold
 *
 * - **APPEND ONLY.** Nothing here opens the file for writing or truncating, and
 *   no exported function can shorten it. A correction is a NEW line, never an
 *   edit — the file is evidence about a shared system, and a rewritable evidence
 *   file is a file somebody will eventually rewrite.
 * - **OUTSIDE EVERYTHING THAT DELETES.** `artifacts/ledger/` is touched by
 *   neither `rmSync` in global setup nor `pruneDirectories`, and
 *   `LEDGER_DIR_NAME` is exported so the pruner can REFUSE rather than merely
 *   happen to miss it.
 * - **ONE LINE PER ATTEMPT**, including the ones that were refused. A create the
 *   application rejected is a thing that was attempted against a customer's
 *   system, and leaving it out would make the ledger a list of successes.
 */

/**
 * THE ANNOTATION TYPES A WRITE RUN RECORDS, declared ONCE.
 *
 * Here rather than in the reporter because this file, the reporter and the mail
 * all read them, and a spec writes them — four places that must agree on a
 * spelling. `CREATED_RECORD_ANNOTATION` already lived in the reporter, which
 * cannot be imported from `@aitp/shared`, so reading these here would have been
 * a third hand-typed copy of `'created-record'`.
 *
 * A drifted copy does not fail: the reader finds nothing and reports an empty
 * ledger, which for this file means a record in a customer's database that
 * nothing names (§AE).
 */
export const CREATED_RECORD_ANNOTATION = 'created-record';
export const CREATE_REFUSED_ANNOTATION = 'create-refused';
export const RECONCILE_ANNOTATION = 'reconcile';

/** The directory, relative to the repo root. Exported so the pruner can refuse it. */
export const LEDGER_DIR_NAME = 'ledger';

/** `artifacts/ledger` — the one place this data lives. */
export function ledgerDir(root: string): string {
  return path.join(root, 'artifacts', LEDGER_DIR_NAME);
}

/** `artifacts/ledger/<application>-writes.jsonl`. */
export function writeLedgerPath(root: string, application: string): string {
  return path.join(ledgerDir(root), `${application}-writes.jsonl`);
}

/**
 * WHAT HAPPENED TO ONE ATTEMPT, in four states rather than two.
 *
 * Each calls for a different person to do a different thing, which is the whole
 * reason they are not collapsed into created/failed:
 *
 * - `created`     — it is in the application and an exact search found it.
 *                   Cleanup can remove it by code.
 * - `unverified`  — reconciliation ran and the grid search did NOT find it.
 *                   Something is stored; the code is not how to find it.
 * - `provisional` — a 2xx was seen and the test then threw before anything
 *                   confirmed what was stored. Nobody knows. Go and look.
 * - `refused`     — the application rejected it, and `message` says what it
 *                   said. Nothing was created, and the message is the finding.
 */
export const WriteOutcome = {
  Created: 'created',
  Unverified: 'unverified',
  Provisional: 'provisional',
  Refused: 'refused',
} as const;
export type WriteOutcome = (typeof WriteOutcome)[keyof typeof WriteOutcome];

/** Where a line came from, so a reconstructed row is never mistaken for a recorded one. */
export const LedgerSource = {
  /** Written by the reporter at the end of the run that made the attempt. */
  Run: 'run',
  /**
   * Reconstructed afterwards from a surviving `run.json`, or from what a human
   * could still establish. A backfilled row is the best anybody can do now and
   * is NOT evidence of the same quality — `at` may be the run's finish rather
   * than the attempt's, and a field nobody could recover is `null`.
   */
  Backfilled: 'backfilled',
} as const;
export type LedgerSource = (typeof LedgerSource)[keyof typeof LedgerSource];

export const WRITE_LEDGER_SCHEMA_VERSION = 1;

export interface WriteLedgerEntry {
  schemaVersion: number;
  runId: string;
  /** When the attempt happened, as the record itself said; the run's finish when backfilled. */
  at: string;
  application: string;
  /**
   * The environment KEY and the URL it resolved to, together.
   *
   * Both, for the SEC-2 reason the run target exists: a ledger row saying `ecom`
   * cannot be checked against where the run actually went, and this file is the
   * evidence somebody will use to decide whether a record in a production system
   * came from automation. `null` when the run recorded no target.
   */
  environment: string | null;
  baseUrl: string | null;
  module: string;
  /** The QA sheet's own id for the test that made the attempt, when its title carries one. */
  caseId: string | null;
  entity: string | null;
  /** The code as STORED. `typedCode` differs when the application changed it. */
  code: string | null;
  typedCode?: string;
  createdId: string | null;
  endpoint: string | null;
  status: number | null;
  outcome: WriteOutcome;
  verifiedInGrid: boolean | null;
  /** The reconciliation summary for this module, as the spec recorded it. */
  verdict: string | null;
  /** What the application said when it refused. Null for anything but a refusal. */
  message: string | null;
  source: LedgerSource;
}

/**
 * THE IDENTITY OF AN ATTEMPT, for skipping a line that is already there.
 *
 * Needed only by the BACKFILL, which must be re-runnable: running it twice has to
 * add nothing the second time, and the alternative — rewriting the file to
 * deduplicate — is the one thing this file may not do.
 *
 * The run and the code together are the attempt. `outcome` is deliberately NOT in
 * the key: a refusal and a creation of the same code in the same run is the
 * provisional-then-confirmed pair, and counting that twice is what the key exists
 * to prevent.
 */
export function ledgerKey(
  entry: Pick<WriteLedgerEntry, 'runId' | 'entity' | 'code' | 'module'>,
): string {
  return JSON.stringify([entry.runId, entry.entity ?? '', entry.code ?? '', entry.module]);
}

/** `DEPT-003 Departments: …` -> `DEPT-003`. The same shape the mail's Case ID column reads. */
function caseIdFromTitle(title: string): string | null {
  const last = title.lastIndexOf('›');
  const name = (last < 0 ? title : title.slice(last + 1)).trim();
  const match = /^\s*([A-Z][A-Z0-9]*[-_]\d+)\b/.exec(name);
  return match ? match[1]! : null;
}

function outcomeOf(record: CreatedRecordEntry): WriteOutcome {
  // AMBIGUITY RESOLVES TOWARD THE READING THAT ASKS SOMEBODY TO LOOK (§AC).
  // A provisional row nothing superseded is the alarming case, so it is checked
  // first and never reported as a plain creation.
  if (record.provisional === true) return WriteOutcome.Provisional;
  if (record.verifiedInGrid !== true) return WriteOutcome.Unverified;
  return WriteOutcome.Created;
}

function noteOf(result: TestResult, type: string): string | null {
  for (const note of result.annotations ?? []) {
    if (note.type === type && typeof note.description === 'string') return note.description;
  }
  return null;
}

/** `Departments: a ; b` -> `a ; b`. The module prefix is already its own field. */
function withoutModulePrefix(description: string, module: string): string {
  const prefix = `${module}:`;
  return description.startsWith(prefix) ? description.slice(prefix.length).trim() : description;
}

/**
 * EVERY WRITE ATTEMPT IN A RUN, created and refused alike.
 *
 * PURE: it reads the run object and nothing else — no clock, no environment, no
 * disk — so the same run always produces the same lines and a test can hand it
 * one (§AJ).
 *
 * Built per RESULT rather than by flattening every annotation, because the case
 * id lives in the test's title and flattening loses which test an attempt
 * belonged to. That is how `collectCreatedRecords` came to have no case ids to
 * give.
 */
export function writeAttemptsOf(
  run: Run,
  application: string,
  source: LedgerSource = LedgerSource.Run,
): WriteLedgerEntry[] {
  const out: WriteLedgerEntry[] = [];
  const base = {
    schemaVersion: WRITE_LEDGER_SCHEMA_VERSION,
    runId: run.id,
    application,
    environment: run.target?.environment ?? null,
    baseUrl: run.target?.baseUrl ?? null,
    source,
  };
  const fallbackAt = run.finishedAt ?? run.startedAt ?? run.createdAt;

  for (const result of run.results) {
    const caseId = caseIdFromTitle(result.title);
    const reconcile = noteOf(result, RECONCILE_ANNOTATION);
    const refused = noteOf(result, CREATE_REFUSED_ANNOTATION);

    for (const note of result.annotations ?? []) {
      if (note.type !== CREATED_RECORD_ANNOTATION || typeof note.description !== 'string') {
        continue;
      }
      let record: CreatedRecordEntry;
      try {
        record = JSON.parse(note.description) as CreatedRecordEntry;
      } catch {
        // A malformed entry is NOT silently dropped: the attempt happened, and a
        // row saying so with nothing in it is worth more than no row. The code is
        // null, which is exactly what "a record may exist that we cannot name"
        // looks like.
        out.push({
          ...base,
          at: fallbackAt,
          module: '(unreadable)',
          caseId,
          entity: null,
          code: null,
          createdId: null,
          endpoint: null,
          status: null,
          outcome: WriteOutcome.Provisional,
          verifiedInGrid: null,
          verdict: null,
          message: 'the created-record annotation could not be parsed',
        });
        continue;
      }
      out.push({
        ...base,
        at: record.at ?? fallbackAt,
        module: record.module,
        caseId,
        entity: record.entity ?? null,
        code: record.code ?? null,
        ...(record.typedCode === undefined ? {} : { typedCode: record.typedCode }),
        createdId: record.createdId ?? null,
        endpoint: record.endpoint ?? null,
        status: record.status ?? null,
        outcome: outcomeOf(record),
        verifiedInGrid: record.verifiedInGrid ?? null,
        verdict: reconcile === null ? null : withoutModulePrefix(reconcile, record.module),
        message: null,
      });
    }

    if (refused !== null) {
      const [moduleFromNote, ...rest] = refused.split(':');
      const module = (moduleFromNote ?? '').trim();
      out.push({
        ...base,
        at: fallbackAt,
        module: module === '' ? '(unnamed)' : module,
        caseId,
        entity: null,
        // NOT the typed code. A refused create stored nothing, so a `code` here
        // would name a record that does not exist — the one thing a cleanup
        // reading this file must never be handed.
        code: null,
        createdId: null,
        endpoint: null,
        status: null,
        outcome: WriteOutcome.Refused,
        verifiedInGrid: false,
        verdict: reconcile === null ? null : withoutModulePrefix(reconcile, module),
        message: rest.join(':').trim(),
      });
    }
  }

  return out;
}

/**
 * Appends lines, and ASSERTS ITS OWN EFFECT before reporting how many.
 *
 * The file's byte length is read before and after, and a growth that is not
 * exactly the bytes handed to `appendFileSync` throws. CLAUDE.md earned that rule
 * twice on scripts that printed success while doing nothing, and the cost of it
 * here is a lost record in a customer's database — the one thing in this
 * repository that cannot be recovered by running something again.
 *
 * Returns 0 and writes nothing for an empty list, which is the ordinary state of
 * every read-only run.
 */
export function appendWriteLedger(
  root: string,
  application: string,
  entries: readonly WriteLedgerEntry[],
): { appended: number; file: string } {
  const file = writeLedgerPath(root, application);
  if (entries.length === 0) return { appended: 0, file };

  mkdirSync(ledgerDir(root), { recursive: true });
  const payload = `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
  const expected = Buffer.byteLength(payload, 'utf8');
  const before = sizeOf(file);
  appendFileSync(file, payload, 'utf8');
  const after = sizeOf(file);
  if (after - before !== expected) {
    throw new Error(
      `write ledger: appended ${expected} byte(s) to ${file} but it grew by ${after - before} — ` +
        'refusing to report success for a record that may not be on disk',
    );
  }
  return { appended: entries.length, file };
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/**
 * Reads the ledger back, in THREE STATES.
 *
 * - `entries: null` — the file does not exist. No write run has ever been
 *   recorded on this machine, which is not the same as having none to record.
 * - `entries: []`   — the file is there and holds nothing.
 * - rows            — plus `unreadable`, counted rather than dropped, so "no
 *   rows" and "rows that could not be parsed" stay different answers.
 */
export function readWriteLedger(
  root: string,
  application: string,
): { entries: WriteLedgerEntry[] | null; unreadable: number; file: string } {
  const file = writeLedgerPath(root, application);
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return { entries: null, unreadable: 0, file };
  }
  const entries: WriteLedgerEntry[] = [];
  let unreadable = 0;
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    try {
      entries.push(JSON.parse(line) as WriteLedgerEntry);
    } catch {
      unreadable += 1;
    }
  }
  return { entries, unreadable, file };
}
