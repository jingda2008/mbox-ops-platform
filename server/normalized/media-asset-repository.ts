import type { ScopedTransaction } from './transaction-runner.js'

export type MediaPurpose = 'community_activity' | 'home_content' | 'menu' | 'performer' | 'support_contact'
export interface MediaAssetListOptions { purpose?: MediaPurpose; before?: string; limit?: number }

export interface MediaAssetView {
  publicId: string
  purpose: MediaPurpose
  originalFileName: string
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  byteLength: number
  sha256: string
  publicUrl: string
  staffUrl: string
  createdAt: string
}

interface AssetRow extends Record<string, unknown> {
  public_id: string
  purpose: MediaPurpose
  original_file_name: string
  mime_type: MediaAssetView['mimeType']
  byte_length: number
  sha256: string
  created_at: string
}

interface BytesRow extends AssetRow { bytes: Buffer }

export class MediaAssetRepository {
  constructor(private readonly transaction: ScopedTransaction) {}

  async list(options: Readonly<MediaAssetListOptions> = {}): Promise<MediaAssetView[]> {
    const result = await this.transaction.query<AssetRow>(`
      SELECT public_id,purpose,original_file_name,mime_type,byte_length,sha256,created_at::text
      FROM mbox.media_assets AS asset
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid
        AND ($3::text IS NULL OR purpose=$3)
        AND ($4::text IS NULL OR (asset.created_at,asset.id)<(
          SELECT cursor.created_at,cursor.id FROM mbox.media_assets AS cursor
          WHERE cursor.tenant_id=$1 AND cursor.store_id=$2 AND cursor.public_id=$4
        ))
      ORDER BY created_at DESC,id DESC
      LIMIT $5
    `, [this.transaction.scope.tenantId, this.transaction.scope.storeId, options.purpose ?? null, options.before ?? null, options.limit ?? 100])
    return result.rows.map(view)
  }

  async create(input: Readonly<{
    publicId: string
    purpose: MediaPurpose
    originalFileName: string
    mimeType: MediaAssetView['mimeType']
    bytes: Buffer
    sha256: string
    employeeId: string
  }>): Promise<{ asset: MediaAssetView; replayed: boolean }> {
    const inserted = await this.transaction.query<AssetRow>(`
      INSERT INTO mbox.media_assets(
        tenant_id,store_id,public_id,purpose,original_file_name,mime_type,
        byte_length,sha256,bytes,created_by_employee_id
      ) VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9::bytea,$10::uuid)
      ON CONFLICT(tenant_id,store_id,purpose,sha256) DO NOTHING
      RETURNING public_id,purpose,original_file_name,mime_type,byte_length,sha256,created_at::text
    `, [
      this.transaction.scope.tenantId,this.transaction.scope.storeId,input.publicId,input.purpose,
      input.originalFileName,input.mimeType,input.bytes.length,input.sha256,input.bytes,input.employeeId,
    ])
    if (inserted.rows[0] !== undefined) return { asset: view(inserted.rows[0]), replayed: false }
    const existing = await this.transaction.query<AssetRow>(`
      SELECT public_id,purpose,original_file_name,mime_type,byte_length,sha256,created_at::text
      FROM mbox.media_assets
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND purpose=$3 AND sha256=$4
    `, [this.transaction.scope.tenantId,this.transaction.scope.storeId,input.purpose,input.sha256])
    const row = existing.rows[0]
    if (row === undefined) throw new Error('图片上传结果无法确认')
    return { asset: view(row), replayed: true }
  }

  async isAssistedProductImage(productId: string, publicId: string): Promise<boolean> {
    const {tenantId, storeId} = this.transaction.scope
    const result = await this.transaction.query(`
      SELECT 1 FROM mbox.products product
      JOIN mbox.stores store ON (store.tenant_id,store.id)=(product.tenant_id,product.store_id)
      WHERE (product.tenant_id,product.store_id,product.id)=($1,$2,$3)
        AND product.status='active' AND 'staff_assisted'=ANY(product.allowed_channels)
        AND product.product_snapshot->>'imageUrl'='/api/public/media-assets/' || $4::text
        AND (SELECT price.amount_minor FROM mbox.product_prices price
          WHERE (price.tenant_id,price.store_id,price.product_id)=(product.tenant_id,product.store_id,product.id)
            AND price.price_type='standard' AND price.currency=store.currency
            AND price.valid_from<=statement_timestamp()
            AND (price.valid_until IS NULL OR price.valid_until>statement_timestamp())
          ORDER BY price.valid_from DESC,price.id DESC LIMIT 1)>0
    `, [tenantId, storeId, productId, publicId])
    return result.rowCount === 1
  }

