// heic-decode ships no types: it decodes a HEIC or HEIF file's primary
// image to RGBA pixels (src/server/images.ts).
declare module 'heic-decode' {
  const decode: (input: { buffer: Uint8Array | ArrayBuffer }) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>
  export default decode
}
