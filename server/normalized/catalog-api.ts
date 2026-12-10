import { scanMenuOrderChanges, type MenuOrderChange } from './scan-menu-order.js';
import { publicCatalogProduct, searchGuestCatalog } from './guest-commerce-service-api.js';
import { parseProductServiceWindow, type ProductServiceWindow } from '../../src/shared/product-service-window.js';
import { saveProductServiceWindow,validateProductServiceWindowOverlaps } from './product-service-window-repository.js';
import {nativePhysicalExecutor, NativePhysicalNotCommittedError} from './native-physical-command.js';
import { createHash } from "node:crypto";
import { productTasteProfile } from '../../src/shared/product-taste-profile.js';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type {
  CommandExecution,
  CommandOutcome,
  IdempotentCommand,
  JsonCodec,
  JsonObject,
  JsonValue,
} from "./command-executor.js";
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
  IdempotencyRecordError,
  NormalizedCommandExecutor,
  OutboxMessageConflictError,
} from "./command-executor.js";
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
import type {
  ScopedPostgresTransactionRunner,
  ScopedTransaction,
  StoreScope,
  TransactionOptions,
} from "./transaction-runner.js";
import {
  extractProductOperationalFields,
  type ProductOperationalFields,
} from "./product-operational-fields.js";
import { InventoryRepository } from "./inventory-repository.js";
import { isPublicMiniProgramImageUrl } from './media-asset-url.js';
import {
  PRODUCT_SNAPSHOT_NESTED_OPERATIONAL_KEYS,
  PRODUCT_SNAPSHOT_TOP_LEVEL_OPERATIONAL_KEYS,
  sanitizeProductDisplaySnapshot,
} from '../../src/shared/product-display-snapshot.js';

export const CATALOG_PRODUCT_MANAGE_PERMISSION = "catalog.product.manage";
export const CATALOG_PRICE_MANAGE_PERMISSION = "catalog.price.manage";
export const INVENTORY_COST_VIEW_PERMISSION = "inventory.cost.view";
export const ASSISTED_ORDER_CATALOG_VIEW_PERMISSION = "order.create";

type TransactionRunnerPort = Pick<ScopedPostgresTransactionRunner, "run">;
type CommandExecutorPort = Pick<NormalizedCommandExecutor, "execute">;

export interface GuestCatalogReadContext {
  scope: Readonly<StoreScope>;
}

export interface CatalogApiOptions {
  transactions: TransactionRunnerPort;
  commandExecutor: CommandExecutorPort;
  resolveContext(
    request: FastifyRequest,
  ):
    | Promise<NormalizedOperationsRequestContext>
    | NormalizedOperationsRequestContext;
  resolveGuestContext(
    request: FastifyRequest,
  ): Promise<GuestCatalogReadContext> | GuestCatalogReadContext;
  createCommandExecutor?(
    transactions: TransactionRunnerPort,
    transactionOptions: Readonly<TransactionOptions>,
  ): CommandExecutorPort;
}

type ProductStatus = "active" | "sold_out" | "inactive";
type FulfillmentStation = "bar" | "kitchen" | "cashier" | "none";
type ProductKind = "single" | "bundle";
type InventoryControlMode = "tracked" | "not_managed";

interface BundleComponent {
  status?: string;
  productId: string;
  code: string;
  name: string;
  quantity: number;
  sortOrder: number;
  note: string | null;
}

interface BundleComponentInput extends JsonObject {
  productId: string;
  quantity: number;
  sortOrder: number;
  note: string | null;
}

interface BundleChoiceGroup {
  id: string;
  code: string;
  name: string;
  selectionCount: number;
  sortOrder: number;
  options: Array<{ productId:string;code:string;name:string;quantity:number;sortOrder:number;
    available:boolean;unavailableReason:string|null }>;
}

interface BundleChoiceGroupInput extends JsonObject {
  id:string|null;
  code:string;
  name:string;
  selectionCount:number;
  sortOrder:number;
  options:Array<{ productId:string;quantity:number;sortOrder:number }>;
}

interface ProductRow extends Record<string, unknown> {
  sale_quantity_available?: boolean;
  id: string;
  code: string;
  name: string;
  category_code: string;
  fulfillment_station: FulfillmentStation;
  product_kind: ProductKind;
  inventory_control_mode: InventoryControlMode;
  bundle_components: JsonValue;
  bundle_components_available: boolean;
  bundle_choice_groups: JsonValue;
  bundle_choice_groups_available: boolean;
  inventory_configuration_complete: boolean;
  inventory_available: boolean;
  product_snapshot: JsonObject;
  guest_visible: boolean;
  service_window?: unknown;
  search_text: string;
  recommendation_enabled: boolean;
  recommendation_min_guests: number;
  recommendation_max_guests: number;
  recommendation_priority: number;
  recommendation_scene_tags: string[];
  recommendation_intent_tags: string[];
  recommendation_taste_tags: string[];
  recommendation_dwell_tags: string[];
  recommendation_single_wave_eligible: boolean;
  recommendation_expected_prep_minutes: number;
  recommendation_hold_minutes: number;
  recommendation_upgrade_product_id: string | null;
  menu_sort_order: number;
  visible_from:string|null;visible_until:string|null;
  available_from: string | null;
  available_until: string | null;
  supply_window_available?: boolean;
  allowed_channels: string[];
  max_order_quantity: number;
  kds_priority: number;
  fulfillment_sla_seconds: number | null;
  cost_amount_minor: string | null;
  status: ProductStatus;
  standard_price_id: string | null;
  amount_minor: string | null;
  currency: string | null;
  price_valid_from: string | null;
  price_valid_until: string | null;
  created_at: string;
  updated_at: string;
}

interface CatalogProduct {
  availabilityReasons?: string[];
  id: string;
  code: string;
  name: string;
  categoryCode: string;
  fulfillmentStation: FulfillmentStation;
  productKind: ProductKind;
  inventoryControlMode: InventoryControlMode;
  bundleComponents: BundleComponent[];
  bundleChoiceGroups: BundleChoiceGroup[];
  productSnapshot: JsonObject;
  guestVisible: boolean;
  serviceWindow?: ProductServiceWindow | null;
  searchText: string;
  recommendationEnabled: boolean;
  recommendationMinGuests: number;
  recommendationMaxGuests: number;
  recommendationPriority: number;
  recommendationSceneTags: string[];
  recommendationIntentTags: string[];
  recommendationTasteTags: string[];
  recommendationDwellTags: string[];
  recommendationSingleWaveEligible: boolean;
  recommendationExpectedPrepMinutes: number;
  recommendationHoldMinutes: number;
  recommendationUpgradeProductId: string | null;
  menuSortOrder: number;
  visibleFrom:string|null;visibleUntil:string|null;
  availableFrom: string | null;
  availableUntil: string | null;
  allowedChannels: string[];
  maxOrderQuantity: number;
  kdsPriority: number;
  fulfillmentSlaSeconds: number | null;
  costAmountMinor?: number | null;
  status: ProductStatus;
  isAvailable: boolean;
  inventoryConfigurationComplete: boolean;
  inventoryAvailable: boolean;
  standardPrice: {
    id: string;
    amountMinor: string | null;
    currency: string | null;
    validFrom: string | null;
    validUntil: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

interface MenuCategoryRow extends Record<string, unknown> {
  button_labels: Record<string,string>;
  id: string;
  code: string;
  display_name: string;
  parent_code: string | null;
  sort_order: number;
  guest_visible: boolean;
  visible_from:string|null; visible_until:string|null;
  product_count: string | number;
  created_at: string;
  updated_at: string;
}

interface MenuCategory {
  buttonLabels: Record<string,string>;
  id: string;
  code: string;
  displayName: string;
  parentCode: string | null;
  sortOrder: number;
  guestVisible: boolean;
  visibleFrom:string|null; visibleUntil:string|null;
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

interface CategoryRow extends Record<string, unknown> {
  category_code: string;
  product_count: string;
  available_count: string;
}

interface TimestampRow extends Record<string, unknown> {
  effective_at: string;
}

interface IdRow extends Record<string, unknown> {
  id: string;
}

interface ProductListQuery {
  search: string;
  categoryCode: string | null;
  status: ProductStatus | "all";
  guest: boolean;
  limit: number;
  offset: number;
}

interface StandardPriceInput {
  amountMinor: number;
  currency: string;
  reason: string;
}

interface ApiErrorBody {
  error: { code: string; message: string };
}

class CatalogRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogRequestError";
  }
}

class CatalogProductNotFoundError extends Error {
  constructor() {
    super("商品不存在或不属于当前门店");
    this.name = "CatalogProductNotFoundError";
  }
}

class MenuCategoryNotFoundError extends Error {
  constructor() {
    super("菜单分类不存在或不属于当前门店");
    this.name = "MenuCategoryNotFoundError";
  }
}

class MenuCategoryConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MenuCategoryConflictError";
  }
}

class CatalogConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogConflictError";
  }
}

class CatalogCostPermissionError extends Error {
  constructor() {
    super("当前员工没有查看或修改成本的权限");
    this.name = "CatalogCostPermissionError";
  }
}

class AssistedOrderCatalogPermissionError extends Error {
  constructor() {
    super("当前员工没有协助点单权限");
    this.name = "AssistedOrderCatalogPermissionError";
  }
}

