// 共享特效存储的前端访问层：由 Vite 中间件读写项目内 vfx-store/，跨页面网址共用同一份文件。
import { parseProject, upgradeDemo, type Project } from './presets.ts'
import { foldFieldVariants } from './legacyField.ts'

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

export type SharedWriter = (content: string) => Promise<string | null>
type Session = { project?: Project; write?: SharedWriter; error?: string }

// 每个工作台独立串行提交。任一次失败后，排队中和退出时的提交都不能继续写。
function writer(revision: string, saved?: string): SharedWriter {
  let pending = Promise.resolve<string | null>(null)
  return content => {
    pending = pending.then(async error => {
      if (error || content === saved) return error
      try {
        const res = await fetch('/__vfx/project', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'If-Match': '"' + revision + '"' },
          body: content,
        })
        const data = await res.json()
        if (!res.ok || !data?.ok || typeof data.revision !== 'string' || !data.revision) {
          return data?.error || '共享工程写入失败'
        }
        revision = data.revision
        saved = content
        return null
      } catch { return '共享工程写入失败' }
    })
    return pending
  }
}

/** 只有读到有效版本且工程校验通过，才给当前会话写入能力。静态部署只存本机。 */
export async function openSharedProject(): Promise<Session> {
  try {
    const res = await fetch('/__vfx/project', { cache: 'no-store' })
    if (res.status === 404 || res.headers.get('content-type')?.includes('text/html')) return {}
    const data = await res.json()
    if (!res.ok || !data?.ok) return { error: data?.error || '共享工程读取失败' }
    if (typeof data.revision !== 'string' || !data.revision) return { error: '缺少共享工程版本' }
    if (data.content === null) return { write: writer(data.revision) }
    if (typeof data.content !== 'string') throw new Error('缺少工程内容')
    const project = upgradeDemo(foldFieldVariants(parseProject(data.content)))
    return { project, write: writer(data.revision, JSON.stringify(project)) }
  } catch (err) {
    return { error: '共享工程读取或校验失败 · ' + String(err) }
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
