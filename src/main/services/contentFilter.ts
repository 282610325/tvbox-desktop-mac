/**
 * 成人内容过滤。
 *
 * 公开配置里经常混着成人采集站，搜索时也会出现成人条目。这里统一在一个地方
 * 判定，站点在配置解析阶段直接禁用，影片在搜索 / 分类 / 首页 / 详情四条链路上
 * 都过滤掉，避免出现「搜得到、点进去还能播」的漏网情况。
 *
 * 关键词只收高置信度的：像单独的「色」「裸」「AV」会误伤正常片名（裸婚时代、
 * AVATAR 等），所以宁可少列，也不要错杀正常内容。
 */

/** 站点名 / key / 接口地址命中即视为成人源 */
const ADULT_SITE =
  /18\+|(?<!未)成人(?!礼)|情色|色情|色欲|麻豆|杏吧|91麻豆|91视频|海角社区|糖心|果冻传媒|蜜桃传媒|里番|无码|有码|东京热|一本道|约炮|探花|抖阴|jav(名优|bus|db|hd|101)|swag|av名优|色南国|淫妻|淫乱|伦理片|kxgav|xingba|888dav/i

/** 影片标题 / 分类 / 备注命中即不展示、不可播放 */
const ADULT_VOD =
  /18\+|(?<!未)成人(?!礼)|情色|色情|色欲|麻豆|杏吧|91麻豆|91视频|海角社区|糖心|果冻传媒|蜜桃传媒|里番|无码|有码|东京热|一本道|约炮|探花|抖阴|jav(名优|bus|db|hd|101)|swag|av名优|色南国|淫妻|淫乱|伦理片/i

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
  return ADULT_VOD.test(`${vod.vod_name ?? ''} ${vod.type_name ?? ''} ${vod.vod_remarks ?? ''}`)
}
