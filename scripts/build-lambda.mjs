// Bundles the Express API for AWS Lambda into dist/lambda/ (index.mjs + migrations + RLS script).
// Run: npm run build:lambda   (infra/ deploys whatever is in dist/lambda)
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('dist/lambda', { recursive: true, force: true });
mkdirSync('dist/lambda', { recursive: true });

await build({
  entryPoints: ['src/server/lambda-entry.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'dist/lambda/index.mjs',
  // The Lambda Node.js runtime ships AWS SDK v3; pg-native is optional and unused.
  external: ['pg-native', '@aws-sdk/*'],
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      "import __node_path from 'node:path';",
      'const require = __createRequire(import.meta.url);',
      'const __filename = __fileURLToPath(import.meta.url);',
      'const __dirname = __node_path.dirname(__filename);',
    ].join('\n'),
  },
  logLevel: 'warning',
});

cpSync('drizzle', 'dist/lambda/drizzle', { recursive: true });
cpSync('db/roles-and-rls.sql', 'dist/lambda/roles-and-rls.sql');
console.log('dist/lambda built');
