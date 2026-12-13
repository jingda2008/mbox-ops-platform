# Changelog

## 1.0.0-rc.349 - 2026-12-13

- 员工经营仪表盘增加微信菜单统计，按营业日查看分类、单品、套餐、门票和快捷入口。整理出品可见范围、积分入账与库存分配的共用逻辑。上线前先做快速检查，分组并行验证，正式标签通过后复用验证结果打包。

## 1.0.0-rc.348 - 2026-12-13

- 微信小程序分开加载首页内容和测试海报，减少重复菜单传输，优先读取本桌购物车。保留精简菜单，拆分搜索、同桌同步与弱网查原单判断。员工网页统一查单筛选和刷新，后台共用原报价读取逻辑。

## 1.0.0-rc.347 - 2026-12-12

- 员工网页精简收银、订单、预约与会员工作区。手机端突出桌号、金额和付款状态，保留跨日、历史范围和账差提示。按支付状态查单自动更新，预约刷新同步读取现场与预约列表。

## 1.0.0-rc.346 - 2026-12-12

- 服务员可按同桌购物车改发积分申请。后台撤销原会员报价，向旧请求返回明确的未提交结果。顾客弱网重扫后可核对原单并恢复购物车同步。迁移 395 为按桌查询积分申请历史增加索引。

## 1.0.0-rc.345 - 2026-12-11

- 厨房及吧台已取消原单的未尝试出品票自动结束，打印桥恢复心跳后收起失联告警。微信点单体验采样支持已上传的 UI 版本号。

## 1.0.0-rc.344 - 2026-12-11

- 收台后的顾客账单按原始出品、送达、退菜和收台记录展示进度，吧台可按桌和原票号确认备好。

## 1.0.0-rc.343 - 2026-12-11

- 员工可以从配方建原料、手选收货，按顾客菜单顺序编辑商品，分别安排展示和销售时间。
- 微信菜单保留门店商品分类，并支持扫码前浏览会话恢复。

## 1.0.0-rc.342 - 2026-12-10

- 打印提醒按员工岗位和菜品出品状态筛选订单，再核对可能触发提醒的原单账款与出品凭证。

## 1.0.0-rc.341 - 2026-12-10

- 扫码菜单优先展示当时可售菜品，支持多语言分类与配料、图片断网恢复，以及门店页面配置和点单体验统计。
- 微信支付身份失效时按原桌次核对并恢复下单。员工代点单读取商品专属缩略图，收银、打印提醒和出品队列减少等待。

## 1.0.0-rc.340 - 2026-12-09

- 顾客账单展示成功退款和退款后实付，逐项全退按原订单和履约状态结束。
- 菜单图片并发加载时限时等待缩略图，微信购物车临时断线时按原桌次补读。

## 1.0.0-rc.339 - 2026-12-08

- 同一顾客订单已有收款时，按渠道回执单独结束旧付款核对，保留已收款及出品记录。
- 门店巡检分别判断应用存活、后台就绪和入口代理，后台任务告警可独立处理。

## 1.0.0-rc.338 - 2026-12-06

- 现场桌台按待收或原付款待核对统一计数和筛选，桌卡分别展示余额、原付款与退款提醒。
- 收银待办显示仍需核对的跨日退款，保留已有后续处理的旧回执。「付款待核对」可定位已结清订单的原付款。
- 员工预约提醒按岗位分别汇总当前及以后、跨日待确认。点击直达对应队列，支持分页和返回全部状态。

## 1.0.0-rc.337 - 2026-12-06

- 扫码后沿用桌台连接返回的推荐状态，功能关闭时跳过配置查询。
- 微信空闲服务进度每 15 秒查询，有待处理任务时每 6 秒更新。预约演出与余位可直接公开读取。

## 1.0.0-rc.336 - 2026-12-06

- 员工在预约后台可登记电话预约，按门店预约规则校验日期、人数和容量。
- 有配置权限的员工可设置提前预约范围，顾客和员工端按同一门店政策校验。

## 1.0.0-rc.335 - 2026-12-06

- 收银将本营业日待办、未结账款和历史查询分开，按原单显示实收、退款、积分及账差。
- 跨日原单支持核对欠款、记录跟进、确认无欠款，以及由授权主管结清符合条件的已送达未付款订单。
- 历史保留原营业日、业务凭证和经办结果。跟进与异常结清不登记实收。

## 1.0.0-rc.334 - 2026-12-06

- 修复积分抵扣套餐整单取消和部分退菜后的退分归属。退款、出品停止、库存与原积分批次按同一原单核对。
- 员工后台调整订单中心、收银、出品、库存、预约、打印和经营数据，补齐异常刷新、原单定位和配置核对。
- 微信点单折叠显示一场演出及时间，保留菜单空间，并改善窄屏布局。

## 1.0.0-rc.333 - 2026-12-05

- 员工网页将预约查询、打印异常、演出与点歌、库存分类和制作待办放在更易操作的位置，收紧会员异常空状态。预约历史可查到已完成、取消和未到店的记录。
- 微信小程序首页用 Language 标识语言入口，浏览与扫码点单页使用较小的语言按钮。

## 1.0.0-rc.332 - 2026-12-05

- 门票接待可从场次链接直达查票、排桌和打印桌位单。活动报名、票档上架和原票退款按办理顺序展示。
- 微信点单按实收和出品记录反馈结果。确认拒付后可以请店员处理原单。后台提供收款、出品放行和打印队列回执时刻。
- 仅将同款、同规格、同做法的适用商品合并为数量行，保留特殊要求、取消及重做信息。

## 1.0.0-rc.331 - 2026-12-04

- 员工桌台收款优先扫码，保留部分收款、订单分摊及现金确认。付款码回执中断后可按原请求找回金额、单号与到账状态。

## 1.0.0-rc.330 - 2026-12-03

- 员工后台按岗位调整扫码、查单、会员、经营筛选、排班及打印设置。订单中心有更多结果时显示分页，空结果和单页收起分页栏。

## 1.0.0-rc.329 - 2026-12-02

- 员工收银页合并空待办，营业金额与打印分层展示，打印预览按需读取。门店网页切版时保留上一版带指纹的资源，供旧入口和已打开的页面继续加载。

## 1.0.0-rc.328 - 2026-11-30

- 财务可在成本、收入两个入口管理手工项目，按营业日增减金额。手工记录计入经营利润，支付对账仍独立统计。数据库迁移 388 新增两张财务表。

## 1.0.0-rc.327 - 2026-11-30

- 员工报表按页读取经营来源，展示当前待办、员工销售净额和会员筛选状态。点单、订单历史、采购收货和库存查询缩小默认读取范围，新增按门店与顾客分页索引。
- 微信扫码点单将桌号、今晚现场和权益与常用菜品入口放在首屏；配套微信开发版为 rc.326-ui.1。

## 1.0.0-rc.326 - 2026-11-29

- 配套微信 ui.3，访客可在付款后自愿授权门店按原单电话联系。员工按权限处理本单联系和售后，顾客可在原订单撤回。

## 1.0.0-rc.325 - 2026-11-29

- 吧台可按营业日、原桌号或整桌转入后的桌号查酒水制作原票。现场核对后，每张原票最多生成一份标有「补打」的副本。吧台和设备页共用补打记录。

## 1.0.0-rc.324 - 2026-11-29

- 收银整桌小票按购票实付、积分抵扣、餐饮另付和累计实付展示，沿用原打印版式；支持门票原单收据和收起当前打印异常提示。
- 支持逐票退款和原渠道重试、独立票量和适用桌区。未配置新票量的在售票档沿用原库存规则。数据库升级至 385。
- 修复门店积分、券报价与逐份菜品备注同时使用时结账失败的问题。微信端对明确拒绝的结账恢复加购，待确认的提交保留原请求并提示处理入口。

## 1.0.0-rc.323 - 2026-11-28

- 会员规则的预览和独立审批可等待较长的经营数据核算。页面显示计算进度，取得有效预览后启用审批。

## 1.0.0-rc.322 - 2026-11-28

- 购票会员结账可选择微信或积分，积分不足时显示补差。普通会员可以一键使用本单可抵积分，也可修改数量。适配窄屏结账。

## 1.0.0-rc.321 - 2026-11-28

- 按营业日设置点单条件。整桌转移时持票资格随桌次保留，原桌重新开台按当天设置。顾客凭条按购票或实际获分显示会员信息。

## 1.0.0-rc.320 - 2026-11-27

- 门票现金开单移至员工「协助点单」，购票会员自助付款使用微信。历史待收现金票仍可按原单办理。

## 1.0.0-rc.319 - 2026-11-27

- 整桌演出票支持到店付现金。收银按购票单实收，逐票出票赠分，原票退现金及日结沿用收银与复核流程。

## 1.0.0-rc.318 - 2026-11-26

- 门店员工可在票档内按桌区维护可选桌号并保存草稿。数据库 373 新增独立草稿名单。

## 1.0.0-rc.317 - 2026-11-26

- 门店发布时保留已指定的会员并户个案，切换前校验保留卡与旧卡的配置顺序。

## 1.0.0-rc.316 - 2026-11-26

- 同一门店按已验证手机号识别会员，并发入会时复用已有会员。对已核实归属的历史双会员，支持员工提交、独立复核并查回原券和订单。

## 1.0.0-rc.315 - 2026-11-25

- 门票增加适用桌区及桌号草稿，完善原单售后、顾客手机号授权与积分规则展示。消费积分支持按原单锁定的每 20 元积 1 分规则，schema 372 启用停写备份与旧版回退保护。

## 1.0.0-rc.314 - 2026-11-24

- 整桌门票在菜单按票档展示。原餐单补菜款收齐后自动按原票提交独立退款复核，同笔支付的多张票分别进入收银待办。

## 1.0.0-rc.313 - 2026-11-23

- 在多门店历史数据下，将日结的特殊订单一次去重后关联，避免每笔普通订单重新检查候选清单。

## 1.0.0-rc.312 - 2026-11-23

- 按原单营业日汇总财务历史及日结。渠道到期批处理按客组查询订单与撤销折扣。

## 1.0.0-rc.311 - 2026-11-23

- 统一开桌、换桌和整桌票排桌的加锁顺序。遇到已售整桌票占用最后桌位，提示员工刷新并改选。

## 1.0.0-rc.310 - 2026-11-23

- 调整收银原挂桌单用分表单的手机触控尺寸，保留展开后核对会员、原单与积分的操作。

## 1.0.0-rc.309 - 2026-11-23

- 新增整桌演出票上架、会员购票、逐票赠分和原预约排桌。个人退票按核定金额补收原菜款，原路退款；票款、餐饮奖励和门店承担分列对账。

## 1.0.0-rc.308 - 2026-11-22

- 接收已配对打印桥回传的 Windows 队列状态，供运维按桌号核对吧台和厨房的制作小票。

## 1.0.0-rc.307 - 2026-11-22

- 员工桌图在小屏上显示紧凑桌卡，已结清查看账单，支付确认中优先查原付款，其他可收原单可单独收款。

## 1.0.0-rc.306 - 2026-11-22

- 收银财务核对按原付款的成功记录统计到账异常，保留同单待支付尝试和已验签待入账提醒。

## 1.0.0-rc.305 - 2026-11-22

- 员工网页支持值班经理先认领已结台客诉再完成，显示原桌次和跟进人。
- 收银核对页区分原支付尝试和关联原单当前待收，取消单到账须核对交付。
- 延后结算扣库存时记录有效单位成本，经营看板显示缺成本流水条数。

## 1.0.0-rc.304 - 2026-11-21

- 新赠品券发放、自领、代领和绑定桌台均不查库存，顾客实际消费核销赠品时核对库存和用券条件。缺货可保留原券，补货后按原券重试。
- 新券成本预算用于预警，领取次数与客组金额上限照常执行，历史已预留券保留原承诺。核对报表显示实际兑现成本。
- 数据库 320 保留原合同边界的备份及停写保护，延续 rc303 的收款防重和制作票修复。补齐门店打印桥 1.0.13 源码与 Windows 验证流程。

## 1.0.0-rc.303 - 2026-11-21

- 已验签到账时保护原单、名额、预收和优惠权益，防止退出、旧查单及换方式重收干扰入账。
- 区分退款申请与支付核对提示。准时付款恢复时为同一原单生成一次制作任务和制作票，晚到款进入核对。
- 微信和支付宝小程序遇到付款结果未知时保留原单查款。后台增加数据库迁移 318、319。

## 1.0.0-rc.302 - 2026-11-20

- 结算账户按商家及尾款原单筛选，原记录显式选择，付款列表显示商家归属。
- 发送/收到登记必须绑定优惠批次；旧版成功回执仍可按原编号只读恢复。
- 官网解释退款前后核算金额不可累加，按佣金差额核对结算。
- 补本人会员领券至退款计佣的隔离闭环及常规财务界面CI；沿用schema317，无小程序源码变更。

## 1.0.0-rc.301 - 2026-11-19

- 渠道推广图补全适用商品并明确折扣；审批显示完整规则，商品支持搜索及已选数量。
- 新商家可沿用已有优惠方案，保留独立结算主体、专属码与审批，禁止复制已用额度和账号资料。
- 员工桌台更多操作前移，已开台可修改实际人数；覆盖弱网重试、并发编辑和已付款未结台提示。
- schema317新增受控人数修改函数，不重写现有桌台、订单或财务记录；现场验收及微信正式发布独立留证。

## 1.0.0-rc.300 - 2026-11-18

- 补齐文件匹配库重复分支的数字/字母转义、忽略大小写及字符类歧义防护；保留普通配置匹配和全部业务功能。
- 内部安全包升级为4.0.7-mbox.3，锁定源码和归档完整性，补充限时攻击回归；rc299停止部署，保留其历史证据。

## 1.0.0-rc.299 - 2026-11-18

- 周边店合作改为连续发券流程：选商家、复制/配置、生成前核对、独立审批、下载和按批次发送登记；首次设置与财务收起，同页定位缺项。
- 复制上一批清空有效期；按优惠类型隐藏无关字段；开关回显并用读回状态阻止并发覆盖。
- 精确读回超出最近列表的当前批次；断网恢复、账号隔离、原批次缺失及重复发送回执回归。无数据库迁移及小程序源码变动。

## 1.0.0-rc.298 - 2026-11-16

- 官网合作结算刷新同步更新已展开汇总，失败收起旧操作并保留原回执恢复。
- 收银、预收款、活动退款与待办按当前币种/额度及申请人校验复核资格，保留仅活动复核账号的原入口。
- 财务、跟进、报表及待办统一北京时间；补权限、额度边界、断网恢复和教学复查回归。无数据库迁移或小程序源码变更。

## 1.0.0-rc.297 - 2026-11-16

- 渠道成本报表按本店一次计算有效来源归属，避免批次与商品组合反复展开归属视图；补初始、部分和完整统计下的查询计划及跨店隔离回归，原8秒门槛不变。
- 多命令售后交接测试明确30秒整例预算，保留原业务断言，避免5秒超时后异步夹具污染后续打印检查。
- 包含未部署rc296的官网日期修复、跨模块回归及默认类型/小程序专项门禁；无数据库迁移或小程序源码变更。

## 1.0.0-rc.296 - 2026-11-16

- 官网合作后台统一解析数据库时间、固定北京时间并对无效日期明确提示，补实际接口到页面的回归。
- 补普通/渠道下单、收款、出品、退款、关桌与佣金解冻联验及赠品库存履约，默认发布回归纳入小程序日期/金额和服务端类型检查。
- 无数据库迁移、无权限或营业配置变更；小程序源码未变，不重复上传或改变平台审核。

## 1.0.0-rc.295 - 2026-11-16

- 修复员工拆并桌未知结果、历史核对、撤回封存、跨账号及旧设备恢复的幂等与身份校验，锁等待后重新验权。
- 纳入渠道优惠计价、转桌退款恢复与北京时间兼容修复，增加周边店合作菜单及权限定义（不自动授权）。
- 后台与员工网页发布；微信源码保留相关回归修复，不代表小程序提审或正式发布。

## 1.0.0-rc.294 - 2026-11-14

- 员工网页与收银电脑按岗位主动显示打印失败、待核验及积压提醒，支持手动启用声音、暂缓和故障处理指引。
- 覆盖现行制作/送餐岗位，专用屏预留故障提示空间；保持现有桥兼容，不安装Windows候选。

## 1.0.0-rc.293 - 2026-11-14

- 修复开台提交成功但真实桌次尚未同步时协助点单点击落空；临时桌次不开放付款等业务入口，读取失败可手动刷新恢复。

- 后台schema315新增安全打印诊断、持久故障、失联检测、角色认领及现场核验；未知结果不自动补打。
- 员工设备页显示处理责任与升级等级，未接通外发渠道，不将Windows接收当作实体出纸。
- 打印桥缓存与有限自愈源代码作为未安装候选保存；不替换现场1.0.11，既有1.0.12窄修复候选保留。

## 1.0.0-rc.292 - 2026-11-14

- 微信点单补款成功后，在原付款、余额及原商品草稿均确认的条件下续提商品；未知结果保留原键，取消和失败不显示订单成功。
- 保留已有渠道提审交接和并行本地文档；不改真实账务或数据库结构。

## 1.0.0-rc.291 - 2026-11-13

- 承接rc290的官网合作账号、微信直达领券及完整渠道分销功能；rc290因发布浏览器触控检查失败未部署。
- 收银账款切换及分页按钮独立保持44像素最小高度，慢加载、读取失败和恢复时均可触控；不放宽原验收标准。schema保持314。

## 1.0.0-rc.290 - 2026-11-13

- 合作店长后台迁至官网“合作”，独立邀请账号及脱敏消费/佣金汇总；移除小程序店长页面。顾客微信直接扫描推广图进入领取页。新增schema314、账号撤销/重置及断网结算恢复保护。

- 新增渠道分销双入口、专属推广图与合作店长后台；领券、到店绑定、桌次消费、库存出品和退款计佣可追溯。
- 优惠叠加默认关闭，开启后可设置连续客组总上限，转桌拆桌不重置；补齐并发核销、安全撤单和断网恢复。
- schema306—313包含独立权限和账本，未自动发券或授权员工。新增schema313回滚合同边界，防止旧程序处理不认识的优惠/库存规则。
- 本次后台/Web发布，小程序代码随仓提交，微信正式上传/审核/发布与现场资金验收单独记录。

## 1.0.0-rc.289 - 2026-11-09

- 员工网页直接发起跨日收款：原单金额确认与支付创建同事务，取消单独跨日核对前置步骤；沿用普通收款人员的桌台范围与支付方式权限。
- 保留制作前收款入口、跨日未支付筛选修复和旧页面更新提示；支付不改变出品或重开桌次。
- schema305保留不可变原单金额依据、分次余额、幂等与到账确认，旧写入程序禁止跨合同回滚。

## 1.0.0-rc.288 - 2026-11-09

- 待支付筛选保留跨日挂账待核对订单及可只读核对的旧单；待核对金额仍不计入可收余额。
- 员工收银列表直接展示收款或核对后收款入口；没有可用收款方式时显示原因，不再静默隐藏。营业中订单可在待接单、已接单及制作中收款，收款不改写出品进度。
- 收银页面检测部署更新并提示手动加载新版；有原收款/退款请求结果待确认时阻止更新，保留原请求重试身份。
- schema保持304，账户权限与生产历史账务不变。

