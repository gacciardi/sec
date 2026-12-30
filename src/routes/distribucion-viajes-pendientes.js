'use strict';
const fail=(m,status=400)=>Object.assign(Error(m),{status});
const uuid=s=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s||'');
function fecha(s){if(!/^\d{4}-\d{2}-\d{2}$/.test(s||'')||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)throw fail('Seleccioná una fecha válida.');return s;}
const dia=s=>s instanceof Date?s.toISOString().slice(0,10):String(s).slice(0,10);
async function lock(c,empresa){await c.query("SELECT pg_advisory_xact_lock(hashtextextended('distribucion-pendientes:'||$1::text,0))",[empresa]);}
module.exports=function(db){
 const r=require('express').Router(),wrap=f=>(q,s,n)=>Promise.resolve(f(q,s)).catch(n);let ready;
 async function preparar(){if(!ready)ready=db.query(`
 CREATE TABLE IF NOT EXISTS distribucion.viajes_pendientes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),empresa_id uuid NOT NULL REFERENCES distribucion.empresas(id),fecha_origen date NOT NULL,
 motivo text NOT NULL,estado text NOT NULL DEFAULT 'PENDIENTE' CHECK(estado IN('PENDIENTE','INCORPORADO','ANULADO')),
 creado_por uuid NOT NULL,creado_en timestamptz NOT NULL DEFAULT now(),fecha_destino date,incorporado_por uuid,incorporado_en timestamptz,
 UNIQUE(empresa_id,id));
 CREATE TABLE IF NOT EXISTS distribucion.viajes_pendientes_despachos(
 empresa_id uuid NOT NULL,viaje_id uuid NOT NULL,reparto_origen_id uuid NOT NULL,reparto_destino_id uuid,
 PRIMARY KEY(empresa_id,viaje_id,reparto_origen_id),
 FOREIGN KEY(empresa_id,viaje_id) REFERENCES distribucion.viajes_pendientes(empresa_id,id),
 FOREIGN KEY(empresa_id,reparto_origen_id) REFERENCES distribucion.repartos(empresa_id,id),
 FOREIGN KEY(empresa_id,reparto_destino_id) REFERENCES distribucion.repartos(empresa_id,id));
 CREATE INDEX IF NOT EXISTS viajes_pendientes_empresa_estado ON distribucion.viajes_pendientes(empresa_id,estado,fecha_origen);
 `).catch(e=>{ready=null;throw e;});await ready;}
 r.use('/viajes-pendientes',(q,s,n)=>{if(q.actor?.consulta_comercial||!['ADMIN','SUPERVISOR','OPERADOR'].includes(q.actor?.rol))return n(fail('Acceso reservado a oficina de Distribución.',403));preparar().then(()=>n(),n);});
 async function audit(c,q,accion,detalle){await c.query('INSERT INTO distribucion.auditoria(empresa_id,actor_id,accion,detalle) VALUES($1,$2,$3,$4)',[q.actor.empresa_id,q.actor.id,accion,JSON.stringify(detalle)]);}
 async function importaciones(c,empresa,d){const a=await c.query(`SELECT bool_or(accion='IMPORTACION_PEDIDOS' AND detalle->>'fecha_entrega_real'=$2) AS pedidos,bool_or(accion='IMPORTACION_ASIGNO' AND detalle->>'fecha'=$2) AS asigno FROM distribucion.auditoria WHERE empresa_id=$1 AND accion IN('IMPORTACION_PEDIDOS','IMPORTACION_ASIGNO')`,[empresa,d]);return {pedidos:a.rows[0].pedidos===true,asigno:a.rows[0].asigno===true};}
 async function sinMovimientos(c,empresa,ids){
  for(const tabla of ['visitas','rendicion_entregas']){const existe=await c.query('SELECT to_regclass($1) AS tabla',['distribucion.'+tabla]);if(!existe.rows[0].tabla)continue;const rows=await c.query(`SELECT 1 FROM distribucion.${tabla} WHERE empresa_id=$1 AND reparto_id=ANY($2::uuid[]) LIMIT 1`,[empresa,ids]);if(rows.rowCount)throw fail('Hay visitas o rendiciones registradas en este viaje. No se puede trasladar como un viaje que no salió.',409);}
 }
 r.get('/viajes-pendientes',wrap(async(q,s)=>{
  const d=fecha(q.query.fecha),empresa=q.actor.empresa_id,imp=await importaciones(db,empresa,d);
  const rows=await db.query(`SELECT v.*,m.nombre||' '||m.apellido AS operador,
  jsonb_agg(jsonb_build_object('id',r.id,'despacho',r.despacho,'fecha',r.fecha,'conductor',r.conductor_nombre,'destino_id',vd.reparto_destino_id,
  'pedidos',(SELECT count(*) FROM distribucion.pedidos p WHERE p.empresa_id=r.empresa_id AND p.reparto_id=r.id))) AS despachos
  FROM distribucion.viajes_pendientes v JOIN distribucion.viajes_pendientes_despachos vd ON vd.empresa_id=v.empresa_id AND vd.viaje_id=v.id
  JOIN distribucion.repartos r ON r.empresa_id=vd.empresa_id AND r.id=vd.reparto_origen_id
  LEFT JOIN distribucion.miembros m ON m.empresa_id=v.empresa_id AND m.id=v.creado_por
  WHERE v.empresa_id=$1 AND (v.estado='PENDIENTE' OR v.fecha_destino=$2::date OR v.fecha_origen=$2::date)
  GROUP BY v.id,m.nombre,m.apellido ORDER BY v.fecha_origen,v.creado_en`,[empresa,d]);
  s.set('Cache-Control','no-store').json({fecha:d,importaciones:imp,listo:imp.pedidos&&imp.asigno,pendientes:rows.rows.filter(v=>v.estado==='PENDIENTE'&&dia(v.fecha_origen)<d).length,viajes:rows.rows});
 }));
 r.post('/viajes-pendientes',wrap(async(q,s)=>{
  const ids=q.body?.repartos,motivo=String(q.body?.motivo||'').trim();if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>!uuid(id))||new Set(ids).size!==ids.length||!motivo||motivo.length>1000)throw fail('Seleccioná los despachos de un viaje y completá el motivo (hasta 1000 caracteres).');
  const c=await db.connect();try{await c.query('BEGIN');await lock(c,q.actor.empresa_id);
   const rs=await c.query('SELECT * FROM distribucion.repartos WHERE empresa_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[q.actor.empresa_id,ids]);
   if(rs.rowCount!==ids.length||new Set(rs.rows.map(x=>dia(x.fecha))).size!==1)throw fail('Los despachos deben pertenecer a la misma empresa y fecha.',409);
   const ocupados=await c.query(`SELECT 1 FROM distribucion.viajes_pendientes_despachos d JOIN distribucion.viajes_pendientes v ON v.empresa_id=d.empresa_id AND v.id=d.viaje_id WHERE d.empresa_id=$1 AND d.reparto_origen_id=ANY($2::uuid[]) AND v.estado<>'ANULADO' LIMIT 1`,[q.actor.empresa_id,ids]);if(ocupados.rowCount)throw fail('Algún despacho ya fue registrado como pendiente o incorporado. Actualizá el listado.',409);
   await sinMovimientos(c,q.actor.empresa_id,ids);
   const p=await c.query('SELECT count(*)::int AS n FROM distribucion.pedidos WHERE empresa_id=$1 AND reparto_id=ANY($2::uuid[])',[q.actor.empresa_id,ids]);if(!p.rows[0].n)throw fail('El viaje no tiene pedidos.');
   const v=await c.query('INSERT INTO distribucion.viajes_pendientes(empresa_id,fecha_origen,motivo,creado_por) VALUES($1,$2,$3,$4) RETURNING id',[q.actor.empresa_id,dia(rs.rows[0].fecha),motivo,q.actor.id]);
   for(const id of ids)await c.query('INSERT INTO distribucion.viajes_pendientes_despachos(empresa_id,viaje_id,reparto_origen_id) VALUES($1,$2,$3)',[q.actor.empresa_id,v.rows[0].id,id]);
   await audit(c,q,'VIAJE_PENDIENTE_REGISTRADO',{id:v.rows[0].id,repartos:ids,motivo});await c.query('COMMIT');s.status(201).json({ok:true,id:v.rows[0].id});
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 }));
 r.post('/viajes-pendientes/:id/anular',wrap(async(q,s)=>{if(!uuid(q.params.id)||q.body?.confirmar!==true)throw fail('Confirmá quitar la marca pendiente.');const c=await db.connect();try{await c.query('BEGIN');await lock(c,q.actor.empresa_id);const a=await c.query("UPDATE distribucion.viajes_pendientes SET estado='ANULADO' WHERE empresa_id=$1 AND id=$2 AND estado='PENDIENTE' RETURNING id",[q.actor.empresa_id,q.params.id]);if(!a.rowCount)throw fail('El viaje ya no está pendiente.',409);await audit(c,q,'VIAJE_PENDIENTE_ANULADO',{id:q.params.id});await c.query('COMMIT');s.json({ok:true});}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}));
 r.post('/viajes-pendientes/incorporar',wrap(async(q,s)=>{
  const d=fecha(q.body?.fecha),ids=q.body?.viajes;if(q.body?.confirmar!==true||!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>!uuid(id))||new Set(ids).size!==ids.length)throw fail('Seleccioná y confirmá los viajes que querés incorporar.');
  const c=await db.connect();try{await c.query('BEGIN');await lock(c,q.actor.empresa_id);
   const imp=await importaciones(c,q.actor.empresa_id,d);if(!imp.pedidos||!imp.asigno)throw fail('Primero confirmá las importaciones de Pedidos y Asigno para la fecha elegida.',409);
   const vs=await c.query('SELECT * FROM distribucion.viajes_pendientes WHERE empresa_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[q.actor.empresa_id,ids]);if(vs.rowCount!==ids.length)throw fail('Viaje no disponible.',404);
   let incorporados=0,conservados=0,pedidos=0;const nuevos=[];
   for(const v of vs.rows){if(v.estado==='INCORPORADO'&&dia(v.fecha_destino)===d){conservados++;continue;}if(v.estado!=='PENDIENTE'||dia(v.fecha_origen)>=d)throw fail('Los viajes deben estar pendientes y ser de una fecha anterior.',409);
    const rs=await c.query('SELECT r.* FROM distribucion.viajes_pendientes_despachos x JOIN distribucion.repartos r ON r.empresa_id=x.empresa_id AND r.id=x.reparto_origen_id WHERE x.empresa_id=$1 AND x.viaje_id=$2 ORDER BY r.id FOR UPDATE OF r',[q.actor.empresa_id,v.id]);
    await sinMovimientos(c,q.actor.empresa_id,rs.rows.map(x=>x.id));
    for(const origen of rs.rows){const ps=await c.query('SELECT * FROM distribucion.pedidos WHERE empresa_id=$1 AND reparto_id=$2 ORDER BY id FOR UPDATE',[q.actor.empresa_id,origen.id]);if(!ps.rowCount)throw fail('Un despacho pendiente no tiene pedidos; revisá la importación de origen.',409);
     const repetidos=await c.query('SELECT numero FROM distribucion.pedidos WHERE empresa_id=$1 AND fecha=$2 AND numero=ANY($3::text[]) LIMIT 5',[q.actor.empresa_id,d,ps.rows.map(p=>p.numero)]);if(repetidos.rowCount)throw fail('Hay pedidos ya importados para esa fecha: '+repetidos.rows.map(p=>p.numero).join(', ')+'. No se incorporó ningún viaje; revisá las coincidencias.',409);
     const destino=await c.query('INSERT INTO distribucion.repartos(empresa_id,fecha,despacho) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id',[q.actor.empresa_id,d,origen.despacho]);if(!destino.rowCount)throw fail('El despacho '+origen.despacho+' ya existe en la fecha elegida. No se incorporó ningún viaje; revisá si ya fue importado.',409);
     const id=destino.rows[0].id;await c.query('INSERT INTO distribucion.pedidos(empresa_id,reparto_id,fecha,numero,codigo_cliente,nombre_cliente,cantidad,importe) SELECT empresa_id,$3,$4,numero,codigo_cliente,nombre_cliente,cantidad,importe FROM distribucion.pedidos WHERE empresa_id=$1 AND reparto_id=$2',[q.actor.empresa_id,origen.id,id,d]);
     await c.query('UPDATE distribucion.viajes_pendientes_despachos SET reparto_destino_id=$4 WHERE empresa_id=$1 AND viaje_id=$2 AND reparto_origen_id=$3',[q.actor.empresa_id,v.id,origen.id,id]);pedidos+=ps.rowCount;nuevos.push({id,despacho:origen.despacho,origen_id:origen.id});
    }
    await c.query("UPDATE distribucion.viajes_pendientes SET estado='INCORPORADO',fecha_destino=$3,incorporado_por=$4,incorporado_en=now() WHERE empresa_id=$1 AND id=$2",[q.actor.empresa_id,v.id,d,q.actor.id]);incorporados++;
   }
   await audit(c,q,'VIAJES_PENDIENTES_INCORPORADOS',{fecha:d,viajes:ids,incorporados,conservados,pedidos,despachos:nuevos});await c.query('COMMIT');s.json({ok:true,incorporados,conservados,pedidos,despachos:nuevos.length});
  }catch(e){await c.query('ROLLBACK');if(e.code==='23505')throw fail('Hubo una importación simultánea. Actualizá: no se duplicaron pedidos ni se incorporó parcialmente el viaje.',409);throw e;}finally{c.release();}
 }));
 return r;
};
module.exports.lock=lock;
