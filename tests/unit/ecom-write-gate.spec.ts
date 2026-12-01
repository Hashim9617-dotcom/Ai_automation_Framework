import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { findRepoRoot } from '@aitp/shared';
import { stripComments } from '../support/strip-comments';
import {
  ECOM_WRITE_HOST,
  WRITE_OPT_IN_VAR,
  checkWriteGate,
  grepSelectsWrites,
  type WriteGateInput,
} from '../apps/ecom/write-gate';
import { REQUESTED_GREP_VAR, cliGrepText, resolveRequestedGrep } from '@aitp/execution-engine';
import { createWriteSession } from '../apps/ecom/write-session';
import { judgeWriteRequest, type WriteEndpointPolicy } from '../apps/ecom/write-endpoints';
import {
  AUTO_NUMBER,
  AUTO_NUMBER_MAX,
  AUTO_NUMBER_MIN,
  autoDateStamp,
  autoMarker,
  autoName,
  autoNumber,
  autoValue,
  autoValueOrRefuse,
} from '../apps/ecom/auto-data';

/**
 * THE GATE BETWEEN THIS SUITE AND A SHARED DATABASE.
 *
 * Every test below is a REFUSAL path, and that is the point: this mechanism's
 * product is the things it declines to do. A gate tested only on the case that
 * passes is rule 2 in its most expensive form — a criterion satisfied by knowing
 * nothing, guarding real records in an environment other people are using.
 */

/** Typed, not cast (§AD): the instrument must supply every field the gate reads. */
function gate(over: Partial<WriteGateInput> = {}): WriteGateInput {
  return {
    application: 'ecom',
    environment: 'ecom',
    baseUrl: `https://${ECOM_WRITE_HOST}/admin/domains/Brand`,
    optIn: '1',
    grep: '@write',
    tags: ['@ecom', '@write'],
    rehearsal: false,
    ...over,
  };
}

