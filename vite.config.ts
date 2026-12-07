import { defineConfig, build, type Plugin } from 'vite';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, type Target } from './src/manifest';

const root = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version: string };

// background.js and content.js cannot be ES modules with shared chunks:
// content.js is injected with scripting.executeScript({ files }) (classic
// script only) and Firefox's event page is safest as a classic script too.
// So after the HTML pages are built, each of them is bundled separately into
// one self-contained IIFE file.
// IIFE bundles: output file → entry. mse-hook.js is the page-world stream recorder.
const SCRIPTS = { background: 'src/background/index.ts', content: 'src/content/index.ts', 'mse-hook': 'src/hook/index.ts' } as const;

// The Chrome Web Store does not accept extensions that save YouTube video,
// so the store build (--mode chrome-store) never runs the recorder there.
const STORE_CAPTURE_EXCLUDE = ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'];

function extensionScripts(target: Target, outDir: string, watch: boolean, define: Record<string, string>): Plugin {
  return {
    name: 'media-grabber:scripts-and-manifest',
    apply: 'build',
    buildStart() {
      // The IIFE bundles are built in closeBundle, outside this module graph —
      // register their sources so `--watch` rebuilds when only they change.
      if (!watch) return;
      for (const dir of ['background', 'content', 'hook', 'shared', 'shared/mux']) {
        for (const file of readdirSync(resolve(root, 'src', dir))) {
          if (file.endsWith('.ts')) this.addWatchFile(resolve(root, 'src', dir, file));
        }
      }
      this.addWatchFile(resolve(root, 'src/manifest.ts'));
    },
    async closeBundle() {
      for (const [name, entry] of Object.entries(SCRIPTS)) {
        await build({
          configFile: false,
          logLevel: 'warn',
          publicDir: false,
          define,
          build: {
            outDir,
            emptyOutDir: false,
            minify: false,
            target: 'es2022',
            sourcemap: watch ? 'inline' : false,
            lib: {
              entry: resolve(root, entry),
              formats: ['iife'],
              name: `MediaGrabber_${name.replace(/\W/g, '_')}`,
              fileName: () => `${name}.js`,
            },
          },
        });
      }
      mkdirSync(outDir, { recursive: true });
      writeFileSync(
        resolve(outDir, 'manifest.json'),
        JSON.stringify(buildManifest(target, pkg.version), null, 2) + '\n',
      );
    },
  };
}

export default defineConfig(({ mode }) => {
  const target: Target = mode === 'firefox' ? 'firefox' : 'chrome';
  const store = mode === 'chrome-store';
  const outDir = resolve(root, 'dist', store ? 'chrome-store' : target);
  const define = {
    __TARGET__: JSON.stringify(target),
    __CAPTURE_EXCLUDE__: JSON.stringify(store ? STORE_CAPTURE_EXCLUDE : []),
  };
  const watch = process.argv.includes('--watch');
  return {
    root: resolve(root, 'src/ui'),
    publicDir: resolve(root, 'public'),
    base: './',
    define,
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      target: 'es2022',
      modulePreload: false,
      sourcemap: watch ? 'inline' : false,
      rollupOptions: {
        input: {
          popup: resolve(root, 'src/ui/popup.html'),
          sidepanel: resolve(root, 'src/ui/sidepanel.html'),
          options: resolve(root, 'src/ui/options.html'),
        },
        // Stable names: no cache busting is needed inside an extension, and
        // reviewers (AMO) can diff builds file by file.
        output: {
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'assets/[name].js',
          assetFileNames: 'assets/[name][extname]',
        },
      },
    },
    plugins: [extensionScripts(target, outDir, watch, define)],
  };
});
