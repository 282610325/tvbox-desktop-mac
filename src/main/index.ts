import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { IPC } from '@shared/ipc'
import type {
  AiFrame,
  AiSummaryInput,
  AppInfo,
  AppSettings,
  BrowseFilters,
  DirectPlayTarget,
  FavoriteItem,
  HistoryItem,
  LivePlayTarget,
  PanListRequest,
  PanProvider,
  PanResolveRequest,
  PlayTarget,
  SearchOptions,
  SearchResponse
} from '@shared/types'
import { getVodDetail } from './services/detail'
import {
  cancelDownload,
  listDownloads,
  openDownload,
  pauseDownload,
  removeDownload,
  resumeDownload,
  revealDownload,
  startDownload
} from './services/download'
import { summarizeEpisode, summarizeEpisodeVisual } from './services/ai'
import { browseCategory, clearCategoryCache, listCategories } from './services/category'
import { clearHomeCache, listHomeSections } from './services/home'
import { clearLiveCache, loadLive } from './services/live'
import { clearHealth, getHealth, probeLines } from './services/liveHealth'
import { headersFor, resolveRoomUrl } from './services/streamResolve'
import {
  clearFavorites,
  clearHistory,
  getLibrary,
  recordHistory,
  removeFavorite,
  removeHistoryGroup,
  toggleFavorite
} from './services/library'
import { ensureReachableProxy } from './services/proxy'
import { probeQuality } from './services/quality'
import { scan4kSources } from './services/fourK'
import {
  getPanCookie,
  loginPan,
  logoutPan,
  openPanWeb,
  panStatus,
  setPanCookie
} from './services/pan/netdisk'
import { listQuark, resolveQuark } from './services/pan/quark'
import { list115, resolve115 } from './services/pan/p115'
import { detectPlayers, openInPlayer } from './services/player'
import { prepareHlsUrl } from './services/hlsFilter'
import {
  addParse,
  listParses,
  removeParse,
  resetParseStats,
  resolvePlayUrl,
  testParse
} from './services/parse'
import type { ResolveOptions } from './services/parse'
import { cancelSearch, searchAll } from './services/search'
import { lookupCelebrity, listCelebrityWorks } from './services/celebrity'
import { DEFAULT_SETTINGS, getSettings, saveSettings } from './services/settings'
import { getSites, setSiteEnabled, setSitesEnabled, testSite } from './services/sites'
import { clearBlocked, listBlocked, unblockByHost } from './services/siteBlacklist'
import { addPreset, ensureBundledSources, listPresets, refreshBundledPresets } from './services/presets'
import {
  addSource,
  hydrate,
  listSources,
  removeSource,
  syncAll,
  syncSource,
  updateSource
} from './services/sources'
import { flushStore } from './services/store'

app.setName('TVBox Desktop')

// ── 数据目录 ────────────────────────────────────────────────────────────────
// macOS 上 .app 包内是只读的（签名后更不能往里写），所以配置、缓存和收藏统一放
// ~/Library/Application Support/TVBox Desktop/，卸载应用不会误删用户数据。
// 必须在 app ready 之前调用，否则 Chromium 已经把缓存写进默认的 userData 了。
const DATA_DIR =
  process.platform === 'darwin'
    ? join(app.getPath('appData'), 'TVBox Desktop')
    : join(app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath(), 'data')

/** 把老版本留在默认 userData 里的 store 文件搬过来，避免升级后配置丢失 */
function migrateLegacyData(legacy: string): void {
  if (legacy === DATA_DIR) return
  for (const name of ['settings', 'sources', 'sites']) {
    const from = join(legacy, `${name}.json`)
    const to = join(DATA_DIR, `${name}.json`)
    if (existsSync(to) || !existsSync(from)) continue
    try {
      copyFileSync(from, to)
    } catch {
      // 搬不动就算了，用默认值重建
    }
  }
}

