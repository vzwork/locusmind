const chunkSize = 12_000;
const maxMessageSize = 32 * 1024 * 1024;
const bufferLimit = 512 * 1024;

export function encodeBytes(bytes: Uint8Array): string {
  let value = "";
  for (const byte of bytes) value += String.fromCharCode(byte);
  return btoa(value);
}

export function decodeBytes(value: string): Uint8Array {
  const decoded = atob(value);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

export class PeerTransport {
  private queue: string[] = [];
  private queuedSize = 0;
  private receiving: { count: number; parts: string[]; size: number } | null = null;
  private closed = false;

  constructor(
    private channel: RTCDataChannel,
    private onMessage: (message: unknown) => void,
    private onError: (message: string) => void,
  ) {
    channel.bufferedAmountLowThreshold = bufferLimit / 2;
    channel.addEventListener("bufferedamountlow", this.flush);
    channel.addEventListener("message", this.receive);
    channel.addEventListener("error", this.fail);
  }

  send(message: unknown) {
    if (this.closed || this.channel.readyState !== "open") throw new Error("The peer connection is not open.");
    const bytes = new TextEncoder().encode(JSON.stringify(message));
    if (bytes.length > maxMessageSize) throw new Error("The peer message exceeds the 32 MB limit.");
    if (this.queuedSize + bytes.length * 2 > maxMessageSize * 2) {
      throw new Error("The peer connection is too slow to send pending changes.");
    }
    const count = Math.max(1, Math.ceil(bytes.length / chunkSize));
    for (let index = 0; index < count; index++) {
      const frame = JSON.stringify({
        index,
        count,
        data: encodeBytes(bytes.subarray(index * chunkSize, (index + 1) * chunkSize)),
      });
      this.queue.push(frame);
      this.queuedSize += frame.length;
    }
    this.flush();
  }

  private flush = () => {
    try {
      while (!this.closed && this.queue.length && this.channel.bufferedAmount < bufferLimit) {
        const frame = this.queue.shift()!;
        this.queuedSize -= frame.length;
        this.channel.send(frame);
      }
    } catch (error) {
      this.onError(error instanceof Error ? error.message : "Could not send peer data.");
    }
  };

  private receive = (event: MessageEvent) => {
    try {
      if (typeof event.data !== "string" || event.data.length > 20_000) throw new Error("Invalid peer message.");
      const frame: unknown = JSON.parse(event.data);
      if (typeof frame !== "object" || frame === null || !("index" in frame) || !("count" in frame) || !("data" in frame) ||
          !Number.isInteger(frame.index) || !Number.isInteger(frame.count) ||
          typeof frame.index !== "number" || typeof frame.count !== "number" ||
          frame.count < 1 || frame.count > Math.ceil(maxMessageSize / chunkSize) ||
          typeof frame.data !== "string" || frame.data.length > 16_000) {
        throw new Error("Invalid peer message frame.");
      }
      if (frame.index === 0 && !this.receiving) this.receiving = { count: frame.count, parts: [], size: 0 };
      const current = this.receiving;
      if (!current || frame.count !== current.count || frame.index !== current.parts.length) {
        throw new Error("Out-of-order peer message.");
      }
      const bytes = decodeBytes(frame.data);
      current.size += bytes.length;
      if (current.size > maxMessageSize) throw new Error("The peer message exceeds the 32 MB limit.");
      current.parts.push(frame.data);
      if (current.parts.length === current.count) {
        const complete = new Uint8Array(current.size);
        let offset = 0;
        for (const part of current.parts) {
          const bytes = decodeBytes(part);
          complete.set(bytes, offset);
          offset += bytes.length;
        }
        this.receiving = null;
        this.onMessage(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(complete)));
      }
    } catch (error) {
      this.onError(error instanceof Error ? error.message : "Could not read peer data.");
    }
  };

  private fail = () => this.onError("The peer data channel failed.");

  destroy() {
    this.closed = true;
    this.queue = [];
    this.queuedSize = 0;
    this.receiving = null;
    this.channel.removeEventListener("bufferedamountlow", this.flush);
    this.channel.removeEventListener("message", this.receive);
    this.channel.removeEventListener("error", this.fail);
  }
}
