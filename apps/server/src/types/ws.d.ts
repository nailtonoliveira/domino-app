declare module 'ws' {
  import type { EventEmitter } from 'node:events';
  import type { ClientRequestArgs } from 'node:http';

  export type RawData = Buffer | ArrayBuffer | Buffer[];

  export interface ClientOptions extends ClientRequestArgs {
    maxPayload?: number;
    perMessageDeflate?: boolean;
    handshakeTimeout?: number;
    followRedirects?: boolean;
    maxRedirects?: number;
    origin?: string;
  }

  export interface ServerOptions {
    host?: string;
    port?: number;
    noServer?: boolean;
    maxPayload?: number;
    perMessageDeflate?: boolean;
    clientTracking?: boolean;
  }

  export class WebSocket extends EventEmitter {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly readyState: number;
    readonly url: string;
    readonly protocol: string;

    constructor(address: string | URL | null, options?: ClientOptions);
    constructor(
      address: string | URL | null,
      protocols?: string | string[],
      options?: ClientOptions,
    );

    send(data: string | Buffer | Uint8Array, cb?: (err?: Error) => void): void;
    close(code?: number, data?: string | Buffer): void;
    terminate(): void;
    ping(data?: string | Buffer, mask?: boolean, cb?: (err?: Error) => void): void;
    pong(data?: string | Buffer, mask?: boolean, cb?: (err?: Error) => void): void;
  }

  export class WebSocketServer extends EventEmitter {
    readonly clients: Set<WebSocket>;
    constructor(options?: ServerOptions, callback?: () => void);
    close(cb?: (err?: Error) => void): void;
  }

  export { WebSocketServer as Server };
  export default WebSocket;
}
