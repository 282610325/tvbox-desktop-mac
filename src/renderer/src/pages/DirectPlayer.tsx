import Artplayer from 'artplayer'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Icon } from '@/components/icons'
import { useApp } from '@/store/useApp'
import { createArt } from '@/utils/artplayer'
import { qualityLabel } from '@/utils/format'

/**
 * 直链播放页（播放器窗口里的 /direct）。
 *
 * 网盘的分享文件换出来的地址走这里，不经过采集站的详情接口。
 * 大多数网盘原片是 MP4 / MKV：MP4 一般能直接播，MKV 或 HEVC 在 Chromium 里
 * 可能解不了，所以出错时明确提示改用外部播放器（IINA / VLC）。
 */
export function DirectPlayer(): JSX.Element {
  const [search] = useSearchParams()
  const url = search.get('u') ?? ''
  const title = search.get('t') ?? '网盘视频'
  const referer = search.get('r') || undefined
  const forceHls = search.get('h') === '1'
  const accent = useApp((s) => s.settings?.accent)
  const notify = useApp((s) => s.notify)

  const containerRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  const [error, setError] = useState('')
  /** 当前实际播放分辨率，如 3840×2160 · 4K */
  const [quality, setQuality] = useState('')

  useEffect(() => {
    const el = containerRef.current
    if (!el || !url) return
    el.innerHTML = ''
    setError('')
    setQuality('')
    const art = createArt(el, {
      url,
      referer,
      accent,
      forceHls,
      onLevel: ({ width, height }) => setQuality(qualityLabel(width, height))
    })
    artRef.current = art
    art.on('video:error', () => {
      setError('直接播放失败，可能是 MKV/HEVC 容器或地址已过期。可以试试用外部播放器打开。')
    })
    return () => {
      artRef.current = null
      art.destroy(false)
    }
  }, [url, referer, accent, forceHls])

  const openExternal = async (): Promise<void> => {
    if (!url) return
    try {
      await window.api.player.open(url, title)
    } catch (err) {
      notify((err as Error).message, 'danger')
    }
  }

  if (!url) {
    return (
      <div className="page page-player">
        <div className="detail-head">
          <button type="button" className="btn btn-sm" onClick={() => void window.api.player.closeWindow()}>
            <Icon name="chevron-left" size={14} /> 关闭
          </button>
          <span className="detail-title-inline">没有播放地址</span>
        </div>
      </div>
    )
  }

  return (
    <div className="page page-player">
      <div className="detail-head">
        <button type="button" className="btn btn-sm" onClick={() => void window.api.player.closeWindow()}>
          <Icon name="chevron-left" size={14} /> 关闭
        </button>
        <span className="detail-title-inline" title={title}>
          {title}
        </span>
        <span className="text-3 fs-12">网盘直链{quality ? ` · ${quality}` : ''}</span>
        <div className="grow" />
        <button type="button" className="btn btn-sm" onClick={() => void openExternal()}>
          <Icon name="external" size={13} /> 外部播放器
        </button>
      </div>

      <div className="player-layout">
        <div className="player-main">
          <div className="player-stage">
            <div ref={containerRef} className="player-stage-inner" />
          </div>
          {error ? (
            <div className="player-note">
              <Icon name="alert" size={13} /> {error}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
