import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { findRepoRoot, type FormSpec } from '@aitp/shared';
import type { CreatedRecord } from '../apps/ecom/auto-data';
import { judgeWriteRequest, loadWriteEndpoints } from '../apps/ecom/write-endpoints';
import { reconcile, reconcileMessage, type GridFinding } from '../apps/ecom/reconcile';
import {
  MAX_MESSAGES,
  MAX_MESSAGE_LENGTH,
  describeApiError,
  extractApiErrorMessages,
} from '../apps/ecom/api-error';

/**
 * THE THREE MECHANISMS THE FIRST WRITE RUN PROVED WERE MISSING.
 *
 * Each is here because the run produced an outcome nothing could describe: a
 * write went to an endpoint nobody had pinned, two records existed that no
 * artifact mentioned, and a 400 was reported as the number 400.
 */

const record = (over: Partial<CreatedRecord> = {}): CreatedRecord => ({
  module: 'Units of Measure',
  entity: 'UnitOfMeasure',
  code: 'AUTO-20261201-9564bb',
  name: 'AUTO-20261201-9564bb UnitOfMeasure',
  createdId: null,
  endpoint: '/template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure',
  status: 200,
  verifiedInGrid: true,
  at: '2026-12-01T07:00:00.000Z',
  ...over,
});

const finding = (over: Partial<GridFinding> = {}): GridFinding => ({
  module: 'Units of Measure',
  entity: 'UnitOfMeasure',
  runTag: '9564bb',
  found: 1,
  codes: ['AUTO-20261201-9564bb'],
  ...over,
});

test.describe('the pinned write endpoints @unit', () => {
  test('P1: the three observed endpoints are pinned, and nothing else may be written', () => {
    // wrong: leaving the modules unpinned, which is the OBSERVE state — the most
    // permissive this mechanism has. It exists so a first run can discover where
    // a create goes; leaving it on afterwards keeps the weaker rule forever, and
    // the whole point of pinning is that the second run cannot write anywhere the
    // first did not.
    const policy = loadWriteEndpoints();
    for (const entity of ['Category', 'UnitOfMeasure', 'PaymentTerms']) {
      const pinned = policy.modules[entity];
      expect(pinned, `${entity} is not pinned`).toBeTruthy();
      expect(pinned!.method).toBe('POST');
      expect(pinned!.path).toBe(`/template/api/Dynamic/ByName/ECommerceERP/${entity}`);
      // Its own endpoint is permitted AND recognised as the create. One verdict
      // meaning both was the bug that made three tests count zero creates while
      // each had made one, and two of those went unlogged for it.
      const own = judgeWriteRequest(
        { method: 'POST', path: pinned!.path, origin: 'api' },
        entity,
        policy,
      );
      expect(own.kind).toBe('create');
      expect(own.kind === 'create' && own.pinned).toBe(true);
    }

    // ...and ANY other non-GET fails, which is the half that matters. Each of
    // these is a realistic mistake: another module's create, a verb that
    // destroys, and an endpoint that simply was not observed.
    const policyNow = loadWriteEndpoints();
    for (const bad of [
      { method: 'POST', path: '/template/api/Dynamic/ByName/ECommerceERP/PurchaseOrder' },
      { method: 'DELETE', path: '/template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure' },
      { method: 'PUT', path: '/template/api/Dynamic/ByName/ECommerceERP/UnitOfMeasure' },
      { method: 'POST', path: '/admin/api/UnitOfMeasure/Delete' },
    ]) {
      const verdict = judgeWriteRequest({ ...bad, origin: 'api' }, 'UnitOfMeasure', policyNow);
      expect(verdict.kind, `${bad.method} ${bad.path} was not refused`).toBe('refused');
    }
    // And NOTHING is left in observe mode, or a module could still write anywhere.
    const observing = Object.keys(policyNow.modules).filter((k) => !policyNow.modules[k]);
    expect(observing).toEqual([]);
  });
});