## 1.0.0-rc.287 - 2026-11-08

- 承接rc286的转台、预收、跨日核对及简洁销售时间展示；rc286因主干查询性能两次超限未部署。
- 收银工作台只在本次只读事务内关闭JIT，避免统计刷新后数千表达式的编译延迟；连接归还后恢复原设置，不更改全局数据库参数或财务权限。
- 5002单回归覆盖订单/付款统计分别刷新及同时页面请求，保留8秒门槛；新增提交和回滚后连接参数恢复验证。schema仍为304，历史迁移不改写。

## 1.0.0-rc.286 - 2026-11-08

- 转台后同步顾客桌号和目标桌低消，补款继续抵商品；员工可自填预收和分次收取剩余应付，沿原款分配，不重复入账。
- 未确认履约挂账跨日保留待核对，授权逐单确认后补收；未知或晚到原款先核对，原桌次不重开。
- 小程序限时商品只显示可销售时段，保留日期/星期限制；修复长文案挤压价格与口味标签。
- 顾客与员工预收请求保留持久幂等；schema301—304显式进入维护升级和禁止旧程序盲退的兼容性边界。
- 本版本为准备中的候选，服务费转换已取消；真实支付、真机与实物打印验收单独记录。

## 1.0.0-rc.285 - 2026-11-07

- 为跨维护账号升级后的七组真实受限登录财务回归提供240秒子进程预算及360秒外层预算，保留全部130项断言，并显式报告进程错误和信号。
- 不改变跨日补收业务、schema300或权限v30；保留rc284标签首轮失败证据，以新候选完整CI验证。

## 1.0.0-rc.284 - 2026-11-07

- 为完整 PostgreSQL 与固定时长 HTTP 验收保留35分钟作业预算；不减少测试、请求时长或性能门禁。rc283标签首轮超时及重验记录保留。
- 发布候选继续包含跨营业日原单补收、schema300兼容保护及门店权限v30；既有历史欠款不回填。

## 1.0.0-rc.283 - 2026-11-07

- 员工收银支持跨营业日原单检索、确认消费欠款的分次补收、迟到付款核对和独立退款凭据。
- schema300仅为未来关桌保留消费欠款，不回填历史订单；门店配置v30增加历史补收权限。
- 原营业日消费与实际收款日分开统计；历史欠款继续只读，真实支付和设备验收另验。

## 1.0.0-rc.282 - 2026-11-07

- 打印桥心跳、任务领取、打印结果和设备命令结果在数据库事务提交完成后才发送成功响应，提交失败不再返回假成功。
- 新增四接口延迟提交和提交失败的8项确定性回归；不改数据库迁移、门店/菜单配置或现场业务数据。
- 本批仅后台修复；微信保持开发版，不提审或正式发布，网站与原生客户端保持现状。

## 1.0.0-rc.281 - 2026-11-06

- 汇总PR421跨模块旧回执授权修复：当前权限、范围、操作者、字段脱敏及锁等待后复核。
- 修复未知结果恢复丢失原请求、损坏日志被当作新操作、权限发布回执匹配和只读恢复合同。
- 预约联系字段按当前权限脱敏；偏好原键跨有效期恢复并返回当前状态，明确幂等错误分类；每日点心旧回执校验当前桌边身份。
- 无新增数据库迁移、门店/菜单配置或业务数据回写；仅后台与员工Web，不发布小程序、原生App或宣传网站。

## 1.0.0-rc.280 - 2026-11-04

- 会员通知创建、发布、重试、列表、原生配置与运行状态在事务和旧回执返回前重查当前权限及范围。
- 已有本人通知授权可在通道关闭、政策过期、会员停用或预约结束后撤回；跨顾客回执拒绝，冲突及进行中返回明确状态。
- 最终发送前重查同意、身份、会员/预约状态及接收权限；中断发送收敛为unknown，不自动重复发送，外部等待有界。
- 小程序源码保留未知结果的原键并绑定身份；本批后台发布不会上传、审核或发布小程序客户端。
- 新增schema299，仅替换预约授权校验函数；门店/菜单配置版本与内容保持，保留现场桌台、订单和员工账号。

## 1.0.0-rc.279 - 2026-11-04

- 配置升级保留区域、桌台及角色权限的停用状态；会员卡创建补管理与发布权检查，并保留响应丢失后的原键恢复。
- 打印、报表历史、设备、配送退库、现金交接、会员开关、媒体及等级权益在回执返回前重查当前权限和来源范围。
- 等级权益回执核对原员工，配置中心实际事务重查权限；后续编辑者发布返回明确409，保留审批职责分离。
- 无新增迁移或门店/菜单配置版本；仅后台与员工Web，不发布小程序、原生客户端或宣传网站。

## 1.0.0-rc.278 - 2026-11-03

- 修正演出加载提示小字对比度，浏览器回归固定覆盖加载与完成状态，避免快响应隐藏可读性问题。

- 应用发布重用已有配置回执，保留现场配置；明确新配置版本也不覆盖已有员工PIN、停用状态、姓名、角色和门店凭据。

- 库存、菜单、费用配置、存酒报表、销售与员工回执返回前重查当前权限，周期费用保留历史来源权限要求。
- 普通员工创建安全绑定PIN，修复同键改PIN误取旧成功；员工创建/状态保存非秘密原意图，提供只读恢复入口，缺失或过期回执不重新写入。
- 保留原生协议、既有权限交接例外和历史事实；无新增schema、门店配置或订单回写。本批仅后台与员工Web，不发布小程序或原生客户端。

## 1.0.0-rc.277 - 2026-11-02

- 修复登记人数少于扫码账号数时整桌转台报500；全员并桌迁移全部账号，人数按两桌登记人数合计，保留部分移动、未结业务及容量校验。
- 修复转台和拆并桌回执读取的撤权检查、执行中撤权错误码及永久回执重放标记；异常日志保留脱敏查询编号。
- 新增schema297/298，无桌台、订单及付款事实回写；后台和员工Web发布，微信小程序不在本批范围。

## 1.0.0-rc.276 - 2026-10-31

- 包含rc275员工本单自动放行及负责人整桌调整，补齐财务只读账号在结算待办中读取低消记录的权限。
- 财务只读不获得本单放行、整桌调整或退款权限；原查询权限撤销后立即拒绝读取，差额收费继续关闭。
- 批量读取历史订单的最近收款集合，避免逐单扫描共享付款记录；保留6小时可见窗口、旧欠款、多收款及原8秒性能门槛。
- rc275未部署，保留原标签和检查记录；本批统一使用rc276部署。

## 1.0.0-rc.275 - 2026-10-31

- 授权员工账号协助点单自动放行本单低消拦截，保留员工、订单和未达标金额；整桌低消及应付款不变。
- 负责人可降低或取消整桌低消，必须说明原因；并发版本核对、幂等与不可改写的调整记录完整。
- 两模式共用低消记录和往期待办，物理释放桌位不丢失旧桌次要求；预收款、退款审批及原款路径保持，差额收费继续关闭。

## 1.0.0-rc.274 - 2026-10-31

- 开台可选提交时达标或整桌预收款分次点单，达标按优惠前有效商品累计。
- 接通原付款共享授权、原资金抵扣、分摊退菜退款、减免审核、转桌与闭台财务待办；差额收费关闭。
- 员工网页、顾客网页及微信/支付宝客户端加入对应入口、余额提示和失败恢复。新增迁移284–293，存量桌次最低金额默认0。

## 1.0.0-rc.273 - 2026-10-25

- 提速员工工作台、收银工作台及历史订单查询，批量核算历史欠款、退款待办及多日营业汇总。
- 保留不同账号的权限范围、跨日未结和多收款提示、收退款权威核算及原8秒页面超时；加入历史数据增长和并发回归。
- 无数据库迁移、账号或门店配置变更，无小程序包变更。

## 1.0.0-rc.272 - 2026-10-25

- 修复经营报表历史待收款核算缓慢、接近页面8秒超时导致偶发查询失败的问题。
- 批量排除已证明无欠款的订单，潜在欠款继续使用原权威核算；保持营业日、退款、补收及跨期欠款口径。
- 无数据库迁移、权限或门店配置改动，无小程序包变更。

## 1.0.0-rc.271 - 2026-10-24

- 新增会员查询报表：合并去重、营业日入会筛选、手机号、累计实收退款与消费次数、消费明细、兴趣卡/联名卡类别和状态。
- 独立只读权限，仅按用户授权给陈方宇账号配置；未采集的性别显示未填写，不授予其他员工、收退款或会员修改权限。
- 无数据库迁移，无小程序包变更；保留现有支付、会员、卡项目和商品规则。

## 1.0.0-rc.270 - 2026-10-24

- 商品编辑可选剩余可售份数，普通及兴趣卡菜品共用原订单/库存流程；留空沿用原方式，0售罄，手动补充，无每日重置。
- 预留/消费/取消幂等及并发防超卖，保存防止旧页面覆盖；不改变原料成本、已成交退款或活动报名规则。
- schema283全部旧商品默认不启用数量限制，顾客沿用原售罄提示；支付宝不发布。

## 1.0.0-rc.269 - 2026-10-24

- 修正已持有兴趣卡的顾客能看见专属菜品、却无法加载上传图片的问题；原图与缩略图复用现有持卡可见规则。
- 保留菜品与购买权限、定时可见、旧卡社交门槛及普通卡停止新申请后的已持卡权益；未关联/不可用卡不使隐藏图片公开。
- 仅服务端图片读取，无数据库迁移或经营配置改写，无微信小程序源码改动，支付宝不发布。

## 1.0.0-rc.268 - 2026-10-23

- 员工网页明确区分普通兴趣卡和旧版卡，旧版接入页提供普通兴趣卡创建与审核入口。
- 说明草稿不会展示、开放申请所需权限和旧版企微账号缺失原因；保留原保存、审批与加入条件。
- 增加分人建卡开放、顾客申请及审批的隔离回归，核对旧卡内容不变。不增加数据库迁移，不发布支付宝。

## 1.0.0-rc.267 - 2026-10-23

- 合入活动与兴趣卡 v3：按份报名加购、连续扫码、发牌、分岗制作打印与异常恢复，保留原退款审批及旧卡旧券承诺。
- 增加经营仪表盘与活动财务来源、购买时成本证据、完整待办计数、原权限经营汇总打印及弱网原请求恢复。
- 改善员工入口、历史查询和双端兴趣卡/定时菜品状态说明；迁移275～282。
- 发布、平台审核和真实设备验收分别记录在本版交付台账，不以本地检查代替上线结果。

## 1.0.0-rc.266 - 2026-10-22

- 手机号认领/开通会员时，服务端校验本次小程序微信会话（x-mbox-wechat-identity，来自现有 code2session，不调用 cgi-bin/token），把该微信身份绑定到会员顾客，订阅消息授权与模板从此落在会员上。
- 绑定规则：未绑定直接绑定；已绑本会员幂等；绑在无会员访客或只有 MBX- 历史脏号的顾客上则移到当前 6 位会员；绑在另一位 6 位会员上不抢，只记 conflict。结果写入审计 afterData.wechatIdentityBinding。
- 小程序：入会/认领请求即使在登出后也会重新走 wx.login 取微信会话令牌；取不到不阻断入会。小程序需要重新上传。
- 无数据库迁移。

### 微信开发版 1.0.0-rc.266-ui.2 - 2026-10-22

- 完成25页代码/行为复核，修复预约提醒保存失败误报成功、预约/活动离页后续提交、旧会员/旧桌回执、点歌重复请求、联系方式重复操作和延迟导航；保留原单/原请求恢复与独立授权。
- 原浏览器42项条件跳过全部取得专用环境通过证据，补齐17项漏接CI并增加逐项覆盖门禁；原生发布测试扩充为727项通过。见[逐项审计报告](docs/miniprogram-full-audit-20261022.md)。
- 已通过微信官方工具编译上传开发版，未提审/正式发布；后台仍为rc266，本批无后端部署或数据库迁移。

## 1.0.0-rc.265 - 2026-10-22

- 微信订阅授权回写：积分、会员服务、演出变更三个授权接口的审计事件补上 afterData。此前命令执行器拒绝只带 metadata 的审计事件，接口一律返回 500 并回滚，授权表从未写入。
- 小程序订阅弹窗结果须等回写完成后再跳转（去掉 1.5 秒超时），优惠券入口每次刷新提示决策。
- 把生产热修固化到源码：优惠券、会员卡、结账三个场景把「会员积分过期提醒」排在首位，保证进入三模板上限。
- 依赖：vitest 升到 4.1.12，修复 @vitest/mocker 审计告警（GHSA-qxg6-89mg-rqv8、GHSA-xp26-3454-mjgp）。
- 无数据库迁移。

## 1.0.0-rc.264 - 2026-10-21

- 经营数据页营业概览的日期输入和前一天、后一天按钮，手机触控的宽和高至少 44px。换日和金额计算不变。
- 对齐发布元数据，使已合并的财务仪表盘（PR #383，合并提交 edd6d059）可以按标签 v1.0.0-rc.264 发布。营业概览可改日期并显示总金额，费用分类增加人工费用。
- 无新增数据库迁移。已有标签不在本提交中移动或删除，合并后由发布人改指。

## 1.0.0-rc.263 - 2026-10-21

- 正式 CI 的 normalized_browser 时限从 20 分钟提高到 30 分钟。rc.262 标签检查在用例仍在通过时被 20 分钟上限取消。
- 发布工作流等待标签 CI 从 45 分钟提高到 55 分钟，作业总时限从 55 分钟提高到 65 分钟，覆盖随后的镜像构建和校验。
- 无数据库迁移，无业务行为变化。合并后由发布人在合并提交上打标签 v1.0.0-rc.263。

## 1.0.0-rc.262 - 2026-10-21

- 微信积分订阅通知按「会员卡积分变动提醒」「会员积分过期提醒」两个一次性模板填满全部字段，会员配置中心可配置字段映射并沿用草稿、审批、发布流程。
- 依赖升级 vite 8.1.6 修复依赖审计；新增 schema 273。

## 1.0.0-rc.261 - 2026-10-21

- 财务费用使用单金额录入和可追溯更正，支持同周期规则修改，补齐财务费用权限并保护工资、采购来源。
- 顾客重复商品数量确认，会员和积分界面修正，保留购物车及支付恢复状态。
- 公众号积分逐笔通知及顾客接收选择，默认关闭，模板资格和真实送达需另验。
- 整合本机未发布改动，修复旧库通知兼容及跨平台检查遗漏；新增 schema 271–272。

## 1.0.0-rc.260 - 2026-10-19

- 全积分订单按权威结清事实显示结账单，现金实收保持0；未结清零元单仍为预结账单。
- 整桌账单、归档单及退款票据补齐原抵扣积分和累计返还，过期批次明确不恢复可用余额。
- 顾客账单区分已返还积分、恢复可用积分和已过期数量；原票据快照不变。

## 1.0.0-rc.259 - 2026-10-18

- 包含rc258主服务员、交接与全员服务历史；rc258未部署，标签保留。
- 服务记录弹窗由员工会话层承载，工作台初始加载完成后不再关闭已打开的记录。
- 增加受控慢加载的真实认证浏览器回归，保留搜索与选中桌次，换人或退出仍隔离。

## 1.0.0-rc.258 - 2026-10-18

- 开台必须明确本次主服务员；开台操作人单独记录，旧入口仅兼容唯一有效主责任安排。
- 所有本店活跃员工可查看当前服务人员、不可变交接历史及系统实际服务记录，交接仍按既有权限校验。
- schema270保留历史未知负责人，覆盖转桌、拆桌、翻台、并发交接和原请求恢复。
- 员工端全量浏览器开台流程显式选择主服务员，并将全员服务记录专项加入正式CI。

## 1.0.0-rc.257 - 2026-10-16

- 发布首店积分服务端规则、独立人工积分审核、员工入口与收银未知回执恢复保护。
- 修复商用预检的门店范围、纯自选套餐、有效配方与正库存成本漏检。
- schema 265 升级至 269；不创建积分政策、不补发历史积分、不授审批额度。
- 保留现有商品目录、门店配置及待确认经营规则；微信小程序上传与平台发布独立处理。

## 1.0.0-rc.256 - 2026-10-13

- 新增固定门店匿名只读菜单快照接口，支持宣传网站七语共用标准售价、上下架与供应状态；后台验证后显式启用。
- 预约提醒手机布局更紧凑；操作结果增加明确可访问名称，避免与预约通知混淆。

- 补齐网站预约到员工网页接单：跨页待确认提醒、当前及跨日直达、未来已确认预约保留。
- 联系方式按独立权限与对象范围解密，逐次审计且不持久化明文；门店v28限定门迎及管理岗位授权。
- 网页确认/到店/完成/取消复用事务内对象范围检查；取消要求原因并保留原定金例外规则。
- schema265不变；提醒限定员工网页打开时，不包含App离线推送或小程序发布。

## 1.0.0-rc.255 - 2026-10-11

- 承接rc254的7项系统审计修复及日志采集修复，修正激活/回滚仍要求16个文件而发布包实际17个文件的遗漏。
- 使用真正的激活和回滚校验函数验证生成发布清单；覆盖完整包、缺件、多件与适配器字节篡改。
- 包含固定数据库时钟的登录限流回归；生产限流规则不变，schema265不变。
- rc254部署在激活前校验退出，生产仍为rc253；rc254标签和失败证据保留，由本版本重新通过发布门禁。

## 1.0.0-rc.254 - 2026-10-11

- 修复员工未知操作在认证失败后遗失原请求、顾客网页购物车乱序和支付终态按钮。
- 修复10个经营/预约接口的身份错误映射；后台外送采用版本化回执，未配置通道保留待处理。
- 修复TypeScript依赖闭包和发布产物旧代码残留；修复SLS数字字段序列化并限定采集执行时间。
- 主分支启用强制CI保护；数据库schema265不变，小程序包不在本次后台发布范围。

## 1.0.0-rc.253 - 2026-10-11

- 修复点单确认后购物车变化被直接提交、旧轮询覆盖新购物车、冲突回读失败仍提示成功的问题。
- 修复离页返回与换桌后的提交/套餐/推荐/账单支付锁，空购物车仍可恢复原未知提交。
- 限定旧订单清理及原生支付回调的订单、付款、幂等键和桌次归属，防止改写新订单恢复记录；双端同步状态修复，支付宝线上支付仍保持关闭。
- 新增86项时序回归，小程序合计477项通过；无后端运行逻辑或数据库迁移变更。微信上传、审核发布及真机验收分别记录。

## 1.0.0-rc.252 - 2026-10-10

- 修复微信购物车提交版本冲突后刷新被提交锁跳过、旧商品与旧版本继续残留的问题。
- 冲突后重新读取服务器购物车；读取失败时停止继续结账并显示重试，换桌后旧响应不覆盖新桌，恢复同桌购物车轮询。
- 保留未知提交结果的原幂等键、原订单和付款恢复；后台数据库仍schema265。后台部署与微信开发版上传分别记录，真机及现场故障归因另验。

