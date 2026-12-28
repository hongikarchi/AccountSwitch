// Build the macOS app into release/mac: AccountSwitch.app (the menu bar app from
// src/desktop/mac with the two app servers next to it in Contents/MacOS, the Rust engine and the Node
// engine as build-exe.mjs made them), signed ad hoc (no Apple developer ID), then
// AccountSwitch-mac.zip (for updates) and AccountSwitch.dmg (to download).
// Run `npm run build:exe` first on the Mac (`npm run build:mac` does).
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.error('The macOS app is built on macOS.');
  process.exit(1);
}
const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const engines = ['AccountSwitch-engine', 'AccountSwitch-setup'];
const built = join(root, 'release', 'engine');
for (const name of engines)
  if (!existsSync(join(built, name))) {
    console.error(`release/engine/${name} is missing; run \`npm run build:exe\` first.`);
    process.exit(1);
  }
const run = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options });

const source = join(root, 'src', 'desktop', 'mac');
// Sparkle is public: without this Swift looks for a login to github.com, and macOS asks the user.
const swift = ['build', '-c', 'release', '--arch', 'arm64', '--disable-keychain'];
swift.push('--package-path', source);
run('swift', swift);
const bin = execFileSync('swift', [...swift, '--show-bin-path'], {
  cwd: root,
  encoding: 'utf8',
}).trim();

const out = join(root, 'release', 'mac');
const app = join(out, 'AccountSwitch.app');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true });
cpSync(join(bin, 'AccountSwitch'), join(app, 'Contents', 'MacOS', 'AccountSwitch'));
// Executables belong in Contents/MacOS; codesign refuses them under Resources.
for (const name of engines) {
  cpSync(join(built, name), join(app, 'Contents', 'MacOS', name));
  chmodSync(join(app, 'Contents', 'MacOS', name), 0o755);
}
cpSync(join(root, 'LICENSE'), join(app, 'Contents', 'Resources', 'LICENSE.txt'));
// Sparkle (self-update), with its links and helper apps kept as they are (ditto).
mkdirSync(join(app, 'Contents', 'Frameworks'));
run('ditto', [
  join(bin, 'Sparkle.framework'),
  join(app, 'Contents', 'Frameworks', 'Sparkle.framework'),
]);

// The menu bar image; Bundle.main finds the @2x file next to it on its own.
const brand = join(root, 'assets', 'brand');
for (const name of ['menubar-template.png', 'menubar-template@2x.png'])
  cpSync(join(brand, name), join(app, 'Contents', 'Resources', name));

// The app icon from the 1024-pixel picture.
const iconset = join(out, 'AppIcon.iconset');
mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512])
  for (const scale of [1, 2]) {
    const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
    run(
      'sips',
      [
        '-z',
        String(size * scale),
        String(size * scale),
        join(brand, 'icon.png'),
        '--out',
        join(iconset, name),
      ],
      { stdio: 'ignore' },
    );
  }
run('iconutil', ['-c', 'icns', iconset, '-o', join(app, 'Contents', 'Resources', 'AppIcon.icns')]);
rmSync(iconset, { recursive: true });

const plist = {
  CFBundleIdentifier: 'com.hongikarchi.accountswitch',
  CFBundleName: 'AccountSwitch',
  CFBundleDisplayName: 'AccountSwitch',
  CFBundleExecutable: 'AccountSwitch',
  CFBundlePackageType: 'APPL',
  CFBundleShortVersionString: version,
  CFBundleVersion: version,
  CFBundleIconFile: 'AppIcon',
  LSMinimumSystemVersion: '13.0',
  // A menu bar app: no Dock icon until its window is shown; one copy at a time.
  LSUIElement: true,
  LSMultipleInstancesProhibited: true,
  NSHighResolutionCapable: true,
  NSHumanReadableCopyright: 'MIT License',
  // Updates: the appcast of the latest release, signed with the key whose public half is here;
  // checked every six hours and installed when the app quits.
  SUFeedURL: 'https://github.com/hongikarchi/AccountSwitch/releases/latest/download/appcast.xml',
  SUPublicEDKey: readFileSync(join(source, 'sparkle-public-key.txt'), 'utf8').trim(),
  SUEnableAutomaticChecks: true,
  SUAutomaticallyUpdate: true,
  SUScheduledCheckInterval: 21600,
};
const value = (item) =>
  typeof item === 'boolean'
    ? `<${item}/>`
    : typeof item === 'number'
      ? `<integer>${item}</integer>`
      : `<string>${String(item).replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string>`;
writeFileSync(
  join(app, 'Contents', 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${Object.entries(plist)
  .map(([key, item]) => `  <key>${key}</key>\n  ${value(item)}`)
  .join('\n')}
</dict>
</plist>
`,
);
run('plutil', ['-lint', join(app, 'Contents', 'Info.plist')]);

// Ad hoc: without a developer ID, but Apple silicon runs only signed code, and a signed bundle
// is "from an unidentified developer" rather than "damaged".
run('codesign', ['--force', '--deep', '--sign', '-', app]);
run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
for (const name of engines)
  run('codesign', ['--verify', '--strict', '--verbose=2', join(app, 'Contents', 'MacOS', name)]);

// The update archive keeps the bundle's links and permissions (ditto), and a disk image to download.
run('ditto', ['-c', '-k', '--keepParent', app, join(out, 'AccountSwitch-mac.zip')]);
const stage = join(out, 'dmg');
mkdirSync(stage);
run('ditto', [app, join(stage, 'AccountSwitch.app')]);
symlinkSync('/Applications', join(stage, 'Applications'));
run('hdiutil', [
  'create',
  '-volname',
  'AccountSwitch',
  '-srcfolder',
  stage,
  '-ov',
  '-format',
  'UDZO',
  join(out, 'AccountSwitch.dmg'),
]);
rmSync(stage, { recursive: true });
console.log('Built release/mac: AccountSwitch.app, AccountSwitch-mac.zip, AccountSwitch.dmg');