export const catalogApiPlugin: FastifyPluginAsync<CatalogApiOptions> = async (
  app,
  options,
) => {
  const priceCommandExecutor = (
    options.createCommandExecutor ?? createConfiguredCommandExecutor
  )(options.transactions, { isolation: "serializable", retryOnConflict: 3 });

  // Assisted ordering needs a complete, read-only sellable catalog. It must
  // not inherit product-management authority merely to place an order.
  app.get("/catalog/assisted-order-products", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request);
      const products = await options.transactions.run(
        context.scope,
        async (transaction) => {
          try {
            await assertLivePermission(
              transaction,
              context.employeeId,
              ASSISTED_ORDER_CATALOG_VIEW_PERMISSION,
            );
          } catch (error) {
            if (error instanceof StaffAccessDeniedError || error instanceof StaffNotFoundError) {
              throw new AssistedOrderCatalogPermissionError();
            }
            throw error;
          }
          return listCompleteAssistedOrderCatalog(transaction);
        },
        { isolation: "repeatable-read", readOnly: true },
      );
      return reply.send({ data: products });
    }),
  );

  app.get('/native/catalog/products', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request);
    const query = readProductListQuery(request.query, false);
    const data = await options.transactions.run(context.scope, async tx => {
      await assertLivePermission(tx, context.employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION);
      const includeCost = await hasLivePermission(tx, context.employeeId, INVENTORY_COST_VIEW_PERMISSION);
      return {currentEmployeeId: context.employeeId, durableProducts: true, configurationProtocol: 1, operationalProtocol: 1,
        categories: (await listMenuCategories(tx)).map(mapMenuCategory),
        canPrice: await hasLivePermission(tx, context.employeeId, CATALOG_PRICE_MANAGE_PERMISSION),
        products: (await listProducts(tx, query)).map(row=>{const product=mapProduct(row,false,includeCost);return {...product,nativeVersion:nativeProductVersion(product)}}),
        offset: query.offset, limit: query.limit};
    }, {readOnly:true});
    return reply.send({data});
  }));

  app.get('/catalog/scan-menu-preview', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request);
    const data = await options.transactions.run(context.scope, async tx => {
      await assertLivePermission(tx, context.employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION);
      const {rows, revision} = await readScanMenu(tx);
      return {revision, data:rows.map(row => {
        const item = publicCatalogProduct(row);
        return { id: item.productId, position: item.menuPosition, tier: item.menuTier, available: item.available, availabilityStatus:item.availabilityStatus,
          categoryName: item.categoryName, imageUrl: item.imageUrl, description: item.description };
      })};
    }, {readOnly:true});
    return reply.header('Cache-Control','private, no-store').send(data);
  }));

  app.post('/catalog/scan-menu-order', async (request, reply) => handleRoute(reply, async () => {
    const context = await resolveStaffContext(options, request);
    const body = readRecord(request.body, '菜单排序');
    if (typeof body.revision !== 'string' || !/^[0-9a-f]{64}$/.test(body.revision)
      || !Array.isArray(body.orderedIds) || body.orderedIds.length < 2 || body.orderedIds.length > 10000) {
      throw new CatalogRequestError('请从扫码菜单选择要排序的商品');
    }
    const revision = body.revision, orderedIds = body.orderedIds.map(id => readUuid(id, '商品'));
    const key = readIdempotencyKey(request);
    const authorize = (tx: ScopedTransaction) => assertLivePermission(tx, context.employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION);
    const command: IdempotentCommand<JsonObject> = {
      ...catalogCommand(request, context, 'catalog.scan-menu.reorder', key, {revision,orderedIds}),
      retryCompletedAfter:undefined, authorizeReplay:authorize, transactionIsolation:'serializable', retryOnConflict:2,
      resultCodec:{encode:value=>value, decode:value=>readJsonObject(value,'排序回执')},
    };
    const result = await options.commandExecutor.execute(command, async tx => {
      await authorize(tx);
      const current = await readScanMenu(tx);
      if (current.revision !== revision) throw new CatalogConflictError('菜单顺序或可售状态已变化，请刷新后重新调整');
      let changes: MenuOrderChange[];
      try {
        changes = scanMenuOrderChanges(current.slots, orderedIds);
      } catch (error) {
        throw new CatalogRequestError(error instanceof Error ? error.message : '菜单顺序无效');
      }
      await tx.query(`UPDATE mbox.products p SET menu_sort_order = v.sort_order, updated_at = clock_timestamp()
        FROM unnest($3::uuid[],$4::integer[]) AS v(id,sort_order)
        WHERE p.tenant_id=$1::uuid AND p.store_id=$2::uuid AND p.id=v.id`,
        [tx.scope.tenantId,tx.scope.storeId,changes.map(item=>item.id),changes.map(item=>item.after)]);
      return {
        result:{updated:changes.length},
        auditEvents:changes.map(item => ({actor:{type:'employee' as const,employeeId:context.employeeId},
          action:'catalog.product.reordered',objectType:'product',objectId:item.id,businessDate:context.businessDate,
          beforeData:{menuSortOrder:item.before},afterData:{menuSortOrder:item.after},requestId:request.id})),
        outboxMessages:changes.map(item => ({businessEventKey:catalogEventKey('catalog.product.reordered:'+item.id,key),
          aggregateType:'product',aggregateId:item.id,aggregateVersion:1,eventType:'catalog.product.reordered.v1',
          payload:{productId:item.id,menuSortOrder:item.after}})),
      };
    });
    return reply.send(executionResponse(result));
  }));

  app.get("/catalog/products", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request);
      const query = readProductListQuery(request.query, false);
      return sendProductList(
        reply,
        options.transactions,
        context.scope,
        query,
        context.employeeId,
      );
    }),
  );

  app.get("/catalog/categories", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request);
      return sendCategoryList(reply, options.transactions, context.scope, false, context.employeeId);
    }),
  );

  // A menu category is presentation/configuration data, not a product rewrite.
  // Keep this separate from the legacy count-only endpoint above so existing
  // staff integrations continue to receive their original contract.
  app.get("/catalog/menu-categories", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request);
      return sendMenuCategoryList(
        reply,
        options.transactions,
        context.scope,
        context.employeeId,
      );
    }),
  );

  for (const native of [false,true]) app.post(native ? "/native/catalog/menu-categories" : "/catalog/menu-categories", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await resolveStaffContext(options, request);
      const input = readCreateMenuCategory(request.body);
      const idempotencyKey = readIdempotencyKey(request);
      const command = menuCategoryCommand(
        request,
        context,
        "catalog.menu-category.create",
        idempotencyKey,
        input,
      );
      const executor = catalogWriteExecutor(options.commandExecutor, context, native, tx => assertLivePermission(tx, context.employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION));
      const execution = await executor.execute(
        command,
        async (transaction) => {
          await assertLivePermission(
            transaction,
            context.employeeId,
            CATALOG_PRODUCT_MANAGE_PERMISSION,
          );
          await assertMenuCategoryParent(
            transaction,
            input.parentCode,
            input.code,
          );
          const inserted = await transaction.query<{ id: string }>(`
            INSERT INTO mbox.menu_categories (
              tenant_id,store_id,code,display_name,parent_code,sort_order,guest_visible,visible_from,visible_until,button_labels
            ) VALUES ($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::integer,$7::boolean,$8,$9,$10::jsonb)
            RETURNING id
          `, [
            transaction.scope.tenantId,
            transaction.scope.storeId,
            input.code,
            input.displayName,
            input.parentCode,
            input.sortOrder,
            input.guestVisible,input.visibleFrom,input.visibleUntil,JSON.stringify(input.buttonLabels ?? {}),
          ]);
          const id = inserted.rows[0]?.id;
          if (id === undefined) throw new Error("Menu category insert did not return an id");
          const category = await getMenuCategory(transaction, id);
          return menuCategoryOutcome(
            request,
            context,
            idempotencyKey,
            "catalog.menu-category.created",
            "catalog.menu-category.created.v1",
            category,
            null,
          );
        },
      );
      return reply
        .code(execution.replayed ? 200 : 201)
        .send(executionResponse(execution));
    }),
  );

  for (const native of [false,true]) app.route<{ Params: { categoryCode: string } }>({
    method:native ? "POST" : "PATCH", url:native ? "/native/catalog/menu-categories/:categoryCode" : "/catalog/menu-categories/:categoryCode", handler:
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await resolveStaffContext(options, request);
        const categoryCode = requiredCode(request.params.categoryCode, "categoryCode");
        const input=readJsonObject(request.body,"请求正文");
        const expected=native ? requiredText(input.expectedUpdatedAt,"expectedUpdatedAt",100) : null;
        const patch = readUpdateMenuCategory(native ? input.patch : request.body);
        const idempotencyKey = readIdempotencyKey(request);
        const command = menuCategoryCommand(
          request,
          context,
          "catalog.menu-category.update",
          idempotencyKey,
          { categoryCode, ...patch, ...(native ? {expectedUpdatedAt:expected} : {}) },
        );
        const executor = catalogWriteExecutor(options.commandExecutor, context, native, tx => assertLivePermission(tx, context.employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION));
        const execution = await executor.execute(
          command,
          async (transaction) => {
            await assertLivePermission(
              transaction,
              context.employeeId,
              CATALOG_PRODUCT_MANAGE_PERMISSION,
            );
            const before = await getMenuCategoryByCode(transaction, categoryCode, true);
            if(native && before.updatedAt!==expected)throw new NativePhysicalNotCommittedError('分类已变化，本次未提交，请刷新原分类');
            const afterInput = {
              displayName: patch.displayName ?? before.displayName,
              buttonLabels: patch.buttonLabels ?? before.buttonLabels,
              parentCode: patch.parentCode === undefined ? before.parentCode : patch.parentCode,
              sortOrder: patch.sortOrder ?? before.sortOrder,
              guestVisible: patch.guestVisible ?? before.guestVisible,
              visibleFrom:patch.visibleFrom===undefined?before.visibleFrom:patch.visibleFrom,
              visibleUntil:patch.visibleUntil===undefined?before.visibleUntil:patch.visibleUntil,
            };
            await assertMenuCategoryParent(
              transaction,
              afterInput.parentCode,
              before.code,
            );
            await assertMenuCategoryStructure(
              transaction,
              before,
              afterInput.parentCode,
              afterInput.guestVisible,
            );
            await transaction.query(`
              UPDATE mbox.menu_categories
              SET display_name=$4::text,
                  parent_code=$5::text,
                  sort_order=$6::integer,
                  guest_visible=$7::boolean,visible_from=$8,visible_until=$9,button_labels=$10::jsonb,
                  updated_at=clock_timestamp()
              WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
            `, [
              transaction.scope.tenantId,
              transaction.scope.storeId,
              before.id,
              afterInput.displayName,
              afterInput.parentCode,
              afterInput.sortOrder,
              afterInput.guestVisible,afterInput.visibleFrom,afterInput.visibleUntil,JSON.stringify(afterInput.buttonLabels),
            ]);
            const category = await getMenuCategory(transaction, before.id);
            return menuCategoryOutcome(
              request,
              context,
              idempotencyKey,
              "catalog.menu-category.updated",
              "catalog.menu-category.updated.v1",
              category,
              before,
            );
          },
        );
        return reply.send(executionResponse(execution));
      }),
  });

  app.get("/guest/catalog/products", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await resolveGuestContext(options, request);
      const query = readProductListQuery(request.query, true);
      return sendProductList(
        reply,
        options.transactions,
        context.scope,
        query,
      );
    }),
  );

  app.get("/guest/catalog/categories", async (request, reply) =>
    handleRoute(reply, async () => {
      const context = await resolveGuestContext(options, request);
      return sendCategoryList(reply, options.transactions, context.scope, true);
    }),
  );

  for (const native of [false,true]) app.post(native ? "/native/catalog/products" : "/catalog/products", async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await resolveStaffContext(options, request);
        const input = readCreateProduct(request.body);
        assertAutomaticProductCostInput(
          input.productKind,
          input.inventoryControlMode,
          input.costAmountProvided,
        );
        const operational = input.operationalFields;
        const automaticCost = hasAutomaticProductCost(
          input.productKind,
          input.inventoryControlMode,
        );
      const idempotencyKey = readIdempotencyKey(request);
      const command = catalogCommand(
        request,
        context,
        "catalog.product.create",
        idempotencyKey,
        input,
      );
      let mayReadCost=false;
      const executor=catalogWriteExecutor(options.commandExecutor,context,native,async tx=>{
        await assertLivePermission(tx,context.employeeId,CATALOG_PRODUCT_MANAGE_PERMISSION);
        if(input.standardPrice!==null)await assertLivePermission(tx,context.employeeId,CATALOG_PRICE_MANAGE_PERMISSION);
        if(input.costAmountProvided)await assertCostPermission(tx,context.employeeId);
        mayReadCost=await hasLivePermission(tx,context.employeeId,INVENTORY_COST_VIEW_PERMISSION);
      });
      const execution = await executor.execute(
        command,
        async (transaction) => {
          await assertLivePermission(
            transaction,
            context.employeeId,
            CATALOG_PRODUCT_MANAGE_PERMISSION,
          );
          const canViewCost = await hasLivePermission(
            transaction,
            context.employeeId,
            INVENTORY_COST_VIEW_PERMISSION,
          );
          if (input.costAmountProvided) {
            await assertCostPermission(transaction, context.employeeId);
          }
          if (input.standardPrice !== null) {
            await assertLivePermission(
              transaction,
              context.employeeId,
              CATALOG_PRICE_MANAGE_PERMISSION,
            );
          }
          const result = await transaction.query<IdRow>(
            `
        INSERT INTO mbox.products (
          tenant_id, store_id, code, name, category_code,
          fulfillment_station, product_kind, product_snapshot, status,
          guest_visible, search_text, recommendation_enabled,
          recommendation_min_guests, recommendation_max_guests,
          recommendation_priority, recommendation_scene_tags, recommendation_intent_tags,
          recommendation_taste_tags, recommendation_dwell_tags,
          recommendation_single_wave_eligible, recommendation_expected_prep_minutes,
          recommendation_hold_minutes, recommendation_upgrade_product_id,
          menu_sort_order, available_from, available_until, allowed_channels,
          max_order_quantity, kds_priority, fulfillment_sla_seconds, cost_amount_minor,
          inventory_control_mode, cost_source,visible_from,visible_until
        ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::jsonb, $9,
          $10::boolean, $11::text, $12::boolean, $13::smallint, $14::smallint,
          $15::smallint, $16::text[], $17::text[], $18::text[], $19::text[],
          $20::boolean, $21::smallint, $22::smallint, $23::uuid,
          $24::integer, $25::time, $26::time, $27::text[],
          $28::smallint, $29::smallint, $30::integer, $31::bigint, $32::text, $33::text,$34::timestamptz,$35::timestamptz)
        RETURNING id
      `,
            [
              transaction.scope.tenantId,
              transaction.scope.storeId,
              input.code,
              input.name,
              input.categoryCode,
              input.fulfillmentStation,
              input.productKind,
              JSON.stringify(persistedDisplaySnapshot(operational)),
              input.status,
              operational.guestVisible,
              operational.searchText,
              operational.recommendationEnabled,
              operational.recommendationMinGuests,
              operational.recommendationMaxGuests,
              operational.recommendationPriority,
              operational.recommendationSceneTags,
              operational.recommendationIntentTags,
              operational.recommendationTasteTags,
              operational.recommendationDwellTags,
              operational.recommendationSingleWaveEligible,
              operational.recommendationExpectedPrepMinutes,
              operational.recommendationHoldMinutes,
              operational.recommendationUpgradeProductId,
              operational.menuSortOrder,
              operational.availableFrom,
              operational.availableUntil,
              operational.allowedChannels,
              operational.maxOrderQuantity,
              operational.kdsPriority,
              operational.fulfillmentSlaSeconds,
              automaticCost ? null : operational.costAmountMinor,
              input.inventoryControlMode,
              automaticCost || operational.costAmountMinor === null
                ? "incomplete"
                : "manual",
              input.visibleFrom??null,input.visibleUntil??null,
            ],
          );
          const productId = result.rows[0]?.id;
          if (productId === undefined) throw new Error("Product insert did not return an id");
          if (operational.serviceWindow) await saveProductServiceWindow(transaction, productId, operational.serviceWindow);
          await replaceBundleComponents(transaction, productId, input.bundleComponents);
          await replaceBundleChoiceGroups(transaction, productId, input.bundleChoiceGroups);
          if (input.productKind === "bundle") {
            await new InventoryRepository(transaction).synchronizeBundleCostsForComponentProducts(
              [...input.bundleComponents.map((component) => component.productId),
                ...input.bundleChoiceGroups.flatMap((group)=>group.options.map((option)=>option.productId))],
            );
            if(input.bundleChoiceGroups.length>0){
              await markBundleChoiceCostIncomplete(transaction,productId);
            }
          }
          if (input.standardPrice !== null) {
            await replaceCurrentStandardPrice(transaction, productId, input.standardPrice);
          }
          if(input.productKind==='bundle')await assertActiveBundleChoiceChannels(transaction,productId);
          const product = mapProduct(await getProduct(transaction, productId));
          return catalogOutcome(
            request,
            context,
            idempotencyKey,
            "catalog.product.created",
            "catalog.product.created.v1",
            product,
            null,
            product,
            input.standardPrice?.reason ?? null,
            canViewCost,
          );
        },
      );
      return reply
        .code(execution.replayed ? 200 : 201)
        .send(executionResponse({...execution,value:redactProductCost(execution.value,mayReadCost)}));
    }),
  );

  const productUpdateHandler = (native: boolean) =>
    async (request: FastifyRequest<{Params:{productId:string}}>, reply: FastifyReply) =>
      handleRoute(reply, async () => {
        const context = await resolveStaffContext(options, request);
        const productId = readUuid(request.params.productId, "productId");
        const input = native ? readJsonObject(request.body, "请求正文") : null;
        const expected = input?.expectedVersion;
        if (native && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))) throw new CatalogRequestError('请先刷新原商品版本');
        const rawPatch = native ? readJsonObject(input!.patch, "patch") : request.body;
        if (native && Object.keys(rawPatch as JsonObject).some(key => !['status','guestVisible','menuSortOrder','standardPrice','name','categoryCode','fulfillmentStation','productKind','inventoryControlMode','bundleComponents','bundleChoiceGroups','availableFrom','availableUntil','allowedChannels','maxOrderQuantity','kdsPriority','fulfillmentSlaSeconds','searchText','productSnapshot','costChangeReason',...PRODUCT_OPERATIONAL_INPUT_KEYS].includes(key))) throw new CatalogRequestError('该入口不支持该商品配置字段');
        const patch = readUpdateProduct(rawPatch);
        const idempotencyKey = readIdempotencyKey(request);
        const command = catalogCommand(
          request,
          context,
          "catalog.product.update",
          idempotencyKey,
          { productId, ...patch, ...(native ? {expectedVersion: expected} : {}) },
        );
        let mayReadCost = false;
        const executor = catalogWriteExecutor(options.commandExecutor, context, native, async tx => {
          await assertLivePermission(tx, context.employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION);
          if (patch.standardPrice !== null) await assertLivePermission(tx, context.employeeId, CATALOG_PRICE_MANAGE_PERMISSION);
          if (patch.costAmountProvided) await assertCostPermission(tx, context.employeeId);
          mayReadCost = await hasLivePermission(tx, context.employeeId, INVENTORY_COST_VIEW_PERMISSION);
        });
        const execution = await executor.execute(
          command,
          async (transaction) => {
            await assertLivePermission(
              transaction,
              context.employeeId,
              CATALOG_PRODUCT_MANAGE_PERMISSION,
            );
            const canViewCost = await hasLivePermission(
              transaction,
              context.employeeId,
              INVENTORY_COST_VIEW_PERMISSION,
            );
            if (patch.standardPrice !== null) {
              await assertLivePermission(
                transaction,
                context.employeeId,
                CATALOG_PRICE_MANAGE_PERMISSION,
              );
            }
            await lockProduct(transaction, productId);
            const before = mapProduct(await getProduct(transaction, productId));
            if (native && nativeProductVersion(before) !== expected) throw new NativePhysicalNotCommittedError('商品已被其他员工修改，本次未提交，请刷新后重新核对');
            const targetKind = patch.productKind ?? before.productKind;
            const targetInventoryControlMode =
              patch.inventoryControlMode ?? before.inventoryControlMode;
            assertAutomaticProductCostInput(
              targetKind,
              targetInventoryControlMode,
              patch.costAmountProvided,
            );
            if (patch.costAmountProvided) {
              await assertCostPermission(transaction, context.employeeId);
            }
            const displaySnapshot = patch.productSnapshot ?? before.productSnapshot;
            const operational = strongProductOperationalFields(
              patch.operationalInput,
              { code: before.code, name: patch.name ?? before.name },
              displaySnapshot,
              before,
            );
            const costBasisChanged = targetKind !== before.productKind
              || targetInventoryControlMode !== before.inventoryControlMode;
            const targetUsesAutomaticCost = hasAutomaticProductCost(
              targetKind,
              targetInventoryControlMode,
            );
            // Switching between a managed recipe/bundle and a non-managed
            // product must never re-label the old cost as the new product's
            // current cost.  It remains incomplete until its new basis is
            // confirmed by a receipt, recipe or bundle calculation.
            const storedCostAmountMinor = costBasisChanged
              ? null
              : operational.costAmountMinor;
            const costChanged = storedCostAmountMinor !== before.costAmountMinor;
            const manualCostChanged = !targetUsesAutomaticCost
              && patch.costAmountProvided
              && costChanged;
            if (manualCostChanged && patch.costChangeReason === null) {
              throw new CatalogRequestError("修改成本时必须填写成本变更原因");
            }
            const targetStation = patch.fulfillmentStation ?? before.fulfillmentStation;
            const targetComponents = patch.bundleComponents ?? before.bundleComponents.map(componentInput);
            const targetChoiceGroups = patch.bundleChoiceGroups ?? before.bundleChoiceGroups.map(choiceGroupInput);
            assertProductShape(targetKind, targetStation, targetComponents, targetChoiceGroups);
            if (before.productKind === "single" && targetKind === "bundle") {
              await assertProductIsNotAComponent(transaction, productId);
            }
            if (before.productKind === "bundle" && targetKind === "single") {
              await deleteBundleComponents(transaction, productId);
              await deleteBundleChoiceGroups(transaction, productId);
            }
            const result = await transaction.query<IdRow>(
              `
          UPDATE mbox.products
          SET name = COALESCE($4::text, name),
              category_code = COALESCE($5::text, category_code),
              fulfillment_station = COALESCE($6::text, fulfillment_station),
              product_kind = COALESCE($7::text, product_kind),
              product_snapshot = $8::jsonb,
              status = COALESCE($9::text, status),
              guest_visible = $10::boolean,
              search_text = $11::text,
              recommendation_enabled = $12::boolean,
              recommendation_min_guests = $13::smallint,
              recommendation_max_guests = $14::smallint,
              recommendation_priority = $15::smallint,
              recommendation_scene_tags = $16::text[],
              recommendation_intent_tags = $17::text[],
              recommendation_taste_tags = $18::text[],
              recommendation_dwell_tags = $19::text[],
              recommendation_single_wave_eligible = $20::boolean,
              recommendation_expected_prep_minutes = $21::smallint,
              recommendation_hold_minutes = $22::smallint,
              recommendation_upgrade_product_id = $23::uuid,
              menu_sort_order = $24::integer,
              visible_from=$34::timestamptz,visible_until=$35::timestamptz,
              available_from = $25::time,
              available_until = $26::time,
              allowed_channels = $27::text[],
              max_order_quantity = $28::smallint,
              kds_priority = $29::smallint,
              fulfillment_sla_seconds = $30::integer,
              cost_amount_minor = $31::bigint,
              cost_source = CASE
                WHEN $33::boolean THEN 'incomplete'
                WHEN (COALESCE($7::text, product_kind) = 'bundle'
                  OR COALESCE($32::text, inventory_control_mode) = 'tracked')
                  AND $31::bigint IS NULL
                  AND $31::bigint IS DISTINCT FROM cost_amount_minor THEN 'incomplete'
                WHEN $31::bigint IS DISTINCT FROM cost_amount_minor THEN 'manual'
                ELSE cost_source
              END,
              recipe_cost_version_id = CASE
                WHEN $33::boolean THEN NULL
                WHEN (COALESCE($7::text, product_kind) = 'bundle'
                  OR COALESCE($32::text, inventory_control_mode) = 'tracked')
                  AND $31::bigint IS NULL
                  AND $31::bigint IS DISTINCT FROM cost_amount_minor THEN NULL
                WHEN $31::bigint IS DISTINCT FROM cost_amount_minor THEN NULL
                ELSE recipe_cost_version_id
              END,
              inventory_control_mode = COALESCE($32::text, inventory_control_mode),
              updated_at = clock_timestamp()
          WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
          RETURNING id
        `,
              [
                transaction.scope.tenantId,
                transaction.scope.storeId,
                productId,
                patch.name,
                patch.categoryCode,
                patch.fulfillmentStation,
                patch.productKind,
                JSON.stringify(persistedDisplaySnapshot(operational)),
                patch.status,
                operational.guestVisible,
                operational.searchText,
                operational.recommendationEnabled,
                operational.recommendationMinGuests,
                operational.recommendationMaxGuests,
                operational.recommendationPriority,
                operational.recommendationSceneTags,
                operational.recommendationIntentTags,
                operational.recommendationTasteTags,
                operational.recommendationDwellTags,
                operational.recommendationSingleWaveEligible,
                operational.recommendationExpectedPrepMinutes,
                operational.recommendationHoldMinutes,
                operational.recommendationUpgradeProductId,
                operational.menuSortOrder,
                operational.availableFrom,
                operational.availableUntil,
                operational.allowedChannels,
                operational.maxOrderQuantity,
                operational.kdsPriority,
                operational.fulfillmentSlaSeconds,
                storedCostAmountMinor,
                patch.inventoryControlMode,
                costBasisChanged,
                patch.operationalInput.visibleFrom===undefined?before.visibleFrom:categoryInstant(patch.operationalInput.visibleFrom),
                patch.operationalInput.visibleUntil===undefined?before.visibleUntil:categoryInstant(patch.operationalInput.visibleUntil),
              ],
            );
            if (result.rowCount !== 1) throw new CatalogProductNotFoundError();
            if (patch.operationalInput.serviceWindow !== undefined) await saveProductServiceWindow(transaction, productId, patch.operationalInput.serviceWindow);
            else if (patch.operationalInput.availableFrom !== undefined || patch.operationalInput.availableUntil !== undefined) await validateProductServiceWindowOverlaps(transaction,productId);
            if (
              targetKind === "bundle" &&
              (patch.bundleComponents !== null || patch.bundleChoiceGroups!==null || before.productKind !== targetKind)
            ) {
              await replaceBundleComponents(transaction, productId, targetComponents);
              await replaceBundleChoiceGroups(transaction, productId, targetChoiceGroups);
              await new InventoryRepository(transaction).synchronizeBundleCostsForComponentProducts(
                [...targetComponents.map((component) => component.productId),
                  ...targetChoiceGroups.flatMap((group)=>group.options.map((option)=>option.productId))],
              );
              if(targetChoiceGroups.length>0){
                await markBundleChoiceCostIncomplete(transaction,productId);
              }
            } else if (costChanged && targetKind === "single") {
              await new InventoryRepository(transaction).synchronizeBundleCostsForComponentProducts([productId]);
            }
            if (patch.standardPrice !== null) {
              await replaceCurrentStandardPrice(transaction, productId, patch.standardPrice);
            }
            if(targetKind==='bundle')await assertActiveBundleChoiceChannels(transaction,productId);
            const product = mapProduct(
              await getProduct(transaction, productId),
            );
            return catalogOutcome(
              request,
              context,
              idempotencyKey,
              "catalog.product.updated",
              "catalog.product.updated.v1",
              product,
              before,
              product,
              catalogChangeReason(
                patch.standardPrice?.reason ?? null,
                manualCostChanged ? patch.costChangeReason : null,
              ),
              canViewCost,
            );
          },
        );
        return reply.send(executionResponse({...execution, value: redactProductCost(execution.value, mayReadCost)}));
      });
  app.patch<{Params:{productId:string}}>('/catalog/products/:productId', productUpdateHandler(false));
  app.post<{Params:{productId:string}}>('/native/catalog/products/:productId', productUpdateHandler(true));

  app.get<{Params:{productId:string}}>('/catalog/products/:productId/sale-quantity', async (request,reply)=>
    handleRoute(reply,async()=>{
      const context=await resolveStaffContext(options,request);
      const productId=readUuid(request.params.productId,'productId');
      const data=await options.transactions.run(context.scope,async transaction=>{
        await assertLivePermission(transaction,context.employeeId,CATALOG_PRODUCT_MANAGE_PERMISSION);
        return readSaleQuantity(transaction,productId);
      },{readOnly:true});
      return reply.send({data});
    }));
  app.post<{Params:{productId:string}}>('/catalog/products/:productId/sale-quantity', async (request,reply)=>
    handleRoute(reply,async()=>{
      const context=await resolveStaffContext(options,request);
      const productId=readUuid(request.params.productId,'productId');
      const body=readRecord(request.body,'可售数量');
      const remaining=body.remaining===null?null:readInteger(body.remaining,'剩余可售份数',0,1000000);
      if(typeof body.expectedVersion!=='string'||!/^\d{1,18}$/.test(body.expectedVersion))throw new CatalogRequestError('请重新读取当前可售数量');
      const expectedVersion=body.expectedVersion;
      const key=readIdempotencyKey(request);
      const command:IdempotentCommand<JsonObject>={
        ...catalogCommand(request,context,'catalog.product.sale-quantity',key,{productId,remaining,expectedVersion}),
        retryCompletedAfter:undefined,
        resultCodec:{encode:value=>value,decode:value=>readJsonObject(value,'可售数量回执')},
      };
      // Live permission is rechecked even when returning an idempotent result.
      const executor=nativePhysicalExecutor(options.commandExecutor,context,async tx=>{
        await assertLivePermission(tx,context.employeeId,CATALOG_PRODUCT_MANAGE_PERMISSION);
      });
      const execution=await executor.execute(command,async transaction=>{
        await assertLivePermission(transaction,context.employeeId,CATALOG_PRODUCT_MANAGE_PERMISSION);
        await lockProduct(transaction,productId);
        const before=await readSaleQuantity(transaction,productId);
        if(before.version!==expectedVersion)throw new CatalogConflictError('可售数量已变化，本次未保存。请重新读取后核对剩余份数');
        await transaction.query(`UPDATE mbox.products SET sale_remaining_quantity=$4,
          sale_quantity_generation=sale_quantity_generation+CASE WHEN (sale_remaining_quantity IS NULL) IS DISTINCT FROM ($4::integer IS NULL) THEN 1 ELSE 0 END,
          sale_quantity_version=sale_quantity_version+1 WHERE tenant_id=$1 AND store_id=$2 AND id=$3`,
          [transaction.scope.tenantId,transaction.scope.storeId,productId,remaining]);
        const after=await readSaleQuantity(transaction,productId);
        return {result:after,auditEvents:[{actor:{type:'employee',employeeId:context.employeeId},
          action:'catalog.product.sale_quantity.changed',objectType:'product',objectId:productId,
          businessDate:context.businessDate,beforeData:before,afterData:after,requestId:request.id}],outboxMessages:[]};
      });
      return reply.send(executionResponse(execution));
    }));

  app.put<{ Params: { productId: string } }>(
    "/catalog/products/:productId/standard-price",
    async (request, reply) =>
      handleRoute(reply, async () => {
        const context = await resolveStaffContext(options, request);
        const productId = readUuid(request.params.productId, "productId");
        const price = readStandardPrice(request.body);
        const idempotencyKey = readIdempotencyKey(request);
        const command = catalogCommand(
          request,
          context,
          "catalog.standard-price.replace",
          idempotencyKey,
          { productId, ...price },
        );
        let mayReadCost = false;
        const executor = catalogWriteExecutor(priceCommandExecutor, context, false, async tx => {
          await assertLivePermission(tx, context.employeeId, CATALOG_PRICE_MANAGE_PERMISSION);
          mayReadCost = await hasLivePermission(tx, context.employeeId, INVENTORY_COST_VIEW_PERMISSION);
        });
        const execution = await executor.execute(
          command,
          async (transaction) => {
            await assertLivePermission(
              transaction,
              context.employeeId,
              CATALOG_PRICE_MANAGE_PERMISSION,
            );
            const canViewCost = await hasLivePermission(
              transaction,
              context.employeeId,
              INVENTORY_COST_VIEW_PERMISSION,
            );
            await lockProduct(transaction, productId);
            const before = mapProduct(await getProduct(transaction, productId));
            await replaceCurrentStandardPrice(transaction, productId, price);
            const product = mapProduct(
              await getProduct(transaction, productId),
            );
            return catalogOutcome(
              request,
              context,
              idempotencyKey,
              "catalog.standard_price.changed",
              "catalog.standard_price.changed.v1",
              product,
              before,
              product,
              price.reason,
              canViewCost,
            );
          },
        );
        return reply.send(executionResponse({...execution, value: redactProductCost(execution.value, mayReadCost)}));
      }),
  );
};

