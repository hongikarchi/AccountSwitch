import { DEVICE_URL, parseService, stateText as serviceStateText } from './service-logic.ts';
import type { ServiceStatus } from './service-logic.ts';

// GitHub 연결 (SPEC 8.6, DESIGN 5.8), the parts without React: the shared connection of
// service-logic.ts with GitHub's own words.

export { DEVICE_URL, action, remaining, running } from './service-logic.ts';
export type GitHubStatus = ServiceStatus;

export const parseGitHub = parseService;

/** The text at the right of the row. */
export const stateText = (value: GitHubStatus) => serviceStateText(value, 'gh 없음');
