'use strict';
const crypto=require('node:crypto');
// Create the requested Rebesa Commercial card once, through the Master's existing company context.
module.exports=async function(db,a,empresa,sector){
 if(!a.es_master||a.rol!=='ADMIN'||String(sector.codigo).toUpperCase()!=='COMERCIAL')return;
 const e=await db.query("SELECT id FROM public.empresas WHERE id=$1 AND lower(codigo)='rebesa' AND activo",[empresa]);if(!e.rowCount)return;
 const c=await db.connect();try{await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='5s'");await c.query('SELECT pg_advisory_xact_lock(734918329)');
 const previo=await c.query("SELECT id FROM distribucion.tarjetas_sec WHERE destino='produccion' AND (empresa_id=$1 OR empresa_id IS NULL) AND ($2::uuid=ANY(sector_ids) OR (sector_ids IS NULL AND 'COMERCIAL'=ANY(sectores))) LIMIT 1",[empresa,sector.id]);
 if(!previo.rowCount){const id=crypto.randomUUID();await c.query("INSERT INTO distribucion.tarjetas_sec(id,titulo,descripcion,icono,destino,empresa_id,sectores,sector_ids,orden,activo) VALUES($1,'Producción','Inicio GPS, visitas, compras y jornada diaria por vendedor.','📈','produccion',$2,ARRAY['COMERCIAL'],ARRAY[$3::uuid],30,true)",[id,empresa,sector.id]);
 await c.query('INSERT INTO distribucion.auditoria(empresa_id,actor_id,accion,detalle) VALUES($1,$2,$3,$4)',[a.empresa_origen_id||a.empresa_id,a.id,'ALTA_TARJETA_SEC',JSON.stringify({id,destino:'produccion',empresa_id:empresa,sector_ids:[sector.id],motivo:'Tarjeta Producción solicitada por el administrador.'})]);}
 await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
};
