import {
  CREATE_REFUSED_ANNOTATION,
  TestOutcome,
  emptySummary,
  finalAttemptPerTest,
  formatStatusCounts,
  formatStatusMix,
  hasErrorStatus,
  originLabel,
  summarize,
  tallyIsClean,
  type EndpointRow,
  type Run,
  type RunSummary,
  type TestResult,
  type TrafficTally,
} from '@aitp/shared';
import type { RunComparison } from './history';

/**
 * THE EMAIL BODY: one self-contained static HTML document, for Outlook.
 *
 * ## Why this is not `renderRunSummaryHtml`
 *
 * That renderer is a web page. It uses a `<style>` block, flexbox tiles, CSS custom
 * properties and `prefers-color-scheme` — every one of which Outlook for Windows
 * silently drops, because it renders mail through Word's engine rather than a
 * browser's. The page would arrive as an unstyled stack of text with the summary
 * tiles in a vertical column, and nobody would know why.
 *
 * So this is a second renderer rather than a parameter on the first, and the
 * constraints are listed rather than remembered:
 *
 * - **Inline `style` attributes on every element.** No `<style>` block and no
 *   `class` selectors: Word's engine supports neither reliably, and a class that
 *   does nothing is invisible until the mail is opened.
 * - **Tables for layout.** Not flex, not grid — both are ignored, and an ignored
 *   `display:flex` leaves its children stacked with no indication.
 * - **No JavaScript, no external images, no web fonts, no `background-image`.**
 *   Outlook blocks remote content by default, so an external image is a broken icon
 *   and a background colour carried by an image is simply absent. Every colour here
 *   is a `bgcolor` attribute or an inline `background-color`.
 * - **`px`, never `rem` or `em`** for anything structural.
 * - **Colour is never the only signal.** A status is also a word, because Word's
 *   engine and a high-contrast theme can both drop the colour.
 *
 * ## It reads `run` and nothing else
 *
 * No `process.env`, no filesystem, no clock. Everything it prints is passed in,
 * which is what lets the sentinel test assert that no environment value can reach
 * the body: there is no route from one to the other. `tests/unit/notify-body.spec.ts`
 * asserts that structurally as well as by planting a sentinel, because "it does not
 * read the environment" is a claim about code and the scan is what checks it.
 */

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/**
 * The QA's own test-case id, when the title carries one.
 *
 * Matched as a LEADING token only — `DEPT-001 the department list loads` — and
 * anchored, so a sentence that happens to contain a code later on does not have one
 * extracted from the middle. The pattern is the shape both sheets use: letters, then
 * a hyphen or underscore, then digits.
 *
 * Returns `null` rather than `''` when there is none: an id the sheet never carried
 * and an id that could not be parsed are both "no id", but a column of empty strings
 * looks like data that went missing. The table prints an em dash, which does not.
 */
export function testCaseIdFrom(title: string): string | null {
  const match = /^\s*([A-Z][A-Z0-9]*[-_]\d+)\b/.exec(title);
  return match ? match[1]! : null;
}

/**
 * The module, from Playwright's own describe nesting.
 *
 * Playwright joins describe titles with `›`, so the first segment of a nested title
 * is the module. A title with no `›` has no module — that is a flat test, and `null`
 * says so instead of repeating the test's own name as its module, which would read
 * as information.
 */
/**
 * The annotation a spec uses to name the module a test belongs to.
 *
 * Exported from here and imported by the spec that writes it, for the reason
 * `NETWORK_ATTACHMENT` is: the writer and the reader cannot then disagree about
 * the spelling, and a rename cannot leave the reader silently finding nothing
 * and falling back forever (§AE).
 */
export const MODULE_ANNOTATION = 'module';

/**
 * THE MODULE A TEST BELONGS TO: what the spec SAID, then what the title implies.
 *
 * `moduleFrom` reads the innermost `describe`, which on a suite organised by
 * OPERATION rather than by entity gives the same two or three answers for every
 * test in the run — `Ecom list pages load`, `Ecom create forms open and close`.
 * Correct, and useless as a Modules column: every endpoint in the API table named
 * the same two suites, and "By module" had six rows for twenty-nine modules.
 *
 * A spec generated from a manifest already knows the real answer, so it says so.
 * The title stays as the FALLBACK rather than being replaced, because it is the
 * only thing available for a hand-written spec that annotates nothing — and
 * because a reader can tell `(no module)` from a wrong module, but not from a
 * blank column.
 */
export function moduleOf(result: Pick<TestResult, 'title' | 'annotations'>): string | null {
  const declared = result.annotations?.find(
    (annotation) => annotation.type === MODULE_ANNOTATION,
  )?.description;
  if (typeof declared === 'string' && declared.trim() !== '') return declared.trim();
  return moduleFrom(result.title);
}

export function moduleFrom(title: string): string | null {
  /**
   * THE SUITE, not the project and not the spec file.
   *
   * This took the FIRST `›` segment, which is right for a two-segment title like
   * `Products › DEPT-001 list loads` and wrong for every real run. A `run.json`
   * title from a live run is:
   *
   *     chromium › apps\ecom\smoke.spec.ts › Ecom list pages load @ecom @smoke › APPM-001 …
   *
   * so the first segment is the PLAYWRIGHT PROJECT. Measured 2026-11-24 by reading
   * a preview of a real run: the module table came out with two rows, `chromium`
   * (64 cases) and `live-setup` (2), and the existing per-execution table had been
   * printing `chromium` in its Module column for every live row since it was
   * written. Both were wrong in a way that reads as plausible — a project name looks
   * like a grouping.
   *
   * The segment taken is the LAST ONE BEFORE THE TEST'S OWN NAME, which is the
   * innermost `describe`. Tags are stripped: a suite title carries `@ecom @smoke
   * @readonly` and those are selectors, not part of a name a reader wants.
   *
   * A spec-file segment is skipped by shape — it ends in `.spec.ts` — rather than by
   * position, because the nesting depth differs between a live run, a demo run and a
   * synthetic fixture, and keying on position would make this right for one of them.
   */
  const segments = title
    .split('›')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '');
  if (segments.length < 2) return null;

  // Everything except the test's own name, minus the file.
  const containers = segments
    .slice(0, -1)
    .filter((segment) => !/\.spec\.ts$/i.test(segment) && !/\.ts$/i.test(segment));
  if (containers.length === 0) return null;

  // The INNERMOST container, with tags removed.
  const module = containers[containers.length - 1]!.replace(/\s*@[\w-]+/g, '').trim();
  return module === '' ? null : module;
}

/**
 * The last `›` segment of a title — the test's own name, before the id is stripped.
 *
 * Exists because the id and the name are extracted from the SAME segment, and the
 * first draft composed them the wrong way round: it asked `testCaseIdFrom` for an id
 * in `testNameFrom`'s output, which has already had the id removed. Every case id
 * came back `null` and the column rendered an em dash for a sheet full of them —
 * caught by the test, not by reading it, because both functions were individually
 * correct.
 */
function lastSegment(title: string): string {
  const index = title.lastIndexOf('›');
  return (index < 0 ? title : title.slice(index + 1)).trim();
}

/** The QA's own id for this test, wherever the describe nesting put it. */
export function caseIdOf(title: string): string | null {
  return testCaseIdFrom(lastSegment(title)) ?? testCaseIdFrom(title);
}

/** The part of the title that is the test's own name, without module or case id. */
export function testNameFrom(title: string): string {
  const name = lastSegment(title);
  // The case id is shown in its own column, so it is not repeated in the name.
  const caseId = testCaseIdFrom(name);
  return caseId ? name.slice(caseId.length).trim() : name;
}

/** The first line of an error message — what a reader scans for. */
export function errorHeadline(message: string | undefined): string | null {
  if (!message) return null;
  const line = message
    .split('\n')
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate !== '');
  if (!line) return null;
  return line.length > 300 ? `${line.slice(0, 297)}…` : line;
}

interface StatusStyle {
  label: string;
  colour: string;
  background: string;
}

