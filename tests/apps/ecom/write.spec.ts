import { readFileSync } from 'node:fs';
import { assessFillability, type FormSpec, type ProbedField } from '@aitp/shared';
import type { Locator } from '@playwright/test';
import { test, expect } from './fixtures';
import { ModulePage } from './components';
import { PROBE_MODULES, formSpecPath } from './form-spec';
import {
  AUTO_NUMBER,
  autoDateStamp,
  autoName,
  autoValueOrRefuse,
  type CreatedRecord,
} from './auto-data';
import { recordCreated } from './created-ledger';
import { judgeWriteRequest, loadWriteEndpoints } from './write-endpoints';

/**
 * THE FIRST WRITES THIS SUITE HAS EVER MADE.
 *
 * Five modules, one create each where the form could be fully read, and one
 * blocked-submit negative each. Everything else about the ecom suite stays
 * exactly as it was: these tests carry `@write` and nothing else, so no smoke,
 * nightly or diagnose selector can collect them, and `checkWriteGate` refuses
 * unless the application, the environment, the resolved HOST, an explicit
 * variable and an explicit `--grep @write` all agree.
 *
 * ## What decides which modules get a positive create
 *
 * `assessFillability`, reading the probed form spec — not the QA sheet, which
 * names fields these forms do not have, and not a judgement made while writing
 * this file. A module whose dialog has panels the probe could not open is
 * DEFERRED, because "no required field found" would be a fact about the probe.
 *
 * ## Why the negative also clicks submit
 *
 * A validation test that never submits proves the form has a disabled button, not
 * that the application refuses the record. So it fills every required field but
 * one, submits, and asserts the application sent NOTHING — which is a measurement
 * of client-side validation and the strongest form of "no record was created".
 */

const stamp = autoDateStamp(new Date());

function loadSpec(entity: string): FormSpec {
  return JSON.parse(readFileSync(formSpecPath(entity), 'utf8')) as FormSpec;
}

/** The field a module's code goes in: the first required text field. */
function codeField(spec: FormSpec): ProbedField | undefined {
  return spec.fields.find((f) => f.required && f.control === 'text');
}

/** The field a module's name goes in: the second required text field, if any. */
function nameField(spec: FormSpec): ProbedField | undefined {
  return spec.fields.filter((f) => f.required && f.control === 'text')[1];
}

function locate(module: ModulePage, field: ProbedField): Locator {
  return module.drawer.root().first().locator(`[data-aitp-probe="${field.probeId}"]`).first();
}

/**
 * Fills one field with an AUTO value and returns what was typed.
 *
 * `maxlength` is read off the live element, never configured: a limit belongs to
 * the application, and a guessed one is how a create fails with "value too long"
 * and gets written up as a platform defect.
 */
async function fillField(
  module: ModulePage,
  field: ProbedField,
  runTag: string,
  role: 'code' | 'name' | 'other',
): Promise<string> {
  const element = locate(module, field);
  const max = await element.getAttribute('maxlength');
  const maxLength = max === null ? null : Number(max);

  if (field.control === 'number') {
    await element.fill(AUTO_NUMBER);
    return AUTO_NUMBER;
  }
  if (field.control === 'checkbox') {
    await element.check();
    return 'checked';
  }
  const value =
    role === 'name'
      ? autoName(stamp, runTag, module.entity, maxLength)
      : autoValueOrRefuse(field.label, stamp, runTag, maxLength);
  await element.fill(value);
  return value;
}

/** Re-probes the live dialog so `data-aitp-probe` markers exist on this page. */
async function stampProbeIds(module: ModulePage, spec: FormSpec): Promise<void> {
  const applied = await module.drawer
    .root()
    .first()
    .evaluate(
      (dialog, ids: string[]) => {
        const candidates = Array.from(
          dialog.querySelectorAll('input, select, textarea, [role="combobox"]'),
        ).filter((el) => !/^search\b/i.test(el.getAttribute('placeholder') ?? ''));
        let n = 0;
        for (const el of candidates) {
          if (n >= ids.length) break;
          el.setAttribute('data-aitp-probe', ids[n]!);
          n += 1;
        }
        return n;
      },
      spec.fields.map((f) => f.probeId),
    );

  /**
   * §T — the markers landed on something.
   *
   * If the live dialog has fewer fields than the spec, every locator below
   * resolves to nothing and `fill` fails with a timeout that reads like a slow
   * page. This turns that into a sentence naming the disagreement, which is also
   * the signal that the form has CHANGED since it was probed — the one event
   * that would make every decision in this file stale.
   */
  expect(
    applied,
    `${module.entity}: the live dialog has ${applied} fillable field(s) and the probed spec ` +
      `has ${spec.fields.length}. The form has changed since it was probed; re-run the ` +
      'form probe before writing anything.',
  ).toBe(spec.fields.length);
}

