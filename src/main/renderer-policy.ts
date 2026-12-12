import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'

export function rendererPolicy(entry: string, current: () => WebContents | undefined) {
  const expected = new URL(entry)
  const local = expected.protocol === 'file:'
  function trustedPage(url: string): boolean {
    try {
      const page = new URL(url)
      if (local) return page.href.split(/[?#]/)[0] === expected.href
      return ['http:', 'https:'].includes(page.protocol) && page.origin === expected.origin
        && page.pathname === expected.pathname && !page.username && !page.password
    } catch { return false }
  }
  function trustedSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const wc = current()
    if (!wc || event.sender !== wc || wc.isDestroyed()) return false
    const frame = event.senderFrame
    return !!frame && frame === wc.mainFrame && trustedPage(frame.url)
  }
  function microphone(wc: WebContents | null, permission: string, main: boolean,
    url: string | undefined, types: readonly string[] | undefined): boolean {
    return permission === 'media' && !!wc && wc === current() && !wc.isDestroyed() && main
      && trustedPage(wc.mainFrame.url) && !!url && trustedPage(url)
      && types?.length === 1 && types[0] === 'audio'
  }
  function bind(ipc: IpcMain, syncSave: string) {
    return {
      handle(channel: string, handler: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) {
        ipc.handle(channel, (event, ...args) => {
          if (!trustedSender(event)) throw new Error('Untrusted STUB client')
          return handler(event, ...args)
        })
      },
      on(channel: string, handler: (event: IpcMainEvent, ...args: any[]) => void) {
        ipc.on(channel, (event, ...args) => {
          if (trustedSender(event)) handler(event, ...args)
          else if (channel === syncSave) event.returnValue = false
        })
      }
    }
  }
  return { trustedPage, microphone, bind }
}
