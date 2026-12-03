import { Awareness } from "y-protocols/awareness";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";

type OpenLiveDocumentOptions = {
  workspaceId: string;
  fileId: string;
  initialContent: string;
};

export type LiveFileDocument = {
  fileId: string;
  document: Y.Doc;
  text: Y.Text;
  awareness: Awareness;
  destroy: () => Promise<void>;
};

export async function openLiveDocument({
  workspaceId,
  fileId,
  initialContent,
}: OpenLiveDocumentOptions): Promise<LiveFileDocument> {
  const document = new Y.Doc();
  const persistence = new IndexeddbPersistence(
    `locusmind.${workspaceId}.${fileId}`,
    document,
  );
  let localAwareness: Awareness | undefined;
  const channelName = `locusmind.${workspaceId}.${fileId}`;
  const channel = new BroadcastChannel(channelName);
  const broadcastUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== channel) channel.postMessage(update);
  };
  const receiveUpdate = (event: MessageEvent<unknown>) => {
    if (event.data instanceof Uint8Array) {
      Y.applyUpdate(document, event.data, channel);
    }
  };
  document.on("update", broadcastUpdate);
  channel.addEventListener("message", receiveUpdate);

  try {
    await persistence.whenSynced;

    const text = document.getText("content");
    const metadata = document.getMap<boolean>("metadata");
    if (!metadata.get("initialized")) {
      document.transact(() => {
        if (initialContent) text.insert(0, initialContent);
        metadata.set("initialized", true);
      });
    }

    const awareness = new Awareness(document);
    localAwareness = awareness;

    return {
      fileId,
      document,
      text,
      awareness,
      async destroy() {
        localAwareness?.destroy();
        document.off("update", broadcastUpdate);
        channel.removeEventListener("message", receiveUpdate);
        channel.close();
        await persistence.destroy();
        document.destroy();
      },
    };
  } catch (error) {
    localAwareness?.destroy();
    document.off("update", broadcastUpdate);
    channel.removeEventListener("message", receiveUpdate);
    channel.close();
    await persistence.destroy();
    document.destroy();
    throw error;
  }
}
