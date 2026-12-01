import { randomBytes } from 'node:crypto';
import type { RehearsalLog, RehearsalMode } from './rehearsal';

/**
 * PERMISSION TO SUBMIT, scoped to one module and spent once.
 *
 * ## Why a token rather than a flag
 *
 * `Drawer.click()` refuses every submit-shaped control, and that refusal is the
 * thing standing between this suite and a shared development environment. The
 * write batch needs to lift it for a handful of cases without lifting it
 * generally, and a boolean parameter would lift it generally — `submit: true` is
 * one copy-paste away from every test having it.
 *
 * So permission is an OBJECT that must be obtained, carries the entity it is for,
 * and is CONSUMED. A test that submits twice finds its second attempt refused by
 * the same mechanism that refuses an unauthorised one, and a test holding
 * `Department`'s permission cannot submit `Brand`'s form.
 *
 * ## It is created in one place only
 *
 * The fixture builds it after `checkWriteGate` has passed. There is no public
 * constructor that skips the gate, which is what makes the gate unavoidable
 * rather than merely conventional.
 */
export interface WriteSession {
  /** The ONE entity this permission is for. */
  readonly entity: string;
  /**
   * Whether this permission is for a REHEARSAL, and which kind.
   *
   * Carried on the session rather than read from the environment by whoever
   * needs it, so a spec cannot be in one mode while the permission it holds was
   * issued in another.
   */
  readonly rehearsal: RehearsalMode;
  /** What the interceptor fulfilled and aborted. `null` outside a rehearsal. */
  readonly rehearsalLog: RehearsalLog | null;
  /** Short, unique, and the thing every created value ends with. */
  readonly runTag: string;
  /** How many submits remain. Starts at 1. */
  remaining(): number;
  /**
   * Spends the permission for `entity`, or throws saying why not.
   *
   * Throws rather than returning false: a caller that could ignore the answer is
   * a caller that will, and the whole point is that there is no path to a submit
   * that does not pass through here.
   */
  spend(entity: string, what: string): void;
  /** Everything spent, for the ledger and for the report. */
  spent(): ReadonlyArray<{ entity: string; what: string; at: string }>;
}

/**
 * Six characters from a real random source, not from the run id.
 *
 * The run id is a platform identifier and this ends up typed into a customer's
 * database, where its only job is to be unique and recognisable. Deriving it from
 * something else would couple a record's name to a platform detail that may
 * change; `randomBytes` cannot collide in any run this suite will ever do.
 */
export function newRunTag(): string {
  return randomBytes(3).toString('hex');
}

export function createWriteSession(
  entity: string,
  runTag: string,
  budget = 1,
  rehearsal: RehearsalMode = 'off',
  rehearsalLog: RehearsalLog | null = null,
): WriteSession {
  let left = budget;
  const log: Array<{ entity: string; what: string; at: string }> = [];

  return {
    entity,
    rehearsal,
    rehearsalLog,
    runTag,
    remaining: () => left,
    spend(forEntity, what) {
      if (forEntity !== entity) {
        throw new Error(
          `this write session is for "${entity}" and was asked to submit "${forEntity}". A ` +
            'permission is scoped to one module so that a test cannot reach past the form it ' +
            'was given, however the locator was written.',
        );
      }
      if (left <= 0) {
        throw new Error(
          `this write session for "${entity}" is spent — it permits ${budget} submit and ` +
            `"${what}" would be number ${budget - left + 1}. A second create is exactly what ` +
            'this budget exists to stop: a retry, a loop or a copy-pasted line that doubles ' +
            "the records in somebody else's data.",
        );
      }
      left -= 1;
      log.push({ entity: forEntity, what, at: new Date().toISOString() });
    },
    spent: () => log,
  };
}
