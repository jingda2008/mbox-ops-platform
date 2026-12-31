import { flushSync } from 'react-dom'
import { parseInstant } from '../shared/instant-time'
import { AlertTriangle, Check, CheckCircle2, ChevronRight, Clock3, Gift, MessageSquareWarning, Minus, Plus, Search, ShoppingCart, Sparkles, ThumbsUp, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { menuCheckoutPricing, type MenuChannelQuote } from './menu-channel-pricing'
import { ApiError } from '../shared/api-error'
import type { OrderSafetyConfig } from '../shared/commercial-ops-contracts'
import type { MenuBundleUnitSelection, MenuProduct, MenuRecommendationScene } from '../shared/contracts'
import type { GuestBehaviorEventType } from '../shared/guest-insight-contracts'
import {
  bundleComparisonAmount,
  pickShakeRecommendation,
  rankMenuRecommendations,
  selectMenuComparisonOptions,
  recommendationConfig,
  selectMenuRecommendationSlots,
  type MenuRecommendationContext,
} from '../shared/menu-recommendation'
import { guestDrinkMatchesFamily, isEligibleForGuestStyleMenu, isFoodMenuProduct } from '../shared/menu-product-classification'
import { productAvailability } from '../shared/product-availability'
import { GuestRecommendationTools, type GuestRecommendationContext } from './GuestRecommendationTools'
import type {SponsorTender} from '../shared/sponsor-tender'
import './MenuOrderingWorkspace.css'
import { filterMenuProducts } from './menu-search'
import { clearPersistedCart, persistCart, readPersistedCart } from './menu-cart-storage'
import {clearStaffOrderDraft,readStaffOrderDraft,saveStaffOrderDraft} from './staff-order-draft'
import { recommendationProductIsOrderable } from './menu-recommendation-availability'

export interface MenuCartItem {
  productId: string
  quantity: number
  note?: string
  bundleSelections?: MenuBundleUnitSelection[]
}

export interface MenuInteraction {
  type: GuestBehaviorEventType
  productId?: string
  categoryId?: string
  quantity?: number
  metadata?: Record<string, string | number | boolean | null>
}

export interface MenuSubmitOptions {
  sponsorship?:SponsorTender
  assistedPoints?:{memberNo:string;points:number}
  channelQuoteId?: string
  confirmedDuplicateOrderId?: string
  fulfillmentNote: string
}

export function buildMenuCartItems(products: readonly Pick<MenuProduct,'id'>[], cart: Readonly<Record<string,number>>,
  selections: Readonly<Record<string,readonly MenuBundleUnitSelection[]>>, notes: Readonly<Record<string,string>>): MenuCartItem[] {
  return products.map(product=>({productId:product.id,quantity:cart[product.id]!,
    ...(notes[product.id]?.trim()?{note:notes[product.id]!.trim()}:{}),
    ...(selections[product.id]?.length?{bundleSelections:[...selections[product.id]!]}:{}),
  }))
}

function formatMenuAmount(amount: number) {
  return (amount / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
}

function selectedBundleComparisonAmount(
  product:MenuProduct,
  selections:Readonly<Record<string,readonly string[]>>,
):number|null{
  const groups=product.bundleChoiceGroups??[]
  if(groups.length===0)return null
  const fixed=product.bundleFixedSeparateAmountMinor
  if(!Number.isSafeInteger(fixed)||Number(fixed)<0)return null
  let total=Number(fixed)
  for(const group of groups){
    const selected=selections[group.id]??[]
    if(selected.length!==group.selectionCount)return null
    for(const productId of selected){
      const option=group.options.find((candidate)=>candidate.productId===productId)
      if(!option||!Number.isSafeInteger(option.amountMinor)||Number(option.amountMinor)<0)return null
      total+=Number(option.amountMinor)*option.quantity
    }
  }
  return Number.isSafeInteger(total)?total:null
}

function menuProductContents(product: MenuProduct, products: MenuProduct[]) {
  if (product.productKind !== 'bundle') return product.specification
  const byId = new Map(products.map((item) => [item.id, item]))
  const parts = (product.bundleComponents ?? [])
    .map((component) => {
      const componentProduct = byId.get(component.productId)
      return componentProduct ? `${componentProduct.name} × ${component.quantity}` : ''
    })
    .filter(Boolean)
  return parts.length > 2
    ? `${parts.slice(0, 2).join(' · ')} · 另${parts.length - 2}项`
    : parts.join(' · ')
}

function customerFacingProductTag(product: MenuProduct) {
  if (product.productKind === 'bundle') {
    const bundleLabels: Record<string, string> = {
      cocktail: '鸡尾酒组合',
      beer: '啤酒组合',
      wine: '葡萄酒组合',
      sparkling: '起泡酒组合',
      spirits: '洋酒组合',
      non_alcoholic: '无酒精组合',
      mixed: '混合酒水组合',
    }
    return bundleLabels[product.beverageFamily ?? ''] ?? '组合甄选'
  }
  return (product.tags ?? []).find((tag) => !/^V\d+\s*组合$/i.test(tag.trim()))
}

const guestMenuViews = [
  { id: 'recommend', name: '今夜甄选' },
  { id: 'bundles', name: '组合甄选' },
  { id: 'drinks', name: '酒水' },
  { id: 'food', name: '小食' },
  { id: 'search', name: '搜索' },
] as const

const assistedMenuViews = [
  { id: 'search', name: '全部' },
  { id: 'drinks', name: '酒水' },
  { id: 'food', name: '小食' },
  { id: 'bundles', name: '套餐' },
  { id: 'recommend', name: '帮客人选' },
] as const

const beverageFamilies = [
  { id: 'all', name: '全部酒水' },
  { id: 'cocktail', name: '鸡尾酒' },
  { id: 'beer', name: '啤酒' },
  { id: 'wine', name: '葡萄酒' },
  { id: 'sparkling', name: '起泡酒' },
  { id: 'spirits', name: '洋酒' },
  { id: 'non_alcoholic', name: '无酒精' },
  { id: 'mixed', name: '混合组合' },
] as const

const comparisonFamilyLabels: Record<string, string> = {
  cocktail: '现调微醺',
  beer: '冰镇分享',
  wine: '葡萄酒之夜',
  sparkling: '一点仪式感',
  spirits: '整瓶主场',
  non_alcoholic: '轻松无酒精',
  mixed: '多种风格组合',
}

const recommendationSceneLabels: Partial<Record<MenuRecommendationScene, string>> = {
  date: '约会',
  brothers: '兄弟',
  besties: '闺蜜',
  friends: '朋友',
  business: '商务',
  celebration: '庆祝',
}

interface MenuOrderingWorkspaceProps {
  products: MenuProduct[]
  tableLabel: string
  renderGuestTools?: (tools: ReactNode) => ReactNode
  tableControl?: ReactNode
  submitLabel: string
  submitHint: string
  busy?: boolean
  timeZone?: string
  clockOffsetMs?: number
  orderSafety?: OrderSafetyConfig
  compactCart?: boolean
  deemphasizeCollapsedTotal?: boolean
  submitDisabled?: boolean
  complimentaryMode?: boolean
  guestSalesMode?: boolean
  /** Only customer checkout requires the repeated-quantity review. */
  confirmRepeatedQuantities?: boolean
  /** The staff-assisted endpoint has already enforced staff_assisted eligibility. */
  staffAssisted?: boolean
  partySize?: number
  recommendationScene?: MenuRecommendationScene
  cartStorageKey?: string
  draftStorageKey?: string
  /**
   * When supplied, quantity is owned by an authoritative cart outside this
   * component (for example, a table-wide cart shared by several guests).
   */
  cart?: Readonly<Record<string, number>>
  cartBundleSelections?:Readonly<Record<string,readonly MenuBundleUnitSelection[]>>
  cartUnitAmountMinors?: Readonly<Record<string, number>>
  cartTotalAmountMinor?: number | null
  cartReadOnly?: boolean
  cartReadOnlyMessage?: string
  onCartAdjust?: (productId: string, delta: number, bundleSelections?:readonly MenuBundleUnitSelection[]) => Promise<void>
  onCartReplaceBundleSelection?: (productId:string,unitIndex:number,bundleSelection:MenuBundleUnitSelection)=>Promise<void>
  onCartRemove?: (productId:string) => Promise<void>
  sponsor?:{id:string;tail:string;remaining:number;home:string;who:string}
  onStaffPoints?: (items:MenuCartItem[],memberNo:string,points:number|null)=>Promise<{maximumPoints:number;id:string|null}>
  onQuoteChannel?: (items: MenuCartItem[]) => Promise<{id:string;expiresAt:string;payableMinor:number;discountMinor:number;currency:string}>
  onSubmit: (items: MenuCartItem[], options: MenuSubmitOptions) => Promise<void>
  onInteraction?: (interaction: MenuInteraction) => void
  onCartCountChange?: (itemCount: number) => void
}

export function isMenuConfirmationDisabled(input: Readonly<{
  busy: boolean
  submitDisabled: boolean
  confirmation: 'submit' | 'duplicate' | 'continue' | 'quantity' | null
  confirmedDuplicateOrderId: string
}>): boolean {
  // Continuing only resumes the local/shared-cart adjustment. It is not a
  // checkout attempt, so a temporary checkout block must not trap the guest
  // in the continuation confirmation.
  return input.busy
    || (input.confirmation !== 'continue' && input.submitDisabled)
    || (input.confirmation === 'duplicate' && !input.confirmedDuplicateOrderId)
}

export function MenuOrderingWorkspace({
  products,
  tableLabel,
  tableControl,
  submitLabel,
  submitHint,
  busy = false,
  timeZone = 'Asia/Shanghai',
  clockOffsetMs = 0,
  onSubmit,
  onQuoteChannel,
  sponsor,
  onStaffPoints,
  onInteraction,
  orderSafety,
  compactCart = false,
  deemphasizeCollapsedTotal = false,
  submitDisabled = false,
  complimentaryMode = false,
  guestSalesMode = false,
  renderGuestTools,
  confirmRepeatedQuantities = false,
  staffAssisted = false,
  partySize = 1,
  recommendationScene,
  cartStorageKey,
  draftStorageKey,
  cart: controlledCart,
  cartBundleSelections:controlledBundleSelections,
  cartUnitAmountMinors,
  cartTotalAmountMinor,
  onCartReplaceBundleSelection,
  cartReadOnly = false,
  cartReadOnlyMessage = '当前购物车只能查看',
  onCartAdjust,
  onCartRemove,
  onCartCountChange,
}: MenuOrderingWorkspaceProps) {
  const [initialDraft]=useState(()=>readStaffOrderDraft(draftStorageKey))
  const draftHandedOff=useRef(false)
  const [persistedCart, setPersistedCart] = useState<Record<string, number>>(() => draftStorageKey?initialDraft.quantities:readPersistedCart(cartStorageKey))
  const [localBundleSelections,setLocalBundleSelections]=useState<Record<string,MenuBundleUnitSelection[]>>(initialDraft.selections)
  const cart = controlledCart ?? persistedCart
  const cartBundleSelections=controlledBundleSelections??localBundleSelections
  const [categoryId, setCategoryId] = useState('all')
  const searchInput = useRef<HTMLInputElement>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [clock, setClock] = useState(() => Date.now() + clockOffsetMs)
  const [confirmation, setConfirmation] = useState<'submit' | 'duplicate' | 'continue' | 'quantity' | null>(null)
  const quantityReview = useRef<{ fingerprint: string; duplicateOrderId?: string } | null>(null)
  const confirmedQuantity = useRef<string | null>(null)
  const submitInFlight = useRef(false)
  const [quantityLines, setQuantityLines] = useState<{ id: string; name: string; quantity: number }[]>([])
  const [confirmationError, setConfirmationError] = useState('')
  const [confirmedDuplicateOrderId, setConfirmedDuplicateOrderId] = useState('')
  const [pendingProductId, setPendingProductId] = useState('')
  const [pendingBundleSelections, setPendingBundleSelections] = useState<readonly MenuBundleUnitSelection[]>([])
  const [lastSubmittedAt, setLastSubmittedAt] = useState(0)
  const [cartOpen, setCartOpen] = useState(false)
  const [fulfillmentNote, setFulfillmentNote] = useState(initialDraft.note)
  const [itemNotes, setItemNotes] = useState<Record<string, string>>(initialDraft.notes)
  const [guestMenuView, setGuestMenuView] = useState<'recommend' | 'bundles' | 'drinks' | 'food' | 'search'>(staffAssisted ? 'search' : 'recommend')
  const [beverageFamily, setBeverageFamily] = useState('all')
  const [recommendationContext, setRecommendationContext] = useState<GuestRecommendationContext>({})
  const [recommendationFeedback, setRecommendationFeedback] = useState('')
  const [recommendationUpdateVersion, setRecommendationUpdateVersion] = useState(0)
  const [shakeProductId, setShakeProductId] = useState('')
  const [shakeProductIds, setShakeProductIds] = useState<string[]>([])
  const [detailProductId, setDetailProductId] = useState('')
  const [detailChoiceSelections,setDetailChoiceSelections]=useState<Record<string,string[]>>({})
  const [editingBundleUnit,setEditingBundleUnit]=useState<{ productId:string;unitIndex:number }|null>(null)
  const [upgradePromptProductId, setUpgradePromptProductId] = useState('')
  const [upgradeSourceProductId, setUpgradeSourceProductId] = useState('')
  const [cartMutating, setCartMutating] = useState(false)
  const checkoutBusy = busy || cartMutating
  const [cartAdjustmentError, setCartAdjustmentError] = useState('')
  const [channelQuote,setChannelQuote]=useState<(MenuChannelQuote & {provider: typeof onQuoteChannel})|null>(null)
  const [channelQuoteBusy,setChannelQuoteBusy]=useState(false),[channelReview,setChannelReview]=useState(false)
  const channelQuoteGeneration=useRef(0)
  useEffect(()=>{channelQuoteGeneration.current++;setChannelQuoteBusy(false);return()=>{channelQuoteGeneration.current++}},[onQuoteChannel,tableLabel,draftStorageKey])
  const lastRecommendationImpressionRef = useRef('')
  const handledRecommendationUpdateRef = useRef(0)
  const previousRecommendationIdsRef = useRef('')
  const cartAbandonmentRef = useRef('')
  const suggestedUpgradeSourceIdsRef = useRef(new Set<string>())
  useEffect(() => {
    if (controlledCart !== undefined) return
    persistCart(cartStorageKey, persistedCart)
  }, [cartStorageKey, controlledCart, persistedCart])
  useEffect(()=>{
    if(controlledCart!==undefined||draftHandedOff.current)return
    saveStaffOrderDraft(draftStorageKey,{quantities:persistedCart,selections:localBundleSelections,notes:itemNotes,note:fulfillmentNote,giftReason:''})
  },[draftStorageKey,controlledCart,persistedCart,localBundleSelections,itemNotes,fulfillmentNote])
  useEffect(() => {
    const updateClock = () => setClock(Date.now() + clockOffsetMs)
    updateClock()
    const interval = window.setInterval(updateClock, 30_000)
    return () => window.clearInterval(interval)
  }, [clockOffsetMs])
  useEffect(() => {
    if (!guestSalesMode) return
    let frame = 0
    const keepFocusedControlVisible = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        const active = document.activeElement
        if (!(active instanceof HTMLElement) || !active.closest('.menu-ordering-workspace')) return
        if (!active.matches('input, textarea, select, [contenteditable="true"]')) return
        active.scrollIntoView({ block: 'center', inline: 'nearest' })
      })
    }
    window.addEventListener('resize', keepFocusedControlVisible)
    window.visualViewport?.addEventListener('resize', keepFocusedControlVisible)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', keepFocusedControlVisible)
      window.visualViewport?.removeEventListener('resize', keepFocusedControlVisible)
    }
  }, [guestSalesMode])
  const orderedProducts = useMemo(
    () => products.filter((item) => item.enabled).sort((left, right) => (left.sortOrder ?? 999) - (right.sortOrder ?? 999)),
    [products],
  )
  const staffCategories = useMemo(() => [
    { id: 'all', name: '全部' },
    ...Array.from(new Map(orderedProducts.map((product) => [
      product.categoryId ?? 'featured',
      product.categoryName ?? '推荐',
    ])).entries()).map(([id, name]) => ({ id, name })),
  ], [orderedProducts])
  const availability = useMemo(() => new Map(orderedProducts.map((product) => [
    product.id,
    productAvailability(product, new Date(clock), timeZone),
  ])), [clock, orderedProducts, timeZone])
  const rankedRecommendations = useMemo(() => rankMenuRecommendations(
    orderedProducts,
    {
      partySize,
      scene: recommendationScene,
      ...recommendationContext,
    } as MenuRecommendationContext,
    (product) => recommendationProductIsOrderable(
      product, availability, guestSalesMode && !staffAssisted,
    ),
  ), [availability, guestSalesMode, staffAssisted, orderedProducts, partySize, recommendationContext, recommendationScene])
  const recommendationSlots = useMemo(
    () => selectMenuRecommendationSlots(rankedRecommendations),
    [rankedRecommendations],
  )
  const comparisonOptions = useMemo(
    () => selectMenuComparisonOptions(rankedRecommendations, recommendationSlots),
    [rankedRecommendations, recommendationSlots],
  )
  const guestVisibleProducts = useMemo(() => {
    const guestEligible = (product: MenuProduct) => (
      isEligibleForGuestStyleMenu(product, staffAssisted)
    )
    if (searchQuery.trim()) {
      return filterMenuProducts(
        orderedProducts.filter(guestEligible),
        'all',
        searchQuery,
      )
    }
    if (guestMenuView === 'recommend') {
      return []
    }
    if (guestMenuView === 'bundles') return orderedProducts.filter((product) => (
      guestEligible(product) && product.productKind === 'bundle'
    ))
    if (guestMenuView === 'drinks') return orderedProducts.filter((product) => (
      guestEligible(product)
      &&
      product.productKind !== 'bundle'
      && guestDrinkMatchesFamily(product, beverageFamily)
    ))
    if (guestMenuView === 'food') return orderedProducts.filter((product) => (
      guestEligible(product) && isFoodMenuProduct(product)
    ))
    return filterMenuProducts(
      orderedProducts.filter(guestEligible),
      'all',
      searchQuery,
    )
  }, [
    beverageFamily,
    guestMenuView,
    staffAssisted,
    orderedProducts,
    searchQuery,
  ])
  const visibleProducts = guestSalesMode
    ? guestVisibleProducts
    : filterMenuProducts(orderedProducts, categoryId, searchQuery)
  const guestSearchableProductCount = guestSalesMode
    ? orderedProducts.filter((product) => isEligibleForGuestStyleMenu(product, staffAssisted)).length
    : visibleProducts.length
  const cartProducts = orderedProducts.filter((product) => (
    (cart[product.id] ?? 0) > 0 && availability.get(product.id)?.orderable
  ))
  const itemCount = cartProducts.reduce((sum, product) => sum + (cart[product.id] ?? 0), 0)
  const calculatedCartTotal = cartProducts.reduce((sum, product) => (
    sum + cartUnitAmount(product) * (cart[product.id] ?? 0)
  ), 0)
  const total = typeof cartTotalAmountMinor === 'number' && Number.isSafeInteger(cartTotalAmountMinor) && cartTotalAmountMinor >= 0
    ? cartTotalAmountMinor
    : calculatedCartTotal

  useEffect(() => {
    if (!recommendationFeedback) return
    const timer = window.setTimeout(() => setRecommendationFeedback(''), 4_200)
    return () => window.clearTimeout(timer)
  }, [recommendationFeedback])

  useEffect(() => {
    if (
      recommendationUpdateVersion === 0
      || handledRecommendationUpdateRef.current === recommendationUpdateVersion
      || comparisonOptions.length === 0
    ) return
    handledRecommendationUpdateRef.current = recommendationUpdateVersion
    const comparisonProductIds = comparisonOptions.map((option) => option.product.id)
    const comparisonSignature = comparisonProductIds.join(',')
    const primary = comparisonOptions.find((option) => option.role === 'primary') ?? comparisonOptions[0]!
    const changed = comparisonSignature !== previousRecommendationIdsRef.current
    setRecommendationFeedback(changed
      ? `已按你的选择重新排好，先看看「${primary.product.name}」`
      : `已按你的选择核对过，这三款仍然最适合今晚`)
    onInteraction?.({
      type: 'recommendation_result_updated',
      productId: primary.product.id,
      metadata: {
        source: 'rules',
        primaryProductId: primary.product.id,
        comparisonProductIds: comparisonSignature,
        changed,
      },
    })
  }, [comparisonOptions, onInteraction, recommendationUpdateVersion])

  useEffect(() => {
    if (itemCount === 0) setCartOpen(false)
  }, [itemCount])

  useEffect(() => {
    onCartCountChange?.(itemCount)
  }, [itemCount, onCartCountChange])

  useEffect(() => {
    if (!guestSalesMode) return
    const recordCartAbandonment = () => {
      if (itemCount === 0) return
      const signature = `${itemCount}:${cartProducts.length}:${total}:${guestMenuView}`
      if (cartAbandonmentRef.current === signature) return
      cartAbandonmentRef.current = signature
      onInteraction?.({
        type: 'cart_abandoned',
        metadata: {
          itemCount,
          distinctProductCount: cartProducts.length,
          totalAmount: total,
          lastView: guestMenuView,
        },
      })
    }
    window.addEventListener('pagehide', recordCartAbandonment)
    return () => window.removeEventListener('pagehide', recordCartAbandonment)
  }, [cartProducts.length, guestMenuView, guestSalesMode, itemCount, onInteraction, total])

  useEffect(() => {
    const productId = recommendationSlots.primary?.product.id
    if (!guestSalesMode || guestMenuView !== 'recommend' || !productId) return
    const impressionKey = [
      productId,
      partySize,
      recommendationScene ?? '',
      recommendationContext.intent ?? '',
      recommendationContext.taste ?? '',
      recommendationContext.dwell ?? '',
    ].join(':')
    if (lastRecommendationImpressionRef.current === impressionKey) return
    lastRecommendationImpressionRef.current = impressionKey
    onInteraction?.({
      type: 'recommendation_viewed',
      productId,
      metadata: {
        partySize,
        scene: recommendationScene ?? null,
        intent: recommendationContext.intent ?? null,
        taste: recommendationContext.taste ?? null,
        dwell: recommendationContext.dwell ?? null,
      },
    })
  }, [
    guestMenuView,
    guestSalesMode,
    onInteraction,
    partySize,
    recommendationScene,
    recommendationContext.dwell,
    recommendationContext.intent,
    recommendationContext.taste,
    recommendationSlots.primary?.product.id,
  ])

  useEffect(() => {
    if (controlledCart !== undefined) return
    setPersistedCart((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([productId]) => {
        const product = products.find((item) => item.id === productId)
        return product && productAvailability(product, new Date(clock), timeZone).orderable
      }))
      return Object.keys(next).length === Object.keys(current).length ? current : next
    })
  }, [clock, controlledCart, products, timeZone])

  function emitInteraction(
    type: GuestBehaviorEventType,
    fields: Omit<MenuInteraction, 'type'> = {},
  ) {
    onInteraction?.({ type, ...fields })
  }

  function cartUnitAmount(product: MenuProduct): number {
    const amount = cartUnitAmountMinors?.[product.id]
    return typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0 ? amount : product.listPriceAmount
  }

  function changeGuestMenuView(view: typeof guestMenuViews[number]['id']) {
    if (view === 'search') {
      flushSync(() => setGuestMenuView(view))
      searchInput.current?.focus()
    } else {
      setGuestMenuView(view)
      setSearchQuery('')
    }
    emitInteraction('category_viewed', { categoryId: view })
  }

  function updateRecommendationContext(context: GuestRecommendationContext) {
    previousRecommendationIdsRef.current = comparisonOptions.map((option) => option.product.id).join(',')
    setRecommendationFeedback('收到，正在按你的选择重新安排')
    setRecommendationContext(context)
    setRecommendationUpdateVersion((current) => current + 1)
    setGuestMenuView('recommend')
    setShakeProductId('')
    setShakeProductIds([])
    emitInteraction('recommendation_reranked', {
      categoryId: 'recommend',
      metadata: {
        partySize,
        intent: context.intent ?? null,
        taste: context.taste ?? null,
        dwell: context.dwell ?? null,
      },
    })
  }

  function requestShakeRecommendation() {
    const selected = pickShakeRecommendation(rankedRecommendations, new Set(shakeProductIds))
    if (!selected) return
    setShakeProductId(selected.product.id)
    setShakeProductIds((current) => [...current, selected.product.id].slice(-3))
    emitInteraction('shake_requested', {
      productId: selected.product.id,
      metadata: { attempt: shakeProductIds.length + 1, score: selected.score },
    })
  }

  function openProductDetail(product: MenuProduct) {
    setEditingBundleUnit(null)
    setDetailProductId(product.id)
    setDetailChoiceSelections({})
    emitInteraction('product_detail_viewed', { productId: product.id })
  }

  function chooseRecommendedProduct(product: MenuProduct) {
    if(product.productKind==='bundle')openProductDetail(product)
    else changeQuantity(product.id, 1)
    emitInteraction('recommendation_accepted', { productId: product.id })
  }

  function changeQuantity(productId: string, delta: number) {
    if (cartReadOnly) return
    const product=products.find((candidate)=>candidate.id===productId)
    if(delta>0&&product?.productKind==='bundle'){
      openProductDetail(product)
      return
    }
    const continuationSeconds = orderSafety?.requireContinuationConfirmationSeconds ?? 120
    if (
      delta > 0
      && itemCount === 0
      && lastSubmittedAt > 0
      && Date.now() - lastSubmittedAt < continuationSeconds * 1000
    ) {
      setPendingProductId(productId)
      setPendingBundleSelections([])
      setConfirmationError('')
      setConfirmation('continue')
      return
    }
    applyQuantityChange(productId, delta)
  }

  function applyQuantityChange(productId: string, delta: number) {
    if (guestSalesMode) menuHaptic(delta > 0 ? 5 : 3)
    void setProductQuantity(productId, (cart[productId] ?? 0) + delta, delta > 0 ? 'product_added' : 'product_removed')
  }

  async function setProductQuantity(
    productId: string,
    requestedQuantity: number,
    interactionType: 'product_added' | 'product_removed' = 'product_added',
    addedBundleSelections:readonly MenuBundleUnitSelection[] = [],
  ):Promise<boolean> {
    if (cartReadOnly) return false
    const product = products.find((item) => item.id === productId)
    const nextQuantity = Math.max(0, Math.min(product?.maxOrderQuantity ?? 50, Math.round(requestedQuantity)))
    const currentQuantity = cart[productId] ?? 0
    const delta = nextQuantity - currentQuantity
    if (delta === 0 || cartMutating) return false
    if (onCartAdjust !== undefined) {
      setCartMutating(true)
      setCartAdjustmentError('')
      try {
        await onCartAdjust(productId, delta,addedBundleSelections)
      } catch (error) {
        setCartAdjustmentError(error instanceof Error ? error.message : '购物车暂时没有更新，请稍后再试。')
        return false
      } finally {
        setCartMutating(false)
      }
    } else {
      setPersistedCart((current) => {
        if (nextQuantity === 0) {
          const next = { ...current }
          delete next[productId]
          return next
        }
        return { ...current, [productId]: nextQuantity }
      })
      setLocalBundleSelections((current)=>{
        const existing=current[productId]??[]
        const selections=delta>0?[...existing,...addedBundleSelections]:existing.slice(0,Math.max(0,existing.length+delta))
        if(selections.length===0){ const next={...current};delete next[productId];return next }
        return { ...current,[productId]:selections }
      })
    }
    onInteraction?.({
      type: interactionType,
      productId,
      quantity: nextQuantity,
    })
    if (nextQuantity === 0) setItemNotes((current) => {
      const next = { ...current }
      delete next[productId]
      return next
    })
    if (
      guestSalesMode
      && onCartAdjust === undefined
      && interactionType === 'product_added'
      && nextQuantity === 1
      && product?.recommendation?.upgradeProductId
      && cart[product.recommendation.upgradeProductId] === undefined
      && availability.get(product.recommendation.upgradeProductId)?.orderable === true
      && !suggestedUpgradeSourceIdsRef.current.has(product.id)
    ) {
      suggestedUpgradeSourceIdsRef.current.add(product.id)
      setUpgradePromptProductId(product.recommendation.upgradeProductId)
      setUpgradeSourceProductId(product.id)
    }
    return true
  }

  async function addConfiguredBundle(product:MenuProduct){
    const groups=product.bundleChoiceGroups??[]
    const complete=groups.every((group)=>(detailChoiceSelections[group.id]?.length??0)===group.selectionCount)
    if(!complete)return
    const unit:MenuBundleUnitSelection={ groups:groups.map((group)=>({
      groupId:group.id,productIds:[...(detailChoiceSelections[group.id]??[])],
    })) }
    if(editingBundleUnit?.productId===product.id){
      if(cartReadOnly||cartMutating)return
      setCartMutating(true)
      setCartAdjustmentError('')
      try{
        if(onCartReplaceBundleSelection!==undefined){
          await onCartReplaceBundleSelection(product.id,editingBundleUnit.unitIndex,unit)
        }else{
          setLocalBundleSelections((current)=>({ ...current,[product.id]:(current[product.id]??[]).map(
            (selection,index)=>index===editingBundleUnit.unitIndex?unit:selection,
          ) }))
        }
        setDetailProductId('');setDetailChoiceSelections({});setEditingBundleUnit(null)
      }catch(error){
        setCartAdjustmentError(error instanceof Error?error.message:'套餐选择暂时没有更新，请稍后再试。')
      }finally{ setCartMutating(false) }
      return
    }
    const addedSelections=groups.length>0?[unit]:[]
    const continuationSeconds=orderSafety?.requireContinuationConfirmationSeconds??120
    if(itemCount===0&&lastSubmittedAt>0&&Date.now()-lastSubmittedAt<continuationSeconds*1000){
      setPendingProductId(product.id)
      setPendingBundleSelections(addedSelections)
      setConfirmationError('')
      setConfirmation('continue')
      return
    }
    if(!await setProductQuantity(product.id,(cart[product.id]??0)+1,'product_added',addedSelections))return
    setDetailProductId('')
    setDetailChoiceSelections({})
  }

  function editBundleUnit(product:MenuProduct,unitIndex:number){
    const unit=cartBundleSelections[product.id]?.[unitIndex]
    if(!unit||cartReadOnly||cartMutating)return
    setDetailChoiceSelections(Object.fromEntries(unit.groups.map((group)=>[group.groupId,[...group.productIds]])))
    setEditingBundleUnit({ productId:product.id,unitIndex })
    setDetailProductId(product.id)
  }

  function toggleDetailChoice(groupId:string,productId:string,selectionCount:number){
    setDetailChoiceSelections((current)=>{
      const selected=current[groupId]??[]
      if(selected.includes(productId))return { ...current,[groupId]:selected.filter((id)=>id!==productId) }
      if(selectionCount===1)return { ...current,[groupId]:[productId] }
      if(selected.length>=selectionCount)return current
      return { ...current,[groupId]:[...selected,productId] }
    })
  }

  function removeProduct(productId: string) {
    if (cartReadOnly||cartMutating) return
    if (onCartRemove===undefined) {
      void setProductQuantity(productId,0,'product_removed')
      return
    }
    setCartMutating(true)
    setCartAdjustmentError('')
    void onCartRemove(productId).then(() => {
      onInteraction?.({ type:'product_removed',productId,quantity:0 })
    }).catch((error:unknown) => {
      setCartAdjustmentError(error instanceof Error?error.message:'购物车暂时没有更新，请稍后再试。')
    }).finally(() => setCartMutating(false))
  }

  function channelFingerprint(){return JSON.stringify({tableLabel,draftStorageKey,total,items:buildMenuCartItems(cartProducts,cart,cartBundleSelections,itemNotes)})}
  const latestChannelFingerprint=useRef(''); latestChannelFingerprint.current=channelFingerprint()
  const [assistedMember,setAssistedMember]=useState('')
  const [assistedInput,setAssistedInput]=useState('')
  const [assistedSelected,setAssistedEnabled]=useState(false)
  const assistedEnabled=Boolean(onStaffPoints) && assistedSelected
  useEffect(()=>{if(!onStaffPoints)setAssistedEnabled(false)},[onStaffPoints])
  const [assistedReading,setAssistedReading]=useState(false)
  const assistVersion=useRef(0)
  const assistedScope=channelFingerprint()+assistedMember
  useEffect(()=>{assistVersion.current++;setAssistedInput('');setAssistedReading(false)},[assistedScope])
  useEffect(()=>{if(sponsor){setChannelQuote(null);setChannelReview(false);setAssistedEnabled(false)}},[sponsor])
  const staffPointsPanel=sponsor?<div className="sponsor-summary">
    <div>送到 {tableLabel} · {sponsor.home} 会员尾号 {sponsor.tail}</div>
    <div>可加单人 · {sponsor.who}</div>
    <div>扣 {total/100} 分 · {total%100!==0?'需按整分结算':total/100>sponsor.remaining?'授权额度不足':'授权预计剩余 '+(sponsor.remaining-total/100)+' 分'}</div>
  </div>:onStaffPoints && <div className="menu-staff-points"><label><input type="checkbox" checked={assistedEnabled} disabled={busy} onChange={event=>{
    setAssistedEnabled(event.target.checked);setAssistedInput('');setChannelQuote(null);setChannelReview(false)
  }}/>服务员代填积分，由顾客本人确认</label>{assistedEnabled && <>
    <label>本桌手机号或会员号<input value={assistedMember} onChange={event=>setAssistedMember(event.target.value.trim())}/></label>
    <label>抵扣积分<input type="number" min="1" step="1" value={assistedInput} onChange={event=>setAssistedInput(event.target.value)}/></label>
    <button type="button" disabled={busy||assistedReading||!assistedMember} onClick={async()=>{
      const version=++assistVersion.current;setAssistedReading(true)
      try{const q=await onStaffPoints(buildMenuCartItems(cartProducts,cart,cartBundleSelections,itemNotes),assistedMember,null)
        if(version===assistVersion.current)setAssistedInput(String(q.maximumPoints))
      }catch(e){if(version===assistVersion.current)setCartAdjustmentError(e instanceof Error?e.message:'额度读取失败')}
      finally{if(version===assistVersion.current)setAssistedReading(false)}
    }}>填入本单最多可用的积分</button>
    <small>确认后将菜品和抵扣金额发送至该会员的本桌微信点单页。</small>
  </>}</div>
  const checkoutPricing = menuCheckoutPricing({originalMinor: total, quote: channelQuote,
    fingerprint: latestChannelFingerprint.current, now: Date.now(), loading: channelQuoteBusy,
    needsReview: channelReview, sameSource: channelQuote?.provider === onQuoteChannel})
  const checkoutAmountText = checkoutPricing.amountMinor === null ? '待核对报价' : `¥${formatMenuAmount(checkoutPricing.amountMinor)}`
  useEffect(() => {
    if (!channelQuote) return
    const timer = window.setTimeout(() => setChannelReview(true), Math.max(0, parseInstant(channelQuote.expiresAt) - Date.now() + 1))
    return () => window.clearTimeout(timer)
  }, [channelQuote])
  function channelSubmitReady() {
    const latest = menuCheckoutPricing({originalMinor: total, quote: channelQuote, fingerprint: channelFingerprint(),
      now: Date.now(), loading: channelQuoteBusy, needsReview: channelReview, sameSource: channelQuote?.provider === onQuoteChannel})
    if (!latest.needsReview) return true
    const message = '请重新核对渠道优惠，或明确选择不用券'
    setChannelReview(true); setCartAdjustmentError(message); setConfirmationError(message)
    return false
  }
  async function quoteChannel(){
    if(!onQuoteChannel||busy||channelQuoteBusy||cartMutating)return
    const generation=++channelQuoteGeneration.current, fingerprint=channelFingerprint()
    setChannelQuoteBusy(true);setChannelQuote(null);setChannelReview(true);setCartAdjustmentError('')
    try{
      const q=await onQuoteChannel(buildMenuCartItems(cartProducts,cart,cartBundleSelections,itemNotes))
      if(generation!==channelQuoteGeneration.current||fingerprint!==latestChannelFingerprint.current)return
      if(q.currency!=='CNY'||!Number.isSafeInteger(q.payableMinor)||q.payableMinor<0||!Number.isSafeInteger(q.discountMinor)||q.discountMinor<0||!q.id||!(parseInstant(q.expiresAt)>Date.now()))throw new Error('报价已失效，请重新核对')
      setChannelQuote({...q,fingerprint,provider:onQuoteChannel});setChannelReview(false)
    }catch(e){if(generation===channelQuoteGeneration.current)setCartAdjustmentError(e instanceof Error?e.message:'渠道优惠核对失败')}
    finally{if(generation===channelQuoteGeneration.current)setChannelQuoteBusy(false)}
  }
  const channelQuotePanel=onQuoteChannel&&<div>
    <button type="button" disabled={busy||cartMutating||channelQuoteBusy||!cartProducts.length} onClick={()=>void quoteChannel()}>核对本桌渠道优惠</button>
    {checkoutPricing.quoteId&&<p>渠道优惠后应付 {checkoutAmountText} · 本单优惠 ¥{formatMenuAmount(checkoutPricing.discountMinor!)}，与其他价格券不叠加。</p>}
    {checkoutPricing.needsReview&&<p role="status">{channelQuoteBusy?'正在核对优惠金额…':'优惠报价待核对，请重新核对或明确选择不用券。'}</p>}
    {(channelQuote||channelReview)&&<button type="button" disabled={busy||channelQuoteBusy} onClick={()=>{channelQuoteGeneration.current++;setChannelQuote(null);setChannelReview(false);setCartAdjustmentError('');setConfirmationError('')}}>不用渠道券，按当前价格提交</button>}
  </div>
  async function submit() {
    if (!channelSubmitReady()) return
    if (cartProducts.length === 0 || checkoutBusy || submitDisabled) return
    if (!sponsor && confirmRepeatedQuantities && cartProducts.some(product => (cart[product.id] ?? 0) > 1)) {
      confirmedQuantity.current = null
      await executeSubmit()
      return
    }
    if (sponsor || orderSafety?.requireSubmitConfirmation !== false) {
      setConfirmationError('')
      setConfirmation('submit')
      return
    }
    await executeSubmit()
  }

  function quantityFingerprint() {
    return JSON.stringify({ items: buildMenuCartItems(cartProducts, cart, cartBundleSelections, itemNotes), note: fulfillmentNote.trim() })
  }

  function returnToCart() {
    quantityReview.current = null
    confirmedQuantity.current = null
    setConfirmation(null)
    if (guestSalesMode) setCartOpen(true)
  }

  async function confirmQuantity() {
    const review = quantityReview.current
    if (!review) return
    if (quantityFingerprint() !== review.fingerprint) {
      returnToCart()
      setCartAdjustmentError('同桌购物车已经变化，请核对最新商品和数量后重新提交。')
      return
    }
    confirmedQuantity.current = review.fingerprint
    await executeSubmit(review.duplicateOrderId)
  }

  async function executeSubmit(duplicateOrderId?: string) {
    if (!channelSubmitReady()) return
    if (cartProducts.length === 0 || checkoutBusy || submitDisabled || submitInFlight.current) return
    const repeated = cartProducts.filter(product => (cart[product.id] ?? 0) > 1)
      .map(product => ({ id: product.id, name: product.name, quantity: cart[product.id]! }))
    const fingerprint = quantityFingerprint()
    if (!sponsor && confirmRepeatedQuantities && repeated.length && confirmedQuantity.current !== fingerprint) {
      quantityReview.current = { fingerprint, duplicateOrderId }
      setQuantityLines(repeated)
      setConfirmationError('')
      setConfirmation('quantity')
      return
    }
    submitInFlight.current = true
    // Only unsubmitted drafts may be restored. An unknown submission must not
    // silently become a fresh order after reload.
    draftHandedOff.current=true
    clearStaffOrderDraft(draftStorageKey)
    try {
      if(sponsor&&(channelQuote||assistedEnabled||total%100!==0||total<=0||total/100>sponsor.remaining))throw new Error('需在授权额度内整单用分，不可叠加优惠或其他支付')
      if(assistedEnabled && (!assistedMember || !/^[1-9][0-9]*$/.test(assistedInput) || !Number.isSafeInteger(Number(assistedInput))))throw new Error('请核对会员号和抵扣积分')
      await onSubmit(
        buildMenuCartItems(cartProducts,cart,cartBundleSelections,itemNotes),
        { ...(sponsor?{sponsorship:{id:sponsor.id,points:total/100,reviewed:cartProducts.map(p=>({productId:p.id,name:p.name,specification:p.specification??'',quantity:cart[p.id]!,unitPriceMinor:cartUnitAmount(p)})),...(duplicateOrderId?{repeatOf:duplicateOrderId}:{})}}:{}),...(assistedEnabled?{assistedPoints:{memberNo:assistedMember,points:Number(assistedInput)}}:{}),confirmedDuplicateOrderId: duplicateOrderId, fulfillmentNote: fulfillmentNote.trim(), ...(channelQuote?{channelQuoteId:channelQuote.id}:{}) },
      )
      if (controlledCart === undefined) {
        setPersistedCart({})
        setLocalBundleSelections({})
        clearPersistedCart(cartStorageKey)
      }
      setChannelQuote(null);setChannelReview(false)
      setFulfillmentNote('')
      setItemNotes({})
      draftHandedOff.current=false
      setCartOpen(false)
      setLastSubmittedAt(Date.now())
      setConfirmation(null)
      setConfirmationError('')
      setConfirmedDuplicateOrderId('')
      onInteraction?.({ type: 'cart_cleared' })
    } catch (error) {
      if(sponsor&&error instanceof Error&&'code' in error&&error.code==='SPONSOR_REPEAT'&&'conflictingOrderId' in error&&typeof error.conflictingOrderId==='string'){
        setConfirmedDuplicateOrderId(error.conflictingOrderId)
        setConfirmationError(error.message)
        setConfirmation('duplicate')
        return
      }
      if (error instanceof ApiError && error.code === 'GUEST_ORDER_DUPLICATE_CONFIRMATION_REQUIRED') {
        const conflictingOrderId = error.details?.conflictingOrderId
        setConfirmedDuplicateOrderId(typeof conflictingOrderId === 'string' ? conflictingOrderId : '')
        setConfirmationError(error.message)
        setConfirmation('duplicate')
        return
      }
      setConfirmationError(error instanceof Error ? error.message : '订单没有提交，请核对后再试一次')
      setConfirmation('submit')
    } finally {
      submitInFlight.current = false
      confirmedQuantity.current = null
    }
  }

  async function confirmContinuation() {
    if (pendingProductId) {
      if (pendingBundleSelections.length > 0) {
        const added=await setProductQuantity(
          pendingProductId,
          (cart[pendingProductId] ?? 0) + 1,
          'product_added',
          pendingBundleSelections,
        )
        if(!added)return
        setDetailProductId('')
        setDetailChoiceSelections({})
      } else {
        const added=await setProductQuantity(pendingProductId,(cart[pendingProductId]??0)+1,'product_added')
        if(!added)return
      }
    }
    setPendingProductId('')
    setPendingBundleSelections([])
    setConfirmation(null)
    setConfirmationError('')
  }

  function trackRecommendationTool(event: string, metadata: Record<string, string | number | boolean | null> = {}) {
    if (event === 'recommendation_quick_opened') emitInteraction('quick_select_started', { metadata })
    if (event === 'recommendation_quick_answered') emitInteraction('quick_select_answered', { metadata })
    if (event === 'recommendation_quick_completed') emitInteraction('quick_select_completed', { metadata })
    if (event === 'recommendation_quick_closed' && metadata.reason === 'dismissed') {
      emitInteraction('quick_select_exited', { metadata })
    }
    if (event === 'recommendation_shake_revealed') {
      emitInteraction('shake_result_viewed', {
        productId: typeof metadata.productId === 'string' ? metadata.productId : undefined,
        metadata,
      })
    }
  }

  const cartLines = cartProducts.length === 0 ? (
    <div className="menu-cart-empty"><ShoppingCart size={28} /><span>点击商品图片旁的加号</span></div>
  ) : cartProducts.map((product) => (
    <div className="menu-cart-line" key={product.id}>
      <div><strong>{product.name}</strong><span>¥{formatMenuAmount(cartUnitAmount(product))} × {cart[product.id]}</span>
        <label className="menu-item-note"><span>此商品备注{cart[product.id]! > 1 ? '（适用这几份）' : ''}</span>
          <input aria-label={`${product.name}商品备注`} maxLength={300}
            disabled={checkoutBusy || cartReadOnly || cartMutating}
            value={itemNotes[product.id] ?? ''} placeholder="如：少冰、不放香菜"
            onChange={(event) => setItemNotes((current) => ({ ...current, [product.id]: event.target.value }))} />
        </label>
        {(cartBundleSelections[product.id]?.length??0)>0&&<span className="menu-cart-choice-summary">
          {cartBundleSelections[product.id]!.map((unit,index)=><button type="button" key={index}
            disabled={cartReadOnly||cartMutating}
            onClick={()=>editBundleUnit(product,index)}>
            第{index+1}份：{unit.groups.flatMap((selection)=>{
              const group=(product.bundleChoiceGroups??[]).find((candidate)=>candidate.id===selection.groupId)
              return selection.productIds.map((id)=>group?.options.find((option)=>option.productId===id)?.name??'已选菜品')
            }).join('、')} · 修改
          </button>)}
        </span>}
      </div>
      <div className={`menu-stepper${product.productKind!=='bundle'&&(product.maxOrderQuantity ?? 50)>50?' has-direct-input':''}`}>
        <button type="button" title={`移除${product.name}`} disabled={cartReadOnly || cartMutating} onClick={() => removeProduct(product.id)}><Trash2 size={15} /></button>
        {product.productKind!=='bundle'&&(product.maxOrderQuantity ?? 50)>50
          ? <input aria-label={`${product.name}数量`} type="number" inputMode="numeric" min={1} max={product.maxOrderQuantity} value={cart[product.id]} disabled={cartReadOnly || cartMutating} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setProductQuantity(product.id, Number(event.target.value))} />
          : <strong>{cart[product.id]}</strong>}
        <button type="button" title={`增加${product.name}`} disabled={cartReadOnly || cartMutating} onClick={() => changeQuantity(product.id, 1)}><Plus size={15} /></button>
      </div>
    </div>
  ))
  const fulfillmentNoteField = (
    <label className="menu-order-note">
      <span><MessageSquareWarning size={16} />订单备注 <small>选填 · 相关岗位会重点看到</small></span>
      <textarea
        value={fulfillmentNote}
        maxLength={300}
        rows={2}
        placeholder="如：少冰、不要香菜、酒水和小食一起上"
        onChange={(event) => setFulfillmentNote(event.target.value)}
      />
      <b>{fulfillmentNote.length}/300</b>
    </label>
  )
  const detailProduct = orderedProducts.find((product) => product.id === detailProductId) ?? null
  const detailComponents = detailProduct?.bundleComponents?.map((component) => ({
    ...component,
    product: orderedProducts.find((product) => product.id === component.productId),
  })).filter((component) => component.product) ?? []
  const detailComparisonAmount = detailProduct
    ?selectedBundleComparisonAmount(detailProduct,detailChoiceSelections)
      ??bundleComparisonAmount(detailProduct, orderedProducts)
    :null
  const detailSavingsAmount = detailProduct && detailComparisonAmount !== null
    ? detailComparisonAmount - detailProduct.listPriceAmount
    : 0
  const detailQuantity = detailProduct ? cart[detailProduct.id] ?? 0 : 0
  const detailChoiceGroups=detailProduct?.bundleChoiceGroups??[]
  const detailChoicesComplete=detailChoiceGroups.every((group)=>(detailChoiceSelections[group.id]?.length??0)===group.selectionCount)
  const upgradeProduct = orderedProducts.find((product) => product.id === upgradePromptProductId) ?? null
  const upgradeSourceProduct = orderedProducts.find((product) => product.id === upgradeSourceProductId) ?? null

  const comparingAsGuest = !staffAssisted && comparisonOptions.length > 0
  const recommendationParty = `${Math.max(1, partySize)} 位${recommendationScene && recommendationScene !== 'unsure' ? ` · ${recommendationSceneLabels[recommendationScene] ?? '同行'}` : ''}`
  const recommendationMeta = (
    <span className="menu-recommendation-heading-meta">
      <span className="menu-recommendation-heading-meta-full">已按 {recommendationParty}筛选</span>
      <span className="menu-recommendation-heading-meta-compact">{recommendationParty}已筛选</span>
    </span>
  )
  const recommendationTools = <GuestRecommendationTools
        context={recommendationContext}
        onContextChange={updateRecommendationContext}
        shakeProduct={orderedProducts.find((product) => product.id === shakeProductId) ?? null}
        shakeCount={shakeProductIds.length}
        shakeLimit={3}
        onShake={requestShakeRecommendation}
        onOpenProduct={openProductDetail}
        onChooseProduct={chooseRecommendedProduct}
        onInteraction={trackRecommendationTool}
      />

  return (
    <section className={`menu-ordering-workspace${compactCart && itemCount > 0 ? ' has-compact-cart' : ''}${deemphasizeCollapsedTotal ? ' has-gentle-cart-summary' : ''}${guestSalesMode ? ' is-guest-sales' : ''}${cartReadOnly ? ' is-cart-read-only' : ''}`}>
      {(!staffAssisted || tableControl) && <header className="menu-workspace-header">
        <div>
          <span>当前桌台</span>
          <strong>{tableLabel}</strong>
        </div>
        {tableControl}
      </header>}

      {cartAdjustmentError && (!compactCart || !cartOpen) && <div className="menu-confirm-error" role="alert">{cartAdjustmentError}</div>}
      {cartReadOnly && <div className="menu-confirm-error" role="status">{cartReadOnlyMessage}</div>}


      <div className="menu-workspace-body">
        <div className="menu-catalog">
          <nav className="menu-categories" aria-label="菜单分类">
            {(staffAssisted ? assistedMenuViews : guestSalesMode ? guestMenuViews : staffCategories).map((category) => (
              <button
                key={category.id}
                data-testid={guestSalesMode ? `guest-menu-view-${category.id}` : undefined}
                className={[
                  (guestSalesMode ? guestMenuView === category.id : categoryId === category.id) ? 'is-active' : '',
                  guestSalesMode && !staffAssisted && category.id === 'search' ? 'is-search-shortcut' : '',
                ].filter(Boolean).join(' ')}
                onClick={() => {
                if (guestSalesMode) changeGuestMenuView(category.id as typeof guestMenuViews[number]['id'])
                else {
                  setCategoryId(category.id)
                  emitInteraction('category_viewed', { categoryId: category.id })
                }
              }}
              >
                {category.name}
              </button>
            ))}
          </nav>
          {guestSalesMode && guestMenuView === 'drinks' && <nav className="menu-subcategories" aria-label="酒水分类">
            {beverageFamilies.map((family) => <button
              key={family.id}
              className={beverageFamily === family.id ? 'is-active' : ''}
              onClick={() => {
                setBeverageFamily(family.id)
                emitInteraction('category_viewed', { categoryId: `drinks:${family.id}` })
              }}
            >{family.name}</button>)}
          </nav>}
          {guestSalesMode && !staffAssisted && (renderGuestTools ? renderGuestTools(recommendationTools) : recommendationTools)}
          {staffAssisted && guestMenuView === 'recommend' && !searchQuery.trim() && recommendationTools}
          {guestSalesMode && guestMenuView === 'recommend' && !searchQuery.trim() && !comparingAsGuest && <header className="menu-recommendation-heading">
            <div><strong>今夜甄选</strong></div>
            {recommendationMeta}
          </header>}
          {guestSalesMode && guestMenuView === 'recommend' && !searchQuery.trim() && recommendationFeedback && <div className="menu-recommendation-feedback" role="status" aria-live="polite" data-testid="recommendation-updated-feedback">
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>{recommendationFeedback}</span>
          </div>}
          {guestSalesMode && guestMenuView === 'recommend' && !searchQuery.trim() && comparisonOptions.length > 0 && <section className="menu-recommendation-compare" aria-label="今夜推荐方案对比">
            <header>
              {comparingAsGuest ? recommendationMeta : <strong>{comparisonOptions.length >= 3 ? '三款都适合今晚' : '今晚适合您的选择'}</strong>}
              {comparisonOptions.length > 1 && <span className="menu-comparison-hint">左右滑动比较酒型、价格和内容</span>}
            </header>
            <div className={`menu-recommendation-options has-${Math.min(3, comparisonOptions.length)}`}>
              {comparisonOptions.map((option) => {
                const product = option.product
                const headline = recommendationConfig(product).headline || option.reason
                const quantity = cart[product.id] ?? 0
                const status = availability.get(product.id)!
                const comparisonAmount = bundleComparisonAmount(product, orderedProducts)
                const savingsAmount = comparisonAmount !== null ? comparisonAmount - product.listPriceAmount : 0
                const savingsRatio = comparisonAmount && comparisonAmount > 0 ? savingsAmount / comparisonAmount : 0
                const roleLabel = option.role === 'lighter' ? '轻松开始'
                  : option.role === 'primary' ? '今晚正好'
                    : option.role === 'complete' ? '更完整'
                      : recommendationConfig(product).badge || comparisonFamilyLabels[product.beverageFamily ?? ''] || '换种风格'
                const chooseLabel = option.role === 'lighter' ? '加入本次订单'
                  : option.role === 'primary' ? '加入本次订单'
                    : option.role === 'complete' ? '加入本次订单'
                      : '加入本次订单'
                return <article
                  className={`menu-recommendation-option is-${option.role}${status.orderable ? '' : ' is-unavailable'}`}
                  data-testid={`menu-product-${product.id}`}
                  key={product.id}
                >
                  <button type="button" className="menu-recommendation-option-media" onClick={() => openProductDetail(product)} aria-label={`查看${product.name}详情`}>
                    {product.imageUrl ? <img src={product.imageUrl} alt={product.name} loading="eager" decoding="async" /> : <span>{product.name.slice(0, 1)}</span>}
                    <b className={option.role === 'primary' ? 'is-popular' : undefined}>
                      {option.role === 'primary' && <span className="menu-popular-mark"><ThumbsUp size={11} strokeWidth={2.2} aria-hidden="true" /></span>}
                      <span>{option.role === 'primary' ? '人气优选' : roleLabel}</span>
                    </b>
                  </button>
                  {status.orderable && quantity === 0 && <button
                    type="button"
                    className="menu-recommendation-quick-add"
                    aria-label={`快速加入${product.name}`}
                    disabled={cartMutating}
                    onClick={() => changeQuantity(product.id, 1)}
                  ><Plus size={19} strokeWidth={2.5} /></button>}
                  <div className="menu-recommendation-option-copy">
                    <button type="button" className="menu-recommendation-option-title" aria-label={`查看${product.name}详情`} onClick={() => openProductDetail(product)}>
                      <strong>{product.name}</strong>
                      {headline && headline.trim() !== product.name.trim() && <span>{headline}</span>}
                    </button>
                    <p>{menuProductContents(product, orderedProducts)}</p>
                    <div className="menu-recommendation-option-value">
                      <strong>¥{formatMenuAmount(product.listPriceAmount)}</strong>
                      {savingsRatio >= .1
                        ? <span>单点{(product.bundleChoiceGroups?.length??0)>0?'至少 ': ' '}¥{formatMenuAmount(comparisonAmount!)}<b>{(product.bundleChoiceGroups?.length??0)>0?'至少省':'少付'} ¥{formatMenuAmount(savingsAmount)}</b></span>
                        : <span><b>组合已配齐</b></span>}
                    </div>
                    {!status.orderable ? <button className="menu-recommendation-choose" disabled><Clock3 size={16} />{status.label}</button>
                      : quantity === 0 ? <button className="menu-recommendation-choose" disabled={cartMutating} onClick={() => changeQuantity(product.id, 1)}><Plus size={16} />{chooseLabel}</button>
                        : <div className="menu-recommendation-selected">
                          <button aria-label={`减少${product.name}`} title={`减少${product.name}`} disabled={cartMutating} onClick={() => changeQuantity(product.id, -1)}><Minus size={16} /></button>
                          <span>已选 {quantity}</span>
                          <button aria-label={`增加${product.name}`} title={`增加${product.name}`} disabled={cartMutating} onClick={() => changeQuantity(product.id, 1)}><Plus size={16} /></button>
                        </div>}
                  </div>
                </article>
              })}
            </div>
          </section>}
          {guestSalesMode && guestMenuView === 'recommend' && !searchQuery.trim() && <section className="menu-recommendation-browse" aria-label="继续浏览菜单">
            <div><strong>继续逛逛</strong><span>单点酒水和小食也可以慢慢选</span></div>
            <button type="button" onClick={() => changeGuestMenuView('drinks')}>看酒水<ChevronRight size={15} /></button>
            <button type="button" onClick={() => changeGuestMenuView('food')}>看小食<ChevronRight size={15} /></button>
          </section>}
          <div className="menu-search-toolbar">
            <label className="menu-search-control">
              <Search size={18} aria-hidden="true" />
              <input
                ref={searchInput}
                aria-label="搜索菜单商品"
                autoComplete="off"
                enterKeyHint="search"
                inputMode="search"
                placeholder="搜索酒水、小食、组合或规格"
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setSearchQuery('')
                    event.currentTarget.blur()
                  }
                }}
              />
              {searchQuery && (
                <button type="button" title="清除搜索" aria-label="清除搜索" onClick={() => setSearchQuery('')}>
                  <X size={16} />
                </button>
              )}
            </label>
            <span className="menu-search-count" aria-live="polite">
              {searchQuery
                ? `找到 ${visibleProducts.length} 项`
                : guestSalesMode ? `可搜 ${guestSearchableProductCount} 项` : `共 ${visibleProducts.length} 项`}
            </span>
          </div>
          {(!guestSalesMode || guestMenuView !== 'recommend' || searchQuery.trim() || visibleProducts.length > 0) && <div className={`menu-product-grid${visibleProducts.length === 1 ? ' has-single-product' : ''}`}>
            {visibleProducts.length === 0 && (
              <div className="menu-product-empty">
                {guestSalesMode && guestMenuView === 'recommend' ? <Sparkles size={26} aria-hidden="true" /> : <Search size={26} aria-hidden="true" />}
                <strong>{guestSalesMode && guestMenuView === 'recommend' ? '今夜推荐正在更新' : '没有找到相关商品'}</strong>
                {!guestSalesMode && <span>换个商品名、分类或规格试试</span>}
                {searchQuery && <button type="button" onClick={() => setSearchQuery('')}>清除搜索</button>}{categoryId!=='all'&&<button type="button" onClick={()=>setCategoryId('all')}>清除分类，搜索全部商品</button>}
              </div>
            )}
            {visibleProducts.map((product) => {
              const quantity = cart[product.id] ?? 0
              const status = availability.get(product.id)!
              const recommendationRole: string = ''
              const comparisonAmount = bundleComparisonAmount(product, orderedProducts)
              const savingsAmount = comparisonAmount !== null ? comparisonAmount - product.listPriceAmount : 0
              const recommendation = recommendationConfig(product)
              const rankedRecommendation = rankedRecommendations.find((item) => item.product.id === product.id)
              return (
                <article
                  className={`menu-product${status.orderable ? '' : ' is-unavailable'}${recommendationRole ? ` is-recommendation-${recommendationRole}` : ''}`}
                  data-testid={`menu-product-${product.id}`}
                  key={product.id}
                >
                  <button type="button" className="menu-product-image" onClick={() => openProductDetail(product)} aria-label={`查看${product.name}详情`}>
                    {product.imageUrl ? <img src={product.imageUrl} alt={product.name} loading="lazy" decoding="async" /> : <div>{product.name.slice(0, 1)}</div>}
                    {status.orderable
                      ? <span>{recommendationRole === 'primary' ? recommendation.badge || '今晚正好' : recommendationRole === 'lighter' ? '轻松一点' : recommendationRole === 'complete' ? '更完整' : customerFacingProductTag(product) ?? (product.productKind === 'bundle' ? '组合甄选' : '')}</span>
                      : <span className={`menu-product-status is-${status.state}`}>{status.label}</span>}
                  </button>
                  <div className="menu-product-info">
                    <button type="button" className="menu-product-title" aria-label={`查看${product.name}详情`} onClick={() => openProductDetail(product)}><strong>{product.name}</strong><span>{product.specification}</span></button>
                    <p>{status.orderable
                      ? (recommendationRole ? recommendation.headline || recommendation.reason || rankedRecommendation?.reason : product.description) || '门店现制现送'
                      : status.label}</p>
                    {product.productKind === 'bundle' && savingsAmount > 0 && <small className="menu-product-value">单点{(product.bundleChoiceGroups?.length??0)>0?'至少':'合计'} ¥{formatMenuAmount(comparisonAmount!)} · {(product.bundleChoiceGroups?.length??0)>0?'至少省':'少付'} ¥{formatMenuAmount(savingsAmount)}</small>}
                    <footer>
                      <b>¥{(product.listPriceAmount / 100).toFixed(0)}</b>
                      {!status.orderable ? (
                        <button className="menu-unavailable-button" title={status.label} aria-label={`${product.name}暂不可点，${status.label}`} disabled><Clock3 size={18} /></button>
                      ) : quantity === 0 ? (
                        <button type="button" className="menu-add-button" title={`加入${product.name}`} aria-label={`加入${product.name}`} disabled={cartMutating} onClick={() => changeQuantity(product.id, 1)}><Plus size={20} strokeWidth={2.5} /></button>
                      ) : (
                        <div className={`menu-stepper${product.productKind!=='bundle'&&(product.maxOrderQuantity ?? 50)>50?' has-direct-input':''}`}>
                          <button type="button" title={`减少${product.name}`} disabled={cartMutating} onClick={() => changeQuantity(product.id, -1)}><Minus size={17} /></button>
                          {product.productKind!=='bundle'&&(product.maxOrderQuantity ?? 50)>50
                            ? <input aria-label={`${product.name}数量`} type="number" inputMode="numeric" min={1} max={product.maxOrderQuantity} value={quantity} disabled={cartMutating} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setProductQuantity(product.id, Number(event.target.value))} />
                            : <strong>{quantity}</strong>}
                          <button type="button" title={`增加${product.name}`} disabled={cartMutating} onClick={() => changeQuantity(product.id, 1)}><Plus size={17} /></button>
                        </div>
                      )}
                    </footer>
                  </div>
                </article>
              )
            })}
          </div>}
        </div>

        {compactCart ? <>
          {cartOpen && <button className="menu-cart-drawer-backdrop" type="button" aria-label="关闭购物车" onClick={() => setCartOpen(false)} />}
          {cartOpen && (
            <aside className="menu-cart-drawer" role="dialog" aria-modal="true" aria-label="购物车明细">
              <div className="menu-cart-heading"><ShoppingCart size={20} /><strong>本次待提交</strong><span>{itemCount} 件</span><button className="icon-button" title="关闭购物车" onClick={() => setCartOpen(false)}><X size={18} /></button></div>
              {cartAdjustmentError && <div className="menu-confirm-error" role="alert">{cartAdjustmentError}</div>}
              <div className="menu-cart-lines">{cartLines}</div>
              {fulfillmentNoteField}{!assistedEnabled && channelQuotePanel}{staffPointsPanel}
              <footer className="menu-cart-drawer-footer">
                <div><span>{checkoutPricing.label}</span><strong>{checkoutAmountText}</strong></div>
                <button className="menu-submit-button" disabled={cartProducts.length === 0 || checkoutBusy || submitDisabled || checkoutPricing.needsReview} onClick={() => void submit()}>
                  <Check size={18} />{cartMutating ? '正在同步选择' : busy ? '正在提交' : submitLabel}
                </button>
              </footer>
            </aside>
          )}
          {itemCount > 0 && <aside className="menu-cart-dock" aria-label="订单结算">
            <button
              className="menu-cart-summary"
              type="button"
              disabled={itemCount === 0}
              aria-expanded={cartOpen}
              aria-label={`查看本次购物车，待提交${itemCount}件，${checkoutPricing.label}${checkoutAmountText}`}
              onClick={() => setCartOpen((open) => !open)}
            >
              <span className="menu-cart-summary-icon"><ShoppingCart size={20} /><b>{itemCount}</b></span>
              <span className="menu-cart-summary-copy">
                <strong>{itemCount > 0 ? `本次待提交 ${itemCount} 件` : '本次还未选择'}</strong>
                <small>{itemCount > 0 ? (deemphasizeCollapsedTotal ? `打开核对 · ${checkoutPricing.label} ${checkoutAmountText}` : `查看明细 · ${checkoutPricing.label} ${checkoutAmountText}`) : '与右上角历史订单相互独立'}</small>
              </span>
            </button>
            <button className="menu-submit-button" disabled={cartProducts.length === 0 || checkoutBusy || submitDisabled} onClick={() => setCartOpen(true)}>
              {cartMutating ? '正在同步' : submitDisabled ? submitLabel : '查看已选'}<ChevronRight size={18} />
            </button>
          </aside>}
        </> : (
          <aside className="menu-cart-panel">
            <div className="menu-cart-heading"><ShoppingCart size={20} /><strong>已选商品</strong><span>{itemCount} 件</span></div>
            <div className="menu-cart-lines">{cartLines}</div>
            {fulfillmentNoteField}{!assistedEnabled && channelQuotePanel}{staffPointsPanel}
            <div className="menu-cart-total"><span><ShoppingCart size={16} /><b>{itemCount}</b>件 · {checkoutPricing.label}</span><strong>{checkoutAmountText}</strong></div>
            <button className="menu-submit-button" disabled={cartProducts.length === 0 || checkoutBusy || submitDisabled || checkoutPricing.needsReview} onClick={() => void submit()}>
              <Check size={19} />{cartMutating ? '正在同步选择' : busy ? '正在提交' : submitLabel}
            </button>
            <p className="menu-submit-hint">{submitHint}</p>
          </aside>
        )}
      </div>

      {detailProduct && <>
        <button className="menu-detail-backdrop" type="button" aria-label="关闭商品详情" onClick={() => { setDetailProductId('');setEditingBundleUnit(null) }} />
        <aside className="menu-detail-drawer" role="dialog" aria-modal="true" aria-label={`${detailProduct.name}商品详情`}>
          <header>
            <div><small>{detailProduct.productKind === 'bundle' ? 'CURATED FOR TONIGHT' : detailProduct.categoryName ?? 'M-BOX MENU'}</small><h2>{detailProduct.name}</h2><span>{detailProduct.specification}</span></div>
            <button className="icon-button" title="关闭商品详情" onClick={() => { setDetailProductId('');setEditingBundleUnit(null) }}><X size={18} /></button>
          </header>
          <div className="menu-detail-media">{detailProduct.imageUrl
            ? <img src={detailProduct.imageUrl} alt={detailProduct.name} />
            : <span>{Array.from(detailProduct.name)[0]}</span>}</div>
          <div className="menu-detail-content">
            <p>{detailProduct.description || '门店现制现送，确认后为您安排。'}</p>
            {detailComponents.length > 0 && <section className="menu-detail-components">
              <header><strong>这份组合包含</strong><span>{detailComponents.length}款酒水与小食</span></header>
              <div>{detailComponents.map((component) => {
                const product = component.product!
                return <article key={component.productId}>
                  <div className="menu-detail-component-media">{product.imageUrl
                    ? <img src={product.imageUrl} alt="" loading="lazy" decoding="async" />
                    : <span aria-hidden="true">{Array.from(product.name)[0]}</span>}</div>
                  <div className="menu-detail-component-copy">
                    <strong>{product.name}</strong>
                    {product.specification && <small>{product.specification}</small>}
                    <p>{product.description || '按门店标准为您准备。'}</p>
                  </div>
                  <b>× {component.quantity}</b>
                </article>
              })}</div>
            </section>}
            {detailChoiceGroups.map((group)=><section className="menu-detail-choice-group" key={group.id}>
              <header><strong>{group.name}</strong><span>请选择 {group.selectionCount} 款</span></header>
              <div>{group.options.map((option)=>{
                const selected=(detailChoiceSelections[group.id]??[]).includes(option.productId)
                return <button type="button" key={option.productId}
                  className={selected?'is-selected':''}
                  disabled={option.available===false}
                  aria-pressed={selected}
                  onClick={()=>toggleDetailChoice(group.id,option.productId,group.selectionCount)}>
                  <span><strong>{option.name??'可选菜品'}</strong><small>{option.quantity>1?`每份 × ${option.quantity}`:(option.unavailableReason??'包含 1 份')}</small></span>
                  <b>{selected?'已选':'选择'}</b>
                </button>
              })}</div>
            </section>)}
            {detailProduct.productKind === 'bundle' && detailSavingsAmount > 0 && <section className="menu-detail-value">
              <span>{detailChoicesComplete?'按所选菜品单点合计':'单点最低合计'} <s>¥{formatMenuAmount(detailComparisonAmount!)}</s></span>
              <strong>{detailChoicesComplete?'这份安排少付':'至少可省'} ¥{formatMenuAmount(detailSavingsAmount)}</strong>
            </section>}
            <section className="menu-detail-service">
              <span>{recommendationConfig(detailProduct).singleWaveEligible ? '按一轮集中准备，尽量一次上齐' : '按现场最佳状态分批送达'}</span>
              {recommendationConfig(detailProduct).expectedPrepMinutes > 0 && <small>预计约 {recommendationConfig(detailProduct).expectedPrepMinutes} 分钟开始出品</small>}
            </section>
          </div>
          <footer>
            <div><small>今晚价格</small><strong>¥{formatMenuAmount(detailProduct.listPriceAmount)}</strong></div>
            {detailProduct.productKind==='bundle'?<button
              className="menu-submit-button"
              data-haptic="action"
              disabled={availability.get(detailProduct.id)?.orderable !== true || cartMutating || !detailChoicesComplete}
              onClick={()=>void addConfiguredBundle(detailProduct)}
            >{editingBundleUnit?<Check size={18}/>:<Plus size={18} />}{detailChoiceGroups.length>0
                ?(detailChoicesComplete?(editingBundleUnit?`保存第${editingBundleUnit.unitIndex+1}份`:'确认选择并加入'):'请先完成选择')
                :'加入购物车'}</button>:detailQuantity===0?<button
              className="menu-submit-button"
              data-haptic="action"
              disabled={availability.get(detailProduct.id)?.orderable !== true || cartMutating}
              onClick={()=>changeQuantity(detailProduct.id,1)}
            ><Plus size={18}/>加入购物车</button>:<div className="menu-detail-stepper" aria-label={`${detailProduct.name}已选${detailQuantity}件`}>
              <button type="button" aria-label={`减少${detailProduct.name}`} disabled={cartMutating} onClick={()=>changeQuantity(detailProduct.id,-1)}><Minus size={18}/></button>
              <span><small>已加入购物车</small><strong>{detailQuantity} 件</strong></span>
              <button type="button" aria-label={`增加${detailProduct.name}`} disabled={cartMutating} onClick={()=>changeQuantity(detailProduct.id,1)}><Plus size={18}/></button>
            </div>}
          </footer>
        </aside>
      </>}

      {guestSalesMode && upgradeProduct && upgradeSourceProduct && upgradeProduct.listPriceAmount > upgradeSourceProduct.listPriceAmount && <div className="menu-upgrade-backdrop" role="presentation" onClick={() => {
        setUpgradePromptProductId('')
        setUpgradeSourceProductId('')
      }}>
        <section className="menu-upgrade-dialog" role="dialog" aria-modal="true" aria-label="升级今晚选择" onClick={(event) => event.stopPropagation()}>
          <small>再完整一点</small>
          <h2>加 ¥{formatMenuAmount(upgradeProduct.listPriceAmount - upgradeSourceProduct.listPriceAmount)}，换成{upgradeProduct.name}</h2>
          <p>{recommendationConfig(upgradeProduct).reason || upgradeProduct.description || '更适合今晚完整地喝一轮。'}</p>
          <footer>
            <button className="secondary-button" onClick={() => {
              setUpgradePromptProductId('')
              setUpgradeSourceProductId('')
            }}>保持现在这样</button>
            <button className="primary-button" onClick={() => {
              removeProduct(upgradeSourceProduct.id)
              void setProductQuantity(upgradeProduct.id, 1)
              emitInteraction('upgrade_accepted', {
                productId: upgradeProduct.id,
                metadata: { fromProductId: upgradeSourceProduct.id },
              })
              setUpgradePromptProductId('')
              setUpgradeSourceProductId('')
            }}>升级这一份</button>
          </footer>
        </section>
      </div>}

      {confirmation && <div className="menu-confirm-backdrop" role="presentation" onClick={() => { if (!checkoutBusy) returnToCart() }}>
        <section className="menu-confirm-dialog" role="dialog" aria-modal="true" aria-label={confirmation === 'quantity' ? '确认商品数量' : confirmation === 'continue' ? '确认继续加单' : complimentaryMode ? '确认赠送' : sponsor?'确认扣分并上单':'确认上单'} onClick={(event) => event.stopPropagation()}>
          <header>
            <span className={confirmation === 'duplicate' ? 'is-warning' : ''}>{confirmation === 'duplicate' ? <AlertTriangle size={22} /> : complimentaryMode ? <Gift size={22} /> : <ShoppingCart size={22} />}</span>
            <div><small>{confirmation === 'continue' ? 'CONTINUE ORDER' : complimentaryMode ? 'GIFT CHECK' : 'ORDER CHECK'}</small><h2>{confirmation === 'quantity' ? '以下商品点了多份，数量是否正确？' : confirmation === 'duplicate' ? '刚刚下过一笔相同订单' : confirmation === 'continue' ? '还要继续加单吗？' : complimentaryMode ? '请确认这次赠送' : '请确认这次上单'}</h2></div>
            <button className="icon-button" title="关闭" disabled={checkoutBusy} onClick={returnToCart}><X size={19} /></button>
          </header>
          {confirmation === 'quantity' ? <>
            <p>请核对本次购物车中的商品数量。</p>
            <div className="menu-confirm-lines">{quantityLines.map(line => <div key={line.id}><span>{line.name}</span><strong>× {line.quantity}</strong></div>)}</div>
          </> : confirmation === 'continue' ? <p>您刚完成一次下单。确认是新一轮加单后再继续，避免手滑重复上单。</p> : <>
            <div className="menu-confirm-lines">{cartProducts.map((product) => <div key={product.id}><span>{product.name}{sponsor&&product.specification?' · '+product.specification:''} × {cart[product.id]}{channelQuote ? ' · 优惠前' : ''}</span><strong>¥{((cartUnitAmount(product) * cart[product.id]!) / 100).toFixed(2)}</strong></div>)}</div>
            <div className="menu-confirm-total"><span>{complimentaryMode ? `赠送价值 · 共 ${itemCount} 件` : `共 ${itemCount} 件 · ${checkoutPricing.label}`}</span><strong>{complimentaryMode ? '客人零应付' : checkoutAmountText}</strong></div>
            {fulfillmentNoteField}{!assistedEnabled && channelQuotePanel}{staffPointsPanel}
            <p>{confirmation === 'duplicate' ? '请先查看订单记录。只有确定需要再上一份相同商品时，才继续加单。' : complimentaryMode ? '确认后按当前登录员工本人的赠送权限校验，零应付并直接送往吧台或厨房。' : '确认后订单会送到吧台或厨房，请勿连续点击或重复提交。'}</p>
          </>}
          {confirmation === 'quantity' && channelQuotePanel}
          {confirmationError && <div className="menu-confirm-error" role="alert">{confirmationError}</div>}
          <footer>
            <button className="secondary-button" disabled={checkoutBusy} onClick={returnToCart}>{confirmation === 'quantity' ? '否，返回购物车' : '再看看'}</button>
            <button className="primary-button" data-haptic="action" disabled={isMenuConfirmationDisabled({
              busy: checkoutBusy,
              submitDisabled: submitDisabled || checkoutPricing.needsReview,
              confirmation,
              confirmedDuplicateOrderId,
            })} onClick={() => {
              if (confirmation === 'quantity') void confirmQuantity()
              else if (confirmation === 'continue') void confirmContinuation()
              else void executeSubmit(confirmation === 'duplicate' ? confirmedDuplicateOrderId : undefined)
            }}><Check size={17} />{cartMutating ? '正在同步选择' : busy ? '正在提交' : confirmation === 'quantity' ? '是，确认提交' : confirmation === 'duplicate' ? (sponsor?'再次扣分并加单':'确认继续加单') : confirmation === 'continue' ? '继续选商品' : complimentaryMode ? '确认赠送' : sponsor?'确认扣分并上单':'确认上单'}</button>
          </footer>
        </section>
      </div>}
    </section>
  )
}

function menuHaptic(duration: number): void {
  if (typeof navigator === 'undefined' || !('vibrate' in navigator)) return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  navigator.vibrate(duration)
}
