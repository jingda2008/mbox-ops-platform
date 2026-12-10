import {ScanMenuOrderEditor, type ScanOrderItem} from './ScanMenuOrderEditor'
import {menuDescriptionTranslations,menuLanguages} from '../shared/menu-description-translations'
import { MenuImageAudit, checkMenuImage, catalogImageSource } from './MenuImageAudit'
import {ActivityOperationsPanel} from './ActivityOperationsPanel'
import { ProductSaleQuantityEditor } from './ProductSaleQuantityEditor'
import { useStaffViewState } from './staff-view-state'
import { ServiceWindowFields } from './ServiceWindowFields'
import { DEFAULT_PRODUCT_SERVICE_WINDOW, serviceWindowState, parseProductServiceWindow, type ProductServiceWindow } from '../shared/product-service-window'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, CirclePlus, LoaderCircle, PackageOpen, Pencil, RefreshCw } from 'lucide-react'
import { NormalizedApiClient, type StaffAuthView } from '../normalized-api'
import {
  inventoryEmployeeUnit,
  inventoryCategoryLabel,
  inventoryQuantityForEmployee,
  inventoryQuantityForStorage,
  inventoryUnitLabel,
  requiresMillilitreInventoryMigration,
} from './inventory-presentation'
import { MediaAssetPicker } from './MediaAssetPicker'
import { menuImageOptions } from './menu-image-library'
import { NumberInputWithUnit } from './NumberInputWithUnit'
import { sanitizeProductDisplaySnapshot } from '../shared/product-display-snapshot'
import { publicProductTasteProfile } from '../shared/product-taste-profile'
import { calculateBundleCostRange } from '../shared/bundle-cost-range'

const editorSections = [['basic','商品资料'],['stock','配方与库存'],['sale','上架设置']] as const
type EditorSection = typeof editorSections[number][0]

type ProductStatus = 'active' | 'sold_out' | 'inactive'
type ProductKind = 'single' | 'bundle'
type FulfillmentStation = 'bar' | 'kitchen' | 'cashier' | 'none'
type InventoryControlMode = 'tracked' | 'not_managed'
type SalesSpecificationType = 'whole_bottle' | 'glass' | 'shot' | 'cocktail' | 'custom'
type PerformancePhaseCode = 'before_show' | 'acoustic' | 'band_live' | 'intermission' | 'after_show'

const performancePhaseOptions: ReadonlyArray<{ code: PerformancePhaseCode; label: string }> = [
  { code: 'before_show', label: '演出前' },
  { code: 'acoustic', label: '不插电' },
  { code: 'band_live', label: '乐队现场' },
  { code: 'intermission', label: '中场' },
  { code: 'after_show', label: '演出后' },
]

const salesSpecificationOptions: ReadonlyArray<{ code: SalesSpecificationType; label: string }> = [
  { code: 'whole_bottle', label: '整瓶' },
  { code: 'glass', label: '单杯' },
  { code: 'shot', label: 'Shot' },
  { code: 'cocktail', label: '鸡尾酒' },
  { code: 'custom', label: '自定义' },
]

interface ScanMenuItem {
  availabilityStatus?: string
  tier: number
  id: string
  position: number
  available: boolean
  categoryName: string
  imageUrl: string | null
  description: string | null
}

interface CatalogProduct {
  availabilityReasons?:string[]
  id: string
  code: string
  name: string
  categoryCode: string
  fulfillmentStation: FulfillmentStation
  productKind: ProductKind
  inventoryControlMode: InventoryControlMode
  bundleComponents: Array<{ productId: string; quantity: number; sortOrder: number; note: string | null }>
  bundleChoiceGroups:Array<{ id:string;code:string;name:string;selectionCount:number;sortOrder:number;
    options:Array<{ productId:string;quantity:number;sortOrder:number }> }>
  productSnapshot: Record<string, unknown>
  guestVisible: boolean
  serviceWindow?: ProductServiceWindow | null
  searchText: string
  recommendationEnabled: boolean
  recommendationMinGuests: number
  recommendationMaxGuests: number
  recommendationPriority: number
  recommendationSceneTags: string[]
  recommendationIntentTags: string[]
  recommendationTasteTags: string[]
  recommendationDwellTags: string[]
  recommendationSingleWaveEligible: boolean
  recommendationExpectedPrepMinutes: number
  recommendationHoldMinutes: number
  recommendationUpgradeProductId: string | null
  menuSortOrder: number
  visibleFrom:string|null;visibleUntil:string|null
  availableFrom: string | null
  availableUntil: string | null
  allowedChannels: string[]
  maxOrderQuantity: number
  kdsPriority: number
  fulfillmentSlaSeconds: number | null
  costAmountMinor?: number | null
  status: ProductStatus
  isAvailable: boolean
  inventoryConfigurationComplete: boolean
  inventoryAvailable: boolean
  standardPrice: null | { amountMinor: string | null; currency: string | null }
  updatedAt: string
}

interface MenuCategory {
  buttonLabels?: Record<string,string>
  visibleFrom:string|null; visibleUntil:string|null
  id: string
  code: string
  displayName: string
  parentCode: string | null
  sortOrder: number
  guestVisible: boolean
  productCount: number
  createdAt: string
  updatedAt: string
}

interface MenuCategoryDraft {
  buttonLabels: Record<string,string>
  visibleFrom:string; visibleUntil:string
  id: string | null
  code: string
  displayName: string
  parentCode: string
  sortOrder: string
  guestVisible: boolean
}

interface ProductDraft {
  id: string | null
  code: string
  name: string
  categoryCode: string
  fulfillmentStation: FulfillmentStation
  productKind: ProductKind
  inventoryControlMode: InventoryControlMode
  salesSpecificationType: SalesSpecificationType
  status: ProductStatus
  guestVisible: boolean
  searchText: string
  recommendationEnabled: boolean
  recommendationMinGuests: string
  recommendationMaxGuests: string
  recommendationPriority: string
  recommendationSceneTags: string
  recommendationIntentTags: string
  recommendationTasteTags: string
  recommendationDwellTags: string
  recommendationSingleWaveEligible: boolean
  recommendationExpectedPrepMinutes: string
  recommendationHoldMinutes: string
  recommendationUpgradeProductId: string
  sortOrder: string
  serviceWindow: ProductServiceWindow | null
  visibleFrom:string;visibleUntil:string
  availableFrom: string
  availableUntil: string
  allowedChannels: string[]
  maxOrderQuantity: string
  kdsPriority: string
  fulfillmentSlaSeconds: string
  costYuan: string
  costChangeReason: string
  priceYuan: string
  priceReason: string
  description: string
  acidity: string
  sweetness: string
  imageUrl: string
  snapshot: Record<string, unknown>
  componentQuantities: Record<string, string>
  choiceGroups:Array<{ id:string|null;code:string;name:string;selectionCount:string;optionQuantities:Record<string,string> }>
}

interface InventoryItemOption {
  id: string
  sku: string
  name: string
  baseUnit: string
  categoryCode: string
  packageVolumeMl: string | null
}

interface RecipeComponentDraft {
  quantity: string
  expectedWasteQuantity: string
}

interface RecipeCostPreview {
  id?: string
  productId: string
  recipeId: string
  recipeVersion: number
  yieldQuantity: number
  currency: string
  costAmountMinor: number | null
  appliedAt?: string
  components: Array<{
    inventoryItemId: string
    itemName: string
    baseUnit: string
    componentQuantity: string
    expectedWasteQuantity: string
    sourceReceiptLineId: string | null
    sourceUnitCostMinor: string | null
    componentCostMinor: string | null
  }>
}

