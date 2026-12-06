'use strict';
function vigentes(propuestas,pedidos){const libres=new Set(pedidos.map(o=>o.id));return propuestas.filter(p=>Array.isArray(p.datos?.ruta?.ordenes)&&p.datos.ruta.ordenes.length>0&&p.datos.ruta.ordenes.every(id=>libres.has(id)));}
module.exports={vigentes};
