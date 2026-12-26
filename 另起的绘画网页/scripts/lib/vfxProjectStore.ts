import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { parseProject, type Project } from '../../src/vfx/presets.ts'

// 版本取自完整工程，手动编辑任意单体也会使旧页面的写入失效。
function snapshot(project: Project | null) {
  const content = project ? JSON.stringify(project) : null
  const revision = createHash('sha256').update(content ?? 'empty').digest('hex')
  return { content, revision }
}

function writeJson(file: string, value: unknown) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: 'wx' })
    fs.renameSync(tmp, file)
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
  }
}

export class ProjectConflict extends Error {}

/** 同步执行一次读、校验、备份、写入，期间同一服务的其他请求不能插队。 */
export function createProjectStore(root: string) {
  const manifest = path.join(root, 'project.json')
  const unitsDir = path.join(root, 'units')
  const history = path.join(root, 'history')

  function load() {
    const stored = new Map<string, Project['units'][number]>()
    const names = fs.existsSync(unitsDir)
      ? fs.readdirSync(unitsDir).filter(n => n.endsWith('.json') && !n.startsWith('.')).sort()
      : []
    if (!fs.existsSync(manifest)) {
      if (names.length) throw new Error('缺少 project.json，已保护现有单体')
      return { project: null, stored }
    }
    const config = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    // 兼容旧版完整工程。拆分存储时，任何损坏、重复或缺失的文件都必须阻止保存。
    if (names.length || config.unitIds !== undefined) {
      const order = config.unitIds === undefined ? config.units?.map((u: { id: string }) => u.id) : config.unitIds
      if (!Array.isArray(order)) throw new Error('单体索引无效')
      const byId = new Map<string, Project['units'][number]>()
      for (const name of names) {
        const unit = JSON.parse(fs.readFileSync(path.join(unitsDir, name), 'utf8'))
        if (!unit?.id || byId.has(unit.id)) throw new Error('单体文件无效或 ID 重复 · ' + name)
        byId.set(unit.id, unit)
        stored.set(name, unit)
      }
      const units = order.map(id => {
        const unit = byId.get(id)
        if (!unit) throw new Error('单体缺失或重复 · ' + id)
        byId.delete(id)
        return unit
      })
      config.units = [...units, ...byId.values()]
      delete config.unitIds
    }
    return { project: parseProject(JSON.stringify(config)), stored }
  }

  function backup(previous: Project) {
    fs.mkdirSync(history, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    writeJson(path.join(history, stamp + '-' + randomUUID() + '.vfx-project.json'), previous)
    const versions = fs.readdirSync(history)
      .filter(n => /^\d{4}-\d\d-\d\dT[\d-]+Z-[a-f0-9-]{36}\.vfx-project\.json$/.test(n)).sort()
    for (const name of versions.slice(0, -20)) fs.unlinkSync(path.join(history, name))
  }

  function save(raw: string, ifMatch: string | undefined) {
    const next = parseProject(raw)
    const { project, stored } = load()
    const before = snapshot(project)
    if (ifMatch !== '"' + before.revision + '"') {
      throw new ProjectConflict('共享工程已经更改，请先导出本机修改，再重新载入')
    }
    const config = {
      version: next.version, unitGroups: next.unitGroups ?? [],
      unitIds: next.units.map(u => u.id), groups: next.groups,
    }
    // 保持与 load() 相同的字段顺序，避免仅因前端对象的键顺序而创建备份。
    const after = snapshot({ version: next.version, unitGroups: config.unitGroups, groups: next.groups, units: next.units })
    if (after.content === before.content) return before.revision
    const wanted = new Set<string>()
    const files = next.units.map(unit => {
      const name = unit.id.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) + '.json'
      const key = name.toLowerCase()
      if (name.startsWith('.') || wanted.has(key)) throw new Error('单体文件名无效或重复 · ' + unit.id)
      wanted.add(key)
      return { name, unit }
    })
    if (project) backup(project)
    fs.mkdirSync(unitsDir, { recursive: true })
    for (const { name, unit } of files) {
      if (JSON.stringify(stored.get(name)) !== JSON.stringify(unit)) writeJson(path.join(unitsDir, name), unit)
    }
    writeJson(manifest, config)
    for (const name of stored.keys()) {
      if (!wanted.has(name.toLowerCase())) fs.unlinkSync(path.join(unitsDir, name))
    }
    return after.revision
  }

  return { read: () => snapshot(load().project), save }
}
