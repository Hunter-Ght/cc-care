'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),app=path.join(root,'dist/.ui-test/CAC-Network-Fixture.app'),contents=path.join(app,'Contents');
fs.mkdirSync(path.join(contents,'MacOS'),{recursive:true});
fs.writeFileSync(path.join(contents,'Info.plist'),'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>CAC-Network-Fixture</string><key>CFBundleIdentifier</key><string>local.cac.network-fixture</string><key>CFBundleName</key><string>CC Care Network Fixture</string><key>CFBundlePackageType</key><string>APPL</string><key>LSMinimumSystemVersion</key><string>15.0</string></dict></plist>');
const sources=['Controller','AppUpdate','AutoStart','DesktopViews','Workbench','ProjectStore','ProjectActions','DesktopText','LocalData','BrowserReport','NetworkPage','RegionReport','RuntimeStore','ProductNavigation','RecoveryHub','ChangeFlow','ScriptPreview','ClashSetup','ISPSource','TransitImport','Subscriptions','ProtectionReport','ConnectionPage','RouteEditor','DesignKit','ClaudePage','EnvironmentDeletion','License','LicensePage','StrictMode','ProgramReview'].map(n=>'macos/'+n+'.swift');
execFileSync('/usr/bin/xcrun',['swiftc','-parse-as-library','-module-cache-path','/private/tmp/cac-swift-module-cache',...sources,'scripts/preview-network.swift','-o',path.join(contents,'MacOS/CAC-Network-Fixture')],{cwd:root,stdio:'pipe'});
execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none',app],{stdio:'pipe'});
console.log(JSON.stringify({app,scope:'test-only in-memory network UI fixture; no system network changes or external connections'}));
