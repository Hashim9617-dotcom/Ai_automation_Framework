import type { EndpointRow, RunEndpointSummary } from './run';

/**
 * WHAT THE RUN ASKED THE APPLICATION FOR, one row per endpoint.
 *
 * `summariseRunNetwork` answers "how many 403s were there"; this answers "which
 * endpoint, how often, from which modules, and how slow at worst". They are two
 * questions over one set of records, so they are two functions over one validated
 * shape rather than two passes that could disagree about what a request is.
 *
 * ## Three things are never in a row, and two of them are never even read
 *
 * - **No query string.** `tests/apps/ecom/network.ts` already drops it at
 *   recording time, and `templatePath` drops it again here. That is deliberate
 *   duplication: this module is what writes a file that leaves the machine, so it
 *   does not get to rely on an upstream promise. A query carries filter values and
 *   record ids from a live system.
 * - **No headers and no bodies.** Not recorded anywhere, so there is nothing to
 *   strip. An `Authorization` header is the obvious one; a `Set-Cookie` is the one
 *   people forget.
 * - **No id-like path segment.** `/api/tax/4821` and `/api/tax/4822` are one
 *   endpoint called twice, not two endpoints — and the number is a real record's
 *   identifier from a live customer system.
 */

/** One request, as the per-test attachment records it, plus its duration. */
export interface EndpointRequestInput {
  method?: unknown;
  path?: unknown;
  status?: unknown;
  sameOrigin?: unknown;
  durationMs?: unknown;
  /**
   * Which of the three origins this was, when the recorder classified it.
   *
   * ABSENT on every record written before an application declared its API
   * origins, and absent is NOT 'third-party': such a record genuinely only knew
   * two categories, so it degrades to `app` or `third-party` from `sameOrigin`
   * rather than being assigned a category it never had.
   */
  origin?: unknown;
  /**
   * Playwright's `request.resourceType()` — `xhr`, `script`, `stylesheet`, …
   *
   * ABSENT on every record written before 2026-12-01, and absent is NOT "a
   * static asset": such a record genuinely did not know, so `trafficKindOf`
   * answers `other` for it unless the origin settles the question.
   */
  resourceType?: unknown;
}

/**
 * WHAT KIND OF TRAFFIC A REQUEST WAS, so the API table is about the API.
 *
 * The table used to hold every response the run saw, which on this application
 * is mostly the shell's own bundles: content-hashed `.js` and `.css`, fonts,
 * icons. 18 rows for a four-test run, 3 of them API calls. A reader scanning for
 * "what did the application answer" has to find them first, and `api-calls.csv`
 * — the file that travels in the mail — carried the same mixture.
 *
 * ## `api` is two conditions, not one
 *
 * `xhr` and `fetch` are what a page uses to call a backend. The resource type
 * alone is not enough: a request to an origin the application DECLARES as its
 * API is API traffic whatever the browser labelled it, and that is the half that
 * matters here because Ecom's backend is on another host — the same finding that
 * made the read-only guards miss it entirely.
 *
 * ## `asset` is an enumeration of resource types, and `other` is the rest
 *
 * Deliberately not a path-suffix list. `.js` is a suffix a route can have, a
 * content-hashed bundle may not end in one, and the browser already knows what
 * it asked for — reading the structural answer instead of matching strings is
 * the same choice as the Unicode-category scan in `invisible-characters`.
 *
 * `other` is the honest bucket for a page navigation (`document`), a websocket,
 * and a record whose kind was never recorded. It is NOT folded into `asset`,
 * because a line reading "static assets: 12" that includes the page loads is a
 * confident wrong statement, and page loads are the requests somebody would ask
 * about next.
 */
export type TrafficKind = 'api' | 'asset' | 'other';

/** What a page uses to call a backend. */
const API_RESOURCE_TYPES = new Set(['xhr', 'fetch']);

/** What a browser downloads in order to render — js, css, fonts, images, media. */
const ASSET_RESOURCE_TYPES = new Set([
  'stylesheet',
  'image',
  'font',
  'script',
  'media',
  'texttrack',
  'manifest',
]);

