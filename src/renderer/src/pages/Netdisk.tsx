import { useEffect, useMemo, useState } from 'react'
import type { PanAccountStatus, PanFile, PanListResult, PanProvider } from '@shared/types'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/icons'
import { useApp } from '@/store/useApp'

const PROVIDERS: Array<{ key: PanProvider; name: string }> = [
  { key: 'quark', name: '夸克网盘' },
  { key: '115', name: '115 网盘' }
]

const NAME: Record<PanProvider, string> = {
  quark: '夸克网盘',
  '115': '115 网盘'
}

/** Electron 的 IPC 错误会带一层 "Error invoking remote method ..."，展示前去掉 */
function errorText(err: unknown): string {
  return String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+':\s*(Error:\s*)?/,
    ''
  )
}

function formatBytes(bytes: number): string {
  if (!bytes) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** 从分享链接猜网盘类型，猜不出来就保留用户当前选择 */
function detectProvider(link: string): PanProvider | null {
  if (/115(cdn)?\.com\/s\//i.test(link)) return '115'
  if (/quark\.cn\/s\//i.test(link)) return 'quark'
  return null
}

function passcodeFromLink(link: string): string {
  try {
    const url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`)
    return (
      url.searchParams.get('pwd') ??
      url.searchParams.get('pwd_code') ??
      url.searchParams.get('password') ??
      ''
    )
  } catch {
    return ''
  }
}

export function Netdisk(): JSX.Element {
  const notify = useApp((s) => s.notify)
  const [accounts, setAccounts] = useState<PanAccountStatus[]>([])
  const [loginBusy, setLoginBusy] = useState<PanProvider | ''>('')

  const [provider, setProvider] = useState<PanProvider>('quark')
  const [link, setLink] = useState('')
  const [passcode, setPasscode] = useState('')
  const [listing, setListing] = useState<PanListResult | null>(null)
  const [trail, setTrail] = useState<Array<{ id: string; name: string }>>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [advanced, setAdvanced] = useState<PanProvider | ''>('')
  const [cookieText, setCookieText] = useState('')

  useEffect(() => {
    void window.api.pan.status().then(setAccounts).catch(() => undefined)
  }, [])

  const accountOf = useMemo(
    () => (p: PanProvider) => accounts.find((a) => a.provider === p),
    [accounts]
  )

  const refreshAccounts = async (): Promise<void> => {
    setAccounts(await window.api.pan.status())
  }

  const login = async (p: PanProvider): Promise<void> => {
    setLoginBusy(p)
    try {
      const result = await window.api.pan.login(p)
      if (result.ok) {
        notify(`已登录${NAME[p]}`, 'success')
        await refreshAccounts()
      } else if (result.canceled) {
        notify('已取消登录')
      } else {
        notify(result.error ?? '登录失败', 'danger')
      }
    } catch (err) {
      notify(errorText(err), 'danger')
    } finally {
      setLoginBusy('')
    }
  }

  const logout = async (p: PanProvider): Promise<void> => {
    if (!window.confirm(`退出${NAME[p]}？本机保存的登录凭证会被删除。`)) return
    try {
      setAccounts(await window.api.pan.logout(p))
      notify(`已退出${NAME[p]}`)
    } catch (err) {
      notify(errorText(err), 'danger')
    }
  }

  /** 在应用内打开网盘网页版（复用登录态），用来清理空间 / 管理文件 */
  const openWeb = async (p: PanProvider): Promise<void> => {
    try {
      await window.api.pan.openWeb(p)
    } catch (err) {
      notify(errorText(err), 'danger')
    }
  }

  const saveCookie = async (): Promise<void> => {
    if (!advanced) return
    try {
      setAccounts(await window.api.pan.setCookie(advanced, cookieText))
      setCookieText('')
      setAdvanced('')
      notify('登录凭证已保存', 'success')
    } catch (err) {
      notify(errorText(err), 'danger')
    }
  }

  const loadDir = async (dirId = '', nextTrail = trail): Promise<boolean> => {
    if (!link.trim()) {
      setError('请先粘贴分享链接')
      return false
    }
    setBusy(true)
    setError('')
    try {
      const result = await window.api.pan.list({
        provider,
        shareUrl: link.trim(),
        passcode: passcode.trim() || undefined,
        dirId: dirId || undefined
      })
      setListing(result)
      setTrail(nextTrail)
      return true
    } catch (err) {
      setError(errorText(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const onLinkChange = (value: string): void => {
    setLink(value)
    const detected = detectProvider(value)
    if (detected) setProvider(detected)
    const code = passcodeFromLink(value)
    if (code) setPasscode(code)
    setListing(null)
    setTrail([])
    setError('')
  }

  const enterFolder = async (file: PanFile): Promise<void> => {
    const ok = await loadDir(file.id, [...trail, { id: file.id, name: file.name }])
    if (!ok) return
  }

  const goBack = async (): Promise<void> => {
    const next = trail.slice(0, -1)
    const parentId = next.length ? next[next.length - 1].id : ''
    await loadDir(parentId, next)
  }

  const resolveFile = async (
    file: PanFile,
    mode?: 'play' | 'download'
  ): ReturnType<typeof window.api.pan.resolve> => {
    return window.api.pan.resolve({
      provider,
      shareUrl: link.trim(),
      passcode: passcode.trim() || undefined,
      fileId: file.id,
      ...(mode ? { mode } : {})
    })
  }

  const play = async (file: PanFile): Promise<void> => {
    setBusy(true)
    try {
      const resolved = await resolveFile(file)
      await window.api.player.openUrl({
        url: resolved.url,
        title: resolved.name || file.name,
        referer: resolved.referer,
        hls: resolved.hls
      })
    } catch (err) {
      notify(errorText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const download = async (file: PanFile): Promise<void> => {
    setBusy(true)
    try {
      const resolved = await resolveFile(file, 'download')
      const result = await window.api.download.start({
        url: resolved.url,
        title: file.name,
        referer: resolved.referer
      })
      if (result.canceled) {
        notify('已取消保存')
      } else if (result.error) {
        notify(`下载失败：${result.error}`, 'danger')
      } else {
        notify('已加入下载，进度可在左侧「下载」查看', 'success')
      }
    } catch (err) {
      notify(errorText(err), 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">网盘</div>
          <div className="page-sub">
            登录后会自动作为「网盘资源」参与聚合搜索，也可以手动粘贴分享链接播放 / 下载
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <div className="section-title">账号</div>
          <span className="text-3 fs-12">登录凭证只保存在本机，加密存储，不会上传</span>
        </div>
        <div className="pan-grid">
          {PROVIDERS.map((p) => {
            const account = accountOf(p.key)
            const loggedIn = Boolean(account?.loggedIn)
            return (
              <div className="pan-card" key={p.key}>
                <div className="pan-card-head">
                  <span className="pan-card-name">{p.name}</span>
                  <span className={`tag ${loggedIn ? 'tag-accent' : 'tag-outline'}`}>
                    {loggedIn ? '已登录' : '未登录'}
                  </span>
                </div>
                <div className="pan-card-sub text-3 fs-12">
                  {loggedIn
                    ? `凭证保存于 ${new Date(account?.savedAt ?? 0).toLocaleString('zh-CN')}`
                    : '点「登录」会打开官方登录页，扫码或手机号验证码登录，完成后自动返回'}
                </div>
                <div className="hstack" style={{ gap: 8 }}>
                  {loggedIn ? (
                    <button type="button" className="btn btn-sm" onClick={() => void logout(p.key)}>
                      退出登录
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={loginBusy === p.key}
                      onClick={() => void login(p.key)}
                    >
                      {loginBusy === p.key ? <span className="spin" /> : <Icon name="globe" size={13} />}
                      登录
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    title="在应用内打开网盘网页版，可直接清理空间、管理文件"
                    onClick={() => void openWeb(p.key)}
                  >
                    <Icon name="external" size={13} /> 网页版
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => {
                      setAdvanced(advanced === p.key ? '' : p.key)
                      setCookieText('')
                    }}
                  >
                    手动填凭证
                  </button>
                </div>
                {advanced === p.key ? (
                  <div className="pan-advanced">
                    <textarea
                      className="input pan-cookie"
                      value={cookieText}
                      placeholder={
                        p.key === 'quark'
                          ? '粘贴浏览器里 pan.quark.cn 的整行 Cookie（包含 __puus）'
                          : '粘贴浏览器里 115.com 的整行 Cookie（包含 UID / SEID）'
                      }
                      onChange={(e) => setCookieText(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={!cookieText.trim()}
                      onClick={() => void saveCookie()}
                    >
                      保存凭证
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div className="section-title">分享链接</div>
          <div className="chips">
            {PROVIDERS.map((p) => (
              <button
                key={p.key}
                type="button"
                className={`chip ${provider === p.key ? 'active' : ''}`}
                onClick={() => setProvider(p.key)}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>

        <div className="pan-link-row">
          <input
            className="input grow"
            value={link}
            placeholder="粘贴分享链接，例如 https://pan.quark.cn/s/xxxx?pwd=abcd"
            onChange={(e) => onLinkChange(e.target.value)}
          />
          <input
            className="input pan-passcode"
            value={passcode}
            placeholder="提取码"
            onChange={(e) => setPasscode(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !link.trim()}
            onClick={() => void loadDir('', [])}
          >
            {busy ? <span className="spin" /> : <Icon name="search" size={13} />}
            解析
          </button>
        </div>

        {error ? <div className="banner banner-warn" style={{ marginTop: 10 }}>{error}</div> : null}

        {listing ? (
          <div className="pan-files">
            <div className="pan-crumb">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setListing(null)
                  setTrail([])
                }}
              >
                <Icon name="close" size={12} /> 关闭
              </button>
              <button type="button" className="pan-crumb-path" onClick={() => void loadDir('', [])}>
                分享根目录
              </button>
              {trail.map((item, index) => (
                <span key={`${item.id}-${index}`} className="pan-crumb-item">
                  <Icon name="chevron-right" size={11} />
                  <button
                    type="button"
                    className="pan-crumb-path"
                    onClick={() => void loadDir(item.id, trail.slice(0, index + 1))}
                  >
                    {item.name}
                  </button>
                </span>
              ))}
              {trail.length ? (
                <button type="button" className="btn btn-sm" onClick={() => void goBack()}>
                  <Icon name="chevron-left" size={12} /> 上一级
                </button>
              ) : null}
            </div>

            <div className="list">
              {listing.files.map((file) => (
                <div className="list-row pan-file" key={file.id}>
                  <span className="pan-file-icon">
                    <Icon name={file.isDir ? 'folder' : 'file'} size={16} />
                  </span>
                  <div className="grow">
                    <div className="list-row-title" title={file.name}>
                      {file.name}
                    </div>
                    <div className="list-row-sub">
                      {file.isDir ? '文件夹' : formatBytes(file.size) || '文件'}
                    </div>
                  </div>
                  {file.isDir ? (
                    <button type="button" className="btn btn-sm" onClick={() => void enterFolder(file)}>
                      进入 <Icon name="chevron-right" size={12} />
                    </button>
                  ) : (
                    <div className="hstack" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() => void play(file)}
                      >
                        <Icon name="play" size={12} /> 播放
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => void download(file)}
                      >
                        <Icon name="download" size={12} /> 下载
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {!listing.files.length ? (
              <div className="text-3 fs-13" style={{ padding: 14 }}>
                这个目录是空的
              </div>
            ) : null}
          </div>
        ) : (
          <div className="pan-hint text-3 fs-12">
            支持夸克与 115 的分享链接。4K 原画通常需要会员；MKV/HEVC 片源如果内嵌播放器解不了，
            播放失败时可以用「外部播放器」打开。
          </div>
        )}
      </section>

      {!accounts.some((a) => a.loggedIn) ? (
        <EmptyState
          icon={<Icon name="globe" size={26} />}
          title="还没有登录网盘"
          desc="登录夸克或 115 后，搜索里会多出一个「网盘资源」源，里面就是这类 4K 网盘分享；也可以在上面手动粘贴链接。"
        />
      ) : null}
    </div>
  )
}
