import { useEffect, useMemo } from 'react'
import type { DownloadStatus, DownloadTask } from '@shared/types'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/icons'
import { useApp } from '@/store/useApp'
import { relativeTime } from '@/utils/format'

const STATUS_TEXT: Record<DownloadStatus, string> = {
  downloading: '下载中',
  paused: '已暂停',
  done: '已完成',
  error: '下载失败',
  canceled: '已取消'
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`
}

function rank(status: DownloadStatus): number {
  if (status === 'downloading') return 0
  if (status === 'paused') return 1
  if (status === 'error') return 2
  if (status === 'canceled') return 3
  return 4
}

export function Downloads(): JSX.Element {
  const downloads = useApp((s) => s.downloads)
  const loadDownloads = useApp((s) => s.loadDownloads)
  const dropDownload = useApp((s) => s.dropDownload)
  const notify = useApp((s) => s.notify)

  useEffect(() => {
    void loadDownloads()
  }, [loadDownloads])

  const list = useMemo(
    () =>
      [...downloads].sort(
        (a, b) => rank(a.status) - rank(b.status) || b.createdAt - a.createdAt
      ),
    [downloads]
  )
  const active = downloads.filter((d) => d.status === 'downloading').length
  const done = downloads.filter((d) => d.status === 'done').length

  const run = async (fn: () => Promise<unknown>, failText: string): Promise<void> => {
    try {
      await fn()
    } catch (err) {
      notify(`${failText}：${(err as Error).message}`, 'danger')
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">下载</div>
          <div className="page-sub">
            共 {downloads.length} 个任务 · 正在下载 {active} · 已完成 {done}
          </div>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void loadDownloads()}
          >
            <Icon name="refresh" size={13} /> 刷新
          </button>
        </div>
      </div>

      {!list.length ? (
        <EmptyState
          icon={<Icon name="download" size={26} />}
          title="还没有下载任务"
          desc="在播放页点「下载」，任务会出现在这里；支持暂停后继续，应用重启也能接着下。"
        />
      ) : (
        <div className="dl-list">
          {list.map((task) => (
            <DownloadRow
              key={task.id}
              task={task}
              onPause={() => void run(() => window.api.download.pause(task.id), '暂停失败')}
              onResume={() => void run(() => window.api.download.resume(task.id), '继续失败')}
              onCancel={() => void run(() => window.api.download.cancel(task.id), '取消失败')}
              onOpen={() => void run(() => window.api.download.open(task.id), '打开失败')}
              onReveal={() => void run(() => window.api.download.reveal(task.id), '打开文件夹失败')}
              onRemove={() => {
                if (!window.confirm(`删除「${task.title}」的下载记录？正在下载的任务会同时取消。`)) return
                dropDownload(task.id)
                void run(() => window.api.download.remove(task.id), '删除失败')
              }}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function DownloadRow({
  task,
  onPause,
  onResume,
  onCancel,
  onOpen,
  onReveal,
  onRemove
}: {
  task: DownloadTask
  onPause: () => void
  onResume: () => void
  onCancel: () => void
  onOpen: () => void
  onReveal: () => void
  onRemove: () => void
}): JSX.Element {
  const percent = task.status === 'done' ? 100 : Math.max(0, Math.min(100, task.percent))
  const sizeText =
    task.kind === 'hls'
      ? `${task.doneSegments}/${task.totalSegments || '?'} 段`
      : task.totalBytes
        ? `${formatBytes(task.received)} / ${formatBytes(task.totalBytes)}`
        : formatBytes(task.received)

  return (
    <div className="dl-row">
      <div className="dl-main">
        <div className="dl-title" title={task.title}>
          {task.title}
        </div>
        <div className="dl-sub text-3 fs-12">
          <span className={`dl-status ${task.status}`}>{STATUS_TEXT[task.status]}</span>
          <span>·</span>
          <span>{sizeText}</span>
          {task.removedAds ? (
            <>
              <span>·</span>
              <span>已过滤 {task.removedAds} 段广告</span>
            </>
          ) : null}
          <span>·</span>
          <span>{relativeTime(task.updatedAt)}</span>
        </div>
        <div className="dl-bar" title={`${percent}%`}>
          <span
            className={`dl-bar-fill${task.status === 'error' ? ' bad' : ''}`}
            style={{ width: `${percent}%` }}
          />
        </div>
        {task.error ? <div className="dl-error">{task.error}</div> : null}
        {task.message ? <div className="dl-message text-3 fs-12">{task.message}</div> : null}
        {task.status === 'done' ? (
          <div className="dl-path text-3 fs-12" title={task.savePath}>
            {task.savePath}
          </div>
        ) : null}
      </div>
      <div className="dl-actions">
        {task.status === 'downloading' ? (
          <button type="button" className="btn btn-sm" onClick={onPause}>
            <Icon name="close" size={12} /> 暂停
          </button>
        ) : null}
        {task.status === 'paused' || task.status === 'error' || task.status === 'canceled' ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={onResume}>
            <Icon name="play" size={12} /> 继续
          </button>
        ) : null}
        {task.status === 'done' ? (
          <>
            <button type="button" className="btn btn-sm" onClick={onOpen}>
              <Icon name="external" size={12} /> 打开
            </button>
            <button type="button" className="btn btn-sm" onClick={onReveal}>
              <Icon name="folder" size={12} /> 访达
            </button>
          </>
        ) : null}
        {task.status === 'downloading' || task.status === 'paused' ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
            取消
          </button>
        ) : null}
        <button type="button" className="btn btn-sm btn-ghost" title="删除记录" onClick={onRemove}>
          <Icon name="trash" size={12} />
        </button>
      </div>
    </div>
  )
}
