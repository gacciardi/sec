'use strict';
// El contador y la descarga usan la misma población activa vinculada a Distribución.
function coberturaBase(conTelefonos){return {
 base:`FROM distribucion.clientes dc JOIN public.clientes c ON c.id=dc.cliente_id AND c.deleted_at IS NULL AND c.activo=true ${conTelefonos?'LEFT JOIN distribucion.telefonos_clientes t ON t.empresa_id=dc.empresa_id AND t.cliente_id=dc.cliente_id':''} WHERE dc.empresa_id=$1`,
 phone:conTelefonos?"nullif(trim(t.telefono),'')":"NULL::text"
};}
async function listar(db,empresa){
 const tablas=(await db.query("SELECT to_regclass('distribucion.telefonos_clientes') AS telefonos")).rows[0];
 const {base,phone}=coberturaBase(!!tablas.telefonos);
 return (await db.query(`SELECT dc.codigo,c.nombre,c.direccion,c.localidad,coalesce((SELECT r.nombre FROM public.rutas r WHERE r.id=c.ruta_id AND r.sec_empresa_id=c.sec_empresa_id),'Sin ruta') AS ruta ${base} AND ${phone} IS NULL ORDER BY c.nombre,dc.codigo`,[empresa])).rows;
}
async function excel(filas){
 const ExcelJS=require('exceljs'),wb=new ExcelJS.Workbook();wb.creator='SEC';
 const sheet=wb.addWorksheet('Clientes sin teléfono',{views:[{state:'frozen',ySplit:1,showGridLines:false}]});
 sheet.columns=[{header:'Número de cliente',key:'codigo',width:22},{header:'Nombre',key:'nombre',width:48},{header:'Dirección',key:'direccion',width:54},{header:'Localidad',key:'localidad',width:30},{header:'Ruta',key:'ruta',width:18}];
 for(const f of filas)sheet.addRow({codigo:String(f.codigo??''),nombre:String(f.nombre??''),direccion:String(f.direccion??''),localidad:String(f.localidad??''),ruta:String(f.ruta??'Sin ruta')});
 sheet.getColumn(1).numFmt='@';sheet.autoFilter={from:{row:1,column:1},to:{row:Math.max(1,sheet.rowCount),column:5}};
 sheet.eachRow((row,n)=>{row.font={name:'Arial',size:11};row.alignment={vertical:'middle',wrapText:true};row.height=n===1?30:32;if(n===1){row.font={name:'Arial',size:11,bold:true,color:{argb:'FFFFFFFF'}};row.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF10263F'}};row.alignment={vertical:'middle',horizontal:'center',wrapText:true};}else if(n%2===0)row.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF1F5F9'}};});
 sheet.pageSetup={paperSize:9,orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0};sheet.printTitlesRow='1:1';
 return wb.xlsx.writeBuffer();
}
module.exports={coberturaBase,listar,excel};

