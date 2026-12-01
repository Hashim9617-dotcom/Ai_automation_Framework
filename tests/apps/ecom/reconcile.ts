import type { CreatedRecord } from './auto-data';

/**
 * DOES THE LEDGER MATCH THE APPLICATION?
 *
 * The ledger says what a run believes it created. The grid says what is
 * actually there. Until something compares them, the ledger is a record of
 * INTENT, and the first real write run showed exactly what that is worth: two
 * Units of Measure records existed in the application and neither was in the
 * ledger, because the ledger was written after an assertion that threw.
 *
 * A record in a customer's database that no artifact mentions is the worst
 * outcome this whole mechanism has, and it is invisible by construction — the
 * run that created it reported a failure about something else entirely.
 *
 * ## The two directions, and both are findings
 *
 * - **In the grid, not in the ledger** — a record nobody wrote down. Somebody
 *   has to go and find it by hand.
 * - **More in the grid than the run expected** — a duplicate. A retry, a loop,
 *   or a second submit; the count is what says so.
 *
 * Checking only the first would miss the duplicates the retry bug produced, and
 * checking only the second would miss the unlogged pair. They are different
 * mistakes with different causes, so they are reported apart.
 */

/** What a grid search for one run tag found, per module. */
export interface GridFinding {
  module: string;
  entity: string;
  /** The run tag searched for — never a whole code, so a prefix cannot matter. */
  runTag: string;
  /** How many rows the grid showed for it. */
  found: number;
  /** The codes read out of those rows, for naming them in a message. */
  codes: string[];
}

export type ReconcileProblem =
  | { kind: 'in-grid-not-in-ledger'; module: string; codes: string[]; why: string }
  | { kind: 'duplicate'; module: string; expected: number; found: number; why: string }
  | { kind: 'in-ledger-not-in-grid'; module: string; codes: string[]; why: string };

export interface ReconcileResult {
  problems: ReconcileProblem[];
  /** One line per module, whatever the outcome — a clean run says so too. */
  summary: string[];
}

/**
 * Compares what the grid holds against what the run wrote down.
 *
 * `expectedPerModule` is how many records a module's tests were SUPPOSED to
 * create — one per positive case. It is passed in rather than counted from the
 * ledger, because counting from the ledger would make a duplicate agree with
 * itself: two records written down and two in the grid is a match by that
 * measure, and a duplicate is exactly the case where the ledger is right about
 * what it saw and wrong about what should have happened.
 */
export function reconcile(
  findings: ReadonlyArray<GridFinding>,
  ledger: ReadonlyArray<CreatedRecord>,
  expectedPerModule: number,
): ReconcileResult {
  const problems: ReconcileProblem[] = [];
  const summary: string[] = [];

  for (const finding of findings) {
    const logged = ledger.filter(
      (entry) => entry.entity === finding.entity && entry.code.endsWith(finding.runTag),
    );
    const loggedCodes = logged.map((entry) => entry.code);

    const unlogged = finding.codes.filter((code) => !loggedCodes.includes(code));
    if (unlogged.length > 0) {
      problems.push({
        kind: 'in-grid-not-in-ledger',
        module: finding.module,
        codes: unlogged,
        why:
          `${finding.module}: ${unlogged.length} record(s) are in the application and NOT in ` +
          `this run's ledger — ${unlogged.join(', ')}. A record nobody wrote down has to be ` +
          'found by hand, and the run that created it reported something else.',
      });
    }

    const missing = loggedCodes.filter((code) => !finding.codes.includes(code));
    if (missing.length > 0) {
      problems.push({
        kind: 'in-ledger-not-in-grid',
        module: finding.module,
        codes: missing,
        why:
          `${finding.module}: ${missing.length} record(s) are in the ledger and NOT in the ` +
          `grid — ${missing.join(', ')}. Either the create did not land or the lookup cannot ` +
          'see it; both are findings and the ledger alone cannot tell them apart.',
      });
    }

    if (finding.found > expectedPerModule) {
      problems.push({
        kind: 'duplicate',
        module: finding.module,
        expected: expectedPerModule,
        found: finding.found,
        why:
          `${finding.module}: the grid holds ${finding.found} record(s) for this run tag and ` +
          `${expectedPerModule} was expected. A second record means a second submit — a retry, ` +
          "a loop, or a budget that reset — and it is in somebody else's data now.",
      });
    }

    summary.push(
      `${finding.module}: grid ${finding.found}, ledger ${logged.length}, expected ` +
        `${expectedPerModule}${finding.found === expectedPerModule && logged.length === finding.found ? ' — matched' : ''}`,
    );
  }

  return { problems, summary };
}

/** One message for a failing run, naming every problem. */
export function reconcileMessage(result: ReconcileResult): string {
  return (
    `LEDGER RECONCILIATION FAILED — ${result.problems.length} problem(s):\n  - ` +
    `${result.problems.map((problem) => problem.why).join('\n  - ')}\n` +
    `Per module: ${result.summary.join(' | ')}`
  );
}
