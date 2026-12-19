import { expect } from 'chai';
import {
  DAY_MS,
  isNewerVersion,
  isPrerelease,
  parseLatestRelease,
  parseVersion,
  shouldCheck,
} from '../../services/releaseCheck';

describe('releaseCheck', () => {
  describe('parseVersion', () => {
    it('parses plain, v-prefixed, and pre-release versions', () => {
      expect(parseVersion('2.8.0')).to.deep.equal({ major: 2, minor: 8, patch: 0, prerelease: [] });
      expect(parseVersion('v2.8.0')).to.deep.equal({ major: 2, minor: 8, patch: 0, prerelease: [] });
      expect(parseVersion('2.8.0-nightly.3')).to.deep.equal({
        major: 2,
        minor: 8,
        patch: 0,
        prerelease: ['nightly', '3'],
      });
      expect(parseVersion('v1.2.3+build.9')).to.deep.equal({ major: 1, minor: 2, patch: 3, prerelease: [] });
    });

    it('rejects garbage', () => {
      for (const value of ['', 'garbage', '1.2', '1.2.3.4', 'v', '1.2.x', '1.2.3-', ' 1.2.3', null as any, undefined as any]) {
        expect(parseVersion(value), String(value)).to.equal(null);
      }
    });
  });

  describe('isNewerVersion', () => {
    it('compares numeric semver precedence', () => {
      expect(isNewerVersion('2.8.0', '2.9.0')).to.equal(true);
      expect(isNewerVersion('2.8.0', '2.10.0')).to.equal(true);
      expect(isNewerVersion('2.9.0', '2.9.0')).to.equal(false);
      expect(isNewerVersion('2.9.0', '2.8.0')).to.equal(false);
      expect(isNewerVersion('v2.8.0', '2.8.1')).to.equal(true);
    });

    it('orders pre-releases below their release and compares pre-release identifiers', () => {
      expect(isNewerVersion('2.8.0-nightly.3', '2.8.0')).to.equal(true);
      expect(isNewerVersion('2.8.0', '2.8.0-nightly.3')).to.equal(false);
      expect(isNewerVersion('2.8.0-nightly.2', '2.8.0-nightly.3')).to.equal(true);
      expect(isNewerVersion('2.8.0-nightly.3', '2.8.0-nightly.10')).to.equal(true);
      expect(isNewerVersion('2.8.0-alpha', '2.8.0-beta')).to.equal(true);
      expect(isNewerVersion('2.8.0-alpha.1', '2.8.0-alpha')).to.equal(false);
    });

    it('returns false for garbage input', () => {
      expect(isNewerVersion('nope', '2.9.0')).to.equal(false);
      expect(isNewerVersion('2.8.0', 'nope')).to.equal(false);
    });
  });

  describe('isPrerelease', () => {
    it('detects pre-release tags and ignores garbage', () => {
      expect(isPrerelease('2.8.0-nightly.3')).to.equal(true);
      expect(isPrerelease('v2.8.0')).to.equal(false);
      expect(isPrerelease('2.8.0')).to.equal(false);
      expect(isPrerelease('garbage')).to.equal(false);
    });
  });

  describe('shouldCheck', () => {
    it('checks when never checked and after the interval', () => {
      const now = 2 * DAY_MS;
      expect(shouldCheck(now, undefined, DAY_MS)).to.equal(true);
      expect(shouldCheck(now, now - DAY_MS, DAY_MS)).to.equal(true);
      expect(shouldCheck(now, now - DAY_MS + 1, DAY_MS)).to.equal(false);
      expect(shouldCheck(now, now - DAY_MS - 1, DAY_MS)).to.equal(true);
      expect(shouldCheck(now, now + 1000, DAY_MS)).to.equal(false);
      expect(shouldCheck(now, Number.NaN, DAY_MS)).to.equal(true);
    });
  });

  describe('parseLatestRelease', () => {
    const goodUrl = 'https://github.com/NexQL-OSS/core/releases/tag/v2.9.0';

    it('accepts a valid release payload', () => {
      expect(
        parseLatestRelease({
          tag_name: 'v2.9.0',
          html_url: goodUrl,
          draft: false,
          prerelease: false,
        }),
      ).to.deep.equal({ version: '2.9.0', url: goodUrl });
    });

    it('rejects wrong hosts, bad tags, and draft/prerelease flags', () => {
      expect(parseLatestRelease({ tag_name: 'v2.9.0', html_url: 'https://example.com/NexQL-OSS/core' })).to.equal(null);
      expect(parseLatestRelease({ tag_name: 'v2.9.0', html_url: 'http://github.com/NexQL-OSS/core' })).to.equal(null);
      expect(parseLatestRelease({ tag_name: 'v2.9.0', html_url: 'https://github.com/someone/core' })).to.equal(null);
      expect(parseLatestRelease({ tag_name: 'garbage', html_url: goodUrl })).to.equal(null);
      expect(parseLatestRelease({ tag_name: 'v2.9.0', html_url: goodUrl, draft: true })).to.equal(null);
      expect(parseLatestRelease({ tag_name: 'v2.9.0', html_url: goodUrl, prerelease: true })).to.equal(null);
      expect(parseLatestRelease({ html_url: goodUrl })).to.equal(null);
      expect(parseLatestRelease({ tag_name: 'v2.9.0' })).to.equal(null);
      expect(parseLatestRelease(null)).to.equal(null);
      expect(parseLatestRelease('string')).to.equal(null);
      expect(parseLatestRelease([])).to.equal(null);
    });
  });
});
