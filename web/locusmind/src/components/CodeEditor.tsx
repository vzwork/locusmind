import CodeMirror, { EditorView } from "@uiw/react-codemirror";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { yCollab } from "y-codemirror.next";
import type { CSSProperties } from "react";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

type Props = {
  id?: string;
  path: string;
  value: string;
  onChange: (value: string) => void;
  style?: CSSProperties;
  className?: string;
  collaborativeText?: Y.Text;
  awareness?: Awareness;
};

function languageForPath(path: string) {
  const extension = path.split(".").at(-1)?.toLowerCase();
  if (extension === "md" || extension === "markdown") return markdown();
  if (["js", "jsx", "mjs", "cjs", "ts", "tsx"].includes(extension ?? "")) {
    return javascript({ jsx: true, typescript: ["ts", "tsx"].includes(extension ?? "") });
  }
  if (extension === "py") return python();
  if (["html", "htm", "vue", "svelte"].includes(extension ?? "")) return html();
  if (["css", "scss", "sass", "less"].includes(extension ?? "")) return css();
  if (extension === "json") return json();
  return undefined;
}

export function CodeEditor({
  id,
  path,
  value,
  onChange,
  style,
  className,
  collaborativeText,
  awareness,
}: Props) {
  const language = languageForPath(path);
  const extensions = [
    ...(language ? [language] : []),
    EditorView.lineWrapping,
    ...(collaborativeText && awareness
      ? [yCollab(collaborativeText, awareness)]
      : []),
  ];
  return (
    <CodeMirror
      className={`code-editor${className ? ` ${className}` : ""}`}
      id={id}
      style={style}
      value={value}
      extensions={extensions}
      onChange={collaborativeText ? undefined : onChange}
      basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
      aria-label={`Editor for ${path}`}
    />
  );
}
