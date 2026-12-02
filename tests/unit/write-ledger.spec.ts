import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import {
  LedgerSource,
  MAY_EXIST_OUTCOMES,
  RunStatus,
  TestOutcome,
  WRITE_LEDGER_SCHEMA_VERSION,
  WriteOutcome,
  appendWriteLedger,
  collapseForReading,
  displayKey,
  ledgerDir,
  ledgerKey,
  readWriteLedger,
  runTagOf,
  writeAttemptsOf,
  writeLedgerPath,
  type Run,
  type TestResult,
  type WriteLedgerEntry,
} from '@aitp/shared';

/**
 * THE APPEND-ONLY RECORD OF EVERY RECORD AUTOMATION HAS PUT INTO A CUSTOMER'S
 * DATABASE.
 *
 * The properties here are not interchangeable with "the code works". Each one is
 * a specific way this file could lie, and the direction of each lie is what the
 * test is written against:
 *
 * - a refusal carrying a code would hand a cleanup a record that does not exist;
 * - a `created` reported for an unconfirmed 2xx would stop somebody looking;
 * - two records keyed the same would silently become one;
 * - a failed read reported as an empty ledger would say "automation created
 *   nothing" about a system holding nine records.
 *
 * Fixtures are TYPED, never cast (§AD): the compiler is what requires every
 * field the derivation reads, and a cast is how a field nobody thought about
 * becomes a field no test mentions.
 */

function resultOf(overrides: Partial<TestResult> = {}): TestResult {
  return {
    id: 'test-1',
    title:
      'chromium › apps\\ecom\\write.spec.ts › Ecom master create › UOM-003 Units of Measure: create one record with AUTO data',
    file: 'apps/ecom/write.spec.ts',
    project: 'ecom',
    tags: ['@ecom', '@write'],
    outcome: TestOutcome.Passed,
    durationMs: 1200,
    retry: 0,
    steps: [],
    attachments: [],
    annotations: [],
    ...overrides,
  };
}

/**
 * TYPED, NOT CAST (§AD). The first draft ended `} as Run`, which compiles over a
 * missing `request` and would go on compiling over any field added to `Run` that
 * the derivation later starts reading — the field a cast lets you forget is the
 * one no test will ever mention.
 */
function runOf(results: TestResult[]): Run {
  return {
    id: 'run_fixture0000000001',
    status: RunStatus.Passed,
    request: {
      environment: 'ecom',
      browsers: ['chromium'],
      headed: false,
      metadata: {},
    },
    artifacts: {},
    createdAt: '2026-12-01T12:16:00.000Z',
    startedAt: '2026-12-01T12:16:03.651Z',
    finishedAt: '2026-12-01T12:18:23.772Z',
    results,
    target: {
      environment: 'ecom',
      application: 'ecom',
      baseUrl: 'https://synergystore.example.test/',
      isDemoApp: false,
    },
    summary: {
      total: results.length,
      passed: results.length,
      failed: 0,
      skipped: 0,
      flaky: 0,
      durationMs: 1200,
      passRate: 100,
    },
  };
}

function createdAnnotation(record: Record<string, unknown>): { type: string; description: string } {
  return { type: 'created-record', description: JSON.stringify(record) };
}

function entryOf(overrides: Partial<WriteLedgerEntry> = {}): WriteLedgerEntry {
  return {
    schemaVersion: WRITE_LEDGER_SCHEMA_VERSION,
    runId: 'run_fixture0000000001',
    at: '2026-12-01T12:17:00.000Z',
    application: 'ecom',
    environment: 'ecom',
    baseUrl: 'https://synergystore.example.test/',
    module: 'Units of Measure',
    caseId: 'UOM-003',
    entity: 'UnitOfMeasure',
    code: 'AUTO20261201de0388',
    runTag: 'de0388',
    createdId: null,
    endpoint: '/api/UnitOfMeasure',
    status: 200,
    outcome: WriteOutcome.Created,
    verifiedInGrid: true,
    verdict: 'grid 1, ledger 1, expected 1 — matched',
    message: null,
    note: null,
    source: LedgerSource.Run,
    ...overrides,
  };
}

