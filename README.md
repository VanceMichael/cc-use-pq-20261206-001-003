# 储能产品出口交运台

用 Node.js 22.16+（22.x）、TypeScript 和 SQLite 登记市场合同、可用库存、园区调拨、月台小时班、装运文件、客户签收和收款。示例使用独立的合成数据。合同中登记的检查要求和回执仅供本服务核对，不连接外部系统。

有预装依赖时，执行 `npm run build` 和 `npm start`。在其他机器准备依赖时可先执行 `npm ci`。服务默认绑定 `127.0.0.1:4173`，可用 `HOST` 和 `PORT` 修改。数据库路径使用 `EXPORT_DESK_DB`，默认当前目录的 `office.sqlite`。启动后 `GET /health` 检查服务及数据库。

通过 `EXPORT_DESK_ACCOUNTS` 指定仓库外的账号 JSON 文件。它是 `{id, role, token}` 的数组。岗位为 `sales`、`floor`、`dispatch`、`documents`、`customer` 和 `finance`，客户账号 ID 是业务合同里的客户号。每个岗位用独立、至少 24 字符的随机凭据。没有账号文件时本机可以做健康检查。

查询和办理通过 `Authorization: Bearer <token>` 校验岗位。POST 使用 UTF-8 JSON 和 `Idempotency-Key`。同一账号、接口、幂等键和请求体可以取得第一次办理回执，改变请求体返回冲突。时间为 Unix 毫秒，窗口含起点且不含终点，财务日按北京时间，币种金额以最小单位保存。为方便核对接口请求，测试文件中有实际的输入和整链断言。

| 工作岗位 | 常用办理 | 查询 |
| --- | --- | --- |
| 销售 | `/sales/products`、`/sales/agreements`、`/sales/orders`、`/sales/cancel` | `/sales/order?id`、`/sales/alternatives?id&until`、`/sales/chronicle?id` |
| 库区 | `/floor/receive`、`/floor/inspect`、`/floor/reserve`、`/floor/release`、`/floor/expire` | `/floor/lot?lot` |
| 园区调拨与质量复核 | `/floor/transfer`、`/floor/send`、`/floor/acquire`、`/floor/cancel-transfer`、`/floor/quarantine`、`/floor/lift` | `/floor/transfers?plant`、`/floor/quarantine?lot` |
| 月台调度 | `/dispatch/slots`、`/dispatch/suspend`、`/dispatch/waves`、`/dispatch/clear`、`/dispatch/reopen`、`/dispatch/abort`、`/dispatch/handover` | `/dispatch/window?plant&from&until`、`/dispatch/plan?plant`、`/dispatch/board?plant`、`/dispatch/wave?id` |
| 包装与文件 | `/dispatch/pack`、`/dispatch/weigh`、`/dispatch/unpack`（库区）、`/documents/register`、`/documents/retract` | `/dispatch/packing?id` |
| 运输 | `/dispatch/journey`、`/dispatch/track` | `/dispatch/carrier?carrier`、`/dispatch/transit-exceptions` |
| 收货客户 | `/customer/receive`、`/customer/acknowledge` | `/customer/shipment?id`、`/customer/order?id`、`/customer/account?from&until` |
| 财务 | `/finance/resolve`、`/finance/bills`、`/finance/cash`、`/finance/allocate-cash`、`/finance/unallocate-cash`、`/finance/revoke-cash` | `/finance/day?customer&currency&day`、`/finance/bill?id`、`/finance/balances?customer&currency`、`/finance/exposure`、`/finance/audit` |

订单用固定的市场和配置承诺。库区的短预留只有在检验合格、未转运或冻结时才创建。正式放行将月台窗口、在场货物、当前检验、包装及文件版本绑定成一个摘要。交运需要复核现场序列号和该摘要。开启运输路线后，末站完成交付才接受客户收件。交运生成应收，客户异常可由财务核准贷项。应收按发生日出清单，实收登记和清单冲款各有凭据。

执行 `npm test` 运行请求级测试，包括竞争最后一个序列号或月台位、隔日贷项、原清单固定、运输中断和重复调用。`npm run acceptance` 从入库到客户签收及签收清单冲款走完一次完整办理。
