import { useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/common'
import { downloadMaintenancePhoto, type MaintenanceRecordPhoto } from '@/lib/maintenance-records'

/** Shared photo viewer/downloader for management records and field history. */
export function MaintenancePhotos({ audience, recordId, photos }: { audience: 'management' | 'field'; recordId: string; photos: MaintenanceRecordPhoto[] }) {
  const [expanded, setExpanded] = useState(false)
  if (!photos?.length) return null
  return <div>
    <Button type="button" variant="outline" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      现场照片 {photos.length} 张
    </Button>
    {expanded && <div className="photo-list flex flex-wrap gap-3">
      {photos.map(photo => <PhotoItem key={photo.id} audience={audience} recordId={recordId} photo={photo}/>)}
    </div>}
  </div>
}

function PhotoItem({ audience, recordId, photo }: { audience: 'management' | 'field'; recordId: string; photo: MaintenanceRecordPhoto }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState<unknown>()
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    let active = true
    let objectUrl = ''
    const controller = new AbortController()
    setLoading(true)
    void downloadMaintenancePhoto(audience, recordId, photo.id, controller.signal).then(blob => {
      if (!active) return
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }, caught => {
      if (active && !controller.signal.aborted) setError(caught)
    }).finally(() => { if (active) setLoading(false) })
    return () => {
      active = false
      controller.abort()
      pending.current?.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [audience, recordId, photo.id])
  async function download() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    let objectUrl = ''
    try {
      const blob = await downloadMaintenancePhoto(audience, recordId, photo.id, controller.signal)
      if (controller.signal.aborted) return
      const link = document.createElement('a')
      objectUrl = URL.createObjectURL(blob)
      link.href = objectUrl; link.download = photo.name || '现场照片.jpg'; link.click()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    } catch (caught) { setError(caught) }
    finally { pending.current = null }
  }
  return <figure className="photo-item flex flex-col gap-1">
    {error != null ? <ErrorNotice error={error}/>
      : url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={photo.name} style={{ maxWidth: 180, maxHeight: 135, objectFit: 'cover' }}/></a>
        : <span role="status">{loading ? '正在读取照片…' : '照片未读取'}</span>}
    <figcaption>{photo.name}{photo.size > 0 ? ` · ${Math.ceil(photo.size / 1024)}KB` : ''}</figcaption>
    {error == null && <Button type="button" variant="outline" size="sm" onClick={() => void download()}><Download/>下载</Button>}
  </figure>
}
