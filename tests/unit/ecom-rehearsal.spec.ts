import { test, expect } from '@playwright/test';
import {
  REHEARSAL_CREATED_BODY,
  REHEARSAL_REFUSED_BODY,
  escapedMessage,
  installRehearsal,
  rehearsalMode,
  type RehearsalLog,
} from '../apps/ecom/rehearsal';
import { checkWriteGate, type WriteGateInput } from '../apps/ecom/write-gate';
import type { WriteEndpointPolicy } from '../apps/ecom/write-endpoints';
import { extractApiErrorMessages } from '../apps/ecom/api-error';

/**
 * THE REHEARSAL, AND THE ONE THING IT MUST NEVER DO.
 *
 * Three live write runs produced three distinct defects and six real records,
 * every one of which would have appeared the first time the machinery ran end
 * to end. A rehearsal is how it can now do that without writing — which makes
 * the rehearsal itself the thing that has to be right, and its failure mode is
 * the worst one available: a run that believes it is pretending while its
 * requests reach the application.
 */

const policy: WriteEndpointPolicy = {
  schemaVersion: 1,
  alwaysAllowed: [{ path: '/auth/api/Auth/login', why: 'the sign-in' }],
  modules: {
    UnitOfMeasure: {
      path: '/template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure',
      method: 'POST',
      observedOn: '2026-12-01',
    },
  },
};

/**
 * A fake Playwright page that records what the handler did to each request.
 *
 * Typed to the shape `installRehearsal` actually uses, not cast (§AD) — the
 * instrument has to supply everything the code under test reads, or the branch
 * that matters would be the one the fixture forgot.
 */
function fakePage(): {
  page: Parameters<typeof installRehearsal>[0];
  send: (method: string, url: string) => Promise<string>;
} {
  let handler: ((route: FakeRoute) => Promise<void>) | null = null;

  interface FakeRoute {
    request: () => { method: () => string; url: () => string };
    continue: () => Promise<void>;
    abort: (reason?: string) => Promise<void>;
    fulfill: (response: { status: number; contentType: string; body: string }) => Promise<void>;
  }

  const page = {
    route: async (_pattern: string, fn: (route: FakeRoute) => Promise<void>): Promise<void> => {
      handler = fn;
    },
  } as unknown as Parameters<typeof installRehearsal>[0];

  const send = async (method: string, url: string): Promise<string> => {
    if (!handler) throw new Error('no route handler was installed');
    let outcome = '(nothing)';
    await handler({
      request: () => ({ method: () => method, url: () => url }),
      continue: async () => {
        outcome = 'continued';
      },
      abort: async () => {
        outcome = 'aborted';
      },
      fulfill: async (response) => {
        outcome = `fulfilled ${response.status} ${response.body}`;
      },
    });
    return outcome;
  };

  return { page, send };
}

const HOST = 'https://api.aitalkx.com';
const CREATE = `${HOST}/template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure`;