## 1.0.0-rc.251 - 2026-10-07

- 增加默认关闭的Android个推注册、发送与恢复合同，迁移265扩展平台绑定并保留原员工/会话和撤销保护。
- 安卓暂停新建预约时仍可处理已有预约，保留原未决请求；准备0.4.0-rc.7/build12，原签名及禁止演练配置不变。
- 修补依赖安全告警并将Android CI覆盖默认无SDK和实际SDK两种构建。
- 本次后台部署保持个推关闭；安卓正式候选不含未配置SDK，覆盖升级与正式分发分别验收。

## 1.0.0-rc.250 - 2026-10-06

- 承接未激活的rc249/schema264修复，修正员工心跳与岗位加载依赖，保留真实权限变化和失效处理。
- 保留rc249首次浏览器失败，补充盘点状态与启动性能诊断，原性能阈值不变。
- 旧原生预约与公共预约统一共享名额检查及policy→table锁序，保留过期占位清理和原成功回执恢复。
- 按用户最新指令递延Android版本，保留线上build9；新接待创建默认关闭，旧客户端原合同与既有新协议恢复分别保留。build10/11未公开分发，原包与证据保留。

## 1.0.0-rc.249 - 2026-10-05

- 承接尚未部署的rc248：接待、联系方式、销售合同、补收因果顺序和单笔付款锁序修复，schema264保持不变。
- 修复隔离数据库验收清理过程中连接关闭的竞态，防止3157项业务断言已通过而遗留未处理数据库异常；保留rc248失败证据，不重写原标签。
- 加深共享移动导航非激活标签，修复半透明底栏叠在深色内容上时文字对比不足；保留布局、字号放大与原权限门禁。
- 冻结Android build10输入与正式APK不变；推送后续通用实现另在独立分支推进，SDK和真实送达仍未完成。

## 1.0.0-rc.248 - 2026-10-05

- 员工预约改为登记名额、到店核对实际桌组；新协议保留原键恢复、完整组关联和旧成功回执，旧客户端新建提示更新。
- 修复Web销售公开DTO解析、退款负净值和双权限入口；联系方式治理长度统一500字。
- 追加财务因果序号和退款授权快照，修复系统时间回拨下合法补收漏恢复商品归属；保留历史记录与原金额，不伪造旧顺序。
- 单笔付款回调与查单统一桌次→订单锁顺序，避免与关桌/退款反向等待导致事务回滚。
- Android新版集成小数数量、积分净差额、新接待及迟到响应保护；签名APK分发、实体设备和厂商推送证据独立。用户已明确停止后续iOS开发，已有成果保留。

## 1.0.0-rc.247 - 2026-10-05

- 修复员工销售显式空授权名单被视为全店范围的问题，实时排除范围不再扩大读取权限。
- 纳入schema261原生推送安装绑定、撤销及投递台账，APNs配置默认关闭；记录渠道接收与终端送达的不同证据。
- 包含rc246后的正式主线修复；原生安装包、小程序上传、真实渠道与门店验收分别取证。

## rc.246 后续交付核对 - 2026-10-05

- 恢复已上传rc.245-ui.4分支未进入主线的微信4:3无框海报，保留本轮预约、付款及重复加单恢复逻辑；最终双小程序候选已按后续合并SHA91f重建并核验，平台状态单独记录。
- 短期OSS转存包改为按发布manifest复制脚本，修正新增Android发布器遗漏；既有rc.246后端标签及实际部署证据包不改写。
- 补记rc.246/schema260标准部署、Android build8 stable分发及HTTPS回读；历史资金成本、实体手机和现场验收仍按原事实核对。

## 1.0.0-rc.246 - 2026-10-05

- 修复旧退库均价恢复及商品/套餐成本投影，保留原消耗成本与未知成本状态，竞争时沿原事务重试。
- 退款、活动现场收款及顾客合并付款支持原请求恢复，兼容升级前回执，继续校验身份、门店和载荷。
- 微信、支付宝及网页预约持久化原意图并恢复原预约；公共预约和候位回执绑定本人。
- 修复小程序重复加单错误信息、打印手机控件重叠与继承份数、待办成功核对时间及活动收银样式。
- 增加打印继承与成本审计来源迁移及受控回滚检查；更新实际规范化入口说明。
- 集成安卓build8登录、售后、刷新、库存建档与整单收货修复，新增受控HTTPS下载和原子更新源；小程序平台和门店真机资金打印验收不由后台发布替代。

## 1.0.0-rc.245 - 2026-10-03

- 网页点单在发送前持久化原始载荷和幂等键；响应丢失后可刷新或重新打开，独立恢复原订单，未决时阻止新点单。
- 网页商品备注按共享购物车稳定份数标识提交，版本或份数变化必须重新核对。
- 重复点单检测按同商品总数量计算，备注或优惠导致的拆行不能绕过确认。
- 微信和支付宝小程序支持明确确认重复加单，校验原桌次及购物车版本；不确定结果继续复用原键恢复。
- 补充恢复、取消/改桌/改车、真实数据库及浏览器回归；生产与平台端发布、资金/设备验收分别记录。

## 1.0.0-rc.244 - 2026-10-03

- 集成原生员工工作流与配套接口，并保留 #319 收银查询及制作读回优化。
- 修复主管取消查询扩展导致吧台混入后厨任务；异常管理权限仍遵守配置的工作站范围。
- 修复无效区域配置造成原请求锁定、权限移交提交后误报403、原生门店口令整分钟时间和同键换PIN/口令误报成功。
- 撤权后只允许本人核对精确原发布回执，不开放新的管理写入或管理概览；安卓与网页均提供原请求恢复。
- 增加 schema 252–258：团购核销、现金交班、原生经营权限、未来排班撤销、工资草稿删除约束、历史出品收尾和营销不可变行锁授权。真实资金、外设、采购退回与推送验收继续开放。

## 1.0.0-rc.243 - 2026-09-29

- 支付宝重复授权同一手机号不再因全店唯一授权引用冲突返回 500。每次授权使用独立引用；schema 251 记录不可更新的可重复证明，用于找回或并入已有 6 位会员。
- 一次性微信授权码仍拒绝跨顾客重放。核验来源保持 wechat_phone_authorization。未上传小程序。回滚应用版本可回到 rc.242。

## 1.0.0-rc.242 - 2026-09-27

- 原生历史欠款补收提供专用接口，确认原欠款金额及授权，变化时明确拒绝未入账请求；保留旧网页请求与成功回执重放。
- 清理48项服务端存量类型错误，补齐旧退款查询渠道参数并隔离审计脚本的页面依赖。
- 保留rc.241收银复核查询性能及手机卡片布局修复；数据库schema仍为250。

## 1.0.0-rc.241 - 2026-09-26

- 收银复核只读订单查询按已选付款事实逐笔索引读取历史付款，避免数据库在历史关桌核对时反复扫描付款表。
- 修复手机收银页原订单权益与归属恢复卡片被压成窄列；保留待收、退款、已关桌补收及权限判断。schema保持250。

## 1.0.0-rc.240 - 2026-09-26

- 员工扫描会员码查询活动报名与可用券，选择仅到店签到或进入原活动签到。
- 新增独立到店记录、营业日去重与撤回；可配置签到次数和赠品，每累计一轮独立申请，管理人员单独或按日批量审批后发券。
- 审批与赠券同事务，预算不足整批回滚；保留原签到、已发权益和核销记录，防止重复领奖。schema249–250仅新增签到/奖励表及保护函数，不自动启用活动或发券。

## 1.0.0-rc.239 - 2026-09-26

- 微信及支付宝清空购物车确认固定原桌次和版本，确认期间换桌或购物车更新不再误清新状态。
- 取餐受限账号的旧出品异常提供明确经理交接入口，有权限账号可到达原任务；保持原回执恢复与最小权限。
- 补充两端22项确认竞态回归及真实登录浏览器交接验证；schema保持248。

## 1.0.0-rc.238 - 2026-09-26

- 订单中心、收银退款与桌台相关搜索优先匹配完整桌号，避免订单/付款编号片段或相邻编号混入。
- 现场、责任桌、后厨吧台、制作取送和会员权益复用一致的桌号匹配，补齐历史和经营分析旧编号兼容。
- 保留真实桌台身份、责任权限、取餐快照和撤回规则；schema保持248，无业务数据迁移。

## 1.0.0-rc.237 - 2026-09-25

- 按确认名单配置68桌，新增普通桌4人、VIP6人；保留未结束旧桌次。
- 桌号改名保留原ID及二维码，旧网页二维码仅兼容明确的28组旧新编号；不同桌仍拒绝。
- 配置同步检测新旧编号冲突并整笔回滚，避免重复建桌；schema保持248。

## 1.0.0-rc.236 - 2026-09-25

- 修复发布轮换门店口令后，已签发且仍有效的员工会话可登录却无法制作/取餐的问题；统一六小时会话规则。
- 保留员工、会话、设备、在线状态和岗位权限检查；新登录仍验证当前门店口令。
- schema248同步取餐凭据触发器与API校验，仅更新函数定义，不改订单、库存或历史授权记录。

## 1.0.0-rc.235 - 2026-09-24

- 旧出品页遇到制作屏批次时返回明确恢复提示，保留原数量、库存和幂等保护。
- 后厨/酒水刷新检查页面版本，有更新时保存当前份数并重载；失败保留队列，未决操作先恢复。
- 竖屏首次读取只有在制批次时显示制作中，后续轮询不改变员工选择；schema保持247。

## 1.0.0-rc.234 - 2026-09-24

- 修复后厨/酒水默认入口、旧页完成新制作批次与最小权限取餐登录循环；不扩大岗位权限。
- 三屏压缩重复顶栏，后厨横屏双栏、竖屏工序切换；保留备注、份数和原操作恢复。
- 适配键盘可见视口，后台/离线先锁定，恢复后权威重读。补充独立三屏CI回归；schema保持247，无新增数据迁移。

## 1.0.0-rc.233 - 2026-09-24

- 入会释放手机号补上 `processing_status` 与 `revocation_reason_code` 的列级 UPDATE，schema 247 固化给 `mbox_runtime`；不恢复整表 UPDATE，也不收回已有的 `revoked_at`。
- 员工隐私草稿接受裁剪前或裁剪后的摘要，入库保存裁剪后正文及其摘要。不写入隐私发布行。
- 不关闭 SYS-201 与 SYS-378。本候选不等于已部署；微信小程序不在服务端包内，上传不作为本标签条件。

## 1.0.0-rc.232 - 2026-09-24

- 门店没有当前隐私发布、也没有撤回记录时，公开接口回退到已送审正文；schema 246 用内建 SHA256 校验隐私内容，不再依赖未限定 schema 的 pgcrypto digest()。
- 微信入会、找回和更换手机号声明 `phoneAuthorizationProvider=wechat`；资料页引导失败时仍读取已发布会员条款，避免误报协议未发布。
- 支付宝隐私读取改为与微信相同的匿名请求。不关闭 SYS-201，不代员工发布，本候选不等于已部署。

## 1.0.0-rc.231 - 2026-09-24

- 在线员工权限使用数据库微秒时间，修复刚撤销交接权限仍短暂有效；历史时间查询保持原语义。
- 历史商品记录和导出明确区分“有出品记录、送达未登记、桌次跨日结束”；原收付款、库存和履约事实不变。
- 三屏入口提示尚未配置实际取餐设备，功能开关不再被当成设备设置完成的证据；schema仍245，无数据迁移。

## 1.0.0-rc.230 - 2026-09-24

- 修复会员审批、叠加规则、优惠报价及预约政策的受限账号行锁问题，保留不可变历史和并发顺序。
- 通过限定函数提供通知管理、仅草稿子项替换和赠品商品锁，不授予营业账号直接更新政策/商品映射权限；schema244/245。
- 增补真实受限LOGIN七域配置、越权和并发验收；不修改正确收退款账目。

## 1.0.0-rc.229 - 2026-09-24

- 修复通知授权、预约变更确认、转桌、经营记录更正及活动积分退款的受限运行角色行锁错误，保留并发、身份、审计及不可变事实保护。
- 增补真实受限LOGIN回归；发布前验证公网TLS、远端Bash及镜像默认用户读取公开配置的能力。schema243仅把通知身份校验函数改用等价内建SHA256，限制锁等待，不扩大权限。
- 后续配置审批/优惠及预约数据库专项问题和实物验收缺口单独保留，不能据此声称全部经营路径已验收。

## 1.0.0-rc.228 - 2026-09-23

- 包含微信登录、付款身份查询修复；普通发布只读重验已完成维护计划覆盖的历史撤回记录，避免已结束的历史维护永久阻断后续发布。
- 保留全部日志、撤回凭据和写入边界；哈希、计划、当前镜像、schema、守护进程或回调状态不符时继续拒绝。

## 1.0.0-rc.227 - 2026-09-23

- 延续rc.226微信身份权限修复；付款与通知身份映射使用PostgreSQL内建SHA256，避免依赖pgcrypto所在schema及search_path。
- 受限账号回归固定pg_catalog查找路径，覆盖新老客登录、付款与通知身份解析及越权拒绝；无迁移。

## 1.0.0-rc.226 - 2026-09-23

- 修复微信登录身份保存错误更新受保护主体字段，导致认证503、购物车下单409的问题；保留原身份绑定与数据库权限。
- 新增受限PostgreSQL完整登录、付款身份关联及绑定冲突回归，无数据库迁移，无需更新小程序包。

## 1.0.0-rc.225 - 2026-09-23

- 重复收款请求在锁单后复用相同分摊、金额、渠道和方式的未释放尝试，避免新请求键制造重复支付记录。
- 对明确审核的历史系统尝试追加原订单与收退款关联，停止无效重试并保留真实晚到回调；发布只接受固定逐笔证据，不改原资金基线或正确账目。

## 1.0.0-rc.224 - 2026-09-23

- 修复旧未迁移撤回记录在后续已迁移维护重入时误拒绝schema的缺口；仅接受当前哈希日志中已实际provisioned的绑定目标。
- 财务、吧台、三屏业务及schema242不变；保留原资金、备份与向前恢复条件。

## 1.0.0-rc.223 - 2026-09-23

修复管理员所有的隔离恢复库无法按非超级用户原属主创建可信扩展的问题：仅在同一事务内临时授予并收回恢复库CREATE权限，保留扩展属主及源库ACL。业务与schema242保持rc.222，原标签及失败记录保留；正式升级验收另记。

## 1.0.0-rc.222 - 2026-09-23

恢复财务欠款/补收/奖励处理与吧台制作、三屏取走流程，以及225–242数据库迁移。修复RDS容器客户端临时文件不可见、恢复验证触及源库和未迁移维护撤回接续；保留rc.221兼容修复。最终生产验证另记。

## 1.0.0-rc.221 - 2026-09-23

- 从生产rc.216/schema224整理兼容修复：扫码并发、支付与退款锁顺序、商户绑定、撤权重放及后台任务健康状态。
- 使用原发布程序，不引入数据库迁移或账号切换；rc.217–220的升级内容暂缓，历史记录保留。
- 验证与暂缓范围见docs/release-1.0.0-rc.221.md；尚未部署。

## 1.0.0-rc.220 - 2026-09-21

- 发布传输不再继承发布端UID/GID；重试时将精确维护计划恢复为root:0600，保留正式入口的权限校验。
- 保持rc.219业务代码和schema242；保留首次生产预激活失败及其旧线上未切换的证据。

## 1.0.0-rc.219 - 2026-09-21

- 修复systemd219把SSH临时会话混入持久服务清单导致维护计划误判的问题，持久服务变化仍严格阻断。
- 新增242迁移，将关桌保护definer与新私有财务校验统一至验证过的共同维护owner，保持函数正文和原财务规则，撤公共及runtime直接执行权。
- 增加跨迁移账号升级及实际受限LOGIN完整财务回归；正式产物、原生维护和生产验收仍须分别通过。

## 1.0.0-rc.218 - 2026-09-21

- 修复跨迁移账号升级后，旧门店权限初始化函数无法推进新权限版本的问题。
- 新增241前向迁移，固定触发器查询路径、限定权威表并撤销直接执行权；保持旧登录禁用、原函数归属和001—240校验和不变。
- 增加真实数据库跨账号升级、跨门店及伪造触发来源回归；保留rc.217原生演练失败证据，生产切换仍须完成维护及恢复验收。

## 1.0.0-rc.217 - 2026-09-21

- 整合吧台、后厨、取走三屏与交接恢复，保留原份数、库存及幂等回执。
- 统一退品后消费待收、关桌阻断与日报投影；补齐实际商品退款积分成长的独立财务复核。
- 修复顾客服务原请求恢复、完整桌账、投诉选择与优先队列，以及扫码和收款履约并发。
- 普通重收保留已退服务补偿，持续欠款不随付款许可失效；首次奖励、履约及推荐按实际消费结清处理。
- 历史已关桌欠款通过受限授权补收，原桌次保持关闭；未外送本地付款须单独确认作废，未知渠道结果先核对。
- 普通退款实际补收后追加商品、推荐及会员贡献恢复事实；历史缺口经订单预览和异人复核处理，积分抵欠来源不明的分支保持待核。
- 商品金额采用原下单期累计退款及补收的统一口径；历史本地作废按钮与接口现有权限对齐。
- 修复系统外实收凭证字段被内部清洗误删，保留普通、批量和历史补收的原权限及单次入账保护。
- 候选数据库升级至schema238，运行权限与迁移管理分离；首次切换采用计划维护，失败保持维护并向前修复。
- 保留PrintBridge备注放大与双端小程序变更，平台上传、Windows安装和现场验收独立记录。

## 1.0.0-rc.216 - 2026-09-21

- 包含rc.215员工后台修复和后厨合批功能；生产代码和schema 224保持不变。
- 后厨真实数据库测试的员工会话使用同一个语句时间基准，满足精确6小时会话约束，消除多次读取墙上时钟造成的间歇初始化失败。
- 保留未部署的rc.215标签及失败证据；由新的主线提交和rc.216标签重新执行完整发布检查。

## 1.0.0-rc.215 - 2026-09-21

- 整合员工后台17项修复、60项文案处置及后厨跨订单合批工作台；沿用主线员工操作恢复与工作台体验修复。
- 新增迁移223损耗独立复核与224后厨持久批次；实际份数、库存、原桌次、设备占用和重复回执在事务中核对。
- 修复审查发现的混合旧流程问题：直接备齐仅处理明确选中的待制作份数，保留旧流程已开做份数。
- 修复盘点与损耗复核组件标识冲突造成刷新后重复盘点面板，保留独立审核、过期拒绝和原凭据重试。
- 后厨工作台由独立开关控制；发布证据与门店真机、实物取送和实体票据验收分别记录。

## 1.0.0-rc.214 - 2026-09-20

- 包含 rc.213 的四平台团购核销（大众点评、美团、抖音、快手）及 schema 222 / 门店配置 2026.09.20-v25。
- 删除未使用的 `providerVerifyId` 局部变量，修复标签 CI 中 `tsc` TS6133 导致 quality 与浏览器 webServer 无法启动。
- 本版不部署、不写入真实平台密钥，不把编译修复或模拟核销当作现场验收；SYS-268 保持开放。

