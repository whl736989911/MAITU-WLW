/** Platform review conclusions (008-4). The six defaults stay in this order; legacy codes remain readable for history only. */
export interface AlarmReviewReason {
  code: string
  label: string
  require_remark: boolean
  enabled: boolean
  built_in?: boolean
  legacy?: boolean
  sort_order?: number
}
export interface AlarmReviewReasons { revision: number; items: AlarmReviewReason[] }

export const defaultReviewReasons: AlarmReviewReasons = {
  revision: 0,
  items: [
    { code: 'TRUE_FIRE', label: '火警', require_remark: false, enabled: true, built_in: true, legacy: false, sort_order: 1 },
    { code: 'TEST', label: '测试', require_remark: false, enabled: true, built_in: true, legacy: false, sort_order: 2 },
    { code: 'COOKING', label: '做饭', require_remark: false, enabled: true, built_in: true, legacy: false, sort_order: 3 },
    { code: 'DUST', label: '灰尘', require_remark: false, enabled: true, built_in: true, legacy: false, sort_order: 4 },
    { code: 'BURNING_PAPER', label: '烧纸', require_remark: false, enabled: true, built_in: true, legacy: false, sort_order: 5 },
    { code: 'OTHER', label: '其他', require_remark: true, enabled: true, built_in: true, legacy: false, sort_order: 6 },
    { code: 'FALSE_ALARM', label: '误报', require_remark: false, enabled: false, built_in: false, legacy: true, sort_order: 90 },
    { code: 'DEVICE_ALARM', label: '设备报警', require_remark: false, enabled: false, built_in: false, legacy: true, sort_order: 91 },
  ],
}
export const legacyConclusionLabels: Record<string, string> = { FALSE_ALARM: '误报', DEVICE_ALARM: '设备报警' }
export const defaultConclusionLabels: Record<string, string> = Object.fromEntries(defaultReviewReasons.items.map(item => [item.code, item.label]))
export function normalizeReviewReasons(value: unknown): AlarmReviewReasons | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (!Number.isSafeInteger(record.revision) || (record.revision as number) < 0 || !Array.isArray(record.items) || record.items.length === 0) return null
  const items: AlarmReviewReason[] = []
  for (const raw of record.items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as Record<string, unknown>
    if (typeof item.code !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(item.code) || typeof item.label !== 'string' || !item.label.trim() || typeof item.require_remark !== 'boolean' || typeof item.enabled !== 'boolean') return null
    if (item.built_in !== undefined && typeof item.built_in !== 'boolean') return null
    if (item.legacy !== undefined && typeof item.legacy !== 'boolean') return null
    if (item.sort_order !== undefined && (typeof item.sort_order !== 'number' || !Number.isSafeInteger(item.sort_order))) return null
    items.push({ code: item.code, label: item.label, require_remark: item.require_remark, enabled: item.enabled, built_in: item.built_in, legacy: item.legacy, sort_order: item.sort_order })
  }
  return { revision: record.revision as number, items }
}
function resolveCatalog(reasons?: AlarmReviewReasons | null): AlarmReviewReasons {
  return normalizeReviewReasons(reasons) ?? defaultReviewReasons
}
/** Enabled non-legacy options offered for a new review/correction, in configured order. */
export function selectableReasons(reasons?: AlarmReviewReasons | null): AlarmReviewReason[] {
  return resolveCatalog(reasons).items.filter(item => item.enabled && !item.legacy).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.code.localeCompare(b.code))
}
/** Codes that may appear on a stored alarm (all catalog entries, including disabled and legacy). */
export function conclusionCodes(reasons?: AlarmReviewReasons | null): string[] {
  return [...new Set(resolveCatalog(reasons).items.map(item => item.code))]
}
/** All catalog items in configured display order (for historical filters and labels). */
export function catalogItems(reasons?: AlarmReviewReasons | null): AlarmReviewReason[] {
  return resolveCatalog(reasons).items.slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.code.localeCompare(b.code))
}
export function conclusionLabel(code: string | null | undefined, reasons?: AlarmReviewReasons | null): string {
  if (code === null || code === undefined) return '未复核'
  return resolveCatalog(reasons).items.find(item => item.code === code)?.label ?? defaultConclusionLabels[code] ?? legacyConclusionLabels[code] ?? `未知结论（${code}）`
}
export function reasonFor(code: string, reasons?: AlarmReviewReasons | null): AlarmReviewReason | undefined {
  return resolveCatalog(reasons).items.find(item => item.code === code)
}
