import { useEffect, useState, type FormEvent } from 'react'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import {
  alarmMergePolicyApi,
  type AlarmMergeMode,
  type AlarmMergeOverride,
  type AlarmMergePlatform,
  type AlarmMergeSource,
} from '@/lib/alarm-merge-policy'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { ErrorNotice, Loading } from '@/components/common'
import { OperationConfirmation, useMutationAction } from '@/components/identity-common'

const SECONDS_FIELDS = [
  { key: 'gap_seconds', label: '间隔归并时间', hint: '相邻报警间隔不超过该值时归入同一组，使用来源时间' },
  { key: 'fixed_seconds', label: '时间段归并时间', hint: '按自然时间段对齐，包含起点、不含终点，不从首次报警起算' },
  { key: 'repeat_seconds', label: '未复核重复通知间隔', hint: '同组未复核期间，收到新的有效火警且距上一轮提醒达到该间隔才再次提醒' },
  { key: 'review_seconds', label: '复核有效时间', hint: '从完成复核起算；到期后收到同组新的有效火警立即重新进入待复核' },
] as const

type SecondsKey = typeof SECONDS_FIELDS[number]['key']
type UnitDraft = { mode: AlarmMergeMode | null; gap_seconds: string | null; fixed_seconds: string | null; repeat_seconds: string | null; review_seconds: string | null }
type PlatformDraft = { mode: AlarmMergeMode; gap_seconds: string; fixed_seconds: string; repeat_seconds: string; review_seconds: string }

const MODE_LABEL: Record<AlarmMergeMode, string> = { GAP: '间隔归并（GAP）', FIXED: '固定自然时间段（FIXED）' }
const SOURCE_LABEL: Record<AlarmMergeSource, string> = { PLATFORM: '平台默认', UNIT: '单位覆盖' }

function platformDraft(value: AlarmMergePlatform): PlatformDraft {
  return {
    mode: value.mode,
    gap_seconds: String(value.gap_seconds),
    fixed_seconds: String(value.fixed_seconds),
    repeat_seconds: String(value.repeat_seconds),
    review_seconds: String(value.review_seconds),
  }
}

function unitDraft(value: AlarmMergeOverride): UnitDraft {
  return {
    mode: value.mode,
    gap_seconds: value.gap_seconds === null ? null : String(value.gap_seconds),
    fixed_seconds: value.fixed_seconds === null ? null : String(value.fixed_seconds),
    repeat_seconds: value.repeat_seconds === null ? null : String(value.repeat_seconds),
    review_seconds: value.review_seconds === null ? null : String(value.review_seconds),
  }
}

function parseSeconds(raw: string | null, label: string): number | null {
  if (raw === null) return null
  const text = raw.trim()
  if (!/^\d+$/.test(text)) throw new Error(`${label}必须为1至604800秒的整数`)
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < 1 || value > 604800) throw new Error(`${label}必须为1至604800秒的整数`)
  return value
}

function secondsText(seconds: number) {
  return seconds % 60 === 0 ? `${seconds} 秒（${seconds / 60} 分钟）` : `${seconds} 秒`
}

function draftSecondsText(raw: string | null, fallback: number) {
  if (raw === null) return secondsText(fallback)
  const text = raw.trim()
  return /^\d+$/.test(text) ? secondsText(Number(text)) : '待填写'
}

function resolvedDraftValues(platform: AlarmMergePlatform, draft: UnitDraft): Record<SecondsKey | 'mode', string> {
  return {
    mode: MODE_LABEL[draft.mode ?? platform.mode],
    gap_seconds: draftSecondsText(draft.gap_seconds, platform.gap_seconds),
    fixed_seconds: draftSecondsText(draft.fixed_seconds, platform.fixed_seconds),
    repeat_seconds: draftSecondsText(draft.repeat_seconds, platform.repeat_seconds),
    review_seconds: draftSecondsText(draft.review_seconds, platform.review_seconds),
  }
}

