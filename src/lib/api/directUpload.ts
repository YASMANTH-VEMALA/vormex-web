// The website's host rejects request bodies over about 6 MB, so large uploads go
// straight to the API server. The sign-in cookie does not reach that origin, so
// each one carries a short-lived upload ticket instead.
const HOST_SAFE_BYTES = 4 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

const DIRECT_PATHS =
  /^\/(posts|stories|identity\/id\/submit|upload\/(avatar|banner|certificate|project|logo|group-icon|group-cover)|groups\/[^/]+\/upload\/(icon|cover))$/;

const serverOrigin = process.env.NEXT_PUBLIC_SOCKET_URL?.trim().replace(/\/+$/, '');

function fileBytes(form: FormData): number {
  let total = 0;
  form.forEach((value) => {
    if (typeof value !== 'string') total += value.size;
  });
  return total;
}

export function directUploadTarget(
  method: string | undefined,
  url: string | undefined,
  data: unknown
): { baseURL: string; timeout: number } | null {
  if (!serverOrigin || method?.toLowerCase() !== 'post') return null;
  if (typeof FormData === 'undefined' || !(data instanceof FormData)) return null;
  if (!url || !DIRECT_PATHS.test(url) || fileBytes(data) <= HOST_SAFE_BYTES) return null;
  return { baseURL: `${serverOrigin}/api`, timeout: UPLOAD_TIMEOUT_MS };
}