test.describe('the ecom write gate @unit', () => {
  test('WG1: with every condition met, the gate opens', () => {
    // wrong: a gate that refuses everything. That is the reversed form of rule 2 —
    // it needs to know nothing about the run and it looks safe in review precisely
    // because nothing wrong gets through. This is the case that must come out YES,
    // and without it every refusal below would be satisfied by a constant `false`.
    const verdict = checkWriteGate(gate());
    expect(verdict.allowed).toBe(true);
    expect(verdict.refusals).toEqual([]);
  });

  test('WG2: another application is refused, whatever else is set', () => {
    // wrong: checking the environment only. DMS is a live UAT system with real
    // names and real document titles, and the demo is a fixture; neither may ever
    // be written to by this suite. The environment and the application are two
    // different facts and a write needs both to be right.
    for (const application of ['dms', 'bundled-demo', 'northwind']) {
      const verdict = checkWriteGate(gate({ application }));
      expect(verdict.allowed, `${application} was allowed to be written to`).toBe(false);
      expect(verdict.why).toContain(application);
    }
  });

  test('WG3: the HOST is checked, not the environment name', () => {
    // wrong: trusting the environment key. SEC-2 in this repo is an ambient
    // BASE_URL redirecting every key — `local` included, whose file pins a literal
    // — at a live customer system, while the run printed the right label. A gate
    // that believed the label would have opened. The fixture is the exact shape of
    // that incident: the key says ecom and the URL does not.
    const redirected = checkWriteGate(gate({ baseUrl: 'https://dms.customer.example/admin' }));
    expect(redirected.allowed).toBe(false);
    expect(redirected.why).toContain('dms.customer.example');
    expect(redirected.why).toContain('SEC-2');

    // A near-miss host is still a miss: equality, never a suffix match, or
    // `evil-synergystore.aitalkx.com.attacker.test` would pass a `endsWith`.
    for (const host of [
      `evil-${ECOM_WRITE_HOST}`,
      `${ECOM_WRITE_HOST}.attacker.test`,
      `staging.${ECOM_WRITE_HOST}`,
    ]) {
      expect(checkWriteGate(gate({ baseUrl: `https://${host}/x` })).allowed, host).toBe(false);
    }
    // And a non-URL is refused rather than throwing, because a gate that crashes
    // on bad input has no verdict at all.
    expect(checkWriteGate(gate({ baseUrl: 'not a url' })).allowed).toBe(false);
  });

  test('WG4: the opt-in must be EXACTLY the one value', () => {
    // wrong: a truthiness check. `"0"`, `"false"` and `"no"` are all truthy
    // strings, and a leftover variable from another shell is the likeliest way
    // this gate ever gets opened by accident. One value, compared exactly.
    for (const optIn of [undefined, '', ' ', '0', 'true', 'yes', 'TRUE', '1 ']) {
      const verdict = checkWriteGate(gate({ optIn }));
      expect(verdict.allowed, `${JSON.stringify(optIn)} was accepted as an opt-in`).toBe(false);
      expect(verdict.why).toContain(WRITE_OPT_IN_VAR);
    }
  });

  test('WG5: the variable alone is not enough — the run must ASK for writes', () => {
    // wrong: the variable as the only switch. Somebody exports it to run one test,
    // forgets, and the next scheduled suite in that shell starts creating records.
    // Two independent signals, and the second is in the command somebody typed.
    expect(checkWriteGate(gate({ grep: '.*' })).allowed).toBe(false);
    expect(checkWriteGate(gate({ grep: '@smoke' })).allowed).toBe(false);

    // A compound grep is still a person asking on purpose, so the rule is
    // "mentions the tag", not "equals it".
    expect(grepSelectsWrites('@write')).toBe(true);
    expect(grepSelectsWrites('@ecom.*@write')).toBe(true);
    expect(grepSelectsWrites('@readonly')).toBe(false);
    expect(grepSelectsWrites('')).toBe(false);

    /**
     * THE DEFAULT GREP MUST NOT OPEN THE GATE, and this is the case that caught a
     * real bug. The first version read `process.argv`, which inside a Playwright
     * WORKER does not contain the CLI's `--grep` at all — so every write test was
     * refused for a condition that was actually met. The refusal was correct by
     * accident, which is the worst way for a gate to be right: the next person
     * would have deleted the check to make it stop.
     *
     * `/.*\/` is what Playwright resolves with no `--grep`, and it mentions
     * nothing, so it reads as "did not ask" without a special case.
     */
    expect(grepSelectsWrites(cliGrepText(['node', 'playwright', 'test']))).toBe(false);
    expect(grepSelectsWrites(cliGrepText(['--grep', '@write']))).toBe(true);
    expect(grepSelectsWrites(cliGrepText(['--grep=@write']))).toBe(true);
    expect(grepSelectsWrites(cliGrepText(['-g', '@ecom.*@write']))).toBe(true);
    expect(grepSelectsWrites(cliGrepText(['--grep', '@smoke']))).toBe(false);
    // A dangling `--grep` with no value is not an ask, and must not crash.
    expect(cliGrepText(['--grep'])).toBe('');
  });

  test("WG5b: the parent's grep reaches a WORKER, and a real one always wins", () => {
    // wrong: reading argv wherever the code happens to run. `playwright.config.ts`
    // is evaluated in the parent AND AGAIN IN EVERY WORKER — measured 2026-11-30 —
    // so the parent computed "@write" and the worker recomputed "" from its own
    // arguments, overwriting it. Every write test was then refused for a condition
    // that was actually met: a gate right by accident, which the next person would
    // "fix" by deleting the check.
    const parentEnv: NodeJS.ProcessEnv = {};
    expect(resolveRequestedGrep(['node', 'cli.js', 'test', '--grep', '@write'], parentEnv)).toBe(
      '@write',
    );
    // The parent WROTE it down, so a worker with no grep in its own argv finds it.
    expect(parentEnv[REQUESTED_GREP_VAR]).toBe('@write');
    expect(resolveRequestedGrep(['node', 'worker.js'], parentEnv)).toBe('@write');

    // §W — the silent case. With nothing written down and nothing asked for, the
    // answer is '' and no gate opens.
    expect(resolveRequestedGrep(['node', 'worker.js'], {})).toBe('');

    // And a REAL grep outranks an inherited one, so a stale variable in somebody's
    // shell cannot claim a run asked for something it did not.
    const stale: NodeJS.ProcessEnv = { [REQUESTED_GREP_VAR]: '@write' };
    expect(resolveRequestedGrep(['node', 'cli.js', 'test', '--grep', '@smoke'], stale)).toBe(
      '@smoke',
    );
  });

  test('WG6: a read-only tag forbids writing, even with everything else green', () => {
    // wrong: relying on scheduling. "Smoke runs never write" is a property only if
    // something enforces it — and the way it would break is a copy-pasted describe
    // block carrying both tags. The read-only tag wins so that fails loudly here
    // instead of writing quietly at 2am.
    for (const tag of ['@readonly', '@smoke', '@nightly', '@diagnose']) {
      const verdict = checkWriteGate(gate({ tags: ['@ecom', '@write', tag] }));
      expect(verdict.allowed, `${tag} did not forbid writing`).toBe(false);
      expect(verdict.why).toContain(tag);
    }
    // And a test with no @write tag is not a write test at all.
    expect(checkWriteGate(gate({ tags: ['@ecom'] })).allowed).toBe(false);
  });

  test('WG7: EVERY failing condition is named, not just the first', () => {
    // wrong: returning on the first refusal. Somebody fixes it, re-runs, hits the
    // next one, and learns the rules one slow run at a time. All of them, once.
    const verdict = checkWriteGate(
      gate({ application: 'dms', optIn: undefined, grep: '.*', tags: ['@smoke'] }),
    );
    expect(verdict.allowed).toBe(false);
    expect(verdict.refusals.length).toBeGreaterThanOrEqual(4);
  });
});

