import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const publicFile = 'src/main/mac-public.json'
export const manifest = 'STUB-mac-update.json'

// Only the public half enters the build tree. Never silently rotate a pinned key.
export function signingKey(root = join(homedir(),'.stub-release'), pin = publicFile) {
  const file = join(root,'mac-update.pem')
  const {key} = JSON.parse(readFileSync(pin,'utf8'))
  if (!existsSync(file)) {
    if (key) throw Error('Restore the original mac-update.pem from the release key backup.')
    mkdirSync(root,{recursive:true,mode:0o700})
    const pair = generateKeyPairSync('ed25519')
    writeFileSync(file,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600,flag:'wx'})
    console.log('Back up the private signing key offline before the next release:',file)
  }
  const secret = createPrivateKey(readFileSync(file))
  const pub = createPublicKey(secret).export({format:'der',type:'spki'}).toString('base64')
  if (secret.asymmetricKeyType !== 'ed25519' || (key && pub !== key)) throw Error('Wrong STUB update signing key')
  if (!key) writeFileSync(pin,JSON.stringify({key:pub})+'\n')
  return {secret,initialized:!key}
}

export function signMac(out,version,secret) {
  const files = {}
  for (const arch of ['arm64','x64']) {
    const bytes = readFileSync(join(out,'STUB-'+arch+'.dmg'))
    files[arch] = {size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}
  }
  const windows = readFileSync(join(out,'STUB-Setup-'+version+'.exe'))
  files['win32-x64'] = {size:windows.length,sha256:createHash('sha256').update(windows).digest('hex')}
  const payload = JSON.stringify({product:'com.qpsycho.stub',version,files})
  const signature = sign(null,Buffer.from(payload),secret).toString('base64')
  writeFileSync(join(out,manifest),JSON.stringify({payload,signature}))
}
