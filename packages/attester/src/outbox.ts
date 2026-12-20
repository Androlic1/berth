import { errorText } from '@berth/sdk';
import type { Notice } from './notifier.js';

/** A notice waiting to be delivered. */
export interface Queued {
  notice: Notice;
  attempts: number;
  /** Unix milliseconds before which it is not tried again. */
  notBefore: number;
}

/** Where notices go and how long they are tried. */
export interface Delivery {
  /** Where notices are posted. */
  url: string;
  /** Shared with the receiver, who uses it to check the signature. */
  secret: string;
  /** Deliveries after which a notice is dropped. Default 30, about a day. */
  maxAttempts?: number;
  /** Replaces `fetch` for posting notices, mainly for tests. */
  post?: typeof fetch;
}

async function hmac(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The `Berth-Signature` header for a body sent at `timestamp` (Unix seconds). */
export async function signNotice(secret: string, timestamp: number, body: string): Promise<string> {
  return `t=${timestamp},v1=${await hmac(secret, `${timestamp}.${body}`)}`;
}

/**
 * For the receiver: true when `header` is a signature of exactly `body`
 * made with `secret` no more than `toleranceSeconds` ago. Pass the raw
 * request body, before any JSON parsing.
 */
export async function verifyNotice(
  secret: string,
  header: string | null | undefined,
  body: string,
  toleranceSeconds = 300,
  now = Date.now(),
): Promise<boolean> {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (Math.abs(now / 1000 - timestamp) > toleranceSeconds) return false;
  const expected = await hmac(secret, `${timestamp}.${body}`);
  // Compare without stopping at the first difference.
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) difference |= expected.charCodeAt(i) ^ match[2]!.charCodeAt(i);
  return difference === 0;
}

/**
 * Posts every queued notice whose time has come, signed. A notice the
 * receiver does not answer with a 2xx status stays in the queue and is
 * tried again later, with growing pauses: 10 s, 20 s, 40 s and so on, at
 * most an hour. Returns what is left to try and what happened.
 *
 * `started` is the real time the round began, so that each post is signed
 * with the time it is made at, not with the time of the start of a long
 * round.
 */
export async function deliverQueue(
  queue: readonly Queued[],
  delivery: Delivery,
  now: number,
  started: number,
  log: (line: string) => void,
): Promise<{ left: Queued[]; delivered: number; failed: number; waiting: number; dropped: number }> {
  const maxAttempts = delivery.maxAttempts ?? 30;
  const result = { left: [] as Queued[], delivered: 0, failed: 0, waiting: 0, dropped: 0 };
  for (const item of queue) {
    if (item.notBefore > now) {
      result.left.push(item);
      result.waiting += 1;
      continue;
    }
    const problem = await deliver(delivery, item.notice, now + (Date.now() - started));
    if (problem === undefined) {
      result.delivered += 1;
      log(`delivered ${item.notice.type} ${item.notice.id}`);
      continue;
    }
    const attempts = item.attempts + 1;
    if (attempts >= maxAttempts) {
      result.dropped += 1;
      log(`DROPPED  ${item.notice.type} ${item.notice.id} after ${attempts} tries: ${problem}`);
      continue;
    }
    const pause = Math.min(10_000 * 2 ** (attempts - 1), 3_600_000);
    result.left.push({ notice: item.notice, attempts, notBefore: now + pause });
    result.failed += 1;
    log(
      `failed   ${item.notice.type} ${item.notice.id}: ${problem}, next try in ${Math.round(pause / 1000)} s`,
    );
  }
  return result;
}

/** Posts one notice. Returns what went wrong, or undefined on success. */
async function deliver(delivery: Delivery, notice: Notice, now: number): Promise<string | undefined> {
  const body = JSON.stringify(notice);
  try {
    const response = await (delivery.post ?? fetch)(delivery.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'berth-signature': await signNotice(delivery.secret, Math.floor(now / 1000), body),
        'berth-delivery': notice.id,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? undefined : `receiver answered ${response.status}`;
  } catch (error) {
    return errorText(error);
  }
}
