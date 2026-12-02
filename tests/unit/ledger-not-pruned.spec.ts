import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { pruneDirectories } from '@aitp/execution-engine';
import {
  LedgerSource,
  WRITE_LEDGER_SCHEMA_VERSION,
  WriteOutcome,
  appendWriteLedger,
  ledgerDir,
  writeLedgerPath,
  type WriteLedgerEntry,
} from '@aitp/shared';

/**
 * THE PRUNER CANNOT TOUCH THE WRITE LEDGER.
 *
 * `artifacts/ledger/` records every record automation has put into a customer's
 * database. Unlike everything else under `artifacts/`, it cannot be regenerated
 * by running anything again: the record is in somebody else's system, and this
 * file is the only thing that names it.
 *
 * ## Why byte-identity alone would not have been a test
 *
 * The brief asks that "a unit test proves a prune leaves it byte-identical".
 * Byte-identity is satisfied by a prune that did nothing at all — a thrown error
 * before any `readdirSync`, a mistyped root, a policy that doomed no entry — and
 * each of those leaves the file untouched while proving nothing about the guard
 * (§W: a detector needs a case it catches and a case it stays SILENT about, and
 * the silent one is where the assertion lives).
 *
 * So the byte-identity assertions come in pairs:
 *
 * - P1/P3/P4 are the CAUGHT cases: the prune refuses, and the file is identical.
 * - **P2 is the silent case and carries the weight.** A prune of the sibling
 *   `artifacts/runs` must RUN, must actually delete the archives it was pointed
 *   at, and the ledger must still be identical afterwards. Without P2, every
 *   other assertion here is equally satisfied by a pruner that refuses
 *   everything — which CLAUDE.md records as the reversed form of rule 2, a rule
 *   that can be met without knowing anything about its input.
 * - P5 is the second silent case, for the specific over-refusal this guard was
 *   written to avoid.
 *
 * ## Why the fixture places the file with the production helper
 *
 * Every case below creates the ledger through `appendWriteLedger`, at whatever
 * path `writeLedgerPath` chooses — never at a hand-built `artifacts/ledger/…`.
 * That makes these tests the check on the guard's DERIVATION too: the guard
 * computes where to look from `ledgerDir`, so if the two ever disagree the
 * fixture writes the file somewhere the guard is not looking, no refusal
 * happens, and P1 goes red. A hand-built path in the fixture would agree with a
 * drifted guard and the suite would stay green over an unprotected ledger
 * (§AE).
 */

/**
 * TYPED, not cast (§AD): the compiler requires every field, so a field added to
 * `WriteLedgerEntry` cannot be silently absent from the bytes under test.
 */
function entryFixture(): WriteLedgerEntry {
  return {
    schemaVersion: WRITE_LEDGER_SCHEMA_VERSION,
    runId: 'run_fixture_not_pruned',
    at: '2026-12-02T09:00:00.000Z',
    application: 'ecom',
    environment: 'ecom',
    baseUrl: 'https://example.invalid',
    module: 'Unit of Measurement',
    caseId: 'UOM-003',
    entity: 'uom',
    code: 'AUTO-9564bb',
    runTag: '9564bb',
    createdId: null,
    endpoint: '/api/uom',
    status: 200,
    outcome: WriteOutcome.Created,
    verifiedInGrid: true,
    verdict: 'created ; found in grid',
    message: null,
    note: null,
    source: LedgerSource.Run,
  };
}

interface Fixture {
  root: string;
  /** `<root>/artifacts`, the parent a disk-reclaiming prune would reach for. */
  artifacts: string;
  ledgerFile: string;
  /** The ledger's bytes immediately after it was written, before anything prunes. */
  before: Buffer;
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Builds `<tmp>/artifacts/{ledger,runs/{run_a,run_b}}` and returns the ledger's
 * bytes as written.
 *
 * ASSERTS IT HAD INPUT (§T): a ledger of zero bytes would make every
 * byte-identity assertion below true of nothing, and a `before`/`after` pair of
 * two absent files is the same vacuous pass. The size check here is what makes
 * "identical" mean "the record is still there".
 */
function buildFixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), 'aitp-ledger-prune-'));
  const artifacts = path.join(root, 'artifacts');
  mkdirSync(path.join(artifacts, 'runs', 'run_a'), { recursive: true });
  mkdirSync(path.join(artifacts, 'runs', 'run_b'), { recursive: true });

  const { appended, file } = appendWriteLedger(root, 'ecom', [entryFixture()]);
  expect(appended, 'the fixture must have written a ledger line').toBe(1);
  expect(file, 'the fixture must use the production path').toBe(writeLedgerPath(root, 'ecom'));

  const before = readFileSync(file);
  expect(before.byteLength, 'a zero-byte ledger makes byte-identity vacuous').toBeGreaterThan(0);
  return { root, artifacts, ledgerFile: file, before };
}

