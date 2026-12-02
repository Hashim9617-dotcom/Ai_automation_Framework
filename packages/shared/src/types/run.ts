import { z } from 'zod';
import type { RequestOrigin, TrafficTally } from './network-endpoints';
import type {
  AccessibilityTreeSnapshot,
  DomSnapshot,
  HealingGateVerdict,
  HealingProposal,
} from './ai';
import type { DriftCounts } from '../authored/sheet-drift';
import type { LocatorResolution } from './locator';
import type { RunTarget } from '../command/target';

/** Lifecycle of a single execution request (one "run" = one suite invocation). */
export const RunStatus = {
  Queued: 'queued',
  Running: 'running',
  Passed: 'passed',
  Failed: 'failed',
  Cancelled: 'cancelled',
  Error: 'error',
} as const;
export type RunStatus = (typeof RunStatus)[keyof typeof RunStatus];

export const TestOutcome = {
  Passed: 'passed',
  Failed: 'failed',
  Skipped: 'skipped',
  TimedOut: 'timedOut',
  Flaky: 'flaky',
} as const;
export type TestOutcome = (typeof TestOutcome)[keyof typeof TestOutcome];

export const runRequestSchema = z.object({
  /** Human intent, e.g. "test complete employee registration flow". Optional for grep-based runs. */
  command: z.string().min(3).optional(),
  /**
   * Playwright `--grep` expression, e.g. `"@smoke"`.
   *
   * This value reaches a command line, so it was the subject of a live shell
   * injection: `RunnerService` spawned through a shell on Windows, where Node
   * concatenates arguments WITHOUT escaping them, and `POST /api/runs
   * {"grep": "@smoke & whoami"}` executed `whoami`.
   *
   * **The real fix is in `RunnerService`, which no longer uses a shell** — so
   * arguments are passed literally and no escaping or filtering is required for
   * safety. Boundary validation was tried first and does not work here: `|` is
   * both a shell metacharacter and regex alternation, and `CommandService` joins
   * every multi-test grep with it. There is no character set that admits the
   * legitimate values and excludes the dangerous ones.
   *
   * What remains is a bound and a control-character check — defence in depth for
   * a future caller that does reach a shell, and cheap either way. Deliberately
   * NOT a metacharacter blocklist, which would fail the same way.
   */
  grep: z
    .string()
    .max(500)
    .refine((value) => !/\p{Cc}/u.test(value), {
      message: 'grep may not contain control characters or newlines',
    })
    .optional(),
  /** Target environment key resolved against config/env/*.json. */
  environment: z.string().default('qa'),
  browsers: z.array(z.enum(['chromium', 'firefox', 'webkit'])).default(['chromium']),
  headed: z.boolean().default(false),
  workers: z.number().int().min(1).max(32).optional(),
  retries: z.number().int().min(0).max(5).optional(),
  /** Free-form metadata forwarded to reports and integrations (Jira key, build number...). */
  metadata: z.record(z.string()).default({}),
});
export type RunRequest = z.infer<typeof runRequestSchema>;

/**
 * How a failure is classified. This is the field that makes failure analytics
 * worth anything in Phase 4 — "37% of last month's failures were environment,
 * not product" is only answerable if every failure carries a category.
 */
export const FailureCategory = {
  ApplicationBug: 'application-bug',
  TestBug: 'test-bug',
  Environment: 'environment',
  TestData: 'test-data',
  Selector: 'selector',
  Flaky: 'flaky',
  Unknown: 'unknown',
} as const;
export type FailureCategory = (typeof FailureCategory)[keyof typeof FailureCategory];

export interface RootCauseAnalysis {
  /** One or two sentences a developer can act on. */
  rootCause: string;
  category: FailureCategory;
  /** 0..1. Below ~0.5 the report presents it as a guess, not a finding. */
  confidence: number;
  suggestedFix?: string;
  /** Exact lines from the evidence that led to the conclusion — keeps it checkable. */
  evidence: string[];
  analyzedBy: string;
  analyzedAt: string;
}

/**
 * Everything captured at the moment of failure. Collected by the execution
 * engine while the page is still alive, then carried in run.json so analysis can
 * happen later, out of band, without re-running anything.
 */
