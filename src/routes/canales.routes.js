'use strict';
const express=require('express'),db=require('../config/database'),router=express.Router();
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function validar(b){
 const nombre=typeof b?.nombre==='string'?b.nombre.normalize('NFKC').trim().replace(/\s+/g,' ').toUpperCase():'';
 if(!nombre||nombre.length>100)throw Object.assign(Error('Ingresá un nombre de canal de hasta 100 caracteres.'),{status:400});
 if(!Number.isInteger(b.permanencia_minima)||b.permanencia_minima<1||b.permanencia_minima>1440)throw Object.assign(Error('Ingresá minutos enteros entre 1 y 1440.'),{status:400});
 return {nombre,permanencia_minima:b.permanencia_minima};
}
function acceso(q,s,n){if(!q.secEmpresaPublica?.id||!q.secEmpresaActor||!['ADMIN','SUPERVISOR','OPERADOR'].includes(q.secEmpresaActor.rol))return s.status(403).json({error:'Ingresá con un usuario autorizado de Clientes para administrar canales.'});return n();}
function error(res,e){return res.status(e.code==='23505'?409:e.status||500).json({error:e.code==='23505'?'Ya existe un canal con ese nombre en esta empresa.':e.status?e.message:'No se pudo guardar el canal. Volvé a intentar.'});}
router.get('/',async(q,s)=>{try{const empresa=q.secEmpresaPublica?.id,r=await db.query('SELECT id,nombre,permanencia_minima,activo FROM canales WHERE deleted_at IS NULL'+(empresa?' AND sec_empresa_id=$1':'')+' ORDER BY nombre',empresa?[empresa]:[]);s.set('Cache-Control','no-store').json(r.rows);}catch{s.status(500).json({error:'No se pudieron obtener los canales.'});}});
router.post('/',acceso,async(q,s)=>{try{
 const b=validar(q.body),empresa=q.secEmpresaPublica.id;
 const existe=await db.query('SELECT 1 FROM canales WHERE sec_empresa_id=$1 AND upper(trim(nombre))=$2',[empresa,b.nombre]);
 if(existe.rowCount)return s.status(409).json({error:'Ya existe un canal con ese nombre en esta empresa.'});
 const r=await db.query('INSERT INTO canales(sec_empresa_id,nombre,permanencia_minima) VALUES($1,$2,$3) RETURNING id,nombre,permanencia_minima,activo',[empresa,b.nombre,b.permanencia_minima]);
 s.status(201).json(r.rows[0]);
}catch(e){error(s,e);}});
router.put('/:id',acceso,async(q,s)=>{try{
 if(!uuid.test(q.params.id))return s.status(400).json({error:'Canal inválido.'});
 const b=validar(q.body),a=q.body.anterior,empresa=q.secEmpresaPublica.id;
 if(typeof a?.nombre!=='string'||!Number.isInteger(a?.permanencia_minima))return s.status(400).json({error:'Actualizá el listado antes de guardar el canal.'});
 const actual=await db.query('SELECT nombre,permanencia_minima FROM canales WHERE sec_empresa_id=$1 AND id=$2 AND deleted_at IS NULL',[empresa,q.params.id]);
 if(!actual.rowCount)return s.status(404).json({error:'Canal no disponible en esta empresa.'});
 if(actual.rows[0].nombre!==a.nombre||actual.rows[0].permanencia_minima!==a.permanencia_minima)return s.status(409).json({error:'Otro usuario modificó el canal. Actualizá la página para revisar los valores.'});
 const duplicado=await db.query('SELECT 1 FROM canales WHERE sec_empresa_id=$1 AND id<>$2 AND upper(trim(nombre))=$3',[empresa,q.params.id,b.nombre]);
 if(duplicado.rowCount)return s.status(409).json({error:'Ya existe un canal con ese nombre en esta empresa.'});
 const r=await db.query('UPDATE canales SET nombre=$3,permanencia_minima=$4 WHERE sec_empresa_id=$1 AND id=$2 AND deleted_at IS NULL AND nombre=$5 AND permanencia_minima=$6 RETURNING id,nombre,permanencia_minima,activo',[empresa,q.params.id,b.nombre,b.permanencia_minima,a.nombre,a.permanencia_minima]);
 if(!r.rowCount)return s.status(409).json({error:'El canal cambió mientras lo editabas. Actualizá la página antes de volver a guardar.'});
 s.json(r.rows[0]);
}catch(e){error(s,e);}});
module.exports=router;
