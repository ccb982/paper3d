// ============================================================
// vfx/exportFolder —— 导出到本地文件夹（File System Access API）
// ============================================================
// 目标：点导出直接写进用户选定的文件夹，不再走"下载 → 另存为"。
// 浏览器安全要求：文件夹必须由用户点一次选择；句柄存 IndexedDB，
// 之后同一浏览器/同一站点可直接写入（权限过期时再点一次允许）。
//
// 不支持该 API 的浏览器 → 调用方回退到 downloadBytes()。

const DB_NAME = 'vfx-export-db';
const STORE = 'handles';
const KEY = 'export-folder';

type PermHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'readwrite' }) => Promise<PermissionState>;
};

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }
}

export type SaveResult = 'saved' | 'need-folder' | 'denied' | 'error';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readHandle(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(handle, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function supportsFolderSave(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

/** 读取已保存的导出目录（仅用于显示名字，不申请权限） */
export async function loadSavedFolder(): Promise<FileSystemDirectoryHandle | null> {
  return readHandle();
}

/** 弹出文件夹选择器；用户取消返回 null */
export async function pickFolder(): Promise<FileSystemDirectoryHandle | null> {
  if (!supportsFolderSave()) return null;
  try {
    const handle = await window.showDirectoryPicker!({ mode: 'readwrite' });
    await writeHandle(handle);
    return handle;
  } catch {
    return null;
  }
}

async function ensureWrite(handle: PermHandle): Promise<boolean> {
  try {
    const q = await handle.queryPermission?.({ mode: 'readwrite' });
    if (q === 'granted') return true;
    const r = await handle.requestPermission?.({ mode: 'readwrite' });
    return r === 'granted';
  } catch {
    return false;
  }
}

/** 直接写入已选目录；没有目录 / 无权限时返回对应状态 */
export async function saveToFolder(fileName: string, bytes: Uint8Array): Promise<SaveResult> {
  const handle = await readHandle();
  if (!handle) return 'need-folder';
  if (!(await ensureWrite(handle as PermHandle))) return 'denied';
  try {
    const file = await handle.getFileHandle(fileName, { create: true });
    const writable = await file.createWritable();
    await writable.write(bytes);
    await writable.close();
    return 'saved';
  } catch (err) {
    console.error('[导出目录] 写入失败:', err);
    return 'error';
  }
}

/** 兜底：浏览器下载 */
export function downloadBytes(fileName: string, bytes: Uint8Array, mime = 'application/octet-stream'): void {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------- 项目内 exports/（开发服务器写入） ----------------

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 当前是否运行在带落盘接口的开发服务器上 */
export async function hasProjectExport(): Promise<boolean> {
  try {
    const res = await fetch('/__export/save', { method: 'GET' });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return !!data?.ok;
  } catch {
    return false;
  }
}

/**
 * 直接写入项目 exports/ 目录。
 * @param relPath 相对 exports/ 的路径，如 `atoms/atom_x.atom.zip`
 * @returns 成功时返回项目内相对路径（如 exports/atoms/...），失败返回 null
 */
export async function saveToProjectFolder(relPath: string, bytes: Uint8Array): Promise<string | null> {
  try {
    const res = await fetch('/__export/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: relPath, base64: toBase64(bytes) }),
    });
    const data = await res.json().catch(() => null);
    return res.ok && data?.ok ? String(data.path) : null;
  } catch {
    return null;
  }
}

export type SaveTarget = 'project' | 'folder' | 'download';

/**
 * 统一导出入口：项目 exports/ → 用户自选文件夹 → 浏览器下载。
 * @param relPath  相对 exports/ 的路径，如 `packages/scene_package.scene.zip`
 * @param fileName 落盘文件名（回退时也用它）
 */
export async function saveExportFile(
  relPath: string,
  fileName: string,
  bytes: Uint8Array,
  mime = 'application/octet-stream',
): Promise<SaveTarget> {
  const projectPath = await saveToProjectFolder(relPath, bytes);
  if (projectPath) return 'project';

  const save = await saveToFolder(fileName, bytes);
  if (save === 'saved') return 'folder';

  downloadBytes(fileName, bytes, mime);
  return 'download';
}
