// 共享特效存储的前端访问层：由 Vite 中间件读写项目内 vfx-store/，跨页面网址共用同一份文件。
export interface SharedFtxFile { name: string; data: Uint8Array }

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export async function fetchSharedProject(): Promise<{ available: boolean; content: string | null }> {
  try {
    const res = await fetch('/__vfx/project', { cache: 'no-store' })
    if (!res.ok) return { available: false, content: null }
    const data = await res.json()
    if (!data?.ok) return { available: false, content: null }
    return { available: true, content: typeof data.content === 'string' ? data.content : null }
  } catch {
    return { available: false, content: null }
  }
}

export async function saveSharedProject(content: string): Promise<boolean> {
  try {
    const res = await fetch('/__vfx/project', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: content,
    })
    if (!res.ok) return false
    const data = await res.json()
    return !!data?.ok
  } catch {
    return false
  }
}

export async function fetchSharedFtx(): Promise<SharedFtxFile[] | null> {
  try {
    const res = await fetch('/__vfx/ftx', { cache: 'no-store' })
    if (!res.ok) return null
    const data = await res.json()
    if (!data?.ok || !Array.isArray(data.files)) return null
    return data.files.map((f: { name: string; base64: string }) => ({
      name: String(f.name || 'ftx.ftx3.gz'),
      data: fromBase64(String(f.base64 || '')),
    }))
  } catch {
    return null
  }
}

export async function saveSharedFtx(name: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const res = await fetch('/__vfx/ftx', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, base64: toBase64(bytes) }),
    })
    if (!res.ok) return false
    const data = await res.json()
    return !!data?.ok
  } catch {
    return false
  }
}
