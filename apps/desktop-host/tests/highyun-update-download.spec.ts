import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { saveHighyunInstaller } from '../src/highyun-update-download.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'highyun-update-test-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return { root, abort: new AbortController(), progress: vi.fn(async (_received: number, _total: number | null) => {}) }
}

it.each([
  { platform: 'windows', filename: 'update.exe', bytes: new Uint8Array([0x4d, 0x5a, 0x00]), length: '3' },
  { platform: 'mac', filename: 'update.dmg', bytes: new Uint8Array(512).map((_, i) => [0x6b, 0x6f, 0x6c, 0x79][i] ?? 0), length: null },
] as const)('reports progress and saves the $platform installer', async ({ platform, filename, bytes, length }) => {
  const { root, abort, progress } = await fixture()
  const destination = join(root, filename)
  const response = new Response(bytes, length === null ? undefined : { headers: { 'content-length': length } })
  await saveHighyunInstaller(response, platform, destination, abort.signal, progress)
  expect(progress).toHaveBeenCalledWith(bytes.length, length === null ? null : Number(length))
  expect(new Uint8Array(await readFile(destination))).toEqual(bytes)
  expect(await readdir(root)).toEqual([filename])
})

it('rejects API JSON or incomplete downloads without leaving a file', async () => {
  const { root, abort, progress } = await fixture()
  const destination = join(root, 'update.exe')
  await expect(saveHighyunInstaller(Response.json({ code: 401 }), 'windows', destination, abort.signal, progress))
    .rejects.toThrow('Server did not return an installer')
  const incomplete = new Response(new Uint8Array([0x4d, 0x5a]), { headers: { 'content-length': '10' } })
  await expect(saveHighyunInstaller(incomplete, 'windows', destination, abort.signal, progress)).rejects.toThrow('Incomplete installer')
  await expect(saveHighyunInstaller(new Response(new Uint8Array([0, 1, 2])), 'windows', destination, abort.signal, progress))
    .rejects.toThrow('Invalid installer format')
  expect(await readdir(root)).toEqual([])
})

it('cleans up when the user cancels a transfer', async () => {
  const { root, abort, progress } = await fixture()
  progress.mockImplementationOnce(async () => { abort.abort() })
  const body = new ReadableStream<Uint8Array>({ start: (controller) => { controller.enqueue(new Uint8Array([0x4d, 0x5a])) } })
  await expect(saveHighyunInstaller(new Response(body), 'windows', join(root, 'update.exe'), abort.signal, progress)).rejects.toThrow()
  expect(await readdir(root)).toEqual([])
})