test.describe('Ecom master create @ecom @write', () => {
  for (const probe of PROBE_MODULES) {
    const spec = loadSpec(probe.entity);
    const verdict = assessFillability(spec);
    const code = codeField(spec);
    const name = nameField(spec);

    /**
     * DEFERRED modules still get a test, and it is a SKIP with the reason.
     *
     * Not an omission. A module missing from this file looks identical to a
     * module nobody thought of, and the whole point of the fillability rule is
     * that the reason a create was not attempted is on the record.
     */
    if (!verdict.fillable || !code) {
      test.skip(`${probe.module} create — DEFERRED`, () => {
        test.info().annotations.push({ type: 'deferred', description: verdict.why });
      });
      continue;
    }

    test(`${probe.module}: create one record with AUTO data`, async ({
      page,
      ensureSignedIn,
      network,
      writePermit,
    }, testInfo) => {
      // wrong: a test that submits and asserts a toast. A toast is the
      // application telling us what it believes; the record existing is what we
      // came for. This asserts BOTH halves independently — the create returned
      // 2xx on the wire, and the grid finds the exact code afterwards — because
      // either alone has been enough to report a success that was not one.
      const session = writePermit(probe.entity, testInfo.tags);
      const policy = loadWriteEndpoints();

      const module = new ModulePage(page, probe.entity);
      await module.open();
      const reLogged = await ensureSignedIn(page);
      if (reLogged) await module.open();

      await module.openCreate();
      await stampProbeIds(module, spec);

      const typed = new Map<string, string>();
      for (const field of spec.fields) {
        if (!field.required) continue;
        const role = field === code ? 'code' : field === name ? 'name' : 'other';
        typed.set(field.label, await fillField(module, field, session.runTag, role));
      }

      const codeValue = typed.get(code.label)!;
      const nameValue = name ? typed.get(name.label)! : codeValue;

      const before = network.requests.length;
      await module.drawer.submitOnce('Create', session, probe.entity);
      await module.drawer.waitForClosed(20_000).catch(() => {
        /* a form that stays open is judged by the network record below, not here */
      });

      // ---- what went on the wire, judged against the pinned policy ----
      const sent = network.requests.slice(before).filter((r) => r.method !== 'GET');
      const creates = sent.filter(
        (r) => judgeWriteRequest(r, probe.entity, policy).kind !== 'allowed',
      );
      for (const request of sent) {
        const judged = judgeWriteRequest(request, probe.entity, policy);
        if (judged.kind === 'refused') {
          throw new Error(`${probe.module}: a forbidden write was sent — ${judged.why}`);
        }
        if (judged.kind === 'observed') {
          testInfo.annotations.push({
            type: 'write-endpoint-observed',
            description: `${probe.entity}: ${judged.pin.method} ${judged.pin.path}`,
          });
        }
      }
      /**
       * IF NOTHING WENT OUT, ASK THE APPLICATION WHY — and put the answer in the
       * failure.
       *
       * The first write run ended here for all three fillable modules with
       * "expected exactly ONE create request, saw 0", which says only that the
       * submit did nothing. The dialog was still on screen saying
       * `UOM Family is required.` — a required control the form probe cannot see,
       * because it is not an `input`, a `select` or anything carrying a combobox
       * role.
       *
       * So the message is read off the page and reported. That turns a dead end
       * into the measurement the next pass needs, and it is free: the dialog is
       * already open and reading it sends nothing.
       */
      if (creates.length === 0) {
        const messages = await module.drawer
          .root()
          .first()
          .locator('text=/is required|required field|cannot be empty/i')
          .allInnerTexts()
          .catch(() => [] as string[]);
        const said = [...new Set(messages.map((m) => m.trim()).filter(Boolean))];
        testInfo.annotations.push({
          type: 'create-blocked-by',
          description:
            said.length > 0
              ? `${probe.module}: ${said.join(' | ')}`
              : `${probe.module}: the submit sent nothing and the dialog showed no message`,
        });
        expect(
          said,
          `${probe.module}: the create sent nothing. The application says these fields are ` +
            'required, and the form probe did not find them — they are controls it cannot ' +
            'see, so `assessFillability` called this form fillable when it is not',
        ).toEqual([]);
      }

      expect(
        creates.length,
        `${probe.module}: expected exactly ONE create request, saw ${creates.length}`,
      ).toBe(1);

      const create = creates[0]!;
      expect(
        create.status,
        `${probe.module}: the create returned ${create.status}, not a 2xx`,
      ).toBeLessThan(300);
      expect(create.status).toBeGreaterThanOrEqual(200);

      // ---- and the record is really there, found by an EXACT search ----
      await module.open();
      const search = module.grid.search().first();
      let verified = false;
      if ((await search.count()) > 0) {
        await search.fill(codeValue);
        await expect(async () => {
          const text = await module.grid.rows().allInnerTexts();
          expect(text.join('\n')).toContain(codeValue);
        }).toPass({ timeout: 15_000 });
        verified = true;
      }

      const record: CreatedRecord = {
        module: probe.module,
        entity: probe.entity,
        code: codeValue,
        name: nameValue,
        createdId: null,
        endpoint: create.path,
        status: create.status,
        verifiedInGrid: verified,
        at: new Date().toISOString(),
      };
      recordCreated(testInfo, record);

      expect(verified, `${probe.module}: ${codeValue} was not found in the grid afterwards`).toBe(
        true,
      );
      expect(session.remaining(), 'the write budget was not spent exactly once').toBe(0);
    });
  }
});

