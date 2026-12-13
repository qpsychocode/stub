import { build } from 'vite'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../ios/web/',import.meta.url))
const outDir = resolve(root,'../STUB/www')
execFileSync(process.execPath,[resolve(root,'../../scripts/make-icon.mjs'),'--ios'])
// A classic script and local stylesheet work under WKWebView's read-only file
// origin, without a web server, remote dependencies, or relaxed CORS settings.
await build({
  configFile:false, root, publicDir:false,
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{
    outDir, emptyOutDir:true, target:'safari17', minify:true,
    lib:{entry:resolve(root,'main.tsx'),formats:['iife'],name:'StubPhone',fileName:()=> 'app.js',cssFileName:'app'}
  }
})
copyFileSync(resolve(root,'index.html'),resolve(outDir,'index.html'))
const licenses = ['react','react-dom','scheduler','lucide-react','marked','@fontsource/onest','@fontsource/unbounded','@fontsource/jetbrains-mono']
writeFileSync(resolve(outDir,'LICENSES.txt'),licenses.map(name=>
  name+'\n'+readFileSync(resolve(root,'../../node_modules',name,name==='marked'?'LICENSE.md':'LICENSE'),'utf8')).join('\n\n'))
if (process.argv.includes('--package')) {
  execFileSync(process.platform==='win32'?'python':'python3',[resolve(root,'../../scripts/package-ios.py')],{stdio:'inherit'})
}
