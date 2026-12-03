import { useEffect, useRef, useState } from "react";
import { CaptureUpdateAction, Excalidraw, loadFromBlob, restore, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type * as Y from "yjs";
import "@excalidraw/excalidraw/index.css";

type Scene = Awaited<ReturnType<typeof loadFromBlob>>;

export default function DrawingEditor({
  content,
  onChange,
  text,
}: {
  content: string;
  onChange: (content: string) => void;
  text: Y.Text;
}) {
  const [initialContent] = useState(content);
  const [scene, setScene] = useState<Scene | null>(null);
  const [error, setError] = useState("");
  const lastSaved = useRef("");
  const lastSeen = useRef(content);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);

  function applyRemoteContent() {
    const next = text.toString();
    if (!api.current || next === lastSeen.current) return;
    try {
      const imported: unknown = JSON.parse(next);
      if (!imported || typeof imported !== "object" || !("elements" in imported) ||
          !Array.isArray(imported.elements)) throw new Error("The drawing has no valid elements.");
      const current = api.current;
      const restored = restore(
        imported as Parameters<typeof restore>[0],
        current.getAppState(),
        current.getSceneElementsIncludingDeleted(),
      );
      current.addFiles(Object.values(restored.files));
      lastSeen.current = next;
      lastSaved.current = serializeAsJSON(restored.elements, current.getAppState(), current.getFiles(), "local");
      current.updateScene({ elements: restored.elements, captureUpdate: CaptureUpdateAction.NEVER });
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Invalid shared drawing.");
    }
  }

  useEffect(() => {
    const observer = () => applyRemoteContent();
    text.observe(observer);
    return () => text.unobserve(observer);
  }, [text]);

  useEffect(() => {
    let active = true;
    loadFromBlob(
      new Blob([initialContent], { type: "application/json" }),
      null,
      null,
    ).then(
      (loaded) => {
        if (!active) return;
        lastSaved.current = serializeAsJSON(
          loaded.elements,
          loaded.appState,
          loaded.files,
          "local",
        );
        setScene(loaded);
      },
      (reason: unknown) => {
        if (!active) return;
        setError(
          reason instanceof Error ? reason.message : "Invalid Excalidraw file.",
        );
      },
    );
    return () => {
      active = false;
    };
  }, [initialContent]);

  if (error) {
    return (
      <div className="drawing-error" role="alert">
        Could not open this drawing: {error} Download the file to recover its
        contents.
      </div>
    );
  }

  if (!scene) return <div className="drawing-editor-wrap">Loading drawing…</div>;

  return (
    <div className="drawing-editor-wrap">
      <Excalidraw
        initialData={scene}
        excalidrawAPI={(instance) => {
          api.current = instance;
          applyRemoteContent();
        }}
        onChange={(elements, appState, files) => {
          const next = serializeAsJSON(elements, appState, files, "local");
          if (next !== lastSaved.current) {
            lastSaved.current = next;
            lastSeen.current = next;
            onChange(next);
          }
        }}
      />
    </div>
  );
}
