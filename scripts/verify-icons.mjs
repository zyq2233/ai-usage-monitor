import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

// Explorer can pick a different frame at each DPI. Check the embedded PNG
// payloads in the final executable, not just the icon in the source tree.
const ico=Data.IconFile.from(readFileSync(new URL('../desktop/icons/app.ico',import.meta.url)));
const frames=ico.icons.map(({data})=>Buffer.from(data.bin));
const sizes=frames.map(frame=>frame.readUInt32BE(16));
assert.deepEqual(sizes,[16,20,24,32,40,48,64,128,256]);
assert.ok(frames.at(-1).equals(readFileSync(new URL('../desktop/icons/app.png',import.meta.url))));
const paths=process.argv.slice(2);
assert.ok(paths.length,'Supply one or more Windows executables.');
for(const path of paths) {
  const executable=NtExecutable.from(readFileSync(path),{ignoreCert:true});
  const {entries}=NtExecutableResource.from(executable);
  const groups=Resource.IconGroupEntry.fromEntries(entries);
  assert.ok(groups.length,basename(path)+' has no icon group');
  const primary=groups[0].getIconItemsFromEntries(entries);
  for(const [i,frame] of frames.entries()) {
    assert.ok(primary.some(item=>item.isRaw()&&frame.equals(Buffer.from(item.bin))),
      basename(path)+' is missing the current '+sizes[i]+'px frame');
  }
  console.log(basename(path)+' · verified '+sizes.join(', ')+' px');
}