  async publicBytes(publicId: string): Promise<{ mimeType: MediaAssetView['mimeType']; bytes: Buffer; sha256: string } | null> {
    const result = await this.transaction.query<BytesRow>(`
      SELECT asset.public_id,asset.purpose,asset.original_file_name,asset.mime_type,asset.byte_length,
        asset.sha256,asset.bytes,asset.created_at::text
      FROM mbox.media_assets AS asset
      WHERE asset.tenant_id=$1::uuid AND asset.store_id=$2::uuid AND asset.public_id=$3
        AND (
          EXISTS (
            SELECT 1 FROM mbox.community_activities AS activity
            WHERE activity.tenant_id=asset.tenant_id AND activity.store_id=asset.store_id
              AND activity.status IN ('published','full')
              AND activity.cover_url=('/api/public/media-assets/'||asset.public_id)
          ) OR EXISTS (
            SELECT 1 FROM mbox.member_content_cards AS card
            WHERE card.tenant_id=asset.tenant_id AND card.store_id=asset.store_id
              AND card.status='published'
              AND card.image_url=('/api/public/media-assets/'||asset.public_id)
          ) OR EXISTS (
            -- A menu image needs a published customer-menu reference. A card
            -- product can be visible to holders while guest_visible is false.
            -- Reuse the real holder/window rule, including simple cards whose
            -- existing rights survive closing new applications. Staff previews
            -- or an unissued draft alone never publish an image. This route
            -- serves only image bytes; menu and purchase authorization is intact.
            SELECT 1
            FROM mbox.products AS product
            LEFT JOIN mbox.menu_categories AS menu_category
              ON menu_category.tenant_id=product.tenant_id
             AND menu_category.store_id=product.store_id
             AND menu_category.code=product.category_code
            LEFT JOIN mbox.menu_categories AS parent_menu_category
              ON parent_menu_category.tenant_id=menu_category.tenant_id
             AND parent_menu_category.store_id=menu_category.store_id
             AND parent_menu_category.code=menu_category.parent_code
            WHERE product.tenant_id=asset.tenant_id
              AND product.store_id=asset.store_id
              AND product.product_snapshot->>'imageUrl'=('/api/public/media-assets/'||asset.public_id)
              AND product.status='active'
              AND (product.guest_visible=true OR EXISTS (
                SELECT 1
                FROM mbox.member_card_menu_items AS card_menu
                JOIN mbox.member_cards AS holder
                  ON holder.tenant_id=card_menu.tenant_id
                 AND holder.store_id=card_menu.store_id
                 AND holder.project_id=card_menu.project_id
                WHERE card_menu.tenant_id=product.tenant_id
                  AND card_menu.store_id=product.store_id
                  AND card_menu.product_id=product.id
                  AND card_menu.active AND card_menu.exclusive
                  AND holder.status='active'
                  AND holder.valid_from<=clock_timestamp()
                  AND (holder.valid_until IS NULL OR holder.valid_until>clock_timestamp())
                  AND mbox.customer_has_card_menu_item(
                    product.tenant_id,product.store_id,product.id,holder.customer_id
                  )
              ))
              AND 'guest_qr'=ANY(product.allowed_channels)
              AND (menu_category.id IS NULL OR (
                menu_category.guest_visible=true
                AND (parent_menu_category.id IS NULL OR parent_menu_category.guest_visible=true)
              ))
          )
        )
    `, [this.transaction.scope.tenantId,this.transaction.scope.storeId,publicId])
    const row = result.rows[0]
    return row === undefined ? null : { mimeType: row.mime_type, bytes: row.bytes, sha256: row.sha256 }
  }

  async staffBytes(publicId: string): Promise<{ mimeType: MediaAssetView['mimeType']; bytes: Buffer; sha256: string } | null> {
    const result = await this.transaction.query<BytesRow>(`
      SELECT public_id,purpose,original_file_name,mime_type,byte_length,sha256,bytes,created_at::text
      FROM mbox.media_assets
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND public_id=$3
    `, [this.transaction.scope.tenantId,this.transaction.scope.storeId,publicId])
    const row = result.rows[0]
    return row === undefined ? null : { mimeType: row.mime_type, bytes: row.bytes, sha256: row.sha256 }
  }

  async staffMetadata(publicId: string): Promise<{ mimeType: MediaAssetView['mimeType']; sha256: string } | null> {
    const result = await this.transaction.query<{mime_type:MediaAssetView['mimeType'];sha256:string}>(
      'SELECT mime_type,sha256 FROM mbox.media_assets WHERE tenant_id=$1 AND store_id=$2 AND public_id=$3',
      [this.transaction.scope.tenantId,this.transaction.scope.storeId,publicId],
    )
    const row=result.rows[0]
    return row ? {mimeType:row.mime_type,sha256:row.sha256} : null
  }
}

function view(row: AssetRow): MediaAssetView {
  return {
    publicId: row.public_id,purpose: row.purpose,originalFileName: row.original_file_name,
    mimeType: row.mime_type,byteLength: row.byte_length,sha256: row.sha256,
    publicUrl: `/api/public/media-assets/${row.public_id}`,
    staffUrl: `/api/staff/media-assets/${row.public_id}`,
    createdAt: row.created_at,
  }
}
