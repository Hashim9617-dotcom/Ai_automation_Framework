import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { assessFillability, findRepoRoot, type FormSpec, type ProbedField } from '@aitp/shared';

/**
 * WHETHER A CREATE FORM CAN BE FILLED FROM A MEASUREMENT.
 *
 * This is the decision that gates every write in this batch, so it is a pure
 * function with its own tests rather than a paragraph in a brief. Get it wrong in
 * one direction and a module is needlessly deferred; get it wrong in the other
 * and a write is attempted against a shared development environment on a form
 * nobody has fully read.
 */
const ROOT = findRepoRoot();

function field(over: Partial<ProbedField> = {}): ProbedField {
  return {
    probeId: 'p0',
    label: 'Code*',
    required: true,
    requiredFrom: 'asterisk-in-label',
    control: 'text',
    placeholder: '',
    hasDefault: false,
    disabled: false,
    optionCount: null,
    ...over,
  };
}

/** Typed, not cast (§AD) — the instrument must supply every field the rule reads. */
function spec(over: Partial<FormSpec> = {}): FormSpec {
  return {
    schemaVersion: 1,
    module: 'Departments',
    entity: 'Department',
    dialogTitle: 'Create Department',
    probedAt: '2026-11-30T00:00:00.000Z',
    dismissedBy: 'cancel',
    tabs: [{ name: null, visited: true, why: 'no tabs' }],
    fields: [field()],
    ...over,
  };
}

test.describe('create-form fillability @unit', () => {
  test('F1: a fully-read form whose required fields are text is fillable', () => {
    // wrong: a rule so strict nothing passes. That is the reversed form of rule 2 —
    // a refusal that needs to know nothing about the form — and it would defer all
    // five modules while looking careful. This is the case that must come out YES.
    const verdict = assessFillability(spec());
    expect(verdict.fillable).toBe(true);
    expect(verdict.requiredLabels).toEqual(['Code*']);
  });

  test('F2: an UNVISITED panel makes a form unfillable, however tidy the rest looks', () => {
    // wrong: judging on the fields that were read. This is the whole reason the
    // rule exists: a module whose tabs could not be clicked produces exactly the
    // same field list as a module with two required text fields, and "no required
    // field found" is then a fact about the probe rather than about the form.
    // The fixture discriminates because everything else is identical to F1.
    const verdict = assessFillability(
      spec({
        tabs: [
          { name: null, visited: true, why: 'the active panel' },
          { name: 'AI Config', visited: false, why: 'no role="tab"' },
        ],
      }),
    );
    expect(verdict.fillable).toBe(false);
    expect(verdict.why).toContain('never read');
    expect(verdict.why).toContain('AI Config');
  });

  test('F3: NO required field at all is a refusal, not a free pass', () => {
    // wrong: treating an empty required set as "nothing to fill, so go ahead". A
    // form that requires nothing is far more likely to mean the probe read the
    // wrong element than that the application accepts an empty submit — and the
    // cheap mistake is deferring, the expensive one is submitting.
    const verdict = assessFillability(spec({ fields: [field({ required: false })] }));
    expect(verdict.fillable).toBe(false);
    expect(verdict.why).toContain('no required field');
  });

  test('F4: a required control we cannot fill deterministically blocks it, by name', () => {
    // wrong: a yes/no with no reason. The deferral has to say WHICH field and WHICH
    // control, or the next person re-measures the whole form to find out.
    const verdict = assessFillability(
      spec({ fields: [field(), field({ probeId: 'p1', label: 'Logo*', control: 'file' })] }),
    );
    expect(verdict.fillable).toBe(false);
    expect(verdict.why).toContain('Logo*');
    expect(verdict.why).toContain('[file]');
    // An OPTIONAL file input does not block anything — only required ones do, or
    // Departments and Categories would be deferred over an image nobody must set.
    expect(
      assessFillability(
        spec({
          fields: [
            field(),
            field({ probeId: 'p1', label: 'Image', control: 'file', required: false }),
          ],
        }),
      ).fillable,
    ).toBe(true);
  });

  test('F5: a required dropdown is fillable only when it HAS options', () => {
    // wrong: accepting any select. A dropdown whose options load from an API and
    // came back empty cannot be filled at all, and picking "the first option" of
    // nothing is how a test fills a required field with nothing and reports a
    // validation error as an application defect.
    const withOptions = field({ label: 'Family*', control: 'select', optionCount: 4 });
    const empty = field({ label: 'Family*', control: 'select', optionCount: 0 });
    const unknown = field({ label: 'Family*', control: 'combobox', optionCount: null });
    expect(assessFillability(spec({ fields: [withOptions] })).fillable).toBe(true);
    expect(assessFillability(spec({ fields: [empty] })).fillable).toBe(false);
    expect(assessFillability(spec({ fields: [unknown] })).fillable).toBe(false);
  });

  test('F7: a field the APPLICATION demands and the probe never saw blocks it', () => {
    // wrong: judging on the probe's field list alone, which is what this rule did
    // until the application disagreed with it. The probe queries input, select,
    // textarea and the combobox roles; a dropdown built from a button and a
    // portalled list matches none of them. Three of five forms were called
    // fillable on that basis and all three were refused by the application —
    // `UOM Family is required.` — so the clean field list was a fact about the
    // query, not about the form.
    const blind = spec({ validationRequired: ['UOM Family'] });
    const verdict = assessFillability(blind);
    expect(verdict.fillable).toBe(false);
    expect(verdict.why).toContain('UOM Family');
    expect(verdict.why).toContain('never found');

    // §W — the silent case, and it is what keeps this from refusing everything: a
    // demanded field the probe DID find is not a blind spot, so a form whose
    // validation names only visible fields stays fillable.
    expect(assessFillability(spec({ validationRequired: ['Code'] })).fillable).toBe(true);
    // The trailing asterisk on a probed label is matched past, or every required
    // field would look unseen.
    expect(assessFillability(spec({ validationRequired: ['Code*'] })).fillable).toBe(true);
    expect(assessFillability(spec({ validationRequired: [] })).fillable).toBe(true);
  });

  test('F6: the REAL probed specs parse and are judged — not only synthetic ones', () => {
    // wrong: testing the rule on fixtures alone (§AK). The files that ship are what
    // the write batch acts on, and a probe that wrote a malformed one would be
    // found by a failing live run rather than here.
    const dir = path.join(ROOT, 'config', 'apps', 'ecom', 'forms');
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length, 'no probed form specs on disk').toBeGreaterThan(0);

    for (const file of files) {
      const parsed = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as FormSpec;
      expect(parsed.schemaVersion, `${file}: wrong schemaVersion`).toBe(1);
      expect(parsed.fields.length, `${file}: no fields`).toBeGreaterThan(0);
      // NO VALUE may be in a committed form spec. `hasDefault` records that one
      // existed; the value itself could be live data and belongs nowhere near git.
      const raw = readFileSync(path.join(dir, file), 'utf8');
      expect(raw, `${file}: a form spec carries a "value" key`).not.toMatch(/"value"\s*:/);
      // And the rule can judge it without throwing, which is the half that would
      // otherwise be discovered mid-run.
      expect(typeof assessFillability(parsed).fillable).toBe('boolean');
    }
  });
});