/** Colour AND a word, because colour alone does not survive every mail client. */
function statusStyle(outcome: TestOutcome): StatusStyle {
  switch (outcome) {
    case TestOutcome.Passed:
      return { label: 'Passed', colour: '#0b6b45', background: '#e7f5ee' };
    case TestOutcome.Skipped:
      return { label: 'Skipped', colour: '#4b5563', background: '#f1f2f4' };
    case TestOutcome.Flaky:
      return { label: 'Flaky', colour: '#8a4b08', background: '#fdf3e7' };
    case TestOutcome.TimedOut:
      return { label: 'Timed out', colour: '#a21b1b', background: '#fdecec' };
    default:
      return { label: 'Failed', colour: '#a21b1b', background: '#fdecec' };
  }
}

const FONT = 'font-family:Segoe UI,Arial,Helvetica,sans-serif';
const CELL = `${FONT};font-size:13px;color:#1f2328;padding:7px 10px;border-bottom:1px solid #e3e5e8;vertical-align:top`;
const HEAD = `${FONT};font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:#5b6370;padding:7px 10px;border-bottom:2px solid #d4d7db;text-align:left`;

/** How many failures the mail lists before it says "+N more". */
export const MAX_LISTED_FAILURES = 10;

/**
 * How many endpoints the "API calls" section shows before it points at the CSV.
 *
 * Fifteen is enough for every failing endpoint plus the busiest handful, and short
 * enough that the section stays a summary. `api-calls.csv` in the bundle has every
 * row, which is what makes a cap honest rather than a loss.
 */
export const MAX_LISTED_ENDPOINTS = 15;

/** The bundle file the API-calls section points a reader at. */
export const API_CALLS_FILE = 'api-calls.csv';

/** How many module names one endpoint row prints before it says "+N". */
const MAX_MODULES_IN_ROW = 4;

/** `Products, Tax +3` — bounded, with the true count never lost. */
function modulesCell(row: EndpointRow): string {
  const shown = row.modules.slice(0, MAX_MODULES_IN_ROW).join(', ');
  const hidden = row.moduleCount - Math.min(row.modules.length, MAX_MODULES_IN_ROW);
  return hidden > 0 ? `${shown} +${hidden}` : shown;
}

/** What started the run. Resolved by the caller from its own argv/environment (§AJ). */
export type RunTrigger = 'manual' | 'jenkins';

/**
 * The HOST of a URL, never the path or the query.
 *
 * The mail names the environment it ran against so a reader can tell dev from UAT,
 * and a host does that. A full URL would carry a path, and a path on this
 * application is `/admin/domains/<Entity>` — schema, harmless — but a run-sheet URL
 * can carry a query, and a query can carry a record id. The host is the part that
 * answers the question being asked.
 */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    // NOT the raw string as a fallback: a value that failed to parse as a URL is
    // exactly the one that might not be a URL at all.
    return '(unparseable)';
  }
}

/**
 * A run's results split into the ones a reader is shown and the ones that only
 * prove the run was allowed to start.
 */
export interface SetupSplit {
  /** Every attempt the reader-facing sections count and list. */
  reader: TestResult[];
  /** The infrastructure attempts, whether or not they were excluded from `reader`. */
  setup: TestResult[];
  /**
   * Whether `setup` was actually taken out of `reader`.
   *
   * `false` means it was NOT, and the reason is the only one there is: an
   * infrastructure check did not pass.
   */
  excluded: boolean;
}

/**
 * HIDE THE SCAFFOLDING — unless the scaffolding is what broke.
 *
 * `live-setup` signs in, proves the kit is unmodified and proves the environment
 * was named on purpose. In `run.json` those two tests are evidence and they stay
 * there; in a mail they were two of six "By module" rows for a four-case suite,
 * filed under the name of a Playwright project, and they pushed the counts a
 * manager reads to 6 tests for 4 cases.
 *
 * ## Why a failing setup is NOT hidden
 *
 * An exclusion that can remove a failing row is a filter that can change a
 * verdict, and §AC says ambiguity resolves toward refusal. So the split REFUSES
 * when any infrastructure attempt did not end `passed`: everything is counted,
 * the module table shows `live-setup`, and `setupSentence` says which check
 * failed. The quiet case is the only case that gets the quiet treatment.
 *
 * A retried infrastructure check that eventually passed is a pass, by the same
 * `finalAttemptPerTest` rule the counts use — otherwise a flake in the sign-in
 * would un-hide the scaffolding for a run that was fine.
 *
 * With `run.setupProjects` absent — a record written before the reporter derived
 * it — nothing is infrastructure and nothing is excluded. Absent is not `[]` and
 * neither is a licence to guess from a project name.
 */
export function splitSetupResults(run: Run): SetupSplit {
  const projects = new Set(run.setupProjects ?? []);
  if (projects.size === 0) return { reader: run.results, setup: [], excluded: false };

  const setup = run.results.filter((result) => projects.has(result.project));
  const allPassed = finalAttemptPerTest(setup).every(
    (result) => result.outcome === TestOutcome.Passed,
  );
  if (setup.length === 0 || !allPassed) {
    return { reader: run.results, setup, excluded: false };
  }
  return {
    reader: run.results.filter((result) => !projects.has(result.project)),
    setup,
    excluded: true,
  };
}

/**
 * The one line that says what was left out, so the exclusion is visible.
 *
 * `null` when there is nothing to say — no infrastructure results at all, which is
 * every demo and unit run. Not "0 infrastructure checks": a run with no setup
 * project and a run whose setup project was not recorded are both silent here, and
 * neither is a statement about this run's scaffolding.
 *
 * Same shape as the static-assets line: the counts above exclude something, so the
 * mail says so in the place a reader would otherwise have to guess.
 */
export function setupSentence(split: SetupSplit): string | null {
  const final = finalAttemptPerTest(split.setup);
  if (final.length === 0) return null;
  const projects = [...new Set(final.map((result) => result.project))].sort().join(', ');
  if (split.excluded) {
    return (
      `Setup: ${final.length} infrastructure check(s) passed (${projects}) — ` +
      `recorded in run.json, not counted above.`
    );
  }
  const broken = final.filter((result) => result.outcome !== TestOutcome.Passed);
  return (
    `Setup: ${broken.length} of ${final.length} infrastructure check(s) did NOT pass ` +
    `(${projects}), so they are counted and listed below like any other test: ` +
    `${broken.map((result) => testNameFrom(result.title)).join('; ')}`
  );
}

/**
 * THE COUNTS A READER IS SHOWN — `run.summary` minus the scaffolding.
 *
 * One function so that the tiles, the plain-text summary line and the SUBJECT all
 * say the same thing. Two of those were separately derived once; a subject reading
 * `6/6 passed` over a body headed `Tests 4` is the kind of disagreement nobody
 * reports as a bug because each half looks right on its own.
 *
 * `durationMs` is taken from the RECORDED summary and never recomputed: the
 * reporter overwrites it with the invocation's wall clock, and excluding a test
 * from a count does not give its time back.
 *
 * When nothing is excluded this returns `run.summary` unchanged, so every record
 * written before `setupProjects` existed renders exactly the numbers it always did.
 */
export function readerFacingSummary(run: Run): RunSummary {
  const recorded = run.summary ?? emptySummary();
  const split = splitSetupResults(run);
  if (!split.excluded) return recorded;
  const counted = summarize(finalAttemptPerTest(split.reader));
  return { ...counted, durationMs: recorded.durationMs };
}

/** One module's roll-up, for section (c). */
export interface ModuleRow {
  module: string;
  cases: number;
  passed: number;
  failed: number;
  flaky: number;
  durationMs: number;
}

/**
 * Per-module totals, DISTINCT TESTS not attempts, worst first.
 *
 * Distinct tests because the numbers have to add up to the summary a reader just
 * saw two inches higher: one row per attempt would make a retried test count twice
 * and the module table's total would exceed the run's. The final attempt decides a
 * test's outcome, which is the same rule `finalAttemptPerTest` applies to the
 * archive, and duration is SUMMED across attempts because that is the time the run
 * actually spent.
 *
 * A test whose title carries no module goes under `(no module)` rather than being
 * dropped — a table whose rows do not sum to the total is worse than one with an
 * untidy row in it.
 *
 * INFRASTRUCTURE is the one exception, and it is not a dropped row: it is excluded
 * from here and from the counts TOGETHER, by one `splitSetupResults` call, so the
 * two cannot disagree about which tests they are about. When the split refuses —
 * a setup check that did not pass — `live-setup` appears here like any other
 * module, which is the whole reason the refusal exists.
 */
