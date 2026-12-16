import { CLOSE_TRAY_COMMAND } from './rhinomcp-tray.ts';

// Edit only the targeted entry so every other byte stays intact (SPEC 3.8).
const WARNING_KEY = 'EnableFileLockingOpenWarning';
const WARNING_ON = `<entry key="${WARNING_KEY}">True</entry>`;

interface Range {
  /** Where `<child ...>` starts and ends. */
  openStart: number;
  openEnd: number;
  /** Where `</child>` starts and ends; equal to the open tag's for `<child ... />`. */
  closeStart: number;
  closeEnd: number;
  selfClosing: boolean;
}

const CHILD_TAGS = /<child\b([^>]*?)(\/?)>|<\/child\s*>/g;

/** Where a `<child>` that opens at `openStart` (its tag ending at `openEnd`) closes. */
function closeOf(xml: string, openStart: number, openEnd: number): Range | undefined {
  const tags = new RegExp(CHILD_TAGS.source, 'g');
  tags.lastIndex = openEnd;
  let depth = 1;
  for (let tag = tags.exec(xml); tag; tag = tags.exec(xml)) {
    if (tag[0].startsWith('</')) depth--;
    else if (!tag[2]) depth++;
    if (depth === 0)
      return {
        openStart,
        openEnd,
        closeStart: tag.index,
        closeEnd: tag.index + tag[0].length,
        selfClosing: false,
      };
  }
  return undefined;
}

/**
 * The `<child key="...">` directly inside the stretch from `from` to `to`, not one nested deeper.
 * The whole file counts as one stretch whose direct children are its outermost ones.
 */
function findChild(xml: string, key: string, from: number, to: number): Range | undefined {
  const tags = new RegExp(CHILD_TAGS.source, 'g');
  tags.lastIndex = from;
  let depth = 0;
  for (let tag = tags.exec(xml); tag && tag.index < to; tag = tags.exec(xml)) {
    if (tag[0].startsWith('</')) {
      depth--;
      continue;
    }
    const matches = new RegExp(`^\\s+key="${key}"`).test(tag[1]);
    if (matches && depth === 0) {
      const openStart = tag.index;
      const openEnd = openStart + tag[0].length;
      if (tag[2])
        return { openStart, openEnd, closeStart: openStart, closeEnd: openEnd, selfClosing: true };
      return closeOf(xml, openStart, openEnd);
    }
    if (!tag[2]) depth++;
  }
  return undefined;
}

/** `<settings>` → `<settings>` → `<child key="Options">`, as Rhino 8 writes it; or anywhere. */
function findOptions(xml: string) {
  const anywhere = /<child\s+key="Options"[^>]*?(\/?)>/.exec(xml);
  if (!anywhere) return undefined;
  const openEnd = anywhere.index + anywhere[0].length;
  if (anywhere[1])
    return {
      openStart: anywhere.index,
      openEnd,
      closeStart: anywhere.index,
      closeEnd: openEnd,
      selfClosing: true,
    };
  return closeOf(xml, anywhere.index, openEnd);
}

/** The entry `key` directly in `child`, with its text (undefined for `<entry ... />`). */
function findEntry(xml: string, child: Range, key: string) {
  if (child.selfClosing) return undefined;
  const entry = new RegExp(`<entry\\s+key="${key}"\\s*(?:/>|>([^<]*)</entry>)`, 'g');
  entry.lastIndex = child.openEnd;
  for (
    let found = entry.exec(xml);
    found && found.index < child.closeStart;
    found = entry.exec(xml)
  )
    // An entry inside a deeper child is not this child's.
    if (isDirect(xml, child, found.index))
      return { start: found.index, end: found.index + found[0].length, value: found[1] };
  return undefined;
}

/** Whether `index` sits directly in `child`, outside every child nested in it. */
function isDirect(xml: string, child: Range, index: number) {
  const tags = new RegExp(CHILD_TAGS.source, 'g');
  tags.lastIndex = child.openEnd;
  let depth = 0;
  for (let tag = tags.exec(xml); tag && tag.index < index; tag = tags.exec(xml)) {
    if (tag[0].startsWith('</')) depth--;
    else if (!tag[2]) depth++;
  }
  return depth === 0;
}

type Edit = { xml: string; changed: boolean; problem?: undefined } | { problem: 'no-options' };

/** Part 1: on unless Options → FileSettings holds the entry with another value than True. */
export function readOnlyWarningOn(xml: string) {
  const options = findOptions(xml);
  if (!options || options.selfClosing) return true;
  const fileSettings = findChild(xml, 'FileSettings', options.openEnd, options.closeStart);
  if (!fileSettings) return true;
  const entry = findEntry(xml, fileSettings, WARNING_KEY);
  return !entry || entry.value?.trim().toLowerCase() === 'true';
}

/**
 * Part 1, on the text of the settings file. Only an entry that turns the warning off changes; a
 * missing one is Rhino's default, on. `problem`: the file does not look as measured, so it is left
 * alone.
 */
export function setReadOnlyWarning(xml: string): Edit {
  const options = findOptions(xml);
  if (!options || options.selfClosing) return { problem: 'no-options' };
  if (readOnlyWarningOn(xml)) return { xml, changed: false };
  const fileSettings = findChild(xml, 'FileSettings', options.openEnd, options.closeStart)!;
  const entry = findEntry(xml, fileSettings, WARNING_KEY)!;
  return { xml: xml.slice(0, entry.start) + WARNING_ON + xml.slice(entry.end), changed: true };
}

// Cleanup for versions before X.Y.Z, shipped in vA.B.C on YYYY-MM-DD; remove after YYYY-MM-DD (PLAN 4, #318: fill at release).
// Rhino may save the apostrophes as entities. Match either spelling without decoding user text.
const tray = CLOSE_TRAY_COMMAND.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(
  "'",
  "(?:'|&apos;)",
);
// Preserve quoted arguments, including literal mentions of a retired command.
const quoted = /((?:"|&quot;).*?(?:"|&quot;|$))/;
const legacyCommand = new RegExp(
  quoted.source + '|(?: |(?<!\\S))(?:_mcpstart|' + tray + ')(?!\\S)',
  'gs',
);

/** Undo the two startup commands appended by earlier releases, only in Options → General. */
export function removeLegacyStartup(xml: string): string {
  const options = findOptions(xml);
  if (!options || options.selfClosing) return xml;
  const general = findChild(xml, 'General', options.openEnd, options.closeStart);
  const entry = general && findEntry(xml, general, 'StartupCommands');
  if (!entry?.value) return xml;
  const value = entry.value.replace(legacyCommand, '$1');
  if (value === entry.value) return xml;
  const start = xml.indexOf('>', entry.start) + 1;
  return xml.slice(0, start) + value + xml.slice(start + entry.value.length);
}
