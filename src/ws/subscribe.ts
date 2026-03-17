import type { ChainEnv } from '@nadohq/client';
import {
  ENGINE_WS_SUBSCRIPTION_CLIENT_ENDPOINTS,
  type EngineServerSubscriptionBookDepthEvent,
  type EngineServerSubscriptionEvent,
} from '@nadohq/client';

import type { NadoClient } from '../context.js';
import { ReconnectingWebSocket } from './ReconnectingWebSocket.js';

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

  const streamParams = client.ws.subscription.buildSubscriptionParams(
    'book_depth',
    { product_id: productId },
  );
  const subscribeMsg = JSON.stringify(
    client.ws.subscription.buildSubscriptionMessage(
      1,
      'subscribe',
      streamParams,
    ),
  );

  const ws = new ReconnectingWebSocket(url);

  ws.onOpen(() => {
    ws.send(subscribeMsg);
  });

  ws.onMessage((raw) => {
    try {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf-8')
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString('utf-8')
          : Buffer.from(raw).toString('utf-8');
      const data = JSON.parse(text) as
        | EngineServerSubscriptionEvent
        | { id: number; status: string };

      if ('type' in data && data.type === 'book_depth') {
        onEvent(data);
      }
    } catch {
      // ignore malformed messages
    }
  });

  if (onError) {
    ws.onError(onError);
  }

  ws.connect();

  return { close: () => ws.close() };
}
