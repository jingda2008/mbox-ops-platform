import type { MenuMetric, MenuReport } from '../../src/shared/menu-insights.js'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { PublicCustomerExperienceContext } from './customer-experience-service.js'
import type { ScopedPostgresTransactionRunner, ScopedTransaction } from './transaction-runner.js'

const shortcuts = {all:'全部', child_all:'分类内的全部', bundles:'套餐组合', recommendation:'推荐分类', guided:'帮我选', shake:'摇一摇', '@tickets':'门票快捷入口'}
const itemId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const category = /^[a-z0-9][a-z0-9_.-]{0,63}$/i

export async function saveMenuInsights(request: FastifyRequest, reply: FastifyReply,
  context: PublicCustomerExperienceContext, transactions: Pick<ScopedPostgresTransactionRunner, 'run'>) {
  const input = request.body as Record<string,unknown> | null
  const invalid = () => reply.code(400).send({error:{code:'INVALID_MENU_EVENTS'}})
  if (!input || typeof input.batchId !== 'string' || !/^[a-z0-9-]{12,64}$/.test(input.batchId)
    || !Array.isArray(input.events) || !input.events.length || input.events.length > 32) return invalid()
  const rows: {kind:string;key:string;age:number;pos:number}[] = []
  for (const item of input.events) {
    if (!item || typeof item.key !== 'string'
      || !(item.kind === 'tap' ? category.test(item.key)
        : item.kind === 'shortcut' ? Object.hasOwn(shortcuts,item.key)
        : ['view','detail','add','ticket_view','ticket_detail'].includes(item.kind) && itemId.test(item.key))
      || !Number.isInteger(item.age) || item.age < 0 || item.age > 30000) return invalid()
    rows.push({kind:item.kind, key:item.key, age:item.age, pos:rows.length+1})
  }
  const {tenantId, storeId} = context.scope
  await transactions.run(context.scope, async tx => {
    await tx.query("SET LOCAL lock_timeout='150ms'")
    // Resolve the category from the store's catalogue, never from a client-supplied label.
    await tx.query(`
      WITH incoming AS (
        SELECT e.*, now()-e.age*interval '1 millisecond' AS at_time
        FROM jsonb_to_recordset($5::jsonb) e(kind text,key text,age int,pos int)
      )
      INSERT INTO mbox.wechat_menu_events
        (tenant_id,store_id,visitor,batch_id,position,occurred_at,business_date,kind,category_code,parent_code,product_id,offer_id)
      SELECT s.tenant_id,s.id,sha256(convert_to(s.id::text||':'||$3::uuid::text,'UTF8')),$4,e.pos,e.at_time,
        $6::date,e.kind,
        CASE WHEN e.kind='shortcut' THEN '@shortcut:'||e.key
          WHEN t.id IS NOT NULL THEN coalesce(c.code,'@tickets')
          ELSE coalesce(c.code,'@other') END,
        c.parent_code,p.id,t.id
      FROM incoming e JOIN mbox.stores s ON s.tenant_id=$1 AND s.id=$2
      LEFT JOIN mbox.products p ON p.tenant_id=$1 AND p.store_id=$2 AND p.guest_visible
        AND p.id=CASE WHEN e.kind IN ('view','detail','add') THEN e.key::uuid END
      LEFT JOIN mbox.table_ticket_offers t ON t.tenant_id=$1 AND t.store_id=$2 AND t.status='published'
        AND t.id=CASE WHEN e.kind IN ('ticket_view','ticket_detail') THEN e.key::uuid END
      LEFT JOIN mbox.menu_categories c ON c.tenant_id=$1 AND c.store_id=$2
        AND c.code=CASE WHEN e.kind='tap' THEN e.key ELSE coalesce(p.category_code,t.category_code) END
      WHERE (c.guest_visible OR c.code IS NULL) AND
        (e.kind='shortcut' OR (e.kind='tap' AND c.code IS NOT NULL) OR p.id IS NOT NULL OR t.id IS NOT NULL)
      ON CONFLICT DO NOTHING`,[tenantId,storeId,context.customerId,input.batchId,JSON.stringify(rows),context.businessDate])
    await tx.query(`DELETE FROM mbox.wechat_menu_events WHERE ctid IN (
      SELECT ctid FROM mbox.wechat_menu_events WHERE tenant_id=$1 AND store_id=$2
      AND business_date < mbox.current_operating_business_date($1,$2)-29
      ORDER BY business_date LIMIT 128
    ) AND tenant_id=$1 AND store_id=$2`,[tenantId,storeId])
  })
  return reply.code(204).send()
}

