declare module 'qrcode/lib/core/qrcode.js' {
  export function create(value: string, options: { errorCorrectionLevel: 'M' }): {
    modules: { size: number; data: Uint8Array }
  }
}
