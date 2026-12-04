import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AiFrame,
  AiSummaryInput,
  AiSummaryResult,
  AppInfo,
  AppSettings,
  BlockedHost,
  BrowseFilters,
  CategoryBucket,
  CategoryPage,
  Celebrity,
  CelebrityWork,
  ConfigSource,
  SourcePresetInfo,
  DirectPlayTarget,
  DownloadRequest,
  DownloadResult,
  DownloadTask,
  FavoriteItem,
  FourKSourceStatus,
  HistoryItem,
  HomeSection,
  LibrarySnapshot,
  LiveResult,
  LiveResolved,
  LiveHealth,
  PanAccountStatus,
  PanListRequest,
  PanListResult,
  PanLoginResult,
  PanProvider,
  PanResolveRequest,
  PanResolved,
  PlayerInfo,
  PlayTarget,
  LivePlayTarget,
  ParseInfo,
  ParseResult,
  ParseTestResult,
  SearchOptions,
  SearchProgress,
  SearchResponse,
  Site,
  TestResult,
  VideoQuality,
  VodDetail
} from '@shared/types'

const api = {
  info: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.appInfo),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.openExternal, url),

  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.settingsGet),
    set: (patch: Partial<AppSettings>): Promise<AppSettings> =>
      ipcRenderer.invoke(IPC.settingsSet, patch),
    /** 任意窗口改了设置，其它窗口跟着更新 */
    onChange: (cb: (settings: AppSettings) => void): (() => void) => {
      const listener = (_e: unknown, settings: AppSettings): void => cb(settings)
      ipcRenderer.on(IPC.settingsChanged, listener)
      return () => {
        ipcRenderer.removeListener(IPC.settingsChanged, listener)
      }
    }
  },

  sources: {
    list: (): Promise<ConfigSource[]> => ipcRenderer.invoke(IPC.sourcesList),
    add: (input: { name?: string; url: string; kind?: 'url' | 'file' }): Promise<ConfigSource> =>
      ipcRenderer.invoke(IPC.sourcesAdd, input),
    update: (
      id: string,
      patch: Partial<Pick<ConfigSource, 'name' | 'url' | 'enabled'>>
    ): Promise<ConfigSource> => ipcRenderer.invoke(IPC.sourcesUpdate, id, patch),
    remove: (id: string): Promise<void> => ipcRenderer.invoke(IPC.sourcesRemove, id),
    sync: (id: string): Promise<ConfigSource> => ipcRenderer.invoke(IPC.sourcesSync, id),
    syncAll: (): Promise<ConfigSource[]> => ipcRenderer.invoke(IPC.sourcesSyncAll),
    pickFile: (): Promise<string | null> => ipcRenderer.invoke(IPC.sourcesPickFile),
    presets: (): Promise<SourcePresetInfo[]> => ipcRenderer.invoke(IPC.sourcesPresets),
    addPreset: (id: string): Promise<ConfigSource> => ipcRenderer.invoke(IPC.sourcesAddPreset, id)
  },

  sites: {
    list: (): Promise<Site[]> => ipcRenderer.invoke(IPC.sitesList),
    setEnabled: (key: string, enabled: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.sitesSetEnabled, key, enabled),
    setAllEnabled: (keys: string[], enabled: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.sitesSetAllEnabled, keys, enabled),
    test: (key: string): Promise<TestResult> => ipcRenderer.invoke(IPC.sitesTest, key),
    /** 失效源黑名单 */
    blacklist: (): Promise<BlockedHost[]> => ipcRenderer.invoke(IPC.sitesBlacklist),
    removeBlacklist: (host: string): Promise<BlockedHost[]> =>
      ipcRenderer.invoke(IPC.sitesBlacklistRemove, host),
    clearBlacklist: (): Promise<BlockedHost[]> => ipcRenderer.invoke(IPC.sitesBlacklistClear)
  },

  search: {
    run: (wd: string, options?: SearchOptions): Promise<SearchResponse> =>
      ipcRenderer.invoke(IPC.searchRun, wd, options),
    cancel: (): Promise<void> => ipcRenderer.invoke(IPC.searchCancel),
    /** 订阅进度事件，返回取消订阅的函数 */
    onProgress: (cb: (progress: SearchProgress) => void): (() => void) => {
      const listener = (_e: unknown, progress: SearchProgress): void => cb(progress)
      ipcRenderer.on(IPC.searchProgress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.searchProgress, listener)
      }
    }
  },

  detail: {
    get: (siteKey: string, vodId: string): Promise<VodDetail> =>
      ipcRenderer.invoke(IPC.detailGet, siteKey, vodId)
  },

  /** 演员名 → 作品列表。查不到返回 null，搜索页按普通关键词处理 */
  celebrity: {
    lookup: (name: string): Promise<Celebrity | null> =>
      ipcRenderer.invoke(IPC.celebrityLookup, name),
    /** 点「展开全部」时补齐该影人的全部作品 */
    works: (id: string): Promise<CelebrityWork[]> => ipcRenderer.invoke(IPC.celebrityWorks, id)
  },

  category: {
    list: (): Promise<CategoryBucket[]> => ipcRenderer.invoke(IPC.categoryList),
    browse: (
      bucket: string,
      sub = '',
      page = 1,
      filters: BrowseFilters = {}
    ): Promise<CategoryPage> =>
      ipcRenderer.invoke(IPC.categoryBrowse, bucket, sub, page, filters)
  },

  /** 实测清晰度：拿不到（非 m3u8 / 单档清单 / 请求失败）返回 null */
  quality: {
    probe: (url: string, referer?: string): Promise<VideoQuality | null> =>
      ipcRenderer.invoke(IPC.qualityProbe, url, referer),
    /** 巡检各站 4K 分类（6 小时缓存，force=true 重新跑） */
    scan4k: (force = false): Promise<FourKSourceStatus[]> =>
      ipcRenderer.invoke(IPC.qualityScan4k, force)
  },

  /** 网盘：登录走官方页面，Cookie 只存主进程 */
  pan: {
    status: (): Promise<PanAccountStatus[]> => ipcRenderer.invoke(IPC.panStatus),
    login: (provider: PanProvider): Promise<PanLoginResult> =>
      ipcRenderer.invoke(IPC.panLogin, provider),
    logout: (provider: PanProvider): Promise<PanAccountStatus[]> =>
      ipcRenderer.invoke(IPC.panLogout, provider),
    setCookie: (provider: PanProvider, cookie: string): Promise<PanAccountStatus[]> =>
      ipcRenderer.invoke(IPC.panSetCookie, provider, cookie),
    /** 打开应用内网盘网页版，用来清理空间 / 管理文件 */
    openWeb: (provider: PanProvider): Promise<void> =>
      ipcRenderer.invoke(IPC.panOpenWeb, provider),
    list: (req: PanListRequest): Promise<PanListResult> => ipcRenderer.invoke(IPC.panList, req),
    resolve: (req: PanResolveRequest): Promise<PanResolved> =>
      ipcRenderer.invoke(IPC.panResolve, req)
  },

  /** 在线播放：把 m3u8 换成过滤插片广告的中转地址 */
  hls: {
    prepare: (url: string, referer?: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.hlsPrepare, url, referer)
  },

  home: {
    /** 首页内容位。force=true 时忽略 10 分钟缓存重新拉 */
    sections: (force = false): Promise<HomeSection[]> =>
      ipcRenderer.invoke(IPC.homeSections, force)
  },

  live: {
    load: (force = false): Promise<LiveResult> => ipcRenderer.invoke(IPC.liveLoad, force),
    resolve: (url: string): Promise<LiveResolved> => ipcRenderer.invoke(IPC.liveResolve, url),
    health: (): Promise<Record<string, LiveHealth>> => ipcRenderer.invoke(IPC.liveHealth),
    probe: (
      urls: string[],
      options?: { timeout?: number; force?: boolean }
    ): Promise<Record<string, LiveHealth>> => ipcRenderer.invoke(IPC.liveProbe, urls, options),
    clearHealth: (): Promise<Record<string, LiveHealth>> => ipcRenderer.invoke(IPC.liveClearHealth)
  },

  library: {
    get: (): Promise<LibrarySnapshot> => ipcRenderer.invoke(IPC.libraryGet),
    toggleFavorite: (input: Omit<FavoriteItem, 'addedAt'>): Promise<{ favorited: boolean }> =>
      ipcRenderer.invoke(IPC.libraryToggleFavorite, input),
    removeFavorite: (key: string): Promise<void> =>
      ipcRenderer.invoke(IPC.libraryRemoveFavorite, key),
    clearFavorites: (): Promise<void> => ipcRenderer.invoke(IPC.libraryClearFavorites),
    record: (input: Omit<HistoryItem, 'updatedAt'>): Promise<void> =>
      ipcRenderer.invoke(IPC.libraryRecord, input),
    /** key 是归一化片名（HistoryGroup.key），会删掉这部片在所有源上的记录 */
    removeHistory: (key: string): Promise<void> => ipcRenderer.invoke(IPC.libraryRemoveHistory, key),
    clearHistory: (): Promise<void> => ipcRenderer.invoke(IPC.libraryClearHistory)
  },

  player: {
    detect: (): Promise<PlayerInfo[]> => ipcRenderer.invoke(IPC.playerDetect),
    open: (
      url: string,
      title: string,
      /** 指定本机播放器路径；不传则按偏好自动挑一个 */
      playerPath?: string
    ): Promise<{ player: string; args: string[] }> =>
      ipcRenderer.invoke(IPC.playerOpen, url, title, playerPath),
    /** 打开 / 复用唯一的播放器窗口 */
    openWindow: (target: PlayTarget): Promise<void> =>
      ipcRenderer.invoke(IPC.playerOpenWindow, target),
    /** 直接播放一个直链（网盘换出来的地址） */
    openUrl: (target: DirectPlayTarget): Promise<void> =>
      ipcRenderer.invoke(IPC.playerOpenUrl, target),
    /** 在同一个播放器窗口里播放直播频道 */
    openLive: (target: LivePlayTarget): Promise<void> =>
      ipcRenderer.invoke(IPC.playerOpenLive, target),
    /** 播放器窗口启动时读一次当前直播目标 */
    getLive: (): Promise<LivePlayTarget | null> => ipcRenderer.invoke(IPC.playerGetLive),
    closeWindow: (): Promise<void> => ipcRenderer.invoke(IPC.playerCloseWindow),
    /** 播放器窗口里监听主窗口发来的「切换视频」 */
    onNavigate: (cb: (target: PlayTarget) => void): (() => void) => {
      const listener = (_e: unknown, target: PlayTarget): void => cb(target)
      ipcRenderer.on(IPC.playerNavigate, listener)
      return () => {
        ipcRenderer.removeListener(IPC.playerNavigate, listener)
      }
    },
    /** 播放器窗口里监听主窗口发来的「切换直播频道」 */
    onLive: (cb: (target: LivePlayTarget) => void): (() => void) => {
      const listener = (_e: unknown, target: LivePlayTarget): void => cb(target)
      ipcRenderer.on(IPC.playerLive, listener)
      return () => {
        ipcRenderer.removeListener(IPC.playerLive, listener)
      }
    },
    /** 播放器窗口里监听主窗口发来的「切换直链」 */
    onDirect: (cb: (target: DirectPlayTarget) => void): (() => void) => {
      const listener = (_e: unknown, target: DirectPlayTarget): void => cb(target)
      ipcRenderer.on(IPC.playerDirect, listener)
      return () => {
        ipcRenderer.removeListener(IPC.playerDirect, listener)
      }
    }
  },

  parse: {
    list: (): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseList),
    /** 网页型地址走解析换直链；直链会原样返回（direct=true） */
    resolve: (
      url: string,
      options?: { flag?: string; prefer?: string; purpose?: 'play' | 'download' }
    ): Promise<ParseResult> =>
      ipcRenderer.invoke(IPC.parseResolve, url, options ?? {}),
    test: (url: string, target?: string): Promise<ParseTestResult> =>
      ipcRenderer.invoke(IPC.parseTest, url, target),
    add: (input: {
      name?: string
      type?: number
      url: string
      flags?: string[]
    }): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseAdd, input),
    remove: (url: string): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseRemove, url),
    resetStats: (): Promise<ParseInfo[]> => ipcRenderer.invoke(IPC.parseResetStats)
  },

  download: {
    /** 创建下载任务（会弹保存对话框），立即返回任务，进度通过 onProgress 推送 */
    start: (req: DownloadRequest): Promise<DownloadResult> =>
      ipcRenderer.invoke(IPC.downloadStart, req),
    list: (): Promise<DownloadTask[]> => ipcRenderer.invoke(IPC.downloadList),
    pause: (id: string): Promise<void> => ipcRenderer.invoke(IPC.downloadPause, id),
    resume: (id: string): Promise<DownloadTask | null> =>
      ipcRenderer.invoke(IPC.downloadResume, id),
    cancel: (id: string): Promise<void> => ipcRenderer.invoke(IPC.downloadCancel, id),
    remove: (id: string): Promise<void> => ipcRenderer.invoke(IPC.downloadRemove, id),
    reveal: (id: string): Promise<void> => ipcRenderer.invoke(IPC.downloadReveal, id),
    open: (id: string): Promise<void> => ipcRenderer.invoke(IPC.downloadOpen, id),
    onProgress: (cb: (task: DownloadTask) => void): (() => void) => {
      const listener = (_e: unknown, task: DownloadTask): void => cb(task)
      ipcRenderer.on(IPC.downloadProgress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.downloadProgress, listener)
      }
    },
    onRemoved: (cb: (id: string) => void): (() => void) => {
      const listener = (_e: unknown, id: string): void => cb(id)
      ipcRenderer.on(IPC.downloadRemoved, listener)
      return () => {
        ipcRenderer.removeListener(IPC.downloadRemoved, listener)
      }
    }
  },

  ai: {
    summarize: (input: AiSummaryInput): Promise<AiSummaryResult> =>
      ipcRenderer.invoke(IPC.aiSummary, input),
    /** frames 是渲染进程从 <video> 抽的帧，走 IPC 传给主进程拼成多模态请求 */
    summarizeVisual: (input: AiSummaryInput, frames: AiFrame[]): Promise<AiSummaryResult> =>
      ipcRenderer.invoke(IPC.aiSummaryVisual, input, frames)
  }
}

export type DesktopApi = typeof api

contextBridge.exposeInMainWorld('api', api)
