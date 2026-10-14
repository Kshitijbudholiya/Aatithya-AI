import { useEffect, useState } from 'react'

/** Minimal hash router: "#/calls/12?x=1" -> path "/calls/12". */
function current(): string {
  const h = window.location.hash.replace(/^#/, '')
  return (h.split('?')[0] || '/').replace(/\/+$/, '') || '/'
}

export function useRoute(): string {
  const [path, setPath] = useState(current())
  useEffect(() => {
    const on = () => setPath(current())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return path
}

export function navigate(path: string) {
  window.location.hash = path
}
