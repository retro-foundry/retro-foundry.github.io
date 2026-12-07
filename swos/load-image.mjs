import { AmigaOfsDisk } from './runtime/web/amiga-ofs.mjs';

async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function checkSwosDisk(adf, inventory, number) {
  const spec = inventory.disks.find(entry => entry.number === number)?.adf;
  if (!spec || adf.length !== spec.size || await sha256(adf) !== spec.sha256)
    throw new Error(`Choose the supported SWOS Disk ${number}.`);
}

async function unpackDiskFile(disk, unpack, inventory, path) {
  const spec = inventory.selected_files.find(file => file.disk === 1 && file.amigados_path === path);
  if (!spec?.unpacked) throw new Error(`The SWOS media inventory is missing ${path}.`);
  const packed = disk.read(path);
  if (packed.length !== spec.size || await sha256(packed) !== spec.sha256) {
    throw new Error(`${path} differs from the supported SWOS Disk 1.`);
  }
  const raw = unpack(packed);
  if (raw.length !== spec.unpacked.size || await sha256(raw) !== spec.unpacked.sha256) {
    throw new Error(`${path} unpacked to an unexpected image.`);
  }
  return raw;
}

export async function loadSwosImage(adf, unpackRnc1, inventory) {
  const disk = new AmigaOfsDisk(adf);
  const spec = inventory.browser_image;
  if (!spec) throw new Error('The SWOS media inventory is missing the loader profile.');
  if (disk.volume !== inventory.disks.find(entry => entry.number === 1)?.volume) {
    throw new Error('Choose the supported SWOS Disk 1.');
  }
  const image = await unpackDiskFile(disk, unpackRnc1, inventory, spec.program);
  const table = await unpackDiskFile(disk, unpackRnc1, inventory, spec.relocation_table);

  const delta = spec.load_address - spec.link_address;
  if (!Number.isSafeInteger(delta) || delta % 65536 !== 0 ||
      table.length !== spec.relocation_count * 4) {
    throw new Error('Unsupported SWOS relocation profile.');
  }
  const byteAddend = (delta >> 16) & 0xff;
  const offsets = new DataView(table.buffer, table.byteOffset, table.byteLength);
  for (let position = 0; position < offsets.byteLength; position += 4) {
    const offset = offsets.getUint32(position);
    if (offset >= image.length) throw new Error('SWOS relocation offset is outside the image.');
    image[offset] += byteAddend;
  }
  if (await sha256(image) !== spec.loaded_image_sha256) {
    throw new Error('The relocated SWOS image differs from the original loader capture.');
  }
  return { image, loadAddress: spec.load_address, entryAddress: spec.entry_address };
}
