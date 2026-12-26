// Loaded into the Node engine by scripts/measure-engine.mjs, which changes nothing in the engine.
//
// PROBE_HTTPS_URL: what reading the use of an account loads in Node, asked of the script's own
// server on this computer: the made-up accounts have no login, so the engine itself never asks.
// PROBE_TIDY: what a small change could win: the memory V8 keeps after work is given back.
delete process.env.NODE_OPTIONS;

if (process.env.PROBE_HTTPS_URL) {
  const ask = () =>
    fetch(process.env.PROBE_HTTPS_URL)
      .then((answer) => answer.json())
      .catch((error) => console.error('https:', error));
  setTimeout(ask, 1_000).unref();
  setInterval(ask, 180_000).unref();
}

if (process.env.PROBE_TIDY) {
  // Later than the engine's start: a changed flag makes V8 throw the engine's compiled code away.
  setTimeout(() => {
    require('node:v8').setFlagsFromString('--expose-gc');
    const collect = require('node:vm').runInNewContext('gc');
    setInterval(collect, 30_000).unref();
  }, 5_000).unref();
}
