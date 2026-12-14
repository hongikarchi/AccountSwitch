import { win32 } from 'node:path';
import type { BlenderPlace } from './types.ts';

// SPEC 3.3: the Blender on the PC stays, so its add-on and start script go into that version's own
// folders. Paths in the manifest name them with `{series}`, such as `5.2`, filled in here.

interface Disk {
  listFolders: (path: string) => string[];
  exists: (path: string) => boolean;
}

const numbers = (text: string) => text.split('.').map(Number);
const compare = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};

/** The newest Blender in its known folder; undefined when there is none. */
export function findBlender(place: BlenderPlace, disk: Disk, path: (template: string) => string) {
  const root = path(place.root);
  const pattern = new RegExp(place.folderPattern);
  return disk
    .listFolders(root)
    .flatMap((folder) => {
      const series = pattern.exec(folder)?.[1];
      const program = win32.join(root, folder, place.program);
      return series && disk.exists(program) ? [{ series, program }] : [];
    })
    .sort((a, b) => compare(numbers(b.series), numbers(a.series)))[0];
}

/** Fills `{series}` in a path of the manifest with the series on the PC. */
export function blenderPaths(
  place: BlenderPlace,
  disk: Disk,
  path: (template: string) => string,
): (template: string) => string {
  const series = findBlender(place, disk, path)?.series ?? place.fallbackSeries;
  return (template) => path(template.replaceAll('{series}', series));
}

/** Whether a version such as `4.5` comes before another one. */
export const isOlderVersion = (version: string, than: string) =>
  compare(numbers(version), numbers(than)) < 0;

/**
 * Whether an add-on file is an earlier release than ours, by the version and the protocol number it
 * states. Ours or a newer one (its own update button fetches those), also with changes, is left alone.
 */
export function isOlderAddon(text: string, pinned: { version: string; protocol: number }) {
  const version = /"version":\s*\((\d+(?:\s*,\s*\d+)*)\s*,?\s*\)/.exec(text)?.[1];
  if (!version) return false;
  const protocol = Number(/^ADDON_PROTOCOL_VERSION\s*=\s*(\d+)/m.exec(text)?.[1] ?? 0);
  const found = version.split(',').map(Number);
  return (compare(found, numbers(pinned.version)) || protocol - pinned.protocol) < 0;
}