export function CatalogManagementPanel({
  api,
  auth,
  placement = 'settings',
  openRequest = 0,
  onOpenInventoryCost,
  onCreateRecipeItem,
  createdRecipeItem,
}: {
  api: NormalizedApiClient
  auth: StaffAuthView
  placement?: 'inventory' | 'settings'
  openRequest?: number
  onOpenInventoryCost?(inventoryItemId:string):void
  onCreateRecipeItem?(productId: string): void
  createdRecipeItem?: { productId: string; item: InventoryItemOption } | null
}) {
  const [saleFilter, setSaleFilter] = useState<ProductStatus | ''>('')
  const [menuFilter, setMenuFilter] = useState<'' | 'visible' | 'hidden'>('visible')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [scanMenu, setScanMenu] = useState<Map<string, ScanMenuItem>>(new Map())
  const [menuRevision, setMenuRevision] = useState('')
  const [orderDraft, setOrderDraft] = useState<{revision:string; items:ScanOrderItem[]} | null>(null)
  const orderAttempt = useRef<{signature:string; key:string} | null>(null)
  const [returnId, setReturnId] = useState<string | null>(null)
  const [previewAt,setPreviewAt]=useState('')
  const [ticketsOpen,setTicketsOpen]=useState(false)
  const canEditTickets=auth.permissions.some(p=>p==='community.activity.manage'||p==='community.activity.publish')
  const canManageProduct = auth.permissions.includes('catalog.product.manage')
  const canManagePrice = auth.permissions.includes('catalog.price.manage')
  const canManageInventory = auth.permissions.includes('inventory.manage')
  const canViewInventoryCost = auth.permissions.includes('inventory.cost.view')
  const canConfigurePerformancePhase = auth.permissions.includes('recommendation.phase.configure')
  const [expanded, setExpanded] = useStaffViewState(`catalog:list:expanded:${placement}`, placement === 'inventory')
  const [products, setProducts] = useState<CatalogProduct[]>([])
  const [menuCategories, setMenuCategories] = useState<MenuCategory[]>([])
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [query, setQuery] = useStaffViewState('catalog:list:query', '')
  const [choiceProductQuery,setChoiceProductQuery]=useState('')
  const [choiceProductCategory,setChoiceProductCategory]=useState('')
  const [choiceProductStatus,setChoiceProductStatus]=useState<'all'|'active'|'ready'>('all')
  const [draft, setDraft] = useState<ProductDraft | null>(null)
  const [categoryDraft, setCategoryDraft] = useState<MenuCategoryDraft | null>(null)
  const [editorSection, setEditorSection] = useState<EditorSection>('basic')
  const [recipeDirty, setRecipeDirty] = useState(false)
  const recipeRead = useRef(0)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)
  const [categoryBusy, setCategoryBusy] = useState(false)
  const [performancePhaseState, setPerformancePhaseState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [performancePhaseCodes, setPerformancePhaseCodes] = useState<PerformancePhaseCode[]>([])
  const [savedPerformancePhaseCodes, setSavedPerformancePhaseCodes] = useState<PerformancePhaseCode[]>([])
  const [performancePhaseReason, setPerformancePhaseReason] = useState('')
  const [performancePhaseBusy, setPerformancePhaseBusy] = useState(false)
  const [recipeState, setRecipeState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [inventoryItems, setInventoryItems] = useState<InventoryItemOption[]>([])
  const [recipeVersion, setRecipeVersion] = useState<number | null>(null)
  const [recipeYield, setRecipeYield] = useState('1')
  const [recipeComponents, setRecipeComponents] = useState<Record<string, RecipeComponentDraft>>({})
  const [recipeInstructionsSnapshot, setRecipeInstructionsSnapshot] = useState<Record<string, unknown>>({})
  const [recipeSearch, setRecipeSearch] = useState('')
  const [recipeCategoryFilter, setRecipeCategoryFilter] = useState('')
  const [recipeBusy, setRecipeBusy] = useState(false)
  const [recipeCost, setRecipeCost] = useState<RecipeCostPreview | null>(null)
  const imageChecks = useRef(new Map<string,symbol>())
  const [imageIssues,setImageIssues] = useState<Record<string,string>>({})
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const performancePhaseRequest = useRef(0)
  const consumedOpenRequest = useRef(0)

  const consumedItem = useRef<string | null>(null)
  useEffect(() => {
    if (!createdRecipeItem || consumedItem.current === createdRecipeItem.item.id) return
    consumedItem.current = createdRecipeItem.item.id
    if (draft?.id !== createdRecipeItem.productId) return
    const { item } = createdRecipeItem
    setInventoryItems(items => [...items.filter(existing => existing.id !== item.id), item])
    setEditorSection('stock')
    setRecipeDirty(true)
    setRecipeSearch('')
    setRecipeCategoryFilter(item.categoryCode)
    setRecipeComponents(components => ({ ...components, [item.id]: { quantity: '', expectedWasteQuantity: '0' } }))
    setNotice({kind:'success', text:`${item.name} 已加入当前配方草稿，请填写每份用量后保存配方。`})
  }, [createdRecipeItem, draft?.id])

  const load = useCallback(async () => {
    setPhase('loading')
    try {
      const [loadedProducts, categoryResponse, scanResponse] = await Promise.all([
        loadAllProducts(api),
        api.getEndpoint<{ data: unknown }>('/api/catalog/menu-categories'),
        api.getEndpoint<{ data: ScanMenuItem[]; revision:string }>('/api/catalog/scan-menu-preview'),
      ])
      setProducts(loadedProducts)
      setMenuCategories(readMenuCategories(categoryResponse.data))
      const snapshot = new Map(scanResponse.data.map(item => [item.id, item]))
      setScanMenu(snapshot)
      setMenuRevision(scanResponse.revision)
      setPhase('ready')
      return snapshot
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '商品或菜单分类读取失败' })
      setPhase('error')
    }
  }, [api])

  useEffect(() => {
    if (expanded && phase === 'idle') void load()
  }, [expanded, load, phase])

  useEffect(() => {
    if (openRequest <= consumedOpenRequest.current) return
    consumedOpenRequest.current = openRequest
    setExpanded(true)
    const productId = draft?.id
    if (!productId || !canViewInventoryCost) return
    let current = true
    void api.getEndpoint<{ data: unknown }>(`/api/inventory/products/${productId}/recipe-cost`)
      .then(response => { if (current) setRecipeCost(readRecipeCostPreview(response.data, productId)) })
      .catch(() => { if (current) setNotice({ kind: 'error', text: '原商品成本暂未读到，请点击重新核算成本；未保存内容已保留。' }) })
    return () => { current = false }
  }, [api, canViewInventoryCost, draft?.id, openRequest, setExpanded])

  const visibleProducts = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase('zh-CN')
    return products.filter(product => {
      if (saleFilter && product.status !== saleFilter) return false
      if (categoryFilter && categoryFilter !== product.categoryCode) return false
      if (menuFilter && (menuFilter === 'visible') !== scanMenu.has(product.id)) return false
      const category = menuCategories.find(item => item.code === product.categoryCode)
      return [product.code, product.name, product.categoryCode, category?.displayName ?? '']
        .some(value => value.toLocaleLowerCase('zh-CN').includes(normalized))
    }).sort((a, b) => (scanMenu.get(a.id)?.position ?? Infinity) - (scanMenu.get(b.id)?.position ?? Infinity)
      || a.menuSortOrder - b.menuSortOrder || a.name.localeCompare(b.name, 'zh-CN'))
  }, [products, query, menuCategories, saleFilter, menuFilter, categoryFilter, scanMenu])

  useEffect(() => {
    if (draft || phase !== 'ready' || !returnId) return
    const card = document.getElementById('catalog-product-' + returnId)
    card?.scrollIntoView({block:'center'})
    card?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true})
  }, [returnId, draft, phase])

  function startOrderEdit() {
    const items = visibleProducts.flatMap(product => {
      const item = scanMenu.get(product.id)
      return item ? [{id:item.id, name:product.name, position:item.position, tier:item.tier}] : []
    })
    orderAttempt.current = null
    setNotice(null)
    setOrderDraft({items,revision:menuRevision})
    requestAnimationFrame(() => document.querySelector('.scan-order-editor')?.scrollIntoView({block:'start'}))
  }

  async function saveOrder(ids:string[], movedId:string) {
    if (!orderDraft) return
    const payload = {revision:orderDraft.revision, orderedIds:ids}
    const signature = JSON.stringify(payload)
    if (orderAttempt.current?.signature !== signature) {
      orderAttempt.current = {signature, key:operationKey('scan-menu-order')}
    }
    await api.postEndpoint('/api/catalog/scan-menu-order', payload, {idempotencyKey:orderAttempt.current.key})
    setOrderDraft(null)
    const snapshot = await load()
    if (!snapshot) {
      setNotice({kind:'error',text:'顺序已保存，读取菜单失败，请重新读取商品。'})
      return
    }
    setReturnId(movedId)
    const position = snapshot.get(movedId)?.position
    setNotice({kind:'success',text:position ? `顺序已保存，${products.find(p=>p.id===movedId)?.name} 现在排第 ${position} 位` : '顺序已保存，当前商品暂未在扫码菜单展示'})
  }

  const menuCategoryOptions = useMemo(() => categorySelectOptions(menuCategories), [menuCategories])

  const singleProducts = useMemo(() => products.filter((product) => (
    product.productKind === 'single' && product.id !== draft?.id
  )), [draft?.id, products])
  const choiceCandidateMatches=(product:CatalogProduct)=>{
    const normalized=choiceProductQuery.trim().toLocaleLowerCase('zh-CN')
    return (normalized===''||[product.name,product.code,product.categoryCode].some((value)=>
      value.toLocaleLowerCase('zh-CN').includes(normalized)))
      &&(choiceProductCategory===''||product.categoryCode===choiceProductCategory)
      &&(choiceProductStatus==='all'||(choiceProductStatus==='active'?product.status==='active'
        :product.status==='active'&&product.inventoryConfigurationComplete))
  }
  const recipeCategories = useMemo(() => [...new Set(inventoryItems.map((item) => item.categoryCode))]
    .sort((left, right) => inventoryCategoryLabel(left).localeCompare(inventoryCategoryLabel(right), 'zh-CN')), [inventoryItems])
  const recipeKeyword = recipeSearch.trim().toLowerCase()
  const visibleRecipeItems = inventoryItems.filter(item => (!recipeCategoryFilter || item.categoryCode === recipeCategoryFilter)
    && (!recipeKeyword || [item.name,item.sku].some(value=>value.toLowerCase().includes(recipeKeyword))))
  const performancePhaseDirty = performancePhaseState === 'ready'
    && !samePerformancePhases(performancePhaseCodes, savedPerformancePhaseCodes)
  const isInventoryFlow = placement === 'inventory'
  const currentProduct = draft?.id === null || draft === null
    ? null
    : products.find((product) => product.id === draft.id) ?? null
  const currentSaleBlockers = currentProduct === null ? [] : scanMenu.get(currentProduct.id)?.available ? []
    : [...new Set([...(scanMenu.has(currentProduct.id) ? [] : [hiddenMenuReason(currentProduct, menuCategories)]), ...sellingBlockers(currentProduct)])]
  if (currentProduct && !scanMenu.get(currentProduct.id)?.available && !currentSaleBlockers.length) {
    currentSaleBlockers.push('扫码菜单当前暂不可点')
  }
  const trackedSingle = draft?.productKind === 'single' && draft.inventoryControlMode === 'tracked'
  const continueToRecipe = draft?.id === null && trackedSingle && canManageInventory
  const needsRecipe = trackedSingle && (draft?.id === null || (recipeState === 'ready' ? recipeVersion === null : !currentProduct?.inventoryConfigurationComplete))
  const publicIntent = draft?.status === 'active' && draft.guestVisible && draft.allowedChannels.includes('guest_qr')
  const saveLabel = continueToRecipe ? '建档并继续配方' : draft?.id === null && draft.status === 'inactive' ? '先保存为停用'
    : publicIntent && (!currentProduct || currentProduct.status !== 'active' || !currentProduct.guestVisible || !currentProduct.allowedChannels.includes('guest_qr')) ? '保存上架设置'
    : '保存商品修改'
  const listingHint = draft && listingDraftHint(draft, menuCategories, needsRecipe, canManageInventory, canViewInventoryCost)
  const draftBundleEconomics = useMemo(() => {
    if (!canViewInventoryCost || draft === null || draft.productKind !== 'bundle') return null
    const bundleComponents = Object.entries(draft.componentQuantities).map(([productId, quantity]) => ({
      productId,
      quantity: readInteger(quantity, 1, 100) ?? 0,
    }))
    const bundleChoiceGroups = draft.choiceGroups.map((group) => ({
      selectionCount: readInteger(group.selectionCount, 1, 20) ?? 0,
      options: Object.entries(group.optionQuantities).map(([productId, quantity]) => ({
        productId,
        quantity: readInteger(quantity, 1, 999) ?? 0,
      })),
    }))
    const costRange = calculateBundleCostRange({ bundleComponents, bundleChoiceGroups }, products)
    const priceMinor = moneyToMinor(draft.priceYuan, false)
    const minimumGrossProfitMinor = costRange.maximumCostMinor !== null && typeof priceMinor === 'number'
      ? priceMinor - costRange.maximumCostMinor
      : null
    const minimumMarginBasisPoints = minimumGrossProfitMinor !== null && typeof priceMinor === 'number' && priceMinor > 0
      ? Math.round((minimumGrossProfitMinor / priceMinor) * 10_000)
      : null
    return { costRange, priceMinor, minimumGrossProfitMinor, minimumMarginBasisPoints }
  }, [canViewInventoryCost, draft, products])

  if (!canManageProduct) return null

  const resetPerformancePhaseEditor = () => {
    performancePhaseRequest.current += 1
    setPerformancePhaseState('idle')
    setPerformancePhaseCodes([])
    setSavedPerformancePhaseCodes([])
    setPerformancePhaseReason('')
    setPerformancePhaseBusy(false)
  }

  const resetRecipeEditor = () => {
    recipeRead.current++
    setRecipeDirty(false)
    setRecipeState('idle')
    setInventoryItems([])
    setRecipeVersion(null)
    setRecipeYield('1')
    setRecipeComponents({})
    setRecipeInstructionsSnapshot({})
    setRecipeCategoryFilter('')
    setRecipeSearch('')
    setRecipeBusy(false)
    setRecipeCost(null)
  }

  const loadRecipeEditor = async (productId: string) => {
    if (!canManageInventory) return
    const read = ++recipeRead.current
    setRecipeState('loading')
    try {
      const [dashboardResponse, recipeResponse] = await Promise.all([
        api.getEndpoint<{ data: unknown }>('/api/inventory?view=recipe-items'),
        api.getEndpoint<{ data: unknown }>(`/api/inventory/products/${productId}/recipe`),
      ])
      if (read !== recipeRead.current) return
      const items = readInventoryItems(dashboardResponse.data)
      const recipe = readActiveRecipe(recipeResponse.data)
      const itemById = new Map(items.map((item) => [item.id, item]))
      setInventoryItems(items)
      setRecipeVersion(recipe?.version ?? null)
      setRecipeYield(recipe === null ? '1' : String(recipe.yieldQuantity))
      setRecipeInstructionsSnapshot(recipe?.instructionsSnapshot ?? {})
      setRecipeComponents(Object.fromEntries((recipe?.components ?? []).map((component) => {
        const item = itemById.get(component.inventoryItemId)
        if (item === undefined) throw new Error(`配方引用物料 ${component.inventoryItemId}，但当前库存列表未返回该物料；请核对停用状态和查看权限，不要删除原配方记录`)
        const quantity = inventoryQuantityForEmployee(
          component.quantity, item.categoryCode, item.baseUnit, item.packageVolumeMl,
        )
        const expectedWasteQuantity = inventoryQuantityForEmployee(
          component.expectedWasteQuantity, item.categoryCode, item.baseUnit, item.packageVolumeMl,
        )
        if (quantity === null || expectedWasteQuantity === null) {
          throw new Error(`“${item.name}”缺少有效的单瓶净含量，无法换算为毫升`)
        }
        return [component.inventoryItemId, { quantity, expectedWasteQuantity }]
      })))
      if (recipe !== null && canViewInventoryCost) {
        const costResponse = await api.getEndpoint<{ data: unknown }>(`/api/inventory/products/${productId}/recipe-cost`)
        if (read !== recipeRead.current) return
        setRecipeCost(readRecipeCostPreview(costResponse.data, productId))
      } else setRecipeCost(null)
      setRecipeDirty(false)
      setRecipeState('ready')
    } catch (error) {
      if (read !== recipeRead.current) return
      setRecipeState('error')
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '商品库存配方读取失败' })
    }
  }

  const loadProductPerformancePhases = async (productId: string) => {
    if (!canConfigurePerformancePhase) return
    const requestId = performancePhaseRequest.current + 1
    performancePhaseRequest.current = requestId
    setPerformancePhaseState('loading')
    setPerformancePhaseReason('')
    try {
      const response = await api.getEndpoint<{ data: unknown }>(
        `/api/staff/customer-experience/products/${productId}/performance-phases`,
      )
      if (performancePhaseRequest.current !== requestId) return
      const configuration = performancePhaseConfiguration(response.data, productId)
      if (configuration === null) throw new Error('商品演出阶段返回格式无效')
      setPerformancePhaseCodes(configuration.phaseCodes)
      setSavedPerformancePhaseCodes(configuration.phaseCodes)
      setPerformancePhaseState('ready')
    } catch (error) {
      if (performancePhaseRequest.current !== requestId) return
      setPerformancePhaseState('error')
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '商品演出阶段读取失败' })
    }
  }

  const startCreate = () => {
    resetPerformancePhaseEditor()
    resetRecipeEditor()
    setEditorSection('basic')
    setDraft({...emptyDraft(menuCategories),code:'MENU-'+crypto.randomUUID().slice(0,13).toUpperCase(), categoryCode:categoryFilter})
    requestAnimationFrame(() => document.querySelector('.catalog-management-form')?.scrollIntoView({block:'start'}))
    setShowAdvanced(false)
    setNotice(null)
  }

  const startCreateCategory = () => {
    setCategoryDraft(emptyMenuCategoryDraft(menuCategories))
    setNotice(null)
  }

  const startEditCategory = (category: MenuCategory) => {
    setCategoryDraft({
      buttonLabels:category.buttonLabels ?? {},
      visibleFrom:localCategoryTime(category.visibleFrom),visibleUntil:localCategoryTime(category.visibleUntil),
      id: category.id,
      code: category.code,
      displayName: category.displayName,
      parentCode: category.parentCode ?? '',
      sortOrder: String(category.sortOrder),
      guestVisible: category.guestVisible,
    })
    setNotice(null)
  }

  const saveMenuCategory = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (categoryDraft === null || categoryBusy) return
    const code = categoryDraft.code.trim()
    const displayName = categoryDraft.displayName.trim()
    const sortOrder = readInteger(categoryDraft.sortOrder, 0, 100000)
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(code) || displayName.length === 0 || displayName.length > 32 || sortOrder === null) {
      setNotice({ kind: 'error', text: '请填写分类编号、顾客显示名称和0至100000的排序数字' })
      return
    }
    setCategoryBusy(true)
    setNotice(null)
    try {
      const payload = {
        ...(categoryDraft.id === null ? { code } : {}),
        displayName,
        buttonLabels: categoryDraft.buttonLabels,
        parentCode: categoryDraft.parentCode || null,
        sortOrder,
        guestVisible: categoryDraft.guestVisible,
        visibleFrom:shanghaiInstant(categoryDraft.visibleFrom),
        visibleUntil:shanghaiInstant(categoryDraft.visibleUntil),
      }
      const saved = categoryDraft.id === null
        ? await api.postEndpoint<MenuCategory>('/api/catalog/menu-categories', payload, { idempotencyKey: operationKey('menu-category-create') })
        : await api.patchEndpoint<MenuCategory>(`/api/catalog/menu-categories/${encodeURIComponent(categoryDraft.code)}`, payload, { idempotencyKey: operationKey('menu-category-update') })
      await load()
      setCategoryDraft(null)
      setNotice({ kind: 'success', text: `${saved.displayName} 已保存；顾客菜单会按新层级显示` })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '菜单分类未保存' })
      await load().catch(() => undefined)
    } finally {
      setCategoryBusy(false)
    }
  }

  const startEdit = (product: CatalogProduct, section:EditorSection = 'basic') => {
    setEditorSection(section)
    setReturnId(product.id)
    requestAnimationFrame(() => document.querySelector('.catalog-management-form')?.scrollIntoView({block:'start'}))
    resetPerformancePhaseEditor()
    resetRecipeEditor()
    setDraft({
      id: product.id,
      code: product.code,
      name: product.name,
      categoryCode: product.categoryCode,
      fulfillmentStation: product.fulfillmentStation,
      productKind: product.productKind,
      inventoryControlMode: product.inventoryControlMode,
      salesSpecificationType: readSalesSpecificationType(product.productSnapshot.salesSpecificationType),
      status: product.status,
      guestVisible: product.guestVisible,
      searchText: product.searchText,
      recommendationEnabled: product.recommendationEnabled,
      recommendationMinGuests: integerText(product.recommendationMinGuests, '1'),
      recommendationMaxGuests: integerText(product.recommendationMaxGuests, '100'),
      recommendationPriority: integerText(product.recommendationPriority, '100'),
      recommendationSceneTags: product.recommendationSceneTags.join(', '),
      recommendationIntentTags: product.recommendationIntentTags.join(', '),
      recommendationTasteTags: product.recommendationTasteTags.join(', '),
      recommendationDwellTags: product.recommendationDwellTags.join(', '),
      recommendationSingleWaveEligible: product.recommendationSingleWaveEligible,
      recommendationExpectedPrepMinutes: integerText(product.recommendationExpectedPrepMinutes, '8'),
      recommendationHoldMinutes: integerText(product.recommendationHoldMinutes, '10'),
      recommendationUpgradeProductId: product.recommendationUpgradeProductId ?? '',
      sortOrder: integerText(product.menuSortOrder, '999'),
      serviceWindow: product.serviceWindow ?? null,
      visibleFrom:localCategoryTime(product.visibleFrom),visibleUntil:localCategoryTime(product.visibleUntil),
      availableFrom: product.availableFrom ?? '',
      availableUntil: product.availableUntil ?? '',
      allowedChannels: product.allowedChannels,
      maxOrderQuantity: integerText(product.maxOrderQuantity, '50'),
      kdsPriority: integerText(product.kdsPriority, '100'),
      fulfillmentSlaSeconds: integerText(product.fulfillmentSlaSeconds, ''),
      costYuan: minorToYuan(product.costAmountMinor),
      costChangeReason: '',
      priceYuan: minorToYuan(product.standardPrice?.amountMinor ?? null),
      priceReason: '商品配置同步调整标准售价',
      description: typeof product.productSnapshot.description === 'string' ? product.productSnapshot.description : '',
      acidity: String(publicProductTasteProfile(product.productSnapshot.tasteProfile)?.acidity??''),
      sweetness: String(publicProductTasteProfile(product.productSnapshot.tasteProfile)?.sweetness??''),
      imageUrl: catalogImageSource(product.productSnapshot),
      snapshot: sanitizeProductDisplaySnapshot(product.productSnapshot),
      componentQuantities: Object.fromEntries(product.bundleComponents.map((component) => [component.productId, String(component.quantity)])),
      choiceGroups:(product.bundleChoiceGroups??[]).map((group)=>({ id:group.id,code:group.code,name:group.name,
        selectionCount:String(group.selectionCount),optionQuantities:Object.fromEntries(
          group.options.map((option)=>[option.productId,String(option.quantity)]),
        ) })),
    })
    setShowAdvanced(false)
    setNotice(null)
    if (canConfigurePerformancePhase) void loadProductPerformancePhases(product.id)
    if (section === 'stock' && canManageInventory && product.productKind === 'single' && product.inventoryControlMode === 'tracked') {
      void loadRecipeEditor(product.id)
    }
  }

  const startSalesCompanion = (salesSpecificationType: SalesSpecificationType) => {
    if (draft === null || draft.id === null) return
    const label = salesSpecificationLabel(salesSpecificationType)
    setDraft({
      ...draft,
      id: null,
      code: companionProductCode(draft.code, salesSpecificationType, products),
      name: `${draft.name}（${label}）`,
      salesSpecificationType,
      status: 'inactive',
      // A whole bottle and a glass have distinct recipes and yields. Never
      // carry a manual whole-bottle cost into the companion product.
      costYuan: '',
      priceYuan: '',
      priceReason: `新增${label}销售规格`,
      costChangeReason: '',
      componentQuantities: {},choiceGroups:[],
    })
    setEditorSection('basic')
    resetPerformancePhaseEditor()
    resetRecipeEditor()
    setNotice({ kind: 'success', text: `已预填${label}销售商品。商品编号已使用内部编号，避免与库存条码冲突；保存后为它配置售价，并在配方中引用同一库存物料。` })
  }

  const editMenuImage = (product:CatalogProduct) => {
    startEdit(product)
    requestAnimationFrame(() => {
      const group = document.querySelector<HTMLDetailsElement>('.catalog-management-form .listing-media')
      if (group) {group.open = true; group.scrollIntoView({block:'center'})}
    })
  }

  const closeDraft = () => {
    setEditorSection('basic')
    resetPerformancePhaseEditor()
    resetRecipeEditor()
    setDraft(null)
  }

  function showEditorSection(section: EditorSection) {
    setEditorSection(section)
    if (section === 'stock' && draft?.id && trackedSingle && recipeState === 'idle') void loadRecipeEditor(draft.id)
  }

  function prepareScanListing() {
    if (!draft) return
    const missing = !draft.name.trim() ? '填写商品名称'
      : !draft.categoryCode ? '选择顾客菜单分类'
      : draft.id === null && moneyToMinor(draft.priceYuan, false) == null ? '填写有效的标准售价'
      : canViewInventoryCost && draft.productKind === 'single' && !trackedSingle && moneyToMinor(draft.costYuan,true) == null ? '填写每份成本金额' : ''
    if (missing) {
      setEditorSection('basic')
      setNotice({kind:'error',text:'上架前请先'+missing+'。'})
      return
    }
    setDraft(current => current && {...current, status:'active', guestVisible:true,
      allowedChannels:current.allowedChannels.includes('guest_qr') ? current.allowedChannels : [...current.allowedChannels,'guest_qr']})
    setEditorSection('sale')
    setNotice(null)
  }

  const updateDraft = <Key extends keyof ProductDraft>(key: Key, value: ProductDraft[Key]) => {
    setDraft((current) => current === null ? null : { ...current, [key]: value })
  }

  const updateCategory = (categoryCode: string) => {
    setDraft((current) => current === null ? null : {
      ...current,
      categoryCode,
    })
  }

  const toggleComponent = (productId: string) => {
    if (draft === null) return
    const quantities = { ...draft.componentQuantities }
    if (productId in quantities) delete quantities[productId]
    else quantities[productId] = '1'
    updateDraft('componentQuantities', quantities)
  }

  const addChoiceGroup=()=>setDraft((current)=>current===null?null:{ ...current,choiceGroups:[...current.choiceGroups,{
    id:null,code:`choice_${current.choiceGroups.length+1}`,name:'任选一款',selectionCount:'1',optionQuantities:{},
  }] })

  const updateChoiceGroup=(index:number,patch:Partial<ProductDraft['choiceGroups'][number]>)=>setDraft((current)=>{
    if(current===null)return null
    return { ...current,choiceGroups:current.choiceGroups.map((group,position)=>position===index?{ ...group,...patch }:group) }
  })

  const toggleChoiceOption=(groupIndex:number,productId:string)=>setDraft((current)=>{
    if(current===null)return null
    return { ...current,choiceGroups:current.choiceGroups.map((group,index)=>{
      if(index!==groupIndex)return group
      const optionQuantities={...group.optionQuantities}
      if(productId in optionQuantities)delete optionQuantities[productId]
      else optionQuantities[productId]='1'
      return { ...group,optionQuantities }
    }) }
  })

  const toggleRecipeComponent = (inventoryItemId: string) => {
    setRecipeDirty(true)
    setRecipeComponents((current) => {
      const next = { ...current }
      if (inventoryItemId in next) delete next[inventoryItemId]
      else next[inventoryItemId] = { quantity: '1', expectedWasteQuantity: '0' }
      return next
    })
  }

  const updateRecipeComponent = (
    inventoryItemId: string,
    key: keyof RecipeComponentDraft,
    value: string,
  ) => {
    setRecipeDirty(true)
    setRecipeComponents((current) => ({
      ...current,
      [inventoryItemId]: { ...current[inventoryItemId], [key]: value },
    }))
  }

  const saveRecipe = async () => {
    if (draft?.id == null || recipeBusy || recipeState !== 'ready') return
    const yieldQuantity = readInteger(recipeYield, 1, 1000)
    const components = Object.entries(recipeComponents).map(([inventoryItemId, component]) => ({
      inventoryItemId,
      quantity: component.quantity.trim(),
      expectedWasteQuantity: component.expectedWasteQuantity.trim(),
    }))
    if (yieldQuantity === null || components.length === 0
      || components.some((component) => !isPositiveDecimal(component.quantity)
        || !isNonNegativeDecimal(component.expectedWasteQuantity))) {
      setNotice({ kind: 'error', text: '配方至少选择一项物料；产出量、用量和损耗必须是有效数字' })
      return
    }
    const storedComponents = components.map((component) => {
      const item = inventoryItems.find((candidate) => candidate.id === component.inventoryItemId)
      if (item === undefined) return null
      const quantity = inventoryQuantityForStorage(
        component.quantity, item.categoryCode, item.baseUnit, item.packageVolumeMl,
      )
      const expectedWasteQuantity = inventoryQuantityForStorage(
        component.expectedWasteQuantity, item.categoryCode, item.baseUnit, item.packageVolumeMl,
      )
      return quantity === null || expectedWasteQuantity === null
        ? null
        : { inventoryItemId: component.inventoryItemId, quantity, expectedWasteQuantity }
    })
    if (storedComponents.some((component) => component === null)) {
      setNotice({ kind: 'error', text: '所选液体物料缺少有效的单瓶净含量，无法把毫升安全换算为历史库存数量；请先补全物料资料' })
      return
    }
    setRecipeBusy(true)
    setNotice(null)
    try {
      await api.putEndpoint(
        `/api/inventory/products/${draft.id}/recipe`,
        { yieldQuantity, instructionsSnapshot: recipeInstructionsSnapshot, components: storedComponents },
        { idempotencyKey: operationKey('inventory-recipe') },
      )
      await loadRecipeEditor(draft.id)
      const snapshot = await load()
      if (!snapshot) { setNotice({kind:'error',text:'配方已保存，商品状态读取失败，请重新读取商品。'});return }
      setEditorSection('sale')
      setNotice({ kind: 'success', text: `${draft.name} 的库存配方已保存并读回核对。请核对上架设置。` })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '商品库存配方未保存' })
    } finally {
      setRecipeBusy(false)
    }
  }

  const togglePerformancePhase = (phaseCode: PerformancePhaseCode) => {
    setPerformancePhaseCodes((current) => current.includes(phaseCode)
      ? current.filter((item) => item !== phaseCode)
      : [...current, phaseCode])
  }

  const savePerformancePhases = async () => {
    if (draft?.id === null || draft === null || performancePhaseBusy || performancePhaseState !== 'ready') return
    const reason = performancePhaseReason.trim()
    if (reason.length < 2 || reason.length > 240) {
      setNotice({ kind: 'error', text: '请填写2至240字的阶段配置原因' })
      return
    }
    setPerformancePhaseBusy(true)
    setNotice(null)
    try {
      const response = await api.putEndpoint<unknown>(
        `/api/staff/customer-experience/products/${draft.id}/performance-phases`,
        { phaseCodes: performancePhaseCodes, reason },
        { idempotencyKey: operationKey('catalog-performance-phases') },
      )
      const configuration = performancePhaseConfiguration(response, draft.id)
      if (configuration === null) throw new Error('商品演出阶段保存结果无法确认')
      setPerformancePhaseCodes(configuration.phaseCodes)
      setSavedPerformancePhaseCodes(configuration.phaseCodes)
      setPerformancePhaseReason('')
      setNotice({
        kind: 'success',
        text: performancePhaseCodes.length === 0
          ? `${draft.name} 已取消演出阶段限制`
          : `${draft.name} 的适用演出阶段已保存并读回`,
      })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '商品演出阶段未保存' })
      await loadProductPerformancePhases(draft.id)
    } finally {
      setPerformancePhaseBusy(false)
    }
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (draft === null || busy) return
    if (recipeDirty && trackedSingle) {
      setEditorSection('stock')
      setNotice({kind:'error',text:'配方用量还有修改，请先保存配方，再保存商品资料。'})
      return
    }
    const minimum = readInteger(draft.recommendationMinGuests, 1, 200)
    const maximum = readInteger(draft.recommendationMaxGuests, 1, 200)
    const priority = readInteger(draft.recommendationPriority, 0, 1000)
    const prepMinutes = readInteger(draft.recommendationExpectedPrepMinutes, 0, 240)
    const holdMinutes = readInteger(draft.recommendationHoldMinutes, 0, 240)
    const sortOrder = readInteger(draft.sortOrder, 0, 100_000)
    const maxOrderQuantity = readInteger(draft.maxOrderQuantity, 1, 9_999)
    const kdsPriority = readInteger(draft.kdsPriority, 0, 1_000)
    const fulfillmentSlaSeconds = draft.fulfillmentSlaSeconds.trim() === ''
      ? null : readInteger(draft.fulfillmentSlaSeconds, 30, 14_400)
    const sceneTags = readEnumList(draft.recommendationSceneTags, ['date', 'brothers', 'besties', 'friends', 'business', 'celebration', 'unsure'])
    const intentTags = readEnumList(draft.recommendationIntentTags, ['relaxed', 'energetic', 'ritual', 'unsure'])
    const tasteTags = readEnumList(draft.recommendationTasteTags, ['refreshing', 'layered', 'strong', 'any'])
    const dwellTags = readEnumList(draft.recommendationDwellTags, ['one_set', 'stay_longer', 'no_rush'])
    const inventoryCostIsAutomatic = draft.inventoryControlMode === 'tracked'
      || draft.productKind === 'bundle'
    const costAmount = canViewInventoryCost && !inventoryCostIsAutomatic
      ? moneyToMinor(draft.costYuan, true) : undefined
    const priceAmount = moneyToMinor(draft.priceYuan, false)
    const fieldProblems:string[]=[]
    if(minimum===null||maximum===null||minimum>maximum)fieldProblems.push('推荐人数：请填写有效最小/最大人数，最小人数不能大于最大人数')
    if(priority===null||sortOrder===null||kdsPriority===null)fieldProblems.push('推荐、菜单或出品排序：请填写范围内的整数')
    if(prepMinutes===null||holdMinutes===null||fulfillmentSlaSeconds===undefined)fieldProblems.push('制作、保留或出品时限：请填写有效时长')
    if(maxOrderQuantity===null)fieldProblems.push('单次限购数量：请填写有效整数')
    if(sceneTags===null||intentTags===null||tasteTags===null||dwellTags===null)fieldProblems.push('推荐标签：存在不符合格式或数量限制的内容，请检查各标签字段')
    if(draft.visibleFrom && draft.visibleUntil && draft.visibleUntil<=draft.visibleFrom)fieldProblems.push('对客可见结束须晚于开始')
    if(draft.allowedChannels.length===0)fieldProblems.push('销售渠道：至少开放一个点单渠道')
    try { parseProductServiceWindow(draft.serviceWindow) } catch (error) { fieldProblems.push(error instanceof Error ? error.message : '时段配置无效') }
    if(!draft.serviceWindow&&(Boolean(draft.availableFrom)!==Boolean(draft.availableUntil)||draft.availableFrom!==''&&draft.availableFrom===draft.availableUntil))fieldProblems.push('供应时间：开始与结束需同时填写且不能相同；跨午夜可使用较早的结束时间')
    if(!inventoryCostIsAutomatic&&canViewInventoryCost&&(costAmount===undefined||draft.status==='active'&&costAmount===null))fieldProblems.push('非库存商品成本：在售前须填写有效成本；库存商品和套餐成本由配方自动计算')
    if (fieldProblems.length) {
      const first = fieldProblems[0]!
      if (first.startsWith('非库存商品成本')) setEditorSection('basic')
      else if (!['推荐','制作','单次'].some(prefix => first.startsWith(prefix))) setEditorSection('sale')
      else setEditorSection('basic')
      setNotice({kind:'error',text:fieldProblems.join('；')})
      return
    }
    // Keep narrowing explicit for the typed command payload after listing every invalid field.
    if(minimum===null||maximum===null||priority===null||prepMinutes===null||holdMinutes===null||sortOrder===null||maxOrderQuantity===null||kdsPriority===null||fulfillmentSlaSeconds===undefined||sceneTags===null||intentTags===null||tasteTags===null||dwellTags===null)return
    if (draft.id === null && draft.status === 'active' && !canViewInventoryCost && !inventoryCostIsAutomatic) {
      setNotice({ kind: 'error', text: '当前岗位不能查看或填写成本，不能直接创建在售商品；请先保存为停用，或由具备成本权限的员工完成上架。' })
      return
    }
    if (draft.productKind === 'single' && draft.inventoryControlMode === 'tracked' && draft.status === 'active') {
      if (draft.id === null) {
        setNotice({ kind: 'error', text: '新建跟踪库存商品请先保存为停用；完成配方和入库后，再切换为在售。' })
        return
      }
      if (needsRecipe) {
        setNotice({ kind: 'error', text: '请先保存库存扣减配方；没有配方的跟踪库存酒水不能切换为在售。' })
        return
      }
    }
    if (draft.productKind === 'bundle' && Object.keys(draft.componentQuantities).length === 0
      && draft.choiceGroups.length===0) {
      setNotice({ kind: 'error', text: '组合商品至少选择一个固定组成单品或必选组' })
      return
    }
    if (draft.id === null && draft.status === 'active' && !canManagePrice) {
      setNotice({ kind: 'error', text: '当前岗位没有标准售价权限。新商品请先保存为停用，或由具备定价权限的员工一次完成商品与售价配置。' })
      return
    }
    if (draft.id === null && draft.status === 'active' && priceAmount === null) {
      setNotice({ kind: 'error', text: '在售新商品必须同时填写标准售价；系统不会先创建未定价商品。' })
      return
    }
    const bundleComponents = Object.entries(draft.componentQuantities).map(([productId, quantity], index) => ({
      productId,
      quantity: readInteger(quantity, 1, 100) ?? 0,
      sortOrder: (index + 1) * 10,
      note: null,
    }))
    if (bundleComponents.some((component) => component.quantity === 0)) {
      setNotice({ kind: 'error', text: '组合商品数量必须为1至100' })
      return
    }
    const bundleChoiceGroups=draft.choiceGroups.map((group,index)=>({
      id:group.id,code:group.code.trim(),name:group.name.trim(),
      selectionCount:readInteger(group.selectionCount,1,20)??0,sortOrder:(index+1)*10,
      options:Object.entries(group.optionQuantities).map(([productId,quantity],optionIndex)=>({
        productId,quantity:readInteger(quantity,1,999)??0,sortOrder:(optionIndex+1)*10,
      })),
    }))
    if(bundleChoiceGroups.some((group)=>!group.code||!group.name||group.selectionCount<1
      ||group.options.length<group.selectionCount||group.options.some((option)=>option.quantity<1))){
      setNotice({ kind:'error',text:'请填写必选组编号和名称，并确保候选菜品不少于必选数量' })
      return
    }
    if(draft.status==='active'){
      for(const group of bundleChoiceGroups){
        const candidates=group.options.map((option)=>products.find((product)=>product.id===option.productId))
          .filter((product):product is CatalogProduct=>product!==undefined)
        const staticallyReady=(product:CatalogProduct,channel:string)=>product.status==='active'
          &&product.inventoryConfigurationComplete&&product.allowedChannels.includes(channel)
          &&(channel!=='guest_qr'||product.guestVisible)
        for(const channel of ['guest_qr','staff_assisted'].filter((channel)=>draft.allowedChannels.includes(channel))){
          if(candidates.filter((product)=>staticallyReady(product,channel)).length<group.selectionCount){
            setNotice({ kind:'error',text:`必选组“${group.name}”在${channel==='guest_qr'?'顾客点单':'员工协助点单'}渠道没有足够的已启用且配方完整菜品` })
            return
          }
        }
      }
    }
    const productSnapshot = sanitizeProductDisplaySnapshot({
      ...draft.snapshot,
      description: draft.description.trim(),
      tasteProfile: {acidity:draft.acidity===''?null:Number(draft.acidity),sweetness:draft.sweetness===''?null:Number(draft.sweetness)},
      imageUrl: draft.imageUrl.trim(),
      salesSpecificationType: draft.salesSpecificationType,
    })
    const currentPrice = draft.id === null
      ? null
      : products.find((product) => product.id === draft.id)?.standardPrice?.amountMinor ?? null
    const currentCost = draft.id === null
      ? null
      : products.find((product) => product.id === draft.id)?.costAmountMinor
    const costChanged = canViewInventoryCost && !inventoryCostIsAutomatic && costAmount !== undefined
      && (draft.id === null || currentCost === null || currentCost === undefined || currentCost !== costAmount)
    if (costChanged && draft.id !== null && draft.costChangeReason.trim().length < 2) {
      setEditorSection('basic')
      setNotice({ kind: 'error', text: '修改成本时请填写至少2个字的成本变更原因' })
      return
    }
    const standardPrice = canManagePrice && priceAmount !== null
      && (draft.id === null || currentPrice === null || Number(currentPrice) !== priceAmount)
      ? { amountMinor: priceAmount, currency: 'CNY', reason: draft.priceReason.trim() || '商品配置调整标准售价' }
      : undefined
    const payload = {
      ...(draft.id === null ? { code: draft.code.trim() } : {}),
      name: draft.name.trim(),
      categoryCode: draft.categoryCode.trim(),
      fulfillmentStation: draft.productKind === 'bundle' ? 'none' : draft.fulfillmentStation,
      productKind: draft.productKind,
      inventoryControlMode: draft.productKind === 'bundle' ? 'tracked' : draft.inventoryControlMode,
      bundleComponents: draft.productKind === 'bundle' ? bundleComponents : [],
      bundleChoiceGroups:draft.productKind==='bundle'?bundleChoiceGroups:[],
      productSnapshot,
      guestVisible: draft.guestVisible,
      visibleFrom:shanghaiInstant(draft.visibleFrom),visibleUntil:shanghaiInstant(draft.visibleUntil),
      searchText: draft.searchText.trim(),
      recommendationEnabled: draft.recommendationEnabled,
      recommendationMinGuests: minimum,
      recommendationMaxGuests: maximum,
      recommendationPriority: priority,
      recommendationSceneTags: sceneTags,
      recommendationIntentTags: intentTags,
      recommendationTasteTags: tasteTags,
      recommendationDwellTags: dwellTags,
      recommendationSingleWaveEligible: draft.recommendationSingleWaveEligible,
      recommendationExpectedPrepMinutes: prepMinutes,
      recommendationHoldMinutes: holdMinutes,
      recommendationUpgradeProductId: draft.recommendationUpgradeProductId || null,
      menuSortOrder: sortOrder,
      serviceWindow: draft.serviceWindow,
      availableFrom: draft.serviceWindow ? (draft.serviceWindow.saleEndMinute-draft.serviceWindow.saleStartMinute===1440 ? null : windowMinute(draft.serviceWindow.saleStartMinute)) : draft.availableFrom || null,
      availableUntil: draft.serviceWindow ? (draft.serviceWindow.saleEndMinute-draft.serviceWindow.saleStartMinute===1440 ? null : windowMinute(draft.serviceWindow.saleEndMinute)) : draft.availableUntil || null,
      allowedChannels: draft.allowedChannels,
      maxOrderQuantity,
      kdsPriority,
      fulfillmentSlaSeconds,
      ...(costChanged ? {
        costAmountMinor: costAmount,
        ...(draft.id === null ? {} : { costChangeReason: draft.costChangeReason.trim() }),
      } : {}),
      status: draft.status,
      ...(standardPrice === undefined ? {} : { standardPrice }),
    }

    setBusy(true)
    setNotice(null)
    try {
      const saved = draft.id === null
        ? await api.postEndpoint<CatalogProduct>('/api/catalog/products', payload, { idempotencyKey: operationKey('catalog-create') })
        : await api.patchEndpoint<CatalogProduct>(`/api/catalog/products/${draft.id}`, payload, { idempotencyKey: operationKey('catalog-update') })
      const snapshot = await load()
      const task = Symbol()
      imageChecks.current.set(saved.id,task)
      setImageIssues(current => {
        const next = {...current}
        delete next[saved.id]
        return next
      })
      const image = catalogImageSource(saved.productSnapshot)
      if (saved.guestVisible && saved.status==='active' && image) {
        void checkMenuImage(image).then(reason => {
          if (reason && imageChecks.current.get(saved.id)===task)
            setImageIssues(current=>({...current,[saved.id]:reason}))
        })
      }
      if (continueToRecipe && snapshot) {
        startEdit(saved, 'stock')
        setNotice({kind:'success',text:`${saved.name} 已建档，顾客当前不可见。选择原料并填写每份用量后保存配方。`})
        return
      }
      closeDraft()
      if (!snapshot) { setNotice({kind:'error', text:`${saved.name} 已保存，菜单回读失败，请重新读取商品。`}); return }
      setMenuFilter(snapshot.has(saved.id) ? 'visible' : 'hidden')
      setCategoryFilter(current => current ? saved.categoryCode : '')
      setSaleFilter('')
      setQuery('')
      setReturnId(saved.id)
      const guestItem = snapshot.get(saved.id)
      const outcome = guestItem ? `顾客可见 · ${guestItem.available ? '可扫码下单' : unavailableMenuLabel(guestItem.availabilityStatus)} · 菜单第 ${guestItem.position} 位`
        : `普通顾客扫码不可见 · ${hiddenMenuReason(saved, menuCategories)}`
      setNotice({ kind: 'success', text: `${saved.name} 已保存并从服务端读回 · ${outcome}` })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '商品配置未保存' })
      await load().catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }

  return <section className={`catalog-management ${isInventoryFlow ? 'is-inventory-flow ' : ''}${expanded ? 'is-expanded' : ''}`} aria-label={isInventoryFlow ? '酒水上架流程' : '商品与推荐配置'}>
    <button type="button" className="catalog-management-trigger" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
      <span><PackageOpen size={19} /><strong>{isInventoryFlow ? '扫码菜单' : '商品、售价与推荐'}</strong><small>{isInventoryFlow ? '普通顾客视角 · 点商品即可编辑' : '上架、搜索、人数范围、优先级、成本和组合'}</small></span>
      <span>{products.length > 0 ? `${products.length}项` : '经营配置'} <ChevronDown size={17} /></span>
    </button>
    {expanded && <div className="catalog-management-body">
      {phase === 'loading' && <p className="catalog-management-state"><LoaderCircle className="is-spinning" size={18} /> 正在读取商品</p>}
      {notice !== null && <p className={`catalog-management-notice is-${notice.kind}`} role="status">{notice.kind === 'success' && <Check size={17} />}{notice.text}</p>}
      {products.filter(product=>imageIssues[product.id]).map(product=><p key={product.id} className="catalog-management-notice is-error" role="status">{product.name} · {imageIssues[product.id]} <button type="button" onClick={()=>editMenuImage(product)}>更换图片</button></p>)}
      {phase === 'error' && <button type="button" onClick={() => void load()}>重新读取商品</button>}
      {phase === 'ready' && orderDraft && <ScanMenuOrderEditor items={orderDraft.items}
        onCancel={() => {setOrderDraft(null);void load()}} onSave={saveOrder}/>}
      {phase === 'ready' && !orderDraft && <>
        {!draft && <div className="catalog-management-tools"><input aria-label="搜索配置商品" placeholder="搜索商品名、编号或分类" value={query} onChange={(event) => setQuery(event.target.value)} /><button type="button" onClick={startCreate}><CirclePlus size={17} /> 新增商品</button><button type="button" className="catalog-reload" aria-label="刷新可售状态" onClick={() => void load()}><RefreshCw size={17}/></button></div>}
        {ticketsOpen && canEditTickets && <ActivityOperationsPanel api={api} auth={auth} ticketCatalog/>}
        {draft !== null && <form className="catalog-management-form" onInvalidCapture={event => {
            const input = event.target as HTMLElement
            const section = input.closest<HTMLElement>('[data-section]')?.dataset.section as EditorSection | undefined
            if (section) setEditorSection(section)
            for (let parent = input.parentElement; parent; parent = parent.parentElement) if (parent instanceof HTMLDetailsElement) parent.open = true
            requestAnimationFrame(() => input.focus())
          }} onSubmit={(event) => void save(event)}>
          <header><strong>{draft.id === null ? '新增商品' : `编辑 ${draft.name}`}</strong><span>{draft.id !== null && draft.productKind === 'bundle' && draft.status !== 'inactive' && <button type="button" onClick={() => { updateDraft('status', 'inactive'); setNotice(null) }}>标记停用（尚未保存）</button>}<button type="button" disabled={busy || recipeBusy} onClick={closeDraft}>取消</button></span></header>
          <div className="listing-preview" aria-label="本次商品设置">
            <div className="listing-photo">{draft.imageUrl ? <img src={draft.imageUrl} alt=""/> : <PackageOpen aria-hidden="true" size={23}/>}</div>
            <div><small>{menuCategories.find(c=>c.code===draft.categoryCode)?.displayName || '待选菜单分类'}</small><strong>{draft.name.trim() || '待填写商品名称'}</strong></div>
            <b>{draft.priceYuan.trim() ? '¥'+draft.priceYuan : '待定价'}</b>
            <p>{listingHint}</p>
          </div>
          <nav className="listing-editor-nav" aria-label="商品编辑内容">{editorSections.filter(([section]) => section !== 'stock' || trackedSingle || draft.productKind === 'bundle' || !!draft.id).map(([section,label]) =>
            <button type="button" key={section} aria-pressed={editorSection===section} onClick={() => showEditorSection(section)}>{section === 'stock' && !trackedSingle ? (draft.productKind === 'bundle' ? '套餐与库存' : '备货数量') : label}</button>)}</nav>
          <section className="catalog-form-grid listing-fields" data-section="basic" hidden={editorSection!=='basic'}>
            <label>商品名称<input required maxLength={160} value={draft.name} onChange={(event) => updateDraft('name', event.target.value)} /></label>
            <label>顾客菜单分类<select required value={draft.categoryCode} onChange={(event) => updateCategory(event.target.value)}>{!menuCategoryOptions.some((option) => option.code === draft.categoryCode) && <option value={draft.categoryCode}>{draft.categoryCode ? '当前分类（其他分类）' : '请选择菜单分类'}</option>}{menuCategoryOptions.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}</select></label>
            <label>标准售价<NumberInputWithUnit disabled={!canManagePrice} inputMode="decimal" unit="元" value={draft.priceYuan} onChange={(event) => updateDraft('priceYuan', event.target.value)} />{!canManagePrice && <small>当前岗位不能定价；不会在保存后尝试补写售价。</small>}</label>
            {draft.productKind === 'single' && draft.inventoryControlMode === 'not_managed' && (canViewInventoryCost
              ? <label>成本金额<NumberInputWithUnit inputMode="decimal" unit="元" value={draft.costYuan} onChange={e=>updateDraft('costYuan',e.target.value)}/><small>在售前填写每份成本。</small></label>
              : <p className="catalog-permission-note">当前账号没有成本权限。新商品可先保存为停用。</p>)}
            {canViewInventoryCost && draft.inventoryControlMode !== 'tracked' && draft.productKind !== 'bundle' && draft.id !== null && currentProduct !== null
              && moneyToMinor(draft.costYuan, true) !== currentProduct.costAmountMinor
              && <label className="catalog-wide">成本变更原因<input required minLength={2} maxLength={500} value={draft.costChangeReason} placeholder="例如：供应商进价调整，按本次采购单更新" onChange={(event) => updateDraft('costChangeReason', event.target.value)} /></label>}
            <label>商品类型<select value={draft.productKind} onChange={(event) => updateDraft('productKind', event.target.value as ProductKind)}><option value="single">单品</option><option value="bundle">组合商品</option></select></label>
            <label>销售规格<select disabled={draft.productKind === 'bundle'} value={draft.salesSpecificationType} onChange={(event) => updateDraft('salesSpecificationType', event.target.value as SalesSpecificationType)}>{salesSpecificationOptions.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}</select><small>配方决定每卖一份扣多少原料。</small></label>
            <label>库存方式<select disabled={draft.productKind === 'bundle'} value={draft.productKind === 'bundle' ? 'tracked' : draft.inventoryControlMode} onChange={(event) => updateDraft('inventoryControlMode', event.target.value as InventoryControlMode)}><option value="tracked">跟踪库存（酒水等）</option><option value="not_managed">暂不管理数量（小吃水果）</option></select></label>
            <label>出品岗位<select disabled={draft.productKind === 'bundle'} value={draft.productKind === 'bundle' ? 'none' : draft.fulfillmentStation} onChange={(event) => updateDraft('fulfillmentStation', event.target.value as FulfillmentStation)}><option value="bar">吧台</option><option value="kitchen">后厨</option><option value="cashier">收银</option><option value="none">无需出品</option></select></label>
            {draft.id !== null && draft.productKind === 'single' && draft.inventoryControlMode === 'tracked' && (draft.salesSpecificationType === 'whole_bottle' || draft.salesSpecificationType === 'glass') && <div className="catalog-wide catalog-sales-companion"><strong>整瓶与单杯共用库存</strong><small>两种销售形态必须各自有商品、售价和配方，才能按不同用量正确扣减同一物料。</small><button type="button" onClick={() => startSalesCompanion(draft.salesSpecificationType === 'whole_bottle' ? 'glass' : 'whole_bottle')}>新建{draft.salesSpecificationType === 'whole_bottle' ? '单杯' : '整瓶'}版本</button></div>}
            <details className="listing-options catalog-wide listing-media"><summary>商品编号、图片与文案</summary><div className="catalog-form-grid">
            <label>商品编号<input required disabled={draft.id !== null} pattern="[A-Za-z0-9][A-Za-z0-9_.-]{0,63}" value={draft.code} onChange={(event) => updateDraft('code', event.target.value)} /></label>
              <label className="catalog-wide">商品文案<input maxLength={1000} value={draft.description} onChange={(event) => updateDraft('description', event.target.value)} /></label>
              {draft.description.trim() && <details className="catalog-wide"><summary>配料与商品文案翻译</summary>
                <p>常见配料自动翻译。新配方或专属文案可在这里补充。</p>
                {Object.entries(menuLanguages).map(([code,label])=>{
                  const source=draft.description.trim()
                  const translations=menuDescriptionTranslations(draft.snapshot.menuDescriptionI18n,source)
                  return <label key={code}>{label}<textarea maxLength={1000} value={translations[code] || ''} onChange={e=>updateDraft('snapshot',{...draft.snapshot,menuDescriptionI18n:{source,translations:{...translations,[code]:e.target.value}}})}/></label>
                })}
              </details>}
              <label>酸度<select value={draft.acidity} onChange={event=>updateDraft('acidity',event.target.value)}><option value="">未评价</option>{[0,1,2,3,4,5].map(level=><option key={level} value={level}>{level}/5</option>)}</select></label>
              <label>甜度<select value={draft.sweetness} onChange={event=>updateDraft('sweetness',event.target.value)}><option value="">未评价</option>{[0,1,2,3,4,5].map(level=><option key={level} value={level}>{level}/5</option>)}</select></label>
              <small className="catalog-wide">门店感官评分：0最低、5最高；未评价留空，不代表零。不是糖含量或酸碱度检测值。</small>
              <label className="catalog-wide">菜单图片<select value={menuImageOptions.some((option) => option.url === draft.imageUrl) ? draft.imageUrl : ''} onChange={(event) => updateDraft('imageUrl', event.target.value)}><option value="">从下方图片库选择或暂不设置</option>{menuImageOptions.map((option) => <option value={option.url} key={option.url}>{option.label}</option>)}</select></label>
              <label className="catalog-wide">已选图片<input readOnly value={draft.imageUrl} placeholder="请选择受控菜单素材，或从下方图片库上传（单张不超过 200KB）" /></label>
              <div className="catalog-wide">{auth.permissions.includes('media.asset.menu.manage') ? <MediaAssetPicker api={api} purpose="menu" value={draft.imageUrl} onChange={(imageUrl) => updateDraft('imageUrl', imageUrl)} label="上传或选择菜单图片" /> : <small>可选择上方已有菜单图片；上传新图片需商品图片管理权限。</small>}</div>
            </div></details>
            <details className="listing-options catalog-wide"><summary>推荐、搜索与出品设置</summary><div className="catalog-form-grid">
            <label>搜索文本<input maxLength={4000} value={draft.searchText} onChange={(event) => updateDraft('searchText', event.target.value)} /></label>
            <label>推荐最少人数<NumberInputWithUnit inputMode="numeric" unit="人" value={draft.recommendationMinGuests} onChange={(event) => updateDraft('recommendationMinGuests', event.target.value)} /></label>
            <label>推荐最多人数<NumberInputWithUnit inputMode="numeric" unit="人" value={draft.recommendationMaxGuests} onChange={(event) => updateDraft('recommendationMaxGuests', event.target.value)} /></label>
            <label>推荐优先级<NumberInputWithUnit inputMode="numeric" unit="级" value={draft.recommendationPriority} onChange={(event) => updateDraft('recommendationPriority', event.target.value)} /></label>
            <label className="catalog-check"><input type="checkbox" checked={draft.recommendationEnabled} onChange={(event) => updateDraft('recommendationEnabled', event.target.checked)} />参与商品推荐</label>
            <button type="button" className="catalog-advanced-toggle catalog-wide" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((value) => !value)}>{showAdvanced ? '收起更多设置' : '更多推荐与出品设置'}<ChevronDown size={17} /></button>
            {showAdvanced && <>

              <label>单笔最大数量<NumberInputWithUnit inputMode="numeric" min={1} max={9999} unit="份/单" value={draft.maxOrderQuantity} onChange={(event) => updateDraft('maxOrderQuantity', event.target.value)} /></label>
              <label>KDS优先级<NumberInputWithUnit inputMode="numeric" min={0} max={1000} unit="级" value={draft.kdsPriority} onChange={(event) => updateDraft('kdsPriority', event.target.value)} /></label>
              <label>出品时限<NumberInputWithUnit inputMode="numeric" min={30} max={14400} unit="秒" placeholder="按岗位默认" value={draft.fulfillmentSlaSeconds} onChange={(event) => updateDraft('fulfillmentSlaSeconds', event.target.value)} /></label>
              <label>预计准备<NumberInputWithUnit inputMode="numeric" min={0} max={240} unit="分钟" value={draft.recommendationExpectedPrepMinutes} onChange={(event) => updateDraft('recommendationExpectedPrepMinutes', event.target.value)} /></label>
              <label>推荐保留<NumberInputWithUnit inputMode="numeric" min={0} max={240} unit="分钟" value={draft.recommendationHoldMinutes} onChange={(event) => updateDraft('recommendationHoldMinutes', event.target.value)} /></label>
              <label>升级推荐商品<select value={draft.recommendationUpgradeProductId} onChange={(event) => updateDraft('recommendationUpgradeProductId', event.target.value)}><option value="">无</option>{products.filter((product) => product.id !== draft.id).map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>
              <label className="catalog-wide">场景标签（英文逗号分隔）<input value={draft.recommendationSceneTags} placeholder="date,friends,celebration" onChange={(event) => updateDraft('recommendationSceneTags', event.target.value)} /></label>
              <label>意图标签<input value={draft.recommendationIntentTags} placeholder="relaxed,energetic" onChange={(event) => updateDraft('recommendationIntentTags', event.target.value)} /></label>
              <label>口味标签<input value={draft.recommendationTasteTags} placeholder="refreshing,layered" onChange={(event) => updateDraft('recommendationTasteTags', event.target.value)} /></label>
              <fieldset><legend>客人预计停留</legend>{([['one_set','听一场演出'],['stay_longer','多待一会'],['no_rush','不限时间']] as const).map(([code,label])=><label key={code}><input type="checkbox" checked={draft.recommendationDwellTags.split(',').includes(code)} onChange={event=>updateDraft('recommendationDwellTags',(event.target.checked?[...new Set([...draft.recommendationDwellTags.split(',').filter(Boolean),code])]:draft.recommendationDwellTags.split(',').filter(value=>value!==code)).join(','))}/>{label}</label>)}</fieldset>
              <label className="catalog-check"><input type="checkbox" checked={draft.recommendationSingleWaveEligible} onChange={(event) => updateDraft('recommendationSingleWaveEligible', event.target.checked)} />可一次出齐</label>
            </>}
            {canConfigurePerformancePhase && draft.id === null && <p className="catalog-performance-phase-note catalog-wide">请先创建商品，再配置适用演出阶段；新商品默认不受阶段限制。</p>}
            {canConfigurePerformancePhase && draft.id !== null && <section className="catalog-performance-phase catalog-wide" aria-label="商品适用演出阶段">
              <header><div><strong>适用演出阶段</strong><small>只在所选演出阶段提供；不选择则不限阶段。</small></div><em>{performancePhaseCodes.length === 0 ? '不限阶段' : `已选 ${performancePhaseCodes.length} 项`}</em></header>
              {performancePhaseState === 'loading' && <p><LoaderCircle className="is-spinning" size={17} /> 正在读取当前配置</p>}
              {performancePhaseState === 'error' && <button type="button" onClick={() => void loadProductPerformancePhases(draft.id!)}>重新读取阶段配置</button>}
              {performancePhaseState === 'ready' && <>
                <div className="catalog-performance-phase-options">{performancePhaseOptions.map((option) => <label key={option.code}><input type="checkbox" checked={performancePhaseCodes.includes(option.code)} onChange={() => togglePerformancePhase(option.code)} /><span>{option.label}</span></label>)}</div>
                {performancePhaseDirty && <p>阶段选择有未保存修改，请先单独保存或恢复后再保存商品资料。</p>}
                <label>配置原因<input minLength={2} maxLength={240} value={performancePhaseReason} placeholder={performancePhaseCodes.length === 0 ? '例如：取消阶段限制，恢复全时段推荐' : '例如：仅在乐队现场与中场推荐'} onChange={(event) => setPerformancePhaseReason(event.target.value)} /></label>
                <button type="button" disabled={performancePhaseBusy || performancePhaseReason.trim().length < 2} onClick={() => void savePerformancePhases()}>{performancePhaseBusy ? '保存中' : '单独保存阶段配置'}</button>
              </>}
            </section>}
            </div></details>
          </section>
          <section className="catalog-form-grid listing-fields" data-section="stock" hidden={editorSection!=='stock'}>
            {draft.id && canManageProduct && <ProductSaleQuantityEditor key={draft.id} api={api} productId={draft.id} onSaved={async () => { await load() }} />}
            {canViewInventoryCost && (draft.inventoryControlMode === 'tracked' || draft.productKind === 'bundle')
              && <p className="catalog-permission-note">{draft.productKind === 'bundle'
                ? '套餐成本由固定组成和客人实际选择的单品成本计算，日常不在商品页手填；成交后按实际选择冻结成本。'
                : `库存成本由已确认收货、库存加权成本和正式配方自动计算；日常不在商品页手填。当前状态：${currentProduct?.costAmountMinor == null ? '待补成本' : `¥${minorToYuan(currentProduct.costAmountMinor)}/份`}。`}</p>}
            {draftBundleEconomics !== null && <section className={`catalog-bundle-economics catalog-wide${draftBundleEconomics.minimumGrossProfitMinor !== null && draftBundleEconomics.minimumGrossProfitMinor <= 0 ? ' is-risk' : ''}`} aria-label="套餐成本与最低毛利预览">
              <header><div><strong>套餐成本与最低毛利</strong><small>覆盖全部已配置候选项；临时售罄的选项恢复供应后仍可能被选择，因此也计入区间。</small></div><em>{draftBundleEconomics.costRange.status === 'complete' ? '已核算' : '待补数据'}</em></header>
              {draftBundleEconomics.costRange.status === 'complete'
                ? <><div className="catalog-bundle-economics__metrics"><span><small>每份成本</small><strong>{formatCostRange(draftBundleEconomics.costRange.minimumCostMinor!, draftBundleEconomics.costRange.maximumCostMinor!)}</strong></span><span><small>最低毛利</small><strong>{draftBundleEconomics.minimumGrossProfitMinor === null ? '售价待填' : formatSignedYuan(draftBundleEconomics.minimumGrossProfitMinor)}</strong></span><span><small>最低毛利率</small><strong>{draftBundleEconomics.minimumMarginBasisPoints === null ? '售价待填' : formatBasisPoints(draftBundleEconomics.minimumMarginBasisPoints)}</strong></span></div><p>最低毛利按成本最高的合法选择计算；实际订单会按客人逐份选择重新计算，不使用套餐平均成本。</p></>
                : <p>{draftBundleEconomics.costRange.status === 'cost_incomplete'
                  ? `以下候选或固定商品成本待补：${draftBundleEconomics.costRange.missingProductIds.map((productId) => products.find((product) => product.id === productId)?.name ?? productId).join('、')}。系统不会用零成本推算毛利。`
                  : '请补齐固定组成、必选数量和候选数量，完成后才会显示可信成本区间。'}</p>}
            </section>}

            {canManageInventory && draft.productKind === 'single' && draft.inventoryControlMode === 'tracked' && <section className="catalog-recipe catalog-wide" aria-label="商品库存配方">
              <header><div><strong>库存扣减配方</strong><small>订单出品时按此配方扣减真实物料；小吃水果选择“暂不管理数量”即可跳过。</small></div><em>{recipeVersion === null ? '尚未配置' : `第 ${recipeVersion} 版`}</em></header>
              {draft.id === null && <p>先保存商品资料，接下来选择原料和每份用量。</p>}
              {draft.id !== null && recipeState === 'loading' && <p><LoaderCircle className="is-spinning" size={17} /> 正在读取库存物料与当前配方</p>}
              {draft.id !== null && recipeState === 'error' && <button type="button" onClick={() => void loadRecipeEditor(draft.id!)}>重新读取库存配方</button>}
              {draft.id !== null && recipeState === 'ready' && <>
                {onCreateRecipeItem && <button type="button" disabled={recipeBusy} onClick={() => onCreateRecipeItem(draft.id!)}>新建原料并加入配方</button>}
                <label>每份配方产出数量<NumberInputWithUnit inputMode="numeric" min={1} max={1000} unit="份" value={recipeYield} onChange={(event) => {setRecipeDirty(true);setRecipeYield(event.target.value)}} /></label>
                {inventoryItems.length === 0
                  ? <p>当前还没有库存物料。请先在“库存与瓶存”中扫码或手工建立物料，再回来配置配方。</p>
                  : <><label>找配方原料<input type="search" value={recipeSearch} placeholder="输入原料名或 SKU" onChange={e=>setRecipeSearch(e.target.value)}/></label><label>按原料品类筛选<select value={recipeCategoryFilter} onChange={(event) => setRecipeCategoryFilter(event.target.value)}><option value="">全部原料</option>{recipeCategories.map((category) => <option key={category} value={category}>{inventoryCategoryLabel(category)}</option>)}</select><small>已选原料不会因筛选而丢失；可切换品类继续添加。</small></label><div className="catalog-recipe-items">{visibleRecipeItems.map((item) => {
                    const component = recipeComponents[item.id]
                    const requiresMigration = requiresMillilitreInventoryMigration(item.categoryCode, item.baseUnit)
                    return <article key={item.id} className={component === undefined ? '' : 'is-selected'}>
                      <label><input type="checkbox" checked={component !== undefined} onChange={() => toggleRecipeComponent(item.id)} /><span><strong>{item.name}</strong><small>{inventoryCategoryLabel(item.categoryCode)} · {item.sku} · 员工录入 {inventoryUnitLabel(inventoryEmployeeUnit(item.categoryCode, item.baseUnit))}{requiresMigration ? '（历史瓶数自动换算）' : ''}</small></span></label>
                      {component !== undefined && <div><label>每份用量<NumberInputWithUnit inputMode="decimal" unit={inventoryUnitLabel(inventoryEmployeeUnit(item.categoryCode, item.baseUnit))} value={component.quantity} onChange={(event) => updateRecipeComponent(item.id, 'quantity', event.target.value)} /></label><label>预计损耗<NumberInputWithUnit inputMode="decimal" unit={inventoryUnitLabel(inventoryEmployeeUnit(item.categoryCode, item.baseUnit))} value={component.expectedWasteQuantity} onChange={(event) => updateRecipeComponent(item.id, 'expectedWasteQuantity', event.target.value)} /></label></div>}
                    </article>
                  })}</div>{visibleRecipeItems.length === 0 && <p>没有符合条件的原料，请调整名称或品类。</p>}</>}
                <button type="button" className="listing-recipe-save" disabled={recipeBusy || inventoryItems.length === 0}
                  onClick={() => {if (recipeDirty || recipeVersion === null) void saveRecipe(); else setEditorSection('sale')}}>
                  {recipeBusy ? '正在保存配方' : recipeDirty || recipeVersion === null ? '保存配方并继续上架' : '继续上架设置'}
                </button>
                {canViewInventoryCost && recipeCost !== null && <section className="catalog-recipe-cost" aria-label="配方成本核算">
                  <header><div><strong>配方成本核算</strong><small>只读取已确认收货形成的移动加权库存成本。保存配方或确认收货后，系统会自动更新当前成本；历史订单不会改写。</small></div><em>{recipeCost.costAmountMinor === null ? '待补成本' : `¥${minorToYuan(recipeCost.costAmountMinor)}/份`}</em></header>
                  {recipeCost.costAmountMinor === null
                    ? <p>以下物料成本待补或待核对：{recipeCost.components.filter((component) => component.componentCostMinor === null).map((component) => component.itemName).join('、')}。请在库存页核对原料的收货数量与采购总额；历史成本更正需要独立授权。补齐后重新核算，套餐上架仍需通过成本校验。</p>
                    : <div className="catalog-recipe-cost-lines">{recipeCost.components.map((component) => <span key={component.inventoryItemId}>{component.itemName} · {component.componentCostMinor === null ? '待补成本' : `¥${minorToYuan(component.componentCostMinor)}`}</span>)}</div>}
                  {onOpenInventoryCost && auth.permissions.includes('inventory.cost.correct') && recipeCost.components.filter(component=>component.componentCostMinor===null).map(component=><button type="button" key={component.inventoryItemId} onClick={()=>onOpenInventoryCost(component.inventoryItemId)}>核对 {component.itemName} 的库存成本</button>)}
                </section>}
              </>}
            </section>}
            {!canManageInventory && draft.productKind === 'single' && draft.inventoryControlMode === 'tracked' && <section className="catalog-recipe catalog-wide" aria-label="商品库存配方权限说明">
              <header><div><strong>库存扣减配方</strong><small>该商品需要配方才能按真实物料扣减和通过小程序可售校验。</small></div><em>需要授权</em></header>
              <p>当前账号没有“库存管理”权限，因此不能查看或调整配方。请由管理员分配库存管理权限，或请有该权限的同事完成配置；商品资料入口仍可正常使用。</p>
            </section>}
          {draft.productKind === 'bundle' && <section className="catalog-components"><strong>组合内容</strong><div>{singleProducts.map((product) => <label key={product.id} className={product.id in draft.componentQuantities ? 'is-selected' : ''}><input type="checkbox" checked={product.id in draft.componentQuantities} onChange={() => toggleComponent(product.id)} /><span>{product.name}</span>{product.id in draft.componentQuantities && <NumberInputWithUnit aria-label={`${product.name}数量`} inputMode="numeric" unit="份" value={draft.componentQuantities[product.id]} onChange={(event) => updateDraft('componentQuantities', { ...draft.componentQuantities, [product.id]: event.target.value })} />}</label>)}</div></section>}
          {draft.productKind==='bundle'&&<section className="catalog-components catalog-choice-groups"><header><div><strong>客人必选项</strong><small>例如“任选一款鸡尾酒”；客人未选完时不能加入购物车，所选具体菜品会进入出品。</small></div><button type="button" onClick={addChoiceGroup}><CirclePlus size={16}/>新增必选组</button></header><div className="catalog-choice-filters"><input type="search" value={choiceProductQuery} onChange={(event)=>setChoiceProductQuery(event.target.value)} placeholder="搜索菜品名、编号或分类" aria-label="搜索套餐候选菜品"/><select value={choiceProductCategory} onChange={(event)=>setChoiceProductCategory(event.target.value)} aria-label="按分类筛选套餐候选菜品"><option value="">全部分类</option>{menuCategoryOptions.map((category)=><option key={category.code} value={category.code}>{category.label}</option>)}</select><select value={choiceProductStatus} onChange={(event)=>setChoiceProductStatus(event.target.value as 'all'|'active'|'ready')} aria-label="按状态筛选套餐候选菜品"><option value="all">全部状态</option><option value="active">仅已启用</option><option value="ready">仅配方完整</option></select></div>{draft.choiceGroups.map((group,groupIndex)=><article key={group.id??`${group.code}-${groupIndex}`} className="catalog-choice-group"><div className="catalog-choice-group__head"><label>组编号<input required pattern="[A-Za-z0-9][A-Za-z0-9_.-]{0,63}" value={group.code} onChange={(event)=>updateChoiceGroup(groupIndex,{ code:event.target.value })}/></label><label>客人看到的提示<input required maxLength={80} value={group.name} onChange={(event)=>updateChoiceGroup(groupIndex,{ name:event.target.value })}/></label><label>必须选择<NumberInputWithUnit inputMode="numeric" min={1} max={20} unit="款" value={group.selectionCount} onChange={(event)=>updateChoiceGroup(groupIndex,{ selectionCount:event.target.value })}/></label><button type="button" onClick={()=>updateDraft('choiceGroups',draft.choiceGroups.filter((_,index)=>index!==groupIndex))}>删除本组</button></div><div>{singleProducts.filter((product)=>product.id in group.optionQuantities||choiceCandidateMatches(product)).map((product)=><label key={product.id} className={product.id in group.optionQuantities?'is-selected':''}><input type="checkbox" checked={product.id in group.optionQuantities} onChange={()=>toggleChoiceOption(groupIndex,product.id)}/><span>{product.name}<small>{product.categoryCode} · {statusLabel(product.status)} · {product.allowedChannels.includes('staff_assisted')?'可协助点单':'不可协助点单'} · {product.guestVisible&&product.allowedChannels.includes('guest_qr')?'顾客可见':'顾客不可见'} · {product.inventoryConfigurationComplete?'配方完整':'配方待补'} · {product.inventoryAvailable?'当前有库存':'当前库存不足'}</small></span>{product.id in group.optionQuantities&&<NumberInputWithUnit aria-label={`${product.name}每次选择包含数量`} inputMode="numeric" unit="份" value={group.optionQuantities[product.id]} onChange={(event)=>updateChoiceGroup(groupIndex,{ optionQuantities:{ ...group.optionQuantities,[product.id]:event.target.value } })}/>}</label>)}</div></article>)}</section>}
          </section>
          <section className="catalog-form-grid listing-fields" data-section="sale" hidden={editorSection!=='sale'}>
            {(!draft.guestVisible || draft.status !== 'active' || !draft.allowedChannels.includes('guest_qr')) &&
              <button className="listing-publish-choice catalog-wide" type="button" disabled={needsRecipe || (draft.id === null && (!canManagePrice || (draft.productKind === 'single' && !canViewInventoryCost)))} onClick={prepareScanListing}>设为在售并开放顾客扫码</button>}
            <label>销售状态<select value={draft.status} onChange={(event) => updateDraft('status', event.target.value as ProductStatus)}><option value="active" disabled={needsRecipe}>在售</option><option value="sold_out">售罄</option><option value="inactive">停用</option></select><small>保存后生效，并显示普通顾客当前能否看到和下单。</small></label>
            <label className="catalog-check"><input type="checkbox" checked={draft.guestVisible} onChange={(event) => updateDraft('guestVisible', event.target.checked)} />顾客菜单可见</label>
              <label>菜单排序<NumberInputWithUnit inputMode="numeric" min={0} max={100000} unit="序号" value={draft.sortOrder} onChange={(event) => updateDraft('sortOrder', event.target.value)} /><small>同一可售层级内，序号小的排在前面。</small></label>
            <ServiceWindowFields value={draft.serviceWindow} initialWindow={scheduleFromLegacy(draft.availableFrom, draft.availableUntil)}
              onChange={value => setDraft(current => current && {...current, serviceWindow:value, availableFrom:'', availableUntil:''})}/>
            {!draft.serviceWindow && <small className="catalog-wide">顾客看得见 · 依菜单展示日期　顾客能下单 · {draft.availableFrom && draft.availableUntil ? `${draft.availableFrom} 至 ${draft.availableUntil}` : '全天'}</small>}
            <details><summary>菜单展示起止日期（北京时间，选填）</summary>
              <label>开始<input type="datetime-local" value={draft.visibleFrom} onChange={e=>updateDraft('visibleFrom',e.target.value)}/></label>
              <label>结束<input type="datetime-local" value={draft.visibleUntil} onChange={e=>updateDraft('visibleUntil',e.target.value)}/></label></details>
              <fieldset className="catalog-wide"><legend>允许下单渠道</legend>{[['guest_qr', '顾客扫码'], ['staff_assisted', '员工协助'], ['cashier', '收银'], ['reservation', '预约'], ['integration', '系统接入']].map(([value, label]) => <label className="catalog-check" key={value}><input type="checkbox" checked={draft.allowedChannels.includes(value)} onChange={() => updateDraft('allowedChannels', draft.allowedChannels.includes(value) ? draft.allowedChannels.filter((item) => item !== value) : [...draft.allowedChannels, value])} />{label}</label>)}</fieldset>
            {canManagePrice && <label className="catalog-wide">调价原因<input maxLength={500} value={draft.priceReason} onChange={(event) => updateDraft('priceReason', event.target.value)} /></label>}
            {currentProduct && isInventoryFlow && <details className="listing-options catalog-wide"><summary>已保存商品的可售检查</summary>
            {isInventoryFlow && <section className={`catalog-sale-readiness catalog-wide${currentSaleBlockers.length === 0 && currentProduct !== null ? ' is-ready' : ''}`} aria-label="酒水小程序可售检查"><header><div><strong>已保存的扫码菜单状态</strong><small>{draft.id === null ? '新酒水先保存为停用；保存后可配置配方并读取真实可售状态。' : currentSaleBlockers.length === 0 ? '该商品已通过当前的售价、配方、库存和小程序菜单校验。' : '请按以下提示完成；保存商品状态不等于顾客已经可以下单。'}</small></div><em>{draft.id === null ? '待建档' : currentSaleBlockers.length === 0 ? '小程序可售' : '待完成'}</em></header>{currentProduct !== null && currentSaleBlockers.length > 0 && <ul>{currentSaleBlockers.map((item) => <li key={item}>{item}</li>)}</ul>}</section>}
            </details>}
          </section>
          {draft.id === null && !trackedSingle && canManagePrice && (draft.productKind === 'bundle' || canViewInventoryCost) && editorSection === 'basic' &&
            <button type="button" className="listing-next" onClick={prepareScanListing}>准备扫码上架</button>}
          {!(editorSection === 'stock' && draft.id && trackedSingle && canManageInventory) && <button type="submit" className="catalog-save" disabled={busy || recipeBusy || performancePhaseDirty}>{busy ? <LoaderCircle className="is-spinning" size={18} /> : <Check size={18} />}{performancePhaseDirty ? '请先处理阶段配置' : saveLabel}</button>}
        </form>}
        <details hidden={draft !== null} className="catalog-extra-tools"><summary>菜单分类、图片与时段预览</summary>
          {canEditTickets && <button type="button" aria-expanded={ticketsOpen} onClick={()=>setTicketsOpen(v=>!v)}>门票上架</button>}
        <details><summary>预览指定时段的扫码菜单</summary><label>门店日期与时间<input type="datetime-local" value={previewAt} onChange={e=>setPreviewAt(e.target.value)}/></label>
          {previewAt&&<MenuTimePreview at={previewAt} products={products} categories={menuCategories}/>}
        </details>
        {isInventoryFlow && <details><summary>查看入库与上架步骤</summary><section className="catalog-selling-flow" aria-label="酒水上架步骤说明"><header><strong>第 2 步：选择销售规格并配置配方</strong><small>选择整瓶、单杯、Shot、鸡尾酒或自定义规格，保存售价与真实扣减配方，再回到入库卡生成发布预览。</small></header><ol><li><b>2</b><span><strong>销售规格</strong><small>同一库存物料可被多个销售规格共同引用。</small></span></li><li><b>3</b><span><strong>生成完整预览</strong><small>配置每份用量、损耗、售价和渠道。</small></span></li><li><b>4</b><span><strong>确认入库并发布</strong><small>核对本次成本后，确认入库并上架</small></span></li></ol><p>“在售”仅是商品状态；顾客可点还要通过配方和实时库存校验，系统不会因方便操作而跳过。</p></section></details>}
        <MenuImageAudit products={products} edit={editMenuImage}/>
        <section className="catalog-menu-categories" aria-label="顾客菜单分类">
          <header><div><strong>顾客菜单分类</strong><small>一级入口和二级分类都在这里配置；小程序只显示名称、顺序和可见性，不再把内部分类编号给顾客看。</small></div><button type="button" onClick={startCreateCategory}><CirclePlus size={16} /> 新增分类</button></header>
          {categoryDraft !== null && <form className="catalog-menu-category-form" onSubmit={(event) => void saveMenuCategory(event)}>
            <strong>{categoryDraft.id === null ? '新增菜单分类' : `编辑 ${categoryDraft.displayName}`}</strong>
            <label>分类编号<input required disabled={categoryDraft.id !== null} pattern="[A-Za-z0-9][A-Za-z0-9_.-]{0,63}" value={categoryDraft.code} placeholder="例如 cocktail" onChange={(event) => setCategoryDraft((current) => current === null ? null : { ...current, code: event.target.value })} /></label>
            <label>顾客显示名称<input required maxLength={32} value={categoryDraft.displayName} placeholder="例如 鸡尾酒" onChange={(event) => setCategoryDraft((current) => current === null ? null : { ...current, displayName: event.target.value })} /></label>
            <details className="catalog-wide"><summary>按钮短名与外语名称</summary>
              {Object.entries({zh:'中文短名',en:'English',ja:'日本語',ko:'한국어',fr:'Français',de:'Deutsch',ru:'Русский'}).map(([locale,label]) => <label key={locale}>{label}<input maxLength={64} value={categoryDraft.buttonLabels[locale] ?? ''} placeholder="留空使用原名称或已有翻译" onChange={event => setCategoryDraft({...categoryDraft,buttonLabels:{...categoryDraft.buttonLabels,[locale]:event.target.value}})}/></label>)}
            </details>
            <label>上级分类<select value={categoryDraft.parentCode} onChange={(event) => setCategoryDraft((current) => current === null ? null : { ...current, parentCode: event.target.value })}><option value="">作为一级分类</option>{menuCategories.filter((item) => item.parentCode === null && item.code !== categoryDraft.code).map((item) => <option key={item.code} value={item.code}>{item.displayName}</option>)}</select></label>
            <label>菜单排序<NumberInputWithUnit inputMode="numeric" min={0} max={100000} unit="序号" value={categoryDraft.sortOrder} onChange={(event) => setCategoryDraft((current) => current === null ? null : { ...current, sortOrder: event.target.value })} /></label>
            <label className="catalog-check"><input type="checkbox" checked={categoryDraft.guestVisible} onChange={(event) => setCategoryDraft((current) => current === null ? null : { ...current, guestVisible: event.target.checked })} />顾客菜单可见</label>
            <details><summary>对客可见时间</summary>{(['visibleFrom','visibleUntil'] as const).map(key=><label key={key}>{key==='visibleFrom'?'开始':'结束'}<input type="datetime-local" value={categoryDraft[key]} onChange={event=>setCategoryDraft({...categoryDraft,[key]:event.target.value})}/></label>)}</details>
            <div className="catalog-menu-category-form__actions"><button type="button" onClick={() => setCategoryDraft(null)}>取消</button><button type="submit" disabled={categoryBusy}>{categoryBusy ? '保存中' : '保存分类'}</button></div>
          </form>}
          {menuCategories.length === 0
            ? <p>还没有菜单分类。请先创建一级分类，再为“酒水”等一级分类添加二级分类。</p>
            : <div className="catalog-menu-category-list">{menuCategories.map((category) => <article key={category.id} className={category.parentCode === null ? 'is-root' : 'is-child'}><div><strong>{category.parentCode === null ? category.displayName : `└ ${category.displayName}`}</strong><small>{category.code} · 排序 {category.sortOrder} · {category.productCount} 个商品 · {category.guestVisible ? '顾客可见' : '顾客隐藏'}</small></div><button type="button" onClick={() => startEditCategory(category)}><Pencil size={15} /> 编辑</button></article>)}</div>}
        </section>
        </details>
        {!draft && <>
        <div className="catalog-menu-tabs" aria-label="菜单展示范围">{([['visible','顾客可见',scanMenu.size],['hidden','顾客不可见',products.filter(p => !scanMenu.has(p.id)).length],['','全部',products.length]] as const).map(([value,label,count]) =>
          <button key={label} type="button" aria-pressed={menuFilter === value} onClick={() => {setMenuFilter(value);setReturnId(null)}}>{label} <b>{count}</b></button>)}</div>
        <div className="catalog-status-filters">
          <label>菜单分类<select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}><option value="">全部分类</option>{[...new Set(products.map(p => p.categoryCode))].map(code => <option key={code} value={code}>{menuCategoryOptions.find(c => c.code === code)?.label ?? scanMenu.get(products.find(p => p.categoryCode === code)!.id)?.categoryName ?? code}</option>)}</select></label>
          <label>筛选销售状态<select value={saleFilter} onChange={e => setSaleFilter(e.target.value as ProductStatus | '')}><option value="">全部销售状态</option><option value="active">在售</option><option value="sold_out">售罄</option><option value="inactive">停用</option></select></label>
        </div>
        <div className="catalog-results-heading"><p className="catalog-result-count" role="status">{visibleProducts.length} 款商品{(saleFilter || categoryFilter || query) && <button type="button" onClick={() => {setSaleFilter(''); setCategoryFilter(''); setQuery('')}}>清除筛选</button>}</p>
          {canManageProduct && menuFilter === 'visible' && menuRevision && visibleProducts.some((p,i) => i>0 && scanMenu.get(p.id)?.tier === scanMenu.get(visibleProducts[i-1]!.id)?.tier)
            && <button className="scan-order-entry" type="button" onClick={startOrderEdit}>调整顺序</button>}
        </div>
        <div className="catalog-management-list">{visibleProducts.map(product => {
          const item = scanMenu.get(product.id)
          const hiddenReason = item ? null : hiddenMenuReason(product, menuCategories)
          const photo = item?.imageUrl || catalogImageSource(product.productSnapshot)
          const saleBlockers = sellingBlockers(product)
          const blockers = [...new Set([...(hiddenReason ? [hiddenReason] : []), ...saleBlockers])]
          const category = menuCategoryOptions.find(option => option.code === product.categoryCode)?.label ?? '其他分类'
          return <article key={product.id} id={'catalog-product-' + product.id} className={`catalog-status-card ${returnId === product.id ? 'is-returned' : ''}`}>
            <div className="catalog-product-photo">{photo ? <img loading="lazy" src={photo} alt="" /> : <PackageOpen aria-hidden="true" size={24}/>}</div>
            <div><button className="catalog-product-name" type="button" onClick={() => startEdit(product)}>{product.name}</button>
            <span>{item?.categoryName ?? category} · 菜单序号 {product.menuSortOrder}</span>
            <div className="catalog-status-pair">
              <b data-tone={product.status}>{statusLabel(product.status)}</b>
              <b data-tone={item ? 'visible' : 'hidden'}>{hiddenReason === null ? '顾客可见' : '顾客不可见'}</b>
            </div>
            {product.serviceWindow && <small>展示 {dailyWindowText(product.serviceWindow.visibleStartMinute, product.serviceWindow.visibleEndMinute)}<br/>下单 {dailyWindowText(product.serviceWindow.saleStartMinute, product.serviceWindow.saleEndMinute)}</small>}
            {hiddenReason && <small>{hiddenReason}</small>}
            {item && <small>扫码菜单第 {item.position} 位 · {item.available ? '可下单' : unavailableMenuLabel(item.availabilityStatus)}</small>}
            {blockers.length > 1 && <details><summary>查看全部原因</summary><ul>{blockers.map(reason => <li key={reason}>{reason}</li>)}</ul></details>}
          </div><aside><strong>{product.standardPrice?.amountMinor == null ? '未定价' : '¥' + minorToYuan(product.standardPrice.amountMinor)}</strong>
            <button type="button" onClick={() => startEdit(product)}><Pencil size={15}/> 编辑</button>
          </aside></article>
        })}</div>
        </>}
      </>}
    </div>}
  </section>
}

