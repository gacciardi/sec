'use strict';
module.exports=async function optimizar(){
 const {Pool}=require('pg');
 const connectionString=process.env.DATABASE_URL;
 const p=new Pool({connectionString,max:1,connectionTimeoutMillis:10000,statement_timeout:180000,application_name:'sec-optimizacion-indices',...(connectionString?.includes('render.com')?{ssl:{rejectUnauthorized:false}}:{})});
 try{
  // La columna de empresa se incorporó a tablas históricas: actualizar sus estadísticas evita planes erróneos.
  for(const t of ['gps_logs','clientes','clientes_asignaciones','visitas','usuarios','sesiones_vendedores'])await p.query('ANALYZE public.'+t);
  await p.query('CREATE INDEX CONCURRENTLY IF NOT EXISTS sec_gps_empresa_vendedor_fecha_idx ON public.gps_logs(sec_empresa_id,vendedor_id,fecha_hora DESC)');
  await p.query('CREATE INDEX CONCURRENTLY IF NOT EXISTS sec_sesion_vendedor_inicio_idx ON public.sesiones_vendedores(vendedor_id,inicio_sesion DESC)');
  console.log('Optimización de consultas SEC completada');
 }finally{await p.end();}
};
