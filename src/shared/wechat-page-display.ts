export const pageNames: Record<string, string> = {
  "order": "今晚点单",
  "songs": "现场点歌",
  "performances": "演出日历",
  "member-center": "会员中心",
  "home": "M-BOX",
  "privacy": "隐私政策",
  "table-tickets": "演出桌票",
  "profile-contact": "联系我们",
  "community-detail": "超嗨活动详情",
  "reservations": "订桌",
  "profile-bottles": "我的存酒",
  "profile-marketing": "联系偏好",
  "profile-cards": "我的专属卡",
  "profile-preferences": "我的偏好",
  "brand-story": "M-BOX 故事",
  "status": "服务与点歌状态",
  "membership-terms": "会员加入条款",
  "profile-activities": "我的超嗨活动",
  "complaint": "投诉反馈",
  "channel-coupons": "领取优惠券",
  "profile": "我的 M-BOX",
  "profile-bottle-detail": "存酒详情",
  "profile-coupons": "我的优惠券",
  "points": "积分与成长值",
  "profile-notifications": "消息提醒",
  "account": "订单与桌账",
  "service": "呼叫服务",
  "community": "超嗨部落"
}

export const displayLanguages: Record<string,string> = {zh:'简体中文',en:'English',ja:'日本語',ko:'한국어',fr:'Français',de:'Deutsch',ru:'Русский'}
export const orderChoices = {
  primaryServices: {orders:'我的订单',reservations:'我的预约',tickets:'我的凭证',activities:'超嗨活动'},
  personalServices: {bottles:'我的存酒',preferences:'我的偏好',benefits:'会员权益',contact:'联系我们'},
  seats: {no_preference:'由门店安排',comfortable_booth:'舒适卡座',stage_atmosphere:'靠近舞台',quiet_chat:'适合聊天',outdoor_view:'外景位置'},
  occasions: {normal:'普通到店',date:'约会',friends:'朋友聚会',business:'商务沟通',birthday:'生日庆祝',proposal:'特别安排'},
}
export type OrderGroup = keyof typeof orderChoices
export type StoryText = {title:string; sections:{heading:string; paragraphs:string[]}[]}
export type PageDisplay = {titles?:Record<string,string>; stories?:Record<string,StoryText>} & Partial<Record<OrderGroup,string[]>>

export function displayGroups(page:string):OrderGroup[] {
  return page==='profile' ? ['primaryServices','personalServices'] : page==='reservations' ? ['seats','occasions'] : []
}

function record(value:unknown):Record<string,unknown> {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('页面设置必须是对象')
  return value as Record<string,unknown>
}
function plainText(value:unknown,max:number):string {
  if (typeof value!=='string' || !value.trim() || value.trim().length>max || /[\u0000-\u001f]/.test(value.trim())) throw new Error('请核对文本长度和换行')
  return value.trim()
}
export function readPageDisplay(page:string,raw:unknown):PageDisplay {
  if (!Object.hasOwn(pageNames,page)) throw new Error('没有这个小程序页面')
  const fields=record(raw), result:PageDisplay={}, groups=displayGroups(page)
  const allowed = new Set<string>(['titles',...groups,...(page==='brand-story'?['stories']:[])])
  if (Object.keys(fields).some(key=>!allowed.has(key))) throw new Error('此页面不支持该设置')
  for (const [lang,title] of Object.entries(record(fields.titles??{}))) {
    if (!Object.hasOwn(displayLanguages,lang)) throw new Error('不支持此语言')
    ;(result.titles??={})[lang]=plainText(title,36)
  }
  for (const [lang,item] of Object.entries(record(fields.stories??{}))) {
    if (!Object.hasOwn(displayLanguages,lang)) throw new Error('不支持此语言')
    const story=record(item)
    if (!Array.isArray(story.sections)||story.sections.length<1||story.sections.length>8) throw new Error('故事需有 1 至 8 节')
    ;(result.stories??={})[lang]={title:plainText(story.title,100),sections:story.sections.map(item=>{
      const section=record(item)
      if (!Array.isArray(section.paragraphs)||section.paragraphs.length<1||section.paragraphs.length>8) throw new Error('每节需有 1 至 8 段正文')
      return {heading:plainText(section.heading,100),paragraphs:section.paragraphs.map(p=>plainText(p,600))}
    })}
  }
  for (const group of groups) {
    const order=fields[group]
    if (order===undefined) continue
    const choices=orderChoices[group]
    if (!Array.isArray(order)||order.length!==Object.keys(choices).length||new Set(order).size!==order.length
      ||order.some(id=>typeof id!=='string'||!Object.hasOwn(choices,id))) throw new Error('排序需包含每个现有选项且不重复')
    result[group]=order as string[]
  }
  if (JSON.stringify(result).length>24000) throw new Error('本页内容过长，请精简后保存')
  return result
}
