import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** A request the fake wellness service received. */
export type WellnessRequest = {
  method: string;
  path: string;
  query: string;
  headers: IncomingMessage["headers"];
  body: string;
};

/** What the fake answers: a status and a JSON body, optionally after a delay. */
export type WellnessAnswer = { status: number; body?: unknown; delayMs?: number };

/**
 * A real HTTP server on a loopback port standing in for somnus-wellness-service,
 * so the edge's real client (fetch, OIDC header, timeout, retry, error mapping)
 * runs end to end. Tests script `answer` and read `requests`.
 */
export class FakeWellness {
  readonly requests: WellnessRequest[] = [];
  answer: (req: WellnessRequest) => WellnessAnswer = () => ({ status: 500 });
  private readonly server: Server;
  private readonly pending = new Set<NodeJS.Timeout>();

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const [path = "", query = ""] = (req.url ?? "").split("?");
        const recorded: WellnessRequest = {
          method: req.method ?? "",
          path,
          query,
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        this.requests.push(recorded);
        const answer = this.answer(recorded);
        const send = () => {
          if (res.destroyed) return;
          res.writeHead(answer.status, { "content-type": "application/json" });
          res.end(answer.body === undefined ? "" : JSON.stringify(answer.body));
        };
        if (answer.delayMs === undefined) {
          send();
          return;
        }
        const timer = setTimeout(() => {
          this.pending.delete(timer);
          send();
        }, answer.delayMs);
        this.pending.add(timer);
      });
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    for (const timer of this.pending) clearTimeout(timer);
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