## 1.0.0-rc.213 - 2026-09-20

- 收银与退款支持大众点评、美团、抖音、快手团购券查询与核销；先查券再确认消耗，本地保留核销与尝试记录。
- 凭证只从受保护环境变量读取；`MBOX_VOUCHER_MODE` 支持 disabled/test/uat/production，缺一组平台配置则该平台显示未配置，不误核销。
- schema 222 为核销记录增加平台码与平台回执，并新增只追加尝试流水；OWNER/MANAGER/CASHIER 授予 `commercial.voucher.view/redeem`。
- 门店配置更新为 `2026.09.20-v25` 同步权限。本版不部署、不写入真实平台密钥，也不把模拟核销当作生产验收。

## 1.0.0-rc.212 - 2026-09-20

- 营业日自动开日调整为11:00，结束仍为次日06:00；06:00—11:00处理上一日结转但不自动开启当天营业日。
- 员工工作台显示营业时间，预约时间及预约逻辑保持原样。
- 不改资金营业日归属、历史账目、手工提前结束营业日和未结事项保护；无数据库迁移。

## 1.0.0-rc.211 - 2026-09-19

- 后厨刷新失败保留队列、慢请求合并轮询、制作确认后锁定旧份数直到权威读回；原编号恢复按员工隔离。
- 本人制作/送达历史刷新并显示本人实际份数和时间，修复通知跳页、取消旧快照覆盖和配送合单提前解锁。
- 微信会员二维码支持点击放大、关闭按钮与遮罩关闭；支付宝不改。修正微信布局测试的既有页面数断言，保留25页逐页校验。
- 无数据库迁移，schema保持221；现场弱网、高峰及旧版无归属待确认操作仍需实际核验。

## 1.0.0-rc.210 - 2026-09-19

- 修复通用支付回收幂等键超长、失败健康状态漏报及渠道异常诊断丢失，保持渠道核验和单次账本约束。
- 接通服务号验签事件持久化，订阅成功只登记授权，不再发送示例消耗额度；修正 bizsend 受理及验证码有效期。
- 失效通知会话返回认证错误；员工图库按用途分页、缩略图和权限校验后的私有缓存；修复推荐只读锁及关闭状态重复请求。
- schema 221 新增只追加订阅上报记录及图库分页索引；发布前置浏览器预检，恢复完整中文验收清单并增加防截断门禁。

## 1.0.0-rc.209 - 2026-09-19

- 结账票按已确认收款事实区分预结账与结账，增加完整应付合计及实收、退款、待收分列。
- 统一结账/支付票据商场抬头和说明，提供已确认r4样式的PrintBridge 1.0.10可复现升级包。
- 保留原快照补打、退款及合付分摊语义；G1/G2为已生效临时桌位，无新增数据库迁移。

## 1.0.0-rc.208 - 2026-09-17

- 修复员工端服务号账号保存后无法展开编辑表单。
- 群发改为可选服务号、分日期/时间，并增加「保存并安排发送」。

## 1.0.0-rc.207 - 2026-09-17

- 将旧热修复替换记录的操作决定字段与认证凭据字段分离，保留完整发布证据的凭据扫描，补充真实扫描回归。
- 包含rc.206全部我的存酒功能；rc.206未部署，以rc.207继续交付。

## 1.0.0-rc.206 - 2026-09-17

- 微信个人页新增我的存酒：本人完整单据、历史取存、完整手机号和照片预览，沿用品牌绿。
- 发布支持精确绑定旧容器和两份镜像身份的获授权热修复替换，保留原清单与旧容器回滚。

## 1.0.0-rc.205 - 2026-09-16

- 新增可配置会员编号、会员存取酒及服务号验证码、余量/照片水印/联系电话、报表筛选与导出。
- 新增服务号/企微资格与会员卡菜单价格、活动赠品不叠加规则、可配置推荐弹窗。
- 修正菜单详情关闭和套餐长内容图片布局；推荐海报展示商品图片价格并支持最多8张左右滑动。
- IP风控增加可信客户端IP和明确拒绝分类；历史事故根因及真实平台、真机和实物验收继续开放。

## 1.0.0-rc.204 - 2026-09-16

- 按星驿正式协议识别共用回调地址的手续费通知，验签后独立持久化并幂等确认，不改变收退款状态。
- 共用入口分流支付、退款成功/失败与退款处理中通知；字段/类型错误与签名、商户错误分别记录。
- schema 204 新增按租户门店隔离的只追加手续费回执表，保存必要金额和证据摘要，不保存原始签名或顾客信息。

## 1.0.0-rc.203 - 2026-09-15

- 新增统一退款复核岗位权限/单次额度配置及人员缺项提示，无效授权整批回滚，保留禁止自审和金额上限。
- 集成结账单名称、陆家嘴中心抬头、手动整桌票新编号及连续补打追溯；rc.201/202未部署。
- 不自动赋予员工权限、调整真实额度或处理退款；schema203不变。

## 1.0.0-rc.202 - 2026-09-15

- 整桌手动结账单采用年月日-时分秒-六位数字编号；新请求新号，同票重试、分页及补打保持原号，尾部保留原始桌次追溯码。
- 通过现有打印桥的单号字段兼容1.0.9，无需更新门店程序；包含rc.201名称和商场抬头，rc.201未部署。

## 1.0.0-rc.201 - 2026-09-15

- 整桌消费账单改名为结账单，加入陆家嘴中心 L+MALL，打印入口同步名称。
- 新票保留真实收款、退款和原订单金额；旧票补打及其他票种保留原快照语义。
- 兼容门店现有打印桥的标题/副标题字段，无需替换 Windows 打印和切纸程序；schema203不变。

## 1.0.0-rc.200 - 2026-09-14

- 盘点复核支持当前页勾选、批量通过和统一原因批量退回，逐单展示成功与未完成结果。
- 自审、过期盘点和后台权限/库存变动保护继续有效；网络未确认重试沿用原单幂等请求。
- 原单审核成功后汇总刷新失败单独提示，避免将已完成审核显示成业务失败；schema203不变。

## 1.0.0-rc.199 - 2026-09-14

- 补齐商品售后受控审批拒绝日志的门店作用域、命令与处理阶段，验证日志字段且不输出敏感载荷。
- 收银静默刷新失败保留原列表并明确标记更新延迟，避免将旧状态误作新结果。
- 包含rc.198全部售后修复及schema203；rc.198未部署，本版作为正式发布候选。

## 1.0.0-rc.198 - 2026-09-14

- 商品售后退款从收银进入原售后单，旧普通审批接口返回受控冲突；保留独立审核、额度和原资金幂等保护。
- 商品处理弹窗固定关闭栏、独立正文滚动，适应可见视口，关闭和重开保留原操作恢复；换品子层可独立退出。
- 新库存预留、销售扣减和重做记录保存不可变包装证据；退库预检与执行使用同一依据，规格冲突明确转库存核对，整瓶配置保存校验。
- 待办分列资金、实物、岗位通知，显示通知时间。历史 ¥78 退款不重复操作，实际包装核对和 iPhone 微信实机验收保留。
- 包含最新主线结账单稳定识别号；Windows 打印桥候选安装与实物票验证另行执行。新增规范化迁移203。

## 1.0.0-rc.197 - 2026-09-14

- 员工制作队列在在线资格过期时先续期并重新核验，保留真实失效登录和操作权限保护。
- 退回盘点可逐项重新实测并提交新单，清空旧数量，保留禁止自审、库存变化保护和历史记录。
- 补充手机恢复、退回重盘及窄屏布局验证；仅更新员工网页，无新增数据库迁移。

## 1.0.0-rc.196 - 2026-09-14

- 员工“我的已制作”历史按订单和商品纵向展示，修复手机多商品与长单号横向溢出，保留商品处理入口。
- 库存页增加盘点复核、通过、退回和已处理查询；有审批权限的同事查看门店待办，提交人查看本人结果。
- 沿用禁止自审、门店隔离、失效盘点保护和可恢复请求；盘点后库存变动提示重新清点，不更改既有审批授权。

## 1.0.0-rc.195 - 2026-09-14

- 新增微信服务号安全模式回调校验路由，验证签名、时间窗、AES-CBC/PKCS#7密文和服务号AppID。
- 新增三项可选服务号回调配置及部署保留名单；未配置时现有业务行为不变。
- 入站事件持久消费者尚未接通时POST明确失败关闭，不伪装已接收；本版仅用于打通微信后台URL验证。

## 1.0.0-rc.194 - 2026-09-14

- 微信加菜不再等待慢桌账，提交前仍核验付款锁；协议匿名读取、重试及独立饮食信息授权。
- 修复非法JSON错误分类、真实政策日期读取和数据库营业日测试。
- 员工登录增加设备之外的账号、来源、门店保护；成功仅释放本次计数，消除嵌套限流事务的连接池等待。
- 修复扩展营业回归夹具金额/页面前置条件、售后触控高度，Vitest升级4.1.11。
- schema202与数量售后开关保持；微信上传和正式平台/真机验收分别记录，支付宝不发布。

## 1.0.0-rc.193 - 2026-09-14

- 修复发布环境配置规范化时遗漏数量售后开关：显式开启/关闭均原样保留，缺省仍关闭，错误值仍交由运行配置校验拒绝。
- 增加两种环境下四种开关状态、连续规范化的回归；业务代码、数据库schema202、门店v24及小程序内容沿用rc192。

## 1.0.0-rc.192 - 2026-09-14

- 合并桌台扫码归属、员工单品售后/一次审核、数量履约与实物退库、原价明确套餐拆退、日期扎账及打印表达修复，schema198—202、门店配置v24。
- 菜单和有效点单优先，非必要模块独立加载，两端首屏图片与兼容缩略图优化；保留金额、库存、支付和旧桌响应校验。
- 增加数量售后显式生产开关，默认关闭，关闭后仍可恢复已有操作；积分用途及券扩展暂缓，打印桥不自动升级，协议V2仍为送审稿。

## 1.0.0-rc.191 - 2026-09-12

- Stop fully refunded, unstarted order items and return their evidenced reserved or consumed inventory exactly once. Preserve started production and partial-amount refund boundaries.
- Show full and partial refunds with refunded and net collected amounts on staff tables, retaining refunded item history and prioritizing real outstanding orders.
- Align physical-return locks with production and check actual preparation history instead of treating acceptance as material consumption.

## 1.0.0-rc.190 - 2026-09-12

- Preserve cashier finance-case management through release provisioning by updating the versioned store defaults.
- Route selective logs over the verified private relay, support production systemd 219, and prevent hexadecimal digests from being mistaken for personal data.
- Preserve fractional source timestamps when indexing cloud logs.

## 1.0.0-rc.189 - 2026-09-12

- Converge legacy payment ingress onto the current verified application and retire the incompatible shared-database worker after route verification; preserve legacy logs and rollback configuration.

- Retain structured payment failures, safe diagnostic locations and original Docker timestamps in selective SLS logging; support restricted relay transport for the production host.
- Prioritize verified-but-unapplied receipts in finance review, display explicit reasons and refresh without creating repeated tasks.
- Add missing finance case management permission for existing finance-view cashier/management roles; retain collection and refund authority unchanged.

## 1.0.0-rc.188 - 2026-09-12

- Recover unapplied, verified payment success locally without depending on another channel query; keep the original receipt business date and one observation recovery key.
- Distinguish provider failures from local application failures, retry local recovery in one minute, and record safe diagnostic codes for callback and worker failures.
- Keep default online/manual payment IDs stable across the same retry while remaining alphanumeric and within Postar limits.
- Include mainline cashier visibility, Postar payment number and recent-query retry fixes in the immutable release. Historical first-failure exceptions remain unproven because the old handlers discarded them.

## 1.0.0-rc.187 - 2026-09-11

- Unknown payment attempts no longer reserve collection eligibility; preserve retry idempotency, actual funds, refund authorization, backoff reconciliation, and independent financial ownership.
- Add same-session aggregate payments with immutable order allocations, partial collection, original-order refunds and financial attribution; retain one provider payment and ledger entry.
- Guest rescan changes only their own active table; preserve original orders and private cross-table history. Add role-scoped preparation/delivery history and clearer item amounts.
- Add concrete catalog, capacity, reservation, stock, payment and printing reasons; authenticated image preview, mobile search fixes, monthly schedule drafts and atomic publication.
- Add daily and whole-table manual print snapshots, itemized payment receipts, and Windows bridge 1.0.3 large-font rendering. Physical installation and paper acceptance remain separate evidence.
- Migrations 190–196 retain closed-table protection and restrict historical display repair to five exact cancelled orders. Exclude the already handled CNY20 refund.

## 1.0.0-rc.186 - 2026-09-11

- Distinguish actual SLA escalation from rate-limited urgent reminders.
- Expire stale recollection authorizations with audit evidence and recheck expiry at consumption.
- Add schema189 to allow evidence-bound terminal correction of fully refunded, manager-cancelled historical items; preserve financial and inventory history.
- Include an explicit four-item repair preview/apply script and a separate Windows bridge upgrade package source.

## 1.0.0-rc.185 - 2026-09-11

- Consolidate order-center permissions/history, manual order bills, scanner compatibility, product taste profiles and gift presentation.
- Add same-session/workstation delivery batches with partial quantities, asynchronous printing and concurrency protection.
- Add authorized partial physical stock returns after confirmed refunds, original-cost movements and duplicate protection; never refund again or restore consumed recipes automatically.
- Include migrations 187–188 and preserve physical/native acceptance gaps. Backend deployment does not update Mini Programs or Windows bridge installations.

## 1.0.0-rc.184 - 2026-09-10

- Consolidate member identity, consent, coupon and optional checkout-upgrade work with operational recovery and linked Mini Program layout fixes.
- Add asynchronous bar/kitchen ticket policies, unpaid pre-bills, offline refund recording, activity admission controls, operating history and scoped staff draft recovery.
- Preserve financial tracking independently of table operations; prohibit manual early business-day ending and retain scheduled rollover.
- Include normalized migrations 163–186. External marketing adapters, real payments/refunds, physical printing and native-device acceptance remain explicitly open; this release does not claim all requested development or commercial acceptance is complete.
- WeChat candidate upload and experience selection remain separate from backend release. No Alipay upload or Android application release.

## 1.0.0-rc.183 - 2026-09-08

- Repair application rollback manifest compatibility: accept legacy numeric identity flags and canonical booleans, reject unknown values, and emit booleans for new activations.
- Add executable regression coverage using the real rollback script with a numeric manifest, plus valid/invalid representation cases.
- No application, Mini Program, financial data or database schema changes relative to rc.182. Preserve its business remediation and separate pending WeChat upload confirmation.

## 1.0.0-rc.182 - 2026-09-08

- Bind staff payment responses and QR codes to their original order; expose local release for new unresolved attempts without waiting on channel queries.
- Preserve recoverable command identities for assisted orders, operating expenses, performance forms and guest service/benefit requests.
- Support versioned multi-employee payroll drafts, read-only finance access, dated expense search and pagination.
- Separate Mini Program write ownership from page reads, preserve multi-choice preferences, guard reservation and performer races, and gate membership invitations on valid terms and activities.
- Repair shared-cart bundle editing and compact native buttons, service grids, option sheets, benefit cards and empty recommendation states across WeChat and Alipay.
- Retain schema 162 and financial history. WeChat upload and experience selection are independent release gates; no Alipay upload or standalone Android app.

## 1.0.0-rc.181 - 2026-09-08

- Recover verified refund terminal observations using their original integration authority after interrupted execution; preserve immutable financial history.
- Exclude released payment attempts and completed historical activity refunds from routine cashier work while retaining explicit history search.
- Validate refund query amounts, interpret StarPay 121338 as nonterminal, and stop automatic queries beyond the provider query window.
- No Mini Program source changes or database migrations.

## 1.0.0-rc.180 - 2026-09-08

- Allows an authorized manager exception command to terminally cancel one
  exact legacy KDS task after its table session has already closed, while
  retaining the closed-table write lock for every ordinary or advancing task
  transition.
- Preserves the task event, exception evidence, staff actor, reason, audit and
  outbox trail instead of deleting or directly rewriting historical data.
- Adds a real PostgreSQL regression that proves ordinary closed-table writes
  still fail and the narrowly bound manager cancellation succeeds.

## 1.0.0-rc.179 - 2026-09-08

- Persists payment and refund provider-query schedules, leases and outcomes so
  process restarts or concurrent workers cannot reset financial backoff.
- Moves operationally released payments through 5-minute, 15-minute, hourly
  and daily follow-up without blocking tables or alternative collection, then
  requires finance review after a conservative seven-day observation window.
- Stops appending immutable provider observations for unchanged pending or
  processing results while retaining verified terminal facts and callbacks.
- Classifies StarPay JSAPI IP-risk rejection separately, stores only a masked
  network diagnostic and gives guests and staff explicit alternate-payment
  guidance; every retry remains a distinct payment attempt and merchant ID.
- Adds financial monitoring signals for long processing, excessive queries,
  missing reconciliation, overcollection, IP rejection and late-capture refund
  follow-up without making metrics or provider latency part of readiness.
- Adds visible desktop new-order/service notices, an audited manager batch path
  for verified historical KDS carryover and current ordered amount on table
  cards. It deliberately does not auto-open a table from an unauthenticated QR
  scan or invent an electronic parking ticket without a parking-system contract.
- Updates the native WeChat Mini Program payment-result copy for network,
  identity, configuration and general provider rejection, requiring a new
  experience-version upload.

## 1.0.0-rc.178 - 2026-09-07

- Restores snacks and cold-food child categories in staff-assisted ordering by
  using the catalog hierarchy instead of exact root-category codes, while
  preserving staff eligibility independently from guest-menu visibility.
- Adds bounded background reconciliation for submitted StarPay refunds. Only a
  verified terminal query result changes financial state; provider outages and
  non-terminal results remain auditable without blocking table operations.
- Separates refunds that need an employee action from refunds already being
  checked by the system, and keeps confirmed refund failures visible for
  follow-up instead of silently dropping the alert.
- Preserves category-parent metadata in the web guest menu so nested food
  categories use the same classification rule. Native WeChat Mini Program
  source is unchanged in this candidate.

## 1.0.0-rc.177 - 2026-09-07

- Advances the immutable LuJiazui store configuration from
  `2026.09.07-v19` to `2026.09.07-v20` after the rc.176 production gate
  correctly rejected changed role permissions under an existing version.
- Adds an append-only configuration-version checksum ledger to the release
  metadata gate so a changed store document cannot accidentally reuse a
  previously published version again.
- Retains the rc.176 payment recovery, overcollection, authorization and
  responsive-page repairs without changing their financial authority rules.

## 1.0.0-rc.176 - 2026-09-07

- Lets staff explicitly retain an unresolved online attempt for reconciliation
  while immediately opening another approved collection method, without a
  synchronous provider query or fabricated failure.
- Excludes retry-released attempts from the current-payment, table-closure and
  expired-reservation blockers while preserving them for late-success review.
- Preserves every confirmed money movement but prevents duplicate fulfilment,
  sales attribution or loyalty award; refunding overcollection no longer
  reverses benefits while the order remains fully paid.
