import { z } from "zod";
import * as Y from "yjs";
import type { LiveFileDocument } from "./liveDocuments";
import type { WorkspaceFile } from "./workspace";
import { decodeBytes, encodeBytes, PeerTransport } from "./peerTransport";
import { drawingContent, sameDrawing, updateDrawing } from "./peerDrawing";

const fileInfo = z.object({
  path: z.string().min(1),
  type: z.enum(["markdown", "code", "excalidraw"]),
}).strict();
const messageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("files"), files: z.array(fileInfo).max(10_000) }).strict(),
  z.object({ type: z.literal("snapshot"), files: z.array(fileInfo).max(10_000), update: z.string() }).strict(),
  z.object({ type: z.literal("update"), update: z.string() }).strict(),
  z.object({ type: z.literal("accepted") }).strict(),
]);
type FileInfo = z.infer<typeof fileInfo>;

function assertUnique(files: FileInfo[]) {
  if (new Set(files.map((file) => file.path)).size !== files.length) {
    throw new Error("The peer sent duplicate file paths.");
  }
}

export class PeerDocuments {
  private document = new Y.Doc();
  private transport: PeerTransport;
  private bindings: (() => void)[] = [];
  private reviewBindings: (() => void)[] = [];
  private files: FileInfo[] = [];
  private stage: "waiting" | "review" | "connected" = "waiting";
  private remoteOrigin = Symbol("remote peer");
  private bridgeOrigin = Symbol("local bridge");

  constructor(
    channel: RTCDataChannel,
    private role: "host" | "join",
    private localFiles: WorkspaceFile[],
    private documents: Map<string, LiveFileDocument>,
    private onReview: (conflicts: string[]) => void,
    private onConnected: (count: number) => void,
    private onError: (message: string) => void,
  ) {
    this.transport = new PeerTransport(channel, this.receive, this.onError);
    this.document.on("update", this.sendUpdate);
    if (role === "join") {
      this.transport.send({ type: "files", files: localFiles.map(({ path, type }) => ({ path, type })) });
    }
  }

