import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '@aitp/shared';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { FIELD_CONTAINER_ATTRIBUTE, ModulePage, resolveFieldContainer } from './components';
import { PROBE_MODULES, formSpecPath } from './form-spec';
import type { FormSpec, ProbedField } from '@aitp/shared';

/**
 * WHAT IS ACTUALLY ON THE CREATE FORM — measured, because nothing else knows.
 *
 * ## Why this spec exists
 *
 * STEP 0 of the write batch asked which fields each create form has and which are
 * required. Neither source could answer:
 *
 * - **The captures** keep only interactive elements, with `role`, `tag`,
 *   `placeholder` and `value`. No label text, no `required`, no `aria-required`.
 *   So "Code" is only ever `e.g. ELEC`, and nothing says it is mandatory.
 * - **The QA sheet** names fields that are not on the form at all. Its Payment
 *   Terms create case lists Type, Credit Days, Advance %, Due Date Rule and
 *   Status; the captured dialog has four text inputs, two of which (a code and a
 *   name) the sheet never mentions. The sheet was written from a specification,
 *   not from the built screen.
 *
 * Guessing between them means a write against a shared development environment on
 * a guess, which is the one thing this batch must not do. So the application is
 * asked directly, and the answer is committed as `config/apps/ecom/forms/*.json`
 * so the generator reads a measurement rather than an assumption.
 *
 * ## Read-only, and how that is held rather than promised
 *
 * Nothing here types and nothing submits. Every layer the read-only suite already
 * has stays on: the Drawer refuses a submit-shaped control, the network guard
 * fails any non-GET to the application, and this spec asserts ZERO non-GET
 * requests of its own at the end of each module — so "it did not write" is a
 * measurement rather than a description of the code.
 *
 * Tabs and comboboxes are clicked through `clickTab` / `openCombobox`, which
 * permit by the element's ARIA ROLE and not by its name. A control this
 * application renders as a plain button is refused, and the probe records that it
 * could not be visited instead of clicking something it cannot identify.
 *
 * ## `@diagnose`, so it never runs in a scheduled run
 *
 * It opens 5 dialogs and clicks through their tabs — slow, and about the
 * application's SHAPE rather than its health. `tests/unit/diagnose-tag-scope.spec.ts`
 * holds that a `@diagnose` describe is excluded from smoke, nightly and verify.
 */
/**
 * THE CUSTOM DROPDOWNS, BY LABEL — the one hand-written list in this file, and
 * it is written down rather than derived because nothing can derive it.
 *
 * These controls are `div`s with no role, no aria and no label association, so
 * no query distinguishes one from any other `div` in the dialog. The labels
 * came from the APPLICATION, which named every one of them when a create was
 * blocked, so the list is measured rather than imagined — but it is still a
 * list, and a module whose form grows a seventh dropdown will not be caught by
 * it. `assessFillability` is what makes that safe: the application's own
 * validation answers still outrank this file, so a dropdown nobody listed here
 * shows up as a required field the probe never found, and the module is
 * deferred rather than written to.
 */
/**
 * THE TAB NAMES, written out exactly, for the two dialogs whose tabs carry no
 * ARIA at all.
 *
 * Measured by the probe on 2026-11-30 — it recorded `role`, `aria-selected`,
 * `aria-controls`, `data-state` and `type` for each, and every one was null
 * except `type="button"`. So nothing structural can identify them, and the
 * alternative to declaring them is leaving two panels permanently unread and
 * both modules permanently deferred.
 *
 * Exact strings, never a pattern: `/config|info/` would also match a
 * `Save Configuration` button, which is the mistake this shape prevents. They
 * are written into the committed form spec too, so a reviewer sees them where
 * the rest of the form's structure lives.
 */
const DECLARED_TABS: Record<string, string[]> = {
  Department: ['Basic Info', 'SEO Config', 'AI Config'],
  Brand: ['Basic Info', 'AI Config'],
  Category: [],
  PaymentTerms: [],
  UnitOfMeasure: [],
};

const DROPDOWN_LABELS: Record<string, string[]> = {
  Brand: ['Brand Type', 'Country'],
  Category: ['Department'],
  PaymentTerms: ['Payment Term Type', 'Due Date Rule'],
  UnitOfMeasure: ['UOM Family'],
  Department: [],
};

