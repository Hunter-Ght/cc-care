"""Bundle and relocate the selected local Node's non-system dylib closure."""
import pathlib, subprocess, shutil, sys
source=pathlib.Path(sys.argv[1]).resolve(); dest=pathlib.Path(sys.argv[2]).resolve()
lib=dest.parent/'lib';lib.mkdir(exist_ok=True)
seen={}
origins={}
def output(*args): return subprocess.check_output(args,text=True)
def copy(original,target):
 original=original.resolve()
 if original in seen:return seen[original]
 seen[original]=target
 if target.exists():target.chmod(0o755)
 shutil.copy2(original,target)
 target.chmod(0o755)
 lines=output('otool','-l',str(original)).splitlines();rpaths=[]
 for i,line in enumerate(lines):
  if 'cmd LC_RPATH' in line:rpaths.append(lines[i+2].strip().split(' (offset')[0].removeprefix('path '))
 for line in output('otool','-L',str(original)).splitlines()[1:]:
  dep=line.strip().split(' (compatibility')[0]
  if dep.startswith(('/usr/lib/','/System/Library/')):continue
  candidates=[]
  if dep.startswith('@rpath/'):
   candidates=[pathlib.Path(r.replace('@loader_path',str(original.parent)).replace('@executable_path',str(source.parent)))/dep[7:] for r in rpaths]
  elif dep.startswith('@loader_path/'):candidates=[original.parent/dep[13:]]
  else:candidates=[pathlib.Path(dep)]
  resolved=next((p for p in candidates if p.exists()),None)
  if resolved is None:raise RuntimeError('Unresolved dependency '+dep)
  if resolved.resolve()==original:continue
  child=lib/resolved.name
  if child.name in origins and origins[child.name]!=resolved.resolve():raise RuntimeError('Duplicate dylib filename '+child.name)
  origins[child.name]=resolved.resolve()
  copy(resolved,child)
  relative='@loader_path/'+('lib/' if target==dest else '')+child.name
  subprocess.run(['install_name_tool','-change',dep,relative,str(target)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 if target!=dest:subprocess.run(['install_name_tool','-id','@loader_path/'+target.name,str(target)],check=True)
 subprocess.run(['codesign','--force','--sign','-',str(target)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 return target
copy(source,dest)
print('Bundled',len(seen),'Mach-O files')
# Ship local package notices along with the redistributed dynamic libraries.
import json
notices=dest.parent/'ThirdPartyNotices';notices.mkdir(exist_ok=True)
manifest=[]
for original,target in seen.items():
 parts=original.parts
 if 'Cellar' in parts:
  index=parts.index('Cellar');package=parts[index+1];version=parts[index+2]
  package_root=pathlib.Path(*parts[:index+3]);files=[]
  for pattern in ['LICENSE*','COPYING*','NOTICE*','AUTHORS*']:
   for notice in package_root.glob(pattern):
    if notice.is_file():
     name=package+'-'+version+'-'+notice.name;shutil.copy2(notice,notices/name);files.append(name)
  manifest.append({'file':str(target.relative_to(dest.parent)),'package':package,'version':version,'notices':files})
# Re-bundling an already bundled Node (no Homebrew Cellar paths) keeps the
# notices that were collected when it was first bundled.
previous=source.parent/'ThirdPartyNotices'
if not manifest and (previous/'manifest.json').is_file():
 for notice in previous.iterdir():
  if notice.is_file():shutil.copy2(notice,notices/notice.name)
else:(notices/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