export function trafficKindOf(entry: {
  resourceType?: unknown;
  origin: RequestOrigin;
}): TrafficKind {
  const type = typeof entry.resourceType === 'string' ? entry.resourceType : '';
  if (API_RESOURCE_TYPES.has(type)) return 'api';
  // A declared API origin is API traffic whatever the browser called it. Checked
  // SECOND so an explicit xhr/fetch is never reclassified, and BEFORE assets so a
  // script served from the API host is not counted as a bundle.
  if (entry.origin === 'api') return 'api';
  if (ASSET_RESOURCE_TYPES.has(type)) return 'asset';
  return 'other';
}

/**
 * The requests that are NOT in the table, counted rather than dropped.
 *
 * A count and a status mix, which is all a reader needs to know nothing is being
 * hidden — plus the FAILING ones in full, because "all 2xx/304" is the whole
 * claim and a 404 on a font is a real finding somebody should see.
 */
export interface TrafficTally {
  requests: number;
  byStatus: Record<string, number>;
  /** Every distinct failing request (4xx/5xx), templated, capped by the caller. */
  failures: Array<{ method: string; api: string; status: number; calls: number }>;
}

/** The three classes of one run's traffic: the table, and the two it leaves out. */
export interface TrafficSplit {
  /** The API table — `summariseEndpoints` over the API traffic only. */
  api: EndpointRow[];
  assets: TrafficTally;
  other: TrafficTally;
}

/** One test's records, with the module the reporter resolved for it. */
export interface EndpointTestInput {
  /** `null` when the title gave no module — never the string "null". */
  module: string | null;
  requests: ReadonlyArray<EndpointRequestInput>;
}

/**
 * HOW MANY ROWS REACH `run.json`, and why there is a cap at all.
 *
 * A content-hashed asset is a distinct path per build, and a run that visits 29
 * modules can produce several hundred rows. `run.json` is read by the API, parsed
 * by the Command Box and archived for every run, so it carries a bounded head and
 * `api-calls.csv` carries all of them.
 *
 * The cap is paired with `total` in `RunEndpointSummary`, never left to be
 * inferred from the array's length: "200 endpoints" and "the first 200 of 413" are
 * different facts, and a reader who cannot tell them apart will quote the wrong one.
 */
export const MAX_ENDPOINTS_IN_RUN_JSON = 200;

/**
 * How many module names a row names before it stops listing them.
 *
 * `moduleCount` carries the true number for the same reason `total` does above. An
 * endpoint every module calls is the common case here — the shell's own bundles —
 * and printing 29 names in a table cell helps nobody.
 */
export const MAX_MODULES_PER_ENDPOINT = 8;

/** The module name used in a row when the test's title gave none. */
export const UNKNOWN_MODULE = '(no module)';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALL_DIGITS = /^\d+$/;
const LONG_HEX = /^[0-9a-f]{16,}$/i;
/** An opaque token: long, mixed, and made only of the characters ids are made of. */
const TOKEN_SHAPED = /^[A-Za-z0-9_-]{12,}$/;

/**
 * Is this path segment an identifier rather than a name?
 *
 * An ALLOWLIST of id SHAPES, not a denylist of known-good words (§AC). The four
 * shapes, and what each is for:
 *
 *  - all digits — `/api/tax/4821`, the ordinary case
 *  - a GUID — `/api/runs/3f2a…`, the other ordinary case
 *  - 16+ hex characters — a digest used as an id
 *  - 12+ characters of `[A-Za-z0-9_-]` CONTAINING A DIGIT — an opaque token
 *
 * The last one is the one that earns its place, and the digit requirement is what
 * keeps it honest: `purchase-orders` is 15 characters of exactly those characters
 * and must survive, while `aBc123XyZ789Qq` must not. A human-written path segment
 * is a word; a generated one almost always carries a digit.
 *
 * It is deliberately not perfect, and the failure direction was chosen: a segment
 * this misses becomes its own row in a CSV, which is noise. A segment it wrongly
 * collapses merges two endpoints, which is a wrong number. Noise is the cheaper
 * mistake, so the rules are narrow.
 */