function redirectUserData(): void {
  const legacy = app.getPath('userData')
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    app.setPath('userData', DATA_DIR)
    // 缓存单独放一层，让 data/ 根目录只剩我们自己的几个 json
    app.setPath('sessionData', join(DATA_DIR, 'session'))
  } catch (err) {
    // 建不出来（比如装到了只读位置）就退回默认目录，至少保证程序能启动
    console.error('[data] 无法切到便携数据目录，继续用默认目录：', err)
    return
  }
  migrateLegacyData(legacy)
}

redirectUserData()

let mainWindow: BrowserWindow | null = null
/** 全局唯一的播放器窗口：主窗口继续浏览，点新视频只切换它的内容 */
let playerWindow: BrowserWindow | null = null
/** 播放器窗口当前放的是直播；点播时清空 */
let liveTarget: LivePlayTarget | null = null

/**
 * macOS 的菜单栏是应用的一部分：没有它，Cmd+C / Cmd+V / Cmd+Q 这些系统快捷键
 * 在输入框里全都失效。Windows / Linux 上保持无菜单（界面自己有顶栏）。
 */
function installMacMenu(): void {
  if (process.platform !== 'darwin') return
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** 渲染进程（海报 / 视频）走直连还是跟随系统代理 */
async function applyProxyMode(direct: boolean): Promise<void> {
  try {
    await session.defaultSession.setProxy({ mode: direct ? 'direct' : 'system' })
  } catch (err) {
    console.warn('[proxy] 切换直连失败，保持系统代理：', err)
  }
}

async function createWindow(): Promise<void> {
  const saved = (await getSettings()).window
  mainWindow = new BrowserWindow({
    width: saved.width || DEFAULT_SETTINGS.window.width,
    height: saved.height || DEFAULT_SETTINGS.window.height,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'TVBox Desktop',
    // 纯白风格：先把底色刷白，避免启动瞬间的黑屏闪烁
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // 必须关掉：渲染进程的页面源是 file://，而海报图与 m3u8 分片大多来自
      // 第三方 http(s) 站点，hls.js 用 XHR 拉分片时会被同源策略拦下。
      webSecurity: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())

  // 窗口尺寸记忆：拖动时防抖 400ms 再落盘，避免频繁写文件
  let resizeTimer: NodeJS.Timeout | null = null
  mainWindow.on('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isMaximized() || mainWindow.isMinimized()) return
      const [width, height] = mainWindow.getSize()
      void saveSettings({ window: { width, height } })
    }, 400)
  })

  // 外部链接一律交给系统浏览器，不在应用内开新窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function playHash(target: PlayTarget): string {
  const base = `/play/${encodeURIComponent(target.siteKey)}/${encodeURIComponent(target.vodId)}/${target.lineIndex}/${target.epIndex}`
  const startAt = Math.floor(Number(target.startAt) || 0)
  return startAt > 0 ? `${base}?t=${startAt}` : base
}

function loadPlayerWindow(win: BrowserWindow, target: PlayTarget): Promise<void> {
  const hash = playHash(target)
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) return win.loadURL(`${devUrl}?player=1#${hash}`)
  return win.loadFile(join(__dirname, '../renderer/index.html'), {
    query: { player: '1' },
    hash
  })
}

/** 直播窗口的初始 hash；真正的播放目标在渲染层挂载后通过 getLive 取 */
function loadLiveWindow(win: BrowserWindow): Promise<void> {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) return win.loadURL(`${devUrl}?player=1#/live`)
  return win.loadFile(join(__dirname, '../renderer/index.html'), {
    query: { player: '1' },
    hash: '/live'
  })
}

/** 取出（或创建）唯一的播放器窗口 */
function ensurePlayerWindow(): BrowserWindow {
  if (playerWindow && !playerWindow.isDestroyed()) return playerWindow
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: 'TVBox 播放器',
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  })
  playerWindow = win
  win.on('closed', () => {
    if (playerWindow === win) playerWindow = null
  })
  win.on('ready-to-show', () => win.show())
  return win
}

