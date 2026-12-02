#!/usr/bin/env tsx
/**
 * RECONSTRUCTS THE WRITE LEDGER FROM WHAT IS LEFT.
 *
 * `pnpm ledger:backfill --app ecom [--dry-run]`
 *
 * The ledger starts empty because it did not exist while the writes happened.
 * Everything in it for runs before 2026-12-02 therefore has to be rebuilt, and
 * this script is that rebuild — run once in anger, kept because it is the record
 * of WHERE each early row came from and because a reader deserves to re-derive
 * it rather than take the file on trust.
 *
 * ## Two sources, and they are not equal evidence
 *
 * **1. Surviving `run.json` files.** Rebuilt through `writeAttemptsOf`, the same
 * derivation the reporter uses, so a backfilled row and a live one are the same
 * shape by construction rather than by two functions agreeing.
 *
 * Measured 2026-12-02: of the thirteen `run.json` files left on disk, exactly
 * ONE carries any write evidence. Twelve are `bundled-demo` fixture runs. That
 * ratio is the whole argument for this batch.
 *
 * **2. Testimony.** Six of the nine records known to exist in Ecom dev have NO
 * trace in any artifact — checked tag by tag, not assumed. Their runs' `run.json`
 * files were deleted by the next invocation before anybody archived them. The
 * only source is a contemporaneous note written on 2026-12-01, and those rows say
 * so in `note` so that nobody later mistakes them for something that was
 * measured.
 *
 * ## What this script will not do
 *
 * - **It will not read `run.createdRecords`.** That field in the one surviving
 *   file had been hand-edited for a mail preview: its codes say `AUTO-20261202-…`
 *   while `junit.xml`, written hours earlier and never touched, says
 *   `AUTO-20261201-…`. Backfilling from it would have written three codes into
 *   the customer-record ledger that do not exist in the customer's database.
 *   `writeAttemptsOf` reads the per-test annotations, which are the originals.
 *   This is §AK — a reader verified only against your own writer inherits the
 *   writer's assumptions — and the independent artifact is what settled it.
 *
 * - **It will not invent a row to reach an expected count.** The brief says ten
 *   records; the contemporaneous note lists nine and says "nine records now".
 *   Nine are written. The disagreement is reported, not resolved here, because a
 *   fabricated row in this file is the precise harm the file exists to prevent.
 *
 * ## Re-runnable, and that is a requirement rather than a nicety
 *
 * The ledger is append-only: deduplicating by rewriting the file is the one thing
 * it may not do. So the skip happens BEFORE the append, keyed on `ledgerKey`, and
 * a second run appends nothing. Asserted, not assumed — `--dry-run` prints what
 * would be added and a repeat run must print zero.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { requireApplicationArg } from '@aitp/execution-engine';
import {
  LedgerSource,
  WRITE_LEDGER_SCHEMA_VERSION,
  WriteOutcome,
  appendWriteLedger,
  findRepoRoot,
  ledgerKey,
  readWriteLedger,
  rootLogger,
  runTagOf,
  writeAttemptsOf,
  writeLedgerPath,
  type Run,
  type WriteLedgerEntry,
} from '@aitp/shared';

const log = rootLogger.child('ledger-backfill');
const ROOT = findRepoRoot();

/**
 * THE RECORDS NOTHING ON DISK CAN STILL SHOW, as recorded on 2026-12-01.
 *
 * A hand-written list beside a derived set is normally forbidden (§AE) because a
 * missing entry changes a verdict. It is unavoidable here: the derived source was
 * DELETED, which is the finding, and the alternative to testimony is silence
 * about records that exist in somebody else's database.
 *
 * So the rule is honoured the only way left — every row is marked
 * `source: backfilled` and carries a `note` naming its provenance, and the CLI
 * shows that column. A reader can tell testimony from evidence at a glance, and
 * no row here can ever be mistaken for something a run produced.
 *
 * `code: null` where the stored code did not survive. The TAG always did: it is
 * the tail of the code, it survives the hyphen-stripping and truncation that
 * differ per module, and it is what somebody types into the grid to go and look.
 */
