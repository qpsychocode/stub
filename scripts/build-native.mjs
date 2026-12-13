import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, readdirSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

if (process.platform === 'darwin') {
  execFileSync('rustc',['--edition=2021','-O','-C','strip=symbols','scripts/mac-install.rs','-o','resources/stub-install'],{stdio:'inherit'})
}
const cwd = resolve('src/native')
const lib = {win32:'stub_core.dll', darwin:'libstub_core.dylib', linux:'libstub_core.so'}[process.platform]
if (!lib) throw Error('Unsupported platform')
const dest = resolve('resources/stub-core.node')
const stamp = resolve(cwd,'target/stub-core.sha256')
function fingerprint() {
  const hash = createHash('sha256').update(process.platform + '-' + process.arch)
  const files = readdirSync(resolve(cwd,'src'),{recursive:true}).filter(f => f.endsWith('.rs')).sort()
  for (const file of ['Cargo.toml','Cargo.lock', ...files.map(f=>'src/'+f)]) {
    hash.update(file).update(readFileSync(resolve(cwd,file)))
  }
  return hash.update(readFileSync(dest)).digest('hex')
}
// A running Windows app can lock its loaded DLL. Reuse an identical local build.
if (process.argv.includes('--if-needed') && !process.env.CI && existsSync(stamp) && existsSync(dest)
    && readFileSync(stamp,'utf8') === fingerprint()) process.exit(0)

const log = execFileSync('cargo', ['build','--release','--locked','--message-format=json-render-diagnostics'], {
  cwd, encoding:'utf8', stdio:['ignore','pipe','inherit'],maxBuffer:8*1024*1024
})
const artifact = log.trim().split('\n').map(line=>JSON.parse(line))
  .find(item=>item.reason==='compiler-artifact' && item.target.name==='stub_core')
copyFileSync(artifact.filenames.find(f=>f.endsWith(lib)),dest)
const api = createRequire(import.meta.url)(dest)
if (typeof api.countTokens !== 'function' || (process.platform !== 'linux' && typeof api.detect !== 'function')) {
  throw Error('Missing native entry points for '+process.arch)
}
mkdirSync(resolve(cwd,'target'),{recursive:true})
writeFileSync(stamp,fingerprint())
