import type { ImportSource } from './chat-import'
import type { ChatThread } from './chat'

export type ImportAction =
  | {op:'lookup'|'file';source:ImportSource;query:string}
  | {op:'cancel'}
  | {op:'commit';projectId:string;token:string}

export interface ImportItem {
  token:string
  title:string
  source:ImportSource
  count:number
  excerpt:string
}

export type ImportResult =
  | {state:'pick';items:ImportItem[]}
  | {state:'empty'|'cancel'}
  | {state:'error';error:string}
  | {state:'saved';thread:ChatThread}
