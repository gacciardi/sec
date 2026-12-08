'use strict';

module.exports=function registrar(r,db,S,wrap){
 let prepared;
 function preparar(){
  if(!prepared)prepared=S.tx(db,async c=>{
   await c.query("SELECT pg_advisory_xact_lock(21601802)");
   await c.query(`CREATE TABLE IF NOT EXISTS safe_logistica.alertas_altura (
    id uuid PRIMARY KEY,empresa_id uuid NOT NULL,viaje_id uuid NOT NULL,conductor_id uuid NOT NULL,
    distancia_m integer NOT NULL CHECK(distancia_m BETWEEN 0 AND 5000),
    altura_m numeric(5,2), detectado_en timestamptz NOT NULL, recibido_en timestamptz NOT NULL DEFAULT now()
   )`);
   await c.query('CREATE INDEX IF NOT EXISTS safe_alertas_altura_empresa_fecha ON safe_logistica.alertas_altura(empresa_id,detectado_en DESC)');
  }).catch(e=>{prepared=null;throw e;});
  return prepared;
 }
 return {
  conductor(){
   r.post('/safe/conductor/viajes/:id/alertas-altura',wrap(async(q,s)=>{
    const a=q.choferSafe,b=q.body||{},id=S.id(b.aviso_id),viaje=S.id(q.params.id);
    const {distancia_m:d,altura_m:h,registrado_ms:ms}=b,now=Date.now();
    if(!Number.isInteger(d)||d<0||d>5000||(h!==null&&(!Number.isFinite(h)||h<=0||h>15))||
     !Number.isSafeInteger(ms)||ms<now-150000||ms>now+30000)throw S.fail('Aviso de altura inválido o vencido',400);
    await preparar();
    const result=await S.tx(db,async c=>{
     const v=await c.query(`SELECT estado FROM safe_logistica.viajes
      WHERE empresa_id=$1 AND conductor_id=$2 AND id=$3 FOR UPDATE`,[a.id,a.actor.id,viaje]);
     if(!v.rowCount)throw S.fail('Viaje no disponible para este conductor',404);
     if(v.rows[0].estado!=='EN_VIAJE')throw S.fail('Viaje fuera de operación',409);
     // Ignore repeat submissions and keep a tight cap even with a modified client.
     const result=await c.query(`INSERT INTO safe_logistica.alertas_altura (id,empresa_id,viaje_id,conductor_id,distancia_m,altura_m,detectado_en)
      SELECT $1,$2,$3,$4,$5,$6,least($7::timestamptz,now()) WHERE NOT EXISTS (
       SELECT 1 FROM safe_logistica.alertas_altura WHERE empresa_id=$2 AND viaje_id=$3 AND recibido_en>now()-interval '20 seconds')
      ON CONFLICT(id) DO NOTHING RETURNING id`,[id,a.id,viaje,a.actor.id,d,h,new Date(ms)]);
     await c.query("DELETE FROM safe_logistica.alertas_altura WHERE empresa_id=$1 AND detectado_en<now()-interval '1 day'",[a.id]);
     return result;
    });
    s.json({ok:true,nuevo:!!result.rowCount});
   }));
  },
  oficina(){
   r.get('/safe/alertas-altura',wrap(async(q,s)=>{
    if(q.safe.area!=='LOGISTICA')throw S.fail('Esta función pertenece a Logística',403);
    await preparar();
    const x=await db.query(`SELECT a.id,v.numero AS viaje,ve.interno,a.distancia_m,a.altura_m,a.detectado_en
     FROM safe_logistica.alertas_altura a JOIN safe_logistica.viajes v
      ON v.empresa_id=a.empresa_id AND v.id=a.viaje_id AND v.conductor_id=a.conductor_id
     LEFT JOIN distribucion.vehiculos ve ON ve.id=v.vehiculo_id AND ve.empresa_id=$2
     WHERE a.empresa_id=$1 AND v.estado='EN_VIAJE' AND a.detectado_en>=now()-interval '5 minutes'
     ORDER BY a.detectado_en DESC LIMIT 50`,[q.safe.id,q.safe.dist]);
    s.set('Cache-Control','no-store').json({avisos:x.rows});
   }));
  }
 };
};