test.describe('Ecom create-form probe @ecom @diagnose @readonly', () => {
  for (const probe of PROBE_MODULES) {
    test(`${probe.module} create form structure`, async ({
      page,
      ensureSignedIn,
      network,
    }, testInfo) => {
      // wrong: a probe that reported a tidy field list for a dialog that never
      // opened. Every count below would be 0 and the JSON would say "this form has
      // no required fields", which is the answer that makes a positive create look
      // automatable when nothing was ever looked at. The assertions on dialog title
      // and field count are what stop that (§T).
      const module = new ModulePage(page, probe.entity);
      await module.open();
      const reLogged = await ensureSignedIn(page);
      if (reLogged) await module.open();

      const nonGetBefore = network.requests.filter((r) => r.method !== 'GET').length;

      await module.openCreate();
      expect(await module.drawer.isOpen(), `${probe.module}: the create dialog did not open`).toBe(
        true,
      );
      const dialogTitle = await module.drawer.title();

      /**
       * TAB NAMES BY ROLE, then by the button fallback — and the difference is
       * recorded rather than smoothed over.
       *
       * If this application's tabs carry `role="tab"` they can be visited. If they
       * are plain buttons they cannot, and the result says so: a form spec that
       * silently covered one tab of three would understate the field list exactly
       * where a required field might be hiding.
       */
      const roleTabs = await module.drawer.root().first().getByRole('tab').all();
      const tabNames: string[] = [];
      for (const tab of roleTabs) tabNames.push((await tab.innerText()).trim());

      const tabs: FormSpec['tabs'] = [];
      const fields: ProbedField[] = [];

      const readCurrentPanel = async (tabName: string | null): Promise<void> => {
        const probed = await readFields(page);
        for (const field of probed) fields.push({ ...field, tab: tabName });
      };

      /**
       * DECLARED tabs are visited too, which is what unblocks Departments and
       * Brands. Their names come from the committed form spec — a human wrote
       * them after the probe measured that the controls carry no ARIA at all.
       */
      const declared = DECLARED_TABS[probe.entity] ?? [];
      const toVisit = tabNames.length > 0 ? tabNames : declared;

      if (toVisit.length === 0) {
        tabs.push({ name: null, visited: true, why: 'the dialog has no tab controls' });
        await readCurrentPanel(null);
      } else {
        for (const name of toVisit) {
          await module.drawer.clickTab(name, declared);
          tabs.push({
            name,
            visited: true,
            why: tabNames.length > 0 ? 'selected by role="tab"' : 'declared by exact name',
          });
          await readCurrentPanel(name);
        }
      }

      /**
       * BUTTON-SHAPED TABS, recorded as NOT VISITED rather than visited silently.
       *
       * The captures show `Basic Info | SEO Config | AI Config` as buttons. If the
       * live DOM gives them no tab role, those panels are unread, and a reader of
       * the form spec has to know that — "no required field found" over a form
       * whose two unread panels were never opened is the confident wrong answer
       * this whole probe exists to avoid.
       */
      /**
       * Tab-like buttons that were NOT visited — and only those.
       *
       * This used to run whenever the dialog had no `role="tab"`, which after
       * declared tabs arrived listed every panel TWICE: once as visited and
       * once as unread. A form spec saying a panel is both is worse than one
       * saying neither, because `assessFillability` believes the unread entry
       * and defers a module whose panels were all read.
       */
      const visitedNames = new Set(tabs.filter((t) => t.visited).map((t) => t.name));
      if (tabNames.length === 0) {
        const buttons = await module.drawer.root().first().getByRole('button').all();
        for (const button of buttons) {
          const name = (await button.innerText()).trim();
          if (visitedNames.has(name)) continue;
          if (!/config|info|detail|seo|ai|general|basic/i.test(name)) continue;
          /**
           * WHAT THE CONTROL ACTUALLY CARRIES, recorded rather than assumed.
           *
           * "No role=tab" is not the same as "nothing says this is a tab": a
           * `aria-selected` or an `aria-controls` pointing at a panel is the same
           * statement in different words, and deferring a whole module over an
           * attribute nobody looked at would be a guess wearing a refusal's
           * clothes. So the attributes go into the record, and whether they are
           * enough is a decision made on evidence afterwards.
           */
          const attrs: Record<string, string | null> = {};
          for (const attr of ['role', 'aria-selected', 'aria-controls', 'data-state', 'type']) {
            attrs[attr] = await button.getAttribute(attr);
          }
          tabs.push({
            name,
            visited: false,
            why:
              'looks like a tab but carries no role="tab", so it was not clicked. Attributes: ' +
              JSON.stringify(attrs),
          });
        }
      }

      // ---- comboboxes: option COUNT only, and what fetching them costs ----
      for (const field of fields) {
        if (field.control !== 'combobox') continue;
        const before = network.requests.length;
        const locator = module.drawer
          .root()
          .first()
          .locator(`[data-aitp-probe="${field.probeId}"]`)
          .first();
        try {
          await module.drawer.openCombobox(locator);
          field.optionCount = await page
            .getByRole('option')
            .count()
            .catch(() => 0);
          const fetched = network.requests
            .slice(before)
            .filter((r) => r.sameOrigin)
            .map((r) => r.path);
          field.optionsFrom = [...new Set(fetched)];
          await page.keyboard.press('Escape');
        } catch (error) {
          field.optionCount = null;
          field.openFailed = (error as Error).message.slice(0, 200);
        }
      }

      /**
       * THE CUSTOM DROPDOWNS, added to the field list the probe reports.
       *
       * They are the reason this probe's first version was wrong: they carry no
       * role and no aria, their trigger is a bare `div`, and the field query
       * could not see any of them — so three forms were called fillable while
       * the application was rejecting every create for a field nobody had
       * found. They are located by their LABEL, which is the one thing a human
       * and a test can both see.
       *
       * The list is opened to count the options and closed again. Nothing is
       * selected here: this is the read-only probe, and a count is all
       * `assessFillability` needs.
       */
      /**
       * BACK TO THE FIRST PANEL before the dropdowns are probed.
       *
       * Visiting tabs leaves the dialog on the LAST one, and every required
       * dropdown lives on the first. Measured: Brands came back with both of
       * its dropdowns unopenable and was deferred for it — not because the
       * controls are awkward but because the probe was looking at AI Config.
       */
      if (toVisit.length > 1) {
        await module.drawer.clickTab(toVisit[0]!, declared).catch(() => {
          /* a dialog with no tabs needs no return trip */
        });
      }

      for (const label of DROPDOWN_LABELS[probe.entity] ?? []) {
        const marker = `d${fields.length}`;
        try {
          const resolved = await page.evaluate(resolveFieldContainer, {
            label,
            marker,
            attribute: FIELD_CONTAINER_ATTRIBUTE,
          });
          if (resolved.marker === null) throw new Error(resolved.why);
          const container = module.drawer
            .root()
            .first()
            .locator(`[${FIELD_CONTAINER_ATTRIBUTE}="${marker}"]`)
            .first();
          await page.evaluate(() => {
            for (const el of Array.from(document.querySelectorAll('*'))) {
              el.setAttribute('data-aitp-pre', '1');
            }
          });
          await module.drawer.clickInField(container, marker);
          const count = await page.evaluate((m: string) => {
            const field = document.querySelector(`[data-aitp-field="${m}"]`);
            const fresh = Array.from(
              (field ?? document).querySelectorAll(':not([data-aitp-pre])'),
            ).filter((el) => (el as HTMLElement).offsetParent !== null);
            let best = 0;
            for (const el of fresh) {
              const kids = Array.from(el.children);
              if (kids.length < 2) continue;
              const tag = kids[0]!.tagName.toLowerCase();
              if (kids.every((k) => k.tagName.toLowerCase() === tag) && kids.length > best) {
                best = kids.length;
              }
            }
            return best;
          }, marker);
          await page.keyboard.press('Escape');
          fields.push({
            probeId: marker,
            label,
            required: true,
            requiredFrom: 'aria-required',
            control: 'custom-dropdown',
            placeholder: '',
            hasDefault: false,
            disabled: false,
            optionCount: count,
            // The panel they were probed ON — the dialog was returned to the
            // first tab above. Recording `null` here made every dropdown look
            // like it belonged to no panel, and the write spec, which fills the
            // first panel's fields, skipped both of Brands' required ones.
            tab: toVisit[0] ?? null,
          });
        } catch (error) {
          fields.push({
            probeId: marker,
            label,
            required: true,
            requiredFrom: 'aria-required',
            control: 'custom-dropdown',
            placeholder: '',
            hasDefault: false,
            disabled: false,
            optionCount: null,
            tab: toVisit[0] ?? null,
            openFailed: (error as Error).message.split('\n')[0]?.slice(0, 160),
          });
          await page.keyboard.press('Escape').catch(() => {});
        }
      }

      const how = await module.drawer.dismiss();
      expect(await module.drawer.isOpen(), `${probe.module}: the dialog did not close`).toBe(false);

      // §T — the probe had a subject. A dialog that opened empty, or a reader that
      // matched nothing, both produce an empty field list, and the JSON would then
      // claim this form has no fields at all.
      expect(fields.length, `${probe.module}: the probe read 0 fields`).toBeGreaterThan(0);

      /**
       * THE APPLICATION'S OWN ANSWERS SURVIVE A RE-PROBE.
       *
       * `validationRequired` is what the application said when a create was
       * blocked, and it is the only evidence that can contradict this probe.
       * Overwriting it on every run would delete the cross-check exactly when a
       * new blind spot appeared — the probe would find a clean field list, have
       * nothing to disagree with it, and call the form fillable again.
       */
      const previous = existsSync(formSpecPath(probe.entity))
        ? (JSON.parse(readFileSync(formSpecPath(probe.entity), 'utf8')) as FormSpec)
        : null;

      const spec: FormSpec = {
        ...(previous?.validationRequired
          ? { validationRequired: previous.validationRequired }
          : {}),
        ...(declared.length > 0 ? { declaredTabs: declared } : {}),
        schemaVersion: 1,
        module: probe.module,
        entity: probe.entity,
        dialogTitle,
        probedAt: new Date().toISOString(),
        dismissedBy: how,
        tabs,
        fields,
      };
      const file = formSpecPath(probe.entity);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');

      testInfo.annotations.push({
        type: 'form-probe',
        description:
          `${probe.module}: ${fields.length} field(s), ${fields.filter((f) => f.required).length} required, ` +
          `${tabs.filter((t) => t.visited).length}/${tabs.length} tab(s) visited -> ` +
          path.relative(findRepoRoot(), file),
      });

      /**
       * NOTHING WAS SENT. The fixture's guard asserts this for every test and this
       * says it again here, because a probe that walks a create form is the single
       * most likely place for an accidental write — and a measured zero is worth
       * more than a comment saying the code does not type.
       */
      const nonGetAfter = network.requests.filter((r) => r.method !== 'GET').length;
      expect(nonGetAfter - nonGetBefore, `${probe.module}: the probe sent a non-GET request`).toBe(
        0,
      );
      expect(network.writeAttempts, `${probe.module}: the probe attempted a write`).toEqual([]);
    });
  }
});

