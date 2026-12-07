import { buildSync } from 'esbuild';
buildSync({
  entryPoints: ['__probe_fxpool.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: '__probe_fxpool.bundle.cjs',
  logLevel: 'error',
});
