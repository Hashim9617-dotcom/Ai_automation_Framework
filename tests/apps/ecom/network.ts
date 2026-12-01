import { writeFileSync } from 'node:fs';
import { NETWORK_ATTACHMENT } from '@aitp/reporting-engine';
import { classifyOrigin, type RequestOrigin } from '@aitp/shared';
import { matchKnownFinding, type KnownFinding } from './known-findings';
import type { BrowserContext, Request, Response, TestInfo } from '@playwright/test';

/**
 * EVERY APPLICATION REQUEST THIS RUN MADE, and the two guards over it.
 *
 * ## What is recorded, and what is deliberately not
 *
 * Method, path, status, duration. **The query string is dropped entirely** and no
 * body is ever read. A query carries filter values and ids from a live system, and
 * this record is attached to a test result that travels into a report and an email
 * — so the one place a record value could leak is closed by not reading it rather
 * than by redacting it afterwards.
 *
 * ## The non-GET guard is the SECOND layer, not the first
 *
 * The Drawer component refuses to click a submit control, which PREVENTS a write.
 * This DETECTS one — after the request has been sent, which on a shared development
 * environment is after the damage. It is here because prevention by allowlist can
 * only cover the controls somebody thought of: a form that submits on Enter, an
 * auto-save, a background PATCH. Those are exactly what this catches and the
 * component cannot.
 *
 * Both layers, because either alone has a hole the other closes.
 */

/** One request, reduced to what can safely be kept. */
export interface RecordedRequest {
  method: string;
  /** Path only. The query string is never recorded — it carries live values. */
  path: string;
  status: number;
  durationMs: number;
  /**
   * What the browser asked for — `xhr`, `fetch`, `script`, `stylesheet`, …
   *
   * Recorded because the API table is about the API: the browser already knows
   * whether a request was a backend call or a bundle, and asking it is the
   * structural answer where a path-suffix list is a guess (`trafficKindOf`).
   */
  resourceType: string;
  /** The page origin, a DECLARED API origin, or anybody else's. */
  origin: RequestOrigin;
  /** `origin !== 'third-party'` — what the guards below have always meant. */
  sameOrigin: boolean;
}

export interface NetworkRecord {
  requests: RecordedRequest[];
  /** Requests that matched a declared known finding, with the id they matched. */
  knownFindings: Array<{ id: string; request: RecordedRequest }>;
  /** Count by status code, for the per-run summary. */
  byStatus: Record<string, number>;
  /** Non-GET requests to the app that were NOT allowlisted. Any entry fails a test. */
  writeAttempts: RecordedRequest[];
  /** 5xx responses. Any entry fails a test. */
  serverErrors: RecordedRequest[];
  /** 4xx responses that are not allowlisted. Any entry fails a test. */
  clientErrors: RecordedRequest[];
}

/**
 * The ONLY non-GET requests a read-only run may make, and why each is permitted.
 *
 * Both are the sign-in itself. Logging in is a write — it mints a session — and it
 * is the one write this suite cannot avoid, because every page needs a session. The
 * list is deliberately two entries long and matched on the PATH, so a POST to any
 * business endpoint is a failure however it was triggered.
 *
 * It is an ALLOWLIST: an unrecognised non-GET request fails rather than passes
 * (§AC). A denylist of business endpoints would be fail-open against the first
 * endpoint nobody thought of.
 */
export const ALLOWED_NON_GET = [
  {
    /**
     * BOTH ORDERINGS, because the first one was written from imagination.
     *
     * `/api/auth/login` was a guess at the shape, and it never matched: Ecom's
     * real sign-in is `POST https://api.aitalkx.com/auth/api/Auth/login`, which
     * puts `auth` BEFORE `api`. It went unnoticed for as long as the guard
     * skipped that origin entirely — the rule was never reached, so its being
     * wrong cost nothing and showed nothing. Declaring the API origin is what
     * made it matter, which is the §V shape: the moment safety moves to B, the
     * part of A nobody exercised becomes load-bearing.
     */
    test: (path: string) =>
      /\/api\/auth\/(login|callback|session|token)\b/i.test(path) ||
      /\/auth\/api\/auth\/(login|callback|session|token)\b/i.test(path),
    why: 'the sign-in itself — it mints a session, and every page needs one',
  },
  {
    test: (path: string) => /\/(login|signin|sign-in)\/?$/i.test(path),
    why: 'the login form post, for an app that posts to the page rather than to an API',
  },
] as const;