interface Testimony {
  module: string;
  entity: string;
  /** The code as stored, when it is still known. Null is honest; a guess is not. */
  code: string | null;
  /**
   * The six hex characters somebody types into the grid. Null only for a row
   * that is a later line ABOUT a refusal, where nothing was stored to find.
   */
  runTag: string | null;
  outcome: WriteOutcome;
  verifiedInGrid: boolean | null;
  at: string;
  note: string;
  /**
   * The run this is about, when it IS known.
   *
   * Omitted for the six records whose run.json was deleted — that is the whole
   * point of them. Supplied for a row that is a later line about an attempt whose
   * run DID survive, because `ledgerKey` includes the run id: a sentinel here
   * would give the row a different key from the attempt it annotates, and the
   * reader would show two refusals where there was one. Found by running the CLI
   * and seeing Departments twice, not by reading the code.
   */
  runId?: string;
}

const RECORDED_2026_12_01 = 'recorded by hand on 2026-12-01; no run.json survived';

const TESTIMONY: readonly Testimony[] = [
  {
    module: 'Payment Terms',
    entity: 'PaymentTerms',
    code: 'AUTO-20261201-55fd51',
    runTag: '55fd51',
    outcome: WriteOutcome.Created,
    verifiedInGrid: true,
    at: '2026-12-01',
    note: `${RECORDED_2026_12_01}. It WAS in that run's own ledger at the time.`,
  },
  {
    module: 'Payment Terms',
    entity: 'PaymentTerms',
    code: 'AUTO-20261201-960e24',
    runTag: '960e24',
    outcome: WriteOutcome.Created,
    verifiedInGrid: true,
    at: '2026-12-01',
    note: `${RECORDED_2026_12_01}. It WAS in that run's own ledger at the time.`,
  },
  {
    module: 'Payment Terms',
    entity: 'PaymentTerms',
    code: null,
    runTag: '93b8e5',
    // UNVERIFIED, not created: it was never in a run ledger, so nothing ever
    // confirmed what was stored. The record is believed to exist and the code is
    // not known, which is what `unverified` means here (§AC — the reading that
    // asks somebody to go and look wins).
    outcome: WriteOutcome.Unverified,
    verifiedInGrid: null,
    at: '2026-12-01',
    note: `${RECORDED_2026_12_01}. NOT in that run's ledger — the ledger sat behind a verification that threw, so the create succeeded unlogged.`,
  },
  {
    module: 'Units of Measure',
    entity: 'UnitOfMeasure',
    code: 'AUTO202612019564bb',
    runTag: '9564bb',
    outcome: WriteOutcome.Unverified,
    verifiedInGrid: null,
    at: '2026-12-01',
    note: `${RECORDED_2026_12_01}. NOT in that run's ledger. The stored code has the hyphens stripped, as this module does.`,
  },
  {
    module: 'Units of Measure',
    entity: 'UnitOfMeasure',
    code: 'AUTO20261201458ca2',
    runTag: '458ca2',
    outcome: WriteOutcome.Unverified,
    verifiedInGrid: null,
    at: '2026-12-01',
    note: `${RECORDED_2026_12_01}. NOT in that run's ledger. The stored code has the hyphens stripped, as this module does.`,
  },
  {
    module: 'Units of Measure',
    entity: 'UnitOfMeasure',
    code: null,
    runTag: 'd21368',
    outcome: WriteOutcome.Unverified,
    verifiedInGrid: null,
    at: '2026-12-01',
    note: `${RECORDED_2026_12_01}. NOT in that run's ledger, and the stored code is not known — search the grid for the tag.`,
  },
];

/**
 * AN OPEN FINDING THE APPLICATION OWNS, recorded as the refusal it is.
 *
 * Step 4 of the brief: Departments is not written to in this batch, and its
 * refusal is to go in the ledger as an open finding. A refused attempt is already
 * a ledger row — status, message, nothing created — so nothing new is needed to
 * express it, which is the argument for having put refusals in the file at all.
 *
 * THE STATUS HERE IS 400, NOT 500. The brief says 500. Every surviving artifact
 * says 400 with the message below: the run's own `create-refused` annotation, and
 * `junit.xml` independently. No 500 appears anywhere under `artifacts/`, searched
 * for directly. The 400 is recorded because that is what the evidence says, the
 * disagreement is recorded in `note` because a reader must not have to take
 * either number on trust, and it is not silently converted in either direction
 * (§AF — a pre-registered expectation does not change because a measurement said
 * something else, and it does not get overwritten by one either).
 *
 * If a later Departments attempt did return 500, its `run.json` is gone — which
 * would be this batch's own premise demonstrating itself.
 *
 * ## Why this does not become a second Departments row
 *
 * The rebuild from `run.json` already produces this refusal: same module, same
 * message, nothing created. So this row carries the SAME `ledgerKey` on purpose —
 * `runTag` and `code` are null exactly as the rebuilt row's are — which makes it
 * a later line about the same attempt rather than a second attempt. That is the
 * append-only mechanism working as designed: a correction is a new line, and the
 * reader shows one Departments row carrying the latest `note`.
 *
 * Giving it a tag to "keep them apart" was the first draft, and it would have
 * put two Departments rows in front of a reader for one refusal.
 */
