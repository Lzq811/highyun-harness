import { useEffect, useRef, useState } from 'react'
import type { HighyunLoginActions, HighyunLoginResult } from '@deepseek-ai/dsh-highyun-account/types'
import './highyun-login.css'

const EYE_CONTOUR = 'M1.5 8C2.9 5.25 5.25 3.5 8 3.5C10.75 3.5 13.1 5.25 14.5 8C13.1 10.75 10.75 12.5 8 12.5C5.25 12.5 2.9 10.75 1.5 8Z'
const EYE_PATH = `${EYE_CONTOUR}M10 8C10 9.1 9.1 10 8 10C6.9 10 6 9.1 6 8C6 6.9 6.9 6 8 6C9.1 6 10 6.9 10 8Z`
const EYE_OFF_PATH = `${EYE_CONTOUR}M2.5 2.5L13.5 13.5`

export const highyunCopy = (locale: string) => locale.toLowerCase().startsWith('zh') ? {
  title: '登录高云账号', mobile: '手机号', password: '密码', org: '选择组织', choose: '请选择组织',
  mobileHint: '请输入 11 位手机号', passwordHint: '请输入密码', revealPassword: '显示密码', hidePassword: '隐藏密码',
  orgDescription: '此手机号关联多个组织，请选择要登录的组织。', working: '登录中…',
  submit: '登录', confirm: '确认组织', back: '返回', name: '账号', signOut: '退出登录', signOutError: '退出失败，请重试',
  cancel: '取消', close: '关闭', signingOut: '正在退出…', signOutDescription: '退出后，需要重新登录才能使用此高云账号。',
  expired: '登录已失效，请重新登录', error: '登录失败，请重试', timeout: '请求超时，请重试',
  protocol: '登录接口返回格式不符',
  network: '无法连接高云服务，请检查网络', invalid: '请输入有效的 11 位手机号',
  missing: '请输入密码', mismatch: '登录返回的组织有误，请重试',
  challenge: '组织选择已过期，请重新登录', storage: '无法保存账号会话，请重试',
  gatewayModels: '无法获取网关模型列表，请检查网关后重试',
} : {
  title: 'Sign in to HighYun', mobile: 'Mobile number', password: 'Password', org: 'Organization', choose: 'Select an organization',
  mobileHint: 'Enter your 11-digit mobile number', passwordHint: 'Enter your password', revealPassword: 'Show password', hidePassword: 'Hide password',
  orgDescription: 'This number belongs to multiple organizations. Choose one to continue.', working: 'Signing in…',
  submit: 'Sign in', confirm: 'Confirm organization', back: 'Back', name: 'Account', signOut: 'Sign out', signOutError: 'Sign-out failed. Try again.',
  cancel: 'Cancel', close: 'Close', signingOut: 'Signing out…', signOutDescription: 'To use this HighYun account again, sign back in.',
  expired: 'Your session expired. Please sign in again.', error: 'Sign-in failed. Try again.', timeout: 'The request timed out. Try again.',
  protocol: 'The sign-in response has an unexpected format',
  network: 'Could not reach HighYun. Check your connection.', invalid: 'Enter a valid 11-digit mobile number.',
  missing: 'Enter your password.', mismatch: 'The service returned a different organization. Try again.',
  challenge: 'Organization selection expired. Sign in again.', storage: 'Could not save the session. Try again.',
  gatewayModels: 'Could not fetch models from the gateway. Check the gateway and try again.',
}

