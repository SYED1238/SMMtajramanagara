import { spawnSync } from 'node:child_process';
import path from 'node:path';

const FOODBLIZ_ACCOUNT_ID = '594fb1fe5e75db0d4448d2adc893ed6c';
const wranglerBin = path.resolve(process.cwd(), 'node_modules/wrangler/bin/wrangler.js');
const extraArgs = process.argv.slice(2);
const args = [
  wranglerBin,
  'pages',
  'deploy',
  'dist',
  '--project-name=smmtaj-ramanagara',
  '--branch=main',
  ...extraArgs
];

const res = spawnSync(process.execPath, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || FOODBLIZ_ACCOUNT_ID
  }
});

process.exit(res.status ?? 1);