function focusPlayerWindow(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/**
 * 打开或复用播放器窗口。
 * 窗口只有一个：主窗口继续搜索/浏览，点另一个视频时通过 IPC 让播放器窗口换片。
 */
async function openPlayerWindow(target: PlayTarget): Promise<void> {
  const clean: PlayTarget = {
    siteKey: String(target?.siteKey ?? ''),
    vodId: String(target?.vodId ?? ''),
    lineIndex: Math.max(0, Number(target?.lineIndex) || 0),
    epIndex: Math.max(0, Number(target?.epIndex) || 0)
  }
  const startAt = Math.floor(Number(target?.startAt) || 0)
  if (startAt > 0) clean.startAt = startAt
  if (!clean.siteKey || !clean.vodId) throw new Error('播放目标不完整')

  liveTarget = null
  const reuse = Boolean(playerWindow && !playerWindow.isDestroyed())
  const win = ensurePlayerWindow()
  // 新建的窗口还没开始加载，isLoading() 是 false，直接 send 会发到一个空白页
  if (!reuse || win.webContents.isLoading()) {
    await loadPlayerWindow(win, clean)
  } else {
    win.webContents.send(IPC.playerNavigate, clean)
  }
  focusPlayerWindow(win)
}

/**
 * 在同一个播放器窗口里播放直播。
 * 和点播一样只换内容，不开第二个窗口；房间号线路由播放器窗口自己解析。
 */
async function openLiveWindow(target: LivePlayTarget): Promise<void> {
  const urls = Array.isArray(target?.urls)
    ? target.urls
        .filter((u) => u && typeof u.url === 'string' && u.url.trim())
        .map((u) => ({ url: u.url.trim(), source: String(u.source ?? '线路') }))
    : []
  if (!urls.length) throw new Error('直播目标不完整')

  const clean: LivePlayTarget = {
    title: String(target?.title ?? '直播'),
    group: target?.group ? String(target.group) : undefined,
    urls,
    lineIndex: Math.min(Math.max(0, Number(target?.lineIndex) || 0), urls.length - 1)
  }
  liveTarget = clean

  const existing = playerWindow && !playerWindow.isDestroyed() ? playerWindow : null
  if (existing) {
    // 加载中时事件可能早于渲染层注册监听，渲染层挂载后会主动 getLive 取一次
    if (!existing.webContents.isLoading()) existing.webContents.send(IPC.playerLive, clean)
    focusPlayerWindow(existing)
    return
  }
  const win = ensurePlayerWindow()
  await loadLiveWindow(win)
  focusPlayerWindow(win)
}

/**
 * 直接播一个直链（网盘换出来的地址）。
 * 和点播共用同一个播放器窗口，只是路由换成 /direct。
 */
async function openDirectWindow(target: DirectPlayTarget): Promise<void> {
  const url = String(target?.url ?? '').trim()
  if (!url) throw new Error('播放地址为空')
  const clean: DirectPlayTarget = { url }
  if (target?.title) clean.title = String(target.title)
  if (target?.referer) clean.referer = String(target.referer)
  if (target?.hls) clean.hls = true

  liveTarget = null
  const existing = playerWindow && !playerWindow.isDestroyed() ? playerWindow : null
  if (existing && !existing.webContents.isLoading()) {
    existing.webContents.send(IPC.playerDirect, clean)
    focusPlayerWindow(existing)
    return
  }
  const win = ensurePlayerWindow()
  await loadDirectWindow(win, clean)
  focusPlayerWindow(win)
}

function loadDirectWindow(win: BrowserWindow, target: DirectPlayTarget): Promise<void> {
  const query = new URLSearchParams({ u: target.url })
  if (target.title) query.set('t', target.title)
  if (target.referer) query.set('r', target.referer)
  if (target.hls) query.set('h', '1')
  const hash = `/direct?${query.toString()}`
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) return win.loadURL(`${devUrl}?player=1#${hash}`)
  return win.loadFile(join(__dirname, '../renderer/index.html'), {
    query: { player: '1' },
    hash
  })
}

function isPanProvider(value: unknown): value is PanProvider {
  return value === 'quark' || value === '115'
}

