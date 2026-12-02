/** IPC 通道名常量，主进程与渲染进程共用，避免字符串写错 */
export const IPC = {
  appInfo: 'app:info',
  openExternal: 'app:open-external',

  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  /** 主进程 → 所有窗口：设置变了，前端 store 同步一份（多窗口时避免状态各说各话） */
  settingsChanged: 'settings:changed',

  sourcesList: 'sources:list',
  sourcesAdd: 'sources:add',
  sourcesUpdate: 'sources:update',
  sourcesRemove: 'sources:remove',
  sourcesSync: 'sources:sync',
  sourcesSyncAll: 'sources:sync-all',
  sourcesPickFile: 'sources:pick-file',
  sourcesPresets: 'sources:presets',
  sourcesAddPreset: 'sources:add-preset',

  sitesList: 'sites:list',
  sitesSetEnabled: 'sites:set-enabled',
  sitesSetAllEnabled: 'sites:set-all-enabled',
  sitesTest: 'sites:test',
  /** 失效源黑名单：测试失败的 host，加载时直接跳过 */
  sitesBlacklist: 'sites:blacklist',
  sitesBlacklistRemove: 'sites:blacklist-remove',
  sitesBlacklistClear: 'sites:blacklist-clear',

  searchRun: 'search:run',
  searchCancel: 'search:cancel',
  /** 主进程 → 渲染进程：每完成一个站点推一次 */
  searchProgress: 'search:progress',
  /** 演员名 → 作品列表（搜索框输入演员名时用） */
  celebrityLookup: 'celebrity:lookup',
  /** 点「展开全部」时把该影人的作品补齐（接口一页 50 条，要翻页） */
  celebrityWorks: 'celebrity:works',

  detailGet: 'detail:get',

  categoryList: 'category:list',
  categoryBrowse: 'category:browse',
  /** 实测一条 m3u8 的真实分辨率（master 清单里的 RESOLUTION） */
  qualityProbe: 'quality:probe',
  /** 4K 巡检：各站点 4K 分类的首条内容是否真 2160p */
  qualityScan4k: 'quality:scan-4k',

  /** 网盘账号：状态 / 登录 / 退出 / 手动填凭证 */
  panStatus: 'pan:status',
  panLogin: 'pan:login',
  panLogout: 'pan:logout',
  panSetCookie: 'pan:set-cookie',
  /** 打开网盘网页版（应用内窗口） */
  panOpenWeb: 'pan:open-web',
  /** 在线播放：把 m3u8 换成过滤插片广告的中转地址 */
  hlsPrepare: 'hls:prepare',
  /** 网盘分享：列目录 / 换直链 */
  panList: 'pan:list',
  panResolve: 'pan:resolve',
  /** 播放器窗口：直接播一个直链 */
  playerOpenUrl: 'player:open-url',
  /** 主进程 → 播放器窗口：切换直链 */
  playerDirect: 'player:direct',

  liveLoad: 'live:load',
  liveResolve: 'live:resolve',
  /** 读线路体检缓存 */
  liveHealth: 'live:health',
  /** 体检一批线路（点开频道时懒体检 / 切分组时预热） */
  liveProbe: 'live:probe',
  liveClearHealth: 'live:clear-health',

  libraryGet: 'library:get',
  libraryToggleFavorite: 'library:toggle-favorite',
  libraryRemoveFavorite: 'library:remove-favorite',
  libraryClearFavorites: 'library:clear-favorites',
  libraryRecord: 'library:record',
  libraryRemoveHistory: 'library:remove-history-group',
  libraryClearHistory: 'library:clear-history',

  playerDetect: 'player:detect',
  playerOpen: 'player:open',
  /** 打开 / 复用唯一的播放器窗口 */
  playerOpenWindow: 'player:open-window',
  /** 打开 / 复用唯一的播放器窗口播放直播 */
  playerOpenLive: 'player:open-live',
  /** 播放器窗口启动后拉一次当前的直播目标（防止事件早于监听注册） */
  playerGetLive: 'player:get-live',
  playerCloseWindow: 'player:close-window',
  /** 主进程 → 播放器窗口：切换正在播放的视频 */
  playerNavigate: 'player:navigate',
  /** 主进程 → 播放器窗口：切换正在播放的直播频道 */
  playerLive: 'player:live',

  parseList: 'parse:list',
  parseResolve: 'parse:resolve',
  parseTest: 'parse:test',
  parseAdd: 'parse:add',
  parseRemove: 'parse:remove',
  parseResetStats: 'parse:reset-stats',

  /** 下载任务：创建 / 列表 / 暂停 / 继续 / 取消 / 删除 / 打开 */
  downloadStart: 'download:start',
  downloadList: 'download:list',
  downloadPause: 'download:pause',
  downloadResume: 'download:resume',
  downloadCancel: 'download:cancel',
  downloadRemove: 'download:remove',
  downloadReveal: 'download:reveal',
  downloadOpen: 'download:open',
  /** 主进程 → 渲染进程：任务有更新（进度 / 状态） */
  downloadProgress: 'download:progress',
  /** 主进程 → 渲染进程：任务被删除 */
  downloadRemoved: 'download:removed',

  /** 首页内容位。force=true 时忽略缓存重新拉一遍 */
  homeSections: 'home:sections',

  aiSummary: 'ai:summary',
  /** 带上从播放器里抽出来的画面，让模型真的看一遍 */
  aiSummaryVisual: 'ai:summary-visual'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
