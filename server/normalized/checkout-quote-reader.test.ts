import { afterEach, describe, expect, it, vi } from 'vitest'
import { readCheckoutQuote } from './checkout-quote-reader.js'
import { CustomerRepository } from './customer-repository.js'
import type { ScopedTransaction } from './transaction-runner.js'

function fixture(current = true, assisted = false, replaced = false) {
  vi.spyOn(CustomerRepository.prototype, 'resolveCanonical').mockResolvedValue(
    { id: 'canonical' } as Awaited<ReturnType<CustomerRepository['resolveCanonical']>>,
  )
  const quote = {
    id: 'quote', cart_id: 'cart', cart_generation: '2', cart_version: '7', table_session_id: 'table',
    subtotal_minor: '4000', discount_minor: '600', payable_minor: '3400', currency: 'CNY',
    expires_at: '2026-12-13T00:00:00Z', points_used: 6, current,
    request_key: assisted ? 'assisted-12345678-1234-1234-1234-123456789abc' : 'direct',
  }
  const query = vi.fn(async (sql: string, args: string[]) => {
    expect(args.slice(0, 2)).toEqual(['tenant', 'store'])
    if (sql.includes('FROM mbox.checkout_coupon_quotes q')) {
      expect(args).toEqual(['tenant', 'store', 'quote', 'canonical'])
      return { rows: [quote] }
    }
    if (sql.includes('assisted_points_proposals')) return { rows: replaced ? [] : [{}] }
    expect(sql).toContain('ORDER BY request_index')
    return { rows: [{request_index: 0, portion_id: 'one', standard_minor: '4000', discount_minor: '600'}] }
  })
  return {scope: {tenantId:'tenant', storeId:'store'}, query} as unknown as ScopedTransaction
}

describe('checkout quote shared read', () => {
  afterEach(() => { vi.restoreAllMocks() })
  it('retains canonical membership and amount units without granting authorization', async () => {
    const quote = await readCheckoutQuote(fixture(), 'quote', 'merged-customer')
    expect(quote).toMatchObject({
      current:true, customerId:'canonical', generation:2, version:7, subtotalMinor:4000,
      discountMinor:600, payableMinor:3400, pointsUsed:6, orderAuthorization:false,
      inventoryReserved:false, couponsReserved:false, assistedProposalReplaced:false,
      lines:[{requestIndex:0, portionId:'one', standardMinor:4000, discountMinor:600}],
    })
  })
  it.each([[false,false,false], [true,true,false], [true,false,true]])(
    'checks current=%s and replacement=%s before reporting current=%s',
    async (current, replaced, valid) => {
      expect(await readCheckoutQuote(fixture(current,true,replaced),'quote','customer'))
        .toMatchObject({ current:valid, assistedProposalReplaced:replaced })
    })
})
