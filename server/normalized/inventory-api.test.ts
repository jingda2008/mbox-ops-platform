import {recoverCommittedStaffCommand} from './staff-recovery.test-helper.js'
import {nativeProductPhaseApiPlugin} from './native-product-phase-api.js';
import {CustomerExperienceService} from './customer-experience-service.js';
import {catalogApiPlugin} from './catalog-api.js';
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  loadNormalizedMigrations,
  runNormalizedMigrations,
  unwrapNormalizedMigrationTransaction,
} from "../migrate-normalized.js";
import { NormalizedCommandExecutor } from "./command-executor.js";
import { inventoryApiPlugin } from "./inventory-api.js";
import { InventoryQueryService } from "./inventory-query-service.js";
import { InventoryRepository } from "./inventory-repository.js";
import {
  ScopedPostgresTransactionRunner,
  type PostgresPool,
} from "./transaction-runner.js";

const databaseUrl = process.env.TEST_NORMALIZED_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const tenantId = randomUUID();
const storeId = randomUUID();
const areaId = randomUUID();
const tableOneId = randomUUID();
const tableTwoId = randomUUID();
const tableOneSessionId = randomUUID();
const tableTwoSessionId = randomUUID();
const managerId = randomUUID();
const viewerId = randomUUID();
const approverId = randomUUID();
const managerRoleId = randomUUID();
const viewerRoleId = randomUUID();
const approverRoleId = randomUUID();
const productId = randomUUID();