/**
 * Reads every field of the panel that is currently showing.
 *
 * In the page, because the three things that identify a field — its label, its
 * `required` attribute and its ARIA role — are DOM facts that no accessibility
 * snapshot carries. A `data-aitp-probe` attribute is stamped on each so a
 * combobox can be found again from the test side without re-deriving a selector.
 *
 * NO VALUE IS EVER READ. `hasDefault` records that a field arrived with one,
 * which is structure; the value itself could be live data on an edit form and is
 * none of this file's business.
 */
async function readFields(page: Page): Promise<ProbedField[]> {
  return page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    if (!dialog) return [];

    const labelFor = (el: Element): string => {
      const id = el.getAttribute('id');
      if (id) {
        const byFor = dialog.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (byFor?.textContent) return byFor.textContent.trim();
      }
      const wrapping = el.closest('label');
      if (wrapping?.textContent) return wrapping.textContent.trim();
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const target = document.getElementById(labelledBy);
        if (target?.textContent) return target.textContent.trim();
      }
      const aria = el.getAttribute('aria-label');
      if (aria) return aria.trim();
      // The nearest previous label-ish text in the field's own container, which is
      // how an application that uses neither `for` nor `aria-labelledby` still
      // shows a human a label.
      let node: Element | null = el.parentElement;
      for (let depth = 0; node && depth < 3; depth += 1, node = node.parentElement) {
        const candidate = node.querySelector('label, .label, [class*="label"]');
        if (candidate?.textContent?.trim()) return candidate.textContent.trim();
      }
      return '';
    };

    const controlOf = (el: Element): string => {
      const role = el.getAttribute('role');
      if (role === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox') return 'combobox';
      const tag = el.tagName.toLowerCase();
      if (tag === 'select') return 'select';
      if (tag === 'textarea') return 'textarea';
      if (tag === 'input') {
        const type = (el.getAttribute('type') ?? 'text').toLowerCase();
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        if (type === 'number') return 'number';
        if (type === 'date' || type === 'datetime-local') return 'date';
        if (type === 'file') return 'file';
        return 'text';
      }
      return role ?? tag;
    };

    const out: Array<Record<string, unknown>> = [];
    const candidates = dialog.querySelectorAll(
      'input, select, textarea, [role="combobox"], [aria-haspopup="listbox"]',
    );
    let index = 0;
    for (const el of Array.from(candidates)) {
      // The list page's own search box and page-size select sit outside the dialog;
      // anything inside it that is still a search box is skipped by name, because a
      // create form does not have one and counting it would inflate every count.
      const placeholder = el.getAttribute('placeholder') ?? '';
      if (/^search\b/i.test(placeholder)) continue;

      const probeId = `p${index}`;
      index += 1;
      el.setAttribute('data-aitp-probe', probeId);

      const label = labelFor(el);
      const required =
        el.hasAttribute('required') ||
        el.getAttribute('aria-required') === 'true' ||
        /[*∗﹡＊]/.test(label);

      out.push({
        probeId,
        label,
        required,
        requiredFrom: el.hasAttribute('required')
          ? 'required-attribute'
          : el.getAttribute('aria-required') === 'true'
            ? 'aria-required'
            : /[*∗﹡＊]/.test(label)
              ? 'asterisk-in-label'
              : null,
        control: controlOf(el),
        placeholder,
        hasDefault:
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
            ? el.value !== ''
            : false,
        disabled: el.hasAttribute('disabled'),
        optionCount:
          el.tagName.toLowerCase() === 'select' ? el.querySelectorAll('option').length : null,
      });
    }
    return out;
  }) as unknown as Promise<ProbedField[]>;
}