export function isIdLike(segment: string): boolean {
  if (ALL_DIGITS.test(segment)) return true;
  if (GUID.test(segment)) return true;
  if (LONG_HEX.test(segment)) return true;
  if (!TOKEN_SHAPED.test(segment)) return false;
  if (/\d/.test(segment)) return true;
  /**
   * A HYPHEN AND A CAPITAL TOGETHER, which no route name in this style has.
   *
   * The digit requirement above let a digit-free token through, and `Z6b`
   * caught it only by chance: its planted secret is `AITP-URL-SECRET-` plus
   * `Math.random().toString(36)`, which usually contains a digit and one run in
   * several does not. That run failed, and it was right to — the secret reached
   * `api-calls.csv` verbatim.
   *
   * A route segment is either lower-kebab (`purchase-orders`,
   * `goods-receipt-notes`) or PascalCase (`GetLovListByLovTypeCode`,
   * `ECommerceERP`). An opaque token is routinely both at once. Measured rather
   * than assumed: this clause flags ZERO of the 46 distinct path segments this
   * application has produced across every archived run, and catches the planted
   * secret with or without digits.
   *
   * It is still best effort, and the boundary is stated rather than implied: a
   * long, digit-free, single-case string in a path is indistinguishable from a
   * route name, and nothing here will redact one. The guarantees that do not
   * depend on shape are the ones worth leaning on — the query is dropped whole,
   * and headers and bodies are never read.
   */
  return segment.includes('-') && /[A-Z]/.test(segment);
}

/**
 * `/api/tax/4821?include=all` becomes `/api/tax/:id`.
 *
 * The query and fragment go first and unconditionally — before any segment is even
 * looked at — because everything after `?` is values, and a value is the one thing
 * this file exists to keep out of a report.
 */
export function templatePath(raw: string): string {
  const withoutQuery = raw.split('?')[0]!.split('#')[0]!;
  return withoutQuery
    .split('/')
    .map((segment) => (isIdLike(segment) ? ':id' : segment))
    .join('/');
}

interface Valid {
  method: string;
  path: string;
  status: number;
  sameOrigin: boolean;
  origin: RequestOrigin;
  durationMs: number;
  /** What the browser asked for, or `''` on a record written before it was kept. */
  resourceType: string;
}

/**
 * The three origins a request can have, and why two was not enough.
 *
 * `sameOrigin` asked "is this the page's own host", which on Ecom answered NO for
 * the application's real backend: `/config.json` declares `api.aitalkx.com` and
 * the page is served from `synergystore.aitalkx.com`. Everything downstream then
 * treated the application's own API as somebody else's service — including the
 * read-only guards, which skip a request that is not `sameOrigin`.
 *
 *  - `app`         the origin the pages are served from
 *  - `api`         an origin the application DECLARES as its own backend
 *  - `third-party` everything else: fonts, analytics, another product's service
 *
 * `sameOrigin` survives as `origin !== 'third-party'`, which is the question the
 * guards and the app/third-party split were always trying to ask.
 */
export type RequestOrigin = 'app' | 'api' | 'third-party';

const ORIGINS = new Set<RequestOrigin>(['app', 'api', 'third-party']);

/**
 * The declared API origins, from one comma-separated configuration value.
 *
 * Normalised to ORIGINS — scheme, host and port — because that is what a request
 * can be compared against. A trailing path is dropped rather than refused: the
 * value a human copies out of an application's own config is a base URL like
 * `https://api.example.test/admin/api`, and refusing it over a suffix that
 * cannot affect the comparison would be pedantry with a cost.
 *
 * A malformed entry THROWS and names itself. The alternative — dropping it — is
 * fail-open in the worst place: the guards would silently not cover an origin
 * somebody believed they had declared, and the run would be green (§AC).
 */
export function parseApiOrigins(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const out: string[] = [];
  for (const piece of raw.split(',')) {
    const value = piece.trim();
    if (value === '') continue;
    let origin: string;
    try {
      origin = new URL(value).origin;
    } catch {
      throw new Error(
        `apiOrigins: "${value}" is not a URL. Each entry is an absolute origin such as ` +
          'https://api.example.test, comma-separated. It is refused rather than skipped ' +
          'because a skipped entry means the network guards quietly do not cover an origin ' +
          'you believe they do.',
      );
    }
    if (origin === 'null') {
      throw new Error(`apiOrigins: "${value}" has no origin — it needs a scheme and a host.`);
    }
    if (!out.includes(origin)) out.push(origin);
  }
  return out;
}

