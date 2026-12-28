import * as esbuild from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { brotliCompressSync } from 'zlib';
import { threeSlim } from './three-slim.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isWatch = process.argv.includes('--watch');
const outputDir = 'static/build';

// roll.js for the homepage and rise.js inline in it, point-cloud.js for its other view and the worker it decodes in, about.js for /me, edit.js for editors.
const entryPoints = {
  about: 'static/ts/about/index.ts',
  edit: 'static/ts/edit/index.ts',
  'point-cloud': 'static/ts/point-cloud/index.ts',
  rise: 'static/ts/core/rise-inline.ts',
  roll: 'static/ts/roll/index.ts',
  'point-cloud-atlas': 'static/ts/point-cloud/atlas-worker.ts',
};

function prepareOutputDir() {
  const absoluteOutputDir = join(__dirname, outputDir);
  rmSync(absoluteOutputDir, { recursive: true, force: true });
  mkdirSync(absoluteOutputDir, { recursive: true });
}

/** `CompressedStaticFiles` in static_files.py serves these. Compressing this hard takes too long to do per request. */
function compressOutput() {
  const directory = join(__dirname, outputDir);
  readdirSync(directory).filter((name) => /\.(js|css)$/.test(name)).forEach((name) => {
    writeFileSync(join(directory, `${name}.br`), brotliCompressSync(readFileSync(join(directory, name))));
  });
}

/** @type {esbuild.BuildOptions} */
const buildOptions = {
  entryPoints,
  bundle: true,
  outdir: outputDir,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  sourcemap: isWatch,
  minify: !isWatch,
  metafile: true,
  logLevel: 'info',

  plugins: [
    threeSlim,
    {
      name: 'build-notifications',
      setup(build) {
        build.onStart(() => {
          console.log(`\n[${new Date().toLocaleTimeString()}] Building...`);
        });
        build.onEnd((result) => {
          if (result.errors.length > 0) {
            console.error(`Build failed with ${result.errors.length} error(s)`);
          } else {
            console.log(`Build completed successfully`);
            if (result.metafile) {
              const outputs = Object.entries(result.metafile.outputs);
              for (const [file, meta] of outputs) {
                if (file.endsWith('.js') || file.endsWith('.css')) {
                  const sizeKB = (meta.bytes / 1024).toFixed(1);
                  console.log(`  ${file}: ${sizeKB} KB`);
                }
              }
            }
          }
        });
      },
    },
  ],
};

async function build() {
  try {
    prepareOutputDir();
    if (isWatch) {
      const ctx = await esbuild.context(buildOptions);
      await ctx.watch();
      console.log('Watching for changes...');
    } else {
      await esbuild.build(buildOptions);
      compressOutput();
    }
  } catch (error) {
    console.error('Build failed:', error);
    process.exit(1);
  }
}

build();
