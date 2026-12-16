import type { SignedRelease } from './types.ts';

/**
 * Apple's Developer ID chain, the publisher's team, and Apple's notarization. The two fields are
 * the Developer ID certificate authority and the Developer ID Application leaf.
 */
export const developerIdRequirement = (team: string) =>
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
  ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
  ` and certificate leaf[subject.OU] = "${team}" and notarized`;

const RELEASES: Record<SignedRelease, { url: string; team: string }> = {
  // Apple silicon. Measured 2026-12-14 on 0.6.5.32: signed by this team and notarized.
  'ego-mac': {
    url: 'https://cdn.ego.app/setup/macos/arm64/egolite.dmg',
    team: 'JGQLC6YQYJ',
  },
};

export function findSigned(release: SignedRelease) {
  const { url, team } = RELEASES[release];
  return { url, requirement: developerIdRequirement(team) };
}