export interface FailureContext {
  consoleErrors?: string[];
  pageErrors?: string[];
  failedRequests?: string[];
  domSnapshot?: DomSnapshot;
  locatorTelemetry?: LocatorResolution[];
  /** One entry per exhausted-chain locator failure in this test — see docs/phase-2-healing.md. */
  healingGate?: HealingGateVerdict[];
  /** Present only if at least one entry above was eligible — the shared evidence `propose()` needs. */
  healingContext?: AccessibilityTreeSnapshot;
}

export interface TestStepResult {
  title: string;
  durationMs: number;
  error?: string;
}

export interface TestResult {
  id: string;
  title: string;
  file: string;
  project: string;
  tags: string[];
  outcome: TestOutcome;
  durationMs: number;
  retry: number;
  error?: {
    message: string;
    stack?: string;
    /** Filled by the AI root cause analyzer after the run. */
    rca?: RootCauseAnalysis;
  };
  /** Present on failures only — the evidence the analyzer consumes. */
  context?: FailureContext;
  steps: TestStepResult[];
  attachments: Array<{ name: string; path: string; contentType: string }>;
  /**
   * A test's own annotations, as the spec recorded them.
   *
   * ## Why this had to exist
   *
   * It did not, and the cost was measured: the Ecom smoke suite records
   * `sheet-drift`, `re-login`, `third-party-4xx`, `stepper` and
   * `list-layout-not-captured` as annotations, and the reporter dropped every one.
   * `run.json` therefore said nothing about them, so "sheet drift: 0" could not be
   * told from "nobody looked" — and a report built on `run.json` would have printed
   * the first while meaning the second. That is the confident-wrong-number shape
   * this repo keeps finding.
   *
   * OPTIONAL, and that is deliberate rather than lazy: every `run.json` written
   * before this field existed is still valid, and an absent `annotations` means
   * "written by a producer that did not record them" — which is a different
   * statement from `[]`, "this test had none". The three states stay three.
   */
  annotations?: TestAnnotation[];
}

/** One annotation a spec attached to its result. Playwright's own shape. */
export interface TestAnnotation {
  type: string;
  description?: string;
}

/** One endpoint that returned an error status, and how often. */
export interface FailingEndpoint {
  method: string;
  /** Path only. A query string carries record ids and filter values. */
  path: string;
  status: number;
  count: number;
  /** False for another service's origin, which is never this run's failure. */
  sameOrigin: boolean;
}

/**
 * The run's requests, split by WHOSE they are.
 *
 * App-origin and third-party are kept apart because they mean different things: a
 * 4xx from the application under test is a finding, and a 4xx from somebody else's
 * CDN is not. Totalling them would produce one number that answers neither
 * question — the same reason `failed` and `refused` are separate statuses here.
 */
/**
 * Sheet-drift totals for a run, overall and per module.
 *
 * `byModule` is sorted by `real` descending at the point of construction rather than
 * by whoever renders it, so the mail's "top 5 by real" and anything else that reads
 * this agree about which five. An ordering decided twice is an ordering that
 * disagrees eventually.
 */
export interface SheetDriftSummary extends DriftCounts {
  /** How many modules were classified at all, which bounds every number above. */
  modules: number;
  byModule: Array<{ module: string; counts: DriftCounts }>;
}

export interface RunNetworkSummary {
  /** Every response, including other origins'. */
  totalRequests: number;
  /** Count by status code, across every origin. */
  byStatus: Record<string, number>;
  /** Count by status code, application origin only. */
  appByStatus: Record<string, number>;
  /** Count by status code, other origins only. */
  thirdPartyByStatus: Record<string, number>;
  /** Non-GET requests to the application. For a read-only suite this must be 0. */
  appWriteAttempts: number;
  /** The five most frequent error-status endpoints, worst first. */
  topFailingEndpoints: FailingEndpoint[];
  /** How many test results contributed a record, so a 0 cannot read as "clean". */
  testsReporting: number;
  /**
   * The per-endpoint table, BOUNDED — or absent.
   *
   * Optional for the same reason the whole summary is: a run from before this
   * field existed, or one whose records could not be read, has none, and that is
   * not the same as a run that touched no endpoints. Absent means "not computed".
   *
   * The bound is documented on `RunEndpointSummary`, and `api-calls.csv` inside
   * the notify bundle carries every row with nothing capped.
   */
  endpoints?: RunEndpointSummary;
}

