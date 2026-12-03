import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("preview tabs are replaced unless pinned, and open tabs stay in sync", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { default: reducer, openEditorTab, pinEditorTab, setActiveEditorTab, closeEditorTab, updateEditorTabs } =
      await server.ssrLoadModule("/src/app/editorSlice.ts");
    let state = reducer(undefined, { type: "init" });
    const open = (fileId, path = `${fileId}.md`) => {
      state = reducer(state, openEditorTab({ fileId, path }));
    };

    open("a");
    open("b");
    assert.deepEqual(state.tabs.map(({ fileId, isPreview }) => [fileId, isPreview]), [["b", true]]);
    state = reducer(state, pinEditorTab("b"));
    open("c");
    open("b");
    assert.deepEqual(state.tabs.map(({ fileId, isPreview }) => [fileId, isPreview]), [["b", false], ["c", true]]);
    open("d");
    assert.deepEqual(state.tabs.map(({ fileId }) => fileId), ["b", "d"]);
    state = reducer(state, updateEditorTabs([
      { fileId: "b", path: "renamed.md", isDirty: true },
      { fileId: "d", path: "d.md", isDirty: false },
    ]));
    assert.equal(state.tabs[0].path, "renamed.md");
    assert.equal(state.tabs[0].isDirty, true);
    state = reducer(state, closeEditorTab("d"));
    assert.equal(state.activeFileId, "b");
    state = reducer(state, setActiveEditorTab(null));
    assert.equal(state.activeFileId, null);
    state = reducer(state, updateEditorTabs([]));
    assert.deepEqual(state.tabs, []);
  } finally {
    await server.close();
  }
});
