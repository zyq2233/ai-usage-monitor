import { readFileSync, writeFileSync } from 'node:fs';
import * as ResEdit from 'resedit';

const [appPath,iconPath,version]=process.argv.slice(2);
const exe=ResEdit.NtExecutable.from(readFileSync(appPath),{ignoreCert:true});
const resources=ResEdit.NtExecutableResource.from(exe);
const icon=ResEdit.Data.IconFile.from(readFileSync(iconPath));
const groups=ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
for(const group of groups) {
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries,group.id,group.lang,icon.icons.map(item=>item.data));
}
if(!groups.length) ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries,101,1033,icon.icons.map(item=>item.data));
const [major,minor,patch]=version.split('.').map(Number);
for(const resource of ResEdit.Resource.VersionInfo.fromEntries(resources.entries)) {
  resource.setFileVersion(major,minor,patch,0);
  resource.setProductVersion(major,minor,patch,0);
  for(const tag of resource.getAllLanguagesForStringValues()) resource.setStringValues(tag,{
    FileDescription:'AI Usage Monitor',
    ProductName:'AI Usage Monitor',
    CompanyName:'AI Usage Monitor',
    InternalName:'AI Usage Monitor',
    OriginalFilename:'AI Usage Monitor.exe',
  });
  resource.outputToResourceEntries(resources.entries);
}
resources.outputResource(exe);
writeFileSync(appPath,Buffer.from(exe.generate()));
