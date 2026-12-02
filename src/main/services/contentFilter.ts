/**
 * 成人内容过滤。
 *
 * 说明：为了避免公开仓库里出现露骨的性描写词汇，这里只用**中性的分类词、
 * 成人站点/工作室名称和域名**做判定，不收录任何露骨词。
 *
 * 判定分三层：
 * 1. 站点名 / key / 接口域名命中 → 整站禁用（成人站通常名字或域名就能认出来）；
 * 2. 分类名命中 → 该分类下的条目全部过滤（采集站的成人内容一般放在固定分类）；
 * 3. 片名命中少量高置信度的分类词 / 工作室名 → 过滤。
 */

/** 站点名 / key / 接口地址命中即视为成人源 */
const ADULT_SITE =
  /18\+|(?<!未)成人(?!礼)|情色|色情|麻豆|杏吧|91麻豆|91视频|海角社区|糖心|果冻传媒|蜜桃传媒|里番|无码|有码|东京热|一本道|约炮|探花|抖阴|jav(名优|bus|db|hd|hub|\d)|swag|av名优|色南国|伦理片|kxgav|xingba|888dav|155api|dadiapi|lbapi9/i

/**
 * 成人分类名。采集站一般会把成人片放进固定分类，用分类过滤比只看片名可靠；
 * 正常片子的分类（动作片 / 剧情片 / 动漫等）不会被这些词命中。
 */
const ADULT_CATEGORY =
  /三级|伦理|无码|有码|自拍|偷拍|女优|写真|福利片|福利视频|网红福利|网红头条|网红主播|美女主播|女主播|情色|色情|(?<!未)成人(?!礼)|里番|黑料|吃瓜|约炮|探花|楼凤|外围|AV片|熟女|人妻|萝莉|女同|同性|巨乳|美乳|调教|制服诱惑|换脸/i

/** 影片标题 / 备注命中即不展示、不可播放 */
const ADULT_VOD =
  /18\+|(?<!未)成人(?!礼)|情色|色情|麻豆|杏吧|91麻豆|91大神|91视频|海角社区|糖心|果冻传媒|蜜桃传媒|里番|无码|有码|三级片|港台三级|东京热|一本道|约炮|探花|楼凤|外围女|抖阴|jav(名优|bus|db|hd|hub|\d)|swag|av名优|色南国|女优|熟女|人妻|萝莉|自拍视频|自拍流出|偷拍/i

export interface AdultSiteLike {
  key: string
  name: string
  api?: string
}

export interface AdultVodLike {
  vod_name?: string
  type_name?: string
  vod_remarks?: string
}

export function isAdultSite(site: AdultSiteLike): boolean {
  return ADULT_SITE.test(`${site.key} ${site.name} ${site.api ?? ''}`)
}

export function isAdultVod(vod: AdultVodLike): boolean {
  const category = String(vod.type_name ?? '')
  if (category && ADULT_CATEGORY.test(category)) return true
  return ADULT_VOD.test(`${vod.vod_name ?? ''} ${vod.vod_remarks ?? ''}`)
}