- Accepts StarPay pending and failed query results without a success-only
  transaction timestamp, while keeping the timestamp mandatory for success.
- Removes empty-cart and double-sticky customer-page overlap, restores staff
  accessibility details and splits heavy staff routes to remove the production
  bundle-size warning.
- Removes an unreachable WeChat Mini Program account-page payment binding, so a
  new native experience upload is required for this candidate.

## 1.0.0-rc.175 - 2026-09-07

- Keeps the provider-close binding and normalized payment idempotency key below
  the audited 128-character limit even when the production coordinator appends
  its full task name to the worker identifier.
- Retains payment UUID plus a fresh UUID in the close binding, preserving
  per-attempt uniqueness and the strict one-observation/one-command financial
  authority without including an unbounded worker label.
- Stops provider-confirmed failed guest payments from rolling back before the
  observation can be consumed, so abandoned orders become unpaid and do not
  re-enter fulfilment while physical table sessions remain staff-controlled.
- Adds a regression using the production-length worker identifier and a UUID
  payment id; the old 157-character binding fails that test.

## 1.0.0-rc.174 - 2026-09-07

- Preserves the `postar-close-payment` authority from a verified provider
  close workflow through payment-result consumption, instead of relabelling
  that evidence as an active query or stale-checkout integration.
- Lets an already abandoned guest checkout consume a provider-confirmed failed,
  closed or late-success result without weakening the immutable observation
  binding or editing financial facts by hand.
- Stops the same terminal guest payments from failing background reconciliation
  every 30 seconds and leaves physical table closure under explicit staff
  control.
- Adds regression coverage for the production sequence where the customer has
  exited, the order is operationally cancelled and StarPay reports failure.

## 1.0.0-rc.173 - 2026-09-07

- Extends the financially-unknown boundary from provider queries to the
  provider close call that follows a pending query, so a non-standard StarPay
  close error cannot degrade application readiness every 30 seconds.
- Keeps the five-minute retry backoff for an abandoned pending payment and
  records no success, failure or verified observation when the close result is
  unknown.
- Adds regression coverage for the production sequence where a query succeeds
  as pending and the subsequent close response cannot be mapped.
- Clarifies the operating boundary: guest abandonment releases the order,
  inventory and fulfilment; the physical table session remains staff-controlled
  so an unrelated paid order at the same table is never closed automatically.

## 1.0.0-rc.172 - 2026-09-07

- Classifies rejected, malformed and unreachable payment-query responses as
  financially unknown instead of allowing a provider protocol exception to
  make the application readiness endpoint flap.
- Keeps an already abandoned guest checkout and its table operationally
  released while retaining the pending payment fact for callback, query and
  refund review; no uncertain result is rewritten as paid or failed.
- Backs off repeated queries for an abandoned unknown payment from every 30
  seconds to every five minutes, without weakening late-capture detection.
- Corrects the rc.171 release note: the cashier assistance migration did not
  add refund authority, but the existing cashier role intentionally retains
  its separately controlled refund-request workflow.

## 1.0.0-rc.171 - 2026-09-07

- Gives staff-assisted ordering a complete, read-only sellable catalog instead
  of the first 100 catalog-management rows; cashiers can see every eligible
  drink and snack without receiving product-management or gift authority.
- Gives the cashier role the read-only table visibility and audited table-close
  capabilities required to assist orders and release a physical table while
  unresolved payment, refund and reconciliation facts remain open.
- Makes unpaid, payment-confirming, payment-exception and refund-pending tables
  visually distinct, with per-table counts, persistent alerts and direct
  payment/refund workbench actions driven by local financial state.
- Loads all active products in the checkout-upgrade and loyalty-redemption
  selectors instead of silently truncating those management lists at 100.
- Keeps Mini Program product cards inside their fixed frame, enlarges the image
  area without hiding price actions, and restores guest reservation access on
  both customer platforms.

## 1.0.0-rc.170 - 2026-09-04

- Adds Alipay AES phone-number authorization routing for membership enroll,
  recovery and verified-phone replace, including explicit provider selection and
  refusal of Alipay ciphertext on the WeChat adapter.
- Returns reservation/guest `sessionToken` in JSON and accepts
  `x-mbox-reservation-session` / `x-mbox-guest-session` so Alipay clients can
  authenticate without readable HttpOnly cookies.
- Allowlists `MBOX_ALIPAY_APP_ID` / `MBOX_ALIPAY_AES_KEY` in runtime config and
  Aliyun env normalization; surfaces open-platform `40001` config gaps clearly.
- Adds the native `alipay-miniprogram/` customer client and parity gate while
  keeping Alipay self-checkout payment force-disabled until `tradeNO` exists.

## 1.0.0-rc.169 - 2026-09-03

- Decouples passive payment-status and cashier-workbench reads from external
  provider queries so provider latency or outages cannot hold the cashier page
  or table operations open.
- Releases an explicitly abandoned guest immediate-payment order without
  waiting for the payment rail, while retaining payment facts for bounded
  background query/close and routing any late capture to refund follow-up.
- Adds persistent refund attention, table financial-state colours and badges,
  area and payment-state filters, and cashier search by order, table or exact
  amount.
- Keeps customer cancellation and staff recovery deliberately separate:
  customers start a new order after safe release, while authorised staff can
  explicitly query and close an unresolved payment before changing collection
  method.
- Refreshes the production dependency lock to patched Fastify and `fast-uri`
  releases after the release gate detected newly published security advisories.
- Replaces unsafe numeric proxy-hop trust with explicit loopback/private-network
  peer validation for the Caddy-to-application boundary.

## 1.0.0-rc.168 - 2026-09-02

- Makes legacy product snapshots safe to load and save by retaining only
  display metadata while keeping operational fields in typed catalog columns.
- Preserves table-map layouts and recipe instruction snapshots when staff edit
  unrelated fields instead of silently replacing omitted values with empty
  objects.
- Rebinds bundle components away from 16 verified duplicate seed products,
  retires only those legacy duplicates and prevents new active products from
  sharing both a normalized customer name and sales specification.
- Rewords the product deactivation control to make its draft state explicit and
  tells staff that the change takes effect only after the catalog save succeeds.

## 1.0.0-rc.167 - 2026-09-01

- Gives menu photography more visual weight inside the existing Mini Program
  product-card frame and removes excess spacing between price and details.
- Adds a product-detail dialog and full-image preview without turning the whole
  card into an accidental add-to-cart action.
- Returns server-authoritative bundle separate-sale totals and savings to both
  public and table-scanned menus, and shows the savings beside qualifying
  bundles in the native Mini Program.
- Suppresses a savings claim when any component lacks a current standard price,
  currencies differ, or the separate-sale total does not exceed the bundle
  price.

## 1.0.0-rc.166 - 2026-09-01

- Lets staff enter liquid recipe quantities, stock counts and waste in
  millilitres with visible unit suffixes, while safely converting historical
  bottle-based ledgers through each item's verified package volume.
- Requires newly created liquid inventory items to use millilitres and retain a
  package volume, without rewriting existing stock, costs or movement history.
- Prioritizes the published WeChat subscription templates for reservation
  arrival and Superhigh activity registration, performance start and schedule
  changes; normalized migration 155 updates the corresponding policies.
- Repairs stale release tests for migration 155, the September tier-policy
  cutover, Mini Program subscription fixtures and current API response shapes.

## 1.0.0-rc.165 - 2026-08-30

- Allows only published menu images and public media assets to be embedded by
  the WeChat Mini Program's cross-site image renderer.
- Keeps staff media, operational APIs and every other response under the
  existing same-site resource policy.
- Adds regression coverage for static menu images, public media errors and the
  unchanged staff-media security boundary.

## 1.0.0-rc.164 - 2026-08-30

- Makes menu images available to the Mini Program only when their products are
  active, customer-visible, available through the guest QR channel and in a
  visible menu category.
- Keeps images of inactive or hidden menu products private even when staff can
  preview them in the back office.
- Adds safe public sharing for eligible customer-facing Mini Program content;
  staff and private operational content remain outside the sharing surface.

## 1.0.0-rc.163 - 2026-08-30

- Normalizes staff-facing inventory quantities, units, categories and costs so
  database precision and internal codes no longer appear as broken text.
- Applies the same presentation contract to recipes, activity-package
  materials, guest order results and reservation references while retaining
  full identifiers in server, cashier and audit records.
- Adds source-level and browser regression coverage for the shared display
  contract, including the rule that public reservation pages show a compact
  reference instead of a full internal identifier.
- Includes the native activity-registration reference display change in source;
  the mini-program remains a separate controlled upload and release stage.

## 1.0.0-rc.162 - 2026-08-30

- Replaces manual per-unit cost entry in normal receiving with packaging or
  quantity plus the actual receipt total. The service calculates each base-unit
  cost and the current moving weighted cost.
- Recalculates tracked single-drink, recipe and bundle costs from current
  inventory cost automatically. Unknown source cost stays explicitly unknown;
  it never becomes a fabricated zero or blocks a sale.
- Adds an auditable, permissioned cost-correction path with reason, before/after
  values and automatic downstream recipe/bundle recalculation. Historical order
  cost snapshots remain immutable.
- Adds normalized migrations 152–154 to store weighted-cost state, preserve
  historical-cost uncertainty, and keep bundle rollups consistent. Existing
  unverified inventory is marked for review rather than silently converted.

## 1.0.0-rc.161 - 2026-08-29

- Completes the guest self-checkout exit path: leaving the last native WeChat
  payment step records an idempotent abandonment, immediately releases the
  unpaid order from customer and staff operational views, and makes the table
  available for turnover or a fresh checkout.
- Adds server-side reconciliation for abandoned guest checkout attempts. It
  queries and closes stale payment intents, keeps an append-only audit trail,
  and turns a later confirmed collection into a controlled refund follow-up
  without reviving fulfillment, stock consumption, KDS work or loyalty.
- Moves the actual staff table actions used in production into a closeable,
  keyboard-safe dialog. Collection, assisted ordering, gifting, recommendation,
  service notes, transfer and turnover now use that dialog rather than a panel
  inserted below the table grid.
- Adds normalized migration 151 for guest checkout reconciliation facts and
  regression coverage that exercises the dialog's own order and payment
  controls, rather than hidden background controls.

## 1.0.0-rc.160 - 2026-08-29

- Keeps the three sellable “今夜甄选” recommendations visible before a guest
  chooses either guided selection or shaking, while preserving server-owned
  ranking and current-table sellability gates.
- Treats a guest's explicit exit from the final WeChat payment step as an
  abandoned self-checkout: the unpaid order, payment attempt, temporary stock
  reservation and unstarted fulfillment are cancelled, so it cannot block
  re-ordering, staff views, table turnover or business-day close.
- Retains a late provider capture as a reviewable financial exception that may
  be refunded, without reviving order fulfillment, stock consumption, KDS work
  or loyalty/recommendation attribution.
- Opens staff table actions in a closeable dialog instead of scrolling away from
  the selected table, and keeps recommendation-rule versioning separate from
  customer rollout controls.

## 1.0.0-rc.159 - 2026-08-29

- Moves the native mini-program recommendation questions and recommendation
  decisions to the server-owned, versioned policy configuration. Paid member
  history is used only within the documented identity, payment and refund
  boundaries; shaking excludes the current cart, orders and prior exposure.
- Keeps “今夜甄选”, “帮我选” and “摇一摇” visible while menu categories change;
  simplifies the customer path to cart review, one confirmation and direct
  WeChat payment handoff, with compact Huawei Mate X5 outer-screen sheets.
- Turns expired guest table sessions from an unhandled 500 into recognizable
  401/409 responses and clears only the matching local table binding.
- Adds 12:00–06:00 policy-driven automatic physical-table turnover. It closes
  stale prior-business-day tables while retaining payment, refund, inventory
  and late-provider facts for reconciliation.

## 1.0.0-rc.158 - 2026-08-29

- Repairs native mini-program WeChat JSAPI launch: the service's normal
  `pending` action with complete JSAPI parameters is now passed directly to
  `wx.requestPayment` for both the first checkout and a later payment retry.
- Keeps unknown or incomplete payment actions in the safe confirmation path;
  they cannot be treated as paid or cause a duplicate order.
- Makes the payment-result sheet more compact on narrow screens, with smaller
  action buttons and a top-right pill-style cancel control.

## 1.0.0-rc.157 - 2026-08-28

- Makes the native mini-program cart itself a compact, visible entry to an
  editable order review with product price, quantity, line subtotal and total.
- Uses one final customer confirmation to create the idempotent order and open
  WeChat payment directly, then distinguishes success, cancellation, failure
  and delayed server confirmation without creating a duplicate order.
- Allows an unknown checkout-result sheet to close while retaining the same
  idempotency key for safe status lookup or retry, and prevents payment from
  reopening after WeChat has accepted it.
- Narrows checkout controls and bottom sheets for the Huawei X5 outer screen
  and other widths at or below 360px without weakening primary touch targets.
- Requires `wechat_jsapi` for guest payment in commercial production and rejects
  a staff-style native QR configuration before the guest order is created.

## 1.0.0-rc.156 - 2026-08-28

- Fixes staff table-order and table-payment reads that could issue PostgreSQL row
  locks inside a `READ ONLY` transaction, causing `25006` and preventing the
  table detail panel from loading.
- Preserves row locks for table commands, while moving pure reads and daily
  snack prechecks to an explicit no-lock table-scope guard.
- Stops repeated staff-panel retries after a failed table-detail request and
  presents a compact, copyable support reference instead of a long raw ID.

## 1.0.0-rc.155 - 2026-08-28

- Adds the normalized schema migration 147 for inventory classification,
  package net-content reference data and safe edits of existing inventory
  items. Historical stock movements, SKU codes and base units remain protected.
- Makes catalog selection paginate on the server and makes recipe configuration
  reachable after a product is created, with cost fields kept unavailable to
  staff who lack the separate cost permission.
- Improves the staff inventory interface with category filtering and a mobile
  touch target that meets the project minimum.
- Reworks the customer order cart so it stays compact until expanded, and an
  uncertain checkout result stays in a fixed confirmation layer with order
  lookup and retry rather than presenting a duplicate-order-prone menu state.

## 1.0.0-rc.154 - 2026-08-28

- Aligns the immutable normalized-migration baseline test with schema migration
  146, so the release suite verifies the complete contiguous migration chain.
- Removes the generic “消息提醒” entry from the member profile. Subscription
  notices remain optional and are offered only from related customer actions;
  customers are not sent to a separate generic notification-application page.

## 1.0.0-rc.153 - 2026-08-28

- Completes the contextual WeChat subscription-message regression coverage for
  activity sharing and table-scope payment recovery. Test-only mini-program
  runtimes now provide the optional notification prompt and subscription
  utility explicitly, so the checks continue to exercise their original
  customer flows rather than rejecting a valid new dependency.

## 1.0.0-rc.152 - 2026-08-28

- Adds a context-aware WeChat subscription-notification decision path for
  activity registration, issued member benefits and membership-level changes.
  The notification is optional: a declined, unavailable or failed subscription
  request never blocks the original member action.
- Adds server-authoritative notification records, consent-aware dispatch and
  retry handling. Native mini-program prompts are bounded, deduplicated and
  tied to the action the customer is currently taking rather than shown as a
  generic permission interruption.
- Adds normalized schema migration 146 for the member-service notification
  delivery ledger. Actual WeChat delivery still requires the production
  template configuration and a real-device acceptance check.

## 1.0.0-rc.151 - 2026-08-27

- Repairs the activity-registration expiry worker's audit and outbox SQL: all
  text values used in PostgreSQL polymorphic JSON construction are now typed
  explicitly. An expired paid registration that needs payment review no longer
  makes the worker unhealthy with `42P08`.
- Retains the rc.150 single-action native flow for a required paid Superhigh
  registration: submit once, then immediately present WeChat payment.

## 1.0.0-rc.150 - 2026-08-27

- Makes a required paid Superhigh registration a single customer action:
  create the idempotent registration, immediately present WeChat payment, and
  query the final payment state without an extra “continue payment” tap.
- Keeps free, waitlist and explicit no-prepayment registrations outside the
  payment path, and retains the platform's own customer payment confirmation.

## 1.0.0-rc.149 - 2026-08-27

- Aligns the real browser acceptance path with the approved text-only table
  observation workflow. It now requires the one-line text record and rejects
  any table voice-recording or microphone entry.

## 1.0.0-rc.148 - 2026-08-27

- Corrects the cross-surface regression contract for table observations: it now
  verifies that the removed table voice-recording entry cannot return, instead
  of requiring the retired entry to remain present.

## 1.0.0-rc.147 - 2026-08-27

- Lets an authorized service employee open any active table and see the current
  order line status without exposing payment or customer data. The view keeps
  served, ready, preparing, pending, cancelled and attention states distinct
  and refreshes while the table remains selected.
- Removes microphone recording and browser transcription only from the table
  observation workflow. Existing text and historical observation records stay
  readable; unrelated voice capabilities are not removed.

## 1.0.0-rc.146 - 2026-08-27

- Preserves the real customer address across the single production Caddy hop
  so risk-sensitive payment requests no longer identify the reverse-proxy
  container as the payer. Production configuration now rejects any other
  proxy-hop count.
- Classifies rejected Xingyi/Postar activity-payment requests into safe,
  actionable customer outcomes for WeChat identity, network risk, merchant
  configuration and provider rejection without exposing provider diagnostics.
- Keeps unknown payment results in the query-first state, while a confirmed
  identity rejection lets the mini-program refresh WeChat identity and start a
  new registration without presenting the failed attempt as a successful or
  indeterminate charge.

## 1.0.0-rc.145 - 2026-08-27

- Repairs the schema-144 customer menu-category upgrade for stores whose
  existing product category code is already one of the seeded top-level menu
  categories. The upgrade now keeps that existing category unchanged instead
  of attempting a duplicate insert that triggers a hierarchy constraint.
  Product category codes and existing menu hierarchy are not rewritten.

## 1.0.0-rc.144 - 2026-08-27

- Unifies mini-program WeChat payment identity for paid Superhigh registration
  and scanned-table ordering. A missing verified identity now fails before a
  paid registration or immediate-payment order is created; guest flows no
  longer silently create an unusable customer-facing QR payment.
- Keeps one activity registration through a safe payment retry. Provider
  results are queried before an online order is closed or a collection method
  is changed; unknown or successful results remain blocked rather than being
  treated as unpaid.
- Adds immutable activity-payment cycle attribution. A signed late success
  from an earlier closed registration cycle is kept for reconciliation and
  refund, cannot be credited to a reopened cycle, cannot earn that newer
  cycle's promotion rewards, and blocks another collection until refunded.
- Makes unpaid guest departure an explicit table-turnover exception while
  preserving payment, refund and reconciliation facts for follow-up.

## 1.0.0-rc.143 - 2026-08-26

- Removes deprecated overlapping `pg` client queries from the customer-experience
  dashboard, recommendation-policy configuration and staff loyalty-account read
  paths. Each scoped transaction now reads sequentially and has a regression
  guard against reintroducing overlap.