test.describe('Ecom master create validation @ecom @write', () => {
  for (const probe of PROBE_MODULES) {
    const spec = loadSpec(probe.entity);
    const required = spec.fields.filter((f) => f.required);
    const target = required.find((f) => f.control === 'text') ?? required[0];

    if (!target) {
      test.skip(`${probe.module} required-field validation — DEFERRED`, () => {
        test.info().annotations.push({
          type: 'deferred',
          description: `${probe.module}: the probe found no required field to leave blank`,
        });
      });
      continue;
    }

    test(`${probe.module}: a blank ${target.label} is refused, and nothing is sent`, async ({
      page,
      ensureSignedIn,
      network,
      writePermit,
    }, testInfo) => {
      // wrong: leaving the WHOLE form blank. Any required field could then be the
      // one blocking it, so the test would pass over an application that ignores
      // this field entirely — the discriminating-fixture failure. Every other
      // required field is filled, so the only thing missing is the one named in
      // the title.
      const session = writePermit(probe.entity, testInfo.tags);

      const module = new ModulePage(page, probe.entity);
      await module.open();
      const reLogged = await ensureSignedIn(page);
      if (reLogged) await module.open();

      await module.openCreate();
      await stampProbeIds(module, spec);

      for (const field of spec.fields) {
        if (!field.required || field === target) continue;
        await fillField(module, field, session.runTag, field.control === 'text' ? 'code' : 'other');
      }

      const before = network.requests.length;
      await module.drawer.submitOnce('Create', session, probe.entity);

      /**
       * The dialog must STAY OPEN, and nothing may go on the wire.
       *
       * Two assertions because they can disagree: a form that closes having sent
       * nothing has lost the user's input silently, and a form that stays open
       * having sent a POST has created a record while looking like it refused.
       * Both are findings, and only asking both can tell them apart.
       */
      await page.waitForTimeout(2_000);
      const sent = network.requests.slice(before).filter((r) => r.method !== 'GET');
      const business = sent.filter(
        (r) => judgeWriteRequest(r, probe.entity, loadWriteEndpoints()).kind !== 'allowed',
      );
      expect(
        business.map((r) => `${r.method} ${r.path}`),
        `${probe.module}: a submit with a blank ${target.label} sent a write`,
      ).toEqual([]);
      expect(
        await module.drawer.isOpen(),
        `${probe.module}: the dialog closed on a submit with a blank ${target.label}`,
      ).toBe(true);

      await module.drawer.dismiss();
    });
  }
});
