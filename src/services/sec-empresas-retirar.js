'use strict';
const fail=(m,status=400)=>Object.assign(Error(m),{status});
const ident=v=>'"'+String(v).replaceAll('"','""')+'"';
const uuid=v=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(v||''));
async function preparar(db){await db.query("CREATE TABLE IF NOT EXISTS public.sec_empresas_retiradas(empresa_id uuid PRIMARY KEY REFERENCES public.empresas(id),estado_anterior jsonb NOT NULL,retirada_en timestamptz NOT NULL DEFAULT now(),restaurada_en timestamptz)");}
async function referencias(c){
 return (await c.query("SELECT DISTINCT n.nspname AS esquema,t.relname AS tabla,a.attname AS columna,CASE WHEN a.attname='empresa_codigo' THEN 'codigo' WHEN a.attname='sector_id' THEN 'sector' ELSE 'empresa' END AS tipo FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname IN('public','distribucion') AND t.relkind IN('r','p') AND a.attnum>0 AND NOT a.attisdropped AND ((a.attname IN('empresa_id','sector_id') AND a.atttypid='uuid'::regtype) OR (a.attname='empresa_codigo' AND a.atttypid IN('text'::regtype,'varchar'::regtype)) OR (a.atttypid='uuid'::regtype AND EXISTS(SELECT 1 FROM pg_constraint fk WHERE fk.contype='f' AND fk.conrelid=t.oid AND a.attnum=ANY(fk.conkey) AND fk.confrelid IN('public.empresas'::regclass,'distribucion.empresas'::regclass)))) ORDER BY n.nspname,t.relname,a.attname")).rows;
}
async function verificarSinUso(c,empresa,distribucion,sectores){
 const ignorar=new Set(['public.empresas','distribucion.empresas','public.sectores','public.sec_empresas_retiradas','distribucion.auditoria']);
 const ids=[empresa.id,...distribucion.map(e=>e.id)],sids=sectores.map(s=>s.id);
 for(const ref of await referencias(c)){
 if(ignorar.has(ref.esquema+'.'+ref.tabla))continue;
 const valores=ref.tipo==='sector'?sids:ids;if(ref.tipo!=='codigo'&&!valores.length)continue;
 const columna=ident(ref.columna),condicion=ref.tipo==='codigo'?'lower('+columna+')=lower($1)':columna+'=ANY($1::uuid[])';
 const predeterminadas=ref.esquema==='distribucion'&&ref.tabla==='oficina_respuestas'?" AND NOT (activo=true AND ((codigo='ESPERAR' AND nombre='Esperar en el cliente') OR (codigo='CONTINUAR' AND nombre='Seguir a otro cliente')))":'';
 const uso=await c.query('SELECT EXISTS(SELECT 1 FROM '+ident(ref.esquema)+'.'+ident(ref.tabla)+' WHERE '+condicion+predeterminadas+') AS usado',[ref.tipo==='codigo'?empresa.codigo:valores]);
 if(uso.rows[0].usado)throw fail('No se puede eliminar: la empresa ya tiene datos asociados ('+ref.tabla+'). Se conservan sus registros.',409);
 }
}
async function retirar(c,id){
 if(!uuid(id))throw fail('Seleccioná una empresa válida.');
 const e=(await c.query('SELECT id,codigo,nombre,activo FROM public.empresas WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!e)throw fail('Empresa no encontrada.',404);
 const registro=(await c.query('SELECT restaurada_en FROM public.sec_empresas_retiradas WHERE empresa_id=$1',[id])).rows[0];
 if(registro&&registro.restaurada_en===null)return {...e,ya_retirada:true};
 if(!e.activo)throw fail('La empresa ya está inactiva. Requiere revisar el motivo antes de eliminarla.',409);
 const d=(await c.query('SELECT id,activo FROM distribucion.empresas WHERE lower(codigo)=lower($1) FOR UPDATE',[e.codigo])).rows;
 const sectores=(await c.query('SELECT id,activo FROM public.sectores WHERE empresa_id=$1 FOR UPDATE',[id])).rows;
 await verificarSinUso(c,e,d,sectores);
 await c.query("INSERT INTO public.sec_empresas_retiradas(empresa_id,estado_anterior) VALUES($1,$2) ON CONFLICT(empresa_id) DO UPDATE SET estado_anterior=excluded.estado_anterior,retirada_en=now(),restaurada_en=NULL",[id,JSON.stringify({distribucion:d,sectores})]);
 await c.query('UPDATE public.empresas SET activo=false WHERE id=$1',[id]);
 await c.query('UPDATE distribucion.empresas SET activo=false WHERE id=ANY($1::uuid[])',[d.map(x=>x.id)]);
 await c.query('UPDATE public.sectores SET activo=false WHERE empresa_id=$1',[id]);
 return e;
}
async function restaurar(c,id){
 if(!uuid(id))throw fail('Seleccioná una empresa válida.');
 const e=(await c.query('SELECT id,codigo,nombre,activo FROM public.empresas WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!e)throw fail('Empresa no encontrada.',404);
 const r=(await c.query('SELECT estado_anterior,restaurada_en FROM public.sec_empresas_retiradas WHERE empresa_id=$1 FOR UPDATE',[id])).rows[0];
 if(!r)throw fail('Esta empresa no fue eliminada desde Configuración.',409);
 if(r.restaurada_en)return {...e,ya_restaurada:true};
 const estado=r.estado_anterior;
 await c.query('UPDATE public.empresas SET activo=true WHERE id=$1',[id]);
 for(const x of estado.distribucion||[])await c.query('UPDATE distribucion.empresas SET activo=$2 WHERE id=$1',[x.id,x.activo]);
 for(const x of estado.sectores||[])await c.query('UPDATE public.sectores SET activo=$2 WHERE id=$1 AND empresa_id=$3',[x.id,x.activo,id]);
 await c.query('UPDATE public.sec_empresas_retiradas SET restaurada_en=now() WHERE empresa_id=$1',[id]);
 return e;
}
module.exports={preparar,referencias,verificarSinUso,retirar,restaurar};
