// Incremental CRC-32 for project payloads and stored ZIP entries.
const crcTable = Uint32Array.from({length:256}, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1;
  return i;
});
export function crc(bytes, previous = 0) {
  let n = ~previous;
  for (let i = 0; i < bytes.length; ++i) n = (n >>> 8) ^ crcTable[(n ^ bytes[i]) & 255];
  return ~n >>> 0;
}
