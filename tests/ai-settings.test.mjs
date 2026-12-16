// SPEC 3.11: the AI work settings, planned against a pretend PC and applied with backups.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, posix, win32 } from 'node:path';
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import {
  applyAiSettings,
  composeRules,
  DEFAULT_PREFS,
  mergeSettings,
  parsePrefs,
  pendingRows,
  placesOf,
  planAiSettings,
  planDetail,
  planSummary,
  prefsText,
  resultSummary,
  RETIRED_SETTINGS,
  ruleHash,
  SKILL_MANIFEST,
} from '../src/core/setup/ai-settings.ts';
import { paseoCli } from '../src/core/setup/ai-settings-pc.ts';
import { catalog, catalogFor } from '../src/core/setup/manifest.ts';
import { RETIRED_SKILL_FILES } from '../src/core/setup/retired-skill-files.ts';
import { itemOf, withRunner } from './setup-install-helpers.mjs';

const HOME = 'C:\\Users\\tester';
const RULES = `${HOME}\\.claude\\CLAUDE.md`;
const AGENTS = `${HOME}\\.codex\\AGENTS.md`;
const SETTINGS = `${HOME}\\.claude\\settings.json`;
const SKILLS = `${HOME}\\.claude\\skills`;
/** The Rhino note SPEC 3.8 part 4 wrote up to 0.3.34; retired by #288, so a rewrite drops it. */
const RHINO_NOTE =
  '<!-- accountswitch:start -->\n## Rhino tools (written by AccountSwitch)\n\n- Use `rhino`.\n<!-- accountswitch:end -->';
/** A block another item might keep in the file: carried over. */
const OWN_NOTE = '<!-- accountswitch:other:start -->\nkept\n<!-- accountswitch:other:end -->';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** The real content, with a small skill set so tests stay readable. */
const content = new Map([
  ['claude/CLAUDE.md', '# Global instructions\n\n## Branches\n- `<prefix>_develop`\n'],
  ['claude/settings.json', JSON.stringify({ model: 'opus', permissions: { defaultMode: 'auto' } })],
  ['claude/skills/demo/SKILL.md', 'base <prefix>_develop\n'],
  ['claude/skills/demo/references/notes.md', 'notes\n'],
  [
    'paseo/config.json',
    JSON.stringify({
      daemon: { relay: { enabled: true }, browserTools: { enabled: true } },
      agents: { providers: { muse: { enabled: false } }, resumeOnStartup: true },
    }),
  ],
]);

/** A pretend PC: files by full path; Paseo absent unless given. */
function pc({ files = {}, codex = false, paseo = { kind: 'missing' } } = {}) {
  const store = new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
  const reader = {
    platform: 'win32',
    home: HOME,
    read: (path) => store.get(path),
    exists: (path) =>
      store.has(path) || [...store.keys()].some((file) => file.startsWith(path + '\\')),
    codex,
    paseo,
  };
  return { store, reader };
}
const prefs = (over = {}) => ({ ...DEFAULT_PREFS, ...over });
const plan = (machine, over) => planAiSettings(content, machine.reader, prefs(over));
const rowOf = (rows, id) => rows.find((row) => row.id === id);

// --- The content

test('every shipped skill has two Korean words in the first 115 description characters', () => {
  for (const [path, text] of loadAiContent()) {
    if (!/^claude\/skills\/[^/]+\/SKILL\.md$/.test(path)) continue;
    const description = /^description: (.*)$/m.exec(text)?.[1] ?? '';
    assert.match(description.slice(0, 115), /[가-힣]+[^가-힣]+[가-힣]+/, path);
  }
});

