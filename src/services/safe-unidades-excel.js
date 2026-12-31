'use strict';
const ExcelJS=require('exceljs');
function registros(rows){return rows.map(r=>({chasis:String(r.vin??'').trim(),motor:r.motor==null?'':String(r.motor)}));}
async function generar(rows){
 const datos=registros(rows),invalidos=datos.filter(x=>x.chasis.length<8);
 if(invalidos.length)throw Object.assign(Error('Hay '+invalidos.length+' unidad(es) con chasis de menos de 8 caracteres. Completá esos chasis antes de generar el VIS.'),{status:409});
 const libro=new ExcelJS.Workbook();libro.creator='Safe Logistic S.A.';libro.created=new Date();libro.calcProperties.fullCalcOnLoad=true;
 const chasis=libro.addWorksheet('Chasis y motor'),vis=libro.addWorksheet('VIS');
 chasis.columns=[{header:'Chasis',key:'chasis',width:28},{header:'Motor',key:'motor',width:22}];vis.columns=[{header:'VIS (últimos 8)',key:'vis',width:23}];
 datos.forEach((d,i)=>{chasis.addRow([d.chasis,d.motor]);vis.addRow([{formula:"RIGHT('Chasis y motor'!A"+(i+2)+',8)',result:d.chasis.slice(-8)}]);});
 for(const [hoja,fin]of [[chasis,'B'],[vis,'A']]){
  hoja.views=[{state:'frozen',ySplit:1}];hoja.autoFilter='A1:'+fin+(datos.length+1);
  hoja.eachRow((fila,n)=>{fila.height=n===1?28:22;fila.eachCell({includeEmpty:true},celda=>{celda.font={name:'Calibri',size:11,bold:n===1,color:{argb:'FF102B46'}};celda.alignment={vertical:'middle',horizontal:n===1?'center':'left'};if(n===1)celda.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFE2E8F0'}};else celda.numFmt='@';});});
 }
 return Buffer.from(await libro.xlsx.writeBuffer());
}
async function exportar(db,empresa){
 const r=await db.query("SELECT vin,motor FROM safe_logistica.unidades WHERE empresa_id=$1 AND activo AND estado IN ('DISPONIBLE','RESERVADO') ORDER BY vin",[empresa]);
 const fecha=new Date().toLocaleDateString('en-CA',{timeZone:'America/Argentina/Buenos_Aires'});
 return {contenido:await generar(r.rows),nombre:'SAFE_Chasis_Motores_VIS_'+fecha+'.xlsx',total:r.rows.length};
}
module.exports={exportar,generar};
