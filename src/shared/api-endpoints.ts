export type ApiProtocol = 'openai' | 'anthropic'
export const API_PRESETS = {
  openai:{name:'OpenAI',baseUrl:'https://api.openai.com/v1',protocol:'openai',logo:'openai'},
  anthropic:{name:'Anthropic · Claude',baseUrl:'https://api.anthropic.com/v1',protocol:'anthropic',logo:'claude'},
  deepseek:{name:'DeepSeek',baseUrl:'https://api.deepseek.com',protocol:'openai',logo:'deepseek'},
  gemini:{name:'Google Gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta/openai',protocol:'openai',logo:'gemini-model'},
  openrouter:{name:'OpenRouter',baseUrl:'https://openrouter.ai/api/v1',protocol:'openai',logo:'openrouter'},
  mistral:{name:'Mistral',baseUrl:'https://api.mistral.ai/v1',protocol:'openai',logo:'mistral'},
  custom:{name:'Custom API',baseUrl:'',protocol:'openai',logo:'custom'}
} as const
export type ApiPreset = keyof typeof API_PRESETS
/** Public metadata only. API credentials never travel in a ChatAccount. */
export interface ApiEndpoint {preset:ApiPreset; baseUrl:string; protocol:ApiProtocol; model:string}
