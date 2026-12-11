const assets = import.meta.glob<string>('../assets/harnesses/*.{png,svg}', { eager: true, import: 'default' })
const marks = new Map(Object.entries(assets).map(([path,url]) => [path.split('/').pop()!.split('.')[0],url]))
const aliases: Record<string,string> = {
  'antigravity ide':'antigravity-ide','hermes agent':'hermesagent',hermes:'hermesagent',
  'roo code':'roocode','kilo code':'kilocode','z.ai':'zai',glm:'zai',factory:'droid',
  agy:'antigravity',anthropic:'claude','open ai':'openai','deep seek':'deepseek'
}
const names = [...Object.keys(aliases),...marks.keys()].sort((a,b) => b.length-a.length)
export function brandId(id: string, ...hints: string[]): string {
  if (marks.has(id)) return id
  for (const hint of hints) {
    const words = ' ' + hint.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim() + ' '
    const key = names.find(name => words.includes(' ' + name.replace(/[^a-z0-9]+/g,' ') + ' '))
    if (key) return aliases[key] || key
  }
  return id
}
const monochrome = new Set(['chatgpt','copilot','cursor','goose','opencode','windsurf','hermesagent','cline','ollama','zai','grok','roocode','kilocode','openai','moonshot','openclaw'])
export const hasLogo = (id: string,...hints:string[]): boolean => marks.has(brandId(id,...hints))

export function HarnessLogo({targetId,glyph='',name='',executable=''}: {targetId:string; glyph?:string; name?:string; executable?:string}): JSX.Element {
  const id = brandId(targetId,name,executable.split(/[\\/]/).pop() || '')
  const url = marks.get(id)
  if (url && monochrome.has(id)) return <span aria-hidden="true" className="socket-logo monochrome-logo" style={{maskImage:`url("${url}")`}}/>
  if (url) return <img className="socket-logo" src={url} alt="" draggable={false}/>
  if (glyph) return <>{glyph}</>
  return <svg className="socket-logo" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/></svg>
}
