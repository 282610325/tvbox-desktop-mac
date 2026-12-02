import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import type { PanProvider } from '@shared/types'
import { DEFAULT_UA } from '../http'
import { getPanCookie } from './netdisk'

/**
 * 网盘播放地址的本地中转。
 *
 * 夸克/115 的播放 CDN 会校验账号 Cookie，而播放器里的 hls.js / <video> 加不了
 * Cookie（forbidden header）。这里在主进程起一个只监听 127.0.0.1 的小服务：
 *   · 请求上游时补上 Cookie / UA / Referer；
 *   · 如果是 m3u8，就把清单里的分片、密钥地址也改写成中转地址；
 *   · 支持 Range，下载器也能直接复用。
 *
 * 地址里带随机 token，且只允许网盘 CDN 域名，避免变成通用代理。
 */

const TOKEN = randomBytes(10).toString('hex')
const ALLOWED: Record<PanProvider, RegExp> = {
  quark: /(^|\.)quark\.cn$/i,
  '115': /(^|\.)(115cdn\.net|115\.com|115cdn\.com)$/i
}

let server: Server | null = null
let port = 0
let starting: Promise<number> | null = null

function proxyPath(provider: PanProvider, upstream: string): string {
  return `/pan/${TOKEN}/${provider}/${Buffer.from(upstream, 'utf8').toString('base64url')}`
}

function toProxyUrl(provider: PanProvider, upstream: string): string {
  return `http://127.0.0.1:${port}${proxyPath(provider, upstream)}`
}

function rewritePlaylist(text: string, base: string, provider: PanProvider): string {
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (!trimmed) return line
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
          try {
            return `URI="${toProxyUrl(provider, new URL(uri, base).toString())}"`
          } catch {
            return `URI="${uri}"`
          }
        })
      }
      try {
        return toProxyUrl(provider, new URL(trimmed, base).toString())
      } catch {
        return line
      }
    })
    .join('\n')
}

async function upstreamHeaders(provider: PanProvider): Promise<Record<string, string>> {
  const cookie = await getPanCookie(provider)
  if (provider === 'quark') {
    return {
      Cookie: cookie,
      Referer: 'https://pan.quark.cn/',
      Origin: 'https://pan.quark.cn',
      'User-Agent': DEFAULT_UA
    }
  }
  return {
    Cookie: cookie,
    Referer: 'https://115cdn.com/',
    'User-Agent': 'Mozilla/5.0 115Browser/27.0.5.7'
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const fail = (status: number, text: string): void => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(text)
  }

  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const parts = url.pathname.split('/').filter(Boolean)
    // ['pan', token, provider, base64]
    if (parts[0] !== 'pan' || parts[1] !== TOKEN || parts.length < 4) {
      fail(403, 'forbidden')
      return
    }
    const provider = parts[2] as PanProvider
    if (provider !== 'quark' && provider !== '115') {
      fail(403, 'forbidden')
      return
    }
    let upstream: string
    try {
      upstream = Buffer.from(parts[3], 'base64url').toString('utf8')
    } catch {
      fail(400, 'bad url')
      return
    }
    const target = new URL(upstream)
    if (!ALLOWED[provider].test(target.hostname)) {
      fail(403, 'host not allowed')
      return
    }

    const headers = await upstreamHeaders(provider)
    const range = req.headers['range']
    if (range) headers.Range = String(range)
    const ifRange = req.headers['if-range']
    if (ifRange) headers['If-Range'] = String(ifRange)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 45_000)
    let upstreamRes: Response
    try {
      upstreamRes = await fetch(upstream, { headers, redirect: 'follow', signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }

    const contentType = upstreamRes.headers.get('content-type') ?? ''
    const looksPlaylist = /mpegurl|m3u8/i.test(contentType) || /\.m3u8(\?|#|$)/i.test(upstream)
    if (looksPlaylist && upstreamRes.ok) {
      const text = await upstreamRes.text()
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      })
      res.end(rewritePlaylist(text, upstream, provider))
      return
    }

    const out: Record<string, string> = {
      'Content-Type': contentType || 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': upstreamRes.headers.get('accept-ranges') ?? 'bytes'
    }
    const length = upstreamRes.headers.get('content-length')
    if (length) out['Content-Length'] = length
    const contentRange = upstreamRes.headers.get('content-range')
    if (contentRange) out['Content-Range'] = contentRange
    res.writeHead(upstreamRes.status, out)

    if (!upstreamRes.body) {
      res.end()
      return
    }
    Readable.fromWeb(upstreamRes.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res)
  } catch (err) {
    fail(502, (err as Error).message || 'proxy failed')
  }
}

/** 起中转服务（只监听本机随机端口），返回端口 */
export function ensurePanProxy(): Promise<number> {
  if (port) return Promise.resolve(port)
  if (starting) return starting
  starting = new Promise<number>((resolve, reject) => {
    server = createServer((req, res) => {
      void handle(req, res)
    })
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      port = (server?.address() as AddressInfo).port
      resolve(port)
    })
  })
  return starting
}

/** 把网盘直链包成播放器/下载器可用的本地地址 */
export async function panProxyUrl(provider: PanProvider, upstream: string): Promise<string> {
  await ensurePanProxy()
  return toProxyUrl(provider, upstream)
}
