import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { runnerMessageSchema } from "@island/contracts";
import {
  CollaborationService,
  type RunnerConnection,
} from "./collaboration.js";

/** Separate bearer-authenticated channel: browser session cookies never authorize a runner. */
export function registerRunnerSocket(
  app: FastifyInstance,
  service: CollaborationService,
) {
  const sockets = new Set<WebSocket>();
  app.addHook("onClose", async () => {
    for (const socket of sockets) socket.terminate();
  });
  app.get(
    "/api/collaboration/runner",
    {
      websocket: true,
      preValidation: async (req, reply) => {
        if (
          req.headers.origin ||
          !/^Bearer [a-f0-9]{64}$/.test(req.headers.authorization || "")
        )
          return reply
            .code(401)
            .send({
              error: { code: "RUNNER_AUTH", message: "设备凭据无效。" },
            });
      },
    },
    (socket, req) => {
      sockets.add(socket);
      let conn: RunnerConnection | undefined,
        closed = false,
        pending = 0;
      let lastMessage = Date.now();
      let windowStart = Date.now(),
        frames = 0;
      // Install listeners synchronously, then serialize authentication and frames.
      let chain = service
        .connect(req.headers.authorization!.slice(7))
        .then(async (value) => {
          conn = value;
          if (closed) await service.disconnect(value);
          else socket.send(JSON.stringify({ type: "ready", protocol: 1 }));
        })
        .catch(() => {
          socket.close(4001, "Device unavailable");
        });
      const timer = setInterval(() => {
        if (Date.now() - lastMessage > 50000) socket.terminate();
      }, 10000);
      timer.unref();
      socket.on("message", (raw, binary) => {
        if (Date.now() - windowStart > 60000) {
          windowStart = Date.now();
          frames = 0;
        }
        if (++frames > 120) {
          socket.close(1008, "Rate limit");
          return;
        }
        if (
          binary ||
          (Array.isArray(raw)
            ? raw.reduce((n, b) => n + b.byteLength, 0)
            : raw.byteLength) > 60000 ||
          ++pending > 8
        ) {
          socket.close(1008, "Frame limit");
          return;
        }
        lastMessage = Date.now();
        chain = chain
          .then(async () => {
            if (!conn || closed) return;
            const message = runnerMessageSchema.safeParse(
              JSON.parse(raw.toString()),
            );
            if (!message.success) throw new Error("Invalid message");
            const result = await service.message(conn, message.data);
            if (!closed) socket.send(JSON.stringify(result));
          })
          .catch(() => {
            if (!closed)
              socket.close(4001, "Task or device no longer authorized");
          })
          .finally(() => {
            pending--;
          });
      });
      socket.on("error", () => socket.terminate());
      socket.on("close", () => {
        closed = true;
        clearInterval(timer);
        sockets.delete(socket);
        void chain.then(() => conn && service.disconnect(conn)).catch(() => {});
      });
    },
  );
}
