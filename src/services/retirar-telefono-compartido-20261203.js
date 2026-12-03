'use strict';
const CLAVE='retiro-telefono-compartido-5697-20261203',EMPRESA='a03ebeaf-874e-45bf-880a-e3971b1eb6fb',HUELLA='e85c6106c4e9567cd742ed8d6ae837a9';
async function aplicar(db){
 const c=await db.connect();
 try{
  await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='10s'");
  await c.query('SELECT pg_advisory_xact_lock(734918225)');
  await c.query('CREATE TABLE IF NOT EXISTS distribucion.telefonos_retiros_sec(clave text PRIMARY KEY,empresa_id uuid NOT NULL REFERENCES distribucion.empresas(id),filas jsonb NOT NULL,cantidad integer NOT NULL,creado_en timestamptz NOT NULL DEFAULT now())');
  const previo=await c.query('SELECT cantidad FROM distribucion.telefonos_retiros_sec WHERE clave=$1 AND empresa_id=$2',[CLAVE,EMPRESA]);
  if(previo.rowCount){await c.query('COMMIT');return {ya_aplicado:true,retirados:previo.rows[0].cantidad};}
  const empresa=await c.query("SELECT id FROM distribucion.empresas WHERE id=$1 AND lower(codigo)='rebesa'",[EMPRESA]);
  if(empresa.rowCount!==1)throw Error('Empresa no disponible para el retiro autorizado');
  const filas=await c.query('SELECT * FROM distribucion.telefonos_clientes WHERE empresa_id=$1 AND md5(telefono)=$2 ORDER BY cliente_id FOR UPDATE',[EMPRESA,HUELLA]);
  if(filas.rowCount>1266)throw Error('Cambió la cantidad de fichas; revisar antes de retirar');
  await c.query('INSERT INTO distribucion.telefonos_retiros_sec(clave,empresa_id,filas,cantidad) VALUES($1,$2,$3,$4)',[CLAVE,EMPRESA,JSON.stringify(filas.rows),filas.rowCount]);
  const borradas=await c.query('DELETE FROM distribucion.telefonos_clientes WHERE empresa_id=$1 AND md5(telefono)=$2 RETURNING cliente_id',[EMPRESA,HUELLA]);
  if(borradas.rowCount!==filas.rowCount)throw Error('El retiro no coincide con el respaldo');
  await c.query('INSERT INTO distribucion.auditoria(empresa_id,actor_id,accion,detalle) VALUES($1,NULL,$2,$3)',[EMPRESA,'RETIRAR_TELEFONO_COMPARTIDO',JSON.stringify({respaldo:CLAVE,ultimos_digitos:'5697',retirados:borradas.rowCount,motivo:'Solicitud del usuario: quitar el teléfono compartido y cargar luego el correcto de cada cliente'})]);
  await c.query('COMMIT');return {retirados:borradas.rowCount,respaldo:CLAVE};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
module.exports={aplicar};