/**
 * Which of the three a URL belongs to.
 *
 * The page origin wins over the API list when a value appears in both, because
 * an application serving its own API from the page host is one origin and the
 * narrower label is the one a reader can act on.
 *
 * A URL that cannot be parsed is `third-party`, which is the fail-closed answer
 * here: the guards act on `app` and `api`, so an unparseable URL being treated
 * as the application would make the suite fail on something it cannot identify.
 */
export function classifyOrigin(
  url: string,
  pageOrigin: string,
  apiOrigins: ReadonlyArray<string>,
): RequestOrigin {
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return 'third-party';
  }
  if (origin === pageOrigin) return 'app';
  return apiOrigins.includes(origin) ? 'api' : 'third-party';
}

/**
 * What a reader is shown for an origin.
 *
 * The APPLICATION'S NAME is passed in, never spelled here: a label reading "Ecom"
 * inside `packages/shared` is the knowledge this layer must not carry, and the
 * next application would inherit it.
 */
export function originLabel(origin: RequestOrigin, application: string): string {
  if (origin === 'api') return `${application} API`;
  if (origin === 'app') return application;
  return 'third-party';
}

/**
 * The origin a record carries, or the best that can be said without one.
 *
 * Three states, not two: a record WITH `origin` is used as classified; a record
 * without one is from before any API origin was declared, so it can only be
 * `app` or `third-party` and saying otherwise would invent a classification that
 * was never made.
 */
export function originOfRecord(entry: { origin?: unknown; sameOrigin: boolean }): RequestOrigin {
  if (typeof entry.origin === 'string' && ORIGINS.has(entry.origin as RequestOrigin)) {
    return entry.origin as RequestOrigin;
  }
  return entry.sameOrigin ? 'app' : 'third-party';
}

/**
 * A malformed entry is SKIPPED, exactly as `summariseRunNetwork` skips it.
 *
 * `durationMs` is the one field that may legitimately be absent — it was added
 * after the first records were written — so it degrades to 0 rather than voiding
 * the row. Everything else that identifies a request is required, because a row
 * with a guessed method or a guessed origin is a confident wrong answer in a table
 * somebody reads.
 */
function validate(entry: EndpointRequestInput): Valid | null {
  const { method, path, status, sameOrigin, durationMs } = entry;
  if (typeof method !== 'string' || method === '') return null;
  if (typeof path !== 'string' || path === '') return null;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100) return null;
  if (typeof sameOrigin !== 'boolean') return null;
  const duration =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? durationMs
      : 0;
  return {
    method,
    path,
    status,
    sameOrigin,
    origin: originOfRecord({ origin: entry.origin, sameOrigin }),
    durationMs: duration,
    // '' rather than a guess. A record from before the field existed does not
    // get to be classified as an asset by default (see `trafficKindOf`).
    resourceType: typeof entry.resourceType === 'string' ? entry.resourceType : '',
  };
}

/** `200×40, 304×12` — ascending by code, so the healthy majority reads first. */
export function formatStatusMix(byStatus: Record<string, number>): string {
  const entries = Object.entries(byStatus).sort(([a], [b]) => Number(a) - Number(b));
  return entries.length === 0 ? '(none)' : entries.map(([code, n]) => `${code}×${n}`).join(', ');
}

/** True when this endpoint answered 4xx or 5xx at least once. */
export function hasErrorStatus(row: Pick<EndpointRow, 'byStatus'>): boolean {
  return Object.keys(row.byStatus).some((code) => Number(code) >= 400);
}

/**
 * THE ORDER, which is a decision and not an accident.
 *
 * Specified for this report as: anything that returned 4xx or 5xx first, app
 * origin before third-party WITHIN that group, then everything by call count.
 *
 * The parenthetical placement is why `sameOrigin` is compared only among failures:
 * among healthy endpoints the useful order is "what did this run hammer", and
 * hoisting every app-origin 200 above a third-party one would bury a chatty
 * third-party call that is the actual reason a suite is slow. If that turns out to
 * be the wrong call it is this comparator and one test, not a rewrite.
 */
