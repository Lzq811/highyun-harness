import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { Remote, TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { parseLoginGateway, saveLoginGateway } from './gateway.ts'
import { ApiFailure, createHighyunRequest, object, requestHighyunInstaller, resolveHighyunApi, text } from './request.ts'
import type { HighyunAccountState, HighyunIdentity, HighyunLoginResult, HighyunOrganization } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { highyunAccount: HighyunAccount }
}

const KEY = credentialKey('highyun-account', 'default')
const CHALLENGE_MS = 300_000
const MOBILE = /^1[3-9][0-9]{9}$/u

interface Attempt {
  readonly id: string
  readonly mobile: string
  readonly password: string
  readonly controller: AbortController
  readonly timer: ReturnType<typeof setTimeout>
  orgs?: readonly HighyunOrganization[]
  busy: boolean
}

function organization(value: unknown, field = 'data'): HighyunOrganization {
  const row = object(value, field)
  return {
    org_id: text(row.org_id, `${field}.org_id`),
    org_name: text(row.org_name, `${field}.org_name`),
    name: text(row.name, `${field}.name`),
  }
}

function identity(row: Record<string, unknown>): HighyunIdentity {
  const mobile = text(row.mobile, 'data.mobile')
  if (!MOBILE.test(mobile)) throw new ApiFailure('protocol', 'data.mobile')
  if (typeof row.is_top !== 'number' || !Number.isInteger(row.is_top)) throw new ApiFailure('protocol', 'data.is_top')
  return { ...organization(row), mobile, is_top: row.is_top }
}

function tokenExpiry(token: string): number | undefined {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[1] === undefined) return undefined
  try {
    const value: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    const exp = object(value).exp
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : undefined
  } catch { return undefined }
}

function failure(error: unknown): HighyunLoginResult {
  return error instanceof ApiFailure
    ? { status: 'error', code: error.code, ...(error.publicMessage === undefined ? {} : { message: error.publicMessage }) }
    : { status: 'error', code: 'storage' }
}

/** Host-owned application account; independent of the DeepSeek model credential. */
export class HighyunAccount extends TypertRemoteService {
  static inject = ['credentials']
  private readonly api = resolveHighyunApi(process.env)
  private readonly request = createHighyunRequest(this.api.origin)
  private readonly issuer = `${this.api.mode}:${this.api.origin}`
  private readonly attempts = new Map<PeerScope, Attempt>()
  private readonly listeners = new Set<() => void>()
  private readonly lifecycle = {
    expired: false, closed: false, write: Promise.resolve(),
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  }

  constructor(ctx: Context) {
    super(ctx, 'highyunAccount', { namespace: 'highyunAccount' })
    ctx.effect(() => () => {
      this.lifecycle.closed = true
      for (const [peer, attempt] of this.attempts) this.drop(peer, attempt)
      clearTimeout(this.lifecycle.timer)
      for (const notify of this.listeners) notify()
    })
  }

  private owner(): PeerScope {
    const peer = this.ctx.invocation?.peer
    if (peer?.principal.kind !== 'owner' || peer.signal.aborted) throw new Error('highyun-account: owner required')
    return peer
  }

  private drop(peer: PeerScope, attempt: Attempt): void {
    if (this.attempts.get(peer) !== attempt) return
    this.attempts.delete(peer)
    clearTimeout(attempt.timer)
    attempt.controller.abort()
  }

  private changed(): void {
    for (const notify of this.listeners) notify()
  }

