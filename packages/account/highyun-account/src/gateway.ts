import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-llm'
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'
import { ApiFailure, object, text } from './request.ts'

const NS = 'llm-pi-ai'
const KEY_REF = credentialRef('GOAI_GATEWAY_TOKEN')
const MODEL_DISCOVERY_TIMEOUT_MS = 15_000

export function parseLoginGateway(value: unknown) {
  const row = object(value, 'data.gateway')
  const route = text(row.route, 'data.gateway.route')
  if (row.api_key_env !== KEY_REF) throw new ApiFailure('protocol', 'data.gateway.api_key_env')
  if (row.api !== 'openai-completions') throw new ApiFailure('protocol', 'data.gateway.api')
  const baseURL = text(row.base_url, 'data.gateway.base_url').trim().replace(/^`([^`]+)`$/u, '$1').trim()
  const url = URL.parse(baseURL)
  if (url === null || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ApiFailure('protocol', 'data.gateway.base_url')
  }
  if (url.pathname === '/harness/v1' || url.pathname === '/harness/v1/') {
    url.pathname = `/admin${url.pathname}`
  }
  const token = text(row.gateway_token, 'data.gateway.gateway_token').trim()
  if (/[\r\n]/u.test(token)) throw new ApiFailure('protocol', 'data.gateway.gateway_token')
  const timeout = row.stream_idle_timeout_ms
  if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647)) {
    throw new ApiFailure('protocol', 'data.gateway.stream_idle_timeout_ms')
  }
  const usage = row.compat === undefined ? undefined : object(row.compat, 'data.gateway.compat').supports_usage_in_streaming
  if (usage !== undefined && typeof usage !== 'boolean') throw new ApiFailure('protocol', 'data.gateway.compat.supports_usage_in_streaming')
  return {
    route,
    token,
    profile: {
      displayName: text(row.display_name, 'data.gateway.display_name').trim(),
      apiKeyEnv: KEY_REF,
      api: row.api,
      baseURL: url.href,
      allowEmptyModels: true,
      ...(timeout === undefined ? {} : { streamIdleTimeoutMs: timeout }),
      ...(usage === undefined ? {} : { compat: { supportsUsageInStreaming: usage } }),
    },
  }
}

export async function saveLoginGateway(
  ctx: Context, gateway: ReturnType<typeof parseLoginGateway>, signal: AbortSignal,
): Promise<void> {
  const settings = ctx.get('settings')
  const descriptor = settings?.describe().find(row => row.ns === NS)
  if (settings === undefined || descriptor === undefined) throw new Error('GoAI settings are not available')
  const providers = object(object(descriptor.value).providers)
  const inherited = object(object(descriptor.base ?? {}).providers ?? {})
  const { route } = gateway
  const existing = Object.hasOwn(providers, route) ? object(providers[route]) : undefined
  if (existing !== undefined && existing.apiKeyEnv !== KEY_REF) throw new Error('GoAI provider is already configured')
  const ops: SettingsPathOp[] = []
  // Providers sharing the reserved credential must not keep using it at a previous gateway.
  for (const [id, profile] of Object.entries(providers)) {
    if (id === route || object(profile).apiKeyEnv !== KEY_REF) continue
    if (Object.hasOwn(inherited, id) && object(inherited[id]).apiKeyEnv === KEY_REF) {
      throw new Error('The previous GoAI provider is managed by the deployment')
    }
    ops.push({ op: 'unset', path: ['providers', id] })
  }

  const llm = ctx.get('llm')
  if (llm === undefined) throw new ApiFailure('gateway-models')
  const timeout = AbortSignal.timeout(MODEL_DISCOVERY_TIMEOUT_MS)
  const discoverySignal = AbortSignal.any([signal, timeout])
  const models = await llm.discoverModels(NS, {
    // Omitting the provider forces discovery against the endpoint, not the installed catalog.
    baseURL: gateway.profile.baseURL,
    api: gateway.profile.api,
    apiKey: gateway.token,
  }, discoverySignal).catch((_error: unknown) => {
    throw new ApiFailure(signal.aborted ? 'expired' : timeout.aborted ? 'timeout' : 'gateway-models')
  })
  if (signal.aborted) throw new ApiFailure('expired')
  ops.push({ op: 'set', path: ['providers', route], value: { ...gateway.profile, models } })
  await settings.mutate(NS, ops, descriptor.revision)
  if (signal.aborted) throw new ApiFailure('expired')
  await ctx.credentials.set(KEY_REF, gateway.token)
}
