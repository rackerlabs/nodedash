/*
Copyright 2026 Rackspace Technology.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

import type { ApiErrorCode } from '@nodedash/shared';

/** Error shape the SPA understands; see ApiErrorSchema in @nodedash/shared. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly detail: string | null;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    detail?: string | null,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.detail = detail ?? null;
  }
}

export const unauthenticated = () =>
  new HttpError(401, 'unauthenticated', 'Your session has expired. Sign in again.');

export const noScope = () =>
  new HttpError(409, 'no_scope', 'Select a domain and project before requesting node data.');

export const badRequest = (message: string) => new HttpError(400, 'bad_request', message);

export const rateLimited = () =>
  new HttpError(429, 'rate_limited', 'Too many requests. Wait a moment and try again.');

export const unsupported = (message: string) => new HttpError(406, 'unsupported', message);

/** Maps an upstream OpenStack status onto our own error vocabulary. */
export function fromUpstream(status: number, message: string, detail?: string | null): HttpError {
  if (status === 401) return unauthenticated();
  if (status === 403) return new HttpError(403, 'forbidden', message, detail);
  if (status === 404) return new HttpError(404, 'not_found', message, detail);
  if (status === 406) return new HttpError(406, 'unsupported', message, detail);
  if (status === 409) return new HttpError(409, 'conflict', message, detail);
  if (status === 400) return new HttpError(400, 'bad_request', message, detail);
  return new HttpError(502, 'upstream_error', message, detail);
}

/** undici's codes for a connection, header or body wait that ran out. */
const TIMEOUT_CODES = new Set(['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/**
 * For a request that got no HTTP answer: refused, DNS, TLS, reset or timed out. fetch and undici throw
 * then instead of returning a status, which would otherwise reach the user as an unexplained 500. fetch
 * wraps the reason in `cause`; its code (ECONNREFUSED, ENOTFOUND, a TLS code) is safe to show and is
 * what an operator needs. The original error stays as the cause, for the log.
 */
export function unreachable(service: string, error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  const reason = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const code = (reason as { code?: unknown } | null)?.code;
  const detail = typeof code === 'string' ? code : null;
  return TIMEOUT_CODES.has(detail ?? '')
    ? new HttpError(504, 'upstream_error', `${service} did not respond in time.`, detail, { cause: error })
    : new HttpError(502, 'upstream_error', `Could not reach ${service}.`, detail, { cause: error });
}
