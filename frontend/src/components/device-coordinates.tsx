import { useState, type FormEvent } from 'react'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { ErrorNotice, Loading } from './common'

export function DeviceCoordinates({ deviceId, tenantId, refresh }: { deviceId: string; tenantId: string; refresh: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [clear, setClear] = useState(false)
  const [error, setError] = useState<unknown>()
  const location = useResource(`location:${tenantId}:${deviceId}`, signal => api.deviceLocation(deviceId, tenantId, signal), open)
  const point = location.data
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!point || busy) return
    const data = new FormData(event.currentTarget)
    const lat = String(data.get('latitude') ?? '').trim(), lng = String(data.get('longitude') ?? '').trim()
    const latitude = Number(lat), longitude = Number(lng)
    if (!clear && (!lat || !lng || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180)) {
      setError(new Error('请填写有效纬度（-90 至 90）和经度（-180 至 180）')); return
    }
    setError(undefined); setBusy(true)
    try {
      const expected_revision = point.revision
      if (clear) await api.clearDeviceLocation(deviceId, { expected_revision }, undefined, tenantId)
      else await api.setDeviceLocation(deviceId, { latitude, longitude, expected_revision }, undefined, tenantId)
      setOpen(false)
      setClear(false)
      refresh()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return <div className="device-detail-technical">
    <Button variant="link" size="sm" aria-expanded={open} disabled={busy} onClick={() => { setOpen(!open); setClear(false); setError(undefined) }}>维护坐标</Button>
    {open && (location.loading ? <Loading/> : location.error != null ? <ErrorNotice error={location.error} retry={location.refresh}/> : point &&
      <form className="form-stack" onSubmit={save}>
        <p className="muted-note">坐标只用于定位，不变更安装点。</p>
        <label>纬度（-90..90）<Input name="latitude" inputMode="decimal" disabled={clear || busy} defaultValue={point.latitude ?? ''}/></label>
        <label>经度（-180..180）<Input name="longitude" inputMode="decimal" disabled={clear || busy} defaultValue={point.longitude ?? ''}/></label>
        {error != null && <ErrorNotice error={error}/>}
        {clear && <p role="alert">确认清除这台设备的坐标？</p>}
        <Button type="submit" disabled={busy}>{clear ? '确认清除坐标' : '保存坐标'}</Button>
        {point.latitude != null && <Button type="button" variant="outline" disabled={busy} onClick={() => setClear(!clear)}>{clear ? '取消清除' : '清除坐标'}</Button>}
      </form>)}
  </div>
}
