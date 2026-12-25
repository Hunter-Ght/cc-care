#!/bin/bash
# Local ad-hoc signing. No certificate, Keychain identity, Apple account,
# timestamp service, notarization submission or trust-store modification.
set -euo pipefail
cd "$(dirname "$0")/.."
APP="${1:-$PWD/dist/CC Care.app}"
if [ ! -f "$APP/Contents/Info.plist" ]; then
  printf '%s\n' 'Choose a built CC Care.app bundle.' >&2
  exit 1
fi
EXECUTABLE=$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$APP/Contents/Info.plist")
if [[ "$EXECUTABLE" == */* ]] || [ ! -x "$APP/Contents/MacOS/$EXECUTABLE" ]; then
  printf '%s\n' 'The bundle executable is missing or invalid.' >&2
  exit 1
fi
RESOURCES="$APP/Contents/Resources"
ENGINE_NAME=$(node - "$RESOURCES/core/engine" <<'JSENGINE'
const path=require('node:path');
const artifact=require('./runtime/engine-artifact.cjs').load(process.argv[2]);
if(!artifact)throw Error('Missing engine');
process.stdout.write(path.basename(artifact.executable));
JSENGINE
)
# Sign nested native code first. Do not use --deep for signing: it can rewrite
# nested signatures after the runtime hashes have already been recorded.
shopt -s nullglob
for executable in "$RESOURCES"/lib/*.dylib "$RESOURCES/node" "$RESOURCES/NetworkHelper" "$RESOURCES/VZHelper" "$RESOURCES/core/engine/$ENGINE_NAME" "$RESOURCES/core/engine/mihomo-convert/cccare-convert" "$RESOURCES/core/runtime/native/process-identity"; do
  if [ ! -f "$executable" ]; then printf '%s\n' 'A bundled runtime component is missing.' >&2; exit 1; fi
  if [ "$ENGINE_NAME" = CCCareNetworkCore ] && [ "$executable" = "$RESOURCES/core/engine/$ENGINE_NAME" ]; then
    codesign --force --sign - --timestamp=none --identifier local.cac.network-core "$executable"
  elif [ "$executable" = "$RESOURCES/VZHelper" ]; then
    codesign --force --sign - --timestamp=none --identifier local.cac.vz-helper --entitlements macos/vz-helper.entitlements "$executable"
  else
    codesign --force --sign - --timestamp=none "$executable"
  fi
done
python3 - "$RESOURCES" <<'PYHASH'
import hashlib,pathlib,sys,json
root=pathlib.Path(sys.argv[1]);manifest={}
engine=root/'core/engine';meta=engine/'manifest.json'
if meta.exists():
 value=json.loads(meta.read_text());name=value.get('executable','mihomo')
 if name not in ['mihomo','CCCareNetworkCore']:raise RuntimeError('Unknown engine executable')
 if value.get('distribution')!='personal':value.setdefault('upstreamBinarySha256',value['sha256'])
 value['sha256']=hashlib.sha256((engine/name).read_bytes()).hexdigest();value['localSigning']='ad-hoc';meta.write_text(json.dumps(value,indent=2)+'\n')
# The converter is checked against its manifest before every run, so record the
# signed digest; the reproducible build digest stays as buildSha256.
convert=engine/'mihomo-convert';cmeta=convert/'manifest.json'
if cmeta.exists():
 value=json.loads(cmeta.read_text());value.setdefault('buildSha256',value['sha256']);value['sha256']=hashlib.sha256((convert/'cccare-convert').read_bytes()).hexdigest();value['localSigning']='ad-hoc';cmeta.write_text(json.dumps(value,indent=2)+'\n')
for f in sorted(root.rglob('*')):
 if f.is_symlink():raise RuntimeError('Runtime resources must not contain symbolic links: '+str(f.relative_to(root)))
 if f.is_file() and f.name not in ['runtime-id','runtime-manifest.json']:
  manifest[str(f.relative_to(root))]=hashlib.sha256(f.read_bytes()).hexdigest()
data=json.dumps(manifest,sort_keys=True,separators=(',',':')).encode()
(root/'runtime-manifest.json').write_bytes(data)
(root/'runtime-id').write_text(hashlib.sha256(data).hexdigest())
PYHASH
codesign --force --sign - --timestamp=none "$APP"
codesign --verify --deep --strict "$APP"
printf '%s\n' 'CC Care local ad-hoc signature verified; Apple/Gatekeeper trust is not asserted.'