test.describe('ledger reconciliation @unit', () => {
  test('R1: a record in the GRID and not in the ledger is a failure, by name', () => {
    // wrong: trusting the ledger. It says what a run BELIEVES it created, and on
    // 2026-12-01 two Units of Measure records existed in the application with
    // neither in the ledger — because the ledger was written after an assertion
    // that threw. The run reported a different failure entirely, so nothing in
    // any artifact mentioned them. This is the fixture built from those two.
    const result = reconcile(
      [
        finding({
          runTag: '9564bb',
          found: 2,
          codes: ['AUTO-20261201-9564bb', 'AUTO-20261201-458ca2'],
        }),
      ],
      [],
      1,
    );
    const unlogged = result.problems.filter((p) => p.kind === 'in-grid-not-in-ledger');
    expect(unlogged).toHaveLength(1);
    expect(unlogged[0]!.why).toContain('AUTO-20261201-9564bb');
    expect(unlogged[0]!.why).toContain('AUTO-20261201-458ca2');
    expect(reconcileMessage(result)).toContain('LEDGER RECONCILIATION FAILED');
  });

  test('R2: MORE records than expected is a duplicate, even when all are logged', () => {
    // wrong: comparing the grid against the ledger alone. Two records written
    // down and two in the grid MATCH by that measure — and that is exactly the
    // retry case, where the ledger is right about what it saw and wrong about
    // what should have happened. The expected count is passed in for this reason
    // and is not derived from the ledger.
    const result = reconcile(
      [
        finding({
          module: 'Payment Terms',
          entity: 'PaymentTerms',
          runTag: '55fd51',
          found: 2,
          codes: ['AUTO-20261201-55fd51', 'AUTO-20261201-960e24'],
        }),
      ],
      [
        record({ module: 'Payment Terms', entity: 'PaymentTerms', code: 'AUTO-20261201-55fd51' }),
        record({ module: 'Payment Terms', entity: 'PaymentTerms', code: 'AUTO-20261201-960e24' }),
      ],
      1,
    );
    const duplicates = result.problems.filter((p) => p.kind === 'duplicate');
    expect(duplicates, 'two records for a one-create test was not reported').toHaveLength(1);
    expect(duplicates[0]!.why).toContain('2 record(s)');
  });

  test('R3: a clean run reports NO problem — the rule discriminates', () => {
    // wrong: §W, and the reversed form of rule 2. A reconciler that failed every
    // run would catch both cases above perfectly and be worthless, because the
    // thing it must also do is stay silent when the ledger and the application
    // agree. This is the fixture where they do.
    const result = reconcile([finding()], [record()], 1);
    expect(result.problems).toEqual([]);
    expect(result.summary[0]).toContain('matched');
  });

  test('R4: a record in the LEDGER and not in the grid is its own finding', () => {
    // wrong: checking one direction. A create that returned 2xx and cannot be
    // found afterwards is either a write that did not land or a lookup that
    // cannot see it — and those want different people. Merging them with the
    // unlogged case would make the list useless to both.
    const result = reconcile([finding({ found: 0, codes: [] })], [record()], 1);
    const missing = result.problems.filter((p) => p.kind === 'in-ledger-not-in-grid');
    expect(missing).toHaveLength(1);
    expect(missing[0]!.why).toContain('AUTO-20261201-9564bb');
  });
});

