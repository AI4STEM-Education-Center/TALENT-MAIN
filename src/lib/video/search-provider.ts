// An ordinary chat provider must never receive video windows or learner queries.
// Check again at request time because providers can be edited or imported.
type SearchProvider = {
  providerType: string;
  baseUrl: string | null;
  apiKey: string | null;
};

export function isVideoSearchProvider(
  p: SearchProvider,
  model: string,
): p is SearchProvider & { baseUrl: string; apiKey: string } {
  if (
    p.providerType !== "local" ||
    model !== "tencent/WeMM-Embedding-Omni-0.9B" ||
    !p.apiKey ||
    !p.baseUrl
  )
    return false;
  const url = URL.parse(p.baseUrl);
  if (!url || url.username || url.password || url.search || url.hash)
    return false;
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  );
}
