'use strict';
// Uses the installed Android SDK; no downloads or third-party runtime dependencies.
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const base=__dirname,app=p.join(base,'android'),build=p.join(app,'build'),priv=process.env.SAFE_SIGNING_DIR?p.resolve(process.env.SAFE_SIGNING_DIR):p.join(base,'private');
const passFile=p.join(priv,'signing-password.txt'),key=p.join(priv,'safe-conductor.jks');
if(!fs.existsSync(passFile)||!fs.existsSync(key))throw Error('No está la firma original de Safe Conductor. No se generó una clave nueva.');
const env={...process.env,SAFE_STORE_PASS:fs.readFileSync(passFile,'utf8').trim()};
if(!env.SAFE_STORE_PASS)throw Error('Falta la contraseña local de la firma original.');
const previous=process.env.SAFE_PREVIOUS_APK;
if(previous&&!fs.existsSync(previous))throw Error('No se encontró la APK anterior para comprobar la firma.');
const sdk=process.env.ANDROID_HOME||p.join(process.env.LOCALAPPDATA,'Android','Sdk');
const java=process.env.JAVA_HOME||'C:/Program Files/Android/Android Studio/jbr';
const bin=p.join(sdk,'build-tools','36.0.0'),android=p.join(sdk,'platforms','android-36.1','android.jar');
function run(exe,args,opts={}){const x=cp.spawnSync(exe,args,{encoding:'utf8',...opts});if(x.status!==0)throw Error((x.stderr||x.stdout||String(x.error)).slice(0,5000));return x.stdout;}
function files(dir,ext){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(p.join(dir,e.name),ext):e.name.endsWith(ext)?[p.join(dir,e.name)]:[]);}
for(const d of ['classes','dex','resources']){const target=p.resolve(build,d);if(!target.startsWith(p.resolve(app)+p.sep))throw Error('Unsafe build path');fs.rmSync(target,{recursive:true,force:true});fs.mkdirSync(target,{recursive:true});}
run(p.join(java,'bin','javac.exe'),['-encoding','UTF-8','--release','8','-classpath',android,'-d',p.join(build,'classes'),...files(p.join(app,'src'),'.java')]);
run(p.join(bin,'aapt2.exe'),['compile','--dir',p.join(app,'res'),'-o',p.join(build,'resources.zip')]);
run(p.join(bin,'aapt2.exe'),['link','-o',p.join(build,'unsigned.apk'),'--manifest',p.join(app,'AndroidManifest.xml'),'-I',android,'-A',p.join(app,'assets'),p.join(build,'resources.zip')]);
run(p.join(java,'bin','java.exe'),['-cp',p.join(bin,'lib','d8.jar'),'com.android.tools.r8.D8','--release','--min-api','26','--lib',android,'--output',p.join(build,'dex'),...files(p.join(build,'classes'),'.class')]);
run(p.join(java,'bin','jar.exe'),['--update','--file',p.join(build,'unsigned.apk'),'-C',p.join(build,'dex'),'classes.dex']);
run(p.join(bin,'zipalign.exe'),['-f','-p','4',p.join(build,'unsigned.apk'),p.join(build,'aligned.apk')]);
const output=p.join(process.env.SAFE_OUTPUT_DIR?p.resolve(process.env.SAFE_OUTPUT_DIR):p.resolve(base,'../../outputs'),'Safe-Conductor-1.2.0.apk');fs.mkdirSync(p.dirname(output),{recursive:true});
const signed=p.join(build,'signed.apk'),signer=p.join(bin,'lib','apksigner.jar'),javaExe=p.join(java,'bin','java.exe');
const verify=apk=>run(javaExe,['-jar',signer,'verify','--verbose','--print-certs',apk]);
const certs=report=>[...report.matchAll(/Signer #\d+ certificate SHA-256 digest: ([0-9a-f]+)/gi)].map(x=>x[1].toLowerCase()).sort().join(',');
run(javaExe,['-jar',signer,'sign','--ks',key,'--ks-key-alias','safe-conductor','--ks-pass','env:SAFE_STORE_PASS','--out',signed,p.join(build,'aligned.apk')],{env});
const report=verify(signed),certificate=certs(report);
if(!certificate||(previous&&certificate!==certs(verify(previous))))throw Error('La firma no coincide con la APK anterior. No se generó una actualización.');
fs.copyFileSync(signed,output,fs.constants.COPYFILE_EXCL);
console.log(report);
console.log(JSON.stringify({apk:output,bytes:fs.statSync(output).size,sha256:crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex')}));

