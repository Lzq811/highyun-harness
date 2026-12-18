import { describe, expect, it, vi } from 'vitest'
import { createHighyunRequest, resolveHighyunApi } from '../src/request.ts'

const signal = new AbortController().signal

describe('HighYun upstream transport', () => {
  it('selects the runtime environment independently of the build profile', () => {
    expect(resolveHighyunApi({ DSH_CLIENT_BUILD_PROFILE: 'local' })).toEqual({ mode: 'prod', origin: 'https://test.ai.highyun.net' })
    expect(resolveHighyunApi({ HIGHYUN_API_ENV: 'dev' })).toEqual({ mode: 'dev', origin: 'https://test.ai.highyun.net' })
    expect(resolveHighyunApi({
      HIGHYUN_API_ENV: 'dev', HIGHYUN_API_BASE_URL_DEV: 'https://dev.example.test/',
      HIGHYUN_API_BASE_URL_PROD: 'https://prod.example.test',
    })).toEqual({ mode: 'dev', origin: 'https://dev.example.test' })
    expect(() => resolveHighyunApi({ HIGHYUN_API_BASE_URL_PROD: 'https://example.test/path' })).toThrow()
  })

  it.each(['/harness/login', '/harness/login/org'] as const)('sends a UTF-8 Base64 password to %s without authentication or tenant headers', async (path) => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: '200', data: { need_select_org: true } }))
    const call = createHighyunRequest('https://example.test', send)
    const body = { mobile: '13900139000', password: ' test 密码 ', ...(path === '/harness/login/org' ? { org_id: 'a' } : {}) }
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(call(path, body, { signal })).resolves.toEqual({ need_select_org: true })
      const [url, request] = send.mock.calls[attempt]!
      expect(String(url)).toBe(`https://example.test/admin${path}`)
      expect(Object.fromEntries(new Headers(request?.headers))).toEqual({ 'content-type': 'application/json' })
      expect(request?.body).toBe(JSON.stringify({ ...body, password: 'IHRlc3Qg5a+G56CBIA==' }))
      expect(request?.redirect).toBe('error')
    }
    expect(body.password).toBe(' test 密码 ')
  })

  it.each([401, '401'])('invalidates only authenticated requests for business code %s', async (code) => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code, message: 'denied' }))
    const invalidate = vi.fn(async (_token: string) => {})
    const call = createHighyunRequest('https://example.test', send)
    await expect(call('/harness/login', {}, { signal, invalidate })).rejects.toMatchObject({ code: 'rejected' })
    expect(invalidate).not.toHaveBeenCalled()
    await expect(call('/harness/logout', {}, { signal, invalidate, token: 'fake-token' })).rejects.toMatchObject({ code: 'expired' })
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('fake-token')
    const [url, request] = send.mock.calls[1]!
    expect(String(url)).toBe('https://example.test/admin/harness/logout')
    expect(request?.method).toBe('POST')
    expect(request?.body).toBe('{}')
    const headers = new Headers(request?.headers)
    expect(headers.get('authorization')).toBe('Bearer fake-token')
    expect(headers.get('x-access-token')).toBe('fake-token')
    expect(headers.get('token')).toBe('fake-token')
    expect(headers.has('tenant-id')).toBe(false)
  })

  it('rejects malformed success responses and strips echoed secrets from errors', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('not json'))
      .mockResolvedValueOnce(Response.json({ code: 400, message: 'invalid mock-password' }))
      .mockResolvedValueOnce(Response.json({ code: 400, message: 'invalid bW9jay1wYXNzd29yZA==' }))
    const call = createHighyunRequest('https://example.test', send)
    await expect(call('/harness/login', {}, { signal })).rejects.toMatchObject({ code: 'protocol', publicMessage: 'response JSON' })
    await expect(call('/harness/login', { password: 'mock-password' }, { signal })).rejects.toMatchObject({ code: 'rejected', publicMessage: undefined })
    await expect(call('/harness/login/org', { password: 'mock-password' }, { signal })).rejects.toMatchObject({ code: 'rejected', publicMessage: undefined })
  })

  it('distinguishes transport timeout from caller cancellation', async () => {
    const send: typeof fetch = async (_url, options) => {
      const requestSignal = options?.signal
      if (!requestSignal) throw new Error('missing signal')
      await new Promise<void>((resolve) => {
        const keepAlive = setTimeout(resolve, 100)
        if (requestSignal.aborted) { clearTimeout(keepAlive); resolve() }
        else requestSignal.addEventListener('abort', () => { clearTimeout(keepAlive); resolve() }, { once: true })
      })
      requestSignal.throwIfAborted()
      return Response.json({ code: 200 })
    }
    const call = createHighyunRequest('https://example.test', send, 5)
    await expect(call('/harness/login', {}, { signal })).rejects.toMatchObject({ code: 'timeout' })
    const controller = new AbortController()
    controller.abort()
    await expect(call('/harness/login', {}, { signal: controller.signal })).rejects.toMatchObject({ code: 'expired' })
  })
})
