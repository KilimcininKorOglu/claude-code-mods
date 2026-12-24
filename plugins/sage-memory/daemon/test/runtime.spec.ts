import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { layoutOf, type Layout } from '../../hooks/shared/layout.ts'
import { EMBED_MODEL, TRANSFORMERS_VERSION } from '../../hooks/shared/protocol.ts'
import { transformersRuntime } from '../embedder.ts'
import { createEmbeddings } from '../embeddings.ts'
import { createSetup } from '../setup.ts'
import { cleanUp, tempDir, waitFor } from './support.ts'
import { world } from './world.ts'

after(cleanUp)

const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx']

const manifestOf = (version: string): string => JSON.stringify({ name: '@huggingface/transformers', version })

/** The lockfile npm writes into `node_modules` once it unpacked every package. */
const lockOf = (version: string): string => JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/@huggingface/transformers': { version } } })

/** Puts the package's manifest and npm's lockfile (none when undefined) under the layout's runtime directory. */
function placePackage(layout: Layout, manifest: string, lock: string | undefined): void {
  const packageDir = join(layout.runtimeDir, 'node_modules', '@huggingface', 'transformers')
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), manifest)
  if (lock !== undefined) writeFileSync(join(layout.runtimeDir, 'node_modules', '.package-lock.json'), lock)
}

function placeModel(layout: Layout, modelFiles: readonly string[]): void {
  for (const file of modelFiles) {
    const path = join(layout.modelsDir, EMBED_MODEL, file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '')
  }
}

/** A runtime directory as setup leaves it, with the package at `version` (none when undefined) and the model files given. */
function runtimeWith(version: string | undefined, modelFiles: readonly string[]) {
  const layout = layoutOf(tempDir())
  if (version !== undefined) placePackage(layout, manifestOf(version), lockOf(version))
  placeModel(layout, modelFiles)
  return transformersRuntime(layout)
}

/** Runs `work` with a stand-in npm on PATH that records its arguments, one per line, and installs nothing; answers them. */
async function npmArgsOf(work: () => Promise<void>): Promise<string[]> {
  const dir = tempDir()
  const argsFile = join(dir, 'npm-args')
  writeFileSync(join(dir, 'npm'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${dir}:${path ?? ''}`
  try {
    await work()
  } finally {
    process.env.PATH = path
  }
  return existsSync(argsFile) ? readFileSync(argsFile, 'utf8').split('\n') : []
}

describe('the embedding runtime on disk', () => {
  test('an older package version still counts as installed, so embeddings stay on, while setup sees it must install the pinned one', () => {
    const runtime = runtimeWith('0.0.1', MODEL_FILES)
    assert.equal(runtime.installed(), true)
    assert.equal(runtime.packageReady(), false)
  })

  test('the pinned package version with the whole model counts as installed and ready', () => {
    const runtime = runtimeWith(TRANSFORMERS_VERSION, MODEL_FILES)
    assert.equal(runtime.installed(), true)
    assert.equal(runtime.packageReady(), true)
  })

  test('no package, or a model with a file missing, counts as not installed', () => {
    assert.equal(runtimeWith(undefined, MODEL_FILES).installed(), false)
    assert.equal(runtimeWith(TRANSFORMERS_VERSION, MODEL_FILES.slice(1)).installed(), false)
    assert.equal(runtimeWith('0.0.1', MODEL_FILES.slice(0, -1)).installed(), false)
  })
})

describe('the setup install', () => {
  test('runs npm with no install script of any package, into the runtime directory', async () => {
    const layout = layoutOf(join(tempDir(), 'store'))
    const args = await npmArgsOf(() => transformersRuntime(layout).install(() => undefined, new AbortController().signal))
    assert.ok(args.includes('--ignore-scripts'), `npm ran with ${args.join(' ')}`)
    assert.equal(args[args.indexOf('--prefix') + 1], layout.runtimeDir)
  })

  // Measured with npm set to `install-strategy=linked`: the install ends well and the package fails to
  // load, because it imports onnxruntime-common, which it does not declare. npm's `hoisted` layout loads.
  test('names the layout of node_modules itself, so an npm setting of the person cannot leave a package that does not load', async () => {
    const args = await npmArgsOf(() => transformersRuntime(layoutOf(join(tempDir(), 'store'))).install(() => undefined, new AbortController().signal))
    assert.ok(args.includes('--install-strategy=hoisted'), `npm ran with ${args.join(' ')}`)
  })

  // npm stopped midway left the package whole and its dependencies missing in three of three real
  // installs, and the lockfile it writes last was missing in each.
  const leftovers: Array<[string, string, string | undefined]> = [
    ['a whole manifest and no lockfile', manifestOf(TRANSFORMERS_VERSION), undefined],
    ['a cut manifest and no lockfile', '', undefined],
    ['a whole manifest and a cut lockfile', manifestOf(TRANSFORMERS_VERSION), '{"packages"'],
    ['a whole manifest over an older lockfile', manifestOf(TRANSFORMERS_VERSION), lockOf('0.0.1')],
  ]
  for (const [name, manifest, lock] of leftovers) {
    test(`an install stopped midway is run again by the next setup, and a write beside it succeeds: ${name}`, async () => {
      const w = world()
      const dir = tempDir()
      const layout = layoutOf(dir)
      placePackage(layout, manifest, lock)
      placeModel(layout, MODEL_FILES)
      const runtime = transformersRuntime(layout)
      const embeddings = createEmbeddings(runtime)
      const { memory } = await w.remember({ text: 'Deploys go through the staging branch before production' })
      await embeddings.afterWrite(w.project, [memory])
      const setup = createSetup({ dir, runtime, embeddings, stores: w.stores })
      const args = await npmArgsOf(async () => {
        setup.start()
        await waitFor(() => !setup.running(), 5000, 'the setup job')
      })
      assert.ok(args.includes('install'), `npm did not run; the job ended as ${JSON.stringify(setup.job())}`)
      w.close()
    })
  }
})
