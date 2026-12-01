import { readFileSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '@aitp/shared';
import type { RecordedRequest } from './network';

/**
 * WHERE A WRITE RUN IS ALLOWED TO SEND A NON-GET, and nowhere else.
 *
 * The read-only guard asks "was this a non-GET to the application?" and fails if
 * so. A write run cannot use that rule — it is about to send exactly one — so it
 * needs a narrower one: the ONE endpoint this module's create is known to call.
 *
 * The narrowing matters more than it looks. Without it, "this run may write"
 * means "this run may send any non-GET anywhere on the application", and the
 * difference between creating one Brand and issuing a DELETE against Purchase
 * Orders is a locator mistake.
 */
export interface WriteEndpointPolicy {
  schemaVersion: number;
  alwaysAllowed: Array<{ path: string; why: string }>;
  modules: Record<string, { path: string; method: string; observedOn: string }>;
}

export type WriteVerdict =
  /**
   * THIS IS THE MODULE'S CREATE — the request the test came to make.
   *
   * Separated from `allowed` on 2026-12-01, after pinning the endpoints broke
   * the counting. The write spec identified its create as "any non-GET the
   * policy did NOT simply allow", which worked while the modules were
   * unpinned and returned `observed`. The moment they were pinned the same
   * request came back `allowed`, the count went to zero, and three tests threw
   * "expected exactly ONE create request, saw 0" — having each created a
   * record. Two of them went unlogged for it.
   *
   * A verdict that means "permitted" and a verdict that means "this is the
   * thing you are counting" are two different questions, and one value cannot
   * answer both.
   */
  | { kind: 'create'; pinned: boolean; pin: { path: string; method: string } }
  /** Permitted and NOT the create: a read, a third party, the sign-in. */
  | { kind: 'allowed'; why: string }
  /** Not permitted. The test fails. */
  | { kind: 'refused'; why: string };

export function writeEndpointsPath(application = 'ecom'): string {
  return path.join(findRepoRoot(), 'config', 'apps', application, 'write-endpoints.json');
}

/**
 * Reads the policy, or REFUSES.
 *
 * A missing or malformed file is an error and never an empty policy: an empty
 * one reads as "nothing is pinned", which is the most permissive state this
 * mechanism has. The one file whose absence must not relax a rule is this one.
 */
export function loadWriteEndpoints(application = 'ecom'): WriteEndpointPolicy {
  const file = writeEndpointsPath(application);
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(
      `${file}: could not be read — ${(error as Error).message}. A write run will not start ` +
        'without it: an absent policy would mean nothing is pinned, which is the most ' +
        'permissive state this mechanism has.',
    );
  }
  const parsed = JSON.parse(raw) as Partial<WriteEndpointPolicy>;
  if (parsed.schemaVersion !== 1) {
    throw new Error(
      `${file}: schemaVersion must be 1, found ${JSON.stringify(parsed.schemaVersion)}`,
    );
  }
  if (
    !Array.isArray(parsed.alwaysAllowed) ||
    typeof parsed.modules !== 'object' ||
    !parsed.modules
  ) {
    throw new Error(`${file}: needs an "alwaysAllowed" array and a "modules" object`);
  }
  return parsed as WriteEndpointPolicy;
}

/**
 * The CREATE verb. Anything else is refused outright, pinned or not.
 *
 * A create is a POST in this application and in every REST-shaped one. PUT,
 * PATCH and DELETE modify or destroy something that already exists — somebody
 * else's record — and no amount of pinning should make one of those acceptable,
 * so the method check sits above the endpoint check rather than inside it.
 */
const CREATE_METHOD = 'POST';

export function judgeWriteRequest(
  request: Pick<RecordedRequest, 'method' | 'path' | 'origin'>,
  entity: string,
  policy: WriteEndpointPolicy,
): WriteVerdict {
  const method = request.method.toUpperCase();

  // A read is never a write, whatever the path.
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { kind: 'allowed', why: 'a read' };
  }

  // Third-party is somebody else's service and not this run's business — the
  // read-only guard already declines to fail on it, and so does this.
  if (request.origin === 'third-party') {
    return { kind: 'allowed', why: "another origin's service, not this application" };
  }

  const always = policy.alwaysAllowed.find((rule) => rule.path === request.path);
  if (always) return { kind: 'allowed', why: always.why };

  if (method !== CREATE_METHOD) {
    return {
      kind: 'refused',
      why:
        `${method} ${request.path} — this batch creates records and nothing else. ${method} ` +
        "modifies or destroys something that already exists, which is somebody else's data, " +
        'and no entry in the endpoint policy makes that acceptable.',
    };
  }

  const pinned = policy.modules[entity];
  if (!pinned) {
    return { kind: 'create', pinned: false, pin: { path: request.path, method } };
  }
  if (pinned.path !== request.path || pinned.method.toUpperCase() !== method) {
    return {
      kind: 'refused',
      why:
        `${method} ${request.path} is not what "${entity}" creates. The pinned endpoint is ` +
        `${pinned.method} ${pinned.path}, observed on ${pinned.observedOn}. A write that went ` +
        'somewhere else is either the wrong module or the wrong action, and both are the ' +
        'reason this is pinned rather than merely allowed.',
    };
  }
  return { kind: 'create', pinned: true, pin: { path: request.path, method } };
}
