import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { writeCanonicalJson } from './canonicalJson.js';

const blockSize = 64 * 1024;

export function digestCanonicalJson(value: unknown): string {
  const hash = sha256.create();
  const encoder = new TextEncoder();
  writeCanonicalJson(value, (chunk) => hash.update(encoder.encode(chunk)));
  return bytesToHex(hash.update(encoder.encode('\n')).digest());
}

export function digestBytes(content: string | Uint8Array): string {
  if (typeof content !== 'string') {
    const bytes = new Uint8Array(
      content.buffer,
      content.byteOffset,
      content.byteLength,
    );
    return bytesToHex(sha256(bytes));
  }
  const encoder = new TextEncoder();
  if (content.length <= blockSize)
    return bytesToHex(sha256(encoder.encode(content)));

  const hash = sha256.create();
  const buffer = new Uint8Array(blockSize);
  for (let offset = 0; offset < content.length; ) {
    const { read, written } = encoder.encodeInto(content.slice(offset), buffer);
    hash.update(buffer.subarray(0, written));
    offset += read;
  }
  return bytesToHex(hash.digest());
}