test.describe('the write session @unit', () => {
  test('WS1: permission is spent ONCE, and a second submit is refused', () => {
    // wrong: a boolean. `submit: true` is one copy-paste from every test having
    // it, and a retry or a loop then doubles the records in somebody's data. The
    // budget is what makes "once per positive case" a mechanism.
    const session = createWriteSession('Brand', 'ab12cd');
    expect(session.remaining()).toBe(1);
    session.spend('Brand', 'submit "Create"');
    expect(session.remaining()).toBe(0);
    expect(() => session.spend('Brand', 'submit "Create"')).toThrow(/is spent/);
    expect(session.spent()).toHaveLength(1);
  });

  test('WS2: permission is scoped to ONE module', () => {
    // wrong: a session that permits any submit. A locator mistake in a Brand test
    // then submits whatever dialog happens to be open, and the suite creates a
    // record in a module nobody was testing.
    const session = createWriteSession('Brand', 'ab12cd');
    expect(() => session.spend('PurchaseOrder', 'submit "Create"')).toThrow(/is for "Brand"/);
    // ...and the refusal did NOT spend the budget, or a wrong-module attempt would
    // silently disarm the real one.
    expect(session.remaining()).toBe(1);
  });
});

test.describe('what the first real write run cost @unit', () => {
  const ROOT = findRepoRoot();
  const writeSpec = stripComments(
    readFileSync(path.join(ROOT, 'tests', 'apps', 'ecom', 'write.spec.ts'), 'utf8'),
  );

  test('WR1: a write test is never RETRIED', () => {
    // wrong: inheriting `retries: 1` from the environment config, which is right
    // for sixty read-only tests and catastrophic for three write ones. Measured
    // 2026-12-01 on the first real run: every failed create was retried, a
    // `WriteSession` is built per ATTEMPT so the one-submit budget reset, and
    // FOUR records were created where three were intended. The budget was doing
    // its job within an attempt and had nothing to say across them.
    expect(
      writeSpec,
      'write.spec.ts no longer pins retries to 0 — a failed create will be retried, and a ' +
        "retried create is a second record in somebody else's database",
    ).toMatch(/describe\.configure\(\{\s*retries:\s*0\s*\}\)/);
  });

  test('WR2: the ledger is written BEFORE the verification that can fail', () => {
    // wrong: recording after the grid check, which is what it did. Units of
    // Measure returned 200 twice, the grid search then threw, `recordCreated`
    // was never reached — and two records existed in the application with
    // NEITHER in the run's ledger. A record nobody can find is the one outcome
    // this ledger exists to prevent, produced by the ledger's own ordering.
    const record = writeSpec.indexOf('recordCreated(testInfo, record)');
    const assertVerified = writeSpec.indexOf('was not found in the grid afterwards');
    expect(record, 'the ledger write is gone').toBeGreaterThan(0);
    expect(assertVerified, 'the verification assertion is gone').toBeGreaterThan(0);
    expect(
      record,
      'the ledger is written AFTER the assertion that can throw — a 2xx whose verification ' +
        'fails would leave a record in the application and nothing in the ledger',
    ).toBeLessThan(assertVerified);
  });

  test('WR3: the read-only write check is skipped ONLY for a @write test', () => {
    // wrong: the fixture applying "no non-GET reached the application" to a test
    // whose whole purpose is to send one. The first run created a Payment Terms
    // record successfully and then failed with READ-ONLY VIOLATION about its own
    // intended write.
    //
    // §W — and the silence has to be narrow. The skip is keyed on the tag, so a
    // read-only test still gets the blanket check; and it is not a relaxation,
    // because write.spec.ts judges every non-GET against the module's pinned
    // endpoint, which is stricter than "none at all".
    const fixtures = stripComments(
      readFileSync(path.join(ROOT, 'tests', 'apps', 'ecom', 'fixtures.ts'), 'utf8'),
    );
    expect(fixtures).toMatch(/tags\.includes\('@write'\)/);
    expect(fixtures).toMatch(/writesJudgedElsewhere/);
    // And the narrower judgement really is in the write spec.
    expect(writeSpec, "nothing judges a write test's requests any more").toMatch(
      /judgeWriteRequest/,
    );
  });
});

