'use strict';
// Uses the installed Android SDK; no downloads or third-party runtime dependencies.
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const base=__dirname,app=p.join(base,'android'),build=p.join(app,'build'),priv=p.join(base,'private');
const sdk=process.env.ANDROID_HOME||p.join(process.env.LOCALAPPDATA,'Android','Sdk');
const java=process.env.JAVA_HOME||'C:/Program Files/Android/Android Studio/jbr';
const bin=p.join(sdk,'build-tools','36.0.0'),android=p.join(sdk,'platforms','android-36.1','android.jar');
function run(exe,args,opts={}){const x=cp.spawnSync(exe,args,{encoding:'utf8',...opts});if(x.status!==0)throw Error((x.stderr||x.stdout||String(x.error)).slice(0,5000));return x.stdout;}
function files(dir,ext){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(p.join(dir,e.name),ext):e.name.endsWith(ext)?[p.join(dir,e.name)]:[]);}
for(const d of ['classes','dex','resources']){const target=p.resolve(build,d);if(!target.startsWith(p.resolve(app)+p.sep))throw Error('Unsafe build path');fs.rmSync(target,{recursive:true,force:true});fs.mkdirSync(target,{recursive:true});}fs.mkdirSync(priv,{recursive:true});
run(p.join(java,'bin','javac.exe'),['-encoding','UTF-8','--release','8','-classpath',android,'-d',p.join(build,'classes'),...files(p.join(app,'src'),'.java')]);
run(p.join(bin,'aapt2.exe'),['compile','--dir',p.join(app,'res'),'-o',p.join(build,'resources.zip')]);
run(p.join(bin,'aapt2.exe'),['link','-o',p.join(build,'unsigned.apk'),'--manifest',p.join(app,'AndroidManifest.xml'),'-I',android,'-A',p.join(app,'assets'),p.join(build,'resources.zip')]);
run(p.join(java,'bin','java.exe'),['-cp',p.join(bin,'lib','d8.jar'),'com.android.tools.r8.D8','--release','--min-api','26','--lib',android,'--output',p.join(build,'dex'),...files(p.join(build,'classes'),'.class')]);
run(p.join(java,'bin','jar.exe'),['--update','--file',p.join(build,'unsigned.apk'),'-C',p.join(build,'dex'),'classes.dex']);
run(p.join(bin,'zipalign.exe'),['-f','-p','4',p.join(build,'unsigned.apk'),p.join(build,'aligned.apk')]);
const passFile=p.join(priv,'signing-password.txt'),key=p.join(priv,'safe-conductor.jks');
if(!fs.existsSync(passFile))fs.writeFileSync(passFile,crypto.randomBytes(32).toString('hex'),{flag:'wx'});
const env={...process.env,SAFE_STORE_PASS:fs.readFileSync(passFile,'utf8').trim()};
if(!fs.existsSync(key))run(p.join(java,'bin','keytool.exe'),['-genkeypair','-keystore',key,'-alias','safe-conductor','-keyalg','RSA','-keysize','3072','-validity','10000','-storepass:env','SAFE_STORE_PASS','-keypass:env','SAFE_STORE_PASS','-dname','CN=Safe Conductor, O=Safe Logistic, C=AR'],{env});
const output=p.resolve(base,'../../outputs/Safe-Conductor-1.2.0.apk');fs.mkdirSync(p.dirname(output),{recursive:true});
run(p.join(java,'bin','java.exe'),['-jar',p.join(bin,'lib','apksigner.jar'),'sign','--ks',key,'--ks-key-alias','safe-conductor','--ks-pass','env:SAFE_STORE_PASS','--key-pass','env:SAFE_STORE_PASS','--out',output,p.join(build,'aligned.apk')],{env});
console.log(run(p.join(java,'bin','java.exe'),['-jar',p.join(bin,'lib','apksigner.jar'),'verify','--verbose','--print-certs',output]));
console.log(JSON.stringify({apk:output,bytes:fs.statSync(output).size,sha256:crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex')}));

