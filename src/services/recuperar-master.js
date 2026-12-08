'use strict';
// Offline maintenance only. No HTTP endpoint, recovery token or default password.
const crypto=require('node:crypto');
const fallo=m=>new Error(m);
function validar(clave,confirmacion){if(typeof clave!=='string'||clave.length<12||clave.length>128||!clave.trim())throw fallo('La contraseña debe tener de 12 a 128 caracteres.');if(clave!==confirmacion)throw fallo('Las contraseñas no coinciden.');}
function hash(clave){const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(clave,salt,64).toString('hex');}
async function consultar(c,bloquear=false){const r=await c.query(`SELECT m.id,m.usuario_id,m.empresa_id,m.legajo,m.nombre,m.apellido,m.rol,m.activo,m.clave_hash,u.activo AS persona_activa,u.deleted_at FROM distribucion.administrador_master_global am JOIN distribucion.miembros m ON m.id=am.miembro_id JOIN public.usuarios u ON u.id=m.usuario_id WHERE am.id=1 ${bloquear?'FOR UPDATE OF m,u':''}`);if(r.rowCount!==1)throw fallo('No se encontró un único Master global.');const m=r.rows[0];if(String(m.legajo).toLowerCase()!=='master'||m.rol!=='ADMIN'||!m.activo||!m.persona_activa||m.deleted_at)throw fallo('La cuenta Master requiere revisión antes del restablecimiento.');return m;}
async function restablecer(db,previo,clave,confirmacion){
 validar(clave,confirmacion);const nuevo=hash(clave),c=await db.connect();let transaccion=false;
 try{await c.query('BEGIN');transaccion=true;await c.query("SET LOCAL lock_timeout='5s'");await c.query('SELECT pg_advisory_xact_lock(734918205)');const actual=await consultar(c,true);
  if(actual.id!==previo.id||actual.clave_hash!==previo.clave_hash)throw fallo('La cuenta cambió mientras se preparaba la operación. Volvé a consultar.');
  const u=await c.query('UPDATE distribucion.miembros SET clave_hash=$2 WHERE id=$1 AND clave_hash=$3 RETURNING id',[actual.id,nuevo,actual.clave_hash]);if(u.rowCount!==1)throw fallo('La contraseña cambió durante la operación.');
  const sesiones=await c.query('DELETE FROM distribucion.sesiones WHERE miembro_id=$1',[actual.id]);
  const existe=await c.query("SELECT to_regclass('distribucion.sesiones_comercial') AS tabla");if(existe.rows[0]?.tabla)await c.query('DELETE FROM distribucion.sesiones_comercial WHERE usuario_id=$1',[actual.usuario_id]);
  await c.query('INSERT INTO distribucion.auditoria(empresa_id,actor_id,accion,detalle) VALUES($1,$2,$3,$4)',[actual.empresa_id,actual.id,'RECUPERAR_CLAVE_MASTER_CONSOLA',JSON.stringify({usuario_id:actual.id,legajo:actual.legajo,metodo:'CONSOLA_PRIVADA',sesiones_revocadas:sesiones.rowCount})]);
  await c.query('COMMIT');transaccion=false;return {ok:true,sesiones_revocadas:sesiones.rowCount};
 }catch(e){if(transaccion)try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}
}
module.exports={validar,hash,consultar,restablecer};
