'use strict';
const control=require('./comercial-clientes-control');
const fail=(m,status=400)=>Object.assign(Error(m),{status});
const uuid=v=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(v||''));
function textoSugerido(detalle){const marca=' Google sugiere: ',i=String(detalle||'').indexOf(marca);return i<0?'':detalle.slice(i+marca.length).replace(/\.$/,'').trim();}
function seleccionar(datos,texto){
 if(datos.status!=='OK')throw fail('No se pudo recuperar la sugerencia. Volvé a intentar más tarde.',503);
 const candidatos=(datos.results||[]).filter(r=>control.normal(r.formatted_address)===control.normal(texto)&&r.address_components?.some(c=>c.types?.includes('country')&&c.short_name==='AR')&&control.valida(r.geometry?.location?.lat,r.geometry?.location?.lng));
 if(candidatos.length!==1)throw fail('La sugerencia cambió. Volvé a buscar antes de utilizarla.',409);
 const r=candidatos[0];return {direccion:r.formatted_address,latitud:r.geometry.location.lat,longitud:r.geometry.location.lng,aproximada:!!r.partial_match||!['ROOFTOP','RANGE_INTERPOLATED'].includes(r.geometry.location_type)};
}
async function aplicar(db,actor,proceso,cliente,proveedor){
 if(!uuid(proceso)||!uuid(cliente))throw fail('Seleccioná una sugerencia válida.');
 const select="SELECT i.* FROM public.comercial_geolocalizaciones_items i JOIN public.comercial_geolocalizaciones j ON j.id=i.proceso_id WHERE i.proceso_id=$1 AND i.cliente_id=$2 AND j.empresa_id=$3";
 const previo=(await db.query(select,[proceso,cliente,actor.empresa_publica_id])).rows[0];
 if(!previo)throw fail('Sugerencia no disponible en esta empresa.',404);
 if(previo.estado==='LOCALIZADO')return {ok:true,ya_aplicada:true};
 const texto=textoSugerido(previo.detalle);if(previo.estado!=='REVISAR'||!texto)throw fail('Este cliente no tiene una sugerencia disponible.');
 const sugerencia=seleccionar(await proveedor(previo),texto),c=await db.connect();
 try{
 await c.query('BEGIN');
 const actual=(await c.query(select+' FOR UPDATE OF i',[proceso,cliente,actor.empresa_publica_id])).rows[0];
 if(!actual)throw fail('Sugerencia no disponible.',404);
 if(actual.estado==='LOCALIZADO'){await c.query('COMMIT');return {ok:true,ya_aplicada:true};}
 if(actual.estado!=='REVISAR'||actual.detalle!==previo.detalle)throw fail('La sugerencia cambió. Actualizá el listado.',409);
 const ficha=(await c.query("SELECT c.id,c.latitud,c.longitud,c.direccion,c.localidad FROM public.clientes c WHERE c.id=$3 AND c.deleted_at IS NULL AND c.activo AND "+control.alcanceSQL+" FOR UPDATE OF c",[actor.codigo,actor.empresa_publica_id,cliente])).rows[0];
 if(!ficha)throw fail('Cliente no disponible en esta empresa.',404);
 if(control.valida(ficha.latitud,ficha.longitud))throw fail('El cliente ya tiene coordenadas. Revisalas desde Clientes para conservar ese cambio.',409);
 if(ficha.direccion!==actual.direccion||!require('./comercial-geo-revision').mismaLocalidad(ficha.localidad,actual.localidad))throw fail('La dirección del cliente cambió. Volvé a buscar antes de utilizar la sugerencia.',409);
 await c.query("UPDATE public.clientes SET latitud=$2,longitud=$3,updated_at=now() WHERE id=$1",[cliente,sugerencia.latitud,sugerencia.longitud]);
 await c.query("INSERT INTO public.clientes_coordenadas_historial(cliente_id,latitud_anterior,longitud_anterior,latitud_nueva,longitud_nueva,origen,vendedor_id,created_at) VALUES($1,$2,$3,$4,$5,'SUGERENCIA_MANUAL',$6,now())",[cliente,ficha.latitud,ficha.longitud,sugerencia.latitud,sugerencia.longitud,actor.usuario_id]);
 const detalle=(sugerencia.aproximada?'Ubicación aproximada elegida manualmente. ':'Ubicación sugerida elegida manualmente. ')+sugerencia.direccion+'. Podés ajustarla desde Ubicar en Clientes.';
 await c.query("UPDATE public.comercial_geolocalizaciones_items SET estado='LOCALIZADO',detalle=$3,latitud=$4,longitud=$5,actualizado_en=now() WHERE proceso_id=$1 AND cliente_id=$2",[proceso,cliente,detalle,sugerencia.latitud,sugerencia.longitud]);
 await c.query('UPDATE public.comercial_geolocalizaciones SET actualizado_en=now() WHERE id=$1',[proceso]);
 await c.query('COMMIT');return {ok:true,...sugerencia};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
module.exports={textoSugerido,seleccionar,aplicar};
