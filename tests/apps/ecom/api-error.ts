/**
 * WHAT THE SERVER SAID, when a write was refused — and nothing else from it.
 *
 * Categories answered `400` to a create with every required field filled, and
 * the run could report only the number. "The create returned 400" sends nobody
 * anywhere; `"Department is required"` or `"Code already exists"` is the whole
 * answer, and the server was saying one of them the entire time.
 *
 * ## Only the message, and that is a hard boundary
 *
 * A 400 body on a create is mostly the record that was rejected — every field
 * the form submitted, echoed back. That is exactly what must not travel into a
 * report or an email, so this reads an ALLOWLIST of message-shaped keys and
 * ignores the rest of the object entirely. A key nobody listed is not included
 * on the chance that it might be a message: that is the fail-open direction,
 * and the thing it would leak is a customer's data (§AC).
 */

/**
 * Keys whose value is a human-readable complaint, in the shapes servers use.
 *
 * An ALLOWLIST. Names only, compared case-insensitively, and nothing nested
 * under a key not on this list is ever read.
 */
export const MESSAGE_KEYS = [
  'message',
  'messages',
  'title',
  'detail',
  'details',
  'error',
  'errors',
  'errorMessage',
  'description',
  'reason',
] as const;

/** How much of any one message is kept. A stack trace is not a message. */
export const MAX_MESSAGE_LENGTH = 300;

/** How many messages are kept, so a field-by-field error list cannot flood. */
export const MAX_MESSAGES = 10;

const isMessageKey = (key: string): boolean =>
  (MESSAGE_KEYS as readonly string[]).some((known) => known.toLowerCase() === key.toLowerCase());

/**
 * Pulls the human-readable complaints out of an error body.
 *
 * Walks only INTO values reached through an allowed key, so an object whose
 * `data` holds the rejected record is never descended into. A string found
 * under an allowed key is a message; an array or object under one is walked
 * for strings, because `errors: { Code: ["is required"] }` is the common shape
 * and the field names in it are schema rather than data.
 */
export function extractApiErrorMessages(body: unknown): string[] {
  const out: string[] = [];

  const collectStrings = (node: unknown, depth: number): void => {
    if (out.length >= MAX_MESSAGES || depth > 4) return;
    if (typeof node === 'string') {
      const text = node.trim();
      if (text !== '') out.push(text.slice(0, MAX_MESSAGE_LENGTH));
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) collectStrings(item, depth + 1);
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        // A nested object under an allowed key keeps its KEY names — `Code`,
        // `Name` — because those are the form's schema and are already in the
        // committed form spec. Their values are the complaint, not the record.
        if (typeof value === 'string') {
          const text = value.trim();
          if (text !== '') out.push(`${key}: ${text}`.slice(0, MAX_MESSAGE_LENGTH));
        } else {
          collectStrings(value, depth + 1);
        }
      }
    }
  };

  if (!body || typeof body !== 'object') {
    // A bare string body IS the message — some servers answer with one.
    if (typeof body === 'string' && body.trim() !== '') {
      return [body.trim().slice(0, MAX_MESSAGE_LENGTH)];
    }
    return [];
  }

  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (!isMessageKey(key)) continue;
    collectStrings(value, 0);
  }

  return [...new Set(out)].slice(0, MAX_MESSAGES);
}

/** `400 — Department is required | Code: must be unique` */
export function describeApiError(status: number, messages: ReadonlyArray<string>): string {
  return messages.length === 0
    ? `${status} — the server sent no message field this reader recognises`
    : `${status} — ${messages.join(' | ')}`;
}
