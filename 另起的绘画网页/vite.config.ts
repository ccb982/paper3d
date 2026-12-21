import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 开发期导出落盘：把导出文件直接写进项目内的 exports/ 目录。
 * 仅在 `npm run dev` 生效；生产构建没有这个接口。
 * 安全：只接受相对路径，禁止 .. 与绝对路径，目标必须落在 exports/ 内。
 */
function exportSaver() {
  return {
    name: 'vfx-export-saver',
    apply: 'serve' as const,
    configureServer(server: any) {
      server.middlewares.use('/__export/save', (req: any, res: any) => {
        if (req.method === 'GET') {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: true }))
          return
        }
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end()
          return
        }

        const chunks: Buffer[] = []
        let size = 0
        req.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 64 * 1024 * 1024) {
            req.destroy()
          } else {
            chunks.push(chunk)
          }
        })
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            const rel = String(body?.path ?? '')
            const base64 = String(body?.base64 ?? '')
            if (!rel || rel.includes('..') || path.isAbsolute(rel)) throw new Error('非法路径')
            if (!base64) throw new Error('缺少文件内容')

            const root = server.config.root
            const baseDir = path.resolve(root, 'exports')
            const target = path.resolve(baseDir, rel)
            if (target !== baseDir && !target.startsWith(baseDir + path.sep)) throw new Error('路径越界')

            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.writeFileSync(target, Buffer.from(base64, 'base64'))

            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: true, path: path.relative(root, target).replace(/\\/g, '/') }))
          } catch (err: any) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: false, error: err?.message || 'write failed' }))
          }
        })
      })
    },
  }
}

/**
 * 特效共享存储：工程与导入的 FTX 统一落到 vfx-store/，不随页面网址（来源）变化。
 * 开发与 vite preview 均可读写；生产静态托管没有该接口时前端自动回退浏览器本地存储。
 */
function vfxStore() {
  const mount = (server: any) => {
    const root = path.resolve(server.config.root, 'vfx-store')
    const projectFile = path.join(root, 'project.json')
    const unitsDir = path.join(root, 'units')
    const ftxDir = path.join(root, 'ftx')
    const safeId = (id: string) => String(id).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'unit'
    const writeJson = (file: string, value: unknown) => {
      const tmp = file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
      fs.renameSync(tmp, file)
    }
    const readBody = (req: any, limit: number) => new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > limit) { reject(new Error('内容过大')); req.destroy(); return }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks)))
      req.on('error', reject)
    })
    const send = (res: any, status: number, body: unknown) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify(body))
    }
    const safeName = (name: string) => String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 140) || 'file'

    const readUnitFiles = () => {
      const map = new Map<string, any>()
      if (!fs.existsSync(unitsDir)) return map
      for (const name of fs.readdirSync(unitsDir).filter(n => n.endsWith('.json') && !n.startsWith('.'))) {
        try {
          const unit = JSON.parse(fs.readFileSync(path.join(unitsDir, name), 'utf8'))
          if (unit && typeof unit.id === 'string') map.set(unit.id, unit)
        } catch (err) {
          console.warn('[vfx-store] 跳过无法解析的单体文件', name, err)
        }
      }
      return map
    }
    // 单体文件（units/*.json）是本体；project.json 只保存特效组、轨道引用和库分组。
    server.middlewares.use('/__vfx/project', (req: any, res: any) => {
      if (req.method === 'GET') {
        try {
          if (!fs.existsSync(projectFile)) { send(res, 200, { ok: true, content: null }); return }
          const config = JSON.parse(fs.readFileSync(projectFile, 'utf8'))
          const map = readUnitFiles()
          if (map.size) {
            const ordered: any[] = []
            const seen = new Set<string>()
            for (const id of Array.isArray(config.unitIds) ? config.unitIds : []) {
              const unit = map.get(id)
              if (unit && !seen.has(id)) { ordered.push(unit); seen.add(id) }
            }
            for (const [id, unit] of map) if (!seen.has(id)) ordered.push(unit)
            config.units = ordered
          }
          delete config.unitIds
          send(res, 200, { ok: true, content: JSON.stringify(config) })
        } catch (err: any) { send(res, 500, { ok: false, error: err?.message || 'read failed' }) }
        return
      }
      if (req.method !== 'PUT' && req.method !== 'POST') { send(res, 405, { ok: false, error: 'method not allowed' }); return }
      readBody(req, 8 * 1024 * 1024).then(buf => {
        const project = JSON.parse(buf.toString('utf8'))
        if (!project || typeof project !== 'object' || Array.isArray(project)) throw new Error('工程内容不是对象')
        fs.mkdirSync(unitsDir, { recursive: true })
        const units: any[] = Array.isArray(project.units) ? project.units : []
        const wanted = new Set<string>()
        for (const unit of units) {
          if (!unit || typeof unit.id !== 'string') continue
          const file = safeId(unit.id) + '.json'
          wanted.add(file)
          writeJson(path.join(unitsDir, file), unit)
        }
        for (const name of fs.readdirSync(unitsDir).filter(n => n.endsWith('.json') && !n.startsWith('.'))) {
          if (!wanted.has(name)) fs.unlinkSync(path.join(unitsDir, name))
        }
        const config = {
          version: project.version,
          unitGroups: project.unitGroups ?? [],
          unitIds: units.map((u: any) => u?.id).filter((id: unknown) => typeof id === 'string'),
          groups: project.groups,
        }
        writeJson(projectFile, config)
        send(res, 200, { ok: true })
      }).catch((err: any) => send(res, 500, { ok: false, error: err?.message || 'write failed' }))
    })

    server.middlewares.use('/__vfx/ftx', (req: any, res: any) => {
      if (req.method === 'GET') {
        try {
          if (!fs.existsSync(ftxDir)) { send(res, 200, { ok: true, files: [] }); return }
          const files = fs.readdirSync(ftxDir).filter(n => !n.startsWith('.')).sort().map(name => ({
            name: name.replace(/^[0-9a-f]+-/, ''),
            base64: fs.readFileSync(path.join(ftxDir, name)).toString('base64'),
          }))
          send(res, 200, { ok: true, files })
        } catch (err: any) { send(res, 500, { ok: false, error: err?.message || 'read failed' }) }
        return
      }
      if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'method not allowed' }); return }
      readBody(req, 96 * 1024 * 1024).then(buf => {
        const body = JSON.parse(buf.toString('utf8'))
        const name = safeName(body?.name ?? '')
        const base64 = String(body?.base64 ?? '')
        if (!base64) throw new Error('缺少文件内容')
        fs.mkdirSync(ftxDir, { recursive: true })
        const target = path.resolve(ftxDir, name)
        if (!target.startsWith(ftxDir + path.sep)) throw new Error('路径越界')
        fs.writeFileSync(target, Buffer.from(base64, 'base64'))
        send(res, 200, { ok: true, name })
      }).catch((err: any) => send(res, 500, { ok: false, error: err?.message || 'write failed' }))
    })
  }
  return {
    name: 'vfx-shared-store',
    apply: 'serve' as const,
    configureServer: mount,
    configurePreviewServer: mount,
  }
}

export default defineConfig({
  plugins: [react(), exportSaver(), vfxStore()],
})
