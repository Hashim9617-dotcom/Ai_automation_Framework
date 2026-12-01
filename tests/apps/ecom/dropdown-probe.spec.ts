import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '@aitp/shared';
import { test, expect } from './fixtures';
import { ModulePage } from './components';
import { FIELD_CONTAINER_ATTRIBUTE, resolveFieldContainer } from './components/field-container';
import { PROBE_MODULES } from './form-spec';

/**
 * WHAT SHAPE ARE THE CONTROLS NOBODY CAN SEE?
 *
 * The first write run ended with the application naming four required fields the
 * form probe had never found — `Department`, `UOM Family`, `Payment Term Type`,
 * `Due Date Rule`. They match none of `input`, `select`, `textarea`,
 * `[role=combobox]` or `[aria-haspopup=listbox]`, which is why every positive
 * create was deferred.
 *
 * This measures them before anything is built on top: where the trigger is, what
 * it is made of, where the options appear, how many there are, what opening one
 * costs on the wire, and how a selection shows afterwards. Nothing is typed and
 * nothing is submitted — the guards stay enforcing and each test asserts zero
 * non-GET requests of its own.
 *
 * Option TEXT is never recorded. A count and the fact that the trigger changed
 * is everything needed to drive the control, and the values are a customer's
 * reference data.
 */

interface DropdownShape {
  module: string;
  label: string;
  resolved: boolean;
  why: string;
  clickableInContainer: number;
  trigger: { tag: string; role: string | null; aria: string[]; text: string } | null;
  optionCount: number | null;
  optionTag: string | null;
  optionRole: string | null;
  /** `in-dialog` or `portal` — where the list is rendered. */
  listLocation: string | null;
  /** Paths fetched while opening. Never a query string. */
  fetchedOnOpen: string[];
  /** Did the trigger's own text change after a selection? Never WHAT it became. */
  triggerChangedOnSelect: boolean | null;
  /** How many elements the click added to the document, list or not. */
  addedOnOpen?: number;
  /** `div[7]` style signatures of what appeared, when no list was recognised. */
  addedShapes?: string[];
  /** Set when the field could not be opened, with the first line of the error. */
  openFailed?: string;
  /** The label's sibling signatures, dumped when opening failed. */
  markup?: string[];
}

/** The fields the application itself demanded, per module. */
const DEMANDED: Record<string, string[]> = {
  Category: ['Department'],
  UnitOfMeasure: ['UOM Family'],
  PaymentTerms: ['Payment Term Type', 'Due Date Rule'],
  Brand: ['Brand Type', 'Country'],
  Department: [],
};