async function sendProductList(
  reply: FastifyReply,
  transactions: TransactionRunnerPort,
  scope: Readonly<StoreScope>,
  query: Readonly<ProductListQuery>,
  employeeId?: string,
): Promise<FastifyReply> {
  const result = await transactions.run(
    scope,
    async (transaction) => {
      let includeCost = false;
      if (employeeId !== undefined) {
        await assertLivePermission(transaction, employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION);
        try {
          await assertLivePermission(transaction, employeeId, INVENTORY_COST_VIEW_PERMISSION);
          includeCost = true;
        } catch (error) {
          if (!(error instanceof StaffAccessDeniedError)) throw error;
        }
      }
      return { products: await listProducts(transaction, query), includeCost };
    },
    { readOnly: true },
  );
  return reply.send({
    data: result.products.map((row) => mapProduct(row, query.guest, result.includeCost)),
    page: {
      limit: query.limit,
      offset: query.offset,
      returned: result.products.length,
    },
  });
}

async function sendCategoryList(
  reply: FastifyReply,
  transactions: TransactionRunnerPort,
  scope: Readonly<StoreScope>,
  guest: boolean,
  employeeId?: string,
): Promise<FastifyReply> {
  const categories = await transactions.run(scope, async (transaction) => {
    if (employeeId !== undefined) {
      await assertLivePermission(transaction, employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION);
    }
    return listCategories(transaction, guest);
  }, {
    readOnly: true,
  });
  return reply.send({
    data: categories.map((row) => ({
      code: row.category_code,
      productCount: Number(row.product_count),
      availableCount: Number(row.available_count),
    })),
  });
}

async function sendMenuCategoryList(
  reply: FastifyReply,
  transactions: TransactionRunnerPort,
  scope: Readonly<StoreScope>,
  employeeId: string,
): Promise<FastifyReply> {
  const categories = await transactions.run(scope, async (transaction) => {
    await assertLivePermission(transaction, employeeId, CATALOG_PRODUCT_MANAGE_PERMISSION);
    return listMenuCategories(transaction);
  }, { readOnly: true });
  return reply.send({ data: categories.map(mapMenuCategory) });
}

async function listMenuCategories(transaction: ScopedTransaction): Promise<MenuCategoryRow[]> {
  const result = await transaction.query<MenuCategoryRow>(`
    SELECT category.id,category.code,category.display_name,category.button_labels,category.parent_code,
      category.sort_order,category.guest_visible,category.visible_from::text,category.visible_until::text,
      count(product.id)::text AS product_count,
      category.created_at::text,category.updated_at::text
    FROM mbox.menu_categories AS category
    LEFT JOIN mbox.products AS product
      ON product.tenant_id=category.tenant_id
     AND product.store_id=category.store_id
     AND product.category_code=category.code
    WHERE category.tenant_id=$1::uuid AND category.store_id=$2::uuid
    GROUP BY category.id,category.code,category.display_name,category.parent_code,
      category.sort_order,category.guest_visible,category.created_at,category.updated_at
    ORDER BY CASE WHEN category.parent_code IS NULL THEN 0 ELSE 1 END,
      category.sort_order,category.display_name,category.code
  `, [transaction.scope.tenantId, transaction.scope.storeId]);
  return result.rows;
}

async function getMenuCategory(
  transaction: ScopedTransaction,
  id: string,
): Promise<MenuCategory> {
  const result = await transaction.query<MenuCategoryRow>(`
    SELECT category.id,category.code,category.display_name,category.button_labels,category.parent_code,
      category.sort_order,category.guest_visible,category.visible_from::text,category.visible_until::text,
      count(product.id)::text AS product_count,
      category.created_at::text,category.updated_at::text
    FROM mbox.menu_categories AS category
    LEFT JOIN mbox.products AS product
      ON product.tenant_id=category.tenant_id
     AND product.store_id=category.store_id
     AND product.category_code=category.code
    WHERE category.tenant_id=$1::uuid AND category.store_id=$2::uuid
      AND category.id=$3::uuid
    GROUP BY category.id,category.code,category.display_name,category.parent_code,
      category.sort_order,category.guest_visible,category.created_at,category.updated_at
  `, [transaction.scope.tenantId, transaction.scope.storeId, id]);
  const row = result.rows[0];
  if (row === undefined) throw new MenuCategoryNotFoundError();
  return mapMenuCategory(row);
}

async function getMenuCategoryByCode(
  transaction: ScopedTransaction,
  code: string,
  lock = false,
): Promise<MenuCategory> {
  if (lock) {
    const locked = await transaction.query<{ id: string }>(`
      SELECT id
      FROM mbox.menu_categories
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND code=$3::text
      FOR UPDATE
    `, [transaction.scope.tenantId, transaction.scope.storeId, code]);
    const id = locked.rows[0]?.id;
    if (id === undefined) throw new MenuCategoryNotFoundError();
    return getMenuCategory(transaction, id);
  }
  const result = await transaction.query<MenuCategoryRow>(`
    SELECT category.id,category.code,category.display_name,category.button_labels,category.parent_code,
      category.sort_order,category.guest_visible,category.visible_from::text,category.visible_until::text,
      count(product.id)::text AS product_count,
      category.created_at::text,category.updated_at::text
    FROM mbox.menu_categories AS category
    LEFT JOIN mbox.products AS product
      ON product.tenant_id=category.tenant_id
     AND product.store_id=category.store_id
     AND product.category_code=category.code
    WHERE category.tenant_id=$1::uuid AND category.store_id=$2::uuid
      AND category.code=$3::text
    GROUP BY category.id,category.code,category.display_name,category.parent_code,
      category.sort_order,category.guest_visible,category.created_at,category.updated_at
  `, [transaction.scope.tenantId, transaction.scope.storeId, code]);
  const row = result.rows[0];
  if (row === undefined) throw new MenuCategoryNotFoundError();
  return mapMenuCategory(row);
}

async function assertMenuCategoryParent(
  transaction: ScopedTransaction,
  parentCode: string | null,
  categoryCode: string,
): Promise<void> {
  if (parentCode === null) return;
  if (parentCode === categoryCode) {
    throw new MenuCategoryConflictError("分类不能设为自己的上级分类");
  }
  const parent = await transaction.query<Pick<MenuCategoryRow, "parent_code">>(`
    SELECT parent_code
    FROM mbox.menu_categories
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND code=$3::text
    FOR KEY SHARE
  `, [transaction.scope.tenantId, transaction.scope.storeId, parentCode]);
  const row = parent.rows[0];
  if (row === undefined) {
    throw new MenuCategoryConflictError("上级分类不存在，请先创建一级分类");
  }
  if (row.parent_code !== null) {
    throw new MenuCategoryConflictError("顾客菜单目前只支持一级和二级分类");
  }
}

async function assertMenuCategoryStructure(
  transaction: ScopedTransaction,
  before: Readonly<MenuCategory>,
  nextParentCode: string | null,
  nextGuestVisible: boolean,
): Promise<void> {
  if (before.parentCode === null && nextParentCode !== null) {
    const children = await transaction.query<{ id: string }>(`
      SELECT id
      FROM mbox.menu_categories
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND parent_code=$3::text
      LIMIT 1
      FOR KEY SHARE
    `, [transaction.scope.tenantId, transaction.scope.storeId, before.code]);
    if (children.rows[0] !== undefined) {
      throw new MenuCategoryConflictError("已有二级分类的一级分类不能再移动到其他分类下");
    }
  }
  if (before.parentCode === null && !nextGuestVisible) {
    const visibleChildren = await transaction.query<{ id: string }>(`
      SELECT id
      FROM mbox.menu_categories
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND parent_code=$3::text
        AND guest_visible=true
      LIMIT 1
      FOR KEY SHARE
    `, [transaction.scope.tenantId, transaction.scope.storeId, before.code]);
    if (visibleChildren.rows[0] !== undefined) {
      throw new MenuCategoryConflictError("请先隐藏或移动该一级分类下的顾客可见二级分类");
    }
  }
}

