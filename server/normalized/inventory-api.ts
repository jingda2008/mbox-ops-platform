import {z} from 'zod';
import {nativePhysicalExecutor, NativePhysicalNotCommittedError} from './native-physical-command.js';
import {InventoryWasteRepository} from './inventory-waste-repository.js';
import type {WasteResult} from '../../src/shared/inventory-waste.js';
import { createHash, randomUUID } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type {
  CommandExecution,
  JsonCodec,
  JsonObject,
  JsonValue,
  NormalizedCommandExecutor,
} from "./command-executor.js";
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyRecordError,
  hashRequestFingerprint,
} from "./command-executor.js";
import type {
  InventoryDashboard,
  InventoryQueryService,
} from "./inventory-query-service.js";
import { assertInventoryPermission, readActiveRecipe } from './inventory-query-service.js';
import type {
  CreateInventoryItemInput,
  CreatePurchaseReceiptInput,
  InventoryItemRecord,
  PurchaseReceiptLineInput,
  PurchaseReceiptRecord,
  ReplaceRecipeInput,
  StockCountLineInput,
  StockCountRecord,
  StoredBottleRecord,
  AppliedRecipeCost,
} from "./inventory-repository.js";
import {
  InsufficientInventoryError,
  InventoryConflictError,
  InventoryNotFoundError,
  InventoryRepository,
} from "./inventory-repository.js";
import type { NormalizedOperationsRequestContext } from "./normalized-operations-api.js";
import {
  NormalizedAuthenticationRequiredError,
  NormalizedStoreUnavailableError,
  TrustedStoreScopeError,
} from "./normalized-request-context.js";
import {
  StaffAccessDeniedError,
  StaffAccessRepository,
  StaffNotFoundError,
} from "./staff-access-repository.js";
import type { ScopedTransaction, ScopedPostgresTransactionRunner } from "./transaction-runner.js";
import { isLiquidInventoryCategory } from '../../src/shared/inventory-unit-policy.js';

export interface InventoryApiOptions {
  nativeProtocol?: boolean;
  transactions: Pick<ScopedPostgresTransactionRunner, 'run'>;
  commands: Pick<NormalizedCommandExecutor, "execute">;
  query: Pick<InventoryQueryService, "getDashboard" | "getRecipeItems" | "getActiveRecipe" | "getRecipeCostPreview" | "getStockCounts" | "getWasteRequests">;
  resolveContext(
    request: FastifyRequest,
  ):
    | Promise<NormalizedOperationsRequestContext>
    | NormalizedOperationsRequestContext;
  createInventoryRepository?(
    transaction: ScopedTransaction,
  ): InventoryRepository;
  createStaffAccessRepository?(
    transaction: ScopedTransaction,
  ): StaffAccessRepository;
  createPublicId?(kind: "receipt" | "stock-count" | "stored-bottle"): string;
}

interface ReceiveAndPublishProductResult {
  id: string;
  receiptPublicId: string;
  receiptStatus: "received";
  productId: string;
  productName: string;
  productStatus: "active";
  salesSpecificationType: string;
  publishedAt: string;
  recipeCostVersionId: string;
  costAmountMinor: number;
  standardPriceMinor: number;
  grossProfitMinor: number;
}

interface ReceiveAndPublishPreviewResult {
  id: string;
  receiptId: string;
  productId: string;
  productName: string;
  salesSpecificationType: string;
  recipeId: string;
  recipeVersion: number;
  yieldQuantity: number;
  costAmountMinor: number;
  standardPriceMinor: number;
  grossProfitMinor: number;
  marginBasisPoints: number;
  sellableServings: number;
  guestVisible: boolean;
  allowedChannels: string[];
  components: Array<{
    inventoryItemId: string;
    itemName: string;
    baseUnit: string;
    totalAvailableAfterReceipt: string;
    incomingQuantity: string;
    perServingDeduction: string;
    sourceUnitCostMinor: string;
    perServingCostMinor: string;
  }>;
}

interface PublishProductRow extends Record<string, unknown> {
  id: string;
  name: string;
  status: string;
  product_kind: string;
  sales_specification_type: string;
  inventory_control_mode: string;
  guest_visible: boolean;
  allowed_channels: string[];
  cost_amount_minor: string | null;
  recipe_cost_version_id: string | null;
  has_price: boolean;
  updated_at: string;
}

