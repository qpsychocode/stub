// Static checks for both processes, with the Russian tr() keys as the source
// of truth for English strings. This script never executes application code.
import { parse } from '@babel/parser'
import { globSync, readFileSync } from 'node:fs'

const dictionary = new Map(), used = new Map(), errors = []
const files = globSync(['src/**/*.{ts,tsx}', 'scripts/*.mjs', 'electron.vite.config.ts']).sort()
const params = text => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort().join(' ')
function keys(node, line) {
  if (node?.type === 'StringLiteral' && /[А-Яа-яЁё]/.test(node.value)) used.set(node.value,line)
  if (node?.type === 'ConditionalExpression') {
    keys(node.consequent,line)
    keys(node.alternate,line)
  }
}

for (const file of files) {
  const tree = parse(readFileSync(file,'utf8'), {
    sourceType:'module',
    plugins:[['typescript',{dts:file.endsWith('.d.ts')}],...(file.endsWith('.tsx') ? ['jsx'] : [])]
  })
  const visit = node => {
    if (!node || typeof node !== 'object' || !node.type) return
    const location = file+':'+node.loc.start.line
    if (node.type==='DebuggerStatement' || (node.type==='CallExpression' && node.callee?.name==='eval')) {
      errors.push(location+' unexpected debugger or eval')
    }
    if (node.type==='JSXAttribute' && node.name.name==='dangerouslySetInnerHTML') {
      errors.push(location+' render untrusted text with React nodes')
    }
    if (node.type==='VariableDeclarator' && ['EN','chatEnglish'].includes(node.id.name) && node.init?.type==='ObjectExpression') {
      for (const entry of node.init.properties) {
        if (entry.type === 'SpreadElement') continue
        const at = file+':'+entry.loc.start.line
        const key = entry.key.value ?? entry.key.name, value = entry.value.value
        if (!key || !value || params(key)!==params(value)) errors.push(at+' invalid translation or placeholders for '+key)
        if (dictionary.has(key)) errors.push(at+' duplicate translation for '+key+' (also '+dictionary.get(key)+')')
        dictionary.set(key,at)
      }
    }
    if (node.type==='CallExpression' && node.callee.name==='tr') keys(node.arguments[0], location)
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit)
      else if (value?.type) visit(value)
    }
  }
  visit(tree.program)
}
for (const [key,at] of used) if (!dictionary.has(key)) errors.push(at+' missing English translation for '+key)
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else console.log('Lint OK: '+files.length+' files, '+dictionary.size+' translations, '+used.size+' static keys')
