// What the Rust engine knows of the setup without asking Node (ADR-059), as JSON. src/engine/build.rs
// runs this and puts the answer into the program, so that each fact stays where it is.
import { catalogFor } from '../src/core/setup/manifest.ts';
import { LOW_USAGE_NOTICE, QUESTION_NEWS } from '../src/core/setup/own-hooks.ts';
import { MAC_FOLDERS } from '../src/core/system/program-places.ts';

const switchOf = ({ script, hooks }) => ({
  script: script.join('/'),
  events: hooks.map(({ event }) => event),
});
const facts = {
  catalogs: {
    win32: catalogFor('win32'),
    darwin: catalogFor('darwin'),
    other: catalogFor('other'),
  },
  macFolders: MAC_FOLDERS,
  switches: {
    questionNews: switchOf(QUESTION_NEWS),
    lowUsageNotice: switchOf(LOW_USAGE_NOTICE),
  },
};
process.stdout.write(JSON.stringify(facts));
