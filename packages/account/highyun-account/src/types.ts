/** Public account projections. These never contain upstream credentials. */
export interface HighyunOrganization {
  readonly org_id: string
  readonly org_name: string
  readonly name: string
}

export interface HighyunIdentity extends HighyunOrganization {
  readonly mobile: string
  readonly is_top: number
}

export type HighyunAccountState =
  | { readonly status: 'signed-out'; readonly expired?: true }
  | { readonly status: 'signed-in'; readonly identity: HighyunIdentity }

export type HighyunLoginError = 'mobile' | 'password' | 'timeout' | 'network' | 'protocol' | 'organization' | 'expired' | 'rejected' | 'storage' | 'busy' | 'gateway-models'

export type HighyunLoginResult =
  | { readonly status: 'signed-in' }
  | { readonly status: 'select-org'; readonly challenge: string; readonly orgs: readonly HighyunOrganization[] }
  | { readonly status: 'error'; readonly code: HighyunLoginError; readonly message?: string }

export interface HighyunLoginActions {
  login(mobile: string, password: string): Promise<HighyunLoginResult>
  selectOrg(challenge: string, orgId: string): Promise<HighyunLoginResult>
  cancel(challenge: string): Promise<unknown>
}
