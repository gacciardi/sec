'use strict';
const {AsyncLocalStorage}=require('node:async_hooks'),contexto=new AsyncLocalStorage();
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function ejecutar(id,fn){if(!uuid.test(id||''))throw Error('Empresa inválida');return contexto.run(id,fn);}
function instalar(pool){
 const query=pool.query.bind(pool),connect=pool.connect.bind(pool);
 async function adquirir(id){const c=await connect(),release=c.release.bind(c);let original;
  try{original=(await c.query("SELECT current_setting('sec.empresa_id',true) AS empresa")).rows[0]?.empresa||'';await c.query("SELECT set_config('sec.empresa_id',$1,false)",[id]);}catch(e){release(e);throw e;}
  let devuelto=false;c.release=function(err){if(devuelto)return;devuelto=true;c.release=release;c.query("SELECT set_config('sec.empresa_id',$1,false)",[original]).then(()=>release(err),e=>release(e));};return c;
 }
 pool.query=function(...args){const id=contexto.getStore();if(!id)return query(...args);if(typeof args.at(-1)==='function')throw Error('Usá consultas con promesas en el contexto de empresa');return adquirir(id).then(async c=>{try{return await c.query(...args);}finally{c.release();}});};
 pool.connect=function(...args){const id=contexto.getStore();if(!id)return connect(...args);if(args.length)throw Error('Usá conexiones con promesas');return adquirir(id);};
 pool.conEmpresa=ejecutar;pool.sinEmpresa=fn=>contexto.run(undefined,fn);return pool;
}
async function distribucion(db,id,fn){if(!db.conEmpresa)return fn();const e=await db.sinEmpresa(()=>db.query('SELECT pe.id FROM public.empresas pe JOIN distribucion.empresas de ON lower(de.codigo)=lower(pe.codigo) WHERE de.id=$1 AND de.activo AND pe.activo',[id]));if(e.rowCount!==1)throw Error('Empresa no disponible');return db.conEmpresa(e.rows[0].id,fn);}
module.exports={ejecutar,instalar,distribucion,actual:()=>contexto.getStore()};
