/**
 * Pure release-check helpers. No `vscode` import: usable from tests and anywhere.
 */

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface LatestRelease {
  version: string;
  url: string;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

const VERSION_PATTERN =
  /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const RELEASE_URL_PREFIX = 'https://github.com/NexQL-OSS/';

/** Parse a semver-ish version string (`v2.8.0`, `2.8.0`, `2.8.0-nightly.3`). */
export function parseVersion(input: string): ParsedVersion | null {
  if (typeof input !== 'string') {
    return null;
  }
  const match = VERSION_PATTERN.exec(input);
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) {
    return 0;
  }
  if (a.length === 0) {
    return 1;
  }
  if (b.length === 0) {
    return -1;
  }
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const left = a[i];
    const right = b[i];
    if (left === undefined) {
      return -1;
    }
    if (right === undefined) {
      return 1;
    }
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const diff = Number(left) - Number(right);
      if (diff !== 0) {
        return diff < 0 ? -1 : 1;
      }
    } else if (leftNumeric) {
      return -1;
    } else if (rightNumeric) {
      return 1;
    } else if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

/** True when `candidate` has higher semver precedence than `current`. */
export function isNewerVersion(current: string, candidate: string): boolean {
  const currentParsed = parseVersion(current);
  const candidateParsed = parseVersion(candidate);
  if (!currentParsed || !candidateParsed) {
    return false;
  }
  const coreCurrent = [currentParsed.major, currentParsed.minor, currentParsed.patch];
  const coreCandidate = [candidateParsed.major, candidateParsed.minor, candidateParsed.patch];
  for (let i = 0; i < 3; i++) {
    if (coreCandidate[i] !== coreCurrent[i]) {
      return coreCandidate[i] > coreCurrent[i];
    }
  }
  return comparePrerelease(candidateParsed.prerelease, currentParsed.prerelease) > 0;
}

/** True when the version carries a pre-release tag. Garbage returns false. */
export function isPrerelease(version: string): boolean {
  const parsed = parseVersion(version);
  return parsed !== null && parsed.prerelease.length > 0;
}

/** True when a periodic check is due, given the last check timestamp. */
export function shouldCheck(nowMs: number, lastCheckMs: number | undefined, intervalMs: number): boolean {
  if (lastCheckMs === undefined || !Number.isFinite(lastCheckMs)) {
    return true;
  }
  if (!Number.isFinite(nowMs) || !Number.isFinite(intervalMs) || intervalMs < 0) {
    return false;
  }
  return nowMs - lastCheckMs >= intervalMs;
}

/** Validate a GitHub "latest release" JSON payload. */
export function parseLatestRelease(json: unknown): LatestRelease | null {
  if (!json || typeof json !== 'object') {
    return null;
  }
  if ('draft' in json && json.draft === true) {
    return null;
  }
  if ('prerelease' in json && json.prerelease === true) {
    return null;
  }
  const tagName = 'tag_name' in json ? json.tag_name : undefined;
  const url = 'html_url' in json ? json.html_url : undefined;
  if (typeof tagName !== 'string' || typeof url !== 'string') {
    return null;
  }
  if (!url.startsWith(RELEASE_URL_PREFIX)) {
    return null;
  }
  const parsed = parseVersion(tagName);
  if (!parsed) {
    return null;
  }
  return {
    version: tagName.replace(/^[vV]/, ''),
    url,
  };
}