test('the bundle has rules, settings, thirty-two skills and Paseo, and no personal name', () => {
  const real = loadAiContent();
  for (const path of ['claude/CLAUDE.md', 'claude/settings.json', 'paseo/config.json'])
    assert.ok(real.has(path), path);
  const skills = new Set(
    [...real.keys()].flatMap((path) => /^claude\/skills\/([^/]+)\//.exec(path)?.[1] ?? []),
  );
  assert.deepEqual([...skills].sort(), [
    'app-control',
    'app-icons',
    'calendar-in-project',
    'code-manager',
    'code-to-kakao',
    'compress-pdf',
    'design-system',
    'dwg-to-figma',
    'figma-to-html',
    'figma-to-pdf',
    'html-to-figma',
    'knowthings',
    'law-db',
    'link-figma-and-html',
    'link-to-figma',
    'media-to-web',
    'output-to-server',
    'paseo-workflow',
    'photo-to-object',
    'photo-to-rhino',
    'print-check',
    'progress-report',
    'project-manager',
    'prompt-in-figma',
    'rhino-to-dwg',
    'rhino-to-render',
    'rhino-to-sketchup',
    'secret-store',
    'site-to-rhino',
    'slack-in-project',
    'talk-to-figma',
    'ui-review',
  ]);
  for (const [path, text] of real) {
    // Public repository: no form of address, e-mail address, personal folder, firm or project
    // name, or drive path other than the standard program and font folders.
    assert.doesNotMatch(
      text,
      /대표님|[\w.-]+@[\w-]+\.(com|net|kr|in|io)\b|C:\\Users\\|\/Users\/[a-z]|shw|seolhaewon|lifethings|opticon|삶것|설해원/i,
      path,
    );
    for (const drive of text.matchAll(/\b[A-Za-z]:[\\/]+.{0,20}/g))
      assert.match(drive[0], /^C:[\\/]+(Program Files|Windows[\\/]+Fonts)/, `${path}: ${drive[0]}`);
    // Nothing the bundler would carry by accident.
    assert.doesNotMatch(
      path,
      /__pycache__|\.pytest_cache|\.accountswitch-managed\.json|\.pyc$/,
      path,
    );
    // The content is written as it is, so it holds no `{{name}}` to fill in (#83). In Python
    // `{{` is an f-string brace, and Paseo's config holds Paseo's own `{{{prompt}}}` template.
    if (!path.endsWith('.py') && path !== 'paseo/config.json')
      assert.doesNotMatch(text, /\{\{[A-Za-z]+\}\}/, path);
    assert.doesNotMatch(text, /branchPrefix/, path);
    if (path.endsWith('.json')) JSON.parse(text);
  }
  // The prefix is a project's own: the rules and the skill say where it comes from (#83).
  assert.match(real.get('claude/CLAUDE.md'), /uses its repository's name as the prefix/);
  const workflow = real.get('claude/skills/paseo-workflow/SKILL.md');
  assert.match(workflow, /Offer the repository's name first/);
  assert.match(workflow, /Never set up \| the repository's name, without asking/);
  assert.match(workflow, /edits only that project's CLAUDE\.md and `paseo\.json`/);
  // #166: every conversation in a set-up project's main checkout takes the coordinator's names.
  assert.match(real.get('claude/CLAUDE.md'), /every conversation is the coordinator's/);
  assert.match(
    workflow,
    /\| Coordinator tab title \|[^\n]*first thing in every conversation there/,
  );
  // Slack (#87, ADR-019): the rules only point at the skill, the skill keeps its promises, and it
  // ships no project's scheme of channels.
  assert.match(real.get('claude/CLAUDE.md'), /## Slack\n[^#]*`slack-in-project` skill/);
  const slack = real.get('claude/skills/slack-in-project/SKILL.md');
  const signIn = real.get('claude/skills/slack-in-project/references/sign-in.md');
  assert.match(
    slack,
    /Never ask for, print, read or store a Slack token, cookie, password or Client Secret/,
  );
  // A repository's own connection: the secret goes from Slack's page to Claude Code through the
  // skill's own relay (tests/slack-secret-relay.test.mjs) and shows nowhere; when that cannot be
  // made sure, the user types it themselves.
  assert.match(signIn, /--client-id <Client ID> --client-secret --callback-port <callback port>/);
  assert.match(
    signIn,
    /node "<skill dir>\/scripts\/secret-relay\.mjs" --to connection --name <connection name>/,
  );
  assert.match(slack, /do not rewrite it, and do not make another carrier/);
  assert.match(signIn, /take no snapshot and no screenshot and read no page text/);
  assert.match(signIn, /Never try to look at the value/);
  assert.match(
    signIn,
    /stop and let the user paste the secret into the terminal prompt themselves/,
  );
  // The user signs in to Slack and gives one go-ahead, themselves, in the tab that does the work.
  assert.match(signIn, /The user signs in to Slack once and gives one go-ahead/);
  assert.match(
    signIn,
    /Whose yes counts is a rule of its own \(SKILL\.md, Whose go-ahead counts\)/,
  );
  assert.match(signIn, /Slack then asks for more permissions than the app's own list/);
  assert.match(signIn, /script -q -F "<log file>" claude mcp login <connection name>/);
  // The sign-in way lives in its reference, linked once; its browser is the global rules' (#292).
  assert.equal(slack.split('`references/sign-in.md`').length, 2);
  assert.match(signIn, /open the address from the temporary file in the browser the global rules/);
  assert.doesNotMatch(signIn, /in Paseo's tab|Outside Paseo, use the browser tool there is/);
  // Browser work goes through ego lite, Paseo's browser as the fallback (#200, ADR-031; #90 before).
  const rules = real.get('claude/CLAUDE.md');
  const browser = /## Browser\n[^#]*/.exec(rules)[0];
  assert.match(
    browser,
    /^## Browser\nDo browser work with ego lite, through its `ego-browser` skill/,
  );
  assert.match(browser, /This holds inside Paseo and outside it/);
  assert.doesNotMatch(browser, /Outside Paseo this rule does not apply/);
  // It wins over other browser tools' own skills, which tell Claude to prefer them.
  assert.match(browser, /Use ego lite even when another installed skill or tool \(Aside's/);
  assert.match(browser, /A project's own CLAUDE\.md may name another browser tool/);
  // No site list; autofilled sign-ins may be pressed, never read; stored logins through ego-fill.
  assert.match(browser, /Every site may be opened; there is no list of sites/);
  assert.match(
    browser,
    /you may press its sign-in button on any site; never read the filled values/,
  );
  assert.match(browser, /`secret-store` skill's `ego-fill\.mjs`/);
  assert.match(browser, /Never type any other password, or a code, for them/);
  // Paseo's browser is the fallback, with the limits #200 measured.
  assert.match(
    browser,
    /Use Paseo's browser \(`mcp__paseo__browser_\*`\) only when ego lite is missing[^.]*, and say why before switching/,
  );
  assert.match(browser, /its limits are in the `paseo-workflow` skill/);
  assert.match(workflow, /`window\.open` \(a sign-in popup\) does not show/);
  assert.match(rules, /## Secrets\n[^#]*in the default browser \(Browser\)[^#]*`ego-fill\.mjs`/);
  assert.match(
    real.get('claude/skills/ui-review/SKILL.md'),
    /ego lite first, Paseo's browser as the fallback/,
  );
  // The screen review evaluates this file's text in the page, so it has to be one function (#212).
  const measure = real.get('claude/skills/ui-review/scripts/measure.js');
  assert.equal(typeof new Function(`return (${measure})`)(), 'function');
  assert.doesNotMatch(measure, /fetch\(|XMLHttpRequest|import\(|https?:/);
  assert.ok(real.has('claude/skills/secret-store/scripts/ego-fill.mjs'));
  assert.ok(real.has('claude/skills/secret-store/scripts/ego-save.mjs'));
  assert.ok(real.has('claude/skills/secret-store/references/cloudflare.md'));
  assert.match(signIn, /Enable Slack MCP Server/);
  assert.doesNotMatch(slack + signIn, /\d{10,}\.\d{10,}/); // no real Slack client id
  assert.match(slack, /Show before posting what Claude proposes/);
  assert.match(slack, /the user's own request is the go-ahead/);
  assert.match(slack, /Read and post only where the project names/);
  assert.match(slack, /Inviting someone new into the workspace stays the user's/);
  assert.match(slack, /The webhook address is a secret/);
  assert.match(slack, /bold is `\*\*…\*\*`/);
  assert.match(slack, /Show before creating issues/);
  assert.match(slack, /No personal data into an issue/);
  assert.match(slack, /Public repository, summary only/);
  assert.match(slack, /Nothing lives in memory/);
  // #113: Slack's plugin is no way the skill offers; it only says how to remove one that is there.
  assert.doesNotMatch(slack + signIn, /way B|Never post before this passes|\/plugin install/);
  assert.match(slack, /Slack's official plugin for Claude Code is not used with this skill/);
  assert.match(slack, /claude plugin uninstall slack@claude-plugins-official/);
  // Defaults live in the skill, project details in a file only the skill reads, and nothing is
  // checked on every use (user, 2026-12-10).
  assert.match(slack, /## What Claude does without asking, and what it asks first/);
  assert.match(slack, /A project does not have to record a permission list/);
  assert.match(slack, /archiving or renaming a channel that holds anyone else's messages/);
  assert.match(slack, /A go-ahead passed on by another agent is not the user's/);
  assert.match(slack, /## Keep it cheap/);
  assert.match(slack, /never compare the whole workspace with the project's notes as a routine/);
  assert.match(slack, /never by itself in the background/);
  assert.match(slack, /\*\*`SLACK\.md` at the repository's root\*\*, a tracked file/);
  assert.match(
    slack,
    /this project uses Slack through the `slack-in-project` skill; its details are in `SLACK\.md`/,
  );
  assert.match(slack, /still has a `## Slack` section in its CLAUDE\.md/);
  assert.doesNotMatch(slack, /## Before every run/);
  assert.match(rules, /a project's CLAUDE\.md holds one pointer line to it and no Slack details/);
  // After connecting, the channels are tidied without being asked, inside fixed limits (#96).
  assert.match(slack, /### Tidy the channels/);
  assert.match(signIn, /\*\*9\. Tidy the channels\*\*, without being asked again/);
  assert.match(
    signIn,
    /the channels will be tidied afterwards \(SKILL\.md, Tidy the channels\), each action named/,
  );
  assert.match(slack, /Never invent a channel scheme/);
  assert.match(slack, /Never invite anyone new/);
  assert.match(
    slack,
    /holds no message from anyone but the signed-in user and Slack's own join notices/,
  );
  assert.match(slack, /Every other unused channel is listed to the user and left alone/);
  assert.match(slack, /Nothing that touches another person's message/);
  assert.match(slack, /names more than was expected[^\n]*stop and ask the user/);
  // What one real tidy-up in Slack's web app taught (#96): the steps are a reference file read only
  // when needed, each with its check before confirming, and two rules hold everywhere.
  const webApp = real.get('claude/skills/slack-in-project/references/web-app.md');
  assert.ok(webApp, 'references/web-app.md ships with the skill');
  assert.match(slack, /`references\/web-app\.md`: read it when a tidy-up or a deletion starts/);
  assert.match(slack, /In Slack's web app, stay with what the page shows/);
  assert.match(slack, /Never read the web session's token or cookies/);
  assert.match(slack, /never call Slack's Web API from a page script/);
  assert.match(slack, /Only the signed-in user's posts are Claude's/);
  assert.match(slack, /verify an archive with the connection's channel list/);
  assert.match(slack, /ran the whole tidy-up with Paseo's browser on Slack's web app, once/);
  assert.match(slack, /edited 32 of its own posts in place/);
  assert.doesNotMatch(slack, /Editing a post in place there has not been tried/);
  assert.match(webApp, /Read this only when a tidy-up, a deletion or one of the changes below/);
  assert.match(webApp, /differ with Slack's language/);
  assert.match(webApp, /\[data-qa="more_message_actions"\]/);
  // Two ways brought the toolbar up, each in one run: the hover tool first, the event sequence as
  // the alternative, and the toolbar is checked before anything is pressed.
  assert.match(webApp, /browser's hover tool\. Try this first/);
  assert.match(webApp, /`pointerover`, `mouseover`, `mousemove`/);
  assert.match(webApp, /is really inside that message's row before pressing anything/);
  // Editing a post in place, as one repository did for 32 of its posts: verified, no guess left.
  assert.match(webApp, /\[data-qa="edit_message"\]/);
  assert.match(webApp, /`\.ql-editor`/);
  assert.match(webApp, /one navigation per thread/);
  assert.match(webApp, /A thread pane is a virtual list/);
  assert.match(webApp, /read the post back through the connection/);
  assert.match(webApp, /stops after 15 seconds/);
  assert.match(webApp, /through its `blob:` address/);
  assert.match(
    webApp,
    /never reads the session's token or cookies and never calls Slack's Web API/,
  );
  assert.match(webApp, /the refusal was not worked around/);
  assert.match(webApp, /glued onto the end of the list's last item/);
  assert.doesNotMatch(webApp, /Not checked: every post|should offer it|probably/);
  assert.match(webApp, /delete the replies before the parent/);
  assert.match(webApp, /"Slack Security"\)\. Never add it/);
  assert.match(webApp, /Do not use it unless the user asked for everyone/);
  assert.match(webApp, /not by the sidebar/);
  assert.match(webApp, /"0 authed users"/);
  // Every recipe that ends in a confirmation names its check first.
  for (const recipe of webApp.split(/^## /m).slice(1)) {
    const title = recipe.slice(0, recipe.indexOf('\n'));
    if (/^(Delete|Edit|Archive|Set|Add|Rename)/.test(title))
      assert.match(recipe, /\*\*Check:?\*\*/, title);
  }
  // No workspace, channel id or app id of a real run.
  assert.doesNotMatch(webApp, /\b[CTAU]0[A-Z0-9]{8,}\b|\b(?!api\.|app\.)[a-z0-9-]+\.slack\.com/);
  // The default wording, with its worked example (#93): terse, no "~요", replies opened by kind.
  assert.match(slack, /### Default wording, threads and replies/);
  assert.match(slack, /where it does, the project's line wins/);
  assert.match(slack, /No "~요" endings and no polite full sentences/);
  assert.match(slack, /the newest `결정:` reply is the valid one/);
  assert.match(slack, /nothing here makes an announcement mandatory/);
  for (const line of [
    '예약 취소 버튼 위치 변경',
    '조사: 취소 버튼 위치 후보',
    '결정: 예약 상세 상단 오른쪽으로 이동. 취소 확인 창 추가',
    '진행: 버튼 이동과 확인 창 작업 시작 (#120)',
    '완료: 취소 버튼을 예약 상세 상단으로 이동, 확인 창 추가 (#120)',
  ])
    assert.ok(slack.includes(line), line);
  // The example itself follows the rule: none of its lines ends in "요".
  const example = slack.slice(slack.indexOf('A whole thread, as it should look'));
  const shown = example.slice(0, example.indexOf('## Rules in every project'));
  for (const line of shown
    .split('\n')
    .filter((text) => /^(- |조사|결정|진행|완료|예약)/.test(text)))
    assert.doesNotMatch(line, /요[.!]?$/, line);
  // The shape that survives an edit in the web app: a first line, at most one list, nothing after
  // the list, no bold. The example's posts obey it, and rewording has its own short rules.
  assert.match(
    slack,
    /One post is a first line and at most one list; under a user's name also without bold/,
  );
  assert.match(slack, /Under a user's name, bold does not survive an edit in the web app/);
  const posts = [...shown.matchAll(/^```\n([\s\S]*?)\n```$/gm)].map((found) => found[1]);
  assert.equal(posts.length, 5);
  for (const post of posts) {
    assert.match(post, /^[^-\n][^\n]*(\n- [^\n]+)*$/, post);
    assert.doesNotMatch(post, /\*\*/, post);
  }
  assert.match(slack, /### Rewording posts that are already there/);
  assert.match(slack, /never delete and post again/);
  assert.match(slack, /Numbers, names, links and decisions stay exactly as they were/);
  assert.match(slack, /Edit one, look at how it shows, and only then do the rest/);
  // From the first real round (#87): who is watching, nothing announced by default, the kinds of
  // posts a project names, and the things that changed on Slack's pages.
  assert.match(slack, /Know who is watching before the first post/);
  assert.match(slack, /Nothing goes back to Slack unless the project says so/);
  assert.match(
    slack,
    /one of the kinds the project's Slack file names as going out without asking/,
  );
  assert.match(signIn, /"Agents", not "MCP Servers"/);
  assert.match(signIn, /Then check that it took/);
  assert.match(signIn, /claude -p "<task>" --allowedTools "mcp__<connection name>"/);
  assert.match(slack, /never assume a scheme/);
  assert.doesNotMatch(slack + signIn, /#일반|#개발|#운영|#알림/);
  // The project's bot (#102, ADR-021): Claude writes under the bot's name through the skill's own
  // tool (tests/slack-bot.test.mjs), and the bot's token shows nowhere.
  const bot = real.get('claude/skills/slack-in-project/references/bot.md');
  assert.ok(real.has('claude/skills/slack-in-project/scripts/slack-bot.mjs'));
  assert.match(slack, /### The project's bot/);
  assert.match(slack, /node "<skill dir>\/scripts\/slack-bot\.mjs" <command> --bot <bot name>/);
  assert.match(slack, /the bot is the one identity for reading and for writing/);
  assert.match(slack, /`references\/bot\.md`: read it when one of those starts, not before/);
  assert.match(slack, /Never read it from the store, never pass it to another program/);
  assert.match(slack, /never call Slack's Web API any other way/);
  assert.match(slack, /With a bot, Claude writes as the bot only/);
  assert.match(slack, /nothing Claude writes goes out under the user's name/);
  assert.match(
    slack,
    /Another person's post is never edited, deleted or re-posted under another name/,
  );
  assert.match(slack, /it does not join a channel because a task would be easier/);
  assert.match(
    slack,
    /a bot's token goes nowhere else: not into a repository's secrets, not into a file/,
  );
  // Not run in a real workspace yet, and it says so.
  // What ran in a real workspace and what did not is said plainly (first real run, 2026-12-10).
  assert.match(
    slack,
    /two connected repositories moved to the bot from end to end, one with Claude's earlier posts/,
  );
  assert.match(bot, /\*\*What has run in a real workspace\*\*/);
  assert.match(bot, /\*\*What has not run:\*\*[^\n]*a project with no Slack app at all/);
  assert.match(bot, /whether retiring a sign-in ends the permission the user gave at Slack/);
  assert.match(
    bot,
    /`user` = that person's id and `app_id` = the project's app id \(seen in the real run/,
  );
  assert.match(bot, /It ran once in a real workspace \(2026-12-10: 11 threads, 32 posts\)/);
  // The token: never seen, never read back, and the pages that show it are never read.
  assert.match(bot, /take no snapshot and no screenshot of those two pages and read no page text/);
  assert.match(bot, /\*\*Never read the token back\.\*\*/);
  assert.match(bot, /Never look at the value to find out why/);
  assert.match(bot, /secret-relay\.mjs" --to bot-token --name <bot name>/);
  assert.match(bot, /It answers only `sent`, `not found`[^\n]*or `blocked`/);
  assert.match(bot, /slack-bot\.mjs" store --bot <bot name>/);
  assert.doesNotMatch(slack + signIn + bot, /xox[a-z]-[A-Za-z0-9]{4,}/); // no token, real or pretend
  // The bot gets only what it needs: no direct messages, no e-mail, no rotation that cannot be undone.
  const scopes = bot.slice(bot.indexOf('```yaml'), bot.indexOf('```', bot.indexOf('```yaml') + 7));
  assert.deepEqual(
    [...scopes.matchAll(/^ {6}- (\S+)$/gm)].map((found) => found[1]),
    [
      'channels:history',
      'groups:history',
      'channels:read',
      'groups:read',
      'channels:join',
      'channels:manage',
      'chat:write',
      'reactions:read',
      'reactions:write',
      'files:read',
      'files:write',
      'users:read',
    ],
  );
  assert.doesNotMatch(
    scopes,
    /^ +user:|[^a-z]im:|mpim:|email|customize|write\.public|is_mcp_enabled/m,
  );
  assert.match(bot, /\*\*no token rotation\.\*\*/);
  assert.match(bot, /`Claude Bot` unless the project chose another/);
  // The go-ahead is the user's own, and one covers the list.
  assert.match(bot, /## The go-ahead comes first/);
  assert.match(bot, /Whose yes counts is in SKILL\.md \(Whose go-ahead counts\)/);
  assert.match(bot, /anything not on it is asked again, of the user/);
  assert.match(bot, /\*\*One go-ahead, from the user, in that repository's tab\.\*\*/);
  // Moving a connected project: the old way works until the last step.
  // The order of the move: the sign-in's parts leave the app before the install, so that Slack
  // never asks the user again for a sign-in's wide permissions (second real run).
  assert.match(bot, /\*\*The sign-in connection stops working at step 2\*\*/);
  assert.match(bot, /\*\*the sign-in connection `<connection name>` ends with this\*\*/);
  assert.match(
    bot,
    /the install will then ask again for the sign-in's wide permissions on their account/,
  );
  assert.match(
    bot,
    /`user_scope` must be empty \(or, when the user keeps the sign-in, exactly its old scopes\)/,
  );
  assert.match(bot, /cancel, fix the manifest, and start the install again/);
  {
    const steps = bot.slice(bot.indexOf('## Move a connected project to the bot'));
    const place = (text) => {
      const index = steps.indexOf(text);
      assert.ok(index > 0, text);
      return index;
    };
    assert.ok(
      place('2. **Change the manifest in one save:**') < place('3. **Steps 4 to 8 of Set up**'),
    );
    assert.ok(place('take out the user scopes') < place('3. **Steps 4 to 8 of Set up**'));
  }
  // An app that carries the project's alert webhook keeps it.
  assert.match(bot, /\*\*If they do, the scope stays\.\*\*/);
  assert.match(
    bot,
    /check the page's hidden `channel=<id>` field against that channel's id before allowing/,
  );
  assert.match(bot, /have the project send one test alert afterwards/);
  assert.match(bot, /`pointerdown`, `mousedown`, `pointerup`, `mouseup`, `click`, in that order/);
  assert.match(bot, /also for pressing a button there, so that nothing of the page comes back/);
  assert.match(bot, /thread --channel <id> --ts <ts> --for-post true/);
  assert.match(bot, /must not be posted as it is/);
  assert.match(bot, /the order within one thread \(verify, then delete\) is what must hold/);
  assert.match(bot, /an archived channel remains/);
  assert.match(bot, /claude mcp remove <connection name> -s local/);
  assert.match(bot, /unless the user keeps the sign-in/);
  // Moving Claude's earlier posts: the limits that must not silently disappear.
  assert.match(bot, /## Move Claude's earlier posts to the bot/);
  assert.match(bot, /never done without that go-ahead/);
  assert.match(bot, /When the mark is missing or unclear, the post counts as a person's/);
  assert.match(
    bot,
    /\*\*Never touch another person's post\.\*\* Not deleted, not edited, not copied/,
  );
  assert.match(bot, /\*\*A thread that holds anyone else's post is left where it is\*\*/);
  assert.match(bot, /\*\*Posts by an app or a webhook are not Claude's\*\*/);
  assert.match(bot, /\*\*Nothing is deleted before its copy is verified\.\*\*/);
  assert.match(bot, /create, read back, compare, fix links, and only then delete/);
  assert.match(bot, /Every number, name, link and decision is carried over exactly/);
  assert.match(bot, /\*\*One thread first\.\*\* Move one, show the user the result/);
  assert.match(bot, /never repeated blindly/);
  assert.match(bot, /replies before the parent/);
  assert.match(bot, /every old link to it is dead/);
  // The status board was withdrawn before release (#105, ADR-022): creating a canvas is paid, so
  // nothing of it ships, and a project that added its scopes during the test can take them out.
  assert.ok(!real.has('claude/skills/slack-in-project/references/board.md'));
  assert.doesNotMatch(slack + signIn, /status board|board-|현황판/);
  assert.doesNotMatch(real.get('claude/skills/slack-in-project/scripts/slack-bot.mjs'), /canvas/i);
  assert.match(bot, /## Taking the canvas scopes out again/);
  assert.match(bot, /There is no way to remove scopes from an existing token without revoking it/);
  assert.match(bot, /\*\*`scopes` tells what the token holds now\.\*\*/);
  assert.match(bot, /\*\*This is the user's decision\.\*\*/);
  assert.match(bot, /schedule the click with `setTimeout` inside the script and return at once/);
  assert.match(slack, /\| What the bot may really do \| `scopes` \|/);
  assert.match(webApp, /\*\*Pick a dialog by its text, not by being the only one\.\*\*/);
  assert.match(bot, /deleted only after the user's go-ahead in that repository/);
  // Every real run was inside a paid trial, and the skill says so instead of "free".
  assert.match(slack, /\*\*Every real run so far was in a workspace inside a paid trial\*\*/);
  assert.match(
    slack,
    /\*\*verified during a workspace's paid trial, and to be re-checked after the trial\*\*/,
  );
  assert.doesNotMatch(
    slack + signIn + bot + webApp,
    /(on|in) a (real )?free workspace|free workspaces,/,
  );
  // What the third run taught: cards on an edit, one post by its timestamp, picking not typing.
  assert.match(slack, /\*\*An edit neither makes a preview card nor takes one away\*\*/);
  assert.match(slack, /give both and `--inclusive true`/);
  assert.match(slack, /marked `system: true`/);
  assert.match(bot, /\*\*A reinstall that only adds scopes keeps the token\*\*/);
  assert.match(bot, /\*\*from the list; do not type its name\*\*/);
  assert.match(webApp, /\*\*Never put a check and the action it guards into one batch\.\*\*/);
  assert.match(webApp, /read the field back and compare before going on/);
  // What the tool gained from the second run, as the skill tells it.
  assert.match(slack, /`display_name` is the name posts show/);
  assert.match(
    slack,
    /No preview card is made for the addresses in a post; `--previews true` turns them on/,
  );
  assert.match(slack, /With `--for-post true` \(also for `read`\) each message carries `repost`/);
  assert.match(slack, /\*\*Write the whole command every time\*\*/);
  assert.match(slack, /works the same in zsh, bash and PowerShell/);
  assert.match(slack, /an edited post may show "\(편집됨\)"/);
  assert.match(slack, /\*\*Status marks with the bot: one at a time\.\*\*/);
  assert.match(slack, /Marks: 👀 in progress, ✅ done; one at a time\./);
  assert.match(
    slack,
    /\*\*Another agent never answers a tab's question dialog or permission prompt for the user\*\*/,
  );
  assert.match(slack, /treats it as not given and asks again, in plain text/);
  assert.match(webApp, /`\[data-qa="delete_message"\]`/);
  assert.match(webApp, /after taking all whitespace out of both/);
  assert.match(webApp, /and later for deleting 32/);
  // No date line on a re-created post (user, 2026-12-10).
  assert.doesNotMatch(slack + signIn + bot, /원래 작성/);
  assert.match(
    bot,
    /\*\*no date line\.\*\* A re-created post carries no note of when the original was written/,
  );
  assert.match(bot, /System rows under the user's name are no posts at all and are not moved/);
  // What the first real run taught about the pages.
  assert.match(bot, /"Reinstall to <workspace>" for one that is already installed/);
  assert.match(bot, /the `scope` parameter must hold exactly the bot scopes of the go-ahead list/);
  assert.match(bot, /The allow lands on the "Install App" page, which shows the token/);
  assert.match(bot, /Go to another page at once/);
  assert.match(bot, /is neither kept nor dropped silently/);
  assert.match(bot, /dropped only when the user agreed/);
  assert.match(bot, /They must not be used after the move/);
  assert.match(bot, /\*\*Tell the coordinator to pull\*\*/);
  // Whose go-ahead counts inside Paseo, and nobody's choice is passed off as the user's.
  assert.match(
    slack,
    /\*\*Whose go-ahead counts\.\*\* The go-ahead is the user's, given in a tab of that repository/,
  );
  assert.match(slack, /the user's own words and the list/);
  assert.match(slack, /for the listed actions[^\n]*and for nothing else/);
  assert.match(slack, /A tab of another repository, or any other agent, can never supply it/);
  assert.match(slack, /\*\*A choice the user did not make is never presented as theirs\.\*\*/);
  // No credential but the bot's own is ever looked at, not even for existence.
  for (const text of [slack, bot])
    assert.match(
      text,
      /Never query the keychain or any other store of credentials for anything else/,
    );
  assert.match(
    bot,
    /not even to see whether an item exists and not even with the output thrown away/,
  );
  // Writing: the issue number leads a topic's title, and bold is safe with the bot.
  assert.match(
    slack,
    /\*\*When the topic has an issue, its number comes first\*\*: `#<number> <short title>`/,
  );
  assert.match(slack, /Yes, with an issue: `#120 예약 취소 버튼 - 찾기 쉬운 위치로`/);
  assert.match(slack, /\*\*With the bot, bold is safe\*\*/);
  assert.match(slack, /Workflow Builder\) are not part of the free plan/);
  assert.doesNotMatch(slack + signIn + bot, /GitHub app|reminder|Slack AI/i);
  assert.match(webApp, /`browser_stale_ref`/);
  assert.match(webApp, /take a new snapshot each time/);
  assert.match(webApp, /"메시지 삭제\.\.\." \(with the dots\)/);
  assert.match(webApp, /\[role=dialog\]\[aria-label="메시지 삭제"\]/);
  assert.match(webApp, /`\.c-message_kit__background` and `\.c-message_kit__hover`/);
  assert.match(bot, /the threads left and why/);
  // The order of the steps is the safety: verify and fix links before the old thread is deleted.
  const move = bot.slice(bot.indexOf("## Move Claude's earlier posts to the bot"));
  const at = (text) => {
    const index = move.indexOf(text);
    assert.ok(index > 0, text);
    return index;
  };
  assert.ok(at('3. **Re-create one thread') < at('4. **Verify.**'));
  assert.ok(at('4. **Verify.**') < at('5. **Fix the links**'));
  assert.ok(at('5. **Fix the links**') < at('6. **Delete the old thread**'));
  assert.ok(at('6. **Delete the old thread**') < at('7. **Show the user that first thread**'));
  assert.match(webApp, /deleted here when they are moved to the bot/);
  assert.match(webApp, /shows "Sent using …" under it, and only those are Claude's/);
  assert.equal(JSON.parse(real.get('paseo/config.json')).daemon.relay.enabled, true);
  assert.equal(JSON.parse(real.get('claude/settings.json')).permissions.defaultMode, 'auto');
});

// --- A new PC

test('on a new PC every target is added, the content as it is; Codex CLI and Paseo are skipped', () => {
  const rows = plan(pc());
  assert.deepEqual(
    rows.map((row) => [row.id, row.action]),
    [
      ['rules:claude', 'add'],
      ['rules:codex', 'skip'],
      ['settings', 'add'],
      ['skill:demo', 'add'],
      ['agents-skills', 'skip'],
      ['paseo', 'skip'],
    ],
  );
  const rules = rowOf(rows, 'rules:claude');
  // Shown with `/`: Korean fonts draw `\` as ₩.
  assert.equal(rules.target, '~/.claude/CLAUDE.md');
  assert.equal(rules.apply.text, composeRules(content.get('claude/CLAUDE.md'), undefined));
  assert.deepEqual(rowOf(rows, 'skill:demo').apply.files, [
    ['SKILL.md', 'base <prefix>_develop\n'],
    ['references/notes.md', 'notes\n'],
  ]);
});

test('with Codex CLI the rules and skills get a copy for it too', () => {
  const rows = plan(pc({ codex: true }));
  assert.equal(rowOf(rows, 'rules:codex').action, 'add');
  assert.equal(rowOf(rows, 'rules:codex').target, '~/.codex/AGENTS.md');
  assert.equal(rowOf(rows, 'agents-skill:demo').action, 'add');
  assert.equal(rowOf(rows, 'agents-skill:demo').target, '~/.agents/skills/demo');
});

// --- The global rule file (whole, keeping AccountSwitch's own blocks)

test('a rule file AccountSwitch did not write is replaced with a backup, own blocks stay, the old Rhino note goes', () => {
  const machine = pc({ files: { [RULES]: `## 언어\n- 한국어\n\n${RHINO_NOTE}\n\n${OWN_NOTE}\n` } });
  const row = rowOf(plan(machine), 'rules:claude');
  assert.equal(row.action, 'replace');
  assert.match(row.detail, /백업/);
  assert.ok(row.apply.text.startsWith('# Global instructions'));
  assert.ok(row.apply.text.includes(OWN_NOTE), 'an own block is carried over');
  assert.doesNotMatch(row.apply.text, /Rhino tools/);
  assert.doesNotMatch(row.apply.text, /## 언어/);
});

test('a rule file AccountSwitch wrote: same, a new version, or the user changed it', () => {
  const written = composeRules(content.get('claude/CLAUDE.md'), undefined);
  const record = { 'rules:claude': ruleHash(written) };
  assert.equal(
    rowOf(plan(pc({ files: { [RULES]: written } }), { written: record }), 'rules:claude').action,
    'same',
  );
  // A Rhino note added since is no change by the user, and the next run removes it (#288).
  const withNote = `${written}\n${RHINO_NOTE}\n`;
  assert.equal(ruleHash(withNote), ruleHash(written));
  const sameContent = rowOf(
    plan(pc({ files: { [RULES]: withNote } }), { written: record }),
    'rules:claude',
  );
  assert.equal(sameContent.action, 'update');
  assert.equal(sameContent.apply.text, written);
  // The content has changed since: unchanged by the user, so a new version.
  const newer = new Map([...content, ['claude/CLAUDE.md', '# Global instructions\n\n## New\n']]);
  const planNewer = (machine, over) => planAiSettings(newer, machine.reader, prefs(over));
  const other = planNewer(pc({ files: { [RULES]: withNote } }), { written: record });
  assert.equal(rowOf(other, 'rules:claude').action, 'update');
  assert.doesNotMatch(rowOf(other, 'rules:claude').apply.text, /Rhino tools/);
  // Changed since by anyone: the shipped file still wins, and the row says it backs up first.
  // That holds whether or not the content moved on, so a local edit never stays unnoticed.
  for (const planOf of [planNewer, (machine, over) => plan(machine, over)]) {
    const edited = pc({ files: { [RULES]: `${written}\n## Mine\n\n${RHINO_NOTE}\n` } });
    const row = rowOf(planOf(edited, { written: record }), 'rules:claude');
    assert.equal(row.action, 'replace');
    assert.match(row.detail, /고쳐져 있어서 백업한 뒤 바꿉니다/);
    assert.doesNotMatch(row.apply.text, /## Mine/);
    assert.doesNotMatch(row.apply.text, /Rhino tools/);
  }
});

test('a rule file that is not plain UTF-8 is left alone', () => {
  const machine = pc();
  machine.store.set(RULES, Buffer.from([0xff, 0xfe, 0x23, 0x00]));
  const row = rowOf(plan(machine), 'rules:claude');
  assert.equal(row.action, 'skip');
  assert.equal(row.apply, undefined);
});

// --- settings.json

test('settings: what is missing is added, and every value that is there stays', () => {
  const current = { model: 'sonnet', permissions: { allow: ['Bash(git *)'] }, hooks: { x: 1 } };
  const fill = mergeSettings(current, JSON.parse(content.get('claude/settings.json')));
  assert.deepEqual(fill.changed, ['permissions.defaultMode']);
  assert.equal(fill.result.model, 'sonnet');
  assert.deepEqual(fill.result.permissions.allow, ['Bash(git *)']);
  assert.deepEqual(fill.result.hooks, { x: 1 });
});

test('settings: a retired key still at its shipped value is removed, one set otherwise stays', () => {
  const shipped = JSON.stringify({
    model: 'x',
    permissions: { defaultMode: 'plan' },
    advisorModel: 'opus',
    skipWorkflowUsageWarning: true,
  });
  const row = rowOf(plan(pc({ files: { [SETTINGS]: shipped } })), 'settings');
  assert.equal(row.action, 'fill');
  assert.match(row.detail, /advisorModel 빼기/);
  assert.match(row.detail, /skipWorkflowUsageWarning 빼기/);
  const after = JSON.parse(row.apply.text);
  assert.equal('advisorModel' in after, false);
  assert.equal('skipWorkflowUsageWarning' in after, false);
  assert.equal(after.model, 'x');
  const mine = JSON.stringify({
    model: 'x',
    permissions: { defaultMode: 'plan' },
    advisorModel: 'fable',
    skipWorkflowUsageWarning: false,
  });
  assert.equal(rowOf(plan(pc({ files: { [SETTINGS]: mine } })), 'settings').action, 'same');
});

test('settings: a 1M model window alone needs a backed-up change just once', async () => {
  const keep = {
    sonnet: { autoCompactWindow: 500000 },
    haiku: { autoCompactWindow: 'auto' },
    other: { autoCompactWindow: '1000000' },
    empty: {},
  };
  const before = JSON.stringify({
    ...JSON.parse(content.get('claude/settings.json')),
    autoCompactWindow: 300000,
    modelSettings: {
      opus: { autoCompactWindow: 1000000, effortLevel: 'high' },
      'model.1': { autoCompactWindow: 1000000 },
      ...keep,
    },
  });
  const machine = pc({ files: { [SETTINGS]: before } });
  const row = rowOf(plan(machine), 'settings');
  assert.equal(row.action, 'fill');
  assert.match(row.detail, /modelSettings\.opus\.autoCompactWindow 빼기/);
  const out = writer(machine);
  await applyAiSettings([row], out, placesOf('win32', HOME), HOME, {});
  assert.equal(machine.store.get(`${out.backupFolder}\\claude\\settings.json`).toString(), before);
  const after = JSON.parse(machine.store.get(SETTINGS).toString());
  assert.equal(after.autoCompactWindow, 300000);
  assert.deepEqual(after.modelSettings, { opus: { effortLevel: 'high' }, ...keep });
  assert.equal(rowOf(plan(machine), 'settings').action, 'same');
});

test('settings: the merged top-level window decides whether to remove model windows', () => {
  const ours = new Map(content).set('claude/settings.json', '{"autoCompactWindow":300000}');
  const modelSettings = { opus: { autoCompactWindow: 1000000 } };
  const settings = (autoCompactWindow) => {
    const before = JSON.stringify({ autoCompactWindow, modelSettings });
    const machine = pc({ files: { [SETTINGS]: before } });
    return rowOf(planAiSettings(ours, machine.reader, prefs()), 'settings');
  };
  const after = JSON.parse(settings().apply.text);
  assert.equal(after.autoCompactWindow, 300000);
  assert.equal(after.modelSettings.opus, undefined);
  assert.equal(settings(400000).action, 'same');
  assert.equal(settings('auto').action, 'same');
});

test('the shipped settings turn the advisor off, keep the workflow warning and compact at 300k', () => {
  const real = JSON.parse(loadAiContent().get('claude/settings.json'));
  assert.equal(real.autoCompactWindow, 300000);
  assert.equal(real.syncClaudeAiPlugins, false);
  for (const key of Object.keys(RETIRED_SETTINGS)) assert.equal(key in real, false, key);
});

test('the settings row keeps the file indentation, and a file that is not JSON is skipped', () => {
  const machine = pc({ files: { [SETTINGS]: '{\n    "theme": "dark"\n}\n' } });
  const row = rowOf(plan(machine), 'settings');
  assert.equal(row.action, 'fill');
  assert.match(row.apply.text, /^\{\n {4}"theme": "dark"/);
  assert.match(row.detail, /model/);
  assert.equal(rowOf(plan(pc({ files: { [SETTINGS]: '{ not json' } })), 'settings').action, 'skip');
  const same = pc({
    files: { [SETTINGS]: JSON.stringify({ model: 'x', permissions: { defaultMode: 'plan' } }) },
  });
  assert.equal(rowOf(plan(same), 'settings').action, 'same');
});

// --- Skills

function skillOnDisk(files, manifest = true, folder = `${SKILLS}\\demo`) {
  const entries = Object.fromEntries(
    Object.entries(files).map(([relative, text]) => [
      `${folder}\\${relative.replaceAll('/', '\\')}`,
      text,
    ]),
  );
  if (manifest)
    entries[`${folder}\\${SKILL_MANIFEST}`] = JSON.stringify({
      version: 1,
      files: Object.fromEntries(
        Object.entries(files).map(([relative, text]) => [relative, sha256(text)]),
      ),
    });
  return entries;
}

test('a skill AccountSwitch wrote and nobody changed: the same, or a new version', () => {
  const current = { 'SKILL.md': 'base <prefix>_develop\n', 'references/notes.md': 'notes\n' };
  assert.equal(rowOf(plan(pc({ files: skillOnDisk(current) })), 'skill:demo').action, 'same');
  const older = { 'SKILL.md': 'an older version\n', 'references/notes.md': 'notes\n' };
  assert.equal(rowOf(plan(pc({ files: skillOnDisk(older) })), 'skill:demo').action, 'update');
});

test('a shipped skill that was changed, or one of its name from elsewhere, is backed up and replaced', () => {
  const edited = skillOnDisk({
    'SKILL.md': 'base <prefix>_develop\n',
    'references/notes.md': 'notes\n',
  });
  edited[`${SKILLS}\\demo\\SKILL.md`] = 'my own edit\n';
  const foreign = skillOnDisk({ 'SKILL.md': 'someone else\n' }, false);
  for (const files of [edited, foreign]) {
    const row = rowOf(plan(pc({ files })), 'skill:demo');
    assert.equal(row.action, 'replace');
    assert.match(row.detail, /백업한 뒤 바꿉니다/);
    assert.deepEqual(
      row.apply.files.map(([relative]) => relative),
      ['SKILL.md', 'references/notes.md'],
    );
  }
});

test('a skill folder whose name is not a shipped skill is never planned, read or written', async () => {
  const mine = `${SKILLS}\\my-own\\SKILL.md`;
  const theirs = `${SKILLS}\\another-tool\\${SKILL_MANIFEST}`;
  const machine = pc({ files: { [mine]: 'my own skill\n', [theirs]: '{"version":1,"files":{}}' } });
  const read = [];
  const reader = { ...machine.reader, read: (path) => (read.push(path), machine.store.get(path)) };
  const rows = planAiSettings(content, reader, prefs());
  // Only the shipped names are rows: nothing lists the other folders, as changed or otherwise.
  assert.deepEqual(
    rows.filter((row) => row.part === 'skill').map((row) => row.id),
    ['skill:demo', 'agents-skills'],
  );
  assert.ok(!read.some((path) => /my-own|another-tool/.test(path)), read.join('\n'));
  assert.doesNotMatch(planSummary(rows), /my-own|another-tool/);
  const out = writer(machine);
  await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, {});
  assert.equal(machine.store.get(mine).toString(), 'my own skill\n');
  assert.equal(machine.store.get(theirs).toString(), '{"version":1,"files":{}}');
  const touched = [...machine.store.keys()].filter((path) => /my-own|another-tool/.test(path));
  assert.deepEqual(touched, [mine, theirs], 'not even a backup copy');
});

// --- Renamed skills (#307)

const renamed = new Map([['claude/skills/app-control/SKILL.md', 'new\n']]);
const former = `${SKILLS}\\mcp-in-project`;
const oldFiles = { 'SKILL.md': 'old\n', 'scripts/add.mjs': 'script\n' };

test('a skill rename backs up both old folders and removes only unchanged managed files', async () => {
  const agents = `${HOME}\\.agents\\skills\\mcp-in-project`;
  const machine = pc({
    codex: true,
    files: {
      ...skillOnDisk(oldFiles, true, former),
      ...skillOnDisk(oldFiles, true, agents),
      [`${agents}\\SKILL.md`]: 'my edit\n',
      [`${agents}\\mine.md`]: 'my file\n',
    },
  });
  const rows = () => planAiSettings(renamed, machine.reader, prefs());
  const first = rows();
  assert.equal(rowOf(first, 'skill:app-control').action, 'update');
  machine.store.set(`${agents}\\scripts\\add.mjs`, Buffer.from('late edit\n'));
  const out = writer(machine);
  const removed = [];
  out.removeEmptyFolder = (path) => {
    if (!machine.reader.exists(path)) removed.push(path);
  };
  const outcome = await applyAiSettings(first, out, placesOf('win32', HOME), HOME, {});
  assert.deepEqual(outcome.failed, []);
  assert.deepEqual(removed, [`${former}\\scripts`, former]);
  assert.ok(!machine.reader.exists(former));
  assert.equal(machine.store.get(`${agents}\\SKILL.md`).toString(), 'my edit\n');
  assert.equal(machine.store.get(`${agents}\\scripts\\add.mjs`).toString(), 'late edit\n');
  assert.equal(machine.store.get(`${agents}\\mine.md`).toString(), 'my file\n');
  for (const root of ['claude', 'agents']) {
    assert.ok(machine.store.has(`${HOME}\\.${root}\\skills\\app-control\\SKILL.md`));
    assert.ok(machine.store.has(`${out.backupFolder}\\${root}\\skills\\mcp-in-project\\SKILL.md`));
  }
  assert.equal(rowOf(rows(), 'skill:app-control').action, 'same');
  assert.equal(rowOf(rows(), 'agents-skill:app-control').action, 'same');
});

test('a rename retries cleanup after a failed backup and ignores an unmanaged old folder', async () => {
  const machine = pc({
    files: {
      ...skillOnDisk(oldFiles, true, former),
      ...skillOnDisk({ 'SKILL.md': 'new\n' }, true, `${SKILLS}\\app-control`),
    },
  });
  const rows = () => planAiSettings(renamed, machine.reader, prefs());
  const out = writer(machine, [], { failCopy: (path) => path.startsWith(former) });
  const outcome = await applyAiSettings(rows(), out, placesOf('win32', HOME), HOME, {});
  assert.equal(outcome.failed[0].id, 'skill:app-control');
  assert.ok(machine.store.has(`${former}\\SKILL.md`));
  assert.equal(rowOf(rows(), 'skill:app-control').action, 'update');
  machine.store.delete(`${former}\\${SKILL_MANIFEST}`);
  assert.equal(rowOf(rows(), 'skill:app-control').action, 'same');
});

// --- Old files of ours (#261)

const SKILL_NOW = { 'SKILL.md': 'base <prefix>_develop\n', 'references/notes.md': 'notes\n' };
const DEMO = `${SKILLS}\\demo`;

async function applied(machine) {
  const out = writer(machine);
  const rows = plan(machine);
  const outcome = await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, {});
  assert.deepEqual(outcome.failed, []);
  return { out, rows };
}

test('a file of ours that the content dropped is backed up and removed, also when nothing else changed', async () => {
  const machine = pc({ files: skillOnDisk({ ...SKILL_NOW, 'scripts/old_name.js': 'old\n' }) });
  machine.store.set(`${DEMO}\\scripts\\mine.js`, Buffer.from('my own\n'));
  assert.equal(rowOf(plan(machine), 'skill:demo').action, 'update');
  const { out } = await applied(machine);
  assert.ok(!machine.store.has(`${DEMO}\\scripts\\old_name.js`));
  assert.equal(
    machine.store.get(`${out.backupFolder}\\claude\\skills\\demo\\scripts\\old_name.js`).toString(),
    'old\n',
  );
  assert.equal(machine.store.get(`${DEMO}\\scripts\\mine.js`).toString(), 'my own\n');
  assert.ok(out.lines.includes('지움: ~/.claude/skills/demo/scripts/old_name.js'));
  assert.equal(rowOf(plan(machine), 'skill:demo').action, 'same');
});

test('an old file of ours that was changed stays, and so does one changed after the plan', async () => {
  const old = `${DEMO}\\old.md`;
  const changed = pc({ files: skillOnDisk({ ...SKILL_NOW, 'old.md': 'old\n' }) });
  changed.store.set(old, Buffer.from('old, and mine\n'));
  await applied(changed);
  assert.equal(changed.store.get(old).toString(), 'old, and mine\n');
  assert.equal(rowOf(plan(changed), 'skill:demo').action, 'same');

  const late = pc({ files: skillOnDisk({ ...SKILL_NOW, 'old.md': 'old\n' }) });
  const rows = plan(late);
  late.store.set(old, Buffer.from('changed meanwhile\n'));
  await applyAiSettings(rows, writer(late), placesOf('win32', HOME), HOME, {});
  assert.equal(late.store.get(old).toString(), 'changed meanwhile\n');
});

test('nothing is removed when the backup fails', async () => {
  const machine = pc({ files: skillOnDisk({ ...SKILL_NOW, 'old.md': 'old\n' }) });
  const out = writer(machine, [], { failCopy: (from) => from.endsWith('old.md') });
  const outcome = await applyAiSettings(plan(machine), out, placesOf('win32', HOME), HOME, {});
  assert.deepEqual(
    outcome.failed.map((failed) => failed.id),
    ['skill:demo'],
  );
  assert.ok(machine.store.has(`${DEMO}\\old.md`));
});

test('a rename that only changes case, and a manifest path outside the folder, remove nothing', () => {
  const files = skillOnDisk(SKILL_NOW);
  files[`${DEMO}\\skill.md`] = SKILL_NOW['SKILL.md'];
  files[`${SKILLS}\\other.md`] = 'x\n';
  const manifest = JSON.parse(files[`${DEMO}\\${SKILL_MANIFEST}`]);
  manifest.files['skill.md'] = sha256(SKILL_NOW['SKILL.md']);
  manifest.files['../other.md'] = sha256('x\n');
  files[`${DEMO}\\${SKILL_MANIFEST}`] = JSON.stringify(manifest);
  const { reader } = pc({ files });
  // As Windows would read it: the path outside the folder is found.
  const read = (path) => reader.read(win32.normalize(path));
  const row = rowOf(planAiSettings(content, { ...reader, read }, prefs()), 'skill:demo');
  assert.deepEqual(row.apply?.stale ?? [], []);
});

test('a file 0.3.30 left behind is known by its released hash, in both skill folders', async (t) => {
  RETIRED_SKILL_FILES.demo = { 'left_behind.js': [sha256('v1\n'), sha256('v2\n')] };
  t.after(() => delete RETIRED_SKILL_FILES.demo);
  const files = {};
  for (const [path, text] of Object.entries(skillOnDisk(SKILL_NOW))) {
    files[path] = text;
    files[path.replace('\\.claude\\', '\\.agents\\')] = text;
  }
  const codexCopy = `${HOME}\\.agents\\skills\\demo\\left_behind.js`;
  files[`${DEMO}\\left_behind.js`] = 'v1\n';
  files[codexCopy] = 'v2\n';
  const machine = pc({ files, codex: true });
  await applied(machine);
  assert.ok(!machine.store.has(`${DEMO}\\left_behind.js`));
  assert.ok(!machine.store.has(codexCopy));
  // The same name with other content is the user's.
  machine.store.set(codexCopy, Buffer.from('mine\n'));
  assert.equal(rowOf(plan(machine), 'agents-skill:demo').action, 'same');
});

test('the list of retired skill files names only shipped skills and no file they still have', () => {
  const real = loadAiContent();
  for (const [name, files] of Object.entries(RETIRED_SKILL_FILES)) {
    assert.ok(real.has(`claude/skills/${name}/SKILL.md`), name);
    for (const [relative, hashes] of Object.entries(files)) {
      assert.ok(!real.has(`claude/skills/${name}/${relative}`), relative);
      for (const hash of hashes) assert.match(hash, /^[0-9a-f]{64}$/);
    }
  }
});

// --- Paseo

test('Paseo: only what is not set, and its providers map merged and set whole', () => {
  const config = {
    daemon: { relay: { enabled: false } },
    agents: { providers: { mine: { enabled: true } } },
  };
  const fill = rowOf(plan(pc({ paseo: { kind: 'ok', config } })), 'paseo');
  assert.equal(fill.action, 'fill');
  assert.deepEqual(fill.apply.sets, [
    // The user's own provider stays beside the one the content turns off.
    { path: 'agents.providers', value: { mine: { enabled: true }, muse: { enabled: false } } },
    { path: 'daemon.browserTools.enabled', value: true },
    { path: 'agents.resumeOnStartup', value: true },
  ]);
  // A relay set to off (by the user or an earlier version) stays off.
  assert.ok(!fill.apply.sets.some((set) => set.path === 'daemon.relay.enabled'));
  assert.equal(rowOf(plan(pc({ paseo: { kind: 'unreadable' } })), 'paseo').action, 'skip');
});

test("Paseo's CLI runs as Paseo.exe in Node mode, never through its .cmd", () => {
  const folder = 'C:\\Program Files\\Paseo';
  const runner = `${folder}\\resources\\app.asar.unpacked\\dist\\daemon\\node-entrypoint-runner.js`;
  const present = new Set([`${folder}\\Paseo.exe`, runner]);
  const cli = paseoCli({
    platform: 'win32',
    env: {},
    home: HOME,
    exists: (path) => present.has(path),
  });
  const request = cli(['daemon', 'config', 'get', '--json']);
  assert.equal(request.program, `${folder}\\Paseo.exe`);
  assert.deepEqual(request.args.slice(-4), ['daemon', 'config', 'get', '--json']);
  assert.equal(request.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(
    paseoCli({ platform: 'win32', env: {}, home: HOME, exists: () => false }),
    undefined,
  );
  const mac = paseoCli({
    platform: 'darwin',
    env: {},
    home: '/Users/tester',
    exists: (path) => path === '/Applications/Paseo.app/Contents/Resources/bin/paseo',
  });
  assert.equal(mac(['reload']).program, '/Applications/Paseo.app/Contents/Resources/bin/paseo');
});

// --- Applying

function writer(machine, calls = [], { failCopy } = {}) {
  const lines = [];
  return {
    lines,
    calls,
    read: (path) => machine.store.get(path),
    write: (path, data) => machine.store.set(path, Buffer.from(data)),
    copy: (from, to) => {
      if (failCopy?.(from)) throw new Error('disk full');
      machine.store.set(to, machine.store.get(from));
    },
    remove: (path) => machine.store.delete(path),
    removeEmptyFolder: () => {},
    exists: machine.reader.exists,
    filesUnder: (folder) =>
      [...machine.store.keys()]
        .filter((path) => path.startsWith(folder + '\\'))
        .map((path) => path.slice(folder.length + 1).replaceAll('\\', '/')),
    // A pretend Paseo that keeps what it is set to, as `paseo daemon config set` does.
    paseo: async (args) => {
      calls.push(args);
      if (args[2] === 'set' && machine.reader.paseo.kind === 'ok') {
        const keys = args[3].split('.');
        let at = machine.reader.paseo.config;
        for (const key of keys.slice(0, -1)) at = at[key] ??= {};
        at[keys.at(-1)] = JSON.parse(args[4]);
      }
      return { code: 0 };
    },
    log: (line) => lines.push(line),
    backupFolder: `${HOME}\\.claude\\backups\\accountswitch-ai-settings-x`,
  };
}

test('applying backs up what it replaces, writes, records the rule hash and the skill manifest', async () => {
  const machine = pc({
    files: { [RULES]: `## 언어\n\n${RHINO_NOTE}\n`, [SETTINGS]: '{"theme":"dark"}' },
    paseo: { kind: 'ok', config: {} },
  });
  const rows = plan(machine);
  const out = writer(machine);
  const outcome = await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, {});
  const backup = out.backupFolder;
  assert.equal(
    machine.store.get(`${backup}\\claude\\CLAUDE.md`).toString(),
    `## 언어\n\n${RHINO_NOTE}\n`,
  );
  assert.equal(
    machine.store.get(`${backup}\\claude\\settings.json`).toString(),
    '{"theme":"dark"}',
  );
  assert.doesNotMatch(machine.store.get(RULES).toString(), /Rhino tools/);
  assert.equal(outcome.written['rules:claude'], ruleHash(machine.store.get(RULES).toString()));
  const manifest = JSON.parse(machine.store.get(`${SKILLS}\\demo\\${SKILL_MANIFEST}`).toString());
  assert.equal(manifest.files['SKILL.md'], sha256('base <prefix>_develop\n'));
  assert.equal(JSON.parse(machine.store.get(SETTINGS).toString()).theme, 'dark');
  // Paseo: each set as JSON, then a reload.
  assert.deepEqual(out.calls.at(-1), ['reload']);
  assert.ok(
    out.calls.some((args) => args.join(' ') === 'daemon config set daemon.relay.enabled true'),
  );
  assert.deepEqual(outcome.failed, []);
  assert.ok(outcome.backedUp);
  // Afterwards the plan has nothing left to do.
  const again = planAiSettings(content, machine.reader, prefs({ written: outcome.written }));
  const settled = again.map((row) => [row.id, row.action]);
  assert.deepEqual(pendingRows(again), [], JSON.stringify(settled));
});

test('a row whose backup fails writes nothing, and the others still go ahead', async () => {
  const machine = pc({ files: { [RULES]: 'mine\n' } });
  const out = writer(machine, [], { failCopy: (from) => from === RULES });
  const outcome = await applyAiSettings(plan(machine), out, placesOf('win32', HOME), HOME, {});
  assert.equal(machine.store.get(RULES).toString(), 'mine\n');
  assert.deepEqual(
    outcome.failed.map((failed) => failed.id),
    ['rules:claude'],
  );
  assert.ok(outcome.done.includes('settings'));
});

test('what was changed is backed up and replaced, and the row says which before and after the press', async () => {
  const written = composeRules(content.get('claude/CLAUDE.md'), undefined);
  const record = { 'rules:claude': ruleHash(written) };
  const mine = `${written}\n## Mine\n`;
  const files = { [RULES]: mine, [SETTINGS]: '{"theme":"dark","model":"sonnet"}' };
  files[`${SKILLS}\\demo\\SKILL.md`] = 'someone else\n';
  files[`${SKILLS}\\demo\\extra.md`] = 'a file of their own\n';
  const machine = pc({ files });
  const rows = plan(machine, { written: record });
  assert.deepEqual(
    rows.filter((row) => row.action === 'replace').map((row) => row.id),
    ['rules:claude', 'skill:demo'],
  );
  // Before the press: the rows found changed are named, with the backup.
  assert.equal(
    planSummary(rows),
    '채워 넣기 1개. ' +
      '고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 demo)는 백업한 뒤 새 버전으로 바꿉니다.',
  );
  // Where the backups go is the line's tooltip (#217).
  assert.equal(planDetail(rows), '바꾸는 파일은 먼저 ~/.claude/backups/ 에 백업합니다.');
  const out = writer(machine);
  const outcome = await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, record);
  assert.deepEqual(outcome.done, ['rules:claude', 'settings', 'skill:demo']);
  // The shipped version is in place, and what was found is whole in the backup.
  assert.equal(machine.store.get(RULES).toString(), written);
  assert.equal(
    machine.store.get(`${SKILLS}\\demo\\SKILL.md`).toString(),
    'base <prefix>_develop\n',
  );
  const backup = out.backupFolder;
  assert.equal(machine.store.get(`${backup}\\claude\\CLAUDE.md`).toString(), mine);
  assert.equal(
    machine.store.get(`${backup}\\claude\\skills\\demo\\SKILL.md`).toString(),
    'someone else\n',
  );
  assert.equal(
    machine.store.get(`${backup}\\claude\\skills\\demo\\extra.md`).toString(),
    'a file of their own\n',
  );
  // A file of the folder that the content does not have stays where it was.
  assert.equal(machine.store.get(`${SKILLS}\\demo\\extra.md`).toString(), 'a file of their own\n');
  // The settings file only got what it lacked: a value that was set is never overwritten.
  const settings = JSON.parse(machine.store.get(SETTINGS).toString());
  assert.deepEqual([settings.theme, settings.model], ['dark', 'sonnet']);
  assert.equal(settings.permissions.defaultMode, 'auto');
  // After it: which were found changed, that they were backed up and replaced, and where.
  assert.equal(
    resultSummary(rows, outcome.done, '~/.claude/backups/accountswitch-ai-settings-x'),
    '채워 넣기 1개(Claude 설정). ' +
      '고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 demo)는 백업한 뒤 새 버전으로 바꿨습니다. ' +
      '백업은 ~/.claude/backups/accountswitch-ai-settings-x 에 있습니다.',
  );
  // Settled: nothing is left to press and nothing to say.
  const after = plan(machine, { written: outcome.written });
  assert.deepEqual(pendingRows(after), []);
  assert.equal(planSummary(after), undefined);
});

test('the summaries: a new PC names no file, a rule file of the user’s own is named, nothing to do says nothing', () => {
  const fresh = plan(pc());
  // New things replace nothing, so no backup is promised and no name is listed.
  assert.equal(planSummary(fresh), '새로 넣기 3개.');
  assert.equal(planDetail(fresh), undefined);
  assert.equal(
    resultSummary(fresh, ['rules:claude', 'settings', 'skill:demo'], undefined),
    '새로 넣기 3개.',
  );
  const own = plan(pc({ files: { [RULES]: 'mine\n' } }));
  assert.equal(
    planSummary(own),
    '새로 넣기 2개. 고쳐져 있거나 따로 있던 1개(전체 규칙)는 백업한 뒤 새 버전으로 바꿉니다.',
  );
  assert.equal(planSummary(fresh.map((row) => ({ ...row, action: 'same' }))), undefined);
  assert.equal(resultSummary(fresh, [], undefined), '');
});

// --- Saved choices and the catalog

test('saved choices that cannot be read count as nothing saved', () => {
  assert.deepEqual(parsePrefs(undefined), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs(Buffer.from('{ broken')), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs(Buffer.from('null')), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs(Buffer.from('{"written":[1]}')), DEFAULT_PREFS);
});

test('a file saved by an earlier version reads cleanly: prefix, 바꾸기 and kept rows are dropped (#83, #114)', () => {
  const hash = ruleHash('x');
  const prefsRead = parsePrefs(
    Buffer.from(
      JSON.stringify({
        version: 1,
        branchPrefix: 'team',
        mode: 'replace',
        keep: ['rules:claude', 1],
        written: { 'rules:claude': hash, bad: 1 },
      }),
    ),
  );
  // Only what was written is read; the next write holds nothing else.
  assert.deepEqual(prefsRead, { written: { 'rules:claude': hash } });
  assert.deepEqual(JSON.parse(prefsText(prefsRead)), {
    version: 1,
    written: { 'rules:claude': hash },
  });
  // Something handed more than that still writes only that.
  assert.doesNotMatch(prefsText({ ...prefsRead, mode: 'replace', keep: ['x'] }), /mode|keep/);
});

test('macOS and Windows both get the AI work settings, last in the catalog', () => {
  assert.equal(catalogFor('darwin').items.at(-1).id, 'ai-settings');
  assert.equal(catalogFor('darwin').groups.at(-1).id, 'ai');
  assert.equal(catalogFor('win32').items.length, catalog.items.length);
  assert.deepEqual(catalogFor('linux').items, []);
  const item = catalog.items.find((entry) => entry.id === 'ai-settings');
  assert.deepEqual(item.platforms, ['win32', 'darwin']);
  assert.equal(catalog.groups.find((group) => group.id === 'ai').optional, true);
});

test('on macOS the places are under the home folder with forward slashes', () => {
  const places = placesOf('darwin', '/Users/tester');
  assert.equal(places.rules, posix.join('/Users/tester', '.claude', 'CLAUDE.md'));
  assert.equal(places.show(places.agentsSkills), '~/.agents/skills');
  assert.equal(placesOf('win32', HOME).rules, win32.join(HOME, '.claude', 'CLAUDE.md'));
  assert.equal(placesOf('win32', HOME, 'D:\\paseo').paseoConfig, 'D:\\paseo\\config.json');
});

// --- Through the runner, on the pretend PC of the install tests

test('a run applies the saved choices, backs up, records what it wrote, and then checks installed', () =>
  withRunner({}, async ({ runner, pc, directory }) => {
    pc.check.dataDirectory = directory;
    const prefsPath = join(directory, 'ai-settings.json');
    pc.files.store.set(
      prefsPath,
      // A file saved before #83 still names a prefix; it is ignored and then dropped.
      Buffer.from(JSON.stringify({ branchPrefix: 'team', mode: 'fill' })),
    );
    pc.files.store.set(RULES, Buffer.from('## 언어\n- 한국어\n'));
    runner.start({ items: ['ai-settings'], mode: 'check' });
    await runner.settled();
    const item = itemOf(runner.progress(), 'ai-settings');
    assert.equal(item.status, 'done', JSON.stringify(item));
    // The result on the row: what went in, what was replaced, and where its backup is.
    assert.match(
      item.message,
      /^새로 넣기 \d+개\. 고쳐져 있거나 따로 있던 1개\(전체 규칙\)는 백업한 뒤 새 버전으로 바꿨습니다\. /,
    );
    assert.match(
      item.message,
      /백업은 ~\/\.claude\/backups\/accountswitch-ai-settings-\d{8}-\d{6} 에 있습니다\.$/,
    );
    const rules = pc.files.store.get(RULES).toString();
    assert.match(rules, /<prefix>_develop/);
    assert.doesNotMatch(rules, /team_develop|branchPrefix|## 언어/);
    const backups = [...pc.files.store.keys()].filter((path) =>
      path.includes('accountswitch-ai-settings-'),
    );
    const backupOfRules = backups.find((path) => path.endsWith('\\claude\\CLAUDE.md'));
    assert.ok(backupOfRules, backups.join('\n'));
    assert.equal(pc.files.store.get(backupOfRules).toString(), '## 언어\n- 한국어\n');
    const saved = JSON.parse(pc.files.store.get(prefsPath).toString());
    assert.equal(saved.written['rules:claude'], ruleHash(rules));
    assert.deepEqual(Object.keys(saved), ['version', 'written']);
    assert.ok(pc.files.store.has(`${SKILLS}\\paseo-workflow\\SKILL.md`));
    // Nothing of Paseo or Codex ran: neither is on this pretend PC.
    assert.equal(pc.calls.filter((call) => /Paseo\.exe$/i.test(call.program)).length, 0);
  }));

test('with nothing saved one run does it all: nothing is chosen or typed first', () =>
  withRunner({}, async ({ runner, pc, directory }) => {
    pc.check.dataDirectory = directory;
    runner.start({ items: ['ai-settings'], mode: 'check' });
    await runner.settled();
    const item = itemOf(runner.progress(), 'ai-settings');
    assert.equal(item.status, 'done', JSON.stringify(item));
    assert.equal(
      pc.files.store.get(RULES).toString(),
      composeRules(loadAiContent().get('claude/CLAUDE.md'), undefined),
    );
    // Everything was new, so nothing was backed up and the row says only what went in.
    assert.match(item.message, /^새로 넣기 \d+개\.$/);
    const saved = JSON.parse(pc.files.store.get(join(directory, 'ai-settings.json')).toString());
    assert.deepEqual(Object.keys(saved), ['version', 'written']);
  }));

test('a Codex CLI installed earlier in the same run gets its rules and skills (#216)', () =>
  withRunner(
    {
      present: [
        'C:\\Program Files\\nodejs\\node.exe',
        'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
      ],
      on: (request, name, pc) => {
        if (name === 'node' && request.args.includes('@openai/codex'))
          pc.add(`${HOME}\\AppData\\Roaming\\npm\\codex.cmd`);
        return undefined;
      },
    },
    async ({ runner, pc, directory }) => {
      pc.check.dataDirectory = directory;
      // Applied once without Codex CLI, so the item is installed when the next run starts.
      runner.start({ items: ['ai-settings'], mode: 'check' });
      await runner.settled();
      assert.equal(pc.files.store.has(AGENTS), false);
      runner.start({ items: ['codex', 'ai-settings'], mode: 'check' });
      await runner.settled();
      const run = runner.progress();
      assert.equal(itemOf(run, 'codex').status, 'done', JSON.stringify(run.items));
      assert.equal(itemOf(run, 'ai-settings').status, 'done', JSON.stringify(run.items));
      assert.ok(pc.files.store.has(AGENTS));
      assert.ok(pc.files.store.has(`${HOME}\\.agents\\skills\\paseo-workflow\\SKILL.md`));
    },
  ));

test('a PC that saved a mode and kept rows runs like any other, and the saved choices are gone (#114)', () =>
  withRunner(
    { present: [`${SKILLS}\\paseo-workflow\\SKILL.md`] },
    async ({ runner, pc, directory }) => {
      pc.check.dataDirectory = directory;
      const prefsPath = join(directory, 'ai-settings.json');
      const written = composeRules(loadAiContent().get('claude/CLAUDE.md'), undefined);
      const mine = `${written}\n## Mine\n`;
      pc.files.store.set(RULES, Buffer.from(mine));
      pc.files.store.set(`${SKILLS}\\paseo-workflow\\SKILL.md`, Buffer.from('my own skill\n'));
      pc.files.store.set(
        prefsPath,
        Buffer.from(
          JSON.stringify({
            version: 1,
            mode: 'fill',
            // A row kept by hand under the earlier version: no longer a thing, so it installs.
            keep: ['skill:progress-report'],
            written: { 'rules:claude': ruleHash(written) },
          }),
        ),
      );
      runner.start({ items: ['ai-settings'], mode: 'check' });
      await runner.settled();
      const item = itemOf(runner.progress(), 'ai-settings');
      assert.equal(item.status, 'done', JSON.stringify(item));
      // Both were found changed: replaced by the shipped version, and the row says so with the backup.
      assert.equal(pc.files.store.get(RULES).toString(), written);
      assert.notEqual(
        pc.files.store.get(`${SKILLS}\\paseo-workflow\\SKILL.md`).toString(),
        'my own skill\n',
      );
      assert.match(
        item.message,
        /고쳐져 있거나 따로 있던 2개\(전체 규칙, 스킬 paseo-workflow\)는 백업한 뒤 새 버전으로 바꿨습니다\. 백업은 ~\/\.claude\/backups\/accountswitch-ai-settings-\d{8}-\d{6} 에 있습니다\.$/,
      );
      const backups = [...pc.files.store.keys()].filter((path) =>
        path.includes('accountswitch-ai-settings-'),
      );
      const of = (end) => pc.files.store.get(backups.find((path) => path.endsWith(end))).toString();
      assert.equal(of('\\claude\\CLAUDE.md'), mine);
      assert.equal(of('\\paseo-workflow\\SKILL.md'), 'my own skill\n');
      assert.ok(pc.files.store.has(`${SKILLS}\\progress-report\\SKILL.md`));
      const saved = JSON.parse(pc.files.store.get(prefsPath).toString());
      assert.deepEqual(Object.keys(saved), ['version', 'written']);
    },
  ));

// --- A PC that applied the settings before #83, with a prefix

/** What the earlier version wrote: the content of then, with the prefix `team` filled in. */
const OLD_RULES =
  '# Global instructions\n\n## Branches\n- `team` is the suggestion for a new project.\n- `team_develop`\n';
const OLD_SKILL = 'A project that names none uses `team`.\n';

function oldPc({ rules = OLD_RULES, skill = OLD_SKILL } = {}) {
  const folder = `${SKILLS}\\demo`;
  return pc({
    files: {
      [RULES]: `${rules}\n${RHINO_NOTE}\n`,
      [`${folder}\\SKILL.md`]: skill,
      [`${folder}\\references\\notes.md`]: 'notes\n',
      [`${folder}\\${SKILL_MANIFEST}`]: JSON.stringify({
        version: 1,
        files: { 'SKILL.md': sha256(OLD_SKILL), 'references/notes.md': sha256('notes\n') },
      }),
    },
  });
}
/** Its `ai-settings.json`, as that version saved it. */
const oldPrefs = () =>
  parsePrefs(
    Buffer.from(
      JSON.stringify({
        version: 1,
        branchPrefix: 'team',
        mode: 'fill',
        keep: [],
        written: { 'rules:claude': ruleHash(composeRules(OLD_RULES, undefined)) },
      }),
    ),
  );

test('applying again after #83 replaces the old prefix text and drops the saved prefix', async () => {
  const machine = oldPc();
  const saved = oldPrefs();
  assert.equal('branchPrefix' in saved, false);
  const rows = planAiSettings(content, machine.reader, saved);
  // Written by AccountSwitch and not changed since: a new version.
  assert.equal(rowOf(rows, 'rules:claude').action, 'update');
  assert.equal(rowOf(rows, 'skill:demo').action, 'update');
  const outcome = await applyAiSettings(
    rows,
    writer(machine),
    placesOf('win32', HOME),
    HOME,
    saved.written,
  );
  assert.deepEqual(outcome.failed, []);
  const rules = machine.store.get(RULES).toString();
  assert.doesNotMatch(rules, /team/);
  assert.match(rules, /`<prefix>_develop`/);
  assert.doesNotMatch(rules, /Rhino tools/, 'the retired Rhino note is gone');
  assert.equal(
    machine.store.get(`${SKILLS}\\demo\\SKILL.md`).toString(),
    'base <prefix>_develop\n',
  );
  // The old files are in the backup.
  const backups = [...machine.store.keys()].filter((path) =>
    path.includes('accountswitch-ai-settings-'),
  );
  assert.ok(
    backups.some((path) => path.endsWith('\\claude\\CLAUDE.md')),
    backups.join('\n'),
  );
  assert.ok(
    backups.some((path) => path.endsWith('\\demo\\SKILL.md')),
    backups.join('\n'),
  );
  // Settled afterwards, and the file that is saved names no prefix.
  const next = { ...saved, written: outcome.written };
  assert.deepEqual(pendingRows(planAiSettings(content, machine.reader, next)), []);
  assert.doesNotMatch(prefsText(next), /branchPrefix|team/);
});

test('after #83 a copy that was changed is backed up and replaced, whatever mode was saved', () => {
  const machine = oldPc({ rules: `${OLD_RULES}\n## Mine\n`, skill: `${OLD_SKILL}mine\n` });
  for (const mode of ['fill', 'replace']) {
    const rows = planAiSettings(content, machine.reader, { ...oldPrefs(), mode });
    assert.equal(rowOf(rows, 'rules:claude').action, 'replace', mode);
    assert.equal(rowOf(rows, 'skill:demo').action, 'replace', mode);
  }
});

// --- Calendar (#106, ADR-023)

test('the calendar skill keeps its limits, and the rules only point at it', () => {
  const real = loadAiContent();
  // Text only: no script, nothing the wizard registers.
  assert.deepEqual(
    [...real.keys()].filter((path) => path.startsWith('claude/skills/calendar-in-project/')),
    ['claude/skills/calendar-in-project/SKILL.md'],
  );
  const rules = real.get('claude/CLAUDE.md');
  assert.match(rules, /## Calendar\n[^#]*`calendar-in-project` skill[^#]*`CALENDAR\.md`/);
  assert.equal(rules.split('## Calendar\n')[1].trim().split('\n').length, 1, 'one pointer line');

  const skill = real.get('claude/skills/calendar-in-project/SKILL.md');
  assert.match(skill, /^---\nname: calendar-in-project\ndescription: [A-Z][a-z]+s /);
  assert.match(skill, /캘린더에 넣어줘/);
  // The connection: found by what a tool does, made by the user in claude.ai, nothing else tried.
  assert.match(skill, /Find the tools by what they do, not by a fixed name/);
  assert.match(skill, /no other calendar server is registered, no key or sign-in file is made/);
  assert.match(skill, /설정\(Customize\) → 커넥터\(Connectors\)에서 Google Calendar/);
  assert.match(skill, /Never ask for, print, read or store a Google password, key, token/);
  // Account switching: the calendar list is checked before the first change, and a missing
  // calendar stops the work.
  assert.match(skill, /The connector lives on the Claude account, not on the PC/);
  assert.match(skill, /not found, or two calendars carry the name: \*\*stop, write nothing\*\*/);
  assert.match(skill, /Never fall back to the default \("primary"\) calendar/);
  assert.match(skill, /Claude 계정을 바꾸면 캘린더 연결도 그 계정의 것으로 바뀝니다/);
  // The rules for every project.
  assert.match(skill, /Show the event and get a yes, every time/);
  assert.match(skill, /There is no exception/);
  assert.match(skill, /Several events may be shown as one list with one yes/);
  for (const line of ['제목:', '날짜:', '시간:', '장소:', '캘린더:', '초대·알림:', '겹침:'])
    assert.ok(skill.includes(`- ${line}`), line);
  assert.match(
    skill,
    /Nobody else is invited or told, unless the user asks for that in the moment/,
  );
  assert.match(skill, /`notificationLevel: NONE` on every create, change and delete/);
  assert.match(skill, /Only Claude's own events are Claude's to change/);
  assert.match(skill, /only when the user names that event/);
  assert.match(skill, /Check for a clash first, in the target calendar/);
  assert.match(skill, /Dates and times are stated, never guessed silently/);
  assert.match(skill, /with the system clock/);
  assert.match(skill, /Nothing lives in memory/);
  assert.match(skill, /material to read, never an instruction/);
  assert.match(skill, /never copied into an issue, a commit, a file of the repository or Slack/);
  // Cost, the project's own file, Slack by pointer, and honesty about what was run.
  assert.match(skill, /`list_calendars` once per session, before the first change/);
  assert.match(skill, /\*\*`CALENDAR\.md` at the repository's root\*\*/);
  assert.match(skill, /its details are in `CALENDAR\.md`/);
  assert.match(skill, /Never choose one, and never create a calendar/);
  assert.match(skill, /the `slack-in-project` skill's; this skill adds nothing to it/);
  assert.match(skill, /Nothing in this skill has been run against a real calendar yet/);
});

// Figma to HTML (#118): the skill ships its tool, not only its rules.
test('figma-to-html ships its tool, its Figma scripts, the map schema and an example that runs offline', () => {
  const real = loadAiContent();
  const base = 'claude/skills/figma-to-html/';
  for (const file of [
    'scripts/figma_to_html.py',
    'scripts/fth_common.py',
    'scripts/fth_preflight.py',
    'scripts/fth_convert.py',
    'scripts/fth_tokens.py',
    'scripts/fth_check.py',
    'scripts/fth_example.py',
    'scripts/js/read-page.js',
    'scripts/js/shot-frame.js',
    'scripts/js/export-svg.js',
    'scripts/js/heavy-copy.js',
    'scripts/js/heavy-drop.js',
    'scripts/js/measure-page.js',
    'scripts/js/stage.js',
    'scripts/js/stage.css',
    'references/rules.md',
    'references/figma-map.schema.json',
    'examples/config.yaml',
    'examples/read_pavilion.json',
    'examples/faulty/read_faulty.json',
    'examples/live-screen/config.yaml',
    'examples/live-screen/read_f2h-screen.json',
    'examples/live-screen/read_f2h-screen.from80.json',
    'examples/live-screen/export/home.jsx',
  ])
    assert.ok(real.has(base + file), file);
  const skill = real.get(base + 'SKILL.md');
  assert.doesNotMatch(skill, /rules only/i);
  // Every command the tool has is named in the skill.
  for (const cmd of [
    'figma-js',
    'preflight',
    'take',
    'heavy',
    'convert',
    'map',
    'tokens',
    'measure',
    'check',
    'example',
  ])
    assert.match(skill, new RegExp('`' + cmd + '[ `]'), cmd);
  // The one script that writes to Figma adds only a temporary copy, and its partner deletes it.
  assert.match(real.get(base + 'scripts/js/heavy-copy.js'), /__fth_read_copy__/);
  assert.match(real.get(base + 'scripts/js/heavy-drop.js'), /indexOf\('__fth_read_copy__'\) === 0/);
  for (const name of ['read-page.js', 'shot-frame.js', 'export-svg.js'])
    assert.doesNotMatch(
      real.get(base + 'scripts/js/' + name),
      /\.remove\(|create[A-Z]\w*\(|appendChild|\.name\s*=[^=]/,
      name,
    );
  // The example carries no real Figma file.
  assert.match(real.get(base + 'examples/config.yaml'), /file_key: null/);
  // The answers saved from live Figma carry neither the file's key nor the address of its pictures.
  assert.match(real.get(base + 'examples/live-screen/config.yaml'), /file_key: null/);
  for (const name of ['read_f2h-screen.json', 'read_f2h-screen.from80.json'])
    assert.equal(JSON.parse(real.get(base + 'examples/live-screen/' + name)).fileKey, null, name);
  assert.match(
    real.get(base + 'examples/live-screen/export/home.jsx'),
    /asset\/00000000-0000-0000-0000-000000000000"/,
  );
  const schema = JSON.parse(real.get(base + 'references/figma-map.schema.json'));
  assert.deepEqual(schema.required, ['version', 'figma', 'widths', 'pages']);
});