/**
 * 4xx responses that do not fail a run, with the reason each is tolerated.
 *
 * Short on purpose and each entry is a fact about this application rather than a
 * convenience. A 404 on a business endpoint is a finding; a 401 on a probe the app
 * makes before it has a session is not.
 */
export const ALLOWED_4XX = [
  {
    test: (r: RecordedRequest) => r.status === 401 && /\/api\/auth\//i.test(r.path),
    why: 'the app probes its own session endpoint before signing in; a 401 there is the answer',
  },
  {
    test: (r: RecordedRequest) =>
      r.status === 404 && /\.(png|jpg|svg|ico|woff2?|map)$/i.test(r.path),
    why: 'a missing static asset is a cosmetic defect, not a smoke failure',
  },
] as const;

/**
 * Console messages that do not fail a run.
 *
 * Deliberately almost empty. A console error on a list page usually IS the finding
 * — the sheet's own list-load cases say "no console errors are logged" — so an
 * allowlist here is admitting something, and each entry says what.
 */
export const ALLOWED_CONSOLE = [
  {
    test: (text: string) => /favicon/i.test(text),
    why: 'a missing favicon is cosmetic and is reported by the browser, not by the app',
  },
  {
    test: (text: string) => /ResizeObserver loop/i.test(text),
    why: 'a benign browser notice from a resize-aware grid; it is not an application error',
  },
  {
    /**
     * The browser's generic line for a request that failed. It carries NO
     * information the network record lacks — no URL, no origin, no method — and
     * the record has already judged that request by origin and status.
     *
     * Measured on 2026-11-18: every module page produced this, from three
     * CROSS-ORIGIN storefront calls (`ecommapi.aitalkx.com` — cart, profile,
     * wishlist) returning 403 for an admin account. They are a real observation
     * about the application and they are reported as a `third-party-4xx`
     * annotation; they are not a failure of the module page, and the network
     * guard already declines to fail on another origin's status codes.
     *
     * Allowlisting the console line while REPORTING the requests keeps the two
     * halves honest: the duplicate is dropped and the finding is not.
     */
    test: (text: string) => /^Failed to load resource/i.test(text),
    why:
      'a duplicate of a request the network record already judged by origin and status; ' +
      'the record is the authority and this line adds nothing',
  },
] as const;

const pathOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    // PATH ONLY. The query is dropped before anything is stored, so a filter value
    // or a record id never enters the record at all.
    return parsed.pathname;
  } catch {
    return url;
  }
};

/**
 * Starts recording, and returns the record the test will assert on.
 *
 * `appOrigin` is PASSED IN rather than read from the environment here, so a test
 * decides what "the application" means and nothing in this module reads ambient
 * state (§AJ). Third-party requests — fonts, analytics — are recorded with
 * `sameOrigin: false` and are never a failure: they are not this application's
 * behaviour, and failing on them would make the suite a monitor for somebody
 * else's CDN.
 */
/** What the three guards make of one recorded request. */
export interface RequestVerdict {
  writeAttempt: boolean;
  serverError: boolean;
  clientError: boolean;
  /** The declared defect this request is already known to be, if any. */
  knownFinding: KnownFinding | null;
}