test.describe('the write ledger', () => {
  const roots: string[] = [];
  const freshRoot = (): string => {
    const root = mkdtempSync(path.join(tmpdir(), 'aitp-ledger-'));
    roots.push(root);
    return root;
  };
  test.afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  test('G1: the run tag is the TAIL, for a stripped code as much as a hyphenated one', () => {
    // wrong: a tag read from the front, or from the text between hyphens, gives
    // `202612` for the hyphenated code and nothing at all for the stripped one —
    // and the two forms are the same record. The fixture discriminates because
    // these two codes share their tail and differ everywhere else.
    expect(runTagOf('AUTO-20261201-de0388')).toBe('de0388');
    expect(runTagOf('AUTO20261201de0388')).toBe('de0388');

    // The silent case (§W): anything whose tail is not six hex characters gets
    // null, never a guess. A wrong tag sends somebody searching a customer's grid
    // for a record that is not there, and finding nothing reads as "automation
    // created none".
    expect(runTagOf('AUTO-20261201-REJECT')).toBeNull();
    expect(runTagOf('short')).toBeNull();
    expect(runTagOf(null)).toBeNull();
    expect(runTagOf(undefined)).toBeNull();
  });

  test('G2: a REFUSED attempt carries no code and no tag, though the spec typed one', () => {
    // wrong: carrying the typed code would put a row in the cleanup list naming a
    // record the application rejected — a cleanup would search for it, not find
    // it, and the honest reading of that is "somebody already deleted it". The
    // fixture discriminates because the refusal annotation's message DOES contain
    // a code-shaped string, so a derivation that scraped one would find it.
    const run = runOf([
      resultOf({
        outcome: TestOutcome.Failed,
        annotations: [
          {
            type: 'create-refused',
            description:
              "Units of Measure: 400 — code AUTO20261201de0388 rejected, 'DisplayOrder' must be unique.",
          },
        ],
      }),
    ]);

    const attempts = writeAttemptsOf(run, 'ecom');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.outcome).toBe(WriteOutcome.Refused);
    expect(attempts[0]!.code).toBeNull();
    expect(attempts[0]!.runTag).toBeNull();
    expect(attempts[0]!.message).toContain('DisplayOrder');
    // And it is NOT in the cleanup list, which is the consequence that matters.
    expect(MAY_EXIST_OUTCOMES).not.toContain(attempts[0]!.outcome);
  });

  test('G3: a 2xx nobody confirmed is PROVISIONAL even when the grid flag says otherwise', () => {
    // wrong: checking `verifiedInGrid` first reports this as `created`, and
    // `created` tells a reader the record is accounted for and nobody needs to
    // look. The fixture is the ambiguous one on purpose — BOTH flags set — so a
    // derivation that reads either one alone gives a different answer, which is
    // the whole content of the rule (§AC: ambiguity resolves toward the reading
    // that asks somebody to go and look).
    const run = runOf([
      resultOf({
        annotations: [
          createdAnnotation({
            module: 'Payment Terms',
            entity: 'PaymentTerms',
            code: 'AUTO-20261201-8504cc',
            status: 200,
            verifiedInGrid: true,
            provisional: true,
          }),
        ],
      }),
    ]);

    expect(writeAttemptsOf(run, 'ecom')[0]!.outcome).toBe(WriteOutcome.Provisional);
  });

  test('G4: reconciliation that did NOT find the record gives unverified, not created', () => {
    // wrong: treating a missing grid flag as success reports `created` for a
    // record whose code is not how to find it — the state that produced four
    // unaccounted-for records in Ecom dev. This fixture differs from G3's in one
    // field, so the two together pin all three outcomes rather than one.
    const run = runOf([
      resultOf({
        annotations: [
          createdAnnotation({
            module: 'Units of Measure',
            entity: 'UnitOfMeasure',
            code: 'AUTO20261201de0388',
            status: 200,
            verifiedInGrid: false,
          }),
        ],
      }),
    ]);

    expect(writeAttemptsOf(run, 'ecom')[0]!.outcome).toBe(WriteOutcome.Unverified);
  });

  test('G5: a created-record annotation that will not parse still produces a row', () => {
    // wrong: a `catch` that skipped it would turn a record in a customer's
    // database into silence — and silence is indistinguishable from a read-only
    // run. The row that comes out says `code: null` and `provisional`, which is
    // precisely "something may exist and we cannot name it".
    const run = runOf([
      resultOf({ annotations: [{ type: 'created-record', description: '{not json' }] }),
    ]);

    const attempts = writeAttemptsOf(run, 'ecom');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.outcome).toBe(WriteOutcome.Provisional);
    expect(attempts[0]!.code).toBeNull();
    expect(attempts[0]!.module).toBe('(unreadable)');
    expect(attempts[0]!.message).toContain('could not be parsed');
  });

  test('G6: two records of the same module whose codes did not survive key APART', () => {
    // wrong: without the tag in the key both of these key on `code: ''`, the
    // backfill treats the second as already present and drops it, and a record in
    // a customer's database is silently absent from the file whose only purpose is
    // to name every one of them. The fixture discriminates because the codes are
    // BOTH null — with codes present the tag is redundant and this passes either
    // way.
    const a = entryOf({ code: null, runTag: '9564bb' });
    const b = entryOf({ code: null, runTag: 'd21368' });

    expect(ledgerKey(a)).not.toBe(ledgerKey(b));
    // The silent half: the same attempt keyed twice is the SAME key, which is what
    // makes the backfill re-runnable at all.
    expect(ledgerKey(a)).toBe(ledgerKey(entryOf({ code: null, runTag: '9564bb' })));
  });

  test('G7: a record collapses to ONE row across the hyphen-stripping its module does', () => {
    // wrong: collapsing on ledgerKey shows two records here, because Units of
    // Measure stores `AUTO20261201de0388` for a typed `AUTO-20261201-de0388` and
    // the stored code is in that key. The fixture discriminates because the two
    // codes differ — give both rows the same code and any grouping passes.
    const provisional = entryOf({
      code: 'AUTO-20261201-de0388',
      outcome: WriteOutcome.Provisional,
      verifiedInGrid: null,
      verdict: null,
    });
    const confirmed = entryOf({ code: 'AUTO20261201de0388', outcome: WriteOutcome.Created });

    const collapsed = collapseForReading([provisional, confirmed]);

    expect(collapsed).toHaveLength(1);
    // LATEST wins, and this is the direction that matters: the earlier row says
    // "a 2xx was seen and nobody knows what was stored". Taking the first would
    // report that for a record reconciliation had found, and lose the verdict.
    expect(collapsed[0]!.outcome).toBe(WriteOutcome.Created);
    expect(collapsed[0]!.verdict).toContain('matched');
  });

  test('G8: two refusals with DIFFERENT messages stay two rows; the same message is one', () => {
    // wrong: keying a tagless row on ledgerKey made whether two refusals merged
    // depend on whether each was written with `entity: null` or `entity:
    // 'Department'` — not a fact about the refusal — and one Departments refusal
    // showed as two findings. Merging on module alone is the opposite error and
    // this is the fixture that catches it: two genuinely different things the
    // application said about the same module in the same run.
    const base = {
      code: null,
      runTag: null,
      outcome: WriteOutcome.Refused,
      module: 'Departments',
      verifiedInGrid: false,
      verdict: null,
    } as const;
    const displayOrder = entryOf({ ...base, message: "400 — 'DisplayOrder' must be unique." });
    const serverError = entryOf({ ...base, message: '500 — Internal Server Error' });
    // The same refusal recorded twice, differing only in a field that is not
    // about the refusal — this is the pair that must MERGE.
    const sameAgain = entryOf({
      ...base,
      entity: 'Department',
      message: "400 — 'DisplayOrder' must be unique.",
      note: 'OPEN FINDING, application-side.',
    });

    expect(collapseForReading([displayOrder, serverError])).toHaveLength(2);
    const merged = collapseForReading([displayOrder, sameAgain]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.note).toContain('OPEN FINDING');
    expect(displayKey(displayOrder)).toBe(displayKey(sameAgain));
  });

  test('G9: absent, empty and unparseable are THREE answers, never two', () => {
    // wrong: a `catch` returning `[]` makes "the loader failed" read as
    // "automation never created anything" — a confident negative about a system
    // holding nine records, and the reader has no way to tell. All three states
    // are asserted together because any one alone is satisfied by a loader that
    // always returns the same thing.
    const root = freshRoot();

    // NOT WRITTEN: no file at all.
    expect(readWriteLedger(root, 'ecom').entries).toBeNull();

    // EMPTY: the file is real and holds nothing.
    mkdirSync(ledgerDir(root), { recursive: true });
    writeFileSync(writeLedgerPath(root, 'ecom'), '', 'utf8');
    const empty = readWriteLedger(root, 'ecom');
    expect(empty.entries).toEqual([]);
    expect(empty.unreadable).toBe(0);

    // PARTIALLY UNREADABLE: the good lines come back AND the bad ones are counted,
    // so a caller can say the table is incomplete instead of looking complete.
    writeFileSync(
      writeLedgerPath(root, 'ecom'),
      `${JSON.stringify(entryOf())}\n{ this is not json\n${JSON.stringify(entryOf({ runTag: 'aaaaaa' }))}\n`,
      'utf8',
    );
    const partial = readWriteLedger(root, 'ecom');
    expect(partial.entries).toHaveLength(2);
    expect(partial.unreadable).toBe(1);
  });

  test('G10: appending is additive, and an empty list creates no file', () => {
    // wrong: a writer that truncated — `writeFileSync` instead of
    // `appendFileSync` — passes any single-append test and destroys every earlier
    // line on the second. The second append is the whole test, so the fixture is
    // two calls rather than one.
    const root = freshRoot();

    const nothing = appendWriteLedger(root, 'ecom', []);
    expect(nothing.appended).toBe(0);
    // And it did not create the file: "no write run has recorded anything" must
    // stay distinguishable from "a run recorded nothing" (G9).
    expect(readWriteLedger(root, 'ecom').entries).toBeNull();

    appendWriteLedger(root, 'ecom', [entryOf({ runTag: 'aaaaaa' })]);
    const first = readFileSync(writeLedgerPath(root, 'ecom'));
    appendWriteLedger(root, 'ecom', [entryOf({ runTag: 'bbbbbb' })]);
    const second = readFileSync(writeLedgerPath(root, 'ecom'));

    expect(readWriteLedger(root, 'ecom').entries).toHaveLength(2);
    // The earlier bytes are still there, unchanged, at the start of the file.
    expect(second.subarray(0, first.byteLength).equals(first)).toBe(true);
    expect(second.byteLength).toBeGreaterThan(first.byteLength);
  });

  test('G11: the derivation reads annotations, NOT run.createdRecords', () => {
    // wrong: reading `run.createdRecords` would have backfilled three codes that
    // do not exist in the customer's database — that field in the one surviving
    // run.json had been hand-edited for a mail preview, and junit.xml written
    // hours earlier disagreed with it. The fixture makes the two sources
    // CONTRADICT each other, which is the only way a test can tell which one is
    // being read (§AK).
    const run = runOf([
      resultOf({
        annotations: [
          createdAnnotation({
            module: 'Brands',
            entity: 'Brand',
            code: 'AUTO-20261201-8d7f03',
            status: 200,
            verifiedInGrid: true,
          }),
        ],
      }),
    ]);
    run.createdRecords = [
      {
        module: 'Brands',
        entity: 'Brand',
        code: 'AUTO-20261202-EDITED',
        createdId: null,
        endpoint: null,
        status: 200,
        verifiedInGrid: true,
      },
    ] as Run['createdRecords'];

    const attempts = writeAttemptsOf(run, 'ecom');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.code).toBe('AUTO-20261201-8d7f03');
    expect(attempts[0]!.runTag).toBe('8d7f03');
  });

  test('G12: provenance comes from the CALLER, and a run row says nothing', () => {
    // wrong: defaulting `note` to something derived in here would make a
    // reconstructed row and a recorded one look alike, and a reader deciding
    // whether to delete a record in a customer's database would have no way to
    // tell testimony from evidence. The fixture asserts BOTH directions, because
    // a note that is always set and one that is never set are equally useless.
    const run = runOf([
      resultOf({
        annotations: [
          createdAnnotation({
            module: 'Brands',
            entity: 'Brand',
            code: 'AUTO-20261201-8d7f03',
            status: 200,
            verifiedInGrid: true,
          }),
        ],
      }),
    ]);

    const live = writeAttemptsOf(run, 'ecom')[0]!;
    expect(live.source).toBe(LedgerSource.Run);
    expect(live.note).toBeNull();

    const rebuilt = writeAttemptsOf(run, 'ecom', {
      source: LedgerSource.Backfilled,
      note: 'rebuilt from artifacts/runs/x/reports/run.json',
    })[0]!;
    expect(rebuilt.source).toBe(LedgerSource.Backfilled);
    expect(rebuilt.note).toContain('rebuilt from');
  });

  test('G13: the case id comes from the test title, and is null when there is none', () => {
    // wrong: a derivation that returned the whole title, or the first word, would
    // put a sentence in the Case ID column — and one that always returned null
    // would silently drop the id the QA sheet uses to find the row. Both
    // directions are in this fixture: one titled test and one untitled.
    const titled = runOf([
      resultOf({
        annotations: [
          createdAnnotation({
            module: 'Units of Measure',
            code: 'AUTO20261201de0388',
            status: 200,
          }),
        ],
      }),
    ]);
    expect(writeAttemptsOf(titled, 'ecom')[0]!.caseId).toBe('UOM-003');

    const untitled = runOf([
      resultOf({
        title: 'chromium › apps\\ecom\\write.spec.ts › Ecom master create › creates a record',
        annotations: [
          createdAnnotation({
            module: 'Units of Measure',
            code: 'AUTO20261201de0388',
            status: 200,
          }),
        ],
      }),
    ]);
    expect(writeAttemptsOf(untitled, 'ecom')[0]!.caseId).toBeNull();
  });
});
