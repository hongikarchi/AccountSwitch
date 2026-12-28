#!/usr/bin/env node
// Types a site login stored in AccountSwitch's 키 tab into that site's sign-in form in ego lite,
// without the agent seeing it (SPEC 8.4, ADR-031). The agent writes an ego-browser script that calls
// `await egoFill(page, { id, password, press })` with the CSS selectors of the two fields and of the
// sign-in button. This reads the login with secret.mjs, refuses a sign-in host that is not the
// stored site's, puts egoFill with the values in front of the script, runs `ego-browser nodejs` with
// it on standard input, and prints ego's output with both values masked. Nothing goes into a file or
// onto a command line.
//
// egoFill checks before each field it types or compares, and before the press, that the page is https
// and on --host. It presses only when both fields still hold the values after a pause: a site or an
// autofill can change a field right after it was filled (#234), and a few wrong sign-ins lock an
// account. It compares inside the page and says true or false only.
//
//   node ego-fill.mjs <NAME> --host <sign-in host> <script file> [--ego <program>] [--ego-arg <arg>]...
//
// Exit codes: ego's own; 1 refused or not stored; 2 a usage mistake; 3 the store cannot be read.

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findEgo, isMain, parseArgs } from './ego-shared.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const READER = path.join(HERE, 'secret.mjs');
const USAGE =
  'usage: node ego-fill.mjs <NAME> --host <sign-in host> <script file> [--ego <program>] [--ego-arg <arg>]...';

/** Second-level labels that are public suffixes under a country code (`go.kr`, `co.uk`). */
const SECOND_LEVEL = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'go',
  'gov',
  'mil',
  'ne',
  'net',
  'or',
  'org',
  're',
  'pe',
]);

/** More of them under `.kr` alone: schools, small offices and regions (Public Suffix List). */
const SECOND_LEVEL_KR = new Set(
  `ai es hs io it kg me ms sc busan chungbuk chungnam daegu daejeon gangwon gwangju gyeongbuk
  gyeonggi gyeongnam incheon jeju jeonbuk jeonnam seoul ulsan`.split(/\s+/),
);

/**
 * Addresses under which each name belongs to somebody else. From the Public Suffix List
 * (publicsuffix.org, 2026-12-23) or, where it has none, the provider's own pages: quickconnect.to,
 * asuscomm.com, tplinkdns.com, cafe24.com, imweb.me, tistory.com, cloudapp.azure.com,
 * azurecontainerapps.io, kro.kr and the four like it (내도메인.한국), mynetgear.com, dlinkddns.com
 * (closed in 2020), sharepoint.com. Neither was found for mycafe24.com, dothome.co.kr, oopy.io and
 * mooo.com, which are listed because each customer gets a name there. An entry covers every depth
 * under it, such as a region's own label.
 */
const SHARED = new Set(
  `
  synology.me diskstation.me dscloud.biz dscloud.me dscloud.mobi dsmynas.com dsmynas.net
  dsmynas.org familyds.com familyds.net familyds.org i234.me myds.me vpnplus.to quickconnect.to
  myqnapcloud.com mycloudnas.com mynascloud.com remotewd.com
  iptime.org ipdisk.co.kr asuscomm.com tplinkdns.com
  myasustor.com mynetgear.com dlinkddns.com myfritz.net
  kro.kr o-r.kr p-e.kr n-e.kr r-e.kr mooo.com
  duckdns.org dynv6.net dynu.net ddnsfree.com freeddns.org mywire.org
  ddns.net ddns.me ddnsking.com hopto.org hopto.me zapto.org sytes.net myftp.org myftp.biz
  servehttp.com serveftp.com redirectme.net bounceme.net no-ip.org no-ip.biz no-ip.info no-ip.net
  dyndns.org dyndns.info dyndns.biz homeip.net dnsalias.com dnsalias.net dnsalias.org
  cafe24.com mycafe24.com dothome.co.kr imweb.me oopy.io tistory.com blogspot.com wixsite.com
  webflow.io notion.site myshopify.com sharepoint.com
  github.io gitlab.io vercel.app netlify.app web.app firebaseapp.com run.app appspot.com
  herokuapp.com onrender.com fly.dev up.railway.app replit.app streamlit.app
  pages.dev workers.dev r2.dev trycloudflare.com ts.net
  ngrok.app ngrok.dev ngrok.io ngrok-free.app ngrok-free.dev
  azurewebsites.net azurestaticapps.net azurecontainerapps.io azureedge.net azurefd.net
  cloudapp.net cloudapp.azure.com core.windows.net
  amazonaws.com on.aws cloudfront.net amplifyapp.com awsapprunner.com elasticbeanstalk.com
  `
    .trim()
    .split(/\s+/),
);

function fail(code, message) {
  process.stderr.write(`ego-fill: ${message}\n`);
  process.exit(code);
}

/** A host in lower case without its closing dot; a port stays. */
const plain = (host) => host.toLowerCase().replace(/\.+(?=(:\d+)?$)/, '');

/** A plain host without its port. */
const bare = (host) => host.replace(/:\d+$/, '');

/** The shared address that `host` is or is under, if any. */
function sharedAddress(host) {
  const labels = bare(host).split('.');
  return labels.map((_, i) => labels.slice(i).join('.')).find((name) => SHARED.has(name));
}

/**
 * Whether a sign-in form on `host` may get the login stored for `siteHost`: the same host, a host
 * under it, or a host under the site's registrable domain when that domain is more than a public
 * suffix (`www.ngii.go.kr` for `map.ngii.go.kr`, never anything under bare `go.kr`). Under a shared
 * address only the stored host and hosts under it; for a shared address itself, that host alone.
 * An IP address allows only itself. A closing dot makes no difference; a port must be the same.
 */
