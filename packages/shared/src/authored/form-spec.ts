/**
 * THE SHAPE OF A CREATE FORM, as measured from a running application.
 *
 * Written by a read-only probe spec and read by whatever fills the form — the
 * write specs today, the generator later — so what gets typed is a MEASUREMENT
 * rather than a reading of a sheet that disagrees with the screen.
 *
 * ## Why this lives in `packages/shared` and not beside the spec that writes it
 *
 * Both a test and a script (`pnpm form-drift`) read it, and production code may
 * not import from `tests/`. More to the point, the shape is not a test fixture:
 * it is a record of what an application's form looks like, with the same standing
 * as a module map, and it is committed for the same reason.
 *
 * ## What is never in one
 *
 * No field VALUE, ever. `hasDefault` records that a field arrived with one, which
 * is structure; the value itself could be live data on an edit form and belongs
 * nowhere near a committed file. Option COUNTS are recorded for a dropdown and
 * never the options themselves.
 */

/** One field of a create form, as the probe read it from the DOM. */
export interface ProbedField {
  /** A `data-aitp-probe` marker, so the test side can find the element again. */
  probeId: string;
  /** The visible label, or '' when the application gives the field none. */
  label: string;
  required: boolean;
  /**
   * WHICH evidence said so, because the three are not equally trustworthy.
   *
   * `required-attribute` is the browser's own; `aria-required` is the author's
   * assertion; `asterisk-in-label` is a convention read out of text. Recording
   * which one answered means a surprise later can be traced to the weakest
   * signal rather than argued about.
   */
  requiredFrom: 'required-attribute' | 'aria-required' | 'asterisk-in-label' | null;
  control: string;
  placeholder: string;
  /** The field arrived with a value. The VALUE is never recorded. */
  hasDefault: boolean;
  disabled: boolean;
  /** For a select or a combobox the probe opened: how many options. Never which. */
  optionCount: number | null;
  /** Paths fetched while the combobox was opening, if any. Never a query string. */
  optionsFrom?: string[];
  /** The tab this field was found on, or `null` when the dialog has none. */
  tab?: string | null;
  /** Set when a combobox could not be opened, with the refusal. */
  openFailed?: string;
}

export interface FormSpec {
  schemaVersion: 1;
  module: string;
  entity: string;
  dialogTitle: string | null;
  probedAt: string;
  dismissedBy: string;
  /**
   * Every tab, and whether the probe could VISIT it.
   *
   * `visited: false` is the load-bearing case: a panel that was never opened may
   * hold a required field, and a form spec listing only the fields it managed to
   * reach would read as complete. The reason is recorded beside it.
   */
  tabs: Array<{ name: string | null; visited: boolean; why: string }>;
  /**
   * EXACT tab names this module's dialog is DECLARED to have.
   *
   * Departments and Brands render their tabs as plain `<button type="button">`
   * with no `role`, no `aria-selected` and no `aria-controls` — measured
   * 2026-11-30 by recording the attributes rather than assuming them. So
   * nothing structural identifies one, and the suite refused to click a control
   * it could not identify, leaving two panels unread and both modules deferred.
   *
   * This is the deliberate act that unblocks them: a human writes the exact
   * names here, a reviewer sees them in the diff, and the Drawer will click a
   * control inside a dialog only when its name matches one of them EXACTLY.
   * It is an allowlist of three strings, not a pattern — `/config|info/` would
   * match a `Save Configuration` button, and that is the mistake this shape
   * exists to make impossible.
   */
  declaredTabs?: string[];
  fields: ProbedField[];
  /**
   * FIELDS THE APPLICATION ITSELF SAID WERE REQUIRED, when a submit was blocked.
   *
   * The probe finds fields by querying `input`, `select`, `textarea` and the
   * combobox roles. A custom dropdown built from a `<button>` and a portalled
   * list matches none of those, so it is invisible — and on 2026-11-30 the first
   * write run proved there are four of them across these five forms:
   *
   *     Categories        Department is required.
   *     Units of Measure  UOM Family is required.
   *     Payment Terms     Payment Term Type is required. Due Date Rule is required.
   *
   * Every one is a field the QA sheet named and the drift report had called
   * "not on the form". The sheet was right and the probe was blind.
   *
   * So this is the application's own answer, and `assessFillability` refuses any
   * form that has one: a required control nobody can see is the exact condition
   * under which "all required fields are fillable" is a statement about the
   * instrument rather than about the form.
   */
  validationRequired?: string[];
  /**
   * FIELDS THE APPLICATION SAYS MUST BE UNIQUE, from its own refusals.
   *
   * Measured 2026-12-02, after the rehearsal let a real run get far enough to
   * ask. Departments and Categories both answered:
   *
   *     400 — Property 'DisplayOrder' value '1' already exists.
   *           This field must be unique.
   *
   * `Display Order` is NOT required and arrives with a default of `1`, so the
   * fill loop — which fills required fields — skipped it and submitted the
   * default. It collides with the first record anybody ever created. That is
   * also the whole explanation of the Categories 400 that had been open since
   * 2026-12-01 and was never anything to do with Categories.
   *
   * A field named here is filled with a run-unique value whether or not it is
   * required. The list is the application's own answer rather than a guess
   * about which defaults are safe: `Hierarchy Level` also defaults, and nothing
   * says it must be unique, so nothing here touches it.
   */
  uniqueFields?: string[];
}

