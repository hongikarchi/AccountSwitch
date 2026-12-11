// The law-db skill's own tests (setup-content/claude/skills/law-db/scripts/tests), run as part of
// `npm test`. They use made-up 법제처 answers only and never touch the network (#159).
import { readdirSync } from 'node:fs';

const folder = new URL('../setup-content/claude/skills/law-db/scripts/tests/', import.meta.url);
for (const name of readdirSync(folder)
  .filter((n) => n.endsWith('.test.ts'))
  .sort())
  await import(new URL(name, folder).href);