integration("normalized inventory API PostgreSQL integration", () => {
  let pool: Pool;
  let app: FastifyInstance;
  let spiritItemId = "";
  let snackItemId = "";
  let bottleItemId = "";

  beforeAll(async () => {
    await runNormalizedMigrations(databaseUrl!);
    pool = new Pool({ connectionString: databaseUrl, max: 12 });
    await seed(pool);
    const runner = new ScopedPostgresTransactionRunner(
      pool as unknown as PostgresPool,
    );
    app = Fastify();
    await app.register(inventoryApiPlugin, {
      prefix: "/api",
      transactions: runner,
      commands: new NormalizedCommandExecutor(runner),
      query: new InventoryQueryService(runner),
      resolveContext(request) {
        const raw = request.headers["x-employee-id"];
        return {
          scope: { tenantId, storeId },
          employeeId: typeof raw === "string" ? raw : managerId,
          businessDate: "2026-08-11",
          capabilities: [],
        };
      },
      createPublicId(kind) {
        return `${kind}-${randomUUID()}`;
      },
    });
    await app.register(catalogApiPlugin, {
      prefix:'/api',transactions:runner,commandExecutor:new NormalizedCommandExecutor(runner),
      resolveContext(request){const employee=request.headers['x-employee-id'];return {scope:{tenantId,storeId},employeeId:typeof employee==='string'?employee:managerId,businessDate:'2026-08-11',capabilities:[]}},
      resolveGuestContext(){return {scope:{tenantId,storeId}}},
    });
    await app.ready();
  });

  it("returns only the recipe selector fields in the same order and checks live inventory permissions", async () => {
    const full = await app.inject({method:"GET",url:"/api/inventory",headers:{"x-employee-id":managerId}});
    const recipe = await app.inject({method:"GET",url:"/api/inventory?view=recipe-items",headers:{"x-employee-id":managerId}});
    expect(full.statusCode).toBe(200);
    expect(recipe.statusCode).toBe(200);
    const items = full.json().data.items.map(({id,sku,name,baseUnit,categoryCode,packageVolumeMl}: Record<string,unknown>) =>
      ({id,sku,name,baseUnit,categoryCode,packageVolumeMl}));
    expect(recipe.json().data).toEqual({items});
    expect((await app.inject({method:"GET",url:"/api/inventory?view=recipe-items",headers:{"x-employee-id":viewerId}})).statusCode).toBe(403);
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it('native product edits protect versions, old prices, permissions and durable replay', async()=>{
    const id=randomUUID();
    await pool.query("INSERT INTO mbox.products(id,tenant_id,store_id,code,name,category_code,fulfillment_station,inventory_control_mode) VALUES ($1,$2,$3,'NATIVE-PRICE','原生商品测试','snack','none','not_managed')",[id,tenantId,storeId]);
    const get=()=>app.inject({method:'GET',url:'/api/native/catalog/products?status=all&search=NATIVE-PRICE',headers:headers(managerId,'native-product-list-0001')});
    const first=await get();expect(first.statusCode).toBe(200);
    const original=first.json().data.products[0];expect(original.nativeVersion).toMatch(/^[a-f0-9]{64}$/);
    const request={method:'POST' as const,url:`/api/native/catalog/products/${id}`,headers:headers(managerId,'native-product-update-0001'),payload:{expectedVersion:original.nativeVersion,patch:{guestVisible:false,menuSortOrder:99,standardPrice:{amountMinor:1234,currency:'CNY',reason:'原生报价版本测试'}}}};
    const updated=await app.inject(request);expect(updated.statusCode,updated.body).toBe(200);expect(updated.json().data).toMatchObject({id,guestVisible:false,menuSortOrder:99,standardPrice:{amountMinor:'1234'}});
    const stale=await app.inject({...request,headers:headers(managerId,'native-product-update-stale'),payload:{...request.payload,patch:{status:'sold_out'}}});expect(stale.statusCode).toBe(409);expect(stale.json().error.commitDisposition).toBe('not_committed');
    const next=(await get()).json().data.products[0];expect(next.nativeVersion).not.toBe(original.nativeVersion);
    const changed=await app.inject({...request,headers:headers(managerId,'native-product-price-next'),payload:{expectedVersion:next.nativeVersion,patch:{standardPrice:{amountMinor:1500,currency:'CNY',reason:'第二次改价'}}}});expect(changed.statusCode,changed.body).toBe(200);
    await pool.query("DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key='native-product-update-0001'",[tenantId,storeId]);
    const replay=await app.inject(request);expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({data:{standardPrice:{amountMinor:'1234'}},meta:{replayed:true}});
    expect((await get()).json().data.products[0].standardPrice.amountMinor).toBe('1500');
    const prices=await pool.query('SELECT amount_minor::text AS amount,valid_until FROM mbox.product_prices WHERE product_id=$1 ORDER BY valid_from',[id]);
    expect(prices.rows.map(r=>r.amount)).toEqual(['1234','1500']);expect(prices.rows[0].valid_until).not.toBeNull();
    await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code IN ('catalog.price.manage','inventory.cost.view')",[managerRoleId]);
    try{expect((await app.inject(request)).statusCode).toBe(403);expect((await get()).json().data.canPrice).toBe(false)}finally{await grant(pool,managerRoleId,['catalog.price.manage','inventory.cost.view'])}
    const web=await app.inject({method:'GET',url:'/api/catalog/products?status=all&search=NATIVE-PRICE',headers:headers(managerId,'web-native-compat')});expect(web.statusCode).toBe(200);expect(web.json().data[0].nativeVersion).toBeUndefined();
  });

  it('native menu configuration creates categories and bundles with original versions and durable reauthorization',async()=>{
    const runtime=new Pool({connectionString:process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL,max:4});
    const runner=new ScopedPostgresTransactionRunner(runtime as unknown as PostgresPool);const native=Fastify();
    await native.register(catalogApiPlugin,{prefix:'/api',transactions:runner,commandExecutor:new NormalizedCommandExecutor(runner),resolveContext:()=>({scope:{tenantId,storeId},employeeId:managerId,businessDate:'2026-10-01',capabilities:[]})});
    await native.register(inventoryApiPlugin,{prefix:'/api',transactions:runner,commands:new NormalizedCommandExecutor(runner),query:new InventoryQueryService(runner),resolveContext:()=>({scope:{tenantId,storeId},employeeId:managerId,businessDate:'2026-10-01',capabilities:[]})});
    await native.register(nativeProductPhaseApiPlugin,{prefix:'/api',transactions:runner,commands:new NormalizedCommandExecutor(runner),resolveContext:()=>({scope:{tenantId,storeId},employeeId:managerId,businessDate:'2026-10-01'})});
    const post=(path:string,payload:object,key=`native-product-${randomUUID()}`)=>native.inject({method:'POST',url:'/api/native/catalog/'+path,headers:{'idempotency-key':key},payload});
    const read=async(search='')=>{const r=await native.inject({url:'/api/native/catalog/products?status=all&limit=100&search='+encodeURIComponent(search)});expect(r.statusCode,r.body).toBe(200);return r.json().data};
    try{
      const top=await post('menu-categories',{code:'native_cfg_root',displayName:'原生分类',parentCode:null,guestVisible:true,sortOrder:100});expect(top.statusCode,top.body).toBe(201);
      const child=await post('menu-categories',{code:'native_cfg_child',displayName:'原生单品',parentCode:'native_cfg_root',guestVisible:true,sortOrder:10});expect(child.statusCode,child.body).toBe(201);
      const c=child.json().data;const categoryBody={expectedUpdatedAt:c.updatedAt,patch:{displayName:'原生分类已更新',parentCode:'native_cfg_root',guestVisible:true,sortOrder:20}};const categoryKey=`native-category-${randomUUID()}`;
      expect((await post('menu-categories/native_cfg_child',categoryBody,categoryKey)).statusCode).toBe(200);
      expect((await post('menu-categories/native_cfg_child',{...categoryBody,patch:{...categoryBody.patch,sortOrder:30}})).statusCode).toBe(409);
      const product=await post('products',{code:'NATIVE-CONFIG-SINGLE',name:'配置单品',categoryCode:'native_cfg_child',productKind:'single',inventoryControlMode:'not_managed',fulfillmentStation:'kitchen',status:'inactive',standardPrice:{amountMinor:1600,currency:'CNY',reason:'建立商品售价'}});expect(product.statusCode,product.body).toBe(201);const single=product.json().data;
      const body={code:'NATIVE-CONFIG-BUNDLE',name:'配置套餐',categoryCode:'native_cfg_child',productKind:'bundle',inventoryControlMode:'not_managed',fulfillmentStation:'none',status:'inactive',bundleComponents:[{productId:single.id,quantity:2,sortOrder:10,note:'固定两份'}],bundleChoiceGroups:[{code:'choice_one',name:'选一种',selectionCount:1,sortOrder:10,options:[{productId:single.id,quantity:1,sortOrder:10}]}]};
      const createKey=`native-product-${randomUUID()}`;const bundle=await post('products',body,createKey);expect(bundle.statusCode,bundle.body).toBe(201);const bundleId=bundle.json().data.id;
      const original=(await read('NATIVE-CONFIG-BUNDLE')).products[0];expect((await read()).configurationProtocol).toBe(1);
      const patch={name:'配置套餐修订',categoryCode:'native_cfg_child',productKind:'bundle',fulfillmentStation:'none',inventoryControlMode:'not_managed',allowedChannels:['staff_assisted'],maxOrderQuantity:12,availableFrom:'18:00',availableUntil:'02:00',bundleComponents:[{productId:single.id,quantity:3,sortOrder:10,note:'固定三份'}],bundleChoiceGroups:body.bundleChoiceGroups};
      const updateKey=`native-product-${randomUUID()}`;const update={expectedVersion:original.nativeVersion,patch};const saved=await post('products/'+bundleId,update,updateKey);expect(saved.statusCode,saved.body).toBe(200);expect(saved.json().data.bundleComponents[0].quantity).toBe(3);
      expect((await post('products/'+bundleId,{...update,patch:{name:'过期改名'}})).statusCode).toBe(409);
      await pool.query('DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key=ANY($3::text[])',[tenantId,storeId,[categoryKey,createKey,updateKey]]);
      for(const [path,payload,key] of [['menu-categories/native_cfg_child',categoryBody,categoryKey],['products',body,createKey],['products/'+bundleId,update,updateKey]] as const){const replay=await post(path,payload,key);expect(replay.statusCode,replay.body).toBe(200);expect(replay.json().meta.replayed).toBe(true)}
      expect((await read('NATIVE-CONFIG-BUNDLE')).products).toHaveLength(1);
      const material=await createItem('NATIVE-RECIPE-MATERIAL','配方测试物料',true,'native-recipe-material-key');
      const recipeUrl=`/api/native/inventory/products/${single.id}/recipe`;
      const readRecipe=async()=>{const r=await native.inject({url:recipeUrl});expect(r.statusCode,r.body).toBe(200);return r.json().data};
      const initial=await readRecipe();expect(initial.recipe).toBeNull();expect(initial.items.some((r:any)=>r.id===material.id)).toBe(true);
      const recipeKey=`native-recipe-${randomUUID()}`;const recipeInput={expectedVersion:initial.expectedVersion,yieldQuantity:2,instructionsSnapshot:{notes:'原物料制作说明'},components:[{inventoryItemId:material.id,quantity:'2.125',expectedWasteQuantity:'0.05'}]};
      const recipeRequest={method:'POST' as const,url:recipeUrl,headers:{'idempotency-key':recipeKey},payload:recipeInput};
      const savedRecipe=await native.inject(recipeRequest);expect(savedRecipe.statusCode,savedRecipe.body).toBe(200);expect(savedRecipe.json().data.version).toBe(1);
      const nextRecipe=await readRecipe();expect(nextRecipe.recipe.components[0].quantity).toBe('2.125000');
      expect((await native.inject({...recipeRequest,headers:{'idempotency-key':`native-recipe-${randomUUID()}`}})).statusCode).toBe(409);
      const revised=await native.inject({...recipeRequest,headers:{'idempotency-key':`native-recipe-${randomUUID()}`},payload:{...recipeInput,expectedVersion:nextRecipe.expectedVersion,yieldQuantity:3}});expect(revised.statusCode,revised.body).toBe(200);
      await pool.query('DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key=$3',[tenantId,storeId,recipeKey]);
      const replayRecipe=await native.inject(recipeRequest);expect(replayRecipe.statusCode,replayRecipe.body).toBe(200);expect(replayRecipe.json()).toMatchObject({data:{id:savedRecipe.json().data.id,version:1},meta:{replayed:true}});expect((await readRecipe()).recipe.version).toBe(2);
      const originalOperations=(await read('NATIVE-CONFIG-SINGLE')).products[0];
      const operationPatch={recommendationEnabled:true,recommendationMinGuests:2,recommendationMaxGuests:6,recommendationPriority:80,recommendationSceneTags:['date'],recommendationIntentTags:['relaxed'],recommendationTasteTags:['refreshing'],recommendationDwellTags:['one_set'],recommendationSingleWaveEligible:true,recommendationExpectedPrepMinutes:15,recommendationHoldMinutes:20,recommendationUpgradeProductId:bundleId,kdsPriority:90,fulfillmentSlaSeconds:300,productSnapshot:{description:'原生规则测试',salesSpecificationType:'glass',tasteProfile:{acidity:0,sweetness:null}}};
      const operationKey=`native-product-${randomUUID()}`,operationRequest={expectedVersion:originalOperations.nativeVersion,patch:operationPatch};
      const updated=await post('products/'+originalOperations.id,operationRequest,operationKey);expect(updated.statusCode,updated.body).toBe(200);expect(updated.json().data).toMatchObject(operationPatch);expect((await post('products/'+originalOperations.id,operationRequest)).statusCode).toBe(409);
      const current=(await read('NATIVE-CONFIG-SINGLE')).products[0];const invalid=await post('products/'+originalOperations.id,{expectedVersion:current.nativeVersion,patch:{recommendationMinGuests:8,recommendationMaxGuests:2}});expect(invalid.statusCode).toBe(400);
      await pool.query('DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key=$3',[tenantId,storeId,operationKey]);const operationReplay=await post('products/'+originalOperations.id,operationRequest,operationKey);expect(operationReplay.statusCode,operationReplay.body).toBe(200);expect(operationReplay.json().meta.replayed).toBe(true);expect(operationReplay.json().data).toMatchObject(operationPatch);
      await pool.query("INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category) VALUES($1,$2,'recommendation.phase.configure','阶段配置','operations') ON CONFLICT DO NOTHING",[tenantId,storeId]);await grant(pool,managerRoleId,['recommendation.phase.configure']);
      const phaseUrl='/api/staff/native-product-phases/'+single.id;const readPhase=async()=>{const r=await native.inject(phaseUrl);expect(r.statusCode,r.body).toBe(200);return r.json().data};const initialPhase=await readPhase();
      const phaseKey='native-business-'+randomUUID();const phaseRequest={method:'POST' as const,url:phaseUrl,headers:{'idempotency-key':phaseKey},payload:{expectedVersion:initialPhase.expectedVersion,phaseCodes:['band_live'],reason:'乐队阶段限定供应'}};
      const phaseSaved=await native.inject(phaseRequest);expect(phaseSaved.statusCode,phaseSaved.body).toBe(200);expect(phaseSaved.json().data.phaseCodes).toEqual(['band_live']);
      expect((await native.inject({...phaseRequest,headers:{'idempotency-key':'native-business-'+randomUUID()},payload:{...phaseRequest.payload,phaseCodes:[]}})).statusCode).toBe(409);
      const phaseService=new CustomerExperienceService(runner,new NormalizedCommandExecutor(runner),{updateProfile:async()=>{throw Error('unused')}});const phaseCtx={scope:{tenantId,storeId},employeeId:managerId,businessDate:'2026-10-01'};
      await phaseService.configureProductPerformancePhases(phaseCtx,{productId:single.id,phaseCodes:['acoustic'],reason:'网页调整不插电阶段',idempotencyKey:randomUUID()});await phaseService.configureProductPerformancePhases(phaseCtx,{productId:single.id,phaseCodes:[],reason:'网页再次取消阶段限制',idempotencyKey:randomUUID()});
      expect((await readPhase()).phaseCodes).toEqual([]);expect((await readPhase()).expectedVersion).not.toBe(initialPhase.expectedVersion);
      await pool.query('DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key=$3',[tenantId,storeId,phaseKey]);const phaseReplay=await native.inject(phaseRequest);expect(phaseReplay.statusCode,phaseReplay.body).toBe(200);expect(phaseReplay.json()).toMatchObject({data:{phaseCodes:['band_live']},meta:{replayed:true}});expect((await readPhase()).phaseCodes).toEqual([]);
      await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code='recommendation.phase.configure'",[managerRoleId]);expect((await native.inject(phaseRequest)).statusCode).toBe(403);
      const manual=await post('products',{code:'NATIVE-MANUAL-COST',name:'非库存成本测试',categoryCode:'native_cfg_child',productKind:'single',inventoryControlMode:'not_managed',fulfillmentStation:'none',status:'inactive',costAmountMinor:1234});expect(manual.statusCode,manual.body).toBe(201);const manualRow=(await read('NATIVE-MANUAL-COST')).products[0];const costKey=`native-product-${randomUUID()}`,costRequest={expectedVersion:manualRow.nativeVersion,patch:{costAmountMinor:0,costChangeReason:'核对实际零成本'}};
      const costSaved=await post('products/'+manualRow.id,costRequest,costKey);expect(costSaved.statusCode,costSaved.body).toBe(200);expect(String(costSaved.json().data.costAmountMinor)).toBe('0');
      await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code='inventory.cost.view'",[managerRoleId]);try{expect((await post('products/'+manualRow.id,costRequest,costKey)).statusCode).toBe(403)}finally{await grant(pool,managerRoleId,['inventory.cost.view'])}
      const oldWeb=await native.inject({url:'/api/catalog/menu-categories'});expect(oldWeb.statusCode).toBe(200);expect(oldWeb.json().data.find((r:any)=>r.code==='native_cfg_child').displayName).toBe('原生分类已更新');
      await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code='catalog.product.manage'",[managerRoleId]);
      expect((await post('products',body,createKey)).statusCode).toBe(403);expect((await post('menu-categories/native_cfg_child',categoryBody,categoryKey)).statusCode).toBe(403);
    }finally{await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code='catalog.product.manage'",[managerRoleId]);await grant(pool,managerRoleId,['catalog.product.manage']);await native.close();await runtime.end()}
  });

  it('native count and waste keep the original receipt and reject concurrent stock or self approval',async()=>{
    const item=await createItem('NATIVE-COUNT','原生盘点测试',true,'native-count-item-0001');
    const read=async()=>{const r=await app.inject({method:'GET',url:'/api/native/inventory',headers:headers(managerId,'native-count-read')});expect(r.statusCode).toBe(200);return r.json().data};
    const board=await read();
    const make=(b:any,key:string,quantity:string)=>({method:'POST' as const,url:'/api/native/inventory/stock-count-submissions',headers:headers(managerId,key),payload:{lines:[{inventoryItemId:item.id,countedQuantity:quantity,reason:'实物复核',expectedOnHandQuantity:b.items.find((i:any)=>i.id===item.id).onHandQuantity,observedAt:b.inventoryObservedAt}]}});
    const create=make(board,'native-count-submit-0001','10');const result=await app.inject(create);expect(result.statusCode,result.body).toBe(201);const countId=result.json().data.id;expect(result.json().data.status).toBe('submitted');
    const approve={method:'POST' as const,url:`/api/native/inventory/stock-counts/${countId}/approve`,headers:headers(approverId,'native-count-approve-0001'),payload:{}};
    const self=await app.inject({...approve,headers:headers(managerId,'native-count-self-0001')});expect(self.statusCode).toBe(409);expect(self.json().error.commitDisposition).toBe('not_committed');
    expect((await app.inject(approve)).json().data.status).toBe('approved');
    await pool.query("DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key IN ('native-count-submit-0001','native-count-approve-0001')",[tenantId,storeId]);
    for(const req of [create,approve]){const r=await app.inject(req);expect(r.statusCode).toBe(200);expect(r.json().meta.replayed).toBe(true);expect(r.json().data.id).toBe(countId)}
    const stale=await app.inject(make(board,'native-count-stale-0001','9'));expect(stale.statusCode).toBe(409);expect(stale.json().error.commitDisposition).toBe('not_committed');
    const fresh=await read();const fractional=await app.inject(make(fresh,'native-count-fractional','0.5'));expect(fractional.statusCode).toBe(409);
    const pending=await app.inject(make(fresh,'native-count-submit-0002','9'));expect(pending.statusCode).toBe(201);
    const waste={method:'POST' as const,url:`/api/native/inventory/items/${item.id}/waste`,headers:headers(managerId,'native-waste-submit-0001'),payload:{quantity:'2',reason:'实物损耗',wasteType:'discarded',requestApproval:true}};
    const {first:w,recovered:wr}=await recoverCommittedStaffCommand(key=>{waste.headers=headers(managerId,key);return app.inject(waste)},true);expect(wr.json().data.id).toBe(w.json().data.id);expect(w.statusCode,w.body).toBe(200);expect(w.json().data.status).toBe('pending');const wasteId=w.json().data.id;
    const wa={method:'POST' as const,url:`/api/native/inventory/waste-requests/${wasteId}/approve`,headers:headers(approverId,'native-waste-approve-0001'),payload:{reason:'现场核实'}};
    expect((await app.inject({...wa,headers:headers(managerId,'native-waste-self-0001')})).statusCode).toBe(409);
    expect((await app.inject(wa)).json().data.status).toBe('approved');
    const staleApproval=await app.inject({...approve,url:`/api/native/inventory/stock-counts/${pending.json().data.id}/approve`,headers:headers(approverId,'native-count-approve-stale')});expect(staleApproval.statusCode).toBe(409);expect(staleApproval.json().error.commitDisposition).toBe('not_committed');
    await pool.query("DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key IN ('native-waste-submit-0001','native-waste-approve-0001')",[tenantId,storeId]);
    expect((await app.inject(waste)).json().data.id).toBe(wasteId);expect((await app.inject(wa)).json().meta.replayed).toBe(true);
    const remaining=await pool.query('SELECT on_hand_quantity::text q FROM mbox.inventory_balances WHERE inventory_item_id=$1',[item.id]);expect(Number(remaining.rows[0].q)).toBe(8);
    const page=await app.inject({method:'GET',url:'/api/native/inventory/stock-counts',headers:headers(approverId,'native-count-query')});expect(page.json().data).toMatchObject({nativeCommands:true,currentEmployeeId:approverId});expect(page.json().data.counts.find((c:any)=>c.id===pending.json().data.id).lines[0].stale).toBe(true);
    const wp=await app.inject({method:'GET',url:'/api/native/inventory/waste-requests?page=1',headers:headers(approverId,'native-waste-query')});expect(wp.json().data).toMatchObject({nativeCommands:true,currentEmployeeId:approverId,page:1});
  });

  it('native receipts survive deleted cache without duplicate stock and reauthorize every replay', async () => {
    const item=await createItem('NATIVE-BOX','原生收货测试物料',true,'native-stock-item-0001');
    const code='NATIVE-BOX-CODE';
    expect((await app.inject({method:'POST',url:`/api/inventory/items/${item.id}/barcodes`,headers:headers(managerId,'native-barcode-0001'),payload:{code,codeType:'barcode',packageQuantity:'12'}})).statusCode).toBe(200);
    const scan=await app.inject({method:'GET',url:`/api/native/inventory/scan?code=${code}`,headers:headers(managerId,'native-scan-0001')});
    expect(scan.statusCode).toBe(200);expect(scan.json().data).toMatchObject({inventoryItemId:item.id,packageQuantity:'12.000000',currentEmployeeId:managerId});
    expect((await app.inject({method:'POST',url:'/api/native/inventory/stored-bottles',headers:headers(managerId,'unsupported-native-bottle'),payload:{}})).statusCode).toBe(404);
    const nativeBoard=await app.inject({method:'GET',url:'/api/native/inventory',headers:headers(managerId,'native-board-0001')});
    expect(nativeBoard.json().data).toMatchObject({nativeCommands:true,currentEmployeeId:managerId});
    const webBoard=await app.inject({method:'GET',url:'/api/inventory',headers:headers(managerId,'web-board-0001')});
    expect(webBoard.json().data.nativeCommands).toBeUndefined();
    const create={method:'POST' as const,url:'/api/native/inventory/receipts',headers:headers(managerId,'native-stock-create-0001'),payload:{currency:'CNY',invoiceTotalMinor:'2400',lines:[{scanCode:code,packages:'2',expectedInventoryItemId:item.id,expectedPackageQuantity:'12',totalCostMinor:'2400'}]}};
    const wrongBinding=await app.inject({...create,headers:headers(managerId,'native-stock-wrong-binding'),payload:{...create.payload,lines:[{...create.payload.lines[0],expectedPackageQuantity:'6'}]}});
    expect(wrongBinding.statusCode).toBe(409);expect(wrongBinding.json().error.commitDisposition).toBe('not_committed');
    const first=await app.inject(create);expect(first.statusCode).toBe(201);
    const id=first.json().data.id;
    const receive={method:'POST' as const,url:`/api/native/inventory/receipts/${id}/receive`,headers:headers(managerId,'native-stock-receive-0001'),payload:{}};
    expect((await app.inject(receive)).json().data.status).toBe('received');
    await pool.query("DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key IN ('native-stock-create-0001','native-stock-receive-0001')",[tenantId,storeId]);
    const repeated=await app.inject(create);expect(repeated.statusCode).toBe(200);expect(repeated.json()).toMatchObject({data:{id,status:'draft'},meta:{replayed:true}});
    const receives=await Promise.all([app.inject(receive),app.inject(receive)]);
    for(const r of receives){expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({data:{id,status:'received'},meta:{replayed:true}})}
    const balance=await pool.query('SELECT on_hand_quantity::text amount FROM mbox.inventory_balances WHERE inventory_item_id=$1',[item.id]);
    expect(Number(balance.rows[0].amount)).toBe(24);
    const changed=await app.inject({...create,payload:{...create.payload,invoiceTotalMinor:'4800'}});expect(changed.statusCode).toBe(409);
    await grant(pool,viewerRoleId,['inventory.receive']);
    try {expect((await app.inject({...create,headers:headers(viewerId,'native-stock-create-0001')})).statusCode).toBe(409)}
    finally {await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code='inventory.receive'",[viewerRoleId])}
    await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code='inventory.receive'",[managerRoleId]);
    try {expect((await app.inject(create)).statusCode).toBe(403);expect((await app.inject(receive)).statusCode).toBe(403)}
    finally {await grant(pool,managerRoleId,['inventory.receive'])}
  });

  it("creates an inventory item idempotently with one audit event and one outbox message", async () => {
    const request = {
      method: "POST" as const,
      url: "/api/inventory/items",
      headers: headers(managerId, "inventory-item-create-0001"),
      payload: {
        sku: "GIN-ML",
        name: "金酒原液",
        itemType: "ingredient",
        baseUnit: "ml",
        categoryCode: "spirits",
        lowStockThreshold: "200",
        reasonableWasteQuantity: "10",
        packageVolumeMl: "750",
      },
    };
    const first = await app.inject(request);
    const replay = await app.inject(request);
    expect(first.statusCode).toBe(201);
    expect(replay.statusCode).toBe(200);
    expect(replay.json().meta.replayed).toBe(true);
    spiritItemId = first.json().data.id;

    const evidence = await pool.query<{
      audit_count: string;
      outbox_count: string;
    }>(
      `
      SELECT
        (SELECT count(*)::text FROM mbox.audit_events WHERE tenant_id = $1::uuid AND store_id = $2::uuid
          AND action = 'inventory.item.create' AND object_id = $3) AS audit_count,
        (SELECT count(*)::text FROM mbox.outbox_messages WHERE tenant_id = $1::uuid AND store_id = $2::uuid
          AND aggregate_id = $3::uuid) AS outbox_count
    `,
      [tenantId, storeId, spiritItemId],
    );
    expect(evidence.rows[0]).toEqual({ audit_count: "1", outbox_count: "1" });
    expect(first.json().data.packageVolumeMl).toBe("750.000000");
  });

  it('reports an unknown scan, binds with dedicated authority, and checks authorization again on replay', async () => {
    const code = `SCAN-${randomUUID()}`;
    const item = await createItem(`BAR-${randomUUID()}`, '待绑包装', true, randomUUID());
    const receive = { method:'POST' as const, url:'/api/inventory/receipts', headers:headers(managerId,randomUUID()),
      payload:{currency:'CNY',invoiceTotalMinor:'100',lines:[{scanCode:code,packages:'1',totalCostMinor:'100'}]} };
    const missing = await app.inject(receive);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('INVENTORY_BARCODE_UNBOUND');
    const bind = { method:'POST' as const, url:`/api/inventory/items/${item.id}/barcodes`, headers:headers(viewerId,randomUUID()),
      payload:{code,codeType:'barcode',packageQuantity:'6'} };
    const readItem = async () => (await app.inject({method:'GET',url:'/api/inventory',headers:headers(viewerId,randomUUID())})).json().data.items.find((row:{id:string})=>row.id===item.id);
    expect((await readItem()).hasActiveBarcode).toBe(false);
    expect((await app.inject(bind)).statusCode).toBe(403);
    await grant(pool,viewerRoleId,['inventory.barcode.bind']);
    try {
      expect((await app.inject(bind)).statusCode).toBe(200);
      expect((await readItem()).hasActiveBarcode).toBe(true);
      expect((await app.inject({...receive,headers:headers(managerId,randomUUID())})).statusCode).toBe(201);
      expect((await app.inject({...receive,headers:headers(viewerId,randomUUID())})).statusCode).toBe(403);
    } finally {
      await pool.query("DELETE FROM mbox.role_permission_assignments a USING mbox.staff_permission_definitions p WHERE a.permission_id=p.id AND a.role_id=$1 AND p.code='inventory.barcode.bind'",[viewerRoleId]);
    }
    expect((await app.inject(bind)).statusCode).toBe(403);
  });

  it.each([
    { label: 'blank', threshold: null, expected: null },
    { label: 'omitted', threshold: undefined, expected: null },
    { label: 'zero', threshold: '0', expected: '0.000000' },
    { label: 'positive', threshold: '2.5', expected: '2.500000' },
  ])('creates a raw material with a $label optional safety stock', async ({ threshold, expected }) => {
    const response = await app.inject({
      method: 'POST', url: '/api/inventory/items',
      headers: headers(managerId, `raw-material-${randomUUID()}`),
      payload: {
        sku: `RAW-${randomUUID()}`, name: '新配方原料', itemType: 'ingredient',
        baseUnit: 'g', categoryCode: 'ingredient.other',
        ...(threshold === undefined ? {} : { lowStockThreshold: threshold }),
        packageVolumeMl: null, wholeUnitCount: false, reasonableWasteQuantity: '0',
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().data.lowStockThreshold).toBe(expected);
    const stored = await pool.query(`SELECT item.low_stock_threshold::text AS threshold,
      balance.on_hand_quantity::text AS quantity FROM mbox.inventory_items item
      JOIN mbox.inventory_balances balance ON balance.inventory_item_id=item.id
      WHERE item.id=$1`, [response.json().data.id]);
    expect(stored.rows).toEqual([{ threshold: expected, quantity: '0.000000' }]);
  });

  it.each(['-1', 'abc', '1.1234567'])('rejects invalid safety stock %s without creating a material', async (threshold) => {
    const sku = `INVALID-${randomUUID()}`;
    const response = await app.inject({
      method: 'POST', url: '/api/inventory/items',
      headers: headers(managerId, `invalid-threshold-${randomUUID()}`),
      payload: { sku, name: '无效安全库存原料', itemType: 'ingredient', baseUnit: 'g',
        categoryCode: 'ingredient.other', lowStockThreshold: threshold },
    });
    expect(response.statusCode).toBe(400);
    expect((await pool.query('SELECT id FROM mbox.inventory_items WHERE sku=$1', [sku])).rows).toEqual([]);
  });

  it("updates historical inventory metadata without rewriting SKU or base unit", async () => {
    const update = {
      method: "PATCH" as const,
      url: `/api/inventory/items/${spiritItemId}`,
      headers: headers(managerId, "inventory-item-update-0001"),
      payload: {
        name: "金酒原液（750ml）",
        categoryCode: "spirits.gin",
        lowStockThreshold: "180",
        packageVolumeMl: "750",
      },
    };
    const first = await app.inject(update);
    const replay = await app.inject(update);
    expect(first.statusCode).toBe(200);
    expect(replay.statusCode).toBe(200);
    expect(replay.json().meta.replayed).toBe(true);
    expect(first.json().data).toMatchObject({
      id: spiritItemId,
      sku: "GIN-ML",
      baseUnit: "ml",
      name: "金酒原液（750ml）",
      categoryCode: "spirits.gin",
      lowStockThreshold: "180.000000",
      packageVolumeMl: "750.000000",
    });

    const denied = await app.inject({
      ...update,
      headers: headers(viewerId, "inventory-item-update-denied-0002"),
    });
    expect(denied.statusCode).toBe(403);

    const invalidVolume = await app.inject({
      ...update,
      headers: headers(managerId, "inventory-item-update-invalid-volume-0003"),
      payload: { ...update.payload, packageVolumeMl: "0" },
    });
    expect(invalidVolume.statusCode).toBe(400);

    const persisted = await pool.query<{
      sku: string;
      base_unit: string;
      category_code: string;
      package_volume_ml: string;
    }>(`
      SELECT sku, base_unit, category_code, package_volume_ml::text
      FROM mbox.inventory_items
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
    `, [tenantId, storeId, spiritItemId]);
    expect(persisted.rows[0]).toEqual({
      sku: "GIN-ML",
      base_unit: "ml",
      category_code: "spirits.gin",
      package_volume_ml: "750.000000",
    });
  });

  it("does not silently relabel a historical bottle-count item as liquid inventory", async () => {
    const legacy = await createItem(
      "LEGACY-BOTTLE-COUNT",
      "历史瓶数酒水",
      false,
      "inventory-item-create-legacy-bottle-0001",
      "ingredient",
      "bottle",
      "legacy.inventory",
    );
    const relabel = await app.inject({
      method: "PATCH",
      url: `/api/inventory/items/${legacy.id}`,
      headers: headers(managerId, "inventory-item-relabel-legacy-bottle-0002"),
      payload: {
        name: "历史瓶数酒水",
        categoryCode: "spirits.whisky",
        packageVolumeMl: "700",
      },
    });
    expect(relabel.statusCode).toBe(409);
    expect(relabel.json().error.message).toContain("不能直接改成酒水品类");
  });

  it("binds duplicate scans to the same item but rejects one code bound to another item", async () => {
    const first = await app.inject({
      method: "POST",
      url: `/api/inventory/items/${spiritItemId}/barcodes`,
      headers: headers(managerId, "barcode-bind-first-0001"),
      payload: { code: "690000000001", packageQuantity: "750" },
    });
    const repeatedScan = await app.inject({
      method: "POST",
      url: `/api/inventory/items/${spiritItemId}/barcodes`,
      headers: headers(managerId, "barcode-bind-second-0002"),
      payload: { code: "690000000001", packageQuantity: "750" },
    });
    expect(first.statusCode).toBe(200);
    expect(repeatedScan.statusCode).toBe(200);
    expect(repeatedScan.json().data.replayed).toBe(true);

    const snack = await createItem(
      "SNACK-PIECE",
      "坚果小食",
      true,
      "inventory-item-create-snack-0001",
    );
    snackItemId = snack.id;
    const bottle = await app.inject({
      method: "POST",
      url: "/api/inventory/items",
      headers: headers(managerId, "inventory-item-create-bottle-0001"),
      payload: {
        sku: "GIN-BOTTLE",
        name: "客户瓶存金酒",
        itemType: "bottle",
        baseUnit: "ml",
        categoryCode: "bottled_spirits",
        packageVolumeMl: "750",
      },
    });
    expect(bottle.statusCode).toBe(201);
    bottleItemId = bottle.json().data.id;
    const conflict = await app.inject({
      method: "POST",
      url: `/api/inventory/items/${snackItemId}/barcodes`,
      headers: headers(managerId, "barcode-bind-conflict-0003"),
      payload: { code: "690000000001", packageQuantity: "1" },
    });
    expect(conflict.statusCode).toBe(409);
  });

  it("stores BOM quantities as decimal values and keeps one active recipe", async () => {
    const result = await app.inject({
      method: "PUT",
      url: `/api/inventory/products/${productId}/recipe`,
      headers: headers(managerId, "recipe-replace-0001"),
      payload: {
        yieldQuantity: 1,
        components: [
          {
            inventoryItemId: spiritItemId,
            quantity: "45.5",
            expectedWasteQuantity: "1.25",
          },
        ],
      },
    });
    expect(result.statusCode).toBe(200);
    const row = await pool.query<{
      quantity: string;
      waste: string;
      active_count: string;
    }>(
      `
      SELECT item.quantity::text AS quantity, item.expected_waste_quantity::text AS waste,
        (SELECT count(*)::text FROM mbox.recipes WHERE tenant_id = $1 AND store_id = $2
          AND product_id = $3 AND status = 'active') AS active_count
      FROM mbox.recipe_items AS item JOIN mbox.recipes AS recipe ON recipe.id = item.recipe_id
      WHERE item.tenant_id = $1 AND item.store_id = $2 AND recipe.product_id = $3
    `,
      [tenantId, storeId, productId],
    );
    expect(row.rows[0]).toMatchObject({
      quantity: "45.500000",
      waste: "1.250000",
      active_count: "1",
    });

    const readable = await app.inject({
      method: "GET",
      url: `/api/inventory/products/${productId}/recipe`,
      headers: { "x-employee-id": managerId },
    });
    expect(readable.statusCode).toBe(200);
    expect(readable.json().data).toMatchObject({
      productId,
      version: 1,
      yieldQuantity: 1,
      components: [{
        inventoryItemId: spiritItemId,
        sku: "GIN-ML",
        name: "金酒原液（750ml）",
        baseUnit: "ml",
        quantity: "45.500000",
        expectedWasteQuantity: "1.250000",
      }],
    });

    const denied = await app.inject({
      method: "GET",
      url: `/api/inventory/products/${productId}/recipe`,
      headers: { "x-employee-id": viewerId },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("keeps historical liquid bottle units operational behind the employee millilitre compatibility layer", async () => {
    const legacyLiquidItemId = randomUUID();
    await pool.query(`
      INSERT INTO mbox.inventory_items(
        tenant_id,store_id,id,sku,name,item_type,base_unit,category_code,
        reasonable_waste_quantity,package_volume_ml,status
      ) VALUES($1::uuid,$2::uuid,$3::uuid,'LEGACY-WHISKY-BOTTLE','历史瓶装威士忌',
        'bottle','bottle','spirits.whisky',10,750,'active')
    `, [tenantId, storeId, legacyLiquidItemId]);
    await pool.query(`
      INSERT INTO mbox.inventory_balances(
        tenant_id,store_id,inventory_item_id,on_hand_quantity,reserved_quantity
      ) VALUES($1::uuid,$2::uuid,$3::uuid,5,0)
    `, [tenantId, storeId, legacyLiquidItemId]);
    const legacyProductId = randomUUID();
    const legacyRecipeId = randomUUID();
    await pool.query(`
      INSERT INTO mbox.products(
        tenant_id,store_id,id,code,name,category_code,fulfillment_station,
        product_snapshot,status,inventory_control_mode
      ) VALUES($1::uuid,$2::uuid,$3::uuid,'LEGACY-WHISKY-GLASS','历史瓶单位单杯',
        'cocktail','bar','{}'::jsonb,'active','tracked')
    `, [tenantId, storeId, legacyProductId]);
    await pool.query(`
      INSERT INTO mbox.recipes(
        tenant_id,store_id,id,product_id,version,yield_quantity,instructions_snapshot,status,effective_at
      ) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,1,'{}'::jsonb,'active',clock_timestamp())
    `, [tenantId, storeId, legacyRecipeId, legacyProductId]);
    await pool.query(`
      INSERT INTO mbox.recipe_items(
        tenant_id,store_id,recipe_id,inventory_item_id,quantity,expected_waste_quantity
      ) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,0)
    `, [tenantId, storeId, legacyRecipeId, legacyLiquidItemId]);
    const before = await pool.query<{ recipe_id: string; recipe_count: string; count_count: string; movement_count: string; receipt_count: string }>(`
      SELECT
        (SELECT id::text FROM mbox.recipes WHERE tenant_id=$1 AND store_id=$2 AND product_id=$3 AND status='active') AS recipe_id,
        (SELECT count(*)::text FROM mbox.recipes WHERE tenant_id=$1 AND store_id=$2 AND product_id=$3) AS recipe_count,
        (SELECT count(*)::text FROM mbox.inventory_stock_counts WHERE tenant_id=$1 AND store_id=$2) AS count_count,
        (SELECT count(*)::text FROM mbox.inventory_movements WHERE tenant_id=$1 AND store_id=$2 AND inventory_item_id=$4) AS movement_count,
        (SELECT count(*)::text FROM mbox.purchase_receipts WHERE tenant_id=$1 AND store_id=$2) AS receipt_count
    `, [tenantId, storeId, legacyProductId, legacyLiquidItemId]);

    const recipe = await app.inject({
      method: 'PUT',
      url: `/api/inventory/products/${legacyProductId}/recipe`,
      headers: headers(managerId, 'legacy-liquid-recipe-compatible-0001'),
      payload: { yieldQuantity: 1, components: [{ inventoryItemId: legacyLiquidItemId, quantity: '0.064286' }] },
    });
    const count = await app.inject({
      method: 'POST',
      url: '/api/inventory/stock-counts',
      headers: headers(managerId, 'legacy-liquid-count-compatible-0002'),
      payload: { lines: [{ inventoryItemId: legacyLiquidItemId, countedQuantity: '4.5' }] },
    });
    const waste = await app.inject({
      method: 'POST',
      url: `/api/inventory/items/${legacyLiquidItemId}/waste`,
      headers: headers(managerId, 'legacy-liquid-waste-compatible-0003'),
      payload: { quantity: '0.1', wasteType: 'other', reason: '验证毫升兼容换算后的底层数量' },
    });
    const receipt = await app.inject({
      method: 'POST',
      url: '/api/inventory/receipts',
      headers: headers(managerId, 'legacy-liquid-receipt-compatible-0004'),
      payload: {
        lines: [{ inventoryItemId: legacyLiquidItemId, quantity: '1', totalCostMinor: '100' }],
        invoiceTotalMinor: '100',
      },
    });
    const barcode = await app.inject({
      method: 'POST',
      url: `/api/inventory/items/${legacyLiquidItemId}/barcodes`,
      headers: headers(managerId, 'legacy-liquid-barcode-compatible-0005'),
      payload: { code: 'LEGACY-WHISKY-BOTTLE-CODE', packageQuantity: '1' },
    });
    const compatibleEdit = await app.inject({
      method: 'PATCH',
      url: `/api/inventory/items/${legacyLiquidItemId}`,
      headers: headers(managerId, 'legacy-liquid-edit-compatible-0006'),
      payload: {
        name: '历史瓶装威士忌（容量已核对）',
        categoryCode: 'spirits.whisky',
        packageVolumeMl: '750',
      },
    });
    const edit = await app.inject({
      method: 'PATCH',
      url: `/api/inventory/items/${legacyLiquidItemId}`,
      headers: headers(managerId, 'legacy-liquid-edit-category-escape-denied-0007'),
      payload: {
        name: '历史瓶装威士忌',
        categoryCode: 'food.snack',
        packageVolumeMl: '750',
      },
    });
    expect(recipe.statusCode).toBe(200);
    expect(count.statusCode).toBe(201);
    expect(waste.statusCode).toBe(200);
    expect(receipt.statusCode).toBe(201);
    expect(barcode.statusCode).toBe(200);
    expect(compatibleEdit.statusCode).toBe(200);
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error.message).toContain('规避单位换算');
    const legacyOrderId = randomUUID();
    const legacyOrderItemId = randomUUID();
    await pool.query(`
      INSERT INTO mbox.orders(
        id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
        subtotal_amount_minor,total_amount_minor
      ) VALUES($1,$2,$3,$4,'legacy-liquid-compatible-order','cashier','submitted','unpaid',6800,6800)
    `, [legacyOrderId, tenantId, storeId, tableOneSessionId]);
    await pool.query(`
      INSERT INTO mbox.order_items(
        id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,total_amount_minor,
        fulfillment_station,product_snapshot,cost_snapshot,status
      ) VALUES($1,$2,$3,$4,$5,1,6800,6800,'bar','{}'::jsonb,'{}'::jsonb,'submitted')
    `, [legacyOrderItemId, tenantId, storeId, legacyOrderId, legacyProductId]);
    const runner = new ScopedPostgresTransactionRunner(pool as unknown as PostgresPool);
    const consumption = await runner.run({ tenantId, storeId }, (transaction) => (
      new InventoryRepository(transaction).consumeForOrderItems([{
        id: legacyOrderItemId,
        orderId: legacyOrderId,
        productId: legacyProductId,
        quantity: 1,
        unitPriceMinor: 6800,
        discountAmountMinor: 0,
        totalAmountMinor: 6800,
        currency: 'CNY',
        fulfillmentStation: 'bar',
        productSnapshot: {},
        costSnapshot: {},
        status: 'submitted',
        note: null,
      }])
    ));
    expect(consumption).toHaveLength(1);
    const after = await pool.query<{ recipe_id: string; recipe_count: string; count_count: string; movement_count: string; receipt_count: string }>(`
      SELECT
        (SELECT id::text FROM mbox.recipes WHERE tenant_id=$1 AND store_id=$2 AND product_id=$3 AND status='active') AS recipe_id,
        (SELECT count(*)::text FROM mbox.recipes WHERE tenant_id=$1 AND store_id=$2 AND product_id=$3) AS recipe_count,
        (SELECT count(*)::text FROM mbox.inventory_stock_counts WHERE tenant_id=$1 AND store_id=$2) AS count_count,
        (SELECT count(*)::text FROM mbox.inventory_movements WHERE tenant_id=$1 AND store_id=$2 AND inventory_item_id=$4) AS movement_count,
        (SELECT count(*)::text FROM mbox.purchase_receipts WHERE tenant_id=$1 AND store_id=$2) AS receipt_count
    `, [tenantId, storeId, legacyProductId, legacyLiquidItemId]);
    expect(Number(after.rows[0].recipe_count)).toBe(Number(before.rows[0].recipe_count) + 1);
    expect(Number(after.rows[0].count_count)).toBe(Number(before.rows[0].count_count) + 1);
    expect(Number(after.rows[0].movement_count)).toBe(Number(before.rows[0].movement_count) + 2);
    expect(Number(after.rows[0].receipt_count)).toBe(Number(before.rows[0].receipt_count) + 1);
  });

  it("allows an explicitly not-managed food product without a recipe or fake stock", async () => {
    const foodProductId = randomUUID();
    await pool.query(
      `
      INSERT INTO mbox.products (
        tenant_id, store_id, id, code, name, category_code, fulfillment_station,
        product_snapshot, status, cost_amount_minor, inventory_control_mode
      ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'FRUIT-PLATE', '鲜果盘', 'food', 'kitchen',
        '{}'::jsonb, 'active', 1800, 'not_managed')
      `,
      [tenantId, storeId, foodProductId],
    );
    const movementsBefore = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM mbox.inventory_movements
       WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND reference_type='order_item'`,
      [tenantId, storeId],
    );
    const runner = new ScopedPostgresTransactionRunner(pool as unknown as PostgresPool);
    const result = await runner.run({ tenantId, storeId }, (transaction) => (
      new InventoryRepository(transaction).consumeForOrderItems([{
        id: randomUUID(),
        orderId: randomUUID(),
        productId: foodProductId,
        quantity: 1,
        unitPriceMinor: 5800,
        discountAmountMinor: 0,
        totalAmountMinor: 5800,
        currency: 'CNY',
        fulfillmentStation: 'kitchen',
        productSnapshot: {},
        costSnapshot: {},
        status: 'submitted',
        note: null,
      }])
    ));
    expect(result).toEqual([]);
    const movements = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM mbox.inventory_movements
       WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND reference_type='order_item'`,
      [tenantId, storeId],
    );
    expect(movements.rows[0]?.count).toBe(movementsBefore.rows[0]?.count);
  });

  it("turns a mobile scan package count and total cost into ml stock without requiring a manual batch or unit cost", async () => {
    const mobileItem = await createItem(
      "MOBILE-SCAN-ML",
      "手机扫码测试酒水",
      false,
      "inventory-mobile-item-0001",
      'bottle',
      'ml',
      'spirits.whisky',
    );
    const bind = await app.inject({
      method: 'POST',
      url: `/api/inventory/items/${mobileItem.id}/barcodes`,
      headers: headers(managerId, 'inventory-mobile-bind-0001'),
      payload: { code: 'MBOX-QR-CASE-0001', codeType: 'qr', packageQuantity: '750' },
    });
    expect(bind.statusCode).toBe(200);
    const rejectedOverride = await app.inject({
      method: 'POST',
      url: '/api/inventory/receipts',
      headers: headers(managerId, 'inventory-mobile-receipt-override-0001'),
      payload: {
        invoiceTotalMinor: '18000',
        lines: [{
          scanCode: 'MBOX-QR-CASE-0001',
          batchCode: 'MOBILE-BATCH-OVERRIDE',
          packages: '3',
          quantity: '999',
          unitCostMinor: '1',
          totalCostMinor: '18000',
        }],
      },
    });
    expect(rejectedOverride.statusCode).toBe(400);
    const created = await app.inject({
      method: 'POST',
      url: '/api/inventory/receipts',
      headers: headers(managerId, 'inventory-mobile-receipt-0001'),
      payload: {
        supplierSnapshot: { name: '手机扫码供应商' },
        invoiceTotalMinor: '18000',
        lines: [{
          scanCode: 'MBOX-QR-CASE-0001',
          packages: '3',
          totalCostMinor: '18000',
          metadata: { entryMethod: 'staff_mobile_camera' },
        }],
      },
    });
    expect(created.statusCode).toBe(201);
    const receiptId = created.json().data.id as string;
    const draft = await pool.query<{ quantity: string; unit_cost: string; on_hand: string; entry_method: string }>(
      `SELECT line.quantity::text AS quantity, line.unit_cost_minor::text AS unit_cost,
        balance.on_hand_quantity::text AS on_hand,
        line.metadata->>'entryMethod' AS entry_method
       FROM mbox.purchase_receipt_lines AS line
       JOIN mbox.inventory_balances AS balance
         ON balance.tenant_id=line.tenant_id AND balance.store_id=line.store_id
        AND balance.inventory_item_id=line.inventory_item_id
       WHERE line.tenant_id=$1::uuid AND line.store_id=$2::uuid AND line.receipt_id=$3::uuid`,
      [tenantId, storeId, receiptId],
    );
    expect(draft.rows[0]).toEqual({ quantity: '2250.000000', unit_cost: '8.000000', on_hand: '0.000000', entry_method: 'staff_mobile_camera' });
    const dashboard = await app.inject({
      method: 'GET',
      url: '/api/inventory',
      headers: { 'x-employee-id': managerId },
    });
    expect(dashboard.statusCode).toBe(200);
    const recoverableDraft = (dashboard.json().data.receipts as Array<Record<string, unknown>>)
      .find((receipt) => receipt.id === receiptId);
    expect(recoverableDraft).toEqual(expect.objectContaining({
      status: 'draft',
      lineCount: 1,
      invoiceTotalMinor: '18000',
      lines: [expect.objectContaining({
        inventoryItemId: mobileItem.id,
        itemName: '手机扫码测试酒水',
        batchCode: 'AUTO-20260811-01',
        quantity: '2250.000000',
        baseUnit: 'ml',
        packageCount: '3',
        packageVolumeMl: '750.000000',
        unitCostMinor: '8.000000',
        perPackageCostMinor: '6000.000000',
        totalCostMinor: '18000',
      })],
    }));
    const received = await app.inject({
      method: 'POST',
      url: `/api/inventory/receipts/${receiptId}/receive`,
      headers: headers(managerId, 'inventory-mobile-receive-0001'),
    });
    expect(received.statusCode).toBe(200);
    const balance = await pool.query<{ on_hand: string }>(
      `SELECT on_hand_quantity::text AS on_hand FROM mbox.inventory_balances
       WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND inventory_item_id=$3::uuid`,
      [tenantId, storeId, mobileItem.id],
    );
    expect(balance.rows[0]?.on_hand).toBe('2250.000000');

    const selectedItemReceipt = await app.inject({
      method: 'POST',
      url: '/api/inventory/receipts',
      headers: headers(managerId, 'inventory-mobile-selected-item-0003'),
      payload: {
        lines: [{
          inventoryItemId: mobileItem.id,
          packages: '2',
          totalCostMinor: '12000',
          metadata: { entryMethod: 'staff_mobile_selection' },
        }],
      },
    });
    expect(selectedItemReceipt.statusCode).toBe(201);
    const selectedLine = await pool.query<{
      batch_code: string;
      quantity: string;
      unit_cost: string;
    }>(`
      SELECT batch_code,quantity::text,unit_cost_minor::text AS unit_cost
      FROM mbox.purchase_receipt_lines
      WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND receipt_id=$3::uuid
    `, [tenantId, storeId, selectedItemReceipt.json().data.id as string]);
    expect(selectedLine.rows[0]).toEqual({
      batch_code: 'AUTO-20260811-01',
      quantity: '1500.000000',
      unit_cost: '8.000000',
    });
  });

  it("receives a purchase batch once, keeps decimal cost, and redacts supplier data without cost permission", async () => {
    const rejectsManualUnitCost = await app.inject({
      method: "POST",
      url: "/api/inventory/receipts",
      headers: headers(managerId, "receipt-create-reject-manual-unit-cost-0001"),
      payload: {
        lines: [{
          inventoryItemId: spiritItemId,
          batchCode: "REJECT-MANUAL-UNIT-COST",
          quantity: "1",
          unitCostMinor: "99",
          totalCostMinor: "99",
        }],
      },
    });
    expect(rejectsManualUnitCost.statusCode).toBe(400);
    expect(rejectsManualUnitCost.json().error.message).toContain("不再录入单位成本");

    const created = await app.inject({
      method: "POST",
      url: "/api/inventory/receipts",
      headers: headers(managerId, "receipt-create-0001"),
      payload: {
        supplierRef: "SUP-SECRET",
        supplierSnapshot: { name: "敏感供应商", phone: "13800000000" },
        invoiceTotalMinor: "123",
        lines: [
          {
            inventoryItemId: spiritItemId,
            batchCode: "BATCH-A",
            quantity: "10",
            totalCostMinor: "123",
          },
        ],
      },
    });
    expect(created.statusCode).toBe(201);
    const receiptId = created.json().data.id as string;
    const receiveRequest = {
      method: "POST" as const,
      url: `/api/inventory/receipts/${receiptId}/receive`,
      headers: headers(managerId, "receipt-receive-0001"),
    };
    expect((await app.inject(receiveRequest)).statusCode).toBe(200);
    expect((await app.inject(receiveRequest)).json().meta.replayed).toBe(true);

    const managerView = await app.inject({
      method: "GET",
      url: "/api/inventory",
      headers: { "x-employee-id": managerId },
    });
    const viewerView = await app.inject({
      method: "GET",
      url: "/api/inventory",
      headers: { "x-employee-id": viewerId },
    });
    const managerReceipt = (managerView.json().data.receipts as Array<Record<string, unknown>>)
      .find((receipt) => receipt.id === receiptId);
    const viewerReceipt = (viewerView.json().data.receipts as Array<Record<string, unknown>>)
      .find((receipt) => receipt.id === receiptId);
    expect(managerView.statusCode).toBe(200);
    expect(managerReceipt?.supplier).toMatchObject({ name: "敏感供应商" });
    expect(managerReceipt?.invoiceTotalMinor).toBe("123");
    expect(managerReceipt?.lines).toEqual([
      expect.objectContaining({
        inventoryItemId: spiritItemId,
        quantity: "10.000000",
        totalCostMinor: "123",
        unitCostMinor: "12.300000",
      }),
    ]);
    const managerItem = managerView
      .json()
      .data.items.find((item: { id: string }) => item.id === spiritItemId);
    expect(managerItem.weightedUnitCostMinor).toBe("12.300000");
    expect(managerItem.latestPurchaseUnitCostMinor).toBe("12.300000");
    expect(managerItem.latestReceivedAt).toEqual(expect.any(String));
    expect(viewerView.statusCode).toBe(200);
    expect(viewerReceipt).not.toHaveProperty("supplier");
    expect(viewerReceipt).not.toHaveProperty(
      "supplierRef",
    );
    expect(
      viewerView
        .json()
        .data.items.find((item: { id: string }) => item.id === spiritItemId),
    ).not.toHaveProperty("weightedUnitCostMinor");
    const receiptLine = await pool.query<{ id: string }>(
      `
      SELECT id FROM mbox.purchase_receipt_lines
      WHERE tenant_id = $1 AND store_id = $2 AND receipt_id = $3
    `,
      [tenantId, storeId, receiptId],
    );
    await expect(
      pool.query(
        `UPDATE mbox.purchase_receipt_lines SET quantity = 999 WHERE id = $1`,
        [receiptLine.rows[0]!.id],
      ),
    ).rejects.toMatchObject({ code: "55000" });
  });

  it("uses moving weighted cost for later receipts and automatically refreshes tracked recipe cost", async () => {
    const bundleProductId = randomUUID();
    await pool.query(
      `INSERT INTO mbox.products(
        id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_kind,
        product_snapshot,status,cost_amount_minor,inventory_control_mode,cost_source
      ) VALUES($1,$2,$3,'COST-ROLLUP-BUNDLE','成本联动组合','combo','none','bundle',
        '{}'::jsonb,'inactive',0,'tracked','manual')`,
      [bundleProductId, tenantId, storeId],
    );
    await pool.query(
      `INSERT INTO mbox.product_bundle_components(
        tenant_id,store_id,bundle_product_id,component_product_id,quantity,sort_order
      ) VALUES($1,$2,$3,$4,2,10)`,
      [tenantId, storeId, bundleProductId, productId],
    );
    const created = await app.inject({
      method: "POST",
      url: "/api/inventory/receipts",
      headers: headers(managerId, "receipt-create-weighted-average-0001"),
      payload: {
        invoiceTotalMinor: "900",
        lines: [{
          inventoryItemId: spiritItemId,
          batchCode: "BATCH-B",
          quantity: "30",
          totalCostMinor: "900",
        }],
      },
    });
    expect(created.statusCode).toBe(201);
    const receiptId = created.json().data.id as string;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/inventory/receipts/${receiptId}/receive`,
          headers: headers(managerId, "receipt-receive-weighted-average-0002"),
        })
      ).statusCode,
    ).toBe(200);

    const evidence = await pool.query<{
      on_hand: string;
      weighted_cost: string;
      status: string;
      product_cost: string;
      product_cost_source: string;
      bundle_cost: string;
      bundle_cost_source: string;
      versions: string;
      basis: string;
    }>(`
      SELECT balance.on_hand_quantity::text AS on_hand,
        balance.weighted_unit_cost_minor::text AS weighted_cost,
        balance.cost_status AS status,
        product.cost_amount_minor::text AS product_cost,
        product.cost_source AS product_cost_source,
        (SELECT bundle.cost_amount_minor::text FROM mbox.products bundle
          WHERE bundle.tenant_id=$1::uuid AND bundle.store_id=$2::uuid AND bundle.id=$5::uuid) AS bundle_cost,
        (SELECT bundle.cost_source FROM mbox.products bundle
          WHERE bundle.tenant_id=$1::uuid AND bundle.store_id=$2::uuid AND bundle.id=$5::uuid) AS bundle_cost_source,
        (SELECT count(*)::text FROM mbox.recipe_cost_versions version
          WHERE version.tenant_id=$1::uuid AND version.store_id=$2::uuid AND version.product_id=$3::uuid) AS versions,
        (SELECT component.cost_basis FROM mbox.recipe_cost_components component
          JOIN mbox.recipe_cost_versions version
            ON version.tenant_id=component.tenant_id AND version.store_id=component.store_id
           AND version.id=component.recipe_cost_version_id
          WHERE version.tenant_id=$1::uuid AND version.store_id=$2::uuid AND version.product_id=$3::uuid
          ORDER BY version.calculated_at DESC,version.id DESC LIMIT 1) AS basis
      FROM mbox.inventory_balances balance
      JOIN mbox.products product
        ON product.tenant_id=balance.tenant_id AND product.store_id=balance.store_id AND product.id=$3::uuid
      WHERE balance.tenant_id=$1::uuid AND balance.store_id=$2::uuid AND balance.inventory_item_id=$4::uuid
    `, [tenantId, storeId, productId, spiritItemId, bundleProductId]);
    expect(evidence.rows[0]).toEqual({
      on_hand: "40.000000",
      weighted_cost: "25.575000",
      status: "complete",
      product_cost: "1196",
      product_cost_source: "recipe",
      bundle_cost: "2392",
      bundle_cost_source: "bundle",
      versions: "2",
      basis: "moving_weighted_average",
    });
  });

  it("allows only an auditable permissioned correction when a current inventory cost must be reviewed", async () => {
    const denied = await app.inject({
      method: "POST",
      url: `/api/inventory/items/${spiritItemId}/cost-corrections`,
      headers: headers(viewerId, "inventory-cost-correction-denied-0001"),
      payload: { weightedUnitCostMinor: "26.125", reason: "复核进货单" },
    });
    expect(denied.statusCode).toBe(403);

    // A correction changes a financial valuation and must display the old and
    // new basis. Granting only the write capability cannot leak that cost
    // data; the store administrator has to configure both permissions.
    await grant(pool, viewerRoleId, ["inventory.cost.correct"]);
    const cannotReviewCost = await app.inject({
      method: "POST",
      url: `/api/inventory/items/${spiritItemId}/cost-corrections`,
      headers: headers(viewerId, "inventory-cost-correction-no-view-0002"),
      payload: { weightedUnitCostMinor: "26.125", reason: "复核进货单" },
    });
    expect(cannotReviewCost.statusCode).toBe(403);

    const corrected = await app.inject({
      method: "POST",
      url: `/api/inventory/items/${spiritItemId}/cost-corrections`,
      headers: headers(managerId, "inventory-cost-correction-apply-0002"),
      payload: { weightedUnitCostMinor: "26.125", reason: "盘点后核对到原始进货单" },
    });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json().data).toMatchObject({
      inventoryItemId: spiritItemId,
      previousWeightedUnitCostMinor: "25.575000",
      weightedUnitCostMinor: "26.125000",
      differenceWeightedUnitCostMinor: "0.550000",
    });
    const correctionId = corrected.json().data.id as string;

    const evidence = await pool.query<{
      weighted_cost: string;
      status: string;
      basis: string;
      correction_count: string;
      audit_count: string;
      outbox_count: string;
      product_cost: string;
      recipe_basis: string;
      bundle_cost: string;
      bundle_source: string;
    }>(`
      SELECT balance.weighted_unit_cost_minor::text AS weighted_cost,
        balance.cost_status AS status,
        balance.cost_basis AS basis,
        (SELECT count(*)::text FROM mbox.inventory_cost_corrections correction
          WHERE correction.tenant_id=$1::uuid AND correction.store_id=$2::uuid
            AND correction.inventory_item_id=$3::uuid) AS correction_count,
        (SELECT count(*)::text FROM mbox.audit_events audit
          WHERE audit.tenant_id=$1::uuid AND audit.store_id=$2::uuid
            AND audit.action='inventory.cost.correct' AND audit.object_id=$5::text) AS audit_count,
        (SELECT count(*)::text FROM mbox.outbox_messages outbox
          WHERE outbox.tenant_id=$1::uuid AND outbox.store_id=$2::uuid
            AND outbox.aggregate_id=$5::uuid) AS outbox_count,
        (SELECT product.cost_amount_minor::text FROM mbox.products product
          WHERE product.tenant_id=$1::uuid AND product.store_id=$2::uuid AND product.id=$4::uuid) AS product_cost,
        (SELECT component.cost_basis FROM mbox.recipe_cost_components component
          JOIN mbox.recipe_cost_versions version
            ON version.tenant_id=component.tenant_id AND version.store_id=component.store_id
           AND version.id=component.recipe_cost_version_id
          WHERE version.tenant_id=$1::uuid AND version.store_id=$2::uuid AND version.product_id=$4::uuid
          ORDER BY version.calculated_at DESC,version.id DESC LIMIT 1) AS recipe_basis,
        (SELECT bundle.cost_amount_minor::text FROM mbox.products bundle
          WHERE bundle.tenant_id=$1::uuid AND bundle.store_id=$2::uuid AND bundle.code='COST-ROLLUP-BUNDLE') AS bundle_cost,
        (SELECT bundle.cost_source FROM mbox.products bundle
          WHERE bundle.tenant_id=$1::uuid AND bundle.store_id=$2::uuid AND bundle.code='COST-ROLLUP-BUNDLE') AS bundle_source
      FROM mbox.inventory_balances balance
      WHERE balance.tenant_id=$1::uuid AND balance.store_id=$2::uuid AND balance.inventory_item_id=$3::uuid
    `, [tenantId, storeId, spiritItemId, productId, correctionId]);
    expect(evidence.rows[0]).toEqual({
      weighted_cost: "26.125000",
      status: "complete",
      basis: "manual_correction",
      correction_count: "1",
      audit_count: "1",
      outbox_count: "1",
      product_cost: "1221",
      recipe_basis: "manual_correction",
      bundle_cost: "2442",
      bundle_source: "bundle",
    });
  });

  it("previews the selected receipt cost, rolls back a blocked publication, then atomically applies the new cost and publishes", async () => {
    const launchItem = await createItem(
      "LAUNCH-SPIRIT-ML",
      "发布测试酒液",
      false,
      "inventory-launch-item-0001",
      "ingredient",
      "ml",
      "spirits",
    );
    const bound = await app.inject({
      method: "POST",
      url: `/api/inventory/items/${launchItem.id}/barcodes`,
      headers: headers(managerId, "inventory-launch-bind-0001"),
      payload: { code: "6970000000123", packageQuantity: "750" },
    });
    expect(bound.statusCode).toBe(200);

    const launchProductId = randomUUID();
    await pool.query(
      `INSERT INTO mbox.products(
        id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_kind,
        product_snapshot,status,cost_amount_minor,inventory_control_mode,guest_visible,allowed_channels
      ) VALUES($1,$2,$3,'LAUNCH-GLASS','发布测试单杯','spirits','bar','single',
        '{"salesSpecificationType":"glass"}'::jsonb,'inactive',100,'tracked',true,ARRAY['guest_qr']::text[])
      `,
      [launchProductId, tenantId, storeId],
    );
    await pool.query(
      `INSERT INTO mbox.product_prices(
        tenant_id,store_id,product_id,price_type,currency,amount_minor,valid_from
      ) VALUES($1,$2,$3,'standard','CNY',6800,clock_timestamp())`,
      [tenantId, storeId, launchProductId],
    );
    const recipe = await app.inject({
      method: "PUT",
      url: `/api/inventory/products/${launchProductId}/recipe`,
      headers: headers(managerId, "inventory-launch-recipe-0001"),
      payload: {
        yieldQuantity: 1,
        components: [{ inventoryItemId: launchItem.id, quantity: "50", expectedWasteQuantity: "0" }],
      },
    });
    expect(recipe.statusCode).toBe(200);
    const created = await app.inject({
      method: "POST",
      url: "/api/inventory/receipts",
      headers: headers(managerId, "inventory-launch-receipt-0001"),
      payload: {
        invoiceTotalMinor: "30000",
        lines: [{ scanCode: "6970000000123", batchCode: "LAUNCH-BATCH", packages: "2", totalCostMinor: "30000" }],
      },
    });
    expect(created.statusCode).toBe(201);
    const receiptId = created.json().data.id as string;

    const preview = await app.inject({
      method: "POST",
      url: `/api/inventory/receipts/${receiptId}/receive-and-publish-preview`,
      headers: headers(managerId, "inventory-launch-preview-0001"),
      payload: { productId: launchProductId },
    });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().data).toMatchObject({
      productId: launchProductId,
      salesSpecificationType: "glass",
      costAmountMinor: 1000,
      standardPriceMinor: 6800,
      grossProfitMinor: 5800,
      marginBasisPoints: 8529,
      sellableServings: 30,
      guestVisible: true,
      allowedChannels: ["guest_qr"],
      components: [{
        inventoryItemId: launchItem.id,
        incomingQuantity: "1500.000000",
        totalAvailableAfterReceipt: "1500.000000",
        perServingDeduction: "50.0000000000000000",
        sourceUnitCostMinor: "20.000000",
      }],
    });
    const before = await pool.query<{ status: string; on_hand: string; cost: string }>(
      `SELECT receipt.status,balance.on_hand_quantity::text AS on_hand,product.cost_amount_minor::text AS cost
       FROM mbox.purchase_receipts receipt
       JOIN mbox.purchase_receipt_lines line ON line.receipt_id=receipt.id
       JOIN mbox.inventory_balances balance ON balance.inventory_item_id=line.inventory_item_id
        AND balance.tenant_id=line.tenant_id AND balance.store_id=line.store_id
       JOIN mbox.products product ON product.id=$4
       WHERE receipt.tenant_id=$1 AND receipt.store_id=$2 AND receipt.id=$3`,
      [tenantId, storeId, receiptId, launchProductId],
    );
    expect(before.rows[0]).toEqual({ status: "draft", on_hand: "0.000000", cost: null });

    const blocked = await app.inject({
      method: "POST",
      url: `/api/inventory/receipts/${receiptId}/receive-and-publish`,
      headers: headers(managerId, "inventory-launch-publish-blocked-0001"),
      payload: { productId: launchProductId },
    });
    expect(blocked.statusCode).toBe(409);
    const rolledBack = await pool.query<{ status: string; on_hand: string; cost: string; cost_versions: string }>(
      `SELECT receipt.status,balance.on_hand_quantity::text AS on_hand,product.cost_amount_minor::text AS cost,
        (SELECT count(*)::text FROM mbox.recipe_cost_versions version WHERE version.product_id=$4) AS cost_versions
       FROM mbox.purchase_receipts receipt
       JOIN mbox.purchase_receipt_lines line ON line.receipt_id=receipt.id
       JOIN mbox.inventory_balances balance ON balance.inventory_item_id=line.inventory_item_id
        AND balance.tenant_id=line.tenant_id AND balance.store_id=line.store_id
       JOIN mbox.products product ON product.id=$4
       WHERE receipt.tenant_id=$1 AND receipt.store_id=$2 AND receipt.id=$3`,
      [tenantId, storeId, receiptId, launchProductId],
    );
    expect(rolledBack.rows[0]).toEqual({ status: "draft", on_hand: "0.000000", cost: null, cost_versions: "0" });

    await pool.query(
      `UPDATE mbox.products SET allowed_channels=ARRAY['guest_qr','staff_assisted']::text[] WHERE id=$1`,
      [launchProductId],
    );
    const published = await app.inject({
      method: "POST",
      url: `/api/inventory/receipts/${receiptId}/receive-and-publish`,
      headers: headers(managerId, "inventory-launch-publish-0002"),
      payload: { productId: launchProductId },
    });
    expect(published.statusCode).toBe(200);
    expect(published.json().data).toMatchObject({
      productId: launchProductId,
      productStatus: "active",
      salesSpecificationType: "glass",
      costAmountMinor: 1000,
      standardPriceMinor: 6800,
      grossProfitMinor: 5800,
    });
    const authoritative = await pool.query<{ status: string; on_hand: string; cost: string; version_id: string | null }>(
      `SELECT receipt.status,balance.on_hand_quantity::text AS on_hand,product.cost_amount_minor::text AS cost,
        product.recipe_cost_version_id::text AS version_id
       FROM mbox.purchase_receipts receipt
       JOIN mbox.purchase_receipt_lines line ON line.receipt_id=receipt.id
       JOIN mbox.inventory_balances balance ON balance.inventory_item_id=line.inventory_item_id
        AND balance.tenant_id=line.tenant_id AND balance.store_id=line.store_id
       JOIN mbox.products product ON product.id=$4
       WHERE receipt.tenant_id=$1 AND receipt.store_id=$2 AND receipt.id=$3`,
      [tenantId, storeId, receiptId, launchProductId],
    );
    expect(authoritative.rows[0]).toMatchObject({ status: "received", on_hand: "1500.000000", cost: "1000" });
    expect(authoritative.rows[0]?.version_id).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('migration 226 retains pre-upgrade expired receipts and captures old-app completions during cutover', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Recreate the exact pre-226 boundary only inside this isolated test transaction.
      await client.query('DROP TRIGGER retain_inventory_waste_receipt ON mbox.idempotency_records');
      await client.query('DROP FUNCTION mbox.retain_inventory_waste_receipt()');
      await client.query('DROP TABLE mbox.inventory_waste_receipts');
      const result = {id:randomUUID(),status:'pending'};
      await client.query(`INSERT INTO mbox.idempotency_records(tenant_id,store_id,operation_scope,idempotency_key,
        request_sha256,status,response_status,response_snapshot,created_at,expires_at)
        VALUES($1,$2,'inventory.waste.submit','pre-upgrade-waste-receipt',$3,'completed',200,$4::jsonb,
        clock_timestamp()-interval '3 days',clock_timestamp()-interval '2 days')`,
      [tenantId,storeId,'a'.repeat(64),JSON.stringify({result})]);
      const migration = (await loadNormalizedMigrations()).find(entry => entry.version === '226')!;
      await client.query(unwrapNormalizedMigrationTransaction(migration.sql));
      const retained = await client.query(`SELECT request_sha256,result FROM mbox.inventory_waste_receipts
        WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key='pre-upgrade-waste-receipt'`,[tenantId,storeId]);
      expect(retained.rows).toEqual([{request_sha256:'a'.repeat(64),result}]);
      await client.query(`INSERT INTO mbox.idempotency_records(tenant_id,store_id,operation_scope,idempotency_key,
        request_sha256,status,response_status,response_snapshot,expires_at)
        VALUES($1,$2,'inventory.waste.submit','old-app-during-cutover',$3,'completed',200,$4::jsonb,
        clock_timestamp()+interval '1 day')`,[tenantId,storeId,'b'.repeat(64),JSON.stringify({result})]);
      await client.query(`DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2
        AND idempotency_key IN ('pre-upgrade-waste-receipt','old-app-during-cutover')`,[tenantId,storeId]);
      const surviving = await client.query(`SELECT count(*)::int AS n FROM mbox.inventory_waste_receipts
        WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key IN ('pre-upgrade-waste-receipt','old-app-during-cutover')`,[tenantId,storeId]);
      expect(surviving.rows[0].n).toBe(2);
    } finally {await client.query('ROLLBACK');client.release();}
  });

  it.each(['expired', 'deleted'] as const)('recovers direct and approved waste after the command cache is %s without repeating stock or events', async cacheState => {
    const itemId = randomUUID();
    await pool.query(`INSERT INTO mbox.inventory_items(tenant_id,store_id,id,sku,name,item_type,base_unit,category_code,reasonable_waste_quantity,status)
      VALUES($1,$2,$3,$4,'永久回执测试','other','piece','uncategorized',10,'active')`, [tenantId,storeId,itemId,`DURABLE-${cacheState}`]);
    await pool.query(`INSERT INTO mbox.inventory_balances(tenant_id,store_id,inventory_item_id,on_hand_quantity,reserved_quantity)
      VALUES($1,$2,$3,10,0)`,[tenantId,storeId,itemId]);
    const key = `durable-waste-${cacheState}`;
    const direct = { method: 'POST' as const, url: `/api/inventory/items/${itemId}/waste`,
      headers: headers(managerId,key), payload: {quantity:'2',wasteType:'discarded',reason:'损坏核实'} };
    const first = await app.inject(direct);
    expect(first.statusCode,first.body).toBe(200);
    const clearCache = async () => {
      if (cacheState === 'deleted') await pool.query(`DELETE FROM mbox.idempotency_records WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key LIKE $3`,[tenantId,storeId,`${key}%`]);
      else await pool.query(`UPDATE mbox.idempotency_records SET created_at=clock_timestamp()-interval '3 days',expires_at=clock_timestamp()-interval '2 days'
        WHERE tenant_id=$1 AND store_id=$2 AND idempotency_key LIKE $3`,[tenantId,storeId,`${key}%`]);
    };
    await clearCache();
    const replays = await Promise.all([app.inject(direct),app.inject(direct)]);
    for (const replay of replays) { expect(replay.statusCode,replay.body).toBe(200);expect(replay.json().data).toEqual(first.json().data);expect(replay.json().meta.replayed).toBe(true); }
    await clearCache();
    const changed = await app.inject({...direct,payload:{...direct.payload,quantity:'3'}});
    expect(changed.statusCode,changed.body).toBe(409);
    expect((await app.inject({...direct,headers:headers(viewerId,key)})).statusCode).toBe(403);
    await pool.query('UPDATE mbox.inventory_items SET reasonable_waste_quantity=0 WHERE id=$1',[itemId]);
    const submit = {...direct,headers:headers(managerId,`${key}-approval`),payload:{...direct.payload,requestApproval:true}};
    const submitted = await app.inject(submit);
    expect(submitted.statusCode,submitted.body).toBe(200);
    const decision = {method:'POST' as const,url:`/api/inventory/waste-requests/${submitted.json().data.id}/approve`,headers:headers(approverId,`${key}-decision`),payload:{reason:'实物核实通过'}};
    const accepted = await app.inject(decision);
    expect(accepted.statusCode,accepted.body).toBe(200);
    await clearCache();
    const repeatedSubmit = await app.inject(submit), repeatedDecision = await app.inject(decision);
    expect(repeatedSubmit.json().data).toEqual(submitted.json().data);
    expect(repeatedDecision.json().data).toEqual(accepted.json().data);
    expect(repeatedSubmit.json().meta.replayed).toBe(true);
    expect(repeatedDecision.json().meta.replayed).toBe(true);
    const state = await pool.query(`SELECT
      (SELECT on_hand_quantity::text FROM mbox.inventory_balances WHERE inventory_item_id=$1) AS quantity,
      (SELECT count(*)::int FROM mbox.inventory_movements WHERE inventory_item_id=$1 AND movement_type='waste') AS movements,
      (SELECT count(*)::int FROM mbox.inventory_waste_requests WHERE inventory_item_id=$1) AS requests,
      (SELECT count(*)::int FROM mbox.inventory_waste_receipts WHERE tenant_id=$2 AND store_id=$3 AND idempotency_key LIKE $4) AS receipts`,[itemId,tenantId,storeId,`${key}%`]);
    expect(state.rows[0]).toEqual({quantity:'6.000000',movements:2,requests:1,receipts:3});
  });

  it('routes zero-allowance waste to independent approval, replays lost replies once and leaves rejected or insufficient requests undeducted',async()=>{
    const itemId=randomUUID();
    await pool.query(`INSERT INTO mbox.inventory_items(tenant_id,store_id,id,sku,name,item_type,base_unit,category_code,reasonable_waste_quantity,status)
      VALUES($1,$2,$3,'REVIEW-WASTE','损耗复核测试物料','other','piece','uncategorized',0,'active')`,[tenantId,storeId,itemId]);
    await pool.query(`INSERT INTO mbox.inventory_balances(tenant_id,store_id,inventory_item_id,on_hand_quantity,reserved_quantity) VALUES($1,$2,$3,10,0)`,[tenantId,storeId,itemId]);
    const submit=async(key:string,quantity='2')=>app.inject({method:'POST',url:`/api/inventory/items/${itemId}/waste`,headers:headers(managerId,key),payload:{quantity,wasteType:'discarded',reason:'杯具破损登记',requestApproval:true}});
    const first=await submit('waste-review-submit-01'),replay=await submit('waste-review-submit-01');
    expect(first.statusCode,first.body).toBe(200);expect(first.json().data.status).toBe('pending');expect(replay.json().data.id).toBe(first.json().data.id);expect(replay.json().meta.replayed).toBe(true);
    const id=first.json().data.id;
    const before=await pool.query('SELECT on_hand_quantity::text AS n FROM mbox.inventory_balances WHERE inventory_item_id=$1',[itemId]);expect(before.rows[0].n).toBe('10.000000');
    const decide=(requestId:string,employeeId:string,decision='approve',key=randomUUID())=>app.inject({method:'POST',url:`/api/inventory/waste-requests/${requestId}/${decision}`,headers:headers(employeeId,key),payload:{reason:'已核对实物'}});
    expect((await decide(id,managerId)).statusCode).toBe(409);
    expect((await decide(id,viewerId)).statusCode).toBe(403);
    const accepted=await decide(id,approverId,'approve','waste-review-decision-01');expect(accepted.statusCode,accepted.body).toBe(200);
    expect((await decide(id,approverId,'approve','waste-review-decision-01')).json().meta.replayed).toBe(true);
    expect((await decide(id,approverId)).statusCode).toBe(409);
    const rejected=(await submit('waste-review-reject-02')).json().data.id;expect((await decide(rejected,approverId,'reject')).statusCode).toBe(200);
    const insufficient=(await submit('waste-review-insufficient-03','99')).json().data.id;
    const failed=await decide(insufficient,approverId);expect(failed.statusCode).toBe(409);expect(failed.json().error.code).toBe('INVENTORY_INSUFFICIENT');
    const state=await pool.query(`SELECT (SELECT on_hand_quantity::text FROM mbox.inventory_balances WHERE inventory_item_id=$1) AS n,
      (SELECT count(*)::int FROM mbox.inventory_movements WHERE inventory_item_id=$1 AND movement_type='waste') AS movements,
      (SELECT status FROM mbox.inventory_waste_requests WHERE id=$2) AS pending`,[itemId,insufficient]);
    expect(state.rows[0]).toEqual({n:'8.000000',movements:1,pending:'pending'});
    const list=await app.inject({method:'GET',url:'/api/inventory/waste-requests',headers:headers(approverId,'waste-review-list-01')});expect(list.statusCode,list.body).toBe(200);expect(list.json().data.items.some((r:{id:string;canReview:boolean})=>r.id===insufficient&&r.canReview)).toBe(true);
    expect((await app.inject({method:'GET',url:'/api/inventory/waste-requests',headers:headers(viewerId,'waste-review-denied-list')})).statusCode).toBe(403);
  });

  it("serializes competing deductions so stock cannot be overdrawn or rolled back by a stale click", async () => {
    await pool.query("UPDATE mbox.inventory_items SET reasonable_waste_quantity=30 WHERE tenant_id=$1 AND store_id=$2 AND id=$3",[tenantId,storeId,spiritItemId]);
    const requests = [
      "waste-concurrent-one-0001",
      "waste-concurrent-two-0002",
    ].map((key) =>
      app.inject({
        method: "POST",
        url: `/api/inventory/items/${spiritItemId}/waste`,
        headers: headers(managerId, key),
        payload: {
          quantity: "25",
          wasteType: "mixing_failure",
          reason: "并发扣减验证",
        },
      }),
    );
    const responses = await Promise.all(requests);
    expect(responses.map((item) => item.statusCode).toSorted()).toEqual([
      200, 409,
    ]);
    expect(responses.find((item) => item.statusCode === 200)?.json().data).toMatchObject({
      remainingQuantity: "15.000000",
      baseUnit: "ml",
      wasteType: "mixing_failure",
      unitCostMinor: "26.125000",
      wasteCostMinor: "653",
    });
    const balance = await pool.query<{ on_hand: string; waste_count: string }>(
      `
      SELECT balance.on_hand_quantity::text AS on_hand,
        (SELECT count(*)::text FROM mbox.inventory_movements AS movement
          WHERE movement.tenant_id = $1 AND movement.store_id = $2
            AND movement.inventory_item_id = $3 AND movement.movement_type = 'waste') AS waste_count
      FROM mbox.inventory_balances AS balance
      WHERE balance.tenant_id = $1 AND balance.store_id = $2 AND balance.inventory_item_id = $3
    `,
      [tenantId, storeId, spiritItemId],
    );
    expect(balance.rows[0]).toEqual({ on_hand: "15.000000", waste_count: "1" });
    const movement = await pool.query<{ id: string; unit_cost_minor: string; waste_type: string }>(
      `
      SELECT id, unit_cost_minor::text, metadata->>'wasteType' AS waste_type
      FROM mbox.inventory_movements
      WHERE tenant_id = $1 AND store_id = $2 AND inventory_item_id = $3
      ORDER BY occurred_at DESC LIMIT 1
    `,
      [tenantId, storeId, spiritItemId],
    );
    expect(movement.rows[0]).toMatchObject({ unit_cost_minor: "26.125000", waste_type: "mixing_failure" });
    await expect(
      pool.query(
        `UPDATE mbox.inventory_movements SET reason = '篡改' WHERE id = $1`,
        [movement.rows[0]!.id],
      ),
    ).rejects.toMatchObject({ code: "55000" });
  });

  it("rejects an old count after movements even when on-hand returns to its snapshot", async () => {
    const created = await app.inject({ method: "POST", url: "/api/inventory/stock-counts",
      headers: headers(managerId, "stale-stock-count-create"),
      payload: { lines: [{ inventoryItemId: spiritItemId, countedQuantity: "2" }] } });
    expect(created.statusCode).toBe(201);
    const countId = created.json().data.id as string;
    const submitted = await app.inject({ method: "POST", url: `/api/inventory/stock-counts/${countId}/submit`,
      headers: headers(managerId, "stale-stock-count-submit") });
    expect(submitted.statusCode).toBe(200);
    // Two offsetting movements must not make an old physical count current.
    await pool.query(`INSERT INTO mbox.inventory_movements
      (tenant_id,store_id,inventory_item_id,movement_type,quantity_delta,reference_type)
      VALUES ($1,$2,$3,'return',1,'test'),($1,$2,$3,'waste',-1,'test')`, [tenantId,storeId,spiritItemId]);
    const before = await pool.query(`SELECT on_hand_quantity::text AS quantity FROM mbox.inventory_balances WHERE inventory_item_id=$1`, [spiritItemId]);
    const rejected = await app.inject({ method: "POST", url: `/api/inventory/stock-counts/${countId}/approve`,
      headers: headers(approverId, "stale-stock-count-approve") });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.body).toContain("盘点后库存已变动");
    const after = await pool.query(`SELECT on_hand_quantity::text AS quantity FROM mbox.inventory_balances WHERE inventory_item_id=$1`, [spiritItemId]);
    expect(after.rows).toEqual(before.rows);
    expect((await pool.query(`SELECT status FROM mbox.inventory_stock_counts WHERE id=$1`, [countId])).rows[0].status).toBe("submitted");
    expect((await pool.query(`SELECT count(*)::int AS n FROM mbox.inventory_movements WHERE reference_id=$1`, [countId])).rows[0].n).toBe(0);
    const review = await app.inject({ method: 'GET', url: '/api/inventory/stock-counts', headers: headers(approverId, 'read-stale-count') });
    expect(review.statusCode).toBe(200);
    expect(review.json().data.counts.find((count: {id:string})=>count.id===countId).lines[0].stale).toBe(true);
  });

  it("requires independent stock-count approval and enforces integer snack counts in PostgreSQL", async () => {
    await receiveStock(snackItemId, "3", "snack-receipt");
    const invalid = await app.inject({
      method: "POST",
      url: "/api/inventory/stock-counts",
      headers: headers(managerId, "stock-count-invalid-0001"),
      payload: {
        lines: [{ inventoryItemId: snackItemId, countedQuantity: "1.5" }],
      },
    });
    expect(invalid.statusCode).toBe(409);

    const created = await app.inject({
      method: "POST",
      url: "/api/inventory/stock-counts",
      headers: headers(managerId, "stock-count-create-0002"),
      payload: {
        lines: [{ inventoryItemId: spiritItemId, countedQuantity: "2" }],
      },
    });
    const countId = created.json().data.id as string;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/inventory/stock-counts/${countId}/submit`,
          headers: headers(managerId, "stock-count-submit-0003"),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/inventory/stock-counts/${countId}/approve`,
          headers: headers(managerId, "stock-count-self-approve-0004"),
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/inventory/stock-counts/${countId}/approve`,
          headers: headers(approverId, "stock-count-approve-0005"),
        })
      ).statusCode,
    ).toBe(200);
    const balance = await pool.query<{ quantity: string }>(
      `
      SELECT on_hand_quantity::text AS quantity FROM mbox.inventory_balances
      WHERE tenant_id = $1 AND store_id = $2 AND inventory_item_id = $3
    `,
      [tenantId, storeId, spiritItemId],
    );
    expect(balance.rows[0]?.quantity).toBe("2.000000");

    const rejectable = await app.inject({
      method: "POST",
      url: "/api/inventory/stock-counts",
      headers: headers(managerId, "stock-count-reject-create-0006"),
      payload: {
        lines: [{ inventoryItemId: snackItemId, countedQuantity: "2" }],
      },
    });
    const rejectableId = rejectable.json().data.id as string;
    await app.inject({
      method: "POST",
      url: `/api/inventory/stock-counts/${rejectableId}/submit`,
      headers: headers(managerId, "stock-count-reject-submit-0007"),
    });
    const rejected = await app.inject({
      method: "POST",
      url: `/api/inventory/stock-counts/${rejectableId}/reject`,
      headers: headers(approverId, "stock-count-reject-0008"),
      payload: { reason: "盘点依据不足，需要重新清点" },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().data.status).toBe("rejected");
  });

  it("checks current table responsibility before bottle storage and denies unauthorized inventory writes", async () => {
    const deniedReceipt = await app.inject({
      method: "POST",
      url: "/api/inventory/receipts",
      headers: headers(viewerId, "viewer-receipt-denied-0001"),
      payload: {
        lines: [
          {
            inventoryItemId: spiritItemId,
            batchCode: "DENIED",
            quantity: "1",
            totalCostMinor: "1",
          },
        ],
      },
    });
    expect(deniedReceipt.statusCode).toBe(403);

    const stored = await app.inject({
      method: "POST",
      url: "/api/inventory/stored-bottles",
      headers: headers(managerId, "bottle-store-allowed-0001"),
      payload: {
        inventoryItemId: bottleItemId,
        tableSessionId: tableOneSessionId,
        quantity: "500",
        holderDisplayName: "王女士",
      },
    });
    expect(stored.statusCode).toBe(201);
    const bottleId = stored.json().data.id as string;
    for (const employee of [managerId, viewerId]) {
      const request = { method: "GET" as const, headers: { "x-employee-id": employee } };
      const full = await app.inject({ ...request, url: "/api/inventory" });
      const overview = await app.inject({ ...request, url: "/api/inventory?view=overview" });
      expect(full.statusCode).toBe(200);
      expect(overview.statusCode).toBe(200);
      const dashboard = full.json().data;
      expect(dashboard.storedBottles.some((bottle: {id: string}) => bottle.id === bottleId)).toBe(employee === managerId);
      expect(overview.json().data).toEqual({ ...dashboard, storedBottles: [], storedBottleCount: dashboard.storedBottles.length });
    }
    const used = await app.inject({
      method: "POST",
      url: `/api/inventory/stored-bottles/${bottleId}/use`,
      headers: headers(managerId, "bottle-use-0002"),
      payload: { quantity: "100" },
    });
    expect(used.statusCode).toBe(200);
    expect(used.json().data.remainingQuantity).toBe("400.000000");
    const deniedTransfer = await app.inject({
      method: "POST",
      url: `/api/inventory/stored-bottles/${bottleId}/transfer`,
      headers: headers(managerId, "bottle-transfer-denied-0003"),
      payload: { toTableSessionId: tableTwoSessionId, reason: "客人更换桌位" },
    });
    expect(deniedTransfer.statusCode).toBe(403);
    await pool.query(
      `
      INSERT INTO mbox.table_assignments(tenant_id, store_id, table_id, employee_id, role_id, reason)
      VALUES ($1, $2, $3, $4, $5, '瓶存转桌责任测试')
    `,
      [tenantId, storeId, tableTwoId, managerId, managerRoleId],
    );
    const transferred = await app.inject({
      method: "POST",
      url: `/api/inventory/stored-bottles/${bottleId}/transfer`,
      headers: headers(managerId, "bottle-transfer-allowed-0004"),
      payload: { toTableSessionId: tableTwoSessionId, reason: "客人更换桌位" },
    });
    expect(transferred.statusCode).toBe(200);
    expect(transferred.json().data.tableSessionId).toBe(tableTwoSessionId);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/inventory/stored-bottles/${bottleId}/void`,
          headers: headers(managerId, "bottle-void-0005"),
          payload: { reason: "客户确认放弃瓶存" },
        })
      ).statusCode,
    ).toBe(200);
    const unassigned = await app.inject({
      method: "POST",
      url: "/api/inventory/stored-bottles",
      headers: headers(approverId, "bottle-store-unassigned-0002"),
      payload: {
        inventoryItemId: bottleItemId,
        tableSessionId: tableTwoSessionId,
        quantity: "500",
      },
    });
    expect(unassigned.statusCode).toBe(403);
  });

  it("marks legacy tracked costs incomplete before they can be copied into new margin data", async () => {
    const legacyItem = await createItem(
      "MIGRATION-LEGACY-ML",
      "待核对历史威士忌",
      false,
      "inventory-migration-legacy-item-0001",
      "ingredient",
      "ml",
      "spirits.whisky",
    );
    const legacyProductId = randomUUID();
    const legacyBundleId = randomUUID();
    const legacyRecipeId = randomUUID();
    const historicalOrderId = randomUUID();
    const historicalOrderItemId = randomUUID();
    await pool.query(
      `UPDATE mbox.inventory_balances
       SET on_hand_quantity=700,weighted_unit_cost_minor=NULL,
         latest_purchase_unit_cost_minor=NULL,cost_status='needs_review',cost_basis='none'
       WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND inventory_item_id=$3::uuid`,
      [tenantId, storeId, legacyItem.id],
    );
    await pool.query(
      `INSERT INTO mbox.products(
        id,tenant_id,store_id,code,name,category_code,fulfillment_station,product_kind,
        status,cost_amount_minor,inventory_control_mode,cost_source
      ) VALUES($1,$2,$3,'MIGRATION-LEGACY-GLASS','历史单杯','spirits','bar','single',
        'active',4200,'tracked','manual'),
        ($4,$2,$3,'MIGRATION-LEGACY-BUNDLE','历史组合','combo','none','bundle',
        'active',8400,'tracked','bundle')`,
      [legacyProductId, tenantId, storeId, legacyBundleId],
    );
    await pool.query(
      `INSERT INTO mbox.recipes(
        id,tenant_id,store_id,product_id,version,yield_quantity,status,effective_at
      ) VALUES($1,$2,$3,$4,1,1,'active',clock_timestamp())`,
      [legacyRecipeId, tenantId, storeId, legacyProductId],
    );
    await pool.query(
      `INSERT INTO mbox.recipe_items(
        tenant_id,store_id,recipe_id,inventory_item_id,quantity,expected_waste_quantity
      ) VALUES($1,$2,$3,$4,45,0)`,
      [tenantId, storeId, legacyRecipeId, legacyItem.id],
    );
    await pool.query(
      `INSERT INTO mbox.product_bundle_components(
        tenant_id,store_id,bundle_product_id,component_product_id,quantity,sort_order
      ) VALUES($1,$2,$3,$4,2,1)`,
      [tenantId, storeId, legacyBundleId, legacyProductId],
    );
    await pool.query(
      `INSERT INTO mbox.orders(
        id,tenant_id,store_id,table_session_id,public_id,channel,status,payment_status,
        subtotal_amount_minor,total_amount_minor
      ) VALUES($1,$2,$3,$4,'migration-historical-order','cashier','submitted','unpaid',6800,6800)`,
      [historicalOrderId, tenantId, storeId, tableOneSessionId],
    );
    await pool.query(
      `INSERT INTO mbox.order_items(
        id,tenant_id,store_id,order_id,product_id,quantity,unit_price_minor,total_amount_minor,
        fulfillment_station,product_snapshot,cost_snapshot,status
      ) VALUES($1,$2,$3,$4,$5,1,6800,6800,'bar','{}'::jsonb,
        '{"source":"legacy","unitCostMinor":4200}'::jsonb,'submitted')`,
      [historicalOrderItemId, tenantId, storeId, historicalOrderId, legacyProductId],
    );

    const migration = (await loadNormalizedMigrations()).find((entry) => entry.version === "154");
    expect(migration).toBeDefined();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(unwrapNormalizedMigrationTransaction(migration!.sql));
      const evidence = await client.query<{
      product_cost: string | null;
      product_source: string;
      bundle_cost: string | null;
      bundle_source: string;
      historical_cost: string | null;
    }>(`
      SELECT
        (SELECT cost_amount_minor::text FROM mbox.products
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid) AS product_cost,
        (SELECT cost_source FROM mbox.products
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid) AS product_source,
        (SELECT cost_amount_minor::text FROM mbox.products
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$4::uuid) AS bundle_cost,
        (SELECT cost_source FROM mbox.products
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$4::uuid) AS bundle_source,
        (SELECT cost_snapshot->>'unitCostMinor' FROM mbox.order_items
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$5::uuid) AS historical_cost
    `, [tenantId, storeId, legacyProductId, legacyBundleId, historicalOrderItemId]);
    expect(evidence.rows[0]).toEqual({
      product_cost: null,
      product_source: "incomplete",
      bundle_cost: null,
      bundle_source: "incomplete",
      historical_cost: "4200",
    });
    } finally {
      // Historical migration assertions must not downgrade shared test metadata.
      await client.query("ROLLBACK");
      client.release();
    }
  });

  async function createItem(
    sku: string,
    name: string,
    wholeUnitCount: boolean,
    key: string,
    itemType = 'food',
    baseUnit = 'piece',
    categoryCode = 'snack',
  ) {
    const result = await app.inject({
      method: "POST",
      url: "/api/inventory/items",
      headers: headers(managerId, key),
      payload: {
        sku,
        name,
        itemType,
        baseUnit,
        categoryCode,
        wholeUnitCount,
        reasonableWasteQuantity: "1",
        ...(baseUnit === "ml" ? { packageVolumeMl: "750" } : {}),
      },
    });
    expect(result.statusCode).toBe(201);
    return result.json().data as { id: string };
  }

  it('lists bounded reviewable counts, scopes counter visibility, and preserves independent decisions', async () => {
    const denied = await app.inject({ method: 'GET', url: '/api/inventory/stock-counts', headers: headers(viewerId,'list-no-count-permission') });
    expect(denied.statusCode).toBe(403);
    for (const query of ['page=-1','pageSize=51','status=draft']) {
      expect((await app.inject({ method:'GET',url:`/api/inventory/stock-counts?${query}`,headers:headers(managerId,'list-invalid') })).statusCode).toBe(400);
    }
    await grant(pool,viewerRoleId,['inventory.count']);
    const createCount = async (employeeId:string, countedQuantity:string) => {
      const created = await app.inject({method:'POST',url:'/api/inventory/stock-counts',headers:headers(employeeId,`list-create-${randomUUID()}`),
        payload:{lines:[{inventoryItemId:snackItemId,countedQuantity,reason:'现场复盘'}]}});
      expect(created.statusCode).toBe(201);
      const countId=created.json().data.id as string;
      expect((await app.inject({method:'POST',url:`/api/inventory/stock-counts/${countId}/submit`,headers:headers(employeeId,`list-submit-${countId}`)})).statusCode).toBe(200);
      return countId;
    };
    const first=await createCount(managerId,'1'), second=await createCount(managerId,'2'), own=await createCount(viewerId,'3');
    const page0=await app.inject({method:'GET',url:'/api/inventory/stock-counts?pageSize=2',headers:headers(approverId,'list-approver-0')});
    expect(page0.statusCode).toBe(200);
    expect(page0.json().data).toMatchObject({canApprove:true,hasMore:true,page:0});
    expect(page0.json().data.counts.map((count:{id:string})=>count.id)).toEqual([own,second]);
    const record=page0.json().data.counts[0];
    expect(record).toMatchObject({createdByEmployeeId:viewerId,createdByName:'Viewer',canReview:true,status:'submitted',
      lines:[{inventoryItemId:snackItemId,itemName:expect.any(String),countedQuantity:'3.000000',reason:'现场复盘',stale:false}]});
    expect(record.lines[0]).not.toHaveProperty('unitCostMinor');
    const page1=await app.inject({method:'GET',url:'/api/inventory/stock-counts?page=1&pageSize=2',headers:headers(approverId,'list-approver-1')});
    expect(page1.json().data.counts[0].id).toBe(first);
    const mine=await app.inject({method:'GET',url:`/api/inventory/stock-counts?employeeId=${managerId}&storeId=${randomUUID()}`,headers:headers(viewerId,'list-own')});
    expect(mine.json().data).toMatchObject({canApprove:false,hasMore:false,counts:[{id:own,canReview:false}]});
    expect(mine.json().data.counts).toHaveLength(1);
    const self=await app.inject({method:'GET',url:'/api/inventory/stock-counts',headers:headers(managerId,'list-self')});
    expect(self.json().data.counts.find((count:{id:string})=>count.id===first).canReview).toBe(false);
    const before=(await pool.query('SELECT on_hand_quantity::text AS quantity FROM mbox.inventory_balances WHERE inventory_item_id=$1',[snackItemId])).rows;
    const rejected=await app.inject({method:'POST',url:`/api/inventory/stock-counts/${second}/reject`,headers:headers(approverId,'list-reject'),payload:{reason:'重新核对实物'}});
    expect(rejected.statusCode).toBe(200);
    const processed=await app.inject({method:'GET',url:'/api/inventory/stock-counts?status=processed',headers:headers(managerId,'list-processed')});
    expect(processed.json().data.counts.find((count:{id:string})=>count.id===second)).toMatchObject({status:'rejected',decidedByName:'Approver',decisionReason:'重新核对实物',canReview:false});
    expect((await pool.query('SELECT on_hand_quantity::text AS quantity FROM mbox.inventory_balances WHERE inventory_item_id=$1',[snackItemId])).rows).toEqual(before);
  });

  async function receiveStock(
    itemId: string,
    quantity: string,
    keyPrefix: string,
  ) {
    const created = await app.inject({
      method: "POST",
      url: "/api/inventory/receipts",
      headers: headers(managerId, `${keyPrefix}-create-0001`),
      payload: {
        lines: [
          {
            inventoryItemId: itemId,
            batchCode: keyPrefix,
            quantity,
            totalCostMinor: "1",
          },
        ],
      },
    });
    return app.inject({
      method: "POST",
      url: `/api/inventory/receipts/${created.json().data.id}/receive`,
      headers: headers(managerId, `${keyPrefix}-receive-0002`),
    });
  }
});

function headers(employeeId: string, idempotencyKey: string) {
  return { "x-employee-id": employeeId, "idempotency-key": idempotencyKey };
}

async function seed(pool: Pool) {
  await pool.query(
    `INSERT INTO mbox.tenants(id, code, name) VALUES ($1, $2, 'Inventory Test')`,
    [tenantId, `inv-${tenantId.slice(0, 8)}`],
  );
  await pool.query(
    `INSERT INTO mbox.stores(id, tenant_id, code, name) VALUES ($1, $2, 'store', 'Inventory Store')`,
    [storeId, tenantId],
  );
  await pool.query(
    `INSERT INTO mbox.areas(id, tenant_id, store_id, code, name, area_type) VALUES ($1, $2, $3, 'A', 'A区', 'indoor')`,
    [areaId, tenantId, storeId],
  );
  await pool.query(
    `
    INSERT INTO mbox.tables(id, tenant_id, store_id, area_id, code, display_name, capacity)
    VALUES ($1, $3, $4, $5, 'L01', 'L01', 6), ($2, $3, $4, $5, 'L02', 'L02', 6)
  `,
    [tableOneId, tableTwoId, tenantId, storeId, areaId],
  );
  await pool.query(
    `
    INSERT INTO mbox.employees(id, tenant_id, store_id, employee_code, display_name)
    VALUES ($1, $4, $5, 'manager', 'Manager'), ($2, $4, $5, 'viewer', 'Viewer'), ($3, $4, $5, 'approver', 'Approver')
  `,
    [managerId, viewerId, approverId, tenantId, storeId],
  );
  await pool.query(
    `
    INSERT INTO mbox.roles(id, tenant_id, store_id, code, name)
    VALUES ($1, $4, $5, 'INV_MANAGER', 'Inventory Manager'),
      ($2, $4, $5, 'INV_VIEWER', 'Inventory Viewer'),
      ($3, $4, $5, 'INV_APPROVER', 'Inventory Approver')
  `,
    [managerRoleId, viewerRoleId, approverRoleId, tenantId, storeId],
  );
  await pool.query(
    `
    INSERT INTO mbox.employee_roles(tenant_id, store_id, employee_id, role_id)
    VALUES ($1, $2, $3, $6), ($1, $2, $4, $7), ($1, $2, $5, $8)
  `,
    [
      tenantId,
      storeId,
      managerId,
      viewerId,
      approverId,
      managerRoleId,
      viewerRoleId,
      approverRoleId,
    ],
  );

  const permissions = [
    "inventory.view",
    "inventory.cost.view",
    "inventory.cost.correct",
    "inventory.manage",
    "inventory.receive",
    "inventory.count",
    "inventory.count.approve",
    "inventory.waste",
    "bottle.view",
    "bottle.manage",
    "bottle.manage.all",
    "catalog.product.manage",
    "catalog.price.manage",
  ];
  for (const code of permissions) {
    await pool.query(
      `
      INSERT INTO mbox.staff_permission_definitions(tenant_id, store_id, code, name, category)
      VALUES ($1, $2, $3, $3, 'inventory')
      ON CONFLICT (tenant_id, store_id, code) DO UPDATE SET status='active'
    `,
      [tenantId, storeId, code],
    );
  }
  await grant(
    pool,
    managerRoleId,
    permissions.filter((permission) => permission !== "bottle.manage.all"),
  );
  await grant(pool, viewerRoleId, ["inventory.view", "bottle.view"]);
  await grant(pool, approverRoleId, [
    "inventory.view",
    "inventory.count.approve",
    "bottle.manage",
  ]);

  await pool.query(
    `
    INSERT INTO mbox.table_sessions(id, tenant_id, store_id, table_id, public_id, business_date, guest_count, capacity_at_open)
    VALUES ($1, $3, $4, $5, 'table-session-one', '2026-08-11', 2, 6),
      ($2, $3, $4, $6, 'table-session-two', '2026-08-11', 2, 6)
  `,
    [
      tableOneSessionId,
      tableTwoSessionId,
      tenantId,
      storeId,
      tableOneId,
      tableTwoId,
    ],
  );
  await pool.query(
    `
    INSERT INTO mbox.table_assignments(tenant_id, store_id, table_id, employee_id, role_id, reason)
    VALUES ($1, $2, $3, $4, $5, '库存瓶存责任测试')
  `,
    [tenantId, storeId, tableOneId, managerId, managerRoleId],
  );
  await pool.query(
    `
    INSERT INTO mbox.products(id, tenant_id, store_id, code, name, category_code, fulfillment_station)
    VALUES ($1, $2, $3, 'COCKTAIL-TEST', '测试鸡尾酒', 'cocktail', 'bar')
  `,
    [productId, tenantId, storeId],
  );
}

async function grant(
  pool: Pool,
  roleId: string,
  permissions: readonly string[],
) {
  await pool.query(
    `
    INSERT INTO mbox.role_permission_assignments(tenant_id, store_id, role_id, permission_id)
    SELECT $1, $2, $3, id FROM mbox.staff_permission_definitions
    WHERE tenant_id = $1 AND store_id = $2 AND code = ANY($4::text[])
  `,
    [tenantId, storeId, roleId, permissions],
  );
}