/**
 * Can this form be filled from a measurement alone?
 *
 * The rule the write batch runs on, as a function rather than a paragraph:
 *
 *  - every REQUIRED field must be a control that can be filled deterministically
 *    — text, number, textarea, checkbox, or a dropdown with at least one option;
 *  - and every panel must have been READ, because an unvisited one may hold a
 *    required field and "no required field found" would then be a fact about the
 *    probe rather than about the form.
 *
 * The second clause is the one that matters. Without it a module whose tabs could
 * not be clicked looks exactly like a module with two required text fields.
 */
export const FILLABLE_CONTROLS = ['text', 'number', 'textarea', 'checkbox'] as const;

/**
 * Controls that are fillable ONLY when they have options to pick from.
 *
 * `custom-dropdown` is Ecom's own shape — a `div` trigger beside its label and
 * a `div` list inside the field, with no role or aria anywhere. It is listed
 * beside the standard two rather than special-cased, because the rule is the
 * same for all three: a dropdown with no options cannot be filled, and picking
 * "the first option" of nothing is how a required field gets left empty and the
 * resulting validation error is blamed on the form.
 */
export const DROPDOWN_CONTROLS: readonly string[] = ['select', 'combobox', 'custom-dropdown'];

export interface FillabilityVerdict {
  fillable: boolean;
  /** One sentence naming what blocks it, or why it is fine. */
  why: string;
  requiredLabels: string[];
}

export function assessFillability(spec: FormSpec): FillabilityVerdict {
  const required = spec.fields.filter((field) => field.required);
  const requiredLabels = required.map((field) => field.label);

  /**
   * THE APPLICATION'S OWN ANSWER OUTRANKS THE PROBE'S.
   *
   * Checked first, because it is the only evidence that can contradict a clean
   * field list — and it did, for three of five modules, after the probe had
   * called them fillable. A required field the probe cannot see makes every
   * other clause here a statement about the instrument.
   */
  // BOTH sides are normalised. A probed label carries the asterisk that made it
  // required (`Code*`) and a validation message usually does not (`Code`), so
  // stripping only one side makes every demanded field look unseen — which would
  // defer every form and hide the real blind spots among the false ones.
  const bare = (label: string): string => label.replace(/\*+$/, '').trim().toLowerCase();
  const unseen = (spec.validationRequired ?? []).filter(
    (label) => !spec.fields.some((field) => bare(field.label) === bare(label)),
  );
  if (unseen.length > 0) {
    return {
      fillable: false,
      why:
        `the application reported ${unseen.length} required field(s) the probe never found — ` +
        `${unseen.join(', ')}. They are controls the field query cannot see (not an input, a ` +
        'select or anything with a combobox role), so this form cannot be filled from the ' +
        'measurement even though every field the probe DID find is fillable.',
      requiredLabels,
    };
  }

  const unvisited = spec.tabs.filter((tab) => !tab.visited);
  if (unvisited.length > 0) {
    return {
      fillable: false,
      why:
        `${unvisited.length} panel(s) were never read — ` +
        `${unvisited.map((tab) => tab.name ?? '(unnamed)').join(', ')} — so whether they hold a ` +
        'required field is unknown. A form is fillable from a measurement only when the ' +
        'measurement covered all of it.',
      requiredLabels,
    };
  }

  if (required.length === 0) {
    return {
      fillable: false,
      why:
        'the probe found no required field at all. That is more likely to mean the probe read ' +
        'the wrong thing than that the form accepts an empty submit, and a create attempted on ' +
        'that basis would be a guess.',
      requiredLabels,
    };
  }

  const awkward = required.filter(
    (field) =>
      !(FILLABLE_CONTROLS as readonly string[]).includes(field.control) &&
      !(DROPDOWN_CONTROLS.includes(field.control) && (field.optionCount ?? 0) > 0),
  );
  if (awkward.length > 0) {
    return {
      fillable: false,
      why:
        'required field(s) this suite cannot fill deterministically: ' +
        awkward.map((field) => `${field.label || '(no label)'} [${field.control}]`).join(', '),
      requiredLabels,
    };
  }

  return {
    fillable: true,
    why: `${required.length} required field(s), all deterministically fillable`,
    requiredLabels,
  };
}
