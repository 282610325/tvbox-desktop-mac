import { BrowserWindow, app, dialog, shell } from 'electron'
import { createDecipheriv, randomUUID } from 'node:crypto'
import { promises as fs, createWriteStream } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { extname, join } from 'node:path'
import type { DownloadRequest, DownloadResult, DownloadTask } from '@shared/types'
import { IPC } from '@shared/ipc'
import { getSettings } from './settings'
import { headersFor } from './streamResolve'
import { parseMediaPlaylist, pickVariant } from './hlsPlaylist'
import { readStore, writeStore } from './store'

/**
 * 视频下载（任务制）。
 *
 * - m3u8：解析播放列表 → 过滤广告分片 → AES-128 解密 → 合并为 TS →
 *   用 macOS 自带的 avconvert 封装成 MP4（不需要额外安装 ffmpeg）。
 * - 直链文件：流式保存，支持 Range 断点续传。
 *
 * 任务持久化在 userData/downloads.json，应用重启后显示为「已暂停」，
 * 可以点继续，从上次完成的分片（或字节数）接着下。
 */

const NAME = 'downloads'
const FETCH_TIMEOUT = 30_000
const SEGMENT_BATCH = 6

interface StoredTask extends DownloadTask {
  /** 下载中的半成品文件 */
  partPath: string
  /** 播放列表指纹，续传前确认源没变 */
  fingerprint?: string
}

interface Job {
  controller: AbortController
  pauseRequested: boolean
}

let tasks: Map<string, StoredTask> | null = null
const jobs = new Map<string, Job>()

function sanitizeName(input: string): string {
  return (
    input
      .replace(/[\\/:*?"<>|\n\r\t]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90) || '视频'
  )
}

function publicTask(task: StoredTask): DownloadTask {
  const { partPath: _part, fingerprint: _fp, ...rest } = task
  return rest
}

async function ensureLoaded(): Promise<Map<string, StoredTask>> {
  if (tasks) return tasks
  const list = await readStore<StoredTask[]>(NAME, [])
  tasks = new Map((Array.isArray(list) ? list : []).map((t) => [t.id, t]))
  let changed = false
  for (const task of tasks.values()) {
    // 上次退出时还在下载，进程已经没了：标成暂停，等用户点继续
    if (task.status === 'downloading') {
      task.status = 'paused'
      task.message = '应用重启后已暂停，可点继续'
      task.updatedAt = Date.now()
      changed = true
    }
  }
  if (changed) {
    writeStore(NAME, [...tasks.values()])
  }
  return tasks
}

function saveTasks(): void {
  if (tasks) writeStore(NAME, [...tasks.values()])
}

function broadcast(task: StoredTask): void {
  const payload = publicTask(task)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.downloadProgress, payload)
  }
}

function broadcastRemoved(id: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.downloadRemoved, id)
  }
}