- Makes the browser device-verification checks wait for the authoritative
  `/api/auth/device-access` success response before asserting the employee
  login form, producing a direct diagnostic instead of an ambiguous timeout.

## 1.0.0-rc.142 - 2026-08-26

- Makes the staff membership and customer-experience workspaces responsive at
  tablet and compact-phone widths. Dense forms, membership configuration,
  account lookup, benefit, recovery and promotion actions now reflow without
  relying on horizontal scrolling; the release does not alter membership data,
  permissions, pricing or business rules.

## 1.0.0-rc.141 - 2026-08-26

- Repairs the release-browser exercise for the fixed M-BOX confirmation dialog: the test now deliberately confirms each safety-sensitive payment-policy action through the rendered dialog. No payment-policy production rule changed.

## 1.0.0-rc.140 - 2026-08-26

- Replaces browser-native confirmation and short text prompts throughout the
  Web staff application with a fixed, accessible M-BOX dialog. Destructive
  actions remain explicit; normal choice sheets in the mini-program stay
  native so multi-option actions do not become modal confirmation flows.
- Makes the mini-program order surface distinguish an unavailable show feed
  from an empty schedule, offering a local retry without blocking ordering.
- Reads the public performance schedule by date rather than through a table
  session and makes the customer calendar keep the selected date in view.

## 1.0.0-rc.139 - 2026-08-26

- Makes the employee physical-turnover action explicit: when a guest has left,
  staff can immediately release the table while payment, refund and
  reconciliation follow-up remains in the cashier queue. The action no longer
  mislabels an approved or processing refund as an “unreceived payment”.
- Adds a real PostgreSQL regression for a paid, delivered order with an
  approved refund: the table must close while the order, payment and refund
  states remain unchanged.

## 1.0.0-rc.138 - 2026-08-26

- Fixes the explicit “顾客离店，按未到账翻台” operation for tables that
  contain settled or refunded historical orders. The operation now preserves
  those order, payment and refund facts for reconciliation and after-sales
  work, while cancelling only outstanding, unfulfilled work before closing
  the physical table. This prevents old settled history from trapping an
  empty table in the closing state.

## 1.0.0-rc.137 - 2026-08-26

- Fixes the staff “unresolved payment retry release” transaction. The outbox
  event key now uses the payment UUID only, rather than appending a valid but
  long client idempotency key beyond the database event-key boundary. An
  authorized employee can again release an online attempt without an explicit
  success, then issue a fresh QR, scan a new payment code, or record a
  confirmed in-store payment; the original attempt remains auditable for
  reconciliation if a late result arrives.

## 1.0.0-rc.136 - 2026-08-26

- Restores the configurable “顾客离店异常翻台” capability to the authoritative
  store configuration and backfills it to the operating roles seeded by the
  original customer-left workflow. This prevents a provisioning replay from
  hiding the action and rejecting a valid historical unpaid-table turnover.
- Lets an authorized cashier open a prior-business-day order and go directly
  to its still-open or closing table for the explicit customer-left turnover
  decision. Confirmed payments and active refund commitments remain protected
  by the server-side close guard.

## 1.0.0-rc.135 - 2026-08-26

- Restores 44 px touch targets and explicit accessible labels for the
  quantity controls on mobile recommendation cards. The prior candidate
  compressed these controls to 28 × 36 px on compact phones and was rejected
  by the mobile-browser gate.

## 1.0.0-rc.134 - 2026-08-26

- Makes the customer-left turnover procedure portable across PostgreSQL
  extension schemas. It now uses the existing M-BOX SHA-256 boundary rather
  than assuming that `pgcrypto.digest` is installed in `public`.

## 1.0.0-rc.133 - 2026-08-26

- Fixes Superhigh activity create and publish outbox writes by using the
  immutable internal activity UUID while retaining the public activity number
  in the audit view; the previous public-ID-to-UUID cast could roll a valid
  publish transaction back as a 500.
- Adds a permissioned, auditable release for an online order payment that has
  not returned an explicit success. Staff can then issue a fresh QR, scan a
  new payment code, or record another collection method without deleting the
  original attempt; a late provider success remains visible for reconciliation
  and refund.
- Restores a database-level one-active-intent boundary that excludes only an
  explicitly released retry, preventing parallel unresolved QR attempts from
  over-collecting the same order.
- Adds an auditable customer-left table-turnover operation: it closes only an
  unpaid, non-committed table, cancels unfulfilled work and keeps any late
  payment fact for after-shift handling. Confirmed payments, refunds and other
  customer commitments remain hard stops.

## 1.0.0-rc.132 - 2026-08-26

- Refines the mini-program’s customer order surface into compact table/show,
  service and server-ranked recommendation areas, while preserving explicit
  service progress and in-page ordering.
- Adds optional, non-identifying table-opening recommendation scenes and
  server-authored recommendation labels, savings and exposure facts.
- Restricts activity registration and public contact correction to phone
  numbers, guides a missing phone field into view, and keeps only short-lived,
  phone-free local retry metadata.
- Prevents stale requests from a previous scanned table from writing cart,
  payment or service state into the newly scanned table.
- Makes the local PostgreSQL suite deterministic for date-only assertions by
  running the test process in UTC.

## 1.0.0-rc.131 - 2026-08-25

- Fixes free activity re-registration after a cancelled cycle by versioning
  registration outbox events with the registration cycle, preventing the
  second registration from being rolled back as an outbox conflict.
- Adds a PostgreSQL command-path regression covering register, cancel and
  re-register with the same registration row and distinct outbox events.

## 1.0.0-rc.130 - 2026-08-25

- Adds the complete version-bound release quality register to the metadata
  gate, preventing a tag from being created without either required register.

## 1.0.0-rc.129 - 2026-08-25

- Uses the external OSS evidence relay for a longer, explicit handoff window
  before treating a release as failed.
- Records the release as complete only after both evidence archives are
  independently verified and the new application is the canonical release.

## 1.0.0-rc.128 - 2026-08-25

- Safely reconciles an active runtime schema that is ahead of an older release
  manifest only after the candidate verifies every applied migration filename
  and checksum in a read-only preflight.
- Records both the prior manifest schema and the verified runtime schema in
  deployment evidence, so backup, rollback and cutover use the actual proven
  database baseline rather than an unverified release-note assumption.
- Keeps the prior release running and blocks before any database write when
  the runtime schema is stale, non-numeric or inconsistent with the immutable
  migration sequence.

## 1.0.0-rc.127 - 2026-08-25

- Adds the normalized migrations through `138`, including controlled shared
  carts, closing safeguards, activity packages and their inventory holds,
  activity cashier collection and receipts, refund recollection, receipt
  reprints, and KDS remake lineage.
- Adds staff and customer operational paths for activity registration,
  packages, activity collection, controlled recollection, fulfillment and
  follow-up handling while keeping payment, inventory and role authority on
  the server.
- Fixes customer duplicate-order continuation, staff reservation-intake
  ordering, and mobile task controls so the current browser acceptance flows
  use the intended operational paths.
- Keeps native WeChat mini-program upload and real payment, printer, hardware
  and staffed-field acceptance outside this staff/service/database release.

## 1.0.0-rc.126 - 2026-08-24

- Maps expired or missing employee sessions to an explicit `401 AUTH_REQUIRED`
  response across every API that resolves a staff context.
- Prevents activity, homepage content, image library, customer analytics,
  loyalty configuration and performance revision pages from misreporting an
  expired login as a false `500` service failure.
- Adds a source-wide regression gate so a new staff-context API cannot omit
  authentication classification; schema remains `105`.

## 1.0.0-rc.125 - 2026-08-24

- Prevents a previous employee's cached workspace and navigation from returning
  after staff switching by binding page state to both the employee and session.
- Aligns permission-derived entries with the APIs and controls they open for
  payments, inventory, customer activities, loyalty, privacy and performance.
- Allows management and publishing capabilities to read only the parent data
  required by their visible pages without relaxing mutation authorization.
- Supersedes `rc.124` on schema `105`; the native WeChat mini-program package
  remains a separate upload and review boundary.

## 1.0.0-rc.124 - 2026-08-24

- Maps missing or expired employee sessions on the device and printing
  management APIs to an explicit `401 AUTH_REQUIRED` response instead of
  exposing them as a false `500` device-service failure.
- Adds regression coverage for both printer-route and print-bridge management
  entry points while preserving the separate print-bridge device credential
  boundary.
- Supersedes `rc.123` without changing schema `105`, cash collection rules,
  permission-derived navigation or the native WeChat upload boundary.

## 1.0.0-rc.123 - 2026-08-24

- Allows authorized staff to record full outstanding cash or physical POS
  collection directly for an ordinary unpaid order, while keeping provider-
  submitted or unknown online payments blocked until authoritative query or
  closure prevents duplicate collection.
- Derives staff module entry visibility from final effective permissions, so
  grants reveal the parent page and denials or revocations hide both navigation
  and direct-route access.
- Adds normalized migration `105` and the store Windows print bridge for
  revocable pairing, queue discovery, routed bar/kitchen/receipt jobs, heartbeat,
  leases, failure handling and audited printer configuration.
- Keeps native WeChat upload and physical printer/cash field acceptance outside
  this backend, staff-web and database deployment.

## 1.0.0-rc.122 - 2026-08-24

- Preserves the production-applied normalized migration `102` printer
  permission filename and SHA-256 instead of renumbering that immutable fact.
- Moves the not-yet-applied homepage display mode and Superhigh membership
  consent changes to migrations `103` and `104` respectively.
- Adds an exact migration-lineage regression gate after `rc.121` safely stopped
  before database writes or traffic cutover.
- Retains all scanned-menu, assisted-order, live-state, touch-target and
  acceptance corrections from `rc.121`.

## 1.0.0-rc.121 - 2026-08-23

- Shows the real menu while a scanned table is waiting for staff opening, and
  filters employee assisted ordering to the explicitly enabled channel.
- Adds visible-state workspace refresh and authoritative checkout payment
  synchronization instead of leaving stale table and payment snapshots.
- Restores 44px mobile touch targets and updates stale browser/mini-program
  acceptance to the current inventory, closing, activity and member layouts.
- Keeps the WeChat package upload separate and commercial release denied until
  real funds, devices, field shifts and recovery evidence are complete.

## 1.0.0-rc.120 - 2026-08-22

- Integrates operations, inventory media and settlement safeguards with
  normalized migrations `100` through `103`, including immutable public media
  assets, recipe cost versions, order settlement exceptions, home content display
  mode and membership terms community source facts.
- Keeps the WeChat mini-program package out of this staff/service/database
  release bundle; mini-program upload remains a separate candidate step.
- Supersedes rc.119 on the same production route through the payment-server
  evidence relay and maintenance-window database contract.

## 1.0.0-rc.119 - 2026-08-22

- Keeps the configured store login code reusable across business dates, so the
  fixed configured value can establish the next business day's device access
  without a release or manual database rewrite.
- Preserves employee PIN checks, device binding, rate limits, revocation,
  expiring device leases and six-hour employee sessions; the shared store code
  does not become a permanent staff session.
- Adds normalized migration `099` and append-only audit/outbox evidence for each
  automatic business-date credential renewal.
- Does not build, upload or overwrite the WeChat mini-program package.

## 1.0.0-rc.118 - 2026-08-22

- Stages each post-cutover verification report under a hidden temporary name,
  verifies its local and remote SHA-256, then atomically publishes the final
  filename that activation watches.
- Prevents activation from parsing an incomplete report while `scp` is still
  writing it; deployment and completion evidence remain exact-count,
  exact-size and exact-digest gates.
- Supersedes rc.117, whose candidate, public cutover and evidence uploads all
  passed before the completion-report arrival race triggered an automatic
  rollback to healthy rc.104. Schema remained `098`; the WeChat mini-program
  was untouched.

## 1.0.0-rc.117 - 2026-08-22

- Verifies the relayed `SHA256SUMS` ledger itself by exact object key, byte size
  and SHA-256, then includes it in the strict uploaded-object count.
- Retains per-file verification for every ledger entry and still rejects any
  missing, modified or additional evidence object.
- Supersedes rc.116, whose candidate and public cutover passed before the valid
  eight-object deployment archive was miscounted as seven entries plus one
  unexpected ledger and automatically rolled back to healthy rc.104. Schema
  remained `098`; the WeChat mini-program was untouched.

## 1.0.0-rc.116 - 2026-08-22

- Extends the two-host evidence relay through the post-cutover deployment and
  completion archives instead of asking the private application host to use
  OSS after public readiness succeeds.
- Keeps activation open while the payment/evidence host uploads and reads back
  each archive; activation rechecks the release prefix, object count, size and
  SHA-256 before moving from `cutover_verified` to completed.
- Supersedes rc.115, whose candidate and public cutover both verified before
  the old local-OSS archive path triggered an automatic rollback to healthy
  rc.104. Schema remained `098`; the WeChat mini-program was untouched.

## 1.0.0-rc.115 - 2026-08-22

- Builds candidate container arguments as a single non-empty array so the
  production host's GNU Bash 4.2 can start a non-contract release under
  `set -u` without treating an optional empty argument array as undefined.
- Applies the same construction to the contract candidate restart and keeps
  all worker-adapter, read-only candidate, image and database gates unchanged.
- Supersedes rc.114, whose production attempt stopped before candidate startup
  or traffic cutover; rc.104 remained healthy on schema `098` and the verified
  database backup was retained.

## 1.0.0-rc.114 - 2026-08-22

- Routes production database backup evidence through the payment-server OSS
  relay instead of requiring the private application host to carry an OSS RAM
  role or long-lived cloud credential.
- Binds the relayed backup to the release SHA and current database identity,
  then rechecks freshness, file sizes and SHA-256 values before any database
  write or candidate activation.
- Adds a PostgreSQL 16 client boundary for the legacy CentOS 7 production host;
  the backend/staff/database scope remains on schema `098` and the WeChat
  mini-program is not uploaded or replaced.
- Supersedes rc.113, whose tag was rejected by the existing metadata gate before
  image construction because its package version still identified rc.112.

## 1.0.0-rc.112 - 2026-08-22

- Replaces the GNU tar 1.28-only adapter-tree hash with a deterministic,
  NUL-delimited path, mode and content hash supported by the production
  server's verified GNU tar 1.26-era userland.
- Keeps symlinks and unsupported filesystem entries rejected and retains the
  immutable read-only worker-adapter evidence boundary.
- Supersedes rc.111, whose production attempt stopped before candidate startup,
  database writes or traffic cutover. Production remained on rc.104.

## 1.0.0-rc.111 - 2026-08-22

- Accepts both OCI image indexes and directly tagged single-platform image
  manifests when GitHub packages the already validated linux/amd64 image.
- Still derives and verifies the immutable platform configuration digest
  against Docker's loaded image ID; unsupported media types remain blocked.
- Supersedes rc.110, whose tag pipeline stopped before producing a deployable
  release bundle. Production remained on rc.104 and the WeChat mini-program
  remains outside this deployment.

## 1.0.0-rc.110 - 2026-08-22

- Separates the immutable OCI archive digest from the loaded amd64 Docker
  image ID, and freezes both identities in the release manifest.
- Verifies the archive index, selected platform manifest, image configuration,
  loaded image and runtime readiness against their correct identities instead
  of incorrectly requiring the OCI index digest to equal Docker's image ID.
- Keeps rollback compatible with rc.104 manifests by deriving the previous
  platform image ID only from the already verified running container, then
  records that identity and the previous deployment tier for later rollback.
- Supersedes rc.109, which stopped safely before candidate startup on the
  digest mismatch. The production service remained on rc.104 and the WeChat
  mini-program remains outside this deployment.

## 1.0.0-rc.109 - 2026-08-22

- Carries the complete normalized staff, service and database history from
  rc.104 through the current main branch, including the safe prior-business-
  day closure and verified production-origin release controls.
- Refines the staff login, workspace, navigation and operating modules with the
  M-BOX brand-green visual language while preserving permissions and workflows.
- Keeps mobile quick functions persistent and restores WCAG AA contrast for
  inactive navigation labels; no database migration is added beyond `098`.
- Uses the validated payment-server jump path to reach the actual production
  origin. The WeChat mini-program remains outside this deployment and is not
  uploaded or overwritten.

## 1.0.0-rc.108 - 2026-08-21

- Requires the production SSH target and public URL to be supplied explicitly,
  rather than silently defaulting a production release to the validation host.
- Resolves both the public origin and deployment target from the target server
  before any remote release write or database action, and rejects a deployment
  when they do not share an address.
- Supersedes rc.107, whose production attempt safely restored rc.104 after the
  deployment host and `mbox.shmbox.com` were proven to be different servers.
  The WeChat mini-program remains outside the release bundle.

## 1.0.0-rc.107 - 2026-08-21

- Routes Caddy to the already verified candidate by its fixed private address
  before stopping the previous release, eliminating the stop/rename and stale
  Docker-DNS window that could split the application shell from its assets.
- Keeps the public readiness and deep-route check fail-closed, but gives
  transient shell/asset propagation the same bounded retry window as readiness
  instead of rolling back after two immediate failures.
- Supersedes rc.106, whose production attempt restored rc.104 successfully
  after the post-cutover shell check failed. The WeChat mini-program remains
  outside the release bundle.

## 1.0.0-rc.106 - 2026-08-21

- Verifies the currently active release directly through its private container
  readiness endpoint before any database write, with exact commit, image,
  schema, deployment-mode and worker-health checks.
- Removes the deployment host's unreliable dependency on hairpin access to the
  public domain during preflight; public verification remains mandatory after
  cutover and during rollback recovery.
- Carries forward the safe prior-business-day table closure from rc.105. The
  release bundle still excludes the WeChat mini-program package.

## 1.0.0-rc.105 - 2026-08-21

- Ends safe prior-business-day table sessions automatically instead of carrying
  them forward as unexplained open tables, while keeping the original business
  date and append-only operating facts intact.
- Leaves any table with unsettled orders, KDS work, payment/refund ambiguity or
  other typed operational blockers open and visible for authorized handling;
  it never hides, rewrites or silently abandons unresolved business.
- Adds an authorized cashier/manager action showing the exact blocking category
  and resolution, so a second business day can close the prior day after its
  remaining work is settled.
- Deploys only the normalized staff web and service. It adds no migration and
  does not upload or overwrite the WeChat mini-program package.

## 1.0.0-rc.104 - 2026-08-21

- Adds a permissioned, append-only cancellation flow for unpaid orders while
  preserving delivered items, consumed inventory and the original business
  date; payment ambiguity and concurrent conflicts remain fail-closed.
- Keeps prior-business-day unpaid orders and KDS carryover visible so authorized
  cashiers and managers can close the exact historical work without moving it
  into current-day revenue.
- Makes tracked beverage availability reflect configured recipes and current
  unreserved stock, while explicitly not-managed snacks and fruit remain
  orderable.
- Verifies versioned role permissions and navigation after provisioning, and
  prevents the runtime-role replay test from persisting obsolete broad grants.
- Deploys only the normalized staff web, server and database; the WeChat
  mini-program package is not uploaded or overwritten.

## 1.0.0-rc.103 - 2026-08-21

- Completes the versioned operating-test register, report and blocker ledger
  required by the formal candidate quality gate.
