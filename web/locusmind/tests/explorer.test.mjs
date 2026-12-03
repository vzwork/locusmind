import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("restored repository folders start collapsed, including nested and empty folders", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true },
    appType: "custom",
  });
  try {
    const { useCollapsedFolders } = await server.ssrLoadModule("/src/explorer/useCollapsedFolders.ts");
    const { workspaceFolders } = await server.ssrLoadModule("/src/explorer/paths.ts");
    const { buildExplorerRows } = await server.ssrLoadModule("/src/explorer/tree.ts");
    const workspace = {
      files: [{ id: "file", path: "src/nested/file.ts", content: "", type: "code" }],
      folders: ["empty/child"],
      githubBase: {},
    };

    function initialRows(currentWorkspace) {
      let result;
      function Explorer() {
        const { collapsed } = useCollapsedFolders(currentWorkspace);
        result = { collapsed, rows: buildExplorerRows({
          files: currentWorkspace.files,
          folders: workspaceFolders(currentWorkspace),
          query: "",
          collapsed,
          versionFiles: new Map(),
        }) };
        return null;
      }
      renderToStaticMarkup(React.createElement(Explorer));
      return result;
    }

    const restored = initialRows(workspace);
    assert.deepEqual(restored.collapsed, ["empty", "empty/child", "src", "src/nested"]);
    assert.deepEqual(restored.rows.map(({ path, expanded }) => [path, expanded]), [
      ["empty", false],
      ["src", false],
    ]);

    const local = initialRows({ ...workspace, githubBase: undefined });
    assert.deepEqual(local.collapsed, []);
    assert.ok(local.rows.some(({ path }) => path === "src/nested/file.ts"));
  } finally {
    await server.close();
  }
});