function mapMenuCategory(row: MenuCategoryRow): MenuCategory {
  return {
    id: row.id,
    code: row.code,
    displayName: row.display_name,
    buttonLabels: row.button_labels ?? {},
    parentCode: row.parent_code,
    sortOrder: Number(row.sort_order),
    guestVisible: row.guest_visible,
    visibleFrom:row.visible_from??null,visibleUntil:row.visible_until??null,
    productCount: Number(row.product_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readScanMenu(tx: ScopedTransaction) {
  const rows = await searchGuestCatalog(tx, null, {search:'', categoryCode:null, offset:0, limit:10001, tableMenuOrder:true});
  if (rows.length > 10000) throw new CatalogRequestError('预览商品超出可读取范围');
  const slots = rows.map(row => ({id:row.id, sortOrder:row.menu_sort_order, tier:row.display_tier!}));
  const revision = createHash('sha256').update(JSON.stringify(slots)).digest('hex');
  return {rows, slots, revision};
}

async function listProducts(
  transaction: ScopedTransaction,
  query: Readonly<ProductListQuery>,
): Promise<ProductRow[]> {
  const result = await transaction.query<ProductRow>(
    `
    SELECT product.id, product.code, product.name, product.category_code,
      product.fulfillment_station, product.product_kind, product.inventory_control_mode,
      COALESCE(component_list.items, '[]'::jsonb) AS bundle_components,
      COALESCE(component_list.all_available, false) AS bundle_components_available,
      COALESCE(choice_group_list.items,'[]'::jsonb) AS bundle_choice_groups,
      COALESCE(choice_group_list.all_available,false) AS bundle_choice_groups_available,
      COALESCE(inventory_readiness.configuration_complete, false) AS inventory_configuration_complete,
      mbox.product_sale_quantity_available(product.tenant_id,product.store_id,product.id) AS sale_quantity_available,
      (COALESCE(inventory_stock.available, false) AND mbox.product_sale_quantity_available(product.tenant_id,product.store_id,product.id)) AS inventory_available,
      product.product_snapshot, product.guest_visible,product.visible_from::text,product.visible_until::text, mbox.product_service_window_json(product.tenant_id,product.store_id,product.id,NULL) AS service_window, product.search_text,
      product.recommendation_enabled, product.recommendation_min_guests,
      product.recommendation_max_guests, product.recommendation_priority,
      product.recommendation_scene_tags, product.recommendation_intent_tags,
      product.recommendation_taste_tags, product.recommendation_dwell_tags,
      product.recommendation_single_wave_eligible,
      product.recommendation_expected_prep_minutes, product.recommendation_hold_minutes,
      product.recommendation_upgrade_product_id,
      product.menu_sort_order, to_char(product.available_from, 'HH24:MI') AS available_from,
      to_char(product.available_until, 'HH24:MI') AS available_until,
      (mbox.product_base_service_deadline(product.tenant_id,product.store_id,product.id) IS NOT NULL) AS supply_window_available,
      product.allowed_channels, product.max_order_quantity, product.kds_priority,
      product.fulfillment_sla_seconds,
      product.cost_amount_minor::text, product.status,
      price.id AS standard_price_id, price.amount_minor::text,
      price.currency, price.valid_from::text AS price_valid_from,
      price.valid_until::text AS price_valid_until,
      product.created_at::text, product.updated_at::text
    FROM mbox.products AS product
    JOIN mbox.stores AS store
      ON store.tenant_id = product.tenant_id AND store.id = product.store_id
    LEFT JOIN LATERAL (
      SELECT candidate.id, candidate.amount_minor, candidate.currency,
        candidate.valid_from, candidate.valid_until
      FROM mbox.product_prices AS candidate
      WHERE candidate.tenant_id = product.tenant_id
        AND candidate.store_id = product.store_id
        AND candidate.product_id = product.id
        AND candidate.price_type = 'standard'
        AND candidate.currency = store.currency
        AND candidate.valid_from <= statement_timestamp()
        AND (candidate.valid_until IS NULL OR candidate.valid_until > statement_timestamp())
      ORDER BY candidate.valid_from DESC, candidate.id DESC
      LIMIT 1
    ) AS price ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(
        jsonb_build_object(
          'productId', component_product.id,
          'code', component_product.code,
          'name', component_product.name,
          'status', component_product.status,
          'quantity', component.quantity,
          'sortOrder', component.sort_order,
          'note', component.note
        ) ORDER BY component.sort_order, component.id
      ) AS items,
      count(*) > 0 AND bool_and(component_product.status = 'active') AS all_available
      FROM mbox.product_bundle_components AS component
      JOIN mbox.products AS component_product
        ON component_product.tenant_id = component.tenant_id
        AND component_product.store_id = component.store_id
        AND component_product.id = component.component_product_id
      WHERE component.tenant_id = product.tenant_id
        AND component.store_id = product.store_id
        AND component.bundle_product_id = product.id
    ) AS component_list ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'id',choice_group.id,'code',choice_group.code,'name',choice_group.display_name,
        'selectionCount',choice_group.selection_count,'sortOrder',choice_group.sort_order,
        'options',COALESCE(choice_options.items,'[]'::jsonb)
      ) ORDER BY choice_group.sort_order,choice_group.id) AS items,
      COALESCE(bool_and(choice_options.available_count>=choice_group.selection_count),true) AS all_available
      FROM mbox.product_bundle_choice_groups choice_group
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'productId',option_product.id,'code',option_product.code,'name',option_product.name,
          'quantity',choice_option.quantity,'sortOrder',choice_option.sort_order,
          'available',(option_product.status='active' AND 'staff_assisted'=ANY(option_product.allowed_channels)
            AND option_inventory.configuration_complete AND option_inventory.available AND mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity)
            AND mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NOT NULL
            AND (option_product.available_from IS NULL OR option_product.available_until IS NULL
              OR (option_product.available_from<option_product.available_until
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)
              OR (option_product.available_from>=option_product.available_until
                AND ((clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                  OR (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)))),
          'unavailableReason',CASE
            WHEN option_product.status<>'active' THEN '当前已停用'
            WHEN NOT ('staff_assisted'=ANY(option_product.allowed_channels)) THEN '未开放员工协助点单'
            WHEN NOT option_inventory.configuration_complete THEN '配方正在更新'
            WHEN NOT option_inventory.available OR NOT mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity) THEN '当前剩余数量不足'
            WHEN mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NULL THEN '当前不在可售时间'
            WHEN NOT (option_product.available_from IS NULL OR option_product.available_until IS NULL
              OR (option_product.available_from<option_product.available_until
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)
              OR (option_product.available_from>=option_product.available_until
                AND ((clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                  OR (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)))
              THEN '当前不在可售时间'
            ELSE NULL END
        ) ORDER BY choice_option.sort_order,choice_option.id) AS items,
        count(*) FILTER(WHERE option_product.status='active' AND 'staff_assisted'=ANY(option_product.allowed_channels)
          AND option_inventory.configuration_complete AND option_inventory.available AND mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity)
          AND mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NOT NULL
            AND (option_product.available_from IS NULL OR option_product.available_until IS NULL
            OR (option_product.available_from<option_product.available_until
              AND (clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
              AND (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)
            OR (option_product.available_from>=option_product.available_until
              AND ((clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                OR (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until))))::integer AS available_count
        FROM mbox.product_bundle_choice_options choice_option
        JOIN mbox.products option_product
          ON option_product.tenant_id=choice_option.tenant_id AND option_product.store_id=choice_option.store_id
         AND option_product.id=choice_option.component_product_id
        LEFT JOIN LATERAL (
          SELECT
            option_product.inventory_control_mode='not_managed'
              OR option_product.fulfillment_station NOT IN ('bar','kitchen')
              OR EXISTS (
                SELECT 1 FROM mbox.recipes recipe
                WHERE recipe.tenant_id=option_product.tenant_id AND recipe.store_id=option_product.store_id
                  AND recipe.product_id=option_product.id AND recipe.status='active'
                  AND recipe.effective_at<=statement_timestamp()
                  AND EXISTS (SELECT 1 FROM mbox.recipe_items recipe_item
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id AND recipe_item.quantity>0)
                  AND NOT EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    LEFT JOIN mbox.inventory_items inventory_item
                      ON inventory_item.tenant_id=recipe_item.tenant_id
                     AND inventory_item.store_id=recipe_item.store_id
                     AND inventory_item.id=recipe_item.inventory_item_id
                    LEFT JOIN mbox.inventory_balances balance
                      ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
                     AND balance.inventory_item_id=recipe_item.inventory_item_id
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id
                      AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL)
                  )
              ) AS configuration_complete,
            option_product.inventory_control_mode='not_managed'
              OR option_product.fulfillment_station NOT IN ('bar','kitchen')
              OR EXISTS (
                SELECT 1 FROM mbox.recipes recipe
                WHERE recipe.tenant_id=option_product.tenant_id AND recipe.store_id=option_product.store_id
                  AND recipe.product_id=option_product.id AND recipe.status='active'
                  AND recipe.effective_at<=statement_timestamp()
                  AND EXISTS (SELECT 1 FROM mbox.recipe_items recipe_item
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id AND recipe_item.quantity>0)
                  AND NOT EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    LEFT JOIN mbox.inventory_items inventory_item
                      ON inventory_item.tenant_id=recipe_item.tenant_id
                     AND inventory_item.store_id=recipe_item.store_id
                     AND inventory_item.id=recipe_item.inventory_item_id
                    LEFT JOIN mbox.inventory_balances balance
                      ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
                     AND balance.inventory_item_id=recipe_item.inventory_item_id
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id
                      AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL
                        OR balance.on_hand_quantity-balance.reserved_quantity
                          < recipe_item.quantity*choice_option.quantity)
                  )
              ) AS available
        ) option_inventory ON true
        WHERE choice_option.tenant_id=choice_group.tenant_id AND choice_option.store_id=choice_group.store_id
          AND choice_option.choice_group_id=choice_group.id
      ) choice_options ON true
      WHERE choice_group.tenant_id=product.tenant_id AND choice_group.store_id=product.store_id
        AND choice_group.bundle_product_id=product.id
    ) choice_group_list ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(bool_and(
        required_product.inventory_control_mode = 'not_managed'
        OR required_product.fulfillment_station NOT IN ('bar', 'kitchen')
        OR EXISTS (
          SELECT 1
          FROM mbox.recipes AS recipe
          WHERE recipe.tenant_id=product.tenant_id AND recipe.store_id=product.store_id
            AND recipe.product_id=required_product.product_id
            AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
            AND EXISTS (
              SELECT 1 FROM mbox.recipe_items AS recipe_item
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
            )
            AND NOT EXISTS (
              SELECT 1
              FROM mbox.recipe_items AS recipe_item
              LEFT JOIN mbox.inventory_items AS inventory_item
                ON inventory_item.tenant_id=recipe_item.tenant_id
               AND inventory_item.store_id=recipe_item.store_id
               AND inventory_item.id=recipe_item.inventory_item_id
              LEFT JOIN mbox.inventory_balances AS balance
                ON balance.tenant_id=recipe_item.tenant_id
               AND balance.store_id=recipe_item.store_id
               AND balance.inventory_item_id=recipe_item.inventory_item_id
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
                AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL)
            )
        )
      ), true) AS configuration_complete
      FROM (
        SELECT product.id AS product_id, product.fulfillment_station, product.inventory_control_mode
        WHERE COALESCE(product.product_kind, 'single')<>'bundle'
        UNION ALL
        SELECT component_product.id, component_product.fulfillment_station, component_product.inventory_control_mode
        FROM mbox.product_bundle_components AS component
        JOIN mbox.products AS component_product
          ON component_product.tenant_id=component.tenant_id
         AND component_product.store_id=component.store_id
         AND component_product.id=component.component_product_id
        WHERE component.tenant_id=product.tenant_id AND component.store_id=product.store_id
          AND component.bundle_product_id=product.id
          AND COALESCE(product.product_kind, 'single')='bundle'
      ) AS required_product
    ) AS inventory_readiness ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(bool_and(
        required_product.inventory_control_mode='not_managed'
        OR required_product.fulfillment_station NOT IN ('bar','kitchen')
        OR EXISTS (
          SELECT 1 FROM mbox.recipes recipe
          WHERE recipe.tenant_id=product.tenant_id AND recipe.store_id=product.store_id
            AND recipe.product_id=required_product.product_id
            AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
            AND EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
            )
            AND NOT EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              LEFT JOIN mbox.inventory_items inventory_item
                ON inventory_item.tenant_id=recipe_item.tenant_id
               AND inventory_item.store_id=recipe_item.store_id
               AND inventory_item.id=recipe_item.inventory_item_id
              LEFT JOIN mbox.inventory_balances balance
                ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
               AND balance.inventory_item_id=recipe_item.inventory_item_id
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
                AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL
                  OR balance.on_hand_quantity-balance.reserved_quantity
                    < recipe_item.quantity*required_product.multiplier)
            )
        )
      ),true) AS available
      FROM (
        SELECT product.id AS product_id,product.fulfillment_station,product.inventory_control_mode,
          1::numeric AS multiplier
        WHERE COALESCE(product.product_kind,'single')<>'bundle'
        UNION ALL
        SELECT component_product.id,component_product.fulfillment_station,
          component_product.inventory_control_mode,component.quantity::numeric
        FROM mbox.product_bundle_components component
        JOIN mbox.products component_product
          ON component_product.tenant_id=component.tenant_id
         AND component_product.store_id=component.store_id
         AND component_product.id=component.component_product_id
        WHERE component.tenant_id=product.tenant_id AND component.store_id=product.store_id
          AND component.bundle_product_id=product.id
          AND COALESCE(product.product_kind,'single')='bundle'
      ) required_product
    ) AS inventory_stock ON true
    WHERE product.tenant_id = $1::uuid AND product.store_id = $2::uuid
      AND (
        $3 = ''
        OR strpos(lower(product.name), lower($3)) > 0
        OR strpos(lower(product.code), lower($3)) > 0
        OR strpos(lower(product.search_text), lower($3)) > 0
      )
      AND ($4::text IS NULL OR product.category_code = $4)
      AND ($5 = 'all' OR product.status = $5)
      AND (NOT $8::boolean OR (product.guest_visible AND mbox.service_window_deadline(product.tenant_id,product.store_id,product.id,NULL,true) IS NOT NULL))
    ORDER BY product.category_code, product.name, product.code, product.id
    LIMIT $6::integer OFFSET $7::integer
  `,
    [
      transaction.scope.tenantId,
      transaction.scope.storeId,
      query.search,
      query.categoryCode,
      query.status,
      query.limit,
      query.offset,
      query.guest,
    ],
  );
  return result.rows;
}

async function listCompleteAssistedOrderCatalog(
  transaction: ScopedTransaction,
): Promise<Array<ReturnType<typeof assistedOrderCatalogProduct>>> {
  const pageSize = 100;
  const maximumProducts = 10_000;
  const categoryRows = await transaction.query<{
    code: string;
    display_name: string;
    parent_code: string | null;
    parent_name: string | null;
  }>(`
    SELECT category.code,category.display_name,category.parent_code,
      parent.display_name AS parent_name
    FROM mbox.menu_categories AS category
    LEFT JOIN mbox.menu_categories AS parent
      ON parent.tenant_id=category.tenant_id
      AND parent.store_id=category.store_id
      AND parent.code=category.parent_code
    WHERE category.tenant_id=$1::uuid AND category.store_id=$2::uuid
  `, [transaction.scope.tenantId, transaction.scope.storeId]);
  const categories = new Map(categoryRows.rows.map((category) => [category.code, category]));
  const products = new Map<string, ReturnType<typeof assistedOrderCatalogProduct>>();
  for (let offset = 0; offset <= maximumProducts; offset += pageSize) {
    const rows = await listProducts(transaction, {
      search: "",
      categoryCode: null,
      status: "active",
      guest: false,
      limit: pageSize,
      offset,
    });
    for (const row of rows) {
      const product = mapProduct(row, true, false);
      const amountMinor = Number(product.standardPrice?.amountMinor);
      if (product.allowedChannels.includes("staff_assisted")
        && Number.isSafeInteger(amountMinor)
        && amountMinor > 0) {
        products.set(product.id, assistedOrderCatalogProduct(product, categories.get(product.categoryCode)));
      }
    }
    if (rows.length < pageSize) return [...products.values()];
  }
  throw new Error("协助点单商品数量超过安全读取范围，未返回不完整菜单");
}

function assistedOrderCatalogProduct(
  product: CatalogProduct,
  category?: Readonly<{
    display_name: string;
    parent_code: string | null;
    parent_name: string | null;
  }>,
) {
  return {
    id: product.id,
    code: product.code,
    name: product.name,
    categoryCode: product.categoryCode,
    categoryName: category?.display_name ?? product.categoryCode,
    categoryParentCode: category?.parent_code ?? null,
    categoryParentName: category?.parent_name ?? null,
    fulfillmentStation: product.fulfillmentStation,
    productKind: product.productKind,
    bundleComponents: product.bundleComponents,
    bundleChoiceGroups: product.bundleChoiceGroups,
    productSnapshot: product.productSnapshot,
    guestVisible: product.guestVisible,
    serviceWindow: jsonFingerprintValue(product.serviceWindow ?? null),
    recommendationEnabled: product.recommendationEnabled,
    recommendationMinGuests: product.recommendationMinGuests,
    recommendationMaxGuests: product.recommendationMaxGuests,
    recommendationPriority: product.recommendationPriority,
    recommendationSceneTags: product.recommendationSceneTags,
    recommendationIntentTags: product.recommendationIntentTags,
    recommendationTasteTags: product.recommendationTasteTags,
    recommendationDwellTags: product.recommendationDwellTags,
    recommendationSingleWaveEligible: product.recommendationSingleWaveEligible,
    recommendationExpectedPrepMinutes: product.recommendationExpectedPrepMinutes,
    recommendationHoldMinutes: product.recommendationHoldMinutes,
    recommendationUpgradeProductId: product.recommendationUpgradeProductId,
    menuSortOrder: product.menuSortOrder,
    visibleFrom: product.visibleFrom,
    visibleUntil: product.visibleUntil,
    availableFrom: product.availableFrom,
    availableUntil: product.availableUntil,
    allowedChannels: product.allowedChannels,
    maxOrderQuantity: product.maxOrderQuantity,
    status: product.status,
    isAvailable: product.isAvailable,
    availabilityReasons:product.availabilityReasons??[],
    inventoryConfigurationComplete: product.inventoryConfigurationComplete,
    inventoryAvailable: product.inventoryAvailable,
    standardPrice: product.standardPrice,
  };
}

async function listCategories(
  transaction: ScopedTransaction,
  guest: boolean,
): Promise<CategoryRow[]> {
  const result = await transaction.query<CategoryRow>(
    `
    SELECT product.category_code,
      count(*)::text AS product_count,
      count(*) FILTER (
        WHERE product.status = 'active' AND EXISTS (
          SELECT 1 FROM mbox.product_prices AS price
          WHERE price.tenant_id = product.tenant_id
            AND price.store_id = product.store_id
            AND price.product_id = product.id
            AND price.price_type = 'standard'
            AND price.currency = store.currency
            AND price.valid_from <= statement_timestamp()
            AND (price.valid_until IS NULL OR price.valid_until > statement_timestamp())
        )
      )::text AS available_count
    FROM mbox.products AS product
    JOIN mbox.stores AS store
      ON store.tenant_id = product.tenant_id AND store.id = product.store_id
    WHERE product.tenant_id = $1::uuid AND product.store_id = $2::uuid
      AND product.status <> 'inactive'
      AND (NOT $3::boolean OR (product.guest_visible AND mbox.service_window_deadline(product.tenant_id,product.store_id,product.id,NULL,true) IS NOT NULL))
    GROUP BY product.category_code, store.currency
    ORDER BY product.category_code
  `,
    [transaction.scope.tenantId, transaction.scope.storeId, guest],
  );
  return result.rows;
}

function componentInput(component: BundleComponent): BundleComponentInput {
  return {
    productId: component.productId,
    quantity: component.quantity,
    sortOrder: component.sortOrder,
    note: component.note,
  };
}

function choiceGroupInput(group: BundleChoiceGroup): BundleChoiceGroupInput {
  return {
    id: group.id,
    code: group.code,
    name: group.name,
    selectionCount: group.selectionCount,
    sortOrder: group.sortOrder,
    options: group.options.map((option) => ({
      productId: option.productId,
      quantity: option.quantity,
      sortOrder: option.sortOrder,
    })),
  };
}

function assertProductShape(
  productKind: ProductKind,
  fulfillmentStation: FulfillmentStation,
  components: readonly BundleComponentInput[],
  choiceGroups: readonly BundleChoiceGroupInput[],
): void {
  if (productKind === "bundle") {
    if (fulfillmentStation !== "none") {
      throw new CatalogRequestError("组合商品的出品岗位必须为none，由组成单品分别出品");
    }
    if (components.length === 0 && choiceGroups.length === 0) {
      throw new CatalogRequestError("组合商品至少需要一个固定组成单品或必选组");
    }
    return;
  }
  if (components.length > 0 || choiceGroups.length > 0) {
    throw new CatalogRequestError("普通单品不能配置组合组成清单或必选组");
  }
}

function hasAutomaticProductCost(
  productKind: ProductKind,
  inventoryControlMode: InventoryControlMode,
): boolean {
  return productKind === "bundle" || inventoryControlMode === "tracked";
}

function assertAutomaticProductCostInput(
  productKind: ProductKind,
  inventoryControlMode: InventoryControlMode,
  costAmountProvided: boolean,
): void {
  if (!costAmountProvided || !hasAutomaticProductCost(productKind, inventoryControlMode)) {
    return;
  }
  throw new CatalogRequestError(
    "跟踪库存商品和组合商品的成本由确认收货、配方或组成商品自动计算，不能手工填写商品成本",
  );
}

async function assertProductIsNotAComponent(
  transaction: ScopedTransaction,
  productId: string,
): Promise<void> {
  const result = await transaction.query<IdRow>(`
    SELECT id FROM mbox.product_bundle_components
    WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND component_product_id = $3::uuid
    UNION ALL
    SELECT id FROM mbox.product_bundle_choice_options
    WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND component_product_id = $3::uuid
    LIMIT 1
  `, [transaction.scope.tenantId, transaction.scope.storeId, productId]);
  if ((result.rowCount ?? 0) > 0) {
    throw new CatalogConflictError("该商品正在被其他组合使用，不能改为组合商品");
  }
}

async function deleteBundleComponents(
  transaction: ScopedTransaction,
  productId: string,
): Promise<void> {
  await transaction.query(`
    DELETE FROM mbox.product_bundle_components
    WHERE tenant_id = $1::uuid AND store_id = $2::uuid
      AND bundle_product_id = $3::uuid
  `, [transaction.scope.tenantId, transaction.scope.storeId, productId]);
}

async function deleteBundleChoiceGroups(transaction:ScopedTransaction,productId:string):Promise<void>{
  await transaction.query(`
    DELETE FROM mbox.product_bundle_choice_groups
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND bundle_product_id=$3::uuid
  `,[transaction.scope.tenantId,transaction.scope.storeId,productId]);
}

async function replaceBundleComponents(
  transaction: ScopedTransaction,
  productId: string,
  components: readonly BundleComponentInput[],
): Promise<void> {
  await deleteBundleComponents(transaction, productId);
  if (components.length === 0) return;
  const productIds = components.map((component) => component.productId);
  const validation = await transaction.query<{ id: string }>(`
    SELECT id
    FROM mbox.products
    WHERE tenant_id = $1::uuid AND store_id = $2::uuid
      AND id = ANY($3::uuid[])
      AND id <> $4::uuid
      AND product_kind = 'single'
  `, [
    transaction.scope.tenantId,
    transaction.scope.storeId,
    productIds,
    productId,
  ]);
  if (validation.rows.length !== productIds.length) {
    throw new CatalogConflictError("组合中包含不存在、重复、嵌套或跨门店的商品");
  }
  await transaction.query(`
    INSERT INTO mbox.product_bundle_components (
      tenant_id, store_id, bundle_product_id, component_product_id,
      quantity, sort_order, note
    )
    SELECT $1::uuid, $2::uuid, $3::uuid,
      input.product_id, input.quantity, input.sort_order, input.note
    FROM jsonb_to_recordset($4::jsonb) AS input(
      product_id uuid, quantity integer, sort_order integer, note text
    )
  `, [
    transaction.scope.tenantId,
    transaction.scope.storeId,
    productId,
    JSON.stringify(components.map((component) => ({
      product_id: component.productId,
      quantity: component.quantity,
      sort_order: component.sortOrder,
      note: component.note,
    }))),
  ]);
}

async function replaceBundleChoiceGroups(
  transaction:ScopedTransaction,
  productId:string,
  groups:readonly BundleChoiceGroupInput[],
):Promise<void>{
  const productIds=groups.flatMap((group)=>group.options.map((option)=>option.productId));
  if(productIds.length>0){
    const validation=await transaction.query<{ id:string }>(`
      SELECT id FROM mbox.products
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=ANY($3::uuid[])
        AND id<>$4::uuid AND product_kind='single'
    `,[transaction.scope.tenantId,transaction.scope.storeId,[...new Set(productIds)],productId]);
    if(validation.rows.length!==new Set(productIds).size){
      throw new CatalogConflictError('套餐必选组包含不存在、嵌套或跨门店的商品');
    }
  }
  const existing=await transaction.query<{ id:string;code:string }>(`
    SELECT id,code FROM mbox.product_bundle_choice_groups
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND bundle_product_id=$3::uuid
    ORDER BY sort_order,id
    FOR UPDATE
  `,[transaction.scope.tenantId,transaction.scope.storeId,productId]);
  const existingById=new Map(existing.rows.map((group)=>[group.id,group]));
  const existingByCode=new Map(existing.rows.map((group)=>[group.code,group]));
  const requestedIds=new Set(groups.flatMap((group)=>group.id===null?[]:[group.id]));
  if(requestedIds.size!==groups.filter((group)=>group.id!==null).length){
    throw new CatalogConflictError('同一套餐不能重复提交同一个必选组');
  }
  for(const id of requestedIds){
    if(!existingById.has(id))throw new CatalogConflictError('套餐必选组已变更，请刷新后重试');
  }
  // Temporarily free every existing code so that two retained groups can swap
  // codes without hitting the unique constraint. Their stable UUIDs remain
  // unchanged, so open carts do not become invalid after an unrelated edit.
  if(existing.rows.length>0){
    await transaction.query(`
      UPDATE mbox.product_bundle_choice_groups
      SET code='pending_'||replace(id::text,'-','')
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND bundle_product_id=$3::uuid
    `,[transaction.scope.tenantId,transaction.scope.storeId,productId]);
  }
  const retainedIds:string[]=[];
  for(const group of groups){
    const matched=group.id===null?existingByCode.get(group.code):existingById.get(group.id);
    const saved=matched===undefined
      ?await transaction.query<{ id:string }>(`
        INSERT INTO mbox.product_bundle_choice_groups(
          tenant_id,store_id,bundle_product_id,code,display_name,selection_count,sort_order
        ) VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::smallint,$7::integer)
        RETURNING id
      `,[transaction.scope.tenantId,transaction.scope.storeId,productId,
        group.code,group.name,group.selectionCount,group.sortOrder])
      :await transaction.query<{ id:string }>(`
        UPDATE mbox.product_bundle_choice_groups
        SET code=$4,display_name=$5,selection_count=$6::smallint,sort_order=$7::integer
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
          AND bundle_product_id=$8::uuid
        RETURNING id
      `,[transaction.scope.tenantId,transaction.scope.storeId,matched.id,
        group.code,group.name,group.selectionCount,group.sortOrder,productId]);
    const groupId=saved.rows[0]?.id;
    if(!groupId)throw new Error('Bundle choice group insert did not return an id');
    retainedIds.push(groupId);
    await transaction.query(`
      DELETE FROM mbox.product_bundle_choice_options
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND choice_group_id=$3::uuid
    `,[transaction.scope.tenantId,transaction.scope.storeId,groupId]);
    await transaction.query(`
      INSERT INTO mbox.product_bundle_choice_options(
        tenant_id,store_id,choice_group_id,component_product_id,quantity,sort_order
      ) SELECT $1::uuid,$2::uuid,$3::uuid,input.product_id,input.quantity,input.sort_order
      FROM jsonb_to_recordset($4::jsonb) AS input(
        product_id uuid,quantity integer,sort_order integer
      )
    `,[transaction.scope.tenantId,transaction.scope.storeId,groupId,
      JSON.stringify(group.options.map((option)=>({ product_id:option.productId,
        quantity:option.quantity,sort_order:option.sortOrder }))) ]);
  }
  await transaction.query(`
    DELETE FROM mbox.product_bundle_choice_groups
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND bundle_product_id=$3::uuid
      AND NOT (id=ANY($4::uuid[]))
  `,[transaction.scope.tenantId,transaction.scope.storeId,productId,retainedIds]);
}

async function markBundleChoiceCostIncomplete(
  transaction:ScopedTransaction,
  productId:string,
):Promise<void>{
  await transaction.query(`
    UPDATE mbox.products
    SET cost_amount_minor=NULL,cost_source='incomplete',recipe_cost_version_id=NULL,
      updated_at=clock_timestamp()
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
  `,[transaction.scope.tenantId,transaction.scope.storeId,productId]);
}

async function assertActiveBundleChoiceChannels(
  transaction:ScopedTransaction,
  productId:string,
):Promise<void>{
  const result=await transaction.query<{
    status:ProductStatus;allowed_channels:string[];display_name:string;
    selection_count:number;guest_count:number;staff_count:number
  }>(`
    SELECT bundle.status,bundle.allowed_channels,choice_group.display_name,
      choice_group.selection_count,
      count(choice_option.id) FILTER(WHERE option_product.status='active'
        AND option_product.guest_visible AND 'guest_qr'=ANY(option_product.allowed_channels)
        AND option_inventory.configuration_complete)::integer AS guest_count,
      count(choice_option.id) FILTER(WHERE option_product.status='active'
        AND 'staff_assisted'=ANY(option_product.allowed_channels)
        AND option_inventory.configuration_complete)::integer AS staff_count
    FROM mbox.products bundle
    JOIN mbox.product_bundle_choice_groups choice_group
      ON choice_group.tenant_id=bundle.tenant_id AND choice_group.store_id=bundle.store_id
     AND choice_group.bundle_product_id=bundle.id
    LEFT JOIN mbox.product_bundle_choice_options choice_option
      ON choice_option.tenant_id=choice_group.tenant_id AND choice_option.store_id=choice_group.store_id
     AND choice_option.choice_group_id=choice_group.id
    LEFT JOIN mbox.products option_product
      ON option_product.tenant_id=choice_option.tenant_id AND option_product.store_id=choice_option.store_id
     AND option_product.id=choice_option.component_product_id
    LEFT JOIN LATERAL (
      SELECT option_product.inventory_control_mode='not_managed'
        OR option_product.fulfillment_station NOT IN ('bar','kitchen')
        OR EXISTS (
          SELECT 1 FROM mbox.recipes recipe
          WHERE recipe.tenant_id=option_product.tenant_id AND recipe.store_id=option_product.store_id
            AND recipe.product_id=option_product.id AND recipe.status='active'
            AND recipe.effective_at<=statement_timestamp()
            AND EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id AND recipe_item.quantity>0
            )
            AND NOT EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              LEFT JOIN mbox.inventory_items inventory_item
                ON inventory_item.tenant_id=recipe_item.tenant_id
               AND inventory_item.store_id=recipe_item.store_id
               AND inventory_item.id=recipe_item.inventory_item_id
              LEFT JOIN mbox.inventory_balances balance
                ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
               AND balance.inventory_item_id=recipe_item.inventory_item_id
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
                AND (recipe_item.quantity<=0 OR recipe_item.expected_waste_quantity<0
                  OR inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL)
            )
        ) AS configuration_complete
    ) option_inventory ON true
    WHERE bundle.tenant_id=$1::uuid AND bundle.store_id=$2::uuid AND bundle.id=$3::uuid
    GROUP BY bundle.status,bundle.allowed_channels,choice_group.id,choice_group.display_name,
      choice_group.selection_count
  `,[transaction.scope.tenantId,transaction.scope.storeId,productId])
  for(const group of result.rows){
    if(group.status!=='active')continue
    if(group.allowed_channels.includes('guest_qr')&&group.guest_count<group.selection_count){
      throw new CatalogConflictError(`必选组“${group.display_name}”没有足够的顾客可选菜品`)
    }
    if(group.allowed_channels.includes('staff_assisted')&&group.staff_count<group.selection_count){
      throw new CatalogConflictError(`必选组“${group.display_name}”没有足够的员工协助点单菜品`)
    }
  }
}

async function assertLivePermission(
  transaction: ScopedTransaction,
  employeeId: string,
  permission: string,
): Promise<void> {
  await new StaffAccessRepository(transaction).assertPermission(
    employeeId,
    permission,
  );
}

async function hasLivePermission(
  transaction: ScopedTransaction,
  employeeId: string,
  permission: string,
): Promise<boolean> {
  try {
    await assertLivePermission(transaction, employeeId, permission);
    return true;
  } catch (error) {
    if (error instanceof StaffAccessDeniedError) return false;
    throw error;
  }
}

async function assertCostPermission(
  transaction: ScopedTransaction,
  employeeId: string,
): Promise<void> {
  try {
    await assertLivePermission(
      transaction,
      employeeId,
      INVENTORY_COST_VIEW_PERMISSION,
    );
  } catch (error) {
    if (error instanceof StaffAccessDeniedError) {
      throw new CatalogCostPermissionError();
    }
    throw error;
  }
}

async function lockProduct(
  transaction: ScopedTransaction,
  productId: string,
): Promise<void> {
  const result = await transaction.query<IdRow>(
    `
    SELECT id FROM mbox.products
    WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
    FOR UPDATE
  `,
    [transaction.scope.tenantId, transaction.scope.storeId, productId],
  );
  if (result.rowCount !== 1) throw new CatalogProductNotFoundError();
}

async function readDatabaseTimestamp(
  transaction: ScopedTransaction,
): Promise<string> {
  const result = await transaction.query<TimestampRow>(`
    SELECT clock_timestamp()::text AS effective_at
  `);
  const value = result.rows[0]?.effective_at;
  if (value === undefined) throw new Error("Database clock was unavailable");
  return value;
}

async function rejectFutureStandardPrice(
  transaction: ScopedTransaction,
  productId: string,
  currency: string,
  effectiveAt: string,
): Promise<void> {
  const result = await transaction.query<IdRow>(
    `
    SELECT id FROM mbox.product_prices
    WHERE tenant_id = $1::uuid AND store_id = $2::uuid
      AND product_id = $3::uuid AND price_type = 'standard' AND currency = $4
      AND valid_from >= $5::timestamptz
    FOR UPDATE
    LIMIT 1
  `,
    [
      transaction.scope.tenantId,
      transaction.scope.storeId,
      productId,
      currency,
      effectiveAt,
    ],
  );
  if ((result.rowCount ?? 0) > 0) {
    throw new CatalogConflictError(
      "商品已有未来生效的标准售价，请先处理排期价格",
    );
  }
}

async function replaceCurrentStandardPrice(
  transaction: ScopedTransaction,
  productId: string,
  price: Readonly<StandardPriceInput>,
): Promise<void> {
  const effectiveAt = await readDatabaseTimestamp(transaction);
  await rejectFutureStandardPrice(transaction, productId, price.currency, effectiveAt);
  await transaction.query(
    `
      UPDATE mbox.product_prices
      SET valid_until = $5::timestamptz
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid
        AND product_id = $3::uuid AND price_type = 'standard' AND currency = $4
        AND valid_from < $5::timestamptz
        AND (valid_until IS NULL OR valid_until > $5::timestamptz)
    `,
    [
      transaction.scope.tenantId,
      transaction.scope.storeId,
      productId,
      price.currency,
      effectiveAt,
    ],
  );
  await transaction.query(
    `
      INSERT INTO mbox.product_prices (
        tenant_id, store_id, product_id, price_type,
        amount_minor, currency, valid_from
      ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'standard', $4::bigint, $5, $6::timestamptz)
    `,
    [
      transaction.scope.tenantId,
      transaction.scope.storeId,
      productId,
      price.amountMinor.toString(),
      price.currency,
      effectiveAt,
    ],
  );
  await transaction.query(
    `
      UPDATE mbox.products
      SET updated_at = clock_timestamp()
      WHERE tenant_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid
    `,
    [transaction.scope.tenantId, transaction.scope.storeId, productId],
  );
}

async function getProduct(
  transaction: ScopedTransaction,
  productId: string,
): Promise<ProductRow> {
  const result = await transaction.query<ProductRow>(
    `
    SELECT product.id, product.code, product.name, product.category_code,
      product.fulfillment_station, product.product_kind, product.inventory_control_mode,
      COALESCE(component_list.items, '[]'::jsonb) AS bundle_components,
      COALESCE(component_list.all_available, false) AS bundle_components_available,
      COALESCE(choice_group_list.items,'[]'::jsonb) AS bundle_choice_groups,
      COALESCE(choice_group_list.all_available,false) AS bundle_choice_groups_available,
      COALESCE(inventory_readiness.configuration_complete, false) AS inventory_configuration_complete,
      mbox.product_sale_quantity_available(product.tenant_id,product.store_id,product.id) AS sale_quantity_available,
      (COALESCE(inventory_stock.available, false) AND mbox.product_sale_quantity_available(product.tenant_id,product.store_id,product.id)) AS inventory_available,
      product.product_snapshot, product.guest_visible,product.visible_from::text,product.visible_until::text, mbox.product_service_window_json(product.tenant_id,product.store_id,product.id,NULL) AS service_window, product.search_text,
      product.recommendation_enabled, product.recommendation_min_guests,
      product.recommendation_max_guests, product.recommendation_priority,
      product.recommendation_scene_tags, product.recommendation_intent_tags,
      product.recommendation_taste_tags, product.recommendation_dwell_tags,
      product.recommendation_single_wave_eligible,
      product.recommendation_expected_prep_minutes, product.recommendation_hold_minutes,
      product.recommendation_upgrade_product_id,
      product.menu_sort_order, to_char(product.available_from, 'HH24:MI') AS available_from,
      to_char(product.available_until, 'HH24:MI') AS available_until,
      (mbox.product_base_service_deadline(product.tenant_id,product.store_id,product.id) IS NOT NULL) AS supply_window_available,
      product.allowed_channels, product.max_order_quantity, product.kds_priority,
      product.fulfillment_sla_seconds,
      product.cost_amount_minor::text, product.status,
      price.id AS standard_price_id, price.amount_minor::text,
      price.currency, price.valid_from::text AS price_valid_from,
      price.valid_until::text AS price_valid_until,
      product.created_at::text, product.updated_at::text
    FROM mbox.products AS product
    JOIN mbox.stores AS store
      ON store.tenant_id = product.tenant_id AND store.id = product.store_id
    LEFT JOIN LATERAL (
      SELECT candidate.id, candidate.amount_minor, candidate.currency,
        candidate.valid_from, candidate.valid_until
      FROM mbox.product_prices AS candidate
      WHERE candidate.tenant_id = product.tenant_id
        AND candidate.store_id = product.store_id
        AND candidate.product_id = product.id
        AND candidate.price_type = 'standard'
        AND candidate.currency = store.currency
        AND candidate.valid_from <= statement_timestamp()
        AND (candidate.valid_until IS NULL OR candidate.valid_until > statement_timestamp())
      ORDER BY candidate.valid_from DESC, candidate.id DESC
      LIMIT 1
    ) AS price ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(
        jsonb_build_object(
          'productId', component_product.id,
          'code', component_product.code,
          'name', component_product.name,
          'status', component_product.status,
          'quantity', component.quantity,
          'sortOrder', component.sort_order,
          'note', component.note
        ) ORDER BY component.sort_order, component.id
      ) AS items,
      count(*) > 0 AND bool_and(component_product.status = 'active') AS all_available
      FROM mbox.product_bundle_components AS component
      JOIN mbox.products AS component_product
        ON component_product.tenant_id = component.tenant_id
        AND component_product.store_id = component.store_id
        AND component_product.id = component.component_product_id
      WHERE component.tenant_id = product.tenant_id
        AND component.store_id = product.store_id
        AND component.bundle_product_id = product.id
    ) AS component_list ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'id',choice_group.id,'code',choice_group.code,'name',choice_group.display_name,
        'selectionCount',choice_group.selection_count,'sortOrder',choice_group.sort_order,
        'options',COALESCE(choice_options.items,'[]'::jsonb)
      ) ORDER BY choice_group.sort_order,choice_group.id) AS items,
      COALESCE(bool_and(choice_options.available_count>=choice_group.selection_count),true) AS all_available
      FROM mbox.product_bundle_choice_groups choice_group
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'productId',option_product.id,'code',option_product.code,'name',option_product.name,
          'quantity',choice_option.quantity,'sortOrder',choice_option.sort_order,
          'available',(option_product.status='active' AND 'staff_assisted'=ANY(option_product.allowed_channels)
            AND option_inventory.configuration_complete AND option_inventory.available AND mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity)
            AND mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NOT NULL
            AND (option_product.available_from IS NULL OR option_product.available_until IS NULL
              OR (option_product.available_from<option_product.available_until
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)
              OR (option_product.available_from>=option_product.available_until
                AND ((clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                  OR (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)))),
          'unavailableReason',CASE
            WHEN option_product.status<>'active' THEN '当前已停用'
            WHEN NOT ('staff_assisted'=ANY(option_product.allowed_channels)) THEN '未开放员工协助点单'
            WHEN NOT option_inventory.configuration_complete THEN '配方正在更新'
            WHEN NOT option_inventory.available OR NOT mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity) THEN '当前剩余数量不足'
            WHEN mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NULL THEN '当前不在可售时间'
            WHEN NOT (option_product.available_from IS NULL OR option_product.available_until IS NULL
              OR (option_product.available_from<option_product.available_until
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                AND (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)
              OR (option_product.available_from>=option_product.available_until
                AND ((clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                  OR (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)))
              THEN '当前不在可售时间'
            ELSE NULL END
        ) ORDER BY choice_option.sort_order,choice_option.id) AS items,
        count(*) FILTER(WHERE option_product.status='active' AND 'staff_assisted'=ANY(option_product.allowed_channels)
          AND option_inventory.configuration_complete AND option_inventory.available AND mbox.product_sale_quantity_available(option_product.tenant_id,option_product.store_id,option_product.id,choice_option.quantity)
          AND mbox.product_base_service_deadline(option_product.tenant_id,option_product.store_id,option_product.id) IS NOT NULL
            AND (option_product.available_from IS NULL OR option_product.available_until IS NULL
            OR (option_product.available_from<option_product.available_until
              AND (clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
              AND (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until)
            OR (option_product.available_from>=option_product.available_until
              AND ((clock_timestamp() AT TIME ZONE store.timezone)::time>=option_product.available_from
                OR (clock_timestamp() AT TIME ZONE store.timezone)::time<option_product.available_until))))::integer AS available_count
        FROM mbox.product_bundle_choice_options choice_option
        JOIN mbox.products option_product
          ON option_product.tenant_id=choice_option.tenant_id AND option_product.store_id=choice_option.store_id
         AND option_product.id=choice_option.component_product_id
        LEFT JOIN LATERAL (
          SELECT
            option_product.inventory_control_mode='not_managed'
              OR option_product.fulfillment_station NOT IN ('bar','kitchen')
              OR EXISTS (
                SELECT 1 FROM mbox.recipes recipe
                WHERE recipe.tenant_id=option_product.tenant_id AND recipe.store_id=option_product.store_id
                  AND recipe.product_id=option_product.id AND recipe.status='active'
                  AND recipe.effective_at<=statement_timestamp()
                  AND EXISTS (SELECT 1 FROM mbox.recipe_items recipe_item
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id AND recipe_item.quantity>0)
                  AND NOT EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    LEFT JOIN mbox.inventory_items inventory_item
                      ON inventory_item.tenant_id=recipe_item.tenant_id
                     AND inventory_item.store_id=recipe_item.store_id
                     AND inventory_item.id=recipe_item.inventory_item_id
                    LEFT JOIN mbox.inventory_balances balance
                      ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
                     AND balance.inventory_item_id=recipe_item.inventory_item_id
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id
                      AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL)
                  )
              ) AS configuration_complete,
            option_product.inventory_control_mode='not_managed'
              OR option_product.fulfillment_station NOT IN ('bar','kitchen')
              OR EXISTS (
                SELECT 1 FROM mbox.recipes recipe
                WHERE recipe.tenant_id=option_product.tenant_id AND recipe.store_id=option_product.store_id
                  AND recipe.product_id=option_product.id AND recipe.status='active'
                  AND recipe.effective_at<=statement_timestamp()
                  AND EXISTS (SELECT 1 FROM mbox.recipe_items recipe_item
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id AND recipe_item.quantity>0)
                  AND NOT EXISTS (
                    SELECT 1 FROM mbox.recipe_items recipe_item
                    LEFT JOIN mbox.inventory_items inventory_item
                      ON inventory_item.tenant_id=recipe_item.tenant_id
                     AND inventory_item.store_id=recipe_item.store_id
                     AND inventory_item.id=recipe_item.inventory_item_id
                    LEFT JOIN mbox.inventory_balances balance
                      ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
                     AND balance.inventory_item_id=recipe_item.inventory_item_id
                    WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                      AND recipe_item.recipe_id=recipe.id
                      AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL
                        OR balance.on_hand_quantity-balance.reserved_quantity
                          < recipe_item.quantity*choice_option.quantity)
                  )
              ) AS available
        ) option_inventory ON true
        WHERE choice_option.tenant_id=choice_group.tenant_id AND choice_option.store_id=choice_group.store_id
          AND choice_option.choice_group_id=choice_group.id
      ) choice_options ON true
      WHERE choice_group.tenant_id=product.tenant_id AND choice_group.store_id=product.store_id
        AND choice_group.bundle_product_id=product.id
    ) choice_group_list ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(bool_and(
        required_product.inventory_control_mode = 'not_managed'
        OR required_product.fulfillment_station NOT IN ('bar', 'kitchen')
        OR EXISTS (
          SELECT 1
          FROM mbox.recipes AS recipe
          WHERE recipe.tenant_id=product.tenant_id AND recipe.store_id=product.store_id
            AND recipe.product_id=required_product.product_id
            AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
            AND EXISTS (
              SELECT 1 FROM mbox.recipe_items AS recipe_item
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
            )
            AND NOT EXISTS (
              SELECT 1
              FROM mbox.recipe_items AS recipe_item
              LEFT JOIN mbox.inventory_items AS inventory_item
                ON inventory_item.tenant_id=recipe_item.tenant_id
               AND inventory_item.store_id=recipe_item.store_id
               AND inventory_item.id=recipe_item.inventory_item_id
              LEFT JOIN mbox.inventory_balances AS balance
                ON balance.tenant_id=recipe_item.tenant_id
               AND balance.store_id=recipe_item.store_id
               AND balance.inventory_item_id=recipe_item.inventory_item_id
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
                AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL)
            )
        )
      ), true) AS configuration_complete
      FROM (
        SELECT product.id AS product_id, product.fulfillment_station, product.inventory_control_mode
        WHERE COALESCE(product.product_kind, 'single')<>'bundle'
        UNION ALL
        SELECT component_product.id, component_product.fulfillment_station, component_product.inventory_control_mode
        FROM mbox.product_bundle_components AS component
        JOIN mbox.products AS component_product
          ON component_product.tenant_id=component.tenant_id
         AND component_product.store_id=component.store_id
         AND component_product.id=component.component_product_id
        WHERE component.tenant_id=product.tenant_id AND component.store_id=product.store_id
          AND component.bundle_product_id=product.id
          AND COALESCE(product.product_kind, 'single')='bundle'
      ) AS required_product
    ) AS inventory_readiness ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(bool_and(
        required_product.inventory_control_mode='not_managed'
        OR required_product.fulfillment_station NOT IN ('bar','kitchen')
        OR EXISTS (
          SELECT 1 FROM mbox.recipes recipe
          WHERE recipe.tenant_id=product.tenant_id AND recipe.store_id=product.store_id
            AND recipe.product_id=required_product.product_id
            AND recipe.status='active' AND recipe.effective_at<=statement_timestamp()
            AND EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
            )
            AND NOT EXISTS (
              SELECT 1 FROM mbox.recipe_items recipe_item
              LEFT JOIN mbox.inventory_items inventory_item
                ON inventory_item.tenant_id=recipe_item.tenant_id
               AND inventory_item.store_id=recipe_item.store_id
               AND inventory_item.id=recipe_item.inventory_item_id
              LEFT JOIN mbox.inventory_balances balance
                ON balance.tenant_id=recipe_item.tenant_id AND balance.store_id=recipe_item.store_id
               AND balance.inventory_item_id=recipe_item.inventory_item_id
              WHERE recipe_item.tenant_id=recipe.tenant_id AND recipe_item.store_id=recipe.store_id
                AND recipe_item.recipe_id=recipe.id
                AND (inventory_item.id IS NULL OR inventory_item.status<>'active' OR balance.id IS NULL
                  OR balance.on_hand_quantity-balance.reserved_quantity
                    < recipe_item.quantity*required_product.multiplier)
            )
        )
      ),true) AS available
      FROM (
        SELECT product.id AS product_id,product.fulfillment_station,product.inventory_control_mode,
          1::numeric AS multiplier
        WHERE COALESCE(product.product_kind,'single')<>'bundle'
        UNION ALL
        SELECT component_product.id,component_product.fulfillment_station,
          component_product.inventory_control_mode,component.quantity::numeric
        FROM mbox.product_bundle_components component
        JOIN mbox.products component_product
          ON component_product.tenant_id=component.tenant_id
         AND component_product.store_id=component.store_id
         AND component_product.id=component.component_product_id
        WHERE component.tenant_id=product.tenant_id AND component.store_id=product.store_id
          AND component.bundle_product_id=product.id
          AND COALESCE(product.product_kind,'single')='bundle'
      ) required_product
    ) AS inventory_stock ON true
    WHERE product.tenant_id = $1::uuid AND product.store_id = $2::uuid
      AND product.id = $3::uuid
  `,
    [transaction.scope.tenantId, transaction.scope.storeId, productId],
  );
  return requiredProduct(result.rows[0]);
}

async function readSaleQuantity(transaction:ScopedTransaction,productId:string):Promise<JsonObject>{
  const result=await transaction.query<{remaining:number|null;version:string;reserved:number}>(`
    SELECT p.sale_remaining_quantity AS remaining,p.sale_quantity_version::text AS version,
      COALESCE((SELECT sum(a.quantity) FROM mbox.product_sale_quantity_allocations a
        WHERE a.tenant_id=p.tenant_id AND a.store_id=p.store_id AND a.product_id=p.id
          AND a.generation=p.sale_quantity_generation AND a.status='reserved'),0)::integer AS reserved
    FROM mbox.products p WHERE p.tenant_id=$1 AND p.store_id=$2 AND p.id=$3`,
    [transaction.scope.tenantId,transaction.scope.storeId,productId]);
  const row=result.rows[0];if(!row)throw new CatalogProductNotFoundError();
  return {...row};
}

function mapProduct(row: ProductRow, guest = false, includeCost = true): CatalogProduct {
  const standardPrice =
    row.standard_price_id === null
      ? null
      : {
          id: row.standard_price_id,
          amountMinor: row.amount_minor,
          currency: row.currency,
          validFrom: row.price_valid_from,
          validUntil: row.price_valid_until,
        };
  const bundleComponents=readStoredBundleComponents(row.bundle_components??[]);
  const bundleChoiceGroups=readStoredBundleChoiceGroups(row.bundle_choice_groups??[]);
  const catalogAvailable = row.status === "active" && standardPrice !== null && row.supply_window_available!==false
    && (row.product_kind !== "bundle" || (
      (bundleComponents.length>0||bundleChoiceGroups.length>0)
      && (bundleComponents.length===0||row.bundle_components_available===true)
      && row.bundle_choice_groups_available===true
    ));
  const availabilityReasons:string[]=[];
  if(row.supply_window_available===false)availabilityReasons.push('当前不在指定供应日期或时段');
  if(row.allowed_channels.length===0)availabilityReasons.push('尚未开放任何点单渠道，请在商品编辑中选择销售渠道');
  if(row.status!=='active')availabilityReasons.push(`商品 ${row.name}（${row.code}）未启用，请调整销售状态`);
  if(!standardPrice)availabilityReasons.push(`商品 ${row.name} 缺少当前有效标准售价，请在价格配置补齐`);
  if(row.product_kind==='bundle'){
    if(!bundleComponents.length&&!bundleChoiceGroups.length)availabilityReasons.push('套餐没有固定商品或必选组，请编辑套餐内容');
    for(const component of bundleComponents)if(component.status&&component.status!=='active')availabilityReasons.push(`固定商品 ${component.name}（${component.code}）未启用，请启用或替换该商品`);
    for(const group of bundleChoiceGroups){
      const available=group.options.filter(option=>option.available).length;
      if(available<group.selectionCount){
        availabilityReasons.push(`必选组“${group.name}”需要 ${group.selectionCount} 款，当前仅 ${available} 款可选`);
        for(const option of group.options.filter(option=>!option.available))availabilityReasons.push(`${group.name} · ${option.name}（${option.code}）：${option.unavailableReason??'当前可选条件未通过，请编辑该商品核对'}`);
      }
    }
  }
  if(!row.inventory_configuration_complete)availabilityReasons.push('库存扣减配方未完整配置，请补齐商品配方');
  if(row.sale_quantity_available===false)availabilityReasons.push('剩余可售份数不足，请核对实际备货后在可售数量中补充');
  else if(!row.inventory_available)availabilityReasons.push('当前库存不足以履约，请核对配方用量及实际库存');
  return {
    ...(!guest?{availabilityReasons}:{}),
    id: row.id,
    code: row.code,
    name: row.name,
    categoryCode: row.category_code,
    fulfillmentStation: row.fulfillment_station,
    productKind: row.product_kind ?? "single",
    inventoryControlMode: row.inventory_control_mode,
    bundleComponents,
    bundleChoiceGroups,
    productSnapshot: guest
      ? guestProductSnapshot(sanitizeProductDisplaySnapshot(row.product_snapshot) as JsonObject)
      : sanitizeProductDisplaySnapshot(row.product_snapshot) as JsonObject,
    guestVisible: row.guest_visible,
    serviceWindow: parseProductServiceWindow(row.service_window),
    searchText: row.search_text,
    recommendationEnabled: row.recommendation_enabled,
    recommendationMinGuests: row.recommendation_min_guests,
    recommendationMaxGuests: row.recommendation_max_guests,
    recommendationPriority: row.recommendation_priority,
    recommendationSceneTags: row.recommendation_scene_tags,
    recommendationIntentTags: row.recommendation_intent_tags,
    recommendationTasteTags: row.recommendation_taste_tags,
    recommendationDwellTags: row.recommendation_dwell_tags,
    recommendationSingleWaveEligible: row.recommendation_single_wave_eligible,
    recommendationExpectedPrepMinutes: row.recommendation_expected_prep_minutes,
    recommendationHoldMinutes: row.recommendation_hold_minutes,
    recommendationUpgradeProductId: row.recommendation_upgrade_product_id,
    menuSortOrder: row.menu_sort_order,
    visibleFrom:row.visible_from??null,visibleUntil:row.visible_until??null,
    availableFrom: row.available_from,
    availableUntil: row.available_until,
    allowedChannels: row.allowed_channels,
    maxOrderQuantity: row.max_order_quantity,
    kdsPriority: row.kds_priority,
    fulfillmentSlaSeconds: row.fulfillment_sla_seconds,
    ...(includeCost ? { costAmountMinor: row.cost_amount_minor === null ? null : Number(row.cost_amount_minor) } : {}),
    status: row.status,
    isAvailable: catalogAvailable && row.inventory_available
      && (!guest || row.inventory_configuration_complete),
    inventoryConfigurationComplete: row.inventory_configuration_complete,
    inventoryAvailable: row.inventory_available,
    standardPrice,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function persistedDisplaySnapshot(fields: Readonly<ProductOperationalFields>): JsonObject {
  return sanitizeProductDisplaySnapshot(fields.displaySnapshot) as JsonObject
}

function catalogOutcome(
  request: FastifyRequest,
  context: NormalizedOperationsRequestContext,
  idempotencyKey: string,
  action: string,
  eventType: string,
  product: CatalogProduct,
  before: CatalogProduct | null,
  after: CatalogProduct,
  reason: string | null,
  includeCostInResult = true,
): CommandOutcome<CatalogProduct> {
  return {
    result: redactProductCost(product, includeCostInResult),
    auditEvents: [
      {
        actor: { type: "employee", employeeId: context.employeeId },
        action,
        objectType: "product",
        objectId: product.id,
        businessDate: context.businessDate,
        beforeData: before === null ? null : catalogProductToJson(before),
        afterData: catalogProductToJson(after),
        reason,
        requestId: request.id,
      },
    ],
    outboxMessages: [
      {
        businessEventKey: catalogEventKey(action, idempotencyKey),
        aggregateType: "product",
        aggregateId: product.id,
        aggregateVersion: 1,
        eventType,
        payload: {
          product: catalogProductToJson(product),
          ...(reason === null ? {} : { reason }),
        },
      },
    ],
  };
}

function redactProductCost(
  product: CatalogProduct,
  includeCost: boolean,
): CatalogProduct {
  if (includeCost) return product;
  const { costAmountMinor: _costAmountMinor, ...redacted } = product;
  return redacted;
}

function catalogChangeReason(
  priceReason: string | null,
  costReason: string | null,
): string | null {
  if (priceReason === null) return costReason;
  if (costReason === null) return priceReason;
  return `售价：${priceReason}；成本：${costReason}`;
}

function menuCategoryOutcome(
  request: FastifyRequest,
  context: NormalizedOperationsRequestContext,
  idempotencyKey: string,
  action: string,
  eventType: string,
  category: MenuCategory,
  before: MenuCategory | null,
): CommandOutcome<MenuCategory> {
  return {
    result: category,
    auditEvents: [
      {
        actor: { type: "employee", employeeId: context.employeeId },
        action,
        objectType: "menu_category",
        objectId: category.id,
        businessDate: context.businessDate,
        beforeData: before === null ? null : menuCategoryToJson(before),
        afterData: menuCategoryToJson(category),
        requestId: request.id,
      },
    ],
    outboxMessages: [
      {
        businessEventKey: catalogEventKey(action, idempotencyKey),
        aggregateType: "menu_category",
        aggregateId: category.id,
        aggregateVersion: 1,
        eventType,
        payload: { menuCategory: menuCategoryToJson(category) },
      },
    ],
  };
}

function catalogEventKey(action: string, idempotencyKey: string): string {
  const digest = createHash("sha256")
    .update(`${action}:${idempotencyKey}`, "utf8")
    .digest("hex");
  return `catalog:${digest}`;
}

function catalogCommand(
  request: FastifyRequest,
  context: NormalizedOperationsRequestContext,
  operationScope: string,
  idempotencyKey: string,
  payload: unknown,
): IdempotentCommand<CatalogProduct> {
  return {
    scope: context.scope,
    operationScope,
    idempotencyKey,
    requestFingerprint: stableStringify({
      method: request.method,
      path:
        request.routeOptions.url ?? request.url.split("?")[0] ?? request.url,
      tenantId: context.scope.tenantId,
      storeId: context.scope.storeId,
      employeeId: context.employeeId,
      payload: jsonFingerprintValue(payload),
    }),
    resultCodec: catalogProductCodec,
  };
}

function menuCategoryCommand(
  request: FastifyRequest,
  context: NormalizedOperationsRequestContext,
  operationScope: string,
  idempotencyKey: string,
  payload: unknown,
): IdempotentCommand<MenuCategory> {
  return {
    scope: context.scope,
    operationScope,
    idempotencyKey,
    requestFingerprint: stableStringify({
      method: request.method,
      path: request.routeOptions.url ?? request.url.split("?")[0] ?? request.url,
      tenantId: context.scope.tenantId,
      storeId: context.scope.storeId,
      employeeId: context.employeeId,
      payload: jsonFingerprintValue(payload),
    }),
    resultCodec: menuCategoryCodec,
  };
}

function jsonFingerprintValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

/** Replays disclose a receipt, so current authorization runs before either
 * cache lookup or durable recovery. Mutable version/shape validation remains
 * in the write handler: a valid retry must recover the original committed result. */
function catalogWriteExecutor(
  executor: CommandExecutorPort,
  context: NormalizedOperationsRequestContext,
  native: boolean,
  authorize: (transaction: ScopedTransaction) => Promise<void>,
): CommandExecutorPort {
  if (native) return nativePhysicalExecutor(executor, context, authorize);
  return {
    execute(command, handler, beforeClaim) {
      return executor.execute(command, handler, async transaction => {
        await authorize(transaction);
        await beforeClaim?.(transaction);
      });
    },
  };
}

function createConfiguredCommandExecutor(
  transactions: TransactionRunnerPort,
  transactionOptions: Readonly<TransactionOptions>,
): CommandExecutorPort {
  const configuredTransactions: TransactionRunnerPort = {
    run: (scope, operation) =>
      transactions.run(scope, operation, transactionOptions),
  };
  return new NormalizedCommandExecutor(
    configuredTransactions as ScopedPostgresTransactionRunner,
  );
}

async function resolveStaffContext(
  options: CatalogApiOptions,
  request: FastifyRequest,
): Promise<NormalizedOperationsRequestContext> {
  const context = await options.resolveContext(request);
  assertScope(context.scope);
  assertUuid(context.employeeId, "employeeId");
  return context;
}

async function resolveGuestContext(
  options: CatalogApiOptions,
  request: FastifyRequest,
): Promise<GuestCatalogReadContext> {
  const context = await options.resolveGuestContext(request);
  assertScope(context.scope);
  return context;
}

function assertScope(scope: Readonly<StoreScope>): void {
  assertUuid(scope.tenantId, "tenantId");
  assertUuid(scope.storeId, "storeId");
}

function readProductListQuery(
  value: unknown,
  guest: boolean,
): ProductListQuery {
  const query = readRecord(value, "查询参数");
  if (guest && query.status !== undefined && query.status !== "active") {
    throw new CatalogRequestError("客户菜单只能查询在售商品");
  }
  const search = optionalText(query.search, "search", 80) ?? "";
  const categoryCode = optionalCode(
    query.category ?? query.categoryCode,
    "category",
  );
  const status = guest
    ? "active"
    : query.status === undefined
      ? "active"
      : readStatus(query.status, true);
  return {
    search,
    categoryCode,
    status,
    guest,
    limit: optionalInteger(query.limit, "limit", 1, 100) ?? 40,
    offset: optionalInteger(query.offset, "offset", 0, 10_000) ?? 0,
  };
}

function guestProductSnapshot(snapshot: JsonObject): JsonObject {
  return redact(snapshot) as JsonObject
}

function redact(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(redact)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key, entry]) => entry !== undefined && !/(cost|margin|purchase.?price)/i.test(key))
    .map(([key, entry]) => [key, redact(entry as JsonValue)]))
}

function readCreateProduct(value: unknown): {
  visibleFrom?:string|null;visibleUntil?:string|null;
  code: string;
  name: string;
  categoryCode: string;
  fulfillmentStation: FulfillmentStation;
  productKind: ProductKind;
  inventoryControlMode: InventoryControlMode;
  bundleComponents: BundleComponentInput[];
  bundleChoiceGroups: BundleChoiceGroupInput[];
  productSnapshot: JsonObject;
  operationalFields: ProductOperationalFields;
  costAmountProvided: boolean;
  status: ProductStatus;
  standardPrice: StandardPriceInput | null;
} {
  const body = readJsonObject(value, "请求正文");
  const code = requiredCode(body.code, "code");
  const name = requiredText(body.name, "name", 160);
  const productKind = readProductKind(body.productKind);
  const fulfillmentStation = readStation(body.fulfillmentStation);
  const bundleComponents = readBundleComponents(body.bundleComponents, false);
  const bundleChoiceGroups=readBundleChoiceGroups(body.bundleChoiceGroups);
  const productSnapshot = optionalJsonObject(body.productSnapshot);
  assertDisplayOnlyProductSnapshot(productSnapshot);
  assertProductShape(productKind, fulfillmentStation, bundleComponents,bundleChoiceGroups);
  const operationalFields = strongProductOperationalFields(body, { code, name }, productSnapshot);
  const status = body.status === undefined ? "active" : readStatus(body.status, false);
  const standardPrice = body.standardPrice === undefined ? null : readStandardPrice(body.standardPrice);
  const inventoryControlMode = body.inventoryControlMode === undefined
    ? (requiredCode(body.categoryCode, "categoryCode") === "food" ? "not_managed" : "tracked")
    : readInventoryControlMode(body.inventoryControlMode);
  return {
    code,
    name,
    categoryCode: requiredCode(body.categoryCode, "categoryCode"),
    fulfillmentStation,
    productKind,
    inventoryControlMode,
    bundleComponents,
    bundleChoiceGroups,
    productSnapshot,
    operationalFields,
    ...(body.visibleFrom!==undefined?{visibleFrom:categoryInstant(body.visibleFrom)}:{}),
    ...(body.visibleUntil!==undefined?{visibleUntil:categoryInstant(body.visibleUntil)}:{}),
    costAmountProvided: body.costAmountMinor !== undefined,
    status,
    standardPrice,
  };
}

function readUpdateProduct(value: unknown): {
  name: string | null;
  categoryCode: string | null;
  fulfillmentStation: FulfillmentStation | null;
  productKind: ProductKind | null;
  inventoryControlMode: InventoryControlMode | null;
  bundleComponents: BundleComponentInput[] | null;
  bundleChoiceGroups: BundleChoiceGroupInput[] | null;
  productSnapshot: JsonObject | null;
  operationalInput: JsonObject;
  costAmountProvided: boolean;
  costChangeReason: string | null;
  status: ProductStatus | null;
  standardPrice: StandardPriceInput | null;
} {
  const body = readJsonObject(value, "请求正文");
  const productSnapshot = body.productSnapshot === undefined
    ? null : optionalJsonObject(body.productSnapshot);
  if (productSnapshot !== null) assertDisplayOnlyProductSnapshot(productSnapshot);
  const patch = {
    name: body.name === undefined ? null : requiredText(body.name, "name", 160),
    categoryCode:
      body.categoryCode === undefined
        ? null
        : requiredCode(body.categoryCode, "categoryCode"),
    fulfillmentStation:
      body.fulfillmentStation === undefined
        ? null
        : readStation(body.fulfillmentStation),
    productKind:
      body.productKind === undefined ? null : readProductKind(body.productKind),
    inventoryControlMode: body.inventoryControlMode === undefined
      ? null : readInventoryControlMode(body.inventoryControlMode),
    bundleComponents:
      body.bundleComponents === undefined
        ? null
        : readBundleComponents(body.bundleComponents, false),
    bundleChoiceGroups:body.bundleChoiceGroups===undefined
      ?null:readBundleChoiceGroups(body.bundleChoiceGroups),
    productSnapshot,
    operationalInput: body,
    costAmountProvided: body.costAmountMinor !== undefined,
    costChangeReason: body.costChangeReason === undefined
      ? null
      : requiredText(body.costChangeReason, "costChangeReason", 500),
    status: body.status === undefined ? null : readStatus(body.status, false),
    standardPrice: body.standardPrice === undefined ? null : readStandardPrice(body.standardPrice),
  };
  if ([patch.name, patch.categoryCode, patch.fulfillmentStation, patch.productKind, patch.inventoryControlMode,
    patch.bundleComponents,patch.bundleChoiceGroups, patch.productSnapshot, patch.status, patch.standardPrice].every((item) => item === null)
    && !PRODUCT_OPERATIONAL_INPUT_KEYS.some((key) => body[key] !== undefined)) {
    throw new CatalogRequestError("至少提供一个可修改字段");
  }
  return patch;
}

function categoryInstant(value:unknown):string|null {
  if(value===null || value===undefined)return null
  if(typeof value!=='string' || !/(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)))throw new CatalogRequestError('请填写带时区的可见时间')
  return new Date(value).toISOString()
}