export function AlarmMergeSettings({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const canRead = useSession(s => s.permissions.includes('alarm-base:read'))
  if (!canRead) return <ErrorNotice error={new Error('当前账户没有报警基础配置读取权限')} />
  return <AlarmMergeSettingsContent key={tenantId} tenantId={tenantId} canWrite={canWrite} />
}

function AlarmMergeSettingsContent({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const [section, setSection] = useState<'platform' | 'unit'>('platform')
  const platform = useResource('alarm-merge-policy-platform', signal => alarmMergePolicyApi.platform(signal))
  const unit = useResource(`alarm-merge-policy-unit:${tenantId}`, signal => alarmMergePolicyApi.unit(signal, tenantId))
  const [platformForm, setPlatformForm] = useState<PlatformDraft>({ mode: 'GAP', gap_seconds: '300', fixed_seconds: '600', repeat_seconds: '600', review_seconds: '1800' })
  const [unitForm, setUnitForm] = useState<UnitDraft>({ mode: null, gap_seconds: null, fixed_seconds: null, repeat_seconds: null, review_seconds: null })
  const [platformReason, setPlatformReason] = useState('')
  const [unitReason, setUnitReason] = useState('')
  const platformAction = useMutationAction()
  const unitAction = useMutationAction()

  useEffect(() => {
    if (platform.data) setPlatformForm(platformDraft(platform.data))
  }, [platform.data?.revision])
  useEffect(() => {
    if (unit.data) setUnitForm(unitDraft(unit.data.override))
  }, [unit.data?.revision])

  function editPlatform(next: PlatformDraft) { platformAction.touch(); setPlatformForm(next) }
  function editUnit(next: UnitDraft) { unitAction.touch(); setUnitForm(next) }

  function toggleUnitOverride(key: SecondsKey | 'mode', checked: boolean) {
    if (!unit.data) return
    if (key === 'mode') {
      editUnit({ ...unitForm, mode: checked ? unit.data.platform.mode : null })
    } else {
      editUnit({ ...unitForm, [key]: checked ? String(unit.data.platform[key]) : null })
    }
  }

  function savePlatform(event: FormEvent) {
    event.preventDefault()
    if (!canWrite || !platform.data) return
    if (!platformReason.trim()) { platformAction.setError(new Error('必须说明配置变更原因')); return }
    let gap = 0, fixed = 0, repeat = 0, review = 0
    try {
      gap = parseSeconds(platformForm.gap_seconds, '间隔归并时间') as number
      fixed = parseSeconds(platformForm.fixed_seconds, '时间段归并时间') as number
      repeat = parseSeconds(platformForm.repeat_seconds, '未复核重复通知间隔') as number
      review = parseSeconds(platformForm.review_seconds, '复核有效时间') as number
    } catch (error) { platformAction.setError(error); return }
    if (!platformAction.confirming) { platformAction.setConfirming(true); return }
    void platformAction.run(async (key, signal) => {
      const result = await alarmMergePolicyApi.savePlatform({
        expected_revision: platform.data?.revision ?? 0,
        mode: platformForm.mode,
        gap_seconds: gap,
        fixed_seconds: fixed,
        repeat_seconds: repeat,
        review_seconds: review,
        reason: platformReason.trim(),
      }, key, signal)
      setPlatformForm(platformDraft(result))
      setPlatformReason('')
    }, () => { platformAction.setConfirming(false); platform.refresh(); unit.refresh() })
  }

  function saveUnit(event: FormEvent) {
    event.preventDefault()
    if (!canWrite || !unit.data) return
    if (!unitReason.trim()) { unitAction.setError(new Error('必须说明配置变更原因')); return }
    let payload: { mode: AlarmMergeMode | null; gap_seconds: number | null; fixed_seconds: number | null; repeat_seconds: number | null; review_seconds: number | null } = { mode: null, gap_seconds: null, fixed_seconds: null, repeat_seconds: null, review_seconds: null }
    try {
      payload = {
        mode: unitForm.mode,
        gap_seconds: parseSeconds(unitForm.gap_seconds, '间隔归并时间'),
        fixed_seconds: parseSeconds(unitForm.fixed_seconds, '时间段归并时间'),
        repeat_seconds: parseSeconds(unitForm.repeat_seconds, '未复核重复通知间隔'),
        review_seconds: parseSeconds(unitForm.review_seconds, '复核有效时间'),
      }
    } catch (error) { unitAction.setError(error); return }
    if (!unitAction.confirming) { unitAction.setConfirming(true); return }
    void unitAction.run(async (key, signal) => {
      const result = await alarmMergePolicyApi.saveUnit({
        expected_revision: unit.data?.revision ?? 0,
        ...payload,
        reason: unitReason.trim(),
      }, key, signal, tenantId)
      setUnitForm(unitDraft(result.override))
      setUnitReason('')
    }, () => { unitAction.setConfirming(false); unit.refresh() })
  }

  const platformChanges: string[] = []
  if (platform.data) {
    const old = platformDraft(platform.data)
    if (old.mode !== platformForm.mode) platformChanges.push(`归并模式：${MODE_LABEL[old.mode]} → ${MODE_LABEL[platformForm.mode]}`)
    for (const field of SECONDS_FIELDS) {
      if (old[field.key] !== platformForm[field.key]) platformChanges.push(`${field.label}：${old[field.key]} 秒 → ${platformForm[field.key] || '未填写'} 秒`)
    }
  }

  const unitChanges: string[] = []
  if (unit.data) {
    const before: Record<SecondsKey | 'mode', string> = {
      mode: MODE_LABEL[unit.data.effective.mode],
      gap_seconds: secondsText(unit.data.effective.gap_seconds),
      fixed_seconds: secondsText(unit.data.effective.fixed_seconds),
      repeat_seconds: secondsText(unit.data.effective.repeat_seconds),
      review_seconds: secondsText(unit.data.effective.review_seconds),
    }
    const after = resolvedDraftValues(unit.data.platform, unitForm)
    const labels: Record<SecondsKey | 'mode', string> = { mode: '归并模式', gap_seconds: '间隔归并时间', fixed_seconds: '时间段归并时间', repeat_seconds: '未复核重复通知间隔', review_seconds: '复核有效时间' }
    for (const key of ['mode', 'gap_seconds', 'fixed_seconds', 'repeat_seconds', 'review_seconds'] as const) {
      if (before[key] !== after[key]) unitChanges.push(`${labels[key]}：${before[key]} → ${after[key]}`)
    }
  }

  return <Card><CardContent>
    <h2>火警归并与提醒</h2>
    <p className="muted-note">平台统一提供五项默认值，单位可逐项覆盖或恢复继承。归并模式二选一生效，重复提醒间隔与归并窗口独立计算。配置只影响后续新建报警组、后续重复提醒及之后完成的复核有效期；不拆分或改写已有报警组、历史复核和通知记录，也不补发通知。</p>
    <div className="list-toolbar" role="tablist" aria-label="火警归并与提醒配置范围">
      <Button type="button" role="tab" aria-selected={section === 'platform'} variant={section === 'platform' ? 'default' : 'outline'} onClick={() => setSection('platform')}>平台默认</Button>
      <Button type="button" role="tab" aria-selected={section === 'unit'} variant={section === 'unit' ? 'default' : 'outline'} onClick={() => setSection('unit')}>单位覆盖</Button>
    </div>

    {section === 'platform' ? <section aria-label="平台默认">
      {platform.loading && !platform.data ? <Loading /> : platform.error != null ? <ErrorNotice error={platform.error} retry={platform.refresh} /> : platform.data ? <form className="form-stack" onSubmit={savePlatform}>
        <div className="notice">
          <strong>平台默认 · revision {platform.data.revision}</strong>
          <p>适用于所有未单独覆盖对应项目的单位。{platform.data.updated_at ? `最近更新：${platform.data.updated_at}` : '当前为系统初始默认值。'}</p>
        </div>
        <div className="field"><Label htmlFor="platform-mode">归并模式</Label>
          <select id="platform-mode" className="native-select" value={platformForm.mode} disabled={!canWrite} onChange={e => editPlatform({ ...platformForm, mode: e.target.value as AlarmMergeMode })}>
            <option value="GAP">{MODE_LABEL.GAP}</option><option value="FIXED">{MODE_LABEL.FIXED}</option>
          </select>
        </div>
        {SECONDS_FIELDS.map(field => <div className="field" key={field.key}>
          <Label htmlFor={`platform-${field.key}`}>{field.label}（秒，1–604800）</Label>
          <Input id={`platform-${field.key}`} type="number" min={1} max={604800} step={1} value={platformForm[field.key]} disabled={!canWrite} onChange={e => editPlatform({ ...platformForm, [field.key]: e.target.value })} />
          <p className="muted-note">{field.hint}</p>
        </div>)}
        {canWrite ? <>
          <div className="field"><Label htmlFor="platform-reason">平台默认变更原因</Label><Input id="platform-reason" value={platformReason} maxLength={1000} disabled={platformAction.busy} onChange={e => { platformAction.touch(); setPlatformReason(e.target.value) }} /></div>
          {platformAction.error != null && <ErrorNotice error={platformAction.error} />}
          <Button type="submit" disabled={platformAction.busy}>保存平台默认</Button>
          {platformAction.confirming && <OperationConfirmation action={platformAction} title="确认保存平台默认" submitLabel="确认保存平台默认" refresh={() => { platformAction.setConfirming(false); platform.refresh() }} warning="仅影响未覆盖对应项目的单位及其后续新建报警组、后续重复提醒和之后完成的复核有效期；已有报警组、历史复核和通知记录不会被修改或补发。">
            <p>平台默认 revision：{platform.data.revision}</p>
            {platformChanges.length ? <ul>{platformChanges.map(change => <li key={change}>{change}</li>)}</ul> : <p>未修改任何参数，仅追加修订记录。</p>}
            <p>变更原因：{platformReason}</p>
          </OperationConfirmation>}
        </> : <div className="notice">当前为只读；没有平台默认写入权限。</div>}
      </form> : null}
    </section> : <section aria-label="单位覆盖">
      {unit.loading && !unit.data ? <Loading /> : unit.error != null ? <ErrorNotice error={unit.error} retry={unit.refresh} /> : unit.data ? <form className="form-stack" onSubmit={saveUnit}>
        <div className="notice">
          <strong>单位覆盖 · {unit.data.tenant_id} · revision {unit.data.revision}</strong>
          <p>取消勾选或点击“恢复继承”即改用平台默认。逐项展示当前生效值与来源；生效策略版本 {unit.data.effective_revision}。</p>
          <p>当前生效：{MODE_LABEL[unit.data.effective.mode]} · 间隔 {secondsText(unit.data.effective.gap_seconds)} · 时间段 {secondsText(unit.data.effective.fixed_seconds)} · 重复提醒 {secondsText(unit.data.effective.repeat_seconds)} · 复核有效 {secondsText(unit.data.effective.review_seconds)}</p>
        </div>
        <div className="field">
          <Label htmlFor="unit-mode">归并模式</Label>
          <p className="muted-note">平台默认：{MODE_LABEL[unit.data.platform.mode]} · 生效值：{MODE_LABEL[unit.data.effective.mode]} · 来源：{SOURCE_LABEL[unit.data.effective.mode_source]}</p>
          <label className="notification-checkbox"><input type="checkbox" aria-label="覆盖归并模式" checked={unitForm.mode !== null} disabled={!canWrite} onChange={e => toggleUnitOverride('mode', e.target.checked)} />使用单位覆盖</label>
          <select id="unit-mode" aria-label="归并模式" className="native-select" value={unitForm.mode ?? unit.data.platform.mode} disabled={!canWrite || unitForm.mode === null} onChange={e => editUnit({ ...unitForm, mode: e.target.value as AlarmMergeMode })}>
            <option value="GAP">{MODE_LABEL.GAP}</option><option value="FIXED">{MODE_LABEL.FIXED}</option>
          </select>
          <Button type="button" variant="outline" aria-label="恢复归并模式继承" disabled={!canWrite || unitForm.mode === null} onClick={() => editUnit({ ...unitForm, mode: null })}>恢复继承</Button>
        </div>
        {SECONDS_FIELDS.map(field => {
          const effective = unit.data!.effective[field.key]
          const source = unit.data!.effective[`${field.key}_source`]
          return <div className="field" key={field.key}>
            <Label htmlFor={`unit-${field.key}`}>{field.label}（秒，1–604800）</Label>
            <p className="muted-note">平台默认：{secondsText(unit.data!.platform[field.key])} · 生效值：{secondsText(effective)} · 来源：{SOURCE_LABEL[source]}</p>
            <label className="notification-checkbox"><input type="checkbox" aria-label={`覆盖${field.label}`} checked={unitForm[field.key] !== null} disabled={!canWrite} onChange={e => toggleUnitOverride(field.key, e.target.checked)} />使用单位覆盖</label>
            <Input id={`unit-${field.key}`} aria-label={`${field.label}（秒）`} type="number" min={1} max={604800} step={1} value={unitForm[field.key] ?? String(unit.data!.platform[field.key])} disabled={!canWrite || unitForm[field.key] === null} onChange={e => editUnit({ ...unitForm, [field.key]: e.target.value })} />
            <Button type="button" variant="outline" aria-label={`恢复${field.label}继承`} disabled={!canWrite || unitForm[field.key] === null} onClick={() => editUnit({ ...unitForm, [field.key]: null })}>恢复继承</Button>
            <p className="muted-note">{field.hint}</p>
          </div>
        })}
        {canWrite ? <>
          <div className="field"><Label htmlFor="unit-reason">单位覆盖变更原因</Label><Input id="unit-reason" value={unitReason} maxLength={1000} disabled={unitAction.busy} onChange={e => { unitAction.touch(); setUnitReason(e.target.value) }} /></div>
          {unitAction.error != null && <ErrorNotice error={unitAction.error} />}
          <Button type="submit" disabled={unitAction.busy}>保存单位覆盖</Button>
          {unitAction.confirming && <OperationConfirmation action={unitAction} title="确认保存单位覆盖" submitLabel="确认保存单位覆盖" refresh={() => { unitAction.setConfirming(false); unit.refresh() }} warning="仅影响目标单位后续新建报警组、后续重复提醒和之后完成的复核有效期；已有报警组不拆分、不改写、不补发通知；历史复核和通知记录不变。">
            <p>目标单位：{unit.data.tenant_id}；单位覆盖 revision：{unit.data.revision}</p>
            {unitChanges.length ? <ul>{unitChanges.map(change => <li key={change}>{change}</li>)}</ul> : <p>未修改任何生效值；如清除覆盖则恢复继承平台默认。</p>}
            <p>变更原因：{unitReason}</p>
          </OperationConfirmation>}
        </> : <div className="notice">当前为只读；没有单位覆盖写入权限。</div>}
      </form> : null}
    </section>}
  </CardContent></Card>
}
