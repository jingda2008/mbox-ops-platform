import {cocktailIngredients} from './menu-ingredients.js';
import {LIST_COPY} from './menu-copy.js';
import {englishMenuName} from './menu-english.js';
export const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function publicImage(value){
 if(typeof value!=='string')return null;
 return /^\/api\/public\/media-assets\/MA[0-9A-F]{32}$/.test(value)||/^\/menu\/(?:[A-Za-z0-9][A-Za-z0-9_.-]*\/)*[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:jpe?g|png|webp)$/i.test(value)?'https://mbox.shmbox.com'+value:null;
}
export function normalizeMenu(payload){
 const d=payload?.data;
 if(payload?.meta?.complete!==true||d?.schemaVersion!==1||d.currency!=='CNY'||!Array.isArray(d.products)||d.products.length>2000||payload.meta.count!==d.products.length||!Number.isFinite(Date.parse(d.checkedAt))||!/^\w{64}$/.test(d.version))throw Error('Invalid menu snapshot');
 const ids=new Set(),codes=new Set();
 const products=d.products.map(p=>{
  if(typeof p.id!=='string'||!p.id||ids.has(p.id)||typeof p.code!=='string'||!p.code||codes.has(p.code)||typeof p.name!=='string'||!p.name.trim()||p.currency!=='CNY'||!Number.isSafeInteger(p.amountMinor)||p.amountMinor<0||!['available','scheduled','unavailable'].includes(p.availability))throw Error('Invalid menu item');
  ids.add(p.id);codes.add(p.code);
  return {id:p.id,code:p.code,name:p.name,categoryName:String(p.categoryName||'其他'),categoryParentName:p.categoryParentName||null,specification:p.specification||null,description:p.description||null,imageUrl:publicImage(p.imageUrl),amountMinor:p.amountMinor,currency:p.currency,availability:p.availability};
 });
 return {products,version:d.version,checkedAt:d.checkedAt};
}
export const price=p=>'¥'+(p.amountMinor/100).toFixed(2).replace(/\.00$/,'');
// A translation is usable only after its product ID and exact source name are reviewed.
export function displayName(p,lang,translations={}){const t=translations[p.id];return t?.sourceName===p.name&&typeof t[lang]==='string'?t[lang]:p.name;}
function menuGroup(name = '') {
  if (['无酒精', '软饮'].includes(name)) return 1;
  if (['小食', '冷食', '鲜果与冷食'].includes(name)) return 2;
  if (name === '啤酒') return 3;
  if (['葡萄酒', '香槟&起泡酒', '暖冬热红酒'].includes(name)) return 4;
  if (name?.includes('威士忌') || name?.includes('日威')) return 5;
  if (['干邑', '烈酒', '其他烈酒'].includes(name)) return 6;
  if (name?.includes('鸡尾酒')) return 0;
  return null;
}
export function group(product) {
  return menuGroup(product.categoryName) ?? menuGroup(product.categoryParentName) ?? 7;
}
export function renderMenu(data,lang,c,view='catalog',translations={}){
 const e=escapeHTML;
 const products=data?.products||[];
 const status=!data?c.failure:products.length?c.fresh:c.empty;
 const timestamp=data?`<span>${e(c.checked)} · ${e(new Intl.DateTimeFormat(lang,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Shanghai'}).format(new Date(data.checkedAt)))} · Shanghai UTC+8</span>`:'';
 const notice=`<p class="fineprint menu-sync-status" role="status">${e(status)} ${timestamp}</p>`;
 const card=p=>{const reviewedEnglish=displayName(p,'en',translations);
  const english=reviewedEnglish!==p.name?reviewedEnglish:englishMenuName(p);
  const name=lang==='en'&&english?english:displayName(p,lang,translations),g=group(p);
  const ingredients=view==='catalog'?cocktailIngredients(p):null;
  const ingredientLang=lang==='zh'?'zh':'en';
  const tasting=ingredients ? `<p class="menu-ingredients" lang="${ingredientLang}">${e(ingredients[ingredientLang])}</p>` : '';
  const search=[p.name,name,english,p.code,ingredients?.en,ingredients?.zh].filter(Boolean).join(' ');
  const glassLabels={zh:'单杯',en:'per glass',ja:'グラス',ko:'잔당',fr:'au verre',de:'pro Glas',ru:'за бокал'};
  const unit=view==='catalog' && /[（(]单杯[）)]$/.test(p.name) ? `<small class="price-unit">${e(glassLabels[lang]||glassLabels.en)}</small>` : '';
  const selection=view==='catalog'?` data-source-name="${e(p.name)}" data-english="${e(english||'')}" data-code="${e(p.code)}" data-amount="${p.amountMinor}" data-availability="${e(p.availability)}"`:'';
  return `<article class="catalog-item" data-group="${g}" data-search="${e(search)}" data-product-id="${e(p.id)}"${selection}>${p.imageUrl?`<img src="${e(p.imageUrl)}" alt="${e(p.name)}" width="90" height="90" loading="lazy">`:'<div class="menu-image-placeholder" aria-hidden="true">M—BOX</div>'}<div class="menu-item-details"><span class="eyebrow">${e(c.categories[g])}</span><h2 lang="${name===p.name?'zh-CN':lang}">${e(name)}</h2>${name!==p.name?`<p class="original-name" lang="zh-CN">${e(p.name)}</p>`:''}${p.specification?`<p>${e(p.specification)}</p>`:''}${tasting}<small class="menu-item-code">${e(p.code)}</small>${p.availability!=='available'?`<p class="menu-availability">${e(c[p.availability])}</p>`:''}</div><span class="catalog-price">${price(p)}${unit}</span></article>`};
 if(view==='home'){
  const featured=['CK025','CK002','CXF003','CXF010'].map(code=>products.find(p=>p.code===code)).filter(Boolean);
  const budget=['CXW004','dasb11','pijiu6'].map(code=>products.find(p=>p.code===code)).filter(Boolean);
  return `<div id="budget">${notice}</div>`+`<div class="catalog-grid home-menu-grid">${featured.map(card).join('')}</div>`+(budget.length?`<div class="budget-links">${budget.map(p=>`<a href="/${lang}/menu/?q=${encodeURIComponent(p.code)}">${e(displayName(p,lang,translations))} ${price(p)}${p.availability!=='available'?' · '+e(c[p.availability]):''}</a>`).join('')}</div>`:'');
 }
 const listCopy=LIST_COPY[lang]||LIST_COPY.en;
 const categoryPicker=`<label class="menu-category-picker"><span class="sr-only">${e(c.filterLabel)}</span><select id="menu-category"><option value="all">${e(listCopy.all)}</option>${c.categories.map((name,i)=>`<option value="${i}">${e(name)}</option>`).join('')}</select></label>`;
 return notice+`<div class="catalog-tools"><label><span class="sr-only">${e(listCopy.search)}</span><input id="menu-search" type="search" placeholder="${e(listCopy.search)}"></label>${categoryPicker}<span id="result-count" data-suffix="${e(c.count)}" aria-live="polite">${products.length} ${e(c.count)}</span></div><div class="filters" role="group" aria-label="${e(c.filterLabel)}"><button class="filter active" data-filter="all" aria-pressed="true">${e(c.all)}</button>${c.categories.map((n,i)=>`<button class="filter" data-filter="${i}" aria-pressed="false">${e(n)}</button>`).join('')}</div><div class="catalog-grid">${products.map(card).join('')}</div><p id="no-results" hidden>${e(c.noResults)} <button type="button" id="reset-menu">${e(listCopy.reset)}</button></p>`;
}
