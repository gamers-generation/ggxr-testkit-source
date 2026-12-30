// SPDX-License-Identifier: GPL-3.0-only
// The download error type and the client interface, without any Node import: the Android app shares the release and
// update logic (releases.ts, update.ts) with its own client.

export type DistErrorKind = 'blocked' | 'http' | 'network' | 'timeout' | 'aborted' | 'invalid';

export class DistError extends Error {
  constructor(message: string, readonly kind: DistErrorKind, readonly status?: number) {
    super(message);
    this.name = 'DistError';
  }
}

/** What finding a release needs. */
export interface JsonClient { getJson(url: string, opts?: { signal?: AbortSignal }): Promise<unknown> }
