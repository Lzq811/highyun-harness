import type { HighyunLoginError } from './types.ts'

const DEFAULT_ORIGIN = 'https://test.ai.highyun.net'
const EXPIRED = /Token失效|登录已失效|登录已过期|未授权，请重新登录/i

export function resolveHighyunApi(environment: NodeJS.ProcessEnv) {
  const mode = environment.HIGHYUN_API_ENV ?? 'prod'
  if (mode !== 'dev' && mode !== 'prod') throw new Error('highyun-account: invalid API environment')
  const url = new URL(environment[mode === 'dev' ? 'HIGHYUN_API_BASE_URL_DEV' : 'HIGHYUN_API_BASE_URL_PROD'] ?? DEFAULT_ORIGIN)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('highyun-account: API base URL must be an HTTP(S) origin')
  }
  return { mode, origin: url.origin }
}

export function object(value: unknown, field?: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ApiFailure('protocol', field)
  return value as Record<string, unknown>
}

export function text(value: unknown, field?: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ApiFailure('protocol', field)
  return value
}

export class ApiFailure extends Error {
  constructor(readonly code: HighyunLoginError, readonly publicMessage?: string) { super(code) }
}

type AccountPath = '/harness/login' | '/harness/login/org' | '/harness/logout' | '/harness/version'

function highyunHeaders(token?: string): Headers {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (token !== undefined) {
    headers.set('X-Access-Token', token)
    headers.set('token', token)
    headers.set('Authorization', `Bearer ${token}`)
  }
  return headers
}
interface RequestOptions {
  readonly signal: AbortSignal
  readonly token?: string
  readonly invalidate?: (token: string) => Promise<void>
}

/** Send an authenticated installer request without interpreting the reply as an API envelope. */
export async function requestHighyunInstaller(
  origin: string, platform: 'mac' | 'windows', options: RequestOptions & { token: string }, send = fetch,
): Promise<Response> {
  const response = await send(new URL('/admin/harness/package/download', origin), {
    method: 'POST', headers: highyunHeaders(options.token), body: JSON.stringify({ platform }),
    signal: options.signal, redirect: 'error',
  })
  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401) {
      await options.invalidate?.(options.token)
      throw new ApiFailure('expired')
    }
    throw new ApiFailure('rejected')
  }
  return response
}

/**
 * Create an upstream request sender that accepts raw login passwords and encodes them as UTF-8 Base64.
 * @param origin Upstream API origin.
 * @param send Fetch implementation.
 * @param timeoutMs Request timeout in milliseconds.
 * @returns The upstream request sender.
 */
export function createHighyunRequest(origin: string, send = fetch, timeoutMs = 15_000) {
  return async (path: AccountPath, body: Record<string, string>, options: RequestOptions): Promise<unknown> => {
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = AbortSignal.any([timeout, options.signal])
    const { token } = options
    const headers = highyunHeaders(token)
    let requestBody = body
    if (path !== '/harness/logout' && body.password !== undefined) {
      requestBody = { ...body, password: Buffer.from(body.password, 'utf8').toString('base64') }
    }
    let response: Response
    try {
      response = await send(new URL(`/admin${path}`, origin), { method: 'POST', headers, body: JSON.stringify(requestBody), signal, redirect: 'error' })
    } catch {
      throw new ApiFailure(timeout.aborted ? 'timeout' : options.signal.aborted ? 'expired' : 'network')
    }
    let payload: Record<string, unknown>
    let invalidBody = false
    try { payload = object(await response.json()) }
    catch {
      if (timeout.aborted) throw new ApiFailure('timeout')
      if (options.signal.aborted) throw new ApiFailure('expired')
      invalidBody = true
      payload = {}
    }
    const rawMessage = payload.message
    const message = typeof rawMessage === 'string' && rawMessage.length <= 240
      && !Object.values(body).some(value => value.length > 0 && rawMessage.includes(value))
      && (!requestBody.password || !rawMessage.includes(requestBody.password))
      && (token === undefined || !rawMessage.includes(token))
      ? rawMessage.replace(/[\x00-\x1f\x7f]/gu, ' ').trim() || undefined : undefined
    const unauthorized = response.status === 401 || payload.code === 401 || payload.code === '401'
      || (typeof payload.message === 'string' && EXPIRED.test(payload.message))
    if (unauthorized && token !== undefined) {
      await options.invalidate?.(token)
      throw new ApiFailure('expired')
    }
    if (!response.ok || unauthorized) throw new ApiFailure('rejected', message)
    if (invalidBody) throw new ApiFailure('protocol', 'response JSON')
    if (payload.code !== 200 && payload.code !== '200') {
      if (typeof payload.code !== 'number' && typeof payload.code !== 'string') throw new ApiFailure('protocol', 'code')
      throw new ApiFailure('rejected', message)
    }
    return payload.data
  }
}
