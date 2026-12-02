import { readFileSync } from 'node:fs';
import {
  CREATE_REFUSED_ANNOTATION,
  RECONCILE_ANNOTATION,
  assessFillability,
  type FormSpec,
  type ProbedField,
} from '@aitp/shared';
import type { Locator } from '@playwright/test';
import { test, expect } from './fixtures';
import { ModulePage, selectFirstOption } from './components';
import { PROBE_MODULES, formSpecPath } from './form-spec';
import {
  autoNumber,
  autoDateStamp,
  autoName,
  autoValueOrRefuse,
  type CreatedRecord,
} from './auto-data';
import { recordCreated } from './created-ledger';
import { describeApiError, extractApiErrorMessages } from './api-error';
import { judgeWriteRequest, loadWriteEndpoints } from './write-endpoints';
import { reconcile, reconcileMessage } from './reconcile';
import { escapedMessage } from './rehearsal';

/**
 * THE FIRST WRITES THIS SUITE HAS EVER MADE.
 *
 * Five modules, one create each where the form could be fully read, and one
 * blocked-submit negative each. Everything else about the ecom suite stays
 * exactly as it was: these tests carry `@write` and nothing else, so no smoke,
 * nightly or diagnose selector can collect them, and `checkWriteGate` refuses
 * unless the application, the environment, the resolved HOST, an explicit
 * variable and an explicit `--grep "@write"` all agree.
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
    /**
     * Derived from the run tag, and BOUNDED BY THE FIELD'S OWN `max`.
     *
     * Two refusals taught this one line. First
     * `Property 'DisplayOrder' value '1' already exists`, because a constant
     * collides; then `Property 'DisplayOrder' must be <= 9999`, because the
     * replacement reasoned about what values a human would have entered
     * instead of asking the field what it accepts. The field knew.
     */
    const rawMax = await element.getAttribute('max');
    const max = rawMax === null ? null : Number(rawMax);
    const value = autoNumber(runTag, Number.isFinite(max) ? max : null);
    await element.fill(value);
    return value;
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
      stampableFields(spec).map((f) => f.probeId),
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
    `${module.entity}: the live dialog has ${applied} stampable field(s) and the probed spec ` +
      `has ${stampableFields(spec).length}. The form has changed since it was probed; re-run ` +
      'the form probe before writing anything.',
  ).toBe(stampableFields(spec).length);
}

/**
 * The fields that live in the DOM as real inputs, which is what can be stamped.
 *
 * A `custom-dropdown` is a `div` with no role and no association to its label,
 * so it cannot be found by a query and is located by its LABEL at fill time
 * instead. Counting it here would make the assertion above fail on every form
 * that has one — which is how a correct guard starts looking like a bug.
 */
function stampableFields(spec: FormSpec): ProbedField[] {
  return visibleFields(spec).filter((field) => field.control !== 'custom-dropdown');
}

/**
 * The fields on the panel the dialog OPENS on.
 *
 * Departments and Brands render three panels and two; the probe reads all of
 * them, so the spec lists sixteen fields where the open dialog shows six. A
 * stamp that counted all sixteen would fail on every tabbed form.
 *
 * `tab === null` covers an untabbed dialog, where every field is showing.
 */
function visibleFields(spec: FormSpec): ProbedField[] {
  const first = spec.declaredTabs?.[0] ?? null;
  return spec.fields.filter((field) => (field.tab ?? null) === first);
}

/**
 * Nothing REQUIRED may hide on a panel this test does not open.
 *
 * Checked rather than assumed. Today every required field on all five forms is
 * on the first panel — but a form that grows a required field on `SEO Config`
 * would otherwise be submitted without it, and the application's refusal would
 * be reported as a mysterious 400 rather than as the obvious thing it is.
 */
function requiredOffFirstPanel(spec: FormSpec): ProbedField[] {
  const visible = new Set(visibleFields(spec));
  return spec.fields.filter((field) => field.required && !visible.has(field));
}

