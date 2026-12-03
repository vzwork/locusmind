import { fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import type { RootState } from "../app/store.ts";

const baseUrl = "https://api.github.com/";

function headersForGithub(token: string | null): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export function githubFetch(token: string | null, path: string, options: RequestInit = {}): Promise<Response> {
  const url = new URL(path, baseUrl);
  if (!path.startsWith("/") || path.startsWith("//") || url.origin !== new URL(baseUrl).origin) {
    throw new Error("Invalid GitHub API path.");
  }
  const headers = new Headers(options.headers);
  for (const [name, value] of Object.entries(headersForGithub(token))) {
    headers.set(name, value);
  }
  return fetch(url.href, { ...options, headers });
}

export const githubBaseQuery = fetchBaseQuery({
  baseUrl,
  prepareHeaders: (headers, { getState }) => {
    const token = (getState() as RootState).auth.githubToken;
    if (token) {
      for (const [name, value] of Object.entries(headersForGithub(token))) {
        headers.set(name, value);
      }
    }
    return headers;
  },
});
