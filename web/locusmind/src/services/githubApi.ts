import { createApi } from "@reduxjs/toolkit/query/react";
import { z } from "zod";
import {
  githubRepositorySchema,
  GithubAuthorizationError,
  loadGithubTree,
  listGithubBranches,
  type GithubRepository,
  type GithubTreeSnapshot,
  type SelectedRepository,
} from "../github.ts";
import { githubBaseQuery } from "./githubClient.ts";

type RepositoryTreeArg = { repository: SelectedRepository; branch?: string };

export const githubApi = createApi({
  reducerPath: "githubApi",
  baseQuery: githubBaseQuery,
  tagTypes: ["GithubBranches", "GithubTree"],
  endpoints: (builder) => ({
    getGithubRepositories: builder.query<GithubRepository[], void>({
      async queryFn(_arg, _api, _extraOptions, fetchWithBQ) {
        const repositories: GithubRepository[] = [];
        for (let page = 1; ; page += 1) {
          const response = await fetchWithBQ({
            url: "user/repos",
            params: {
              affiliation: "owner,collaborator,organization_member",
              sort: "updated",
              per_page: 100,
              page,
            },
          });
          if (response.error) return { error: response.error };

          const parsed = z.array(githubRepositorySchema).safeParse(response.data);
          if (!parsed.success) {
            return {
              error: {
                status: "CUSTOM_ERROR",
                error: "GitHub returned an invalid repository response.",
              },
            };
          }

          repositories.push(...parsed.data);
          if (parsed.data.length < 100) return { data: repositories };
        }
      },
    }),
    getGithubBranches: builder.query<{ branches: string[]; defaultBranch: string }, SelectedRepository>({
      async queryFn(repository, api, _extraOptions) {
        const token = (api.getState() as { auth: { githubToken: string | null } }).auth.githubToken;
        if (!token && repository.private) return { error: { status: "CUSTOM_ERROR", error: "Reconnect GitHub to load branches." } };
        try {
          return { data: await listGithubBranches(repository, token, api.signal) };
        } catch (error) {
          return {
            error: error instanceof GithubAuthorizationError
              ? { status: 401, data: error.message }
              : { status: "CUSTOM_ERROR", error: error instanceof Error ? error.message : "Could not load GitHub branches." },
          };
        }
      },
      providesTags: (_result, _error, repository) => [{ type: "GithubBranches", id: repository.id }],
    }),
    getGithubRepositoryTree: builder.query<GithubTreeSnapshot, RepositoryTreeArg>({
      async queryFn({ repository, branch }, api) {
        const token = (api.getState() as { auth: { githubToken: string | null } }).auth.githubToken;
        if (!token && repository.private) return { error: { status: "CUSTOM_ERROR", error: "Reconnect GitHub to load the repository tree." } };
        try {
          return { data: await loadGithubTree(repository, token, api.signal, branch) };
        } catch (error) {
          return {
            error: error instanceof GithubAuthorizationError
              ? { status: 401, data: error.message }
              : { status: "CUSTOM_ERROR", error: error instanceof Error ? error.message : "Could not load the GitHub repository tree." },
          };
        }
      },
      keepUnusedDataFor: 300,
      providesTags: (_result, _error, { repository, branch }) => [
        { type: "GithubTree", id: repository.id },
        { type: "GithubTree", id: `${repository.id}:${branch ?? "default"}` },
      ],
    }),
  }),
});

export const {
  useGetGithubRepositoriesQuery,
  useGetGithubBranchesQuery,
  useLazyGetGithubRepositoryTreeQuery,
} = githubApi;
