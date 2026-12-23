export type { CloudAuthKind, CloudAuthContext } from './types';
import type { CloudAuthContext, CloudAuthKind } from './types';

/**
 * Normalise persisted or form JSON into a {@link CloudAuthContext}.
 * Unknown values default to `none` (password / standard auth).
 */
export function parseCloudAuth(raw: unknown): CloudAuthContext {
  if (raw && typeof raw === 'object' && 'kind' in raw) {
    const k = (raw as { kind?: string }).kind;
    if (k === 'aws-iam' || k === 'azure-ad' || k === 'gcp-iam') {
      const { profile, region } = raw as { profile?: unknown; region?: unknown };
      const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
      const extra = k === 'aws-iam' ? { profile: text(profile), region: text(region) } : {};
      return {
        kind: k as CloudAuthKind,
        ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined)),
      };
    }
  }
  return { kind: 'none' };
}