/**
 * THE JUDGEMENT, as a pure function over one request.
 *
 * Extracted from the `context.on('response')` handler it used to live inside,
 * and the reason is the one CLAUDE.md calls the nastier species: a guard that
 * sits where no test can reach it. Inside the handler the only way to try a POST
 * to the application's API was to have a browser make one against a live system
 * — so the rules were correct, ran on every call, and would have read as working
 * forever. Out here a test hands it the failing case directly.
 *
 * The origin gate is FIRST and it is the whole point of this batch: a request to
 * anybody else's service is not this application's behaviour, and failing on one
 * would make the suite a monitor for somebody's CDN. What changed is which
 * requests get past that gate — `sameOrigin` now means "the page origin or a
 * DECLARED API origin" rather than "the page origin".
 */
export function judgeRequest(
  entry: RecordedRequest,
  known: ReadonlyArray<KnownFinding> = [],
): RequestVerdict {
  const none: RequestVerdict = {
    writeAttempt: false,
    serverError: false,
    clientError: false,
    knownFinding: null,
  };
  if (!entry.sameOrigin) return none;

  const isRead = entry.method === 'GET' || entry.method === 'HEAD' || entry.method === 'OPTIONS';
  const writeAttempt = !isRead && !ALLOWED_NON_GET.some((rule) => rule.test(entry.path));
  const serverError = entry.status >= 500;
  const clientError =
    entry.status >= 400 && entry.status < 500 && !ALLOWED_4XX.some((rule) => rule.test(entry));

  /**
   * A KNOWN FINDING MAY EXCUSE A STATUS. IT MAY NEVER EXCUSE A WRITE.
   *
   * The whole point of this suite is that it does not write into an environment
   * QA, BA and developers share, and a configuration file that could turn a POST
   * into a thing somebody had already signed off is a hole with a review process
   * in front of it — which is the kind that gets used at five o'clock. A status
   * code is an observation; a write is an action, and no file gets to pre-approve
   * one. So the known-finding lookup happens only when there is no write attempt,
   * and `writeAttempt` is returned unchanged either way.
   */
  const knownFinding =
    !writeAttempt && (serverError || clientError) ? matchKnownFinding(entry, known) : null;

  return {
    writeAttempt,
    serverError: serverError && knownFinding === null,
    clientError: clientError && knownFinding === null,
    knownFinding,
  };
}

export function recordNetwork(
  context: BrowserContext,
  pageOrigin: string,
  apiOrigins: ReadonlyArray<string> = [],
  known: ReadonlyArray<KnownFinding> = [],
): NetworkRecord {
  const record: NetworkRecord = {
    requests: [],
    knownFindings: [],
    byStatus: {},
    writeAttempts: [],
    serverErrors: [],
    clientErrors: [],
  };
  const started = new WeakMap<Request, number>();

  context.on('request', (request: Request) => started.set(request, Date.now()));

  context.on('response', (response: Response) => {
    const request = response.request();
    const url = request.url();
    const path = pathOf(url);
    /**
     * THREE ORIGINS, and the middle one is why this changed.
     *
     * `sameOrigin: originOf(url) === appOrigin` answered "is this the page's own
     * host", and on Ecom that is NO for the application's real backend — its own
     * `/config.json` declares `AUTH_API_URL` and `ADMIN_API_URL` on a different
     * host. Every guard below starts with `if (!entry.sameOrigin) return;`, so
     * the read-only guarantee, the 5xx check and the 4xx check did not cover the
     * API at all, while the report said "Write attempts to the application: 0".
     *
     * `sameOrigin` is now `origin !== 'third-party'`, which is the question those
     * guards were always asking.
     */
    const origin = classifyOrigin(url, pageOrigin, apiOrigins);
    const entry: RecordedRequest = {
      method: request.method(),
      path,
      status: response.status(),
      durationMs: Date.now() - (started.get(request) ?? Date.now()),
      resourceType: request.resourceType(),
      origin,
      sameOrigin: origin !== 'third-party',
    };
    record.requests.push(entry);
    record.byStatus[String(entry.status)] = (record.byStatus[String(entry.status)] ?? 0) + 1;

    const verdict = judgeRequest(entry, known);
    if (verdict.writeAttempt) record.writeAttempts.push(entry);
    if (verdict.serverError) record.serverErrors.push(entry);
    if (verdict.clientError) record.clientErrors.push(entry);
    if (verdict.knownFinding) {
      record.knownFindings.push({ id: verdict.knownFinding.id, request: entry });
    }
  });

  return record;
}

