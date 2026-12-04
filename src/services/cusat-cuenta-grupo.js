'use strict';
// Autorización del grupo confirmada: Safe y Rebesa comparten la cuenta de Cusat.
// Las consultas y los puntos siguen separados por empresa y por patente cargada en SEC.
function codigos(env=process.env){const principal=String(env.CUSAT_EMPRESA_CODIGO||'').trim().toLowerCase();return principal==='rebesa'?['rebesa','safe']:principal?[principal]:[];}
function disponible(codigo,env=process.env){return !!(env.CUSAT_API_CODE&&env.CUSAT_PHONE)&&codigos(env).includes(String(codigo||'').trim().toLowerCase());}
module.exports={codigos,disponible};
