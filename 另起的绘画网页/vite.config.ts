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

export default defineConfig({
  plugins: [react(), exportSaver()],
})
