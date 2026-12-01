/**
 * FINDING A FIELD BY ITS VISIBLE LABEL, when nothing else identifies it.
 *
 * Ecom's required dropdowns carry no `role`, no `aria-haspopup`, no
 * `aria-expanded` and no `for`/`id` pairing — measured 2026-11-30. By attribute
 * they are indistinguishable from every other `<button>` in the dialog, so the
 * only thing that identifies one is its POSITION: it sits in the same small
 * wrapper as the label a human reads.
 *
 * ## The container is defined by what it must NOT contain
 *
 * Walking up from a label eventually reaches the dialog, which contains
 * everything including `Create`. So the walk stops at the LAST ancestor that
 * still holds no submit-shaped control — that is the field, and anything bigger
 * is the form. That negative clause is the whole safety argument: a click
 * permitted because it is "in a field container" is permitted because the
 * container provably cannot submit.
 *
 * ## Why this runs in the page
 *
 * It is a DOM walk over structure no accessibility snapshot carries. It returns
 * only a marker and a few counts — never a value, never a label's own text back.
 */

/** Stamped on the resolved container so the test side can locate it again. */
export const FIELD_CONTAINER_ATTRIBUTE = 'data-aitp-field';

export interface ResolvedField {
  /** The marker written onto the container, or null when none was resolved. */
  marker: string | null;
  /** Why, when nothing was resolved — a sentence, never silence. */
  why: string;
  /** How many clickable elements the container holds, excluding the label. */
  clickable: number;
  /** The trigger's tag, role and which aria-* attributes it carries. */
  trigger: { tag: string; role: string | null; aria: string[]; text: string } | null;
}

/**
 * Resolves the field container for a visible label, in the page.
 *
 * Passed to `page.evaluate` as a function rather than a string so it is type
 * checked and lint-visible like any other code (CLAUDE.md: never write source
 * through a layer that rewrites it).
 */
export function resolveFieldContainer(input: {
  label: string;
  marker: string;
  /**
   * `FIELD_CONTAINER_ATTRIBUTE`, passed IN rather than closed over.
   *
   * `page.evaluate` serialises this function and runs it in the browser, where
   * module scope does not exist — a reference to the constant throws
   * `ReferenceError` at the first call. Inlining a second copy of the string
   * would be the §AE shape, two spellings that drift silently, so the one
   * definition travels as an argument.
   */
  attribute: string;
}): ResolvedField {
  const SUBMIT = /^(create|save|submit|approve|confirm|post|send)\b/i;
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) return { marker: null, why: 'no dialog is open', clickable: 0, trigger: null };

  const wanted = input.label.replace(/\*+$/, '').trim().toLowerCase();
  const labels = Array.from(dialog.querySelectorAll<HTMLElement>('label, span, div, p'));
  const labelEl = labels.find((el) => {
    const own = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent ?? '')
      .join('')
      .replace(/\*+/g, '')
      .trim()
      .toLowerCase();
    return own === wanted;
  });
  if (!labelEl) {
    return {
      marker: null,
      why: `no element in the dialog has the exact own-text "${input.label}"`,
      clickable: 0,
      trigger: null,
    };
  }

  const holdsSubmit = (el: Element): boolean =>
    Array.from(el.querySelectorAll('button,[role="button"]')).some((b) =>
      SUBMIT.test((b.textContent ?? '').replace(/[\u{E000}-\u{F8FF}]/gu, '').trim()),
    );

  /**
   * THE CONTROL IS THE LABEL'S SIBLING, whatever tag it happens to be.
   *
   * Measured 2026-12-01 by dumping the markup rather than guessing at it a
   * fourth time. Ecom renders a field as:
   *
   *     div.flex.flex-col.gap-1.relative        (the field)
   *       label.text-sm.font-medium             (the label)
   *       div.w-full.min-h-[42px]               (the control)
   *
   * The control is a bare `div`. It is not a `button`, an `input`, a `select` or
   * anything with a role or a tabindex — so every earlier version's "find a
   * clickable element" query skipped it, walked up to the `<form>`, and
   * returned the first text input in the whole dialog. That is why four
   * dropdowns reported `options=0` while the network record showed their
   * options being fetched.
   *
   * So the rule is positional all the way down: the control is the first
   * element child of the field that is not the label and does not contain it.
   */
  const controlsIn = (el: Element): Element[] =>
    Array.from(el.children).filter((c) => c !== labelEl && !c.contains(labelEl));

  /**
   * THE SMALLEST ancestor that holds a control — and the first version took the
   * largest, which is the whole difference between finding a field and finding
   * the form.
   *
   * Measured 2026-12-01: taking the LAST non-submit ancestor resolved every
   * label to a wrapper holding several fields, so `controls[0]` was whichever
   * input came first in the DOM — the module's Code box, not the dropdown. Every
   * trigger "resolved", every click opened nothing, and all four dropdowns
   * reported `options=0`. A confident wrong answer, exactly the shape this file
   * exists to avoid.
   *
   * Walking UP from a label, the first ancestor that contains a clickable
   * element IS the field wrapper. Anything above it is a row, a section, or the
   * form.
   */
  let best: Element | null = null;
  let node: Element | null = labelEl.parentElement;
  while (node && node !== dialog && dialog.contains(node)) {
    if (holdsSubmit(node)) break;
    if (controlsIn(node).length > 0) {
      best = node;
      break;
    }
    node = node.parentElement;
  }

  if (!best) {
    return {
      marker: null,
      why: `"${input.label}" has no clickable control in any ancestor below the form`,
      clickable: 0,
      trigger: null,
    };
  }

  best.setAttribute(input.attribute, input.marker);
  const controls = controlsIn(best);
  const first = controls[0] ?? null;
  return {
    marker: input.marker,
    why: 'resolved',
    clickable: controls.length,
    trigger: first
      ? {
          tag: first.tagName.toLowerCase(),
          role: first.getAttribute('role'),
          aria: first
            .getAttributeNames()
            .filter((a) => a.startsWith('aria-') || a === 'tabindex' || a.startsWith('data-state')),
          text: (first.textContent ?? '')
            .replace(/[\u{E000}-\u{F8FF}]/gu, '')
            .trim()
            .slice(0, 60),
        }
      : null,
  };
}
