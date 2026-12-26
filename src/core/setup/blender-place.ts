import { win32 } from 'node:path';
import type { BlenderPlace } from './types.ts';
import { newestFirst } from './versions.ts';

// SPEC 3.3: fast control targets the settings folder of the installed Blender series.

interface Disk {
  listFolders: (path: string) => string[];
  exists: (path: string) => boolean;
}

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
    .sort((a, b) => newestFirst(a.series, b.series))[0];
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