test.describe('the unique-field answer @unit', () => {
  test('U1: the application names the field, and it is filled even when optional', () => {
    // wrong: filling only required fields. `Display Order` is NOT required and
    // arrives with a default of `1`, so it was never filled and the default was
    // submitted — colliding with the first record anybody ever created:
    //
    //     400 — Property 'DisplayOrder' value '1' already exists.
    //           This field must be unique.
    //
    // That is also the entire explanation of the Categories 400 that had been
    // open since 2026-12-01, and it was never anything to do with Categories.
    //
    // The list is the application's OWN answer, not a guess about which
    // defaults are safe: `Hierarchy Level` also defaults and nothing says it
    // must be unique, so nothing touches it.
    const dir = path.join(findRepoRoot(), 'config', 'apps', 'ecom', 'forms');
    for (const file of ['Department.json', 'Category.json']) {
      const spec = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as FormSpec;
      expect(spec.uniqueFields, `${file} does not record the field the server named`).toContain(
        'Display Order',
      );
      const field = spec.fields.find((f) => f.label === 'Display Order');
      expect(field, `${file} has no Display Order field`).toBeTruthy();
      // The discriminating pair: it is OPTIONAL and it DEFAULTS. Either alone
      // would not have caused this — an optional field with no default is left
      // empty, and a required one was already being filled.
      expect(field!.required).toBe(false);
      expect(field!.hasDefault).toBe(true);
    }

    // §W — and a module the server never complained about declares nothing, so
    // this is a recorded answer rather than a blanket "fill every default".
    const uom = JSON.parse(readFileSync(path.join(dir, 'UnitOfMeasure.json'), 'utf8')) as FormSpec;
    expect(uom.uniqueFields ?? []).toEqual([]);
  });
});

test.describe('API error capture @unit', () => {
  test('E1: the message is extracted from the shapes servers actually use', () => {
    // wrong: reporting "the create returned 400" and nothing else, which is what
    // Categories got. The number sends nobody anywhere; the server was saying
    // what was wrong the whole time.
    expect(extractApiErrorMessages({ message: 'Department is required' })).toEqual([
      'Department is required',
    ]);
    expect(extractApiErrorMessages({ title: 'Validation failed' })).toEqual(['Validation failed']);
    expect(extractApiErrorMessages({ errors: { Code: ['must be unique'] } })).toEqual([
      'must be unique',
    ]);
    expect(extractApiErrorMessages({ errors: { Code: 'must be unique' } })).toEqual([
      'Code: must be unique',
    ]);
    expect(extractApiErrorMessages('plain text complaint')).toEqual(['plain text complaint']);
  });

  test('E2: the REJECTED RECORD never comes back with the message', () => {
    // wrong: walking the whole body. A 400 on a create is mostly the record that
    // was refused, echoed field by field — which is precisely what must not reach
    // a report or an email. The reader walks only into values found under an
    // ALLOWED key, so a `data` or `payload` holding the record is never
    // descended into (§AC: a key nobody listed is not included on the chance it
    // might be a message).
    const body = {
      message: 'Validation failed',
      data: { Code: 'ACME-001', Name: 'Acme Trading LLC', ContactEmail: 'a@b.test' },
      payload: { secret: 'tok_live_abc123' },
      record: { id: 4821 },
    };
    const messages = extractApiErrorMessages(body);
    expect(messages).toEqual(['Validation failed']);
    const joined = JSON.stringify(messages);
    for (const leaked of ['ACME-001', 'Acme Trading LLC', 'a@b.test', 'tok_live_abc123', '4821']) {
      expect(joined, `${leaked} reached the captured message`).not.toContain(leaked);
    }
  });

  test('E3: messages are BOUNDED in number and in length', () => {
    // wrong: unbounded. A field-by-field validation list on a 21-field form, or a
    // server that puts a stack trace in `detail`, turns one failure into a report
    // nobody reads — and the useful first line is then the hardest part to find.
    const many = {
      errors: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`F${i}`, 'bad'])),
    };
    expect(extractApiErrorMessages(many).length).toBeLessThanOrEqual(MAX_MESSAGES);

    const long = { message: 'x'.repeat(5_000) };
    expect(extractApiErrorMessages(long)[0]!.length).toBe(MAX_MESSAGE_LENGTH);
  });

  test('E4: NO recognised message is said out loud, never reported as none', () => {
    // wrong: an empty list rendered as "400 — ". A server whose complaint this
    // reader cannot find and a server that sent no complaint are different, and
    // the first one means the allowlist needs a key added.
    expect(describeApiError(400, [])).toContain('no message field this reader recognises');
    expect(describeApiError(400, ['Department is required'])).toBe('400 — Department is required');
    expect(extractApiErrorMessages({ data: { Code: 'X' } })).toEqual([]);
    expect(extractApiErrorMessages(null)).toEqual([]);
    expect(extractApiErrorMessages(undefined)).toEqual([]);
  });
});
