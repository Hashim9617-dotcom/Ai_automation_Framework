import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import {
  FailureCategory,
  RunStatus,
  TestOutcome,
  boundEndpoints,
  describeTarget,
  emptySummary,
  findRepoRoot,
  splitTraffic,
  summariseEndpoints,
  type Run,
  type TestResult,
} from '@aitp/shared';
import {
  MAX_LISTED_ENDPOINTS,
  compareRuns,
  describeRunForHistory,
  errorHeadline,
  moduleFrom,
  failureRows,
  previousRunRecord,
  recordRun,
  suiteKeyOf,
  renderReportEmailHtml,
  renderReportEmailText,
  testCaseIdFrom,
  testNameFrom,
  verdictOf,
  zipDirectory,
  type ReportEmailInput,
} from '@aitp/reporting-engine';
import { stripComments } from '../support/strip-comments';

/**
 * THE EMAIL BODY, AND WHAT MUST NOT BE IN IT.
 *
 * ## Why a second renderer rather than a flag on the existing one
 *
 * `renderRunSummaryHtml` is a web page: a `<style>` block, flexbox tiles, CSS custom
 * properties, `prefers-color-scheme`. Outlook for Windows renders mail through
 * Word's engine and silently drops every one of those, so the page would arrive as
 * an unstyled stack of text with the summary tiles in a vertical column and nobody
 * would know why. B1 asserts the constraints structurally, because "it renders in
 * Outlook" is not checkable from here and "it contains no construct Outlook drops"
 * is.
 *
 * ## The sentinel is the control that matters
 *
 * B9 plants a secret in `process.env` AND in a `.env` file inside the report
 * directory, then asserts it reaches neither the body nor the zip. Both halves are
 * needed: the body's protection is that it reads no environment at all (asserted as
 * a scan in B10, because that is a claim about code), and the zip's is the exclusion
 * denylist — two different mechanisms, one requirement.
 */

const ROOT = findRepoRoot();

function resultOf(overrides: Partial<TestResult> & Pick<TestResult, 'id' | 'title'>): TestResult {
  return {
    file: 'tests/apps/ecom/departments.spec.ts',
    project: 'chromium',
    tags: [],
    outcome: TestOutcome.Passed,
    durationMs: 1200,
    retry: 0,
    steps: [],
    attachments: [],
    ...overrides,
  };
}

/** A run. Typed, not cast (§AD), so a field the renderer reads cannot be forgotten. */
function runOf(results: TestResult[], status: RunStatus = RunStatus.Passed): Run {
  const failed = results.filter(
    (r) => r.outcome === TestOutcome.Failed || r.outcome === TestOutcome.TimedOut,
  ).length;
  return {
    id: 'run_feed0001',
    status,
    request: { environment: 'qa', browsers: ['chromium'], headed: false, metadata: {} },
    createdAt: '2026-11-10T09:00:00.000Z',
    startedAt: '2026-11-10T09:00:01.000Z',
    finishedAt: '2026-11-10T09:02:11.000Z',
    summary: {
      ...emptySummary(),
      total: results.length,
      passed: results.length - failed,
      failed,
      durationMs: 130_000,
      passRate:
        results.length === 0
          ? 0
          : Number((((results.length - failed) / results.length) * 100).toFixed(2)),
    },
    target: describeTarget('qa', 'https://qa.example.test', 'ecom'),
    artifacts: {},
    results,
  };
}

/**
 * A run of two real cases behind two infrastructure checks.
 *
 * Built once and mutated per test, because B37, B38 and B39 are the SAME run
 * read three ways — all setup passing, one failing, and the setup projects never
 * recorded — and a fixture assembled separately for each would let the three
 * drift into testing three different runs.
 *
 * `setupProjects` is what the reporter derives from the config's dependency
 * graph; here it is stated, because this is a test of the RENDERER and deriving
 * it would make the fixture depend on `playwright.config.ts`.
 *
 * The first check's outcome is a PARAMETER rather than something a test mutates
 * afterwards, because `runOf` computes `run.summary` from the outcomes it is
 * given: flipping one after the fact left a run whose summary said 4/4 passed
 * while a result said otherwise — a state no reporter produces, and the first
 * draft of B38 was asserting against it.
 */
function setupRun(setupOutcome: TestOutcome = TestOutcome.Passed): Run {
  const run = runOf([
    resultOf({
      id: 's1',
      title: 'live-setup › support\\live-setup.ts › the kit has not been modified',
      project: 'live-setup',
      file: 'tests/support/live-setup.ts',
      outcome: setupOutcome,
      ...(setupOutcome === TestOutcome.Passed
        ? {}
        : { error: { message: 'KIT MODIFIED — 12 locked file(s) differ' } }),
    }),
    resultOf({
      id: 's2',
      title: 'live-setup › support\\live-setup.ts › the live environment is named explicitly',
      project: 'live-setup',
      file: 'tests/support/live-setup.ts',
    }),
    resultOf({
      id: 't1',
      title:
        'chromium › apps\\ecom\\write.spec.ts › Ecom master create @ecom @write › DEPT-003 Departments: create one record',
    }),
    resultOf({
      id: 't2',
      title:
        'chromium › apps\\ecom\\write.spec.ts › Ecom master create @ecom @write › CAT-003 Categories: create one record',
    }),
  ]);
  run.setupProjects = ['live-setup'];
  return run;
}

function inputOf(run: Run, overrides: Partial<ReportEmailInput> = {}): ReportEmailInput {
  return {
    run,
    application: 'ecom',
    environment: 'qa',
    baseUrl: 'https://qa.example.test',
    ranBy: 'me@contoso.com',
    comparison: null,
    ...overrides,
  };
}