function readButtonLabels(value: unknown): Record<string,string> {
  const labels = readJsonObject(value, '菜单按钮名称');
  const result: Record<string,string> = {};
  for (const [locale, name] of Object.entries(labels)) {
    if (!['zh','en','ja','ko','fr','de','ru'].includes(locale)) throw new CatalogRequestError('不支持的菜单语言');
    if (name !== '') result[locale] = requiredText(name, '菜单按钮名称', 64);
  }
  return result;
}

function readCreateMenuCategory(value: unknown): {
  buttonLabels?: Record<string,string>;
  visibleFrom:string|null; visibleUntil:string|null;
  code: string;
  displayName: string;
  parentCode: string | null;
  sortOrder: number;
  guestVisible: boolean;
} {
  const body = readJsonObject(value, "请求正文");
  return {
    buttonLabels: body.buttonLabels === undefined ? undefined : readButtonLabels(body.buttonLabels),
    visibleFrom:categoryInstant(body.visibleFrom),visibleUntil:categoryInstant(body.visibleUntil),
    code: requiredCode(body.code, "code"),
    displayName: requiredText(body.displayName, "displayName", 32),
    parentCode: optionalCode(body.parentCode, "parentCode"),
    sortOrder: body.sortOrder === undefined
      ? 100
      : readInteger(body.sortOrder, "sortOrder", 0, 100_000),
    guestVisible: body.guestVisible === undefined
      ? true
      : readBoolean(body.guestVisible, "guestVisible"),
  };
}