/** One endpoint, aggregated across every test that touched it. */
export interface EndpointRow {
  method: string;
  /** The path with the query dropped and id-like segments replaced by `:id`. */
  api: string;
  /**
   * The page origin, an origin the application declares as its API, or anybody
   * else's. Three, because the second was being counted as the third.
   */
  origin: RequestOrigin;
  /**
   * `origin !== 'third-party'`. Kept because it is the question the guards and
   * the app/third-party split were always asking, and because every archived
   * `run.json` has it.
   */
  sameOrigin: boolean;
  calls: number;
  /** Count per status code, e.g. `{ "200": 40, "304": 12 }`. */
  byStatus: Record<string, number>;
  /**
   * The modules that called it — possibly CAPPED. `moduleCount` is the authority
   * for how many there really were, so a capped list can never be mistaken for a
   * complete one.
   */
  modules: string[];
  moduleCount: number;
  /** The slowest single call to this endpoint, in milliseconds. */
  maxDurationMs: number;
}

/**
 * The bounded endpoint table as it reaches `run.json`.
 *
 * `total` and `shown` are both recorded because they answer different questions,
 * and `rows.length` answers only the second one.
 */
export interface RunEndpointSummary {
  /** How many distinct endpoints the run touched, before any cap. */
  total: number;
  /** How many of them are in `rows`. Equal to `total` when nothing was cut. */
  shown: number;
  rows: EndpointRow[];
  /**
   * THE REQUESTS THE TABLE LEAVES OUT, counted so nothing is merely hidden.
   *
   * `rows` is API traffic only from 2026-12-01 — xhr/fetch, or anything on an
   * origin the application declares as its API. Static assets and page loads are
   * tallied here instead, each with its status mix and its failing requests,
   * because a 404 on a font is a real finding and a table nobody reads is where
   * it used to live.
   *
   * OPTIONAL, and absent is a third state rather than zero: a `run.json`
   * archived before this existed cannot say how much it left out, and rendering
   * "static assets: 0" for one would be a measurement nobody took.
   */
  excluded?: {
    assets: TrafficTally;
    other: TrafficTally;
  };
}

/** One record a write run created, as the ledger remembers it. */
export interface CreatedRecordEntry {
  module: string;
  entity: string;
  /** The AUTO code typed into the code field — how it is found again. */
  code: string;
  name: string;
  createdId: string | null;
  /** The create endpoint, path only and never a query string. */
  endpoint: string | null;
  status: number | null;
  /** Whether an exact search of the grid found it afterwards. */
  verifiedInGrid: boolean;
  /**
   * Written straight from the network record, before anything judged it.
   *
   * A provisional row that SURVIVES into the report is the interesting case:
   * it means the test threw between the create landing and the record being
   * confirmed, so somebody has to go and look.
   */
  provisional?: boolean;
  /** What was typed, when the application stored something else. */
  typedCode?: string;
  at: string;
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  durationMs: number;
  passRate: number;
}

