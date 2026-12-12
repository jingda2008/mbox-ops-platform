const { menuCategoryIdentity, menuCategoryDisplayName } = require('./menu-catalog')

function searchEntry(item, view, fields, ticket) {
  const category = ticket && !item.categoryCode ? null : menuCategoryIdentity(item)
  const child = menuCategoryDisplayName(category?.childName, item.categoryButtonLabels, view)
  const root = menuCategoryDisplayName(category?.topName || (ticket ? '门票' : ''), category?.childCode
    ? item.categoryParentButtonLabels : item.categoryButtonLabels, view)
  fields.push(category?.childName, category?.topName, child, root)
  const values = ticket ? fields : fields.concat(item.aliases || [], item.tasteLabels || [])
  return { category, label: category?.childCode ? child : root, text: values.join(' ').toLowerCase() }
}

// Store only the searchable projection. Prices, stock and image state always
// come from the corresponding row of the current catalogue.
function buildSearchIndex(products, tickets, view, descriptions = {}) {
  return {
    products: products.map(item => {
      const entry = view.uiProducts?.[item.productId]
      const translation = entry && entry[0] === item.name ? entry[1] : ''
      return searchEntry(item, view, [item.name, translation, item.description, descriptions[item.productId], item.includedText], false)
    }),
    tickets: tickets.map(item => searchEntry(item, view,
      ['门票', item.name, item.title, item.areaName, item.day, item.time, item.endTime], true)),
  }
}

function selectMenuRows(index, products, tickets, filters, search) {
  const { selectedCategory, selectedSubcategory, ticketCategoryCode, ticketDay, browseOnly } = filters
  const inTicketCategory = selectedCategory === ticketCategoryCode
  const selectedTicketDate = inTicketCategory && ticketDay
  function select(rows, entries, ticket) {
    const local = [], elsewhere = []
    rows.forEach((item, i) => {
      if (ticket && selectedTicketDate && item.day !== selectedTicketDate) return
      const entry = entries?.[i]
      if (search && !entry.text.includes(search)) return
      const category = entry ? entry.category : ticket && !item.categoryCode ? null : menuCategoryIdentity(item)
      const matches = (selectedCategory === 'all' || category?.topCode === selectedCategory
        || (ticket ? inTicketCategory : selectedCategory === 'bundles' && item.productKind === 'bundle'))
        && (selectedSubcategory === 'all' || category?.childCode === selectedSubcategory)
      if (matches) local.push(item)
      else if (search) elsewhere.push({ ...item, searchCategory: entry.label })
    })
    return local.concat(elsewhere)
  }
  const visibleProducts = select(products, index?.products, false)
  const visibleTickets = select(tickets, index?.tickets, true)
  const leadTicket = selectedCategory === 'all' && !search && visibleProducts.length
    ? visibleTickets.find(ticket => !ticket.saleText) : null
  const leadTicketAfter = leadTicket && !browseOnly
    ? visibleProducts.slice(0, 3).filter(item => item.available).length - 1 : -1
  return { visibleProducts, visibleTickets, ticketsFirst: !!search && inTicketCategory, leadTicket: leadTicket || null, leadTicketAfter }
}

module.exports = { buildSearchIndex, selectMenuRows }