function expectLedgerUnchanged(fixture: Fixture, because: string): void {
  expect(existsSync(fixture.ledgerFile), `${because}: the ledger file must still exist`).toBe(true);
  const after = readFileSync(fixture.ledgerFile);
  expect(after.byteLength, `${because}: byte length`).toBe(fixture.before.byteLength);
  expect(digest(after), `${because}: sha256`).toBe(digest(fixture.before));
}

test.describe('the write ledger survives pruning', () => {
  const roots: string[] = [];
  const track = (fixture: Fixture): Fixture => {
    roots.push(fixture.root);
    return fixture;
  };
  test.afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  test('P1: pruning the ledger PARENT refuses, and the ledger is byte-identical', () => {
    // wrong: a pruner that merely happens not to be pointed at the ledger returns
    // { pruned: ['ledger'] } here and the file is gone — which is precisely the
    // call somebody adds to reclaim disk under artifacts/.
    const fixture = track(buildFixture());

    expect(() => pruneDirectories(fixture.artifacts, { keep: 0 })).toThrow(/REFUSES/);
    expectLedgerUnchanged(fixture, 'P1');
  });

  test('P2: pruning the SIBLING runs directory still works, and leaves the ledger alone', () => {
    // wrong: under a guard that refused on the bare segment `artifacts`, or on any
    // path with `ledger` anywhere in it, this throws — and because pruneDirectories
    // runs in globalSetup, that would abort EVERY test run rather than one prune.
    // This is also the case that makes P1/P3/P4 mean something: it proves the
    // pruner still deletes when it should, so "byte-identical" is not being
    // satisfied by a pruner that does nothing anywhere.
    const fixture = track(buildFixture());

    const result = pruneDirectories(path.join(fixture.artifacts, 'runs'), { keep: 0 });

    expect(result.pruned.sort(), 'the prune must have actually deleted something').toEqual([
      'run_a',
      'run_b',
    ]);
    expect(existsSync(path.join(fixture.artifacts, 'runs', 'run_a'))).toBe(false);
    expectLedgerUnchanged(fixture, 'P2');
  });

  test('P3: pruning the ledger directory ITSELF refuses', () => {
    // wrong: without the "root is the ledger, or inside it" half, the ledger
    // directory is an ordinary root whose own subdirectories are prunable.
    const fixture = track(buildFixture());

    expect(() => pruneDirectories(ledgerDir(fixture.root), { keep: 0 })).toThrow(/REFUSES/);
    expectLedgerUnchanged(fixture, 'P3');
  });

  test('P4: pruning a directory INSIDE the ledger refuses', () => {
    // wrong: a guard that only looked DOWNWARD from the root finds nothing beneath
    // a directory inside the ledger, so it would let this prune proceed.
    const fixture = track(buildFixture());
    const inside = path.join(ledgerDir(fixture.root), 'per-day');
    mkdirSync(path.join(inside, 'old'), { recursive: true });

    expect(() => pruneDirectories(inside, { keep: 0 })).toThrow(/REFUSES/);
    expect(existsSync(path.join(inside, 'old')), 'nothing under the ledger is prunable').toBe(true);
    expectLedgerUnchanged(fixture, 'P4');
  });

  test('P5: a root with an unrelated `ledger` ancestor prunes normally', () => {
    // wrong: matching the bare segment `ledger` instead of the sequence
    // `artifacts/ledger` refuses here, so a checkout living under any directory
    // somebody called `ledger` could not run the suite at all. The ledger in this
    // fixture is elsewhere and is not at risk.
    const fixture = track(buildFixture());
    const unrelated = path.join(fixture.root, 'ledger', 'runs');
    mkdirSync(path.join(unrelated, 'run_c'), { recursive: true });

    const result = pruneDirectories(unrelated, { keep: 0 });

    expect(result.pruned).toEqual(['run_c']);
    expectLedgerUnchanged(fixture, 'P5');
  });

  test('P6: the refusal names the directory ledgerDir chose', () => {
    // wrong: if the refusal named a hard-coded `artifacts/ledger` while ledgerDir
    // had moved, this passes while the guard protects a directory nothing writes.
    // Asserting the message names the path the production helper CHOSE is what
    // ties the two together.
    const fixture = track(buildFixture());

    let message = '';
    try {
      pruneDirectories(fixture.artifacts, { keep: 0 });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message, 'the prune must have refused at all').toContain('REFUSES');
    expect(message).toContain(ledgerDir(fixture.root));
  });
});