const DEPARTMENTS_FINDING: Testimony & { status: number; message: string } = {
  module: 'Departments',
  entity: 'Department',
  code: null,
  runTag: null,
  // The same run and the same null tag as the rebuilt refusal, so this is a later
  // LINE ABOUT that attempt rather than a second attempt.
  runId: 'run_e97825bf84e94c74',
  outcome: WriteOutcome.Refused,
  verifiedInGrid: false,
  at: '2026-12-01',
  status: 400,
  message: "400 — Property 'DisplayOrder' value '1' already exists. This field must be unique.",
  note:
    'OPEN FINDING, application-side. Recorded from run_e97825bf84e94c74 and corroborated by ' +
    'junit.xml. The brief describes this as a 500; no 500 appears in any surviving artifact, ' +
    'so the status on record is written here and the disagreement left visible. Our side is ' +
    'fixed: the numeric filler is derived from the run tag now, not a constant 1.',
};

function entryFrom(
  testimony: Testimony,
  application: string,
  extra: { status?: number; message?: string } = {},
): WriteLedgerEntry {
  return {
    schemaVersion: WRITE_LEDGER_SCHEMA_VERSION,
    // The real run where one is known; otherwise a sentinel shaped so it can
    // never be mistaken for a run id. The run a testimony row belonged to is
    // exactly what did not survive, and a plausible-looking identifier here would
    // be the lie the whole file is designed against.
    runId: testimony.runId ?? '(no surviving run.json)',
    at: testimony.at,
    application,
    // The environment and URL these runs went to, from the note that recorded
    // them. Both together, never one alone (SEC-2).
    environment: 'ecom',
    baseUrl: 'https://synergystore.aitalkx.com/',
    module: testimony.module,
    // The case ids came in with MAIL-POLISH, after these runs. Null is the honest
    // answer; a derived-looking id would imply a test that did not exist yet.
    caseId: null,
    entity: testimony.entity,
    code: testimony.code,
    runTag: testimony.runTag,
    createdId: null,
    endpoint: null,
    status: extra.status ?? null,
    outcome: testimony.outcome,
    verifiedInGrid: testimony.verifiedInGrid,
    verdict: null,
    message: extra.message ?? null,
    note: testimony.note,
    source: LedgerSource.Backfilled,
  };
}

/** Every `run.json` under `artifacts/`, depth-bounded so a stray tree cannot run this away. */
function runJsonFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      let isDir: boolean;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) walk(full, depth + 1);
      else if (name === 'run.json') found.push(full);
    }
  };
  walk(path.join(root, 'artifacts'), 0);
  return found.sort();
}