/** A one-line-per-code summary, for the report and the mail. */
export function summariseStatuses(record: NetworkRecord): string {
  const entries = Object.entries(record.byStatus).sort(([a], [b]) => Number(a) - Number(b));
  return entries.length === 0
    ? '(no responses)'
    : entries.map(([code, n]) => `${code}:${n}`).join(' ');
}

/**
 * Attaches a run's network record AS A FILE. The one place it is written.
 *
 * ## Why a file and not `body:`
 *
 * It was `body:`, so Playwright stored the JSON inside its own report and the
 * platform's `run.json` recorded `path: "inline"`. The data was then unreachable
 * from `run.json`: the run-level question a report and a mail ask — how many 5xx,
 * and where — could not be answered at all, while 62 tests each "attached" their
 * answer. Measured on 2026-11-18 by trying to read it back and finding nothing.
 *
 * ## Why ONE function for both call sites
 *
 * There were two: the passing path attached one way and the failing path another,
 * and the failing path is the one whose record matters most. Two attach calls is
 * two spellings of the name and two decisions about file-versus-body, and a drifted
 * copy reads exactly like a correct one (§AE). `NETWORK_ATTACHMENT` is imported
 * from the reporter that AGGREGATES it, so the writer and the reader cannot
 * disagree about the name either.
 *
 * Written into `testInfo.outputPath`, the per-test directory Playwright already
 * manages and cleans, so this adds no lifecycle of its own.
 */
export async function attachNetworkRecord(
  record: NetworkRecord,
  testInfo: TestInfo,
): Promise<void> {
  const file = testInfo.outputPath(NETWORK_ATTACHMENT);
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        summary: summariseStatuses(record),
        counts: record.byStatus,
        total: record.requests.length,
        requests: record.requests,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  await testInfo.attach(NETWORK_ATTACHMENT, { path: file, contentType: 'application/json' });
}

/**
 * Attaches the record and fails the test on anything the guards caught.
 *
 * The attachment happens FIRST, before any assertion, so a failing test still
 * carries the evidence that explains it. An assertion that threw before attaching
 * would leave the reader with a message and no way to see what preceded it.
 */
/**
 * ENFORCE, or merely REPORT.
 *
 * `enforce` is the default everywhere and `report` must be asked for, because a
 * mode that silently stops failing is the one thing worse than no guard. A
 * report-only run says so in an ANNOTATION on every test, so a green run under
 * it can never be mistaken for a guarded one by somebody reading the report
 * afterwards — the mode has to be visible in the artifact, not only in the
 * command somebody typed an hour ago.
 *
 * It exists for one job: declaring a new API origin turns traffic that was
 * invisible into traffic that is judged, and finding out what that judges BEFORE
 * it can fail a run is how the decision gets made with evidence instead of a
 * guess.
 */
export type NetworkGuardMode = 'enforce' | 'report';