test.describe('AUTO test data @unit', () => {
  test('AD1: every value carries the run tag, and truncation takes from the FRONT', () => {
    // wrong: truncating the end. `AUTO-20261130-ab12cd` cut to 12 characters from
    // the right is `AUTO-2026113` — identical in two runs on the same day, so the
    // second run hits a duplicate-key error nobody can explain, and neither record
    // can be found by searching for its run.
    const stamp = autoDateStamp(new Date('2026-11-30T09:00:00Z'));
    expect(stamp).toMatch(/^\d{8}$/);
    const full = autoMarker(stamp, 'ab12cd');
    expect(full).toBe('AUTO-20261130-ab12cd');

    expect(autoValue(stamp, 'ab12cd', null)).toBe(full);
    expect(autoValue(stamp, 'ab12cd', 50)).toBe(full);
    expect(autoValue(stamp, 'ab12cd', 20)).toBe(full);
    expect(autoValue(stamp, 'ab12cd', 19)).toBe('AUTO-ab12cd');
    expect(autoValue(stamp, 'ab12cd', 10)).toBe('A-ab12cd');
    expect(autoValue(stamp, 'ab12cd', 7)).toBe('ab12cd');
    // The tag survives every single one of those, which is the property.
    for (const max of [null, 50, 20, 19, 10, 7]) {
      expect(autoValue(stamp, 'ab12cd', max), `max=${max}`).toContain('ab12cd');
    }
  });

  test('AD2: a field too short to hold the tag is REFUSED, not filled with a stub', () => {
    // wrong: filling it anyway with whatever fits. A record whose code cannot
    // carry the run tag cannot be found again, and an unfindable test record in a
    // shared system is worse than a refused test — nobody will ever clean it up
    // because nobody can identify it.
    const stamp = autoDateStamp(new Date('2026-11-30T09:00:00Z'));
    expect(() => autoValueOrRefuse('Code*', stamp, 'ab12cd', 4)).toThrow(/cannot be found again/);
    expect(autoValueOrRefuse('Code*', stamp, 'ab12cd', 6)).toBe('ab12cd');
  });

  test('AD4: a numeric field gets a value unique to the RUN, not a constant', () => {
    // wrong: a constant `1`, with a comment claiming uniqueness is carried by the
    // code and the name. The application answered in as many words:
    //
    //     400 — Property 'DisplayOrder' value '1' already exists.
    //           This field must be unique.
    //
    // Derived from the run tag rather than random, so a record found later with
    // display order 44718 can be traced to the run that made it.
    const a = autoNumber('9564bb');
    const b = autoNumber('458ca2');
    expect(a).not.toBe(b);
    for (const value of [a, b]) {
      const n = Number(value);
      // Above the small values a hand-maintained list is full of...
      expect(n).toBeGreaterThanOrEqual(AUTO_NUMBER_MIN);
      // ...and inside what the application said it accepts.
      expect(n).toBeLessThanOrEqual(AUTO_NUMBER_MAX);
    }
    // Same tag, same number — it is derived, so a re-read of a ledger entry
    // reproduces it rather than inventing a new one.
    expect(autoNumber('9564bb')).toBe(a);
    // A tag that is not hex degrades to the old constant rather than NaN, which
    // would be typed into the field as the literal text "NaN".
    expect(autoNumber('zzzzzz')).toBe(AUTO_NUMBER);
  });

  test("AD5: the FIELD's own max wins over any assumption about the data", () => {
    // wrong: picking a range by reasoning about what values a human would have
    // entered. That is what the previous version did — 10,000 upwards, to stay
    // clear of small hand-entered numbers — and the application answered:
    //
    //     400 — Property 'DisplayOrder' must be <= 9999.
    //
    // The field knew its own bound the whole time. So `max` is read off the
    // element and respected, and the constant is only the fallback for a field
    // that declares none.
    for (const max of [9_999, 5_000, 1_500]) {
      const n = Number(autoNumber('9564bb', max));
      expect(n, `max=${max}`).toBeLessThanOrEqual(max);
      expect(n, `max=${max}`).toBeGreaterThanOrEqual(AUTO_NUMBER_MIN);
    }
    // A field too narrow to reach the floor still gets a SUBMITTABLE value:
    // uniqueness is lost and nothing pretends otherwise, but a value outside
    // the bound cannot be submitted at all.
    expect(Number(autoNumber('9564bb', 99))).toBeLessThanOrEqual(99);
    expect(Number(autoNumber('9564bb', 99))).toBeGreaterThan(0);
    // No max declared falls back to what the application told us.
    expect(Number(autoNumber('9564bb', null))).toBeLessThanOrEqual(AUTO_NUMBER_MAX);
  });

  test('AD3: a NAME says what it is, and falls back to a code when it must', () => {
    // wrong: a bare marker in the Name column. The person who finds one of these
    // in a list should not have to look up which suite made it.
    const stamp = autoDateStamp(new Date('2026-11-30T09:00:00Z'));
    expect(autoName(stamp, 'ab12cd', 'Brand', null)).toBe('AUTO-20261130-ab12cd Brand');
    expect(autoName(stamp, 'ab12cd', 'Brand', 12)).toBe('AUTO-ab12cd');
  });
});

