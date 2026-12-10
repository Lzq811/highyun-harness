/** Welcome page with a required explicit start. */
import type { Ref } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopOnboardingProps } from './onboarding-contract.ts'
import logo from './assets/onboarding-highyun.svg'
import css from './DesktopOnboarding.module.css'

/** @param props - localized content, focus target and navigation. @returns the welcome step. */
export function OnboardingWelcomeStep({ t, heading, busy, onStart }: Pick<DesktopOnboardingProps, 't'> & {
  heading: Ref<HTMLHeadingElement>
  busy: boolean
  onStart: () => void
}) {
  return <div className={`${css.content} ${css.welcome}`}>
    <div className={css.copy}>
      <h1 id="desktop-onboarding-title" ref={heading} tabIndex={-1}>{t('onboardingWelcome')} <em className={css.brand}>{t('onboardingBrand')}</em></h1>
      <p className={css.heroDescription}>{t('onboardingIntroduction')}</p>
      <Button variant="primary" className={`${css.action} ${css.start}`} disabled={busy} onClick={onStart}>{t('onboardingStart')}</Button>
    </div>
    <div className={`${css.illustration} ${css.welcomeIllustration}`} aria-hidden="true">
      <img src={logo} width="4790" height="418" alt="" />
    </div>
  </div>
}
