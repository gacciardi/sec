'use strict';
const {periodo}=require('./distribucion-informes');
const MAX_FILAS=10000;
const SQL=`SELECT a.fecha::text,a.despacho,a.codigo_cliente,a.cliente_nombre AS cliente,a.telefono AS telefono_utilizado,
 t.telefono AS telefono_actual,c.direccion,c.localidad,responsables.comercial,w.codigo_error,w.fallido_en
 FROM distribucion.avisos_cercania_preparados a
 JOIN distribucion.whatsapp_confirmaciones w ON w.empresa_id=a.empresa_id AND w.mensaje_id=a.meta_mensaje_id
 JOIN distribucion.empresas de ON de.id=a.empresa_id
 LEFT JOIN distribucion.clientes dc ON dc.empresa_id=a.empresa_id AND dc.codigo=a.codigo_cliente
 LEFT JOIN public.clientes c ON c.id=dc.cliente_id
 LEFT JOIN distribucion.telefonos_clientes t ON t.empresa_id=a.empresa_id AND t.cliente_id=dc.cliente_id
 LEFT JOIN LATERAL(
  SELECT string_agg(DISTINCT concat_ws(' · ',ca.modalidad,'Ruta '||r.nombre,trim(coalesce(u.nombre,'')||' '||coalesce(u.apellido,''))),' / ') AS comercial
  FROM public.clientes_asignaciones ca LEFT JOIN public.rutas r ON r.id=ca.ruta_id
  JOIN public.usuarios u ON u.id=coalesce(ca.vendedor_id,r.vendedor_id)
  WHERE ca.cliente_id=dc.cliente_id AND ca.activo AND
   (EXISTS(SELECT 1 FROM public.empresas pe WHERE pe.id=u.empresa_id AND lower(pe.codigo)=lower(de.codigo))
     OR (u.empresa_id IS NULL AND lower(de.codigo)='rebesa'))
 ) responsables ON true
 WHERE a.empresa_id=$1 AND a.fecha BETWEEN $2::date AND $3::date
 AND w.fallido_en IS NOT NULL AND w.entregado_en IS NULL
 ORDER BY a.fecha DESC,a.cliente_nombre,a.codigo_cliente,a.detectado_en DESC,a.reparto_id
 LIMIT 10001`;
function motivo(codigo){return Number(codigo)===131026?'Meta no pudo entregar el mensaje. Verificar el teléfono y la cuenta de WhatsApp del cliente.':'Meta confirmó un fallo de entrega. Revisar el código informado.';}
async function listar(db,empresa,desde,hasta){
 const [d,h]=periodo(desde,hasta);
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(empresa||'')))throw Object.assign(Error('Empresa no autorizada.'),{status:403});
 const r=await db.query(SQL,[empresa,d,h]);
 if(r.rows.length>MAX_FILAS)throw Object.assign(Error('El listado supera 10.000 avisos. Elegí un período más corto para descargarlo completo.'),{status:400});
 return {desde:d,hasta:h,total:r.rows.length,filas:r.rows.map(x=>({...x,motivo:motivo(x.codigo_error)}))};
}
module.exports={listar,motivo,SQL,MAX_FILAS};
