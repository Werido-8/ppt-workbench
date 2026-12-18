/**
 * Zip 炸弹防护：解析 ZIP 中央目录，在交给 JSZip/mammoth 之前检查条目数与解压后总大小。
 * 只读取目录记录，不解压任何数据。
 */
export const ZIP_MAX_ENTRIES = 5000;
export const ZIP_MAX_UNCOMPRESSED = 300 * 1024 * 1024; // 300 MB

export function assertZipSafe(buf: Buffer, maxTotal = ZIP_MAX_UNCOMPRESSED, maxEntries = ZIP_MAX_ENTRIES): void {
  // 查找 End Of Central Directory（签名 0x06054b50），位于末尾 22..65557 字节内
  const min = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 Office 文件（ZIP 结构缺失）');
  const entries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) throw new Error('不支持 ZIP64 格式的文件');
  if (entries > maxEntries) throw new Error(`文件内条目过多（${entries}）`);
  let p = cdOffset;
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP 目录损坏');
    total += buf.readUInt32LE(p + 24);
    if (total > maxTotal) throw new Error(`文件解压后过大（超过 ${Math.round(maxTotal / 1048576)} MB），已拒绝`);
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
}
