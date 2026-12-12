import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'

export const privateIP = (ip:string): boolean => isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|127\.)/.test(ip)
export const interfaces = () => Object.values(networkInterfaces()).flat().filter(a=>a && !a.internal && privateIP(a.address))
export const addresses = () => interfaces().map(a=>a!.address)
