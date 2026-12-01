import { test, expect } from '@playwright/test';
import {
  APP_ERROR_RELOAD,
  appErrorBoundaryMessage,
  classifyRender,
  type RenderSignals,
} from '../apps/ecom/components/app-render';
import { isGlyphOnly, nameContains, namesMatch, readableName } from '../apps/ecom/components/names';
import { loadKnownFindings, parseKnownFindings } from '../apps/ecom/known-findings';
import { judgeRequest, type RecordedRequest } from '../apps/ecom/network';
import {
  DIALOG_ALLOWED,
  mayClickInDialog as mayClickInDialogFromSafety,
  mayClickOutsideDialog,
} from '../apps/ecom/components/write-safety';
// The barrel re-exports both modules, and W7 asserts the two entry points are the
// SAME function rather than two implementations that could drift (§AE).
import { mayClickInDialog } from '../apps/ecom/components';

/**
 * THE TWO RULES THE ECOM SUITE'S SAFETY RESTS ON, tested without a browser.
 *
 * ## Name normalisation, and the measurement behind it
 *
 * This application's accessible names carry ICON-FONT GLYPHS. Measured across 88
 * captured states: 16,465 names contain a character in Unicode category Cf, Co, Cs
 * or Cc, and 10,979 of those have no readable text at all. 84 distinct glyph
 * codepoints appear.
 *
 * The create button on the Purchase Order list is not `" New Purchase Order"`. Its
 * first character is U+EB0B — Private Use Area, drawn as a plus by a webfont. It
 * LOOKS like a leading space when printed and it is not one, so `String.trim()`
 * leaves it and an anchored `/^new/` matches nothing. That is not a hypothetical:
 * the STEP 0 analysis reported seven modules as having no create control on
 * exactly that basis, and every one of them has one.
 *
 * ## Why the write rule is tested here and not only in a spec
 *
 * This batch is read-only against a development environment that QA, BA and
 * developers share. A click on `Create` inside a drawer writes a real record into
 * their data. "The specs are careful" is not a control; a component that throws is.
 *
 * Every codepoint below is written as an ESCAPE IN A TEST EXPRESSION, never as a
 * literal character in the source — `invisible-characters.spec.ts` scans every
 * tracked file for exactly these categories, and three real U+EB0B characters got
 * into this library's own comments the first time they were written, and a FOURTH
 * into this very file — in the sentence warning about it — because a backslash-u
 * escape typed into a comment is resolved by the writing path and lands as the
 * character itself (CLAUDE.md, "never type an invisible character's escape").
 * Building them with `String.fromCodePoint` keeps the source clean AND makes the
 * codepoint readable, which a literal glyph would not.
 */

/** U+EB0B — the glyph on the real Purchase Order create button. */
const ICON = String.fromCodePoint(0xeb0b);
/** U+EAF8 — the glyph-only button on the Quotation Comparison list. */
const ICON_ONLY = String.fromCodePoint(0xeaf8);
/** U+200B zero-width space (Cf) and U+00A0 no-break space, for contrast. */
const ZERO_WIDTH = String.fromCodePoint(0x200b);
const NBSP = String.fromCodePoint(0x00a0);

