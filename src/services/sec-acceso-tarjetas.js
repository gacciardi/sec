'use strict';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=mensaje=>Object.assign(Error(mensaje),{status:403});
const reglas={
 vehiculos:[['GET',/^\/vehiculos$/],['POST',/^\/vehiculos(?:\/importar)?$/],['PUT',/^\/vehiculos\/[a-f0-9-]{36}$/i]],
 mantenimiento:[['GET',/^\/(?:vehiculos|anomalias-vehiculo|mantenimiento\/(?:trabajos|preventivo|mecanicos|asistencias))$/],['POST',/^\/mantenimiento\/(?:trabajos|preventivo|mecanicos)$/],['PUT',/^\/mantenimiento\/(?:preventivo\/[a-f0-9-]{36}|mecanicos\/[0-9]+)$/i],['PATCH',/^\/anomalias-vehiculo\/[a-f0-9-]{36}$/i]],
 combustible:[['GET',/^\/(?:vehiculos|combustible\/cargas)$/],['POST',/^\/combustible\/cargas$/]],
 lavados:[['GET',/^\/(?:vehiculos|lavados)$/],['POST',/^\/lavados$/],['PUT',/^\/lavados\/[a-f0-9-]{36}$/i]],
 asignacion:[['GET',/^\/viajes-pendientes$/],['POST',/^\/viajes-pendientes(?:\/incorporar|\/[a-f0-9-]{36}\/anular)?$/i],['GET',/^\/(?:repartos|conductores|vehiculos|rutas-google\/informes)$/],['PUT',/^\/repartos\/[a-f0-9-]{36}$/i]],
 'rendicion-chofer':[['GET',/^\/(?:pedidos|repartos|rendicion\/(?:entregas|cobros))$/]],
 rendicion:[['GET',/^\/(?:pedidos|visitas|repartos|conductores|rendicion\/(?:entregas|cobros|cierres-caja|cierre-caja|catalogos\/(?:motivos|medios)))$/],['POST',/^\/rendicion\/cierre-caja$/]],
 estadisticas:[['GET',/^\/estadisticas$/]],
 alertas:[['GET',/^\/(?:alertas-conductor|alertas-operativas|oficina\/(?:respuestas|solicitudes)|mantenimiento\/(?:mecanicos|asistencias))$/],['POST',/^\/(?:alertas-conductor\/[0-9]+\/(?:confirmar|resolver|derivar-mecanico)|oficina\/solicitudes\/[0-9]+\/(?:confirmar|responder)|mantenimiento\/asistencias\/[0-9]+\/confirmar)$/i]]
};
function permitido(destinos,method,path){
 const p=String(path).split('?')[0].replace(/\/+$/,'')||'/';
 if(method==='GET'&&p==='/me'||method==='POST'&&p==='/logout')return true;
 return destinos.some(d=>(reglas[d]||[]).some(([m,re])=>m===method&&re.test(p)));
}
// Resolver siempre en el servidor: ni quitar el parámetro de origen ni cambiarlo concede acceso.
async function resolver(db,a,origen){
 if(origen&&!uuid.test(origen))throw fail('Sector de origen inválido');
 if(a.es_master&&!origen)return null;
 const e=await db.query(`SELECT e.id,u.sector_id,upper(se.codigo) AS primario,p.sectores AS anteriores FROM public.empresas e JOIN public.usuarios u ON u.empresa_id=e.id LEFT JOIN public.sectores se ON se.id=u.sector_id AND se.empresa_id=e.id AND se.activo LEFT JOIN distribucion.permisos_sectores_sec p ON p.usuario_id=u.id AND p.empresa_id=e.id WHERE lower(e.codigo)=lower($1) AND e.activo AND u.id=$2 AND u.activo AND u.deleted_at IS NULL`,[a.empresa_codigo||a.empresa,a.usuario_id||a.id]);
 if(!e.rowCount){if(a.es_master)return null;throw fail('Usuario no disponible en esta empresa');}
 const empresa=e.rows[0],explicita=await require('../routes/sec-usuarios-sectores-empresa').leer(db,a,empresa.id);
 const codigos=empresa.anteriores||(['COMERCIAL','DISTRIBUCION'].includes(empresa.primario)?a.sectores||[]:[]);
 const sectores=await db.query(`SELECT id,upper(codigo) AS codigo,nombre FROM public.sectores WHERE empresa_id=$1 AND activo AND ($2::boolean OR ($3::uuid[] IS NOT NULL AND id=ANY($3::uuid[])) OR ($3::uuid[] IS NULL AND (id=$4 OR upper(codigo)=ANY($5::text[]))))`,[empresa.id,!!a.es_master,explicita?.sector_ids||null,empresa.sector_id,codigos]);
 const seleccion=origen?sectores.rows.filter(x=>x.id===origen):sectores.rows;
 if(origen&&!seleccion.length)throw fail('Sector no autorizado en esta empresa');
 if(seleccion.some(x=>x.codigo==='DISTRIBUCION'))return null;
 const personalizados=seleccion.filter(x=>!['COMERCIAL','DISTRIBUCION'].includes(x.codigo));
 if(!personalizados.length){if(seleccion.some(x=>x.codigo==='COMERCIAL'))return {comercial:true};throw fail('No tenés sectores activos asignados en esta empresa');}
 const tabla=await db.query("SELECT to_regclass('distribucion.tarjetas_sec') AS tabla");
 let destinos=[];
 if(tabla.rows[0]?.tabla){const tarjetas=await db.query(`SELECT DISTINCT destino FROM distribucion.tarjetas_sec WHERE activo AND (empresa_id IS NULL OR empresa_id=$1) AND (sector_ids && $2::uuid[] OR (sector_ids IS NULL AND sectores && $3::text[]))`,[empresa.id,personalizados.map(x=>x.id),personalizados.map(x=>x.codigo)]);const catalogo=require('../routes/sec-tarjetas').catalogo;destinos=tarjetas.rows.map(x=>x.destino).filter(id=>reglas[id]&&catalogo.some(d=>d.id===id&&d.roles.includes(a.rol)));}
 return {destinos,sector_origen:origen||null,nombre:personalizados.map(x=>x.nombre).join(' / ')};
}
function restringir(req,res,next){const acceso=req.actor?.acceso_tarjetas;if(!acceso||permitido(acceso.destinos,req.method,req.path))return next();return next(fail('Esta función no está asignada a tus sectores en esta empresa'));}
module.exports={resolver,permitido,restringir,reglas};