export function HighyunLoginForm({ actions, locale, onSuccess, onBack }: {
  actions: HighyunLoginActions
  locale: string
  onSuccess: () => void
  onBack: () => void
}) {
  const t = highyunCopy(locale)
  const [mobile, setMobile] = useState('')
  const [password, setPassword] = useState('')
  const [revealed, setRevealed] = useState(false)
  const [orgId, setOrgId] = useState('')
  const [selection, setSelection] = useState<Extract<HighyunLoginResult, { status: 'select-org' }>>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const pending = useRef(false)
  const challenge = useRef<string | undefined>(undefined)
  const actionRef = useRef(actions)
  actionRef.current = actions
  const mobileInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const orgInput = useRef<HTMLSelectElement>(null)
  const errorNode = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    active.current = true
    mobileInput.current?.focus({ preventScroll: true })
    return () => {
      active.current = false
      if (challenge.current !== undefined || pending.current) void actionRef.current.cancel(challenge.current ?? '').catch(() => undefined)
    }
  }, [])
  useEffect(() => { if (selection !== undefined) orgInput.current?.focus() }, [selection])
  useEffect(() => { if (error !== '') errorNode.current?.focus() }, [error])

  async function submit(): Promise<void> {
    if (pending.current) return
    if (selection === undefined && !/^1[3-9][0-9]{9}$/u.test(mobile.trim())) {
      setError(t.invalid); mobileInput.current?.focus(); return
    }
    if (selection === undefined && password === '') {
      setError(t.missing); passwordInput.current?.focus(); return
    }
    if (selection !== undefined && orgId === '') { setError(t.choose); orgInput.current?.focus(); return }
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = selection === undefined
        ? await actions.login(mobile.trim(), password) : await actions.selectOrg(selection.challenge, orgId)
      if (!active.current) return
      if (result.status === 'signed-in') {
        challenge.current = undefined
        pending.current = false
        setPassword('')
        onSuccess()
      } else if (result.status === 'select-org') {
        setPassword('')
        setRevealed(false)
        challenge.current = result.challenge
        setSelection(result)
      } else {
        if (result.code === 'expired' && selection !== undefined) {
          challenge.current = undefined
          setSelection(undefined)
          setOrgId('')
        }
        setError(result.code === 'protocol'
          ? (result.message === undefined ? t.protocol : `${t.protocol} (${result.message})`)
          : result.message ?? ({
            mobile: t.invalid, password: t.missing, timeout: t.timeout, network: t.network,
            protocol: t.error, organization: t.mismatch, expired: t.challenge, rejected: t.error,
            storage: t.storage, busy: t.error, 'gateway-models': t.gatewayModels,
          })[result.code])
      }
    } catch { if (active.current) setError(t.error) }
    finally { pending.current = false; if (active.current) setBusy(false) }
  }

  function back(): void {
    if (selection === undefined) { onBack(); return }
    void actions.cancel(selection.challenge).catch(() => undefined)
    challenge.current = undefined
    setSelection(undefined)
    setOrgId('')
    setError('')
    setRevealed(false)
    queueMicrotask(() => { mobileInput.current?.focus() })
  }

  return <form className="highyun-login-form highyun-credentials" aria-busy={busy} noValidate onSubmit={(event) => { event.preventDefault(); void submit() }}>
    {selection === undefined ? <>
      <div className="highyun-field">
        <label htmlFor="highyun-login-mobile">{t.mobile}</label>
        <input id="highyun-login-mobile" ref={mobileInput} type="tel" inputMode="numeric" autoComplete="username"
          placeholder={t.mobileHint}
          required value={mobile} disabled={busy} onChange={(event) => { setMobile(event.target.value); setError('') }} />
      </div>
      <div className="highyun-field">
        <label htmlFor="highyun-login-password">{t.password}</label>
        <div className="highyun-password">
          <input id="highyun-login-password" ref={passwordInput} type={revealed ? 'text' : 'password'} autoComplete="current-password"
            placeholder={t.passwordHint}
            required value={password} disabled={busy} onChange={(event) => { setPassword(event.target.value); setError('') }} />
          {password === '' ? null : <button type="button" className="highyun-password-toggle"
            aria-label={revealed ? t.hidePassword : t.revealPassword} aria-pressed={revealed} disabled={busy}
            // Safari gives a clicked button no focus, so pressing the toggle keeps the input.
            onMouseDown={(event) => { event.preventDefault() }}
            onClick={() => { setRevealed(!revealed) }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" aria-hidden="true">
              <path d={revealed ? EYE_OFF_PATH : EYE_PATH} />
            </svg>
          </button>}
        </div>
      </div>
    </> : <>
      <p className="highyun-org-description">{t.orgDescription}</p>
      <label>{t.org}<select ref={orgInput} required disabled={busy} value={orgId} onChange={(event) => { setOrgId(event.target.value); setError('') }}>
        <option value="" disabled>{t.choose}</option>
        {selection.orgs.map(org => <option key={org.org_id} value={org.org_id}>{org.org_name} ({org.name})</option>)}
      </select></label>
    </>}
    {error !== '' && <p ref={errorNode} role="alert" tabIndex={-1}>{error}</p>}
    <div className="highyun-login-actions">
      <button type="submit" className="highyun-login-submit" disabled={busy}>
        {busy ? t.working : selection === undefined ? t.submit : t.confirm}
      </button>
      <button type="button" className="highyun-login-back" disabled={busy} onClick={back}>{t.back}</button>
    </div>
  </form>
}