- Supersedes the unreleaseable `1.0.0-rc.102` tag; no application behaviour,
  migration or customer-facing scope is changed from that candidate.

## 1.0.0-rc.102 - 2026-08-21

- Refines the customer mini-program experience with a compact, explicit
  membership invitation: the customer must actively select the agreement
  before WeChat phone authorization can be requested.
- Adds the configured native WeCom customer-service entry to the profile
  support area without collecting a phone number or opening a web fallback.
- Adds staff-managed public content and customer-facing performance, profile,
  preference and contact views while keeping the WeChat mini-program package
  outside this server release bundle.
- Continues to mark the public repository as a test-only system that is not
  approved for commercial operation, real-money processing or production-store
  use.

## 1.0.0-rc.101 - 2026-08-21

- Adds the staff-side completion command for an arrived or seated reservation.
  Completion releases the reservation lock and preserves one authoritative
  completion audit/outbox fact under concurrent requests, so a prior-business-
  day arrival does not remain indefinitely in the active exception queue.
- Keeps the customer mini-program outside this release bundle; it is neither
  uploaded nor overwritten.
- Declares the public repository as a test-only system. It remains unsuitable
  for commercial operation, real-money processing or production-store use.

## 1.0.0-rc.100 - 2026-08-21

- Publishes the inventory role correction under a new monotonic store
  configuration version, `2026.08.21-v11`.
- Supersedes `1.0.0-rc.99`, whose production candidate failed closed before
  provisioning because it correctly refused different configuration content
  under the already-published `2026.08.16-v10` identifier.

## 1.0.0-rc.99 - 2026-08-21

- Restores the production inventory workflow permissions that the versioned
  store configuration had omitted: managers, deputy managers and bartenders
  may count tracked beverage stock and record waste; owners and operations
  leads may approve a count performed by another employee.
- Keeps kitchen, cashier and customer roles outside those inventory mutation
  permissions. Database separation of duties continues to reject self-approval.
- Supersedes `1.0.0-rc.98`, which deployed successfully but exposed the missing
  role assignments during a production-safe simulated receiving flow.

## 1.0.0-rc.98 - 2026-08-21

- Keeps inherited production worker-adapter code readable by the non-root
  application user while preserving root-only write authority and a read-only
  container mount.
- Supersedes `1.0.0-rc.97`, whose production candidate correctly inherited the
  adapter mount but could not read its over-restricted `0700/0600` copy; the
  release automatically restored and reverified the previous application.

## 1.0.0-rc.97 - 2026-08-21

- Carries the production worker adapter from the currently verified release
  into the new immutable release directory, checks its owner, write bits,
  symlink boundary and SHA-256, and mounts it read-only in both candidate modes.
- Records the inherited adapter module and file/tree digests in deployment
  evidence, so a production candidate cannot silently start without the
  integration worker used by the active release.
- Makes the database-maintenance allowlist portable across the production awk
  implementation and fails closed on unknown keys.
- Routes candidate health failures through the normal rollback and evidence
  path instead of exiting before the previous application is reverified.

## 1.0.0-rc.96 - 2026-08-21

- Loads the authenticated employee session and server-filtered staff workspace
  concurrently, then reuses the prefetched workspace for the first paint.
- Recreates the workspace after an employee switch so navigation and operating
  data cannot remain from the previous employee.
- Keeps the 500 ms real-browser startup gate unchanged; the local 30-sample
  employee startup p95 after the correction was 104.8 ms.
- Uses the same 60-second HTTP acceptance duration for pull requests and tags,
  preventing a single runner scheduling pause from dominating a ten-second
  sample while keeping every latency and throughput threshold unchanged.

## 1.0.0-rc.95 - 2026-08-21

- Makes the remote public readiness checks before migration and during the
  maintenance cutover tolerate bounded edge-network handshake timeouts while
  remaining fail-closed before database writes.
- Supersedes `1.0.0-rc.94`, whose immutable package passed CI but was not
  deployed because the release host twice timed out on its first public
  readiness request; both attempts stopped before database writes or cutover.

## 1.0.0-rc.94 - 2026-08-21

- Included the customer preview's M-BOX badge in the production Docker build
  context instead of importing it from the intentionally excluded mini-program
  source tree.
- Retains the menu drafts, inventory recipe editor, refined customer
  experience and next-business-day reservation handling from `1.0.0-rc.93`.

## 1.0.0-rc.93 - 2026-08-21

- Added a first-party image library and 56 inactive, cost-unapproved menu drafts
  for the August sales catalogue. Drafts remain hidden from guests until real
  procurement costs, recipes, stock and physical output are approved.
- Added an authorized inventory-recipe readback and editor so managers can bind
  tracked products to real inventory items without hiding recipe quantities in
  product snapshots.
- Refined the customer mini-program home, member invitation, order layout and
  narrow-screen presentation while preserving explicit agreement before WeChat
  phone authorization.
- Defaulted after-hours booking to the next available business date and made
  future pending reservations available for staff confirmation without
  presenting them as current-day arrivals.
- Serialized PostgreSQL integration files that mutate shared role privileges,
  eliminating false cross-suite ACL races without weakening database guards.
- Includes the protected Alibaba Cloud RDS recovery and reservation business-day
  corrections from `1.0.0-rc.92`.

## 1.0.0-rc.92 - 2026-08-21

- Allow protected backup and restore paths to recognize an Alibaba Cloud RDS
  privileged account without pretending it is a PostgreSQL native superuser.
  Restore still requires `CREATEDB`, `CREATEROLE`, `BYPASSRLS`, membership in
  `pg_rds_superuser`, and ownership of the protected database. Ordinary roles
  remain denied; self-managed PostgreSQL keeps its stricter native-role paths.
- Keep public reservations made between midnight and the 06:00 store cutoff on
  the active Shanghai business date, so the same request remains visible to the
  staff reservation workflow.

## 1.0.0-rc.91 - 2026-08-20

- Required explicit customer agreement before WeChat phone authorization and membership enrollment while preserving browse-and-order access after refusal.
- Refined the mini-program home, menu entry, ordering layout, tab bar, M-BOX artwork and Huawei X5 narrow-screen behavior without duplicating member functions across tabs.
- Added authorized, typed home-content draft, publish and pause management for customer-facing activities and brand stories.
- Preserved staff shortcuts and explicit employee switching while tightening staff-assisted ordering contracts.
- Added mobile barcode and QR receiving for tracked inventory, typed product inventory-control modes, and safe receipt unit-cost derivation; food and snack products can remain explicitly not managed.
- Added normalized migration 097 and PostgreSQL coverage for inventory and home-content publication; WeChat review, real payment and physical-device acceptance remain separate release evidence.

## 1.0.0-rc.89 - 2026-08-15

- Aligned Postar synchronous responses with the provider contract: requests remain RSA-signed, optional response signatures are verified when present, and unsigned synchronous responses are accepted only over the fixed HTTPS endpoint with strict merchant, order, status and amount binding.
- Preserved pending payment queries when Postar reports `txamt=0`, while requiring the exact expected amount before any successful result can activate fulfillment.
- Distinguished signed callbacks from server-to-server active queries in payment evidence instead of falsely marking unsigned query responses as signature-verified.
- Preserved an explicitly configured `test`, `uat` or `production` payment mode during server environment canonicalization, preventing a valid test configuration from silently changing to UAT.
- Kept store online-payment policy fail-closed and production acquiring unchanged; validation uses the restored Postar test channel only.

## 1.0.0-rc.88 - 2026-08-15

- Restored role-scoped responsibility assignment, venue, performer, schedule, song-catalog and product operating configuration without exposing management actions to every logged-in employee.
- Normalized performer songs and aliases, product eligibility/search/recommendation/cost fields, reservation timing policy and customer notification consent while retaining display snapshots only for flexible copy, images and immutable history.
- Added a fail-closed store payment policy and database-enforced unpaid-order inventory reservation/KDS isolation; no configured provider or missing policy can silently open new online payment.
- Restored current performance information on guest ordering and date-specific performance information on reservation, removed member notification switches, and corrected server-validated hidden bundle components in guest recommendations.
- Added migrations 042–048, rollback-window compatibility adapters, exact legacy-dependency gates and unit, PostgreSQL, browser, accessibility, responsive and load regression coverage.

## 1.0.0-rc.87 - 2026-08-14

- Preserved the bind-mounted Caddyfile inode while installing or rolling back the payment domain, so the running container reads the exact host configuration that was validated.
- Added a host-to-container SHA256 visibility gate before Caddy validation and reload; a stale bind mount now fails before activation.
- Kept provider payment disabled; this release changes ingress activation only and does not initiate a real transaction.

## 1.0.0-rc.86 - 2026-08-14

- Normalized Alibaba Cloud certificate bundles before Caddy activation by removing bundled self-signed root certificates while preserving the leaf and intermediate chain.
- Replaced the immediate payment-domain TLS probe with a bounded readiness retry, so a successful Caddy reload is not rejected while the new TLS listener is still becoming ready.
- Backed up and restored the managed certificate and private key together with the Caddyfile and domain snippet when ingress validation fails.
- Kept provider payment disabled; this release repairs payment callback ingress installation and does not initiate a real transaction.

## 1.0.0-rc.85 - 2026-08-14

- Added a signed, amount-checked active Postar payment query to the normalized runtime so an uncertain payment can be verified without creating another charge.
- Reconciled successful query results exactly once, preserved pending results and reopened failed or closed payment actions for a controlled retry.
- Added an employee-facing "核对是否到账" action after QR or barcode initiation while keeping guests and staff on the same table payment.
- Added a release-controlled `pay.shmbox.com` TLS ingress installer with certificate, private-key, Caddy validation, redacted access logging, health verification and rollback.
- Added the first real one-yuan payment acceptance runbook and permanent regression coverage; production acquiring remains disabled until the correct provider public key, channel environment and explicit transaction authorization are present.

## 1.0.0-rc.84 - 2026-08-14

- Added the store credential and every employee PIN field from the authoritative store configuration to generated validation and production templates.
- Preserved only valid dynamic provisioning fields during server-side environment canonicalization and rejected malformed aliases.
- Moved store provisioning credential and four-digit PIN format checks into the read-only configuration preflight before backup or database work.
- Reused one provisioning validator in both preflight and database provisioning so the checks cannot drift.
- Stopped sending IP addresses as TLS SNI server names and added permanent regression coverage for both failures observed during the rejected `rc.83` candidate.

## 1.0.0-rc.83 - 2026-08-14

- Replaced parallel deployment paths with one Alibaba Cloud release chain, one root Dockerfile and one normalized runtime configuration contract.
- Added explicit disabled/test/UAT/production modes for payment, AI, printing and headset integrations; legacy Postar aliases now fail closed after one protected server-side normalization.
- Added configuration, DNS/TLS, migration-compatibility, backup, migration, candidate, cutover, evidence and completion states that cannot be skipped.
- Required formal tags to be reachable from `main` and bound each release to one frozen SHA, image digest, configuration version and migration manifest.
- Added a permanent release-incident register plus isolated config-rejection, post-cutover rollback and happy-path candidate drills with SHA256 evidence.
- Kept GitHub diagnostic artifacts non-blocking while OSS evidence and checksum failures remain formal release blockers.
- Removed obsolete Google Cloud and duplicate normalized deployment scripts without changing the normalized business runtime or database model.

## 1.0.0-rc.82 - 2026-08-14

- Kept inactive Postar UAT identifiers dormant when validation explicitly sets `MBOX_POSTAR_ENABLED=false` and uses simulated checkout.
- Preserved fail-closed production payment requirements and explicit provider configuration, including the provider public key.
- Added regression coverage for inactive validation settings, explicit provider precedence and production enforcement after the `rc.81` candidate startup rejection.
- Preserved the `rc.81` immutable OCI identity checks and the `rc.80` shared-table assisted-ordering and payment handoff behavior.

## 1.0.0-rc.81 - 2026-08-14

- Preserved the `rc.80` shared-table assisted-ordering and guest-payment behavior without changing business semantics.
- Accepted both OCI image indexes and Docker-flattened single-platform OCI manifests during Alibaba Cloud release verification.
- Derived the release image identity from the immutable archive reference instead of a builder-local Docker image ID.
- Kept archive, referenced-blob, Linux/AMD64 configuration and final Docker image-ID checks fail-closed before database migration or traffic cutover.

## 1.0.0-rc.80 - 2026-08-14

- Unified employee-assisted and guest self-service settlement around one shared table order and one active payment action.
- Let employees choose either a customer-scanned payment QR or an employee-scanned customer payment code after assisted ordering, without creating a second order.
- Synchronized assisted orders to every authenticated guest on the current table session and allowed a guest phone to continue the same reusable QR payment.
- Prevented guest devices from interrupting employee barcode collection or reusing another guest's JSAPI parameters, while keeping payment-provider payloads encrypted at rest.
- Added role-isolation, payment-method locking, same-table multi-guest, provider-rejection and real-browser regression coverage; real small-value acquiring remains a separately authorized acceptance step.

## 1.0.0-rc.79 - 2026-08-13

- Added bounded browser-style HTTP and rendered Playwright release gates for the home, fixed-table QR, reservation and employee deep links, including front-end build identity, root mounts and executable module assets.
- Kept API-style unknown requests as structured 404 responses instead of weakening the single-page application boundary.
- Hardened automatic and operator rollback with immutable identity, app-shell verification and restored container restart policy; exact-commit Playwright remains the rendered-browser acceptance gate.

## 1.0.0-rc.78 - 2026-08-13

- Unified the default development, build, container and Alibaba Cloud release paths on the normalized runtime while retaining explicit legacy-only commands for controlled comparison.
- Restored security response headers, protected runtime metrics and one-query readiness checks, and packaged the selective SLS collector in the immutable image.
- Moved guest duplicate-order confirmation and per-customer/per-table rate limits to a server-authoritative transaction; thresholds are deployment-configurable and the table limit cannot be lower than the customer limit.
- Restored contribution-sensitive menu ranking without exposing product cost to customer clients.
- Stopped invalid reservation links and failed session renewals from creating repeated polling errors while preserving the submitted receipt and manual refresh path.
- Added a current-business-day cashier after-sales workbench for original-item partial refunds, separate-person approval and channel-safe execution; real online refund success still requires a verified provider callback.
- Preserved the current table-session cart after uncertain order failures while isolating the next turnover with a server-generated opaque scope.
- Reused the exact refund payload and idempotency key after retryable failures, and added an explicit second confirmation before recording manual cash or POS refund results.
- Made store and catalog publication atomic, bound release smoke checks to the runtime image digest and hardened rollback, OSS evidence and selective SLS handling.
- Kept real payment, physical POS, printers, inventory reconciliation and staff field acceptance outside completed commercial acceptance.

## 1.0.0-rc.77 - 2026-08-13

- Audited customer, reservation, employee, fulfillment, payment, refund, inventory, security, performance and release paths with browser, PostgreSQL, load and role simulations.
- Fixed the normalized fulfillment empty state so filtered queues no longer render a blank work surface.
- Improved narrow mobile ordering with a reachable 44px recommendation add action, full-width single search results and larger cart, search and quantity controls.
- Added semantic page headings and corrected serious contrast issues across guest, reservation and employee work surfaces.
- Added normalized browser accessibility coverage for guest ordering, public reservation, employee home and onsite actions.
- Corrected isolated-load cleanup so expected rejection of closing unsettled fixture tables cannot contaminate database failure metrics; the repeated 5 RPS PostgreSQL gate completed with zero transaction failures.
- Kept simulated payment, real acquiring, physical POS, printers and other hardware explicitly outside completed commercial acceptance.

## 1.0.0-rc.76 - 2026-08-13

- Added an explicit validation-only inventory audit mode so incomplete recipe and stock setup no longer blocks simulated ordering, while production remains strict and rejects this mode.
- Recorded unconfigured inventory items in order metadata, audit events and readiness/version responses instead of silently pretending that stock was deducted.
- Rebalanced the guest ordering page for mobile: mood and service controls are compact, products appear earlier, menu items remain directly addable and detail pages remain available from product images.
- Replaced pure-white normalized customer and staff surfaces with restrained soft off-white surfaces, strengthened tactile control feedback and kept final payment visually distinct from ordinary cart review.
- Added 320, 360, 390 and 430 pixel customer, reservation, manager and all-employee role coverage, including overflow and high-frequency route checks.
- Prevented concurrent store provisioners from retaining a stale serializable snapshot while waiting for the global provisioning lock, and added both concurrent PostgreSQL coverage and normalized migration-count verification.

## 1.0.0-rc.75 - 2026-08-13

- Preserved the validated `rc.72` business behavior and the `rc.74` OCI archive digest-chain verification.
- Replaced obsolete aggregate-projection release checks with the normalized service contract: exact commit, normalized schema flavor and migrated schema version.
- Bound the candidate runtime to the exact release commit while keeping image identity authoritative in the immutable OCI manifest and release evidence.

## 1.0.0-rc.74 - 2026-08-13

- Preserved the validated `rc.72` fixed-table QR, reservation, feedback, configuration and normalized authorization behavior.
- Corrected Alibaba Cloud release verification for OCI multi-platform archives by independently verifying the OCI index, Linux/AMD64 manifest and image configuration digest chain.
- Kept database backup, migration, candidate health, cutover and rollback gates unchanged.

## 1.0.0-rc.72 - 2026-08-13

- 改为不绑具体桌位的预约申请，并在门店确认后的约定到店时间启动10分钟到店保留。
- 修正固定桌码未开台、无效入口和开台后的客户引导，不再要求更换静态桌码。
- 增加全局操作结果定位和服务端复核的管理员权限控制中心。
- 将权限、审批、数据范围和岗位入口改为服务端目录与单项运行时接管，版本初始化不覆盖现场已配置项目。
- 删除规范化KDS、支付、退款、通知和调价对旧岗位能力数组的授权回退。

## 1.0.0-rc.71 - 2026-08-12

- Replaced the obsolete aggregate-runtime migration command in Alibaba Cloud activation with the normalized migrator that is actually shipped in the immutable image.
- Added a release regression test that rejects any return to the missing legacy migrator path.
- Preserved the `rc.70` quota-independent evidence archives and the `rc.69` assisted-ordering, onsite product-gift and customer-benefit separation behavior.

## 1.0.0-rc.70 - 2026-08-12

- Removed the GitHub Actions artifact quota as a single point of failure in tagged releases.
- Materialized commit-bound quality and runtime evidence from successful CI job outputs and stored checksummed evidence archives beside the immutable image in the draft pre-release.
- Made the release workflow and Alibaba Cloud deployment verify those exact archives before creating the OSS evidence bundle or starting a candidate container.
- Retained Actions artifacts only as optional diagnostics and preserved the existing CI, image digest, database backup, candidate health, cutover and rollback gates.
- Preserved the `rc.69` assisted-ordering, role-limited onsite product-gift and customer-benefit separation behavior without changing business semantics.

## 1.0.0-rc.69 - 2026-08-12

