// Builds the public demo into dist/: the release console at /, and the web app twice, at /blue/ and /green/.
// Nothing in apps/web knows about it. The changes are made here, while building, and only for this copy.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import { build } from 'vite';
import theme from '../apps/web/tailwind.config.js';

const here = import.meta.dirname;
const repo = path.dirname(here);
const webApp = path.join(repo, 'apps/web');
const out = path.join(here, 'dist');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 1e9 });

/** The last commit without the map */
const BEFORE_THE_MAP = '3b7c243';
const old = path.join(here, 'tmp/blue');

const versions = [
  { path: 'blue', name: 'Blue', label: 'v1', commit: BEFORE_THE_MAP, root: path.join(old, 'apps/web') },
  { path: 'green', name: 'Green', label: 'v2', commit: String(git('log', '-1', '--no-merges', '--format=%h', '--', 'apps/web')).trim(), root: webApp },
];

/** Puts the demo's own modules in place of a few of the app's */
function demo(root) {
  const instead = [
    [/^react-router-dom$/, 'app/router.tsx'],
    [/(^|\/)DemoBanner$/, 'app/DemoBanner.tsx'],
    [/(^|\/)hooks\/useDemo$/, 'app/useDemo.ts'],
  ];
  const own = path.join(here, 'app') + path.sep;
  let changed = 0;
  return {
    name: 'demo',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer) return null;
      if (!importer.startsWith(own)) {
        const found = instead.find(([pattern]) => pattern.test(source));
        if (found && !importer.includes('node_modules')) return path.join(here, found[1]);
      }
      // Packages come from where the real app has them, also for the old version and for the demo's own files
      if (/^(@[a-z]|[a-z])/.test(source) && !importer.startsWith(webApp) && !importer.includes('node_modules')) {
        return this.resolve(source, path.join(webApp, 'src/main.tsx'), { skipSelf: true });
      }
      return null;
    },
    transform(code, id) {
      if (id === path.join(root, 'src/main.tsx')) {
        changed++;
        return `import ${JSON.stringify(path.join(here, 'app/setup.ts'))};\n${code}`;
      }
      if (id === path.join(root, 'src/api/client.ts')) {
        if (!code.includes("window.location.href = '/login'")) this.error('client.ts no longer goes to /login like this');
        changed++;
        return code.replace("window.location.href = '/login'", 'window.location.href = `${import.meta.env.BASE_URL}login`');
      }
      return null;
    },
    buildEnd(error) {
      if (!error && changed !== 2) this.error('The app has moved: main.tsx or api/client.ts was not found');
    },
  };
}

const css = (...content) => ({ postcss: { plugins: [tailwindcss({ ...theme, content }), autoprefixer()] } });
const common = { configFile: false, logLevel: 'warn', envDir: here };

rmSync(out, { recursive: true, force: true });
rmSync(path.join(here, 'tmp'), { recursive: true, force: true });
mkdirSync(old, { recursive: true });
execFileSync('tar', ['-x', '-C', old], { input: git('archive', BEFORE_THE_MAP, 'apps/web') });

await build({
  ...common,
  root: path.join(here, 'console'),
  publicDir: path.join(here, 'public'),
  plugins: [react()],
  css: css(path.join(here, 'console/**/*.{html,tsx}')),
  build: { outDir: out, emptyOutDir: true },
});
for (const { root, ...version } of versions) {
  await build({
    ...common,
    root,
    base: `/${version.path}/`,
    plugins: [demo(root), react()],
    resolve: { alias: { '@': path.join(root, 'src') } },
    define: { __VERSION__: JSON.stringify(version) },
    css: css(path.join(root, 'index.html'), path.join(root, 'src/**/*.{ts,tsx}'), path.join(here, 'app/*.tsx')),
    build: { outDir: path.join(out, version.path), emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  });
  // The console asks for this file to see whether the version is there
  writeFileSync(path.join(out, version.path, 'version.json'), JSON.stringify({ label: version.label, commit: version.commit }));
}
for (const name of ['release-good.gif', 'release-rollback.gif']) cpSync(path.join(repo, 'docs/images', name), path.join(out, name));
if (!existsSync(path.join(out, 'green/index.html'))) throw new Error('Green is missing');
console.log(`Built ${versions.map(({ name, label, commit }) => `${name} ${label} (${commit})`).join(', ')} into demo/dist`);