  private sendUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this.remoteOrigin || this.stage === "waiting") return;
    try {
      this.transport.send({ type: "update", update: encodeBytes(update) });
    } catch (error) {
      this.onError(error instanceof Error ? error.message : "Could not send document changes.");
    }
  };

  private receive = (input: unknown) => {
    try {
      const message = messageSchema.parse(input);
      if (message.type === "files") {
        if (this.role !== "host" || this.stage !== "waiting") throw new Error("Unexpected peer file list.");
        assertUnique(message.files);
        const remote = new Map(message.files.map((file) => [file.path, file.type]));
        this.files = this.localFiles
          .filter((file) => remote.get(file.path) === file.type)
          .map(({ path, type }) => ({ path, type }));
        if (!this.files.length) throw new Error("The workspaces have no matching files.");
        for (const file of this.files) {
          const local = this.findDocument(file.path);
          if (file.type === "excalidraw") {
            updateDrawing(this.document.getMap<string>(`drawing:${file.path}`), null, local.text.toString());
          } else {
            const text = this.document.getText(`text:${file.path}`);
            if (local.text.length) text.insert(0, local.text.toString());
          }
        }
        this.stage = "connected";
        this.bind();
        this.transport.send({ type: "snapshot", files: this.files, update: encodeBytes(Y.encodeStateAsUpdate(this.document)) });
      } else if (message.type === "snapshot") {
        if (this.role !== "join" || this.stage !== "waiting") throw new Error("Unexpected peer snapshot.");
        assertUnique(message.files);
        if (!message.files.length) throw new Error("The workspaces have no matching files.");
        for (const file of message.files) {
          const local = this.localFiles.find((candidate) => candidate.path === file.path);
          if (!local || local.type !== file.type) throw new Error("The host sent an unexpected file.");
          this.findDocument(file.path);
        }
        this.files = message.files;
        Y.applyUpdate(this.document, decodeBytes(message.update), this.remoteOrigin);
        this.stage = "review";
        for (const { path } of this.files) {
          const text = this.findDocument(path).text;
          const observer = () => this.reportConflicts();
          text.observe(observer);
          this.reviewBindings.push(() => text.unobserve(observer));
        }
        this.reportConflicts();
      } else if (message.type === "update") {
        if (this.stage === "waiting") throw new Error("Received document changes before the peer snapshot.");
        Y.applyUpdate(this.document, decodeBytes(message.update), this.remoteOrigin);
        if (this.stage === "review") this.reportConflicts();
      } else {
        if (this.role !== "host" || this.stage !== "connected") throw new Error("Unexpected peer confirmation.");
        this.onConnected(this.files.length);
      }
    } catch (error) {
      this.onError(error instanceof Error ? error.message : "Could not process peer data.");
    }
  };

  private findDocument(path: string): LiveFileDocument {
    const file = this.localFiles.find((candidate) => candidate.path === path);
    const document = file && this.documents.get(file.id);
    if (!document) throw new Error(`The local document "${path}" is not available.`);
    return document;
  }

  private reportConflicts() {
    this.onReview(this.files
      .filter((file) => {
        const local = this.findDocument(file.path).text.toString();
        const remote = this.content(file);
        return file.type === "excalidraw" ? !sameDrawing(local, remote) : local !== remote;
      })
      .map(({ path }) => path));
  }

  private content(file: FileInfo): string {
    return file.type === "excalidraw"
      ? drawingContent(this.document.getMap<string>(`drawing:${file.path}`))
      : this.document.getText(`text:${file.path}`).toString();
  }

  acceptHostFiles() {
    if (this.role !== "join" || this.stage !== "review") throw new Error("There is no peer snapshot to accept.");
    for (const unbind of this.reviewBindings) unbind();
    this.reviewBindings = [];
    for (const file of this.files) {
      const local = this.findDocument(file.path);
      const content = this.content(file);
      const current = local.text.toString();
      if (file.type === "excalidraw" ? sameDrawing(current, content) : current === content) continue;
      local.document.transact(() => {
        local.text.delete(0, local.text.length);
        if (content) local.text.insert(0, content);
      }, this.bridgeOrigin);
    }
    this.stage = "connected";
    this.bind();
    this.transport.send({ type: "accepted" });
    this.onConnected(this.files.length);
  }

  private bind() {
    for (const { path, type } of this.files) {
      const local = this.findDocument(path);
      if (type === "excalidraw") {
        this.bindDrawing(path, local);
        continue;
      }
      const shared = this.document.getText(`text:${path}`);
      const onLocal = (event: Y.YTextEvent, transaction: Y.Transaction) => {
        if (transaction.origin === this.bridgeOrigin) return;
        this.document.transact(() => shared.applyDelta(event.delta), this.bridgeOrigin);
      };
      const onShared = (event: Y.YTextEvent, transaction: Y.Transaction) => {
        if (transaction.origin === this.bridgeOrigin) return;
        local.document.transact(() => local.text.applyDelta(event.delta), this.bridgeOrigin);
      };
      local.text.observe(onLocal);
      shared.observe(onShared);
      this.bindings.push(() => {
        local.text.unobserve(onLocal);
        shared.unobserve(onShared);
      });
    }
  }

  private bindDrawing(path: string, local: LiveFileDocument) {
    const map = this.document.getMap<string>(`drawing:${path}`);
    let previous = local.text.toString();
    const onLocal = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
      const content = local.text.toString();
      if (transaction.origin !== this.bridgeOrigin) {
        try {
          this.document.transact(() => updateDrawing(map, previous, content), this.bridgeOrigin);
        } catch (error) {
          this.onError(error instanceof Error ? error.message : "Could not synchronize the drawing.");
        }
      }
      previous = content;
    };
    const onShared = (_event: Y.YMapEvent<string>, transaction: Y.Transaction) => {
      if (transaction.origin === this.bridgeOrigin) return;
      try {
        const content = drawingContent(map);
        if (sameDrawing(local.text.toString(), content)) return;
        local.document.transact(() => {
          local.text.delete(0, local.text.length);
          local.text.insert(0, content);
        }, this.bridgeOrigin);
      } catch (error) {
        this.onError(error instanceof Error ? error.message : "Could not read the shared drawing.");
      }
    };
    local.text.observe(onLocal);
    map.observe(onShared);
    this.bindings.push(() => {
      local.text.unobserve(onLocal);
      map.unobserve(onShared);
    });
  }

  destroy() {
    for (const unbind of this.reviewBindings) unbind();
    for (const unbind of this.bindings) unbind();
    this.bindings = [];
    this.document.off("update", this.sendUpdate);
    this.transport.destroy();
    this.document.destroy();
  }
}
