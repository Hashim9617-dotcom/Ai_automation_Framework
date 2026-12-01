import { test, expect } from './fixtures';
import { ModulePage } from './components';
import { reconcile, type GridFinding } from './reconcile';
import type { CreatedRecord } from './auto-data';

/**
 * THE RECONCILER, PROVED AGAINST RECORDS THAT REALLY EXIST.
 *
 * The first write run left four records in Ecom dev, and they are the best
 * fixture this mechanism will ever get — a real unlogged pair and a real
 * duplicate pair, in a real application, found by a real grid search. A unit
 * test can only show the arithmetic is right; this shows the SEARCH works,
 * which is the half that has already failed once.
 *
 * It is read-only: it searches, reads and reports. Nothing is created and the
 * guards stay enforcing, which the zero-non-GET assertion measures rather than
 * promises.
 *
 * It also answers the second question the run left open — why the Units of
 * Measure lookup could not find a record that was demonstrably created — by
 * reporting what the grid actually shows for the tag rather than asserting that
 * it shows something.
 */

/** The records the first write run created, by module and run tag. */
const KNOWN = [
  {
    module: 'Units of Measure',
    entity: 'UnitOfMeasure',
    tags: ['9564bb', '458ca2'],
    /** Neither reached the ledger — the ledger was written after a throw. */
    ledger: [] as CreatedRecord[],
    expectUnlogged: true,
  },
  {
    module: 'Payment Terms',
    entity: 'PaymentTerms',
    tags: ['55fd51', '960e24'],
    ledger: [] as CreatedRecord[],
    expectUnlogged: true,
  },
  {
    module: 'Categories',
    entity: 'Category',
    tags: ['c44d80', '9d4705'],
    ledger: [] as CreatedRecord[],
    /** Both attempts returned 400, so there should be NOTHING to find. */
    expectUnlogged: false,
  },
];

test.describe('Ecom ledger reconciliation @ecom @diagnose @readonly', () => {
  for (const known of KNOWN) {
    test(`${known.module}: what the grid holds for the first write run`, async ({
      page,
      ensureSignedIn,
      network,
    }, testInfo) => {
      // wrong: a search that reported zero because it searched the wrong thing,
      // which would look exactly like "the records are not there" — and for
      // Categories that IS the expected answer, so a broken search would be
      // confirmed by one module and contradicted by none. The Payment Terms rows
      // are the known-present control: if they cannot be found, the search is
      // broken and nothing else in this test means anything.
      const module = new ModulePage(page, known.entity);
      await module.open();
      const reLogged = await ensureSignedIn(page);
      if (reLogged) await module.open();

      const nonGetBefore = network.requests.filter((r) => r.method !== 'GET').length;

      const findings: GridFinding[] = [];
      const diagnostics: string[] = [];
      for (const tag of known.tags) {
        const search = module.grid.search().first();
        const hasSearch = (await search.count()) > 0;
        if (!hasSearch) {
          diagnostics.push(`${tag}: the list page has no search box`);
          findings.push({
            module: known.module,
            entity: known.entity,
            runTag: tag,
            found: 0,
            codes: [],
          });
          continue;
        }

        await search.fill(tag);
        // The grid filters as you type; give it a moment and then read whatever
        // is there rather than waiting for something in particular.
        await page.waitForTimeout(2_000);
        const rows = await module.grid.rows().allInnerTexts();
        const matching = rows.filter((row) => row.includes(tag));
        const codes = matching
          .map((row) => row.match(/AUTO[A-Za-z0-9-]*/)?.[0] ?? `(row with ${tag})`)
          .filter(Boolean);

        findings.push({
          module: known.module,
          entity: known.entity,
          runTag: tag,
          found: matching.length,
          codes,
        });
        diagnostics.push(
          `${tag}: ${rows.length} row(s) shown, ${matching.length} contain the tag` +
            `${codes.length > 0 ? ` -> ${codes.join(', ')}` : ''}`,
        );
        await search.fill('');
        await page.waitForTimeout(500);
      }

      testInfo.annotations.push({
        type: 'grid-search',
        description: `${known.module}: ${diagnostics.join(' || ')}`,
      });

      /**
       * THE RECONCILER'S VERDICT on real data, with an EMPTY ledger.
       *
       * Empty because that is the true state: neither pair was ever written
       * down. So every record found here must come back as `in-grid-not-in-
       * ledger`, which is the detection this whole step exists to prove.
       */
      const result = reconcile(findings, known.ledger, 1);
      testInfo.annotations.push({
        type: 'reconcile',
        description:
          `${known.module}: ${result.problems.length} problem(s) — ` +
          `${result.problems.map((p) => p.kind).join(', ') || 'none'} | ${result.summary.join(' ; ')}`,
      });

      const totalFound = findings.reduce((sum, f) => sum + f.found, 0);
      if (known.expectUnlogged) {
        // §T and §W together: these records exist, so a reconciler that found
        // nothing would be a broken search reporting a clean ledger.
        expect(
          totalFound,
          `${known.module}: the records the first write run created were NOT found by this ` +
            'search. Either the search is broken or they are gone; both make every other ' +
            'reconciliation result in this run meaningless.',
        ).toBeGreaterThan(0);
        expect(
          result.problems.some((p) => p.kind === 'in-grid-not-in-ledger'),
          `${known.module}: records were found and the reconciler did not report them unlogged`,
        ).toBe(true);
      } else {
        // Categories answered 400 twice, so nothing should be there — and this
        // is the case that keeps the assertion above from being satisfied by a
        // reconciler that always complains.
        expect(
          totalFound,
          `${known.module}: records exist for a create the server REFUSED with 400`,
        ).toBe(0);
      }

      const nonGetAfter = network.requests.filter((r) => r.method !== 'GET').length;
      expect(nonGetAfter - nonGetBefore, `${known.module}: the probe sent a non-GET`).toBe(0);
    });
  }
});