interface PublishRecipeRow extends Record<string, unknown> {
  id: string;
  yield_quantity: number;
  component_count: string;
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const decimalPattern = /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/;

export const inventoryApiPlugin: FastifyPluginAsync<
  InventoryApiOptions
> = async (app, options) => {
  if (!options.nativeProtocol) {
    await app.register(inventoryApiPlugin, {...options, nativeProtocol: true, prefix: '/native'});
  }
  if (options.nativeProtocol) {
    // Only explicitly delivered native workflows opt into the durable protocol.
    // Bottle and other undelivered web routes keep their
    // original contract; registering this plugin must not expose aliases for them.
    const reads=new Set(['/inventory/setup','/inventory/receipts/:receiptId/publish-options','/inventory/receipts/:receiptId/receive-and-publish-preview','/inventory/products/:productId/recipe','/inventory/products/:productId/recipe-cost','/inventory','/inventory/scan','/inventory/stock-counts','/inventory/waste-requests']);
    const writes=new Set(['/inventory/items','/inventory/items/:itemId','/inventory/items/:itemId/barcodes','/inventory/products/:productId/recipe','/inventory/items/:itemId/cost-corrections','/inventory/receipts','/inventory/receipts/:receiptId/receive',
      '/inventory/stock-count-submissions','/inventory/stock-counts/:countId/approve',
      '/inventory/stock-counts/:countId/reject','/inventory/items/:itemId/waste',
      '/inventory/waste-requests/:requestId/approve','/inventory/waste-requests/:requestId/reject','/inventory/receipts/:receiptId/receive-and-publish']);
    app.addHook('preHandler',async(request,reply)=>{
      const route=request.routeOptions.url?.split('/native').pop() ?? '';
      const supported=(request.method==='GET'||request.method==='HEAD')?reads.has(route):request.method==='POST'&&writes.has(route);
      if(!supported)return reply.code(404).send({error:{code:'NATIVE_INVENTORY_UNSUPPORTED',message:'此库存功能尚未提供原生接口'}});
    });
    app.get('/inventory/setup', async (request, reply) => handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      const data = await options.transactions.run(context.scope, async tx => {
        await (options.createStaffAccessRepository?.(tx) ?? new StaffAccessRepository(tx))
          .assertPermission(context.employeeId, 'inventory.manage');
        const items = await tx.query(`SELECT item.id,item.sku,item.name,
          item.item_type AS "itemType",item.base_unit AS "baseUnit",item.category_code AS "categoryCode",
          item.low_stock_threshold::text AS "lowStockThreshold",item.whole_unit_count AS "wholeUnitCount",
          item.reasonable_waste_quantity::text AS "reasonableWasteQuantity",item.package_volume_ml::text AS "packageVolumeMl",
          item.status,item.updated_at::text AS "updatedAt",
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',barcode.id,'code',barcode.code,
            'codeType',barcode.code_type,'packageQuantity',barcode.package_quantity::text) ORDER BY barcode.code)
            FROM mbox.inventory_barcodes barcode WHERE barcode.tenant_id=item.tenant_id
              AND barcode.store_id=item.store_id AND barcode.inventory_item_id=item.id),'[]'::jsonb) AS barcodes
          FROM mbox.inventory_items item WHERE item.tenant_id=$1 AND item.store_id=$2 AND item.status='active'
          ORDER BY item.category_code,item.name,item.id`, [context.scope.tenantId,context.scope.storeId]);
        return {nativeInventorySetupProtocol:1,currentEmployeeId:context.employeeId,items:items.rows};
      }, {readOnly:true,isolation:'repeatable-read'});
      return reply.send({data});
    }));
    app.get<{Params:{receiptId:string}}>('/inventory/receipts/:receiptId/publish-options', async (request,reply) => handleRoute(reply,async()=>{
      const context=await options.resolveContext(request),receiptId=readUuid(request.params.receiptId,'receiptId');
      const data=await options.transactions.run(context.scope,async tx=>{
        await assertNativePublishAccess(options,tx,context.employeeId);
        const receipt=(await tx.query(`SELECT id,public_id AS "publicId",status,currency FROM mbox.purchase_receipts
          WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,[context.scope.tenantId,context.scope.storeId,receiptId])).rows[0];
        if(!receipt)throw new InventoryNotFoundError('purchase receipt',receiptId);
        if(!['draft','received'].includes(String(receipt.status))||receipt.currency!=='CNY')throw new InventoryConflictError('只能对待收货或已收货的人民币采购单核对发布');
        const products=await tx.query(`SELECT DISTINCT product.id,product.name FROM mbox.products product
          JOIN mbox.recipes recipe ON recipe.tenant_id=product.tenant_id AND recipe.store_id=product.store_id
            AND recipe.product_id=product.id AND recipe.status='active' AND recipe.effective_at<=clock_timestamp()
          JOIN mbox.recipe_items component ON component.tenant_id=recipe.tenant_id AND component.store_id=recipe.store_id AND component.recipe_id=recipe.id
          JOIN mbox.purchase_receipt_lines line ON line.tenant_id=component.tenant_id AND line.store_id=component.store_id
            AND line.inventory_item_id=component.inventory_item_id AND line.receipt_id=$3
          WHERE product.tenant_id=$1 AND product.store_id=$2 AND product.product_kind='single'
            AND product.inventory_control_mode='tracked' ORDER BY product.name,product.id`,[context.scope.tenantId,context.scope.storeId,receiptId]);
        const snapshot=await nativePublishReceiptSnapshot(tx,receiptId);
        return {nativeInventoryPublishProtocol:1,currentEmployeeId:context.employeeId,receipt:{...receipt,lines:snapshot.receiptLines},products:products.rows};
      },{readOnly:true,isolation:'repeatable-read'});
      return reply.send({data});
    }));
    app.get<{Params:{receiptId:string};Querystring:{productId:string}}>('/inventory/receipts/:receiptId/receive-and-publish-preview',async(request,reply)=>handleRoute(reply,async()=>{
      const context=await options.resolveContext(request),receiptId=readUuid(request.params.receiptId,'receiptId'),productId=readUuid(request.query.productId,'productId');
      const data=await options.transactions.run(context.scope,async tx=>{
        await assertNativePublishAccess(options,tx,context.employeeId);
        const preview=await previewReceiveAndPublishProduct(tx,options.createInventoryRepository?.(tx)??new InventoryRepository(tx),receiptId,productId);
        const receiptSnapshot=await nativePublishReceiptSnapshot(tx,receiptId);
        return {...preview,...receiptSnapshot,nativeInventoryPublishProtocol:1,currentEmployeeId:context.employeeId,expectedVersion:nativePublishVersion(preview,receiptSnapshot)};
      },{readOnly:true,isolation:'repeatable-read'});
      return reply.send({data});
    }));
    app.get<{Querystring:{code?: string}}>('/inventory/scan', async (request, reply) => handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      const code = readString(request.query.code, 'code', 128);
      const data = await options.transactions.run(context.scope, async tx => {
        await (options.createStaffAccessRepository?.(tx) ?? new StaffAccessRepository(tx)).assertPermission(context.employeeId, 'inventory.receive');
        const match = await (options.createInventoryRepository?.(tx) ?? new InventoryRepository(tx)).resolveBarcode(code);
        return {...match, code, currentEmployeeId: context.employeeId};
      }, {readOnly: true});
      return reply.send({data});
    }));
  }
  const createInventory =
    options.createInventoryRepository ??
    ((transaction) => new InventoryRepository(transaction));
  const createPublicId =
    options.createPublicId ?? ((kind) => `${kind}-${randomUUID()}`);

  app.get("/inventory", { compress: options.nativeProtocol ? false : { threshold: 2048, encodings: ['gzip'] } }, async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      if (!options.nativeProtocol && (request.query as {view?: string}).view === 'recipe-items') {
        return reply.send({data: await options.query.getRecipeItems(context.scope, context.employeeId)});
      }
      const observedAt = options.nativeProtocol ? await options.transactions.run(context.scope,async tx => {
        const r=await tx.query<{at:string}>('SELECT clock_timestamp()::text AS at');return r.rows[0]!.at;
      },{readOnly:true}) : undefined;
      const filters=options.nativeProtocol?z.object({
        receiptsPage:z.coerce.number().int().min(0).max(10000).default(0),receiptStatus:z.enum(['','draft','received','cancelled']).default(''),receiptSearch:z.string().trim().max(120).default(''),receiptFrom:z.iso.date().optional(),receiptTo:z.iso.date().optional()
      }).strict().parse(request.query):null;
      if(filters?.receiptFrom&&filters.receiptTo&&filters.receiptFrom>filters.receiptTo)throw new InventoryRequestError('采购查询开始日期不能晚于结束日期');
      const data = await options.query.getDashboard(
        context.scope,
        context.employeeId,
        filters?{page:filters.receiptsPage,status:filters.receiptStatus,search:filters.receiptSearch,from:filters.receiptFrom??null,to:filters.receiptTo??null}:undefined,
        !options.nativeProtocol && (request.query as {view?: string}).view === 'overview' ? 'overview' : 'full',
      );
      return reply.send({ data: options.nativeProtocol ? {...data, inventoryObservedAt: observedAt, nativeCostCorrections:true, nativeCommands: true, currentEmployeeId: context.employeeId} : data });
    }),
  );

  app.get<{ Params: { productId: string } }>(
    "/inventory/products/:productId/recipe",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const productId = readUuid(request.params.productId, "productId");
        const data = options.nativeProtocol ? await options.transactions.run(context.scope,async tx=>{
          const recipe=await readActiveRecipe(tx,context.employeeId,productId);
          const product=(await tx.query('SELECT id,name,product_kind,inventory_control_mode,updated_at::text FROM mbox.products WHERE tenant_id=$1 AND store_id=$2 AND id=$3',[context.scope.tenantId,context.scope.storeId,productId])).rows[0];
          if(!product)throw new InventoryConflictError('原商品不存在');
          const items=(await tx.query(`SELECT id,sku,name,base_unit AS "baseUnit" FROM mbox.inventory_items WHERE tenant_id=$1 AND store_id=$2 AND status='active' ORDER BY category_code,name,id`,[context.scope.tenantId,context.scope.storeId])).rows;
          return{recipe,product,items,currentEmployeeId:context.employeeId,nativeRecipeProtocol:1,expectedVersion:nativeRecipeVersion(recipe,product)};
        },{readOnly:true,isolation:'repeatable-read'}) : await options.query.getActiveRecipe(context.scope,context.employeeId,productId);
        return reply.send({ data });
      }),
  );

  app.get<{ Params: { productId: string } }>(
    "/inventory/products/:productId/recipe-cost",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const data = await options.query.getRecipeCostPreview(
          context.scope, context.employeeId, readUuid(request.params.productId, 'productId'),
        );
        return reply.send({ data });
      }),
  );

  app.post("/inventory/items", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      const body = readObject(request.body);
      if (options.nativeProtocol) assertNativeSetupFields(body, ['sku','name','itemType','baseUnit','categoryCode','lowStockThreshold','wholeUnitCount','reasonableWasteQuantity','packageVolumeMl']);
      const input = readInventoryItem(body);
      assertInventoryItemUnitPolicy(input);
      const execution = await execute(
        options,
        context,
        request,
        "inventory.item.create",
        "inventory.manage",
        inventoryItemCodec,
        async (transaction) => createInventory(transaction).createItem(input),
      );
      return reply
        .code(execution.replayed ? 200 : 201)
        .send(response(execution));
    }),
  );

  app[options.nativeProtocol ? 'post' : 'patch']<{ Params: { itemId: string } }>(
    "/inventory/items/:itemId",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const itemId = readUuid(request.params.itemId, "itemId");
        const body = readObject(request.body);
        if (options.nativeProtocol) assertNativeSetupFields(body, ['name','categoryCode','lowStockThreshold','packageVolumeMl','expectedUpdatedAt']);
        const expectedUpdatedAt = options.nativeProtocol ? readString(body.expectedUpdatedAt, 'expectedUpdatedAt', 100) : null;
        const input = readInventoryItemUpdate(body);
        const execution = await execute(
          options,
          context,
          request,
          "inventory.item.update",
          "inventory.manage",
          inventoryItemCodec,
          async (transaction) => {
            if (expectedUpdatedAt !== null) await lockNativeInventoryItem(transaction,itemId,expectedUpdatedAt);
            return createInventory(transaction).updateItem(itemId, input);
          },
        );
        return reply.send(response(execution));
      }),
  );

  app.post<{ Params: { itemId: string } }>(
    "/inventory/items/:itemId/barcodes",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const itemId = readUuid(request.params.itemId, "itemId");
        const body = readObject(request.body);
        if (options.nativeProtocol) assertNativeSetupFields(body, ['code','codeType','packageQuantity','expectedUpdatedAt']);
        const expectedUpdatedAt = options.nativeProtocol ? readString(body.expectedUpdatedAt, 'expectedUpdatedAt', 100) : null;
        const code = readString(body.code, 'code', 128);
        const codeType = readEnum(body.codeType ?? 'barcode', 'codeType', ['barcode','qr','internal']);
        const packageQuantity = readDecimal(body.packageQuantity ?? '1', 'packageQuantity', false);
        const resultCodec = codec<{ id: string; replayed: boolean; inventoryItemId?:string; code?:string; codeType?:string; packageQuantity?:string }>();
        const execution = await execute(
          options,
          context,
          request,
          "inventory.barcode.bind",
          "inventory.manage",
          resultCodec,
          async (transaction) => {
            if (expectedUpdatedAt !== null) await lockNativeInventoryItem(transaction,itemId,expectedUpdatedAt);
            const result = await createInventory(transaction).bindBarcode({
              inventoryItemId: itemId,
              code, codeType, packageQuantity,
              employeeId: context.employeeId,
            });
            return options.nativeProtocol ? {...result,inventoryItemId:itemId,code,codeType,packageQuantity} : result;
          },
        );
        return reply.send(response(execution));
      }),
  );

  app.post<{ Params: { itemId: string } }>(
    "/inventory/items/:itemId/cost-corrections",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const itemId = readUuid(request.params.itemId, "itemId");
        const body = readObject(request.body);
        const execution = await execute(
          options,
          context,
          request,
          "inventory.cost.correct",
          "inventory.cost.correct",
          codec<{
            id: string;
            inventoryItemId: string;
            previousWeightedUnitCostMinor: string | null;
            weightedUnitCostMinor: string;
            differenceWeightedUnitCostMinor: string | null;
          }>(),
          async (transaction, permissions) => {
            assertInventoryPermission(permissions, "inventory.cost.view");
            if(options.nativeProtocol){
              const observed=z.iso.datetime({offset:true}).parse(body.expectedObservedAt);
              const expected=body.expectedWeightedUnitCostMinor===null?null:readDecimal(body.expectedWeightedUnitCostMinor,"expectedWeightedUnitCostMinor",true);
              const current=(await transaction.query<{stale:boolean;matches:boolean}>(`SELECT updated_at>$4::timestamptz AS stale, weighted_unit_cost_minor IS NOT DISTINCT FROM $5::numeric AS matches FROM mbox.inventory_balances WHERE tenant_id=$1 AND store_id=$2 AND inventory_item_id=$3 FOR UPDATE`,[context.scope.tenantId,context.scope.storeId,itemId,observed,expected])).rows[0];
              if(!current||current.stale||!current.matches)throw new InventoryConflictError('库存或单位成本已变化，请刷新后重新核对');
            }
            return createInventory(transaction).correctInventoryCost(
              itemId,
              readDecimal(body.weightedUnitCostMinor, "weightedUnitCostMinor", true),
              context.employeeId,
              readString(body.reason, "reason", 500),
            );
          },
        );
        return reply.send(response(execution));
      }),
  );

  app.route<{ Params: { productId: string } }>({
    method:options.nativeProtocol ? "POST" : "PUT",url:"/inventory/products/:productId/recipe",handler:async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const body = readObject(request.body);
        const components = readArray(body.components, "components", 100).map(
          (raw) => {
            const component = readObject(raw);
            return {
              inventoryItemId: readUuid(
                component.inventoryItemId,
                "inventoryItemId",
              ),
              quantity: readDecimal(component.quantity, "quantity", false),
              expectedWasteQuantity: readDecimal(
                component.expectedWasteQuantity ?? "0",
                "expectedWasteQuantity",
                true,
              ),
            };
          },
        );
        const input: ReplaceRecipeInput = {
          productId: readUuid(request.params.productId, "productId"),
          yieldQuantity: readInteger(
            body.yieldQuantity ?? 1,
            "yieldQuantity",
            1,
            1000,
          ),
          instructionsSnapshot: readJsonObject(
            body.instructionsSnapshot ?? {},
            "instructionsSnapshot",
          ),
          components,
        };
        const execution = await execute(
          options,
          context,
          request,
          "inventory.recipe.replace",
          "inventory.manage",
          codec<{ id: string; version: number }>(),
          async (transaction) => {
            if(options.nativeProtocol){
              await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`inventory-recipe:${context.scope.tenantId}:${context.scope.storeId}:${input.productId}`]);
              const product=(await transaction.query('SELECT id,name,product_kind,inventory_control_mode,updated_at::text FROM mbox.products WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE',[context.scope.tenantId,context.scope.storeId,input.productId])).rows[0];
              const original=await readActiveRecipe(transaction,context.employeeId,input.productId);
              if(!product||product.product_kind!=='single')throw new InventoryConflictError('配方只用于原单品，套餐请编辑组成商品');
              if(typeof body.expectedVersion!=='string'||body.expectedVersion!==nativeRecipeVersion(original,product))throw new InventoryConflictError('原配方或商品已修改，本次未提交，请刷新核对');
            }
            const inventory = createInventory(transaction);
            const recipe = await inventory.replaceActiveRecipe(input);
            await inventory.synchronizeTrackedRecipeCostsForInventoryItems(
              components.map((component) => component.inventoryItemId),
              context.employeeId,
              "配方更新后按当前移动加权库存成本自动重算",
            );
            return recipe;
          },
        );
        return reply.send(response(execution));
      }),
  });

  app.post<{ Params: { productId: string } }>(
    "/inventory/products/:productId/recipe-cost/apply",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const body = readObject(request.body);
        const productId = readUuid(request.params.productId, 'productId');
        const execution = await execute(
          options, context, request, 'inventory.recipe.cost.apply', 'catalog.product.manage',
          codec<AppliedRecipeCost>(), async (transaction, permissions) => {
            assertInventoryPermission(permissions, 'inventory.cost.view');
            return createInventory(transaction).applyRecipeCost(
              productId, context.employeeId, readString(body.reason, 'reason', 500),
            );
          },
        );
        return reply.send(response(execution));
      }),
  );

  app.post("/inventory/receipts", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      const body = readObject(request.body);
      const pendingLines = readArray(body.lines, "lines", 200).map((raw, index) => {
        const line = readObject(raw);
        const inventoryItemId = readOptionalUuid(
          line.inventoryItemId,
          "inventoryItemId",
        );
        const scanCode = readOptionalString(line.scanCode, "scanCode", 128);
        if ((inventoryItemId === null) === (scanCode === null)) {
          throw new InventoryRequestError(
            "每条收货明细必须且只能提供inventoryItemId或scanCode",
          );
        }
        if (scanCode !== null && line.quantity !== undefined) {
          throw new InventoryRequestError(
            "扫码收货数量必须由已绑定包装量和packages计算",
          );
        }
        if (line.unitCostMinor !== undefined) {
          throw new InventoryRequestError(
            "日常收货不再录入单位成本；请只填写实际数量和本批总额，由系统自动换算",
          );
        }
        const packages =
          line.packages === undefined
            ? (scanCode === null ? null : "1")
            : readDecimal(line.packages, "packages", false);
        if (inventoryItemId !== null && line.quantity === undefined && packages === null) {
          throw new InventoryRequestError(
            "按物料收货必须提供quantity或包装数量",
          );
        }
        if (inventoryItemId !== null && line.quantity !== undefined && packages !== null) {
          throw new InventoryRequestError(
            "按物料收货请填写实际数量或包装数量其中一种，避免重复换算",
          );
        }
        const batchCode = readOptionalString(line.batchCode, "batchCode", 128);
        const metadata = readJsonObject(line.metadata ?? {}, "metadata");
        return {
          inventoryItemId,
          scanCode,
          expectedInventoryItemId:options.nativeProtocol && scanCode!==null?readUuid(line.expectedInventoryItemId,'expectedInventoryItemId'):null,
          expectedPackageQuantity:options.nativeProtocol && scanCode!==null?readDecimal(line.expectedPackageQuantity,'expectedPackageQuantity',false):null,
          // Batch/receipt numbers improve traceability when staff have one,
          // but they must not block a normal scan + quantity + total-cost
          // receipt. The generated value remains visible on the receipt.
          batchCode:
            batchCode ??
            `AUTO-${context.businessDate.replaceAll("-", "")}-${String(index + 1).padStart(2, "0")}`,
          quantity:
            line.quantity === undefined
              ? null
              : readDecimal(line.quantity, "quantity", false),
          packages,
          totalCostMinor: readIntegerString(
            line.totalCostMinor,
            "totalCostMinor",
          ),
          expiresOn: readOptionalDate(line.expiresOn, "expiresOn"),
          metadata: {
            ...metadata,
            ...(packages === null ? {} : { packageCount: packages }),
          },
        };
      });
      const input: CreatePurchaseReceiptInput = {
        publicId: createPublicId("receipt"),
        employeeId: context.employeeId,
        lines: [],
        supplierRef: readOptionalString(body.supplierRef, "supplierRef", 128),
        supplierSnapshot: readJsonObject(
          body.supplierSnapshot ?? {},
          "supplierSnapshot",
        ),
        currency: readCurrency(body.currency ?? "CNY"),
        invoiceTotalMinor:
          body.invoiceTotalMinor === undefined
            ? null
            : readIntegerString(body.invoiceTotalMinor, "invoiceTotalMinor"),
        note: readOptionalString(body.note, "note", 1000),
      };
      const execution = await execute(
        options,
        context,
        request,
        "inventory.receipt.create",
        "inventory.receive",
        receiptCodec,
        async (transaction) => {
          const repository = createInventory(transaction);
          const lines: PurchaseReceiptLineInput[] = [];
          for (const line of pendingLines) {
            const barcode = line.scanCode === null
              ? null
              : await repository.resolveBarcode(line.scanCode);
            if(options.nativeProtocol && barcode && (barcode.inventoryItemId!==line.expectedInventoryItemId || multiplyDecimal(barcode.packageQuantity,"1")!==multiplyDecimal(line.expectedPackageQuantity!,"1")))throw new InventoryConflictError('条码物料或包装量已变更，本次未建单，请重新扫码核对');
            const selectedItemPackage = line.scanCode === null && line.quantity === null
              ? await repository.resolveReceiptPackageQuantity(line.inventoryItemId!)
              : null;
            lines.push({
              inventoryItemId:
                line.inventoryItemId ?? barcode?.inventoryItemId ?? selectedItemPackage!.inventoryItemId,
              batchCode: line.batchCode,
              quantity:
                line.quantity ??
                multiplyDecimal(
                  barcode?.packageQuantity ?? selectedItemPackage!.packageQuantity,
                  line.packages!,
                ),
              totalCostMinor: line.totalCostMinor,
              expiresOn: line.expiresOn,
              metadata: line.metadata,
            });
          }
          return repository.createPurchaseReceipt({ ...input, lines });
        },
      );
      return reply
        .code(execution.replayed ? 200 : 201)
        .send(response(execution));
    }),
  );

  app.post<{ Params: { receiptId: string } }>(
    "/inventory/receipts/:receiptId/receive",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const receiptId = readUuid(request.params.receiptId, "receiptId");
        const execution = await execute(
          options,
          context,
          request,
          "inventory.receipt.receive",
          "inventory.receive",
          receiptCodec,
          async (transaction) =>
            createInventory(transaction).receivePurchaseReceipt(
              receiptId,
              context.employeeId,
            ),
        );
        return reply.send(response(execution));
      }),
  );

  app.post<{ Params: { receiptId: string } }>(
    "/inventory/receipts/:receiptId/receive-and-publish-preview",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const receiptId = readUuid(request.params.receiptId, "receiptId");
        const body = readObject(request.body);
        const productId = readUuid(body.productId, "productId");
        const execution = await execute(
          options, context, request, "inventory.receipt.receive-and-publish-preview",
          "inventory.receive", codec<ReceiveAndPublishPreviewResult>(),
          async (transaction, permissions) => {
            assertInventoryPermission(permissions, "catalog.product.manage");
            assertInventoryPermission(permissions, "inventory.cost.view");
            return previewReceiveAndPublishProduct(
              transaction, createInventory(transaction), receiptId, productId,
            );
          },
        );
        return reply.send(response(execution));
      }),
  );

  app.post<{ Params: { receiptId: string } }>(
    "/inventory/receipts/:receiptId/receive-and-publish",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const receiptId = readUuid(request.params.receiptId, "receiptId");
        const body = readObject(request.body);
        const productId = readUuid(body.productId, "productId");
        const expectedVersion=options.nativeProtocol?z.object({productId:z.uuid(),expectedVersion:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(body).expectedVersion:null;
        const execution = await execute(
          options,
          context,
          request,
          "inventory.receipt.receive-and-publish",
          "inventory.receive",
          codec<ReceiveAndPublishProductResult>(),
          async (transaction, permissions) => {
            assertInventoryPermission(permissions, "catalog.product.manage");
            assertInventoryPermission(permissions, "inventory.cost.view");
            const result = await receiveAndPublishProduct(
              transaction,
              createInventory(transaction),
              receiptId,
              productId,
              context.employeeId,
            );
            if(expectedVersion!==null){
              // The existing domain transaction has now locked the receipt,
              // recipe, balances and product. Compare the projected post-receipt
              // quote while those locks are held; any mismatch rolls back BOTH
              // the receipt and publication, never leaving a partial operation.
              const finalPreview=await previewReceiveAndPublishProduct(transaction,createInventory(transaction),receiptId,productId);
              const receiptSnapshot=await nativePublishReceiptSnapshot(transaction,receiptId);
              if(nativePublishVersion(finalPreview,receiptSnapshot)!==expectedVersion||result.costAmountMinor!==finalPreview.costAmountMinor||result.standardPriceMinor!==finalPreview.standardPriceMinor)
                throw new InventoryConflictError('售价、成本、配方或可售库存已变化，本次未收货或发布；请重新预览后确认');
            }
            return result;
          },
        );
        return reply.send(response(execution));
      }),
  );

  app.get<{ Querystring: { status?: string; page?: string; pageSize?: string } }>("/inventory/stock-counts", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      const status = readEnum(request.query.status ?? 'submitted', 'status', ['submitted', 'processed']);
      const page = readInteger(Number(request.query.page ?? 0), 'page', 0, 10000);
      const pageSize = readInteger(Number(request.query.pageSize ?? 20), 'pageSize', 1, 50);
      const data=await options.query.getStockCounts(context.scope, context.employeeId, { status, page, pageSize });
      return reply.send({ data: options.nativeProtocol ? {...data,currentEmployeeId:context.employeeId,nativeCommands:true}:data });
    }),
  );

  if(options.nativeProtocol) app.post('/inventory/stock-count-submissions',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await options.resolveContext(request),body=readObject(request.body);
    const lines=readArray(body.lines,'lines',500).map(raw=>{const line=readObject(raw);return {inventoryItemId:readUuid(line.inventoryItemId,'inventoryItemId'),countedQuantity:readDecimal(line.countedQuantity,'countedQuantity',true),reason:readString(line.reason,'reason',500),expectedOnHandQuantity:readDecimal(line.expectedOnHandQuantity,'expectedOnHandQuantity',true),observedAt:readString(line.observedAt,'observedAt',100)}});
    if(new Set(lines.map(l=>l.inventoryItemId)).size!==lines.length)throw new TypeError('同一物料只能出现一次');
    const execution=await execute(options,context,request,'inventory.stock-count.native-submit','inventory.count',stockCountCodec,async tx=>{
      const repo=createInventory(tx);
      for(const line of [...lines].sort((a,b)=>a.inventoryItemId.localeCompare(b.inventoryItemId))){
        if(!Number.isFinite(Date.parse(line.observedAt)))throw new TypeError('库存基准时间无效');
        const balance=await tx.query<{unchanged:boolean}>(`SELECT b.on_hand_quantity=$4::numeric AND (NOT i.whole_unit_count OR $5::numeric=trunc($5::numeric)) AS unchanged FROM mbox.inventory_balances b JOIN mbox.inventory_items i ON (i.tenant_id,i.store_id,i.id)=(b.tenant_id,b.store_id,b.inventory_item_id) WHERE b.tenant_id=$1 AND b.store_id=$2 AND b.inventory_item_id=$3 FOR UPDATE OF b`,[context.scope.tenantId,context.scope.storeId,line.inventoryItemId,line.expectedOnHandQuantity,line.countedQuantity]);
        const moves=await tx.query<{invalid:boolean}>(`SELECT $4::timestamptz>clock_timestamp() OR $4::timestamptz<clock_timestamp()-interval '4 hours' OR EXISTS(SELECT 1 FROM mbox.inventory_movements WHERE tenant_id=$1 AND store_id=$2 AND inventory_item_id=$3 AND occurred_at >= $4::timestamptz) AS invalid`,[context.scope.tenantId,context.scope.storeId,line.inventoryItemId,line.observedAt]);
        if(!balance.rows[0]?.unchanged || moves.rows[0]?.invalid)throw new InventoryConflictError('读取库存后已有出入库或基准已过期，本次未提交，请重新清点');
      }
      // Capture and submit one count atomically, so no invisible orphan draft
      // can be created if the client disconnects between two requests.
      const count=await repo.createStockCount(createPublicId('stock-count'),context.employeeId,lines,readOptionalString(body.note,'note',1000));
      return repo.submitStockCount(count.id,context.employeeId);
    });
    return reply.code(execution.replayed?200:201).send(response(execution));
  }));

  app.post("/inventory/stock-counts", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      const body = readObject(request.body);
      const lines: StockCountLineInput[] = readArray(
        body.lines,
        "lines",
        500,
      ).map((raw) => {
        const line = readObject(raw);
        return {
          inventoryItemId: readUuid(line.inventoryItemId, "inventoryItemId"),
          countedQuantity: readDecimal(
            line.countedQuantity,
            "countedQuantity",
            true,
          ),
          reason: readOptionalString(line.reason, "reason", 500),
        };
      });
      const publicId = createPublicId("stock-count");
      const execution = await execute(
        options,
        context,
        request,
        "inventory.stock-count.create",
        "inventory.count",
        stockCountCodec,
        async (transaction) =>
          createInventory(transaction).createStockCount(
            publicId,
            context.employeeId,
            lines,
            readOptionalString(body.note, "note", 1000),
          ),
      );
      return reply
        .code(execution.replayed ? 200 : 201)
        .send(response(execution));
    }),
  );

  for (const transition of ["submit", "approve", "reject"] as const) {
    app.post<{ Params: { countId: string } }>(
      `/inventory/stock-counts/:countId/${transition}`,
      async (request, reply) =>
        handleRoute(reply, async () => {
          const context = await options.resolveContext(request);
          const countId = readUuid(request.params.countId, "countId");
          const permission =
            transition === "submit"
              ? "inventory.count"
              : "inventory.count.approve";
          const execution = await execute(
            options,
            context,
            request,
            `inventory.stock-count.${transition}`,
            permission,
            stockCountCodec,
            async (transaction) => {
              const repository = createInventory(transaction);
              if (transition === "approve")
                return repository.approveStockCount(
                  countId,
                  context.employeeId,
                );
              if (transition === "reject") {
                const body = readObject(request.body);
                return repository.rejectStockCount(
                  countId,
                  context.employeeId,
                  readString(body.reason, "reason", 1000),
                );
              }
              return repository.submitStockCount(countId, context.employeeId);
            },
          );
          return reply.send(response(execution));
        }),
    );
  }

  app.post<{ Params: { itemId: string } }>(
    "/inventory/items/:itemId/waste",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await options.resolveContext(request);
        const body = readObject(request.body);
        const itemId = readUuid(request.params.itemId, "itemId");
        const execution = await execute(
          options,
          context,
          request,
          body.requestApproval === true ? "inventory.waste.submit" : "inventory.waste.record",
          "inventory.waste",
          codec<WasteResult | Awaited<ReturnType<InventoryRepository['recordWaste']>>>(),
          async (transaction, permissions) => {
            const quantity=readDecimal(body.quantity, 'quantity', false);
            const reason=readString(body.reason, 'reason', 500);
            const wasteType=readEnum(body.wasteType ?? 'other', 'wasteType', ['mixing_failure','discarded','expired','tasting','complimentary','count_difference','other'] as const);
            const result = body.requestApproval === true
              ? await new InventoryWasteRepository(transaction).submit(itemId,quantity,context.employeeId,reason,wasteType)
              : await createInventory(transaction).recordWaste(itemId,quantity,context.employeeId,reason,false,wasteType);
            // A waste operator may record a real event without being allowed
            // to see its financial valuation.  Do not leak either the unit
            // cost or the calculated total through the response.
            if (!permissions.includes("inventory.cost.view") && 'remainingQuantity' in result) {
              const { wasteCostMinor: _wasteCostMinor, ...rest } = result;
              const { unitCostMinor: _unitCostMinor, ...redacted } = rest as typeof rest & {unitCostMinor?:string|null};
              return redacted;
            }
            return result;
          },
        );
        return reply.send(response(execution));
      }),
  );

  app.post<{Params:{itemId:string}}>('/inventory/items/:itemId/waste-allowance',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await options.resolveContext(request),body=readObject(request.body),id=readUuid(request.params.itemId,'itemId');
    const quantity=readDecimal(body.quantity,'quantity',true),reason=readString(body.reason,'reason',500);
    if(reason.length<2)throw new TypeError('请填写至少两个字的调整原因');
    const execution=await execute(options,context,request,'inventory.waste-allowance.configure','inventory.count.approve',codec<{id:string;quantity:string;reason:string}>(),async transaction=>{
      const result=await transaction.query(`UPDATE mbox.inventory_items SET reasonable_waste_quantity=$4::numeric,updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='active' RETURNING id`,[context.scope.tenantId,context.scope.storeId,id,quantity]);
      if(!result.rows[0])throw new InventoryNotFoundError('inventory item',id);
      return {id,quantity,reason};
    });return reply.send(response(execution));
  }));
  app.get('/inventory/waste-requests',async(request,reply)=>handleRoute(reply,async()=>{
    const context=await options.resolveContext(request);
    const query=request.query as Record<string,unknown>;
    const page=Number(query.page??1);
    if(!Number.isSafeInteger(page)||page<1)throw new TypeError('页码无效');
    const data=await options.query.getWasteRequests(context.scope,context.employeeId,page);
    return reply.send({data:options.nativeProtocol?{...data,currentEmployeeId:context.employeeId,nativeCommands:true,page}:data});
  }));
  for(const decision of ['approve','reject'] as const){
    app.post<{Params:{requestId:string}}>(`/inventory/waste-requests/:requestId/${decision}`,async(request,reply)=>handleRoute(reply,async()=>{
      const context=await options.resolveContext(request),body=readObject(request.body);
      const execution=await execute(options,context,request,`inventory.waste-request.${decision}`,'inventory.count.approve',
        codec<{id:string;status:string;movementId:string|null}>(),transaction=>new InventoryWasteRepository(transaction).decide(
          readUuid(request.params.requestId,'requestId'),context.employeeId,decision,readString(body.reason,'reason',500)));
      return reply.send(response(execution));
    }));
  }

  app.post("/inventory/stored-bottles", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await options.resolveContext(request);
      const body = readObject(request.body);
      const tableSessionId = readUuid(body.tableSessionId, "tableSessionId");
      const publicId = createPublicId("stored-bottle");
      const execution = await executeBottleCommand(
        options,
        context,
        request,
        createInventory,
        "inventory.bottle.store",
        [tableSessionId],
        async (repository) =>
          repository.storeBottle({
            publicId,
            inventoryItemId: readUuid(body.inventoryItemId, "inventoryItemId"),
            tableSessionId,
            quantity: readDecimal(body.quantity, "quantity", false),
            employeeId: context.employeeId,
            customerId: readOptionalUuid(body.customerId, "customerId"),
            holderDisplayName: readOptionalString(
              body.holderDisplayName,
              "holderDisplayName",
              200,
            ),
            holderContactToken: readOptionalString(
              body.holderContactToken,
              "holderContactToken",
              256,
            ),
            sourceReceiptLineId: readOptionalUuid(
              body.sourceReceiptLineId,
              "sourceReceiptLineId",
            ),
            expiresAt: readOptionalTimestamp(body.expiresAt, "expiresAt"),
          }),
      );
      return reply
        .code(execution.replayed ? 200 : 201)
        .send(response(execution));
    }),
  );

  for (const action of ["use", "transfer", "void"] as const) {
    app.post<{ Params: { bottleId: string } }>(
      `/inventory/stored-bottles/:bottleId/${action}`,
      async (request, reply) =>
        handleRoute(reply, async () => {
          const context = await options.resolveContext(request);
          const body = readObject(request.body);
          const bottleId = readUuid(request.params.bottleId, "bottleId");
          const execution = await executeBottleMutation(
            options,
            context,
            request,
            createInventory,
            bottleId,
            action,
            body,
          );
          return reply.send(response(execution));
        }),
    );
  }
};

async function receiveAndPublishProduct(
  transaction: ScopedTransaction,
  inventory: InventoryRepository,
  receiptId: string,
  productId: string,
  employeeId: string,
): Promise<ReceiveAndPublishProductResult> {
  const receipt = await inventory.receivePurchaseReceipt(receiptId, employeeId);
  const currentCost = await inventory.previewRecipeCost(productId);
  if (currentCost.costAmountMinor === null)
    throw new InventoryConflictError("当前配方存在待补成本物料；可先完成成本更正后再发布");
  const productResult = await transaction.query<PublishProductRow>(`
    SELECT product.id,product.name,product.status,product.product_kind,
      COALESCE(NULLIF(product.product_snapshot->>'salesSpecificationType',''),'custom') AS sales_specification_type,
      product.inventory_control_mode,product.guest_visible,product.allowed_channels,
      product.cost_amount_minor::text,product.recipe_cost_version_id::text,product.updated_at::text,
      EXISTS (
        SELECT 1 FROM mbox.product_prices price
        JOIN mbox.stores store
          ON store.tenant_id=product.tenant_id AND store.id=product.store_id
        WHERE price.tenant_id=product.tenant_id AND price.store_id=product.store_id
          AND price.product_id=product.id AND price.price_type='standard'
          AND price.currency=store.currency AND price.amount_minor>0
          AND price.valid_from<=clock_timestamp()
          AND (price.valid_until IS NULL OR price.valid_until>clock_timestamp())
      ) AS has_price
    FROM mbox.products product
    WHERE product.tenant_id=$1::uuid AND product.store_id=$2::uuid
      AND product.id=$3::uuid
    FOR UPDATE OF product
  `, [transaction.scope.tenantId, transaction.scope.storeId, productId]);
  const product = productResult.rows[0];
  if (product === undefined) throw new InventoryNotFoundError("product", productId);
  if (product.product_kind !== "single" || product.inventory_control_mode !== "tracked") {
    throw new InventoryConflictError("确认入库并发布上架只适用于跟踪库存的酒水单品");
  }
  if (!product.guest_visible || !product.allowed_channels.includes("guest_qr")
    || !product.allowed_channels.includes("staff_assisted")) {
    throw new InventoryConflictError("请先开放顾客扫码和员工协助点单渠道，并设为顾客菜单可见");
  }
  if (!product.has_price) throw new InventoryConflictError("请先设置当前有效且大于0的标准售价");
  if (product.cost_amount_minor === null || Number(product.cost_amount_minor)!==currentCost.costAmountMinor) {
    throw new InventoryConflictError("本次收货成本未能成为当前商品成本");
  }
  if (product.recipe_cost_version_id === null) {
    throw new InventoryConflictError("当前商品成本缺少自动核算版本，不能发布");
  }

  const recipeResult = await transaction.query<PublishRecipeRow>(`
    SELECT recipe.id,recipe.yield_quantity,
      (SELECT count(*)::text FROM mbox.recipe_items component
       WHERE component.tenant_id=recipe.tenant_id AND component.store_id=recipe.store_id
         AND component.recipe_id=recipe.id) AS component_count
    FROM mbox.recipes recipe
    WHERE recipe.tenant_id=$1::uuid AND recipe.store_id=$2::uuid
      AND recipe.product_id=$3::uuid AND recipe.status='active'
      AND recipe.effective_at<=clock_timestamp()
    ORDER BY recipe.version DESC
    LIMIT 1
    FOR UPDATE OF recipe
  `, [transaction.scope.tenantId, transaction.scope.storeId, productId]);
  const recipe = recipeResult.rows[0];
  if (recipe === undefined || Number(recipe.component_count) < 1) {
    throw new InventoryConflictError("请先保存包含正数用量的库存扣减配方");
  }
  const componentResult = await transaction.query<{
    inventory_item_id: string;
    active: boolean;
    insufficient: boolean;
  }>(`
    SELECT component.inventory_item_id,item.status='active' AS active,
      balance.on_hand_quantity-balance.reserved_quantity
        < ((component.quantity+component.expected_waste_quantity)/$4::numeric) AS insufficient
    FROM mbox.recipe_items component
    JOIN mbox.inventory_items item
      ON item.tenant_id=component.tenant_id AND item.store_id=component.store_id
     AND item.id=component.inventory_item_id
    JOIN mbox.inventory_balances balance
      ON balance.tenant_id=component.tenant_id AND balance.store_id=component.store_id
     AND balance.inventory_item_id=component.inventory_item_id
    WHERE component.tenant_id=$1::uuid AND component.store_id=$2::uuid
      AND component.recipe_id=$3::uuid
      AND component.quantity>0 AND component.expected_waste_quantity>=0
    ORDER BY component.inventory_item_id
    FOR UPDATE OF component,item,balance
  `, [transaction.scope.tenantId, transaction.scope.storeId, recipe.id, recipe.yield_quantity]);
  if (componentResult.rows.length !== Number(recipe.component_count)
    || componentResult.rows.some((component) => !component.active)) {
    throw new InventoryConflictError("配方包含失效物料、缺失库存余额或非正数用量");
  }
  if (componentResult.rows.some((component) => component.insufficient)) {
    throw new InventoryConflictError("确认入库后仍不足以制作至少1份该商品");
  }
  const receiptMatchesRecipe = await transaction.query<{ matched: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM mbox.purchase_receipt_lines line
      JOIN mbox.recipe_items component
        ON component.tenant_id=line.tenant_id AND component.store_id=line.store_id
       AND component.inventory_item_id=line.inventory_item_id
      WHERE line.tenant_id=$1::uuid AND line.store_id=$2::uuid
        AND line.receipt_id=$3::uuid AND component.recipe_id=$4::uuid
    ) AS matched
  `, [transaction.scope.tenantId, transaction.scope.storeId, receiptId, recipe.id]);
  if (receiptMatchesRecipe.rows[0]?.matched !== true) {
    throw new InventoryConflictError("所选收货单不包含该酒水配方物料，不能关联发布");
  }
  const updated = await transaction.query<{ updated_at: string }>(`
    UPDATE mbox.products
    SET status='active',updated_at=CASE WHEN status='active' THEN updated_at ELSE clock_timestamp() END
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
    RETURNING updated_at::text
  `, [transaction.scope.tenantId, transaction.scope.storeId, productId]);
  const priceResult=await transaction.query<{ amount_minor:string }>(`
    SELECT price.amount_minor::text
    FROM mbox.product_prices price JOIN mbox.stores store
      ON store.tenant_id=price.tenant_id AND store.id=price.store_id
    WHERE price.tenant_id=$1::uuid AND price.store_id=$2::uuid AND price.product_id=$3::uuid
      AND price.price_type='standard' AND price.currency=store.currency
      AND price.valid_from<=clock_timestamp() AND (price.valid_until IS NULL OR price.valid_until>clock_timestamp())
    ORDER BY price.valid_from DESC LIMIT 1
  `,[transaction.scope.tenantId,transaction.scope.storeId,productId]);
  const standardPriceMinor=Number(priceResult.rows[0]?.amount_minor);
  if (!Number.isSafeInteger(standardPriceMinor)||standardPriceMinor<=0) {
    throw new InventoryConflictError("当前标准售价无法核算毛利");
  }
  return {
    id: receipt.id,
    receiptPublicId: receipt.publicId,
    receiptStatus: "received",
    productId: product.id,
    productName: product.name,
    productStatus: "active",
    salesSpecificationType:product.sales_specification_type,
    publishedAt: updated.rows[0]?.updated_at ?? product.updated_at,
    recipeCostVersionId:product.recipe_cost_version_id,
    costAmountMinor:currentCost.costAmountMinor,
    standardPriceMinor,
    grossProfitMinor:standardPriceMinor-currentCost.costAmountMinor,
  };
}

async function previewReceiveAndPublishProduct(
  transaction:ScopedTransaction,
  inventory:InventoryRepository,
  receiptId:string,
  productId:string,
):Promise<ReceiveAndPublishPreviewResult> {
  const cost=await inventory.previewRecipeCostForReceipt(productId,receiptId);
  if (cost.costAmountMinor===null) {
    throw new InventoryConflictError("本次收货或历史收货缺少配方物料单位成本");
  }
  const productResult=await transaction.query<{
    name:string;guest_visible:boolean;allowed_channels:string[];standard_price_minor:string;sales_specification_type:string
  }>(`
    SELECT product.name,product.guest_visible,product.allowed_channels,
      COALESCE(NULLIF(product.product_snapshot->>'salesSpecificationType',''),'custom') AS sales_specification_type,
      price.amount_minor::text AS standard_price_minor
    FROM mbox.products product JOIN mbox.stores store
      ON store.tenant_id=product.tenant_id AND store.id=product.store_id
    JOIN LATERAL (
      SELECT current_price.amount_minor FROM mbox.product_prices current_price
      WHERE current_price.tenant_id=product.tenant_id AND current_price.store_id=product.store_id
        AND current_price.product_id=product.id AND current_price.price_type='standard'
        AND current_price.currency=store.currency AND current_price.amount_minor>0
        AND current_price.valid_from<=clock_timestamp()
        AND (current_price.valid_until IS NULL OR current_price.valid_until>clock_timestamp())
      ORDER BY current_price.valid_from DESC LIMIT 1
    ) price ON true
    WHERE product.tenant_id=$1::uuid AND product.store_id=$2::uuid AND product.id=$3::uuid
      AND product.product_kind='single' AND product.inventory_control_mode='tracked'
  `,[transaction.scope.tenantId,transaction.scope.storeId,productId]);
  const product=productResult.rows[0];
  if (!product) throw new InventoryConflictError("只能预览跟踪库存的酒水单品");
  const stock=await transaction.query<{
    inventory_item_id:string;item_name:string;base_unit:string;available_after:string;incoming_quantity:string
    per_serving_deduction:string;sellable_servings:string
  }>(`
    WITH selected_receipt AS (
      SELECT status FROM mbox.purchase_receipts
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$4::uuid
    ) SELECT component.inventory_item_id,item.name AS item_name,item.base_unit,
      (balance.on_hand_quantity-balance.reserved_quantity+
        CASE WHEN receipt.status='draft' THEN COALESCE(incoming.quantity,0) ELSE 0 END)::text AS available_after,
      (CASE WHEN receipt.status='draft' THEN COALESCE(incoming.quantity,0) ELSE 0 END)::text AS incoming_quantity,
      ((component.quantity+component.expected_waste_quantity)/recipe.yield_quantity)::text AS per_serving_deduction,
      floor((balance.on_hand_quantity-balance.reserved_quantity+
        CASE WHEN receipt.status='draft' THEN COALESCE(incoming.quantity,0) ELSE 0 END)
        / NULLIF((component.quantity+component.expected_waste_quantity)/recipe.yield_quantity,0))::text AS sellable_servings
    FROM mbox.recipes recipe JOIN mbox.recipe_items component
      ON component.tenant_id=recipe.tenant_id AND component.store_id=recipe.store_id AND component.recipe_id=recipe.id
    JOIN mbox.inventory_items item ON item.tenant_id=component.tenant_id AND item.store_id=component.store_id
      AND item.id=component.inventory_item_id AND item.status='active'
    JOIN mbox.inventory_balances balance ON balance.tenant_id=component.tenant_id AND balance.store_id=component.store_id
      AND balance.inventory_item_id=component.inventory_item_id
    CROSS JOIN selected_receipt receipt
    LEFT JOIN LATERAL (
      SELECT sum(line.quantity) AS quantity FROM mbox.purchase_receipt_lines line
      WHERE line.tenant_id=component.tenant_id AND line.store_id=component.store_id
        AND line.receipt_id=$4::uuid AND line.inventory_item_id=component.inventory_item_id
    ) incoming ON true
    WHERE recipe.tenant_id=$1::uuid AND recipe.store_id=$2::uuid AND recipe.id=$3::uuid
    ORDER BY component.inventory_item_id
  `,[transaction.scope.tenantId,transaction.scope.storeId,cost.recipeId,receiptId]);
  if (stock.rows.length!==cost.components.length) {
    throw new InventoryConflictError("配方物料库存余额不完整，不能发布");
  }
  const standardPriceMinor=Number(product.standard_price_minor);
  if (!Number.isSafeInteger(standardPriceMinor)||standardPriceMinor<=0) {
    throw new InventoryConflictError("当前标准售价无法核算发布预览");
  }
  const grossProfitMinor=standardPriceMinor-cost.costAmountMinor;
  const sellableServings=Math.min(...stock.rows.map((row)=>Number(row.sellable_servings)));
  if (!Number.isSafeInteger(sellableServings)||sellableServings<0) {
    throw new InventoryConflictError("当前库存无法核算安全可售份数");
  }
  return {
    id:receiptId,receiptId,productId,productName:product.name,salesSpecificationType:product.sales_specification_type,
    recipeId:cost.recipeId,recipeVersion:cost.recipeVersion,
    yieldQuantity:cost.yieldQuantity,costAmountMinor:cost.costAmountMinor,standardPriceMinor,grossProfitMinor,
    marginBasisPoints:Math.floor(grossProfitMinor*10_000/standardPriceMinor),sellableServings,
    guestVisible:product.guest_visible,allowedChannels:product.allowed_channels,
    components:stock.rows.map((row)=>{
      const component=cost.components.find((entry)=>entry.inventoryItemId===row.inventory_item_id)!;
      return { inventoryItemId:row.inventory_item_id,itemName:row.item_name,baseUnit:row.base_unit,
        totalAvailableAfterReceipt:row.available_after,incomingQuantity:row.incoming_quantity,
        perServingDeduction:row.per_serving_deduction,sourceUnitCostMinor:component.sourceUnitCostMinor!,
        perServingCostMinor:component.componentCostMinor! };
    }),
  };
}

async function execute<Result>(
  options: InventoryApiOptions,
  context: NormalizedOperationsRequestContext,
  request: FastifyRequest,
  operationScope: string,
  permission: string,
  resultCodec: JsonCodec<Result>,
  handler: (
    transaction: ScopedTransaction,
    permissions: readonly string[],
  ) => Promise<Result>,
  authorizeScope?: (transaction: ScopedTransaction, permissions: readonly string[]) => Promise<void>,
): Promise<CommandExecution<Result>> {
  const idempotencyKey = readIdempotencyKey(request);
  const durableWaste = ['inventory.waste.record', 'inventory.waste.submit',
    'inventory.waste-request.approve', 'inventory.waste-request.reject'].includes(operationScope);
  let currentPermissions: readonly string[] = [];
  const requestFingerprint = fingerprint(request, context);
  let domainReplayed = false;
  // Context resolution may borrow another database connection. Complete it
  // before opening the command transaction to avoid exhausting the same pool.
  const current = await options.resolveContext(request);
  if(current.employeeId!==context.employeeId||current.scope.storeId!==context.scope.storeId||current.scope.tenantId!==context.scope.tenantId)throw new StaffAccessDeniedError('账号已变化');
  // Authorization belongs before both cache and durable receipt lookup. A
  // replay skips the mutation handler, but must never skip current authority.
  const checkPermission = async (tx: ScopedTransaction) => {
    const repository = options.createStaffAccessRepository?.(tx) ?? new StaffAccessRepository(tx);
    if (operationScope === 'inventory.barcode.bind') {
      const access = await repository.resolve(context.employeeId);
      if (!access.permissions.includes('inventory.manage')) assertInventoryPermission(access.permissions, 'inventory.barcode.bind');
      return access;
    }
    return repository.assertPermission(context.employeeId, permission);
  };
  const authorize = async (tx: ScopedTransaction) => {
    currentPermissions = (await checkPermission(tx)).permissions;
    if(operationScope==='inventory.cost.correct' || operationScope==='inventory.recipe.cost.apply')assertInventoryPermission(currentPermissions,'inventory.cost.view');
    if(operationScope==='inventory.receipt.receive-and-publish' || operationScope==='inventory.receipt.receive-and-publish-preview'){
      assertInventoryPermission(currentPermissions,'catalog.product.manage');
      assertInventoryPermission(currentPermissions,'inventory.cost.view');
    }
    await authorizeScope?.(tx, currentPermissions);
  };
  const commands = options.nativeProtocol ? nativePhysicalExecutor(options.commands, context, authorize) : options.commands;
  const execution = await commands.execute(
    {
      scope: context.scope,
      operationScope,
      idempotencyKey,
      requestFingerprint,
      resultCodec,
    },
    async (transaction) => {
      const access = await checkPermission(transaction);
      if (durableWaste) {
        // The generic command's row lock serializes this key, including after
        // cache expiry/deletion. The immutable domain result never expires.
        const receipt = await transaction.query<{ request_sha256: string; result: unknown }>(`
          SELECT request_sha256,result FROM mbox.inventory_waste_receipts
          WHERE tenant_id=$1 AND store_id=$2 AND operation_scope=$3 AND idempotency_key=$4
        `, [context.scope.tenantId, context.scope.storeId, operationScope, idempotencyKey]);
        if (receipt.rows[0]) {
          if (receipt.rows[0].request_sha256 !== hashRequestFingerprint(requestFingerprint)) {
            throw new IdempotencyConflictError(operationScope, idempotencyKey);
          }
          domainReplayed = true;
          return { result: resultCodec.decode(receipt.rows[0].result), auditEvents: [], outboxMessages: [] };
        }
        const legacy = await transaction.query(`SELECT id FROM mbox.outbox_messages
          WHERE tenant_id=$1 AND store_id=$2 AND message_key=$3`,
        [context.scope.tenantId, context.scope.storeId, eventKey(operationScope, idempotencyKey)]);
        if (legacy.rowCount) {
          throw new InventoryConflictError('该历史报损操作已有成功记录，但原请求回执已清理。请联系有权人员核对原记录，不要重新报损。');
        }
      }
      let result: Result;
      try {result = await handler(transaction, access.permissions)} catch(error) {
        if(options.nativeProtocol && error instanceof InventoryConflictError) throw new NativePhysicalNotCommittedError(error.message);
        if(options.nativeProtocol && ['inventory.item.create','inventory.item.update','inventory.barcode.bind'].includes(operationScope)
          && typeof error==='object' && error!==null && 'code' in error && ['23505','23514','22003'].includes(String(error.code)))
          throw new NativePhysicalNotCommittedError('物料编号、包装条码或数量设置冲突，本次未保存；请核对现有资料');
        throw error;
      }
      const json = resultCodec.encode(result);
      if (!isJsonObject(json))
        throw new TypeError("Inventory command result must be a JSON object");
      if (durableWaste) {
        await transaction.query(`INSERT INTO mbox.inventory_waste_receipts
          (tenant_id,store_id,operation_scope,idempotency_key,request_sha256,result)
          VALUES($1,$2,$3,$4,$5,$6::jsonb)`, [context.scope.tenantId, context.scope.storeId,
          operationScope, idempotencyKey, hashRequestFingerprint(requestFingerprint), JSON.stringify(json)]);
      }
      const objectId = readResultId(result);
      const objectType = operationScope === 'inventory.waste.submit' && json.status === 'pending'
        ? 'inventory_waste_request' : operationScope === 'inventory.waste-allowance.configure'
          ? 'inventory_item' : inventoryObjectType(operationScope);
      return {
        result,
        auditEvents: [
          {
            actor: { type: "employee", employeeId: context.employeeId },
            action: operationScope,
            objectType,
            objectId,
            businessDate: context.businessDate,
            afterData: json,
          },
        ],
        outboxMessages: [
          {
            businessEventKey: eventKey(operationScope, idempotencyKey),
            aggregateType: objectType,
            aggregateId: readUuid(objectId, "result.id"),
            aggregateVersion: 1,
            eventType: `${operationScope}.v1`,
            payload: json,
          },
        ],
      };
    },
    options.nativeProtocol ? undefined : authorize,
  );
  // A cached receipt must not restore a cost field after cost access is revoked.
  const encoded = resultCodec.encode(execution.value);
  if (!currentPermissions.includes('inventory.cost.view') && isJsonObject(encoded)) {
    const { wasteCostMinor: _cost, unitCostMinor: _unitCost, ...visible } = encoded;
    return { value: resultCodec.decode(visible), replayed: execution.replayed || domainReplayed };
  }
  return { ...execution, replayed: execution.replayed || domainReplayed };
}

async function executeBottleCommand(
  options: InventoryApiOptions,
  context: NormalizedOperationsRequestContext,
  request: FastifyRequest,
  createInventory: (transaction: ScopedTransaction) => InventoryRepository,
  operation: string,
  tableSessionIds: readonly string[],
  handler: (repository: InventoryRepository) => Promise<StoredBottleRecord>,
): Promise<CommandExecution<StoredBottleRecord>> {
  return execute(
    options,
    context,
    request,
    operation,
    "bottle.manage",
    bottleCodec,
    async (transaction) => handler(createInventory(transaction)),
    async (transaction, permissions) => {
      const repository = createInventory(transaction);
      if (!permissions.includes("bottle.manage.all")) {
        for (const sessionId of tableSessionIds) {
          if (
            !(await repository.employeeHasTableResponsibility(
              context.employeeId,
              sessionId,
            ))
          ) {
            throw new StaffAccessDeniedError(
              "Employee is not assigned to this table session",
            );
          }
        }
      }
    },
  );
}

async function executeBottleMutation(
  options: InventoryApiOptions,
  context: NormalizedOperationsRequestContext,
  request: FastifyRequest,
  createInventory: (transaction: ScopedTransaction) => InventoryRepository,
  bottleId: string,
  action: "use" | "transfer" | "void",
  body: JsonObject,
): Promise<CommandExecution<StoredBottleRecord>> {
  const destination =
    action === "transfer"
      ? readUuid(body.toTableSessionId, "toTableSessionId")
      : null;
  const authorizeBottle = async (transaction: ScopedTransaction, permissions: readonly string[]) => {
    const repository = createInventory(transaction);
    const bottle = await repository.findStoredBottle(bottleId);
    if (!bottle) throw new InventoryNotFoundError("stored bottle", bottleId);
    if (!permissions.includes("bottle.manage.all")) {
      const sessions = destination ? [bottle.tableSessionId, destination] : [bottle.tableSessionId];
      for (const sessionId of sessions) {
        if (!(await repository.employeeHasTableResponsibility(context.employeeId, sessionId))) {
          throw new StaffAccessDeniedError("Employee is not assigned to this table session");
        }
      }
    }
  };
  return execute(
    options,
    context,
    request,
    `inventory.bottle.${action}`,
    "bottle.manage",
    bottleCodec,
    async (transaction, permissions) => {
      const repository = createInventory(transaction);
      await authorizeBottle(transaction, permissions);
      if (action === "use")
        return repository.useStoredBottle(
          bottleId,
          readDecimal(body.quantity, "quantity", false),
          context.employeeId,
        );
      const reason = readString(body.reason, "reason", 500);
      if (action === "transfer")
        return repository.transferStoredBottle(
          bottleId,
          destination!,
          context.employeeId,
          reason,
        );
      return repository.voidStoredBottle(bottleId, context.employeeId, reason);
    },
    authorizeBottle,
  );
}

async function assertNativePublishAccess(options:InventoryApiOptions,tx:ScopedTransaction,employeeId:string) {
  const access=await (options.createStaffAccessRepository?.(tx)??new StaffAccessRepository(tx)).assertPermission(employeeId,'inventory.receive');
  assertInventoryPermission(access.permissions,'catalog.product.manage');
  assertInventoryPermission(access.permissions,'inventory.cost.view');
}

async function nativePublishReceiptSnapshot(tx:ScopedTransaction,receiptId:string) {
  const receipt=(await tx.query(`SELECT public_id AS "receiptPublicId",currency FROM mbox.purchase_receipts
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,[tx.scope.tenantId,tx.scope.storeId,receiptId])).rows[0];
  if(!receipt||receipt.currency!=='CNY')throw new InventoryConflictError('原人民币采购单不存在');
  const lines=(await tx.query(`SELECT line.id,line.inventory_item_id AS "inventoryItemId",item.name AS "itemName",
    item.base_unit AS "baseUnit",line.quantity::text AS quantity,line.unit_cost_minor::text AS "unitCostMinor",line.batch_code AS "batchCode"
    FROM mbox.purchase_receipt_lines line JOIN mbox.inventory_items item
      ON item.tenant_id=line.tenant_id AND item.store_id=line.store_id AND item.id=line.inventory_item_id
    WHERE line.tenant_id=$1 AND line.store_id=$2 AND line.receipt_id=$3 ORDER BY line.inventory_item_id,line.id`,[tx.scope.tenantId,tx.scope.storeId,receiptId])).rows;
  return {...receipt,receiptLines:lines};
}

function nativePublishVersion(preview:ReceiveAndPublishPreviewResult,receiptSnapshot:Awaited<ReturnType<typeof nativePublishReceiptSnapshot>>):string {
  // Incoming quantity becomes zero after receive; all decision-critical
  // projected balances, deductions, costs and prices must remain identical.
  const projected={...preview,...receiptSnapshot,allowedChannels:[...preview.allowedChannels].sort(),
    components:preview.components.map(({incomingQuantity:_incoming,...component})=>component)};
  return createHash('sha256').update(JSON.stringify(projected)).digest('hex');
}

function assertNativeSetupFields(body:JsonObject,fields:readonly string[]) {
  if(Object.keys(body).some(field=>!fields.includes(field)))throw new InventoryRequestError('原生物料请求包含不支持修改的字段');
}

async function lockNativeInventoryItem(tx:ScopedTransaction,itemId:string,expectedUpdatedAt:string) {
  const row=(await tx.query(`SELECT id,updated_at::text AS version,status FROM mbox.inventory_items
    WHERE tenant_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`,[tx.scope.tenantId,tx.scope.storeId,itemId])).rows[0];
  if(!row||row.status!=='active'||row.version!==expectedUpdatedAt)
    throw new InventoryConflictError('原物料资料已变化或停用，本次未保存；请重新读取后核对');
}

function readInventoryItem(body: JsonObject): CreateInventoryItemInput {
  return {
    sku: readString(body.sku, "sku", 64),
    name: readString(body.name, "name", 200),
    itemType: readEnum(body.itemType, "itemType", [
      "ingredient",
      "bottle",
      "food",
      "packaging",
      "consumable",
      "other",
    ]),
    baseUnit: readEnum(body.baseUnit, "baseUnit", [
      "ml",
      "g",
      "piece",
      "bottle",
      "portion",
    ]),
    categoryCode: readCode(
      body.categoryCode ?? "uncategorized",
      "categoryCode",
    ),
    lowStockThreshold:
      body.lowStockThreshold === undefined || body.lowStockThreshold === null
        ? null
        : readDecimal(body.lowStockThreshold, "lowStockThreshold", true),
    wholeUnitCount: readBoolean(body.wholeUnitCount ?? false, "wholeUnitCount"),
    reasonableWasteQuantity: readDecimal(
      body.reasonableWasteQuantity ?? "0",
      "reasonableWasteQuantity",
      true,
    ),
    packageVolumeMl: body.packageVolumeMl === undefined || body.packageVolumeMl === null
      ? null
      : readDecimal(body.packageVolumeMl, "packageVolumeMl", false),
  };
}

function readInventoryItemUpdate(body: JsonObject) {
  return {
    name: readString(body.name, "name", 200),
    categoryCode: readCode(body.categoryCode, "categoryCode"),
    lowStockThreshold: body.lowStockThreshold === undefined || body.lowStockThreshold === null
      ? null
      : readDecimal(body.lowStockThreshold, "lowStockThreshold", true),
    packageVolumeMl: body.packageVolumeMl === undefined || body.packageVolumeMl === null
      ? null
      : readDecimal(body.packageVolumeMl, "packageVolumeMl", false),
  };
}

function assertInventoryItemUnitPolicy(input: CreateInventoryItemInput): void {
  if (!isLiquidInventoryCategory(input.categoryCode)) return;
  if (input.baseUnit !== 'ml') {
    throw new InventoryRequestError(
      '酒水、葡萄酒、啤酒、糖浆和果汁必须按毫升（ml）建库存；包装瓶数只在条码包装量中登记',
    );
  }
  if (input.packageVolumeMl === null) {
    throw new InventoryRequestError(
      '按毫升管理的酒水必须填写单瓶净含量（ml/瓶）；否则无法安全换算入库量和单位成本',
    );
  }
}

function response<Result>(execution: CommandExecution<Result>) {
  return { data: execution.value, meta: { replayed: execution.replayed } };
}

const inventoryItemCodec = codec<InventoryItemRecord>();
const receiptCodec = codec<PurchaseReceiptRecord>();
const stockCountCodec = codec<StockCountRecord>();
const bottleCodec = codec<StoredBottleRecord>();

function codec<T>(): JsonCodec<T> {
  return {
    encode(value) {
      return value as unknown as JsonValue;
    },
    decode(value) {
      return value as T;
    },
  };
}

function fingerprint(
  request: FastifyRequest,
  context: NormalizedOperationsRequestContext,
): string {
  return JSON.stringify({
    method: request.method,
    url: request.url,
    body: request.body ?? null,
    employeeId: context.employeeId,
  });
}

function eventKey(operation: string, idempotencyKey: string): string {
  return `inventory:${createHash("sha256").update(`${operation}:${idempotencyKey}`).digest("hex")}`;
}

function inventoryObjectType(operation: string): string {
  if (operation.includes("cost.correct")) return "inventory_cost_correction";
  if (operation.includes("stock-count")) return "inventory_stock_count";
  if (operation.includes("receipt")) return "purchase_receipt";
  if (operation.includes("bottle")) return "stored_bottle";
  if (operation.includes("recipe")) return "recipe";
  if (operation.includes("barcode")) return "inventory_barcode";
  if (operation.includes("waste-request")) return "inventory_waste_request";
  if (operation.includes("waste")) return "inventory_movement";
  return "inventory_item";
}

function readResultId(result: unknown): string {
  if (
    typeof result !== "object" ||
    result === null ||
    !("id" in result) ||
    typeof result.id !== "string"
  ) {
    if (
      typeof result === "object" &&
      result !== null &&
      "movementId" in result &&
      typeof result.movementId === "string"
    )
      return result.movementId;
    throw new TypeError("Inventory command result has no id");
  }
  return result.id;
}

function readIdempotencyKey(request: FastifyRequest): string {
  const value = request.headers["idempotency-key"];
  const raw = Array.isArray(value) ? value[0] : value;
  if (
    typeof raw !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/.test(raw)
  )
    throw new InventoryRequestError("需要有效的 Idempotency-Key");
  return raw;
}

function readObject(value: unknown): JsonObject {
  if (!isJsonObject(value))
    throw new InventoryRequestError("请求正文必须是对象");
  for (const forbidden of [
    "tenantId",
    "storeId",
    "employeeId",
    "actor",
    "permissions",
    "capabilities",
    "scope",
  ]) {
    if (Object.hasOwn(value, forbidden))
      throw new InventoryRequestError(`客户端不能指定${forbidden}`);
  }
  return value;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonObject(value: unknown, name: string): JsonObject {
  if (!isJsonObject(value))
    throw new InventoryRequestError(`${name}必须是对象`);
  return value;
}

function readArray(value: unknown, name: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max)
    throw new InventoryRequestError(`${name}数量必须为1至${max}`);
  return value;
}

function readString(value: unknown, name: string, max: number): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.trim().length > max
  )
    throw new InventoryRequestError(`${name}无效`);
  return value.trim();
}

function readOptionalString(
  value: unknown,
  name: string,
  max: number,
): string | null {
  if (value === undefined || value === null || value === "") return null;
  return readString(value, name, max);
}

function readUuid(value: unknown, name: string): string {
  if (typeof value !== "string" || !uuidPattern.test(value))
    throw new InventoryRequestError(`${name}无效`);
  return value;
}

function readOptionalUuid(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  return readUuid(value, name);
}

function readDecimal(value: unknown, name: string, allowZero: boolean): string {
  const raw = typeof value === "number" ? String(value) : value;
  if (typeof raw !== "string" || !decimalPattern.test(raw))
    throw new InventoryRequestError(`${name}必须是最多6位小数的非负数`);
  if (!allowZero && /^0(?:\.0+)?$/.test(raw))
    throw new InventoryRequestError(`${name}必须大于0`);
  return raw;
}

function multiplyDecimal(left: string, right: string): string {
  const parse = (value: string) => {
    const [integer = "0", fraction = ""] = value.split(".");
    return BigInt(integer) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  };
  const scaled = (parse(left) * parse(right)) / 1_000_000n;
  return `${scaled / 1_000_000n}.${(scaled % 1_000_000n).toString().padStart(6, "0")}`;
}

function readIntegerString(value: unknown, name: string): string {
  const raw = typeof value === "number" ? String(value) : value;
  if (typeof raw !== "string" || !/^\d+$/.test(raw))
    throw new InventoryRequestError(`${name}必须是非负整数最小货币单位`);
  return raw;
}

function readInteger(
  value: unknown,
  name: string,
  min: number,
  max: number,
): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < min ||
    (value as number) > max
  )
    throw new InventoryRequestError(`${name}无效`);
  return value as number;
}

function readBoolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean")
    throw new InventoryRequestError(`${name}必须是布尔值`);
  return value;
}

function readCode(value: unknown, name: string): string {
  const code = readString(value, name, 64);
  if (!/^[a-z][a-z0-9_.-]{1,63}$/.test(code))
    throw new InventoryRequestError(`${name}格式无效`);
  return code;
}

function readCurrency(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value))
    throw new InventoryRequestError("currency无效");
  return value;
}

function readEnum<const T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
): T {
  if (typeof value !== "string" || !allowed.includes(value as T))
    throw new InventoryRequestError(`${name}无效`);
  return value as T;
}

function readOptionalDate(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  )
    throw new InventoryRequestError(`${name}无效`);
  return value;
}

function readOptionalTimestamp(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value)))
    throw new InventoryRequestError(`${name}无效`);
  return value;
}

class InventoryRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InventoryRequestError";
  }
}

async function handleRoute(
  reply: FastifyReply,
  operation: () => Promise<unknown>,
): Promise<unknown> {
  try {
    return await operation();
  } catch (error) {
    if(error instanceof z.ZodError)return reply.code(400).send({error:{code:"INVENTORY_REQUEST_INVALID",message:"请核对查询日期、原库存状态和必填字段"}});
    if (error instanceof NativePhysicalNotCommittedError) return reply.code(409).send({error: {code: 'NATIVE_PHYSICAL_NOT_COMMITTED', message: error.message, commitDisposition: 'not_committed'}});
    const mapped = mapError(error);
    return reply
      .code(mapped.status)
      .send({ error: { code: mapped.code, message: mapped.message } });
  }
}

function mapError(error: unknown): {
  status: number;
  code: string;
  message: string;
} {
  if(typeof error==='object'&&error!==null&&'constraint' in error&&error.constraint==='inventory_packaging_recipe_ck')return {status:409,code:'INVENTORY_PACKAGING_CONFLICT',message:'整瓶商品的库存扣减配方与包装容量不一致，请核对单瓶容量、每份用量和配方产出份数。'};
  if (error instanceof InventoryRequestError || error instanceof TypeError)
    return {
      status: 400,
      code: "INVENTORY_REQUEST_INVALID",
      message: error.message,
    };
  if (error instanceof NormalizedAuthenticationRequiredError)
    return {
      status: 401,
      code: "AUTHENTICATION_REQUIRED",
      message: "请先登录",
    };
  if (error instanceof StaffAccessDeniedError)
    return {
      status: 403,
      code: "INVENTORY_PERMISSION_DENIED",
      message: "当前岗位无权执行此操作或不负责该桌台",
    };
  if (error instanceof StaffNotFoundError)
    return {
      status: 403,
      code: "STAFF_NOT_ACTIVE",
      message: "当前员工账号不可用",
    };
  if (error instanceof InventoryNotFoundError && error.resource === 'active inventory barcode')
    return { status: 404, code: 'INVENTORY_BARCODE_UNBOUND', message: '该包装码尚未绑定。请选择已建档物料收货，或先绑定包装码。' };
  if (error instanceof InventoryNotFoundError)
    return {
      status: 404,
      code: "INVENTORY_NOT_FOUND",
      message: "未找到对应库存记录",
    };
  if(error instanceof InsufficientInventoryError)return {status:409,code:'INVENTORY_INSUFFICIENT',message:`物料 ${error.itemName??error.sku}（${error.sku}） 可用 ${error.availableQuantity}，本次需 ${error.requiredQuantity}（${error.baseUnit??'原记录未留存单位'}）；请调整数量或核对库存`};
  if(error instanceof IdempotencyConflictError)return {status:409,code:'IDEMPOTENCY_CONFLICT',message:'同一请求编号不能提交不同库存操作，请恢复原操作或重新发起'};
  if(error instanceof IdempotencyInProgressError)return {status:409,code:'IDEMPOTENCY_IN_PROGRESS',message:'原库存操作仍在处理，请用原请求重试核对结果，不能重复登记'};
  if (
    error instanceof InventoryConflictError
  )
    return { status: 409, code: "INVENTORY_CONFLICT", message: /[\u4e00-\u9fff]/.test(error.message)?error.message:"库存记录与本次操作条件不一致，请刷新记录核对后重试" };
  if (
    error instanceof IdempotencyRecordError ||
    error instanceof NormalizedStoreUnavailableError ||
    error instanceof TrustedStoreScopeError
  )
    return {
      status: 503,
      code: "INVENTORY_TEMPORARILY_UNAVAILABLE",
      message: "库存服务暂时不可用，请稍后重试",
    };
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "23505" ||
      error.code === "23514" ||
      error.code === "40001" ||
      error.code === "40P01")
  ) {
    return {
      status: 409,
      code: "INVENTORY_CONFLICT",
      message: error.code === '23505' ? '该库存编号或记录已存在，请核对重复记录'
        : error.code === '23514' ? '本次库存数据不符合保存规则，请核对数量及盘点字段'
        : '其他员工正在修改同一库存记录，请刷新后重试原操作',
    };
  }
  return {
    status: 500,
    code: "INVENTORY_INTERNAL_ERROR",
    message: "库存操作未完成，请稍后重试",
  };
}

export type { InventoryDashboard };

function nativeRecipeVersion(recipe:unknown,product:unknown){return createHash("sha256").update(JSON.stringify({recipe,product})).digest("hex")}
