import assert from "node:assert/strict";
import { test } from "node:test";
import "fake-indexeddb/auto";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("live document updates persist and synchronize between browser tabs", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  let first;
  let second;
  let restored;
  try {
    const { openLiveDocument } = await server.ssrLoadModule("/src/liveDocuments.ts");
    const options = {
      workspaceId: "4859c74a-e802-4f66-9e3f-4f8754e3bf52",
      fileId: "3b54ff1e-1f54-492c-88a5-9f7c92c058f8",
      initialContent: "starting text",
      userId: null,
    };
    [first, second] = await Promise.all([
      openLiveDocument(options),
      openLiveDocument(options),
    ]);
    assert.equal(first.text.toString(), "starting text");
    assert.equal(second.text.toString(), "starting text");

    const synchronized = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("The second document did not receive the update.")), 2_000);
      second.text.observe(() => {
        if (second.text.toString() === "updated in another tab") {
          clearTimeout(timeout);
          resolve();
        }
      });
    });
    first.text.delete(0, first.text.length);
    first.text.insert(0, "updated in another tab");
    await synchronized;
    assert.equal(second.text.toString(), "updated in another tab");

    await first.destroy();
    first = undefined;
    await second.destroy();
    second = undefined;
    restored = await openLiveDocument({ ...options, initialContent: "stale workspace text" });
    assert.equal(restored.text.toString(), "updated in another tab");
  } finally {
    await first?.destroy();
    await second?.destroy();
    await restored?.destroy();
    await server.close();
  }
});
