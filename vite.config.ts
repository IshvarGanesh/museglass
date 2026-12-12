import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import inject from '@rollup/plugin-inject'

const resolvePackage = createRequire(import.meta.url).resolve
const entry = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig(({ mode }) => {
  if (mode === 'scraper') {
    return {
      publicDir: false,
      build: {
        emptyOutDir: false,
        lib: {
          entry: entry('./src/content/scraper.ts'),
          name: 'MuseGlassScraper',
          formats: ['iife'],
          fileName: () => 'content/scraper.js',
        },
      },
    }
  }

  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        ...inject({ process: resolvePackage('process/browser'), include: /node_modules\/(?:readable-stream|stream-browserify|util)\// }),
        enforce: 'post',
      },
    ],
    define: { global: 'globalThis' },
    resolve: {
      alias: [
        { find: /^buffer\/?$/, replacement: resolvePackage('buffer/') },
        { find: /^events\/?$/, replacement: resolvePackage('events/') },
        { find: 'stream', replacement: resolvePackage('stream-browserify') },
        { find: /^string_decoder\/?$/, replacement: resolvePackage('string_decoder/') },
        { find: /^util\/?$/, replacement: resolvePackage('util/') },
      ],
    },
    build: {
      license: { fileName: 'THIRD-PARTY-NOTICES.md' },
      rollupOptions: {
        input: {
          popup: entry('./popup/index.html'),
          offscreen: entry('./offscreen/offscreen.html'),
          'background/service-worker': entry('./src/background/service-worker.ts'),
        },
        output: {
          entryFileNames: (chunk) => chunk.name === 'background/service-worker'
            ? '[name].js'
            : 'assets/[name]-[hash].js',
        },
      },
      chunkSizeWarningLimit: 2000,
    },
  }
})
