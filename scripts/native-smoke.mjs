import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'

const core = createRequire(import.meta.url)('../resources/stub-core.node')
const examples = [
  '', '/^\ufeff/,', ' \ufeff\ufeff ', 'Привет, STUB! 🧑🏽‍💻 こんにちは 你好', ' \t\r\n\n   \n ', 'Пример 12345678, abc/def «да»',
  'const code = (arg) => arg?.toUpperCase() ?? "test"\n', '<|endoftext|>', "don't I'M can't",
  '  // comment\r\n    if (ok) {\n      return value / 2\n    }\n',
  JSON.stringify({user:'Что было раньше?',reply:'Контекст проекта\\test'}).repeat(100),
  ...[250000, 500000, 1000000].map(n => ' test'.repeat(n))
]
for (const text of examples) {
  const count = countTokens(text, {disallowedSpecial: new Set()})
  const start = performance.now()
  assert.equal(await core.countTokens(text), count, 'token count for ' + JSON.stringify(text.slice(0, 40)))
  if (count >= 250000) console.log(count, 'tokens', Math.round(performance.now()-start), 'ms')
}
if (process.platform !== 'linux') {
  assert.deepEqual(await core.detect([{names:['stub-smoke-nonexistent-993405'],title:''}]), [false])
}
if (process.platform === 'win32') {
  assert.ok((await core.registeredApps()).every(s => typeof s === 'string'))
}
console.log('Native core OK')
