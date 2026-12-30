import { createHash } from 'node:crypto';
import { openSync, closeSync, readSync, fstatSync, readdirSync, statSync } from 'node:fs';
import { relative, join } from 'node:path';
import { Decompress } from 'fzstd';

const CHUNK_SIZE = 256 * 1024;
const MAX_LINE = 64 * 1024 * 1024;

export function readDir(path) {
  try { return readdirSync(path, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []; throw error; }
}

export function walk(root, matches, depth) {
  const result = [];
  function visit(path, remaining) {
    for (const item of readDir(path)) {
      const child = join(path, item.name);
      if (item.isFile() && matches(item.name)) result.push(child);
      if (item.isDirectory() && remaining > 0) visit(child, remaining - 1);
    }
  }
  visit(root, depth);
  return result.sort();
}

export function fileStamp(path) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd, { bigint: true });
    return { identity: `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`, changed: String(stat.mtimeNs), size: Number(stat.size) };
  } finally { closeSync(fd); }
}

export function anchor(path, end) {
  if (!end) return '';
  const fd = openSync(path, 'r');
  try {
    const length = Math.min(end, 4096);
    const bytes = Buffer.alloc(length);
    const read = readSync(fd, bytes, 0, length, end - length);
    return createHash('sha256').update(bytes.subarray(0, read)).digest('hex');
  } finally { closeSync(fd); }
}

export function compressed(path) { return /\.(?:zst|zstd)$/i.test(path); }
export function plainName(path) { return path.replace(/\.(?:zst|zstd)$/i, ''); }
export function fileKey(root, path) { return relative(root, plainName(path)).replaceAll('\\', '/'); }
export function fileExists(path) {
  try { return statSync(path).isFile(); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
}

function* plainChunks(path, size, start) {
  const fd = openSync(path, 'r');
  try {
    let position = start;
    while (position < size) {
      const bytes = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, size - position));
      const read = readSync(fd, bytes, 0, bytes.length, position);
      if (!read) break;
      position += read;
      yield bytes.subarray(0, read);
    }
  } finally { closeSync(fd); }
}

// Zstandard frames can be safely decoded once their final block and optional
// checksum are present. Stop before an incomplete frame in an active file.
function frameEnd(fd, start, size, header) {
  if (size-start < 4) return null;
  const got = readSync(fd,header,0,Math.min(18,size-start),start);
  if (got < 4) return null;
  const magic = header.readUInt32LE(0);
  if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
    if (got < 8) return null;
    const end = start + 8 + header.readUInt32LE(4);
    return end <= size ? {end,skip:true} : null;
  }
  if (magic !== 0xfd2fb528) throw new Error('invalid_zstd_frame');
  if (got < 5) return null;
  const flags = header[4];
  if (flags & 8) throw new Error('invalid_zstd_frame');
  const single = Boolean(flags & 32);
  const frameSize = [single ? 1 : 0, 2, 4, 8][flags >> 6];
  let pos = start + 5 + (single ? 0 : 1) + [0, 1, 2, 4][flags & 3] + frameSize;
  let last = false;
  while (!last) {
    if (size < pos + 3 || readSync(fd,header,0,3,pos) < 3) return null;
    const block = header.readUIntLE(0,3);
    const type = (block >> 1) & 3;
    if (type === 3) throw new Error('invalid_zstd_block');
    pos += 3 + (type === 1 ? 1 : block >> 3);
    last = Boolean(block & 1);
  }
  if (flags & 4) pos += 4;
  return size >= pos ? {end:pos,skip:false} : null;
}

function* decodedChunks(path, size, result) {
  const fd = openSync(path,'r');
  try {
    let pos = 0;
    const header = Buffer.alloc(18);
    while (pos < size) {
      const frame = frameEnd(fd,pos,size,header);
      if (!frame) { result.incompleteFrame = true; return; }
      if (frame.skip) { pos = frame.end; continue; }
      const outputs = [];
      const decoder = new Decompress(chunk => { if (chunk.length) outputs.push(Buffer.from(chunk)); });
      while (pos < frame.end) {
        const bytes = Buffer.allocUnsafe(Math.min(CHUNK_SIZE,frame.end-pos));
        const read = readSync(fd,bytes,0,bytes.length,pos);
        if (!read) { result.incompleteFrame = true; return; }
        pos += read;
        decoder.push(bytes.subarray(0,read),pos===frame.end);
        yield* outputs;
        outputs.length=0;
      }
    }
    result.incompleteFrame = false;
  } finally { closeSync(fd); }
}

export function* lines(path, size, start, result = {}) {
  const packed = compressed(path);
  let offset = packed ? 0 : start;
  let pending = [], length = 0;
  const chunks = packed ? decodedChunks(path, size, result) : plainChunks(path, size, start);
  for (const chunk of chunks) {
    let index = 0;
    while (index < chunk.length) {
      const end = chunk.indexOf(10,index);
      const part = chunk.subarray(index,end === -1 ? chunk.length : end);
      length += part.length;
      if (length > MAX_LINE) throw new Error('jsonl_line_too_large');
      if (end === -1) { pending.push(part); break; }
      const at = offset;
      offset += length + 1;
      if (offset > start) {
        // Concatenate a multi-chunk line once, when its terminator arrives.
        const bytes = pending.length ? Buffer.concat([...pending,part],length) : part;
        yield { at, end:offset, text:bytes.toString('utf8').trimEnd() };
      }
      pending = [];
      length = 0;
      index = end + 1;
    }
  }
  result.incompleteLine = length !== 0;
}
