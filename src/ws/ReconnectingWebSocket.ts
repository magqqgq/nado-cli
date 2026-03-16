import WebSocket from 'ws';

export interface ReconnectingWebSocketOptions {
  /** Initial delay before the first reconnect attempt (ms). Default: 1000 */
  initialDelay?: number;
  /** Maximum delay between reconnect attempts (ms). Default: 30000 */
  maxDelay?: number;
  /** Multiplier applied to delay after each failed attempt. Default: 2 */
  backoffFactor?: number;
}

export type MessageListener = (data: WebSocket.RawData) => void;
export type ErrorListener = (err: Error) => void;
export type OpenListener = () => void;

/**
 * A WebSocket wrapper with automatic reconnection and exponential backoff.
 *
 * The socket reconnects transparently on close/error. Listeners registered
 * via `onOpen`, `onMessage`, and `onError` are re-attached to every new
 * underlying connection.
 */
export class ReconnectingWebSocket {
  private readonly url: string;
  private readonly opts: Required<ReconnectingWebSocketOptions>;

  private ws: WebSocket | null = null;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private currentDelay: number;

  private openListeners: OpenListener[] = [];
  private messageListeners: MessageListener[] = [];
  private errorListeners: ErrorListener[] = [];

  constructor(url: string, opts: ReconnectingWebSocketOptions = {}) {
    this.url = url;
    this.opts = {
      initialDelay: opts.initialDelay ?? 1000,
      maxDelay: opts.maxDelay ?? 30_000,
      backoffFactor: opts.backoffFactor ?? 2,
    };
    this.currentDelay = this.opts.initialDelay;
  }

  onOpen(listener: OpenListener): this {
    this.openListeners.push(listener);
    return this;
  }

  onMessage(listener: MessageListener): this {
    this.messageListeners.push(listener);
    return this;
  }

  onError(listener: ErrorListener): this {
    this.errorListeners.push(listener);
    return this;
  }

  connect(): void {
    if (this.closed) return;

    this.ws = new WebSocket(this.url);

    this.ws.on('open', () => {
      this.currentDelay = this.opts.initialDelay;
      for (const fn of this.openListeners) fn();
    });

    this.ws.on('message', (raw: WebSocket.RawData) => {
      for (const fn of this.messageListeners) fn(raw);
    });

    this.ws.on('close', () => {
      if (!this.closed) this.scheduleReconnect();
    });

    this.ws.on('error', (err: Error) => {
      for (const fn of this.errorListeners) fn(err);
      this.ws?.close();
    });
  }

  send(data: string): void {
    this.ws?.send(data);
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.reconnectTimer = setTimeout(() => {
      this.currentDelay = Math.min(
        this.currentDelay * this.opts.backoffFactor,
        this.opts.maxDelay,
      );
      this.connect();
    }, this.currentDelay);
  }
}