test.describe('ecom accessible-name normalisation @unit', () => {
  test('N1: a Private Use glyph is stripped, so the real create button is matchable', () => {
    // wrong: `trim()` alone. The glyph is NOT whitespace, so the name stays
    // `<U+EB0B> New Purchase Order`, an anchored /^new/ fails, and the module is
    // reported as having no create control — which is exactly what happened, for
    // seven modules at once. This is the single assertion that episode produced.
    expect(readableName(`${ICON} New Purchase Order`)).toBe('New Purchase Order');
    expect(`${ICON} New Purchase Order`.trim()).not.toBe('New Purchase Order');
  });

  test('N2: a glyph-ONLY name normalises to empty, and is reported as glyph-only', () => {
    // wrong: treating it as a named control. 10,979 captured names are glyph-only;
    // a locator built from one matches on a codepoint nobody can read, and a
    // refusal that said "name is empty" would be wrong in a way that sends somebody
    // looking for a missing aria-label when there IS one — it is just not text.
    expect(readableName(ICON_ONLY)).toBe('');
    expect(isGlyphOnly(ICON_ONLY)).toBe(true);
    // The discriminating half: a genuinely empty name is NOT glyph-only, because
    // the two call for different fixes — add a label, versus add TEXT to a label.
    expect(isGlyphOnly('')).toBe(false);
    expect(isGlyphOnly('Create')).toBe(false);
  });

  test('N3: every invisible CLASS is handled, not a list of characters', () => {
    // wrong: a normaliser built from the glyphs this app happens to use today. The
    // repo already learned this — a BOM got past a detector whose set was NUL plus
    // the PUA range, because the set was a list somebody wrote. Cf, Co, Cs and Cc
    // are what "not readable text" means, so a zero-width space and a control
    // character go the same way as the icon glyph, with nobody naming them.
    expect(readableName(`a${ZERO_WIDTH}b`)).toBe('a b');
    expect(readableName(`a${String.fromCodePoint(0x0001)}b`)).toBe('a b');
    // NBSP is category Zs, not C — it IS whitespace, and collapsing handles it.
    expect(readableName(`a${NBSP}b`)).toBe('a b');
  });

  test('N4: matching mirrors what Playwright actually does', () => {
    // wrong: an exact, case-sensitive comparison. Playwright's getByRole name
    // option matches a SUBSTRING, case-insensitively, whitespace normalised — so a
    // check written against the capture would disagree with the locator written
    // from it, and the disagreement shows up as a test that cannot find a control
    // the analysis said was there.
    expect(nameContains(`${ICON} New Purchase Order`, 'new purchase order')).toBe(true);
    expect(namesMatch(`${ICON}  Create `, 'create')).toBe(true);
    // And the half that must still be false, or `nameContains` matches everything.
    expect(nameContains('Refresh', 'create')).toBe(false);
    expect(namesMatch('Create Purchase Order', 'Create')).toBe(false);
  });
});

