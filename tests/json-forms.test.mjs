// `tests/helpers/engine/json-forms.json` says what JavaScript makes of a JSON file when it reads and writes
// it, as the engine before the Rust one did with every file of its own. `src/engine/src/json.rs` is tested against the same table, so this shows that the table is
// true (ADR-055).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const forms = JSON.parse(
  readFileSync(new URL('./helpers/engine/json-forms.json', import.meta.url), 'utf8'),
);
const text = (lines) => (Array.isArray(lines) ? lines.join('\n') : lines);

for (const { form, read, readHex, compact, pretty, rust } of forms) {
  test(`JSON as JavaScript reads and writes it: ${form}`, () => {
    const file = readHex ? Buffer.from(readHex, 'hex').toString('utf8') : text(read);
    if (compact === undefined) {
      assert.throws(() => JSON.parse(file), SyntaxError);
      return;
    }
    const value = JSON.parse(file);
    assert.equal(JSON.stringify(value), compact);
    if (pretty) assert.equal(JSON.stringify(value, null, 2), text(pretty));
    // Said only where the engine differs.
    assert.notEqual(rust, compact);
  });
}
