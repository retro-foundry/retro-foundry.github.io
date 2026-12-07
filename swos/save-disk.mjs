import { AmigaOfsDisk } from './runtime/web/amiga-ofs.mjs';

const blockSize = 512;
const blocks = 1760;
export const saveDiskBytes = blockSize * blocks;

// A blank DOS0/OFS save disk with the empty swos.dku marker checked by SWOS.
// SWOS itself allocates blocks and writes the named competition files.
export function blankSaveDisk() {
  const disk = new Uint8Array(saveDiskBytes);
  const root = 880, map = 881, marker = 866;
  const sector = number => new DataView(disk.buffer, number * blockSize, blockSize);
  function block(number, words, name, checksum) {
    const data = sector(number);
    for (const [offset, value] of words) data.setUint32(offset, value);
    if (name) {
      data.setUint8(432, name.length);
      for (let i = 0; i < name.length; i++) data.setUint8(433 + i, name.charCodeAt(i));
    }
    if (checksum !== undefined) {
      let sum = 0;
      for (let i = 0; i < blockSize; i += 4) sum = (sum + data.getUint32(i)) >>> 0;
      data.setUint32(checksum, -sum);
    }
  }
  block(0, [[0, 0x444f5300], [8, root]]);
  const id = 'swos.dku';
  let hash = id.length;
  for (const ch of id.toUpperCase()) hash = (hash * 13 + ch.charCodeAt(0)) & 0x7ff;
  block(root, [[0, 2], [12, 72], [24 + 4 * (hash % 72), marker],
    [312, -1], [316, map], [496, 0x444f5300], [508, 1]], 'SWOS Saves', 20);
  block(marker, [[0, 2], [4, marker], [500, root], [508, -3]], id, 20);
  const bitmap = new Array((blockSize / 4) - 1).fill(0);
  for (let number = 2; number < blocks; number++) {
    if (number !== root && number !== map && number !== marker)
      bitmap[(number - 2) >> 5] |= 1 << ((number - 2) & 31);
  }
  block(map, bitmap.map((value, i) => [4 + i * 4, value]), '', 0);
  return disk;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('swos-save-disks', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('disks');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Browser save storage is busy.'));
    request.onsuccess = () => resolve(request.result);
  });
}

export async function openSaveDisk(media) {
  const db = await openDatabase();
  try {
    const store = 'disks';
    const saved = await new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(media);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const image = saved === undefined ? blankSaveDisk() : saved.image;
    const disk = new AmigaOfsDisk(image);
    disk.find(disk.root, 'swos.dku');
    let revision = saved?.revision ?? 0;
    return {
      image,
      async commit(nextImage) {
        await new Promise((resolve, reject) => {
          const transaction = db.transaction(store, 'readwrite', { durability: 'strict' });
          const disks = transaction.objectStore(store);
          const current = disks.get(media);
          let conflict = false;
          current.onsuccess = () => {
            // Don't overwrite a newer save from another running tab.
            conflict = (current.result?.revision ?? 0) !== revision;
            if (conflict) transaction.abort();
            else disks.put({ revision: revision + 1, image: nextImage }, media);
          };
          transaction.oncomplete = resolve;
          transaction.onabort = () => reject(conflict
            ? new Error('Another tab saved first. Reload this tab before saving again.')
            : transaction.error ?? new Error('The browser could not write the save disk.'));
        });
        revision++;
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
