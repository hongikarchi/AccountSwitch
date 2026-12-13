// The stand-in wrangler of tests/fake-deploy.mjs.
process.env.FAKE_DEPLOY_KIND = 'wrangler';
await import('./fake-deploy.mjs');
