import { StepStop } from './install-deps.ts';
import type { ReadText } from './install-latest.ts';
import type { SignedRelease } from './types.ts';

// SPEC 3.12, ADR-020: a disk image whose publisher states no SHA-256. Its address is found when the
// step runs, and it is held to its publisher's code signature instead. Anything not of the expected
// shape ends the item instead of guessing.

export interface SignedImage {
  url: string;
  version: string;
  /** What `codesign --verify -R=` must accept of the saved file. */
  requirement: string;
}

const UNKNOWN = '최신 설치 파일을 찾지 못했어요. 인터넷 연결을 확인하고 다시 시도해 보세요.';
const unknown = () => new StepStop('failed', 'LATEST_UNKNOWN', UNKNOWN);
const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * Apple's Developer ID chain, the publisher's team, and Apple's notarization. The two fields are
 * the Developer ID certificate authority and the Developer ID Application leaf.
 */
export const developerIdRequirement = (team: string) =>
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
  ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
  ` and certificate leaf[subject.OU] = "${team}" and notarized`;

const RELEASES: Record<
  SignedRelease,
  { lookup: string; address: (version: string) => string; team: string }
> = {
  // Apple silicon. Measured 2026-12-10 on 4.53.304: signed by this team and notarized.
  'slack-mac': {
    lookup: 'https://slack.com/api/desktop.latestRelease?arch=arm64&variant=dmg',
    address: (version) =>
      `https://downloads.slack-edge.com/desktop-releases/mac/arm64/${version}/Slack-${version}-macOS.dmg`,
    team: 'BQR82RBBHL',
  },
};

export async function findSigned(release: SignedRelease, read: ReadText): Promise<SignedImage> {
  const { lookup, address, team } = RELEASES[release];
  let answer: unknown;
  try {
    answer = JSON.parse((await read(lookup)).toString('utf8'));
  } catch (error) {
    if (error instanceof StepStop) throw error;
    throw unknown();
  }
  const { ok, version, download_url: url } = (answer ?? {}) as Record<string, unknown>;
  if (ok !== true || typeof version !== 'string' || !VERSION.test(version)) throw unknown();
  if (url !== address(version)) throw unknown();
  return { url, version, requirement: developerIdRequirement(team) };
}