function readUpdateMenuCategory(value: unknown): {
  buttonLabels?: Record<string,string>;
  visibleFrom?:string|null; visibleUntil?:string|null;
  displayName?: string;
  parentCode?: string | null;
  sortOrder?: number;
  guestVisible?: boolean;
} {
  const body = readJsonObject(value, "请求正文");
  const patch = {
    buttonLabels: body.buttonLabels === undefined ? undefined : readButtonLabels(body.buttonLabels),
    visibleFrom:body.visibleFrom===undefined?undefined:categoryInstant(body.visibleFrom),visibleUntil:body.visibleUntil===undefined?undefined:categoryInstant(body.visibleUntil),
    displayName: body.displayName === undefined
      ? undefined
      : requiredText(body.displayName, "displayName", 32),
    parentCode: body.parentCode === undefined
      ? undefined
      : optionalCode(body.parentCode, "parentCode"),
    sortOrder: body.sortOrder === undefined
      ? undefined
      : readInteger(body.sortOrder, "sortOrder", 0, 100_000),
    guestVisible: body.guestVisible === undefined
      ? undefined
      : readBoolean(body.guestVisible, "guestVisible"),
  };
  if (Object.values(patch).every((item) => item === undefined)) {
    throw new CatalogRequestError("至少提供一个可修改字段");
  }
  return patch;
}