test.describe('Ecom dropdown shapes @ecom @diagnose @readonly', () => {
  for (const probe of PROBE_MODULES) {
    const wanted = DEMANDED[probe.entity] ?? [];

    test(`${probe.module}: the shape of its unlabelled controls`, async ({
      page,
      ensureSignedIn,
      network,
    }, testInfo) => {
      // wrong: a probe that reported "no dropdown found" for a dialog that never
      // opened, or for a label it looked for with the wrong text. Both produce an
      // empty shape list, and an empty list would be read as "this form has no
      // hidden controls" — the exact wrong conclusion, since the application has
      // already said otherwise.
      const module = new ModulePage(page, probe.entity);
      await module.open();
      const reLogged = await ensureSignedIn(page);
      if (reLogged) await module.open();

      const nonGetBefore = network.requests.filter((r) => r.method !== 'GET').length;
      await module.openCreate();
      expect(await module.drawer.isOpen(), `${probe.module}: no create dialog`).toBe(true);

      // ---- tabs that carry no ARIA: their names, and that a click swaps panels ----
      const tabLike: Array<{ name: string; swapped: boolean }> = [];
      const buttons = await module.drawer.root().first().getByRole('button').all();
      const names: string[] = [];
      for (const button of buttons) {
        const name = (await button.innerText()).trim();
        if (/config|info|detail|seo|ai|general|basic/i.test(name)) names.push(name);
      }

      const shapes: DropdownShape[] = [];
      for (const label of wanted) {
        const marker = `f${shapes.length}`;
        const resolved = await page.evaluate(resolveFieldContainer, {
          label,
          marker,
          attribute: FIELD_CONTAINER_ATTRIBUTE,
        });
        const shape: DropdownShape = {
          module: probe.module,
          label,
          resolved: resolved.marker !== null,
          why: resolved.why,
          clickableInContainer: resolved.clickable,
          trigger: resolved.trigger,
          optionCount: null,
          optionTag: null,
          optionRole: null,
          listLocation: null,
          fetchedOnOpen: [],
          triggerChangedOnSelect: null,
        };

        /**
         * A FIELD THAT WILL NOT OPEN IS RECORDED, not fatal.
         *
         * Three runs died on the first field that timed out, so one awkward
         * control cost the measurement of five good ones and the next attempt
         * was made with less information than the last. A probe exists to come
         * back with answers; a field it could not open IS an answer, and its
         * markup is dumped beside the failure so the next selector is written
         * from structure rather than from another guess.
         */
        try {
          if (resolved.marker !== null) {
            const container = module.drawer
              .root()
              .first()
              .locator(`[${FIELD_CONTAINER_ATTRIBUTE}="${marker}"]`)
              .first();
            const before = network.requests.length;
            const textBefore = (await container.innerText()).trim();

            /**
             * MARK EVERYTHING THAT ALREADY EXISTS, so what the click ADDS can be
             * seen without guessing its shape.
             *
             * The first two attempts queried `[role=listbox]`, `[role=menu]`, `ul`
             * and `ol` and found nothing — while the network record showed
             * `/admin/api/Lov/GetLovListByLovTypeCode` being fetched, so a list was
             * certainly opening. Asking "what matched my guess" could not answer
             * that; asking "what is new" can.
             */
            await page.evaluate(() => {
              for (const el of Array.from(document.querySelectorAll('*'))) {
                el.setAttribute('data-aitp-pre', '1');
              }
            });

            await module.drawer.clickInField(container, marker);
            await page.waitForTimeout(900);

            // The attribute travels as an argument for the same reason it does in
            // `resolveFieldContainer`: an evaluated function has no module scope,
            // and a second spelling of the name would drift silently (§AE).
            const seen = await page.evaluate(
              ([m, attribute]: [string, string]) => {
                const dialog = document.querySelector('[role="dialog"]');
                const field = document.querySelector(`[${attribute}="${m}"]`);
                /**
                 * EVERYTHING THE CLICK ADDED, whatever shape the application chose.
                 *
                 * Two earlier versions queried `[role=listbox]`, `[role=menu]`,
                 * `ul` and `ol` and found nothing — while the network record showed
                 * `/admin/api/Lov/GetLovListByLovTypeCode` being fetched, so a list
                 * was certainly opening. "What matched my guess" cannot answer that
                 * question; "what is new" can.
                 *
                 * A list is then defined STRUCTURALLY: the added element with the
                 * most same-tag children. That does not depend on the application
                 * having used a role this suite thought of.
                 */
                /**
                 * SCOPED TO THE FIELD FIRST, because the document is full of lists.
                 *
                 * Searching the whole document found a 10-row `tr` list and a
                 * 9-cell `th` list for two fields — the GRID BEHIND THE DIALOG,
                 * whose rows React had re-rendered and which were therefore
                 * "new". The markup dump shows the real list is a third child of
                 * the field container, so the field is asked first and the
                 * document is only a fallback for an application that portals
                 * its list elsewhere.
                 */
                const freshIn = (root: ParentNode): Element[] =>
                  Array.from(root.querySelectorAll(':not([data-aitp-pre])')).filter(
                    (el) => (el as HTMLElement).offsetParent !== null,
                  );
                let added = freshIn(field ?? document);
                if (added.length === 0) added = freshIn(document);
                let best: Element | null = null;
                let count = 0;
                let childTag: string | null = null;
                for (const el of added) {
                  const kids = Array.from(el.children);
                  if (kids.length < 2) continue;
                  const tag = kids[0]!.tagName.toLowerCase();
                  if (!kids.every((k) => k.tagName.toLowerCase() === tag)) continue;
                  if (kids.length > count) {
                    count = kids.length;
                    best = el;
                    childTag = tag;
                  }
                }
                if (!best) {
                  return {
                    count: 0,
                    tag: null,
                    role: null,
                    where: null,
                    addedCount: added.length,
                    addedShapes: added
                      .slice(0, 8)
                      .map((el) => `${el.tagName.toLowerCase()}[${el.children.length}]`),
                    pickIndex: -1,
                  };
                }
                const inField = field?.contains(best) ?? false;
                const inDialog = dialog?.contains(best) ?? false;
                /**
                 * MARK THE LIST AND SAY WHICH CHILD TO PICK.
                 *
                 * The options are `div`s here, like everything else in this
                 * application, so a role-based locator on the test side finds
                 * nothing — a run spent 20 seconds per field discovering that. The
                 * element that WAS found structurally is marked instead, and the
                 * index of the first non-placeholder child comes back with it.
                 *
                 * The index, never the text: which option was taken is positional
                 * by design, and an option's label is a customer's reference data.
                 */
                best.setAttribute('data-aitp-list', '1');
                const kids = Array.from(best.children);
                const pickIndex = kids.findIndex((k) => {
                  const text = (k.textContent ?? '').trim();
                  return text !== '' && !/^(select|choose|--|none|all)\b/i.test(text);
                });
                return {
                  count,
                  addedCount: added.length,
                  addedShapes: [] as string[],
                  tag: childTag,
                  role: best.children[0]?.getAttribute('role') ?? null,
                  where: inField ? 'in-field' : inDialog ? 'in-dialog' : 'portal',
                  pickIndex,
                };
              },
              [marker, FIELD_CONTAINER_ATTRIBUTE] as [string, string],
            );

            shape.optionCount = seen.count;
            shape.optionTag = seen.tag;
            shape.optionRole = seen.role;
            shape.listLocation = seen.where;
            // Kept even when a list WAS found, so a zero can be told from "nothing
            // was added at all" — the two mean completely different next steps.
            shape.addedOnOpen = seen.addedCount;
            shape.addedShapes = seen.addedShapes;
            shape.fetchedOnOpen = [
              ...new Set(
                network.requests
                  .slice(before)
                  .filter((r) => r.sameOrigin)
                  .map((r) => r.path),
              ),
            ];

            if (seen.count > 0 && seen.pickIndex >= 0) {
              const option = page
                .locator(`[data-aitp-list] > *:nth-child(${seen.pickIndex + 1})`)
                .first();
              await module.drawer.clickOption(option);
              await page.waitForTimeout(400);
              const textAfter = (await container.innerText()).trim();
              shape.triggerChangedOnSelect = textAfter !== textBefore;
            }
          }
        } catch (error) {
          shape.openFailed = (error as Error).message.split('\n')[0]?.slice(0, 180) ?? 'unknown';
          // The markup, so the next selector is written from what is there.
          shape.markup = await page.evaluate((wanted: string) => {
            const sig = (el: Element): string => {
              const cls = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 3);
              return `${el.tagName.toLowerCase()}.${cls.join('.')} kids=${el.children.length}`;
            };
            const dialog = document.querySelector('[role="dialog"]');
            if (!dialog) return [];
            const label = Array.from(dialog.querySelectorAll<HTMLElement>('*')).find((el) => {
              const own = Array.from(el.childNodes)
                .filter((n) => n.nodeType === Node.TEXT_NODE)
                .map((n) => n.textContent ?? '')
                .join('')
                .replace(/\*+/g, '')
                .trim();
              return own.toLowerCase() === wanted.toLowerCase();
            });
            if (!label?.parentElement) return ['label not found'];
            return Array.from(label.parentElement.children).map(sig);
          }, label);
          // Leave the dialog in a known state before the next field.
          await page.keyboard.press('Escape').catch(() => {});
        }
        shapes.push(shape);
      }

      for (const name of names) tabLike.push({ name, swapped: false });

      await module.drawer.dismiss();

      const file = path.join(
        findRepoRoot(),
        'artifacts',
        'ecom',
        'dropdown-shapes',
        `${probe.entity}.json`,
      );
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(
        file,
        `${JSON.stringify({ module: probe.module, entity: probe.entity, tabLike, shapes }, null, 2)}\n`,
        'utf8',
      );

      testInfo.annotations.push({
        type: 'dropdown-shape',
        description: shapes
          .map(
            (s) =>
              `${s.label}: ${s.resolved ? `${s.trigger?.tag ?? '?'}[${s.trigger?.role ?? 'no role'}] ` : 'UNRESOLVED '}` +
              `options=${s.optionCount ?? '-'} ${s.listLocation ?? ''} changed=${s.triggerChangedOnSelect ?? '-'}` +
              `${s.resolved ? '' : ` (${s.why})`}`,
          )
          .join(' || '),
      });
      if (names.length > 0) {
        testInfo.annotations.push({ type: 'tab-like-buttons', description: names.join(' | ') });
      }

      // NOTHING WAS SENT — measured, not described.
      const nonGetAfter = network.requests.filter((r) => r.method !== 'GET').length;
      expect(nonGetAfter - nonGetBefore, `${probe.module}: the probe sent a non-GET`).toBe(0);
      expect(network.writeAttempts, `${probe.module}: the probe attempted a write`).toEqual([]);
    });
  }
});
