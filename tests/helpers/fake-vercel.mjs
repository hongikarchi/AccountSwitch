// The stand-in vercel of tests/helpers/fake-deploy.mjs.
process.env.FAKE_DEPLOY_KIND = 'vercel';
await import('./fake-deploy.mjs');
