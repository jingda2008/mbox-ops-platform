import {escapeHTML as esc, price} from './menu-model.js'
import {LIST_COPY} from './menu-copy.js'

const copy = {
  zh: ['加入清单', '给员工看', '已选', '返回菜单', '减一份', '加一份'],
  en: ['Add to list', 'Show staff', 'Selected', 'Back to menu', 'Remove one', 'Add one'],
  ja: ['リストに追加', 'スタッフに見せる', '選択数', 'メニューに戻る', '1つ減らす', '1つ追加'],
  ko: ['목록에 추가', '직원에게 보여주기', '선택 수량', '메뉴로 돌아가기', '하나 빼기', '하나 추가'],
  fr: ['Ajouter', 'Montrer au personnel', 'Quantité', 'Retour à la carte', 'Retirer une unité', 'Ajouter une unité'],
  de: ['Hinzufügen', 'Personal zeigen', 'Ausgewählt', 'Zurück zur Karte', 'Eins weniger', 'Eins mehr'],
  ru: ['Добавить', 'Показать персоналу', 'Выбрано', 'Назад в меню', 'Убрать одну порцию', 'Добавить одну порцию'],
}
const storageKey = 'mbox.staff-menu-list.v1'
const maxQuantity = 99

function loadList() {
  try {
    const {savedAt, items} = JSON.parse(sessionStorage.getItem(storageKey))
    if (Date.now() - savedAt > 12 * 60 * 60 * 1000 || !Array.isArray(items)) return new Map()
    return new Map(items.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string'
      && typeof item.code === 'string' && typeof item.english === 'string' && Number.isSafeInteger(item.amountMinor)
      && item.amountMinor >= 0 && Number.isInteger(item.quantity) && item.quantity > 0 && item.quantity <= maxQuantity)
      .map(item => [item.id, item]))
  } catch { return new Map() }
}

