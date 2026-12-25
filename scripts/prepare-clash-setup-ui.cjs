'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),base=path.join(root,'dist/.ui-test/CCCare-Setup-Fixture.app'),contents=path.join(base,'Contents');fs.mkdirSync(path.join(contents,'MacOS'),{recursive:true});
const sources=fs.readdirSync(path.join(root,'macos')).filter(n=>n.endsWith('.swift')&&!['CAC.swift','NetworkHelper.swift'].includes(n)).map(n=>'macos/'+n);
cp.execFileSync('xcrun',['swiftc','-parse-as-library','-module-cache-path','/private/tmp/cac-swift-module-cache',...sources,'scripts/preview-clash-setup.swift','-o',path.join(contents,'MacOS/CCCare-Setup-Fixture')],{cwd:root,stdio:'pipe'});
for(const client of ['party','verge']) {
 const app=base.replace('Setup-Fixture','Setup-'+client+'-Fixture');fs.mkdirSync(path.join(app,'Contents/MacOS'),{recursive:true});fs.copyFileSync(path.join(contents,'MacOS/CCCare-Setup-Fixture'),path.join(app,'Contents/MacOS/CCCare-Setup-Fixture'));
 fs.writeFileSync(path.join(app,'Contents/Info.plist'),'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>CCCare-Setup-Fixture</string><key>CFBundleIdentifier</key><string>local.cac.setup-'+client+'-fixture</string><key>CFBundleName</key><string>CC Care Setup Fixture</string><key>CFBundlePackageType</key><string>APPL</string><key>LSMinimumSystemVersion</key><string>15.0</string><key>CCCareFixtureClient</key><string>'+client+'</string></dict></plist>');
 cp.execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',app],{stdio:'pipe'});console.log(app);
}
