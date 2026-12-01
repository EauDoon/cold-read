import { requireCase } from "./case-model.mjs";

const blockSize = 512;

function octalField(header, value, offset, width) {
  const octal = value.toString(8);
  requireCase(octal.length < width, "value exceeds archive field");
  header.write(octal.padStart(width - 1, "0") + "\0", offset, width, "ascii");
}

// POSIX ustar regular files only. No names, times, modes or ownership are copied from local metadata.
export function deliveryArchive(members) {
  const blocks = [];
  for (const { name, bytes } of members) {
    const header = Buffer.alloc(blockSize);
    header.write(name, 0, 100, "ascii");
    octalField(header, 0o644, 100, 8);
    octalField(header, 0, 108, 8);
    octalField(header, 0, 116, 8);
    octalField(header, bytes.length, 124, 12);
    octalField(header, 0, 136, 12);
    header.fill(0x20, 148, 156);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    blocks.push(header, bytes, Buffer.alloc((blockSize - bytes.length % blockSize) % blockSize));
  }
  blocks.push(Buffer.alloc(blockSize * 2));
  return Buffer.concat(blocks);
}