function main(): void {
  const dryRun = process.argv.includes('--dry-run');

  // THE SHARED RESOLVER, not a second copy of the same refusal. The first draft
  // hand-rolled `indexOf('--app')` here, which is the §AE shape with a verdict
  // attached: two implementations of "which application is this" drift, and a
  // drifted refusal reads exactly like a correct one. This one also refuses when
  // an ambient TEST_ENV names a different application, which matters more here
  // than anywhere — the rows below name records in a customer's database.
  const application = requireApplicationArg({
    argv: process.argv,
    usage: 'usage: pnpm ledger:backfill --app <application> [--dry-run]',
  });

  if (application !== 'ecom') {
    // The testimony below is about Ecom dev specifically. Running this for another
    // application would attach those rows to the wrong system, and a row in the
    // wrong application's ledger is worse than a missing one.
    process.stderr.write(
      `refusing: the testimony in this script is about Ecom dev. There is nothing to backfill ` +
        `for "${application}" — its ledger starts at the first run that writes one.\n`,
    );
    process.exit(2);
  }

  const files = runJsonFiles(ROOT);
  // §T — ASSERT THERE WAS A SUBJECT. Zero files is not an empty backfill, it is a
  // broken scan, and the two produce the identical cheerful "0 added".
  if (files.length === 0) {
    process.stderr.write(
      'refusing: found no run.json anywhere under artifacts/. That is a broken scan, not an ' +
        'empty one — a backfill reporting "0 added" from zero inputs is the failure this ' +
        'check exists to tell apart.\n',
    );
    process.exit(3);
  }

  const candidates: WriteLedgerEntry[] = [];
  let scanned = 0;
  let unreadable = 0;
  for (const file of files) {
    let run: Run;
    try {
      run = JSON.parse(readFileSync(file, 'utf8')) as Run;
    } catch (error) {
      // NOT silently skipped: a run.json that will not parse may be the only
      // record of a write, and "could not read" is a different answer from
      // "contained nothing".
      unreadable += 1;
      log.error('A run.json could not be parsed — it may name records nobody else does', {
        file: path.relative(ROOT, file),
        error: (error as Error).message,
      });
      continue;
    }
    scanned += 1;
    if (run.target?.application !== application) continue;
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    candidates.push(
      ...writeAttemptsOf(run, application, {
        source: LedgerSource.Backfilled,
        note: `rebuilt from ${relative} (run ${run.id})`,
      }),
    );
  }

  const fromDisk = candidates.length;
  for (const testimony of TESTIMONY) candidates.push(entryFrom(testimony, application));
  candidates.push(
    entryFrom(DEPARTMENTS_FINDING, application, {
      status: DEPARTMENTS_FINDING.status,
      message: DEPARTMENTS_FINDING.message,
    }),
  );

  // Every testimony tag must agree with its own code where both are present —
  // the one check this hand-written list CAN be held to.
  for (const testimony of TESTIMONY) {
    const derived = runTagOf(testimony.code);
    if (testimony.code !== null && derived !== testimony.runTag) {
      process.stderr.write(
        `refusing: testimony for ${testimony.module} has code ${testimony.code} whose tail is ` +
          `${String(derived)}, not the recorded tag ${testimony.runTag}. One of the two is a ` +
          'typo, and either would send somebody searching for the wrong record.\n',
      );
      process.exit(3);
    }
  }

  /**
   * TWO DIFFERENT DEDUPLICATIONS, because they answer two different questions.
   *
   * **Against the file, by `ledgerKey`** — "has this attempt been recorded at
   * all?" That is what makes a second run append nothing, which is a requirement
   * rather than a nicety: the file is append-only, so the alternative to
   * skipping is rewriting it, and rewriting is the one thing it may not do.
   *
   * **Within this batch, by the EXACT line** — "is this byte-for-byte the same
   * row twice?" It must NOT be by key here, and the first attempt at it was:
   * `writeAttemptsOf` emits a `provisional` row when the POST returns and a
   * `created` row once reconciliation confirms it, and both share a key. Keying
   * the batch dedupe kept whichever came first, so Brands and Payment Terms went
   * in as `provisional` — "a 2xx was seen and nobody knows what was stored, go
   * and look" — for records that had in fact been found in the grid, and the
   * reconciliation verdict was discarded with the row.
   *
   * Units of Measure escaped it only because that module strips the hyphens from
   * a code, so its stored and typed codes differ and the two keys diverged. A bug
   * that spares one of three rows by accident is the kind that reads as working.
   *
   * So both lines are appended, which is what the file would have held had the
   * ledger existed at the time, and COLLAPSING IS THE READER'S JOB — `pnpm
   * ledger` shows one row per record and takes the latest line for it. "A
   * correction is a new line, never an edit" is the rule this file is built on,
   * and a writer that silently drops the correction is not honouring it.
   */
  const existing = readWriteLedger(ROOT, application);

  /**
   * `--rebuild` — THE ONE CASE WHERE THIS FILE MAY BE REPLACED, and the condition
   * that makes it safe is checked rather than remembered.
   *
   * Append-only exists to protect lines recorded AT THE MOMENT OF A WRITE: the
   * reporter saw a POST return and wrote it down, and nothing afterwards gets to
   * decide that did not happen. It does not protect a RECONSTRUCTION, which is
   * derived from sources that are all still there and which this script can
   * produce again deterministically.
   *
   * So the refusal is on the distinction and not on a flag: if even one line has
   * `source: "run"`, this is a real record and the rebuild is refused outright.
   * A correction then has to be a new line, which is the ordinary rule.
   *
   * Needed within an hour of writing the file, which is the honest reason it
   * exists: the first backfill gave the Departments open-finding line a sentinel
   * run id, so it keyed apart from the attempt it annotates and the reader showed
   * two refusals for one. Appending the correction would have left the mis-keyed
   * row visible for good.
   */
  if (process.argv.includes('--rebuild')) {
    const recorded = (existing.entries ?? []).filter(
      (entry) => entry.source !== LedgerSource.Backfilled,
    );
    if (recorded.length > 0) {
      process.stderr.write(
        `refusing --rebuild: ${recorded.length} line(s) in ${path.relative(ROOT, existing.file)} were ` +
          'recorded by a run rather than reconstructed. Those are evidence written at the moment ' +
          'of a write and this file is append-only — correct them with a NEW line, never by ' +
          'replacing the file.\n',
      );
      process.exit(3);
    }
    if (existing.unreadable > 0) {
      // A line that will not parse cannot be shown to be a reconstruction, so the
      // precondition above is unproven and ambiguity resolves toward refusal.
      process.stderr.write(
        `refusing --rebuild: ${existing.unreadable} line(s) would not parse, so this cannot show ` +
          'that every line is a reconstruction. Read them by hand first.\n',
      );
      process.exit(3);
    }
    if (existing.entries !== null) {
      // Through the path HELPER rather than the local `existing.file`, so this
      // deletion is visible to `tests/unit/artifact-deletion-sites.spec.ts` and
      // has to be accounted for there. A local variable name tells that scan
      // nothing, and the one deliberate deletion of the ledger in this repository
      // is exactly the site it should be made to look at.
      rmSync(writeLedgerPath(ROOT, application));
      process.stdout.write(
        `--rebuild: removed ${path.relative(ROOT, existing.file)} ` +
          `(${existing.entries.length} reconstructed line(s), none recorded by a run).\n`,
      );
      existing.entries = [];
    }
  }

  const known = new Set((existing.entries ?? []).map(ledgerKey));
  const seenLines = new Set<string>();
  const toAppend = candidates.filter((entry) => {
    if (known.has(ledgerKey(entry))) return false;
    const line = JSON.stringify(entry);
    if (seenLines.has(line)) return false;
    seenLines.add(line);
    return true;
  });

  process.stdout.write(
    [
      '',
      `run.json files found:   ${files.length} (${scanned} parsed, ${unreadable} unreadable)`,
      `rows rebuilt from disk: ${fromDisk}`,
      `rows from testimony:    ${TESTIMONY.length} + 1 open finding (Departments)`,
      `already in the ledger:  ${existing.entries === null ? 'none — no ledger file yet' : `${existing.entries.length} line(s)`}`,
      `to append:              ${toAppend.length}`,
      '',
    ].join('\n'),
  );

  for (const entry of toAppend) {
    process.stdout.write(
      `  ${entry.outcome.padEnd(12)} ${entry.module.padEnd(18)} ${String(entry.runTag ?? '-').padEnd(8)} ${String(entry.code ?? '(code not known)')}\n`,
    );
  }
  process.stdout.write('\n');

  if (dryRun) {
    process.stdout.write('--dry-run: nothing written.\n');
    return;
  }

  if (toAppend.length === 0) {
    process.stdout.write('Nothing to add — the ledger already holds every row this would write.\n');
    return;
  }

  const { appended, file } = appendWriteLedger(ROOT, application, toAppend);
  // ASSERT THE EFFECT. appendWriteLedger already checks the file grew by exactly
  // the bytes handed to it; this checks the COUNT is the one decided above, and
  // then re-reads the file so the report is about what is on disk rather than
  // about what was intended.
  if (appended !== toAppend.length) {
    throw new Error(`appended ${appended} of an expected ${toAppend.length}`);
  }
  const after = readWriteLedger(ROOT, application);
  if (after.entries === null) {
    throw new Error(`wrote ${appended} line(s) to ${file} and then could not read it back`);
  }
  const missing = toAppend.filter(
    (entry) => !new Set(after.entries!.map(ledgerKey)).has(ledgerKey(entry)),
  );
  if (missing.length > 0) {
    throw new Error(`${missing.length} appended row(s) are not in the file when read back`);
  }

  process.stdout.write(
    `Appended ${appended} line(s) to ${path.relative(ROOT, file)} — ${after.entries.length} total, ` +
      `${after.unreadable} unreadable.\nRun it again: it must add 0.\n`,
  );
}

if (!existsSync(path.join(ROOT, 'package.json'))) {
  throw new Error(`findRepoRoot returned ${ROOT}, which has no package.json`);
}
main();