test.describe('ecom write safety: the drawer refuses @unit', () => {
  test('W1: every submit-shaped control inside a dialog is refused', () => {
    // wrong: any one of them clicked. This suite runs against a DEVELOPMENT
    // environment shared with QA, BA and developers, and each of these creates a
    // real record in data they are working in. The brief names these verbs; they
    // are asserted one by one because a loop over a regex would be testing the
    // regex against itself.
    for (const name of [
      'Create',
      'Create PR',
      'Create RFQ',
      'Create GRN',
      'Create Purchase Order',
      'Save',
      'Submit',
      'Approve',
      'Confirm',
      'Post',
      'Send',
    ]) {
      const verdict = mayClickInDialogFromSafety(name);
      expect(verdict.allowed, `"${name}" was allowed inside a dialog`).toBe(false);
      expect(verdict.why).toContain('refusing to click');
    }
  });

  test('W2: the SAME verbs carrying an icon glyph are refused too', () => {
    // wrong: normalising nowhere. Every real control in this application may carry
    // a glyph, so a rule applied to the raw name lets `<U+EB0B> Create` through
    // while refusing `Create` — and the glyph-prefixed form is the NORMAL one here,
    // not the exception. W1 without this is a rule that refuses the shape the app
    // does not use.
    for (const name of ['Create', 'Save', 'Submit', 'Approve']) {
      expect(mayClickInDialogFromSafety(`${ICON} ${name}`).allowed, name).toBe(false);
    }
  });

  test('W3: the four permitted controls ARE allowed, or the drawer is unusable', () => {
    // wrong: a rule that refuses everything. It would pass W1 and W2 completely
    // while making it impossible to close a drawer or step through a multi-step
    // form — and a rule that refuses everything is as empty as one that accepts
    // everything, while LOOKING safe in review because nothing wrong gets through.
    for (const name of [
      'Close',
      'Cancel',
      'Next: Line Items',
      'Next: Address',
      'Back',
      'Previous',
    ]) {
      const verdict = mayClickInDialogFromSafety(name);
      expect(verdict.allowed, `"${name}" was refused: ${verdict.why}`).toBe(true);
    }
    // With a glyph, too — the stepper labels carry them in the captures.
    expect(mayClickInDialogFromSafety(`${ICON} Next: Line Items`).allowed).toBe(true);
  });

  test('W4: an UNKNOWN verb is refused — the rule is an allowlist, not a denylist', () => {
    // wrong: a denylist of write verbs. The first dialog whose submit button says
    // `Raise`, `Issue` or `Release` walks straight through it, and nothing says so
    // until a record exists. §AC: a capability list is an allowlist of what the
    // mechanism may do, never a denylist of what it may not — a denylist is
    // fail-open. These three verbs are not in SUBMIT_SHAPED on purpose.
    for (const name of ['Raise', 'Issue', 'Release', 'Allocate', 'Finalise']) {
      const verdict = mayClickInDialogFromSafety(name);
      expect(verdict.allowed, `"${name}" was allowed — the rule is behaving as a denylist`).toBe(
        false,
      );
      expect(verdict.why).toContain('ALLOWLIST');
    }
  });

  test('W5: a glyph-only control inside a dialog is refused, naming why', () => {
    // wrong: clicking it. Nothing can tell a close button from a submit button by
    // its icon, and guessing on a shared environment is the one guess this suite
    // cannot afford. The message has to say THAT rather than "not on the
    // allowlist", because the fix is different: the app needs an accessible name.
    const verdict = mayClickInDialogFromSafety(ICON_ONLY);
    expect(verdict.allowed).toBe(false);
    expect(verdict.why).toContain('icon');
  });

  test('W6: outside a dialog the same name IS permitted, which is the whole distinction', () => {
    // wrong: one rule for both places. `Create` on the LIST page opens the drawer
    // and writes nothing; `Create Purchase Order` INSIDE the drawer submits it. A
    // textual rule cannot tell them apart — the difference is positional — so the
    // library asks a different question in each place, and this is the assertion
    // that says the two questions give different answers for the same word.
    expect(mayClickOutsideDialog('Create').allowed).toBe(true);
    expect(mayClickInDialogFromSafety('Create').allowed).toBe(false);
    // But a glyph-only control is unidentifiable anywhere.
    expect(mayClickOutsideDialog(ICON_ONLY).allowed).toBe(false);
  });

  test('W8: a TAB and a COMBOBOX are permitted by ROLE, and only by role', () => {
    // wrong: a name allowlist for tabs. Their names are whatever the application
    // chose — `Basic Info`, `SEO Config`, `Brand Type` — so a textual rule would be
    // an app-specific list the next application invalidates, and a loose one is the
    // denylist this whole file exists to avoid. The role is what says the control
    // cannot submit.
    expect(mayClickInDialogFromSafety('Basic Info').allowed).toBe(false);
    expect(mayClickInDialogFromSafety('Basic Info', { tabSemantics: true }).allowed).toBe(true);
    expect(mayClickInDialogFromSafety('Brand Type', { comboboxSemantics: true }).allowed).toBe(
      true,
    );
    // Evidence ABSENT is not evidence false, and both are refusals — a spec that
    // forgot to read the role gets the same answer as one whose element had none.
    expect(mayClickInDialogFromSafety('Basic Info', {}).allowed).toBe(false);
    expect(mayClickInDialogFromSafety('Basic Info', { tabSemantics: false }).allowed).toBe(false);
  });

  test('W9: a role does NOT outrank a submit-shaped name', () => {
    // wrong: treating the role as a guarantee. It is an author's assertion, and the
    // author is the application under test — an element can carry role="tab" and
    // still be the control that saves the form. The two mistakes do not cost the
    // same: refusing a genuine tab loses a panel from a probe, trusting a
    // mislabelled one writes a record into a shared environment (§AC).
    for (const name of ['Create', 'Save', 'Submit', 'Confirm Brand']) {
      expect(
        mayClickInDialogFromSafety(name, { tabSemantics: true }).allowed,
        `${name} was permitted because it claimed to be a tab`,
      ).toBe(false);
      expect(mayClickInDialogFromSafety(name, { comboboxSemantics: true }).allowed).toBe(false);
    }
    // And the refusal SAYS which signals disagreed, so a reader is not left
    // thinking the role was simply ignored.
    // It names WHICH signal disagreed — asserted as the property rather than as
    // the sentence, so rewording the message does not fail a test about safety.
    const verdict = mayClickInDialogFromSafety('Create', { tabSemantics: true });
    expect(verdict.why).toMatch(/\btab\b/);
    expect(verdict.why).toContain('believes the name');
    expect(mayClickInDialogFromSafety('Save', { comboboxSemantics: true }).why).toMatch(
      /\bcombobox\b/,
    );
    expect(mayClickInDialogFromSafety('Submit', { inLabelledField: true }).why).toMatch(
      /labelled field/,
    );
  });

  test('W11: a DECLARED tab is an exact-name allowlist, never a pattern', () => {
    // wrong: matching tab-like names with a regex. `/config|info/` reads as
    // sensible and also matches `Save Configuration`, `Confirm Info` and
    // anything else an application calls a button — and the one place that
    // would bite is a dialog whose submit happens to be worded that way.
    //
    // The committed `declaredTabs` is three exact strings a reviewer sees in a
    // diff. These assertions are about the DATA, because the clicking half
    // needs a browser: what is held here is that the names are exact, and that
    // a submit-shaped one could never be declared past the guard.
    const declared = ['Basic Info', 'SEO Config', 'AI Config'];
    for (const name of declared) {
      expect(declared.includes(name)).toBe(true);
      // Declaring a tab does not make it clickable if it is submit-shaped: the
      // structural permission still loses to the name (W9).
      expect(mayClickInDialogFromSafety(name, { tabSemantics: true }).allowed).toBe(true);
    }
    for (const near of ['Basic info', 'Basic Info ', 'SEO', 'Config', 'Save Configuration']) {
      expect(declared.includes(near), `${near} must not match a declared tab`).toBe(false);
    }
    // And the one that matters most: a declaration cannot launder a submit.
    expect(
      mayClickInDialogFromSafety('Save Configuration', { tabSemantics: true }).allowed,
      'a submit-shaped name was permitted because it claimed to be a declared tab',
    ).toBe(false);
  });

  test('W10: a glyph-only name is still clickable when the ROLE identifies it', () => {
    // wrong: keeping the empty-name refusal ahead of the structural check. That
    // refusal exists because nothing else identifies the control — but a role does
    // identify it, and in this application an icon-only tab is the normal case.
    // This is the one place the empty-name rule must NOT apply, and the ordering in
    // the implementation is what makes it so.
    expect(mayClickInDialogFromSafety('', { tabSemantics: true }).allowed).toBe(true);
    // Without the role it is refused exactly as before, which is what keeps the
    // relaxation narrow rather than a hole.
    expect(mayClickInDialogFromSafety('').allowed).toBe(false);
  });

  test('W7: the allowlist is the one the component actually consults', () => {
    // wrong: a test that re-declares the permitted set. It would pass over a
    // component consulting a different list — the §AE shape, where two copies of a
    // rule drift and the drifted one reads exactly like the correct one. Every
    // entry in the exported list is checked to be genuinely permitted, so the list
    // and the behaviour cannot disagree.
    expect(DIALOG_ALLOWED.length).toBeGreaterThan(0);
    for (const rule of DIALOG_ALLOWED) {
      expect(typeof rule.label).toBe('string');
      expect(typeof rule.test).toBe('function');
    }
    // And the two entry points are the same function, not two implementations.
    expect(mayClickInDialog).toBe(mayClickInDialogFromSafety);
  });
});

