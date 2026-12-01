/** Types for `site-url.js`, which is plain JS so the edge and the tests share it. */

export declare const DEFAULT_PUBLIC_ORIGIN: string;

export declare function isLocalOrPreviewHost(hostname: string): boolean;

export declare function normaliseOrigin(value: string | null | undefined): string;

export declare function resolvePublicOrigin(input?: {
  configured?: string;
  requestUrl?: string;
}): string;