function install(root) {
  const lang = document.body.dataset.language
  const [add, show, selectedLabel, back, minus, plus] = copy[lang] || copy.en
  const summaryCopy = LIST_COPY[lang] || LIST_COPY.en
  const list = loadList()
  const cards = new Map()
  const bar = document.createElement('div')
  bar.className = 'selection-bar'
  bar.innerHTML = '<div class="selection-summary" aria-live="polite" aria-atomic="true"><span></span><strong></strong></div><button type="button"></button>'
  const open = bar.querySelector('button')
  open.textContent = show
  root.before(bar)
  const dialog = document.createElement('dialog')
  dialog.className = 'selection-sheet'
  dialog.setAttribute('aria-labelledby','selection-title')
  dialog.innerHTML = `<header><h2 id="selection-title" tabindex="-1" autofocus>Menu list <small lang="zh">点单清单</small></h2><button type="button" class="selection-back">${esc(back)}</button></header>
    <p class="selection-handoff"><span lang="en">Show this screen to your server.</span><br><span lang="zh">请核对桌号和以下商品，收款后下单。</span></p>
    <ul></ul><p class="selection-total" aria-live="polite"></p>`
  document.body.append(dialog)
  open.addEventListener('click', () => { renderSheet(); dialog.showModal() })
  dialog.querySelector('.selection-back').addEventListener('click', () => dialog.close())

  function save() {
    try { sessionStorage.setItem(storageKey, JSON.stringify({savedAt:Date.now(), items:[...list.values()]})) } catch {}
  }

  function readCards() {
    cards.clear()
    for (const card of root.querySelectorAll('article[data-source-name]')) {
      const {productId:id, sourceName:name, english, code, amount, availability} = card.dataset
      const item = {id, name, english, code, amountMinor:Number(amount)}
      cards.set(id, {card, item, available:availability==='available'})
      if (list.has(id)) list.set(id, {...item, quantity:list.get(id).quantity})
      const control = document.createElement('div')
      control.className = 'selection-control'
      card.querySelector('.catalog-price').after(control)
      renderControl(id)
    }
    save()
    updateBar()
    if (dialog.open) renderSheet()
  }

  function renderControl(id) {
    const {card, available, item} = cards.get(id)
    const control = card.querySelector('.selection-control')
    const quantity = list.get(id)?.quantity || 0
    const button = (delta, label, text, disabled=false) => `<button type="button" data-delta="${delta}" aria-label="${esc(label+' · '+(lang==='en'&&item.english?item.english:item.name))}" ${disabled?'disabled':''}>${esc(text)}</button>`
    control.innerHTML = quantity
      ? button(-1,minus,'−')+`<span>${quantity}</span>`+button(1,plus,'+',!available||quantity===maxQuantity)
      : available ? button(1,add,add) : ''
  }

  function selectionTotals() {
    let count = 0, amount = 0, pricedCount = 0
    for (const item of list.values()) {
      count += item.quantity
      if (cards.get(item.id)?.available) {
        amount += item.amountMinor * item.quantity
        pricedCount += item.quantity
      }
    }
    return {count, amount, pricedCount}
  }

  function updateBar() {
    const {count, amount, pricedCount} = selectionTotals()
    bar.querySelector('.selection-summary span').textContent = selectedLabel+' · '+count
    const estimate = bar.querySelector('.selection-summary strong')
    estimate.textContent = count === 0 ? '' : pricedCount === count
      ? summaryCopy.estimate+' '+price({amountMinor:amount}) : summaryCopy.confirmTotal
    open.disabled = !count
    bar.classList.toggle('has-items', count > 0)
  }

  function renderSheet() {
    const lines = [...list.values()]
    const {pricedCount, count, amount} = selectionTotals()
    dialog.querySelector('ul').innerHTML = lines.map(item=>{
      const available = cards.get(item.id)?.available === true
      const label = lang === 'en' ? item.english || item.name : item.name
      const step = (delta,verb,disabled=false) => `<button type="button" data-step="${delta}" data-item="${esc(item.id)}" aria-label="${esc(verb+' · '+label)}" ${disabled?'disabled':''}>${delta>0?'+':'−'}</button>`
      const subtotal = price({amountMinor:item.amountMinor*item.quantity})
      const englishFirst = lang !== 'zh' && Boolean(item.english)
      const primary = englishFirst ? item.english : item.name
      const secondary = englishFirst ? item.name : item.english
      return `<li>
        <div class="selection-line">
          <div class="selection-name"><strong lang="${englishFirst?'en':'zh'}">${esc(primary)}</strong>
            ${secondary && secondary !== primary ? `<span lang="${englishFirst?'zh':'en'}">${esc(secondary)}</span>` : ''}
          </div>
          <b class="line-amount">${available?subtotal:'—'}</b>
        </div>
        <div class="selection-line">
          <div class="selection-meta"><small>${esc(item.code)}</small><small>${price(item)} / ${lang==='zh'?'份':'item'}</small></div>
          <div class="selection-steps">${step(-1,minus)}<span>${item.quantity}</span>${step(1,plus,!available||item.quantity>=maxQuantity)}</div>
        </div>
        ${available?'':'<small>Confirm availability · 待员工确认</small>'}
      </li>`
    }).join('')
    const total = dialog.querySelector('.selection-total')
    total.innerHTML = pricedCount === 0
      ? '<span>Confirm total with staff · 金额待员工确认</span>'
      : `<span>${pricedCount < count ? 'Available items · 可售小计' : 'Estimated total · 参考合计'}</span><strong>${price({amountMinor:amount})}</strong>`
  }

  function adjust(id, delta) {
    const current = list.get(id)
    const entry = cards.get(id)
    if (delta > 0 && !entry?.available) return
    const quantity = Math.min(maxQuantity, (current?.quantity || 0) + delta)
    if (quantity <= 0) list.delete(id)
    else list.set(id, {...(entry?.item || current), quantity})
    save()
    updateBar()
    if (entry) renderControl(id)
    if (dialog.open) {
      if (list.size) renderSheet()
      else { dialog.close(); root.querySelector('#menu-search')?.focus() }
    }
  }

  root.addEventListener('click', event=>{
    const button = event.target.closest('button[data-delta]')
    if (!button) return
    const card = button.closest('[data-product-id]')
    adjust(card.dataset.productId, Number(button.dataset.delta))
    const control = card.querySelector('.selection-control')
    const next = control.querySelector(`[data-delta="${button.dataset.delta}"]:not(:disabled)`) || control.querySelector('button:not(:disabled)')
    next?.focus({preventScroll:true})
  })
  dialog.addEventListener('click', event=>{
    const button = event.target.closest('button[data-step]')
    if (!button) return
    adjust(button.dataset.item, Number(button.dataset.step))
    if (dialog.open) {
      const buttons = Array.from(dialog.querySelectorAll('button[data-step]:not(:disabled)'))
      const sameItem = buttons.filter(next => next.dataset.item === button.dataset.item)
      const next = sameItem.find(next => next.dataset.step === button.dataset.step) || sameItem[0] || dialog.querySelector('.selection-back')
      next.focus({preventScroll:true})
    }
  })
  window.addEventListener('menu-updated', readCards)
  const header = document.querySelector('.header')
  if (header) new ResizeObserver(()=>bar.style.top=header.offsetHeight+'px').observe(header)
  readCards()
}

const catalog = document.querySelector('#dynamic-menu[data-view="catalog"]')
if (catalog) install(catalog)
