import type { Locator, Page } from '@playwright/test';
import { FIELD_CONTAINER_ATTRIBUTE, resolveFieldContainer } from './field-container';

/**
 * ECOM'S CUSTOM DROPDOWNS, driven by POSITION because nothing else identifies them.
 *
 * ## The measured shape (2026-12-01, all six required dropdowns on five forms)
 *
 *     div.flex.flex-col.gap-1.relative          the field
 *       label.text-sm.font-medium               the label a human reads
 *       div.w-full.min-h-[42px]                 the TRIGGER
 *       div.absolute.top-[calc(100%+4px)]       the OPEN LIST, after a click
 *         ...                                   option `div`s
 *
 * Not one of these carries a `role`, an `aria-haspopup`, an `aria-expanded` or a
 * `for`/`id` pairing. The trigger is a bare `div`. So every attribute-based and
 * role-based approach fails, and four runs did: a `[role=listbox]` query matched
 * nothing while the options API was demonstrably being fetched, and a
 * "find a clickable element" walk sailed past the `div` to another field's input
 * and reported `options=0` for all of them.
 *
 * What works is positional, all the way down: the control is the label's
 * sibling, the list is the field's own third child, an option is one of the
 * list's children, and the option is chosen BY INDEX.
 *
 * ## Why by index, and never by text
 *
 * An option's label is a customer's reference data — department names, country
 * names, payment terms. Choosing "the first non-placeholder option" needs no
 * knowledge of what it says, and the value never has to enter a test, a config
 * file or a report. What IS recorded is that the trigger changed, which is the
 * only fact a caller needs.
 */

/** Text that marks an option as a prompt rather than a choice. */
const PLACEHOLDER = /^(select|choose|--|none|all)\b/i;

/** The list a click opens, marked so the test side can reach its children. */
export const OPEN_LIST_ATTRIBUTE = 'data-aitp-list';

export interface DropdownResult {
  /** How many options the list offered. Never which. */
  optionCount: number;
  /** The index taken, or -1 when every option looked like a placeholder. */
  pickedIndex: number;
  /** Did the trigger's own text change afterwards? The proof it took. */
  selected: boolean;
}

/**
 * Opens the dropdown for a visible label and takes its first real option.
 *
 * Every click goes through `Drawer.clickInField` / `Drawer.clickOption`, so the
 * dialog guard still judges each one — a submit-shaped control inside a field
 * container is refused exactly as it would be anywhere else.
 */
export async function selectFirstOption(
  page: Page,
  drawer: {
    root: () => Locator;
    clickInField: (container: Locator, marker: string) => Promise<void>;
    clickOption: (option: Locator) => Promise<void>;
  },
  label: string,
  marker: string,
): Promise<DropdownResult> {
  const resolved = await page.evaluate(resolveFieldContainer, {
    label,
    marker,
    attribute: FIELD_CONTAINER_ATTRIBUTE,
  });
  if (resolved.marker === null) {
    throw new Error(`cannot fill "${label}": ${resolved.why}`);
  }

  const container = drawer
    .root()
    .first()
    .locator(`[${FIELD_CONTAINER_ATTRIBUTE}="${marker}"]`)
    .first();
  const before = (await container.innerText()).trim();

  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll('*'))) {
      el.setAttribute('data-aitp-pre', '1');
    }
  });
  await drawer.clickInField(container, marker);

  const list = await page.evaluate(
    ([m, attribute, listAttribute]: [string, string, string]) => {
      const field = document.querySelector(`[${attribute}="${m}"]`);
      // Scoped to the FIELD. Searching the document found the grid behind the
      // dialog, whose rows React had re-rendered and which were therefore "new".
      const fresh = Array.from(
        (field ?? document).querySelectorAll(':not([data-aitp-pre])'),
      ).filter((el) => (el as HTMLElement).offsetParent !== null);

      let best: Element | null = null;
      let count = 0;
      for (const el of fresh) {
        const kids = Array.from(el.children);
        if (kids.length < 2) continue;
        const tag = kids[0]!.tagName.toLowerCase();
        if (!kids.every((k) => k.tagName.toLowerCase() === tag)) continue;
        if (kids.length > count) {
          count = kids.length;
          best = el;
        }
      }
      if (!best) return { count: 0, pickIndex: -1 };
      best.setAttribute(listAttribute, m);
      const pickIndex = Array.from(best.children).findIndex((k) => {
        const text = (k.textContent ?? '').trim();
        return text !== '' && !/^(select|choose|--|none|all)\b/i.test(text);
      });
      return { count, pickIndex };
    },
    [marker, FIELD_CONTAINER_ATTRIBUTE, OPEN_LIST_ATTRIBUTE] as [string, string, string],
  );

  if (list.count === 0) {
    throw new Error(
      `"${label}" opened no list. The trigger was clicked and nothing appeared inside the ` +
        'field, so either the control is not a dropdown or its options failed to load.',
    );
  }
  if (list.pickIndex < 0) {
    throw new Error(
      `"${label}" offered ${list.count} option(s) and every one looks like a placeholder. ` +
        'Taking one anyway would fill a required field with a prompt, which the application ' +
        'would reject and a reader would blame on the form.',
    );
  }

  await drawer.clickOption(
    page
      .locator(`[${OPEN_LIST_ATTRIBUTE}="${marker}"] > *:nth-child(${list.pickIndex + 1})`)
      .first(),
  );

  const after = (await container.innerText()).trim();
  return { optionCount: list.count, pickedIndex: list.pickIndex, selected: after !== before };
}

/** Exported for the unit test that holds the placeholder rule. */
export function isPlaceholderOption(text: string): boolean {
  return text.trim() === '' || PLACEHOLDER.test(text.trim());
}
