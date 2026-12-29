'use strict';
const COLUMNAS_SQL=`ALTER TABLE safe_logistica.reparaciones
 ADD COLUMN IF NOT EXISTS iniciado_en timestamptz,
 ADD COLUMN IF NOT EXISTS horas_estimadas numeric(10,2) CHECK(horas_estimadas>0 AND horas_estimadas<=10000),
 ADD COLUMN IF NOT EXISTS finalizacion_estimada timestamptz;`;
const RESUMEN_SQL=`SELECT
 COUNT(DISTINCT pdi_id) FILTER(WHERE anulada_en IS NULL)::int AS pdi_con_orden,
 COUNT(*) FILTER(WHERE anulada_en IS NULL AND estado='PENDIENTE')::int AS pendientes,
 COUNT(*) FILTER(WHERE anulada_en IS NULL AND estado='EN_REPARACION')::int AS en_reparacion,
 COUNT(*) FILTER(WHERE anulada_en IS NULL AND estado='REPARADA')::int AS reparadas,
 COUNT(*) FILTER(WHERE anulada_en IS NULL AND estado IN('PENDIENTE','EN_REPARACION'))::int AS abiertas,
 COUNT(*) FILTER(WHERE anulada_en IS NULL AND estado='EN_REPARACION' AND finalizacion_estimada<now())::int AS vencidas,
 COUNT(*)::int AS total_registros
 FROM safe_logistica.reparaciones WHERE empresa_id=$1`;
function fallo(texto){return Object.assign(Error(texto),{status:400});}
function instante(valor){if(valor instanceof Date)return valor.getTime();if(typeof valor!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(valor))return NaN;const a=valor.slice(0,10).split('-').map(Number),d=new Date(Date.UTC(a[0],a[1]-1,a[2]));if(d.getUTCFullYear()!==a[0]||d.getUTCMonth()!==a[1]-1||d.getUTCDate()!==a[2])return NaN;return Date.parse(valor);}
function validar(x,b,estado,ahora=Date.now()){
 const raw=b.horas_estimadas===undefined?x.horas_estimadas:b.horas_estimadas;
 const fecha=b.finalizacion_estimada===undefined?x.finalizacion_estimada:b.finalizacion_estimada;
 if(x.estado==='REPARADA'){
  if(b.horas_estimadas!==undefined&&Number(b.horas_estimadas)!==Number(x.horas_estimadas)||b.finalizacion_estimada!==undefined&&(fecha==null?null:instante(fecha))!==(x.finalizacion_estimada==null?null:instante(x.finalizacion_estimada)))throw fallo('La reparación finalizada conserva su planificación original.');
  return {horas_estimadas:x.horas_estimadas??null,finalizacion_estimada:x.finalizacion_estimada??null};
 }
 const texto=String(raw??'').trim(),horas=Number(texto);
 if(!/^\d+(?:\.\d{1,2})?$/.test(texto)||!Number.isFinite(horas)||horas<=0||horas>10000)throw fallo('Indicá las horas estimadas de reparación, mayores a cero y con hasta dos decimales.');
 const fin=instante(fecha);if(!Number.isFinite(fin))throw fallo('Indicá una fecha y hora estimadas de finalización válidas.');
 const anterior=instante(x.finalizacion_estimada),cambiada=!Number.isFinite(anterior)||fin!==anterior;
 if((x.estado==='PENDIENTE'||cambiada)&&fin<ahora-60000)throw fallo('La nueva fecha estimada de finalización debe ser futura.');
 const inicio=instante(x.iniciado_en);if(Number.isFinite(inicio)&&fin<inicio)throw fallo('La finalización estimada no puede ser anterior al inicio de la reparación.');
 return {horas_estimadas:horas,finalizacion_estimada:new Date(fin).toISOString()};
}
async function paraImportador(db,empresa,importador,pdi){
 const r=(await db.query(`SELECT r.numero,r.trabajos,r.tecnico,r.lineas,r.defectos,r.iniciado_en,r.terminado
 FROM safe_logistica.reparaciones r
 JOIN safe_logistica.pdi_inspecciones p ON p.empresa_id=r.empresa_id AND p.id=r.pdi_id
 JOIN safe_logistica.pdi_unidades pu ON pu.empresa_id=p.empresa_id AND pu.unidad_id=p.unidad_id
 WHERE r.empresa_id=$1 AND pu.importador_id=$2 AND r.pdi_id=$3
 AND r.estado='REPARADA' AND r.anulada_en IS NULL AND p.estado='TERMINADO' AND p.archivado_en IS NULL`,[empresa,importador,pdi])).rows[0];
 if(!r)return null;
 return {numero:r.numero,estado:'REPARADA',tecnico:r.tecnico,trabajos:r.trabajos,iniciado_en:r.iniciado_en,terminado:r.terminado,
 defectos:(r.defectos||[]).map(x=>({numero_item:x.numero_item,control:x.control,observacion:x.observacion})),
 conceptos:(r.lineas||[]).map(x=>({tipo:x.tipo,descripcion:x.descripcion,cantidad:Number(x.cantidad)})),
 horas_trabajadas:(r.lineas||[]).filter(x=>x.tipo==='MANO_OBRA').reduce((n,x)=>n+Number(x.cantidad||0),0)};
}
module.exports={COLUMNAS_SQL,RESUMEN_SQL,validar,paraImportador};
