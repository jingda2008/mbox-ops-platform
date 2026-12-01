// $1/$2 scope the tenant and store, $3 is the canonical customer. Match the
// 32-link limit of mbox.canonical_customer_id when walking back to old identities.
export const canonicalCustomerFamilyCte = `WITH RECURSIVE family(id,root,depth) AS (
  SELECT id,id,0 FROM mbox.customers
  WHERE tenant_id=$1 AND store_id=$2 AND id=$3 AND merged_into_customer_id IS NULL
  UNION ALL
  SELECT child.id,parent.root,parent.depth+1 FROM family parent
  JOIN mbox.customers child ON child.merged_into_customer_id=parent.id
  WHERE child.tenant_id=$1 AND child.store_id=$2 AND parent.depth<32
)`

// Compute the canonical ID once per customer for reports that match multiple families.
export const storeCustomerFamiliesCte = `WITH family AS MATERIALIZED (
  SELECT id,CASE WHEN merged_into_customer_id IS NULL THEN id
    ELSE mbox.canonical_customer_id(tenant_id,store_id,id) END AS root
  FROM mbox.customers WHERE tenant_id=$1 AND store_id=$2
)`
