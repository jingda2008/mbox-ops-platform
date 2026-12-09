import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { mediaAssetApiPlugin } from './media-asset-api.js'
import { StaffAccessDeniedError } from './staff-access-repository.js'
import { StaffSessionNotFoundError } from './staff-session-repository.js'
import { MediaAssetRepository } from './media-asset-repository.js'
import sharp from 'sharp'

const scope = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  storeId: '10000000-0000-4000-8000-000000000002',
}
const context = {
  scope,
  employeeId: '10000000-0000-4000-8000-000000000003',
  businessDate: '2026-08-22',
}
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')

describe('media asset API', () => {
  it('checks current permission before conditional 304 and avoids rereading image bytes',async()=>{
    const source=await sharp({create:{width:1000,height:700,channels:3,background:'#315d46'}}).png().toBuffer()
    const metadata=vi.spyOn(MediaAssetRepository.prototype,'staffMetadata').mockResolvedValue({mimeType:'image/png',sha256:'a'.repeat(64)})
    const bytes=vi.spyOn(MediaAssetRepository.prototype,'staffBytes').mockResolvedValue({mimeType:'image/png',bytes:source,sha256:'a'.repeat(64)})
    let allowed=true
    const app=await application(serviceMock(),{assertPermission:async()=>{if(!allowed)throw new StaffAccessDeniedError('denied')}})
    try{
      const url='/staff/media-assets/'+asset().publicId+'?size=thumbnail'
      const initial=await app.inject(url)
      expect(initial.statusCode).toBe(200);expect(initial.headers['cache-control']).toBe('private, no-cache')
      expect(initial.headers['server-timing']).toContain('media_auth')
      expect((await sharp(initial.rawPayload).metadata()).width).toBeLessThanOrEqual(320)
      const etag=String(initial.headers.etag)
      expect((await app.inject({url,headers:{'if-none-match':etag}})).statusCode).toBe(304)
      expect(bytes).toHaveBeenCalledTimes(1)
      allowed=false
      expect((await app.inject({url,headers:{'if-none-match':etag}})).statusCode).toBe(403)
      expect(metadata).toHaveBeenCalledTimes(2)
      expect(bytes).toHaveBeenCalledTimes(1)
    }finally{await app.close();metadata.mockRestore();bytes.mockRestore()}
  })
  it('serves an assisted product thumbnail only while product and actor are eligible', async () => {
    const product = '10000000-0000-4000-8000-0000000000ab'
    const link = vi.spyOn(MediaAssetRepository.prototype, 'isAssistedProductImage').mockResolvedValue(true)
    const metadata = vi.spyOn(MediaAssetRepository.prototype, 'staffMetadata').mockResolvedValue({mimeType:'image/png',sha256:'a'.repeat(64)})
    let allowed = true
    const app = await application(serviceMock(), { assertPermission: async (_, permission) => {
      if (permission !== 'order.create' || !allowed) throw new StaffAccessDeniedError('denied')
    } })
    const url = '/staff/media-assets/' + asset().publicId
    const headers = {'if-none-match': 'W/"'+'a'.repeat(64)+':thumbnail-v1"'}
    try {
      const thumbnail = url+'?size=thumbnail&productId='+product
      expect((await app.inject({url:thumbnail,headers})).statusCode).toBe(304)
      expect(link).toHaveBeenCalledWith(product,asset().publicId)
      link.mockResolvedValue(false)
      expect((await app.inject({url:thumbnail,headers})).statusCode).toBe(404)
      expect((await app.inject({url:url+'?productId='+product,headers})).statusCode).toBe(400)
      expect((await app.inject({url,headers})).statusCode).toBe(403)
      allowed=false
      expect((await app.inject({url:thumbnail,headers})).statusCode).toBe(403)
      expect(metadata).toHaveBeenCalledTimes(1)
    } finally { await app.close(); link.mockRestore(); metadata.mockRestore() }
  })
  it('passes purpose and keyset pagination to the service and validates bounds',async()=>{
    const service=serviceMock();service.list.mockResolvedValue(Array.from({length:3},(_,i)=>({...asset(),publicId:'MA'+String(i).padStart(32,'0')})))
    const app=await application(service)
    try{
      const response=await app.inject('/staff/media-assets?purpose=menu&limit=2&before='+asset().publicId)
      expect(response.statusCode).toBe(200);expect(response.json().data).toHaveLength(2)
      expect(response.json().meta.nextCursor).toBe('MA'+String(1).padStart(32,'0'))
      expect(service.list).toHaveBeenCalledWith(context,{purpose:'menu',limit:3,before:asset().publicId})
      for(const query of ['limit=0','limit=51','purpose=private','before=bad'])expect((await app.inject('/staff/media-assets?'+query)).statusCode).toBe(400)
    }finally{await app.close()}
  })
  it('returns 401 instead of a false image-service failure after session expiry', async () => {
    const service = serviceMock()
    const app = await application(
      service,
      { assertPermission: async () => undefined },
      async () => { throw new StaffSessionNotFoundError() },
    )
    const response = await app.inject({ method: 'GET', url: '/staff/media-assets' })
    expect(response.statusCode).toBe(401)
    expect(response.json().error.code).toBe('AUTH_REQUIRED')
    expect(service.list).not.toHaveBeenCalled()
    await app.close()
  })

  it('lets an activity manager read the image library required by the editor', async () => {
    const permissions: string[] = []
    const service = serviceMock()
    const app = await application(service, {
      assertPermission: async (_employeeId: string, permission: string) => {
        permissions.push(permission)
        if (permission === 'community.activity.view') throw new StaffAccessDeniedError('denied')
      },
    })
    const response = await app.inject({ method: 'GET', url: '/staff/media-assets' })
    expect(response.statusCode).toBe(200)
    expect(permissions).toEqual(['community.activity.view', 'community.activity.manage'])
    await app.close()
  })

  it('requires activity management permission and accepts only a bounded matching image payload', async () => {
    const permissions: string[] = []
    const service = serviceMock()
    const app = await application(service, {
      assertPermission: async (_employeeId: string, permission: string) => { permissions.push(permission) },
    })
    const response = await app.inject({
      method: 'POST', url: '/staff/media-assets', headers: { 'idempotency-key': 'media-upload-activity-cover-001' },
      payload: { purpose: 'community_activity', fileName: 'superhigh-cover.png', mimeType: 'image/png', base64: pngHeader },
    })
    expect(response.statusCode).toBe(201)
    expect(permissions).toEqual(['community.activity.manage'])
    expect(service.upload).toHaveBeenCalledWith(context, expect.objectContaining({
      purpose: 'community_activity', originalFileName: 'superhigh-cover.png', mimeType: 'image/png',
      bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), idempotencyKey: 'media-upload-activity-cover-001',
    }))
    await app.close()
  })

  it('lets the support-contact manager use only the QR image path needed by that page', async () => {
    const permissions: string[] = []
    const service = serviceMock()
    const app = await application(service, {
      assertPermission: async (_employeeId: string, permission: string) => {
        permissions.push(permission)
        if (permission !== 'customer.experience.feature.manage') throw new StaffAccessDeniedError(permission)
      },
    })

    const list = await app.inject({ method: 'GET', url: '/staff/media-assets' })
    const supportUpload = await app.inject({
      method: 'POST', url: '/staff/media-assets', headers: { 'idempotency-key': 'media-upload-support-qr-001' },
      payload: { purpose: 'support_contact', fileName: 'wecom.png', mimeType: 'image/png', base64: pngHeader },
    })
    const activityUpload = await app.inject({
      method: 'POST', url: '/staff/media-assets', headers: { 'idempotency-key': 'media-upload-activity-denied-001' },
      payload: { purpose: 'community_activity', fileName: 'activity.png', mimeType: 'image/png', base64: pngHeader },
    })

    expect(list.statusCode).toBe(200)
    expect(supportUpload.statusCode).toBe(201)
    expect(activityUpload.statusCode).toBe(403)
    expect(service.upload).toHaveBeenCalledTimes(1)
    expect(service.upload).toHaveBeenCalledWith(context, expect.objectContaining({ purpose: 'support_contact' }))
    expect(permissions).toContain('customer.experience.feature.manage')
    await app.close()
  })

  it('rejects mismatched bytes before any upload command and hides the library without view authority', async () => {
    const service = serviceMock()
    const app = await application(service, {
      assertPermission: async () => { throw new StaffAccessDeniedError('denied') },
    })
    const invalid = await app.inject({
      method: 'POST', url: '/staff/media-assets', headers: { 'idempotency-key': 'media-upload-invalid-001' },
      payload: { purpose: 'community_activity', fileName: 'not-a-png.png', mimeType: 'image/png', base64: Buffer.from('not png').toString('base64') },
    })
    expect(invalid.statusCode).toBe(403)
    expect(service.upload).not.toHaveBeenCalled()
    const list = await app.inject({ method: 'GET', url: '/staff/media-assets' })
    expect(list.statusCode).toBe(403)
    await app.close()
  })

  it('fails malformed image payloads closed before the service is called', async () => {
    const service = serviceMock()
    const app = await application(service)
    const response = await app.inject({
      method: 'POST', url: '/staff/media-assets', headers: { 'idempotency-key': 'media-upload-invalid-002' },
      payload: { purpose: 'community_activity', fileName: 'cover.png', mimeType: 'image/png', base64: '%%%%' },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('MEDIA_ASSET_INPUT_INVALID')
    expect(service.upload).not.toHaveBeenCalled()
    await app.close()
  })

  it('accepts exactly 200KB but rejects an image one byte above the shared limit', async () => {
    const service = serviceMock()
    const app = await application(service)
    const withinLimit = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(200 * 1024 - 8)]).toString('base64')
    const accepted = await app.inject({
      method: 'POST', url: '/staff/media-assets', headers: { 'idempotency-key': 'media-upload-200kb-accepted-001' },
      payload: { purpose: 'home_content', fileName: 'within-limit.png', mimeType: 'image/png', base64: withinLimit },
    })
    expect(accepted.statusCode).toBe(201)

    const aboveLimit = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(200 * 1024 + 1 - 8)]).toString('base64')
    const rejected = await app.inject({
      method: 'POST', url: '/staff/media-assets', headers: { 'idempotency-key': 'media-upload-200kb-rejected-001' },
      payload: { purpose: 'home_content', fileName: 'above-limit.png', mimeType: 'image/png', base64: aboveLimit },
    })
    expect(rejected.statusCode).toBe(400)
    expect(rejected.json().error.message).toBe('图片压缩后不能超过 200KB')
    expect(service.upload).toHaveBeenCalledTimes(1)
    await app.close()
  })
})

function serviceMock() {
  return {
    list: vi.fn(async () => [asset()]),
    upload: vi.fn(async () => ({ value: asset(), replayed: false })),
  }
}

function asset() {
  return {
    publicId: 'MA00000000000000000000000000000001', purpose: 'community_activity',
    originalFileName: 'superhigh-cover.png', mimeType: 'image/png', byteLength: 8,
    sha256: 'a'.repeat(64), publicUrl: '/api/public/media-assets/MA00000000000000000000000000000001',
    staffUrl: '/api/staff/media-assets/MA00000000000000000000000000000001', createdAt: '2026-08-22T00:00:00.000Z',
  }
}

async function application(
  service = serviceMock(),
  access = { assertPermission: async () => undefined },
  resolveStaffContext = () => context,
) {
  const app = Fastify()
  await app.register(mediaAssetApiPlugin, {
    transactions: { run: async (_scope, callback) => callback({ scope } as never) },
    service: service as never, resolveStaffContext, resolveScope: () => scope,
    createStaffAccessRepository: () => access,
  })
  return app
}
