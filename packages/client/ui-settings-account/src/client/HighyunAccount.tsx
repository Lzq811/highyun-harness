import { useCallback, useState, useSyncExternalStore } from 'react'
import { Button, Modal, Menu, Toast, IconCloseOutlineRegular, IconEllipsisOutlineMedium, IconPaperPlaneOutlineRegular, IconSettingsOutlineRegular, IconUserOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HighyunAccountState, HighyunIdentity, HighyunLoginActions } from '@deepseek-ai/dsh-highyun-account/types'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { HighyunLoginForm, highyunCopy } from './HighyunLoginForm.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import logo from './assets/onboarding-highyun.svg'
import css from './AccountMenu.module.css'
import dialog from './HighyunSignOut.module.css'

export interface HighyunAccountInjected {
  readonly subscribe: (listener: () => void) => () => void
  readonly getState: () => HighyunAccountState
  readonly loginActions: HighyunLoginActions
  readonly openLogin: () => void
  readonly signOut: () => Promise<void>
  readonly language: () => string
  readonly contactUs: (() => void) | undefined
}

export function HighyunAccountMenu({
  subscribe, getState, openLogin, signOut, language, contactUs, wide, openSettings, settingsShortcut, t,
}: PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<HighyunAccountInjected>) {
  const state = useSyncExternalStore(subscribe, getState)
  const locale = language()
  const copy = highyunCopy(locale)
  const [open, setOpen] = useState(false)
  const [logout, setLogout] = useState(false)
  const [dismissedExpiry, setDismissedExpiry] = useState<HighyunAccountState>()
  const signedIn = state.status === 'signed-in'
  const identity = signedIn ? `${state.identity.name} · ${state.identity.org_name}` : undefined
  const dismissExpiry = useCallback(() => { setDismissedExpiry(state) }, [state])
  const closeMenu = useCallback(() => { setOpen(false) }, [])
  const closeSignOut = useCallback(() => { setLogout(false) }, [])
  const selectMenuItem = useCallback((id: string) => {
    setOpen(false)
    if (id === 'settings') openSettings()
    else if (id === 'feedback') contactUs?.()
    else if (id === 'account') {
      if (signedIn) setLogout(true)
      else openLogin()
    }
  }, [openSettings, contactUs, signedIn, openLogin])
  return <div className={css.root} data-inset={signedIn && wide}>
    {state.status === 'signed-out' && state.expired && dismissedExpiry !== state
      && <Toast text={copy.expired} onDone={dismissExpiry} />}
    <Menu open={open} side="top" portal autoFocus className={css.anchor}
      anchor={<button type="button" className={css.trigger} aria-label={identity ?? t('menu')}
        title={identity} data-collapsed={!wide} data-signed-out={!signedIn}
        aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(!open) }}>
        {signedIn ? <span className={css.avatar}><IconUserOutlineRegular size={15} /></span> : <IconEllipsisOutlineMedium size={14} />}
        {wide && <span className={css.label}>{identity ?? t('more')}</span>}
      </button>}
      items={[
        { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineRegular size={14} />, ...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }) },
        ...contactUs === undefined ? [] : [{ id: 'feedback', label: t('contactUs'), icon: <IconPaperPlaneOutlineRegular size={14} /> }],
        {
          id: 'account', label: signedIn ? copy.signOut : copy.submit,
          icon: signedIn ? <LogoutIcon /> : <IconUserOutlineRegular size={14} />,
        },
      ]}
      onClose={closeMenu} onSelect={selectMenuItem} />
    {logout && signedIn && <HighyunSignOut copy={copy} identity={state.identity} signOut={signOut} close={closeSignOut} />}
  </div>
}

export function HighyunLoginPage({ loginActions, language, close }: PropsRuntime<'shell.page'> & InjectFace<{
  loginActions: HighyunLoginActions
  language: () => string
  close: () => void
}>) {
  const locale = language()
  const copy = highyunCopy(locale)
  return <main className="highyun-login-page" aria-labelledby="highyun-login-title">
    <div className="highyun-login-rail" aria-hidden="true" />
    <div className="highyun-login-body">
      <div className="highyun-login-content">
        <header className="highyun-login-heading">
          <h1 id="highyun-login-title" aria-label={copy.title}>
            <img src={logo} alt="" width={4790} height={418} />
          </h1>
        </header>
        <HighyunLoginForm actions={loginActions} locale={locale} onBack={close} onSuccess={close} />
      </div>
    </div>
  </main>
}

function HighyunSignOut({ copy, identity, signOut, close }: {
  copy: ReturnType<typeof highyunCopy>
  identity: HighyunIdentity
  signOut: () => Promise<void>
  close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const dismiss = useCallback(() => { if (!busy) close() }, [busy, close])
  const confirm = useCallback(() => {
    setBusy(true)
    setError(false)
    void signOut().then(close, () => { setError(true) }).finally(() => { setBusy(false) })
  }, [signOut, close])
  return <Modal open headless title={copy.signOut} className={dialog.card ?? ''} onClose={dismiss}>
    <div className={dialog.content}>
      <header className={dialog.heading}>
        <h2>{copy.signOut}</h2>
        <Button size="sm" className={dialog.close} aria-label={copy.close} disabled={busy} onClick={dismiss}>
          <IconCloseOutlineRegular size={16} aria-hidden="true" />
        </Button>
      </header>
      <p className={dialog.description}>{copy.signOutDescription}</p>
      <div className={dialog.identity}>
        <span className={dialog.avatar} aria-hidden="true"><IconUserOutlineRegular size={18} /></span>
        <div className={dialog.details}>
          <strong>{identity.name}</strong>
          <span>{identity.org_name}</span>
        </div>
      </div>
      {error && <p className={dialog.error} role="alert">{copy.signOutError}</p>}
    </div>
    <footer className={dialog.actions}>
      <Button variant="outline" data-modal-autofocus disabled={busy} onClick={dismiss}>{copy.cancel}</Button>
      <Button variant="primary" disabled={busy} onClick={confirm}>
        <span role="status">{busy ? copy.signingOut : copy.signOut}</span>
      </Button>
    </footer>
  </Modal>
}

export function HighyunAccountSection({ subscribe, getState, openLogin, close, language, signOut }:
PropsRuntime<'settings.section'> & InjectFace<HighyunAccountInjected>) {
  const state = useSyncExternalStore(subscribe, getState)
  const locale = language()
  const copy = highyunCopy(locale)
  const [logout, setLogout] = useState(false)
  const closeSignOut = useCallback(() => { setLogout(false) }, [])
  return <section aria-label={copy.name} className="highyun-login-form">
    <h2>{copy.name}</h2>
    {state.status === 'signed-in' ? <>
      <dl>
        <dt>{copy.name}</dt><dd>{state.identity.name}</dd>
        <dt>{copy.mobile}</dt><dd>{state.identity.mobile}</dd>
        <dt>{copy.org}</dt><dd>{state.identity.org_name}</dd>
      </dl>
      <button type="button" className="secondary" onClick={() => { setLogout(true) }}>{copy.signOut}</button>
      {logout && <HighyunSignOut copy={copy} identity={state.identity}
        signOut={signOut} close={closeSignOut} />}
    </> : <button type="button" className="primary" onClick={() => { close(); openLogin() }}>{copy.title}</button>}
  </section>
}
