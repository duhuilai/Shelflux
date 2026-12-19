/** Telnet protocol constants (RFC 854 / RFC 855). */
const SE = 240
const SB = 250
const WILL = 251
const WONT = 252
const DO = 253
const DONT = 254
const IAC = 255

type ParserState = 'data' | 'command' | 'option' | 'sub' | 'sub-iac'

export interface TelnetDecodeResult {
  /** Application bytes with telnet commands and subnegotiations removed. */
  data: Buffer
  /** Negotiation replies that must be written back to the peer. */
  replies: Buffer
}

/**
 * Stateful Telnet byte-stream codec.
 *
 * Shelflux currently supports raw terminal data only, so every option request
 * is refused (WILL -> DONT, DO -> WONT).  State is retained between decode()
 * calls, which makes escaped bytes, negotiation triples and subnegotiations
 * safe across arbitrary TCP chunk boundaries.
 */
export class TelnetCodec {
  private state: ParserState = 'data'
  private pendingCommand = 0

  decode(chunk: Buffer): TelnetDecodeResult {
    const data = Buffer.allocUnsafe(chunk.length)
    const replies = Buffer.allocUnsafe(Math.max(3, chunk.length * 2))
    let dataLen = 0
    let replyLen = 0

    const reply = (command: number, option: number): void => {
      replies[replyLen++] = IAC
      replies[replyLen++] = command
      replies[replyLen++] = option
    }

    for (const byte of chunk) {
      switch (this.state) {
        case 'data':
          if (byte === IAC) this.state = 'command'
          else data[dataLen++] = byte
          break
        case 'command':
          if (byte === IAC) {
            data[dataLen++] = IAC
            this.state = 'data'
          } else if (byte === WILL || byte === WONT || byte === DO || byte === DONT) {
            this.pendingCommand = byte
            this.state = 'option'
          } else if (byte === SB) {
            this.state = 'sub'
          } else {
            // Single-byte commands (NOP, GA, AYT, ...) carry no terminal data.
            this.state = 'data'
          }
          break
        case 'option': {
          const option = byte
          if (this.pendingCommand === WILL) reply(DONT, option)
          else if (this.pendingCommand === DO) reply(WONT, option)
          // WONT / DONT are already the disabled state and need no response.
          this.pendingCommand = 0
          this.state = 'data'
          break
        }
        case 'sub':
          if (byte === IAC) this.state = 'sub-iac'
          break
        case 'sub-iac':
          if (byte === SE) this.state = 'data'
          else if (byte === IAC) this.state = 'sub'
          else this.state = 'sub'
          break
      }
    }

    return {
      data: data.subarray(0, dataLen),
      replies: replies.subarray(0, replyLen)
    }
  }

  /** Escape IAC in outbound terminal data so it is never interpreted as a command. */
  encode(input: string | Buffer): Buffer {
    const src = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8')
    if (src.indexOf(IAC) < 0) return Buffer.from(src)
    let extra = 0
    for (const byte of src) if (byte === IAC) extra++
    const out = Buffer.allocUnsafe(src.length + extra)
    let offset = 0
    for (const byte of src) {
      out[offset++] = byte
      if (byte === IAC) out[offset++] = IAC
    }
    return out
  }
}
