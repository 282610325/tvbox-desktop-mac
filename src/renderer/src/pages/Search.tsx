import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { EmptyState } from '@/components/EmptyState'
import { Poster } from '@/components/Poster'
import { VodCard } from '@/components/VodCard'
import { Icon } from '@/components/icons'
import { mergeResults, useApp } from '@/store/useApp'
import type { MergedVod } from '@/store/useApp'
import { normalizeName } from '@/utils/normalize'
import type { CategoryBucket, Celebrity, CelebrityWork } from '@shared/types'

/**
 * 影人查询的会话级缓存。
 *
 * 搜索页是路由组件，从详情页返回时会重新挂载。没有缓存的话每次返回都要
 * 重新问一次豆瓣，演员作品墙会空一下再出来，看起来就是「列表刷新了」。
 */
const celebrityCache = new Map<string, Celebrity | null>()

export function Search(): JSX.Element {
  const [params, setParams] = useSearchParams()
  const sites = useApp((s) => s.sites)
  const search = useApp((s) => s.search)
  const runSearch = useApp((s) => s.runSearch)
  const clearSearch = useApp((s) => s.clearSearch)
  const categories = useApp((s) => s.categories)
  const categoriesLoading = useApp((s) => s.categoriesLoading)
  const loadCategories = useApp((s) => s.loadCategories)
  const browse = useApp((s) => s.browse)
  const browseCategory = useApp((s) => s.browseCategory)
  const browseMore = useApp((s) => s.browseMore)
  const clearBrowse = useApp((s) => s.clearBrowse)
  const filterCommentary = useApp((s) => s.settings?.filterCommentary ?? true)
  const updateSettings = useApp((s) => s.updateSettings)

  const wdParam = params.get('wd') ?? ''
  const [siteFilter, setSiteFilter] = useState<string | null>(null)
  /** 只显示网盘里的蓝光原盘 / REMUX 结果 */
  const [onlyDisc, setOnlyDisc] = useState(false)
  /** 已经发起过的关键词，避免 URL 变化重复触发 */
  const lastRun = useRef('')
  /** 搜索词恰好是一个演员名时，这里放他的作品墙 */
  const [celebrity, setCelebrity] = useState<Celebrity | null>(null)
  const [celebrityLoading, setCelebrityLoading] = useState(false)
  /** 首屏只拿 50 部；点「展开全部」后把补齐的整份放这里 */
  const [allWorks, setAllWorks] = useState<CelebrityWork[] | null>(null)
  const [worksLoading, setWorksLoading] = useState(false)
  const [workOpen, setWorkOpen] = useState(false)
  /** 认成演员时，站点那边模糊搜出来的结果先收起来，想看再点开 */
  const [showSiteResults, setShowSiteResults] = useState(false)
  /** 4K 分类的巡检结论，显示在 4K 卡片上 */
  const [fourKNote, setFourKNote] = useState('')

  const usable = useMemo(
    () => sites.filter((s) => s.enabled && s.searchable && !s.unsupported),
    [sites]
  )

  // 采集站只按片名建索引，演员名直接搜是 0 结果。所以每次搜索都顺手查一次
  // 「这个名字是不是演员」，是的话把作品墙铺在结果上方，点作品名再走普通搜索。
  useEffect(() => {
    setWorkOpen(false)
    setShowSiteResults(false)
    setAllWorks(null)
    setWorksLoading(false)
    if (!wdParam || !usable.length) {
      setCelebrity(null)
      setCelebrityLoading(false)
      return
    }
    // 已经查过这个名字就直接用缓存，不再每次返回都打一次豆瓣
    const cached = celebrityCache.get(wdParam)
    if (cached !== undefined) {
      setCelebrity(cached)
      setCelebrityLoading(false)
      return
    }
    let alive = true
    setCelebrity(null)
    setCelebrityLoading(true)
    void window.api.celebrity
      .lookup(wdParam)
      .then((result) => {
        celebrityCache.set(wdParam, result)
        if (alive) setCelebrity(result)
      })
      .catch(() => {
        /* 查不到就按普通关键词处理，不打扰用户 */
      })
      .finally(() => {
        if (alive) setCelebrityLoading(false)
      })
    return () => {
      alive = false
    }
  }, [wdParam, usable.length])

  // 顶部搜索框进来时自动开搜；没有关键词时进分类目录
  useEffect(() => {
    if (!wdParam || !usable.length) return
    if (lastRun.current === wdParam) return
    // store 里已经有这个关键词的结果（从详情页返回时）就直接复用，
    // 不再重跑一轮搜索，否则列表会闪一下、还要等所有站点重新响应。
    if (search.wd === wdParam && (search.running || search.results.length)) {
      lastRun.current = wdParam
      return
    }
    lastRun.current = wdParam
    setSiteFilter(null)
    void runSearch(wdParam)
  }, [wdParam, usable.length, runSearch, search.wd, search.running, search.results.length])

  // 目录是懒加载的：第一次进没有关键词的页面时拉一次，之后复用
  useEffect(() => {
    if (wdParam) return
    if (categories.length || categoriesLoading) return
    void loadCategories()
  }, [wdParam, categories.length, categoriesLoading, loadCategories])

  /**
   * 4K 巡检：把每个站 4K 分类里的首条内容读一遍 m3u8 清单，挑出真 2160p 的站点。
   * 主进程有 6 小时缓存，所以每次进目录页都问一次不会重复打请求。
   */
  useEffect(() => {
    if (!categories.some((c) => c.name === '4K')) {
      setFourKNote('')
      return
    }
    let alive = true
    window.api.quality
      .scan4k()
      .then((list) => {
        if (!alive) return
        const real = list.filter((x) => x.real4k)
        setFourKNote(
          real.length
            ? `已验证真 4K：${real.map((x) => x.siteName).join('、')}`
            : '暂未验到真 4K'
        )
      })
      .catch(() => {
        if (alive) setFourKNote('')
      })
    return () => {
      alive = false
    }
  }, [categories])

  // 换关键词就收起「只看原盘」，免得新搜索一片空白
  useEffect(() => {
    setOnlyDisc(false)
  }, [wdParam])

  // 从「搜索结果」切回「分类目录」时把上一次的搜索结果收掉
  const hadWd = useRef('')
  useEffect(() => {
    const previous = hadWd.current
    hadWd.current = wdParam
    if (wdParam || !previous) return
    lastRun.current = ''
    clearSearch()
    setSiteFilter(null)
  }, [wdParam, clearSearch])

  const isBrowsing = !wdParam
  const source = isBrowsing ? browse.results : search.results
  /**
   * 登录过网盘才会有「网盘资源」源，这时才提供 4K 原盘入口。
   * 这个虚拟源只出现在搜索结果里，不会进站点列表，所以两处都要看。
   */
  const hasPan =
    usable.some((s) => s.key === 'pansou') || source.some((r) => r.siteKey === 'pansou')

  // 分类浏览翻页时把「已经上屏的顺序」交给合并函数，否则新一页里和前面同名的条目
  // 会让那一组多出一个源、按源数排序时整块跳到最前面，看起来就是「一翻页全部刷新」。
  //
  // 名次表由下面的 effect 维护；键对不上（刚换完分类）就不给提示。
  const orderRef = useRef<{ key: string; map: Map<string, number>; seq: number }>({
    key: '',
    map: new Map(),
    seq: 0
  })
  const orderKey = `${browse.bucket}::${browse.sub}`
  const previousOrder =
    isBrowsing && browse.page > 1 && orderRef.current.key === orderKey
      ? orderRef.current.map
      : undefined

  const { merged, hidden } = useMemo(
    () =>
      mergeResults(source, {
        keyword: isBrowsing ? '' : search.wd,
        filterCommentary,
        previousOrder
      }),
    [source, isBrowsing, search.wd, filterCommentary, previousOrder]
  )

  // 维护名次表。第一页（或换分类）时整个重建 —— 那一轮的排序就是标准排序，拿它当基准；
  // 之后只往里追加新名字，所以名次只增不改。
  //
  // 这里必须「重建」而不是「只追加」：同一个分类再点一次时 orderKey 根本没变，
  // 只看 key 会沿用上一轮留下的名次，翻页时照样按旧名次重排。
  useEffect(() => {
    const order = orderRef.current
    if (order.key !== orderKey || browse.page <= 1) {
      order.key = orderKey
      order.map = new Map()
      order.seq = 0
    }
    for (const v of merged) {
      const k = normalizeName(v.vod_name)
      if (!order.map.has(k)) order.map.set(k, order.seq++)
    }
  }, [merged, orderKey, browse.page])

  /** 合并后的条目里，只要有任一来源是原盘 / REMUX 就算 */
  const isDisc = (vod: MergedVod): boolean =>
    [vod, ...vod.alternatives].some((item) => /原盘/.test(item.vod_remarks ?? ''))
  const discCount = merged.filter(isDisc).length

  const visible = (siteFilter ? merged.filter((v) => v.allSiteKeys.includes(siteFilter)) : merged)
    .filter((v) => !onlyDisc || isDisc(v))

  /** 作品墙当前展示的集合：展平全部之后用补齐的那一份 */
  const workList = allWorks ?? celebrity?.works ?? []

  /**
   * 展开 / 收起作品墙。
   * 首屏只有接口第一页（50 部），第一次展开要把剩下的页补齐，
   * 否则「共 131 部」却只能看到 50 部，看起来就像结果被截断了。
   */
  async function toggleAllWorks(): Promise<void> {
    if (workOpen) {
      setWorkOpen(false)
      return
    }
    if (allWorks || !celebrity) {
      setWorkOpen(true)
      return
    }
    setWorksLoading(true)
    try {
      const works = await window.api.celebrity.works(celebrity.id)
      if (works.length) setAllWorks(works)
    } catch {
      /* 拉不到就把首屏那 50 部展开出来 */
    } finally {
      setWorksLoading(false)
      setWorkOpen(true)
    }
  }

  const okSites = source.filter((r) => r.ok)
  const failedSites = source.filter((r) => !r.ok)
  const hitCount = okSites.reduce((sum, r) => sum + r.list.length, 0)

  function clearResults(): void {
    lastRun.current = ''
    clearSearch()
    clearBrowse()
    setParams({}, { replace: true })
  }

  const busy = isBrowsing ? browse.running : search.running
  const progressTotal = search.total || usable.length

  // ---------- 向下滚动自动加载 ----------
  // 分类浏览一页只有 30 条，翻页全靠滚到底。用 IntersectionObserver 把「哨兵是否
  // 进入视口下方 500px」记成一个布尔值，再在 effect 里判断要不要真的发请求——
  // 不直接在回调里发请求，是因为「加载完新一页后哨兵可能还在视口里」这种情况
  // 不会产生新的交叉事件，光靠回调会卡住不再继续加载。
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const [atBottom, setAtBottom] = useState(false)
  // 必须和下面哨兵 div 的渲染条件完全一致：哨兵只在「已经选了大类且这一大类
  // 首页加载完了」时才进 DOM。要是这里漏掉 !browse.running，effect 会在首屏还在
  // 请求、div 尚未挂载时就跑一次，拿到空 ref 直接返回；等 running 变 false、div
  // 真的出现时依赖没变、effect 不再重跑，观察器就永远没被挂上——表现为滚动到底
  // 什么都不发生。
  const sentinelVisible = isBrowsing && Boolean(browse.bucket) && !browse.running
  const canLoadMore =
    sentinelVisible && !browse.error && browse.page < browse.pageCount && !busy

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => setAtBottom(entries.some((e) => e.isIntersecting)),
      { rootMargin: '500px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [sentinelVisible, browse.bucket, browse.sub])

  useEffect(() => {
    if (!atBottom || !canLoadMore || browse.loadingMore) return
    void browseMore()
  }, [atBottom, canLoadMore, browse.loadingMore, browse.page, browseMore])

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">{isBrowsing ? '分类浏览' : '聚合搜索'}</div>
          <div className="page-sub">
            {isBrowsing ? (
              <BrowseSub />
            ) : celebrity && !showSiteResults ? (
              `已识别为演员「${celebrity.name}」· 共 ${celebrity.total} 部作品 · 点作品名去找资源`
            ) : (
              `「${search.wd}」· ${okSites.length}/${progressTotal} 个站点有响应 · 命中 ${hitCount} 条 · 合并后 ${merged.length} 部${
                hidden ? ` · 已挡掉 ${hidden} 条解说` : ''
              }`
            )}
          </div>
        </div>
        <div className="page-actions">
          {search.running ? (
            <span className="text-3 fs-13 hstack" style={{ gap: 8 }}>
              <span className="spin" />
              正在搜索 {search.done}/{progressTotal}
            </span>
          ) : null}
          {!isBrowsing || browse.bucket ? (
            <button type="button" className="btn btn-sm" onClick={clearResults}>
              清空结果
            </button>
          ) : null}
          {hasPan ? (
            <button
              type="button"
              className="chip"
              title="在网盘资源里找 4K 蓝光原盘 / REMUX 分享（单部通常 50GB 以上）"
              onClick={() => setParams({ wd: '4K原盘' })}
            >
              <Icon name="layers" size={13} /> 4K原盘
            </button>
          ) : null}
          <button
            type="button"
            className={`chip ${filterCommentary ? 'active' : ''}`}
            title="隐藏「XX解说 / 一口气看完」这类和正片同名的二创短片"
            onClick={() => void updateSettings({ filterCommentary: !filterCommentary })}
          >
            <Icon name="filter" size={13} /> 过滤解说
            {hidden ? <span className="chip-count">{hidden}</span> : null}
          </button>
        </div>
      </div>

      {!usable.length ? (
        <EmptyState
          icon={<Icon name="screen-off" size={26} />}
          title="没有可用的影视源"
          desc="先到「影视源」页启用几个苹果CMS或网页规则类型的站点。需要 Spider 的站点在桌面端无法运行，会自动跳过。"
          actions={
            <Link className="btn btn-primary" to="/sites">
              前往影视源
            </Link>
          }
        />
      ) : null}

      {usable.length && isBrowsing ? (
        <CategoryBar
          categories={categories}
          loading={categoriesLoading}
          active={browse.bucket}
          fourKNote={fourKNote}
          onPick={(name) => {
            // 选大类后默认看「全部」，不再落到第一个子分类；
            // 「全部」会把该大类下每个子分类都查一遍，首屏会比单子分类慢一点。
            void browseCategory(name, '')
          }}
        />
      ) : null}

      {usable.length && isBrowsing && browse.bucket ? <SubBar /> : null}
      {usable.length && isBrowsing && browse.bucket ? <FilterBar /> : null}

      {!isBrowsing && celebrity ? (
        <section className="celebrity-panel">
          <div className="celebrity-head">
            <Poster src={celebrity.avatar} name={celebrity.name} className="poster-celebrity" eager />
            <div className="celebrity-intro">
              <div className="celebrity-name">
                {celebrity.name}
                {celebrity.enName ? <span className="celebrity-en">{celebrity.enName}</span> : null}
              </div>
              <div className="celebrity-sub">
                共 {celebrity.total} 部作品
                {celebrity.total > workList.length
                  ? `，这里列出前 ${workList.length} 部`
                  : ''}
                {' · '}点作品名直接去找资源
              </div>
            </div>
          </div>
          <div className="celebrity-works">
            {(workOpen ? workList : workList.slice(0, 18)).map((w, i) => (
              <button
                key={`${w.title}-${w.year}-${i}`}
                type="button"
                className="celebrity-work"
                title={w.roles.length ? `${w.title}\n${w.roles.join('、')}` : w.title}
                onClick={() => setParams({ wd: w.title })}
              >
                <Poster src={w.pic} name={w.title} eager />
                <div className="celebrity-work-title">{w.title}</div>
                <div className="celebrity-work-meta">
                  {w.year ? <span>{w.year}</span> : null}
                  {w.rating ? <span className="celebrity-work-score">{w.rating}</span> : null}
                </div>
              </button>
            ))}
          </div>
          {workList.length > 18 ? (
            <button
              type="button"
              className="btn btn-sm celebrity-more"
              disabled={worksLoading}
              onClick={toggleAllWorks}
            >
              {workOpen ? '收起' : worksLoading ? '正在加载全部作品…' : `展开全部 ${celebrity.total} 部`}
            </button>
          ) : null}
        </section>
      ) : null}

      {celebrity && !showSiteResults && (search.running || merged.length > 0) ? (
        <div className="celebrity-sites">
          <button type="button" className="btn btn-sm" onClick={() => setShowSiteResults(true)}>
            {search.running
              ? `正在搜索片名资源 ${search.done}/${progressTotal}`
              : `另外看看按片名搜到的 ${merged.length} 部`}
          </button>
        </div>
      ) : null}

      {usable.length && !isBrowsing && (!celebrity || showSiteResults) ? (
        <div className="chips" style={{ marginBottom: 14 }}>
          <button
            type="button"
            className={`chip ${siteFilter === null ? 'active' : ''}`}
            onClick={() => setSiteFilter(null)}
          >
            全部站点
            <span className="chip-count">{merged.length}</span>
          </button>
          {discCount ? (
            <button
              type="button"
              className={`chip ${onlyDisc ? 'active' : ''}`}
              title="只看网盘里的蓝光原盘 / REMUX 分享"
              onClick={() => setOnlyDisc((v) => !v)}
            >
              <Icon name="layers" size={13} /> 原盘
              <span className="chip-count">{discCount}</span>
            </button>
          ) : null}
          {source.map((r) => (
            <button
              key={r.siteKey}
              type="button"
              className={`chip ${siteFilter === r.siteKey ? 'active' : ''}`}
              onClick={() => setSiteFilter(siteFilter === r.siteKey ? null : r.siteKey)}
              title={r.ok ? `用时 ${r.ms}ms` : r.message}
            >
              <span className={`dot ${r.ok && r.list.length ? 'ok' : r.ok ? '' : 'bad'}`} />
              {r.siteName}
              <span className="chip-count">{r.list.length}</span>
            </button>
          ))}
        </div>
      ) : null}

      {usable.length && (busy || source.length) && (!celebrity || showSiteResults) ? (
        visible.length ? (
          <div className="poster-grid">
            {visible.map((vod) => (
              <VodCard key={`${vod.siteKey}-${vod.vod_id}`} vod={vod} />
            ))}
          </div>
        ) : (
          <EmptyState
            title={busy ? '正在加载…' : '这里还没有内容'}
            desc={
              busy
                ? '还有站点在返回数据，结果会陆续出现。'
                : isBrowsing
                  ? '换个分类试试，或者到「影视源」页测试站点是否可用。'
                  : celebrity
                    ? `采集站只按片名建索引，搜不到演员名；点上面的作品，就会去搜那部片。`
                    : celebrityLoading
                      ? '正在按演员名查作品…'
                      : '没有匹配结果，换个片名试试，或检查站点是否可用。'
            }
          />
        )
      ) : null}

      {isBrowsing && browse.bucket && !browse.running ? (
        <div className="load-more" ref={sentinelRef}>
          {browse.error ? (
            <>
              <span className="text-3 fs-13">下一页加载失败：{browse.error}</span>
              <button type="button" className="btn" onClick={() => void browseMore()}>
                <Icon name="refresh" size={13} />
                重试
              </button>
            </>
          ) : browse.loadingMore ? (
            <span className="text-3 fs-13 hstack" style={{ gap: 8 }}>
              <span className="spin" />
              正在加载第 {browse.page + 1} / {browse.pageCount} 页…
            </span>
          ) : browse.page < browse.pageCount ? (
            <span className="text-3 fs-13">向下滚动自动加载 · 第 {browse.page} / {browse.pageCount} 页</span>
          ) : (
            <span className="text-3 fs-13">已经到底了 · 共 {browse.page} 页</span>
          )}
        </div>
      ) : null}

      {!busy && source.length && failedSites.length ? (
        <details className="failed-sites">
          <summary>
            {failedSites.length} 个站点没有返回结果
            <span className="text-3 fs-12">（点开看原因）</span>
          </summary>
          <div className="list">
            {failedSites.map((r) => (
              <div className="list-row" key={r.siteKey}>
                <div className="list-row-main">
                  <div className="list-row-title">{r.siteName}</div>
                  <div className="list-row-sub">{r.message}</div>
                </div>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  )
}

/** 大类下有多少个站点能查（一个站点可能在多个子分类里出现，要去重） */
function bucketSites(bucket: CategoryBucket | undefined): number {
  if (!bucket) return 0
  return new Set(bucket.subs.flatMap((s) => s.sites.map((x) => x.siteKey))).size
}

/** 目录页的副标题：说明有多少个站点能读出来分类 */
function BrowseSub(): JSX.Element {
  const categories = useApp((s) => s.categories)
  const browse = useApp((s) => s.browse)
  if (browse.bucket) {
    const bucket = categories.find((c) => c.name === browse.bucket)
    const picked = browse.sub
      ? (bucket?.subs.filter((s) => s.name === browse.sub) ?? [])
      : (bucket?.subs ?? [])
    const siteCount = new Set(picked.flatMap((s) => s.sites.map((x) => x.siteKey))).size
    return (
      <>
        「{browse.bucket}
        {browse.sub ? ` · ${browse.sub}` : ''}」· 来自 {siteCount} 个站点 · 累计{' '}
        {browse.results.reduce((n, r) => n + r.list.length, 0)} 条
      </>
    )
  }
  return <>按类型浏览各个影视源的内容，选一个分类开始</>
}

/** 选中大类之后，在它下面再列一排子分类 */
function SubBar(): JSX.Element | null {
  const categories = useApp((s) => s.categories)
  const browse = useApp((s) => s.browse)
  const browseCategory = useApp((s) => s.browseCategory)

  const bucket = categories.find((c) => c.name === browse.bucket)
  if (!bucket || bucket.subs.length < 2) return null

  const pick = (sub: string): void => {
    void browseCategory(bucket.name, sub, { year: browse.year, area: browse.area })
  }

  return (
    <div className="chips sub-bar">
      <button type="button" className={`chip ${browse.sub ? '' : 'active'}`} onClick={() => pick('')}>
        全部
      </button>
      {bucket.subs.map((s) => (
        <button
          key={s.name}
          type="button"
          className={`chip ${browse.sub === s.name ? 'active' : ''}`}
          title={`${s.sites.length} 个站点里有这个子分类`}
          onClick={() => pick(browse.sub === s.name ? '' : s.name)}
        >
          {s.name}
          <span className="chip-count">{s.sites.length}</span>
        </button>
      ))}
    </div>
  )
}

/** 年份 / 地区筛选；下拉交给采集站的 year / area 参数 */
const FILTER_YEARS = [
  '2026',
  '2025',
  '2024',
  '2023',
  '2022',
  '2021',
  '2020',
  '2019',
  '2018',
  '2017',
  '2016',
  '2015'
]
const FILTER_AREAS = ['大陆', '香港', '台湾', '美国', '韩国', '日本', '泰国', '印度', '英国', '法国', '其他']

function FilterBar(): JSX.Element | null {
  const browse = useApp((s) => s.browse)
  const browseCategory = useApp((s) => s.browseCategory)
  if (!browse.bucket) return null

  const apply = (year: string, area: string): void => {
    void browseCategory(browse.bucket, browse.sub, { year, area })
  }

  return (
    <div className="chips sub-bar browse-filter">
      <span className="text-3 fs-12">年份</span>
      <select
        className="input"
        style={{ width: 110 }}
        value={browse.year}
        onChange={(e) => apply(e.target.value, browse.area)}
      >
        <option value="">全部</option>
        {FILTER_YEARS.map((year) => (
          <option key={year} value={year}>
            {year}
          </option>
        ))}
        <option value="更早">更早（2014 及以前）</option>
      </select>
      <span className="text-3 fs-12">地区</span>
      <select
        className="input"
        style={{ width: 110 }}
        value={browse.area}
        onChange={(e) => apply(browse.year, e.target.value)}
      >
        <option value="">全部</option>
        {FILTER_AREAS.map((area) => (
          <option key={area} value={area}>
            {area}
          </option>
        ))}
      </select>
      {browse.year || browse.area ? (
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => apply('', '')}>
          清除筛选
        </button>
      ) : null}
      {browse.year || browse.area ? (
        <span className="text-3 fs-12" title="部分采集站不支持年份/地区参数，会按当前页结果本地过滤">
          部分源为页内过滤
        </span>
      ) : null}
    </div>
  )
}

function CategoryBar({
  categories,
  loading,
  active,
  fourKNote,
  onPick
}: {
  categories: CategoryBucket[]
  loading: boolean
  active: string
  fourKNote?: string
  onPick: (name: string) => void
}): JSX.Element {
  if (loading && !categories.length) {
    return (
      <div className="cat-bar">
        <span className="text-3 fs-13 hstack" style={{ gap: 8 }}>
          <span className="spin" /> 正在读取各站点的分类…
        </span>
      </div>
    )
  }
  if (!categories.length) {
    return (
      <div className="cat-bar">
        <span className="text-3 fs-13">
          没有读到分类目录。只有苹果CMS类型的站点支持分类浏览，可以先到「影视源」页测试一下站点。
        </span>
      </div>
    )
  }
  return (
    <div className="cat-grid">
      {categories.map((c) => (
        <button
          key={c.name}
          type="button"
          className={`cat-card ${active === c.name ? 'active' : ''}`}
          onClick={() => onPick(c.name)}
        >
          <span className="cat-name">{c.name}</span>
          <span className="cat-meta">
            {bucketSites(c)} 个源 · {c.subs.length} 个子分类
          </span>
          {c.name === '4K' && fourKNote ? (
            <span className="cat-meta cat-meta-4k">{fourKNote}</span>
          ) : null}
        </button>
      ))}
    </div>
  )
}
