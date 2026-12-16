'use strict';
const S=require('../services/sec-recuperar-visitas-gps');
module.exports=function(db,actor){const r=require('express').Router(),wrap=f=>(q,s,n)=>Promise.resolve().then(()=>f(q,s)).catch(n),ocupadas=new Set();
 async function acceso(q){const a=await actor(q);if(a.rol!=='ADMIN')throw Object.assign(Error('Esta recuperación requiere un administrador de la empresa'),{status:403});const e=await require('./sec-comercial-empresa').autorizar(db,a,q.get('X-SEC-Sector'),'auditoria');if(String(e.codigo).toLowerCase()!=='rebesa')throw Object.assign(Error('Esta recuperación corresponde a Rebesa'),{status:403});return {a,e};}
 const base='/comercial/recuperar-visitas-gps';
 r.post(base+'/diagnosticar',wrap(async(q,s)=>{const {a,e}=await acceso(q);if(ocupadas.has(e.id))throw Object.assign(Error('Ya hay un diagnóstico en curso'),{status:409});ocupadas.add(e.id);try{s.set('Cache-Control','no-store').json(await db.conEmpresa(e.id,()=>S.diagnosticar(db,e.id,a.id)));}finally{ocupadas.delete(e.id);}}));
 r.post(base+'/:id/aplicar',wrap(async(q,s)=>{const {a,e}=await acceso(q);if(q.body?.confirmar!==true||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(q.params.id))throw Object.assign(Error('Revisá el diagnóstico y confirmá la recuperación'),{status:400});s.set('Cache-Control','no-store').json(await db.conEmpresa(e.id,()=>S.aplicar(db,e.id,a.id,q.params.id)));}));
 r.use(base,(e,q,s,n)=>s.status(e.status||500).json({error:e.status?e.message:'No se pudo completar la recuperación. Actualizá el estado antes de repetir.'}));return r;};

