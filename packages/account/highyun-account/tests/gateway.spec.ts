import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { parseLoginGateway, saveLoginGateway } from '../src/gateway.ts'

const gateway = {
  route: 'goai',
  display_name: 'GoAI',
  api_key_env: 'GOAI_GATEWAY_TOKEN',
  api: 'openai-completions',
  base_url: '`https://gateway.example.test/harness/v1`',
  gateway_token: 'synthetic-gateway-key',
  stream_idle_timeout_ms: 600_000,
  compat: { supports_usage_in_streaming: true },
  models: [],
}

describe('HighYun login gateway', () => {
  it('normalizes the endpoint without adopting models from the login response', () => {
    expect(parseLoginGateway(gateway)).toEqual({
      route: gateway.route,
      token: gateway.gateway_token,
      profile: {
        displayName: 'GoAI',
        apiKeyEnv: 'GOAI_GATEWAY_TOKEN',
        api: 'openai-completions',
        baseURL: 'https://gateway.example.test/admin/harness/v1',
        allowEmptyModels: true,
        streamIdleTimeoutMs: 600_000,
        compat: { supportsUsageInStreaming: true },
      },
    })
  })

  it('accepts a plain HTTP endpoint so intranet gateways can sign in', () => {
    const value = parseLoginGateway({ ...gateway, base_url: 'http://192.168.1.132:25005/harness/v1' })
    expect(value.profile.baseURL).toBe('http://192.168.1.132:25005/admin/harness/v1')
  })

  it.each([
    ['/harness/v1/', '/admin/harness/v1/'],
    ['/admin/harness/v1', '/admin/harness/v1'],
    ['/custom/v1', '/custom/v1'],
  ])('normalizes gateway path %s to %s', (path, expected) => {
    const value = parseLoginGateway({ ...gateway, base_url: `https://gateway.example.test${path}` })
    expect(value.profile.baseURL).toBe(`https://gateway.example.test${expected}`)
  })

  it('writes settings under the exact route returned by login and stores the key separately', async () => {
    const mutate = vi.fn(async () => {})
    const set = vi.fn(async () => {})
    const models = [{ id: 'current', name: 'Current', contextWindow: 64_000 }]
    const discoverModels = vi.fn(async () => models)
    const providers = { goai: { apiKeyEnv: gateway.api_key_env }, manual: { apiKeyEnv: 'MANUAL_KEY' } }
    const settings = { describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: { providers } }], mutate }
    const ctx = { get: (name: string) => name === 'settings' ? settings : { discoverModels }, credentials: { set } } as unknown as Context
    const parsed = parseLoginGateway({ ...gateway, route: 'HighYun-Gateway' })
    await saveLoginGateway(ctx, parsed, new AbortController().signal)
    expect(discoverModels).toHaveBeenCalledWith('llm-pi-ai', {
      baseURL: parsed.profile.baseURL, api: gateway.api, apiKey: gateway.gateway_token,
    }, expect.any(AbortSignal))
    expect(mutate).toHaveBeenCalledWith('llm-pi-ai', [
      { op: 'unset', path: ['providers', 'goai'] },
      { op: 'set', path: ['providers', 'HighYun-Gateway'], value: { ...parsed.profile, models } },
    ], 1)
    expect(set).toHaveBeenCalledWith('GOAI_GATEWAY_TOKEN', gateway.gateway_token)
  })

  it('replaces stale models even with an empty list, but protects a manually configured route', async () => {
    const mutate = vi.fn(async () => {})
    const set = vi.fn(async () => {})
    const goai = { apiKeyEnv: gateway.api_key_env, models: [{ id: 'existing' }] }
    const settings = { describe: () => [{ ns: 'llm-pi-ai', revision: 2, value: { providers: { goai } } }], mutate }
    const discoverModels = vi.fn(async () => [])
    const ctx = { get: (name: string) => name === 'settings' ? settings : { discoverModels }, credentials: { set } } as unknown as Context
    const parsed = parseLoginGateway(gateway)
    const signal = new AbortController().signal
    await saveLoginGateway(ctx, parsed, signal)
    expect(mutate).toHaveBeenCalledWith('llm-pi-ai', [
      { op: 'set', path: ['providers', 'goai'], value: { ...parsed.profile, models: [] } },
    ], 2)
    mutate.mockClear()
    set.mockClear()
    goai.apiKeyEnv = 'MY_GOAI_API_KEY'
    await expect(saveLoginGateway(ctx, parsed, signal)).rejects.toThrow('already configured')
    expect(discoverModels).toHaveBeenCalledTimes(1)
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it('leaves settings and credentials untouched if the gateway listing fails', async () => {
    const discoverModels = vi.fn().mockRejectedValue(new Error('Gateway unavailable'))
    const mutate = vi.fn()
    const set = vi.fn()
    const settings = { describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: { providers: {} } }], mutate }
    const ctx = {
      get: (name: string) => name === 'settings' ? settings : { discoverModels },
      credentials: { set },
    } as unknown as Context
    await expect(saveLoginGateway(ctx, parseLoginGateway(gateway), new AbortController().signal))
      .rejects.toMatchObject({ code: 'gateway-models' })
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it.each([
    { route: '' },
    { route: 123 },
    { api_key_env: 'DEEPSEEK_API_KEY' },
    { base_url: 'https://username:password@gateway.example.test/v1' },
  ])('rejects invalid gateway fields: %j', (override) => {
    expect(() => parseLoginGateway({ ...gateway, ...override })).toThrow()
  })
})
