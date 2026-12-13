import type { Ticket, TicketStatus } from './contract'
import type { ChatThread, ChatTurn, QueueSend } from './chat'

// Only these controls are exposed to the trusted desktop renderer.
export type RemoteAction =
  | { kind: 'status' | 'off' | 'invite' | 'cancel' | 'revoke' }
  | { kind: 'on'; address: string }
  | { kind: 'approve'; id: string; code: string }
  | { kind: 'agent'; account: string }

export interface RemoteStatus {
  addresses: string[]
  address?: string
  port?: number
  paired?: { id: string; since: number; lastSeen?: number; addressChanged?: boolean }
  invitation?: { id: string; qr: string; expires: number; code?: string }
  agent?: string
  unavailable?: 'storage' | 'listen' | 'expired' | 'profile'
}

export interface RemoteApi {
  action(action: RemoteAction): Promise<RemoteStatus>
  onChange(listener: (state: RemoteStatus) => void): () => void
}

// Phone protocol. Keep these projections explicit. A DB row can include
// file paths, executable settings, prompt context and other local-only fields.
export type PhoneTicket = Pick<Ticket,'id'|'key'|'title'|'body'|'status'|'createdAt'|'updatedAt'|'dueAt'>
export type PhoneThread = Pick<ChatThread,'id'|'title'|'ticketId'|'updated'|'parentId'|'pinned'> & { running?: string; canStop?: boolean }
export type PhoneTurn = Pick<ChatTurn,'id'|'created'|'accountName'|'model'|'message'|'reply'|'status'|'kind'|'queuePaused'> & {
  clipped?: boolean
  progress?: string[]
  queue?: { version:string; editing?:boolean; now?:Exclude<QueueSend['now'],'fork'>; fork?:boolean }
}
export interface PhoneBoard {
  computer: string
  agent: string
  agentAccess: string
  projects: { id: string; name: string }[]
  project: string
  tickets: PhoneTicket[]
  threads: PhoneThread[]
  thread: string
  turns: PhoneTurn[]
  queued?: number
  earlier: boolean
  revision: string
}

export type PhoneQueueRequest = {
  kind:'queue'; agentAccess:string; project:string; thread:string; turn:string; version:string
  action:'edit'|'save'|'cancel'|'remove'|QueueSend['now']; message?:string; activeId?:string; confirmStop?:boolean
}
export type PhoneRequest =
  | { kind: 'hello' }
  | { kind: 'sync'; project?: string; thread?: string; revision?: string; limit?: number }
  | { kind: 'ticket'; project: string; id: string; key?: string; ifUpdatedAt?: number; title: string; body: string; status: TicketStatus }
  | { kind: 'send'; agentAccess: string; project: string; id: string; thread: string; ticket?: string; message: string; create?: boolean }
  | { kind: 'stop'; agentAccess: string; project: string; thread: string; turn: string }
  | PhoneQueueRequest

export type PhoneError = 'invalid' | 'conflict' | 'missing' | 'denied' | 'busy' | 'failed' | 'large' | 'queueChanged' | 'deliveryUnknown'
export type PhoneReply =
  | { pending: true }
  | { ok: true; ticket?: PhoneTicket }
  | { board: PhoneBoard }
  | { unchanged: true }
  | { error: PhoneError }