async function loadAllProducts(api: NormalizedApiClient): Promise<CatalogProduct[]> {
  const products: CatalogProduct[] = []
  const pageSize = 100
  for (let offset = 0; offset < 10_000; offset += pageSize) {
    const response = await api.getEndpoint<{ data: unknown }>(
      `/api/catalog/products?status=all&limit=${pageSize}&offset=${offset}`,
    )
    const page = readProducts(response.data)
    products.push(...page)
    if (page.length < pageSize) return products
  }
  throw new Error('商品数量超过当前可读取范围，请缩小检索范围后重试')
}

function emptyDraft(categories: readonly MenuCategory[]): ProductDraft {
  const preferred = categories.find((category) => category.code === 'drinks')
    ?? categories.find((category) => category.parentCode === null)
    ?? categories[0]
  return {
    id: null, code: '', name: '', categoryCode: preferred?.code ?? '', fulfillmentStation: 'bar', productKind: 'single', inventoryControlMode: 'tracked',
    salesSpecificationType: 'custom',
    status: 'inactive', guestVisible: true, searchText: '', recommendationEnabled: false,
    recommendationMinGuests: '1', recommendationMaxGuests: '100', recommendationPriority: '100',
    recommendationSceneTags: '', recommendationIntentTags: '', recommendationTasteTags: '',
    recommendationDwellTags: '', recommendationSingleWaveEligible: true,
    recommendationExpectedPrepMinutes: '8', recommendationHoldMinutes: '10',
    recommendationUpgradeProductId: '', sortOrder: '999', serviceWindow: null, visibleFrom:'',visibleUntil:'',availableFrom: '', availableUntil: '',
    allowedChannels: ['guest_qr', 'staff_assisted', 'cashier', 'reservation', 'integration'],
    maxOrderQuantity: '50', kdsPriority: '100', fulfillmentSlaSeconds: '',
    costYuan: '', costChangeReason: '', priceYuan: '', priceReason: '新增商品标准售价', description: '', acidity:'',sweetness:'',imageUrl: '', snapshot: {}, componentQuantities: {},choiceGroups:[],
  }
}