export function moduleRows(run: Run): ModuleRow[] {
  const byTest = new Map<string, { outcome: string; module: string; durationMs: number }>();
  for (const result of splitSetupResults(run).reader) {
    const existing = byTest.get(result.id);
    byTest.set(result.id, {
      // The LAST attempt seen decides, because `run.results` is in attempt order.
      outcome: result.outcome,
      module: moduleOf(result) ?? '(no module)',
      durationMs: (existing?.durationMs ?? 0) + result.durationMs,
    });
  }

  const rows = new Map<string, ModuleRow>();
  for (const test of byTest.values()) {
    const row =
      rows.get(test.module) ??
      ({
        module: test.module,
        cases: 0,
        passed: 0,
        failed: 0,
        flaky: 0,
        durationMs: 0,
      } as ModuleRow);
    row.cases += 1;
    row.durationMs += test.durationMs;
    if (test.outcome === TestOutcome.Passed) row.passed += 1;
    else if (test.outcome === TestOutcome.Failed) row.failed += 1;
    else if (test.outcome === TestOutcome.Flaky) row.flaky += 1;
    rows.set(test.module, row);
  }

  return [...rows.values()].sort(
    (a, b) => b.failed - a.failed || b.flaky - a.flaky || a.module.localeCompare(b.module),
  );
}

/** A failed or flaky test, with the error from the attempt that actually failed. */
export interface FailureRow {
  result: TestResult;
  /** `true` when a later attempt passed — the test is unreliable, not broken. */
  recovered: boolean;
  /** From the FAILING attempt, which is not always the one that decided the outcome. */
  error: TestResult['error'];
}

/**
 * Distinct tests that failed or flaked, worst first, each with its real error.
 *
 * ## The error comes from the attempt that FAILED
 *
 * Found by reading a preview rather than by reasoning: a flaky test was listed under
 * "Failures" showing `(no error message recorded)`, because the outcome is decided by
 * the LAST attempt and the last attempt passed. The one piece of information a reader
 * opens this section for lived on an earlier row of `run.results` and was being
 * thrown away.
 *
 * So the error is taken from the first attempt that has one, and a test that later
 * passed is marked `recovered` — "it failed and then worked" is a different thing to
 * act on from "it failed", and a section that calls both FAILURES with no
 * distinction invites somebody to chase a problem that is already intermittent.
 *
 * A test that ended PASSED with no retry is not here at all; `flaky` is how
 * Playwright reports a retried failure, so keying on that avoids double-listing.
 */
export function failureRows(run: Run): FailureRow[] {
  const byTest = new Map<string, FailureRow>();
  for (const result of run.results) {
    const existing = byTest.get(result.id);
    const failedNow = result.outcome === TestOutcome.Failed || result.outcome === TestOutcome.Flaky;

    if (!failedNow && result.outcome === TestOutcome.Passed && !existing) continue;
    if (!failedNow && !existing) continue;

    byTest.set(result.id, {
      result: failedNow ? result : (existing?.result ?? result),
      recovered: result.outcome === TestOutcome.Flaky || result.outcome === TestOutcome.Passed,
      // The FIRST error seen wins: later attempts of a flaky test have none.
      error: existing?.error ?? result.error,
    });
  }

  return [...byTest.values()].sort(
    (a, b) =>
      Number(a.recovered) - Number(b.recovered) || a.result.title.localeCompare(b.result.title),
  );
}

/** How many times this run had to sign in again mid-test. */
export function reLoginCount(run: Run): number {
  return run.results.reduce(
    (total, result) =>
      total + (result.annotations ?? []).filter((note) => note.type === 're-login').length,
    0,
  );
}

/**
 * KNOWN FINDINGS THIS RUN MET, by id, totalled across every test.
 *
 * A known finding is an application defect somebody has already decided not to
 * fail a run over. The decision is only defensible while the defect stays
 * VISIBLE, so it is counted here and printed in the mail — an allowlist is the
 * same mechanism with this function missing.
 *
 * Read from annotations rather than from a field, for the reason the drift
 * counts are not: the annotation is written per test by the suite that met the
 * finding, and a run-level field would be a second place the same fact lives.
 */
