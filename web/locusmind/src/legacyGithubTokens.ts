const LEGACY_TOKEN_PREFIX = "locusmind.github-token.v1.";

export function removeLegacyGithubTokens(storage: Storage): void {
  for (let index = storage.length - 1; index >= 0; index -= 1) {
    const key = storage.key(index);
    if (key?.startsWith(LEGACY_TOKEN_PREFIX)) storage.removeItem(key);
  }
}