- Restored fixed-table staff-assisted ordering for open table sessions in the normalized onsite workspace.
- Restored role-limited product gifts with a required reason, immutable audit evidence and server-authoritative approval resolution.
- Kept customer benefits out of onsite table actions so birthday, recall and daily customer-operation rights remain a separate business domain.
- Preserved one-use customer-benefit authorization while allowing an employee role limit to authorize separate eligible gift orders on the same table.
- Added mobile manager, API authorization, PostgreSQL concurrency, migration and TC regression coverage.
- Kept real payment, printer hardware and external messaging integrations outside this validation release's completion claim.

## 1.0.0-rc.68 - 2026-08-09

- Moved production staff presence heartbeats to normalized PostgreSQL leases so routine heartbeats and lightweight authentication no longer read, clone or rewrite the whole-store aggregate.
- Added one-pass presence hydration, bounded staff-directory caching and revision-preserving heartbeat coverage while keeping aggregate audit events for login, logout and real online-state transitions.
- Reused a single China-time formatter in hot projections, delayed noncritical initial heartbeat work and removed an extra aggregate read from reservation access.
- Coalesced repeated guest-session insight writes per anonymous visit while retaining database idempotency as the authoritative fallback.
- Added bounded normalized route latency metrics, database-pool and mutation-queue readiness details, reusable historical-log analysis and explicit runtime SLOs.
- Added a mandatory two-instance PostgreSQL performance job to CI, including route latency, event-loop, pool, queue and projection gates with retained raw evidence.
- Added a reusable function/performance testing method, TC/evidence templates and a machine-verified CI quality ledger bound to the exact commit and run id.
- Removed the unused iOS asset-regeneration dependency after its transitive toolchain retained unfixed advisories; the application dependency audit now reports zero vulnerabilities.
- Increased high-frequency mobile controls to a reliable touch size without expanding unrelated desktop information density.
- Split TC acceptance status from engineering coverage so external dependencies, field-validation work, partial implementations and known capability gaps cannot be presented as completed.
- Kept the release closed until full automated checks, independent quality review, immutable-image deployment and post-cutover metric evidence succeed; real payment, printing, weak-network and three-shift acceptance remain external gates.

## 1.0.0-rc.67 - 2026-08-09

- Preserved the independently approved `rc.66` fulfillment, role-isolation, inventory-permission and reservation behavior without additional business changes.
- Bypassed exhausted GitHub Actions temporary artifact storage for release tags by staging the immutable CI image bundle in a draft GitHub pre-release.
- Kept the release closed until the complete tag CI succeeds, then verified the SHA, image digest and archive checksum before publishing the pre-release.
- Retained Actions artifact uploads for non-tag workflows and preserved the existing Alibaba Cloud checksum, candidate health, cutover and rollback gates.

## 1.0.0-rc.66 - 2026-08-09

- Reduced production fulfillment to one maker action while preserving an explicit system auto-receipt marker instead of fabricating a manual start event.
- Reduced delivery to one employee “已送达” action that atomically records inferred pickup, confirmed delivery, linked service completion and immutable audit evidence.
- Isolated production and delivery queues by the employee's home role, active shift, workstation, skill and assignment; secondary management duties no longer turn a bartender into a store-wide delivery workbench.
- Prioritized exception and overdue work, the current employee's deliveries, eligible backup deliveries and production work using deadline-first ordering.
- Kept electronic KDS active when printing is queued or failed and added a duty-manager print-failure risk without claiming physical printer acceptance.
- Added separate personal permissions for receiving, counting, remakes and bottle storage in both the API and interface; a direct grant no longer expands into unrestricted inventory management.
- Separated formal reservations, arrived guests and seated history from walk-ins; staff-created walk-ins now use the table-opening flow instead of a synthetic reservation.
- Added an independent quality supervision gate, focused fulfillment acceptance cases, mobile role checks and explicit deployment, hardware and payment evidence boundaries; the candidate passed only after two rejected review rounds and a final request-trace correction.

## 1.0.0-rc.65 - 2026-08-08

- Added bounded in-process PostgreSQL mutation serialization so aggregate writes no longer exhaust the five-connection application pool during bursts.
- Reused a revision-matched verified aggregate state during serialized writes, avoiding a repeated full-state database read and parse on every mutation.
- Classified database backpressure as a temporary 503 response, typed high-frequency business rejections as explicit 4xx responses and client disconnects as warnings rather than system failures; unclassified defects remain error-level signals.
- Made repeated service completion and KDS completion from another device converge on the existing terminal state without duplicate events or fulfillment.
- Aligned the guest behavior database constraint with every application event type, including quick-select, recommendation-update and cart-abandonment events.
- Removed guest credentials from new QR query strings, exchanged sessions through POST bodies and added application plus Caddy access-log redaction.
- Refreshed the production dependency lock for patched `brace-expansion` and `fast-uri` releases identified by the GitHub Actions security gate.
- Added PostgreSQL queue, error classification, redaction, QR contract, event contract, semantic idempotency, browser and load regression coverage.

## 1.0.0-rc.64 - 2026-07-31

- Added configurable high-frequency navigation defaults for every role while preserving the complete permission-derived module set.
- Added optional employee-level navigation overrides for multi-role and exceptional assignments, with the employee override taking precedence over role defaults.
- Added explicit entry ordering, move-up, move-down and restore-default controls in the administrator master-data workspace.
- Kept role defaults inside the versioned configuration draft and publication flow while recording personal overrides through existing employee audit events.
- Rejected role and employee entry selections outside their effective permissions, removed stale selections when permissions change and limited visible high-frequency entries to four.
- Applied configured order consistently to desktop sidebars, mobile bottom navigation and role home shortcuts.
- Added contract, configuration-version, authorization, employee-audit, role-model and browser coverage for configurable navigation.

## 1.0.0-rc.63 - 2026-07-31

- Applied role-focused navigation to the desktop sidebar instead of limiting the simplification to the home page and mobile bottom bar.
- Kept home and each role's two to four primary modules visible while moving all other authorized modules into an explicit expandable section.
- Preserved full authorization and direct metric, task, voice and programmatic navigation to secondary modules.
- Automatically expanded secondary navigation when a low-frequency module became active and collapsed it again after returning to primary work.
- Hardened mobile drawer navigation so complete authorized modules remain reachable without repeated menu clicks or off-screen controls.
- Added desktop manager navigation regression coverage and shared browser helpers for primary and secondary role navigation.

## 1.0.0-rc.62 - 2026-07-31

- Separated each role's primary mobile navigation from its complete authorized module set so frequent work stays within two to four visible entries without removing legitimate access.
- Added a fixed role-aware mobile navigation bar with a compact overflow entry for infrequent authorized modules.
- Focused execution roles on their own occupied, reserved or attention-required tables while keeping other active and empty tables available through explicit expansion controls.
- Reduced mobile header, metric, action and empty-state height so the current task, responsible tables and support actions remain visible with less scrolling.
- Added dedicated stage, technical and marketing role profiles, navigation priorities and operational metrics.
- Hid inventory, payment and member-benefit controls that the signed-in employee cannot execute while retaining server-side permission enforcement.
- Corrected server responsibility metrics so assigned empty tables no longer inflate the active-table count.
- Added unit and browser regression coverage for role entry limits, mobile overflow, table focus and permission-specific control visibility.

## 1.0.0-rc.61 - 2026-07-31

- Required staff to select and confirm an open table before entering full-screen assisted ordering.
- Locked the confirmed table throughout ordering, blocked silent table switching and required the signed-in employee's PIN to exit before selecting another table.
- Cleared the unsubmitted cart and table selection after a verified exit, while allowing table-specific shortcuts to prefill but not bypass confirmation.
- Changed guest mood selections from service tasks into visit-scoped table context so staff can see the signal without receiving duplicate work.
- Added structured collaboration guidance and automatic reveal behavior when an employee action requires a manager or another role.
- Expanded customer behavior, unreasonable-request, simulated-payment and complex-refund regression evidence without allowing those requests to bypass price, gift, refund or authorization controls.
- Added browser coverage for table locking, PIN-protected reselection, complimentary ordering, payment handoff, responsive layouts and cross-role fulfillment.

## 1.0.0-rc.60 - 2026-07-30

- Added explicit “immediate payment” and “table tab” choices to staff-assisted ordering; table-tab orders enter fulfillment without creating a payment intent and remain collectible before table close.
- Added auditable refund outcomes for cancelling billed items, retaining fulfilled items as service recovery, or reopening the exact refunded receivable for a replacement payment.
- Linked replacement payments to their source refund, blocked duplicate active recollection, blocked table close until recollection succeeds and allowed a safe retry after a failed or expired recollection attempt.
- Preserved human refund approval, requester/approver separation, configured approval limits and provider or physical-POS confirmation requirements.
- Fixed quick-selection answers being scored correctly but then hidden by a price-midpoint comparison layout that kept the same product in the primary position.
- Made the highest rule-ranked eligible bundle the visible primary recommendation while retaining a lower-priced comparison when available.
- Limited the “more complete” role to an explicitly configured upgrade and labelled other higher-priced choices as alternatives instead of inventing an upgrade.
- Added production-like two-person recommendation coverage proving relaxed/refreshing and ritual/layered answers produce different primary products and comparison sets.
- Strengthened the guest browser flow to assert the rendered recommendation names change after materially different quick-selection answers.

## 1.0.0-rc.59 - 2026-07-30

- Made menu search immediately available on every guest ordering view, with a visually distinct search shortcut and global matching across product names, SKUs, categories, specifications, descriptions and tags.
- Added an optional one-tap opening scene for walk-in tables covering date, friends, brothers, besties, business and celebration.
- Persisted the selected scene as an immutable visit-scoped table-operation snapshot, exposed it to the guest session and used it together with party size in deterministic menu recommendation ranking.
- Extended the server-side AI `table.open` tool so natural commands such as “L01两位约会开台” preserve the same scene instead of bypassing recommendation context.
- Kept opening fully functional when staff skip the scene, retained the scene across table transfer through the table session and prevented previous-visit context from leaking into a reopened table.
- Replaced brittle browser assertions tied to retired product names with behavior-based recommendation, search and product-detail acceptance.

## 1.0.0-rc.58 - 2026-07-30

- Hid refund approval actions unless the current employee is not the requester, has approval permission and has a sufficient configured refund limit.
- Added explicit current-limit and eligible-approver guidance for refunds that exceed the signed-in employee's authority.
- Added regression coverage for requester separation, zero-limit administrators and sufficient-limit owners.
- Replaced a TypeScript parameter-property declaration in the hardware business error with equivalent explicit fields so strict TypeScript 6 production builds remain reproducible.

## 1.0.0-rc.57 - 2026-07-30

- Restored actionable refund review in the staging payment simulator while preserving requester/approver separation, approval limits and explicit human confirmation.
- Added clear pending-refund and eligible-approver guidance instead of generic quantity validation errors or silent unavailable actions.
- Prevented administrators without finance permissions from seeing or executing cash-collection actions in payment pages and AI plans.
- Classified cash collection slips as protected human finance workflows, including natural-language requests to create or generate them.
- Removed acknowledged reservation incidents from the active AI duty-manager warning and planning context while retaining them in handover records.
- Added browser and API regression coverage for administrator cash-command rejection, refund duplication, reservation resolution and role-aware payment controls.

## 1.0.0-rc.56 - 2026-07-29

- Rebuilt public reservation seating around proportional zone frames so floor-plan crops and table overlays remain aligned on mobile without horizontal scrolling.
- Corrected S01-S07 overlay identifiers and separated the indoor floor from the W01-W17 outdoor area.
- Added an indoor overview, a focused stage-side view and an outdoor view with compact density-aware status markers.
- Reduced reservation header and instruction height, kept table details and primary actions in the mobile viewport, and automatically revealed the selected table's availability, deposit and minimum-spend details.
- Extended 390x844 browser coverage for S-table visibility, indoor/outdoor isolation, map bounds and selected-table detail visibility.

## 1.0.0-rc.55 - 2026-07-29

- Replaced the public reservation form with a mobile-first three-step flow for date and party size, direct store assignment or self-selected seating, and final contact confirmation.
- Connected self-selected reservations to the official 61-table venue directory with live availability, occupied-table status, server-side collision protection and table release after cancellation.
- Added focused stage, indoor and outdoor map views, visible deposit and minimum-spend information, and fixed bottom actions without horizontal mobile overflow.
- Added manager task supervision actions for assisted completion, takeover and safe reassignment while preserving the original task, responsibility history and immutable audit events.
- Added database migration 021 for reservation assignment mode and requested-table projections, plus public-access, cross-client and manager-workflow regression coverage.

## 1.0.0-rc.54 - 2026-07-28

- Moved walk-in opening controls into the selected table area so employees choose party size and sales ownership without leaving the floor context.
- Kept employees on the live floor after a successful opening and automatically collapsed the completed selection.
- Separated store-wide management visibility from configured table-operating responsibility.
- Hid unassigned areas from the employee floor and enforced the same responsibility boundary for direct API and AI-assisted table openings.
- Updated shared menu-search browser acceptance to allow multiple relevant products while preserving exact specification search.

## 1.0.0-rc.53 - 2026-07-28

- Decoupled walk-in seating from public reservation-area preferences so formal venue tables can open even when their physical area is not a customer-selectable reservation option.
- Changed table capacity from a hard seating limit to an operational recommendation for walk-ins, reservations and waitlist guests.
- Added visible extra-seat feedback and immutable capacity, actual-party-size and extra-seat evidence to table-opening audits.
- Reset the suggested party size when employees switch tables to prevent the previous table's headcount from carrying into the next operation.

## 1.0.0-rc.52 - 2026-07-28

- Added configurable L0-L3 service workflows for zero-action guest context, one-tap quick service, two-step accountable tasks and controlled high-risk transactions.
- Added duplicate request merging, actual-completer evidence and safe backup or cross-area completion for configured low-risk services.
- Simplified table-context ordering, complimentary ordering, account access and busy-shift task presentation.
- Split fulfillment into ready-to-serve, made-to-order, service-only and no-fulfillment paths with combined completion and delivery for multi-role staff.
- Added normalized service and fulfillment projection fields plus migration 020.
- Retired I01-I03 and the legacy interactive area from runtime operations while retaining archived history for analysis.

## 1.0.0-rc.51 - 2026-07-28

- Restored the normal-order and complimentary-order controls as a consistent pair in staff-assisted ordering.
- Added explicit configuration guidance when an employee can see the complimentary-order control but lacks a valid personal authority.
- Extended known built-in M-BOX commerce authorities once so manager, supervisor and owner permissions no longer expire with the original seed shift.
- Preserved administrator-configured limits, product scopes, cumulative controls and later validity changes after the one-time migration.
- Allowed the system administrator to configure audited commerce authorities without granting payment or complimentary-order execution rights.
- Added browser coverage for 李艳, an authorized server and an unauthorized server, including the zero-payment complimentary workflow.

## 1.0.0-rc.50 - 2026-07-28

- Added the venue-owned 2026 floor plan and a configurable 61-table catalogue covering VIP, L, A, B, C, S, special and outdoor areas.
- Corrected the duplicated W5 and W10 labels in the supplied visual source to unique W06 and W11 table codes.
- Added a non-destructive layout migration that preserves occupied and reserved tables, retains legacy I tables until idle and expands staff area assignments.
- Integrated the previously unshipped configurable employee gift-policy controls and protected fullscreen staff-assisted ordering.
- Updated the service worker media policy and responsive layout presentation for the new floor-plan asset.

## 1.0.0-rc.49 - 2026-07-28

- Fixed configuration draft saves when legacy service types omit the optional guest-visibility field.
- Preserved the distinction between an omitted visibility setting and an explicit true or false value without introducing non-serializable runtime fields.
- Added a regression test that saves the same configuration shape used by live operations and verifies the complete runtime state remains PostgreSQL-serializable.

## 1.0.0-rc.48 - 2026-07-28

- Fixed the guest all-drinks view so category-compatible products remain visible even when legacy or imported records are missing a beverage-family value.
- Added deterministic beverage-family inference plus server-side validation that prevents new guest-visible drink products from being published without a specific drink type.
- Replaced the misleading empty menu shown for expired or revoked table sessions with a dedicated full-width rescan state.
- Constrained the guest ordering shell and menu workspace to the mobile viewport, with WeChat Android browser coverage for category changes and horizontal overflow.
- Made Playwright API and web ports configurable so concurrent worktrees can run isolated browser verification.

## 1.0.0-rc.47 - 2026-07-27

- Added an optional order-level fulfillment note to guest and staff-assisted ordering, with a 300-character server-side limit and idempotency conflict protection.
- Propagated one immutable note snapshot through the order, KDS tasks, delivery task, print jobs, cashier table account and guest order history.
- Highlighted important notes at every responsible handoff so bar, kitchen, runner, cashier and manager can see the same instruction without relying on verbal relay.
- Added integration coverage for guest ordering, staff-assisted ordering, KDS creation, print jobs and delivery task propagation.

## 1.0.0-rc.46 - 2026-07-27

- Added the customer menu sales path with three comparable tonight recommendations, optional quick selection, restrained shake discovery, normal category browsing, search and product details.
- Added a versioned 81-product V2/V3 menu catalog, real cocktail and bottle costs, conservative food/component cost caps and automatic bundle cost rollups.
- Added one-time catalog migration with SKU upsert, valid bundle references, audit evidence and protection for later administrator changes.
- Expanded bundle orders into auditable fulfillment component lines without double-counting customer revenue, discounts or performance attribution.
- Added guest recommendation behavior events for impressions, answers, reranking, product details, acceptance and cart abandonment.
- Improved menu and product administration, mobile quantity controls, combination presentation and customer/staff ordering layouts.

## 1.0.0-rc.45 - 2026-07-26

- Added permission-scoped conversational operations analytics for natural-language management queries without exposing unrestricted SQL.
- Added migration `018_analytics_query_foundation.sql` and normalized analytics indexes for business-day, table, product, customer and employee dimensions.
- Made high-frequency guest, reservation and waitlist actions respond immediately while preserving asynchronous submission, idempotency and failure recovery.
- Refined customer haptics so browsing and quantity changes remain quiet while deliberate service, order, song and payment confirmations use restrained feedback.
- Added release metadata gates that keep package, lockfile, release notes, changelog and Git tags aligned before a release can pass CI.
- Added tag-triggered CI and automatic GitHub pre-release creation after all checks, browser flows, database verification and container build succeed.

## 1.0.0-rc.1 - 2026-07-14

- Delivered configurable service SOPs, table responsibility routing, proactive not-ordered care, complaints, customer feedback, and SLA escalation.
- Delivered order/KDS/table ledger, configurable discount and gift authority, payment/refund evidence, physical POS reporting, member benefits, notifications, paid songs, reservations, inventory, and bottle storage.
- Added signed table QR sessions, production employee sessions, WeChat identity boundary, mini-program customer flows, and responsive PC/tablet/mobile operation surfaces.
- Added PostgreSQL migrations with forced RLS, CAS aggregate storage, immutable revision journal, migration checksums, backup/restore, non-root container, CI, metrics, and readiness probes.
- Added inventory consumption for managed sale and gift orders with transaction rollback and idempotent replay.

This is a release candidate for controlled staging and store shadow operation. Payment-provider live money tests, WeChat review, cloud TLS/PITR, external security assessment, formal master-data import, and store acceptance remain release gates.