export async function listDownloads(): Promise<DownloadTask[]> {
  const map = await ensureLoaded()
  return [...map.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(publicTask)
}

/* ---------- 网络请求 ---------- */

function joinHeaders(base: Record<string, string>, url: string): Record<string, string> {
  return { ...base, ...(headersFor(url) ?? {}) }
}

async function fetchText(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<{ text: string; finalUrl: string }> {
  const res = await fetch(url, {
    headers: joinHeaders(headers, url),
    redirect: 'follow',
    signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT)])
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { text: await res.text(), finalUrl: res.url || url }
}

async function fetchBuffer(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<Buffer> {
  const res = await fetch(url, {
    headers: joinHeaders(headers, url),
    redirect: 'follow',
    signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT)])
  })
  if (!res.ok) throw new Error(`分片 HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

async function probeM3u8(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<boolean> {
  if (/\.m3u8(\?|$)/i.test(url)) return true
  try {
    const res = await fetch(url, {
      headers: { ...joinHeaders(headers, url), Range: 'bytes=0-2047' },
      redirect: 'follow',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    })
    if (!res.ok && res.status !== 206) return false
    return (await res.text()).includes('#EXTM3U')
  } catch {
    return false
  }
}

/* ---------- AES-128 解密 ---------- */

function ivFromSequence(seq: number): Buffer {
  const iv = Buffer.alloc(16)
  iv.writeUInt32BE(seq >>> 0, 12)
  return iv
}

function decryptSegment(buf: Buffer, key: Buffer, iv: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-cbc', key, iv)
  return Buffer.concat([decipher.update(buf), decipher.final()])
}

/* ---------- MP4 封装 ---------- */

const runFile = promisify(execFile)

/** 用 macOS 自带的 avconvert 把 TS 封装成 MP4；优先直通（不转码），失败再高质量转码 */
async function remuxToMp4(source: string, output: string): Promise<void> {
  const presets = ['PresetPassthrough', 'PresetHighestQuality']
  let lastError: unknown
  for (const preset of presets) {
    try {
      await fs.unlink(output).catch(() => undefined)
      await runFile(
        '/usr/bin/avconvert',
        ['--preset', preset, '--source', source, '--output', output],
        { timeout: 2 * 60 * 60 * 1000 }
      )
      return
    } catch (err) {
      lastError = err
      console.warn(
        `[download] avconvert ${preset} 失败：${(err as Error).message}`
      )
    }
  }
  throw lastError instanceof Error ? lastError : new Error('MP4 封装失败')
}

/* ---------- 写入 ---------- */

async function writeChunk(stream: ReturnType<typeof createWriteStream>, buf: Buffer): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.write(buf, (err) => (err ? reject(err) : resolve()))
  })
}

async function endStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.end((err?: Error | null) => (err ? reject(err) : resolve()))
  })
}

function emitUpdate(task: StoredTask): void {
  task.updatedAt = Date.now()
  saveTasks()
  broadcast(task)
}

/* ---------- HLS 下载 ---------- */

async function runHls(task: StoredTask, job: Job): Promise<void> {
  const { signal } = job.controller
  const settings = await getSettings()
  const headers: Record<string, string> = { 'User-Agent': settings.userAgent }
  if (task.referer) headers.Referer = task.referer

  task.message = '正在读取播放列表…'
  task.percent = 0
  emitUpdate(task)

  const first = await fetchText(task.url, headers, signal)
  let playlist = first.text
  let base = first.finalUrl
  if (!playlist.includes('#EXTM3U')) throw new Error('这不是有效的 m3u8 播放列表')
  const variant = pickVariant(playlist, base)
  if (variant) {
    const media = await fetchText(variant, headers, signal)
    playlist = media.text
    base = media.finalUrl
  }

  const { segments } = parseMediaPlaylist(playlist, base)
  const keep = segments.filter((s) => !s.ad)
  if (!keep.length) throw new Error('播放列表里没有可下载的分片')

  const fingerprint = `${keep.length}|${keep[0]?.url}|${keep[keep.length - 1]?.url}`
  // 源换了（剧集更新 / 线路更换）就从头下，避免拼出损坏文件
  if (task.fingerprint && task.fingerprint !== fingerprint) {
    task.doneSegments = 0
    task.received = 0
    task.removedAds = 0
    await fs.unlink(task.partPath).catch(() => undefined)
  }
  task.fingerprint = fingerprint
  task.totalSegments = keep.length
  task.removedAds = segments.length - keep.length

  // 半成品文件异常（被删 / 比记录的还短）就重下
  let start = task.doneSegments
  try {
    const stat = await fs.stat(task.partPath)
    if (stat.size < task.received || start > keep.length) {
      start = 0
      task.received = 0
    }
  } catch {
    start = 0
    task.received = 0
  }
  if (start === 0) await fs.unlink(task.partPath).catch(() => undefined)
  else await fs.truncate(task.partPath, task.received).catch(() => undefined)

  const stream = createWriteStream(task.partPath, { flags: start > 0 ? 'a' : 'w' })
  const keyCache = new Map<string, Buffer>()

  const keyOf = async (segment: (typeof keep)[number]): Promise<Buffer | null> => {
    if (!segment.key) return null
    if (segment.key.format && segment.key.format !== 'identity') {
      throw new Error('这条线路使用了 DRM 加密，暂不支持下载')
    }
    const cached = keyCache.get(segment.key.uri)
    if (cached) return cached
    const key = await fetchBuffer(segment.key.uri, headers, signal)
    if (key.length !== 16) throw new Error('解密密钥长度异常')
    keyCache.set(segment.key.uri, key)
    return key
  }

  try {
    for (let i = start; i < keep.length; i += SEGMENT_BATCH) {
      if (job.pauseRequested) break
      const batch = keep.slice(i, i + SEGMENT_BATCH)
      const buffers = await Promise.all(
        batch.map(async (segment) => {
          const raw = await fetchBuffer(segment.url, headers, signal)
          const key = await keyOf(segment)
          if (!key) return raw
          const iv = segment.key?.iv
            ? Buffer.from(segment.key.iv, 'hex')
            : ivFromSequence(segment.seq)
          return decryptSegment(raw, key, iv)
        })
      )
      for (let j = 0; j < buffers.length; j++) {
        const buf = buffers[j]
        await writeChunk(stream, buf)
        task.received += buf.length
        task.doneSegments = i + j + 1
        task.percent = Math.min(99, Math.round((task.doneSegments / keep.length) * 100))
        task.message = `已下载 ${task.doneSegments}/${keep.length} 段`
        emitUpdate(task)
      }
    }
    await endStream(stream)
  } catch (err) {
    stream.destroy()
    throw err
  }
  if (job.pauseRequested) {
    task.status = 'paused'
    task.message = '已暂停，可点继续'
    return
  }
  if (task.doneSegments < keep.length) throw new Error('分片没有下载完整')

  // 合并完成后封装 MP4
  task.percent = 99
  task.message = '正在封装 MP4…'
  emitUpdate(task)
  try {
    await remuxToMp4(task.partPath, task.savePath)
    await fs.unlink(task.partPath).catch(() => undefined)
    const size = (await fs.stat(task.savePath)).size
    task.status = 'done'
    task.percent = 100
    task.received = size
    task.totalBytes = size
    task.message = undefined
  } catch {
    // avconvert 失败时保留 TS，至少用户还能用 IINA / VLC 播放
    const tsPath = task.savePath.replace(/\.mp4$/i, '') + '.ts'
    await fs.rename(task.partPath, tsPath).catch(() => undefined)
    const size = await fs.stat(tsPath).then((s) => s.size).catch(() => 0)
    task.savePath = tsPath
    task.status = 'done'
    task.percent = 100
    task.received = size
    task.totalBytes = size
    task.message = 'MP4 封装失败，已保存为 TS 文件（IINA / VLC 可播放）'
  }
}

/* ---------- 直链文件下载 ---------- */

async function runDirectFile(task: StoredTask, job: Job): Promise<void> {
  const { signal } = job.controller
  const settings = await getSettings()
  const headers: Record<string, string> = { 'User-Agent': settings.userAgent }
  if (task.referer) headers.Referer = task.referer
  const resumeAt = task.received > 0 ? task.received : 0
  if (resumeAt) headers.Range = `bytes=${resumeAt}-`

  task.message = '正在连接…'
  emitUpdate(task)

  const res = await fetch(task.url, {
    headers: joinHeaders(headers, task.url),
    redirect: 'follow',
    signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT)])
  })
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)

  // 服务器不支持 Range 时只能从头写
  let received = resumeAt
  if (resumeAt && res.status !== 206) {
    received = 0
    task.received = 0
    await fs.unlink(task.partPath).catch(() => undefined)
  }
  const length = Number(res.headers.get('content-length') ?? 0)
  task.totalBytes = length ? received + length : 0

  const stream = createWriteStream(task.partPath, { flags: received > 0 ? 'a' : 'w' })
  let lastEmit = 0
  try {
    const reader = res.body.getReader()
    for (;;) {
      if (job.pauseRequested) break
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const buf = Buffer.from(value)
      await writeChunk(stream, buf)
      received += buf.length
      task.received = received
      task.percent = task.totalBytes
        ? Math.min(99, Math.round((received / task.totalBytes) * 100))
        : 0
      const now = Date.now()
      if (now - lastEmit > 500) {
        lastEmit = now
        task.message = task.totalBytes
          ? `已下载 ${Math.round(received / 1024 / 1024)} / ${Math.round(task.totalBytes / 1024 / 1024)} MB`
          : `已下载 ${Math.round(received / 1024 / 1024)} MB`
        emitUpdate(task)
      }
    }
    await endStream(stream)
  } catch (err) {
    stream.destroy()
    throw err
  }

  if (job.pauseRequested) {
    task.status = 'paused'
    task.message = '已暂停，可点继续'
    emitUpdate(task)
    return
  }

  await fs.rename(task.partPath, task.savePath)
  // 直链不是 mp4 时也尝试用 avconvert 转封装（不支持时保留原格式）
  if (!/\.mp4$/i.test(task.savePath)) {
    const mp4Path = task.savePath.replace(/\.[^./]+$/, '') + '.mp4'
    task.message = '正在封装 MP4…'
    emitUpdate(task)
    try {
      await remuxToMp4(task.savePath, mp4Path)
      await fs.unlink(task.savePath).catch(() => undefined)
      task.savePath = mp4Path
    } catch {
      /* 保留原文件 */
    }
  }
  const size = (await fs.stat(task.savePath)).size
  task.status = 'done'
  task.percent = 100
  task.totalBytes = size
  task.received = size
  task.message = undefined
}

/* ---------- 任务调度 ---------- */

async function runTask(id: string): Promise<void> {
  const map = await ensureLoaded()
  const task = map.get(id)
  if (!task) return
  const job: Job = { controller: new AbortController(), pauseRequested: false }
  jobs.set(id, job)

  task.status = 'downloading'
  task.error = undefined
  task.message = '准备中…'
  emitUpdate(task)

  try {
    if (task.kind === 'hls') await runHls(task, job)
    else await runDirectFile(task, job)
  } catch (err) {
    if (job.pauseRequested) {
      task.status = 'paused'
      task.message = '已暂停，可点继续'
    } else {
      task.status = 'error'
      task.error = (err as Error).message || '下载失败'
      task.message = undefined
    }
  } finally {
    jobs.delete(id)
    emitUpdate(task)
  }
}

/* ---------- 对外接口 ---------- */

function defaultExt(url: string, isM3u8: boolean): string {
  if (isM3u8) return '.mp4'
  const hit = /\.(mp4|m4v|mov|mkv|webm|flv|avi)(\?|$)/i.exec(url)
  return hit ? `.${hit[1].toLowerCase()}` : '.mp4'
}

export async function startDownload(req: DownloadRequest): Promise<DownloadResult> {
  if (!req?.url) return { error: '缺少下载地址' }
  const map = await ensureLoaded()
  const settings = await getSettings()
  const headers: Record<string, string> = { 'User-Agent': settings.userAgent }
  if (req.referer) headers.Referer = req.referer

  const probe = new AbortController()
  const isM3u8 = await probeM3u8(req.url, headers, probe.signal)
  const ext = defaultExt(req.url, isM3u8)

  const picked = await dialog.showSaveDialog({
    title: isM3u8 ? '保存视频（下载完成后自动封装为 MP4）' : '保存视频',
    defaultPath: join(app.getPath('downloads'), `${sanitizeName(req.title)}${ext}`),
    filters: [{ name: ext.replace('.', '').toUpperCase(), extensions: [ext.replace('.', '')] }]
  })
  if (picked.canceled || !picked.filePath) return { canceled: true }

  const savePath = extname(picked.filePath) ? picked.filePath : `${picked.filePath}${ext}`
  const id = String(req.id ?? '').trim() || randomUUID()
  const now = Date.now()
  const task: StoredTask = {
    id,
    title: req.title,
    url: req.url,
    referer: req.referer,
    savePath,
    // avconvert 是按扩展名识别格式的，半成品必须带 .ts 才能被它读取
    partPath: isM3u8 ? `${savePath}.part.ts` : `${savePath}.part`,
    kind: isM3u8 ? 'hls' : 'file',
    status: 'downloading',
    percent: 0,
    received: 0,
    totalBytes: 0,
    doneSegments: 0,
    totalSegments: 0,
    removedAds: 0,
    createdAt: now,
    updatedAt: now
  }
  map.set(id, task)
  saveTasks()
  broadcast(task)
  void runTask(id)
  return { task: publicTask(task) }
}

export async function pauseDownload(id: string): Promise<void> {
  const job = jobs.get(id)
  if (job) {
    job.pauseRequested = true
    job.controller.abort()
    return
  }
  // 不在运行中（例如刚重启），直接把状态改成暂停即可
  const map = await ensureLoaded()
  const task = map.get(id)
  if (task && task.status === 'downloading') {
    task.status = 'paused'
    task.message = '已暂停，可点继续'
    emitUpdate(task)
  }
}

export async function resumeDownload(id: string): Promise<DownloadTask | null> {
  const map = await ensureLoaded()
  const task = map.get(id)
  if (!task || task.status === 'done' || jobs.has(id)) return task ? publicTask(task) : null
  task.error = undefined
  task.message = undefined
  void runTask(id)
  return publicTask(task)
}

export async function cancelDownload(id: string): Promise<void> {
  const job = jobs.get(id)
  if (job) {
    job.pauseRequested = false
    job.controller.abort()
  }
  const map = await ensureLoaded()
  const task = map.get(id)
  if (!task) return
  task.status = 'canceled'
  task.message = '已取消'
  task.error = undefined
  await fs.unlink(task.partPath).catch(() => undefined)
  emitUpdate(task)
}

export async function removeDownload(id: string): Promise<void> {
  const job = jobs.get(id)
  if (job) {
    job.pauseRequested = false
    job.controller.abort()
  }
  const map = await ensureLoaded()
  const task = map.get(id)
  if (!task) return
  await fs.unlink(task.partPath).catch(() => undefined)
  map.delete(id)
  saveTasks()
  broadcastRemoved(id)
}

export async function revealDownload(id: string): Promise<void> {
  const map = await ensureLoaded()
  const task = map.get(id)
  if (task?.savePath) shell.showItemInFolder(task.savePath)
}

export async function openDownload(id: string): Promise<void> {
  const map = await ensureLoaded()
  const task = map.get(id)
  if (task?.savePath) await shell.openPath(task.savePath)
}
