# M-BOX repository working rules

## 页面生成与修改

- 设计、生成、重构或审查 M-BOX 页面、文案、导航、表单、弹层、样式及共享界面组件前，先读 [M-BOX 页面设计与交互规则](docs/mbox-page-design.md)。涉及具体平台时同时遵守该目录的 AGENTS.md。
- 先确定岗位或顾客、入口、对象、状态、主动作和完成结果。首屏优先任务，精简重复标题与默认日期，保留跨日、金额、风险及权限信息。员工端减少查找和重复输入，顾客端突出商品，结账清楚展示实付。
- 品牌绿采用带暖金反光的金属墨绿，香槟金只点缀选中标记和少量细节。手机优先单行切换，只强调选中段和主操作。去掉重复标题，保留必要工具和异常提示。改版要实测顶部、第一笔业务和按钮位置，不能靠缩小触控区节省空间。不要全局替换支付和业务状态色。按页面规则第四节与收银示例核对。
- 不借界面优化增加未经要求的功能或删减必要核对。交付时按规则第五节验证实际路径、窄屏、异常恢复和返回，说明未验证项。规则用于指导实现，不要把设计说明写进业务页面。

## Commercialization checklist

- Read `docs/commercialization-pending-checklist.md` before changing commercial behavior, releases, payments, inventory, recommendations, permissions, hardware integration, or operating acceptance.
- When development, tests, integration, deployment, or on-site acceptance changes the actual status of an item, update the checklist in the same work turn.
- Add newly discovered commercial risks to the checklist with a unique ID, priority, owner, target version, completion criteria, and evidence requirement.
- Do not mark an item complete based only on a visible page, local demo, simulated payment, AI response, or verbal confirmation.
- Every checklist update must refresh the Beijing-time `最后更新` value and append one row to `变更记录`.
- Do not remove completed or superseded items. Preserve history and link replacement decisions.
