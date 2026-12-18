/** Models settings plugin configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Models settings policy synced to the browser. */
export interface ModelsConfig {
  /** Offer the browser API-key step automatically when no native shell owns credential onboarding. */
  credentialOnboarding: Volatile<boolean>
  /** Allow adding, editing, and removing providers in Models settings. */
  allowModelEditing: Volatile<boolean>
}
