'use strict';
// Registered after conductor authentication and before the office-only middleware.
module.exports=function registrar(r,db,S,wrap,options={}){
 const P=require('../services/safe-planificacion');
 const calculos=new Map();
 r.get('/safe/conductor/mapa-configuracion',wrap(async(q,s)=>{
  // Only the browser-restricted public key; never a Routes or server-side key.
  s.json({api_key:process.env.GOOGLE_MAPS_BROWSER_API_KEY||null});
 }));
 async function propio(c,a,id,bloquear=false){
  const x=await c.query(`SELECT v.* FROM safe_logistica.viajes v WHERE v.empresa_id=$1 AND v.conductor_id=$2 AND v.id=$3 ${bloquear?'FOR UPDATE':''}`,[a.id,a.actor.id,S.id(id)]);
  if(!x.rowCount)throw S.fail('Viaje no disponible para este conductor',404);
  return x.rows[0];
 }
 async function entregas(a,v){
  const os=await db.query(`SELECT o.id,o.numero,o.tipo,o.estado,o.destino,o.observaciones,o.destino_latitud,o.destino_longitud,o.recibio,o.comprobante,c.nombre AS concesionaria,c.direccion,c.localidad,c.provincia,c.latitud,c.longitud,c.contacto,c.telefono FROM safe_logistica.ordenes o JOIN safe_logistica.concesionarias c ON c.empresa_id=o.empresa_id AND c.id=o.concesionaria_id WHERE o.empresa_id=$1 AND o.viaje_id=$2 ORDER BY o.creado,o.id`,[a.id,v.id]);
  const ls=os.rowCount?(await db.query(`SELECT d.orden_id,d.cantidad,d.repuesto_id,d.unidad_id,r.pieza,r.descripcion,r.peso,r.largo,r.ancho,r.alto,u.vin,u.motor,u.marca,u.modelo,u.peso_kg,u.largo_m,u.ancho_m,u.alto_m FROM safe_logistica.detalles d LEFT JOIN safe_logistica.repuestos r ON r.empresa_id=d.empresa_id AND r.id=d.repuesto_id LEFT JOIN safe_logistica.unidades u ON u.empresa_id=d.empresa_id AND u.id=d.unidad_id WHERE d.empresa_id=$1 AND d.orden_id=ANY($2::uuid[])`,[a.id,os.rows.map(o=>o.id)])).rows:[];
  const paradas=v.ruta_json?.paradas||[],indice=new Map(paradas.map((p,i)=>[p.orden_id,i]));
  const ordenes=os.rows.map(o=>{const x=P.resumir(o,ls.filter(l=>l.orden_id===o.id));return {...o,lineas:x.lineas,punto:x.punto,totales:x.totales};}).sort((x,y)=>(indice.get(x.id)??999)-(indice.get(y.id)??999));
  return ordenes;
 }
 r.get('/safe/conductor/viajes/:id/entregas',wrap(async(q,s)=>{
  const a=q.choferSafe,v=await propio(db,a,q.params.id),ordenes=await entregas(a,v);
  s.json({viaje:{id:v.id,numero:v.numero,estado:v.estado,fuente:v.fuente},ordenes});
 }));
 async function origen(a,v){
  const posicion=await S.ubicacion(db,a.dist,v);
  if(P.geo(posicion))return {posicion,origen:posicion,origen_fuente:v.fuente};
  const config=(await db.query('SELECT latitud,longitud FROM safe_logistica.plan_config WHERE empresa_id=$1',[a.id])).rows[0];
  const punto=P.geo(config)?config:v.ruta_json?.origen;
  return {posicion:null,origen:P.geo(punto)?{latitud:Number(punto.latitud),longitud:Number(punto.longitud)}:null,origen_fuente:'ORIGEN_PLANIFICADO'};
 }
 r.get('/safe/conductor/viajes/:id/mapa',wrap(async(q,s)=>{
  const a=q.choferSafe,v=await propio(db,a,q.params.id);
  s.json({...await origen(a,v),ruta:v.ruta_json||null,estado:v.estado});
 }));
 const firma=os=>JSON.stringify(os.map(o=>[o.id,o.estado,o.destino,o.punto]).sort((x,y)=>String(x[0]).localeCompare(String(y[0]))));
 r.post('/safe/conductor/viajes/:id/ruta',wrap(async(q,s)=>{
  const a=q.choferSafe,v=await propio(db,a,q.params.id);
  if(!['PROGRAMADO','EN_VIAJE'].includes(v.estado))throw S.fail('Este viaje ya no admite ruteo',409);
  const os=(await entregas(a,v)).filter(o=>!['ENTREGADA','CANCELADA'].includes(o.estado));
  if(!os.length)throw S.fail('No quedan entregas pendientes para rutear',409);
  if(os.length>24)throw S.fail('El ruteo admite hasta 24 entregas por viaje',409);
  const faltan=os.filter(o=>!P.geo(o.punto));
  if(faltan.length)throw S.fail('Falta ubicación GPS de: '+faltan.map(o=>o.concesionaria).join(', ')+'. Completala en Concesionarias.',409);
  const punto=await origen(a,v);
  if(!punto.origen)throw S.fail('Esperá un reporte GPS reciente del camión o completá el origen del viaje en Logística.',409);
  const clave=a.id+':'+a.actor.id+':'+v.id,ahora=Date.now(),huella=firma(os);
  for(const [k,t]of calculos)if(ahora-t.inicio>600000)calculos.delete(k);
  const previo=calculos.get(clave);
  if(previo&&ahora-previo.inicio<30000){if(previo.resultado&&previo.firma===huella)return s.json(previo.resultado);throw S.fail('El recorrido se está calculando. Esperá unos segundos.',429);}
  calculos.set(clave,{inicio:ahora,firma:huella});
  try{
   const ruta=await P.ruta(os,punto.origen,{key:options.key||process.env.GOOGLE_MAPS_ROUTES_API_KEY||process.env.GOOGLE_MAPS_GEOCODING_API_KEY,fetcher:options.fetcher||global.fetch,optimizar:true,volver:false});
   const actual=await propio(db,a,v.id),vigentes=(await entregas(a,actual)).filter(o=>!['ENTREGADA','CANCELADA'].includes(o.estado));
   if(actual.estado!==v.estado||firma(vigentes)!==huella)throw S.fail('Las entregas cambiaron durante el cálculo. Actualizá la lista y volvé a rutear.',409);
   const indice=new Map(ruta.ordenes.map((id,i)=>[id,i]));
   const resultado={ruta,ordenes:os.sort((x,y)=>indice.get(x.id)-indice.get(y.id)),posicion:punto.posicion,origen_fuente:punto.origen_fuente,actualizado:ruta.generado};
   calculos.set(clave,{inicio:ahora,firma:huella,resultado});s.json(resultado);
  }catch(e){calculos.delete(clave);throw e;}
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
