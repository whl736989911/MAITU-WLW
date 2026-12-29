import { useEffect, useState } from 'react'

/** Keep the operator's own sound local to this browser session. */
export function useAlarmTone(active: boolean) {
  const [file, select] = useState<File>()
  const [blocked, setBlocked] = useState(false)
  useEffect(() => {
    if (!active || !file) return
    const url = URL.createObjectURL(file)
    const audio = new Audio(url)
    let current = true
    audio.loop = true
    void audio.play().then(() => { if (current) setBlocked(false) }, () => { if (current) setBlocked(true) })
    return () => {
      current = false
      audio.pause()
      URL.revokeObjectURL(url)
    }
  }, [active, file])
  return { file, select, blocked: active && blocked }
}
