import { readFileSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '@aitp/shared';
import type { RecordedRequest } from './network';

/**
 * DEFECTS THIS SUITE KNOWS ABOUT, and the third option between two bad ones.
 *
 * Declaring Ecom's API origins made the guards judge 1,046 requests they had
 * never looked at, and one fault came with them: every admin page calls the
 * storefront cart endpoint, which an admin account may not read, so it answers
 * 403 — 51 of 66 tests on 27 modules.
 *
 * Two obvious responses are both wrong:
 *
 *  - **Fail on it.** A suite that is red on every run stops being read, and the
 *    two genuine module crashes it found would be lost inside 51 identical rows.
 *  - **Allowlist it.** The 4xx allowlist is for statuses that are not faults at
 *    all. This one IS a fault; it is simply not the page under test's fault, and
 *    an entry there would make it vanish from every report forever.
 *
 * So an entry here has an **id, a title, a reason, a date and an owner**, does
 * not fail a test, and is REPORTED by every run that meets it. The difference
 * from an allowlist is not the mechanism — it is that nothing goes quiet.
 */
export interface KnownFinding {
  id: string;
  title: string;
  match: { method: string; path: string; status: number };
  why: string;
  recordedOn: string;
  owner: string;
}

interface KnownFindingsFile {
  schemaVersion: number;
  findings: KnownFinding[];
}

const EXPECTED_SCHEMA_VERSION = 1;

/**
 * Reads and VALIDATES the file. Every field is required.
 *
 * Typed rather than cast (§AD): the loader must be made to supply everything the
 * matcher and the report read, because the field a cast lets you forget is the
 * one no test will ever mention. A malformed entry throws and names its index —
 * dropping it would be fail-open in a file whose whole job is to stop failures.
 */
export function parseKnownFindings(raw: string, where: string): KnownFinding[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${where}: not valid JSON — ${(error as Error).message}`);
  }
  const file = parsed as Partial<KnownFindingsFile>;
  if (file.schemaVersion !== EXPECTED_SCHEMA_VERSION) {
    throw new Error(
      `${where}: schemaVersion is ${JSON.stringify(file.schemaVersion)}, expected ` +
        `${EXPECTED_SCHEMA_VERSION}. The shape this loader reads has changed; fix the file ` +
        'rather than the number.',
    );
  }
  if (!Array.isArray(file.findings)) {
    throw new Error(`${where}: "findings" must be an array (use [] for none).`);
  }

  const seen = new Set<string>();
  return (file.findings as unknown[]).map((raw, index) => {
    const at = `${where}: findings[${index}]`;
    const entry = (raw ?? {}) as Partial<KnownFinding>;
    const text = (field: keyof KnownFinding): string => {
      const value = (entry as unknown as Record<string, unknown>)[field];
      if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${at}: "${String(field)}" must be a non-empty string.`);
      }
      return value;
    };
    const id = text('id');
    // A DUPLICATE ID IS REFUSED. Two entries sharing one id makes a report say
    // "ECOM-F001 ×51" about two different faults, and the count would be the only
    // clue — which is the two-concepts-one-identifier shape this repo has paid for.
    if (seen.has(id)) throw new Error(`${at}: the id "${id}" is used more than once.`);
    seen.add(id);

    const match = entry.match as Partial<KnownFinding['match']> | undefined;
    if (
      !match ||
      typeof match.method !== 'string' ||
      typeof match.path !== 'string' ||
      typeof match.status !== 'number' ||
      !Number.isInteger(match.status)
    ) {
      throw new Error(
        `${at}: "match" needs a method, an exact path and an integer status. All three, ` +
          'because an entry missing one would silently match more than its author meant.',
      );
    }
    if (match.path.includes('?')) {
      throw new Error(
        `${at}: "match.path" must not contain a query string — the recorder drops the query ` +
          'before anything is stored, so a path with one can never match.',
      );
    }
    return {
      id,
      title: text('title'),
      match: { method: match.method.toUpperCase(), path: match.path, status: match.status },
      why: text('why'),
      recordedOn: text('recordedOn'),
      owner: text('owner'),
    };
  });
}

export function knownFindingsPath(application: string): string {
  return path.join(findRepoRoot(), 'config', 'apps', application, 'known-findings.json');
}

/**
 * The declared findings, or NONE — and the two are told apart.
 *
 * A missing file means an application has declared nothing, which is the honest
 * default. A file that EXISTS and cannot be read is a different state and throws:
 * returning `[]` for it would turn a broken configuration into a run that fails
 * on faults somebody had already signed off, and the cause would be invisible.
 */
export function loadKnownFindings(application: string): KnownFinding[] {
  const file = knownFindingsPath(application);
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`${file}: could not be read — ${(error as Error).message}`);
  }
  return parseKnownFindings(raw, file);
}

/**
 * The finding this request is already known to be, if any.
 *
 * Exact on all three fields. A `path` compared loosely would eventually match an
 * endpoint nobody meant, and the cost of that mistake is a real fault going
 * unreported — the one failure this whole file exists to avoid.
 */
export function matchKnownFinding(
  request: Pick<RecordedRequest, 'method' | 'path' | 'status'>,
  findings: ReadonlyArray<KnownFinding>,
): KnownFinding | null {
  return (
    findings.find(
      (finding) =>
        finding.match.method === request.method.toUpperCase() &&
        finding.match.path === request.path &&
        finding.match.status === request.status,
    ) ?? null
  );
}