export function hostAllowed(host, siteHost) {
  const h = plain(host);
  const site = plain(siteHost);
  if (!h || !site) return false;
  if (h === site) return true;
  const labels = bare(site).split('.');
  if (/^\d+$|\]$/.test(labels.at(-1))) return false; // an IP address, IPv6 in brackets
  const under = h.endsWith(`.${site}`);
  const shared = sharedAddress(site);
  if (shared || sharedAddress(h)) return under && Boolean(shared) && bare(site) !== shared;
  if (under) return true;
  if (labels.length < 3) return false;
  const parent = labels.slice(1);
  const isSuffix =
    parent.length < 2 ||
    (parent.length === 2 && SECOND_LEVEL.has(parent[0]) && parent[1].length === 2) ||
    (parent.length === 2 && SECOND_LEVEL_KR.has(parent[0]) && parent[1] === 'kr');
  if (isSuffix) return false;
  const domain = parent.join('.') + site.slice(bare(site).length);
  return h === domain || h.endsWith(`.${domain}`);
}

function read(name, field) {
  const result = spawnSync(process.execPath, [READER, 'get', name, field], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status === 3 ? 3 : 1);
  }
  return result.stdout;
}

/**
 * The code put in front of the agent's script: `egoFill`, with the values inside. `pause` is how
 * long a changed field gets to show, in milliseconds.
 */
export function fillCode(host, id, password, pause = 1500) {
  return `const egoFill = (() => {
  const HOST = ${JSON.stringify(host.toLowerCase())};
  const VALUES = { id: ${JSON.stringify(id)}, password: ${JSON.stringify(password)} };
  const NAMES = { id: "the id field", password: "the password field" };
  const fail = (text) => { throw new Error("ego-fill: " + text); };
  const onHost = async (p) => {
    const at = new URL(await p.url());
    if (at.protocol !== "https:") fail("the page is not https");
    const h = at.host.toLowerCase();
    if (h !== HOST) fail("the page is on " + h + ", not " + HOST);
  };
  return async (page, form = {}) => {
    const keys = Object.keys(VALUES).filter((k) => form[k]);
    if (!keys.length) fail("give the CSS selector of the id field, the password field, or both");
    // The fields that do not hold their value now; the comparison stays in the page.
    const changed = async () => {
      const out = [];
      for (const k of keys) {
        await onHost(page);
        const same = await page.evaluate(
          ({ selector, value }) => {
            const field = document.querySelector(selector);
            return field ? field.value === value : null;
          },
          { selector: form[k], value: VALUES[k] },
        );
        if (same === null) fail(NAMES[k] + " was not found; give a CSS selector");
        if (same !== true) out.push(k);
      }
      return out;
    };
    await onHost(page);
    await page.waitForLoadState("networkidle").catch(() => {}); // a page that never rests
    let wrong = keys;
    for (let round = 1; round <= 2 && wrong.length; round += 1) {
      if (round > 1) console.log("ego-fill: " + wrong.map((k) => NAMES[k]).join(" and ") + " changed after filling; filling once more");
      for (const k of keys) {
        await onHost(page);
        await page.fill(form[k], VALUES[k]);
      }
      await page.waitForTimeout(${JSON.stringify(pause)});
      wrong = await changed();
    }
    if (wrong.length) fail(wrong.map((k) => NAMES[k]).join(" and ") + " did not keep the stored value, so nothing was pressed. The site or an autofill changes it: tell the user");
    console.log("ego-fill: the fields hold the stored values");
    if (!form.press) return undefined;
    await onHost(page);
    return page.click(form.press);
  };
})();
`;
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2), () => fail(2, USAGE));
  if (!/^[a-z0-9.-]+$/i.test(args.host))
    fail(2, 'the host is a name like www.example.com, without https://');
  let script;
  try {
    script = readFileSync(args.file, 'utf8');
  } catch {
    fail(2, `cannot read ${args.file}`);
  }
  if (/__ID__|__PASSWORD__|egoFillCheck/.test(script) || !script.includes('egoFill('))
    fail(
      2,
      'the script must sign in with await egoFill(page, { id, password, press }), CSS selectors; __ID__, __PASSWORD__ and egoFillCheck are gone (#234)',
    );

  let siteHost = '';
  try {
    siteHost = new URL(read(args.name, 'site')).host;
  } catch {
    fail(1, `${args.name} has no site address in the 키 tab`);
  }
  if (!hostAllowed(args.host, siteHost))
    fail(1, `refused: ${args.host} is not ${siteHost} or a host of the same organization`);

  const ego = args.ego || findEgo();
  if (!ego)
    fail(1, 'ego-browser was not found: is ego lite installed and its first-run setup finished?');

  const id = read(args.name, 'id');
  const password = read(args.name, 'password');
  const code = fillCode(args.host, id, password) + script;

  // Each value as it is and as it stands in the script (an error may echo a line of it).
  const forms = (value) => [JSON.stringify(value).slice(1, -1), value].filter(Boolean);
  const mask = (text) => {
    let out = text;
    for (const [value, stand] of [
      [password, '***'],
      [id, '<id>'],
    ])
      for (const form of forms(value)) out = out.split(form).join(stand);
    return out;
  };
  const child = spawn(ego, [...args.egoArgs, 'nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  // Kept whole and masked at the end, so a value split between two chunks is masked too.
  const out = [];
  const err = [];
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  child.on('error', () => fail(1, `could not start ${ego}`));
  child.on('close', (status) => {
    process.stdout.write(mask(Buffer.concat(out).toString('utf8')));
    process.stderr.write(mask(Buffer.concat(err).toString('utf8')));
    process.exitCode = status ?? 1;
  });
  child.stdin.on('error', () => {});
  child.stdin.end(code);
}
