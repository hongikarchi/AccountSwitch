import { installFacts } from '../setup-manifest.ts';
import type { SignedRelease } from './types.ts';

const RELEASES: Record<SignedRelease, { url: string; requirement: string }> = installFacts.signed;

export const findSigned = (release: SignedRelease) => RELEASES[release];