export async function assertNetworkClean(
  record: NetworkRecord,
  testInfo: TestInfo,
  consoleErrors: string[],
  mode: NetworkGuardMode = 'enforce',
  options: {
    /**
     * This test's writes are judged by a NARROWER rule somewhere else.
     *
     * Set only for a `@write` test, where `write.spec.ts` checks every non-GET
     * against the module's pinned create endpoint — POST only, that path only.
     * That is stricter than "no non-GET at all", so skipping the blanket check
     * here removes nothing. Everything else this function asserts still runs.
     */
    writesJudgedElsewhere?: boolean;
  } = {},
): Promise<void> {
  /**
   * A FILE, not an inline body — and that is the whole point of this call.
   *
   * It was `body:`, so Playwright stored the JSON inside its own report and the
   * platform's `run.json` recorded `path: "inline"`. The data was then unreachable
   * from `run.json`: the run-level question a report and a mail ask — how many 5xx,
   * and where — could not be answered at all, while 62 tests each "attached" their
   * answer. Measured on 2026-11-18 by trying to read it back and finding nothing.
   *
   * Written into `testInfo.outputPath`, which is the per-test directory Playwright
   * already manages and cleans, so this adds no lifecycle of its own.
   */
  await attachNetworkRecord(record, testInfo);

  /**
   * THIRD-PARTY 4xx ARE REPORTED, not failed on and not hidden.
   *
   * They are not this application's status codes, so failing on them would make
   * the suite a monitor for somebody else's service. But dropping them silently
   * would lose a real observation — on Ecom every admin page calls the storefront
   * API for a cart, a profile and a wishlist the admin account does not have, and
   * each returns 403. That is worth telling the Ecom team, once, per run.
   */
  const thirdPartyErrors = record.requests.filter((r) => !r.sameOrigin && r.status >= 400);
  if (thirdPartyErrors.length > 0) {
    const distinct = [...new Set(thirdPartyErrors.map((r) => `${r.status} ${r.method} ${r.path}`))];
    testInfo.annotations.push({
      type: 'third-party-4xx',
      description:
        `${thirdPartyErrors.length} failed request(s) to another origin, not failed on: ` +
        distinct.join(', '),
    });
  }

  /**
   * KNOWN FINDINGS ARE REPORTED ON EVERY RUN THEY OCCUR IN.
   *
   * This annotation is the entire difference between a known finding and an
   * allowlist entry. An allowlisted status disappears; this one is counted, named
   * by id, and travels into `run.json` and the mail — so an application defect
   * somebody decided not to fail on stays something somebody can still see.
   */
  if (record.knownFindings.length > 0) {
    const counts = new Map<string, number>();
    for (const hit of record.knownFindings) {
      counts.set(hit.id, (counts.get(hit.id) ?? 0) + 1);
    }
    testInfo.annotations.push({
      type: 'known-finding',
      description: [...counts.entries()].map(([id, n]) => `${id}×${n}`).join(', '),
    });
  }

  const problems: string[] = [];
  if (record.writeAttempts.length > 0 && options.writesJudgedElsewhere !== true) {
    problems.push(
      `READ-ONLY VIOLATION: ${record.writeAttempts.length} non-GET request(s) reached the ` +
        `application — ${record.writeAttempts.map((r) => `${r.method} ${r.path}`).join(', ')}. ` +
        'This suite must not write to a shared development environment. The Drawer component ' +
        'refuses submit-shaped controls, so a write that got here came from something else: a ' +
        'form submitting on Enter, an auto-save, or a background request.',
    );
  }
  if (record.serverErrors.length > 0) {
    problems.push(
      `${record.serverErrors.length} server error(s): ` +
        record.serverErrors.map((r) => `${r.status} ${r.method} ${r.path}`).join(', '),
    );
  }
  if (record.clientErrors.length > 0) {
    problems.push(
      `${record.clientErrors.length} unexpected 4xx: ` +
        record.clientErrors.map((r) => `${r.status} ${r.method} ${r.path}`).join(', '),
    );
  }
  const unexpectedConsole = consoleErrors.filter(
    (text) => !ALLOWED_CONSOLE.some((rule) => rule.test(text)),
  );
  if (unexpectedConsole.length > 0) {
    problems.push(
      `${unexpectedConsole.length} console error(s): ` +
        unexpectedConsole.map((text) => text.slice(0, 160)).join(' | '),
    );
  }

  if (problems.length === 0) return;

  if (mode === 'report') {
    /**
     * The findings go into the RECORD, not into the verdict.
     *
     * Annotated even when there is nothing to report would be wrong in the other
     * direction — a reader could not tell "report mode, nothing found" from
     * "enforce mode, nothing found" — so the mode is stated by the fixture on
     * every test and the findings are stated here only when there are some.
     */
    testInfo.annotations.push({
      type: 'network-guard-would-fail',
      description: problems.join(' | '),
    });
    return;
  }

  throw new Error(problems.join('\n'));
}
