'use strict';
// Registered after conductor authentication and before the office-only middleware.
module.exports=function registrar(r,db,S,wrap){
 const P=require('../services/safe-planificacion');
 async function propio(c,a,id,bloquear=false){
  const x=await c.query(`SELECT v.* FROM safe_logistica.viajes v WHERE v.empresa_id=$1 AND v.conductor_id=$2 AND v.id=$3 ${bloquear?'FOR UPDATE':''}`,[a.id,a.actor.id,S.id(id)]);
  if(!x.rowCount)throw S.fail('Viaje no disponible para este conductor',404);
  return x.rows[0];
 }
 r.get('/safe/conductor/viajes/:id/entregas',wrap(async(q,s)=>{
  const a=q.choferSafe,v=await propio(db,a,q.params.id);
  const os=await db.query(`SELECT o.id,o.numero,o.tipo,o.estado,o.destino,o.observaciones,o.destino_latitud,o.destino_longitud,o.recibio,o.comprobante,c.nombre AS concesionaria,c.direccion,c.localidad,c.provincia,c.latitud,c.longitud,c.contacto,c.telefono FROM safe_logistica.ordenes o JOIN safe_logistica.concesionarias c ON c.empresa_id=o.empresa_id AND c.id=o.concesionaria_id WHERE o.empresa_id=$1 AND o.viaje_id=$2 ORDER BY o.creado,o.id`,[a.id,v.id]);
  const ls=os.rowCount?(await db.query(`SELECT d.orden_id,d.cantidad,d.repuesto_id,d.unidad_id,r.pieza,r.descripcion,r.peso,r.largo,r.ancho,r.alto,u.vin,u.motor,u.marca,u.modelo,u.peso_kg,u.largo_m,u.ancho_m,u.alto_m FROM safe_logistica.detalles d LEFT JOIN safe_logistica.repuestos r ON r.empresa_id=d.empresa_id AND r.id=d.repuesto_id LEFT JOIN safe_logistica.unidades u ON u.empresa_id=d.empresa_id AND u.id=d.unidad_id WHERE d.empresa_id=$1 AND d.orden_id=ANY($2::uuid[])`,[a.id,os.rows.map(o=>o.id)])).rows:[];
  const paradas=v.ruta_json?.paradas||[],indice=new Map(paradas.map((p,i)=>[p.orden_id,i]));
  const ordenes=os.rows.map(o=>{const x=P.resumir(o,ls.filter(l=>l.orden_id===o.id));return {...o,lineas:x.lineas,punto:x.punto,totales:x.totales};}).sort((x,y)=>(indice.get(x.id)??999)-(indice.get(y.id)??999));
  s.json({viaje:{id:v.id,numero:v.numero,estado:v.estado,fuente:v.fuente},ordenes});
 }));
 r.post('/safe/conductor/viajes/:id/ordenes/:orden/entregar',wrap(async(q,s)=>{
  const a=q.choferSafe,b=q.body||{};
  S.texto(b.recibio,150,true);S.texto(b.comprobante,250,true);
  const out=await S.tx(db,async c=>{
   const v=await propio(c,a,q.params.id,true);
   const o=await c.query('SELECT id,estado FROM safe_logistica.ordenes WHERE empresa_id=$1 AND viaje_id=$2 AND id=$3 FOR UPDATE',[a.id,v.id,S.id(q.params.orden)]);
   if(!o.rowCount)throw S.fail('La orden no pertenece a tu viaje',404);
   if(o.rows[0].estado==='ENTREGADA')return {ok:true,repetido:true};
   if(v.estado!=='EN_VIAJE')throw S.fail('La oficina debe iniciar el viaje antes de registrar entregas',409);
   await S.cambiarOrden(c,a.id,a.actor.id,o.rows[0].id,'entregar',{recibio:b.recibio,comprobante:b.comprobante});
   return {ok:true};
  });s.json(out);
 }));
};