function registerIpc(): void {
  ipcMain.handle(IPC.appInfo, (): AppInfo => {
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform} ${process.arch}`,
      userData: app.getPath('userData')
    }
  })

  ipcMain.handle(IPC.openExternal, async (_e, url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('仅支持打开 http/https 链接')
    await shell.openExternal(url)
  })

  ipcMain.handle(IPC.settingsGet, () => getSettings())
  ipcMain.handle(IPC.settingsSet, async (_e, patch: Partial<AppSettings>) => {
    const next = await saveSettings(patch)
    if (Object.prototype.hasOwnProperty.call(patch, 'directConnection')) {
      if (next.directConnection) {
        await applyProxyMode(true)
      } else {
        await applyProxyMode(false)
        // 跟随系统代理时再探一次：代理软件没在跑就退回直连，避免整页黑图
        await ensureReachableProxy()
      }
    }
    // 主窗口和播放器窗口是两个渲染进程，设置变了要主动同步过去
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.settingsChanged, next)
    }
    return next
  })

  // 配置源一变，直播频道缓存和分类树缓存就作废：否则换完订阅再进「电视直播」
  // 或「分类浏览」还会看到上一个源的分组 / 分类。
  // 放在这里而不是 sources.ts 里，是因为 live.ts / category.ts 都依赖 sources.ts，反向 import 会成环。
  ipcMain.handle(IPC.sourcesList, () => listSources())
  ipcMain.handle(IPC.sourcesAdd, async (_e, input) => {
    const result = await addSource(input)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesUpdate, async (_e, id: string, patch) => {
    const result = await updateSource(id, patch)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesRemove, async (_e, id: string) => {
    await removeSource(id)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
  })
  ipcMain.handle(IPC.sourcesSync, async (_e, id: string) => {
    const result = await syncSource(id)
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesSyncAll, async () => {
    const result = await syncAll()
    clearLiveCache()
    clearCategoryCache()
    clearHomeCache()
    return result
  })
  ipcMain.handle(IPC.sourcesPickFile, async (): Promise<string | null> => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择配置文件',
      filters: [{ name: 'JSON 配置', extensions: ['json'] }],
      properties: ['openFile']
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.sourcesPresets, () => listPresets())
  ipcMain.handle(IPC.sourcesAddPreset, (_e, id: string) => addPreset(id))

  ipcMain.handle(IPC.sitesList, () => getSites())
  ipcMain.handle(IPC.sitesSetEnabled, (_e, key: string, enabled: boolean) =>
    setSiteEnabled(key, enabled)
  )
  ipcMain.handle(IPC.sitesSetAllEnabled, (_e, keys: string[], enabled: boolean) =>
    setSitesEnabled(keys, enabled)
  )
  ipcMain.handle(IPC.sitesTest, (_e, key: string) => testSite(key))
  ipcMain.handle(IPC.sitesBlacklist, () => listBlocked())
  ipcMain.handle(IPC.sitesBlacklistRemove, async (_e, host: string) => {
    await unblockByHost(host)
    return listBlocked()
  })
  ipcMain.handle(IPC.sitesBlacklistClear, async () => {
    await clearBlocked()
    return listBlocked()
  })

  ipcMain.handle(
    IPC.searchRun,
    async (_e, wd: string, options?: SearchOptions): Promise<SearchResponse> => {
      return searchAll(wd, options ?? {}, (result, done, total) => {
        // 边搜边推：界面可以先把已完成的站点铺出来，不必等最慢的那个
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.searchProgress, { wd, done, total, result })
        }
      })
    }
  )
  ipcMain.handle(IPC.searchCancel, () => {
    cancelSearch()
  })

  ipcMain.handle(IPC.celebrityLookup, (_e, name: string) => lookupCelebrity(name))
  ipcMain.handle(IPC.celebrityWorks, (_e, id: string) => listCelebrityWorks(id))

  ipcMain.handle(IPC.detailGet, (_e, siteKey: string, vodId: string) =>
    getVodDetail(siteKey, vodId)
  )

  ipcMain.handle(IPC.categoryList, () => listCategories())
  ipcMain.handle(
    IPC.categoryBrowse,
    (_e, bucket: string, sub: string, page: number, filters?: BrowseFilters) =>
      browseCategory(bucket, sub, page, filters ?? {})
  )
  ipcMain.handle(IPC.qualityProbe, (_e, url: string, referer?: string) =>
    probeQuality(url, referer)
  )
  ipcMain.handle(IPC.qualityScan4k, (_e, force?: boolean) =>
    scan4kSources(Boolean(force))
  )

  ipcMain.handle(IPC.panStatus, () => panStatus())
  ipcMain.handle(IPC.panLogin, (_e, provider: PanProvider) => {
    if (!isPanProvider(provider)) throw new Error('未知的网盘类型')
    return loginPan(provider, mainWindow)
  })
  ipcMain.handle(IPC.panLogout, (_e, provider: PanProvider) => {
    if (!isPanProvider(provider)) throw new Error('未知的网盘类型')
    return logoutPan(provider)
  })
  ipcMain.handle(IPC.panOpenWeb, (_e, provider: PanProvider) => {
    if (!isPanProvider(provider)) throw new Error('未知的网盘类型')
    return openPanWeb(provider, mainWindow)
  })
  ipcMain.handle(IPC.panSetCookie, (_e, provider: PanProvider, cookie: string) => {
    if (!isPanProvider(provider)) throw new Error('未知的网盘类型')
    return setPanCookie(provider, cookie)
  })
  ipcMain.handle(IPC.panList, async (_e, req: PanListRequest) => {
    if (!isPanProvider(req?.provider)) throw new Error('未知的网盘类型')
    const cookie = await getPanCookie(req.provider)
    return req.provider === 'quark' ? listQuark(cookie, req) : list115(cookie, req)
  })
  ipcMain.handle(IPC.panResolve, async (_e, req: PanResolveRequest) => {
    if (!isPanProvider(req?.provider)) throw new Error('未知的网盘类型')
    const cookie = await getPanCookie(req.provider)
    return req.provider === 'quark' ? resolveQuark(cookie, req) : resolve115(cookie, req)
  })

  ipcMain.handle(IPC.hlsPrepare, (_e, url: string, referer?: string) =>
    prepareHlsUrl(url, referer)
  )

  ipcMain.handle(IPC.liveLoad, (_e, force?: boolean) => loadLive(Boolean(force)))
  ipcMain.handle(IPC.liveResolve, (_e, url: string) => resolveRoomUrl(url))
  ipcMain.handle(IPC.liveHealth, () => getHealth())
  ipcMain.handle(IPC.liveProbe, (_e, urls: string[], options?: { timeout?: number; force?: boolean }) =>
    probeLines(Array.isArray(urls) ? urls : [], options ?? {})
  )
  ipcMain.handle(IPC.liveClearHealth, () => clearHealth())

  ipcMain.handle(IPC.libraryGet, () => getLibrary())
  ipcMain.handle(IPC.libraryToggleFavorite, (_e, input: Omit<FavoriteItem, 'addedAt'>) =>
    toggleFavorite(input)
  )
  ipcMain.handle(IPC.libraryRemoveFavorite, (_e, key: string) => removeFavorite(key))
  ipcMain.handle(IPC.libraryClearFavorites, () => clearFavorites())
  ipcMain.handle(IPC.libraryRecord, (_e, input: Omit<HistoryItem, 'updatedAt'>) =>
    recordHistory(input)
  )
  ipcMain.handle(IPC.libraryRemoveHistory, (_e, key: string) => removeHistoryGroup(key))
  ipcMain.handle(IPC.libraryClearHistory, () => clearHistory())

  ipcMain.handle(IPC.playerDetect, () => detectPlayers())
  ipcMain.handle(IPC.playerOpen, (_e, url: string, title: string, playerPath?: string) =>
    openInPlayer(url, title, playerPath)
  )
  ipcMain.handle(IPC.playerOpenWindow, (_e, target: PlayTarget) => openPlayerWindow(target))
  ipcMain.handle(IPC.playerOpenUrl, (_e, target: DirectPlayTarget) => openDirectWindow(target))
  ipcMain.handle(IPC.playerOpenLive, (_e, target: LivePlayTarget) => openLiveWindow(target))
  ipcMain.handle(IPC.playerGetLive, () => liveTarget)
  ipcMain.handle(IPC.playerCloseWindow, () => {
    playerWindow?.close()
  })

  ipcMain.handle(IPC.parseList, () => listParses())
  ipcMain.handle(
    IPC.parseResolve,
    (_e, url: string, options: ResolveOptions) => resolvePlayUrl(url, options)
  )
  ipcMain.handle(IPC.parseTest, (_e, url: string, target?: string) => testParse(url, target))
  ipcMain.handle(
    IPC.parseAdd,
    (_e, input: { name?: string; type?: number; url: string; flags?: string[] }) => addParse(input)
  )
  ipcMain.handle(IPC.parseRemove, (_e, url: string) => removeParse(url))
  ipcMain.handle(IPC.parseResetStats, () => resetParseStats())

  ipcMain.handle(IPC.downloadStart, (_e, req) => startDownload(req))
  ipcMain.handle(IPC.downloadList, () => listDownloads())
  ipcMain.handle(IPC.downloadPause, (_e, id: string) => pauseDownload(id))
  ipcMain.handle(IPC.downloadResume, (_e, id: string) => resumeDownload(id))
  ipcMain.handle(IPC.downloadCancel, (_e, id: string) => cancelDownload(id))
  ipcMain.handle(IPC.downloadRemove, (_e, id: string) => removeDownload(id))
  ipcMain.handle(IPC.downloadReveal, (_e, id: string) => revealDownload(id))
  ipcMain.handle(IPC.downloadOpen, (_e, id: string) => openDownload(id))

  ipcMain.handle(IPC.homeSections, (_e, force?: boolean) => listHomeSections(force === true))

  ipcMain.handle(IPC.aiSummary, (_e, input: AiSummaryInput) => summarizeEpisode(input))
  ipcMain.handle(IPC.aiSummaryVisual, (_e, input: AiSummaryInput, frames: AiFrame[]) =>
    summarizeEpisodeVisual(input, frames)
  )
}

void app.whenReady().then(async () => {
  app.setAppUserModelId('com.tvbox.desktop')
  installMacMenu()
  // 开发态 Dock 图标：打包后由 icon.icns 提供
  if (process.platform === 'darwin' && !app.isPackaged) {
    app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'))
  }

  // 必须在建窗口之前跑完：系统代理指向一个没在监听的端口时（代理软件退出了、
  // Windows 的代理开关还留着），Chromium 的每个请求都会 ERR_PROXY_CONNECTION_FAILED，
  // 海报和视频全黑，而主进程的 Node fetch 不读系统代理所以看起来一切正常。
  //
  // 用户开了「直连」就不再走系统代理：不少代理规则会把视频 CDN / m3u8 直接
  // 拦成 403，而主进程的元数据请求本来就是直连，两边不一致时表现就是能搜到、播不了。
  const initialSettings = await getSettings()
  if (initialSettings.directConnection) {
    await applyProxyMode(true)
  } else {
    await ensureReachableProxy()
  }

  // 房间号频道（huya:// / douyin://）换出来的 m3u8 带防盗链，
  // 而 hls.js 没法自己设 Referer（forbidden header，会被静默忽略），只能在会话层补。
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*/*'] },
    (details, callback) => {
      const extra = headersFor(details.url)
      if (extra) Object.assign(details.requestHeaders, extra)
      callback({ requestHeaders: details.requestHeaders })
    }
  )

  registerIpc()
  await hydrate()
  // 装完即用：一个配置源都没有时（全新安装）自动装好内置订阅并同步一次，
  // 用户打开就能搜、能看直播，不必先自己去找订阅地址。
  await ensureBundledSources()
  // 内置订阅的站点会随版本更新（删失效、加新验证的），已添加过的也同步一份
  await refreshBundledPresets()
  await createWindow()

  // 启动后在后台预热一次 4K 巡检：等用户点进「分类浏览」时结论已经在了，
  // 不用盯着卡片等十几秒。失败也无所谓，进页面时还会再试。
  setTimeout(() => {
    void scan4kSources().catch(() => undefined)
  }, 5000)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void flushStore()
})