test.describe('the report email body @unit', () => {
  test('B15: a FLAKY test shows the error from the attempt that failed', () => {
    // wrong: reading the error off the attempt that DECIDED the outcome, which for a
    // flaky test is the one that passed and has no error. Found by reading a preview,
    // not by reasoning: the row said `(no error message recorded)` and the one piece
    // of information somebody opens that section for was on an earlier row of
    // `run.results`, being thrown away.
    const failedAttempt = resultOf({
      id: 'same',
      title: 'Categories › CAT-001 list loads',
      outcome: TestOutcome.Failed,
      error: { message: 'the grid never rendered' },
      retry: 0,
    });
    const passingRetry = resultOf({
      id: 'same',
      title: 'Categories › CAT-001 list loads',
      outcome: TestOutcome.Flaky,
      retry: 1,
    });
    const rows = failureRows(runOf([failedAttempt, passingRetry]));

    expect(rows, 'a flaky test is one row, not two').toHaveLength(1);
    expect(rows[0]!.error?.message).toBe('the grid never rendered');
    // And it is MARKED as recovered, because "it failed and then worked" asks for
    // something different from "it failed" — a section calling both FAILURES with no
    // distinction sends somebody chasing a problem that is already intermittent.
    expect(rows[0]!.recovered).toBe(true);
    expect(renderReportEmailText(inputOf(runOf([failedAttempt, passingRetry])))).toContain(
      'FLAKY — a retry passed',
    );

    // The discriminating half: a test that only ever failed is NOT marked recovered,
    // so the flag is a reading rather than a constant.
    const hard = failureRows(runOf([failedAttempt]));
    expect(hard[0]!.recovered).toBe(false);
  });

  test('B17: the module is the SUITE, not the Playwright project or the spec file', () => {
    // wrong: the first `›` segment, which is what this did. It is correct for a
    // two-segment fixture title and wrong for every real run — a live run.json title
    // starts with the PROJECT, so the module table came out as `chromium` (64 cases)
    // and `live-setup` (2), and the per-execution table had been printing `chromium`
    // in its Module column since it was written. Found by reading a preview of a real
    // run; a project name looks enough like a grouping to survive review.
    //
    // Real titles, copied from a run.json rather than imagined — which is the whole
    // reason the bug existed: the fixtures were tidier than production.
    expect(
      moduleFrom(
        'chromium › apps\\ecom\\smoke.spec.ts › Ecom list pages load @ecom @smoke @readonly › APPM-001 Approval Matrix list page loads',
      ),
      'the project or the tags leaked into the module',
    ).toBe('Ecom list pages load');
    expect(moduleFrom('live-setup › support\\live-setup.ts › the kit has not been modified')).toBe(
      'live-setup',
    );
    // The two-segment shape every other test in this file uses still works, so the
    // fix did not trade one set of titles for another.
    expect(moduleFrom('Products › DEPT-001 list loads')).toBe('Products');
    // And a title with no nesting has no module rather than a guess.
    expect(moduleFrom('a test with no module')).toBeNull();
  });

  test('B16: the plain-text body carries every section, and no live URL', () => {
    // wrong: no text body at all, which is what a watch, a screen reader and a
    // gateway that strips HTML would show. Or a text body built from a SECOND
    // aggregation of the same run — two renderings that disagree on the run where it
    // mattered. It reads the same helpers as the HTML, so this asserts the sections
    // are present and that the URL is reduced to a host like the HTML's is.
    const text = renderReportEmailText(
      inputOf(runOf([resultOf({ id: 't1', title: 'Departments › DEPT-001 list loads' })]), {
        baseUrl: 'https://qa.example.test/admin/domains/Department?id=LEAK',
        includeScreenshots: false,
        trigger: 'jenkins',
      }),
    );
    for (const heading of ['BY MODULE', 'HTTP', 'API CALLS', 'SAFETY', 'SHEET DRIFT']) {
      expect(text, `the text body has no ${heading} section`).toContain(heading);
    }
    expect(text).toContain('Triggered by : jenkins');
    expect(text).toContain('Screenshots not included for this application.');
    expect(text).toContain('built by Hashim Khan');
    // The HOST only — a query string can carry a record id, and this one does.
    expect(text).toContain('qa.example.test');
    expect(text, 'a URL query reached the plain-text body').not.toContain('LEAK');
  });

  test('B18: the API calls section leads with failures and points at the CSV', () => {
    // wrong: a section ordered by call count, where the one endpoint that returned
    // 500 sits below forty static-asset rows — which is the order the data arrives
    // in, so it is what a renderer that does no sorting produces. The fixture
    // discriminates because the failing row has the FEWEST calls: under a count
    // order it would be last, so this cannot pass by accident.
    const run = runOf([resultOf({ id: 't1', title: 'Tax › TAX-001 list loads' })]);
    run.network = {
      totalRequests: 52,
      byStatus: { '200': 51, '500': 1 },
      appByStatus: { '200': 51, '500': 1 },
      thirdPartyByStatus: {},
      appWriteAttempts: 0,
      topFailingEndpoints: [],
      testsReporting: 1,
      endpoints: boundEndpoints(
        summariseEndpoints([
          {
            module: 'Tax',
            requests: [
              // A BUSY API CALL, not a bundle. It was a static bundle until the
              // table became API traffic only — a path that can no longer be in
              // one, so the fixture would have been testing the ordering of a row
              // production cannot produce (§AK).
              ...Array.from({ length: 40 }, () => ({
                method: 'GET',
                path: '/api/items/list',
                status: 200,
                sameOrigin: true,
                durationMs: 5,
                resourceType: 'xhr',
              })),
              { method: 'GET', path: '/api/tax/9', status: 500, sameOrigin: true, durationMs: 90 },
            ],
          },
        ]),
      ),
    };

    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('API calls');
    // The failing endpoint's row comes BEFORE the busy one in the document.
    expect(html.indexOf('/api/tax/:id')).toBeGreaterThan(-1);
    expect(html.indexOf('/api/tax/:id')).toBeLessThan(html.indexOf('/api/items/list'));
    // Counts and the status mix are both there, in the agreed shape.
    expect(html).toContain(`500${'×'}1`);
    expect(html).toContain(`200${'×'}40`);
    // The templated id is what travels, never the record's own number.
    expect(html, 'a record id reached the mail').not.toContain('/api/tax/9');

    const text = renderReportEmailText(inputOf(run));
    expect(text).toContain('API CALLS');
    expect(text.indexOf('/api/tax/:id')).toBeLessThan(text.indexOf('/api/items/list'));
    expect(text).not.toContain('/api/tax/9');
  });

  test('B19: a bounded API section says how many it is NOT showing, and where they are', () => {
    // wrong: slicing and stopping. A reader with no "+N more" line believes the
    // table is the whole traffic of the run — and the CSV that has the rest is in
    // the bundle, unmentioned, so nobody opens it. The §AB shape: a number quoted
    // without the assumption it was taken under.
    const run = runOf([resultOf({ id: 't1', title: 'Tax › TAX-001 list loads' })]);
    const many = Array.from({ length: MAX_LISTED_ENDPOINTS + 7 }, (_, index) => ({
      method: 'GET',
      path: `/api/e${index}/x`,
      status: 200,
      sameOrigin: true,
      durationMs: 1,
    }));
    run.network = {
      totalRequests: many.length,
      byStatus: { '200': many.length },
      appByStatus: { '200': many.length },
      thirdPartyByStatus: {},
      appWriteAttempts: 0,
      topFailingEndpoints: [],
      testsReporting: 1,
      endpoints: boundEndpoints(summariseEndpoints([{ module: 'Tax', requests: many }])),
    };

    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('+7 more in api-calls.csv.');
    expect(renderReportEmailText(inputOf(run))).toContain('+7 more in api-calls.csv.');

    // And a run UNDER the cap says nothing of the sort, so the line is a fact about
    // this run rather than boilerplate that is always true.
    const small = runOf([resultOf({ id: 't1', title: 'Tax › TAX-001 list loads' })]);
    small.network = { ...run.network, endpoints: boundEndpoints(summariseEndpoints([])) };
    expect(renderReportEmailHtml(inputOf(small))).not.toContain('more in api-calls.csv');
  });

  test('B33: the assets the table leaves out are stated, with their failures named', () => {
    // wrong: a table that silently holds API calls only. A reader who knows the
    // suite loaded nine pages, and sees three rows, cannot tell that the bundles
    // were counted from that they were lost — and a 404 on a font, which used to
    // be a row, would be in neither the table nor the mail. The two classes are
    // separate lines on purpose: "static assets: 12" that includes the page loads
    // is a confident wrong statement.
    const run = runOf([resultOf({ id: 't1', title: 'Tax › TAX-001 list loads' })]);
    const split = splitTraffic([
      {
        module: 'Tax',
        requests: [
          {
            method: 'GET',
            path: '/api/tax',
            status: 200,
            sameOrigin: true,
            durationMs: 9,
            resourceType: 'xhr',
          },
          ...Array.from({ length: 11 }, () => ({
            method: 'GET',
            path: '/assets/app-9f2a.js',
            status: 200,
            sameOrigin: true,
            durationMs: 5,
            resourceType: 'script',
          })),
          {
            method: 'GET',
            path: '/assets/icons.woff',
            status: 404,
            sameOrigin: true,
            durationMs: 3,
            resourceType: 'font',
          },
          {
            method: 'GET',
            path: '/admin/domains/Tax',
            status: 200,
            sameOrigin: true,
            durationMs: 400,
            resourceType: 'document',
          },
        ],
      },
    ]);
    run.network = {
      totalRequests: 14,
      byStatus: { '200': 13, '404': 1 },
      appByStatus: { '200': 13, '404': 1 },
      thirdPartyByStatus: {},
      appWriteAttempts: 0,
      topFailingEndpoints: [],
      testsReporting: 1,
      endpoints: boundEndpoints(split.api, { assets: split.assets, other: split.other }),
    };

    const html = renderReportEmailHtml(inputOf(run));
    // The table itself holds the API call and NOT the bundle — the discriminating
    // half, since the sentences below would read the same either way.
    expect(html).toContain('/api/tax');
    expect(html).not.toContain('/assets/app-9f2a.js');
    // 12 asset requests, one of which failed, so the line names it rather than
    // claiming 2xx/304.
    expect(html).toContain('Static assets: 12 requests');
    expect(html).toContain('GET /assets/icons.woff → 404 ×1');
    expect(html).not.toContain('Static assets: 12 requests, all 2xx/304');
    // Page loads are their own line, and they ARE clean here.
    expect(html).toContain('Page loads and other requests: 1 requests, all 2xx/304.');
    // The plain-text reader gets the same account, from the same function.
    const text = renderReportEmailText(inputOf(run));
    expect(text).toContain('Static assets: 12 requests');
    expect(text).toContain('GET /assets/icons.woff → 404 ×1');
    expect(text).toContain('Page loads and other requests: 1 requests, all 2xx/304.');
  });

  test('B24: a write run lists what it CREATED, with the code as stored', () => {
    // wrong: a report with no section for the thing a write run exists to do.
    // Three runs created records and the mail said nothing about any of them —
    // the counts, the HTTP table and the drift block are all about reading.
    const run = runOf([resultOf({ id: 'a', title: 'Brands › BRAND-003 create' })]);
    run.createdRecords = [
      {
        module: 'Brands',
        entity: 'Brand',
        code: 'AUTO-20261201-8d7f03',
        name: 'AUTO-20261201-8d7f03 Brand',
        createdId: null,
        endpoint: '/template/api/Dynamic/ByName/ECommerceERP/Brand',
        status: 200,
        verifiedInGrid: true,
        at: '2026-12-02T09:00:00.000Z',
      },
      {
        // The code AS STORED. Units of Measure strips the hyphens a test typed,
        // and a mail printing the typed value sends somebody looking for a
        // string the application does not have.
        module: 'Units of Measure',
        entity: 'UnitOfMeasure',
        code: 'AUTO20261201de0388',
        typedCode: 'AUTO-20261201-de0388',
        name: 'AUTO-20261201-de0388 UnitOfMeasure',
        createdId: null,
        endpoint: '/template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure',
        status: 200,
        verifiedInGrid: true,
        at: '2026-12-02T09:01:00.000Z',
      },
    ];

    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('Records created (2)');
    expect(html).toContain('AUTO-20261201-8d7f03');
    expect(html).toContain('AUTO20261201de0388');
    expect(html).toContain('Unlogged or duplicate records: 0');
    expect(html).toContain('matched');
    // Nothing deletes these, and the mail says so where the list is.
    expect(html).toContain('separate, approved step');

    const text = renderReportEmailText(inputOf(run));
    expect(text).toContain('RECORDS CREATED (2)');
    expect(text).toContain('AUTO20261201de0388');
    expect(text).toContain('Unlogged or duplicate records: 0');
  });

  test('B25: an UNCONFIRMED record is called out, not listed like the rest', () => {
    // wrong: rendering every row the same. A provisional entry that SURVIVED is
    // a record whose confirmation never happened — the exact state that twice
    // left a record in a customer's database with no artifact mentioning it —
    // and in a list of green rows it is the one nobody would look at twice.
    //
    // The fixture discriminates on the single field that differs from B24's
    // first row: everything else is identical.
    const run = runOf([resultOf({ id: 'a', title: 'Units of Measure › UOM-003 create' })]);
    run.createdRecords = [
      {
        module: 'Units of Measure',
        entity: 'UnitOfMeasure',
        code: 'AUTO-20261201-de0388',
        name: 'AUTO-20261201-de0388 UnitOfMeasure',
        createdId: null,
        endpoint: '/template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure',
        status: 200,
        verifiedInGrid: false,
        provisional: true,
        at: '2026-12-02T09:01:00.000Z',
      },
    ];

    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('UNCONFIRMED');
    expect(html).toContain('written from the network record only');
    // Red, and the word too — colour is never the only signal in this mail.
    expect(html).toContain('#a21b1b');
    // And it COUNTS: a record nobody confirmed is a record nobody accounted for.
    expect(html).toContain('Unlogged or duplicate records: 1');
    expect(html).toContain('found by hand');
    expect(renderReportEmailText(inputOf(run))).toContain('UNCONFIRMED');
  });

  test('B26: a DUPLICATE counts too, and the count is read off the ledger', () => {
    // wrong: carrying a reconciler verdict down through three layers to print
    // one number. The ledger the mail already holds says it: two rows for one
    // code IS a duplicate, whatever anything upstream concluded. That also makes
    // the number true for a run whose reconciler never got to run — which has
    // happened, and is when it matters most.
    const base = {
      module: 'Payment Terms',
      entity: 'PaymentTerms',
      name: 'n',
      createdId: null,
      endpoint: '/x',
      status: 200,
      verifiedInGrid: true,
      at: '2026-12-02T09:00:00.000Z',
    };
    const run = runOf([resultOf({ id: 'a', title: 'Payment Terms › PTERM-003 create' })]);
    run.createdRecords = [
      { ...base, code: 'AUTO-1' },
      { ...base, code: 'AUTO-1' },
    ];
    expect(renderReportEmailHtml(inputOf(run))).toContain('Unlogged or duplicate records: 1');

    // §W — two DIFFERENT codes are two records, not a duplicate, or the count
    // would flag every run that created more than one thing.
    const two = runOf([resultOf({ id: 'a', title: 'Payment Terms › PTERM-003 create' })]);
    two.createdRecords = [
      { ...base, code: 'AUTO-1' },
      { ...base, code: 'AUTO-2' },
    ];
    expect(renderReportEmailHtml(inputOf(two))).toContain('Unlogged or duplicate records: 0');
  });

  test("B27: a REFUSED create is listed with the server's own message", () => {
    // wrong: "2 failed" and nothing else. The server said exactly what was
    // wrong — `Property 'DisplayOrder' value '1' already exists` — and that
    // sentence is the difference between a QA chasing the suite and a QA
    // chasing the application. It is also what revealed that two modules'
    // failures were the same bug.
    const run = runOf([
      resultOf({
        id: 'a',
        title: 'Departments › DEPT-003 create',
        annotations: [
          {
            type: 'create-refused',
            description:
              "Departments: 400 — Property 'DisplayOrder' value '1' already exists. " +
              'This field must be unique.',
          },
        ],
      }),
    ]);

    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('Refused by the application (1)');
    expect(html).toContain('Departments');
    expect(html).toContain('DisplayOrder');
    // The section appears for a run that created NOTHING but was refused —
    // otherwise the one run that most needs explaining would show no section.
    expect(html).toContain('Records created (0)');
    expect(renderReportEmailText(inputOf(run))).toContain('REFUSED Departments');
  });

  test('B28: a READ-ONLY run shows no such section at all', () => {
    // wrong: a section reading "Records created: 0" on every smoke run. Sixty-six
    // read-only tests cannot create anything, so the line would be furniture —
    // and furniture is what a reader learns to skip, including on the day it
    // says something. It appears only when a run wrote or was refused.
    const clean = runOf([resultOf({ id: 'a', title: 'Brands › BRAND-001 list loads' })]);
    expect(renderReportEmailHtml(inputOf(clean))).not.toContain('Records created');
    expect(renderReportEmailText(inputOf(clean))).not.toContain('RECORDS CREATED');
    // And `createdRecords` ABSENT is the normal read-only state, not an empty
    // array — the two are different and only one of them is a write run.
    expect(clean.createdRecords).toBeUndefined();
  });

  test('B20: ABSENT endpoint records are not rendered as "no traffic"', () => {
    // wrong: an empty table, which says the run called nothing. A run with no
    // instrumented test has no endpoint record at all, and the three states — not
    // recorded, recorded and empty, recorded with rows — are three different
    // sentences to a reader deciding whether to go looking for a problem.
    const run = runOf([resultOf({ id: 't1', title: 'Tax › TAX-001 list loads' })]);
    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('No API calls recorded in this run');
    expect(renderReportEmailText(inputOf(run))).toContain('No API calls recorded in this run');
    // AND NOT A WORD ABOUT ASSETS. The table excludes them from 2026-12-01, so the
    // obvious mistake arrives here: a run with no records at all printing "static
    // assets: 0 requests", which is a measurement nobody took (B33 is the half
    // where the tally exists and must be printed).
    expect(html).not.toContain('Static assets');
    expect(renderReportEmailText(inputOf(run))).not.toContain('Static assets');
  });

  test('B1: it contains no construct Outlook silently drops', () => {
    // wrong: a `<style>` block and flexbox tiles — which is exactly what the web
    // renderer has — so the mail arrives unstyled with its summary in a vertical
    // column and nothing says why. These are asserted as ABSENCES because the
    // failure is silent by nature: Word's engine ignores what it cannot handle, it
    // does not complain.
    const html = renderReportEmailHtml(inputOf(runOf([resultOf({ id: 't1', title: 'A › b' })])));
    expect(html).not.toContain('<style');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('display:flex');
    expect(html).not.toContain('display:grid');
    expect(html).not.toContain('class=');
    expect(html).not.toContain('background-image');
    expect(html).not.toContain('prefers-color-scheme');
    // No remote content of any kind: Outlook blocks it by default, so an external
    // image is a broken icon and a web font is simply absent.
    expect(html).not.toMatch(/<img\b/);
    expect(html).not.toMatch(/https?:\/\/(?!qa\.example\.test)/);
    // And it IS laid out with tables, which is the half that makes the above mean
    // something — a document with neither flex nor tables has no layout at all.
    expect(html).toContain('<table role="presentation"');
  });

  test('B2: the header carries application, environment, URL, who ran it, times and verdict', () => {
    // wrong: a body headed only by the run id, which is what the web page did before
    // B7 — two reports in two mails would be indistinguishable, and the one question
    // a manager asks of a test report ("which system, and did it pass?") would need
    // the attachment opened.
    const html = renderReportEmailHtml(inputOf(runOf([resultOf({ id: 't1', title: 'A › b' })])));
    expect(html).toContain('Application');
    expect(html).toContain('<strong>ecom</strong>');
    expect(html).toContain('<strong>qa</strong>');
    /**
     * The HOST, not the URL — and the full URL must be ABSENT.
     *
     * A host tells a reader dev from UAT, which is the question. A path or a query
     * can carry a record id, and a run-sheet URL does. Asserting the absence as well
     * as the presence is what makes this a rule rather than a coincidence of this
     * fixture having no path.
     */
    expect(html).toContain('qa.example.test');
    expect(html).not.toContain('https://qa.example.test');
    expect(html).toContain('me@contoso.com');
    // Both zones, from the recorded instant — the UTC half is the instant itself.
    expect(html).toContain('2026-11-10T09:00:01.000Z');
    expect(html).toContain('where the run happened');
    expect(html).toContain('2026-11-10T09:02:11.000Z');
    expect(html).toContain('2m 10s');
    expect(html).toContain('PASSED');
    // And the new sections are all there, in the order the brief asks for.
    const order = ['By module', 'HTTP', 'Write attempts to the application', 'Sheet drift'];
    const positions = order.map((heading) => html.indexOf(heading));
    expect(
      positions.every((at) => at >= 0),
      `a section is missing: ${order}`,
    ).toBe(true);
    expect(positions, 'the sections are out of order').toEqual(
      [...positions].sort((a, b) => a - b),
    );
    expect(html).toContain('built by Hashim Khan');
  });

  test('B3: a failing run is headed FAILED even when run.status disagrees', () => {
    // wrong: trusting `run.status` alone. A Playwright run that is `interrupted`
    // with failures recorded, or a status written by a producer that counted
    // differently, would head a mail with a word the counts contradict — and the
    // counts are the thing a reader believes. The verdict is derived from
    // `summary.failed`, so the headline cannot disagree with the table below it.
    const failing = runOf(
      [resultOf({ id: 't1', title: 'A › b', outcome: TestOutcome.Failed })],
      RunStatus.Passed,
    );
    expect(verdictOf(failing)).toBe('FAILED');
    expect(renderReportEmailHtml(inputOf(failing))).toContain('FAILED');
  });

  test('B4: the table has one row per EXECUTION, retries included and labelled', () => {
    // wrong: one row per distinct test, which is what the summary counts — so a test
    // that failed twice and passed on the third attempt would show as a single pass
    // and the two failures would be invisible. The brief asks for every execution,
    // and the discriminating fixture is a retried test: with per-test rows this
    // renders two rows instead of three.
    const html = renderReportEmailHtml(
      inputOf(
        runOf([
          resultOf({
            id: 't1',
            title: 'Departments › DEPT-001 list loads',
            outcome: TestOutcome.Failed,
          }),
          resultOf({ id: 't1', title: 'Departments › DEPT-001 list loads', retry: 1 }),
          resultOf({ id: 't2', title: 'Departments › DEPT-002 create' }),
        ]),
      ),
    );
    expect(html).toContain('Every execution (3)');
    expect(html).toContain('(retry 1)');
    // And it says the counts are per test, so the two numbers differing is explained
    // rather than looking like an error.
    expect(html).toContain('The counts above are per TEST');
  });

  test('B5: the case id, the name and the module are separated from the title', () => {
    // wrong: the whole Playwright title in one column — `Departments › DEPT-001 the
    // list loads` — so the QA's own id cannot be scanned down a column and the module
    // is repeated on every row inside the test name. The id is the thing a QA matches
    // against their sheet, which is the entire reason it gets a column.
    expect(testCaseIdFrom('DEPT-001 the list loads')).toBe('DEPT-001');
    expect(testNameFrom('Departments › DEPT-001 the list loads')).toBe('the list loads');
    expect(moduleFrom('Departments › DEPT-001 the list loads')).toBe('Departments');

    const html = renderReportEmailHtml(
      inputOf(runOf([resultOf({ id: 't1', title: 'Departments › DEPT-001 the list loads' })])),
    );
    expect(html).toContain('>DEPT-001<');
    expect(html).toContain('the list loads');
    expect(html).toContain('>Departments<');
  });

  test('B6: a title with NO case id and NO module renders a dash, never a guess', () => {
    // wrong: an empty cell, which reads as data that went missing; or worse, the
    // test's own name repeated as its module, which reads as information. This is the
    // discriminating half of B5 — a renderer that always found an id would pass B5
    // and invent one here.
    expect(testCaseIdFrom('the list loads')).toBeNull();
    expect(moduleFrom('a flat test with no describe')).toBeNull();
    const html = renderReportEmailHtml(
      inputOf(runOf([resultOf({ id: 't1', title: 'a flat test with no describe' })])),
    );
    expect(html).toContain('—');
    expect(html).not.toContain('>a flat test with no describe<\n        </td>\n        <td');
  });

  test('B7: a failure shows its error line and the existing RCA one-liner', () => {
    // wrong: the status word alone, so a reader has to open the attachment to learn
    // anything at all — which is the whole reason these mails get ignored. The RCA is
    // the one already in run.json; nothing is generated here, and a low-confidence
    // verdict is LABELLED so nobody files a bug on a coin flip.
    const html = renderReportEmailHtml(
      inputOf(
        runOf([
          resultOf({
            id: 't1',
            title: 'Departments › DEPT-001 list loads',
            outcome: TestOutcome.Failed,
            error: {
              message: 'expect(locator).toBeVisible() failed\n\nLocator: getByRole("grid")\n  …',
              rca: {
                category: FailureCategory.ApplicationBug,
                rootCause: 'The grid never renders because the list API returns 500.',
                confidence: 0.4,
                evidence: [],
                analyzedBy: 'claude',
                analyzedAt: '2026-11-10T09:03:00.000Z',
              },
            },
          }),
        ]),
      ),
    );
    expect(html).toContain('expect(locator).toBeVisible() failed');
    // The FIRST line only — a 40-line stack in an email body is why nobody reads one.
    expect(html).not.toContain('Locator: getByRole');
    expect(html).toContain('application-bug');
    expect(html).toContain('The grid never renders');
    expect(html).toContain('(low confidence)');
  });

  test('B8: the comparison lists new failures, fixed and still failing — and nothing at all when it cannot', () => {
    // wrong: rendering the section's HEADING with no comparison behind it. That was
    // this test's assertion until 2026-12-01 — the section said "no previous run
    // recorded … so nothing is compared", on the reasoning that an absent section
    // reads as "nothing changed". The reasoning held while every previous run of the
    // application was comparable; per-suite comparison made "no previous run of this
    // suite" the common case, so the sentence became a block on every mail where
    // nothing is wrong. Both renderings are asserted here, because the populated one
    // passes whatever the empty one does.
    const first = describeRunForHistory(
      runOf([
        resultOf({ id: 'a', title: 'A › keeps failing', outcome: TestOutcome.Failed }),
        resultOf({ id: 'b', title: 'A › gets fixed', outcome: TestOutcome.Failed }),
        resultOf({ id: 'c', title: 'A › breaks next time' }),
        resultOf({ id: 'd', title: 'A › is deleted' }),
      ]),
      'ecom',
      'qa',
      '@write',
    );
    const second = describeRunForHistory(
      runOf([
        resultOf({ id: 'a', title: 'A › keeps failing', outcome: TestOutcome.Failed }),
        resultOf({ id: 'b', title: 'A › gets fixed' }),
        resultOf({ id: 'c', title: 'A › breaks next time', outcome: TestOutcome.Failed }),
        resultOf({ id: 'e', title: 'A › is brand new' }),
      ]),
      'ecom',
      'qa',
      '@write',
    );
    const comparison = compareRuns(first, second);
    expect(comparison.newFailures.map((t) => t.id)).toEqual(['c']);
    expect(comparison.fixed.map((t) => t.id)).toEqual(['b']);
    expect(comparison.stillFailing.map((t) => t.id)).toEqual(['a']);
    // ADDED and REMOVED are their own lists: a brand-new failing test reported as a
    // "new failure" tells a reader something REGRESSED, and a deleted failing test
    // reported as "fixed" tells them it was repaired. Both are confident and wrong.
    expect(comparison.added.map((t) => t.id)).toEqual(['e']);
    expect(comparison.removed.map((t) => t.id)).toEqual(['d']);

    const withComparison = renderReportEmailHtml(
      inputOf(runOf([resultOf({ id: 'a', title: 'A › b' })]), { comparison }),
    );
    expect(withComparison).toContain('New failures (1)');
    expect(withComparison).toContain('Fixed (1)');
    expect(withComparison).toContain('Still failing (1)');

    const withoutComparison = renderReportEmailHtml(
      inputOf(runOf([resultOf({ id: 'a', title: 'A › b' })])),
    );
    // OMITTED, heading included — not an empty section, and not a sentence about
    // having nothing to say. The reason lives in `notifyRun`'s log line, which can
    // tell "this application has never run" from "this suite has not", and is read
    // by somebody on the machine that has both.
    expect(withoutComparison).not.toContain('Since the previous run');
    expect(withoutComparison).not.toContain('No previous run recorded');
    expect(withoutComparison).not.toContain('New failures');
  });

  test('B9: a planted SENTINEL secret reaches neither the body nor the zip', () => {
    // wrong: either one carrying it. The two have different protections and both are
    // planted here, because a test of one proves nothing about the other: the body's
    // protection is that it reads no environment at all (B10 asserts that as a scan),
    // and the bundle's is its ALLOWLIST — nothing travels unless a rule names it. So
    // the sentinel goes in BOTH an env var and a real `.env` file inside the
    // directory being bundled.
    const SENTINEL = 'sentinel-6f2a9c4e-do-not-ship';
    const previous = process.env.AITP_SENTINEL_SECRET;
    process.env.AITP_SENTINEL_SECRET = SENTINEL;
    try {
      const body = renderReportEmailHtml(
        inputOf(runOf([resultOf({ id: 't1', title: 'Departments › DEPT-001 list loads' })])),
      );
      expect(body).not.toContain(SENTINEL);
      // §T — the sentinel has to be findable at all, or "not present" is vacuous.
      expect(process.env.AITP_SENTINEL_SECRET).toBe(SENTINEL);

      const reportDir = mkdtempSync(path.join(tmpdir(), 'aitp-sentinel-'));
      // An ALLOWED file, so the bundle is not empty. `index.html` used to serve here
      // and no longer can: the Playwright report is off the allowlist.
      writeFileSync(path.join(reportDir, 'run.json'), '{"id":"run_sentinel"}', 'utf8');
      writeFileSync(path.join(reportDir, '.env'), `SECRET=${SENTINEL}\n`, 'utf8');
      mkdirSync(path.join(reportDir, 'auth'), { recursive: true });
      writeFileSync(path.join(reportDir, 'auth', 'qa.json'), `{"token":"${SENTINEL}"}`, 'utf8');

      const zipped = zipDirectory(reportDir);
      // The BYTES, not the entry names: a file excluded by name but still deflated
      // into the archive would pass a name check and ship the secret.
      expect(zipped.bytes.includes(Buffer.from(SENTINEL, 'utf8'))).toBe(false);
      // And the allowed file DID make it in, which is what stops this passing over a
      // bundle that excluded everything — the shape an allowlist fails into.
      expect(zipped.entryCount).toBe(1);
      expect(zipped.excluded.map((entry) => entry.name).sort()).toEqual(['.env', 'auth/qa.json']);
    } finally {
      if (previous === undefined) delete process.env.AITP_SENTINEL_SECRET;
      else process.env.AITP_SENTINEL_SECRET = previous;
    }
  });

  test('B10: the body renderer reads no environment, no disk and no clock', () => {
    // wrong: B9 proves the sentinel is absent from ONE rendering of ONE input. It
    // cannot prove the renderer has no ROUTE to the environment — a body that printed
    // `process.env.USERNAME` would pass B9 and leak a different variable tomorrow. So
    // the property is asserted about the code: there is no route, which is also what
    // makes the renderer deterministic enough to diff.
    const source = stripComments(
      readFileSync(
        path.join(ROOT, 'packages', 'reporting-engine', 'src', 'notify', 'body.ts'),
        'utf8',
      ),
    );
    expect(source.length, 'the scan read nothing').toBeGreaterThan(500);
    expect(source).not.toContain('process.env');
    expect(source).not.toContain('readFileSync');
    expect(source).not.toContain('Date.now');

    /**
     * READING THE CLOCK, not using the Date type.
     *
     * This was `not.toContain('new Date')`, and it failed the moment the body learned
     * to print a start time in local and UTC — because formatting a RECORDED instant
     * needs `new Date(iso)`. The pattern was too coarse: it banned the type rather
     * than the clock, and the two are not the same thing.
     *
     * `new Date()` with no argument is the clock. `new Date(run.startedAt)` is
     * arithmetic on a value the run already carries, and it keeps the property B10
     * exists for — the same input renders the same body, forever, so a diff of two
     * renderings means something.
     *
     * Narrowing a guard is the move that hides a real problem, so the narrower
     * pattern is asserted to still CATCH the thing it is about, on synthetic source.
     */
    expect(source).not.toMatch(/new Date\(\s*\)/);
    expect('const now = new Date();', 'the narrowed pattern no longer catches the clock').toMatch(
      /new Date\(\s*\)/,
    );
    expect(
      'new Date(run.startedAt)',
      'the narrowed pattern rejects a recorded instant',
    ).not.toMatch(/new Date\(\s*\)/);
  });

  test('B11: history records are newest-first, and a run is never compared with itself', () => {
    // wrong: comparing a run against itself, which the drop's ordering makes the
    // DEFAULT mistake — the record is written before the body is rendered, so the
    // newest record IS this run. Every run would then report "no change", forever, and
    // the result looks entirely plausible.
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'aitp-hist-')), 'runs');
    const base = describeRunForHistory(
      runOf([resultOf({ id: 'a', title: 'A › b' })]),
      'ecom',
      'qa',
      '@smoke',
    );
    const older = { ...base, runId: 'run_older', finishedAt: '2026-11-10T08:00:00.000Z' };
    const current = { ...base, runId: 'run_current', finishedAt: '2026-11-10T09:00:00.000Z' };
    recordRun(dir, older);
    recordRun(dir, current);

    expect(previousRunRecord(dir, current)?.runId).toBe('run_older');

    // THE ORDER IS BOUNDED, not merely de-duplicated. Asked about the OLDER run, a
    // "newest record that is not me" implementation hands back the LATER one — so a
    // comparison would report a fix as a regression and a regression as a fix, both
    // lists confidently populated. The first draft did exactly that, and was right
    // only because the caller happens to always be the newest run.
    expect(previousRunRecord(dir, older)).toBeNull();

    // And a run's own record never becomes its own previous run, which is the
    // default mistake: the record is written BEFORE the body is rendered.
    const onlyDir = path.join(mkdtempSync(path.join(tmpdir(), 'aitp-hist1-')), 'runs');
    recordRun(onlyDir, current);
    expect(previousRunRecord(onlyDir, current)).toBeNull();
  });

  test('B29: the previous run is the previous run of the SAME SUITE, not whatever ran last', () => {
    // wrong: comparing a `@write` run against the `@smoke` run before it, which is
    // what "the newest earlier record for this application" means — and it reported
    // every smoke test as REMOVED and every write test as ADDED, two confidently
    // populated lists that are not news. The smoke record here is deliberately the
    // NEWEST of the three: under the old rule it is the answer, so a fixture where
    // the write record happened to be newest could not tell the two apart.
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'aitp-suite-')), 'runs');
    const writeRun = (id: string, finishedAt: string) => ({
      ...describeRunForHistory(
        runOf([resultOf({ id: 'w', title: 'Departments › create', tags: ['@ecom', '@write'] })]),
        'ecom',
        'ecom',
        '@write',
      ),
      runId: id,
      finishedAt,
    });
    const earlierWrite = writeRun('run_write_old', '2026-12-01T08:00:00.000Z');
    const smoke = {
      ...describeRunForHistory(
        runOf([
          resultOf({ id: 's', title: 'Departments › list loads', tags: ['@ecom', '@smoke'] }),
        ]),
        'ecom',
        'ecom',
        '@smoke',
      ),
      runId: 'run_smoke',
      finishedAt: '2026-12-01T10:00:00.000Z',
    };
    const current = writeRun('run_write_now', '2026-12-01T11:00:00.000Z');
    recordRun(dir, earlierWrite);
    recordRun(dir, smoke);

    expect(previousRunRecord(dir, current)?.runId).toBe('run_write_old');

    // And the must-still-work half (§W): with only the smoke run on disk, a smoke
    // run finds it. A rule that refused everything would pass the assertion above
    // and omit the section forever, which is the same empty criterion in reverse.
    expect(
      previousRunRecord(dir, { ...smoke, runId: 'x', finishedAt: '2026-12-01T12:00:00.000Z' })
        ?.runId,
    ).toBe('run_smoke');
  });

  test('B30: the grep and the tag set each discriminate a case the other cannot', () => {
    // wrong: identifying a suite by only one of the two. The grep alone cannot tell
    // a smoke run from a write run when both were invoked with no grep at all — both
    // are `''` — and the tags alone cannot tell this batch's one-module Departments
    // write run from a five-module one, because both carry exactly `@ecom @write`.
    // Each pair below differs in ONE of the two fields and is alike in the other, so
    // neither assertion can be satisfied by the field it is not about.
    const recordWith = (grep: string, tags: string[]) =>
      describeRunForHistory(
        runOf([resultOf({ id: 't', title: 'A › b', tags })]),
        'ecom',
        'ecom',
        grep,
      );

    // Same tags, different grep.
    expect(suiteKeyOf(recordWith('@write', ['@ecom', '@write']))).not.toBe(
      suiteKeyOf(recordWith('@write.*Departments', ['@ecom', '@write'])),
    );
    // Same grep (none at all), different tags.
    expect(suiteKeyOf(recordWith('', ['@ecom', '@smoke']))).not.toBe(
      suiteKeyOf(recordWith('', ['@ecom', '@write'])),
    );
    // And the same selection is the SAME key however the tags were ordered — a
    // record is a file on disk, and two runs of one suite must not drift apart
    // because Playwright reported the tags in another order.
    expect(suiteKeyOf(recordWith('@write', ['@write', '@ecom']))).toBe(
      suiteKeyOf(recordWith('@write', ['@ecom', '@write'])),
    );
  });

  test('B31: a record that cannot say which suite it was is never compared against', () => {
    // wrong: letting an unknown suite match an unknown suite. `undefined ===
    // undefined` is true, so the plainest implementation — compare `suite?.grep` —
    // makes every record written before this field existed match every other one,
    // which is exactly the comparison the field was added to prevent. An unknown
    // suite resolves toward NOT comparable (§AC), in both directions.
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'aitp-legacy-')), 'runs');
    const known = describeRunForHistory(
      runOf([resultOf({ id: 'w', title: 'A › b', tags: ['@write'] })]),
      'ecom',
      'ecom',
      '@write',
    );
    // A record from before suites existed: the field is absent, not empty.
    const legacy = { ...known, runId: 'run_legacy', finishedAt: '2026-11-30T08:00:00.000Z' };
    delete legacy.suite;
    expect('suite' in legacy).toBe(false);
    recordRun(dir, legacy);

    const current = { ...known, runId: 'run_now', finishedAt: '2026-12-01T08:00:00.000Z' };
    expect(previousRunRecord(dir, current)).toBeNull();
    expect(suiteKeyOf(legacy)).toBeNull();

    // The other direction: a run that cannot say what it was finds nothing, even
    // with a perfectly good record on disk to find.
    const withSuite = path.join(mkdtempSync(path.join(tmpdir(), 'aitp-legacy2-')), 'runs');
    recordRun(withSuite, { ...known, runId: 'run_real', finishedAt: '2026-11-30T08:00:00.000Z' });
    const unknownNow = { ...current };
    delete unknownNow.suite;
    expect(previousRunRecord(withSuite, unknownNow)).toBeNull();
    // §T and the must-work half: that record IS findable by a run that can say.
    expect(previousRunRecord(withSuite, current)?.runId).toBe('run_real');
  });

  test('B32: a caller that cannot say its grep records NO suite, which is not the same as ""', () => {
    // wrong: defaulting an unsupplied grep to `''`. That is a real suite identity —
    // "this run greped nothing and collected everything" — so every run by a caller
    // that does not know would be compared against every other such run, and the
    // ones most likely not to know are the scripted callers that run different
    // things. The two cases produce different records, which is the whole point.
    const run = runOf([resultOf({ id: 't', title: 'A › b', tags: ['@smoke'] })]);
    const unknown = describeRunForHistory(run, 'ecom', 'ecom', undefined);
    const greppedNothing = describeRunForHistory(run, 'ecom', 'ecom', '');
    expect('suite' in unknown).toBe(false);
    expect(greppedNothing.suite).toEqual({ grep: '', tags: ['@smoke'] });
    expect(suiteKeyOf(unknown)).toBeNull();
    expect(suiteKeyOf(greppedNothing)).not.toBeNull();
  });

  test('B22: known findings are REPORTED in the mail, which is what makes them not an allowlist', () => {
    // wrong: suppressing the failure and saying nothing. A known finding is a real
    // application defect somebody decided not to fail a run over, and that decision
    // is only defensible while the defect stays visible — an allowlist is this same
    // mechanism with the reporting left out. The counts are totalled across tests,
    // because `ECOM-F001` on 51 tests is one defect and 51 is the useful number.
    const hit = (id: string, count: number) =>
      resultOf({
        id: `t${id}${count}`,
        title: `Tax › TAX-00${count} list loads`,
        annotations: [{ type: 'known-finding', description: `${id}×${count}` }],
      });
    const run = runOf([hit('ECOM-F001', 4), hit('ECOM-F001', 2), hit('ECOM-F002', 1)]);

    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('Known application findings, not failed on:');
    expect(html).toContain(`ECOM-F001 ×6`);
    expect(html).toContain(`ECOM-F002 ×1`);
    expect(html).toContain('config/apps/ecom/known-findings.json');

    const text = renderReportEmailText(inputOf(run));
    expect(text).toContain('ECOM-F001 x6');

    // And a run that met NONE says nothing, so the line is a fact about this run
    // rather than furniture — without this the section would be equally present
    // over an application with no declared findings at all.
    const clean = runOf([resultOf({ id: 'a', title: 'Tax › TAX-001 list loads' })]);
    expect(renderReportEmailHtml(inputOf(clean))).not.toContain('Known application findings');
    expect(renderReportEmailText(inputOf(clean))).not.toContain('Known application findings');
  });

  test('B23: the safety block says what the guards COVERED, not just that nothing was found', () => {
    // wrong: "Write attempts to the application: 0" with nothing beside it. On Ecom
    // that same zero means either "over the pages and the application's real API"
    // or "over nothing but the page host" — a difference of 1,046 requests — and
    // which one depended on a .env variable the mail never mentioned. A safety
    // number printed without the scope it was measured under is a number somebody
    // will quote; same rule as a run stating its own target.
    const scoped = runOf([
      resultOf({
        id: 'a',
        title: 'Tax › TAX-001 list loads',
        annotations: [
          {
            type: 'network-guard',
            description: 'enforce over the page origin plus 3 declared API origin(s)',
          },
        ],
      }),
    ]);
    expect(renderReportEmailHtml(inputOf(scoped))).toContain('plus 3 declared API origin(s)');
    expect(renderReportEmailText(inputOf(scoped))).toContain('plus 3 declared API origin(s)');

    // ABSENT is said out loud too, rather than left blank — a run from a producer
    // that records no guard scope must not read as a run that guarded nothing, nor
    // as one that guarded everything.
    const silent = runOf([resultOf({ id: 'a', title: 'Tax › TAX-001 list loads' })]);
    expect(renderReportEmailHtml(inputOf(silent))).toContain('Guards: not recorded by this run');
    expect(renderReportEmailText(inputOf(silent))).toContain('Guards: not recorded by this run');
  });

  test('B21: a run record carries the drift TOTALS, so two green runs are comparable', () => {
    // wrong: a record with outcomes only — which is what it was, and why a real
    // question went unanswerable. Two full runs two days apart reported `match 119`
    // then `match 116` over an identical 153 clauses, and the only artefact that
    // could have named the columns was `artifacts/reports/sheet-drift.csv`, which
    // the second run overwrote. It overwrote it because BOTH runs were green on the
    // list pages and `archiveIfNotClean` keeps a run only when something failed.
    // This record is written for every run that notifies, so it is where the four
    // numbers survive.
    const run = runOf([resultOf({ id: 'a', title: 'Tax › TAX-001 list loads' })]);
    run.sheetDrift = {
      match: 104,
      phrasing: 9,
      narrower: 7,
      real: 14,
      modules: 19,
      byModule: [{ module: 'Tax', counts: { match: 6, phrasing: 0, narrower: 0, real: 2 } }],
    };
    const record = describeRunForHistory(run, 'ecom', 'qa', '@smoke');
    expect(record.sheetDrift).toEqual({ match: 104, phrasing: 9, narrower: 7, real: 14 });
    // The per-module rows are NOT carried: the detail belongs in sheet-drift.csv,
    // and a kept history of every column name of every module is how a directory
    // becomes unreadable. The totals are enough to SEE a change.
    expect(JSON.stringify(record)).not.toContain('byModule');

    // ABSENT, not zeroed, when nothing classified any columns — `{match:0,…}` reads
    // as a sheet that matched nothing, which is the opposite of "nobody looked".
    const nothing = describeRunForHistory(
      runOf([resultOf({ id: 'a', title: 'Tax › TAX-001 list loads' })]),
      'ecom',
      'qa',
      '@smoke',
    );
    expect('sheetDrift' in nothing).toBe(false);
  });

  test('B12: the attachment line says which of the three states this run is in', () => {
    // wrong: claiming an attachment that a size limit dropped. A manager clicking a
    // paperclip that is not there is the specific failure the 10 MB check exists for,
    // so the three cases get three sentences rather than one hedge.
    const run = runOf([resultOf({ id: 't1', title: 'A › b' })]);
    expect(renderReportEmailHtml(inputOf(run, { reportZipName: 'r.zip' }))).toContain(
      'as <strong>r.zip</strong>',
    );
    expect(
      renderReportEmailHtml(inputOf(run, { reportZipName: 'r.zip', reportZipTooLarge: true })),
    ).toContain('not attached');
    expect(renderReportEmailHtml(inputOf(run))).toContain('No report archive was attached');

    /**
     * ALL THREE STATES IN THE PLAIN-TEXT RENDERING TOO.
     *
     * Added after reading a preview of a real run: the text footer's `else if`
     * simply ended, so a reader of that document learned nothing from a mail
     * with no attachment — and "no attachment" and "the mail forgot to say" are
     * two readings of one silence. Every assertion above was green throughout,
     * because all three only looked at the HTML.
     */
    expect(renderReportEmailText(inputOf(run, { reportZipName: 'r.zip' }))).toContain('as r.zip');
    expect(
      renderReportEmailText(inputOf(run, { reportZipName: 'r.zip', reportZipTooLarge: true })),
    ).toContain('NOT attached');
    expect(renderReportEmailText(inputOf(run))).toContain('No report archive was attached');
  });

  test('B34: the footer names what IS attached, and says the traces are not', () => {
    // wrong: "Full Playwright report attached", which is what it said — and that
    // has been untrue since the notify allowlist, because the report's `data/`
    // directory holds every attachment a run produced and a trace carries request
    // headers and a live session token. A reader told "full report" either goes
    // looking for a trace that is not there, or assumes one is and that emailing
    // it was fine. Asserted in BOTH renderings, because a plain-text reader gets
    // a different document and the same claim has to hold in it.
    const run = runOf([resultOf({ id: 't1', title: 'A › b' })]);
    for (const body of [
      renderReportEmailHtml(inputOf(run, { reportZipName: 'r.zip' })),
      renderReportEmailText(inputOf(run, { reportZipName: 'r.zip' })),
    ]) {
      expect(body).toContain('Attached: run summary (results, CSVs, screenshots)');
      expect(body).toContain(
        'Traces and the Playwright HTML report stay on the run machine for security.',
      );
      expect(body).not.toContain('Full Playwright report');
    }
  });

  test('B35: the application and environment are the DISPLAY names, from the target', () => {
    // wrong: the slug and the key, which is what it was — a mail headed "ecom ·
    // ecom" says the same word twice and answers neither question. This fixture
    // discriminates because the labels differ from both the slug and the key in
    // every character: under the old behaviour none of the four assertions below
    // could pass, and under a reversed lookup the two would swap.
    const labelled = runOf([resultOf({ id: 't1', title: 'A › b' })]);
    labelled.target = describeTarget('ecom', 'https://synergystore.example.test', 'ecom', {
      applicationName: 'Ecom ERP',
      environmentLabel: 'dev',
    });
    const html = renderReportEmailHtml(
      inputOf(labelled, {
        application: 'ecom',
        environment: 'ecom',
        baseUrl: 'https://synergystore.example.test',
      }),
    );
    expect(html).toContain('<strong>Ecom ERP</strong>');
    expect(html).toContain('<strong>dev</strong>');
    expect(html).toContain('synergystore.example.test');
    // The ENVIRONMENT IS SAID ONCE: the title line carries the application and the
    // verdict, and the environment belongs to its own row beside the host that
    // proves it. `<strong>ecom</strong>` would mean the slug came through.
    expect(html).not.toContain('<strong>ecom</strong>');

    // THE SILENT CASE (§W): a target with no labels falls back to the slug and the
    // key rather than rendering a blank or the word "undefined". Same renderer,
    // same assertions inverted — which is what makes the first half a reading of
    // the target and not a constant.
    const bare = renderReportEmailHtml(inputOf(runOf([resultOf({ id: 't1', title: 'A › b' })])));
    expect(bare).toContain('<strong>ecom</strong>');
    expect(bare).toContain('<strong>qa</strong>');
    expect(bare).not.toContain('undefined');

    /**
     * THE HALF-LABELLED CASE: an application name and NO environment label.
     *
     * Added because a mutation survived without it. The two labels are read by
     * two one-line functions a few lines apart, and an environment falling back
     * to `applicationName` — a plausible slip in either direction — was
     * unobservable: every fixture either set both or set neither, so no input
     * could tell the two lookups apart.
     *
     * This fixture discriminates because the environment's fallback (`qa`) and
     * the application's label (`Ecom ERP`) are different strings, so a crossed
     * lookup renders `Environment: Ecom ERP` and this assertion fails.
     */
    const halfRun = runOf([resultOf({ id: 't1', title: 'A › b' })]);
    halfRun.target = describeTarget('qa', 'https://qa.example.test', 'ecom', {
      applicationName: 'Ecom ERP',
    });
    const half = renderReportEmailHtml(inputOf(halfRun));
    expect(half).toContain('<strong>Ecom ERP</strong>');
    expect(half).toContain('<strong>qa</strong>');
    expect(renderReportEmailText(inputOf(halfRun))).toContain(
      'Environment  : qa · qa.example.test',
    );

    // And the plain-text rendering says the same thing, since it is a different
    // document built from the same input.
    const text = renderReportEmailText(
      inputOf(labelled, {
        application: 'ecom',
        environment: 'ecom',
        baseUrl: 'https://synergystore.example.test',
      }),
    );
    expect(text).toContain('Application  : Ecom ERP');
    expect(text).toContain('Environment  : dev · synergystore.example.test');
  });

  test('B36: the pass rate carries its unit, so it cannot be read as a count', () => {
    // wrong: a bare "75" in a row of tiles reading Tests 4, Passed 3, Failed 1 —
    // the nearest thing it could be mistaken for is a number of tests, and 75
    // beside 4 is the kind of number somebody queries a week later. This fixture
    // discriminates because the rate (75) differs from every count in the run (4,
    // 3, 1, 0), so a tile printed without the unit would be a string this
    // assertion cannot find.
    const run = runOf([
      resultOf({ id: 't1', title: 'A › a' }),
      resultOf({ id: 't2', title: 'A › b' }),
      resultOf({ id: 't3', title: 'A › c' }),
      resultOf({ id: 't4', title: 'A › d', outcome: TestOutcome.Failed }),
    ]);
    expect(run.summary!.passRate).toBe(75);
    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('Pass rate');
    expect(html).toContain('>75%<');
  });

  test('B37: infrastructure tests are out of the counts and the module table, and the mail says so', () => {
    // wrong: counting them. A four-case suite was headed "Tests 6" with
    // `live-setup` as a module, because the two setup tests are real tests in
    // run.json. This fixture discriminates because the setup project contributes
    // 2 of the 6 results and its own module row — under the old behaviour total
    // would be 6, `modules.length` 2 and the word `live-setup` present.
    const run = setupRun();
    expect(run.results).toHaveLength(4);
    expect(run.summary!.total, 'run.json still counts every test').toBe(4);

    const html = renderReportEmailHtml(inputOf(run));
    // Two cases, not four.
    expect(html).toContain('>2<');
    expect(html).toContain('By module (1)');
    expect(html).not.toContain('live-setup ›');
    expect(html).toContain('Every execution (2)');
    // AND IT SAYS SO, in the place a reader would otherwise have to guess: a count
    // that excludes something names it, the same rule as the static-assets line.
    expect(html).toContain('Setup: 2 infrastructure check(s) passed (live-setup)');
    expect(html).toContain('not counted above');
    /**
     * THE DURATION IS THE RUN'S, NOT THE SUM OF THE TESTS KEPT.
     *
     * Added because a mutation survived without it: recomputing `durationMs`
     * alongside the counts turns the Duration row into 2.4s — the two kept
     * results at 1.2s each — for a run that took 2m 10s. Excluding a test from a
     * count does not give its time back, and the wall clock is the number a
     * reader compares with the last run.
     *
     * This fixture discriminates because the recorded 130s and the sum of the
     * kept durations differ by two orders of magnitude.
     */
    expect(html).toContain('2m 10s');
    expect(html).not.toContain('2.4s');
    // run.json is untouched — the exclusion is a rendering, not a deletion.
    expect(run.results.filter((r) => r.project === 'live-setup')).toHaveLength(2);
    expect(renderReportEmailText(inputOf(run))).toContain('Setup: 2 infrastructure check(s)');
  });

  test('B38: a FAILING infrastructure check is never hidden', () => {
    // wrong: excluding it anyway. The exclusion would then be a filter that can
    // remove a failing row, and the one run where the scaffolding broke would be
    // the one whose mail said nothing about it. §AC: ambiguity resolves toward
    // refusal. This is the discriminating half of B37 — same fixture, one
    // infrastructure outcome flipped, and every assertion comes out the other way.
    const run = setupRun(TestOutcome.Failed);

    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('By module (2)');
    expect(html).toContain('live-setup');
    expect(html).toContain('Every execution (4)');
    expect(html).toContain('did NOT pass');
    expect(html).toContain('the kit has not been modified');
    expect(html).not.toContain('not counted above');
    // The counts are the whole run's again: 4 tests, 1 failed.
    expect(renderReportEmailText(inputOf(run))).toContain('3/4 passed, 1 failed');
  });

  test('B39: a run that never recorded its setup projects is rendered exactly as before', () => {
    // wrong: guessing from the project name — treating anything called `live-setup`
    // or matching /setup/ as infrastructure. Every run.json written before the
    // reporter derived the list would then be re-interpreted by a renderer, which
    // is the opposite of the three states. This fixture discriminates because the
    // results ARE from a project named `live-setup`: under a name-based guess the
    // counts would drop to 2 and the sentence would appear.
    const run = setupRun();
    delete run.setupProjects;
    const html = renderReportEmailHtml(inputOf(run));
    expect(html).toContain('By module (2)');
    expect(html).toContain('Every execution (4)');
    expect(html).not.toContain('Setup:');
    // And `[]` is not `undefined`: a run that derived the list and found none says
    // nothing either, because it has nothing to say about scaffolding.
    run.setupProjects = [];
    expect(renderReportEmailHtml(inputOf(run))).not.toContain('Setup:');
  });

  test('B13: HTML in a test title is escaped, not rendered', () => {
    // wrong: a test named `<img src=x onerror=...>` becomes markup in a mail sent to
    // a manager. Test titles come from a repo and error messages from an application
    // under test, so neither is trusted input to a document.
    const html = renderReportEmailHtml(
      inputOf(
        runOf([
          resultOf({
            id: 't1',
            title: 'A › <img src=x onerror="alert(1)">',
            outcome: TestOutcome.Failed,
            error: { message: '<script>alert(2)</script>' },
          }),
        ]),
      ),
    );
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>alert(2)');
    expect(html).toContain('&lt;img src=x');
    expect(html).toContain('&lt;script&gt;alert(2)');
  });

  test('B14: errorHeadline takes the first NON-EMPTY line and bounds its length', () => {
    // wrong: taking `split('\n')[0]`, which is the empty string for the many
    // Playwright messages that begin with a blank line — so the one line a reader
    // scans for would be missing exactly when there is an error to read.
    expect(errorHeadline('\n\nexpect(received).toBe(expected)\n  at foo')).toBe(
      'expect(received).toBe(expected)',
    );
    expect(errorHeadline(undefined)).toBeNull();
    expect(errorHeadline('   \n  ')).toBeNull();
    // BOUNDED AND MARKED, asserted as the property rather than the arithmetic: the
    // first draft said 300 and the answer is 298 (297 characters plus the ellipsis),
    // which is a fact about the slice and not about the requirement. A length
    // assertion that has to be recomputed whenever the limit moves is a test of the
    // constant.
    const long = errorHeadline('x'.repeat(400))!;
    expect(long.length).toBeLessThanOrEqual(300);
    expect(long.endsWith('…')).toBe(true);
    // And a line UNDER the limit is not truncated, or the bound could be anything.
    expect(errorHeadline('x'.repeat(50))).toBe('x'.repeat(50));
  });
});
