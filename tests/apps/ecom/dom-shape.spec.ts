import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '@aitp/shared';
import { test, expect } from './fixtures';
import { ModulePage } from './components';

/**
 * ONE DECISIVE LOOK AT THE MARKUP, after three guesses failed.
 *
 * Two probes have now asked this form "where is the control for the label
 * `UOM Family`?" with a selector written from an assumption, and both got a
 * confident wrong answer — first the largest non-submit ancestor, then the
 * smallest, and in between a list query that matched nothing while the network
 * record proved a list was loading.
 *
 * Guessing again is the mistake this repo has a rule about. So this dumps the
 * actual structure around the label — tag, class, child counts, attribute
 * NAMES, ancestor chain — and the next selector is written from what it says.
 *
 * NO TEXT and NO VALUES are recorded. Class names and tag names are structure;
 * an option's label is a customer's reference data.
 */
test.describe('Ecom markup shape @ecom @diagnose @readonly', () => {
  test('UnitOfMeasure: the markup around a required dropdown', async ({
    page,
    ensureSignedIn,
    network,
  }, testInfo) => {
    // wrong: a dump taken with no dialog open, which would describe the list page
    // and read exactly like a description of the form.
    const module = new ModulePage(page, 'UnitOfMeasure');
    await module.open();
    const reLogged = await ensureSignedIn(page);
    if (reLogged) await module.open();

    const before = network.requests.filter((r) => r.method !== 'GET').length;
    await module.openCreate();
    expect(await module.drawer.isOpen(), 'no create dialog').toBe(true);

    const dump = await page.evaluate((wanted: string) => {
      const sig = (el: Element): string => {
        const cls = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 4);
        const attrs = el
          .getAttributeNames()
          .filter((a) => a !== 'class' && a !== 'style')
          .slice(0, 8);
        return `${el.tagName.toLowerCase()}.${cls.join('.')} [${attrs.join(',')}] kids=${el.children.length}`;
      };

      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return { found: false, chain: [] as string[], siblings: [] as string[] };

      const all = Array.from(dialog.querySelectorAll<HTMLElement>('*'));
      const label = all.find((el) => {
        const own = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent ?? '')
          .join('')
          .replace(/\*+/g, '')
          .trim();
        return own.toLowerCase() === wanted.toLowerCase();
      });
      if (!label) return { found: false, chain: [], siblings: [] };

      const chain: string[] = [];
      let node: Element | null = label;
      for (let i = 0; node && node !== dialog && i < 6; i += 1) {
        chain.push(sig(node));
        node = node.parentElement;
      }
      const parent = label.parentElement;
      const siblings = parent ? Array.from(parent.children).map(sig) : [];
      return { found: true, chain, siblings };
    }, 'UOM Family');

    await module.drawer.dismiss();

    const file = path.join(findRepoRoot(), 'artifacts', 'ecom', 'markup-shape.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(dump, null, 2)}\n`, 'utf8');

    // §T — the dump had a subject. "No chain" and "a label nobody could find"
    // produce the same empty output, and only one of them is a finding.
    expect(dump.found, 'the label "UOM Family" is not in the dialog at all').toBe(true);
    expect(dump.chain.length, 'the ancestor chain is empty').toBeGreaterThan(0);

    testInfo.annotations.push({ type: 'markup-chain', description: dump.chain.join('  <-  ') });
    testInfo.annotations.push({
      type: 'markup-siblings',
      description: dump.siblings.join('  |  '),
    });

    const after = network.requests.filter((r) => r.method !== 'GET').length;
    expect(after - before, 'the dump sent a non-GET').toBe(0);
  });
});
