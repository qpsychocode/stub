// Isolated Electron harness. No real desktop controls, profiles, consent UI or outside pages.
import {build} from 'vite'
import {join} from 'node:path'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import electron from 'electron'

const profile=mkdtempSync(join(tmpdir(),'stub-browser-'))
try {
  await build({configFile:false,publicDir:false,logLevel:'error',build:{
    outDir:profile,emptyOutDir:false,
    lib:{entry:'scripts/agent-tools-fixture.ts',formats:['cjs'],fileName:()=> 'tools.cjs'},
    rolldownOptions:{external:['electron',/^node:/]}
  }})
  execFileSync(electron,[join(profile,'tools.cjs'),'--user-data-dir='+profile],{timeout:45000,stdio:'inherit',windowsHide:true})
} finally { rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}) }