export async function readMenuInsights(tx: ScopedTransaction, start: string, end: string): Promise<MenuReport> {
  const params = [tx.scope.tenantId,tx.scope.storeId,start,end]
  // Use the same product and ordering account within one business day. Never
  // infer another guest's purchase from a shared table or a client callback.
  const result = await tx.query<MenuMetric & {first_day:string|null}>(`
    WITH bounds AS (
      SELECT greatest($3::date,mbox.current_operating_business_date($1,$2)-29) AS lo,
        least($4::date,mbox.current_operating_business_date($1,$2)) AS hi
      FROM mbox.stores WHERE tenant_id=$1 AND id=$2
    ), events AS MATERIALIZED (
      SELECT e.* FROM mbox.wechat_menu_events e CROSS JOIN bounds b
      WHERE tenant_id=$1 AND store_id=$2 AND business_date BETWEEN b.lo AND b.hi
    ), purchases AS (
      SELECT sha256(convert_to(o.store_id::text||':'||o.created_by_customer_id::text,'UTF8')) AS visitor,
        'product' AS source, i.product_id AS item_id, o.created_at, o.business_date AS day
      FROM mbox.orders o JOIN mbox.order_items i ON (i.tenant_id,i.store_id,i.order_id)=(o.tenant_id,o.store_id,o.id)
      CROSS JOIN bounds b
      WHERE o.tenant_id=$1 AND o.store_id=$2 AND o.channel='guest_qr' AND o.created_by_customer_id IS NOT NULL
        AND o.status NOT IN ('cancelled','draft') AND o.payment_status='paid'
        AND i.parent_order_item_id IS NULL AND i.status<>'cancelled' AND i.total_amount_minor>0
        AND o.business_date BETWEEN b.lo AND b.hi
        AND EXISTS (SELECT 1 FROM events WHERE product_id=i.product_id AND kind='view')
      UNION ALL
      SELECT sha256(convert_to(r.store_id::text||':'||r.customer_id::text,'UTF8')),
        'ticket',tp.offer_id,r.registered_at,mbox.activity_purchase_business_date(r.tenant_id,r.store_id,r.registered_at)
      FROM mbox.table_ticket_purchases tp
      JOIN mbox.community_activity_registrations r ON (r.tenant_id,r.store_id,r.id)=(tp.tenant_id,tp.store_id,tp.registration_id)
      WHERE tp.tenant_id=$1 AND tp.store_id=$2 AND r.payment_status='paid'
        AND EXISTS (SELECT 1 FROM events WHERE offer_id=tp.offer_id AND kind='ticket_view')
        AND EXISTS (SELECT 1 FROM mbox.table_tickets t JOIN mbox.payments pay
          ON (pay.tenant_id,pay.store_id,pay.id)=(t.tenant_id,t.store_id,t.payment_id)
          WHERE (t.tenant_id,t.store_id,t.registration_id)=(tp.tenant_id,tp.store_id,tp.registration_id)
            AND pay.status='succeeded')
    ), latest AS (
      SELECT source,item_id,visitor,day,max(created_at) AS purchased FROM purchases GROUP BY 1,2,3,4
    ), expanded AS (
      SELECT e.*,k.dimension,k.code,p.purchased IS NOT NULL AS converted
      FROM events e CROSS JOIN LATERAL (VALUES
        ('category',CASE WHEN e.kind<>'shortcut' THEN e.category_code END),
        ('category',e.parent_code),
        ('shortcut',CASE WHEN e.kind='shortcut' THEN substr(e.category_code,length('@shortcut:')+1) END),
        ('product',e.product_id::text),('ticket',e.offer_id::text)
      ) k(dimension,code)
      LEFT JOIN latest p ON e.kind IN ('view','ticket_view') AND p.visitor=e.visitor
        AND p.source=CASE WHEN e.offer_id IS NULL THEN 'product' ELSE 'ticket' END
        AND p.item_id=coalesce(e.offer_id,e.product_id) AND p.day=e.business_date AND p.purchased>=e.occurred_at
      WHERE k.code IS NOT NULL
    ), totals AS (
      SELECT dimension,code,
        count(*) FILTER (WHERE (kind='tap' AND category_code=code) OR kind='shortcut'
          OR (dimension IN ('product','ticket') AND kind IN ('detail','ticket_detail')))::int AS taps,
        count(DISTINCT visitor) FILTER (WHERE (kind='tap' AND category_code=code) OR kind='shortcut'
          OR (dimension IN ('product','ticket') AND kind IN ('detail','ticket_detail')))::int AS visitors,
        count(DISTINCT visitor) FILTER (WHERE kind IN ('tap','shortcut','detail','ticket_detail')
          AND (dimension<>'category' OR kind='tap'))::int AS inclusive,
        count(DISTINCT visitor) FILTER (WHERE kind IN ('view','ticket_view'))::int AS viewers,
        count(DISTINCT visitor) FILTER (WHERE kind='add')::int AS added,
        count(DISTINCT visitor) FILTER (WHERE converted)::int AS converted
      FROM expanded GROUP BY dimension,code
    ), catalogue AS (
      SELECT 'category' AS dimension,'category' AS type,c.code,c.display_name AS name,c.parent_code AS parent,c.sort_order AS rank
      FROM mbox.menu_categories c WHERE tenant_id=$1 AND store_id=$2
        AND (c.guest_visible OR EXISTS(SELECT 1 FROM totals WHERE dimension='category' AND code=c.code))
      UNION ALL
      SELECT 'category','category',code,CASE code WHEN '@tickets' THEN '未分类门票' ELSE '其他商品' END,NULL,999
      FROM totals WHERE dimension='category' AND code IN ('@tickets','@other')
      UNION ALL
      SELECT 'shortcut','shortcut',key,value,NULL,0 FROM jsonb_each_text($5::jsonb)
      UNION ALL
      SELECT 'product',CASE WHEN p.product_kind='bundle' THEN 'bundle' ELSE 'product' END,p.id::text,p.name,
        coalesce(c.code,'@other'),p.menu_sort_order
      FROM mbox.products p LEFT JOIN mbox.menu_categories c
        ON (c.tenant_id,c.store_id,c.code)=(p.tenant_id,p.store_id,p.category_code)
      WHERE p.tenant_id=$1 AND p.store_id=$2 AND
        ((p.guest_visible AND p.status<>'inactive' AND coalesce(c.guest_visible,true) AND 'guest_qr'=ANY(p.allowed_channels))
        OR EXISTS (SELECT 1 FROM totals WHERE dimension='product' AND code=p.id::text))
      UNION ALL
      SELECT 'ticket','ticket',t.id::text,
        concat(t.name,' · ',to_char(a.starts_at AT TIME ZONE s.timezone,'YYYY-MM-DD HH24:MI'),' · ',ar.name,' v',t.version),
        coalesce(t.category_code,'@tickets'),0
      FROM mbox.table_ticket_offers t
      JOIN mbox.stores s ON (s.tenant_id,s.id)=(t.tenant_id,t.store_id)
      JOIN mbox.areas ar ON (ar.tenant_id,ar.store_id,ar.id)=(t.tenant_id,t.store_id,t.area_id)
      JOIN mbox.community_activities a ON (a.tenant_id,a.store_id,a.id)=(t.tenant_id,t.store_id,t.activity_id)
      WHERE t.tenant_id=$1 AND t.store_id=$2 AND t.status='published' AND
        (EXISTS (SELECT 1 FROM totals WHERE dimension='ticket' AND code=t.id::text)
        OR (a.status='published' AND a.visibility='public' AND a.ends_at>now()
          AND NOT EXISTS (SELECT 1 FROM mbox.table_ticket_offers newer
            WHERE (newer.tenant_id,newer.store_id,newer.activity_id,newer.area_id)=(t.tenant_id,t.store_id,t.activity_id,t.area_id)
            AND newer.version>t.version AND newer.status<>'draft')))
    )
    SELECT d.code,d.name,d.parent,d.type,coalesce(t.taps,0) taps,coalesce(t.visitors,0) visitors,
      coalesce(t.inclusive,0) inclusive,coalesce(t.viewers,0) viewers,coalesce(t.added,0) added,coalesce(t.converted,0) converted,
      (SELECT min(business_date)::text FROM events) AS first_day
    FROM catalogue d LEFT JOIN totals t USING(dimension,code)
    ORDER BY d.rank,d.name,d.code`,[...params,JSON.stringify(shortcuts)])
  const report:MenuReport={firstDay:result.rows[0]?.first_day??null,rows:[],items:[],shortcuts:[]}
  for(const {first_day:_,...row} of result.rows){
    if(row.type==='category') report.rows.push(row)
    else if(row.type==='shortcut') report.shortcuts.push(row)
    else report.items.push(row)
  }
  return report
}
