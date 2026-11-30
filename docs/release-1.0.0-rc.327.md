# 门店后台 1.0.0-rc.327

本候选更新员工网页经营报表、会员查询与收货页面，优化顾客点单及订单历史读取。经营来源筛选和翻页独立加载，保留营业日、原单分摊、负数和成本权限。180 笔跨日费用的隔离数据对照中，月报翻页中位数从 45.4 ms 降到 28.2 ms。该数字来自本机隔离数据库。

数据库从 schema 386 升到 387，新建门店订单、顾客订单及采购收货三个分页索引。升级前核验备份；回退上一应用时保留新增索引。配套微信开发版为 1.0.0-rc.326-ui.1，上传快照为 `c61c66105fa9eccd61c2433e32945b3b39a4675b`。顾客微信正式版及门店真机验收独立记录。

## 候选发布与部署前验证

[PR #520](https://github.com/jingda2008/mbox-ops-platform/pull/520) 已合入主干，发布提交为 `daffaf3331edd6a80d13684d9a420d5df018e1f7`。[标签 CI](https://github.com/jingda2008/mbox-ops-platform/actions/runs/46397558115) 与[发布流水线](https://github.com/jingda2008/mbox-ops-platform/actions/runs/46397558118)通过，[候选包](https://github.com/jingda2008/mbox-ops-platform/releases/tag/v1.0.0-rc.327)已发布。

2026-11-30 18:54 北京时间，标准部署预检核对了镜像、目标主机及三次 TLS 就绪探测，结果为 `dry_run=verified`。当时门店运营机仍运行 rc.326、schema 386。支付机带有应用退役标记，仅承担中继。商业验收阻断见本版 TC 报告，生产切流和微信公众发布另行记录。