const PRODUCT_OPERATIONAL_INPUT_KEYS = [
  'guestVisible', 'searchText', 'recommendationEnabled', 'recommendationMinGuests',
  'recommendationMaxGuests', 'recommendationPriority', 'recommendationSceneTags',
  'recommendationIntentTags', 'recommendationTasteTags', 'recommendationDwellTags',
  'recommendationSingleWaveEligible', 'recommendationExpectedPrepMinutes',
  'recommendationHoldMinutes', 'recommendationUpgradeProductId', 'menuSortOrder',
  'visibleFrom','visibleUntil','availableFrom', 'availableUntil', 'serviceWindow', 'allowedChannels', 'maxOrderQuantity',
  'kdsPriority', 'fulfillmentSlaSeconds', 'costAmountMinor',
] as const;

function strongProductOperationalFields(
  input: Readonly<JsonObject>,
  identity: Readonly<{ code: string; name: string }>,
  displaySnapshot: Readonly<JsonObject>,
  fallback?: Readonly<CatalogProduct>,
): ProductOperationalFields {
  const value = <Key extends typeof PRODUCT_OPERATIONAL_INPUT_KEYS[number]>(
    key: Key,
    defaultValue: JsonValue,
  ): JsonValue => input[key] === undefined
    ? (fallback?.[key] as JsonValue | undefined) ?? defaultValue
    : input[key] as JsonValue;
  const defaultSearchText = `${identity.code} ${identity.name}`;
  const requestedSearchText = value('searchText', defaultSearchText);
  const operational = extractProductOperationalFields({
    guestVisible: value('guestVisible', true),
    searchText: typeof requestedSearchText === 'string' && requestedSearchText.trim() === ''
      ? defaultSearchText : requestedSearchText,
    sortOrder: value('menuSortOrder', 999),
    availableFrom: value('availableFrom', null),
    availableUntil: value('availableUntil', null),
    serviceWindow: value('serviceWindow', null),
    allowedChannels: value('allowedChannels', ['guest_qr', 'staff_assisted', 'cashier', 'reservation', 'integration']),
    maxOrderQuantity: value('maxOrderQuantity', 50),
    kdsPriority: value('kdsPriority', 100),
    fulfillmentSlaSeconds: value('fulfillmentSlaSeconds', null),
    costAmount: value('costAmountMinor', null),
    recommendation: {
      enabled: value('recommendationEnabled', false),
      minimumPartySize: value('recommendationMinGuests', 1),
      maximumPartySize: value('recommendationMaxGuests', 100),
      priority: value('recommendationPriority', 100),
      sceneTags: value('recommendationSceneTags', []),
      intentTags: value('recommendationIntentTags', []),
      tasteTags: value('recommendationTasteTags', []),
      dwellTags: value('recommendationDwellTags', []),
      singleWaveEligible: value('recommendationSingleWaveEligible', true),
      expectedPrepMinutes: value('recommendationExpectedPrepMinutes', 8),
      holdMinutes: value('recommendationHoldMinutes', 10),
      upgradeProductId: value('recommendationUpgradeProductId', null),
    },
  }, identity);
  return { ...operational, displaySnapshot: { ...displaySnapshot } };
}

function assertDisplayOnlyProductSnapshot(snapshot: Readonly<JsonObject>): void {
  try { productTasteProfile(snapshot.tasteProfile) } catch(error) {
    throw new CatalogRequestError(error instanceof Error?error.message:'口味评分无效');
  }
  const imageUrl = snapshot.imageUrl;
  if (imageUrl !== undefined && imageUrl !== null
    && (typeof imageUrl !== 'string' || (imageUrl.trim() !== '' && !isPublicMiniProgramImageUrl(imageUrl)))) {
    throw new CatalogRequestError('商品图片必须从受控菜单素材或站内图片库选择，单张不超过200KB');
  }
  const topLevel = new Set<string>(PRODUCT_SNAPSHOT_TOP_LEVEL_OPERATIONAL_KEYS);
  if (Object.keys(snapshot).some((key) => topLevel.has(key))) {
    throw new CatalogRequestError('productSnapshot只能保存图片、描述等展示信息，经营字段必须使用强类型字段');
  }
  const nestedKeys = new Set<string>(PRODUCT_SNAPSHOT_NESTED_OPERATIONAL_KEYS);
  for (const key of ['recommendation', 'source']) {
    const nested = snapshot[key];
    if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      && Object.keys(nested).some((entry) => nestedKeys.has(entry) || topLevel.has(entry))) {
      throw new CatalogRequestError('productSnapshot中的经营字段已停用，请改用强类型字段');
    }
  }
}

function readStandardPrice(value: unknown): StandardPriceInput {
  const body = readJsonObject(value, "请求正文");
  const amountMinor = readInteger(
    body.amountMinor,
    "amountMinor",
    0,
    100_000_000,
  );
  const currency =
    body.currency === undefined
      ? "CNY"
      : requiredText(body.currency, "currency", 3);
  if (!/^[A-Z]{3}$/.test(currency))
    throw new CatalogRequestError("currency必须是3位大写货币代码");
  return {
    amountMinor,
    currency,
    reason: requiredText(body.reason, "reason", 500),
  };
}

function readIdempotencyKey(request: FastifyRequest): string {
  const value = request.headers["idempotency-key"];
  if (Array.isArray(value) || typeof value !== "string") {
    throw new CatalogRequestError("缺少Idempotency-Key请求头");
  }
  const normalized = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/.test(normalized)) {
    throw new CatalogRequestError("Idempotency-Key格式无效");
  }
  return normalized;
}

function readStation(value: JsonValue | undefined): FulfillmentStation {
  if (
    value === "bar" ||
    value === "kitchen" ||
    value === "cashier" ||
    value === "none"
  )
    return value;
  throw new CatalogRequestError("fulfillmentStation无效");
}

function readProductKind(value: JsonValue | undefined): ProductKind {
  if (value === undefined || value === "single") return "single";
  if (value === "bundle") return value;
  throw new CatalogRequestError("productKind无效");
}

function readInventoryControlMode(value: JsonValue | undefined): InventoryControlMode {
  if (value === "tracked" || value === "not_managed") return value;
  throw new CatalogRequestError("inventoryControlMode无效");
}

function readBundleComponents(
  value: JsonValue | undefined,
  required: boolean,
): BundleComponentInput[] {
  if (value === undefined) {
    if (required) throw new CatalogRequestError("组合商品至少需要一个组成单品");
    return [];
  }
  if (!Array.isArray(value) || value.length > 50) {
    throw new CatalogRequestError("bundleComponents必须是最多50项的数组");
  }
  const seen = new Set<string>();
  const components = value.map((item, index) => {
    const component = readRecord(item, `bundleComponents[${index}]`);
    const productId = readUuid(component.productId, `bundleComponents[${index}].productId`);
    if (seen.has(productId)) {
      throw new CatalogRequestError("同一个组成单品不能重复添加");
    }
    seen.add(productId);
    return {
      productId,
      quantity: readInteger(component.quantity, `bundleComponents[${index}].quantity`, 1, 999),
      sortOrder: optionalInteger(component.sortOrder, `bundleComponents[${index}].sortOrder`, 0, 10_000)
        ?? (index + 1) * 10,
      note: optionalText(component.note, `bundleComponents[${index}].note`, 500),
    };
  });
  if (required && components.length === 0) {
    throw new CatalogRequestError("组合商品至少需要一个组成单品");
  }
  return components;
}

function readBundleChoiceGroups(value:JsonValue|undefined):BundleChoiceGroupInput[]{
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>20){
    throw new CatalogRequestError('bundleChoiceGroups必须是最多20项的数组');
  }
  const seenCodes=new Set<string>();
  return value.map((rawGroup,index)=>{
    const group=readRecord(rawGroup,`bundleChoiceGroups[${index}]`);
    const code=requiredCode(group.code,`bundleChoiceGroups[${index}].code`);
    if(seenCodes.has(code))throw new CatalogRequestError('同一套餐的必选组编号不能重复');
    seenCodes.add(code);
    if(!Array.isArray(group.options)||group.options.length<1||group.options.length>100){
      throw new CatalogRequestError('每个套餐必选组必须配置1至100个候选菜品');
    }
    const seenProducts=new Set<string>();
    const options=group.options.map((rawOption,optionIndex)=>{
      const option=readRecord(rawOption,`bundleChoiceGroups[${index}].options[${optionIndex}]`);
      const productId=readUuid(option.productId,`bundleChoiceGroups[${index}].options[${optionIndex}].productId`);
      if(seenProducts.has(productId))throw new CatalogRequestError('同一必选组不能重复添加菜品');
      seenProducts.add(productId);
      return { productId,
        quantity:readInteger(option.quantity,`bundleChoiceGroups[${index}].options[${optionIndex}].quantity`,1,999),
        sortOrder:optionalInteger(option.sortOrder,`bundleChoiceGroups[${index}].options[${optionIndex}].sortOrder`,0,10_000)
          ??(optionIndex+1)*10 };
    });
    const selectionCount=readInteger(group.selectionCount,`bundleChoiceGroups[${index}].selectionCount`,1,20);
    if(selectionCount>options.length)throw new CatalogRequestError('必选数量不能超过候选菜品数量');
    return { id:group.id===undefined||group.id===null?null:readUuid(group.id,`bundleChoiceGroups[${index}].id`),
      code,name:requiredText(group.name,`bundleChoiceGroups[${index}].name`,80),selectionCount,
      sortOrder:optionalInteger(group.sortOrder,`bundleChoiceGroups[${index}].sortOrder`,0,10_000)??(index+1)*10,
      options };
  });
}