  private async stored() {
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record?.kind !== 'grant') return undefined
    const entries = object(record.payload)
    if (entries[this.issuer] === undefined) return undefined
    const row = object(entries[this.issuer])
    return { token: text(row.token), identity: identity(row) }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.lifecycle.write.then(work)
    this.lifecycle.write = next.then(() => undefined, () => undefined)
    return next
  }

  private async write(token: string | undefined, profile?: HighyunIdentity): Promise<void> {
    await this.ctx.credentials.modifyRecord(KEY, async (current) => {
      const entries = current?.kind === 'grant' ? object(current.payload) : {}
      const next = token === undefined
        ? Object.fromEntries(Object.entries(entries).filter(([issuer]) => issuer !== this.issuer))
        : { ...entries, [this.issuer]: { ...profile, token } }
      return { kind: 'grant', payload: next }
    })
  }

  private async expire(token: string): Promise<void> {
    await this.serialize(async () => {
      if ((await this.stored())?.token !== token) return
      await this.write(undefined)
      this.lifecycle.expired = true
      this.changed()
    })
  }

  private async state(): Promise<HighyunAccountState> {
    const record = await this.stored()
    clearTimeout(this.lifecycle.timer)
    if (record !== undefined) {
      const expiry = tokenExpiry(record.token)
      if (expiry !== undefined) {
        if (expiry <= Date.now()) {
          await this.expire(record.token)
          return this.state()
        }
        this.lifecycle.timer = setTimeout(() => { this.changed() }, Math.min(expiry - Date.now(), 2_147_483_647))
        this.lifecycle.timer.unref()
      }
      return { status: 'signed-in', identity: record.identity }
    }
    return this.lifecycle.expired ? { status: 'signed-out', expired: true } : { status: 'signed-out' }
  }

  /** Read the UI-safe account projection. */
  @Remote
  async getState(): Promise<HighyunAccountState> {
    this.owner()
    return this.state()
  }

  private async desktopVersion(platform: 'mac' | 'windows', token: string, signal: AbortSignal): Promise<string> {
    const data = object(await this.request('/harness/version', { platform }, {
      signal, token, invalidate: value => this.expire(value),
    }), 'data')
    const version = text(data.version, 'data.version').trim()
    if (version.length > 128 || /[\x00-\x1f\x7f]/u.test(version)) throw new ApiFailure('protocol', 'data.version')
    if ((await this.stored())?.token !== token) throw new ApiFailure('expired')
    return version
  }

  /** Private Desktop Host operation; null means there is no signed-in account. */
  async checkDesktopUpdate(platform: 'mac' | 'windows', signal: AbortSignal): Promise<string | null> {
    const record = await this.stored()
    if (record === undefined) return null
    if ((tokenExpiry(record.token) ?? Infinity) <= Date.now()) {
      await this.expire(record.token)
      return null
    }
    return this.desktopVersion(platform, record.token, signal)
  }

  /** Recheck the assigned version and return the binary response to the private Desktop Host. */
  async downloadDesktopUpdate(platform: 'mac' | 'windows', version: string, signal: AbortSignal): Promise<Response> {
    const record = await this.stored()
    if (record === undefined) throw new ApiFailure('expired')
    if ((tokenExpiry(record.token) ?? Infinity) <= Date.now()) {
      await this.expire(record.token)
      throw new ApiFailure('expired')
    }
    if (await this.desktopVersion(platform, record.token, signal) !== version) throw new ApiFailure('rejected')
    return requestHighyunInstaller(this.api.origin, platform, {
      signal, token: record.token, invalidate: value => this.expire(value),
    })
  }

  private async finish(peer: PeerScope, attempt: Attempt, data: Record<string, unknown>, orgId?: string): Promise<HighyunLoginResult> {
    if (data.need_select_org !== false) throw new ApiFailure('protocol', 'data.need_select_org')
    if (orgId !== undefined && data.org_id !== orgId) throw new ApiFailure('organization')
    const profile = identity(data)
    const token = text(data.token, 'data.token')
    if ((tokenExpiry(token) ?? Infinity) <= Date.now()) throw new ApiFailure('expired')
    const gateway = parseLoginGateway(data.gateway)
    await this.serialize(async () => {
      if (attempt.controller.signal.aborted || peer.signal.aborted) throw new ApiFailure('expired')
      await saveLoginGateway(this.ctx, gateway, attempt.controller.signal)
      if (attempt.controller.signal.aborted || peer.signal.aborted) throw new ApiFailure('expired')
      await this.write(token, profile)
      if (attempt.controller.signal.aborted || peer.signal.aborted) {
        await this.write(undefined)
        throw new ApiFailure('expired')
      }
      this.lifecycle.expired = false
      this.drop(peer, attempt)
      this.changed()
    })
    return { status: 'signed-in' }
  }

  /** Submit a mobile number and original password. */
  @Remote
  async login(mobile: string, password: string, signal: AbortSignal): Promise<HighyunLoginResult> {
    const peer = this.owner()
    mobile = mobile.trim()
    if (!MOBILE.test(mobile)) return { status: 'error', code: 'mobile' }
    if (password === '') return { status: 'error', code: 'password' }
    const previous = this.attempts.get(peer)
    if (previous?.busy) return { status: 'error', code: 'busy' }
    if (previous !== undefined) this.drop(peer, previous)
    const controller = new AbortController()
    const attempt: Attempt = {
      id: randomUUID(), mobile, password, controller, busy: true,
      timer: setTimeout(() => { this.drop(peer, attempt) }, CHALLENGE_MS),
    }
    attempt.timer.unref()
    this.attempts.set(peer, attempt)
    const abort = (): void => { this.drop(peer, attempt) }
    peer.signal.addEventListener('abort', abort, { once: true, signal: controller.signal })
    signal.addEventListener('abort', abort, { once: true })
    try {
      const data = object(await this.request('/harness/login', { mobile, password }, { signal: controller.signal }), 'data')
      if (controller.signal.aborted) throw new ApiFailure('expired')
      if (data.need_select_org !== true) return await this.finish(peer, attempt, data)
      if (!Array.isArray(data.orgs) || data.orgs.length === 0) throw new ApiFailure('protocol', 'data.orgs')
      const organizations = data.orgs.map((org, index) => organization(org, `data.orgs[${index}]`))
      if (new Set(organizations.map(org => org.org_id)).size !== organizations.length) throw new ApiFailure('protocol', 'data.orgs')
      attempt.orgs = organizations
      return { status: 'select-org', challenge: attempt.id, orgs: attempt.orgs }
    } catch (error) {
      return failure(error)
    } finally {
      signal.removeEventListener('abort', abort)
      attempt.busy = false
      if (attempt.orgs === undefined) this.drop(peer, attempt)
    }
  }

  /** Complete a pending challenge for one of the listed organizations. */
  @Remote
  async selectOrg(challenge: string, orgId: string, signal: AbortSignal): Promise<HighyunLoginResult> {
    const peer = this.owner()
    const attempt = this.attempts.get(peer)
    if (attempt === undefined || attempt.id !== challenge || attempt.orgs === undefined) return { status: 'error', code: 'expired' }
    if (attempt.busy) return { status: 'error', code: 'busy' }
    if (!attempt.orgs.some(org => org.org_id === orgId)) return { status: 'error', code: 'organization' }
    attempt.busy = true
    const abort = (): void => { this.drop(peer, attempt) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const data = object(await this.request('/harness/login/org', { mobile: attempt.mobile, password: attempt.password, org_id: orgId }, { signal: attempt.controller.signal }), 'data')
      return await this.finish(peer, attempt, data, orgId)
    } catch (error) {
      return failure(error)
    } finally {
      signal.removeEventListener('abort', abort)
      attempt.busy = false
    }
  }

  /** Discard the calling Peer's pending login. */
  @Remote
  cancel(challenge: string): boolean {
    const peer = this.owner()
    const attempt = this.attempts.get(peer)
    if (attempt !== undefined && (challenge === '' || attempt.id === challenge)) this.drop(peer, attempt)
    return true
  }

  /** End the active HighYun session, retaining model keys. */
  @Remote
  async signOut(): Promise<HighyunAccountState> {
    const owner = this.owner()
    for (const [peer, attempt] of this.attempts) this.drop(peer, attempt)
    await this.serialize(async () => {
      const record = await this.stored()
      if (record !== undefined) {
        let alreadyExpired = false
        try {
          await this.request('/harness/logout', {}, {
            signal: owner.signal,
            token: record.token,
            // The write queue is already held; clear the session below instead of reentering it.
            invalidate: async () => { alreadyExpired = true },
          })
        } catch (error) {
          if (!alreadyExpired) throw error
        }
        await this.write(undefined)
      }
      clearTimeout(this.lifecycle.timer)
      this.lifecycle.expired = false
      this.changed()
    })
    return { status: 'signed-out' }
  }

  /** Observe application account changes without exposing credentials. */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<HighyunAccountState> {
    this.owner()
    let next = Promise.withResolvers<void>()
    const changed = (): void => { next.resolve() }
    this.listeners.add(changed)
    signal.addEventListener('abort', changed, { once: true })
    try {
      while (!signal.aborted && !this.lifecycle.closed) {
        const pending = next.promise
        yield await this.state()
        await pending
        next = Promise.withResolvers<void>()
      }
    } finally {
      this.listeners.delete(changed)
      signal.removeEventListener('abort', changed)
    }
  }
}

export default HighyunAccount
