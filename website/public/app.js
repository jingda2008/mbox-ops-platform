// Older published pages link the header to the homepage's menu summary.
const headerNav = document.querySelector('.header > nav');
const menuLink = headerNav?.querySelector('a[href$="/#menu"], a[href$="/menu/"]');
if (menuLink) {
 const language = document.body.dataset.language;
 const menuPath = '/' + language + '/menu/';
 const labels = {zh:'看菜单', en:'View menu', ja:'メニューを見る', ko:'메뉴 보기', fr:'Voir la carte', de:'Speisekarte', ru:'Смотреть меню'};
 menuLink.href = menuPath;
 menuLink.textContent = labels[language] || menuLink.textContent;
 if (headerNav.firstElementChild !== menuLink) headerNav.prepend(menuLink);
}

if (headerNav) {
 const links = Array.from(headerNav.querySelectorAll('a[href]'));
 function showCurrentSection(destination) {
  const current = links.find(link => link.hash
   ? link.pathname === destination.pathname && link.hash === destination.hash
   : destination.pathname.startsWith(link.pathname));
  for (const link of links) {
   if (link === current) link.setAttribute('aria-current', link.hash ? 'location' : 'page');
   else link.removeAttribute('aria-current');
  }
  if (current) {
   const item = current.getBoundingClientRect();
   const rail = headerNav.getBoundingClientRect();
   if (item.left < rail.left) headerNav.scrollLeft += item.left - rail.left;
   else if (item.right > rail.right) headerNav.scrollLeft += item.right - rail.right;
  }
 }
 const syncLocation = () => showCurrentSection(location);
 headerNav.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (link && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !link.target) {
   showCurrentSection(link);
  }
 });
 syncLocation();
 window.addEventListener('hashchange', syncLocation);
 window.addEventListener('pageshow', syncLocation);
}

const messages=JSON.parse(document.querySelector('#ui-messages')?.textContent||'{}');
const toast=document.querySelector('#toast');let toastTimer;
function notify(text){toast.textContent=text;toast.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.classList.remove('visible'),4000)}
async function copyText(text){try{await navigator.clipboard.writeText(text);notify(messages.copied)}catch{notify(messages.copyFailed)}}
document.querySelector('#language')?.addEventListener('change',e=>{try{localStorage.setItem('mbox.language',e.target.value.split('/')[1])}catch{}const url=new URL(e.target.value,location.origin);if(location.hash)url.hash=location.hash;if(location.search&&e.target.value.includes('/menu/'))url.search=location.search;location.href=url.href});
document.querySelectorAll('[data-copy]').forEach(b=>b.addEventListener('click',()=>copyText(b.dataset.copy)));
let activeFilter='all';
const foldSearch = value => value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
function filterMenu(){
 const search=document.querySelector('#menu-search');
 if(!search)return;
 const terms=foldSearch(search.value.trim()).split(/\s+/);
 let visible=0;
 for(const item of document.querySelectorAll('.catalog-item')){
  const text=foldSearch(item.dataset.search);
  const matches=(activeFilter==='all'||item.dataset.group===activeFilter)&&terms.every(term=>text.includes(term));
  item.hidden=!matches;
  if(matches)visible++;
 }
 const count=document.querySelector('#result-count');
 count.textContent=visible+' '+(count.dataset.suffix||count.textContent.replace(/^\d+\s*/,''));
 document.querySelector('#no-results').hidden=visible>0;
 document.querySelectorAll('.filter').forEach(button=>{
  const active=button.dataset.filter===activeFilter;
  button.classList.toggle('active',active);
  button.setAttribute('aria-pressed',String(active));
 });
}
document.addEventListener('input',e=>{if(e.target.id==='menu-search')filterMenu()});
document.addEventListener('click',e=>{const b=e.target.closest('.filter');if(b){activeFilter=b.dataset.filter;filterMenu()}});
document.addEventListener('click',event=>{
 if(event.target.closest('#reset-menu')){
  const search=document.querySelector('#menu-search');search.value='';activeFilter='all';filterMenu();search.focus();
 }
});
function initializeMenu(query=new URLSearchParams(location.search).get('q')||'',filter='all'){const search=document.querySelector('#menu-search');if(search){search.value=query;activeFilter=filter;filterMenu()}}
window.addEventListener('menu-updated',e=>initializeMenu(e.detail.query,e.detail.filter));initializeMenu();

// Keep the homepage email prominent on already-running SSR releases.
// New builds include the same block in HTML; do not duplicate it.
(()=>{
 const hero=document.querySelector('.hero-copy');
 if(!hero||hero.querySelector('.hero-contact'))return;
 const actions=hero.querySelector('.hero-actions');
 const source=document.querySelector('.contact-email-line');
 if(!actions||!source)return;
 const contact=document.createElement('div');contact.className='hero-contact';
 contact.append(source.cloneNode(true));actions.before(contact);
})();
