'use strict';
const A=require('../services/sec-agenda-excepcional');
module.exports=(db,actor)=>{
 const r=require('express').Router(),wrap=f=>(q,s,n)=>Promise.resolve().then(()=>f(q,s)).catch(n);
 r.use('/comercial/agenda-excepcional',async(q,s,n)=>{try{
  const a=await actor(q);if(!['ADMIN','SUPERVISOR'].includes(a.rol))throw A.fail('Solo administración o supervisión puede programar excepciones.',403);
  const e=await require('./sec-comercial-empresa').autorizar(db,a,q.get('X-SEC-Sector'),'plan');
  await require('../services/sec-datos-empresa').preparar(db);await A.preparar(db);
  q.agenda={empresa:e,actor:a,hoy:(await db.query("SELECT to_char(now() AT TIME ZONE 'America/Argentina/Buenos_Aires','YYYY-MM-DD') AS hoy")).rows[0].hoy};s.set('Cache-Control','no-store');
  return db.conEmpresa(e.id,()=>n());
 }catch(e){n(e);}});
 r.get('/comercial/agenda-excepcional',wrap(async(q,s)=>{
  const {empresa:e,hoy}=q.agenda,dia=q.query.fecha?A.fecha(q.query.fecha):hoy;
  const [ex,rutas,vendedores]=await Promise.all([
   db.query("SELECT x.*,CASE WHEN x.alcance='EMPRESA' THEN 'Toda la empresa' WHEN x.alcance='RUTA' THEN ru.nombre ELSE trim(coalesce(u.nombre,'')||' '||coalesce(u.apellido,'')) END AS objetivo FROM public.sec_agenda_excepciones x LEFT JOIN public.rutas ru ON ru.id=x.objetivo_id AND ru.sec_empresa_id=x.empresa_id LEFT JOIN public.usuarios u ON u.id=x.objetivo_id AND u.empresa_id=x.empresa_id WHERE x.empresa_id=$1 AND x.fecha_operativa=$2 ORDER BY x.creado DESC",[e.id,dia]),
   db.query('SELECT id,nombre FROM public.rutas WHERE sec_empresa_id=$1 AND activo ORDER BY nombre',[e.id]),
   db.query("SELECT id,trim(coalesce(nombre,'')||' '||coalesce(apellido,'')) AS nombre,legajo FROM public.usuarios WHERE empresa_id=$1 AND activo AND deleted_at IS NULL AND upper(rol) IN('VENDEDOR','TRADE_MARKETING') ORDER BY apellido,nombre",[e.id])
  ]);s.json({empresa:e.nombre,hoy,fecha:dia,excepciones:ex.rows,rutas:rutas.rows,vendedores:vendedores.rows});
 }));
 r.post('/comercial/agenda-excepcional',wrap(async(q,s)=>{
  const {empresa:e,actor:a,hoy}=q.agenda,b=A.validar(q.body||{},hoy),nombre=await A.objetivo(db,e.id,b);
  if(q.body.confirmar!==true)return s.json({propuesta:{...b,objetivo:nombre},requiere_confirmacion:true});
  const c=await db.connect();try{await c.query('BEGIN');await A.objetivo(c,e.id,b);const id=A.uuid(),aid=a.usuario_id||a.id;
   const x=await c.query('INSERT INTO public.sec_agenda_excepciones(id,empresa_id,fecha_operativa,fecha_agenda,alcance,objetivo_id,motivo,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',[id,e.id,b.fecha_operativa,b.fecha_agenda,b.alcance,b.objetivo_id,b.motivo,aid]);
   await c.query("INSERT INTO public.sec_agenda_eventos(empresa_id,excepcion_id,actor_id,accion,detalle) VALUES($1,$2,$3,'PROGRAMAR',$4::jsonb)",[e.id,id,aid,JSON.stringify(b)]);await c.query('COMMIT');s.status(201).json(x.rows[0]);
  }catch(err){await c.query('ROLLBACK');if(err.code==='23505')throw A.fail('Ya existe una excepción activa para ese día y alcance. Cancelala antes de reemplazarla.',409);throw err;}finally{c.release();}
 }));
 r.post('/comercial/agenda-excepcional/:id/cancelar',wrap(async(q,s)=>{
  const {empresa:e,actor:a,hoy}=q.agenda;if(q.body?.confirmar!==true||!Number.isInteger(q.body.revision)||!/^[a-f0-9-]{36}$/i.test(q.params.id))throw A.fail('Confirmá la cancelación de la excepción.');
  const c=await db.connect();try{await c.query('BEGIN');const x=await c.query('UPDATE public.sec_agenda_excepciones SET activo=false,revision=revision+1,cancelado=now() WHERE empresa_id=$1 AND id=$2 AND revision=$3 AND activo AND fecha_operativa>=$4::date RETURNING *',[e.id,q.params.id,q.body.revision,hoy]);if(x.rowCount!==1)throw A.fail('La excepción cambió, ya venció o pertenece a otra empresa.',409);
   await c.query("INSERT INTO public.sec_agenda_eventos(empresa_id,excepcion_id,actor_id,accion,detalle) VALUES($1,$2,$3,'CANCELAR',$4::jsonb)",[e.id,q.params.id,a.usuario_id||a.id,JSON.stringify({revision:x.rows[0].revision})]);await c.query('COMMIT');s.json({ok:true});
  }catch(err){await c.query('ROLLBACK');throw err;}finally{c.release();}
 }));
 return r;
};
