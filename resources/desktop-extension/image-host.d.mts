export interface ImageDataUrl {
  /** Matches the key used to host this image. */
  key: string
  mimeType: string
  data: string
}
export function imageDataUrlKey(mimeType: string, data: string): string
export function parseImageDataUrl(value: unknown): { mimeType: string; data: string } | null
export function collectImageDataUrls(payload: unknown): ImageDataUrl[]
export function replaceHostedImageDataUrls(
  payload: unknown,
  hostedByKey: ReadonlyMap<string, string>
): unknown
