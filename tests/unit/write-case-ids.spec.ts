import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { findRepoRoot } from '@aitp/shared';
import { caseIdOf, testNameFrom } from '@aitp/reporting-engine';
import { PROBE_MODULES } from '../apps/ecom/form-spec';

/**
 * THE WRITE TESTS' CASE IDS, against the one sheet-derived file in the repo.
 *
 * `PROBE_MODULES.caseId` is hand-written, which `form-spec.ts` explains and
 * bounds: the generator takes one row per module (the P0 `-001` list case) and
 * the workbook may not live here, so a module's CREATE row cannot be derived
 * today. The number is Hashim's.
 *
 * The PREFIX can be checked, and it is the half worth checking. `config/apps/
 * ecom/smoke.json` is generated from the captures and the QA sheet, and it
 * carries each module's own id — so `DEPT-` belonging to `Departments` rather
 * than to `Categories` is a fact this repo already holds. A module wearing
 * another module's prefix is the mistake that would send a QA to the wrong row
 * and read as correct forever.
 */

const ROOT = findRepoRoot();

interface SmokeCase {
  caseId: string;
  module: string;
}

function sheetDerivedCaseIds(): Map<string, string> {
  const smoke = JSON.parse(
    readFileSync(path.join(ROOT, 'config', 'apps', 'ecom', 'smoke.json'), 'utf8'),
  ) as { listLoad?: SmokeCase[]; createOpens?: SmokeCase[] };
  const byModule = new Map<string, string>();
  for (const row of [...(smoke.listLoad ?? []), ...(smoke.createOpens ?? [])]) {
    if (typeof row?.module === 'string' && typeof row?.caseId === 'string') {
      byModule.set(row.module, row.caseId);
    }
  }
  return byModule;
}

/** `DEPT-003` -> `DEPT`. Null when the id is not of that shape at all. */
function prefixOf(caseId: string): string | null {
  const match = /^([A-Z][A-Z0-9]*)[-_]\d+$/.exec(caseId);
  return match ? match[1]! : null;
}

test.describe('the write suite case ids @unit', () => {
  test('W1: every probed module declares a case id of the sheet id shape', () => {
    // wrong: a caseId of `Departments create` or `DEPT003`. Both are truthy and
    // both would make this list look populated while `caseIdOf` — which is what
    // the mail's Case ID column calls — returns null for the title built from
    // them, putting the em dash back without anything saying so.
    expect(PROBE_MODULES.length).toBeGreaterThan(0);
    for (const probe of PROBE_MODULES) {
      expect(prefixOf(probe.caseId), `${probe.module}: "${probe.caseId}"`).not.toBeNull();
    }
  });

  test('W2: a module keeps the prefix the SHEET gives it, never another module’s', () => {
    // wrong: BRAND-003 attached to Categories. This fixture is discriminating
    // because the sheet-derived map has a DIFFERENT prefix for each of the five
    // modules (asserted below before anything is compared), so a swapped pair
    // changes the result — unlike a map where every module shared one prefix.
    const derived = sheetDerivedCaseIds();
    expect(
      derived.size,
      'smoke.json gave no module ids at all — nothing was compared',
    ).toBeGreaterThan(0);

    const checked: string[] = [];
    for (const probe of PROBE_MODULES) {
      const sheetId = derived.get(probe.module);
      // §T: a module absent from smoke.json would make this loop silently
      // compare nothing, so absence is the failure rather than a skip.
      expect(sheetId, `smoke.json has no case id for module "${probe.module}"`).toBeTruthy();
      expect(prefixOf(probe.caseId), `${probe.module}`).toBe(prefixOf(sheetId!));
      checked.push(probe.module);
    }
    expect(checked.length).toBe(PROBE_MODULES.length);

    // The prefixes must actually differ, or a swap would be invisible.
    const prefixes = PROBE_MODULES.map((probe) => prefixOf(probe.caseId));
    expect(new Set(prefixes).size).toBe(PROBE_MODULES.length);
  });

  test('W3: the title the spec builds is one the mail can read the id out of', () => {
    // wrong: the id placed anywhere but first — `Departments: create … DEPT-003`.
    // `caseIdOf` anchors at the start of the last `›` segment, so a trailing id
    // yields null and a mid-title one yields null; this fixture would return the
    // id only from the leading form the spec actually uses.
    for (const probe of PROBE_MODULES) {
      const title =
        'chromium › apps\\ecom\\write.spec.ts › Ecom master create @ecom @write › ' +
        `${probe.caseId} ${probe.module}: create one record with AUTO data`;
      expect(caseIdOf(title), probe.module).toBe(probe.caseId);
      // And the id is not then repeated in the name column.
      expect(testNameFrom(title)).toBe(`${probe.module}: create one record with AUTO data`);
    }
  });
});