function shanghaiInstant(value:string){return value?new Date(value+':00+08:00').toISOString():null}
function localCategoryTime(value:string|null){
  if(!value)return ''
  const date=new Date(value)
  return new Date(date.getTime()+8*3600000).toISOString().slice(0,16)
}
function emptyMenuCategoryDraft(categories: readonly MenuCategory[]): MenuCategoryDraft {
  const sortOrder = categories.length === 0
    ? 100
    : Math.min(100000, Math.max(...categories.map((category) => category.sortOrder)) + 10)
  return {
    buttonLabels: {},
    id: null,
    code: '',
    displayName: '',
    parentCode: '',visibleFrom:'',visibleUntil:'',
    sortOrder: String(sortOrder),
    guestVisible: true,
  }
}

function categorySelectOptions(categories: readonly MenuCategory[]): Array<{ code: string; label: string }> {
  const roots = categories.filter((category) => category.parentCode === null)
  const childrenByParent = new Map<string, MenuCategory[]>()
  categories.filter((category) => category.parentCode !== null).forEach((category) => {
    const parent = category.parentCode!
    childrenByParent.set(parent, [...(childrenByParent.get(parent) ?? []), category])
  })
  const options: Array<{ code: string; label: string }> = []
  roots.forEach((root) => {
    options.push({ code: root.code, label: root.displayName })
    ;(childrenByParent.get(root.code) ?? []).forEach((child) => {
      options.push({ code: child.code, label: `— ${child.displayName}` })
    })
  })
  categories.filter((category) => category.parentCode !== null && !roots.some((root) => root.code === category.parentCode))
    .forEach((category) => options.push({ code: category.code, label: category.displayName }))
  return options
}

