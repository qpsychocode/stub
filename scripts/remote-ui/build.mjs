import { build } from 'vite'
import { resolve } from 'node:path'

const outDir = resolve('dist/remote-e2e')
const common = {
  configFile:false, publicDir:false,
  resolve:{alias:{'@shared':resolve('src/shared')}}
}
await build({
  ...common, ssr:{noExternal:['marked']},
  build:{
    outDir, emptyOutDir:false, ssr:resolve('scripts/remote-ui/fixture.mjs'),
    rolldownOptions:{external:['electron'],output:{format:'cjs',entryFileNames:'fixture.cjs'}}
  }
})
await build({
  ...common, define:{'process.env.NODE_ENV':'"production"'},
  build:{
    outDir, emptyOutDir:false,
    lib:{entry:resolve('src/renderer/src/api.ts'),formats:['iife'],name:'Fixture',fileName:()=> 'api.js'}
  }
})
