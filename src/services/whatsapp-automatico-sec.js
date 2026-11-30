'use strict';
const fuentes=require('../routes/distribucion-fuentes-gps');
const {posicion}=require('../routes/distribucion-seguimiento-cliente');
const {distanciaMetros}=require('./distribucion-aviso-cercania');
const programado=env=>env.WHATSAPP_SEND_ENABLED==='true'&&!!env.WHATSAPP_ACCESS_TOKEN&&!!env.WHATSAPP_EMPRESA_CODIGO;
const habilitado=(env,ahora=Date.now())=>programado(env)&&(!env.WHATSAPP_AUTO_START_AT||(Number.isFinite(Date.parse(env.WHATSAPP_AUTO_START_AT))&&ahora>=Date.parse(env.WHATSAPP_AUTO_START_AT)));
module.exports=function(db,options={}){
 const env=options.env||process.env,meta=options.meta||require('./whatsapp-meta-sec').crear(env);
 const seguimiento=options.seguimiento||require('../routes/distribucion-seguimiento-cliente')(db,{env});
 // Solo recibe filas recién insertadas por el detector. Nunca recupera el historial.
 async function enviar(nuevo){
  if(!habilitado(env))return;
  const clave=[nuevo.empresa_id,nuevo.reparto_id,nuevo.codigo_cliente];
  const reservado=await db.query(`UPDATE distribucion.avisos_cercania_preparados a SET envio_estado='ENVIANDO',envio_actualizado_en=now()
   FROM distribucion.empresas e WHERE a.empresa_id=$1 AND a.reparto_id=$2 AND a.codigo_cliente=$3
   AND e.id=a.empresa_id AND e.activo AND lower(e.codigo)=lower($4)
   AND a.envio_estado IS NULL AND a.detectado_en>=now()-interval '2 minutes'
   AND a.fecha=(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date RETURNING a.*`,[...clave,env.WHATSAPP_EMPRESA_CODIGO]);
  if(!reservado.rowCount)return;
  const terminar=(estado,detalle,id=null)=>db.query(`UPDATE distribucion.avisos_cercania_preparados SET envio_estado=$4,envio_detalle=$5,meta_mensaje_id=$6,envio_actualizado_en=now() WHERE empresa_id=$1 AND reparto_id=$2 AND codigo_cliente=$3`,[...clave,estado,detalle,id]);
  let enviado=false,intentoMensaje=false;
  try{
   const a=reservado.rows[0];
   const actual=(await db.query(`SELECT a.*,cfg.radio_metros,c.latitud AS cliente_latitud,c.longitud AS cliente_longitud,w.plantilla_id
    FROM distribucion.avisos_cercania_preparados a JOIN distribucion.avisos_cercania_config cfg ON cfg.empresa_id=a.empresa_id AND cfg.detectar
    JOIN distribucion.whatsapp_sec_plantilla w ON w.empresa_id=a.empresa_id
    JOIN distribucion.repartos r ON r.empresa_id=a.empresa_id AND r.id=a.reparto_id AND r.principal_id=a.vehiculo_id AND r.conductor_id=a.conductor_id
    JOIN distribucion.telefonos_clientes t ON t.empresa_id=a.empresa_id AND t.telefono=a.telefono
    JOIN distribucion.clientes dc ON dc.empresa_id=a.empresa_id AND dc.codigo=a.codigo_cliente AND dc.cliente_id=t.cliente_id
    JOIN public.clientes c ON c.id=dc.cliente_id AND c.deleted_at IS NULL
    WHERE a.empresa_id=$1 AND a.reparto_id=$2 AND a.codigo_cliente=$3
    AND r.fecha=(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
    AND NOT EXISTS(SELECT 1 FROM distribucion.rendicion_entregas re WHERE re.empresa_id=a.empresa_id AND re.reparto_id=a.reparto_id AND re.codigo_cliente=a.codigo_cliente)
    AND NOT EXISTS(SELECT 1 FROM distribucion.visitas vi WHERE vi.empresa_id=a.empresa_id AND vi.reparto_id=a.reparto_id AND vi.codigo_cliente=a.codigo_cliente)
    AND NOT EXISTS(SELECT 1 FROM distribucion.cusat_pasos cp WHERE cp.empresa_id=a.empresa_id AND cp.reparto_id=a.reparto_id AND cp.codigo_cliente=a.codigo_cliente)
    AND NOT EXISTS(SELECT 1 FROM distribucion.cierres_caja_conductor cc WHERE cc.empresa_id=a.empresa_id AND cc.conductor_id=a.conductor_id AND cc.fecha=r.fecha)`,clave)).rows[0];
   if(!actual){await terminar('OMITIDO','La entrega o el teléfono cambiaron, o el cliente ya fue atendido.');return;}
   const f=(await fuentes.fuentes(db,a.empresa_id,env)).find(f=>f.vehiculo_id===a.vehiculo_id);
   const g=f?.fuente==='CUSAT'?(await db.query('SELECT reporte AS fecha,latitud,longitud FROM distribucion.cusat_puntos WHERE empresa_id=$1 AND vehiculo_id=$2 ORDER BY reporte DESC LIMIT 1',[a.empresa_id,a.vehiculo_id])).rows[0]:f?.fuente==='CELULAR'?(await db.query('SELECT fecha,latitud,longitud,precision_metros FROM distribucion.gps WHERE empresa_id=$1 AND conductor_id=$2 ORDER BY fecha DESC LIMIT 1',[a.empresa_id,a.conductor_id])).rows[0]:null;
   const gps=posicion(g,f),comercio={latitud:Number(actual.cliente_latitud),longitud:Number(actual.cliente_longitud)};
   if(!gps||actual.cliente_latitud==null||actual.cliente_longitud==null||!Number.isFinite(comercio.latitud)||!Number.isFinite(comercio.longitud)||Math.abs(comercio.latitud)>90||Math.abs(comercio.longitud)>180||distanciaMetros(gps,comercio)+Number(g.precision_metros||0)>actual.radio_metros){await terminar('OMITIDO','El camión ya no está cerca o no tiene una posición reciente.');return;}
   const p=await meta.plantilla(actual.plantilla_id,{cache:true});
   if(p.estado!=='APPROVED')throw Error('La versión actual del mensaje no está aprobada en Meta.');
   const link=p.seguimiento?await seguimiento.crearEnlace({empresaId:a.empresa_id,repartoId:a.reparto_id,codigoCliente:a.codigo_cliente,actorId:a.conductor_id}):null;
   intentoMensaje=true;const id=await meta.enviar(a.telefono,p,link?.token);enviado=true;
   await terminar('ACEPTADO_META','Meta aceptó el mensaje; la entrega al teléfono no está confirmada.',id);
  }catch(e){
   // No reintentar: un corte de red puede ocurrir después de que Meta haya aceptado.
   await terminar(enviado||intentoMensaje&&!e.metaRechazo?'REVISAR_RESULTADO':'NO_ENVIADO',enviado?'Meta aceptó el envío, pero no se pudo completar su registro.':'No se confirmó el envío. Revisar antes de repetir. '+String(e.message||'Error de conexión').slice(0,240));
  }
 }
 return {enviar};
};
module.exports.habilitado=habilitado;module.exports.programado=programado;
