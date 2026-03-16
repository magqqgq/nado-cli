import {
  ENGINE_WS_SUBSCRIPTION_CLIENT_ENDPOINTS,
  type EngineServerSubscriptionBookDepthEvent,
  type EngineServerSubscriptionEvent,
} from '@nadohq/client';
import type { ChainEnv } from '@nadohq/client';
import WebSocket from 'ws';

import type { NadoClient } from '../context.js';

export interface SubscriptionHandle {
  close: () => void;
}

export function subscribeBookDepth(
  client: NadoClient,
  chainEnv: ChainEnv,
  productId: number,
  onEvent: (event: EngineServerSubscriptionBookDepthEvent) => void,
  onError?: (err: Error) => void,
): SubscriptionHandle {
  const url = ENGINE_WS_SUBSCRIPTION_CLIENT_ENDPOINTS[chainEnv];
  let ws: WebSocket | null = null;
  let closed = false;
  let reconnectDelay = 1000;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const streamParams = client.ws.subscription.buildSubscriptionParams(
    'book_depth',
    { product_id: productId },
  );
  const subscribeMsg = client.ws.subscription.buildSubscriptionMessage(
    1,
    'subscribe',
    streamParams,
  );

  // if we continue to expand this project, we should create a `ReconnectingWebsocket`, and perhaps a singleton connection across the entire cli (if processes can run in background)
  function connect() {
    if (closed) return;

    ws = new WebSocket(url);

    ws.on('open', () => {
      reconnectDelay = 1000;
      ws?.send(JSON.stringify(subscribeMsg));
    });

    ws.on('message', (raw: WebSocket.RawData) => {
      try {
        const data = JSON.parse(raw.toString()) as
          | EngineServerSubscriptionEvent
          | { id: number; status: string };

        if ('type' in data && data.type === 'book_depth') {
          onEvent(data as EngineServerSubscriptionBookDepthEvent);
        }
      } catch {
        // ignore malformed messages
      }
    });

    ws.on('close', () => {
      if (closed) return;
      scheduleReconnect();
    });

    ws.on('error', (err: Error) => {
      onError?.(err);
      ws?.close();
    });
  }

  function scheduleReconnect() {
    if (closed) return;
    reconnectTimer = setTimeout(() => {
      reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
      connect();
    }, reconnectDelay);
  }

  connect();

  return {
    close() {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
      ws = null;
    },
  };
}
