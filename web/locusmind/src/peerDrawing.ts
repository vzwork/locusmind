import { z } from "zod";
import * as Y from "yjs";

const elementSchema = z.object({ id: z.string().min(1) }).passthrough();
const sceneSchema = z.object({
  elements: z.array(elementSchema),
  files: z.record(z.unknown()).default({}),
}).passthrough();

function entries(content: string): Map<string, string> {
  const scene = sceneSchema.parse(JSON.parse(content));
  const { elements, files, ...metadata } = scene;
  const result = new Map<string, string>([["metadata", JSON.stringify(metadata)]]);
  elements.forEach((element, index) => {
    const key = `element:${element.id}`;
    if (result.has(key)) throw new Error(`The drawing contains duplicate element ID "${element.id}".`);
    result.set(key, JSON.stringify(element));
    result.set(`position:${element.id}`, JSON.stringify(index));
  });
  for (const [id, file] of Object.entries(files)) result.set(`file:${id}`, JSON.stringify(file));
  return result;
}

export function updateDrawing(map: Y.Map<string>, before: string | null, after: string) {
  const oldEntries = before === null ? new Map<string, string>() : entries(before);
  const newEntries = entries(after);
  for (const key of oldEntries.keys()) {
    if (!newEntries.has(key) && key.startsWith("element:")) map.delete(key);
  }
  for (const [key, value] of newEntries) {
    if (oldEntries.get(key) !== value) map.set(key, value);
  }
}

export function drawingContent(map: Y.Map<string>): string {
  const metadata = map.get("metadata");
  if (!metadata) throw new Error("The shared drawing has no metadata.");
  const elements: { id: string; index: number; element: unknown }[] = [];
  const files: Record<string, unknown> = Object.create(null);
  map.forEach((value, key) => {
    if (key.startsWith("element:")) {
      const element = elementSchema.parse(JSON.parse(value));
      if (element.id !== key.slice(8)) throw new Error("The shared drawing contains an invalid element ID.");
      const position = map.get(`position:${element.id}`);
      if (position === undefined) throw new Error("The shared drawing has an element without a position.");
      const index = z.number().int().nonnegative().parse(JSON.parse(position));
      elements.push({ element, index, id: element.id });
    } else if (key.startsWith("file:")) {
      files[key.slice(5)] = JSON.parse(value);
    }
  });
  elements.sort((left, right) => left.index - right.index || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return JSON.stringify({ ...JSON.parse(metadata), elements: elements.map(({ element }) => element), files }, null, 2);
}

export function sameDrawing(left: string, right: string): boolean {
  const leftEntries = entries(left);
  const rightEntries = entries(right);
  return leftEntries.size === rightEntries.size &&
    [...leftEntries].every(([key, value]) => rightEntries.get(key) === value);
}
