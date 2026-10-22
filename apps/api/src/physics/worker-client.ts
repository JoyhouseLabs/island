import { Worker } from "node:worker_threads";
import type { PhysicsFrame } from "@island/contracts";
import type { WorkerEvent, RoomOperation } from "./protocol.js";

export class PhysicsWorkerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
/** One bounded worker per manager; deliberately not registered in the API yet. */
export class PhysicsWorkerClient {
  private readonly worker = new Worker(new URL("./worker.js", import.meta.url));
  private nextId = 0;
  private stopped = false;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  constructor(
    private readonly callbacks: {
      frame: (roomId: string, frame: PhysicsFrame) => void;
      fault: (roomId: string | null, error: Error) => void;
    },
  ) {
    this.worker.on("message", (event: WorkerEvent) => {
      if (this.stopped) return;
      if (event.type === "frame") {
        try {
          this.callbacks.frame(event.roomId, event.frame);
        } finally {
          this.worker.postMessage({ type: "frameAck", roomId: event.roomId });
        }
      } else if (event.type === "fault")
        this.callbacks.fault(event.roomId, new Error(event.message));
      else {
        const pending = this.pending.get(event.requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(event.requestId);
        if (event.type === "error")
          pending.reject(new PhysicsWorkerError(event.code, event.message));
        else pending.resolve(event.value);
      }
    });
    this.worker.on("error", (error) => this.fail(error));
    this.worker.on("exit", (code) => {
      if (!this.stopped) this.fail(new Error(`物理 worker 已退出 (${code})`));
    });
  }
  private fail(error: Error) {
    if (this.stopped) return;
    this.stopped = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.callbacks.fault(null, error);
    void this.worker.terminate();
  }
  request(operation: RoomOperation): Promise<unknown> {
    if (this.stopped)
      return Promise.reject(
        new PhysicsWorkerError("UNAVAILABLE", "物理服务已停止"),
      );
    if (this.pending.size >= 256)
      return Promise.reject(new PhysicsWorkerError("BUSY", "物理请求过多"));
    const requestId = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A timed-out mutation has an unknown outcome. Stop the authority so
        // callers cannot blindly retry against a possibly changed room.
        this.fail(
          new PhysicsWorkerError(
            "TIMEOUT",
            "物理服务响应超时，需要从已保存检查点恢复",
          ),
        );
      }, 5000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.worker.postMessage({ requestId, operation });
    });
  }
  async dispose() {
    if (!this.stopped) {
      this.stopped = true;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("物理服务已关闭"));
      }
      this.pending.clear();
    }
    await this.worker.terminate();
  }
}