export function knownFindingCounts(run: Run): Array<{ id: string; count: number }> {
  const counts = new Map<string, number>();
  for (const result of run.results) {
    for (const note of result.annotations ?? []) {
      if (note.type !== 'known-finding' || typeof note.description !== 'string') continue;
      // `ECOM-F001×51, ECOM-F002×2` — the shape the suite writes.
      for (const piece of note.description.split(',')) {
        const [id, raw] = piece.trim().split('×');
        const n = Number(raw);
        if (!id || !Number.isFinite(n)) continue;
        counts.set(id, (counts.get(id) ?? 0) + n);
      }
    }
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

/**
 * WHAT THE GUARDS ACTUALLY COVERED, as the suite recorded it.
 *
 * "Write attempts to the application: 0" means two very different things
 * depending on whether the application declared its API origins, and nothing in
 * the mail used to say which. On Ecom the difference is 1,046 requests: the same
 * zero, over the application's real backend or over nothing but its page host.
 *
 * Same rule as a run stating its own target: a safety number printed without the
 * scope it was measured under is a number somebody will quote.
 */
export function guardScopeOf(run: Run): string | null {
  for (const result of run.results) {
    for (const note of result.annotations ?? []) {
      if (note.type === 'network-guard' && typeof note.description === 'string') {
        return note.description;
      }
    }
  }
  return null;
}

/** A create the application REFUSED, as the suite annotated it. */
export interface RefusedCreate {
  module: string;
  said: string;
}

/**
 * CREATES THE APPLICATION REFUSED, read from annotations.
 *
 * A write run's failures are not interchangeable with a read-only run's: "the
 * create was refused and here is what the server said" is a sentence somebody
 * can act on, and it is the difference between a QA chasing the suite and a QA
 * chasing the application. Found by reading the annotation the write spec
 * writes, for the same reason the known findings are: the spec that met the
 * refusal is the only thing that knows what it was told.
 */
export function refusedCreates(run: Run): RefusedCreate[] {
  const out: RefusedCreate[] = [];
  for (const result of run.results) {
    for (const note of result.annotations ?? []) {
      if (note.type !== CREATE_REFUSED_ANNOTATION || typeof note.description !== 'string') continue;
      const [module, ...rest] = note.description.split(':');
      out.push({ module: (module ?? '').trim(), said: rest.join(':').trim() });
    }
  }
  return out;
}

/**
 * THE ONE NUMBER A WRITE RUN IS JUDGED ON.
 *
 * Every created record must be in the ledger and there must be no duplicates.
 * A run that created three records and logged three is fine; one that created
 * three and logged two has left a record in a customer's database that no
 * artifact mentions, which has happened twice and both times was invisible in
 * the report.
 *
 * Counted from the records themselves rather than from a reconciler verdict
 * carried through three layers: a provisional entry that SURVIVED is exactly a
 * record whose confirmation never happened, and two rows for one code is a
 * duplicate. Both are facts about the ledger the mail already has.
 */
export function unaccountedRecords(run: Run): number {
  const records = run.createdRecords ?? [];
  const seen = new Map<string, number>();
  for (const record of records) {
    const key = `${record.entity}|${record.code}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicates = [...seen.values()].filter((count) => count > 1).length;
  const unconfirmed = records.filter(
    (record) => record.provisional === true || record.verifiedInGrid !== true,
  ).length;
  return duplicates + unconfirmed;
}

export interface ReportEmailInput {
  run: Run;
  /** The application slug. Passed in from the resolved target, never inferred here. */
  application: string;
  environment: string;
  /** The resolved URL this run actually ran against. */
  baseUrl: string;
  /** Who the mail says it is from. */
  ranBy: string;
  /**
   * What started this run, resolved by the caller.
   *
   * Not read here, and not guessed: a body that inspected `process.env.JENKINS_URL`
   * would be reading the environment in the one renderer whose whole guarantee is
   * that it cannot (B10 asserts that as a source scan).
   */
  trigger?: RunTrigger | undefined;
  /**
   * Whether failure screenshots are in this run's bundle.
   *
   * The mail SAYS when they are not, rather than quietly shipping without them: a
   * reader who expects a picture and finds none should learn that it is policy for
   * this application and not a fault in the run.
   */
  includeScreenshots?: boolean | undefined;
  /** `null` when this is the first recorded run for the application. */
  comparison: RunComparison | null;
  /** Named so the body can say what is attached — or that nothing is. */
  reportZipName?: string | undefined;
  reportZipTooLarge?: boolean | undefined;
}

/**
 * The verdict, in three states rather than two.
 *
 * `PASSED WITH FLAKY` exists because the two it sits between are both wrong for a
 * run that ended green after a retry. `PASSED` hides that something is unreliable,
 * and the flake is the thing most worth acting on while it is still cheap; `FAILED`
 * says the application is broken when the suite decided it is not, which trains
 * somebody to ignore a red subject line.
 */
export function verdictOf(run: Run): string {
  const failed = run.summary?.failed ?? 0;
  if (failed > 0) return 'FAILED';
  const flaky = run.summary?.flaky ?? 0;
  if (run.status === 'passed') return flaky > 0 ? 'PASSED WITH FLAKY' : 'PASSED';
  return run.status.toUpperCase();
}

/**
 * The start time in BOTH the reader's local zone and UTC.
 *
 * `run.startedAt` is an ISO instant, which is unambiguous and which nobody reads as
 * a time of day. A Dubai reader seeing `09:02Z` has to do arithmetic to know whether
 * that was before or after they went home, and a reader in another zone does
 * different arithmetic — so both are printed and each is labelled.
 *
 * The LOCAL zone is the one this process is in, which is the machine that ran the
 * tests rather than the machine that opens the mail. That is the honest reading and
 * it is labelled as such: a mail cannot know where it will be read.
 *
 * No clock is consulted — only the instant already recorded on the run (B10).
 */
export function startedLine(run: Run): string {
  const iso = run.startedAt ?? run.createdAt;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return `${iso} (unparseable)`;
  const local = at.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const offsetMinutes = -at.getTimezoneOffset();
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const offset = `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return `${local} (${offset}, where the run happened) · ${at.toISOString()}`;
}

/**
 * WHAT TO CALL THE APPLICATION AND THE ENVIRONMENT IN THIS MAIL.
 *
 * From `run.target`, which resolved them beside the URL, with the key as the
 * fallback. The key is terse and never wrong, which is the only reason these may
 * fall back at all — `originLabel` and the subject still use the slug, because
 * one of them is a sentence about whose service answered and the other is a
 * contract with a Power Automate flow.
 *
 * The ENVIRONMENT is now said ONCE. It was in the title line ("ecom · ecom"), in
 * this row, and in the subject — three times, and the title line's copy was the
 * slug, which on this application is the same word as the application's. A
 * reader cannot learn anything from a word repeated; they can from "dev ·
 * synergystore.aitalkx.com", which is the label and the host that proves it.
 */
function applicationLabel(input: ReportEmailInput): string {
  return input.run.target?.applicationName ?? input.application;
}

function environmentLabel(input: ReportEmailInput): string {
  return input.run.target?.environmentLabel ?? input.environment;
}

function headerRow(label: string, value: string): string {
  return `<tr>
    <td style="${FONT};font-size:12px;color:#5b6370;padding:3px 14px 3px 0;white-space:nowrap">${escapeHtml(label)}</td>
    <td style="${FONT};font-size:13px;color:#1f2328;padding:3px 0">${value}</td>
  </tr>`;
}

function countTile(label: string, value: number | string, colour: string): string {
  return `<td bgcolor="#ffffff" style="border:1px solid #e3e5e8;padding:10px 16px" align="center">
    <div style="${FONT};font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:#5b6370">${escapeHtml(label)}</div>
    <div style="${FONT};font-size:22px;font-weight:700;color:${colour};padding-top:2px">${escapeHtml(String(value))}</div>
  </td>`;
}

function comparisonList(title: string, tests: RunComparison['fixed'], colour: string): string {
  if (tests.length === 0) return '';
  const items = tests
    .map(
      (test) =>
        `<li style="${FONT};font-size:13px;color:#1f2328;padding-bottom:3px">${escapeHtml(test.title)}</li>`,
    )
    .join('');
  return `<tr><td style="padding:8px 0 0">
    <div style="${FONT};font-size:13px;font-weight:700;color:${colour};padding-bottom:4px">${escapeHtml(title)} (${tests.length})</div>
    <ul style="margin:0 0 6px;padding-left:20px">${items}</ul>
  </td></tr>`;
}

/**
 * WHAT THE API TABLE LEFT OUT, in one line per class.
 *
 * The table is API traffic only, so the requests it excludes have to be
 * accounted for somewhere or the exclusion is indistinguishable from a gap: a
 * reader who knows the suite loaded nine pages and sees three rows should be
 * able to tell that the bundles were counted and not lost.
 *
 * One line each, and the failing ones in full. "All 2xx/304" is the entire claim
 * a count makes, so when it is false the line says which — a 404 on a font or a
 * 500 on a page load is a real finding, and the old table buried it among a
 * hundred healthy bundles.
 *
 * ABSENT (an archived run from before the split) renders NOTHING rather than
 * zeroes: a run that could not say how much it excluded must not be made to say
 * none.
 */
function excludedTrafficSentences(
  excluded: { assets: TrafficTally; other: TrafficTally } | undefined,
): string[] {
  if (!excluded) return [];
  const lines: string[] = [];
  for (const [label, tally] of [
    ['Static assets', excluded.assets],
    ['Page loads and other requests', excluded.other],
  ] as const) {
    if (tally.requests === 0) continue;
    if (tallyIsClean(tally)) {
      lines.push(`${label}: ${tally.requests} requests, all 2xx/304.`);
      continue;
    }
    const failures = tally.failures
      .map((failure) => `${failure.method} ${failure.api} → ${failure.status} ×${failure.calls}`)
      .join('; ');
    lines.push(
      `${label}: ${tally.requests} requests, ${formatStatusMix(tally.byStatus)}` +
        (failures === '' ? '.' : ` — ${failures}.`),
    );
  }
  return lines;
}

function excludedTrafficHtml(
  excluded: { assets: TrafficTally; other: TrafficTally } | undefined,
): string {
  const lines = excludedTrafficSentences(excluded);
  if (lines.length === 0) return '';
  return lines
    .map(
      (line) =>
        `<div style="${FONT};font-size:12px;color:#5b6370;padding-top:5px">${escapeHtml(line)}</div>`,
    )
    .join('');
}

export function renderReportEmailHtml(input: ReportEmailInput): string {
  const { run } = input;
  const split = splitSetupResults(run);
  const setupLine = setupSentence(split);
  const summary = readerFacingSummary(run);
  const verdict = verdictOf(run);
  /**
   * THREE colours for three verdicts, and amber is not a decoration.
   *
   * `verdict === 'PASSED' ? green : red` was correct while there were two verdicts
   * and became wrong the moment `PASSED WITH FLAKY` existed — it would have painted
   * a green run red. Colour is never the only signal here (the word is always
   * there), which is why this is a presentation fix and not a correctness one, but a
   * red banner over a passing run is its own kind of wrong.
   */
  const verdictColour =
    summary.failed > 0 ? '#a21b1b' : verdict === 'PASSED' ? '#0b6b45' : '#8a4b08';

  /**
   * EVERY execution, including retries — not one row per distinct test.
   *
   * The summary counts distinct tests (a retried test decided once), and this table
   * is explicitly "every execution" so a reader can see that a test failed twice and
   * passed on the third attempt. The two numbers therefore differ on a retried run,
   * which is why the table says how many rows it has next to how many tests ran.
   *
   * The INFRASTRUCTURE attempts are out of here too, by the same split the counts
   * use — a table that lists what the tiles do not count is the disagreement this
   * section is meant to be free of.
   */
  const rows = split.reader
    .map((result: TestResult) => {
      const style = statusStyle(result.outcome);
      const caseId = caseIdOf(result.title);
      const module = moduleOf(result);
      const headline = errorHeadline(result.error?.message);
      const rca = result.error?.rca;
      const detail =
        headline || rca
          ? `<tr><td colspan="5" style="${FONT};font-size:12px;padding:0 10px 9px;border-bottom:1px solid #e3e5e8">
              ${
                headline
                  ? `<div style="font-family:Consolas,Courier New,monospace;font-size:12px;color:#a21b1b;background-color:#fdecec;padding:7px 9px">${escapeHtml(headline)}</div>`
                  : ''
              }
              ${
                rca
                  ? `<div style="${FONT};font-size:12px;color:#1f2328;background-color:#eef3fc;padding:7px 9px;margin-top:4px">
                      <strong>${escapeHtml(rca.category)}</strong>${
                        rca.confidence < 0.5 ? ' (low confidence)' : ''
                      } — ${escapeHtml(errorHeadline(rca.rootCause) ?? '')}
                    </div>`
                  : ''
              }
            </td></tr>`
          : '';
      return `<tr>
        <td style="${CELL};white-space:nowrap"><span style="background-color:${style.background};color:${style.colour};font-weight:700;font-size:11px;padding:2px 7px">${escapeHtml(style.label)}</span></td>
        <td style="${CELL};white-space:nowrap;font-family:Consolas,Courier New,monospace">${caseId ? escapeHtml(caseId) : '—'}</td>
        <td style="${CELL}">${escapeHtml(testNameFrom(result.title))}${
          result.retry > 0
            ? ` <span style="color:#8a4b08;font-size:11px">(retry ${result.retry})</span>`
            : ''
        }</td>
        <td style="${CELL}">${module ? escapeHtml(module) : '—'}</td>
        <td style="${CELL};text-align:right;white-space:nowrap">${formatDuration(result.durationMs)}</td>
      </tr>${detail}`;
    })
    .join('\n');

  const comparison = input.comparison;
  const comparisonBlock = comparison
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:26px">
        <tr><td style="${FONT};font-size:15px;font-weight:700;color:#1f2328;padding-bottom:2px">Since the previous run</td></tr>
        <tr><td style="${FONT};font-size:12px;color:#5b6370;padding-bottom:6px">run ${escapeHtml(comparison.previousRunId)}, finished ${escapeHtml(comparison.previousFinishedAt)}</td></tr>
        ${comparisonList('New failures', comparison.newFailures, '#a21b1b')}
        ${comparisonList('Fixed', comparison.fixed, '#0b6b45')}
        ${comparisonList('Still failing', comparison.stillFailing, '#8a4b08')}
        ${comparisonList('Added to the suite', comparison.added, '#4b5563')}
        ${comparisonList('No longer in the suite', comparison.removed, '#4b5563')}
        ${
          comparison.newFailures.length === 0 &&
          comparison.fixed.length === 0 &&
          comparison.stillFailing.length === 0 &&
          comparison.added.length === 0 &&
          comparison.removed.length === 0
            ? `<tr><td style="${FONT};font-size:13px;color:#1f2328">No change: every test ended the same way it did last run.</td></tr>`
            : ''
        }
      </table>`
    : /**
       * OMITTED ENTIRELY when there is no previous run of this suite.
       *
       * It used to say so — "no previous run recorded … so nothing is compared" —
       * on the reasoning that an absent section reads as "nothing changed", which
       * is a claim, while the sentence is a fact. That reasoning held while any
       * previous run of the application was comparable.
       *
       * It stopped holding when the comparison became per SUITE (2026-12-01).
       * Most suites run far less often than the smoke suite, so the common case
       * is now a correct "nothing to compare against" block on a mail where
       * nothing is wrong — a section a reader is taught to skip, which costs more
       * than the ambiguity it was avoiding.
       *
       * The fact is not lost, only moved to where it can be acted on: `notifyRun`
       * logs which of the two reasons it was, with the suite and the number of
       * records for this application, on the machine that has both.
       */
      '';

  // ---- (c) the module table ----
  const modules = moduleRows(run);
  const moduleTable = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border:1px solid #e3e5e8">
      <thead><tr bgcolor="#fafbfc">
        <th style="${HEAD}">Module</th>
        <th style="${HEAD};text-align:right">Cases</th>
        <th style="${HEAD};text-align:right">Passed</th>
        <th style="${HEAD};text-align:right">Failed</th>
        <th style="${HEAD};text-align:right">Flaky</th>
        <th style="${HEAD};text-align:right">Time</th>
      </tr></thead>
      <tbody>${modules
        .map(
          (row) => `<tr>
        <td style="${CELL}">${escapeHtml(row.module)}</td>
        <td style="${CELL};text-align:right">${row.cases}</td>
        <td style="${CELL};text-align:right">${row.passed}</td>
        <td style="${CELL};text-align:right;${row.failed > 0 ? 'color:#a21b1b;font-weight:700' : ''}">${row.failed}</td>
        <td style="${CELL};text-align:right;${row.flaky > 0 ? 'color:#8a4b08;font-weight:700' : ''}">${row.flaky}</td>
        <td style="${CELL};text-align:right;white-space:nowrap">${formatDuration(row.durationMs)}</td>
      </tr>`,
        )
        .join('\n')}</tbody>
    </table>`;

  // ---- (d) the failures, bounded ----
  const failures = failureRows(run);
  const listed = failures.slice(0, MAX_LISTED_FAILURES);
  const failureBlock =
    failures.length === 0
      ? ''
      : `<tr><td style="padding:22px 24px 0">
    <div style="${FONT};font-size:15px;font-weight:700;color:#1f2328;padding-bottom:6px">Failures (${failures.length})</div>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border:1px solid #e3e5e8">
      <thead><tr bgcolor="#fafbfc">
        <th style="${HEAD}">Case ID</th>
        <th style="${HEAD}">Module</th>
        <th style="${HEAD}">What went wrong</th>
      </tr></thead>
      <tbody>${listed
        .map((row) => {
          const rca = row.error?.rca;
          return `<tr>
        <td style="${CELL};white-space:nowrap;font-family:Consolas,Courier New,monospace">${escapeHtml(caseIdOf(row.result.title) ?? '—')}</td>
        <td style="${CELL};white-space:nowrap">${escapeHtml(moduleOf(row.result) ?? '—')}</td>
        <td style="${CELL}">
          ${
            row.recovered
              ? `<div style="${FONT};font-size:11px;font-weight:700;color:#8a4b08;padding-bottom:2px">FLAKY — a retry passed</div>`
              : ''
          }
          <div style="font-family:Consolas,Courier New,monospace;font-size:12px;color:#a21b1b">${escapeHtml(errorHeadline(row.error?.message) ?? '(no error message recorded)')}</div>
          ${
            rca
              ? `<div style="${FONT};font-size:12px;color:#1f2328;padding-top:3px"><strong>${escapeHtml(rca.category)}</strong>${rca.confidence < 0.5 ? ' (low confidence)' : ''} — ${escapeHtml(errorHeadline(rca.rootCause) ?? '')}</div>`
              : ''
          }
        </td>
      </tr>`;
        })
        .join('\n')}</tbody>
    </table>
    ${
      failures.length > listed.length
        ? `<div style="${FONT};font-size:12px;color:#5b6370;padding-top:5px">+${failures.length - listed.length} more — the full list is in run.json.</div>`
        : ''
    }
  </td></tr>`;

  // ---- (e) the HTTP summary, split by ORIGIN ----
  const net = run.network;
  const httpBlock = `<tr><td style="padding:22px 24px 0">
    <div style="${FONT};font-size:15px;font-weight:700;color:#1f2328;padding-bottom:4px">HTTP</div>
    ${
      net
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0">
      ${headerRow('Application', `<strong>${escapeHtml(formatStatusCounts(net.appByStatus))}</strong>`)}
      ${headerRow('Third party', `${escapeHtml(formatStatusCounts(net.thirdPartyByStatus))} <span style="color:#5b6370">— another origin's service, NOT counted against this application</span>`)}
      ${headerRow('Requests', `${net.totalRequests} across ${net.testsReporting} instrumented test(s)`)}
      ${
        net.topFailingEndpoints.length > 0
          ? headerRow(
              'Top failing',
              net.topFailingEndpoints
                .map(
                  (endpoint) =>
                    `<span style="font-family:Consolas,Courier New,monospace">${escapeHtml(endpoint.method)} ${escapeHtml(endpoint.path)}</span> → ${endpoint.status} ×${endpoint.count}${endpoint.sameOrigin ? '' : ' <span style="color:#5b6370">(third party)</span>'}`,
                )
                .join('<br />'),
            )
          : headerRow('Top failing', 'nothing failed')
      }
    </table>`
        : // ABSENT is not zero. A run with no instrumented test has no network record,
          // and printing zeroes would say it made no requests.
          `<div style="${FONT};font-size:13px;color:#5b6370">No network records in this run — no test was instrumented, which is not the same as a run that made no requests.</div>`
    }
  </td></tr>`;

  // ---- (e2) the API calls table ----
  /**
   * WHICH ENDPOINTS, not just how many responses of each kind.
   *
   * The HTTP block above answers "was anything broken"; this answers "what did
   * this run actually talk to, and which module made it". Ordered failures-first
   * so the section's top is the part somebody has to act on, and bounded, because
   * a run that visits 29 modules touches a few hundred distinct paths.
   */
  const endpoints = run.network?.endpoints;
  const shownEndpoints = endpoints ? endpoints.rows.slice(0, MAX_LISTED_ENDPOINTS) : [];
  const endpointBlock = `<tr><td style="padding:22px 24px 0">
    <div style="${FONT};font-size:15px;font-weight:700;color:#1f2328">API calls</div>
    <div style="${FONT};font-size:12px;color:#5b6370;padding-bottom:6px">
      API traffic only — xhr/fetch calls and anything on an origin the application declares as its API. Anything that returned 4xx or 5xx first. Path templates only — no query strings, no bodies, no headers; record ids are replaced by <span style="font-family:Consolas,Courier New,monospace">:id</span>.
    </div>
    ${
      endpoints && endpoints.rows.length > 0
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border:1px solid #e3e5e8">
      <thead><tr bgcolor="#fafbfc">
        <th style="${HEAD}">Method</th>
        <th style="${HEAD}">API</th>
        <th style="${HEAD};text-align:right">Calls</th>
        <th style="${HEAD}">Status codes</th>
        <th style="${HEAD}">Modules</th>
      </tr></thead>
      <tbody>${shownEndpoints
        .map(
          (row) => `<tr>
        <td style="${CELL};font-family:Consolas,Courier New,monospace">${escapeHtml(row.method)}</td>
        <td style="${CELL};font-family:Consolas,Courier New,monospace">${escapeHtml(row.api)}${
          // The page origin is unlabelled — it is the default a reader assumes.
          // The other two are both named, because "this is the application's own
          // API on a different host" and "this is somebody else's service" lead
          // to opposite conclusions about whose problem a 500 is.
          row.origin === 'app'
            ? ''
            : ` <span style="color:#5b6370;font-family:inherit">(${escapeHtml(originLabel(row.origin, input.application))})</span>`
        }</td>
        <td style="${CELL};text-align:right">${row.calls}</td>
        <td style="${CELL}${hasErrorStatus(row) ? ';color:#a21b1b;font-weight:700' : ''}">${escapeHtml(formatStatusMix(row.byStatus))}</td>
        <td style="${CELL};color:#5b6370">${escapeHtml(modulesCell(row))}</td>
      </tr>`,
        )
        .join('')}</tbody>
    </table>
    ${
      endpoints.total > shownEndpoints.length
        ? `<div style="${FONT};font-size:12px;color:#5b6370;padding-top:5px">+${endpoints.total - shownEndpoints.length} more in ${API_CALLS_FILE}.</div>`
        : ''
    }
    ${excludedTrafficHtml(endpoints.excluded)}`
        : // ABSENT is not zero, the same distinction the HTTP block draws. The
          // excluded tallies are still printed, because "no API calls, 124 static
          // assets" is a real and different state from "nothing was instrumented".
          `<div style="${FONT};font-size:13px;color:#5b6370">No API calls recorded in this run — no test was instrumented, or nothing called a backend, which is not the same as a run that called nothing.</div>
          ${excludedTrafficHtml(endpoints?.excluded)}`
    }
  </td></tr>`;

  /**
   * ---- (e3) RECORDS CREATED — only for a run that created any ----
   *
   * Absent from every read-only run, which is almost all of them. A section
   * reading "Records created: 0" on a suite that cannot create anything is
   * furniture; one that appears only when records exist is a signal.
   */
  const created = run.createdRecords ?? [];
  const refused = refusedCreates(run);
  const unaccounted = unaccountedRecords(run);
  const writeBlock =
    created.length === 0 && refused.length === 0
      ? ''
      : `<tr><td style="padding:22px 24px 0">
    <div style="${FONT};font-size:15px;font-weight:700;color:#1f2328">Records created (${created.length})</div>
    <div style="${FONT};font-size:12px;color:#5b6370;padding-bottom:6px">
      This run wrote to the application. Nothing deletes these — removing them is a separate, approved step.
    </div>
    ${
      created.length > 0
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border:1px solid #e3e5e8">
      <thead><tr bgcolor="#fafbfc">
        <th style="${HEAD}">Module</th>
        <th style="${HEAD}">Code</th>
        <th style="${HEAD}">Found in grid</th>
        <th style="${HEAD}">Reconciliation</th>
      </tr></thead>
      <tbody>${created
        .map(
          (record) => `<tr>
        <td style="${CELL}">${escapeHtml(record.module)}</td>
        <td style="${CELL};font-family:Consolas,Courier New,monospace">${escapeHtml(record.code)}</td>
        <td style="${CELL}${record.verifiedInGrid ? '' : ';color:#a21b1b;font-weight:700'}">${record.verifiedInGrid ? 'yes' : 'NO'}</td>
        <td style="${CELL}${record.provisional ? ';color:#a21b1b;font-weight:700' : ''}">${record.provisional ? 'UNCONFIRMED — written from the network record only' : 'matched'}</td>
      </tr>`,
        )
        .join('')}</tbody>
    </table>`
        : ''
    }
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${unaccounted === 0 ? '#f6f8fa' : '#fdecec'}" style="border:1px solid #e3e5e8;margin-top:8px">
      <tr><td style="${FONT};font-size:13px;color:#1f2328;padding:10px 14px">
        <strong>Unlogged or duplicate records: ${unaccounted}</strong>
        ${unaccounted === 0 ? ' — every record this run created is in the list above.' : ' — a record exists that this run did not account for. It has to be found by hand.'}
      </td></tr>
    </table>
    ${
      refused.length > 0
        ? `<div style="${FONT};font-size:13px;color:#1f2328;padding-top:10px">
      <strong>Refused by the application (${refused.length})</strong><br />
      ${refused.map((entry) => `${escapeHtml(entry.module)}: <span style="color:#a21b1b">${escapeHtml(entry.said)}</span>`).join('<br />')}
    </div>`
        : ''
    }
  </td></tr>`;

  // ---- (f) the safety line ----
  const reLogins = reLoginCount(run);
  const knownFindings = knownFindingCounts(run);
  const guardScope = guardScopeOf(run);
  const safetyBlock = `<tr><td style="padding:16px 24px 0">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#f6f8fa" style="border:1px solid #e3e5e8">
      <tr><td style="${FONT};font-size:13px;color:#1f2328;padding:10px 14px">
        <strong>Write attempts to the application: ${net ? net.appWriteAttempts : 'not recorded'}</strong>
        ${net && net.appWriteAttempts === 0 ? ' — this run was read-only.' : ''}
        ${
          guardScope
            ? `<br /><span style="color:#5b6370">Guards: ${escapeHtml(guardScope)}.</span>`
            : '<br /><span style="color:#5b6370">Guards: not recorded by this run.</span>'
        }
        <br />Sign-ins during the run (session recovery): ${reLogins}
        ${
          knownFindings.length > 0
            ? `<br />Known application findings, not failed on: ${escapeHtml(
                knownFindings.map((entry) => `${entry.id} ×${entry.count}`).join(', '),
              )} <span style="color:#5b6370">— recorded in config/apps/${escapeHtml(input.application)}/known-findings.json</span>`
            : ''
        }
        ${
          input.includeScreenshots === false
            ? '<br />Screenshots not included for this application.'
            : ''
        }
      </td></tr>
    </table>
  </td></tr>`;

  // ---- (g) sheet drift ----
  const drift = run.sheetDrift;
  const driftBlock = `<tr><td style="padding:22px 24px 0">
    <div style="${FONT};font-size:15px;font-weight:700;color:#1f2328;padding-bottom:4px">Sheet drift</div>
    ${
      drift
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0">
      ${headerRow('Totals', `match ${drift.match} · phrasing ${drift.phrasing} · narrower ${drift.narrower} · <strong>real ${drift.real}</strong> &nbsp;<span style="color:#5b6370">over ${drift.modules} module(s)</span>`)}
      ${
        drift.byModule.filter((entry) => entry.counts.real > 0).length > 0
          ? headerRow(
              'Most real drift',
              drift.byModule
                .filter((entry) => entry.counts.real > 0)
                .slice(0, 5)
                .map((entry) => `${escapeHtml(entry.module)} (${entry.counts.real})`)
                .join('<br />'),
            )
          : headerRow('Most real drift', 'none — every expected column has a counterpart')
      }
    </table>
    <div style="${FONT};font-size:12px;color:#5b6370;padding-top:5px">
      Column names are in <strong>sheet-drift.csv</strong>, in the project folder. The sheet is AI-generated and has never been through a human run, so <em>real</em> is a note for the QA rather than an application defect.
    </div>`
        : `<div style="${FONT};font-size:13px;color:#5b6370">No sheet columns were classified in this run, which is not the same as a sheet that matched.</div>`
    }
  </td></tr>`;

  /**
   * WHAT IS ACTUALLY ATTACHED, which is not the Playwright report.
   *
   * It said "Full Playwright report attached" and had not been true since the
   * notify ALLOWLIST: that report's `data/` directory holds every attachment a
   * run produced — traces among them, and a trace carries request headers and a
   * live session token. What travels is `run.json`, `junit.xml`, the CSVs,
   * `summary.md` and the failure screenshots.
   *
   * So the sentence now says what is in the zip AND what deliberately is not,
   * because a reader told "full report" either goes looking for a trace that is
   * not there or — worse — assumes one is and that it was fine to email.
   */
  const attachment = input.reportZipTooLarge
    ? `The run summary was <strong>not attached</strong>: it is over the 10 MB limit. It is in the project folder on the machine that ran this.`
    : input.reportZipName
      ? `Attached: run summary (results, CSVs, screenshots) as <strong>${escapeHtml(input.reportZipName)}</strong>. Traces and the Playwright HTML report stay on the run machine for security.`
      : `No report archive was attached to this run.`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(applicationLabel(input))} · ${escapeHtml(environmentLabel(input))} — ${escapeHtml(verdict)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f5f7">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#f4f5f7">
<tr><td align="center" style="padding:20px 12px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="860" style="width:860px;max-width:100%;background-color:#ffffff;border:1px solid #e3e5e8">

  <tr><td style="padding:20px 24px 0">
    <div style="${FONT};font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#5b6370">Automated test run</div>
    <div style="${FONT};font-size:22px;font-weight:700;color:#1f2328;padding-top:2px">
      ${escapeHtml(applicationLabel(input))} —
      <span style="color:${verdictColour}">${escapeHtml(verdict)}</span>
    </div>
  </td></tr>

  <tr><td style="padding:12px 24px 0">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
      ${headerRow('Application', `<strong>${escapeHtml(applicationLabel(input))}</strong>`)}
      ${headerRow('Environment', `<strong>${escapeHtml(environmentLabel(input))}</strong> <span style="color:#5b6370">· ${escapeHtml(hostOf(input.baseUrl))}</span>${run.target?.isDemoApp ? ' <strong>(bundled demo app)</strong>' : ''}`)}
      ${headerRow('Run by', escapeHtml(input.ranBy))}
      ${headerRow('Triggered by', escapeHtml(input.trigger ?? 'not recorded'))}
      ${headerRow('Run id', `<span style="font-family:Consolas,Courier New,monospace">${escapeHtml(run.id)}</span>`)}
      ${headerRow('Started', escapeHtml(startedLine(run)))}
      ${headerRow('Finished', escapeHtml(run.finishedAt ?? '(not recorded)'))}
      ${headerRow('Duration', escapeHtml(formatDuration(summary.durationMs)))}
    </table>
  </td></tr>

  <tr><td style="padding:16px 24px 0">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>
      ${countTile('Tests', summary.total, '#1f2328')}
      ${countTile('Passed', summary.passed, '#0b6b45')}
      ${countTile('Failed', summary.failed, summary.failed > 0 ? '#a21b1b' : '#1f2328')}
      ${countTile('Flaky', summary.flaky, summary.flaky > 0 ? '#8a4b08' : '#1f2328')}
      ${countTile('Skipped', summary.skipped, '#4b5563')}
      ${
        // WITH THE UNIT. A bare "75" beside "Tests 4" and "Passed 3" reads as a
        // fourth count, and the one it is nearest to is the number of tests.
        countTile('Pass rate', `${summary.passRate}%`, summary.failed > 0 ? '#a21b1b' : '#0b6b45')
      }
    </tr></table>
    ${
      // SAY WHAT THE TILES LEAVE OUT, in the same place as the static-asset line
      // and for the same reason: a count that excludes something has to name it,
      // or the next reader is comparing it with a number that included it.
      setupLine
        ? `<div style="${FONT};font-size:12px;color:#5b6370;padding-top:7px">${escapeHtml(setupLine)}</div>`
        : ''
    }
  </td></tr>

  <tr><td style="padding:22px 24px 0">
    <div style="${FONT};font-size:15px;font-weight:700;color:#1f2328">By module (${modules.length})</div>
    <div style="${FONT};font-size:12px;color:#5b6370;padding-bottom:6px">
      One row per module, counting DISTINCT tests — so these add up to the totals above, where the table below counts attempts.
    </div>
    ${moduleTable}
  </td></tr>

  ${failureBlock}

  ${httpBlock}

  ${endpointBlock}

  ${writeBlock}

  ${safetyBlock}

  ${driftBlock}

  <tr><td style="padding:22px 24px 0">
    <div style="${FONT};font-size:15px;font-weight:700;color:#1f2328">Every execution (${split.reader.length})</div>
    <div style="${FONT};font-size:12px;color:#5b6370;padding-bottom:6px">
      One row per attempt, so a retry is visible. The counts above are per TEST — a retried test is counted once.
    </div>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border:1px solid #e3e5e8">
      <thead><tr bgcolor="#fafbfc">
        <th style="${HEAD}">Status</th>
        <th style="${HEAD}">Case ID</th>
        <th style="${HEAD}">Test</th>
        <th style="${HEAD}">Module</th>
        <th style="${HEAD};text-align:right">Duration</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </td></tr>

  ${comparisonBlock === '' ? '' : `<tr><td style="padding:0 24px">${comparisonBlock}</td></tr>`}

  <tr><td style="padding:22px 24px 24px">
    <div style="${FONT};font-size:12px;color:#5b6370;border-top:1px solid #e3e5e8;padding-top:10px">
      ${attachment}<br />
      Run folder: <span style="font-family:Consolas,Courier New,monospace">${escapeHtml(run.id)}</span><br />
      <strong>AI Testing Platform — built by Hashim Khan.</strong>
      This mail is generated from the run's own record; nobody typed it.
    </div>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

/**
 * THE SAME REPORT AS PLAIN TEXT — the fallback, and `summary.md` inside the bundle.
 *
 * ## Why a mail needs one at all
 *
 * A multipart mail carries both and the client picks. Outlook's reading pane shows
 * the HTML; a watch, a screen reader, a plain-text-only client and a mail gateway
 * that strips HTML all show this. Without it they show nothing, which is the one
 * outcome a notification cannot afford.
 *
 * ## It is the same DATA, deliberately, and the same source
 *
 * Every section here reads the same fields and the same helpers as the HTML —
 * `moduleRows`, `failureRows`, `reLoginCount`, `run.network`, `run.sheetDrift`. A
 * second aggregation would be a second source of truth, and the two would disagree
 * on the run where it mattered. What differs is only the rendering.
 *
 * It doubles as `summary.md` in the notify bundle, so a reader who opens the
 * attachment gets the mail's own words rather than a third summary.
 */
export function renderReportEmailText(input: ReportEmailInput): string {
  const { run } = input;
  const setupLine = setupSentence(splitSetupResults(run));
  const summary = readerFacingSummary(run);
  const verdict = verdictOf(run);
  const net = run.network;
  const drift = run.sheetDrift;
  const out: string[] = [];

  // (a) header
  out.push(`${applicationLabel(input).toUpperCase()} — ${verdict}`);
  out.push('='.repeat(60));
  out.push(`Application  : ${applicationLabel(input)}`);
  out.push(`Environment  : ${environmentLabel(input)} · ${hostOf(input.baseUrl)}`);
  out.push(`Run by       : ${input.ranBy}`);
  out.push(`Triggered by : ${input.trigger ?? 'not recorded'}`);
  out.push(`Run id       : ${run.id}`);
  out.push(`Started      : ${startedLine(run)}`);
  out.push(`Duration     : ${formatDuration(summary.durationMs)}`);
  out.push('');

  // (b) verdict and counts
  out.push(
    `${verdict} — ${summary.passed}/${summary.total} passed, ${summary.failed} failed, ` +
      `${summary.flaky} flaky, ${summary.skipped} skipped (${summary.passRate}% pass rate)`,
  );
  if (setupLine) out.push(setupLine);
  out.push('');

  // (c) module table, padded so it lines up in a monospaced client
  const modules = moduleRows(run);
  out.push(`BY MODULE (${modules.length})`);
  const width = Math.max(6, ...modules.map((row) => row.module.length));
  out.push(`${'Module'.padEnd(width)}  Cases  Passed  Failed  Flaky  Time`);
  for (const row of modules) {
    out.push(
      `${row.module.padEnd(width)}  ${String(row.cases).padStart(5)}  ${String(row.passed).padStart(6)}  ` +
        `${String(row.failed).padStart(6)}  ${String(row.flaky).padStart(5)}  ${formatDuration(row.durationMs)}`,
    );
  }
  out.push('');

  // (d) failures, bounded the same way
  const failures = failureRows(run);
  if (failures.length > 0) {
    out.push(`FAILURES (${failures.length})`);
    for (const row of failures.slice(0, MAX_LISTED_FAILURES)) {
      out.push(
        `- ${caseIdOf(row.result.title) ?? '—'} [${moduleOf(row.result) ?? '—'}]` +
          `${row.recovered ? ' (FLAKY — a retry passed)' : ''} ` +
          `${errorHeadline(row.error?.message) ?? '(no error message recorded)'}`,
      );
      const rca = row.error?.rca;
      if (rca) {
        out.push(
          `    RCA: ${rca.category}${rca.confidence < 0.5 ? ' (low confidence)' : ''} — ` +
            `${errorHeadline(rca.rootCause) ?? ''}`,
        );
      }
    }
    if (failures.length > MAX_LISTED_FAILURES) {
      out.push(`+${failures.length - MAX_LISTED_FAILURES} more — the full list is in run.json.`);
    }
    out.push('');
  }

  // (e) HTTP
  out.push('HTTP');
  if (net) {
    out.push(`Application : ${formatStatusCounts(net.appByStatus)}`);
    out.push(
      `Third party : ${formatStatusCounts(net.thirdPartyByStatus)} ` +
        "— another origin's service, NOT counted against this application",
    );
    out.push(
      `Requests    : ${net.totalRequests} across ${net.testsReporting} instrumented test(s)`,
    );
    for (const endpoint of net.topFailingEndpoints) {
      out.push(
        `  ${endpoint.method} ${endpoint.path} -> ${endpoint.status} x${endpoint.count}` +
          `${endpoint.sameOrigin ? '' : ' (third party)'}`,
      );
    }
  } else {
    out.push(
      'No network records in this run — no test was instrumented, which is not the same as a',
    );
    out.push('run that made no requests.');
  }
  out.push('');

  // (e2) API calls
  out.push('API CALLS');
  const endpoints = run.network?.endpoints;
  if (endpoints && endpoints.rows.length > 0) {
    out.push('API traffic only — xhr/fetch calls and anything on a declared API origin.');
    out.push('Anything that returned 4xx or 5xx first. Path templates only — no query');
    out.push('strings, no bodies, no headers; record ids are replaced by :id.');
    const shown = endpoints.rows.slice(0, MAX_LISTED_ENDPOINTS);
    for (const row of shown) {
      out.push(
        `  ${row.method} ${row.api}` +
          `${row.origin === 'app' ? '' : ` (${originLabel(row.origin, input.application)})`} — ` +
          `${row.calls} call(s), ${formatStatusMix(row.byStatus)}` +
          `${row.modules.length > 0 ? ` [${modulesCell(row)}]` : ''}`,
      );
    }
    if (endpoints.total > shown.length) {
      out.push(`+${endpoints.total - shown.length} more in ${API_CALLS_FILE}.`);
    }
  } else {
    out.push('No API calls recorded in this run — no test was instrumented, or nothing');
    out.push('called a backend, which is not the same as a run that called nothing.');
  }
  // The same sentences the HTML carries, from the same function — a plain-text
  // reader must not be given a different account of what was left out.
  for (const line of excludedTrafficSentences(endpoints?.excluded)) out.push(line);
  out.push('');

  // (e3) records created — only when this run wrote something
  const createdRows = run.createdRecords ?? [];
  const refusedRows = refusedCreates(run);
  if (createdRows.length > 0 || refusedRows.length > 0) {
    out.push(`RECORDS CREATED (${createdRows.length})`);
    out.push('Nothing deletes these — removing them is a separate, approved step.');
    for (const record of createdRows) {
      out.push(
        `  ${record.module}: ${record.code} — grid ${record.verifiedInGrid ? 'yes' : 'NO'}` +
          `${record.provisional ? ' — UNCONFIRMED, written from the network record only' : ' — matched'}`,
      );
    }
    const count = unaccountedRecords(run);
    out.push(
      `Unlogged or duplicate records: ${count}` +
        (count === 0
          ? ' — every record this run created is in the list above.'
          : ' — a record exists that this run did not account for.'),
    );
    for (const entry of refusedRows) {
      out.push(`  REFUSED ${entry.module}: ${entry.said}`);
    }
    out.push('');
  }

  // (f) safety
  out.push('SAFETY');
  out.push(
    `Write attempts to the application: ${net ? net.appWriteAttempts : 'not recorded'}` +
      `${net && net.appWriteAttempts === 0 ? ' — this run was read-only.' : ''}`,
  );
  out.push(`Guards: ${guardScopeOf(run) ?? 'not recorded by this run'}.`);
  out.push(`Sign-ins during the run (session recovery): ${reLoginCount(run)}`);
  const known = knownFindingCounts(run);
  if (known.length > 0) {
    out.push(
      `Known application findings, not failed on: ` +
        `${known.map((entry) => `${entry.id} x${entry.count}`).join(', ')}` +
        ` — recorded in config/apps/${input.application}/known-findings.json`,
    );
  }
  if (input.includeScreenshots === false) {
    out.push('Screenshots not included for this application.');
  }
  out.push('');

  // (g) sheet drift
  out.push('SHEET DRIFT');
  if (drift) {
    out.push(
      `match ${drift.match} · phrasing ${drift.phrasing} · narrower ${drift.narrower} · ` +
        `real ${drift.real}  (over ${drift.modules} module(s))`,
    );
    const worst = drift.byModule.filter((entry) => entry.counts.real > 0).slice(0, 5);
    if (worst.length === 0) out.push('No real drift — every expected column has a counterpart.');
    else for (const entry of worst) out.push(`  ${entry.module}: ${entry.counts.real} real`);
    out.push('Column names are in sheet-drift.csv, in the project folder.');
  } else {
    out.push('No sheet columns were classified in this run, which is not the same as a sheet');
    out.push('that matched.');
  }
  out.push('');

  // (h) footer
  out.push('-'.repeat(60));
  if (input.reportZipTooLarge) {
    out.push('The bundle was NOT attached: it is over the 10 MB limit. It is in the project');
    out.push('folder on the machine that ran this.');
  } else if (input.reportZipName) {
    // The same account the HTML gives, including what is deliberately NOT in it.
    out.push(`Attached: run summary (results, CSVs, screenshots) as ${input.reportZipName}.`);
    out.push('Traces and the Playwright HTML report stay on the run machine for security.');
  } else {
    /**
     * THE THIRD STATE, which this rendering did not have.
     *
     * The HTML says "No report archive was attached to this run."; here the
     * branch simply ended, so a plain-text reader of a mail with no attachment
     * learned nothing — and "no attachment" and "the mail forgot to say" are the
     * two readings of the same silence. Found by reading a preview of a real
     * run, which is the only way a missing line is ever found.
     */
    out.push('No report archive was attached to this run.');
  }
  out.push(`Run folder: ${run.id}`);
  out.push('AI Testing Platform — built by Hashim Khan.');
  out.push("Generated from the run's own record; nobody typed it.");

  return `${out.join('\n')}\n`;
}
