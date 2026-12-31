import { catalogFile, values } from '../setup-manifest.ts';
import type {
  BlenderPlace,
  ControlHost,
  MacVariant,
  SetupCatalog,
  SetupGroup,
  SetupItem,
} from './types.ts';

// The setup catalog (SPEC 3.3) of each system. What is in it, and the pinned versions, is in
// `setup-manifest/`.

export const PINS: { control: Record<ControlHost, string>; [name: string]: unknown } = values.pins;
export const RHINOMCP_LAUNCHER: string = values.rhinomcpLauncher;
export const RHINO_SETTINGS: string = values.rhinoSettings;
export const BLENDER_PLACE: BlenderPlace = values.blenderPlace;

const written: (SetupItem & { mac?: MacVariant })[] = catalogFile.items;
const groups: SetupGroup[] = catalogFile.groups;
const items = written.map(({ mac: _, ...item }): SetupItem => item);

/** Every item as Windows has it; `catalogFor` gives another platform's. */
export const catalog: SetupCatalog = { groups, items };

// Only a Mac variant's own update steps apply here (SPEC 3.13).
const macItems = written.flatMap(({ mac, update: _, ...shared }): SetupItem[] => {
  if (mac) return [{ ...shared, ...mac, platforms: ['win32', 'darwin'] }];
  return shared.platforms?.includes('darwin') ? [shared] : [];
});

/** The items of one platform, and the groups that hold them; Windows when an item names none. */
export function catalogFor(platform: string): SetupCatalog {
  const own =
    platform === 'darwin'
      ? macItems
      : items.filter((item) => (item.platforms ?? ['win32']).some((p) => p === platform));
  return {
    groups: groups.filter((group) => own.some((item) => item.group === group.id)),
    items: own,
  };
}
