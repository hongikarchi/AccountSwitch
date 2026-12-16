// Cleanup for versions before #318. Record the release tag and six-month cutoff at release (PLAN 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { removeLegacyStartup } from '../src/core/setup/rhino-xml.ts';
import { CLOSE_TRAY_COMMAND } from '../src/core/setup/rhinomcp-tray.ts';

const xml = (commands) =>
  '<child key="Options">\r\n  <child key="General">' +
  `<entry key="StartupCommands" >${commands}</entry></child>\r\n</child>`;

test('cleanup removes only the old Rhino startup steps and can run again', () => {
  for (const tray of [CLOSE_TRAY_COMMAND, CLOSE_TRAY_COMMAND.replaceAll("'", '&apos;')]) {
    const before = xml(`_Grid &amp; _mcpstart _Show ${tray} _Help`);
    const after = xml('_Grid &amp; _Show _Help');
    assert.equal(removeLegacyStartup(before), after);
    assert.equal(removeLegacyStartup(after), after);
    assert.equal(removeLegacyStartup(xml(`_mcpstart ${tray}`)), xml(''));
  }
});

test('cleanup leaves other commands, nested entries and missing settings alone', () => {
  for (const original of [
    '',
    '<child key="Options" />',
    xml('_mcpstart').replace('General', 'Other'),
    xml('_Text "keep _mcpstart here" _Text &quot;keep _mcpstart here&quot;'),
    xml('_mcpstart')
      .replace('<entry', '<child key="Nested"><entry')
      .replace('</entry>', '</entry></child>'),
    xml(`_mcpstartX McpStart ${CLOSE_TRAY_COMMAND.slice(0, -1)}`),
  ]) {
    assert.equal(removeLegacyStartup(original), original);
  }
});