export interface Run {
  id: string;
  status: RunStatus;
  request: RunRequest;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: RunSummary;
  results: TestResult[];
  /**
   * What this run actually ran against: the environment KEY and the URL it
   * resolved to, recorded TOGETHER from one resolution (SEC-2 in
   * docs/security-findings.md). `request.environment` alone cannot show a
   * key that resolved somewhere it should not have — the label is exactly as
   * confident either way.
   *
   * Three states, because they call for different actions:
   *   - a RunTarget  -> recorded; an audit can compare the label to the URL
   *   - `null`       -> this producer knew about targets and was given none;
   *                     fix the config that constructs the reporter
   *   - absent       -> written before this field existed; unanswerable
   */
  target?: RunTarget | null;
  /**
   * The projects that exist to PREPARE this run rather than to test anything.
   *
   * `live-setup` signs in, checks kit integrity and asserts the environment was
   * named explicitly. Its two tests are real tests and belong in this file — they
   * are the proof the run was allowed to start — but in a mail a manager reads
   * they are two of six rows in "By module" for a suite with four cases, and the
   * module they are filed under is the name of a Playwright project.
   *
   * DERIVED, never listed (§AE): a project is infrastructure exactly when some
   * other project names it in `dependencies` or `teardown`. A hand-written list
   * here could change a verdict by dropping a row, so it may not be hand-written,
   * and a project renamed in `playwright.config.ts` cannot leave this stale.
   *
   * Three states:
   *   - a list    -> derived from the config this run was invoked with
   *   - `[]`      -> derived, and no project prepares another
   *   - absent    -> written before this field existed; nothing is excluded,
   *                  which is why the renderer reads it as "exclude nothing"
   *                  rather than guessing from a project name.
   */
  setupProjects?: string[];
  /**
   * What the run's requests did, aggregated across every test that recorded any.
   *
   * ## Why a run-level aggregate rather than per-test attachments alone
   *
   * The Ecom suite attaches a per-test `network.json`, and that was all there was.
   * Measured on 2026-11-18: those attachments were written with `body:` rather than
   * a file, so Playwright stored them inline, `run.json` recorded
   * `path: "inline"`, and the data was unreachable from `run.json` afterwards. The
   * run-level question — "how many 5xx did this run see, and where" — could not be
   * answered at all, which is exactly what a report and a mail need.
   *
   * OPTIONAL: a run with no instrumented tests has no network summary, and that is
   * not the same as a run that made no requests. Absent means "nothing recorded".
   */
  network?: RunNetworkSummary;
  /**
   * Sheet-drift totals, overall and per module.
   *
   * ONE SOURCE, two renderings. The classified rows produce both `sheet-drift.csv`
   * and this field, in the same pass over the same attachments — so the mail's
   * "real 23" and the CSV's 23 rows cannot disagree. The alternative considered and
   * rejected was parsing the counts back out of the per-module annotation's prose,
   * which would have made a human-readable sentence into a machine interface.
   *
   * OPTIONAL, for the same reason `network` is: a run where no spec classified any
   * columns has no drift summary, and that is not the same as a run whose sheet
   * matched perfectly. Absent means "nothing looked".
   */
  sheetDrift?: SheetDriftSummary;
  /**
   * RECORDS THIS RUN CREATED in the application under test.
   *
   * Absent for every read-only run, which is almost all of them — and absent is
   * not an empty list: a run that wrote nothing because it never could and a run
   * whose writes were not recorded are different, and only one of them is fine.
   *
   * Nothing deletes these. The list is the deliverable, so that removing them is
   * a step somebody approves rather than a loop pointed at a shared system.
   */
  createdRecords?: CreatedRecordEntry[];
  /** Relative paths under artifacts/ for html report, trace, video, log. */
  artifacts: Record<string, string>;
  error?: string;
  /**
   * Filled by an out-of-band pass (`pnpm heal`, docs/phase-2-healing.md),
   * never by the run itself — a failing test's outcome never depends on
   * this. `pnpm heal:review` reads and mutates this in place, same pattern
   * `pnpm rca` already uses for `TestResult.error.rca`.
   */
  healingProposals?: HealingProposal[];
}

export function emptySummary(): RunSummary {
  return { total: 0, passed: 0, failed: 0, skipped: 0, flaky: 0, durationMs: 0, passRate: 0 };
}

/**
 * Collapses per-attempt results down to one entry per distinct test id,
 * keeping the highest `retry` — the attempt that actually determined the
 * test's final outcome (Playwright retries in increasing order, and a test
 * that eventually passes after failing is reported as `flaky` only on that
 * last attempt). Exported so the counting rule has direct unit coverage
 * separate from a full reporter run.
 *
 * ## Why it lives beside `summarize` rather than in the reporter
 *
 * It was in `aitp-reporter.ts`, which no reader-facing renderer can import
 * without a circular dependency — so `notify/history.ts` restated the rule in
 * its own loop with a comment saying why, and the mail's own reader-facing
 * counts would have had to restate it a third time. A rule that both ends of a
 * pipeline must agree on is a rule that may exist once. Here it is reachable
 * from everything that needs it, and it depends on nothing but `TestResult`,
 * which is declared in this file.
 */
export function finalAttemptPerTest(results: TestResult[]): TestResult[] {
  const byId = new Map<string, TestResult>();
  for (const result of results) {
    const existing = byId.get(result.id);
    if (!existing || result.retry > existing.retry) byId.set(result.id, result);
  }
  return [...byId.values()];
}

export function summarize(results: TestResult[]): RunSummary {
  const summary = emptySummary();
  for (const result of results) {
    summary.total += 1;
    summary.durationMs += result.durationMs;
    switch (result.outcome) {
      case TestOutcome.Passed:
        summary.passed += 1;
        break;
      case TestOutcome.Flaky:
        summary.passed += 1;
        summary.flaky += 1;
        break;
      case TestOutcome.Skipped:
        summary.skipped += 1;
        break;
      default:
        summary.failed += 1;
    }
  }
  const executed = summary.total - summary.skipped;
  summary.passRate = executed === 0 ? 0 : Number(((summary.passed / executed) * 100).toFixed(2));
  return summary;
}
