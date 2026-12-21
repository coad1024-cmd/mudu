import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { WsProjectEventSchema } from "@mudu/contracts";

export function registerWsRoutes(app: FastifyInstance, deps: { redis: Redis; valkeyUrl: string }) {
  app.get("/v1/stream/projects", { websocket: true }, async (socket, request) => {
    const q = request.query as { ticket?: string };
    const ticket = q.ticket;
    if (!ticket) {
      socket.close(1008, "Missing WS ticket");
      return;
    }

    const key = `mudu:ws_ticket:${ticket}`;
    const userId = await deps.redis.get(key);
    if (!userId) {
      socket.close(1008, "Invalid or expired WS ticket");
      return;
    }
    const deleted = await deps.redis.del(key);
    if (deleted === 0) {
      socket.close(1008, "WS ticket already consumed");
      return;
    }

    const sub = new Redis(deps.valkeyUrl, { maxRetriesPerRequest: null });
    const channel = `mudu:ws:user:${userId}`;
    await sub.subscribe(channel);

    sub.on("message", (_ch, message) => {
      try {
        const validated = WsProjectEventSchema.parse(JSON.parse(message));
        socket.send(JSON.stringify(validated));
      } catch {
        // Ignore malformed non-compliant internal messages
      }
    });

    socket.send(JSON.stringify({ event: "connected", user_id: userId }));

    socket.on("close", () => {
      void sub.unsubscribe(channel).finally(() => sub.quit());
    });
  });
}
