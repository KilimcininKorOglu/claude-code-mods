import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { layoutOf } from '../../hooks/shared/layout.ts'
import { EMBED_MODEL, TRANSFORMERS_VERSION } from '../../hooks/shared/protocol.ts'
import { transformersRuntime } from '../embedder.ts'
import { cleanUp, tempDir } from './support.ts'

after(cleanUp)

const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx']

/** A runtime directory as setup leaves it, with the package at `version` (none when undefined) and the model files given. */
function runtimeWith(version: string | undefined, modelFiles: readonly string[]) {
  const layout = layoutOf(tempDir())
  if (version !== undefined) {
    const packageDir = join(layout.runtimeDir, 'node_modules', '@huggingface', 'transformers')
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: '@huggingface/transformers', version }))
  }
  for (const file of modelFiles) {
    const path = join(layout.modelsDir, EMBED_MODEL, file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '')
  }
  return transformersRuntime(layout)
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
