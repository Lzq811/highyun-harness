import { createWriteStream } from 'node:fs'
import { mkdtemp, open, rename, rm } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** Save a direct installer response without exposing a partial file at the selected location. */
export async function saveHighyunInstaller(
  response: Response,
  platform: 'mac' | 'windows',
  destination: string,
  signal: AbortSignal,
  progress: (received: number, total: number | null) => Promise<void>,
): Promise<void> {
  const extension = platform === 'mac' ? '.dmg' : '.exe'
  if (!isAbsolute(destination) || extname(destination).toLowerCase() !== extension) {
    throw new Error('Invalid installer destination')
  }
  const body = response.body
  if (body === null || /(?:json|^text\/|xml)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error('Server did not return an installer')
  }
  const encoding = response.headers.get('content-encoding')?.toLowerCase()
  const length = response.headers.get('content-length')
  const parsedLength = length !== null && /^\d+$/u.test(length) ? Number(length) : NaN
  const total = (encoding === undefined || encoding === 'identity') && Number.isSafeInteger(parsedLength)
    ? parsedLength : null
  const staging = await mkdtemp(join(dirname(destination), '.highyun-update-'))
  const partial = join(staging, 'installer')
  try {
    let received = 0
    async function* chunks(stream: NonNullable<Response['body']>) {
      const reader = stream.getReader()
      const cancel = (): void => { void reader.cancel().catch(() => undefined) }
      signal.addEventListener('abort', cancel, { once: true })
      let lastReport = 0
      try {
        while (true) {
          signal.throwIfAborted()
          const { done, value } = await reader.read()
          if (done) break
          received += value.byteLength
          if (total !== null && received > total) throw new Error('Installer exceeds its declared size')
          if (Date.now() - lastReport >= 200) {
            lastReport = Date.now()
            await progress(received, total)
          }
          yield value
        }
      } finally {
        signal.removeEventListener('abort', cancel)
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
    }
    await pipeline(Readable.from(chunks(body), { objectMode: false }), createWriteStream(partial, { flags: 'wx' }), { signal })
    if (received === 0 || (total !== null && received !== total)) throw new Error('Incomplete installer')
    const signature = platform === 'mac' ? 'koly' : 'MZ'
    const offset = platform === 'mac' ? received - 512 : 0
    if (offset < 0) throw new Error('Invalid installer format')
    const file = await open(partial, 'r')
    try {
      const bytes = Buffer.alloc(signature.length)
      await file.read(bytes, 0, bytes.length, offset)
      if (bytes.toString('ascii') !== signature) throw new Error('Invalid installer format')
    } finally {
      await file.close()
    }
    signal.throwIfAborted()
    await rename(partial, destination)
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}
