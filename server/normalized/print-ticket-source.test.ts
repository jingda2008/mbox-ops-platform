import { describe, expect, it, vi } from 'vitest'
import { HardwareRepository } from './hardware-repository.js'
import { PrintTicketSourceRepository } from './print-ticket-source.js'

const scope = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  storeId: '20000000-0000-4000-8000-000000000001',
}

describe('PrintTicketSourceRepository', () => {
  it('reads committed order, table-session and item facts before deciding whether a production ticket has a route', async () => {
    const queries: string[] = []
    const repository = new PrintTicketSourceRepository({
      scope,
      query: async (text) => {
        if(text.includes('to_regclass'))return {rows:[{present:false}],rowCount:1}
        queries.push(text)
        if(text.includes('FROM mbox.item_receivable_adjustment_facts'))return {rowCount:1,rows:[{amount:'0',tab:'0'}]}
        if (text.includes('FROM mbox.orders AS ordering')) {
          return {
            rowCount: 1,
            rows: [{
              order_id: '30000000-0000-4000-8000-000000000001',
              production_allowed:true, unpaid_tab_due:'22400', order_public_id: 'order-print-source-0001', order_note: '与首轮酒水同步',
              total_amount_minor: '22400', discount_amount_minor: '0', currency: 'CNY', payment_status: 'unpaid',
              table_code: 'V08', guest_count: 3, business_date: '2026-08-22',
              submitted_at: '2026-08-22T14:00:00.000Z',
            }],
          }
        }
        if (text.includes('FROM mbox.order_items AS item')) {
          return {
            rowCount: 1,
            rows: [{
              item_id: '40000000-0000-4000-8000-000000000001', parent_order_item_id: null,
              quantity: 2, total_amount_minor: '17600', fulfillment_station: 'bar',
              product_snapshot: { name: '金汤力', categoryCode: 'cocktail', productKind: 'single' },
              note: '少冰',
            }],
          }
        }
        if (text.includes('FROM mbox.order_item_quantity_units unit')) return { rowCount: 0, rows: [] }
        if (text.includes('FROM mbox.printer_routes AS route')) return { rowCount: 0, rows: [] }
        throw new Error('unexpected query')
      },
    })

    await expect(repository.materializeOrderProduction(
      '50000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000001',
    )).resolves.toEqual([])

    expect(queries.join('\n')).toContain('session.guest_count')
    expect(queries.join('\n')).toContain('venue_table.code AS table_code')
    expect(queries.join('\n')).toContain('item.product_snapshot')
    expect(queries.join('\n')).not.toContain('SELECT *')
  })

  it('prints the remaining quantities once per product, preparation, bundle parent and route', async () => {
    const item = {
      product_id: 'white-beer', product_snapshot: { name: '1664白啤', code: 'pijiu7' },
      parent_order_item_id: null, fulfillment_station: 'bar', quantity: 1,
      total_amount_minor: 0, note: null,
    }
    const beer = Array.from({ length: 12 }, (_, i) => ({ ...item, item_id: String(i) }))
    const rows = [
      ...beer,
      { ...item, item_id: 'held' },
      { ...item, item_id: 'ice', quantity: 4, note: '加冰' },
      { ...item, item_id: 'other-product', product_id: 'other-beer' },
      { ...item, item_id: 'large', product_snapshot: { ...item.product_snapshot, size: '大杯' } },
      { ...item, item_id: 'bundle', parent_order_item_id: 'set-A' },
      { ...item, item_id: 'k1', fulfillment_station: 'kitchen', quantity: 999 },
      { ...item, item_id: 'k2', fulfillment_station: 'kitchen', quantity: 3 },
    ]
    const repository = new PrintTicketSourceRepository({
      scope,
      query: async (sql) => {
        if (sql.includes('to_regclass')) return { rowCount: 1, rows: [{ present: false }] }
        if (sql.includes('FROM mbox.orders AS ordering')) return { rowCount: 1, rows: [{
          order_public_id: 'order-vip12', order_status: 'submitted', production_allowed: true,
          order_note: null, total_amount_minor: 0, discount_amount_minor: 0, currency: 'CNY', table_code: 'VIP12',
          guest_count: 3, business_date: '2026-12-04', submitted_at: '2026-12-04T13:32:13Z',
        }] }
        if (sql.includes('FROM mbox.item_receivable_adjustment_facts')) return { rowCount: 1, rows: [{ amount: '0', tab: '0' }] }
        if (sql.includes('FROM mbox.order_items AS item')) return { rowCount: rows.length, rows }
        if (sql.includes('FROM mbox.order_item_quantity_units unit')) return { rowCount: 2, rows: [
          { order_item_id: 'held', quantity: 0 }, { order_item_id: 'ice', quantity: 2 },
        ] }
        if (sql.includes('FROM mbox.printer_routes AS route')) return { rowCount: 1, rows: [{ product_category_code: null }] }
        throw new Error('unexpected query: ' + sql)
      },
    })
    const capture = vi.spyOn(HardwareRepository.prototype, 'materializeFromOutbox').mockResolvedValue([])
    try {
      await repository.materializeOrderProduction('event', 'order')
      expect(capture.mock.calls.map(([job]) => job.stationCode)).toEqual(['bar', 'kitchen'])
      const [bar, kitchen] = capture.mock.calls.map(([job]) => job.printSnapshot.lines)
      expect(bar).toEqual([
        expect.objectContaining({ name: '1664白啤', quantity: 12, note: null }),
        expect.objectContaining({ quantity: 2, note: '加冰' }),
        ...Array.from({ length: 3 }, () => expect.objectContaining({ quantity: 1, note: null })),
      ])
      expect(kitchen).toMatchObject([{ quantity: 999 }, { quantity: 3 }])
      capture.mockClear()
      rows.splice(0, rows.length, ...Array.from({ length: 61 }, (_, i) => ({
        ...item, item_id: String(i), product_id: 'beer-' + i, note: '做法 ' + i,
      })))
      await repository.materializeOrderProduction('event', 'order')
      const pages = capture.mock.calls.map(([job]) => job)
      expect(pages.map(job => job.sourceReference)).toEqual(['order-vip12:bar:default', 'order-vip12:bar:default:page2'])
      expect(pages.map(job => (job.printSnapshot.lines as unknown[]).length)).toEqual([60, 1])
      expect(pages[1]!.printSnapshot.subtitle).toContain('第2/2页')
    } finally {
      capture.mockRestore()
    }
  })

  it('creates a payment voucher from one succeeded payment, without pretending a split or re-collection payment is the whole bill', async () => {
    const queries: string[] = []
    const repository = new PrintTicketSourceRepository({
      scope,
      query: async (text) => {
        if(text.includes('to_regclass'))return {rows:[{present:false}],rowCount:1}
        queries.push(text)
        if(text.includes('FROM mbox.item_receivable_adjustment_facts'))return {rowCount:1,rows:[{amount:'0',tab:'0'}]}
        if (text.includes('FROM mbox.payments AS payment')) {
          return {
            rowCount: 1,
            rows: [{
              order_id: '30000000-0000-4000-8000-000000000001',
              order_public_id: 'order-print-source-0001', order_note: null,
              total_amount_minor: '22400', discount_amount_minor: '0', currency: 'CNY', payment_status: 'partially_refunded',
              table_code: 'V08', guest_count: 3, business_date: '2026-08-22',
              submitted_at: '2026-08-22T14:00:00.000Z',
              payment_id: '50000000-0000-4000-8000-000000000001',
              payment_public_id: 'payment-recollect-0001', payment_provider: 'postar', payment_method: 'native_qr',
              payment_amount_minor: '6800', payment_status_value: 'succeeded',
              succeeded_at: '2026-08-22T14:06:00.000Z', settled_payment_count: '2', settled_amount_minor: '15600',
            }],
          }
        }
        if(text.includes('SELECT payable_kind FROM mbox.payments'))return {rowCount:1,rows:[{payable_kind:'order'}]}
        if (text.includes('FROM mbox.order_items AS item')) {
          const item = { product_id: 'beer', product_snapshot: { name: '白啤' }, quantity: 1,
            parent_order_item_id: null, fulfillment_station: 'bar', note: null, unit_price_minor: 6800 }
          const rows = [6800, 6800, 4800, 4000].map((price, index) => ({ ...item, item_id: String(index), total_amount_minor: price }))
          return { rowCount: rows.length, rows }
        }
        if (text.includes('FROM mbox.printer_routes AS route')) return { rowCount: 1, rows: [{ active: true }] }
        throw new Error('unexpected query')
      },
    })

    const capture = vi.spyOn(HardwareRepository.prototype, 'materializeFromOutbox').mockResolvedValue([])
    try {
      await repository.materializeCashierPayment('event', 'payment')
      const snapshot = capture.mock.calls[0]![0].printSnapshot
      expect(snapshot.totalAmountMinor).toBe(6800)
      expect(snapshot.lines).toMatchObject([
        { name: '白啤', quantity: 2, unitAmountMinor: 6800, totalAmountMinor: 13600 },
        { name: '白啤', quantity: 1, totalAmountMinor: 4800 }, { name: '白啤', quantity: 1, totalAmountMinor: 4000 },
        { name: '订单应付 · order-print-source-0001', quantity: 1, totalAmountMinor: 22400 },
        { name: '本次实际收款', quantity: 1, totalAmountMinor: 6800 },
      ])
    } finally {
      capture.mockRestore()
    }

    expect(queries.join('\n')).toContain('payment.status AS payment_status_value')
    expect(queries.join('\n')).toContain('FROM mbox.order_items AS item')
  })

  it('uses committed activity payment facts for a cashier voucher without loading attendee contact data', async () => {
    const queries: string[] = []
    const repository = new PrintTicketSourceRepository({
      scope,
      query: async (text) => {
        if(text.includes('to_regclass'))return {rows:[{present:false}],rowCount:1}
        queries.push(text)
        if(text.includes('FROM mbox.item_receivable_adjustment_facts'))return {rowCount:1,rows:[{amount:'0',tab:'0'}]}
        if (text.includes('FROM mbox.payments payment') && text.includes('community_activity_registrations')) {
          return {
            rowCount: 1,
            rows: [{
              payment_id: '50000000-0000-4000-8000-000000000001',
              payment_public_id: 'activity-payment-print-0001', payment_provider: 'physical_pos', payment_method: 'card',
              payment_amount_minor: '12800', payment_status_value: 'succeeded',
              succeeded_at: '2026-08-25T12:00:00.000Z', business_date: '2026-08-25',
              activity_public_id: 'activity-print-0001', activity_title: '晚风鸡尾酒课',
              registration_public_id: 'registration-print-0001', party_size: 2, currency: 'CNY',
            }],
          }
        }
        if (text.includes('FROM mbox.printer_routes AS route')) return { rowCount: 1, rows: [{ active: false }] }
        throw new Error('unexpected query')
      },
    })

    await expect(repository.materializeActivityCashierPayment(
      '50000000-0000-4000-8000-000000000002',
      '50000000-0000-4000-8000-000000000001',
    )).resolves.toEqual([])

    const sql = queries.join('\n')
    expect(sql).toContain("payment.payable_kind='activity_registration'")
    expect(sql).toContain('activity.title AS activity_title')
    expect(sql).not.toContain('contact_snapshot')
    expect(sql).not.toContain('mbox.customer_verified_contacts')
    expect(sql).not.toContain('mbox.customer_memberships')
  })
})
