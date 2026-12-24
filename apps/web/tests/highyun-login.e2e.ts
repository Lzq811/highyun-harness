import { createServer } from 'node:http'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import type { HighyunLoginResult } from '@deepseek-ai/dsh-highyun-account/types'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'

it.skipIf(webSnapshotMode() === 'record')('signs in to HighYun through the authenticated Web Host', async () => {
  const orgs = [{ org_id: 'sample-org', org_name: 'Test Organization', name: 'Test User' }]
  const gateway = {
    route: 'goai', display_name: 'GoAI', api_key_env: 'GOAI_GATEWAY_TOKEN',
    api: 'openai-completions', base_url: '',
    gateway_token: 'synthetic-gateway-key', stream_idle_timeout_ms: 600_000,
    compat: { supports_usage_in_streaming: true }, models: [{ id: 'stale-login-payload-model' }],
  }
  const calls: Array<{ path: string | undefined; body: unknown }> = []
  const logoutAuthorization: Array<string | undefined> = []
  const modelAuthorization: Array<string | undefined> = []
  let listedModels = [
    { id: 'gateway-model', name: 'Gateway Model' },
    { id: 'another-model', name: 'Another Model' },
  ]
  let logoutCode = 500
  let mismatch = true
  let needsOrganization = true
  let holdOrganization: { received: () => void; release: Promise<void> } | undefined
  const upstream = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/admin/harness/v1/models') {
      modelAuthorization.push(request.headers.authorization)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ data: listedModels }))
      return
    }
    let body = ''
    request.setEncoding('utf8').on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      calls.push({ path: request.url, body: JSON.parse(body) as unknown })
      response.setHeader('content-type', 'application/json')
      if (request.url === '/admin/harness/login') {
        const data = needsOrganization ? { need_select_org: true, orgs } : {
          ...orgs[0], need_select_org: false, token: 'synthetic-test-token', mobile: '13900139000', is_top: 0, gateway,
        }
        response.end(JSON.stringify({ code: 200, data }))
      } else if (request.url === '/admin/harness/login/org') {
        const reply = (): void => { response.end(JSON.stringify({ code: 200, data: {
          ...orgs[0], org_id: mismatch ? 'wrong-org' : 'sample-org', need_select_org: false,
          token: 'synthetic-test-token', mobile: '13900139000', is_top: 0, gateway,
        } })) }
        if (holdOrganization === undefined) reply()
        else {
          holdOrganization.received()
          void holdOrganization.release.then(reply)
        }
      } else if (request.url === '/admin/harness/logout') {
        logoutAuthorization.push(request.headers.authorization)
        response.end(JSON.stringify({ code: logoutCode }))
      } else { response.statusCode = 404; response.end() }
    })
  })
  await new Promise<void>((resolve) => { upstream.listen(0, '127.0.0.1', resolve) })
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('missing mock upstream address')
  vi.stubEnv('HIGHYUN_API_ENV', 'dev')
  const upstreamOrigin = `http://127.0.0.1:${String(address.port)}`
  gateway.base_url = `\`${upstreamOrigin}/harness/v1\``
  vi.stubEnv('HIGHYUN_API_BASE_URL_DEV', upstreamOrigin)
  let scaffold: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    scaffold = await launchWebScaffold({ useShippedModelSettings: true })
    const key = credentialKey('highyun-account', 'default')
    const prodIssuer = `prod:http://127.0.0.1:${String(address.port)}`
    const prodSession = { ...orgs[0], mobile: '13900139000', is_top: 0, token: 'synthetic-prod-token' }
    await scaffold.ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant', payload: { [prodIssuer]: prodSession } }))
    const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
    browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
    const page = await browser.newPage({ locale: 'en-US' })
    const pageErrors: string[] = []
    page.on('pageerror', (error) => { pageErrors.push(error.message) })
    const unauthenticated = await page.request.post(new URL('/api/highyunAccount/getState', scaffold.baseUrl).href, {
      data: { type: 'client-request', rpcId: 'unauthenticated', method: 'highyunAccount/getState', payload: { args: {} } },
    })
    expect(unauthenticated.status()).toBe(401)
    await page.goto(scaffold.authenticatedUrl)
    try {
      await page.getByRole('button', { name: 'Account menu', exact: true }).click({ timeout: 10_000 })
    } catch (error) {
      throw new Error(`HighYun account menu unavailable: ${JSON.stringify(pageErrors)}\n${await page.locator('body').ariaSnapshot()}`, { cause: error })
    }
    const loginPage = page.getByRole('main', { name: 'Sign in to HighYun', exact: true })
    const openLogin = async (): Promise<void> => {
      expect(await page.getByRole('menuitem', { name: 'Feedback', exact: true }).count()).toBe(0)
      await page.getByRole('menuitem', { name: 'Sign in', exact: true }).click()
      await loginPage.waitFor()
      await page.getByRole('button', { name: 'Account menu', exact: true }).waitFor({ state: 'hidden' })
      expect(await page.getByRole('dialog', { name: 'Sign in to HighYun' }).count()).toBe(0)
    }
    const submitCredentials = async (): Promise<void> => {
      await openLogin()
      await loginPage.getByLabel('Mobile number').fill('13900139000')
      await loginPage.getByLabel('Password', { exact: true }).fill(' test password ')
      await loginPage.getByRole('button', { name: 'Sign in', exact: true }).click()
    }
    await submitCredentials()
    await loginPage.getByLabel('Organization').selectOption('sample-org')
    await page.getByRole('button', { name: 'Confirm organization' }).click()
    await page.getByText('The service returned a different organization. Try again.').waitFor()
    mismatch = false
    await page.getByRole('button', { name: 'Confirm organization' }).click()
    const identity = page.getByRole('button', { name: 'Test User · Test Organization' })
    await identity.waitFor()
    const modelSettings = () => scaffold?.ctx.settings.describe().find(row => row.ns === 'llm-pi-ai')
    expect(modelSettings()?.user).toMatchObject({ providers: { goai: {
      displayName: 'GoAI', apiKeyEnv: 'GOAI_GATEWAY_TOKEN', api: 'openai-completions',
      baseURL: `${upstreamOrigin}/admin/harness/v1`, models: listedModels, streamIdleTimeoutMs: 600_000,
      compat: { supportsUsageInStreaming: true },
    } } })
    expect(JSON.stringify(modelSettings())).not.toContain(gateway.gateway_token)
    expect(await scaffold.ctx.credentials.resolve(credentialRef(gateway.api_key_env))).toMatchObject({ value: gateway.gateway_token })
    expect(scaffold.ctx.llm.listConfigurableProviders()).toContainEqual(expect.objectContaining({ provider: 'goai', displayName: 'GoAI' }))
    await identity.click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('button', { name: 'Models', exact: true }).click()
    await settings.getByRole('button', { name: 'Edit GoAI (goai)', exact: true }).click()
    expect(await settings.getByRole('button', { name: 'Add model provider', exact: true }).count()).toBe(0)
    expect(await settings.getByRole('button', { name: 'Delete GoAI (goai)', exact: true }).count()).toBe(0)
    expect(await settings.getByRole('button', { name: 'Add model', exact: true }).count()).toBe(0)
    expect(await settings.getByLabel('API key', { exact: true }).count()).toBe(0)
    expect(await settings.getByLabel('Base URL', { exact: true }).count()).toBe(0)
    await settings.getByRole('button', { name: 'Fetch available models', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Choose models', exact: true })
    await picker.getByRole('checkbox', { name: 'another-model', exact: true }).uncheck()
    await picker.getByRole('button', { name: 'Update list', exact: true }).click()
    await settings.getByRole('button', { name: 'Apply', exact: true }).click()
    await settings.getByRole('button', { name: 'Edit GoAI (goai)', exact: true }).waitFor()
    expect(modelSettings()?.user).toMatchObject({ providers: { goai: {
      apiKeyEnv: gateway.api_key_env,
      baseURL: `${upstreamOrigin}/admin/harness/v1`,
      models: [listedModels[0]],
    } } })
    expect(await scaffold.ctx.credentials.resolve(credentialRef(gateway.api_key_env))).toMatchObject({ value: gateway.gateway_token })
    await page.reload()
    await identity.click()
    expect(await page.getByRole('menuitem', { name: 'Feedback', exact: true }).count()).toBe(0)
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    const signOut = page.getByRole('dialog', { name: 'Sign out', exact: true })
    const confirmSignOut = signOut.getByRole('button', { name: 'Sign out', exact: true })
    await confirmSignOut.click()
    await signOut.getByText('Sign-out failed. Try again.').waitFor()
    await identity.waitFor()
    logoutCode = 200
    await confirmSignOut.click()
    const accountMenu = page.getByRole('button', { name: 'Account menu', exact: true })
    needsOrganization = false
    listedModels = []
    gateway.gateway_token = 'synthetic-refreshed-gateway-key'
    await accountMenu.click()
    await submitCredentials()
    await identity.click()
    expect(modelSettings()?.user).toMatchObject({ providers: { goai: { models: [] } } })
    expect(modelAuthorization).toEqual(['Bearer synthetic-gateway-key', 'Bearer synthetic-gateway-key', 'Bearer synthetic-refreshed-gateway-key'])
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await settings.getByRole('button', { name: 'Account', exact: true }).click()
    const account = settings.getByRole('region', { name: 'Account', exact: true })
    await account.getByText('Test Organization', { exact: true }).waitFor()
    logoutCode = 401
    await account.getByRole('button', { name: 'Sign out', exact: true }).click()
    await confirmSignOut.click()
    await account.getByRole('button', { name: 'Sign in to HighYun', exact: true }).waitFor()
    await account.getByRole('button', { name: 'Sign in to HighYun', exact: true }).click()
    await loginPage.waitFor()
    await settings.waitFor({ state: 'hidden' })
    await loginPage.getByRole('button', { name: 'Back', exact: true }).click()
    await loginPage.waitFor({ state: 'hidden' })
    await accountMenu.waitFor()
    expect(calls).toEqual([
      { path: '/admin/harness/login', body: { mobile: '13900139000', password: 'IHRlc3QgcGFzc3dvcmQg' } },
      ...Array.from({ length: 2 }, () => ({
        path: '/admin/harness/login/org', body: { mobile: '13900139000', password: 'IHRlc3QgcGFzc3dvcmQg', org_id: 'sample-org' },
      })),
      { path: '/admin/harness/logout', body: {} },
      { path: '/admin/harness/logout', body: {} },
      { path: '/admin/harness/login', body: { mobile: '13900139000', password: 'IHRlc3QgcGFzc3dvcmQg' } },
      { path: '/admin/harness/logout', body: {} },
    ])
    expect(logoutAuthorization).toEqual(Array(3).fill('Bearer synthetic-test-token'))
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-test-token')

    const { ctx } = scaffold
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const otherOwner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const invoke = (peer: typeof owner, method: string, args: Record<string, unknown> = {}) =>
      ctx.typertGateway.invoke({ peer, namespace: 'highyunAccount', method, args })
    try {
      needsOrganization = true
      await expect(invoke(owner, 'login', { mobile: '123', password: 'hidden' })).resolves.toEqual({ status: 'error', code: 'mobile' })
      const started = await invoke(owner, 'login', { mobile: '13900139000', password: ' test password ' }) as HighyunLoginResult
      if (started.status !== 'select-org') throw new Error('expected an organization challenge')
      const choice = { challenge: started.challenge, orgId: 'sample-org' }
      await expect(invoke(otherOwner, 'selectOrg', choice)).resolves.toEqual({ status: 'error', code: 'expired' })
      await expect(invoke(owner, 'selectOrg', { ...choice, orgId: 'unlisted-org' })).resolves.toEqual({ status: 'error', code: 'organization' })
      const received = Promise.withResolvers<undefined>()
      const release = Promise.withResolvers<undefined>()
      holdOrganization = { received: () => { received.resolve(undefined) }, release: release.promise }
      const pending = invoke(owner, 'selectOrg', choice)
      try {
        await received.promise
        await invoke(owner, 'cancel', { challenge: started.challenge })
      } finally {
        release.resolve(undefined)
      }
      await expect(pending).resolves.toEqual({ status: 'error', code: 'expired' })
      await expect(invoke(owner, 'getState')).resolves.toEqual({ status: 'signed-out' })
      expect(await ctx.credentials.readRecord(key)).toMatchObject({ kind: 'grant', payload: { [prodIssuer]: prodSession } })
    } finally {
      await Promise.all([owner.dispose(), otherOwner.dispose()])
    }
  } finally {
    await browser?.close()
    await scaffold?.close()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => { upstream.close(() => { resolve() }); upstream.closeAllConnections() })
  }
})