/**
 * A WRITE IS NEVER RETRIED.
 *
 * The first real write run created FOUR records where three were intended:
 * Playwright retried each failed test, and a `WriteSession` is built per
 * attempt, so the one-submit budget reset and the second attempt created a
 * second record. The budget was doing its job within an attempt and had nothing
 * to say across them.
 *
 * `retries: 0` is the fix, and it belongs here rather than in the environment
 * config: `config/env/ecom.json` sets `retries: 1` for good reasons that apply
 * to every read-only test, and a write is the one kind of test where a retry is
 * not a second chance but a second record in somebody else's database.
 */
test.describe.configure({ retries: 0 });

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
      test.skip(`${probe.caseId} ${probe.module} create — DEFERRED`, () => {
        test.info().annotations.push({ type: 'deferred', description: verdict.why });
      });
      continue;
    }

    /**
     * TITLED WITH THE SHEET'S OWN CASE ID, leading, because that is where
     * `caseIdOf` reads it from and it is how every read-only Ecom case is titled.
     *
     * Without it the Case ID column of the mail was an em dash on exactly the
     * rows about the one thing in the run that changed a customer's data.
     */
    test(`${probe.caseId} ${probe.module}: create one record with AUTO data`, async ({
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
      const session = await writePermit(probe.entity, testInfo.tags);
      const policy = loadWriteEndpoints();

      const module = new ModulePage(page, probe.entity);
      await module.open();
      const reLogged = await ensureSignedIn(page);
      if (reLogged) await module.open();

      await module.openCreate();
      await stampProbeIds(module, spec);

      const typed = new Map<string, string>();
      expect(
        requiredOffFirstPanel(spec).map((f) => f.label),
        `${probe.module}: a required field is on a panel this test does not open`,
      ).toEqual([]);

      /**
       * A field the application says must be UNIQUE is filled even when it is
       * optional — its default is the collision.
       */
      const mustBeUnique = (field: ProbedField): boolean =>
        (spec.uniqueFields ?? []).some(
          (name) =>
            name.replace(/[^a-z0-9]/gi, '').toLowerCase() ===
            field.label.replace(/[^a-z0-9]/gi, '').toLowerCase(),
        );

      for (const field of visibleFields(spec)) {
        if (!field.required && !mustBeUnique(field)) continue;
        if (field.control === 'custom-dropdown') {
          // Located by LABEL and picked by POSITION — the option's text is a
          // customer's reference data and never enters this test.
          const picked = await selectFirstOption(
            page,
            module.drawer,
            field.label,
            `dd${field.probeId}`,
          );
          expect(
            picked.selected,
            `${probe.module}: picking an option for "${field.label}" did not change the control`,
          ).toBe(true);
          typed.set(field.label, `option #${picked.pickedIndex + 1} of ${picked.optionCount}`);
          continue;
        }
        const role = field === code ? 'code' : field === name ? 'name' : 'other';
        typed.set(field.label, await fillField(module, field, session.runTag, role));
      }

      const codeValue = typed.get(code.label)!;
      const nameValue = name ? typed.get(name.label)! : codeValue;

      /**
       * THE REFUSAL MESSAGE, captured at the only moment it exists.
       *
       * `recordNetwork` deliberately keeps no bodies — a response body on this
       * application is a customer's record. So a listener is attached for the
       * submit alone, reads the body of a FAILING non-GET only, extracts the
       * allowlisted message keys, and keeps nothing else. The raw body never
       * leaves this closure.
       */
      const serverSaid: string[] = [];
      page.on('response', (response) => {
        if (response.request().method() === 'GET' || response.status() < 400) return;
        void response
          .json()
          .then((body: unknown) => serverSaid.push(...extractApiErrorMessages(body)))
          .catch(() => {
            /* not JSON, or already consumed — the status is still reported */
          });
      });

      const before = network.requests.length;
      await module.drawer.submitOnce('Create', session, probe.entity);
      await module.drawer.waitForClosed(20_000).catch(() => {
        /* a form that stays open is judged by the network record below, not here */
      });

      // ---- what went on the wire, judged against the pinned policy ----
      /**
       * IN A REHEARSAL, NOTHING MAY HAVE LEFT THE BROWSER — measured, not assumed.
       *
       * Two independent checks, because they fail differently. The interceptor's
       * own log says what it ABORTED, which names a request nobody predicted;
       * the network record says what the page actually sent, which is the claim
       * a reader cares about. A fulfilled route never reaches the recorder, so a
       * clean record here really does mean nothing travelled.
       */
      if (session.rehearsal !== 'off') {
        const log = session.rehearsalLog!;
        // Anything the interceptor did not recognise was ABORTED, and any entry
        // here is a request that would have reached the application for real.
        expect(log.aborted, escapedMessage(probe.entity, log)).toEqual([]);
        expect(
          log.fulfilled.length,
          `${probe.module}: the rehearsal expected exactly one intercepted create`,
        ).toBe(1);
        /**
         * AND NOTHING WAS CONTINUED, which is the claim that matters.
         *
         * A fulfilled route still fires a `response` event, so the recorder sees
         * the create and the count is 1 — it did not leave the browser, but the
         * recorder cannot know that. What CAN be shown is that every non-GET the
         * page made was accounted for by the interceptor: the handler has three
         * branches and the only one that reaches the network is for reads.
         */
        const nonGet = network.requests.slice(before).filter((r) => r.method !== 'GET');
        expect(
          nonGet.length,
          `${probe.module}: ${nonGet.length} non-GET request(s) were seen and the interceptor ` +
            `accounted for ${log.fulfilled.length + log.aborted.length} — the difference is a ` +
            'request that went to the server',
        ).toBe(log.fulfilled.length + log.aborted.length);
      }

      const sent = network.requests.slice(before).filter((r) => r.method !== 'GET');

      /**
       * ANYTHING THAT RETURNED 2xx IS A RECORD, written down BEFORE it is judged.
       *
       * Twice now a create landed and went unlogged — the first time because the
       * ledger sat behind a verification that threw, the second because a
       * classification bug threw before the ledger was reached at all. Both were
       * one assertion away from the ledger, which is one assertion too many.
       *
       * So the provisional entry comes from the NETWORK RECORD, which cannot be
       * wrong about what was sent, and it is written before any judgement. The
       * entry is refined below once the code is read back from the grid; an
       * early one with the typed code is far better than an accurate one that
       * never happens.
       */
      for (const request of sent) {
        if (request.status < 200 || request.status >= 300) continue;
        recordCreated(testInfo, {
          module: probe.module,
          entity: probe.entity,
          code: codeValue,
          name: nameValue,
          createdId: null,
          endpoint: request.path,
          status: request.status,
          verifiedInGrid: false,
          provisional: true,
          at: new Date().toISOString(),
        });
      }

      const creates = sent.filter(
        (r) => judgeWriteRequest(r, probe.entity, policy).kind === 'create',
      );
      for (const request of sent) {
        const judged = judgeWriteRequest(request, probe.entity, policy);
        if (judged.kind === 'refused') {
          throw new Error(`${probe.module}: a forbidden write was sent — ${judged.why}`);
        }
        if (judged.kind === 'create' && !judged.pinned) {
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
      /**
       * WHAT THE SERVER SAID, when it refused.
       *
       * Categories answered 400 to a create with every required field filled
       * and the run could report only the number — which sends nobody anywhere,
       * while the server was saying what was wrong the whole time. The body is
       * read through an ALLOWLIST of message-shaped keys, so the rejected
       * record, which is most of a 400 body on a create, never travels.
       */
      if (create.status >= 400) {
        const said = describeApiError(create.status, serverSaid);
        testInfo.annotations.push({
          type: CREATE_REFUSED_ANNOTATION,
          description: `${probe.module}: ${said}`,
        });
        throw new Error(
          `${probe.module}: the create was REFUSED — ${said}\n` +
            `  endpoint: ${create.method} ${create.path}\n` +
            '  Nothing was created and nothing is retried: a write is attempted once.',
        );
      }
      expect(
        create.status,
        `${probe.module}: the create returned ${create.status}, not a 2xx`,
      ).toBeLessThan(300);
      expect(create.status).toBeGreaterThanOrEqual(200);

      // ---- and the record is really there, found by an EXACT search ----
      await module.open();
      /**
       * THE LEDGER IS WRITTEN BEFORE THE VERIFICATION CAN FAIL.
       *
       * It used to be written after, and the first real write run showed what
       * that costs: Units of Measure returned 200 twice, the grid search then
       * threw, and `recordCreated` was never reached — so two records existed in
       * the application and NEITHER was in the run's ledger. A record nobody can
       * find is precisely the outcome this ledger exists to prevent, and it was
       * the ledger's own ordering that produced it.
       *
       * The verification now runs inside a `try` and its result is recorded
       * either way. A test that cannot confirm its record still FAILS, one
       * assertion further down — it simply fails having written down what it
       * created first.
       */
      /**
       * SEARCHED BY THE RUN TAG, not by the value that was typed.
       *
       * Measured 2026-12-01: Units of Measure stores `AUTO202612019564bb` for a
       * code typed as `AUTO-20261201-9564bb` — the application strips the
       * hyphens. Payment Terms keeps them. So a lookup for what the test typed
       * found nothing for one module and everything for another, and the run
       * reported a created record as unverified while it sat in the grid.
       *
       * The run tag is six alphanumeric characters and survives any such
       * normalisation, which is why it was chosen as the tail of every value in
       * the first place. What the application actually STORED is read back and
       * recorded, so the ledger holds the string somebody would search for.
       */
      const search = module.grid.search().first();
      let verified = false;
      let verifyError: string | null = null;
      let storedCode = codeValue;
      let rowsWithTag: string[] = [];
      try {
        if ((await search.count()) > 0) {
          await search.fill(session.runTag);
          await expect(async () => {
            const rows = await module.grid.rows().allInnerTexts();
            rowsWithTag = rows.filter((row) => row.includes(session.runTag));
            expect(
              rowsWithTag.length,
              `no row contains the run tag ${session.runTag}`,
            ).toBeGreaterThan(0);
            storedCode = rowsWithTag[0]!.match(/AUTO[A-Za-z0-9-]*/)?.[0] ?? codeValue;
          }).toPass({ timeout: 15_000 });
          verified = true;
        } else {
          verifyError = 'the list page has no search box, so a lookup was not possible';
        }
      } catch (error) {
        verifyError = (error as Error).message.split('\n')[0]?.slice(0, 160) ?? 'unknown';
      }

      const record: CreatedRecord = {
        module: probe.module,
        entity: probe.entity,
        // What the application STORED when it differs from what was typed, so
        // the ledger holds the string somebody would actually search for.
        code: storedCode,
        typedCode: storedCode === codeValue ? undefined : codeValue,
        name: nameValue,
        createdId: null,
        endpoint: create.path,
        status: create.status,
        verifiedInGrid: verified,
        at: new Date().toISOString(),
      };
      recordCreated(testInfo, record);
      if (verifyError !== null) {
        testInfo.annotations.push({
          type: 'created-but-unverified',
          description: `${probe.module} ${codeValue}: ${verifyError}`,
        });
      }

      /**
       * THE LEDGER AGAINST THE APPLICATION, before this test is allowed to pass.
       *
       * The ledger says what the run believes it created; the grid says what is
       * there. Until something compares them the ledger is a record of intent —
       * and the first write run left two records in the application that no
       * artifact mentioned, while reporting a failure about something else.
       *
       * Exactly one row for this run tag is the whole expectation: more is a
       * second submit, fewer is a create that did not land or a lookup that
       * cannot see it.
       */
      /**
       * IN A REHEARSAL, THE GRID CANNOT HOLD THE RECORD — and saying so is the
       * point rather than an excuse.
       *
       * Nothing reached the server, so a lookup must fail, and the reconciler
       * must report `in-ledger-not-in-grid`. That IS the expected verdict here,
       * and asserting it is what proves the reconciler ran at all: a rehearsal
       * that quietly skipped reconciliation would be exactly the kind of green
       * that cost three real records.
       */
      if (session.rehearsal !== 'off') {
        expect(
          verified,
          `${probe.module}: the grid found a record during a REHEARSAL — nothing was supposed ` +
            'to reach the server, so either the interception failed or this is stale data',
        ).toBe(false);
        const dryRun = reconcile(
          [
            {
              module: probe.module,
              entity: probe.entity,
              runTag: session.runTag,
              found: rowsWithTag.length,
              codes: [],
            },
          ],
          [record],
          1,
        );
        expect(
          dryRun.problems.map((p) => p.kind),
          `${probe.module}: the reconciler did not report the rehearsal's missing record`,
        ).toEqual(['in-ledger-not-in-grid']);
        testInfo.annotations.push({
          type: 'rehearsal',
          description:
            `${probe.module}: ledger 1, submits ${session.spent().length}, ` +
            `fulfilled ${session.rehearsalLog?.fulfilled.length ?? 0}, ` +
            `aborted ${session.rehearsalLog?.aborted.length ?? 0} — ` +
            'grid miss is EXPECTED in a rehearsal',
        });
        return;
      }

      const reconciliation = reconcile(
        [
          {
            module: probe.module,
            entity: probe.entity,
            runTag: session.runTag,
            found: rowsWithTag.length,
            codes: [
              ...new Set(rowsWithTag.map((r) => r.match(/AUTO[A-Za-z0-9-]*/)?.[0] ?? storedCode)),
            ],
          },
        ],
        [record],
        1,
      );
      testInfo.annotations.push({
        type: RECONCILE_ANNOTATION,
        description: `${probe.module}: ${reconciliation.summary.join(' ; ')}`,
      });
      if (reconciliation.problems.length > 0) {
        throw new Error(reconcileMessage(reconciliation));
      }

      expect(verified, `${probe.module}: ${codeValue} was not found in the grid afterwards`).toBe(
        true,
      );
      expect(session.remaining(), 'the write budget was not spent exactly once').toBe(0);
    });
  }
});

/**
 * NO CASE ID ON THESE, and that is the honest answer rather than a gap nobody got
 * to.
 *
 * `PROBE_MODULES.caseId` is each module's CREATE row. A refused-blank-field case
 * is a different row of the sheet and nobody has read its id off the workbook, so
 * the Case ID column shows an em dash here. An em dash says "no id recorded"; a
 * guessed `-004` would say something false about a row a QA would then go and
 * look at. Prefer the loud gap.
 */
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
      const session = await writePermit(probe.entity, testInfo.tags);

      const module = new ModulePage(page, probe.entity);
      await module.open();
      const reLogged = await ensureSignedIn(page);
      if (reLogged) await module.open();

      await module.openCreate();
      await stampProbeIds(module, spec);

      for (const field of visibleFields(spec)) {
        if (!field.required || field === target) continue;
        if (field.control === 'custom-dropdown') {
          await selectFirstOption(page, module.drawer, field.label, `dd${field.probeId}`);
          continue;
        }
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
      const business = sent.filter((r) => {
        const judged = judgeWriteRequest(r, probe.entity, loadWriteEndpoints());
        return judged.kind === 'create' || judged.kind === 'refused';
      });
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
