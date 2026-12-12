import {allPages} from './miniprogram-routes.cjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
const read = name => readFile(new URL('../miniprogram/' + name, import.meta.url), 'utf8')
const config = JSON.parse(await read('app.json'))
const routes = allPages(config)
test('startup keeps the home, table, order, payment and privacy routes in the main package', () => {
  assert.equal(config.pages[0], 'pages/home/index')
  for (const page of ['order', 'account', 'table-tickets', 'privacy', 'service']) {
    assert.ok(config.pages.includes('pages/' + page + '/index'), page)
  }
  assert.equal(routes.length, new Set(routes).size)
  assert.ok(routes.includes('pages/community-detail/index'))
  assert.ok(!config.pages.includes('pages/community-detail/index'))
})
for (const page of routes) {
  test(`${page}: every static template event has a page handler and navigator route exists`, async () => {
    const source = ts.createSourceFile(page + '.js', await read(page + '.js'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const methods = new Set()
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'Page' && ts.isObjectLiteralExpression(node.arguments[0])) {
        for (const property of node.arguments[0].properties) if (property.name) methods.add(property.name.getText(source).replace(/['"]/g, ''))
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    const template = await read(page + '.wxml')
    const handlers = [...template.matchAll(/\b(?:bind|catch):?[\w-]+\s*=\s*"([^"]+)"/g)].map(match => match[1]).filter(name => !name.includes('{{'))
    for (const handler of handlers) assert.ok(methods.has(handler), `${page}: missing ${handler}`)
    for (const match of template.matchAll(/<navigator\b[^>]*\burl="([^"{]+)"/g)) {
      assert.ok(routes.includes(match[1].split('?')[0].replace(/^\//, '')), `${page}: invalid ${match[1]}`)
    }
  })
}