export function compareEndpoints(a: EndpointRow, b: EndpointRow): number {
  const aFails = hasErrorStatus(a);
  const bFails = hasErrorStatus(b);
  if (aFails !== bFails) return aFails ? -1 : 1;
  if (aFails && bFails && a.sameOrigin !== b.sameOrigin) return a.sameOrigin ? -1 : 1;
  if (a.calls !== b.calls) return b.calls - a.calls;
  if (a.api !== b.api) return a.api.localeCompare(b.api);
  return a.method.localeCompare(b.method);
}

/**
 * Every endpoint this run touched, ordered, with nothing truncated.
 *
 * The caller decides what to cap: `api-calls.csv` takes all of these and
 * `run.json` takes `boundEndpoints` of them. One list, two renderings — the same
 * discipline `sheet-drift` already follows, and for the same reason: a mail saying
 * `403×1` and a CSV with no such row is a contradiction nobody can resolve.
 */
export function summariseEndpoints(perTest: ReadonlyArray<EndpointTestInput>): EndpointRow[] {
  interface Acc {
    method: string;
    api: string;
    origin: RequestOrigin;
    sameOrigin: boolean;
    calls: number;
    byStatus: Record<string, number>;
    modules: Set<string>;
    maxDurationMs: number;
  }
  const rows = new Map<string, Acc>();

  for (const test of perTest) {
    const module = test.module ?? UNKNOWN_MODULE;
    for (const raw of test.requests) {
      const request = validate(raw);
      if (!request) continue;
      const api = templatePath(request.path);
      // Keyed on method, templated path AND origin. Origin is in the key because a
      // path can legitimately exist on more than one — `/api/health` on the app,
      // on its API host and on a third-party probe — and merging them would
      // attribute somebody else's failure to the application under test. All
      // THREE origins are distinguished, not just same/other.
      const key = `${request.method} ${api} ${request.origin}`;
      let row = rows.get(key);
      if (!row) {
        row = {
          method: request.method,
          api,
          origin: request.origin,
          sameOrigin: request.sameOrigin,
          calls: 0,
          byStatus: {},
          modules: new Set<string>(),
          maxDurationMs: 0,
        };
        rows.set(key, row);
      }
      row.calls += 1;
      const code = String(request.status);
      row.byStatus[code] = (row.byStatus[code] ?? 0) + 1;
      row.modules.add(module);
      if (request.durationMs > row.maxDurationMs) row.maxDurationMs = request.durationMs;
    }
  }

  return [...rows.values()]
    .map((row) => {
      const modules = [...row.modules].sort();
      return {
        method: row.method,
        api: row.api,
        origin: row.origin,
        sameOrigin: row.sameOrigin,
        calls: row.calls,
        byStatus: row.byStatus,
        // FULL here. Every consumer bounds for itself, and `moduleCount` is the
        // authority either way — a row whose `modules` has been capped still says
        // how many there really were.
        modules,
        moduleCount: modules.length,
        maxDurationMs: row.maxDurationMs,
      } satisfies EndpointRow;
    })
    .sort(compareEndpoints);
}

/** How many failing non-API requests a tally lists before it stops. */
export const MAX_TALLIED_FAILURES = 10;

/**
 * ONE PASS, THREE CLASSES: the API table, and the two it leaves out.
 *
 * The entry point the reporter uses, rather than `summariseEndpoints` over
 * everything. Both exist because the aggregation is worth testing on its own, but
 * only one of them is the answer to "what goes in the table" — and a caller that
 * reaches for the other gets the old mixture back, silently. Said here because
 * that is the drift to watch, and `R6` in `tests/unit/network-endpoints.spec.ts`
 * is what asserts the reporter uses this one.
 *
 * Every request is counted in exactly one class, so the three totals add up to
 * what the run saw. That is the property to keep: a reader must be able to see
 * that nothing was dropped, which is the difference between excluding assets and
 * hiding them.
 */