function readStatus(value: unknown, allowAll: true): ProductStatus | "all";
function readStatus(value: unknown, allowAll: false): ProductStatus;
function readStatus(value: unknown, allowAll: boolean): ProductStatus | "all" {
  if (value === "active" || value === "sold_out" || value === "inactive")
    return value;
  if (allowAll && value === "all") return value;
  throw new CatalogRequestError("status无效");
}

function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CatalogRequestError(`${label}必须是对象`);
  }
  return value as Record<string, unknown>;
}

function readJsonObject(value: unknown, label: string): JsonObject {
  const record = readRecord(value, label);
  if (!isJsonValue(record))
    throw new CatalogRequestError(`${label}包含无效JSON值`);
  return record;
}

function optionalJsonObject(value: JsonValue | undefined): JsonObject {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CatalogRequestError("productSnapshot必须是JSON对象");
  }
  return value;
}

function requiredText(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string")
    throw new CatalogRequestError(`${label}必须是字符串`);
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maximum) {
    throw new CatalogRequestError(`${label}长度必须为1到${maximum}个字符`);
  }
  return normalized;
}

function readBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new CatalogRequestError(`${label}必须是布尔值`);
  }
  return value;
}

function optionalText(
  value: unknown,
  label: string,
  maximum: number,
): string | null {
  if (value === undefined || value === null || value === "") return null;
  return requiredText(value, label, maximum);
}

function requiredCode(value: unknown, label: string): string {
  const code = requiredText(value, label, 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(code)) {
    throw new CatalogRequestError(`${label}格式无效`);
  }
  return code;
}

function optionalCode(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  return requiredCode(value, label);
}

function readInteger(
  value: unknown,
  label: string,
  minimum: number,
  maximum: number,
): number {
  const parsed =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (
    !Number.isSafeInteger(parsed) ||
    (parsed as number) < minimum ||
    (parsed as number) > maximum
  ) {
    throw new CatalogRequestError(`${label}必须是${minimum}到${maximum}的整数`);
  }
  return parsed as number;
}

function optionalInteger(
  value: unknown,
  label: string,
  minimum: number,
  maximum: number,
): number | null {
  if (value === undefined || value === null || value === "") return null;
  return readInteger(value, label, minimum, maximum);
}

function readUuid(value: unknown, label: string): string {
  if (typeof value !== "string")
    throw new CatalogRequestError(`${label}格式无效`);
  assertUuid(value, label);
  return value;
}

function assertUuid(value: string, label: string): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new CatalogRequestError(`${label}格式无效`);
  }
}

function requiredProduct(row: ProductRow | undefined): ProductRow {
  if (row === undefined) throw new CatalogProductNotFoundError();
  return row;
}

function readStoredBundleComponents(value: JsonValue): BundleComponent[] {
  if (!Array.isArray(value)) throw new TypeError("Stored bundle components are invalid");
  return value.map((item) => {
    if (!isJsonObject(item)) throw new TypeError("Stored bundle component is invalid");
    if (
      typeof item.productId !== "string" ||
      typeof item.code !== "string" ||
      typeof item.name !== "string" ||
      !Number.isSafeInteger(item.quantity) ||
      !Number.isSafeInteger(item.sortOrder) ||
      (item.note !== null && typeof item.note !== "string")
    ) {
      throw new TypeError("Stored bundle component is invalid");
    }
    return {
      ...(typeof item.status==='string'?{status:item.status}:{}),
      productId: item.productId,
      code: item.code,
      name: item.name,
      quantity: item.quantity as number,
      sortOrder: item.sortOrder as number,
      note: item.note,
    };
  });
}

function readStoredBundleChoiceGroups(value:JsonValue):BundleChoiceGroup[]{
  if(!Array.isArray(value))throw new TypeError('Stored bundle choice groups are invalid');
  return value.map((rawGroup)=>{
    if(!isJsonObject(rawGroup)||typeof rawGroup.id!=='string'||typeof rawGroup.code!=='string'
      ||typeof rawGroup.name!=='string'||!Number.isSafeInteger(rawGroup.selectionCount)
      ||!Number.isSafeInteger(rawGroup.sortOrder)||!Array.isArray(rawGroup.options)){
      throw new TypeError('Stored bundle choice group is invalid');
    }
    const options=rawGroup.options.map((rawOption)=>{
      if(!isJsonObject(rawOption)||typeof rawOption.productId!=='string'
        ||typeof rawOption.code!=='string'||typeof rawOption.name!=='string'
        ||!Number.isSafeInteger(rawOption.quantity)||!Number.isSafeInteger(rawOption.sortOrder)
        ||typeof rawOption.available!=='boolean'
        ||!(rawOption.unavailableReason===undefined||rawOption.unavailableReason===null||typeof rawOption.unavailableReason==='string')){
        throw new TypeError('Stored bundle choice option is invalid');
      }
      return { productId:rawOption.productId,code:rawOption.code,name:rawOption.name,
        quantity:rawOption.quantity as number,sortOrder:rawOption.sortOrder as number,
        available:rawOption.available,unavailableReason:rawOption.unavailableReason??null };
    });
    return { id:rawGroup.id,code:rawGroup.code,name:rawGroup.name,
      selectionCount:rawGroup.selectionCount as number,sortOrder:rawGroup.sortOrder as number,options };
  });
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value !== "object") return false;
  return Object.values(value as Record<string, unknown>).every(isJsonValue);
}

function isJsonObject(value: unknown): value is JsonObject {
  return (
    isJsonValue(value) &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function stableStringify(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isJsonObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key]!)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function catalogProductToJson(product: CatalogProduct): JsonObject {
  return {
    ...(product.availabilityReasons?{availabilityReasons:product.availabilityReasons}:{}),
    id: product.id,
    code: product.code,
    name: product.name,
    categoryCode: product.categoryCode,
    fulfillmentStation: product.fulfillmentStation,
    productKind: product.productKind,
    inventoryControlMode: product.inventoryControlMode,
    bundleComponents: product.bundleComponents.map((component) => ({ ...component })),
    bundleChoiceGroups:product.bundleChoiceGroups.map((group)=>({ ...group,
      options:group.options.map((option)=>({ ...option })), })),
    productSnapshot: product.productSnapshot,
    guestVisible: product.guestVisible,
    serviceWindow: jsonFingerprintValue(product.serviceWindow ?? null),
    searchText: product.searchText,
    recommendationEnabled: product.recommendationEnabled,
    recommendationMinGuests: product.recommendationMinGuests,
    recommendationMaxGuests: product.recommendationMaxGuests,
    recommendationPriority: product.recommendationPriority,
    recommendationSceneTags: product.recommendationSceneTags,
    recommendationIntentTags: product.recommendationIntentTags,
    recommendationTasteTags: product.recommendationTasteTags,
    recommendationDwellTags: product.recommendationDwellTags,
    recommendationSingleWaveEligible: product.recommendationSingleWaveEligible,
    recommendationExpectedPrepMinutes: product.recommendationExpectedPrepMinutes,
    recommendationHoldMinutes: product.recommendationHoldMinutes,
    recommendationUpgradeProductId: product.recommendationUpgradeProductId,
    menuSortOrder: product.menuSortOrder,
    visibleFrom: product.visibleFrom,
    visibleUntil: product.visibleUntil,
    availableFrom: product.availableFrom,
    availableUntil: product.availableUntil,
    allowedChannels: product.allowedChannels,
    maxOrderQuantity: product.maxOrderQuantity,
    kdsPriority: product.kdsPriority,
    fulfillmentSlaSeconds: product.fulfillmentSlaSeconds,
    ...(product.costAmountMinor === undefined
      ? {}
      : { costAmountMinor: product.costAmountMinor }),
    status: product.status,
    isAvailable: product.isAvailable,
    availabilityReasons:product.availabilityReasons??[],
    inventoryConfigurationComplete: product.inventoryConfigurationComplete,
    inventoryAvailable: product.inventoryAvailable,
    standardPrice:
      product.standardPrice === null ? null : { ...product.standardPrice },
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

function menuCategoryToJson(category: MenuCategory): JsonObject {
  return {
    id: category.id,
    code: category.code,
    displayName: category.displayName,
    buttonLabels: { ...category.buttonLabels },
    parentCode: category.parentCode,
    sortOrder: category.sortOrder,
    guestVisible: category.guestVisible,
    visibleFrom:category.visibleFrom,visibleUntil:category.visibleUntil,
    productCount: category.productCount,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
  };
}

const catalogProductCodec: JsonCodec<CatalogProduct> = {
  encode: catalogProductToJson,
  decode(value: unknown): CatalogProduct {
    if (!isJsonObject(value))
      throw new TypeError("Stored catalog product is invalid");
    const requiredStrings = [
      "id",
      "code",
      "name",
      "categoryCode",
      "fulfillmentStation",
      "productKind",
      "inventoryControlMode",
      "status",
      "createdAt",
      "updatedAt",
    ];
    if (requiredStrings.some((field) => typeof value[field] !== "string")) {
      throw new TypeError("Stored catalog product is invalid");
    }
    if (
      typeof value.isAvailable !== "boolean" ||
      typeof value.inventoryConfigurationComplete !== "boolean" ||
      typeof value.inventoryAvailable !== "boolean" ||
      (value.inventoryControlMode !== "tracked" && value.inventoryControlMode !== "not_managed") ||
      typeof value.guestVisible !== "boolean" ||
      typeof value.searchText !== "string" ||
      typeof value.recommendationEnabled !== "boolean" ||
      typeof value.recommendationSingleWaveEligible !== "boolean" ||
      !isJsonObject(value.productSnapshot) ||
      !Array.isArray(value.bundleComponents) ||
      (value.bundleChoiceGroups!==undefined&&!Array.isArray(value.bundleChoiceGroups))
    ) {
      throw new TypeError("Stored catalog product is invalid");
    }
    const numberFields = [
      "recommendationMinGuests", "recommendationMaxGuests", "recommendationPriority",
      "recommendationExpectedPrepMinutes", "recommendationHoldMinutes", "menuSortOrder",
      "maxOrderQuantity", "kdsPriority",
    ];
    const stringArrayFields = [
      "recommendationSceneTags", "recommendationIntentTags", "recommendationTasteTags",
      "recommendationDwellTags", "allowedChannels",
    ];
    if (numberFields.some((field) => !Number.isSafeInteger(value[field]))
      || stringArrayFields.some((field) => !Array.isArray(value[field])
        || (value[field] as JsonValue[]).some((entry) => typeof entry !== "string"))
      || !nullableString(value.recommendationUpgradeProductId)
      || !nullableString(value.availableFrom)
      || !nullableString(value.availableUntil)
      || !nullableSafeInteger(value.fulfillmentSlaSeconds)
      || !nullableOptionalSafeInteger(value.costAmountMinor)) {
      throw new TypeError("Stored catalog product is invalid");
    }
    return {
      ...value,
      visibleFrom: value.visibleFrom ?? null,
      visibleUntil: value.visibleUntil ?? null,
      // Idempotent results written before schema 159 do not contain the new
      // display field. They remain replayable as an empty choice-group list.
      bundleChoiceGroups:Array.isArray(value.bundleChoiceGroups)?value.bundleChoiceGroups:[],
    } as unknown as CatalogProduct;
  },
};

const menuCategoryCodec: JsonCodec<MenuCategory> = {
  encode: menuCategoryToJson,
  decode(value: unknown): MenuCategory {
    if (!isJsonObject(value)
      || typeof value.id !== "string"
      || typeof value.code !== "string"
      || typeof value.displayName !== "string"
      || !nullableString(value.parentCode)
      || !Number.isSafeInteger(value.sortOrder)
      || typeof value.guestVisible !== "boolean"
      || !Number.isSafeInteger(value.productCount)
      || typeof value.createdAt !== "string"
      || typeof value.updatedAt !== "string") {
      throw new TypeError("Stored menu category is invalid");
    }
    return { ...value, buttonLabels: value.buttonLabels === undefined ? {} : readButtonLabels(value.buttonLabels) } as unknown as MenuCategory;
  },
};

function nullableString(value: JsonValue | undefined): boolean {
  return value === null || typeof value === "string";
}

function nullableSafeInteger(value: JsonValue | undefined): boolean {
  return value === null || Number.isSafeInteger(value);
}

function nullableOptionalSafeInteger(value: JsonValue | undefined): boolean {
  return value === undefined || nullableSafeInteger(value);
}

function executionResponse<Result>(execution: CommandExecution<Result>) {
  return { data: execution.value, meta: { replayed: execution.replayed } };
}

async function handleRoute(
  reply: FastifyReply,
  operation: () => Promise<FastifyReply>,
): Promise<FastifyReply> {
  try {
    return await operation();
  } catch (error) {
    return sendError(reply, error);
  }
}

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof NativePhysicalNotCommittedError) return reply.code(409).send({error:{code:'NATIVE_PHYSICAL_NOT_COMMITTED',message:error.message,commitDisposition:'not_committed'}});
  if (error instanceof CatalogRequestError || error instanceof TypeError) {
    return apiError(reply, 400, "CATALOG_REQUEST_INVALID", error.message);
  }
  if (error instanceof NormalizedAuthenticationRequiredError) {
    return apiError(
      reply,
      401,
      "AUTH_REQUIRED",
      "登录信息无效或已过期，请重新登录",
    );
  }
  if (error instanceof CatalogCostPermissionError) {
    return apiError(
      reply,
      403,
      "CATALOG_COST_PERMISSION_DENIED",
      error.message,
    );
  }
  if (error instanceof AssistedOrderCatalogPermissionError) {
    return apiError(
      reply,
      403,
      "ASSISTED_ORDER_PERMISSION_DENIED",
      error.message,
    );
  }
  if (
    error instanceof StaffAccessDeniedError ||
    error instanceof StaffNotFoundError
  ) {
    return apiError(
      reply,
      403,
      "CATALOG_PERMISSION_DENIED",
      "当前员工没有所需的商品或价格配置权限",
    );
  }
  if (
    error instanceof TrustedStoreScopeError ||
    error instanceof NormalizedStoreUnavailableError
  ) {
    return apiError(
      reply,
      403,
      "STORE_SCOPE_FORBIDDEN",
      "当前门店不可用或设备未绑定",
    );
  }
  if (error instanceof CatalogProductNotFoundError) {
    return apiError(reply, 404, "CATALOG_PRODUCT_NOT_FOUND", error.message);
  }
  if (error instanceof MenuCategoryNotFoundError) {
    return apiError(reply, 404, "MENU_CATEGORY_NOT_FOUND", error.message);
  }
  if (error instanceof IdempotencyConflictError) {
    return apiError(
      reply,
      409,
      "IDEMPOTENCY_CONFLICT",
      "该请求编号已用于不同内容，请重新提交",
    );
  }
  if (error instanceof IdempotencyInProgressError) {
    return apiError(
      reply,
      409,
      "IDEMPOTENCY_IN_PROGRESS",
      "相同请求正在处理中，请稍后查看结果",
    );
  }
  if (error instanceof IdempotencyRecordError) {
    return apiError(
      reply,
      500,
      "IDEMPOTENCY_STORAGE_ERROR",
      "请求处理记录异常，请稍后重试",
    );
  }
  if (error instanceof OutboxMessageConflictError) {
    return apiError(
      reply,
      409,
      "CATALOG_EVENT_CONFLICT",
      "商品变更事件发生冲突，请刷新后重试",
    );
  }
  if (isSerializationFailure(error) || isDeadlockFailure(error)) {
    return apiError(
      reply,
      409,
      "CATALOG_RETRY_REQUIRED",
      "商品资料正在被其他人修改，请刷新后重试",
    );
  }
  if (isExclusionViolation(error)) {
    return apiError(
      reply,
      409,
      "CATALOG_PRICE_OVERLAP",
      "商品价格有效期发生重叠",
    );
  }
  if (error instanceof MenuCategoryConflictError) {
    return apiError(reply, 409, "MENU_CATEGORY_CONFLICT", error.message);
  }
  if (error instanceof CatalogConflictError || isUniqueViolation(error)) {
    return apiError(
      reply,
      409,
      "CATALOG_CONFLICT",
      error instanceof CatalogConflictError
        ? error.message
        : databaseConstraint(error) === "products_active_customer_name_spec_uq"
          ? "已有同名且同售卖规格的在售商品；请先编辑或停用旧商品"
        : "商品编码或价格版本发生冲突",
    );
  }
  reply.log.error({ err: error }, "normalized catalog API failed");
  return apiError(reply, 500, "INTERNAL_ERROR", "系统暂时无法处理，请稍后重试");
}

function databaseErrorCode(error: unknown): string | null {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : null;
}

function databaseConstraint(error: unknown): string | null {
  return typeof error === "object" && error !== null && "constraint" in error
    && typeof error.constraint === "string"
    ? error.constraint
    : null;
}

function isUniqueViolation(error: unknown): boolean {
  return databaseErrorCode(error) === "23505";
}

function isExclusionViolation(error: unknown): boolean {
  return databaseErrorCode(error) === "23P01";
}

function isSerializationFailure(error: unknown): boolean {
  return databaseErrorCode(error) === "40001";
}

function isDeadlockFailure(error: unknown): boolean {
  return databaseErrorCode(error) === "40P01";
}

function apiError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  const body: ApiErrorBody = { error: { code, message } };
  return reply.code(statusCode).send(body);
}

function nativeProductVersion(product: CatalogProduct): string {
  // Exclude per-role cost visibility and time-varying sellability. Include the
  // price row identity as well as fields, so even same-millisecond edits conflict.
  return createHash('sha256').update(JSON.stringify([product.id,product.updatedAt,
    product.status,product.guestVisible,product.menuSortOrder,product.standardPrice,product.name,product.categoryCode,product.fulfillmentStation,product.productKind,product.inventoryControlMode,product.bundleComponents.map(componentInput),product.bundleChoiceGroups.map(choiceGroupInput),product.availableFrom,product.availableUntil,product.allowedChannels,product.maxOrderQuantity,product.kdsPriority,product.fulfillmentSlaSeconds,product.searchText,product.productSnapshot,PRODUCT_OPERATIONAL_INPUT_KEYS.filter(k=>k!=='costAmountMinor').map(k=>product[k])])).digest('hex');
}
