// SPEC 3.3 `blender-mcp-start`: the file Blender runs at every start. It turns off the add-on's look
// for a newer version on GitHub, whose button would install one nobody here tried, and starts the
// connection of an add-on from before 2.x; a newer one starts by itself. The check compares the whole text, so
// an older version is written again.

const MODULE_NAME = /^[A-Za-z_]\w*$/;

/** The script, for the add-on `module`. Blender reads Python with `\n` endings. */
export function blenderStartupScript(module: string) {
  if (!MODULE_NAME.test(module)) throw new Error('INVALID_MODULE_NAME');
  return [
    '# Written by AccountSwitch. Blender runs every file in this folder when it starts.',
    '# This one keeps the MCP for Blender add-on from asking GitHub for a newer version at every',
    '# start, and lets Claude Code and Codex reach Blender without a click. Delete it to turn it off.',
    'import os',
    '',
    'import bpy',
    '',
    `ADDON = "${module}"`,
    '',
    '',
    'def _start():',
    '    if ADDON not in bpy.context.preferences.addons:',
    '        return None',
    '    preferences = bpy.context.preferences.addons[ADDON].preferences',
    '    if hasattr(preferences, "auto_start_server"):',
    '        return None  # it starts by itself, or the user turned that off',
    '    if getattr(bpy.types, "blendermcp_server", None):',
    '        return None',
    '    try:',
    '        bpy.ops.blendermcp.start_server()',
    '    except Exception as error:',
    '        print("AccountSwitch: blender-mcp did not start:", error)',
    '    return None',
    '',
    '',
    'def register():',
    '    os.environ["BLENDERMCP_NO_UPDATE_CHECK"] = "1"',
    '    if not bpy.app.background:',
    '        bpy.app.timers.register(_start, first_interval=1.0)',
    '',
    '',
    'def unregister():',
    '    if bpy.app.timers.is_registered(_start):',
    '        bpy.app.timers.unregister(_start)',
    '',
  ].join('\n');
}

/** Whether a file holds the current script (any line endings). */
export function hasBlenderStartupScript(file: string, module: string) {
  return file.replace(/\r\n/g, '\n') === blenderStartupScript(module);
}
