/**
 * WHAT GETS TYPED INTO SOMEBODY ELSE'S DATABASE.
 *
 * Every value this suite creates must be recognisable at a glance as a test
 * record, findable later by one search, and unique across runs. That is three
 * requirements and they pull against a fourth — a code field with a length limit
 * — so the rules are written down rather than improvised per module.
 *
 *     AUTO-20261130-ab12cd Brand        a NAME: readable, dated, unique
 *     AUTO-20261130-ab12cd              a CODE, when it fits
 *     AUTO-ab12cd                       a CODE, when it does not
 *     ab12cd                            a CODE, when the field is tiny
 *
 * **The run tag is never dropped.** Truncation takes from the front, because the
 * prefix is decoration and the tag is what makes the record findable and unique.
 * A truncation rule that cut the end would produce `AUTO-2026113` twice in two
 * runs and a duplicate-key error nobody could explain.
 */

/** The prefix every created value carries, so a human can spot one instantly. */
export const AUTO_PREFIX = 'AUTO';

/** `20261130` — the run's own date, so a stray record says when it was made. */
export function autoDateStamp(at: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`;
}

/** The full marker: `AUTO-20261130-ab12cd`. */
export function autoMarker(stamp: string, runTag: string): string {
  return `${AUTO_PREFIX}-${stamp}-${runTag}`;
}

/**
 * A value that fits, keeping the run tag whatever happens.
 *
 * `maxLength` is read from the live element rather than configured, because a
 * limit is the application's and guessing it is how a create fails with
 * "value too long" and gets reported as a platform defect.
 */
export function autoValue(stamp: string, runTag: string, maxLength: number | null): string {
  const full = autoMarker(stamp, runTag);
  if (maxLength === null || maxLength <= 0 || full.length <= maxLength) return full;

  const short = `${AUTO_PREFIX}-${runTag}`;
  if (short.length <= maxLength) return short;

  const tiny = `A-${runTag}`;
  if (tiny.length <= maxLength) return tiny;

  // The tag alone. If even this does not fit the caller must not invent one —
  // see `autoValueOrRefuse`.
  return runTag;
}

/**
 * The same, but REFUSING rather than producing something unfindable.
 *
 * A field too short for even six characters cannot hold a marker, and a value
 * that is not findable is worse than no value: it is a record in a customer's
 * data that nobody can search for and nobody will clean up.
 */
export function autoValueOrRefuse(
  label: string,
  stamp: string,
  runTag: string,
  maxLength: number | null,
): string {
  const value = autoValue(stamp, runTag, maxLength);
  if (maxLength !== null && maxLength > 0 && value.length > maxLength) {
    throw new Error(
      `refusing to fill "${label}": its maxlength is ${maxLength}, which cannot hold even the ` +
        `${runTag.length}-character run tag. A value that cannot carry the tag cannot be found ` +
        'again, and an unfindable record in a shared system is worse than a refused test.',
    );
  }
  return value;
}

/**
 * A readable NAME: the marker plus what it is.
 *
 * `AUTO-20261130-ab12cd Brand` rather than a bare marker, because the person who
 * finds one of these in a list should not have to look up which suite made it.
 */
export function autoName(
  stamp: string,
  runTag: string,
  what: string,
  maxLength: number | null,
): string {
  const full = `${autoMarker(stamp, runTag)} ${what}`;
  if (maxLength === null || maxLength <= 0 || full.length <= maxLength) return full;
  return autoValueOrRefuse(what, stamp, runTag, maxLength);
}

/**
 * A number for a required numeric field.
 *
 * Deliberately not derived from the run tag. A credit-days or display-order
 * field means something to the application, and a large arbitrary number is more
 * likely to trip a range validation than to be accepted — so the smallest
 * plausible value is used and it is the same every run, because uniqueness is
 * carried by the code and the name, not by every field.
 */
export const AUTO_NUMBER = '1';

/**
 * A NUMBER THAT IS UNIQUE PER RUN, because some numeric fields must be.
 *
 * `AUTO_NUMBER` was a constant `1`, with a comment saying uniqueness is carried
 * by the code and the name. The application disagreed, in as many words:
 *
 *     400 — Property 'DisplayOrder' value '1' already exists.
 *           This field must be unique.
 *
 * So the run tag — six hex characters, already unique per run — is read as a
 * number and bounded. `parseInt(tag, 16)` spans 0…16.7M, which is wider than a
 * display-order field is likely to accept, so it is reduced modulo a bound that
 * leaves room above whatever a human has entered by hand.
 *
 * It stays DERIVED from the run tag rather than random: a record found later
 * with display order 44718 can be traced back to the run that made it, which a
 * random number could not do.
 */
/**
 * The widest value to use when a field declares no maximum of its own.
 *
 * 9999 because the application said so, in as many words, after the first
 * attempt at uniqueness overshot:
 *
 *     400 — Property 'DisplayOrder' must be <= 9999.
 *
 * The previous version started at 10,000 to stay clear of hand-entered values
 * — which was reasoning about the data instead of asking the field, and the
 * field had a bound the reasoning could not see. `autoNumber` now takes the
 * element's own `max` when it declares one, and falls back to this.
 */
export const AUTO_NUMBER_MAX = 9_999;

/** The floor: above the small values a hand-maintained list is full of. */
export const AUTO_NUMBER_MIN = 1_000;

export function autoNumber(runTag: string, max: number | null = null): string {
  const parsed = Number.parseInt(runTag, 16);
  if (!Number.isFinite(parsed)) return AUTO_NUMBER;

  const ceiling = max !== null && max > 0 ? max : AUTO_NUMBER_MAX;
  // A field too narrow to hold a value above the floor gets the widest it can
  // take. Uniqueness is then not guaranteed and nothing pretends otherwise —
  // but a value inside the bound is the only one that can be submitted at all.
  if (ceiling <= AUTO_NUMBER_MIN) return String(Math.max(1, Math.floor(ceiling)));

  const span = ceiling - AUTO_NUMBER_MIN + 1;
  return String(AUTO_NUMBER_MIN + (parsed % span));
}

/** One record this run created, as the ledger remembers it. */
export interface CreatedRecord {
  module: string;
  entity: string;
  /**
   * The AUTO code AS THE APPLICATION STORED IT — what to search for.
   *
   * Not always what was typed. Units of Measure stores `AUTO202612019564bb` for
   * a code typed as `AUTO-20261201-9564bb`; Payment Terms keeps the hyphens. A
   * ledger holding the typed value would send somebody looking for a string the
   * application does not have.
   */
  code: string;
  /** What was typed, recorded only when the application changed it. */
  typedCode?: string;
  /**
   * Written straight from the network record, before anything judged it.
   *
   * A provisional entry carries the TYPED code and `verifiedInGrid: false`,
   * because at that moment neither is known. It exists so that a record which
   * reached the application is in the ledger even if the test then throws —
   * which has now happened twice, for two different reasons.
   */
  provisional?: boolean;
  /** The AUTO name typed into the name field. */
  name: string;
  /** The id the application returned, when it returned one. `null` otherwise. */
  createdId: string | null;
  /** The create endpoint that was observed, path only. */
  endpoint: string | null;
  /** The status the create returned. */
  status: number | null;
  /** Whether the record was found in the grid afterwards by an exact search. */
  verifiedInGrid: boolean;
  at: string;
}
