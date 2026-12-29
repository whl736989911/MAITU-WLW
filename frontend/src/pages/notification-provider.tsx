import { useEffect, useState, type FormEvent } from 'react'
import { MessageSquareText, RefreshCw, Save, Send, ShieldCheck } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import type { NotificationChannelTestAcceptance, NotificationChannelTestFinalResult, NotificationProvider, NotificationProviderTest } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ErrorNotice, Loading, PageHeading } from '@/components/common'
import { useSession } from '@/lib/store'
import { PageHelp } from '@/components/page-tools'
import { WechatConfigPanel } from '@/components/wechat-config'

type Form = { smsEnabled: boolean; voiceEnabled: boolean; sign: string; smsCode: string; ttsCode: string; called: string; smsEndpoint: string; voiceEndpoint: string; accessKeyId: string; accessKeySecret: string }
const empty: Form = { smsEnabled: false, voiceEnabled: false, sign: '', smsCode: '', ttsCode: '', called: '', smsEndpoint: 'https://dysmsapi.aliyuncs.com/', voiceEndpoint: 'https://dyvmsapi.aliyuncs.com/', accessKeyId: '', accessKeySecret: '' }
const acceptanceLabels: Record<NotificationChannelTestAcceptance, string> = { PENDING: '提交处理中，结果待核对', ACCEPTED: '厂商已受理', REJECTED: '厂商已拒绝', UNKNOWN: '受理结果未知' }
const finalLabels: Record<NotificationChannelTestFinalResult, string> = { UNCONFIRMED: '最终结果未确认', FAILED: '明确失败', DELIVERED: '已送达', HEARD_FULL: '已完整收听', CONNECTED_PARTIAL: '已接通未听完', NOT_CONNECTED: '未接通' }
export function NotificationProviderPage() {
  const canWrite = useSession(s => s.permissions.includes('notification-config:write'))
  const provider = useResource('notification-provider', signal => api.notificationProvider(signal))
  const status = useResource('notification-provider-status', signal => api.notificationProviderStatus(signal))
  const [form, setForm] = useState<Form>(empty), [revision, setRevision] = useState(0), [notice, setNotice] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [testChannel, setTestChannel] = useState<'SMS' | 'VOICE'>('SMS'), [testPhone, setTestPhone] = useState(''), [testResult, setTestResult] = useState<NotificationProviderTest | null>(null), [testKey, setTestKey] = useState<string | null>(null)
  useEffect(() => { if (provider.data) hydrate(provider.data) }, [provider.data])
  function hydrate(value: NotificationProvider) { setForm({ smsEnabled: value.sms_enabled, voiceEnabled: value.voice_enabled, sign: value.sms_sign_name ?? '', smsCode: value.sms_template_code ?? '', ttsCode: value.tts_code ?? '', called: value.tts_called_show_number ?? '', smsEndpoint: value.sms_endpoint, voiceEndpoint: value.voice_endpoint, accessKeyId: '', accessKeySecret: '' }); setRevision(value.revision) }
  function field<K extends keyof Form>(key: K, value: Form[K]) { setForm(previous => ({ ...previous, [key]: value })); setNotice(''); setError('') }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!canWrite) { setError('当前账户没有通知通道写入权限'); return }; setError(''); setNotice('')
    const legacyActive = provider.data?.legacy_override_active === true
    const impact = legacyActive
      ? '旧版“真实报警测试号码替代”仍处于开启状态。保存将解除该替代并记录解除时间；解除前为防止存量待发任务改发真实联系人，相关自动派发会被阻断。解除后正式通知只按生效规则发送给有资格联系人，请先核对未处理火警和待发记录。'
      : '将保存影响全平台后续通知的通道配置。联系人范围和发送资格仍由服务端逐次核验。'
    if (!window.confirm(`${impact}继续保存？`)) return
    setBusy(true)
    try {
      const body = { sms_enabled: form.smsEnabled, voice_enabled: form.voiceEnabled, sms_sign_name: form.sign || null, sms_template_code: form.smsCode || null, tts_code: form.ttsCode || null, tts_called_show_number: form.called || null, sms_endpoint: form.smsEndpoint, voice_endpoint: form.voiceEndpoint, access_key_id: form.accessKeyId || null, access_key_secret: form.accessKeySecret || null, confirm_legacy_override_clear: legacyActive, expected_revision: revision }
      const saved = await api.updateNotificationProvider(body, crypto.randomUUID())
      hydrate(saved); setNotice(legacyActive ? '通知通道配置已保存，旧测试号码替代已解除并记录解除时间。' : '通知通道配置已保存。密钥只写不读。'); provider.refresh(); status.refresh()
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  function changeTestChannel(value: 'SMS' | 'VOICE') { setTestChannel(value); setTestKey(null); setTestResult(null); setError('') }
  function changeTestPhone(value: string) { setTestPhone(value); setTestKey(null); setTestResult(null); setError('') }
  async function test() {
    if (!canWrite) { setError('当前账户没有通知通道写入权限'); return }
    setTestResult(null); setError('')
    const phone = testPhone.trim()
    if (!phone) { setError('请输入本次测试接收号码'); return }
    if (!window.confirm(`将向 ${phone} 发送一条真实${testChannel === 'SMS' ? '短信' : '语音'}通道测试。本次发送由平台承担可能产生的费用，不扣减任何客户账户次数，不修改正式联系人，不触发报警升级或重复提醒；厂商受理不等于送达或接听，结果未知不会自动重发。继续？`)) return
    setBusy(true)
    const key = testKey ?? crypto.randomUUID()
    setTestKey(key)
    try {
      const result = await api.testNotificationProvider({ channel: testChannel, phone, confirmed: true }, key)
      setTestResult(result)
      if (result.acceptance === 'ACCEPTED' || result.acceptance === 'REJECTED') setTestKey(null)
    } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  return <>
    <PageHeading eyebrow="NOTIFICATION · 通道配置" title="短信与语音通道" description="配置真实通知通道、短信模板和语音模板。">
      <Button type="button" variant="outline" onClick={() => { provider.refresh(); status.refresh() }}><RefreshCw/>刷新</Button>
      <PageHelp title="通知通道与凭据"><p>短信与语音共用阿里云 AccessKey，分别配置模板及启用状态。页面中的全部配置通过同一个保存动作提交。</p><p>AccessKey ID 仅显示遮罩，Secret 只写不读；凭据输入留空表示保持现有值。保存需当前登录会话与服务端版本校验。</p><p>旧版真实报警测试号码替代已移除：正式火警不再改发测试号码。手动通道测试仅向本次明确输入的号码发送，由平台承担可能产生的费用，不扣客户次数，不改变正式联系人或报警规则。</p></PageHelp>
    </PageHeading>
    {status.error != null && <ErrorNotice error={status.error} retry={status.refresh}/>}
    {status.data && <div className="notice provider-live-status" role="status"><ShieldCheck size={15}/>真实发送：{status.data.real_enabled ? '已启用' : '已关闭'} · 短信凭据：{status.data.sms_ready ? '就绪' : '未就绪'} · 语音凭据：{status.data.voice_ready ? '就绪' : '未就绪'} · 密钥存储：{status.data.secret_storage_ready ? '可用' : '不可用'}</div>}
    {provider.data?.legacy_override_active && <div role="alert" className="notice danger-note">旧版测试接收号码替代仍处于开启状态：正式发送不再使用历史测试号码，解除前相关自动派发会被阻断。请核对未处理火警与待发记录后保存通道配置并明确确认解除；解除时间会留档。</div>}
    {provider.data && !provider.data.legacy_override_active && provider.data.legacy_override_cleared_at && <div role="status" className="notice">旧测试号码替代已于 {provider.data.legacy_override_cleared_at} 解除并记录。</div>}
    {!canWrite && <div role="status" className="notice">当前账户只有读取权限，不能保存配置或发送测试通知。</div>}
    {provider.loading ? <Loading/> : provider.error != null ? <ErrorNotice error={provider.error} retry={provider.refresh}/> : provider.data ? <>
      <form id="notification-provider-form" className="form-stack" onSubmit={save}>
        <fieldset className="provider-fieldset form-stack" disabled={!canWrite || busy}>
          <div className="provider-config-grid">
            <Card><CardContent><h2 className="section-heading"><MessageSquareText size={18}/>短信通道</h2><div className="form-stack">
              <label className="inline-check"><input type="checkbox" checked={form.smsEnabled} onChange={e => field('smsEnabled', e.target.checked)}/>启用短信通道</label>
              <div className="field"><Label htmlFor="provider-sign">短信签名</Label><Input id="provider-sign" value={form.sign} onChange={e => field('sign', e.target.value)} maxLength={200}/></div>
              <div className="field"><Label htmlFor="provider-sms-code">短信模板 ID</Label><Input id="provider-sms-code" value={form.smsCode} onChange={e => field('smsCode', e.target.value)} maxLength={100}/></div>
              <details className="secondary-controls"><summary>短信接入地址</summary><div className="field"><Label htmlFor="provider-sms-endpoint">短信接入地址</Label><Input id="provider-sms-endpoint" value={form.smsEndpoint} onChange={e => field('smsEndpoint', e.target.value)}/></div></details>
            </div></CardContent></Card>
            <Card><CardContent><h2 className="section-heading"><MessageSquareText size={18}/>语音通道</h2><div className="form-stack">
              <label className="inline-check"><input type="checkbox" checked={form.voiceEnabled} onChange={e => field('voiceEnabled', e.target.checked)}/>启用语音通道</label>
              <div className="field"><Label htmlFor="provider-tts-code">语音 TTS 模板 ID</Label><Input id="provider-tts-code" value={form.ttsCode} onChange={e => field('ttsCode', e.target.value)} maxLength={100}/></div>
              <div className="field"><Label htmlFor="provider-called">语音主叫号码</Label><Input id="provider-called" value={form.called} onChange={e => field('called', e.target.value)} maxLength={50} placeholder="可选，填写服务商分配的号码"/></div>
              <details className="secondary-controls"><summary>语音接入地址</summary><div className="field"><Label htmlFor="provider-voice-endpoint">语音接入地址</Label><Input id="provider-voice-endpoint" value={form.voiceEndpoint} onChange={e => field('voiceEndpoint', e.target.value)}/></div></details>
            </div></CardContent></Card>
          </div>
          <details className="secondary-controls"><summary>共用 AccessKey 凭据 · {provider.data.secret_configured ? '已配置' : '未配置'}</summary><div className="secondary-controls-body provider-config-grid">
            <div className="field"><Label htmlFor="provider-access-key">AccessKey ID</Label><Input id="provider-access-key" value={form.accessKeyId} placeholder={provider.data.access_key_id_masked ?? '未配置，留空保持不变'} onChange={e => field('accessKeyId', e.target.value)} autoComplete="off"/></div>
            <div className="field"><Label htmlFor="provider-secret">AccessKey Secret</Label><Input id="provider-secret" type="password" value={form.accessKeySecret} placeholder={provider.data.secret_configured ? '已配置，留空保持不变' : '只写不读'} onChange={e => field('accessKeySecret', e.target.value)} autoComplete="new-password"/></div>
          </div></details>
          <div className="provider-save-bar">
            <Button disabled={!canWrite || busy} type="submit"><Save/>{busy ? '保存中…' : '保存全部通道配置'}</Button>
            <span className="muted-note">版本 {revision} · {provider.data.updated_at ?? '尚未保存'}</span>
          </div>
        </fieldset>
      </form>
      <details className="secondary-controls"><summary>通道发送测试（独立手动测试 · 真实调用，可能计费）</summary><div className="secondary-controls-body form-stack">
        <div className="provider-config-grid">
          <div className="field"><Label htmlFor="test-channel">测试通道</Label><select id="test-channel" className="native-select" value={testChannel} onChange={e => changeTestChannel(e.target.value as 'SMS' | 'VOICE')} disabled={!canWrite || busy}><option value="SMS">短信</option><option value="VOICE">语音</option></select></div>
          <div className="field"><Label htmlFor="test-phone">测试号码</Label><Input id="test-phone" value={testPhone} onChange={e => changeTestPhone(e.target.value)} placeholder="本次明确输入的手机号或带区号座机" disabled={!canWrite || busy}/></div>
        </div>
        <p>仅向本次输入的号码发送真实测试通知，不扣减任何客户账户次数，不修改正式联系人或报警规则；平台承担可能产生的费用。厂商受理不等于送达或接听，受理结果与最终结果分开记录，结果未知不会自动重发。</p>
        <Button type="button" variant="outline" disabled={!canWrite || busy} onClick={test}><Send/>发送真实测试通知</Button>
      </div></details>
      {testResult && <div role="status" className={testResult.acceptance === 'ACCEPTED' ? 'notice success-note' : 'notice danger-note'}>
        <strong>受理结果：{acceptanceLabels[testResult.acceptance] ?? testResult.acceptance} · 最终结果：{finalLabels[testResult.final_result] ?? testResult.final_result}</strong>
        <div>通道测试编号 {testResult.id} · {testResult.channel} · {testResult.destination_masked} · {testResult.replayed ? '幂等重放（未重新发送）' : '本次已提交'}</div>
        <div>{testResult.code || '未提供厂商码'} · {testResult.provider_id ?? '无厂商回执 ID'}</div>
        {testResult.message && <div>{testResult.message}</div>}
        {testResult.acceptance === 'UNKNOWN' && <div>受理结果未知，系统不会自动重发；请核对发送记录后再决定是否重新发起测试。同一目标再次提交只会返回本次结果。</div>}
      </div>}
    </> : null}
    <WechatConfigPanel/>
    {error && <div role="alert" className="notice danger-note">{error}</div>}{notice && <div role="status" className="notice success-note">{notice}</div>}
  </>
}
