import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, renameSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signingKey, publicFile, signMac, manifest as macManifest } from './mac-signing.mjs'
import { releaseNotes } from './release-notes.mjs'

// A maintainer can ask for a quiet desktop before starting CI and publishing.
// Never hold a SQLite transaction or block writes while waiting for the CLI.
async function waitForDesktop() {
  const file=process.env.STUB_RELEASE_IDLE_DB
  if(!file) return
  const { DatabaseSync }=await import('node:sqlite')
  const { setTimeout: delay }=await import('node:timers/promises')
  let quiet=false
  for (;;) {
    const db=new DatabaseSync(file,{readOnly:true,timeout:5000})
    let pending
    try {
      pending=db.prepare("SELECT (SELECT count(*) FROM chat_turns WHERE state IN ('running','queued'))+(SELECT count(*) FROM chat_wakeups) AS count").get().count
    } finally { db.close() }
    if(!pending && quiet) return
    if(pending) console.log('Waiting for STUB tasks:',pending)
    quiet=!pending
    await delay(quiet?5000:30000)
  }
}

const source = 'qpsychocode/stub'
const releases = 'qpsychocode/stub-releases'
const run = (bin, args, options = {}) => execFileSync(bin, args, { encoding: 'utf8', ...options }).trim()
const gh = (...args) => run('gh', args)
const git = (...args) => run('git', args)
const level = process.argv[2] || 'patch'
if (!['patch', 'minor', 'major', 'current'].includes(level)) throw Error('Expected patch, minor, major or current')
await waitForDesktop()
if (git('status', '--porcelain')) throw Error('Commit release inputs before building')
const notes = releaseNotes(JSON.parse(readFileSync('package.json', 'utf8')).version, level)
const {secret,initialized} = signingKey()
if (initialized) {
  git('add','--',publicFile)
  git('commit','-m','Pin the macOS update verification key','--',publicFile)
}
if (level !== 'current') {
  // npm passes its own executable when this script is invoked through npm run.
  run(process.execPath, [process.env.npm_execpath, 'version', level, '--no-git-tag-version'])
  git('add', '--', 'package.json', 'package-lock.json')
  git('commit', '-m', 'Bump desktop release version', '--', 'package.json', 'package-lock.json')
}
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
if (version !== notes.version) throw Error('Release notes do not match package version')
const buildCommit = git('rev-parse','HEAD')
const tag = 'v' + version
const remote = 'https://github.com/' + source + '.git'
const out = mkdtempSync(join(tmpdir(), 'stub-release-'))
const names = ['STUB-Setup-' + version + '.exe', 'STUB-Setup-' + version + '.exe.blockmap',
  'latest.yml', 'STUB-Setup.exe', 'STUB-arm64.dmg', 'STUB-x64.dmg', macManifest]
console.log('Building', tag, 'for Windows, Apple Silicon and Intel. Artifacts:', out)

// Make an immutable public build reference containing only files used by the desktop build.
const inputs = ['.github', 'LICENSE', 'README.md', 'docs', 'electron-builder.yml', 'electron.vite.config.ts', 'package.json',
  'package-lock.json', 'resources', 'scripts', 'src', 'tsconfig.json', 'tsconfig.node.json', 'tsconfig.web.json', 'ios', 'tsconfig.ios.json']
const entries = execFileSync('git', ['ls-tree', '-z', 'HEAD', '--', ...inputs])
const tree = run('git', ['mktree', '-z'], { input: entries })
const branch = 'codex/release/' + tag + '-' + tree.slice(0,12)
const ref = 'refs/heads/' + branch
const sourceTag = 'refs/tags/' + tag
const existing = git('ls-remote', remote, ref)
let sha
if (existing) {
  git('fetch', '--no-tags', remote, ref)
  if (git('rev-parse', 'FETCH_HEAD^{tree}') !== tree) throw Error('Version already points to different build inputs')
  sha = git('rev-parse', 'FETCH_HEAD')
} else {
  sha = git('commit-tree', tree, '-m', 'STUB ' + version + ' desktop build inputs')
  git('push', remote, sha + ':' + ref)
}

// Release screenshots and the source links use this tag. Never move an existing tag.
const taggedSource = () => git('ls-remote', remote, sourceTag, sourceTag + '^{}')
  .split(/\r?\n/).at(-1).split(/\s/)[0]
const pinned = taggedSource()
if (pinned && pinned !== sha) throw Error('Source tag already points to different build inputs')

const opts = ['--repo', source]
const runs = JSON.parse(gh('run', 'list', ...opts, '--workflow', 'mac.yml', '--branch', branch,
  '--commit', sha, '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId,conclusion'))
let id = runs[0]?.databaseId
if (!id || runs[0].conclusion && runs[0].conclusion !== 'success') {
  const dispatched = gh('workflow', 'run', 'mac.yml', ...opts, '--ref', branch)
  id = dispatched.match(/\/runs\/(\d+)/)?.[1]
  if (!id) throw Error('Workflow dispatched. Resume with npm run release -- current')
}
execFileSync('gh', ['run', 'watch', String(id), ...opts, '--interval', '15', '--exit-status'], { stdio: 'inherit' })
for (const name of ['STUB-Windows', 'STUB-mac-arm64', 'STUB-mac-x64']) {
  gh('run', 'download', String(id), ...opts, '--name', name, '--dir', out)
}
for (const arch of ['arm64', 'x64']) {
  renameSync(join(out, 'STUB-' + version + '-' + arch + '.dmg'), join(out, 'STUB-' + arch + '.dmg'))
}
copyFileSync(join(out, names[0]), join(out, 'STUB-Setup.exe'))
const manifest = readFileSync(join(out, 'latest.yml'), 'utf8')
const checksum = createHash('sha512').update(readFileSync(join(out, names[0]))).digest('base64')
const fields = manifest.split(/\r?\n/)
if (!['version: ' + version, 'path: ' + names[0], 'sha512: ' + checksum].every(f => fields.includes(f))) {
  throw Error('Windows update feed does not match the installer')
}
const releaseOpts = ['--repo', releases]
signMac(out,version,secret)
const previous = JSON.parse(gh('release', 'list', ...releaseOpts, '--limit', '100', '--json', 'tagName,isDraft'))
  .find(r => r.tagName === tag)
if (previous && !previous.isDraft) throw Error(tag + ' is already published')
if (!previous) gh('release', 'create', tag, ...releaseOpts, '--draft', '--title', notes.title, '--notes-file', notes.file)
gh('release', 'upload', tag, ...releaseOpts, '--clobber', ...names.map(name => join(out, name)))
const { assets, isDraft } = JSON.parse(gh('release', 'view', tag, ...releaseOpts, '--json', 'assets,isDraft'))
if (!isDraft) throw Error('Expected an unpublished draft')
for (const name of names) {
  const file = join(out, name)
  const asset = assets.find(a => a.name === name)
  const digest = 'sha256:' + createHash('sha256').update(readFileSync(file)).digest('hex')
  if (!asset || asset.state !== 'uploaded' || !asset.size || asset.size !== statSync(file).size || asset.digest !== digest) {
    throw Error('Release asset verification failed for ' + name)
  }
}
await waitForDesktop()
if (git('rev-parse','HEAD')!==buildCommit || git('status','--porcelain')) throw Error('Release inputs changed during CI')
if (!pinned) git('push', remote, sha + ':' + sourceTag)
if (taggedSource() !== sha) throw Error('Source tag verification failed')
console.log(gh('release', 'edit', tag, ...releaseOpts, '--title', notes.title, '--notes-file', notes.file, '--draft=false', '--latest'))