export function splitTraffic(perTest: ReadonlyArray<EndpointTestInput>): TrafficSplit {
  const api: EndpointTestInput[] = [];
  const tallies: Record<'asset' | 'other', TrafficTally> = {
    asset: { requests: 0, byStatus: {}, failures: [] },
    other: { requests: 0, byStatus: {}, failures: [] },
  };
  // Failures are de-duplicated per class on the templated path, so one broken
  // font requested on 29 modules is one line that says 29 rather than 29 lines.
  const failures: Record<
    'asset' | 'other',
    Map<string, { method: string; api: string; status: number; calls: number }>
  > = { asset: new Map(), other: new Map() };

  for (const test of perTest) {
    const keep: EndpointRequestInput[] = [];
    for (const raw of test.requests) {
      const request = validate(raw);
      if (!request) continue;
      const kind = trafficKindOf(request);
      if (kind === 'api') {
        keep.push(raw);
        continue;
      }
      const tally = tallies[kind];
      tally.requests += 1;
      const code = String(request.status);
      tally.byStatus[code] = (tally.byStatus[code] ?? 0) + 1;
      if (request.status >= 400) {
        const templated = templatePath(request.path);
        const key = `${request.method} ${templated} ${request.status}`;
        const existing = failures[kind].get(key);
        if (existing) existing.calls += 1;
        else
          failures[kind].set(key, {
            method: request.method,
            api: templated,
            status: request.status,
            calls: 1,
          });
      }
    }
    if (keep.length > 0) api.push({ module: test.module, requests: keep });
  }

  for (const kind of ['asset', 'other'] as const) {
    tallies[kind].failures = [...failures[kind].values()]
      .sort((a, b) => b.calls - a.calls || a.api.localeCompare(b.api))
      .slice(0, MAX_TALLIED_FAILURES);
  }

  return { api: summariseEndpoints(api), assets: tallies.asset, other: tallies.other };
}

/** `all 2xx/304`, or the codes that were not — the claim the one line makes. */
export function tallyIsClean(tally: TrafficTally): boolean {
  return Object.keys(tally.byStatus).every((code) => Number(code) < 400);
}

/**
 * The bounded head that goes into `run.json`, with the true totals beside it.
 *
 * Two caps, because `run.json` is archived for every run, parsed by the API and
 * searched by the Command Box:
 *   - at most `MAX_ENDPOINTS_IN_RUN_JSON` rows, with `total` giving the real count
 *   - at most `MAX_MODULES_PER_ENDPOINT` names per row, with the row's own
 *     `moduleCount` giving the real count
 *
 * Both totals survive the cap on purpose. "200 endpoints" and "the first 200 of
 * 413" are different facts, and a reader who cannot tell them apart will quote the
 * wrong one — the whole argument for welding a number to its assumption.
 */
export function boundEndpoints(
  all: ReadonlyArray<EndpointRow>,
  /**
   * What the table left out, when the caller split the traffic.
   *
   * Omitted rather than defaulted, so a caller that did not split says nothing
   * instead of recording two zeroes it never measured.
   */
  excluded?: { assets: TrafficTally; other: TrafficTally },
): RunEndpointSummary {
  return {
    total: all.length,
    shown: Math.min(all.length, MAX_ENDPOINTS_IN_RUN_JSON),
    rows: all.slice(0, MAX_ENDPOINTS_IN_RUN_JSON).map((row) => ({
      ...row,
      modules: row.modules.slice(0, MAX_MODULES_PER_ENDPOINT),
    })),
    ...(excluded ? { excluded } : {}),
  };
}

/** The header `api-calls.csv` carries, and the order its columns are written in. */
export const API_CALLS_CSV_HEADER = [
  'Method',
  'API',
  'Origin',
  'Calls',
  'Status codes',
  'Max ms',
  'Modules',
] as const;

const csvCell = (value: string): string =>
  /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/**
 * EVERY endpoint, as CSV. No cap of any kind — this is the file the mail points at.
 *
 * Give it the rows from `summariseEndpoints`, never the ones from
 * `boundEndpoints`: the whole reason the mail and `run.json` may truncate is that
 * this file does not, and a CSV built from a bounded list would leave the answer
 * nowhere. That is a real mistake to make, so the row count is asserted against
 * `moduleCount` by the unit test rather than left to the caller's memory.
 */
export function apiCallsCsv(all: ReadonlyArray<EndpointRow>, application: string): string {
  const lines = [API_CALLS_CSV_HEADER.join(',')];
  for (const row of all) {
    lines.push(
      [
        csvCell(row.method),
        csvCell(row.api),
        csvCell(originLabel(row.origin, application)),
        String(row.calls),
        csvCell(formatStatusMix(row.byStatus)),
        String(row.maxDurationMs),
        csvCell(row.modules.join(' | ')),
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
