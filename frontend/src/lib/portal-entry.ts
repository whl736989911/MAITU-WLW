import type { Audience } from './types'

export function portalAudience(path: string): Audience {
  if (/^\/field(?:\/login)?\/?$/.test(path)) return 'field'
  return /^\/customer(?:\/login)?\/?$/.test(path) ? 'customer' : 'management'
}

export function portalPath(audience: Audience, login: boolean): string {
  return `/${audience}${login ? '/login' : ''}`
}
