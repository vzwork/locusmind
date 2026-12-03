import CodeMirror from "@uiw/react-codemirror";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import type { CSSProperties } from "react";

type Props = {
  id?: string;
  path: string;
  value: string;
  onChange: (value: string) => void;
  style?: CSSProperties;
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

export function CodeEditor({ id, path, value, onChange, style }: Props) {
  const language = languageForPath(path);
  return (
    <CodeMirror
      className="code-editor"
      id={id}
      style={style}
      value={value}
      extensions={language ? [language] : []}
      onChange={onChange}
      basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
      aria-label={`Editor for ${path}`}
    />
  );
}