test.describe('the write endpoint policy @unit', () => {
  const policy: WriteEndpointPolicy = {
    schemaVersion: 1,
    alwaysAllowed: [{ path: '/auth/api/Auth/login', why: 'the sign-in' }],
    modules: {
      Brand: { path: '/admin/api/Brand/Create', method: 'POST', observedOn: '2026-11-30' },
    },
  };
  const req = (over: Partial<{ method: string; path: string; origin: string }> = {}) =>
    ({
      method: 'POST',
      path: '/admin/api/Brand/Create',
      origin: 'api' as const,
      ...over,
    }) as Parameters<typeof judgeWriteRequest>[0];

  test("WE1: the pinned endpoint is allowed and ANOTHER module's is not", () => {
    // wrong: "this run may write" meaning "any non-GET anywhere on the
    // application". The difference between creating one Brand and issuing a write
    // against Purchase Orders is then a locator mistake.
    // `create`, not `allowed`: the pinned endpoint is permitted AND is the
    // request the test came to make, and those are two different questions.
    expect(judgeWriteRequest(req(), 'Brand', policy).kind).toBe('create');
    const wrong = judgeWriteRequest(
      req({ path: '/admin/api/PurchaseOrder/Create' }),
      'Brand',
      policy,
    );
    expect(wrong.kind).toBe('refused');
    expect(wrong.kind === 'refused' && wrong.why).toContain('not what "Brand" creates');
  });

  test('WE2: PUT, PATCH and DELETE are refused however the policy is written', () => {
    // wrong: putting the method check inside the endpoint lookup. This batch
    // CREATES. The other verbs modify or destroy a record that already exists —
    // somebody else's — and no entry should be able to make one acceptable, so the
    // method is judged above the path rather than through it.
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const verdict = judgeWriteRequest(req({ method }), 'Brand', policy);
      expect(verdict.kind, `${method} was not refused`).toBe('refused');
    }
  });

  test('WE3: the module\'s create is a CREATE, pinned or not — and that is not "allowed"', () => {
    // wrong: one verdict meaning both "permitted" and "this is the request you
    // came to make". The write spec counted its create as "anything the policy
    // did not simply allow", which worked while the modules were UNPINNED. The
    // moment they were pinned the same request came back allowed, the count went
    // to zero, and three tests threw "expected exactly ONE create request, saw 0"
    // — each having created a record, two of them unlogged for it.
    //
    // So the fixture is the pair that used to disagree: the same POST, once
    // against a pinned module and once against an unpinned one. Both are a
    // create; only the `pinned` flag differs.
    const unpinned = judgeWriteRequest(req({ path: '/admin/api/Tax/Create' }), 'Tax', policy);
    expect(unpinned.kind).toBe('create');
    expect(unpinned.kind === 'create' && unpinned.pinned).toBe(false);
    expect(unpinned.kind === 'create' && unpinned.pin).toEqual({
      path: '/admin/api/Tax/Create',
      method: 'POST',
    });

    const pinned = judgeWriteRequest(req(), 'Brand', policy);
    expect(pinned.kind, 'a pinned create is no longer counted as a create').toBe('create');
    expect(pinned.kind === 'create' && pinned.pinned).toBe(true);

    // §W — and the sign-in is NOT a create, or every run would count one.
    expect(judgeWriteRequest(req({ path: '/auth/api/Auth/login' }), 'Brand', policy).kind).toBe(
      'allowed',
    );
  });

  test('WE4: reads and third-party traffic are not writes', () => {
    // wrong: a rule that flags every request in a write run. The suite would fail
    // on its own page loads and on somebody else's font CDN, and the signal that
    // matters — one POST, to one endpoint — would be buried.
    expect(judgeWriteRequest(req({ method: 'GET' }), 'Brand', policy).kind).toBe('allowed');
    expect(judgeWriteRequest(req({ origin: 'third-party' }), 'Brand', policy).kind).toBe('allowed');
    expect(judgeWriteRequest(req({ path: '/auth/api/Auth/login' }), 'Brand', policy).kind).toBe(
      'allowed',
    );
  });
});
