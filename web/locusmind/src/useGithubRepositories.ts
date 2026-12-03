import type { SerializedError } from "@reduxjs/toolkit";
import type { FetchBaseQueryError } from "@reduxjs/toolkit/query";
import { useGetGithubRepositoriesQuery } from "./services/githubApi";

type QueryError = FetchBaseQueryError | SerializedError;

function getErrorMessage(error: QueryError | undefined): string {
  if (!error) return "";
  if ("message" in error && typeof error.message === "string") {
    return error.message;
  }
  if ("status" in error) {
    if (typeof error.data === "object" && error.data !== null &&
        "message" in error.data && typeof error.data.message === "string") {
      return error.data.message;
    }
    if (typeof error.status === "number") {
      if (error.status === 403) {
        return "GitHub denied repository access. Check the GitHub OAuth repository permissions and try again later if you are rate limited.";
      }
      if (error.status === 429) return "GitHub rate limit reached. Try loading repositories again later.";
      return `Could not load GitHub repositories (HTTP ${error.status}).`;
    }
    if ("error" in error && typeof error.error === "string") {
      return error.error;
    }
  }
  return "Could not load GitHub repositories.";
}

export function useGithubRepositories(token: string | null) {
  const query = useGetGithubRepositoriesQuery(undefined, { skip: !token });
  const error = query.error;
  const unauthorized = error && "status" in error && error.status === 401;

  return {
    repositories: token ? query.data ?? null : null,
    pending: Boolean(token && query.isLoading),
    error: getErrorMessage(error),
    authorizationFailed: Boolean(unauthorized),
    retry: query.refetch,
  };
}
