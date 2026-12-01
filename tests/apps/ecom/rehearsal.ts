import type { Page, Route } from '@playwright/test';
import type { WriteEndpointPolicy } from './write-endpoints';

/**
 * A FULL DRESS REHEARSAL OF A WRITE, with nothing leaving the browser.
 *
 * ## Why this exists
 *
 * Three live write runs produced three distinct defects, each invisible to unit
 * tests and to review, and each costing real records in a shared development
 * environment: a retry that reset the one-submit budget, a ledger written
 * behind an assertion that threw, and a classification that stopped recognising
 * the very request it was counting. Every one of them would have shown up the
 * first time the machinery ran end to end — which until now it could only do by
 * writing.
 *
 * So the whole path runs for real — the page, the fill, the dropdowns, the
 * submit click, the ledger, the classification, the reconciler — and the ONE
 * step that touches somebody else's data is intercepted and answered locally.
 *
 * ## It is fail-closed, and that is the entire safety argument
 *
 * A route handler that fulfils the pinned endpoints and lets everything else
 * through would be worse than no rehearsal: it would read as safe while a
 * request nobody predicted went to the server. So the handler is a CATCH-ALL
 * over every request, and its default branch for a non-GET is `abort`, not
 * `continue`. A request this file does not recognise never leaves the browser,
 * and the test that produced it fails.
 *
 * The claim is then measured rather than argued: each rehearsal asserts that
 * ZERO non-GET requests reached any origin, using the same network record the
 * read-only suite uses.
 */

/** What a rehearsal should pretend the server said. */
export type RehearsalMode =
  /** Not rehearsing. The real application answers. */
  | 'off'
  /** Fulfil the create with a synthetic 2xx. */
  | 'created'
  /** Fulfil the create with a synthetic 400 and a message. */
  | 'refused'
  /**
   * An explicit alias for `created`, kept because the case deserves a name.
   *
   * "A 2xx whose verification then fails" needs no special mode: in a rehearsal
   * NOTHING reached the server, so the grid cannot hold the record and the
   * lookup always fails. Every `created` rehearsal therefore exercises exactly
   * the path that lost two records on 2026-12-01 — the ledger written, the
   * verification failing afterwards — and the five ledger rows it produces are
   * the proof that the ledger no longer sits behind the throw.
   */
  | 'verify-throws';

export const REHEARSAL_VAR = 'AITP_ECOM_REHEARSAL';

/**
 * Reads the mode from a raw value, fail-closed.
 *
 * Anything this does not recognise is `off`. A typo must not put the suite in
 * a mode where it believes it is pretending — that is the direction where a
 * real write happens while a log line says "rehearsal".
 */
export function rehearsalMode(raw: string | undefined): RehearsalMode {
  switch (raw) {
    case '1':
    case 'created':
      return 'created';
    case '400':
    case 'refused':
      return 'refused';
    case 'verify-throws':
      return 'verify-throws';
    default:
      return 'off';
  }
}

/**
 * The success body, shaped like the real one.
 *
 * KEYS from the two creates that genuinely succeeded on 2026-12-01; VALUES
 * synthetic. The shape matters because the application reads it — a body the
 * page cannot parse would make the rehearsal exercise an error path instead of
 * the success path, which is the rehearsal lying in the flattering direction.
 */
export const REHEARSAL_CREATED_BODY = {
  isSuccess: true,
  statusCode: 200,
  message: 'REHEARSAL — no request reached the server',
  data: { id: '00000000-0000-0000-0000-000000000000' },
};

/** The refusal body, in the shape this application really uses. */
export const REHEARSAL_REFUSED_BODY = {
  isSuccess: false,
  statusCode: 400,
  message: "REHEARSAL — Property 'Synthetic' value 'x' already exists. This field must be unique.",
};

export interface RehearsalLog {
  /** Requests fulfilled locally: the create this rehearsal expected. */
  fulfilled: string[];
  /** Requests ABORTED because nothing predicted them. Any entry fails a test. */
  aborted: string[];
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Installs the catch-all. Returns the log a test asserts on.
 *
 * `alwaysAllowed` paths are aborted too, deliberately: the sign-in happens in
 * the worker's own context long before this, and an audit-log write during a
 * rehearsal is still a write. Nothing non-GET is permitted to leave.
 */
export async function installRehearsal(
  page: Page,
  entity: string,
  policy: WriteEndpointPolicy,
  mode: Exclude<RehearsalMode, 'off'>,
): Promise<RehearsalLog> {
  const log: RehearsalLog = { fulfilled: [], aborted: [] };
  const pinned = policy.modules[entity];

  await page.route('**/*', async (route: Route) => {
    const request = route.request();
    const method = request.method().toUpperCase();

    // A read is none of this file's business and goes to the server untouched —
    // the rehearsal has to exercise the real page, which needs its real data.
    if (READ_METHODS.has(method)) {
      await route.continue();
      return;
    }

    const path = pathOf(request.url());
    const isTheCreate =
      pinned !== undefined && method === pinned.method.toUpperCase() && path === pinned.path;

    if (isTheCreate) {
      log.fulfilled.push(`${method} ${path}`);
      await route.fulfill({
        status: mode === 'refused' ? 400 : 200,
        contentType: 'application/json',
        body: JSON.stringify(mode === 'refused' ? REHEARSAL_REFUSED_BODY : REHEARSAL_CREATED_BODY),
      });
      return;
    }

    /**
     * EVERYTHING ELSE IS ABORTED, never continued.
     *
     * This is the branch that makes a rehearsal a rehearsal. A handler that
     * fulfilled what it knew and continued the rest would let an unpredicted
     * write through while the run called itself a rehearsal — the one failure
     * mode that would be worse than not having this at all.
     */
    log.aborted.push(`${method} ${path}`);
    await route.abort('blockedbyclient');
  });

  return log;
}

/** Path only, so nothing logged here can carry a query value. */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** The sentence a test fails with when something escaped the rehearsal. */
export function escapedMessage(entity: string, log: RehearsalLog): string {
  return (
    `${entity}: ${log.aborted.length} non-GET request(s) were NOT predicted by the rehearsal ` +
    `and were aborted — ${log.aborted.join(', ')}. In a real run each of these would have ` +
    'reached the application. The rehearsal is what it is for: find them here.'
  );
}
