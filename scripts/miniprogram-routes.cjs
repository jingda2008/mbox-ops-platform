// Route checks and screenshots must cover pages loaded on demand as well.
// Language and media packages have no routes.
function allPages(app) {
  const routes = [...app.pages]
  for (const {root, pages} of app.subPackages || app.subpackages || []) {
    for (const page of pages) routes.push(root.replace(/\/$/, '') + '/' + page)
  }
  return routes
}

module.exports = { allPages }