function readSalesSpecificationType(value: unknown): SalesSpecificationType {
  return salesSpecificationOptions.some((option) => option.code === value)
    ? value as SalesSpecificationType
    : 'custom'
}

function salesSpecificationLabel(value: SalesSpecificationType): string {
  return salesSpecificationOptions.find((option) => option.code === value)?.label ?? '自定义'
}

function companionProductCode(
  sourceCode: string,
  specification: SalesSpecificationType,
  products: readonly CatalogProduct[],
): string {
  const suffix = specification === 'glass' ? 'GLASS' : 'BOTTLE'
  const base = `${sourceCode.replace(/-(?:GLASS|BOTTLE)(?:-\d+)?$/i, '')}-${suffix}`.slice(0, 60)
  const existing = new Set(products.map((product) => product.code.toUpperCase()))
  if (!existing.has(base.toUpperCase())) return base
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base.slice(0, 59 - String(index).length)}-${index}`
    if (!existing.has(candidate.toUpperCase())) return candidate
  }
  return `${base.slice(0, 54)}-${Date.now().toString().slice(-5)}`
}

function performancePhaseConfiguration(value: unknown, productId: string): {
  productId: string
  phaseCodes: PerformancePhaseCode[]
} | null {
  if (!isRecord(value) || value.productId !== productId || !Array.isArray(value.phaseCodes)) return null
  const phaseCodes = value.phaseCodes.flatMap((phaseCode): PerformancePhaseCode[] => (
    isPerformancePhaseCode(phaseCode) ? [phaseCode] : []
  ))
  if (phaseCodes.length !== value.phaseCodes.length || new Set(phaseCodes).size !== phaseCodes.length) return null
  return { productId, phaseCodes }
}

function isPerformancePhaseCode(value: unknown): value is PerformancePhaseCode {
  return value === 'before_show' || value === 'acoustic' || value === 'band_live'
    || value === 'intermission' || value === 'after_show'
}

function samePerformancePhases(left: readonly PerformancePhaseCode[], right: readonly PerformancePhaseCode[]): boolean {
  return left.length === right.length && left.every((phaseCode) => right.includes(phaseCode))
}

function readProducts(value: unknown): CatalogProduct[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => isRecord(item)
    && typeof item.id === 'string' && typeof item.code === 'string' && typeof item.name === 'string'
    && typeof item.categoryCode === 'string' && (item.inventoryControlMode === 'tracked' || item.inventoryControlMode === 'not_managed') && isRecord(item.productSnapshot)
    && typeof item.guestVisible === 'boolean' && typeof item.searchText === 'string'
    && typeof item.recommendationEnabled === 'boolean'
    && typeof item.isAvailable === 'boolean' && typeof item.inventoryConfigurationComplete === 'boolean'
    && typeof item.inventoryAvailable === 'boolean'
    && Array.isArray(item.allowedChannels)
    && Array.isArray(item.bundleComponents) && Array.isArray(item.bundleChoiceGroups)
    && typeof item.updatedAt === 'string'
    ? [item as unknown as CatalogProduct] : [])
}

function readMenuCategories(value: unknown): MenuCategory[] {
  if (!Array.isArray(value)) return []
  const categories = value.flatMap((item): MenuCategory[] => (
    isRecord(item)
      && typeof item.id === 'string'
      && typeof item.code === 'string'
      && typeof item.displayName === 'string'
      && (item.parentCode === null || typeof item.parentCode === 'string')
      && Number.isSafeInteger(item.sortOrder)
      && typeof item.guestVisible === 'boolean'
      && Number.isSafeInteger(item.productCount)
      && typeof item.createdAt === 'string'
      && typeof item.updatedAt === 'string'
      ? [item as unknown as MenuCategory]
      : []
  ))
  return categories.sort((left, right) => (
    (left.parentCode === null ? 0 : 1) - (right.parentCode === null ? 0 : 1)
    || left.sortOrder - right.sortOrder
    || left.displayName.localeCompare(right.displayName, 'zh-CN')
  ))
}

function readInventoryItems(value: unknown): InventoryItemOption[] {
  if (!isRecord(value) || !Array.isArray(value.items)) return []
  return value.items.flatMap((item): InventoryItemOption[] => (
    isRecord(item) && typeof item.id === 'string' && typeof item.sku === 'string'
      && typeof item.name === 'string' && typeof item.baseUnit === 'string' && typeof item.categoryCode === 'string'
      && (item.packageVolumeMl === null || typeof item.packageVolumeMl === 'string')
      ? [{ id: item.id, sku: item.sku, name: item.name, baseUnit: item.baseUnit, categoryCode: item.categoryCode,
          packageVolumeMl: item.packageVolumeMl }]
      : []
  ))
}

function unavailableMenuLabel(status?: string) {
  if (status === 'scheduled') return '暂不可点 · 当前不在可售时段'
  if (status === 'inventory_unavailable') return '暂不可点 · 可售库存或备货不足'
  if (status === 'configuration_incomplete') return '暂不可点 · 请核对配方或套餐组成'
  return '暂不可点'
}

function listingDraftHint(draft:ProductDraft, categories:MenuCategory[], needsRecipe:boolean, canManageInventory:boolean, canViewInventoryCost:boolean) {
  if (!draft.name.trim()) return '先填写顾客在菜单上看到的商品名。'
  if (!draft.categoryCode) return '请选择顾客从哪个菜单分类找到这款商品。'
  if (needsRecipe) return draft.id === null && canManageInventory ? '建档后接着填配方，商品暂时隐藏。'
    : canManageInventory ? '上架前先在“配方与库存”保存每份用料。' : '上架前需要有库存管理权限的同事完成配方。'
  if (draft.id === null && draft.status === 'inactive' && draft.productKind === 'single' && draft.inventoryControlMode === 'not_managed' && canViewInventoryCost) return '填好售价和每份成本后，可以准备扫码上架，也可以先存为停用。'
  if (draft.status !== 'active') return draft.status === 'sold_out' ? '已选择售罄，保存后普通顾客扫码不可见。' : '已选择停用，保存后普通顾客扫码不可见。'
  if (draft.productKind === 'single' && draft.inventoryControlMode === 'not_managed' && canViewInventoryCost && moneyToMinor(draft.costYuan,true) == null) return '上架前需在“商品资料”填写每份成本。'
  if (!draft.guestVisible || !draft.allowedChannels.includes('guest_qr')) return '已选择在售，普通顾客扫码入口仍关闭。'
  if (!draft.priceYuan.trim()) return '请核对有效售价，保存后将读取实际菜单结果。'
  const category = categories.find(c=>c.code===draft.categoryCode)
  const parent = categories.find(c=>c.code===category?.parentCode)
  if ([category,parent].some(c=>c && !c.guestVisible)) return '商品已选公开，但所属菜单分类隐藏。'
  return '已选择顾客扫码上架。保存后核对当前时段、库存和实际菜单位置。'
}

function dailyWindowText(start: number, end: number) {
  if (start === 0 && end === 1440) return '全天'
  return `${windowMinute(start)}–${end >= 1440 ? '次日 ' : ''}${windowMinute(end)}`
}

function hiddenMenuReason(product: CatalogProduct, categories: MenuCategory[]) {
  if (product.status !== 'active') return product.status === 'inactive' ? '商品已停用' : '商品已标记售罄'
  if (!product.guestVisible) return '商品未公开展示'
  if (!product.allowedChannels.includes('guest_qr')) return '未开放扫码点单'
  if (product.standardPrice?.amountMinor == null) return '缺少有效售价'
  const now = Date.now()
  const outside = (from:string|null, until:string|null) => (!!from && Date.parse(from)>now) || (!!until && Date.parse(until)<=now)
  if (outside(product.visibleFrom, product.visibleUntil)) return '不在商品展示日期内'
  const category = categories.find(c => c.code === product.categoryCode)
  const parent = category?.parentCode && categories.find(c => c.code === category.parentCode)
  for (const c of [category, parent]) {
    if (c && (!c.guestVisible || outside(c.visibleFrom, c.visibleUntil))) return `分类「${c.displayName}」当前隐藏`
  }
  return '当前未进入普通顾客扫码菜单，请核对展示时段'
}

function scheduleFromLegacy(from: string, until: string): ProductServiceWindow {
  if (!from || !until || from === until) return DEFAULT_PRODUCT_SERVICE_WINDOW
  const minute = (time: string) => Number(time.slice(0,2))*60 + Number(time.slice(3,5))
  const start = minute(from), end = minute(until) + (until <= from ? 1440 : 0)
  return {...DEFAULT_PRODUCT_SERVICE_WINDOW, saleStartMinute:start, saleEndMinute:end,
    visibleStartMinute:end > 1440 ? start : 0, visibleEndMinute:Math.max(1440,end)}
}

function MenuTimePreview({at,products,categories}:{at:string;products:CatalogProduct[];categories:MenuCategory[]}) {
  const instant=new Date(at+':00+08:00')
  if(!Number.isFinite(instant.getTime()))return null
  const within=(from:string|null,until:string|null)=>(!from||Date.parse(from)<=instant.getTime())&&(!until||instant.getTime()<Date.parse(until))
  const menu=products.filter(p=>{
    if(p.standardPrice?.amountMinor == null || p.status!=='active'||!p.guestVisible||!p.allowedChannels.includes('guest_qr')||!within(p.visibleFrom,p.visibleUntil))return false
    const category=categories.find(c=>c.code===p.categoryCode)
    const parent=category?.parentCode ? categories.find(c=>c.code===category.parentCode) : null
    if([category,parent].some(c=>c&&(!c.guestVisible||!within(c.visibleFrom,c.visibleUntil))))return false
    if(p.serviceWindow)return serviceWindowState(p.serviceWindow,instant,'Asia/Shanghai','visible').active
    return true
  }).sort((a,b)=>Number(!!b.serviceWindow||!!b.availableFrom)-Number(!!a.serviceWindow||!!a.availableFrom)||a.menuSortOrder-b.menuSortOrder||a.code.localeCompare(b.code))
  return <div><p>按供应时段预览 · {menu.length} 款。实际库存、价格和专属资格以扫码时为准。</p>
    <ul>{menu.slice(0,8).map(p=><li key={p.id}>{p.name}</li>)}</ul></div>
}

function sellingBlockers(product: CatalogProduct): string[] {
  const blockers: string[] = [...(product.availabilityReasons??[])]
  if (product.status !== 'active') blockers.push('销售状态尚未设为“在售”')
  if (product.standardPrice?.amountMinor === null || product.standardPrice === null) blockers.push('尚未设置标准售价')
  if (!product.guestVisible) blockers.push('尚未设为顾客菜单可见')
  if (!product.allowedChannels.includes('guest_qr')) blockers.push('尚未开放顾客扫码点单渠道')
  if (product.inventoryControlMode === 'tracked' && !product.inventoryConfigurationComplete) blockers.push('库存扣减配方未完成')
  if (product.inventoryControlMode === 'tracked' && !product.inventoryAvailable) blockers.push('当前可售库存不足，请完成入库或盘点')
  if (!product.isAvailable && blockers.length === 0) blockers.push('可售校验未通过且原因未返回，请刷新商品；仍未恢复请联系管理员核对该商品')
  return [...new Set(blockers)]
}

function readActiveRecipe(value: unknown): {
  version: number
  yieldQuantity: number
  instructionsSnapshot: Record<string, unknown>
  components: Array<RecipeComponentDraft & { inventoryItemId: string }>
} | null {
  if (value === null) return null
  if (!isRecord(value) || !Number.isSafeInteger(value.version) || !Number.isSafeInteger(value.yieldQuantity)
    || !isRecord(value.instructionsSnapshot) || !Array.isArray(value.components)) throw new Error('库存配方返回格式无效')
  const components = value.components.flatMap((component): Array<RecipeComponentDraft & { inventoryItemId: string }> => (
    isRecord(component) && typeof component.inventoryItemId === 'string'
      && typeof component.quantity === 'string' && typeof component.expectedWasteQuantity === 'string'
      ? [{
          inventoryItemId: component.inventoryItemId,
          quantity: component.quantity,
          expectedWasteQuantity: component.expectedWasteQuantity,
        }]
      : []
  ))
  if (components.length !== value.components.length) throw new Error('库存配方组成返回格式无效')
  return {
    version: value.version as number,
    yieldQuantity: value.yieldQuantity as number,
    instructionsSnapshot: value.instructionsSnapshot,
    components,
  }
}

function readRecipeCostPreview(value: unknown, productId: string): RecipeCostPreview {
  if (!isRecord(value) || value.productId !== productId || typeof value.recipeId !== 'string'
    || !Number.isSafeInteger(value.recipeVersion) || !Number.isSafeInteger(value.yieldQuantity)
    || (value.costAmountMinor !== null && !Number.isSafeInteger(value.costAmountMinor))
    || typeof value.currency !== 'string' || !Array.isArray(value.components)) {
    throw new Error('配方成本返回格式无效')
  }
  const components = value.components.flatMap((component): RecipeCostPreview['components'] => (
    isRecord(component) && typeof component.inventoryItemId === 'string'
      && typeof component.itemName === 'string' && typeof component.baseUnit === 'string'
      && typeof component.componentQuantity === 'string' && typeof component.expectedWasteQuantity === 'string'
      && (component.sourceReceiptLineId === null || typeof component.sourceReceiptLineId === 'string')
      && (component.sourceUnitCostMinor === null || typeof component.sourceUnitCostMinor === 'string')
      && (component.componentCostMinor === null || typeof component.componentCostMinor === 'string')
      ? [{
          inventoryItemId: component.inventoryItemId, itemName: component.itemName, baseUnit: component.baseUnit,
          componentQuantity: component.componentQuantity, expectedWasteQuantity: component.expectedWasteQuantity,
          sourceReceiptLineId: component.sourceReceiptLineId, sourceUnitCostMinor: component.sourceUnitCostMinor,
          componentCostMinor: component.componentCostMinor,
        }]
      : []
  ))
  if (components.length !== value.components.length) throw new Error('配方成本组成返回格式无效')
  return {
    ...(typeof value.id === 'string' ? { id: value.id } : {}), productId, recipeId: value.recipeId as string,
    recipeVersion: value.recipeVersion as number, yieldQuantity: value.yieldQuantity as number, currency: value.currency as string,
    costAmountMinor: value.costAmountMinor as number | null, components,
    ...(typeof value.appliedAt === 'string' ? { appliedAt: value.appliedAt } : {}),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function integerText(value: unknown, fallback: string): string {
  return Number.isSafeInteger(value) ? String(value) : fallback
}


function readEnumList<const Value extends string>(value: string, allowed: readonly Value[]): Value[] | null {
  const items = value.split(',').map((item) => item.trim()).filter(Boolean)
  if (items.some((item) => !allowed.includes(item as Value))) return null
  return [...new Set(items as Value[])]
}

function readInteger(value: string, minimum: number, maximum: number): number | null {
  if (!/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null
}

function isPositiveDecimal(value: string): boolean {
  return /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value) && Number(value) > 0
}

function isNonNegativeDecimal(value: string): boolean {
  return /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)
}

function moneyToMinor(value: string, allowBlank: boolean): number | null | undefined {
  const normalized = value.trim()
  if (normalized === '') return allowBlank ? null : null
  if (!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(normalized)) return undefined
  return Math.round(Number(normalized) * 100)
}

function minorToYuan(value: unknown): string {
  const amount = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(amount) ? (amount / 100).toFixed(2) : ''
}

function formatCostRange(minimumMinor: number, maximumMinor: number): string {
  return minimumMinor === maximumMinor
    ? `¥${minorToYuan(minimumMinor)}`
    : `¥${minorToYuan(minimumMinor)}～¥${minorToYuan(maximumMinor)}`
}

function formatSignedYuan(amountMinor: number): string {
  return `${amountMinor < 0 ? '-' : ''}¥${minorToYuan(Math.abs(amountMinor))}`
}

function formatBasisPoints(basisPoints: number): string {
  return `${(basisPoints / 100).toFixed(2)}%`
}

function operationKey(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`
}

function statusLabel(value: ProductStatus): string {
  return value === 'active' ? '在售' : value === 'sold_out' ? '售罄' : '停用'
}

function windowMinute(minute:number){return `${String(Math.floor((minute%1440)/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`}