test.describe('the write rehearsal @unit', () => {
  test('RH1: the pinned create is FULFILLED locally, with a parseable body', () => {
    // wrong: fulfilling with an empty body or a shape the page cannot read. The
    // rehearsal would then exercise the application's ERROR path while calling
    // itself a success — a dress rehearsal of the wrong play, and flattering,
    // because it would never reach the code a real create reaches.
    expect(REHEARSAL_CREATED_BODY.isSuccess).toBe(true);
    expect(REHEARSAL_CREATED_BODY.statusCode).toBe(200);
    expect(REHEARSAL_CREATED_BODY.data.id).toBeTruthy();
    // And it says what it is, so a body found in a log cannot be mistaken for
    // something the application sent.
    expect(JSON.stringify(REHEARSAL_CREATED_BODY)).toContain('REHEARSAL');
  });

  test('RH2: an UNINTERCEPTED non-GET is ABORTED, never continued', async () => {
    // wrong: `route.continue()` as the default branch. A handler that fulfils
    // what it knows and lets the rest through reads as safe and is the opposite:
    // the one request nobody predicted is exactly the one that reaches a shared
    // database, while the run reports itself a rehearsal. This is the single
    // assertion the whole mechanism rests on.
    const { page, send } = fakePage();
    const log = await installRehearsal(page, 'UnitOfMeasure', policy, 'created');

    expect(await send('POST', `${HOST}/admin/api/AuditLog/Create`)).toBe('aborted');
    expect(await send('DELETE', CREATE)).toBe('aborted');
    expect(await send('PUT', `${HOST}/anything`)).toBe('aborted');
    // Even the sign-in, which the real policy always allows: during a rehearsal
    // nothing non-GET leaves, and the session was minted long before this.
    expect(await send('POST', `${HOST}/auth/api/Auth/login`)).toBe('aborted');
    expect(log.aborted).toHaveLength(4);
    expect(log.fulfilled).toEqual([]);

    // §W — and the create IS fulfilled, or "nothing continued" would also be
    // true of a handler that aborted absolutely everything and tested nothing.
    expect(await send('POST', CREATE)).toContain('fulfilled 200');
    expect(log.fulfilled).toEqual(['POST /template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure']);
  });

  test('RH3: READS go to the real server, or the rehearsal has no page to drive', async () => {
    // wrong: aborting everything. The rehearsal exists to run the real UI — the
    // list, the dialog, the dropdowns whose options load from an API — and a
    // page with no data cannot be filled. Reads are the one thing that must pass
    // through untouched.
    const { page, send } = fakePage();
    await installRehearsal(page, 'UnitOfMeasure', policy, 'created');
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(await send(method, `${HOST}/admin/api/Lov/GetLovListByLovTypeCode`)).toBe('continued');
    }
    // Including a GET to the create path itself: the METHOD decides, not the URL.
    expect(await send('GET', CREATE)).toBe('continued');
  });

  test('RH4: the refusal mode fulfils a 400 whose message is capturable', async () => {
    // wrong: rehearsing only the happy path. Categories has answered 400 twice
    // and its message has never been captured, because the capture itself has
    // never run — the classification threw first. This rehearses the path that
    // reads it.
    const { page, send } = fakePage();
    await installRehearsal(page, 'UnitOfMeasure', policy, 'refused');
    const outcome = await send('POST', CREATE);
    expect(outcome).toContain('fulfilled 400');
    // And the capture really can read it, through the same allowlist the real
    // path uses — a synthetic body nothing could parse would prove nothing.
    expect(extractApiErrorMessages(REHEARSAL_REFUSED_BODY)[0]).toContain('REHEARSAL');
  });

  test('RH5: an unrecognised mode is OFF, never "probably rehearsing"', () => {
    // wrong: treating any truthy value as rehearsal, or defaulting to rehearsal
    // when unsure. The dangerous direction is a run believing it is pretending
    // while its requests reach the server, so everything unknown is `off` and
    // `off` means the real application answers (§AC).
    expect(rehearsalMode('1')).toBe('created');
    expect(rehearsalMode('400')).toBe('refused');
    expect(rehearsalMode('verify-throws')).toBe('verify-throws');
    for (const raw of [undefined, '', '0', 'true', 'yes', 'REHEARSAL', 'created ']) {
      expect(rehearsalMode(raw), `${JSON.stringify(raw)} was treated as a rehearsal`).toBe('off');
    }
  });

  test('RH6: rehearsing and writing for real are MUTUALLY EXCLUSIVE', () => {
    // wrong: letting one win. Somebody with both set has two beliefs about what
    // the run does, and the two outcomes are "nothing happened" and "a record
    // exists in a shared system". A gate that picks for them has made that
    // choice silently.
    const base: WriteGateInput = {
      application: 'ecom',
      environment: 'ecom',
      baseUrl: 'https://synergystore.aitalkx.com/admin',
      optIn: undefined,
      grep: '@write',
      tags: ['@ecom', '@write'],
      rehearsal: true,
    };
    // A rehearsal needs no opt-in...
    expect(checkWriteGate(base).allowed).toBe(true);
    expect(checkWriteGate(base).why).toContain('REHEARSAL');
    // ...a real run still does...
    expect(checkWriteGate({ ...base, rehearsal: false }).allowed).toBe(false);
    // ...and both together is a refusal, not a resolution.
    const both = checkWriteGate({ ...base, optIn: '1' });
    expect(both.allowed).toBe(false);
    expect(both.why).toContain('cannot be both');

    // Every other condition still applies to a rehearsal: it drives the real UI
    // of the real system, and the only thing between it and a write is an
    // interceptor pointed at the right host.
    expect(checkWriteGate({ ...base, application: 'dms' }).allowed).toBe(false);
    expect(checkWriteGate({ ...base, baseUrl: 'https://dms.example/x' }).allowed).toBe(false);
    expect(checkWriteGate({ ...base, grep: '.*' }).allowed).toBe(false);
    expect(checkWriteGate({ ...base, tags: ['@smoke', '@write'] }).allowed).toBe(false);
  });

  test('RH7: the escape message names what got out', () => {
    // wrong: a bare "something escaped". The whole value of a rehearsal is that
    // the request which would have hit the application is NAMED here, where it
    // costs nothing.
    const log: RehearsalLog = {
      fulfilled: [],
      aborted: ['POST /admin/api/AuditLog/Create', 'PUT /admin/api/UnitOfMeasure/5'],
    };
    const message = escapedMessage('UnitOfMeasure', log);
    expect(message).toContain('AuditLog/Create');
    expect(message).toContain('PUT /admin/api/UnitOfMeasure/5');
    expect(message).toContain('would have reached the application');
  });
});