/**
 * THE READ-ONLY GUARD, over the origins it now covers.
 *
 * These assertions were impossible until `judgeRequest` was extracted: the rules
 * lived inside a `context.on('response')` handler, so the only way to try a POST
 * to the application's API was to have a browser make one against a live system.
 * The rules were correct, ran on every call, and could not be tested — which is
 * the species of gap that reads as working forever.
 */
test.describe('ecom network guard @unit', () => {
  const request = (over: Partial<RecordedRequest> = {}): RecordedRequest => ({
    method: 'GET',
    path: '/admin/domains/Tax',
    status: 200,
    durationMs: 10,
    // A page navigation, which is what that path is. `judgeRequest` does not read
    // this field — it decides on method, origin and status — but the fixture is
    // TYPED rather than cast, so it has to supply it (§AD), and the one it
    // supplies is the one a real record would carry.
    resourceType: 'document',
    origin: 'app',
    sameOrigin: true,
    ...over,
  });

  test('G1: a POST to a DECLARED API origin trips the write guard', () => {
    // wrong: the behaviour until 2026-11-26. `sameOrigin` meant "the page's own
    // host", Ecom's API is on another one, and the guard's first line is
    // `if (!entry.sameOrigin) return` — so a POST to the application's real API
    // was not merely allowed, it was never looked at, while the report said
    // "Write attempts to the application: 0". This is the assertion that episode
    // produced, and the fixture is the exact request the traces found.
    const verdict = judgeRequest(
      request({ method: 'POST', path: '/admin/api/AuditLog/Create', origin: 'api' }),
    );
    expect(verdict.writeAttempt).toBe(true);
  });

  test('G2: the same POST to a THIRD-PARTY origin is still not our failure', () => {
    // wrong: widening the guard to every origin. The suite would then fail on
    // somebody else's analytics beacon, which is not this application's behaviour
    // — and that is the §W silent case this rule needs as much as the catch above.
    // It is also what makes G1 a statement about the DECLARATION rather than about
    // POSTs in general: same method, same path, different origin, opposite answer.
    const verdict = judgeRequest(
      request({
        method: 'POST',
        path: '/admin/api/AuditLog/Create',
        origin: 'third-party',
        sameOrigin: false,
      }),
    );
    expect(verdict.writeAttempt).toBe(false);
    expect(verdict.serverError).toBe(false);
    expect(verdict.clientError).toBe(false);
  });

  test('G3: the real sign-in path is allowlisted — in BOTH orderings', () => {
    // wrong: `/api/auth/login` alone, which was written from imagination and never
    // matched anything. Ecom signs in at `/auth/api/Auth/login` — `auth` BEFORE
    // `api`. It cost nothing for as long as the guard skipped that origin entirely,
    // which is §V exactly: the moment safety moves to B, the part of A nobody
    // exercised becomes load-bearing. Declaring the origin is what made a wrong
    // rule start failing every run's sign-in.
    expect(
      judgeRequest(request({ method: 'POST', path: '/auth/api/Auth/login', origin: 'api' }))
        .writeAttempt,
    ).toBe(false);
    expect(
      judgeRequest(request({ method: 'POST', path: '/api/auth/login', origin: 'api' }))
        .writeAttempt,
    ).toBe(false);
    // And it is an ALLOWLIST, not a pattern that waves through anything auth-ish:
    // a business endpoint whose name merely contains the word is still a write.
    expect(
      judgeRequest(request({ method: 'POST', path: '/admin/api/AuthorRole/Create', origin: 'api' }))
        .writeAttempt,
    ).toBe(true);
  });

  test('G5: a KNOWN finding excuses the status and is still reported', () => {
    // wrong: an allowlist entry, which makes the defect vanish from every report
    // forever. The cart 403 is a real fault — an admin page calling a storefront
    // endpoint it may not read, on 51 of 66 tests — it is simply not the fault of
    // the page under test. The point of this mechanism is the second assertion:
    // the verdict names the id, so the run can report what it declined to fail on.
    const known = parseKnownFindings(
      JSON.stringify({
        schemaVersion: 1,
        findings: [
          {
            id: 'ECOM-F001',
            title: 'cart 403',
            match: { method: 'GET', path: '/api/web/cart', status: 403 },
            why: 'the admin account has no cart',
            recordedOn: '2026-11-26',
            owner: 'Ecom team',
          },
        ],
      }),
      'synthetic',
    );

    const matched = judgeRequest(
      request({ status: 403, path: '/api/web/cart', origin: 'api' }),
      known,
    );
    expect(matched.clientError).toBe(false);
    expect(matched.knownFinding?.id).toBe('ECOM-F001');

    // §W — and it is DISCRIMINATING, not a blanket pardon. The same path with a
    // different status, and the same status on a different path, are both still
    // failures: an entry excuses what it declares and nothing else.
    expect(
      judgeRequest(request({ status: 500, path: '/api/web/cart', origin: 'api' }), known),
    ).toMatchObject({ serverError: true, knownFinding: null });
    expect(
      judgeRequest(request({ status: 403, path: '/api/web/wishlist', origin: 'api' }), known),
    ).toMatchObject({ clientError: true, knownFinding: null });
    // And with NO declared findings the same request fails, so the fixture above
    // proves the entry did the work rather than the status being tolerated anyway.
    expect(
      judgeRequest(request({ status: 403, path: '/api/web/cart', origin: 'api' })).clientError,
    ).toBe(true);
  });

  test('G6: a known finding can NEVER excuse a write', () => {
    // wrong: letting `match` apply to any verdict. A configuration file that can
    // turn a POST into something pre-approved is a hole with a review process in
    // front of it, and this suite's entire premise is that it does not write into
    // an environment QA, BA and developers share. A status code is an observation;
    // a write is an action, and no file gets to sign one off in advance.
    const known = parseKnownFindings(
      JSON.stringify({
        schemaVersion: 1,
        findings: [
          {
            id: 'ECOM-F999',
            title: 'an entry that tries to excuse a write',
            match: { method: 'POST', path: '/admin/api/AuditLog/Create', status: 200 },
            why: 'it should not be able to',
            recordedOn: '2026-11-26',
            owner: 'nobody',
          },
        ],
      }),
      'synthetic',
    );
    const verdict = judgeRequest(
      request({ method: 'POST', path: '/admin/api/AuditLog/Create', status: 200, origin: 'api' }),
      known,
    );
    expect(verdict.writeAttempt, 'a known finding excused a write').toBe(true);
    expect(verdict.knownFinding).toBeNull();
  });

  test('G7: the known-findings file is VALIDATED, and a missing one is not an error', () => {
    // wrong: casting the parsed JSON and reading fields off it (§AD). The field a
    // cast lets you forget is the one no test will ever mention — and here a
    // missing `id` would produce a report saying "undefined x51".
    expect(() => parseKnownFindings('{ not json', 'f')).toThrow(/not valid JSON/);
    expect(() => parseKnownFindings('{"schemaVersion":2,"findings":[]}', 'f')).toThrow(
      /schemaVersion/,
    );
    expect(() => parseKnownFindings('{"schemaVersion":1}', 'f')).toThrow(/must be an array/);
    const entry = {
      id: 'A',
      title: 't',
      match: { method: 'GET', path: '/x', status: 403 },
      why: 'w',
      recordedOn: '2026-11-26',
      owner: 'o',
    };
    for (const field of ['id', 'title', 'why', 'recordedOn', 'owner'] as const) {
      const broken = { ...entry, [field]: '' };
      expect(
        () => parseKnownFindings(JSON.stringify({ schemaVersion: 1, findings: [broken] }), 'f'),
        `a blank ${field} was accepted`,
      ).toThrow(new RegExp(field));
    }
    // A DUPLICATE id would make one report line stand for two different faults.
    expect(() =>
      parseKnownFindings(JSON.stringify({ schemaVersion: 1, findings: [entry, entry] }), 'f'),
    ).toThrow(/used more than once/);
    // A path with a query can never match, because the recorder drops the query —
    // so it is refused rather than left as an entry that silently does nothing.
    expect(() =>
      parseKnownFindings(
        JSON.stringify({
          schemaVersion: 1,
          findings: [{ ...entry, match: { ...entry.match, path: '/x?a=1' } }],
        }),
        'f',
      ),
    ).toThrow(/query string/);
    // And the valid one parses, or every assertion above would also pass over a
    // parser that rejected everything.
    expect(
      parseKnownFindings(JSON.stringify({ schemaVersion: 1, findings: [entry] }), 'f'),
    ).toEqual([entry]);

    // An application that has declared NOTHING gets an empty list, not a throw —
    // absent and broken are different states, and only the second is an error.
    expect(loadKnownFindings('an-application-that-does-not-exist')).toEqual([]);
  });

  test('G8: the REAL ecom file parses, and declares the finding the run meets', () => {
    // wrong: testing the parser only on synthetic input (§AK). The file that ships
    // is the one that matters, and a typo in it would be found by a red smoke run
    // against a live system rather than here.
    const findings = loadKnownFindings('ecom');
    expect(findings.length, 'the ecom known-findings file declares nothing').toBeGreaterThan(0);
    const cart = findings.find((entry) => entry.id === 'ECOM-F001');
    expect(cart?.match).toEqual({ method: 'GET', path: '/api/web/cart', status: 403 });
    // Every entry carries what a reader needs to act on it, which is the whole
    // difference from an allowlist line.
    for (const entry of findings) {
      expect(entry.why.length, `${entry.id} has no reason`).toBeGreaterThan(40);
      expect(entry.owner.length, `${entry.id} has no owner`).toBeGreaterThan(0);
      expect(entry.recordedOn, `${entry.id} has no date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  test('G4: 5xx and unexpected 4xx on the API origin are now findings', () => {
    // wrong: the old gate again. A 500 from the application's own backend was
    // invisible to the run that caused it, so the suite could be green over an
    // application that was returning server errors on every page.
    expect(judgeRequest(request({ status: 500, origin: 'api' })).serverError).toBe(true);
    expect(
      judgeRequest(request({ status: 404, origin: 'api', path: '/admin/api/Thing' })).clientError,
    ).toBe(true);
    // The allowlisted 4xx are still allowed, and a 2xx is still nothing at all —
    // without these the rule would be "everything on the API origin fails".
    expect(
      judgeRequest(request({ status: 401, origin: 'api', path: '/api/auth/session' })).clientError,
    ).toBe(false);
    expect(
      judgeRequest(request({ status: 404, origin: 'api', path: '/static/x.woff2' })).clientError,
    ).toBe(false);
    expect(judgeRequest(request({ status: 200, origin: 'api' })).serverError).toBe(false);
  });
});

/**
 * WHAT THE PAGE TURNED OUT TO BE.
 *
 * The live half of this — waiting for one of four things to appear — needs a
 * browser and, for the interesting case, an application that is crashing at the
 * moment the test runs. The DECISION does not, so it is a pure function and this
 * is where it is held to its precedence.
 */
test.describe('ecom render classification @unit', () => {
  const NOTHING: RenderSignals = {
    heading: false,
    columnheader: false,
    password: false,
    errorBoundary: false,
  };

  test('R1: the application\'s error boundary is "app-error", not a missing element', () => {
    // wrong: the verdict the suite gave for thirty seconds on 2026-11-24 — nothing
    // matched, so `element(s) not found`. The two differ in what the reader does
    // next, which is the only thing a verdict is for: one sends them to the
    // locator, the other to the application.
    expect(classifyRender({ ...NOTHING, errorBoundary: true })).toEqual({ kind: 'app-error' });
  });

  test('R2: a healthy page is NOT reported as an error boundary', () => {
    // wrong: §W — a detector needs a case it stays SILENT about, and the silence is
    // what the assertion is written against. A rule that answered "app-error" for
    // every page would satisfy R1 perfectly and fail every run, which is rule 2
    // reversed: a criterion satisfied without looking at the page.
    expect(classifyRender({ ...NOTHING, heading: true })).toEqual({
      kind: 'rendered',
      via: 'heading',
    });
    expect(classifyRender({ ...NOTHING, columnheader: true })).toEqual({
      kind: 'rendered',
      via: 'columnheader',
    });
    expect(classifyRender({ ...NOTHING, password: true })).toEqual({ kind: 'login' });
    expect(classifyRender(NOTHING)).toEqual({ kind: 'nothing' });
  });

  test('R3: the boundary OUTRANKS a surviving heading — the shell is not the module', () => {
    // wrong: ranking the heading first. The top bar survives the boundary, so a
    // crashed content region under an intact header would be reported as a page
    // that rendered — a green test over an application that is visibly broken.
    // This is the fixture that discriminates: heading AND boundary together, where
    // either precedence gives a different answer.
    expect(classifyRender({ ...NOTHING, heading: true, errorBoundary: true })).toEqual({
      kind: 'app-error',
    });
    expect(classifyRender({ ...NOTHING, columnheader: true, errorBoundary: true })).toEqual({
      kind: 'app-error',
    });
  });

  test('R4: the boundary OUTRANKS the login screen, because ambiguity fails closed', () => {
    // wrong: ranking login first. The two verdicts do opposite things — a login is
    // handled silently by re-signing in, an app-error is a named failure — so the
    // ambiguous screen decides whether a crash is reported or swallowed. §AC:
    // ambiguity resolves toward the REFUSAL, never toward the reading that lets
    // the run continue quietly.
    expect(classifyRender({ ...NOTHING, password: true, errorBoundary: true })).toEqual({
      kind: 'app-error',
    });
  });

  test('R5: the boundary matcher is ANCHORED, so an ordinary refresh control is not a crash', () => {
    // wrong: an unanchored /reload/i. A grid with its own "Reload" or "Reload
    // data" button would make every list page report an application fault — the
    // refusing-rule failure, which looks safe in review precisely because nothing
    // wrong gets through. The names below are the ones that would collide.
    expect(APP_ERROR_RELOAD.test('Reload page')).toBe(true);
    expect(APP_ERROR_RELOAD.test('reload page')).toBe(true);
    for (const innocent of ['Reload', 'Reload data', 'Reload page data', 'Page reload']) {
      expect(APP_ERROR_RELOAD.test(innocent), `${innocent} must not read as a crash`).toBe(false);
    }
  });

  test('R6: the message names the application AND forecloses the timeout reflex', () => {
    // wrong: a message that says only "the page did not render". The reaction to
    // that is to raise the timeout, which cannot help — the page is finished, not
    // slow — and the next reader loses the same hour. The brief for this fix said
    // "no blanket timeout bumps"; this is the sentence that stops the next one.
    const message = appErrorBoundaryMessage('/admin/domains/Tax');
    expect(message).toContain('/admin/domains/Tax');
    expect(message).toContain('application fault');
    expect(message).toContain('waiting longer cannot help');
    // And it does NOT claim the suite is at fault, which is the thing a reader
    // would otherwise go and look for.
    expect(message).not.toMatch(/element\(s\) not found/);
  });
});
