/** Keep API errors readable even when a gateway sends HTML or an empty response. */
export async function readVideoResponse<T>(
  response: Response,
  fallback: string,
): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === "string" ? body.error : fallback);
  }
  return response.json();
}
