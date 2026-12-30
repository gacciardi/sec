'use strict';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const destinos=["produccion","clientes","mapa","visitas","cobertura","fotos","plan","ejecucion","vendedores","usuarios","supervisor","trade","reemplazos","coordenadas","auditoria","recorrido","alertas-comercial","pendientes","importar-clientes","rutas-comercial"];
const fail=m=>Object.assign(Error(m),{status:403});
async function autorizar(db,a,sector,destino){
 if(!['ADMIN','SUPERVISOR','OPERADOR'].includes(a.rol)||destino==='usuarios'&&a.rol!=='ADMIN')throw fail('Perfil no autorizado');
 const e=await db.query('SELECT id,codigo,nombre FROM public.empresas WHERE lower(codigo)=lower($1) AND activo',[a.empresa_codigo||a.empresa]);if(e.rowCount!==1)throw fail('Empresa no disponible');
 if(a.es_master)return e.rows[0];
 const asignacion=await require('./sec-usuarios-sectores-empresa').leer(db,a,e.rows[0].id);
 const sectores=await db.query(`SELECT se.id,upper(se.codigo) AS codigo FROM public.sectores se JOIN public.usuarios u ON u.empresa_id=se.empresa_id AND u.id=$2 WHERE se.empresa_id=$1 AND se.activo AND (($3::uuid[] IS NOT NULL AND se.id=ANY($3::uuid[])) OR ($3::uuid[] IS NULL AND (se.id=u.sector_id OR upper(se.codigo)=ANY($4::text[]))))`,[e.rows[0].id,a.usuario_id||a.id,asignacion?.sector_ids||null,a.sectores||[]]);
 if(sector&&!uuid.test(sector))throw fail('Sector inválido');const seleccion=sector?sectores.rows.filter(x=>x.id===sector):sectores.rows;
 if(!seleccion.length)throw fail('Sector no autorizado');
 if(seleccion.some(x=>x.codigo==='COMERCIAL'))return e.rows[0];
 if(!destinos.includes(destino))throw fail('La tarjeta no está habilitada para este sector');
 const equivalencias={'importar-clientes':['importar-clientes','clientes'],coordenadas:['coordenadas','clientes'],recorrido:['recorrido','visitas'],pendientes:['pendientes','cobertura'],'rutas-comercial':['rutas-comercial','clientes']};const tarjeta=await db.query(`SELECT 1 FROM distribucion.tarjetas_sec WHERE activo AND destino=ANY($1::text[]) AND (empresa_id IS NULL OR empresa_id=$2) AND (sector_ids && $3::uuid[] OR (sector_ids IS NULL AND sectores && $4::text[])) LIMIT 1`,[equivalencias[destino]||[destino],e.rows[0].id,seleccion.map(x=>x.id),seleccion.map(x=>x.codigo)]);if(!tarjeta.rowCount)throw fail('La tarjeta no está asignada a tus sectores');return e.rows[0];
}
function middleware(db,actor){return async(q,s,n)=>{try{
 // La APK anterior conserva su conexión existente; las pantallas SEC siempre envían sesión y contexto.
 if(!q.get('Authorization')&&!q.get('X-SEC-Empresa')&&!q.get('X-SEC-Tarjeta'))return n();
 const a=await actor(q),e=await autorizar(db,a,q.get('X-SEC-Sector'),q.get('X-SEC-Tarjeta'));
 await require('../services/sec-datos-empresa').preparar(db);q.secEmpresaActor=a;q.secEmpresaPublica=e;
 return db.conEmpresa(e.id,()=>n());
 }catch(e){s.status(e.status||503).json({error:e.status?e.message:'No se pudo verificar la separación de datos de la empresa. Volvé a intentar.'});}};}
module.exports={autorizar,middleware};

